import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { encodeFunctionData, getAddress, isHex, parseAbi, toHex } from 'viem';
import { BOT } from './agent.js';
import { received } from './chains.js';

const { Mento } = createRequire(import.meta.url)('@mento-protocol/mento-sdk');
const REACTOR = '0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3';
const ROUTER = '0xcf6cD45210b3ffE3cA28379C4683F1e60D0C2CCd';
const swapAbi = parseAbi([
  'struct Route { address from; address to; address factory; }',
  'function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, Route[] routes, address to, uint256 deadline) returns (uint256[])',
]);

function notExpired(expiresAt) {
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) throw new Error('Quote expired. Request a new quote; do not retry a submitted swap.');
}

export async function mentoQuote(intent, client) {
  const { chainId, sell, buy } = intent.route;
  const mento = await Mento.create(chainId, client);
  const path = await mento.routes.findRoute(sell.address, buy.address);
  const amountOut = await mento.quotes.getAmountOut(sell.address, buy.address, intent.amountIn, path);
  return { mento, path, amountOut, fee: null, expiresAt: Date.now() + 120_000 };
}

export async function executeMento(plan, chain) {
  const { sell, buy } = plan.route;
  notExpired(plan.expiresAt);
  const { routerRoutes, expectedAmountOut } = await plan.mento.swap.prepareSwap({
    tokenIn: sell.address, tokenOut: buy.address, amountIn: plan.amountIn, route: plan.path, slippageTolerance: 0,
  });
  if (expectedAmountOut < plan.floor) throw new Error('Refreshed Mento quote is below the approved minimum.');
  await chain.approve(ROUTER, plan.amountIn);
  notExpired(plan.expiresAt);
  const receipt = await chain.send('atomic swap and payout', {
    to: ROUTER,
    data: encodeFunctionData({
      abi: swapAbi, functionName: 'swapExactTokensForTokens',
      args: [plan.amountIn, plan.floor, routerRoutes, plan.recipient, BigInt(Math.floor(plan.expiresAt / 1000))],
    }),
  });
  const amount = received(receipt, buy, plan.recipient);
  if (amount < plan.floor) throw new Error(`Could not verify the payout in ${receipt.transactionHash}; do not rerun the invoice.`);
  return { amount, payoutHash: receipt.transactionHash };
}

async function textileRequest(endpoint, body, headers, fetcher) {
  const response = await fetcher(`https://api.textilecredit.com/v2/rfq/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(75_000),
  });
  if (!response.ok) throw new Error(`Textile ${endpoint.split('/').at(-1)} returned HTTP ${response.status}.`);
  return (await response.json()).data;
}

function rfqBody(intent) {
  const { chainId, sell, buy } = intent.route;
  return { chainId, sellToken: sell.address, buyToken: buy.address, sellAmount: intent.amountIn.toString() };
}

function quantities(data, amountIn) {
  const { buyAmount, feeAmount, takerPays, sellAmount } = data;
  if (![buyAmount, feeAmount, takerPays, sellAmount].every((s) => typeof s === 'string' && /^\d+$/.test(s))) {
    throw new Error('Textile quote returned invalid amounts or an unexpected debit.');
  }
  const [amountOut, fee, quotedDebit, quotedSell] = [buyAmount, feeAmount, takerPays, sellAmount].map(BigInt);
  if (amountOut === 0n || quotedSell === 0n || quotedSell > quotedDebit || quotedDebit > amountIn || fee >= quotedDebit) {
    throw new Error('Textile quote returned invalid amounts or an unexpected debit.');
  }
  return { amountOut, fee, quotedDebit };
}

export async function textileQuote(intent, fetcher = fetch) {
  const data = await textileRequest('preview', rfqBody(intent), {}, fetcher);
  if (data?.status !== 'preview') throw new Error('Textile did not return an indicative quote for this amount.');
  return { ...quantities(data, intent.amountIn), expiresAt: Date.now() + 60_000 };
}

async function firmTextile(plan, signer, fetcher) {
  const body = rfqBody(plan);
  const nonce = toHex(randomBytes(32));
  const issuedAt = Date.now();
  const signature = await signer.signTypedData({
    domain: { name: 'Textile Taker Control', version: '1', chainId: body.chainId },
    types: { TakerControl: [
      { name: 'taker', type: 'address' }, { name: 'chainId', type: 'uint256' },
      { name: 'nonce', type: 'bytes32' }, { name: 'issuedAt', type: 'uint256' },
    ] },
    primaryType: 'TakerControl',
    message: { taker: BOT, chainId: BigInt(body.chainId), nonce, issuedAt: BigInt(issuedAt) },
  });
  return textileRequest('request', { ...body, taker: BOT, takerProof: { nonce, issuedAt, signature } }, {}, fetcher);
}

export async function executeTextile(plan, chain, signer, report, fetcher = fetch) {
  notExpired(plan.expiresAt);
  const data = await firmTextile(plan, signer, fetcher);
  if (data?.status !== 'quoted') throw new Error('Textile did not return a firm quote.');
  const swap = data.transactions?.swap;
  const quote = data.quote;
  const { amountOut, quotedDebit } = quantities(quote, plan.amountIn);
  if (amountOut < plan.floor) throw new Error('Firm Textile quote is below the approved minimum.');
  if (!/^rfq_[a-z0-9_-]+$/i.test(data.rfqId) || !data.claimToken ||
      getAddress(quote.reactor) !== REACTOR || getAddress(quote.taker) !== BOT ||
      !swap || getAddress(swap.to) !== REACTOR || swap.chainId !== plan.route.chainId ||
      swap.value !== '0' || !isHex(swap.data) || !/^0x(?:[0-9a-f]{2}){4,}$/i.test(swap.data)) {
    throw new Error('Textile settlement transaction or claim did not match the expected corridor.');
  }
  const expiresAt = Math.min(Date.parse(quote.expiresAt), plan.expiresAt);
  notExpired(expiresAt);
  await chain.approve(REACTOR, quotedDebit);
  const swapTx = { to: REACTOR, data: swap.data };
  const budget = await chain.budgetTextileGas(swapTx);
  notExpired(expiresAt);
  const receipt = await chain.send('Textile conversion', { ...swapTx, ...budget.swap });
  const swapHash = receipt.transactionHash;
  const amount = received(receipt, plan.route.buy, BOT);
  if (amount < plan.floor) throw new Error(`Conversion ${swapHash} did not credit the approved minimum to the Bot. Reconcile before retrying.`);
  const payout = await chain.transfer(amount, plan.recipient, budget.payout);
  const payoutHash = payout.transactionHash;
  if (received(payout, plan.route.buy, plan.recipient, BOT) !== amount) {
    throw new Error(`Could not verify payout ${payoutHash}; do not rerun the invoice.`);
  }
  try {
    await textileRequest(`${data.rfqId}/submit`, { txHash: swapHash }, { 'X-Rfq-Claim': data.claimToken }, fetcher);
  } catch {
    report({ step: 'Textile reconciliation', status: 'notification failed; confirmed chain receipts are still valid', hash: swapHash });
  }
  return { amount, swapHash, payoutHash };
}
