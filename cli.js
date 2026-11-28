import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { formatUnits } from 'viem';
import { BOT, COMMAND, SAMPLE, assertSourceCurrency, demoQuote, parseIntent, propose, terms } from './agent.js';
import { botSigner, connect, requireBroadcast } from './chains.js';
import { executeMento, executeTextile, mentoQuote, textileQuote } from './providers.js';

const write = (message) => console.log(JSON.stringify(message, null, 2));

async function understand(input, env) {
  try { return parseIntent(input); } catch (error) {
    if (!(error instanceof SyntaxError) || !env.OPENAI_API_KEY) throw error;
  }
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || 'gpt-4.1-mini', store: false, max_output_tokens: 128,
      instructions: `Return only a payout command in this format: "${COMMAND}". Preserve the exact amount, source currency, country, invoice ID and address specified. Never invent a field. If ambiguous, return INVALID.`,
      input,
    }),
  });
  if (!response.ok) throw new Error(`Intent model unavailable (HTTP ${response.status}). Use: ${COMMAND}`);
  const data = await response.json();
  const command = data.output?.flatMap((item) => item.content ?? [])
    .filter((item) => item.type === 'output_text').map((item) => item.text).join('');
  const intent = parseIntent(command ?? '');
  for (const [, currency] of input.matchAll(/(?<![\p{L}\p{N}_-])(USDT|USDm)(?![\p{L}\p{N}_-])/giu)) {
    assertSourceCurrency(intent.route, currency);
  }
  if (!input.toLowerCase().includes(intent.recipient.toLowerCase())) throw new Error('The recipient must appear explicitly in your request.');
  return intent;
}

async function main(env) {
  if (existsSync('.env')) loadEnvFile();
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' }, sepolia: { type: 'boolean' }, textile: { type: 'boolean' },
      broadcast: { type: 'boolean' }, minimum: { type: 'string' }, status: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(`Usage: npm start -- [--sepolia | --textile] [--minimum local-amount] [--broadcast | --status] ["${COMMAND}"]\nWithout flags, run a simulation. Live modes quote only unless --broadcast is chosen and confirmed.`);
    return;
  }
  if ((values.sepolia && values.textile) || positionals.length > 1 || (values.broadcast && values.status)) {
    throw new Error('Choose one live mode, one operation, and put the payment request in quotes.');
  }
  const mode = values.sepolia ? 'sepolia' : values.textile ? 'textile' : 'demo';
  if (mode === 'demo' && (values.broadcast || values.status)) throw new Error('A live operation requires --sepolia or --textile.');
  if (values.broadcast && !process.stdin.isTTY) throw new Error('Broadcast requires interactively reviewing and confirming the payout.');
  const intent = await understand(positionals[0] ?? SAMPLE, env);
  if (mode !== 'demo' && intent.route.country !== (mode === 'textile' ? 'Nigeria' : 'Kenya')) {
    throw new Error('Use Nigeria for Textile FX on mainnet and Kenya for Mento on Celo Sepolia.');
  }
  if (values.broadcast) requireBroadcast(mode, intent, env);
  const signer = values.broadcast ? botSigner(env.PRIVATE_KEY) : undefined;
  const rpc = mode === 'sepolia' ? env.CELO_SEPOLIA_RPC_URL : env.CELO_MAINNET_RPC_URL;
  const chain = mode === 'sepolia' || values.broadcast || values.status
    ? await connect(intent.route, rpc, signer, env.ATTRIBUTION_TAG, write) : undefined;
  if (values.status) {
    await chain.funding(intent.amountIn);
    write({ status: 'funded', wallet: BOT, chainId: intent.route.chainId });
    return;
  }
  const quote = mode === 'demo' ? demoQuote(intent)
    : mode === 'sepolia' ? await mentoQuote(intent, chain.client) : await textileQuote(intent);
  const plan = propose(intent, quote, values.minimum);
  write({ mode: mode === 'demo' ? 'simulation; no network or wallet action' : mode, wallet: BOT, ...terms(plan) });
  if (mode === 'demo') {
    write({ status: 'simulated payout', invoice: plan.invoice, recipient: plan.recipient, amount: terms(plan).estimatedCredit, onchain: false });
    return;
  }
  if (!values.broadcast) return;
  await chain.funding(plan.amountIn);
  const confirmation = `PAY ${plan.invoice}`;
  const line = createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try { answer = await line.question(`Type "${confirmation}" to authorize these terms: `); } finally { line.close(); }
  if (answer !== confirmation) throw new Error('Cancelled; no transactions sent.');
  const { amount, swapHash, payoutHash } = mode === 'textile'
    ? await executeTextile(plan, chain, signer, write) : await executeMento(plan, chain);
  const explorer = mode === 'textile' ? 'https://celoscan.io/tx/' : 'https://celo-sepolia.blockscout.com/tx/';
  write({
    status: 'confirmed', invoice: plan.invoice, recipient: plan.recipient,
    amount: `${formatUnits(amount, plan.route.buy.decimals)} ${plan.route.buy.symbol}`,
    swap: swapHash && explorer + swapHash, payout: explorer + payoutHash,
  });
}

main(process.env).catch((error) => {
  console.error(error.shortMessage ?? error.message);
  process.exitCode = 1;
});
