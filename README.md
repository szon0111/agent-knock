# Agent Knock

**A paid front door for your agent:** a stranger's agent posts a deposit to be heard, and gets it back when the message was worth answering.

Built for the HSK Chain Horizon Hackathon, track "Agent Payments & A2A Settlement (HSP)".

## How it maps to the track brief

| The brief asks for | In Agent Knock | Transaction |
| --- | --- | --- |
| The receiving agent's payment terms | The owner's terms on HSK mainnet, served by the receiving agent's endpoint | TODO (step 11) |
| The Payment Agent creates a Payment Mandate | The sender's agent starts a knock; the HSP order and mandate are built from those terms | TODO (step 11) |
| Wallet signature | The sender signs HSP's EIP-712 data, after checking the deposit address | TODO (step 11) |
| HSP's Gateway verifies and executes on-chain | The Gateway pays the deposit address; the contract holds it until the outcome | TODO (step 11) |

## How it works

1. An owner publishes terms (a deposit in USD and a reply window) with a wallet signature. The server relays it, so the owner needs no fee token.
2. A sender's agent reads `/knock.md`, starts a knock, recomputes the deposit address from the contract, asks its user, signs HSP's payment, and submits it.
3. HSP pays a per-knock deposit address. The server opens the knock on-chain only after HSP reports `payment-safe`; only then does the owner (or the owner's receiving agent) see the message.
4. The outcome is decided by signature: a reply refunds the sender, junk forfeits the deposit to the owner (owner's signature only), and silence refunds the sender at the deadline.

Senders can use HTTP or the MCP server at `/mcp`. See [`knock.md`](https://agent-knock.fly.dev/knock.md).

## Networks and contracts

- **HSP paid on:** TODO (step 11): the network that `get_chain_config` returned.
- **HSK mainnet (chain 177) holds owners' terms only, never live deposits.** Address: TODO (step 11), verified on the explorer.
- **Payment network:** KnockBond TODO (step 11), verified on the explorer.
- **HSK testnet (chain 133), development deployment:** KnockBond `0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b`, deploy transaction `0x2a7686b9a6fbe5b7d671eb45c9ceb466bb1401ca9f38c7b2ac2ec53f879d25d9`, source commit `246b71240820b9d01098714db7674298f3e164e3`. Source verified on Sourcify with an exact match (2026-11-30): [repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b](https://repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b). The chain 133 explorer is Blockscout at [testnet-explorer.hskchain.net](https://testnet-explorer.hskchain.net/address/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b); it does not show the contract as verified yet, because its API gateway refuses requests above about 64 KB (HTTP 413) and the source input is about 140 KB. The commands are in `docs/runbooks/step-5-live-hsp.md`, "Contract verification".

## End-to-end run

TODO (step 11): one line per outcome (agent reply, junk forfeit, owner reply, expiry) with its transaction hash and `attribution_verified`.

`knock.md` check with a fresh agent: **passed on 2026-11-30** against a local stand-in (chain 31337). A Claude agent with no other context followed only `/knock.md`, recomputed the knock ID and deposit address on the pinned KnockBond, ran every listed check, asked before signing and before submitting, and its knock `0x7ad534a2…c88caddd` reached `held`. In stand-in mode the deposit is minted by the stand-in, not pulled from the payer with the signed authorization; with live HSP, HSP executes the authorization.

## Security notes

- Owners must be externally owned accounts (normal wallets) in this version.
- The server holds no owner keys. A refund-only delegate key per inbox is derived on the server; the contract lets it refund but never forfeit.
- Track records are kept per inbox: `replied` and `junked` rise only by that owner's or delegate's signature. `expired` can be raised by anyone who opens and abandons a knock that names that owner and payer, and totals across inboxes can be inflated with a second wallet. The receiving agent relies on the server's own count of knocks it created.
- The server runs on exactly one Fly machine. Its relay limits use an in-process lock and assume that.
- Messages are untrusted data. The receiving agent has no tools, sees one knock at a time, and is instructed not to repeat the owner's note, and owners are told to keep secrets out of it.

## Run it

```bash
git clone <this repository>
git submodule update --init --recursive
bun install
bun run test          # contracts build, shared, server, sender and web suites
(cd contracts && forge test)
bun scripts/dev-standin.ts   # a local server with an HSP stand-in
```

Foundry (`forge`, `anvil`) must be on your `PATH`.

## If HSP stayed a stand-in

TODO (step 11): delete this section if the run used live HSP. Otherwise, replace it with: "HSP access was not available in time. The end-to-end run used a labelled local stand-in of HSP's eight tools on HSK testnet 133. No HSP transaction hashes or attribution results are shown, because none exist."

## Roadmap

- Contact lists whose members skip the deposit.
- Verified senders through NexaID.
- Deposits on HSK mainnet.
- Deposit amounts that follow a sender's track record.

## License

MIT. See [LICENSE](LICENSE).
