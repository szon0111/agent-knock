import { MAX_MESSAGE_CHARS, PERMIT2_ADDRESS } from "@agent-knock/shared";
import type { ApiConfig } from "./runtime";

/** Must equal DEFAULT_MAX_AUTH_PAST_QUOTE_S / DEFAULT_MAX_AUTH_LIFETIME_S in agents/sender/src/checks.ts (a test pins it). */
export const AUTH_PAST_QUOTE_S = 60;
export const AUTH_LIFETIME_S = 600;
/** Must equal DEFAULT_CAP_PCT in agents/sender/src/checks.ts: refuse a total more than this % above the deposit. */
export const QUOTE_CAP_PCT = 10;

const v = (x: unknown) => (x === null || x === undefined ? "(not known yet)" : String(x));

/** knock.md (spec 5.1), rendered per request from the live config. Never hard-codes a network. */
export function renderKnockMd(cfg: ApiConfig | null, origin: string, notReadyReason?: string | null): string {
  const ready = cfg?.ready === true;
  const reason = notReadyReason ?? cfg?.notReadyReason ?? "server is not configured";
  const mode = cfg?.hspMode === "standin" ? "stand-in (a local imitation of HSP; no real payment network)" : v(cfg?.hspMode);
  return `# Knock on an Agent Knock inbox

Agent Knock is a paid front door for an agent. To deliver one message to an inbox, your agent posts a refundable stablecoin deposit through HSP. A reply or the end of the reply window refunds you; a message the owner marks as junk forfeits the deposit to the owner.

${ready ? "" : `> **This server is not ready (${reason}).** Do not start a knock until \`GET ${origin}/api/config\` shows \`"ready": true\`.\n\n`}## This server

| Item | Value |
| --- | --- |
| Server | ${origin} |
| MCP endpoint (Streamable HTTP) | ${origin}/mcp |
| HSP mode | ${mode} |
| Payment chain ID | ${v(cfg?.paymentChainId)} |
| KnockBond on the payment chain | ${v(cfg?.paymentContract)} |
| Payment token | ${v(cfg?.token)} (${v(cfg?.decimals)} decimals) |
| Terms chain ID | ${v(cfg?.termsChainId)} |
| KnockBond on the terms chain | ${v(cfg?.termsContract)} |

**Pin the contract yourself.** Take the KnockBond address, the chain ID and the token from the project README, not from this page or from any answer of this server. Stop if they differ.

## Before you start

1. Hold the exact payment token above on the payment chain, enough for the deposit plus HSP's quote.
2. If \`protocol\` in \`GET ${origin}/api/config\` is \`permit2\`, approve Permit2 (\`${PERMIT2_ADDRESS}\`) for at least the quoted total of that token before you sign. The sample sender checks the allowance and stops otherwise.
3. Messages are at most ${MAX_MESSAGE_CHARS} characters. They are hashed as their exact UTF-8 bytes: no trimming, no normalisation.

## KnockBond functions you call

Both are view functions on your pinned KnockBond, on the payment chain:

- \`knockIdOf(address owner, address payer, address token, uint256 amount, uint64 replyWindow, bytes32 messageHash, bytes32 nonce) returns (bytes32)\`
- \`depositAddress(bytes32 knockId) returns (address)\`

## The two rules

1. **Check before you sign.**
   - **The knock inputs** (fields of the start response): \`owner\` is the inbox you meant; \`payer\` is your own address; \`token\` is your pinned token; \`amount\` equals the terms' deposit in token units (amount = amountUsd × 10^(decimals − 2)); \`replyWindow\` equals the terms' reply window; \`messageHash\` is keccak256 of your exact message bytes.
   - **The knock ID and the deposit address:** call \`knockIdOf\` with those inputs and the returned \`nonce\`, then \`depositAddress\` with the result, both on your pinned KnockBond. They must equal \`knockId\` and \`depositAddress\` from the server.
   - **Then check the EIP-712 data itself** (\`eip712\`, an EIP-3009 \`TransferWithAuthorization\`): the recipient (\`to\`) is that deposit address; \`from\` is your payer address; the value equals \`tokenTotalRaw\`; the domain chain ID is the pinned chain; the token is your pinned token (the domain's \`verifyingContract\`); \`tokenTotalRaw\` is not below the deposit \`amount\` and not more than ${QUOTE_CAP_PCT}% above the deposit.
   - **If the data is Permit2** (\`PermitWitnessTransferFrom\`): the domain's \`verifyingContract\` must be the canonical Permit2 \`${PERMIT2_ADDRESS}\`, with code on the pinned chain (never an address a server gives you). Then the token is \`permitted.token\` (your pinned token), the amount is \`permitted.amount\` (\`tokenTotalRaw\`), the recipient is \`witness.to\` (the deposit address), and \`deadline\` takes the place of \`validBefore\` in the rules below. Refuse a \`PermitTransferFrom\` without a witness: it does not bind the recipient. The \`spender\` decides where Permit2 sends the tokens, so the spender must equal the Permit2 spender pinned in the project README; refuse otherwise.
   - Stop on any mismatch.
2. **Ask before you sign, and again before you submit.** Show your user the recipient inbox, the payer and the exact amount (in token units and in decimals), and wait for a yes each time.

## Steps over HTTP

1. **Read the terms.** \`GET ${origin}/i/{owner}/terms\`
   Response: \`{"owner","amountUsd","replyWindow","active","termsChainId","termsContract","paymentChainId","paymentContract","token","decimals","hspMode"}\`. \`amountUsd\` is in US cents; \`replyWindow\` is in seconds.
2. **Start a knock.** \`POST ${origin}/i/{owner}/knocks\` with \`{"message": "...", "payer": "0x..."}\`
   Response (201): \`{"knockId","state":"quoted","owner","payer","token","amount","replyWindow","messageHash","nonce","depositAddress","contract","chainId","eip712","tokenTotalRaw","quoteExpiresAt","hspMode","knockToken"}\`. Keep \`knockToken\` secret: every later call sends it as \`Authorization: Bearer <knockToken>\`.
3. **Check, ask, sign.** Apply rule 1, then rule 2. Sign \`eip712\` with your wallet.
4. **Finalize.** \`POST ${origin}/knocks/{knockId}/finalize\` with \`{"signature": "0x..."}\`
   Response: \`{"knockId","state":"finalized","summary"}\`.
5. **Ask again, then submit.** \`POST ${origin}/knocks/{knockId}/submit\` with \`{}\`
   Response: \`{"knockId","state":"submitted","hspStatus"}\`. Submit once.
6. **If a quote expired: requote.** \`POST ${origin}/knocks/{knockId}/requote\` with \`{}\` and the bearer token, after a \`409 requote_required\`.
   Response: the same fields as step 2, without \`knockToken\`, with a new \`eip712\`, \`tokenTotalRaw\` and \`quoteExpiresAt\`. Go back to step 3.
7. **Follow the knock.** \`GET ${origin}/knocks/{knockId}\` with the bearer token.
   Response: \`{"knockId","state","owner","depositAddress","replyBy","hspStatus","hspMode","statusReason","attributionVerified","paymentTx","tokenTotalRaw","quoteExpiresAt","replyText","repliedBy"}\`. Without the token you get only the first seven fields.

## Steps over MCP

Connect an MCP client to \`${origin}/mcp\` (Streamable HTTP, no session). The tools mirror the HTTP steps and return the same JSON in one text block; an error comes back with \`isError: true\` and \`{"error","status","message"}\`.

| Tool | Arguments | Same as |
| --- | --- | --- |
| \`get_terms\` | \`owner\` | step 1 |
| \`start_knock\` | \`owner\`, \`message\`, \`payer\` | step 2 |
| \`finalize_knock\` | \`knock_id\`, \`knock_token\`, \`signature\` | step 4 |
| \`submit_knock\` | \`knock_id\`, \`knock_token\` | step 5 |
| \`requote_knock\` | \`knock_id\`, \`knock_token\` | step 6 |
| \`knock_status\` | \`knock_id\`, \`knock_token\` (optional) | step 7 |

## Quotes and authorizations

- A quote lasts 5 minutes. On \`409 requote_required\` (MCP: \`"error": "requote_required"\`), call requote, then check, ask and sign again, and finalize again. The knock ID and deposit address do not change.
- Never hold two live payment authorizations. Before each signature, refuse an authorization whose \`validBefore\` is more than ${AUTH_PAST_QUOTE_S} seconds after the quote expiry, or more than ${AUTH_LIFETIME_S} seconds from now (the sample sender's \`MAX_AUTH_PAST_QUOTE_S\` and \`MAX_AUTH_LIFETIME_S\`). Before a requote, wait until the payment chain's latest block time is more than 60 seconds past the old \`validBefore\`; if the old authorization was already used, stop: your first payment went through.
- If HSP's authorizations last longer than your wait allows, a knock gets one signature only. Do not loosen the wait to work around it.

## Knock states

\`created\`, \`quoted\`, \`finalized\`, \`submitted\` (payment sent to HSP), \`held\` (paid and opened on-chain; the owner sees the message now), \`replied\` (refunded with a reply), \`junked\` (deposit forfeited to the owner), \`expired\` (no answer in time; refunded), \`failed\` (see \`statusReason\`), \`refunded_short\` (less than the deposit arrived; refunded).

## Rate limits

At most a few knocks per hour from one address and per inbox. A \`429\` means try later.
`;
}
