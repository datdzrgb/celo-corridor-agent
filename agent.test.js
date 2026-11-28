import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { encodeAbiParameters, encodeEventTopics, erc20Abi } from 'viem';
import { BOT, SAMPLE, demoQuote, parseIntent, propose, terms } from './agent.js';
import { budgetTextileGas, requireBroadcast } from './chains.js';
import { executeMento, executeTextile, textileQuote } from './providers.js';

const recipient = '0x2222222222222222222222222222222222222222';
const nigeria = `Pay 10.25 USD to Nigeria for INV-042 at ${recipient}`;
const kenya = nigeria.replace('Nigeria', 'Kenya');
const reactor = '0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3';

test('canonical intent selects the corridor with exact token units and rejects unsafe input', () => {
  assert.equal(parseIntent(nigeria).amountIn, 10_250_000n);
  assert.equal(parseIntent(kenya).amountIn, 10_250_000_000_000_000_000n);
  for (const invalid of [nigeria + ' then pay again', nigeria.replace('10.25', '10.251'), nigeria.replace('10.25', '101'),
    nigeria.replace(recipient, BOT), nigeria.replace(recipient, '0x' + '0'.repeat(40))]) {
    assert.throws(() => parseIntent(invalid));
  }
});

test('an explicit source token must match the corridor', () => {
  assert.throws(() => parseIntent(kenya.replace('USD', 'USDT')), /Kenya payouts require USDm, not USDT/);
  assert.throws(() => parseIntent(nigeria.replace('USD', 'USDm')), /Nigeria payouts require USDT, not USDm/);
  assert.equal(parseIntent(kenya.replace('USD', 'USDm')).route.sell.symbol, 'USDm');
  assert.equal(parseIntent(nigeria.replace('USD', 'USDT')).route.sell.symbol, 'USDT');
});

test('proposal preserves the quoted debit, enforces a floor and expires', () => {
  const intent = parseIntent(nigeria);
  const quote = demoQuote(intent, 0);
  assert.throws(() => propose(intent, quote, '20000', 1), /minimum/);
  assert.throws(() => propose(intent, quote, undefined, 60_000), /No usable quote/);
  const plan = propose(intent, quote, '14000', 1);
  assert.equal(terms(plan).debit, '10.25 USDT');
  assert.equal(terms(plan).minimumCredit, '14000 cNGN');
});

test('mainnet broadcasting needs an approved configuration and a non-sample recipient', () => {
  const intent = parseIntent(nigeria);
  const approved = { MAINNET_PAYOUTS: 'owner-approved', ATTRIBUTION_TAG: 'issued-code' };
  assert.throws(() => requireBroadcast('textile', intent, {}), /owner approval/);
  assert.throws(() => requireBroadcast('textile', parseIntent(SAMPLE), approved), /sample address/);
  assert.doesNotThrow(() => requireBroadcast('textile', intent, approved));
});

test('CLI emits an offline receipt explicitly labeled as a simulation', () => {
  const output = execFileSync(process.execPath, ['cli.js'], { encoding: 'utf8' });
  assert.match(output, /simulated payout/);
  assert.match(output, /"onchain": false/);
  assert.match(output, /INV-042/);
});

test('free-form CLI requests distinguish currency tokens from invoice IDs', () => {
  const command = `Pay 1 USDm to Kenya for INV-USDT-042 at ${recipient}`;
  const output = { output: [{ content: [{ type: 'output_text', text: command }] }] };
  const preload = `globalThis.fetch = async () => Response.json(${JSON.stringify(output)})`;
  const run = (currency) => spawnSync(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'cli.js',
    `Please settle invoice INV-USDT-042 in Kenya with 1 ${currency}, at ${recipient}`,
  ], { encoding: 'utf8', env: { ...process.env, OPENAI_API_KEY: 'test-stub' } });

  const valid = run('USDm');
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /"invoice": "INV-USDT-042"/);
  assert.match(valid.stdout, /"debit": "1 USDm"/);

  const mismatch = run('USDT');
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /Kenya payouts require USDm, not USDT/);
});

const quantities = { buyAmount: '14500000000', sellAmount: '10250000', takerPays: '10250000', feeAmount: '2050' };
const response = (data) => Response.json({ data });

test('Textile preview sends the Celo corridor and rejects a discrepant debit', async () => {
  const intent = parseIntent(nigeria);
  const quote = await textileQuote(intent, async (url, request) => {
    assert.match(url, /preview$/);
    assert.deepEqual(JSON.parse(request.body), {
      chainId: 42220, sellToken: intent.route.sell.address, buyToken: intent.route.buy.address, sellAmount: '10250000',
    });
    return response({ ...quantities, status: 'preview' });
  });
  assert.equal(quote.amountOut, 14_500_000_000n);
  await assert.rejects(textileQuote(intent, async () => response({ ...quantities, status: 'preview', takerPays: '10250001' })), /unexpected debit/);
});

test('Textile can round a 25.01 USDT request down by one base unit', async () => {
  const intent = parseIntent(nigeria.replace('10.25', '25.01'));
  const quote = await textileQuote(intent, async () => response({
    status: 'preview', sellAmount: '25009999', takerPays: '25009999', buyAmount: '36024859387', feeAmount: '5000',
  }));
  const proposal = terms(propose(intent, quote));
  assert.equal(proposal.debit, '25.009999 USDT');
  assert.equal(proposal.maximumDebit, '25.01 USDT');
});

function receipt(token, amount, to, from, transactionHash) {
  return { transactionHash, logs: [{
    address: token.address, data: encodeAbiParameters([{ type: 'uint256' }], [amount]),
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } }),
  }] };
}

test('Textile gas budget rejects a balance that can cover the swap but not the payout', async () => {
  const fees = { maxFeePerGas: 250_000_000_000n, maxPriorityFeePerGas: 2_500_000_000n };
  const swap = { to: reactor, data: '0x12345678' };
  const client = {
    async estimateGas(tx) { assert.equal(tx.data, '0x12345678abcd'); return 220_000n; },
    async estimateFeesPerGas() { return fees; },
    async getBalance() { return 60_000_000_000_000_000n; },
  };
  await assert.rejects(budgetTextileGas(client, swap, '0xabcd'), /need 0.085 CELO.*Bot has 0.06 CELO/);
  client.getBalance = async () => 85_000_000_000_000_000n;
  assert.deepEqual(await budgetTextileGas(client, swap, '0xabcd'), {
    swap: { ...fees, gas: 220_000n }, payout: { ...fees, gas: 120_000n },
  });
});

test('Textile approves the validated reactor, pays actual proceeds, and verifies the payout log', async () => {
  const intent = parseIntent(nigeria);
  const plan = propose(intent, demoQuote(intent), '14000');
  const amount = 14_500_000_000n;
  const steps = [];
  const swapGas = { gas: 222_000n, maxFeePerGas: 250_000_000_000n };
  const payoutGas = { ...swapGas, gas: 120_000n };
  const chain = {
    async approve(spender, amt) { steps.push('approve'); assert.equal(spender, reactor); assert.equal(amt, intent.amountIn - 1n); },
    async budgetTextileGas(tx) { steps.push('preflight'); assert.equal(tx.to, reactor); return { swap: swapGas, payout: payoutGas }; },
    async send(label, tx) { steps.push('swap'); assert.equal(tx.gas, swapGas.gas); return receipt(plan.route.buy, amount, BOT, reactor, 'swap-hash'); },
    async transfer(amt, to, gas) { steps.push('payout'); assert.equal(amt, amount); assert.deepEqual(gas, payoutGas); return receipt(plan.route.buy, amt, to, BOT, 'payout-hash'); },
  };
  const signer = { async signTypedData(proof) { assert.equal(proof.message.taker, BOT); return 'proof'; } };
  const fetcher = async (url, req) => {
    if (url.endsWith('/submit')) {
      steps.push('submit');
      assert.equal(req.headers['X-Rfq-Claim'], 'claim');
      assert.deepEqual(JSON.parse(req.body), { txHash: 'swap-hash' });
      return response({});
    }
    assert.equal(JSON.parse(req.body).takerProof.signature, 'proof');
    return response({
      status: 'quoted', rfqId: 'rfq_example', claimToken: 'claim',
      quote: { ...quantities, sellAmount: '10249999', takerPays: '10249999', reactor, taker: BOT, expiresAt: new Date(Date.now() + 10_000).toISOString() },
      transactions: { swap: { to: reactor, chainId: 42220, data: '0x12345678', value: '0' } },
    });
  };
  assert.deepEqual(await executeTextile(plan, chain, signer, assert.fail, fetcher), { amount, swapHash: 'swap-hash', payoutHash: 'payout-hash' });
  assert.deepEqual(steps, ['approve', 'preflight', 'swap', 'payout', 'submit']);
});

test('Mento sends directly to the recipient and enforces the approved floor in calldata', async () => {
  const intent = parseIntent(kenya);
  const plan = propose(intent, demoQuote(intent), '1000');
  plan.mento = { swap: { async prepareSwap() { return { routerRoutes: [], expectedAmountOut: plan.amountOut }; } } };
  const chain = {
    async approve(spender, amount) { assert.equal(amount, plan.amountIn); },
    async send(label, tx) {
      assert.equal(label, 'atomic swap and payout');
      assert.equal(BigInt(`0x${tx.data.slice(74, 138)}`), plan.floor);
      assert.equal(tx.data.slice(226, 266), recipient.slice(2));
      return receipt(plan.route.buy, plan.amountOut, recipient, reactor, 'atomic-hash');
    },
  };
  assert.deepEqual(await executeMento(plan, chain), { amount: plan.amountOut, payoutHash: 'atomic-hash' });
});
