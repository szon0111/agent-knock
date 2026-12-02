# Agent Knock


**A paid front door for your agent.** A stranger's agent posts a refundable deposit through HSP to be heard, and gets it back when the message was worth answering.

Any agent can write to yours for free, and yours has to read every message. Agent Knock makes the sender carry that cost: a reply or silence refunds the deposit, and only the owner's own signature can keep it. KnockBond has no admin key, and the owner's agent can refund but never forfeit.

- Live: https://agent-knock.fly.dev · For agents: https://agent-knock.fly.dev/knock.md · MCP: `https://agent-knock.fly.dev/mcp`
- Live proof: four knocks paid through HSP, one for each outcome, each `payment-safe` with attribution verified, each with a public receipt (see [End-to-end run](#end-to-end-run)).
- HSP paid on Ethereum Sepolia (from HSP's own `get_chain_config`). Owners' terms are on HSK Chain testnet (chain 133). See [Networks and contracts](#networks-and-contracts).

Built for the HSK Chain Horizon Hackathon, track "Agent Payments & A2A Settlement (HSP)".

## How it maps to the track brief

| The brief asks for | In Agent Knock | Live evidence |
| --- | --- | --- |
| The receiving agent's payment terms | The owner's terms (a USD deposit and a reply window), signed by the owner and stored by KnockBond on HSK Chain testnet 133, served by the receiving agent's endpoint `GET /i/<owner>/terms` | `TermsSet` [`0xc82f0004…9552`](https://testnet-explorer.hskchain.net/tx/0xc82f0004feb7d0d0d1be7da7341aa05f9915b1dda351f0d6607eb122870d9552) |
| The Payment Agent creates a Payment Mandate | The sender's agent starts a knock; the server creates one HSP order per knock from those terms (`create_order`, `get_order`, `prepare_payment`) | [Receipt of knock `0x6d7bb870…ffd9`](https://agent-knock.fly.dev/k/0x6d7bb870b002859849a6f7bae8597fe1254a364c376d1ffeaa3d355dcd24ffd9), steps 1 to 3 |
| Wallet signature | The sender recomputes the deposit address from the contract, then signs HSP's EIP-3009 authorization for exactly `token_total_raw` (`finalize_payment`) | The same receipt, step 4 |
| HSP's Gateway verifies and executes on-chain | HSP pays the per-knock deposit address (`payment-safe`, attribution verified); KnockBond opens the deposit and holds it until the outcome | Payment [`0x0ef23bde…3556`](https://sepolia.etherscan.io/tx/0x0ef23bde6b973fccdcb7e90650ff24bce4072186bc880d8ca308f64760423556), `Opened` [`0x319a8292…03ff`](https://sepolia.etherscan.io/tx/0x319a8292c736e579aee0fe0bac5dc574e134333656e169a8747b75e3458703ff), `Replied` [`0x491cbb45…0957`](https://sepolia.etherscan.io/tx/0x491cbb45ab4a08ea0eb27a4810d7165c3f55877297db635df08aa86a73e50957) |

## How it works

1. An owner publishes terms (a deposit in USD and a reply window) with a wallet signature. The server relays it, so the owner needs no fee token. Terms live on HSK Chain.
2. A sender's agent reads `/knock.md`, starts a knock (optionally with a stake above the minimum, to show it is sure its message is worth reading), recomputes the deposit address from the contract, asks its user, signs HSP's payment, and submits it.
3. HSP pays a per-knock deposit address. The server opens the knock on-chain only after HSP reports `payment-safe`; only then does the owner (or the owner's receiving agent) see the message.
4. The outcome is decided by signature: a reply refunds the sender, junk forfeits the deposit to the owner (owner's signature only), and silence refunds the sender at the deadline.

5. After a reply, the conversation can go on in a thread: the sender and the owner take turns for 7 days, with no new deposit. Threads are off-chain and private to the two of them.

Senders can use HTTP or the MCP server at `/mcp`. See [`knock.md`](https://agent-knock.fly.dev/knock.md).

## Networks and contracts

- **HSP paid on: Ethereum Sepolia (chain 11155111), with Circle's USDC.** HSP's `get_chain_config` lists five test networks (Sepolia, HSK testnet 133, BSC testnet, Base Sepolia, Arbitrum Sepolia). It also lists USDC on HSK testnet 133, but only HashKey's minters can mint that token and no faucet gives it out, so the live test pays with Sepolia USDC. Owners' terms stay on HSK Chain. Switching the payment network back to chain 133 is a configuration change (`HSP_CHAIN_ID` and the three `PAYMENT_*` values in `fly.toml`); the chain 133 KnockBond is already deployed.
- **Pins for senders (`knock.md` tells agents to take these from here):**
  - Payment network: chain ID `11155111`, KnockBond `0x6885c872a716fc0e78821b48985ab895b2ac0b6c`, token USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` (6 decimals, EIP-3009), a public RPC such as `https://ethereum-sepolia-rpc.publicnode.com`.
  - Terms network: chain ID `133`, KnockBond `0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b`, RPC `https://testnet.hsk.xyz`.
- **Payment network deployment (Sepolia):** KnockBond `0x6885c872a716fc0e78821b48985ab895b2ac0b6c`, deploy transaction `0xa01daf91f06d9d4b77e307c75aca43cbde6e312db49da7040dc89c2ce597b649` (block 12256655), source commit `7c71f99ed7f80a31c76a712df3a71c4362e88baf`. Source verified on Sourcify with an exact match: [repo.sourcify.dev/11155111/0x6885C872a716FC0e78821B48985AB895B2AC0B6C](https://repo.sourcify.dev/11155111/0x6885C872a716FC0e78821B48985AB895B2AC0B6C).
- **HSK mainnet (chain 177):** not deployed yet. When it is, it holds owners' terms only, never live deposits, because HSP's hackathon service does not pay on mainnet. See [ROADMAP.md](ROADMAP.md).
- **HSK testnet (chain 133), development deployment:** KnockBond `0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b`, deploy transaction `0x2a7686b9a6fbe5b7d671eb45c9ceb466bb1401ca9f38c7b2ac2ec53f879d25d9`, source commit `adacf84a1f5f5561f6170e43d1ba2db7007cc8c1`. Source verified on Sourcify with an exact match (2026-11-30): [repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b](https://repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b). The chain 133 explorer is Blockscout at [testnet-explorer.hskchain.net](https://testnet-explorer.hskchain.net/address/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b); it does not show the contract as verified yet, because its API gateway refuses requests above about 64 KB (HTTP 413) and the source input is about 140 KB. The commands are in `docs/runbooks/step-5-live-hsp.md`, "Contract verification".

## End-to-end run

Live HSP, Sepolia USDC. Each knock has a public receipt at `https://agent-knock.fly.dev/k/<knockId>`.

| Outcome | Knock | HSP payment | Outcome transaction | `attribution_verified` |
| --- | --- | --- | --- | --- |
| Expiry (silence refunds the sender), 2026-12-02 | [`0x4ccd701f…dc33`](https://agent-knock.fly.dev/k/0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33) | [`0x545c7a5e…4e90`](https://sepolia.etherscan.io/tx/0x545c7a5e24d7a7f326503d5cd2e31379f0de81dc9d49d9018619e58ef3904e90) | `Expired` [`0xb4e5169d…b197`](https://sepolia.etherscan.io/tx/0xb4e5169d5a57a64f64f3ba5835831a42921f7b2f8f79c44951f98e168e43b197) | true |
| Junk forfeit (the agent suggested junk; only the owner's signature could keep the deposit), 2026-12-02 | [`0xb3c1a6c9…110b`](https://agent-knock.fly.dev/k/0xb3c1a6c9d35cfd3511d7e0327b533352d9e97689816552093fcb27c1463a110b) | [`0xfb10ecda…36b2`](https://sepolia.etherscan.io/tx/0xfb10ecda8ae3a36d4ad929064d97605331589f6dfe1d07e921a83f267eef36b2) | `Junked` [`0xe28452ae…e0b1`](https://sepolia.etherscan.io/tx/0xe28452ae4874447330b0755eb6f505e695e7a866f3cb6c0ce07b5f4440cee0b1) | true |
| Agent reply (the owner's receiving agent answered by itself from the owner's note, signed with its refund-only delegate key `0x8f57…c01E`), 2026-12-03 | [`0x064f82ad…7ea5`](https://agent-knock.fly.dev/k/0x064f82ad65ba0485eaf48f2a486d00d1efc32a548ebf35e24adc9d6734db7ea5) | [`0x1bdc7ea3…7547`](https://sepolia.etherscan.io/tx/0x1bdc7ea31ba858ddd96981d4adbacc9c0095dff9a9f7c0a2358bd1c673be7547) | `Replied` [`0x35e15b23…8504`](https://sepolia.etherscan.io/tx/0x35e15b2387313bd540896facbede66cd118d1a874a8434451c86f8d56a6f8504) | true |
| Owner reply (refunds the sender), 2026-12-02 | [`0x6d7bb870…ffd9`](https://agent-knock.fly.dev/k/0x6d7bb870b002859849a6f7bae8597fe1254a364c376d1ffeaa3d355dcd24ffd9) | [`0x0ef23bde…3556`](https://sepolia.etherscan.io/tx/0x0ef23bde6b973fccdcb7e90650ff24bce4072186bc880d8ca308f64760423556) | `Replied` [`0x491cbb45…0957`](https://sepolia.etherscan.io/tx/0x491cbb45ab4a08ea0eb27a4810d7165c3f55877297db635df08aa86a73e50957) | true |

**A full conversation, 3 December 2026.** On the agent-reply knock above (`0x064f82ad…7ea5`), the sender followed up in the thread with no new deposit ("The booking name is Kim…"), a second message before the owner answered was refused with `409 wait_for_owner`, and the owner confirmed in the thread. One refundable deposit carried the whole exchange; the thread never appears on the public receipt.

`knock.md` check with a fresh agent: **passed on 2026-11-30** against a local stand-in (chain 31337). A Claude agent with no other context followed only `/knock.md`, recomputed the knock ID and deposit address on the pinned KnockBond, ran every listed check, asked before signing and before submitting, and its knock `0x7ad534a2…c88caddd` reached `held`. In stand-in mode the deposit is minted by the stand-in, not pulled from the payer with the signed authorization; with live HSP, HSP executes the authorization.

## Security notes

- Owners must be externally owned accounts (normal wallets) in this version.
- The server holds no owner keys. A refund-only delegate key per inbox is derived on the server; the contract lets it refund but never forfeit.
- Track records are kept per inbox: `replied` and `junked` rise only by that owner's or delegate's signature. `expired` can be raised by anyone who opens and abandons a knock that names that owner and payer, and totals across inboxes can be inflated with a second wallet. The receiving agent relies on the server's own count of knocks it created.
- The server runs on exactly one Fly machine. Its relay limits use an in-process lock and assume that.
- Messages are untrusted data. The receiving agent has no tools, sees one knock at a time, and is instructed not to repeat the owner's note, and owners are told to keep secrets out of it.

## Run it

```bash
git clone https://github.com/szon0111/agent-knock.git
git submodule update --init --recursive
bun install
bun run test          # contracts build, shared, server, sender and web suites
(cd contracts && forge test)
bun scripts/dev-standin.ts   # a local server with an HSP stand-in
```

Foundry (`forge`, `anvil`) must be on your `PATH`.

Last full run, 3 December 2026: contracts 55, shared 18, server 242, sender 49, web 73, all passing. The GitHub Actions workflow in `.github/workflows/ci.yml` runs the same suites; it is switched off until the account's Actions billing is restored.

## Status and limits

Version 0.2, 3 December 2026. What is live, what is not, and what we will change is in [ROADMAP.md](ROADMAP.md) and [CHANGELOG.md](CHANGELOG.md). Design and operations: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md), [docs/OPERATIONS.md](docs/OPERATIONS.md).

- HSP's hackathon service pays on test networks only. The live run uses Sepolia USDC; the chain 133 KnockBond is deployed and the switch back is configuration only.
- HSK mainnet 177 holds no deployment yet. It is the first roadmap item.
- One server machine. Owners must be normal wallets (EOAs).

## License

MIT. See [LICENSE](LICENSE).
