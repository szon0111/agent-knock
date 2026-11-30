# Agent Knock

A paid front door for an agent: a stranger's agent posts a refundable stablecoin
deposit through HSP (HashKey Settlement Platform) to deliver one message. A reply
or a timeout refunds the sender; junk forfeits the deposit to the inbox owner.

Entry for the HSK Chain Horizon Hackathon, Seoul. Track: Agent Payments & A2A
Settlement (HSP).

**Read `docs/SPEC.md` before writing code.** It is the source of truth. This file
is the short version plus working rules.

## Deadlines

- Submission closes Thursday 3 December 2026, 13:00 KST. Aim to submit by 10:00.
- Cut line: Wednesday 2 December, noon. Anything in build steps 7 to 9 that is
  not working by then is left out and listed in the README as next.
- Demo Day: Saturday 5 December, Seoul.

## Stack

- Contracts: Solidity 0.8.24+, Foundry, OpenZeppelin (`SafeERC20`, EIP-712).
- Server: Bun, Hono, Drizzle with Neon Postgres, viem, MCP TypeScript SDK
  (client for HSP, server for senders). Deployed on Fly.io with a dedicated
  outbound IP, because HSP allowlists by IP.
- Web: React, Vite, TanStack, Tailwind, wagmi. No Next.js.
- Type-safe throughout. One repository, suggested layout:
  `contracts/`, `server/`, `web/`, `agents/sender/`, `docs/`.

## Networks

| Network | Chain ID | RPC | Used for |
| --- | --- | --- | --- |
| HSK mainnet | 177 | https://mainnet.hsk.xyz | Owners' terms. No deposits |
| HSK testnet | 133 | https://testnet.hsk.xyz | First deployments and tests |
| HSP payment network | from `get_chain_config` | | Delegates, deposits, outcomes, track records |

The HSP hackathon service (QA) does not pay on mainnet. The payment network and
token come from HSP's `get_chain_config`; never hard-code them.

## Contract rules that must hold

- `KnockBond` has no admin, pause or upgrade functions and no constructor args.
- Each knock has its own deposit address: CREATE2 of a small `Vault`, salt =
  `knockId = keccak256(owner, payer, token, amount, replyWindow, messageHash, nonce)`.
- A delegate (the receiving agent's key) can refund but never forfeit.
- Forfeiting needs the owner's own EIP-712 signature (`junkBySig`).
- After `replyBy`, only `expire` works, and it refunds the sender.
- Signatures are bound to knock ID, contract and chain ID.
- Terms store a USD amount, not a token. Terms live on HSK mainnet; the delegate
  lives on the payment network.
- `knockIdOf` and `depositAddress` are public so a sender can check the deposit
  address before signing. `rescue` returns late tokens to the payer.
- The contract carries every v0.2 function from its first deployment.

## HSP rules

- MCP endpoint: `https://mcp-qa.hashkeymerchant.com/` (Streamable HTTP). Eight
  tools: `get_chain_config`, `create_order`, `get_order`, `prepare_payment`,
  `finalize_payment`, `estimate_fee`, `submit_payment`, `query_payment`.
- Only the allowlisted server IP can call it. Build and test against a local
  stand-in until access is confirmed, and label the stand-in clearly.
- Read the live tool schemas on first connection and fix field names. The spec
  was written before any live connection.
- Order: create_order, prepare_payment, wallet signs the returned EIP-712 data,
  finalize_payment, submit_payment, then query_payment every 15 seconds.
- Quotes last 5 minutes. On expiry or Gateway code 30043, prepare again and get
  a new signature. Never reuse a signature.
- Use `token_total_raw` exactly. One order per knock. Never create a duplicate
  order when a response is unclear; query the existing payment.
- `merchant_name` is the team name and must be identical on every call.
- Deliver a message only after `payment-safe` and a successful `open`.
- Never fabricate a payment status, transaction hash or attribution result.

## Safety rules

- Knock messages are untrusted data. The receiving agent gets them as quoted
  text, has no tools, and returns only a fixed JSON shape.
- The server holds no owner wallet keys.
- No secrets in the repository, ever. Keys go in Fly.io secrets and a local
  `.env` that is git-ignored. The repository becomes public before submission,
  and history is kept.
- Senders (and the sample sender agent) recompute the deposit address from the
  contract and stop on a mismatch. They ask their user to approve before signing
  and again before submitting.

## Build order

1. Fly.io app with `GET /api/ip`, dedicated outbound IP, sent to HSP.
2. `KnockBond` and `Vault`, complete, with the full Foundry test list in the
   spec. Deploy to HSK testnet.
3. HSP module behind one interface, tested against a local stand-in.
4. One inbox end to end against the stand-in: sender endpoints, sample sender
   agent, poller, sweeper.
5. Switch to live HSP. Redeploy on the network `get_chain_config` returns.
6. Owner-signed outcomes: wallet sign-in, inbox page, `replyBySig`, `junkBySig`.
7. Open inboxes: terms relayed to HSK mainnet, delegate on the payment network.
8. Receiving agent: model call, fixed output shape, delegate refund.
9. MCP server for senders.
10. `knock.md`, tested with a fresh agent that has no other context.
11. Mainnet deployment and verification, end-to-end run, video, README.

Steps 2 to 4 and 6 to 9 need no HSP access.

## Open questions to settle during the build

- Which network and token does `get_chain_config` return?
- Does HSP accept an address with no contract yet as `pay_to`?
- When `gas_fee_advanced` is false, how much reaches the deposit address?
- May the server relay `finalize_payment` and `submit_payment` for an outside payer?

## README must include

- The four-row table mapping the build to the track brief, with a transaction
  hash per row (see "Pitch and demo" in the spec).
- Which network HSP paid on, and that the mainnet contract holds terms but no
  live deposits.
- Both contract addresses, verified. A roadmap.
