import { toDataSuffix } from '@celo/attribution-tags';
import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, formatUnits, http, parseEventLogs } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { celo, celoSepolia } from 'viem/chains';
import { BOT, DEMO_RECIPIENT } from './agent.js';

export function botSigner(key) {
  if (!key || !/^(0x)?[0-9a-f]{64}$/i.test(key)) throw new Error('Provide PRIVATE_KEY using a secret store.');
  const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
  if (account.address !== BOT) throw new Error('PRIVATE_KEY does not match the configured Bot wallet.');
  return account;
}

export async function connect(route, rpcUrl, account, tag, report = () => {}) {
  const chain = route.chainId === celo.id ? celo : celoSepolia;
  const transport = http(rpcUrl, { retryCount: 0 });
  const client = createPublicClient({ chain, transport });
  if (await client.getChainId() !== route.chainId) throw new Error('RPC chain ID does not match the chosen route.');
  const wallet = account && createWalletClient({
    account, chain, transport, ...(tag ? { dataSuffix: toDataSuffix(tag) } : {}),
  });
  const read = (token, functionName, args) => client.readContract({ address: token.address, abi: erc20Abi, functionName, args });
  const balance = (token, holder = BOT) => read(token, 'balanceOf', [holder]);

  async function funding(amount) {
    const [gas, input] = await Promise.all([client.getBalance({ address: BOT }), balance(route.sell)]);
    if (gas === 0n || input < amount) {
      throw new Error(`Funding required: Bot has ${formatUnits(gas, 18)} CELO and ${formatUnits(input, route.sell.decimals)} ${route.sell.symbol}.`);
    }
  }

  async function send(label, tx) {
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n });
    report({ step: label, status: 'broadcast', hash });
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
    if (receipt.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
    return receipt;
  }

  async function approve(spender, amount) {
    const allowance = await read(route.sell, 'allowance', [BOT, spender]);
    if (allowance >= amount) return;
    async function set(value) {
      await send('approval', { to: route.sell.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, value] }) });
    }
    if (allowance > 0n) await set(0n);
    await set(amount);
  }

  async function transfer(amount, recipient) {
    return send('payout', {
      to: route.buy.address,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient, amount] }),
    });
  }
  return { client, funding, balance, approve, send, transfer };
}

export function received(receipt, token, recipient, from) {
  const logs = receipt.logs.filter(({ address }) => address.toLowerCase() === token.address.toLowerCase());
  return parseEventLogs({ logs, abi: erc20Abi, eventName: 'Transfer' })
    .filter(({ args }) => args.to === recipient && (from === undefined || args.from === from))
    .reduce((amount, { args }) => amount + args.value, 0n);
}

export function requireBroadcast(mode, plan, env) {
  if (plan.recipient === DEMO_RECIPIENT) throw new Error('Replace the sample address with the actual recipient before broadcasting.');
  if (mode === 'textile' && (env.MAINNET_PAYOUTS !== 'owner-approved' || !env.ATTRIBUTION_TAG)) {
    throw new Error('Mainnet requires owner approval and the Loops-issued ATTRIBUTION_TAG.');
  }
}
