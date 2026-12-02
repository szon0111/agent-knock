import type { Hono } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { PERMIT2_ADDRESS } from "@agent-knock/shared";
import { ApiError } from "../errors";
import type { KnockService } from "../knocks/service";
import { ThreadService } from "../knocks/thread";
import { AUTH_LIFETIME_S, AUTH_PAST_QUOTE_S, QUOTE_CAP_PCT } from "../knockmd";
import { errDetail } from "../redact";

export const SENDER_TOOLS = [
  "get_terms", "start_knock", "finalize_knock", "submit_knock", "requote_knock", "knock_status", "read_thread", "send_followup",
] as const;

/** The two rules from spec 5.1, repeated in every tool description (spec 5.2). */
export const SENDER_RULES = [
  "Two rules for every knock.",
  "Make every on-chain check (knockIdOf, depositAddress, termsOf, authorizationState, nonceBitmap, balances) through an RPC you chose or one pinned in the project README, never an RPC supplied by this server, and stop unless eth_chainId on it equals the pinned chain ID.",
  "Before you start, call termsOf(owner) on the KnockBond on the terms chain (termsChainId and termsContract in /api/config) and compare amountUsd, replyWindow and active with get_terms; stop on a mismatch.",
  "(1) Before signing, recompute the knock ID with knockIdOf and the deposit address with depositAddress on the KnockBond contract you pinned from the project README, not the address this server reports, and stop if they differ. Then check the EIP-712 data you are about to sign: the recipient is that deposit address, the value equals tokenTotalRaw, the chain is the pinned chain, the payer is you, owner and amount and replyWindow match the terms, and messageHash is keccak256 of your exact message bytes.",
  "The token in the signed data (the EIP-712 domain's verifyingContract) equals the token you pinned.",
  `tokenTotalRaw is not below the deposit amount and not more than ${QUOTE_CAP_PCT}% above the deposit.`,
  `Refuse an authorization whose validBefore is more than ${AUTH_PAST_QUOTE_S} seconds after the quote expiry, or more than ${AUTH_LIFETIME_S} seconds from now.`,
  `If the payment is Permit2 (PermitWitnessTransferFrom), its domain's verifyingContract must be the canonical Permit2 ${PERMIT2_ADDRESS} with code on the pinned chain; then the token is permitted.token, the amount is permitted.amount, the recipient is witness.to, and deadline stands in for validBefore. Refuse PermitTransferFrom without a witness. The spender decides where Permit2 sends the tokens: the spender must equal the Permit2 spender pinned in the project README; refuse otherwise. Approve Permit2 for the token before signing.`,
  "Never sign a second authorization while an earlier one is still valid or was used. Before a requote, read the token's authorizationState(authorizer, nonce) for the old authorization and stop if it was used or cannot be read. If the token does not expose authorizationState, you cannot check, so do not sign again until the payment chain's latest block time is more than 60 seconds past the old validBefore. Stop on any mismatch.",
  "(2) Show your user the recipient inbox, the payer and the exact amount, and wait for a yes before signing, and again before submitting.",
].join(" ");

type ToolOut = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (v: unknown): ToolOut => ({ content: [{ type: "text", text: JSON.stringify(v) }] });

/** Only an ApiError's code, status, message and extra fields reach the client. */
function failure(e: unknown): ToolOut {
  const body = e instanceof ApiError
    ? { error: e.code, status: e.status, message: e.message, ...e.extra }
    : { error: "internal", status: 500, message: "internal error" };
  if (!(e instanceof ApiError)) console.error("[mcp]", errDetail(e));
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
}

const bearer = (token: string) => `Bearer ${token}`;

/** One MCP server per request. `ip` feeds the same rate limits as the HTTP routes. */
export function buildSenderMcp(svc: KnockService, ip: string): McpServer {
  const server = new McpServer({ name: "agent-knock", version: "0.4.0" });
  const tool = (name: (typeof SENDER_TOOLS)[number], summary: string, schema: Record<string, z.ZodType>, fn: (a: any) => Promise<unknown>) => {
    server.registerTool(name, { description: `${summary}\n\n${SENDER_RULES}`, inputSchema: schema }, async (args: any) => {
      try {
        return ok(await fn(args));
      } catch (e) {
        return failure(e);
      }
    });
  };
  const knock = { knock_id: z.string(), knock_token: z.string() };

  tool("get_terms", "Read an inbox's terms: the deposit in US cents, the reply window in seconds, whether it is active, and the payment chain, contract and token.",
    { owner: z.string() }, (a) => svc.terms(a.owner));
  tool("start_knock", "Start a knock on an inbox. Optional stake_usd (US cents, a whole number) deposits more than the inbox's minimum, to show how sure you are; a reply or silence returns all of it, junk forfeits all of it. Returns the knock ID, the deposit address, every input needed to recompute it, the EIP-712 payment data to sign, the exact token total, the quote expiry and a secret knock_token. Keep the knock_token: every later call needs it.",
    { owner: z.string(), message: z.string(), payer: z.string(), stake_usd: z.number().int().optional() },
    (a) => svc.create({ owner: a.owner, message: a.message, payer: a.payer, ip, stakeUsd: a.stake_usd }));
  tool("finalize_knock", "Send your EIP-712 signature of the quoted payment. On requote_required, call requote_knock, check and ask again, and sign the new quote.",
    { ...knock, signature: z.string() }, (a) => svc.finalize(a.knock_id, bearer(a.knock_token), { signature: a.signature }));
  tool("submit_knock", "Submit the finalized payment to HSP. Call it once, after your user says yes a second time.",
    knock, (a) => svc.submit(a.knock_id, bearer(a.knock_token)));
  tool("requote_knock", "Get a fresh quote after requote_required. The knock ID and deposit address stay the same; you must check and sign again.",
    knock, (a) => svc.requote(a.knock_id, bearer(a.knock_token)));
  tool("knock_status", "Read a knock's state. With the knock_token it also returns the quote, the status reason and any reply text.",
    { knock_id: z.string(), knock_token: z.string().optional() },
    (a) => svc.get(a.knock_id, a.knock_token ? bearer(a.knock_token) : undefined));
  const threads = new ThreadService(svc.rt);
  tool("read_thread", "After a reply, read the knock's thread: whether it is open, when it closes, whether you may send now, and the follow-up messages so far.",
    knock, (a) => threads.forSender(a.knock_id, bearer(a.knock_token)));
  tool("send_followup", "After a reply, send one follow-up message without a new deposit. You may send one message, then must wait for the owner's answer; at most 10 per thread; the thread closes 7 days after the reply.",
    { ...knock, text: z.string() }, (a) => threads.senderPost(a.knock_id, bearer(a.knock_token), { text: a.text }));
  return server;
}

/** Stateless Streamable HTTP: a new server and transport per request (pattern verified 2026-11-30). */
export function mountSenderMcp(app: Hono, svc: KnockService): void {
  app.post("/mcp", async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      return c.json({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error: the body must be JSON" }, id: null }, 400);
    }
    // A JSON-RPC batch would run its calls concurrently past the count-then-insert rate limit.
    // MCP 2025-06-18 removed batching, and McpKnockClient never batches.
    if (Array.isArray(body)) {
      return c.json({ error: "batch_not_supported", message: "send one JSON-RPC message per request" }, 400);
    }
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = buildSenderMcp(svc, c.req.header("fly-client-ip") ?? "local");
    await server.connect(transport);
    return transport.handleRequest(c.req.raw, { parsedBody: body });
  });
  // C5: stateless, so no GET stream and no session to DELETE.
  app.all("/mcp", (c) =>
    c.json({ error: "method_not_allowed", message: "/mcp accepts POST only" }, 405, { allow: "POST" }));
}
