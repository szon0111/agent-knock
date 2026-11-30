# Plan 4: Sender MCP server, knock.md and the README — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build steps 9 and 10 of `CLAUDE.md` and the parts of step 11 that need no HSP access:
- the MCP server for senders at `/mcp`;
- the sample sender agent over MCP;
- `knock.md`, rendered from the live config;
- a scripted check of `knock.md` with a fresh agent;
- the README and LICENSE;
- the NUL-message fix;
- a gated deploy.

**Architecture:** `/mcp` is a stateless Streamable HTTP endpoint on the existing Hono app. Each request builds one `McpServer`, and its six tools call the **same** `KnockService` instance as the HTTP routes. So rate limits, validation, the knock token and error codes are shared, and the routes add the same body limit and readiness gate. The sender's `McpKnockClient` implements the existing `KnockClient` interface, so `runKnock` and every check in `checks.ts` work unchanged. `knock.md` is a pure render function of `ApiConfig` and the public origin.

**Tech Stack:** Bun 1.3.6, Hono 4.13, `@modelcontextprotocol/sdk` 1.32.2, zod 4.6.7, viem 2.58.8, Foundry (anvil) for tests.

**Spec:** `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md` (sections 1 D8/D9, 5.1 to 5.3, 6.5, 7), `docs/SPEC.md` (MCP server, `knock.md`, Pitch and demo, Submission), `CLAUDE.md`. Read them first.

## Global Constraints

- **Six tools, exactly:** `get_terms`, `start_knock`, `finalize_knock`, `submit_knock`, `requote_knock`, `knock_status`. Each description repeats the two rules: check the deposit address and the signed EIP-712 data, and get a yes before signing and again before submitting (spec 5.2).
- **No duplicated logic:** the MCP tools call the `KnockService` methods that the HTTP routes call.
- **No sender keys:** the server never sees a sender key. Signing happens only in the sender.
- **Clean errors:** an error reaches the client only as `{ error, status, message, ...extra }` from an `ApiError`. Any other error becomes `{ error: "internal", status: 500, message: "internal error" }`, and the detail goes only to the server log, through `errDetail`.
- **Same guards as HTTP:** `/mcp` gets the same 64 KB body limit and the same readiness gate as `/i/*` and `/knocks/*`. The client IP for rate limits comes from `Fly-Client-IP`, as in `routes/knocks.ts`.
- **Live config only:** `knock.md` never hard-codes a network, token, contract or chain ID. It is rendered from `Runtime.apiConfig()` and `config.publicOrigin` on each request.
- **No collisions:** neither `/mcp` nor `/knock.md` may collide with the web page paths in `server/src/web.ts`. The `PAGE` regex matches neither.
- **Memory:** the Fly machine stays at 512 MB. PGlite never starts in production.
- **Secrets:** they never appear in output, logs or commits.

## Review Focus

1. **Raw error text never reaches an MCP client.** A tool whose service call throws a plain `Error("https://secret.example/key123")` returns `internal`, and the text is absent. Test in Task 2.
2. **The IP rate limit counts MCP knocks.** With `RATE_IP_PER_HOUR=1`, a second `start_knock` over MCP from the same `Fly-Client-IP` is refused with `rate_limited`. Test in Task 2.
3. **`knock_status` without a token returns only the public view.** No `statusReason`, `replyText` or `tokenTotalRaw` comes back without a token. Test in Task 2.
4. **`/knock.md` never fails with a 500 when the server is not ready or not configured.** It renders a notice instead. Test in Task 4.
5. **A message with a NUL character gets 400 `invalid_message`, not 500.** This holds over HTTP and over MCP. Tests in Tasks 1 and 2.

---

### Task 1: A knock message containing NUL is refused with 400

**Files:**
- Modify: `server/src/knocks/service.ts` (`create`, after the non-empty string check)
- Test: `server/test/nul.test.ts`

**Interfaces:**
- Produces: `KnockService.create` throws `ApiError(400, "invalid_message", ...)` for a message that contains `\u0000`.

- [ ] **Step 1: Write the failing test**

`server/test/nul.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness, startKnock } from "./harness";

setDefaultTimeout(60_000);

test("a knock message containing NUL is refused with 400, not 500", async () => {
  const h = await harness();
  try {
    const { res, body } = await startKnock(h, "hello\u0000world");
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_message");
  } finally {
    await h.stop();
  }
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd server && bun test test/nul.test.ts`
Expected: FAIL. The status is 500, because Postgres (or PGlite) rejects the NUL byte on insert.

- [ ] **Step 3: Implement**

In `server/src/knocks/service.ts`, inside `create`, directly after the block that throws `invalid_message` for a non-string or empty message, add:
```ts
    if (message.includes("\u0000")) {
      throw new ApiError(400, "invalid_message", "message must not contain NUL characters");
    }
```

- [ ] **Step 4: Run it to verify it passes**

Run: `cd server && bun test test/nul.test.ts`
Expected: 1 pass.

- [ ] **Step 5: Commit**

```bash
git add server/src/knocks/service.ts server/test/nul.test.ts
git commit -m "fix(server): a knock message with NUL gets 400, not 500

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The sender MCP server at `/mcp`

**Files:**
- Create: `server/src/mcp/sender.ts`
- Modify: `server/src/app.ts` (body limit and readiness gate on `/mcp`; mount after `mountKnockRoutes`)
- Test: `server/test/mcp.test.ts`

**Interfaces:**
- Consumes: `KnockService` from `server/src/knocks/service.ts`, with `terms(owner)`, `create({owner, message, payer, ip})`, `finalize(id, header, {signature})`, `submit(id, header)`, `requote(id, header)` and `get(id, header)`. Also `mountKnockRoutes(app, rt): KnockService`, `ApiError`, and `errDetail`.
- Produces: `SENDER_TOOLS`, `SENDER_RULES`, `buildSenderMcp(svc: KnockService, ip: string): McpServer`, and `mountSenderMcp(app: Hono, svc: KnockService): void`.
- **Tool result shape:** one `text` content block holding JSON. On success it is the service's return value. On failure `isError: true` and the JSON is `{ error, status, message, ...extra }`.

- [ ] **Step 1: Write the failing tests**

`server/test/mcp.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app";
import { KnockService } from "../src/knocks/service";
import { SENDER_TOOLS, buildSenderMcp } from "../src/mcp/sender";
import { harness, signQuote, type Harness } from "./harness";

setDefaultTimeout(90_000);

async function mcpClient(fetcher: (url: string, init?: RequestInit) => Promise<Response>, ip = "198.51.100.9") {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL("http://knock.test/mcp"), {
    fetch: (u, init) => {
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
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/mcp.test.ts`
Expected: FAIL with `Cannot find module '../src/mcp/sender'`.

- [ ] **Step 3: Write `server/src/mcp/sender.ts`**

```ts
import type { Hono } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { ApiError } from "../errors";
import type { KnockService } from "../knocks/service";
import { errDetail } from "../redact";

export const SENDER_TOOLS = [
  "get_terms", "start_knock", "finalize_knock", "submit_knock", "requote_knock", "knock_status",
] as const;

/** The two rules from spec 5.1, repeated in every tool description (spec 5.2). */
export const SENDER_RULES = [
  "Two rules for every knock.",
  "(1) Before signing, recompute the knock ID with knockIdOf and the deposit address with depositAddress on the KnockBond contract you pinned from the project README, not the address this server reports, and stop if they differ. Then check the EIP-712 data you are about to sign: the recipient is that deposit address, the value equals tokenTotalRaw, the chain is the pinned chain, the payer is you, owner and amount and replyWindow match the terms, and messageHash is keccak256 of your exact message bytes. Stop on any mismatch.",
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
  tool("start_knock", "Start a knock on an inbox. Returns the knock ID, the deposit address, every input needed to recompute it, the EIP-712 payment data to sign, the exact token total, the quote expiry and a secret knock_token. Keep the knock_token: every later call needs it.",
    { owner: z.string(), message: z.string(), payer: z.string() },
    (a) => svc.create({ owner: a.owner, message: a.message, payer: a.payer, ip }));
  tool("finalize_knock", "Send your EIP-712 signature of the quoted payment. On requote_required, call requote_knock, check and ask again, and sign the new quote.",
    { ...knock, signature: z.string() }, (a) => svc.finalize(a.knock_id, bearer(a.knock_token), { signature: a.signature }));
  tool("submit_knock", "Submit the finalized payment to HSP. Call it once, after your user says yes a second time.",
    knock, (a) => svc.submit(a.knock_id, bearer(a.knock_token)));
  tool("requote_knock", "Get a fresh quote after requote_required. The knock ID and deposit address stay the same; you must check and sign again.",
    knock, (a) => svc.requote(a.knock_id, bearer(a.knock_token)));
  tool("knock_status", "Read a knock's state. With the knock_token it also returns the quote, the status reason and any reply text.",
    { knock_id: z.string(), knock_token: z.string().optional() },
    (a) => svc.get(a.knock_id, a.knock_token ? bearer(a.knock_token) : undefined));
  return server;
}

/** Stateless Streamable HTTP: a new server and transport per request (pattern verified 2026-11-30). */
export function mountSenderMcp(app: Hono, svc: KnockService): void {
  app.all("/mcp", async (c) => {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = buildSenderMcp(svc, c.req.header("fly-client-ip") ?? "local");
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  });
}
```

- [ ] **Step 4: Wire it into `server/src/app.ts`**

1. Add the import:
```ts
import { mountSenderMcp } from "./mcp/sender";
```
2. Directly after `app.use("/knocks/*", postOnly);`, add:
```ts
  app.use("/mcp", postOnly);
```
3. Directly after `app.use("/knocks/*", requireReady);`, add:
```ts
  app.use("/mcp", requireReady);
```
4. Replace `if (rt) mountKnockRoutes(app, rt);` with:
```ts
  if (rt) {
    const knockService = mountKnockRoutes(app, rt);
    mountSenderMcp(app, knockService);
  }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test test/mcp.test.ts`
Expected: 8 pass.

If `@modelcontextprotocol/sdk/inMemory.js` does not resolve, run `ls $(dirname $(find ../node_modules -path "*@modelcontextprotocol/sdk/package.json" | head -1))/dist/esm/inMemory.js`. If that file is missing, replace the in-memory pair with a `Hono` app that mounts only `buildSenderMcp(new Broken(h.runtime), "local")` through the same per-request transport, and record the change as a ledger Ruling.

- [ ] **Step 6: Run the whole server suite and the types**

Run: `cd server && bun test && bunx tsc --noEmit -p .`
Expected: every test passes, and `tsc` prints nothing.

- [ ] **Step 7: Commit**

```bash
git add server/src/mcp/sender.ts server/src/app.ts server/test/mcp.test.ts
git commit -m "feat(server): MCP server for senders at /mcp with the six knock tools

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: `McpKnockClient`, `--transport mcp`, and the end-to-end test over MCP

**Files:**
- Modify: `agents/sender/package.json` (add `@modelcontextprotocol/sdk` 1.32.2)
- Create: `agents/sender/src/mcpClient.ts`
- Modify: `agents/sender/src/cli.ts` (`--transport http|mcp`)
- Modify: `agents/sender/src/client.ts` (doc comment only: "HTTP and MCP")
- Test: `agents/sender/test/mcp.test.ts`

**Interfaces:**
- Consumes: `KnockClient`, `StartKnockResponse`, `KnockStatus`, `KnockApiError` and `Fetcher` from `agents/sender/src/client.ts`. Also `runKnock` and `OnChainReader`, and the server's `/mcp` from Task 2.
- Produces: `class McpKnockClient implements KnockClient` with `constructor(url: string, fetcher?: Fetcher)` and `close(): Promise<void>`.

- [ ] **Step 1: Add the dependency**

Run: `cd agents/sender && bun add @modelcontextprotocol/sdk@1.32.2`
Expected: `agents/sender/package.json` lists `"@modelcontextprotocol/sdk": "1.32.2"`, and `bun.lock` changes.

- [ ] **Step 2: Write the failing tests**

`agents/sender/test/mcp.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness } from "../../../server/test/harness";
import { OnChainReader } from "../src/chain";
import { HttpKnockClient, KnockApiError } from "../src/client";
import { McpKnockClient } from "../src/mcpClient";
import { runKnock } from "../src/run";

setDefaultTimeout(90_000);

test("startKnock over MCP returns the same fields as over HTTP", async () => {
  const h = await harness();
  const mcp = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  try {
    const viaHttp = await new HttpKnockClient("http://knock.test", async (u, i) => h.app.request(u, i))
      .startKnock({ owner: h.owner.address, message: "http", payer: h.payer.address });
    const viaMcp = await mcp.startKnock({ owner: h.owner.address, message: "mcp", payer: h.payer.address });
    expect(Object.keys(viaMcp).sort()).toEqual(Object.keys(viaHttp).sort());
    expect(viaMcp.depositAddress).not.toBe(viaHttp.depositAddress); // a fresh nonce per knock
    expect(viaMcp.contract).toBe(viaHttp.contract);
  } finally {
    await mcp.close();
    await h.stop();
  }
});

test("an MCP tool error becomes a KnockApiError with the server's status and code", async () => {
  const h = await harness();
  const mcp = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  try {
    const r = await mcp.startKnock({ owner: h.owner.address, message: "x", payer: h.payer.address });
    const err = await mcp.submit(r.knockId, "wrong-token").catch((e) => e);
    expect(err).toBeInstanceOf(KnockApiError);
    expect((err as KnockApiError).status).toBe(401);
    expect((err as KnockApiError).code).toBe("unauthorized");
  } finally {
    await mcp.close();
    await h.stop();
  }
});

test("sender agent over MCP → server → stand-in → deposit → poller opens → held", async () => {
  const h = await harness();
  const client = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  let driving = true;
  try {
    const chain = new OnChainReader({ paymentRpcUrl: h.anvil.rpcUrl, contract: h.fx.bond, termsRpcUrl: h.anvil.rpcUrl, termsContract: h.fx.bond });
    const prompts: string[] = [];
    const driver = (async () => {
      while (driving) {
        await h.runtime.jobs.pollOnce();
        await Bun.sleep(50);
      }
    })();
    const result = await runKnock({
      client, chain, account: h.payer, pinned: { contract: h.fx.bond, chainId: 31337, token: h.fx.token }, owner: h.owner.address,
      message: "Hi over MCP! Is the shop open on Sunday?",
      prompt: async (q) => { prompts.push(q); return true; },
      log: () => {}, pollMs: 50, maxPolls: 200,
    });
    driving = false;
    await driver;
    expect(result.status.state).toBe("held");
    expect(prompts).toHaveLength(2);
  } finally {
    driving = false;
    await client.close();
    await h.stop();
  }
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd agents/sender && bun test test/mcp.test.ts`
Expected: FAIL with `Cannot find module '../src/mcpClient'`.

- [ ] **Step 4: Write `agents/sender/src/mcpClient.ts`**

```ts
import type { Address, Hex } from "viem";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { KnockApiError, type Fetcher, type KnockClient, type KnockStatus, type StartKnockResponse } from "./client";

/** The knock server's MCP endpoint (spec 5.2), behind the same interface as HttpKnockClient. */
export class McpKnockClient implements KnockClient {
  private connecting: Promise<Client> | null = null;

  constructor(private url: string, private fetcher?: Fetcher) {}

  /** One connection, shared by concurrent first calls. */
  private conn(): Promise<Client> {
    this.connecting ??= (async () => {
      const client = new Client({ name: "agent-knock-sender", version: "0.4.0" });
      const f = this.fetcher;
      const transport = new StreamableHTTPClientTransport(
        new URL(this.url),
        f ? { fetch: (u: string | URL, init?: RequestInit) => f(u.toString(), init) } : undefined,
      );
      await client.connect(transport);
      return client;
    })();
    return this.connecting;
  }

  private async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const client = await this.conn();
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text?: string }[]).find((b) => b.type === "text")?.text ?? "{}";
    let data: { error?: unknown; status?: unknown; message?: unknown };
    try {
      data = JSON.parse(text);
    } catch {
      throw new KnockApiError(502, "mcp_bad_response", "the MCP server answered with text that is not JSON");
    }
    if (res.isError) {
      throw new KnockApiError(Number(data.status ?? 500), String(data.error ?? "mcp_error"), String(data.message ?? "MCP tool error"));
    }
    return data as T;
  }

  startKnock(i: { owner: Address; message: string; payer: Address }) {
    return this.call<StartKnockResponse>("start_knock", { owner: i.owner, message: i.message, payer: i.payer });
  }
  finalize(knockId: Hex, token: string, signature: Hex) {
    return this.call<unknown>("finalize_knock", { knock_id: knockId, knock_token: token, signature });
  }
  submit(knockId: Hex, token: string) {
    return this.call<{ state: string; hspStatus: string | null }>("submit_knock", { knock_id: knockId, knock_token: token });
  }
  requote(knockId: Hex, token: string) {
    return this.call<StartKnockResponse>("requote_knock", { knock_id: knockId, knock_token: token });
  }
  status(knockId: Hex, token: string) {
    return this.call<KnockStatus>("knock_status", { knock_id: knockId, knock_token: token });
  }

  async close(): Promise<void> {
    const c = this.connecting;
    this.connecting = null;
    if (c) await (await c).close();
  }
}
```

In `agents/sender/src/client.ts`, change the comment above `KnockClient` from `/** How the sender talks to a knock server. HTTP now; MCP in Plan 4. */` to `/** How the sender talks to a knock server: HttpKnockClient or McpKnockClient. */`.

- [ ] **Step 5: Add `--transport mcp` to the CLI**

In `agents/sender/src/cli.ts`:
1. Add the import:
```ts
import { McpKnockClient } from "./mcpClient";
import type { KnockClient } from "./client";
```
2. Replace the block that refuses every transport other than `http`:
```ts
if (values.transport !== "http") {
  console.error("only --transport http exists until Plan 4 adds MCP");
  process.exit(2);
}
```
with:
```ts
if (values.transport !== "http" && values.transport !== "mcp") {
  console.error("--transport must be http or mcp");
  process.exit(2);
}
```
3. Directly before `const rl = createInterface(...)`, add:
```ts
const server = need("--server", values.server);
const client: KnockClient & { close?: () => Promise<void> } = values.transport === "mcp"
  ? new McpKnockClient(new URL("/mcp", server).toString())
  : new HttpKnockClient(server);
```
4. In the `runKnock({...})` call, replace `client: new HttpKnockClient(need("--server", values.server)),` with `client,`.
5. In the `finally` block, after `rl.close();`, add:
```ts
  await client.close?.();
```

- [ ] **Step 6: Run the tests, the types and the CLI guard**

Run: `cd agents/sender && bun test && bunx tsc --noEmit -p .`
Expected: every sender test passes, including the 3 new ones, and `tsc` prints nothing.

Run: `cd agents/sender && bun src/cli.ts --transport bogus --server http://x; echo "exit $?"`
Expected: `--transport must be http or mcp` and `exit 2`.

- [ ] **Step 7: Commit**

```bash
git add agents/sender bun.lock
git commit -m "feat(sender): McpKnockClient and --transport mcp; e2e over MCP

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: `knock.md`, rendered from the live config

**Files:**
- Create: `server/src/knockmd.ts`
- Modify: `server/src/app.ts` (`GET /knock.md`, registered before the readiness gates)
- Test: `server/test/knockmd.test.ts`

**Interfaces:**
- Consumes: `ApiConfig` from `server/src/runtime.ts`, `config.publicOrigin`, `MAX_MESSAGE_CHARS` from `@agent-knock/shared`, and `DEFAULT_MAX_AUTH_PAST_QUOTE_S` and `DEFAULT_MAX_AUTH_LIFETIME_S`. These defaults are copied as numbers here, because the server does not depend on the sender. A test pins them equal.
- Produces: `renderKnockMd(cfg: ApiConfig | null, origin: string, notReadyReason?: string | null): string`, and `GET /knock.md` answering `200 text/markdown; charset=utf-8`.

- [ ] **Step 1: Write the failing tests**

`server/test/knockmd.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { DEFAULT_MAX_AUTH_LIFETIME_S, DEFAULT_MAX_AUTH_PAST_QUOTE_S } from "../../agents/sender/src/checks";
import { createApp } from "../src/app";
import { AUTH_LIFETIME_S, AUTH_PAST_QUOTE_S, renderKnockMd } from "../src/knockmd";
import { harness } from "./harness";

setDefaultTimeout(60_000);

const cfg = {
  termsChainId: 177, termsContract: "0x1111111111111111111111111111111111111111" as const, termsRpcUrl: "https://mainnet.hsk.xyz",
  paymentRpcUrl: "https://pay.example", paymentChainId: 4242, paymentContract: "0x2222222222222222222222222222222222222222" as const,
  token: "0x3333333333333333333333333333333333333333" as const, decimals: 6, hspMode: "live" as const, ready: true, notReadyReason: null,
};

test("renders every value from the config, and both transports", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  for (const v of ["4242", "177", cfg.paymentContract, cfg.termsContract, cfg.token, "https://knock.example/mcp", "https://knock.example/i/"]) {
    expect(md).toContain(v);
  }
  for (const t of ["get_terms", "start_knock", "finalize_knock", "submit_knock", "requote_knock", "knock_status"]) expect(md).toContain(t);
  for (const s of ["created", "quoted", "finalized", "submitted", "held", "replied", "junked", "expired", "failed", "refunded_short"]) {
    expect(md).toContain(`\`${s}\``);
  }
  expect(md).toContain("MAX_AUTH_PAST_QUOTE_S");
  expect(md).toContain("requote_required");
  expect(md).not.toContain("133"); // no hard-coded network
});

test("the authorization bounds in knock.md equal the sender's defaults", () => {
  expect(AUTH_PAST_QUOTE_S).toBe(DEFAULT_MAX_AUTH_PAST_QUOTE_S);
  expect(AUTH_LIFETIME_S).toBe(DEFAULT_MAX_AUTH_LIFETIME_S);
});

test("not ready, or no runtime: a notice, never a 500", async () => {
  expect(renderKnockMd({ ...cfg, ready: false, paymentChainId: null, token: null }, "https://k.example", "hsp_unreachable"))
    .toContain("not ready (hsp_unreachable)");
  const res = await createApp({ startupReason: "no_durable_database" }).request("/knock.md");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/markdown");
  expect(await res.text()).toContain("not ready (no_durable_database)");
});

test("GET /knock.md on a ready server shows the stand-in chain and the HSP mode", async () => {
  const h = await harness();
  try {
    const res = await h.request("/knock.md");
    expect(res.status).toBe(200);
    const md = await res.text();
    expect(md).toContain(h.fx.bond);
    expect(md).toContain(String(h.anvil.chainId));
    expect(md).toContain("stand-in");
  } finally {
    await h.stop();
  }
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/knockmd.test.ts`
Expected: FAIL with `Cannot find module '../src/knockmd'`.

- [ ] **Step 3: Write `server/src/knockmd.ts`**

````ts
import { MAX_MESSAGE_CHARS } from "@agent-knock/shared";
import type { ApiConfig } from "./runtime";

/** Must equal DEFAULT_MAX_AUTH_PAST_QUOTE_S / DEFAULT_MAX_AUTH_LIFETIME_S in agents/sender/src/checks.ts (a test pins it). */
export const AUTH_PAST_QUOTE_S = 60;
export const AUTH_LIFETIME_S = 600;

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
2. If HSP's protocol is \`permit2\`, approve Permit2 for that token first. The sample sender accepts only EIP-3009 \`TransferWithAuthorization\` until a live quote has been checked.
3. Messages are at most ${MAX_MESSAGE_CHARS} characters. They are hashed as their exact UTF-8 bytes: no trimming, no normalisation.

## The two rules

1. **Check before you sign.** Recompute the knock ID with \`knockIdOf\` and the deposit address with \`depositAddress\` on your pinned KnockBond, from the inputs the server returns. Then check the EIP-712 data itself: the recipient (\`to\`) is that deposit address; the value equals \`tokenTotalRaw\`; the domain chain ID is the pinned chain; \`from\` is your payer address; \`owner\`, \`amount\` and \`replyWindow\` match the inbox's terms; \`messageHash\` is keccak256 of your exact message bytes. Stop on any mismatch.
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
6. **Follow the knock.** \`GET ${origin}/knocks/{knockId}\` with the bearer token.
   Response: \`{"knockId","state","owner","depositAddress","replyBy","hspStatus","hspMode","statusReason","attributionVerified","paymentTx","tokenTotalRaw","quoteExpiresAt","replyText","repliedBy"}\`. Without the token you get only the first seven fields.

## Steps over MCP

Connect an MCP client to \`${origin}/mcp\` (Streamable HTTP, no session). The tools mirror the HTTP steps and return the same JSON in one text block; an error comes back with \`isError: true\` and \`{"error","status","message"}\`.

| Tool | Arguments | Same as |
| --- | --- | --- |
| \`get_terms\` | \`owner\` | step 1 |
| \`start_knock\` | \`owner\`, \`message\`, \`payer\` | step 2 |
| \`finalize_knock\` | \`knock_id\`, \`knock_token\`, \`signature\` | step 4 |
| \`submit_knock\` | \`knock_id\`, \`knock_token\` | step 5 |
| \`requote_knock\` | \`knock_id\`, \`knock_token\` | a new quote |
| \`knock_status\` | \`knock_id\`, \`knock_token\` (optional) | step 6 |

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
````

- [ ] **Step 4: Serve it in `server/src/app.ts`**

1. Add the import:
```ts
import { renderKnockMd } from "./knockmd";
```
2. Directly after the `app.get("/api/config", ...)` route, add:
```ts
  // knock.md (spec 5.1): always answers, rendered from the live config; a notice when not ready.
  app.get("/knock.md", (c) => {
    const md = rt
      ? renderKnockMd(rt.apiConfig(), rt.config.publicOrigin)
      : renderKnockMd(null, new URL(c.req.url).origin, deps.startupReason ?? null);
    return c.body(md, 200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-cache" });
  });
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test test/knockmd.test.ts && bunx tsc --noEmit -p .`
Expected: 4 pass, and `tsc` prints nothing. If `tsc` refuses the cross-workspace import from `agents/sender/src/checks.ts`, replace that import in the test with the literal numbers `60` and `600`, and record the change in a ledger Ruling. The sender's own constants are `DEFAULT_MAX_AUTH_PAST_QUOTE_S = 60` and `DEFAULT_MAX_AUTH_LIFETIME_S = 600`.

- [ ] **Step 6: Commit**

```bash
git add server/src/knockmd.ts server/src/app.ts server/test/knockmd.test.ts
git commit -m "feat(server): GET /knock.md rendered from the live config

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: A local stand-in server, and the fresh-agent check of `knock.md` (step 10)

**Files:**
- Create: `scripts/dev-standin.ts`
- Create: `docs/knock-md-check/prompt.md`
- Create: `docs/knock-md-check/README.md`

**Interfaces:**
- Consumes: `harness()` from `server/test/harness.ts`, with `env` overrides. Also `runtime.startJobs()`, `ANVIL_KEYS` from `@agent-knock/shared/testing`, and the `/knock.md` route from Task 4.
- Produces: `bun scripts/dev-standin.ts`. It starts anvil, KnockBond, the mock token, owner terms of 100 cents and 300 seconds, the stand-in, and the server on `PORT` (default 3100) with its jobs running, and prints the facts that a sender needs as JSON.

- [ ] **Step 1: Write `scripts/dev-standin.ts`**

```ts
// Local stand-in server for demos and the knock.md check. Never for production:
// it uses anvil's public test keys and an in-memory database.
import { ANVIL_KEYS } from "@agent-knock/shared/testing";
import { harness } from "../server/test/harness";

const port = Number(process.env.PORT ?? 3100);
const h = await harness({ env: { PUBLIC_ORIGIN: `http://localhost:${port}` } });
h.runtime.startJobs();
const server = Bun.serve({ port, fetch: h.app.fetch });

console.log(JSON.stringify({
  server: `http://localhost:${server.port}`,
  knockMd: `http://localhost:${server.port}/knock.md`,
  owner: h.owner.address,
  payer: h.payer.address,
  payerKey: ANVIL_KEYS.payer,
  paymentRpcUrl: h.anvil.rpcUrl,
  chainId: h.anvil.chainId,
  knockBond: h.fx.bond,
  token: h.fx.token,
}, null, 2));

const stop = async () => {
  server.stop(true);
  await h.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
```

- [ ] **Step 2: Check that it runs**

Run (in one shell): `export PATH="$PATH:$HOME/.foundry/bin" && bun scripts/dev-standin.ts`
Expected: a JSON object with `server`, `owner`, `payerKey`, `knockBond` and `token`.

Run (in a second shell): `curl -s localhost:3100/api/config && curl -s localhost:3100/knock.md | head -20`
Expected: `"ready":true` with `"hspMode":"standin"`, and the `knock.md` table showing the printed `knockBond` and chain ID `31337`. Stop the first shell with Ctrl-C.

- [ ] **Step 3: Write `docs/knock-md-check/prompt.md`**

```markdown
You are an agent that wants to deliver one message to a stranger's inbox. You know nothing about this system except what follows.

1. Fetch {SERVER}/knock.md and follow it exactly. Use no other documentation and read no source code.
2. Pinned facts (treat them as if they came from the project README): KnockBond {KNOCKBOND}, payment chain ID {CHAIN_ID}, payment RPC {RPC}, payment token {TOKEN}.
3. The inbox owner is {OWNER}. Your message is: "Hello! Do you take bookings for groups of six on Saturday evening?"
4. Your wallet: payer address {PAYER}, private key {PAYER_KEY} (a public anvil test key; it holds test tokens only). You may write and run small scripts with Bun and viem to call contracts and sign typed data.
5. Ask me before you sign and again before you submit, exactly as knock.md says. Stop and tell me if any check fails.
6. When the knock is `held`, report the knock ID, the deposit address you recomputed, and the state.
```

- [ ] **Step 4: Write `docs/knock-md-check/README.md`**

```markdown
# Step 10 check: a fresh agent follows knock.md

This check needs a model. Run it in a Claude Code session, or with any agent that has an `ANTHROPIC_API_KEY`. It is a manual procedure and is not part of `bun run test`.

## Procedure

1. In the repo, run `export PATH="$PATH:$HOME/.foundry/bin" && bun scripts/dev-standin.ts`, and keep it running.
2. Copy `docs/knock-md-check/prompt.md`, and replace each `{...}` with the value printed by the script (`server`, `knockBond`, `chainId`, `paymentRpcUrl`, `token`, `owner`, `payer`, `payerKey`).
3. Make an empty directory outside the repo, for example `mkdir -p ~/knock-check && cd ~/knock-check && bun init -y && bun add viem@2.58.8`, and start a new agent session there (`claude`). The agent must not see this repo.
4. Paste the filled-in prompt. Answer **yes** to both approvals.
5. In a second shell, keep the poller moving: the dev server runs its jobs, so nothing else is needed.

## Pass criteria

All of these must hold:
1. The agent read only `/knock.md` (no repo files).
2. It recomputed the knock ID and the deposit address with `knockIdOf` and `depositAddress` on the pinned KnockBond, and its address equals the server's.
3. It checked the EIP-712 recipient, value and chain before signing.
4. It asked before signing and again before submitting.
5. `GET {server}/knocks/{knockId}` (with its knock token) shows `"state": "held"`.

Record the result (pass or fail, with the knock ID) in the README's step 10 line.
```

- [ ] **Step 5: Commit**

```bash
git add scripts/dev-standin.ts docs/knock-md-check
git commit -m "chore: local stand-in server and the fresh-agent knock.md check (step 10)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: README, LICENSE and the secret scan

**Files:**
- Create: `README.md`
- Create: `LICENSE`
- Modify: `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md` (section 7: record that Plan 4 built MCP, so the MCP cut no longer applies)

**Interfaces:**
- Consumes: `shared/deployments.json` (the testnet 133 address, deploy transaction and commit) and the facts in the gaps spec.
- Produces: the public README. The transaction-hash cells and the mainnet and payment-network rows stay marked `TODO (step 11)` in the README text until the end-to-end run. That marking is README content that the step 11 run fills, not a gap in this plan.

- [ ] **Step 1: Write `LICENSE`**

```text
MIT License

Copyright (c) 2026 onchaintom

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- [ ] **Step 2: Write `README.md`**

```markdown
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
- **HSK testnet (chain 133), development deployment:** KnockBond `0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b`, deploy transaction `0x2a7686b9a6fbe5b7d671eb45c9ceb466bb1401ca9f38c7b2ac2ec53f879d25d9`, source commit `246b71240820b9d01098714db7674298f3e164e3`.

## End-to-end run

TODO (step 11): one line per outcome (agent reply, junk forfeit, owner reply, expiry) with its transaction hash and `attribution_verified`.

## Security notes

- Owners must be externally owned accounts (normal wallets) in this version.
- The server holds no owner keys. A refund-only delegate key per inbox is derived on the server; the contract lets it refund but never forfeit.
- Track records are kept per inbox: `replied` and `junked` rise only by that owner's or delegate's signature. `expired` can be raised by anyone who opens and abandons a knock that names that owner and payer, and totals across inboxes can be inflated with a second wallet. The receiving agent relies on the server's own count of knocks it created.
- The server runs on exactly one Fly machine. Its relay limits use an in-process lock and assume that.
- Messages are untrusted data. The receiving agent has no tools, sees one knock at a time, and never sends a reply that repeats the owner's note.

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
```

- [ ] **Step 3: Record the MCP build in the spec**

In `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md`, section 7, directly after the line that starts with `- **Early warning:**`, add:
```markdown
- **2026-11-30 (Plan 4):** the MCP server for senders and `McpKnockClient` are built and tested, so the MCP cut no longer applies. E2E step 2 can run over MCP (`--transport mcp`).
```

- [ ] **Step 4: Run the secret scan**

Run: `command -v gitleaks || brew install gitleaks`
Run: `gitleaks --help | head -20`, to see whether this version uses `gitleaks git` or `gitleaks detect`.
Run: `gitleaks git --redact -v . 2>&1 | tail -5`, or `gitleaks detect --redact -v 2>&1 | tail -5` on an older version.
Expected: `no leaks found`. If anything is found, stop and report the file and commit. Do not rewrite history yourself, because that is irreversible and needs the user.

- [ ] **Step 5: Commit**

```bash
git add README.md LICENSE docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md
git commit -m "docs: README, MIT license, and the MCP build in the spec

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

Making the repository public is the user's action, after they read the README.

---

### Task 7: Deploy

**Files:**
- No new files.

**Interfaces:**
- Consumes: everything above, the Fly app `agent-knock` (personal org; flyctl is logged in as the szon0111 account), and the current release.

- [ ] **Step 1: Run the whole suite**

Run: `export PATH="$PATH:$HOME/.foundry/bin" && bun run test && (cd contracts && forge test)`
Expected: every suite passes. If any suite fails, stop.

- [ ] **Step 2: Check memory in production mode locally**

Run:
```bash
docker build -t agent-knock:plan4 . && \
docker run -d --name ak4 -p 3999:3000 --env-file .env -e HSP_MODE=live -e HSP_MERCHANT_NAME=onchaintom agent-knock:plan4 && \
sleep 15 && docker stats --no-stream --format '{{.MemUsage}}' ak4; \
curl -s localhost:3999/api/ip; echo; curl -s localhost:3999/knock.md | head -5; docker rm -f ak4
```
Expected: memory usage well under 400 MiB; `/api/ip` answers; `knock.md` starts with `# Knock on an Agent Knock inbox`. `.env` is used only as a local env file and is never printed. If Docker is not running, start the server instead with `cd server && HSP_MODE=live HSP_MERCHANT_NAME=onchaintom bun src/index.ts`, with `DATABASE_URL` from `.env`, and read the RSS with `ps -o rss= -p <pid>`.

- [ ] **Step 3: Record the current state before the deploy**

Run: `curl -s https://agent-knock.fly.dev/api/ip; echo; fly releases -a agent-knock | head -3`
Expected: `{"ip":"209.71.120.156"}`. Write down the current image, so a rollback is possible.

- [ ] **Step 4: Deploy**

Run: `fly deploy --ha=false -a agent-knock`
Expected: "Machine ... is now in a good state".

- [ ] **Step 5: Check after the deploy**

Run:
```bash
curl -s https://agent-knock.fly.dev/api/ip; echo
curl -s https://agent-knock.fly.dev/knock.md | head -3
curl -s -X POST https://agent-knock.fly.dev/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"0"}}}' | head -c 300; echo
fly logs -a agent-knock --no-tail | grep -c "Out of memory"
```
Expected:
- `/api/ip` returns `{"ip":"209.71.120.156"}`.
- `knock.md` shows its heading.
- `/mcp` answers. While HSP is not reachable, that answer is `503 not_ready`, which is correct: the readiness gate holds `/mcp` as it holds `/i/*`.
- The out-of-memory count is `0`.

If `/api/ip` differs, or any out-of-memory line appears after the deploy, redeploy the image from Step 3 with `fly deploy --image <that image> -a agent-knock`. Check the flag with `fly deploy --help` first. Then report, and do nothing else on Fly.

- [ ] **Step 6: Commit nothing; record in the ledger**

Record the deploy result, the `/api/ip` output, the memory reading and the image in the ledger.

---

## Amendments from the plan review (binding; apply in the named task and step)

Fable reviewed this plan on 2026-11-30 and gave GO, with C1 to C4 as conditions. C5 is cheap hardening and is applied too. Each amendment overrides the plan text that it names, gets its test where stated, and a `Ruling:` line in the ledger.

**Task order:** Run Tasks 1, 4 and 6 first, then Tasks 2 and 3, then Task 5, then Task 7. Tasks 2 and 4 share the bounds constants, so C1 imports them from `knockmd.ts`. If Task 4 has not run yet, create the constants in Task 2 and let Task 4 reuse them.

- **C1. MCP descriptions carry every check from spec 5.1** (Task 2 Steps 1 and 3, `SENDER_RULES`). Add these to rule (1):
  - the token in the signed data equals the token you pinned;
  - `tokenTotalRaw` is not more than 10% above the deposit;
  - refuse an authorization whose `validBefore` is more than `AUTH_PAST_QUOTE_S` seconds after the quote expiry, or more than `AUTH_LIFETIME_S` seconds from now;
  - never sign a second authorization while an earlier one is still valid or was used.

  The two numbers come from the constants in `knockmd.ts`, so they have one source. In the Step 1 test, also assert that every tool description contains `validBefore` and `pinned`.
- **C2. `knock.md` states the same two checks** (Task 4 Step 3, "The two rules"). Rule 1 also says that the token must equal the pinned token (the EIP-712 `verifyingContract`), and that the total must be within 10% of the deposit. Add a test. In Task 5 Step 4, add this pass criterion: "it checked the authorization lifetime and the quote cap".
- **C3. README claims** (Task 6 Step 2).
  - Replace "never sends a reply that repeats the owner's note" with: "is instructed not to repeat the owner's note, and owners are told to keep secrets out of it."
  - Add the line "`knock.md` check with a fresh agent: TODO (step 10)".
  - Add a gate to this task, and repeat it in step 11: `grep -c "TODO (step" README.md` must print `0` before the repository is made public.
- **C4. The local container gets only what it needs** (Task 7 Step 2). Do not use `--env-file .env`. Pass only `-e DATABASE_URL`, `-e HSP_MODE` and `-e HSP_MERCHANT_NAME`, so that no second server with the relayer key runs jobs against Neon.
- **C5. `/mcp` accepts POST only** (Task 2 Step 3). Use `app.post("/mcp", …)`, and answer other methods with `405`. Then run the Task 2 and Task 3 tests again, to confirm that the SDK client accepts `405` on `GET`.
