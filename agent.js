import { formatUnits, getAddress, isAddress, parseUnits, zeroAddress } from 'viem';

export const BOT = getAddress('0xe699f05a68227afa08b3572a8a7a6a5dcf06a046');
export const DEMO_RECIPIENT = '0x1111111111111111111111111111111111111111';
export const SAMPLE = `Pay 10 USD to Nigeria for invoice INV-042 at ${DEMO_RECIPIENT}`;
export const COMMAND = 'Pay <amount> <USD|USDT|USDm> to <Nigeria|Kenya> for <invoice-id> at <EVM-address>';
export const routes = {
  textile: {
    country: 'Nigeria', provider: 'Textile FX', chainId: 42220,
    sell: { symbol: 'USDT', decimals: 6, address: '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e' },
    buy: { symbol: 'cNGN', decimals: 6, address: '0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f' },
  },
  sepolia: {
    country: 'Kenya', provider: 'Mento', chainId: 11142220,
    sell: { symbol: 'USDm', decimals: 18, address: '0xdE9e4C3ce781b4bA68120d6261cbad65ce0aB00b' },
    buy: { symbol: 'KESm', decimals: 18, address: '0xC7e4635651E3e3Af82b61d3E23c159438daE3BbF' },
  },
};

export function assertSourceCurrency(route, currency) {
  const code = currency.toUpperCase();
  if (code !== 'USD' && code !== route.sell.symbol.toUpperCase()) {
    throw new Error(`${route.country} payouts require ${route.sell.symbol}, not ${currency}.`);
  }
}

export function parseIntent(input) {
  const parts = /^(?:please\s+)?(?:pay|send)\s+([0-9]{1,3}(?:\.[0-9]{1,2})?)\s*(USD|USDT|USDm)\s+to\s+(Nigeria|Kenya)\s+for\s+(?:invoice\s+)?([A-Z0-9][A-Z0-9_-]{0,39})\s+at\s+(0x[0-9a-f]{40})$/i.exec(input.trim());
  if (!parts) throw new SyntaxError(`Use: ${COMMAND}`);
  const [, amount, currency, country, invoice, address] = parts;
  const route = Object.values(routes).find((item) => item.country.toLowerCase() === country.toLowerCase());
  assertSourceCurrency(route, currency);
  if (Number(amount) < 1 || Number(amount) > 100) throw new Error('Payouts must be between 1 and 100 USD.');
  if (!isAddress(address)) throw new Error('The recipient address is invalid.');
  const recipient = getAddress(address);
  if (recipient === zeroAddress || recipient === BOT) throw new Error('Use a nonzero wallet other than the payout wallet.');
  return { route, amountIn: parseUnits(amount, route.sell.decimals), invoice, recipient };
}

export function propose(intent, quote, minimum, now = Date.now()) {
  const { buy } = intent.route;
  if (quote.amountOut <= 0n || quote.expiresAt <= now) throw new Error('No usable quote.');
  if (minimum !== undefined && !/^\d{1,10}(?:\.\d{1,6})?$/.test(minimum)) {
    throw new Error('Minimum payout must be a positive decimal (up to six fractional digits).');
  }
  const floor = minimum === undefined ? quote.amountOut * 995n / 1000n : parseUnits(minimum, buy.decimals);
  if (floor === 0n || floor > quote.amountOut) throw new Error('Quote does not meet the minimum payout.');
  return { ...intent, ...quote, floor };
}

export function demoQuote(intent, now = Date.now()) {
  const { country } = intent.route;
  const fee = country === 'Nigeria' ? intent.amountIn * 20n / 100_000n : null;
  return {
    amountOut: (intent.amountIn - (fee ?? 0n)) * (country === 'Nigeria' ? 1440n : 129n),
    fee, expiresAt: now + 60_000,
  };
}

export function terms(plan) {
  const { sell, buy, provider } = plan.route;
  const debit = plan.quotedDebit ?? plan.amountIn;
  const rate = plan.amountOut * 10n ** BigInt(sell.decimals + 4) / (debit * 10n ** BigInt(buy.decimals));
  return {
    invoice: plan.invoice, recipient: plan.recipient, provider,
    debit: `${formatUnits(debit, sell.decimals)} ${sell.symbol}`,
    ...(debit !== plan.amountIn && { maximumDebit: `${formatUnits(plan.amountIn, sell.decimals)} ${sell.symbol}` }),
    estimatedCredit: `${formatUnits(plan.amountOut, buy.decimals)} ${buy.symbol}`,
    minimumCredit: `${formatUnits(plan.floor, buy.decimals)} ${buy.symbol}`,
    effectiveRate: `${formatUnits(rate, 4)} ${buy.symbol}/${sell.symbol}`,
    providerFee: plan.fee === null ? 'Not separately quoted; included in output' : `${formatUnits(plan.fee, sell.decimals)} ${sell.symbol}`,
    gas: 'Network fees are separate and paid in CELO.',
    reviewBy: new Date(plan.expiresAt).toISOString(),
  };
}
