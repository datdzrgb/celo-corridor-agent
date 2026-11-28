# Corridor Agent

A Celo payout agent for small businesses paying freelance invoices. The sender holds dollar stablecoins; the freelancer receives their own local stablecoin. The agent interprets a payment request, quotes the conversion, checks the amount and minimum payout, asks for approval before any live spend, and returns a receipt based on the recipient's onchain transfer. This is an onchain wallet payout, not a bank transfer or fiat off-ramp.

## Try it

Use Node.js 22+ and install with `npm ci`.

```sh
npm start
npm start -- --minimum 14000 'Pay 10 USD to Nigeria for INV-042 at 0x1111111111111111111111111111111111111111'
npm test
```

The default offline demo simulates a Textile invoice payout. It returns an explicitly simulated receipt, without calling a wallet, model, exchange, or chain. The sample address is intentionally blocked from live broadcast. The command form works without an AI key: `Pay <amount> USD to <Nigeria|Kenya> for <invoice-id> at <EVM-address>`. Use `USD` to select the corridor's dollar token, or name it explicitly: `USDT` for Nigeria and `USDm` for Kenya. If you configure `OPENAI_API_KEY`, more flexible phrasing is normalized by an OpenAI model; the model never receives wallet secrets and cannot send transactions. Noncanonical payment prompts are sent to OpenAI when that option is enabled. Always review the debit, invoice, network, recipient and minimum credit before confirming.

### Get real quotes without spending

```sh
npm start -- --textile
npm start -- --sepolia 'Pay 1 USD to Kenya for TEST-001 at 0x1111111111111111111111111111111111111111'
```

| Mode | Route | Execution |
| --- | --- | --- |
| `--textile` | Celo mainnet: USDT → cNGN, Textile FX RFQ | Firm quote and tagged conversion, then a tagged payout of the verified proceeds |
| `--sepolia` | Celo Sepolia: USDm (cUSD) → KESm (cKES), Mento | Swap sends the output directly to the recipient with the approved onchain minimum |

Textile's sandbox operates on BSC testnet and Base Sepolia, not on Celo Sepolia. The Mento route verifies the Celo testnet path but **does not count for the Textile track**. Alfajores is retired. Use [Celo Sepolia](https://docs.celo.org/learn/network/overview) (chain ID `11142220`). Mento market availability can change.

### Broadcast a Sepolia payout

1. Fund the configured Bot wallet `0xE699f05A68227afa08b3572A8a7A6A5Dcf06a046` with Sepolia CELO for gas and USDm for the swap. The [Celo faucet](https://faucet.celo.org/celo-sepolia) sends CELO and requires CAPTCHA or authenticated API access; obtain Sepolia USDm from a funded testnet wallet or by swapping Sepolia CELO for USDm. The mainnet assets are not interchangeable with these test tokens.
2. In an interactive terminal, provide the matching `PRIVATE_KEY` from a secret store and set `RECIPIENT` to a testnet wallet you control. The script rejects a mismatched key; quote and status modes need no key.

   ```sh
   npm start -- --sepolia --status "Pay 1 USD to Kenya for TEST-001 at ${RECIPIENT}"
   npm start -- --sepolia --broadcast "Pay 1 USD to Kenya for TEST-001 at ${RECIPIENT}"
   ```

3. Compare the quote with the intended terms and type `PAY TEST-001` to approve. On confirmation the CLI prints the explorer receipt. If a hash has already been printed and the CLI stops, inspect the hash before retrying; the invoice label is not an onchain idempotency key.

### Mainnet only after owner approval

Keep `MAINNET_PAYOUTS` unset until the owner expressly approves spending. After approval, set it to `owner-approved`, set `ATTRIBUTION_TAG` to the exact Loops-issued code, fund CELO and USDT, and supply the matching Bot secret. Use `--textile --broadcast` in an interactive terminal with an actual recipient, e.g. `"Pay 1 USD to Nigeria for INV-042 at ${RECIPIENT}"`. The CLI also requires per-invoice confirmation. It will not broadcast untagged on mainnet. No Textile API key is needed: the firm quote uses a wallet proof that does not itself authorize a transfer. The CLI holds no invoice ledger; do not run simultaneous payouts from this wallet.

Textile settlement and the recipient transfer are separate transactions. If the first transaction succeeds but the payout fails, the converted cNGN remains in the Bot wallet; reconcile the recorded hash and arrange a transfer of those proceeds rather than submitting another conversion. The CLI never automatically retries transactions. The submitted onchain receipts, not the Textile notification response, establish payout. Gas is separate from the quoted conversion fee. By default the minimum is 99.5% of the preview; `--minimum` sets an explicit minimum local amount.

## Owner checklist — Loops House

The [organizer's rules and track page](https://www.loops.house/agents-open-for-business) are authoritative; [Web3Voyager](https://web3voyager.com/event/agents-open-for-business) is an event listing. Submissions close **December 7, 2026 at 09:00 GMT**. Registration, submission, and spending real funds need separate owner approval. None is performed by installing or running the demo.

1. **Enroll:** approve enrollment and provide/create the Loops House account to use. Sign in from [Enroll now](https://www.loops.house/login?next=%2Fagents-open-for-business%2Fenroll) and select **Stablecoin Corridors | Textile FX**. Supply the public GitHub repo URL (it must be public at registration and reachable at judging), the agent wallet, and the prize payout address (prizes are paid in CELO). The public rules also say to follow [@Celo](https://x.com/Celo) and [@CeloDevs](https://x.com/CeloDevs). Save the attribution code issued on enrollment **before the first counted transaction**. The authenticated form is not publicly visible; check it for any additional team/contact fields. No x402 PayTo address is needed for this entry because it is not an x402 seller.
2. **Register identity and fund only with approval:** [register the agent's ERC-8004 identity](https://docs.celo.org/build-on-celo/build-with-ai/8004) on Celo mainnet from the payout agent wallet, add it to the Loops entry, and record its chain/registry/token ID. Self Agent ID is recommended, not mandatory for this track. Provide/approve CELO for gas and a capped USDT amount for at least one real payout (Textile's published mainnet RFQ floor is about $1). The organizer links separate **mainnet** faucets for CELO and USDT; the tiny USDT faucet allocation is not enough for a $1 trade by itself.
3. **Name and engage a real recipient:** provide the name of a willing person/business outside the team, the job or invoice, permission to name them, and their verified Celo cNGN address. Fund neither this person's wallet nor test usage from the team or the team's main funder if you want it counted as independent traction. A bounty-eligible run needs at least one tagged Textile FX conversion on Celo mainnet in the product flow and a local stablecoin payout to someone outside the team. Arbitrage, self-trading, and acting as a Textile maker do not count.
4. **Submit after approval:** open the registered entry in Loops House before the deadline. Prepare the public GitHub link, an explanation of the job solved for the named recipient, tagged conversion and payout explorer links, agent identity, and an explanation of where users and volume came from. Include a runnable demo and optionally a short demo video. The organizer's public page does not specify a required video format, a custom deployed contract, or all fields behind the login; this entry uses existing contracts, and the authenticated Loops form must be checked for its exact upload fields before submitting.

Judges score **quality of execution, clear value proposition, initial traction with tagged onchain activity, and a named user with a real job done**, equally weighted (25% each). Celo DevRel shortlists using onchain data and the public repo; Textile and Celo Core Co. judge this track. Repo code must be written during the hackathon (from November 20). Testnet demonstrations and placeholder recipients qualify for no mainnet activity credit.

**References:** [Textile RFQ v2](https://fx-docs.textilecredit.com/api/v2/rfq.html) · [Textile testnets](https://fx-docs.textilecredit.com/testnet.html) · [Mento deployments](https://docs.mento.org/mento-v3/build/deployments/addresses) · [ERC-8021 attribution](https://github.com/celo-org/attribution-tags/blob/main/BUILDERS.md)
