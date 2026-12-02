# Roadmap

Where Agent Knock goes after the HSK Chain Horizon Hackathon. Items are ordered. Nothing here is built yet unless it says so.

## Next: HSK mainnet

1. **Terms on HSK mainnet (chain 177).** Deploy KnockBond on 177 (no constructor arguments, no admin), verify it on Sourcify and Blockscout, and move owners' terms there. The server and web app already take the terms chain from configuration (`TERMS_CHAIN_ID`, `TERMS_RPC_URL`, `TERMS_CONTRACT`).
2. **Deposits on HSK Chain when HSP pays there.** The payment network comes from HSP's `get_chain_config`. When HSP lists HSK mainnet, or provides USDC on HSK testnet 133, switching is configuration only: `HSP_CHAIN_ID` and the three `PAYMENT_*` values. KnockBond is already deployed on chain 133.

## Then: product

3. **The receiving agent answers in threads.** Threads shipped in v0.2 (owner and sender take turns for 7 days after a reply). Next, the owner's agent answers routine follow-ups, with the same guards as the first message, re-tested for a conversation.
4. **Contact lists.** Owners mark trusted senders who skip the deposit.
5. **Verified senders through NexaID.** A lower deposit for verified agents.
6. **Deposits that follow track records.** KnockBond already keeps per-inbox counters (`recordOf`: replied, junked, expired). A future contract version can price a knock from them; v0.2 deliberately does not act on them.
7. **A published sender SDK.** `agents/sender` already exports the knock flow and every pre-signature check as a library; publish it to npm with versioned releases.

## Hardening

8. **More than one server machine.** Move the relay caps from an in-process lock to a database lock, then run two machines.
9. **Contract-wallet owners (ERC-1271).** v0.2 supports normal wallets only.
10. **Payer-side HSP calls.** Today the server relays `finalize_payment` and `submit_payment`; let a sender call HSP directly once HSP's allowlist permits it.
11. **Monitoring and alerts** on `/api/health`: relayer balance, HSP reachability, knocks stuck in `submitted`.

## Known limits in v0.2

See [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md), "Known limits".
