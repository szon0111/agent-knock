# Changelog

## 0.2.0, 3 December 2026

First release with live HSP payments.

### Added
- Live HSP integration over MCP: `get_chain_config`, `create_order`, `get_order` (before signing), `prepare_payment`, `finalize_payment`, `submit_payment`, `query_payment`. Field names come from HSP's live tool schemas (1 December 2026).
- Payment network chosen from HSP's `get_chain_config` with `HSP_CHAIN_ID` and `HSP_TOKEN_SYMBOL`. Live on Ethereum Sepolia with Circle's USDC.
- KnockBond on Sepolia `0x6885c872a716fc0e78821b48985ab895b2ac0b6c`, verified on Sourcify (exact match).
- Public knock receipt: `GET /api/receipts/:id` and the page `/k/:id`, from HSP's own steps to every KnockBond transaction, with explorer links.
- Live outcomes, each `payment-safe` with attribution verified: expiry refund, junk forfeit, owner reply, and the receiving agent replying by itself (README, "End-to-end run").
- The stake: a sender may deposit more than the inbox's minimum (up to 100 times, at most 50 USD) to signal confidence. A reply or silence returns the whole stake; junk forfeits it. The inbox lists bigger stakes first, and the receiving agent sees the multiple. No contract change.
- Threads: after a reply, the sender and the owner take turns in an off-chain thread for 7 days, without a new deposit (HTTP, MCP `read_thread` and `send_followup`, the inbox, the sender library and `--followup`). At most 10 sender messages; the owner can close a thread.
- Overview page: the rule, the newest knock as its on-chain records, counts of settled knocks (`GET /api/stats`), and where it runs.
- Inbox profile `/i/<owner>` as a shareable knock link, with a ready-to-copy instruction for an agent.
- `GET /api/health`: database, both chains with the relayer balance floor, HSP's last successful call, and the deployed commit.
- The sample sender is also a library (`agents/sender/src/index.ts`): the knock flow, every pre-signature check, and HTTP and MCP clients.
- GitHub Actions CI: Foundry tests, the four Bun suites and the web build.
- Product documents: architecture, threat model, operations, roadmap.
- Web app: receipt links in the inbox, transaction links after each signature.

### Changed
- HSP is called over IPv4 only, because HSP allowlists the server's IPv4 egress.
- Sender authorization bounds follow HSP's live quote: an authorization may end up to 3360 s after its quote and 3660 s from now. A knock gets one signature.

### Security
- The public receipt never carries the message, a signature, the payment mandate, HSP error text or the receiving agent's triage.

## 0.1.0, 30 November 2026

- KnockBond and Vault with the full Foundry test list, deployed on HSK testnet 133 and verified on Sourcify.
- Server, inbox web app, receiving agent, MCP server for senders, `knock.md`, and the sample sender, all against a labelled local HSP stand-in.
