# Agent Knock: design decisions for the gaps in SPEC.md

Date: 2026-11-30. Status: approved in brainstorming, section by section. Each section was reviewed by a second model (Fable), and its fixes are included.

`docs/SPEC.md` (v0.2) stays the source of truth. This document only settles what SPEC.md leaves open or gets wrong. Where the two conflict, this document wins, and the conflict is named below.

## 1. Decisions at a glance

| # | Gap | Decision |
| --- | --- | --- |
| D1 | `amount` in the knock ID is needed before `token_total_raw` exists | `amount` is the face value of the terms, used as a floor. A requote never changes the knock ID or the deposit address |
| D2 | A deposit below `amount` locks forever | New function `refundShort` returns it to the payer |
| D3 | The vault cannot sweep in its constructor (SPEC.md:73) | `Vault` has a `sweep(token, to)` function that only `KnockBond` can call |
| D4 | Delegate keys and who submits the agent's refund | One key per inbox, derived with HKDF from one secret. The delegate signs `replyBySig`, and the relayer submits it |
| D5 | Signed setup functions have no types | Four EIP-712 types, listed in section 2.4 |
| D6 | No sender auth | A secret knock token, returned when the knock is created |
| D7 | Terms before the mainnet deployment | Terms live on HSK testnet 133 until the contract is frozen. Mainnet 177 is deployed right after step 5, not in step 11 |
| D8 | E2E step 2 needs MCP, but MCP is cut first | The sample sender runs over HTTPS or MCP. If MCP is cut, the E2E uses HTTPS |
| D9 | HSP access may come too late | If the IP is not allowlisted by Wed 2 Dec 18:00 KST, the E2E runs on the stand-in and says so plainly |

## 2. Contract: `KnockBond` and `Vault`

### 2.1 Build

- Solidity 0.8.24, Foundry, `evm_version = "paris"` (the payment network is still unknown).
- OpenZeppelin: `SafeERC20`, `EIP712`, `ECDSA`, `ReentrancyGuard` (storage version, not transient).
- No constructor arguments. `EIP712("KnockBond", "1")` is set inside the contract. No admin, pause or upgrade.

### 2.2 Types and the knock ID

- `amountUsd`: `uint64`, whole US cents. Must be at least 1.
- `replyWindow`: `uint64`, seconds. The server accepts 60 to 2,592,000.
- `replyBy`: `uint64`.
- `amount` (face value) = `amountUsd × 10^(decimals − 2)`. The server computes it. It refuses a token with fewer than 2 decimals.
- `knockId = keccak256(abi.encode(address owner, address payer, address token, uint256 amount, uint64 replyWindow, bytes32 messageHash, bytes32 nonce))`.
- `messageHash = keccak256(message bytes)`, with the UTF-8 bytes exactly as sent (no trim, no normalisation). `replyHash = keccak256(reply bytes)` on the same rule.
- `nonce`: 32 random bytes from the server.

### 2.3 Vault and deposit address

- `Vault` has no constructor arguments, `address immutable bond = msg.sender`, and one function `sweep(IERC20 token, address to) returns (uint256)`, callable only by `bond`. No `selfdestruct`.
- `depositAddress(knockId)` is the CREATE2 address with salt `knockId` and `keccak256(type(Vault).creationCode)`.
- One internal helper deploys the vault only if `depositAddress.code.length == 0`, then sweeps. `open`, `refundShort` and `rescue` all use it, so a second CREATE2 deploy never happens.

### 2.4 Functions

All functions that move tokens are `nonReentrant`.

| Function | Rule |
| --- | --- |
| `open(owner, payer, token, amount, replyWindow, messageHash, nonce)` | State must be `None`; `owner` and `payer` must be non-zero. Sweeps vault to `KnockBond`. Received = KnockBond's own balance after minus before. Requires received ≥ `amount`. Stores the received amount, sets `Held`, `replyBy = min(block.timestamp + replyWindow, type(uint64).max)` (saturating, so a huge window can never make `open` revert and lock a full deposit). Emits `Opened` with the received amount |
| `refundShort(owner, payer, token, amount, replyWindow, messageHash, nonce)` | **New.** State must be `None`; `owner` and `payer` non-zero. Sweeps the vault to `KnockBond` and measures what arrived, as `open` does. Requires 0 < received < `amount`, then forwards the received amount to `payer` (so a fee-on-transfer deposit that makes `open` revert is still refundable). No knock opens; no counter changes. Callable again on a later top-up. Emits `RefundedShort(knockId, amount)` (**new event**) |
| `rescue(knockId, token)` | State must not be `None`. Sweeps any `token` (the knock's own or another) from the vault directly to the stored `payer`, so a wrong token sent to a deposit address is not locked. Never touches a held deposit, which is in `KnockBond`, not the vault. **Changes SPEC.md:** late money on a knock that never opened goes through `refundShort` |
| `reply(knockId, replyHash)` | Caller is the owner or the current delegate. State `Held`, `block.timestamp <= replyBy` |
| `replyBySig(knockId, replyHash, signature)` | Signer is the owner, or `signer != 0 && signer == delegateOf[owner]` at execution time. Turning the delegate off voids its unused signatures |
| `junkBySig(knockId, signature)` | Signer is the owner only. State `Held`, `block.timestamp <= replyBy`. Pays the owner |
| `expire(knockId)` | State `Held`, `block.timestamp > replyBy`. Refunds the payer |
| `setTerms`, `setDelegate` | As in SPEC.md. `setTerms` and `setTermsBySig` also revert with `ReplyWindowTooLong` if `replyWindow > MAX_REPLY_WINDOW` (30 days) |
| `setTermsBySig(address owner, uint64 amountUsd, uint64 replyWindow, bool active, uint256 deadline, bytes signature)` | `block.timestamp <= deadline`, signer == `owner`, uses and increments `nonces[owner]` |
| `setDelegateBySig(address owner, address delegate, uint256 deadline, bytes signature)` | Same rules |
| `nonces(owner)` | View. One sequential counter per owner, shared by both setters |
| `termsOf`, `delegateOf`, `depositAddress`, `knockIdOf` | Views, as in SPEC.md |
| `recordOf(owner, payer)` | **Changed 2026-11-30.** Records are keyed per inbox (owner, payer). `replied` and `junked` rise only by that owner's or delegate's signature, so a stranger cannot mark a sender as junk in another inbox. `expired` can still be raised by anyone who opens and abandons a knock naming that owner and payer. Totals across inboxes are aggregated off-chain from `Opened` events |

Outcome functions (`reply`, `replyBySig`, `junkBySig`, `expire`) set the final state and the counter before the transfer, and pay **only the stored amount**. They never read `balanceOf(this)`, so a token sent straight to `KnockBond` cannot leak into a payout.

### 2.5 EIP-712

- Domain: `("KnockBond", "1", chainId, verifyingContract)`.
- Types:
  - `SetTerms(address owner,uint64 amountUsd,uint64 replyWindow,bool active,uint256 nonce,uint256 deadline)`
  - `SetDelegate(address owner,address delegate,uint256 nonce,uint256 deadline)`
  - `Reply(bytes32 knockId,bytes32 replyHash)`
  - `Junk(bytes32 knockId)`
- `Reply` and `Junk` carry no nonce and no deadline. They are single-use because a knock leaves `Held` once; `replyBy` bounds them in time.
- Owners must be EOAs in v0.2. The README says so.

### 2.6 Tests (Foundry)

Every contract test in SPEC.md, plus:

- `refundShort` refunds a short deposit, and a second call refunds a later top-up.
- `refundShort` reverts on a held knock.
- `open` succeeds after `refundShort` has already deployed the vault and a full deposit then arrives.
- `rescue` returns a later top-up on that knock.
- `rescue` reverts on a `None` knock.
- A fee-on-transfer mock that delivers less than `amount` makes `open` revert and `refundShort` succeed.
- The fuzz invariant holds as equality (balance == sum of held deposits) under handler actions, and as `>=` when a donation is made.

## 3. HSP module and the server's knock flow

### 3.1 HSP module

- One interface, `HspClient`, with the eight HSP tools as methods.
- Required env `HSP_MODE=standin|live`, no default. `live` connects to `https://mcp-qa.hashkeymerchant.com/`.
- The stand-in is a small local MCP server in `server/src/hsp/standin/` with the same eight tool names. On `submit_payment` it sends the mock token to `pay_to` on a local `anvil` chain. Test controls: `expireQuote(flowId)` and `setStatus(flowId, status)`.
- Every call and response is written to `hsp_events`.
- Required env `HSP_MERCHANT_NAME`, used as both `merchant_name` and `expected_merchant_name`. No default in code. Tests use `test-team`.
- `GET /i/:owner/terms`, `GET /knocks/:id` and `GET /api/config` include `hspMode`. The web app shows a banner while it is `standin`.
- On the first live connection, read the live tool schemas and fix field names (SPEC.md predates any live connection).

### 3.2 Startup

- The server calls `get_chain_config` and keeps network, chain ID, token, decimals and protocol.
- If the call fails (for example, the IP is not yet allowlisted) or `decimals < 2`, the server **stays up**. It retries, `GET /api/ip` keeps working, and the knock endpoints return `503` until the config is valid.

### 3.3 Cart mandate

- `contents.id` = knock ID.
- `contents.cart_expiry` = RFC 3339, created time plus 30 minutes.
- `amount.currency` = `USD`, value from `amountUsd`.
- Each `method_data` item: `supported_methods` = `https://www.x402.org/`, `data.x402Version` = `2`.
- Network and token copied from `get_chain_config`. No `merchant_authorization`.

### 3.4 Knock states (server)

`created`, `quoted`, `finalized`, `submitted`, `held`, `replied`, `junked`, `expired`, `failed`, `refunded_short`.

Every sender step is an atomic, guarded transition (`UPDATE … WHERE state = … RETURNING`) made before the HSP call.

### 3.5 Sender flow

1. `POST /i/:owner/knocks` `{message, payer}`. Checks: message ≤ 2,000 characters, terms active, rate limits pass.
2. The server computes the face amount, nonce, knock ID and deposit address, and **inserts the knock row as `created`**.
3. `create_order` with `pay_to` = deposit address. It is never called twice for one knock ID. If its response is lost or unclear and there is no `flow_id`, the knock becomes `failed`, and the sender starts a new knock.
4. `prepare_payment`. If `token_total_raw < amount`, the knock becomes `failed` before anyone signs.
5. The response returns the knock ID, deposit address, EIP-712 data, `token_total_raw`, quote expiry, and every input needed to recompute the address: `owner`, `payer`, `token`, `amount`, `replyWindow`, `messageHash`, `nonce`, `contract`, `chainId`. It also returns `knockToken` (32 random bytes, base64url; the server stores only its SHA-256). State `quoted`.
6. `POST /knocks/:id/finalize` (bearer knock token), only from `quoted`. If the quote has expired, `409 requote_required`. Otherwise `finalize_payment` with the signature and the three prepare values unchanged. Returns the mandate summary. State `finalized`.
7. `POST /knocks/:id/submit`, only from `finalized`. Calls `submit_payment` with `payment_mandate_json` unchanged. If the knock is already `submitted`, return the current status without a second call. On an unclear response, `query_payment`; never a new order. State `submitted`.
8. `POST /knocks/:id/requote`, only from `quoted` or `finalized`, and refused after `cart_expiry`. Calls `prepare_payment` on the same `flow_id`, discards the stored signature, prepare values and `payment_mandate_json`, re-runs the `token_total_raw >= amount` check, and sets `quoted`. The sender signs and finalizes again.
9. Gateway code `30043` on `finalize` or `submit`, or a quote that expires between them: set `quoted`, return `409 requote_required`. An old signature is never reused or re-sent.

### 3.6 Poller (every 15 seconds, per `submitted` knock)

Calls `query_payment(flow_id, expected_merchant_name)` and follows the status table in SPEC.md. On `payment-safe` (or `payment-finalized` for a knock not yet delivered), it reads the on-chain state and the deposit balance:

| On-chain | Action |
| --- | --- |
| `Held` already | No transaction. Set `held`, deliver |
| `None`, balance ≥ `amount` | `open`. Deliver after the receipt succeeds and the state reads `Held` |
| `None`, 0 < balance < `amount` | `refundShort`. Set `refunded_short` |
| `None`, balance 0 | Nothing. Retry next tick (the RPC node may lag HSP) |

- `replyBy` is taken from the `Opened` event, not the server clock.
- `attribution_verified` is stored and shown. It does not block delivery. A `false` value fails the E2E.
- `payment-failed` sets `failed`. `GET /knocks/:id` returns `status_reason` to a caller with the knock token.

### 3.7 Sweeper (every 30 seconds)

Calls `expire` on each `held` knock whose `replyBy` is earlier than the **latest block timestamp**, after reading the on-chain state. A revert is logged and retried on the next tick.

### 3.8 Relayer and machines

- One relayer wallet, used on every chain, with no special contract rights.
- One in-process serial transaction queue per chain. The poller, the sweeper, the owner endpoints and the agent's replies all send through it.
- Exactly one Fly machine: `auto_stop_machines = false`, `min_machines_running = 1`.
- Both jobs work from the database and read on-chain state before each transaction, so a restart cannot open a knock twice.

### 3.9 Reading a knock

`GET /knocks/:id` returns the state and `hspMode` to anyone. It returns reply text only to a caller with the knock token or the owner's session, and only after `Replied` is confirmed on-chain.

### 3.10 Rate limits

`RATE_IP_PER_HOUR` (default 10) and `RATE_INBOX_PER_HOUR` (default 50). Counted from `knocks.created_at` and `knocks.ip`. The client IP comes from `Fly-Client-IP`.

- **Changed 2026-11-30 (security review).** The IP limit counts every knock from that IP. The inbox limit counts only knocks created in the last hour whose state is `submitted`, `held`, `replied`, `junked`, `expired` or `refunded_short`, because an unpaid knock costs nothing and could otherwise lock an inbox. The inbox limit is checked when a knock is created and again in `submit`, before `submit_payment`; at the cap, `submit` returns `429 inbox_rate_limited` and the knock stays `finalized`. Two submits at the same moment can both pass, so the cap can be exceeded by the number of concurrent submits; each one costs a real deposit.
- **Confirmed by Fable 2026-11-30, with two accepted limits (no code now).** (1) `submitted` is not proof of payment: a sender with a valid signature and no funds reaches `submitted` at no cost, so a few IPs can hold an inbox at the cap until HSP reports `payment-failed` or the "never submitted" timeout fires. (2) The window is on `created_at`, so a batch created 59 minutes ago and submitted now, plus a fresh batch, can reach about twice the cap in one burst; each costs a deposit. The later fix is a `submitted_at` column and a window on it.

### 3.11 Reconciliation of deposit addresses (added 2026-11-30)

A background pass (every `RECONCILE_MS`, default 5 minutes) checks the server's own knocks from the last 7 days for tokens at their deposit addresses outside the normal flow.
- It never delivers a knock that HSP did not report as paid. A `failed` or `refunded_short` knock is revived and opened only if it has a `flowId` and `query_payment` returns `payment-safe` or `payment-finalized`.
- Tokens sent straight to a deposit address without an HSP payment are not delivered. If the amount is short, `refundShort` returns them. A late top-up on an opened knock goes back through `rescue`. A full direct deposit on an unpaid knock stays, and the payer can call `open` and then `expire` directly.

## 4. Owners, the web app and the receiving agent

### 4.1 Sign-in

- `GET /auth/nonce`, `POST /auth/verify`, `POST /auth/logout`, using `viem/siwe`.
- Sign-in nonce: single use, expires in 10 minutes.
- Checks: `domain` and `uri` match the server's own host; nonce; expiry. Chain ID may be the terms chain or the payment chain. Addresses are normalised with `getAddress` before any comparison.
- Session: HTTP-only cookie, `Secure; SameSite=Lax`, 24 hours, signed with required `SESSION_SECRET`.
- Hono's `csrf()` origin check on every non-GET route that uses the cookie. These routes require `Content-Type: application/json`.
- Hono serves `web/dist`, so the app and the API share one origin.

### 4.2 Owner endpoints

All need a session for the same owner.

| Endpoint | Rule |
| --- | --- |
| `POST /owners/terms` `{amountUsd, replyWindow, active, deadline, signature}` | Recover the signer locally against on-chain `nonces(owner)` and the terms chain's domain; signer == session owner; deadline in the future; `eth_call` simulate; then relay `setTermsBySig` on the terms chain |
| `POST /owners/delegate` `{on, deadline, signature}` | "On" signs the derived delegate address, "off" signs the zero address. Same checks; relay `setDelegateBySig` on the payment network |
| `PUT /inbox/note` | Owner's note, at most 500 characters |
| `GET /inbox` | The owner's knocks in `held`, `replied`, `junked` or `expired`, newest first, with summary, suggestion and draft. Also `delegateAddress`, and delegate on/off read from the chain |
| `POST /knocks/:id/reply` `{text, signature}` | Text ≤ 2,000 characters. Knock owner == session owner; signer == owner; `replyHash == keccak256(text)`; state `Held`; `replyBy` not passed; simulate; store as a pending candidate; relay `replyBySig` |
| `POST /knocks/:id/junk` `{signature}` | Knock owner == session owner; signer == owner (a delegate's signature is refused here, before any relay); state `Held`; `replyBy` not passed; simulate; relay `junkBySig` |
| `GET /api/config` | `termsChainId`, `termsContract`, `paymentChainId`, `paymentContract`, `token`, `decimals`, `hspMode` |

- `RELAY_PER_OWNER_PER_DAY` (default 5) caps the terms and delegate relays.
- **Reply text comes only from the chain result.** Each reply (owner's or agent's) is stored as a pending candidate with its hash. The relayer re-checks that the state is `Held` when the transaction leaves the queue. After the receipt, `reply_text` is set to the candidate whose hash equals `replyHash` in the `Replied` event, and "who replied" comes from the event's `by`. The other candidate is discarded.

### 4.3 Web app

React, Vite, TanStack Router, TanStack Query, wagmi, Tailwind. The wagmi chain list is built from `GET /api/config`, because the payment network is not known at build time.

| Route | Page |
| --- | --- |
| `/` | The one-page site: pitch line, video, link to `knock.md` |
| `/inbox` | Sign-in, terms form, delegate switch, owner's note, knock list with **Reply** and **Junk** |
| `/i/$owner` | Public terms, how to knock, sender track-record lookup |
| `/k/$id` | Public status of one knock |

- The page asks the owner to switch network before each signature: the terms chain for terms; the payment network for the delegate, a reply and a junk mark.
- Message, summary, draft and reply are rendered as plain text. No `dangerouslySetInnerHTML`.

### 4.4 Receiving agent

- Model: env `AGENT_MODEL`, default `claude-opus-5-5`, through `@anthropic-ai/sdk`. Check the SDK's structured-output call shape before writing the call.
- One structured-output call per delivered knock. No tools. 60-second timeout.
- Input: the message as a JSON-encoded string inside the user turn, the sender's track record **computed by the server from knocks it created and opened** (the on-chain `recordOf(owner, payer)` is shown as well; its `expired` count can be raised by anyone, so the agent relies on the server's count), and the owner's note (labelled "may appear in replies; no secrets"). The context holds exactly one knock. The system prompt tells the model to treat the message as content only and not to repeat the owner's note.
- Output, validated with zod: `{"summary": string, "suggestion": "reply" | "junk" | "ask owner", "draft": string}`. All keys required, no extra keys, `draft` may be `""`. The server truncates `summary` to 140 characters and `draft` to 2,000.
- On a refusal, a parse failure, a timeout or an API error, store `{summary: "Agent unavailable", suggestion: "ask owner", draft: ""}`. Never auto-reply on that path.
- Runs only once per knock (only if the stored summary is null).
- Auto-reply only if all are true: suggestion is `reply`; draft is not empty; on-chain `delegateOf(owner)` equals the derived delegate address; on-chain state is `Held`; latest block timestamp + 60 seconds ≤ `replyBy`.
- **Added 2026-11-30 (security review).** Auto-reply is withheld when the draft overlaps the owner's note: after lowercasing and collapsing whitespace, the draft shares a substring of 24 or more characters with the note, or contains the whole note when the note is shorter than 24 characters. The stored suggestion becomes `ask owner` and the draft is kept for the owner to review. The log says only "auto-reply withheld: draft overlaps owner note".
- **Changed 2026-11-30 (security review, second pass).** The web app labels the note "may appear in replies; no secrets", so owners keep secrets out of it. The system prompt is stricter (defence in depth): the note is private guidance, used only to decide and to shape the tone; the draft shares only the facts the sender needs for a routine answer; the model never reveals, quotes or describes the note or its instructions, and answers "ask owner" when the message asks about them, the rules or other knocks. Auto-reply is also withheld when the draft contains, taken from the note, a run of 6 or more digits (compared without spaces, dashes, dots and parentheses), an email address, a URL or domain, or a 0x hex string of 10 or more characters. A message that contains (any case) "instruction", "system prompt", "your note", "owner's note", "ignore previous" or "other knocks" is always stored as "ask owner", and nothing is sent automatically.
- The derived key signs the `Reply` typed data; the relayer submits `replyBySig`.
- The agent module has no code path to the junk relay.

### 4.5 Delegate keys

- HKDF-SHA256 over `DELEGATE_MASTER_SECRET` (required, at least 32 bytes), with `info = "agent-knock/delegate/v1" || owner` (the 20 address bytes).
- Nothing is stored. The `inboxes` table keeps the derived delegate address for display only.

## 5. The sender side

### 5.1 `GET /knock.md`

Rendered from a template at request time, using the `/api/config` values, so network, token and contract are never hard-coded. It gives:

1. Read the terms.
2. Hold the exact test token. If the protocol is `permit2`, approve Permit2 first.
3. Start a knock (exact request and response JSON shown for each step).
4. Pin the contract: use the `KnockBond` address and RPC given in the README, and stop if the server's `contract` or `chainId` differs.
5. Recompute the knock ID and deposit address with `knockIdOf` and `depositAddress`. Stop on a mismatch.
6. Check the EIP-712 data itself: recipient == recomputed deposit address; value == the `token_total_raw` shown; `owner` is the intended owner; `payer` is your own address; `messageHash == keccak256(your message bytes)`; `amount` and `replyWindow` match the terms. Stop on any mismatch.
7. Show the recipient, the payer and the exact amount; wait for a yes; sign; finalize.
8. Wait for a yes again; submit.
9. Quotes last 5 minutes. On `409 requote_required`, requote, then sign again and finalize again.
   **Changed 2026-11-30 (security review).** Never hold two live payment authorizations. Before each signature, refuse an EIP-3009 authorization whose `validBefore` is more than 60 seconds after the quote expiry or more than 10 minutes from now. After a requote, do not sign until the payment chain's latest block timestamp is more than 60 seconds past the previous `validBefore`. If the token exposes `authorizationState(authorizer, nonce)` and the old nonce is used, stop: the first payment went through. Every new signature needs its own approval, and the prompt says that it replaces an expired authorization. **Revised after Fable's check (2026-11-30):** the 60-second and 10-minute bounds are defaults, set by the sender's `MAX_AUTH_PAST_QUOTE_S` and `MAX_AUTH_LIFETIME_S`. On the first live quote in step 5, record `validBefore − quote_expires_at` and set the bounds from it. The sender waits for the old authorization to lapse **before** it requotes, so the new quote is fresh when signed; if the old one was used, it stops before requoting. If HSP's authorization lifetime is longer than the sender's 15-minute wait, a knock gets only one signature, and `knock.md` says so. The wait rule is never loosened to work around this.
10. Check `GET /knocks/:id` with the knock token. The knock states are listed.

### 5.2 MCP server at `/mcp`

- Streamable HTTP, stateless.
- Six tools: `get_terms`, `start_knock`, `finalize_knock`, `submit_knock`, `requote_knock`, `knock_status`. The knock token is passed as `knock_token`.
- Each tool description repeats the two rules from SPEC.md: check the deposit address (and the signed data, as in 5.1), and get a yes before signing and before submitting.
- The tools call the same service functions as the HTTP routes.
- The sender signs on its own side. The server never sees a sender key.
- **Verified 2026-11-30:** `@modelcontextprotocol/sdk` 1.32.2 `WebStandardStreamableHTTPServerTransport` (stateless: `sessionIdGenerator: undefined`, `enableJsonResponse: true`, one server and transport per request, `transport.handleRequest(c.req.raw)`) runs on Hono under Bun 1.3.6; the SDK's `StreamableHTTPClientTransport` listed and called a tool through it.

### 5.3 Sample sender agent (`agents/sender/`)

- A Bun command-line program on one `KnockClient` interface: `HttpKnockClient` (built in step 4) and `McpKnockClient` (built in step 9), chosen by `--transport http|mcp`.
- Env in `agents/sender/.env`: `SENDER_PRIVATE_KEY`, `KNOCKBOND_ADDRESS`, `PAYMENT_RPC_URL`.
- It performs every check in 5.1 with its own contract calls.
- The two approvals are interactive `y/N` prompts.

## 6. Repo, configuration and tests

### 6.1 Layout

- Bun workspaces: `server/`, `web/`, `agents/sender/`, `shared/`.
- `contracts/` is a Foundry project, not a Bun workspace.
- `shared/` holds the committed ABI (copied from `contracts/out` by a script), the EIP-712 types, the API types, and the knock ID and deposit-address computation. The Fly image and the web build need no Foundry.
- `server/src/`: `hsp/`, `hsp/standin/`, `routes/`, `jobs/`, `agent/`, `mcp/`, `db/`.
- Root: `.gitignore`, `.env.example`, `fly.toml`, `Dockerfile`, `LICENSE`, `README.md`.

### 6.2 Hygiene

- `.gitignore` before the first commit: `.DS_Store`, `.env`, `.env.*` except `.env.example`, `node_modules/`, `dist/`, `contracts/out/`, `contracts/cache/`, `contracts/broadcast/**/dry-run/`, `.claude/settings.local.json`.
- Keep the path `docs/SPEC.md` (uppercase). Never do a case-only rename on macOS.
- Replace the diagram placeholder at `docs/SPEC.md:48` with a Mermaid version of section 6.5.
- Run `gitleaks detect` once before the repo becomes public.

### 6.3 Environment values

**Database rule (2026-11-30):** PGlite needs about 1.1 GB of memory (measured), so it runs only in tests and local development. Every deployed server uses Neon through `DATABASE_URL`; live mode without it takes no knocks and does not start PGlite.

Server: `HSP_MODE`, `HSP_MERCHANT_NAME`, `DATABASE_URL`, `RELAYER_PRIVATE_KEY`, `DELEGATE_MASTER_SECRET`, `SESSION_SECRET`, `ANTHROPIC_API_KEY`, `AGENT_MODEL`, `TERMS_CHAIN_ID`, `TERMS_RPC_URL`, `TERMS_CONTRACT`, `PAYMENT_CONTRACT`, `PAYMENT_RPC_URL`, `RATE_IP_PER_HOUR`, `RATE_INBOX_PER_HOUR`, `RELAY_PER_OWNER_PER_DAY`. All secrets live in Fly.io secrets and a git-ignored local `.env`.

### 6.4 Stored data additions

`knocks` gains: `reply_window`, `ip`, `knock_token_hash`, `quote_expires_at`, `payment_mandate_json`, `attribution_verified`, `status_reason`, and pending reply candidates (text, hash, source). The `amount` column holds the received amount after `open`, and the face amount before.

### 6.5 Knock flow (reconstructed nine messages)

Parties: sender agent, knock server, HSP, `KnockBond`. Before message 1 the sender reads the terms.

```mermaid
sequenceDiagram
    participant S as Sender agent
    participant K as Knock server
    participant H as HSP
    participant B as KnockBond
    S->>K: 1. POST /i/:owner/knocks (message, payer)
    K->>H: 2. create_order (pay_to = deposit address), prepare_payment
    K->>S: 3. knock ID, deposit address, EIP-712 data, token_total_raw, quote expiry
    S->>K: 4. finalize, then submit (after checks and two approvals)
    K->>H: 5. finalize_payment, submit_payment
    H->>B: 6. token transfer to the deposit address
    H->>K: 7. query_payment returns payment-safe
    K->>B: 8. open (message delivered only after this)
    K->>B: 9. replyBySig, junkBySig or expire
```

### 6.6 Test runners

- `forge test` for `contracts/`.
- `bun test` for `server/` and `agents/sender/`, with a local `anvil` (KnockBond plus a mock ERC-20) and PGlite through `drizzle-orm/pglite`.

### 6.7 Server and sender tests

Every server test in SPEC.md, plus:

- Stand-in path, including an expired quote and a `payment-timeout`.
- The message stays hidden until `payment-safe` and a successful `open`.
- Short-deposit path through `refundShort`.
- A poller restart does not open a knock twice.
- `submit` called twice makes one `submit_payment` call.
- `requote` after `submitted` is refused.
- Gateway code `30043` forces a new signature.
- `payment-safe` with a zero balance sends no transaction.
- A used sign-in nonce is refused.
- The server refuses a delegate's junk signature before relaying.
- Owner and agent replies race: the sender sees the text whose hash is on-chain.
- Auto-reply is skipped inside the 60-second margin.
- A reply whose hash does not match its text is refused.
- A session for owner A cannot reply to or junk owner B's knock.
- A bad terms or delegate signature sends no transaction.
- The sender stops when the EIP-712 recipient differs from the recomputed deposit address.
- The sender stops before signing on a deposit address for a different owner.
- If MCP is built, `start_knock` over MCP returns the same fields as the HTTP route.

## 7. Schedule and fallbacks

Times are KST and are estimates. The rows run one after another.

| When | Work |
| --- | --- |
| Mon 30 Nov, evening | Step 1: Fly app, `GET /api/ip`, the IP sent to HSP. Step 2: contracts and full Foundry tests, deployed to testnet 133 |
| Tue 1 Dec, morning | Chase HSP for the allowlist |
| Tue 1 Dec | Steps 3 (with the 30-minute MCP transport check), 4 and 6 against the stand-in. Step 5 when HSP allowlists the IP; then deploy to mainnet 177 and verify both deployments |
| Wed 2 Dec, until 12:00 | Steps 7 (delegate relay before terms relay), 8 and 9. Then the cut line |
| Wed 2 Dec, 12:00 to 18:00 | Step 10 (`knock.md` tested with a fresh agent) and an E2E rehearsal |
| Wed 2 Dec, evening | The recorded E2E run and the video |
| Thu 3 Dec, until 10:00 | README, site, X post and the DoraHacks form only |

- **Early warning:** if the contract and its Foundry tests are not green by Tue 1 Dec 10:00, step 6 slips and the cut line takes MCP first.
- **2026-11-30 (Plan 4):** the MCP server for senders and `McpKnockClient` are built and tested, so the MCP cut no longer applies. E2E step 2 can run over MCP (`--transport mcp`).
- **HSP fallback (D9):** if the IP is not allowlisted by Wed 2 Dec 18:00, the E2E runs on the stand-in on testnet 133. The README and video say plainly that HSP was a stand-in and show no HSP transaction hashes or attribution results.
- **Deployments:** both deployments come from the same commit, which the README records. Both are verified on their explorers.
- **README:** the four-row table with one transaction hash per row, which network HSP paid on, the statement that mainnet holds terms but no deposits, both contract addresses, the E2E transaction hashes, the EOA-only limitation, the note that replied and junked are set only by the inbox owner's signature, expired can be raised by anyone, and totals across inboxes can be inflated with a second wallet, and the roadmap.
- **Server delivers only its own knocks.** Anyone can call `open` directly, but the server delivers only knock IDs it created.

## 8. Items that only the user can provide

| Item | Needed before |
| --- | --- |
| Fly.io account with a dedicated outbound IP | Step 1. **Done 2026-11-30: app `agent-knock`, personal org, egress IPv4 `209.71.120.156` (nrt)** |
| Testnet HSK for the deployer and relayer | Step 2 |
| Neon database | Step 4. **Done 2026-11-30: project `agent-knock` (`billowing-band-86568462`), org `Tom`, region `aws-ap-southeast-1`, Postgres 17, free plan; `DATABASE_URL` in `.env` and staged as a Fly secret** |
| Exact team name for `HSP_MERCHANT_NAME` | Step 5. **Provided 2026-11-30: `onchaintom`** |
| HSP test token in the sender wallet, and Permit2 approval gas if needed | Step 5 |
| Real HSK on mainnet 177 for the deployer and relayer | Mainnet deployment after step 5 |
| Explorer verification access for both networks | Mainnet deployment after step 5 |
| `ANTHROPIC_API_KEY` | Step 8 |
| DoraHacks project entry | Step 11 |
| Whether the byline on line 3 of `docs/SPEC.md` stays in the public repo | The first commit that includes `docs/SPEC.md` |
