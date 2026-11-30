import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app";
import { knocks } from "../src/db/schema";
import { AUTH_LIFETIME_S, AUTH_PAST_QUOTE_S, QUOTE_CAP_PCT } from "../src/knockmd";
import { KnockService } from "../src/knocks/service";
import { SENDER_TOOLS, buildSenderMcp } from "../src/mcp/sender";
import { harness, signQuote, type Harness } from "./harness";

setDefaultTimeout(90_000);

async function mcpClient(fetcher: (url: string, init?: RequestInit) => Response | Promise<Response>, ip = "198.51.100.9") {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL("http://knock.test/mcp"), {
    fetch: async (u, init) => {
      // The SDK sends a Headers object: copy it, never spread it.
      const headers = new Headers(init?.headers);
      headers.set("fly-client-ip", ip);
      return fetcher(u.toString(), { ...init, headers });
    },
  }));
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown>) {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text?: string }[])[0]!.text!;
  return { isError: r.isError === true, data: JSON.parse(text) };
}

let h: Harness;
let c: Client;
beforeAll(async () => {
  h = await harness();
  c = await mcpClient((u, i) => h.app.request(u, i));
});
afterAll(async () => {
  await c.close();
  await h.stop();
});

test("lists exactly the six sender tools, each repeating both rules", async () => {
  const { tools } = await c.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([...SENDER_TOOLS].sort());
  for (const t of tools) {
    expect(t.description).toContain("deposit address");
    expect(t.description).toContain("EIP-712");
    expect(t.description).toContain("wait for a yes before signing");
    expect(t.description).toContain("again before submitting");
    // C1: every check from spec 5.1, including the authorization bounds and the pinned token.
    expect(t.description).toContain("validBefore");
    expect(t.description).toContain("pinned");
    expect(t.description).toContain("Permit2");
    // Amendment D1: the Permit2 spender must equal the pinned one.
    expect(t.description).toContain("the spender must equal the Permit2 spender pinned in the project README; refuse otherwise");
    expect(t.description).toContain(`more than ${AUTH_PAST_QUOTE_S} seconds after the quote expiry`);
    expect(t.description).toContain(`more than ${AUTH_LIFETIME_S} seconds from now`);
    expect(t.description).toContain(`more than ${QUOTE_CAP_PCT}% above the deposit`);
    expect(t.description).toContain("second authorization");
  }
});

test("start_knock over MCP returns the same fields as POST /i/:owner/knocks", async () => {
  const http = await (await h.request(`/i/${h.owner.address}/knocks`, {
    method: "POST", headers: { "content-type": "application/json", "fly-client-ip": "198.51.100.20" },
    body: JSON.stringify({ message: "via http", payer: h.payer.address }),
  })).json() as Record<string, unknown>;
  const { isError, data } = await call(c, "start_knock", { owner: h.owner.address, message: "via mcp", payer: h.payer.address });
  expect(isError).toBe(false);
  expect(Object.keys(data).sort()).toEqual(Object.keys(http).sort());
  for (const k of ["owner", "payer", "token", "amount", "replyWindow", "contract", "chainId", "hspMode", "state"]) {
    expect(data[k]).toEqual(http[k]);
  }
  expect(typeof data.knockToken).toBe("string");
});

test("the whole sender flow works over MCP, and knock_status without a token is public only", async () => {
  const { data: start } = await call(c, "start_knock", { owner: h.owner.address, message: "flow over mcp", payer: h.payer.address });
  const signature = await signQuote(h, start);
  const fin = await call(c, "finalize_knock", { knock_id: start.knockId, knock_token: start.knockToken, signature });
  expect(fin).toMatchObject({ isError: false, data: { state: "finalized" } });
  const sub = await call(c, "submit_knock", { knock_id: start.knockId, knock_token: start.knockToken });
  expect(sub).toMatchObject({ isError: false, data: { state: "submitted" } });

  const pub = await call(c, "knock_status", { knock_id: start.knockId });
  expect(pub.isError).toBe(false);
  for (const k of ["statusReason", "replyText", "tokenTotalRaw", "quoteExpiresAt"]) expect(pub.data).not.toHaveProperty(k);
  const priv = await call(c, "knock_status", { knock_id: start.knockId, knock_token: start.knockToken });
  expect(priv.data).toHaveProperty("tokenTotalRaw");
});

test("a wrong knock token maps to an error with status 401", async () => {
  const { data: start } = await call(c, "start_knock", { owner: h.owner.address, message: "wrong token", payer: h.payer.address });
  const r = await call(c, "submit_knock", { knock_id: start.knockId, knock_token: "nope" });
  expect(r).toMatchObject({ isError: true, data: { error: "unauthorized", status: 401 } });
});

test("a NUL message over MCP is invalid_message with status 400", async () => {
  const r = await call(c, "start_knock", { owner: h.owner.address, message: "a\u0000b", payer: h.payer.address });
  expect(r).toMatchObject({ isError: true, data: { error: "invalid_message", status: 400 } });
});

test("the IP rate limit counts MCP knocks", async () => {
  const h2 = await harness({ env: { RATE_IP_PER_HOUR: "1" } });
  const c2 = await mcpClient((u, i) => h2.app.request(u, i), "198.51.100.77");
  try {
    expect((await call(c2, "start_knock", { owner: h2.owner.address, message: "one", payer: h2.payer.address })).isError).toBe(false);
    const second = await call(c2, "start_knock", { owner: h2.owner.address, message: "two", payer: h2.payer.address });
    expect(second).toMatchObject({ isError: true, data: { error: "rate_limited", status: 429 } });
  } finally {
    await c2.close();
    await h2.stop();
  }
});

test("an unexpected error returns 'internal' with no raw text", async () => {
  class Broken extends KnockService {
    override async terms(): Promise<never> {
      throw new Error("fetch failed https://secret.example/key123");
    }
  }
  const server = buildSenderMcp(new Broken(h.runtime), "local");
  const [ct, st] = (await import("@modelcontextprotocol/sdk/inMemory.js")).InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const local = new Client({ name: "t", version: "0" });
  await local.connect(ct);
  const r = await call(local, "get_terms", { owner: h.owner.address });
  expect(r).toMatchObject({ isError: true, data: { error: "internal", status: 500 } });
  expect(JSON.stringify(r.data)).not.toContain("secret.example");
  expect(JSON.stringify(r.data)).not.toContain("key123");
  await local.close();
});

test("/mcp without a runtime answers 503 not_configured, and a body over 64 KB answers 413", async () => {
  const bare = createApp({});
  const res = await bare.request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  expect(res.status).toBe(503);
  expect(((await res.json()) as { error: string }).error).toBe("not_configured");
  const big = await h.request("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x: "a".repeat(70_000) }) });
  expect(big.status).toBe(413);
});

test("C5: /mcp accepts POST only; GET and DELETE answer 405", async () => {
  for (const method of ["GET", "DELETE"]) {
    const res = await h.request("/mcp", { method, headers: { accept: "application/json, text/event-stream" } });
    expect(res.status).toBe(405);
  }
});

test("a JSON-RPC batch to /mcp is refused with 400, so it cannot bypass the IP rate limit", async () => {
  const h2 = await harness({ env: { RATE_IP_PER_HOUR: "1" } });
  try {
    const callStart = (id: number) => ({
      jsonrpc: "2.0", id, method: "tools/call",
      params: { name: "start_knock", arguments: { owner: h2.owner.address, message: `batch ${id}`, payer: h2.payer.address } },
    });
    const res = await h2.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "fly-client-ip": "198.51.100.88" },
      body: JSON.stringify([callStart(1), callStart(2)]),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("batch_not_supported");
    const rows = await h2.db.select().from(knocks);
    expect(rows).toHaveLength(0);
  } finally {
    await h2.stop();
  }
});
