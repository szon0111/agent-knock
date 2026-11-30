# Plan 5: Live HSP readiness — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When HSP unblocks the Fly IP `209.71.120.156`, build step 5 (switch to live HSP) takes minutes, not hours. The plan does this with a read-only probe of the live HSP schema, an automatic comparison against `server/src/hsp/fields.ts`, Permit2 support in the sender, the live chain settings already set on Fly, and a step-by-step runbook.

**Architecture:**
- **The probe** (`server/src/hsp/probe.ts`) uses the MCP SDK client. It runs on the Fly machine through `fly ssh console`, because only that IP is allowlisted. It lists the tools and their schemas, calls only `get_chain_config`, and prints one JSON snapshot between markers.
- **The comparison** (`server/src/hsp/compare.ts`) is a pure function. It reads that snapshot and an `EXPECTED` table kept in `fields.ts`, which is the only file that knows HSP field names.
- **Permit2** support lives in `paymentTarget` (in `shared/`) and in the sender's checks and run loop. It accepts only `PermitWitnessTransferFrom` with a `witness.to` recipient at the canonical Permit2 address, and it verifies that address on the chain.
- **Fly** gets the terms-chain and payment-chain settings for HSK testnet 133, plus the relayer key as a secret. The server then becomes ready as soon as `get_chain_config` succeeds, if HSP pays on chain 133.

**Tech Stack:** Bun 1.3.6, Hono 4, `@modelcontextprotocol/sdk` 1.32.2, viem 2.58.8, Foundry (forge 1.10.1, anvil), flyctl 0.5.19.

**Spec:** `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md`. The sections that apply are D7 and D9, 3.1 to 3.7, 5.1 to 5.3 (including the `MAX_AUTH_*` bounds note) and 7. Also `docs/SPEC.md`, "HSP integration". Read both before you start.

## Global Constraints

- The probe never calls any HSP tool except `get_chain_config`. It never creates an order, prepares a payment or submits a payment.
- `server/src/hsp/fields.ts` stays the only file that knows HSP tool names and field names. The stand-in mirrors it.
- The Permit2 address is `0x000000000022D473030F116dDEE9F6B43aC78BA3`. It is hard-coded in `shared/src/permit2.ts`, checked for code on the pinned payment chain, and never taken from the server.
- A Permit2 payment is accepted only as `PermitWitnessTransferFrom` with a `witness.to` recipient. A `PermitTransferFrom` without a witness does not bind the recipient, and the sender refuses it.
- Never hold two live authorizations. This applies to Permit2 as well: use its `deadline` in place of `validBefore`, and its `nonceBitmap` bit in place of `authorizationState`.
- Secrets (`RELAYER_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `DATABASE_URL`, `SESSION_SECRET`, `DELEGATE_MASTER_SECRET`) are never printed, logged or committed. They move to Fly only through `fly secrets import --stage` on stdin.
- PGlite never starts in production. The Fly machine has 512 MB of memory.
- Exactly one Fly machine.
- `/api/ip` must return `{"ip":"209.71.120.156"}` before and after every deploy.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **An unpinned Permit2 spender.** HSP's spender address is not known in advance. When `PERMIT2_SPENDER` is unset, the sign prompt must name the spender, so a person can see who may pull the funds. The test is in Task 4.
2. **The Permit2 nonce as a hex string or a decimal string.** `paymentTarget` must give the same `nonce` for both forms. The test is in Task 3.
3. **HSP answers the probe with an HTML block page (Cloudflare) or with HTTP 403.** The probe must return a snapshot with `chainConfig.ok: false` and a short one-line error, must not throw, and the script must exit with 1. The test is in Task 2.
4. **A knock ID with uppercase hex.** It must find the same knock, because stored IDs are lowercase. The test is in Task 6.
5. **`fly ssh` output with extra lines** before and after the snapshot. `extractSnapshot` must still read it. The test is in Task 2.

---

### Task 1: Expected HSP fields and the snapshot comparison

**Files:**
- Modify: `server/src/hsp/fields.ts` (append the `EXPECTED` table)
- Create: `server/src/hsp/compare.ts`
- Test: `server/test/compare.test.ts`

**Interfaces:**
- Consumes: `TOOLS`, `parseChainConfig`, `createOrderArgs`, `prepareArgs`, `finalizeArgs`, `submitArgs` and `queryArgs` from `fields.ts`, all as they are today.
- Produces:
  - `EXPECTED: Record<HspToolName, { args: readonly string[]; result: readonly string[] }>` in `fields.ts`.
  - In `compare.ts`: `ToolSchema`, `HspSnapshot`, `Finding`, `SNAPSHOT_BEGIN`, `SNAPSHOT_END`, `compareSnapshot(s: HspSnapshot): Finding[]`, `formatFindings(f: Finding[]): string` and `extractSnapshot(text: string): HspSnapshot`.

- [ ] **Step 1: Write the failing test**

`server/test/compare.test.ts`:
```ts
import { expect, test } from "bun:test";
import type { Address, Hex } from "viem";
import {
  EXPECTED, TOOLS, createOrderArgs, finalizeArgs, prepareArgs, queryArgs, submitArgs,
} from "../src/hsp/fields";
import {
  SNAPSHOT_BEGIN, SNAPSHOT_END, compareSnapshot, extractSnapshot, formatFindings, type HspSnapshot,
} from "../src/hsp/compare";

const chain = { network: "hashkey-testnet", chainId: 133, token: "0x0000000000000000000000000000000000000abc" as Address, decimals: 6, protocol: "eip3009" };
const sorted = (o: object) => Object.keys(o).sort();

test("EXPECTED args are exactly the keys fields.ts sends", () => {
  const knockId = `0x${"11".repeat(32)}` as Hex;
  expect(sorted(createOrderArgs({ knockId, payTo: chain.token, amountUsdCents: 100n, cartExpiry: new Date(), chain }, "m")))
    .toEqual([...EXPECTED.create_order.args].sort());
  expect(sorted(prepareArgs({ flowId: "f", payer: chain.token, protocol: "eip3009" }))).toEqual([...EXPECTED.prepare_payment.args].sort());
  expect(sorted(finalizeArgs({
    signature: "0x00",
    prepared: { eip712: { domain: {}, types: {}, primaryType: "X", message: {} }, tokenTotalRaw: 1n, quoteExpiresAt: new Date(), cartHash: "c", paymentPayload: {}, paymentMandateContents: {} },
  }))).toEqual([...EXPECTED.finalize_payment.args].sort());
  expect(sorted(submitArgs({ paymentMandateJson: "{}" }))).toEqual([...EXPECTED.submit_payment.args].sort());
  expect(sorted(queryArgs("f", "m"))).toEqual([...EXPECTED.query_payment.args].sort());
  expect(Object.keys(EXPECTED).sort()).toEqual(Object.values(TOOLS).sort());
});

/** A snapshot that matches fields.ts exactly. */
function matching(): HspSnapshot {
  return {
    probedAt: "2026-12-01T00:00:00.000Z", url: "https://hsp.example/", server: { name: "hsp" },
    tools: Object.entries(EXPECTED).map(([name, e]) => ({
      name, inputSchema: { type: "object", properties: Object.fromEntries(e.args.map((a) => [a, {}])), required: [...e.args] },
    })),
    chainConfig: { ok: true, raw: { network: "hashkey-testnet", chain_id: 133, token_address: chain.token, decimals: 6, protocol: "eip3009" } },
  };
}

test("a matching snapshot has no mismatches", () => {
  const f = compareSnapshot(matching());
  expect(f.filter((x) => x.level === "mismatch")).toEqual([]);
  expect(formatFindings(f)).toContain("0 mismatches");
});

test("renamed, newly required and missing fields are mismatches", () => {
  const s = matching();
  const prep = s.tools.find((t) => t.name === "prepare_payment")!;
  prep.inputSchema = { type: "object", properties: { flow_id: {}, payer: {}, protocol: {} }, required: ["flow_id", "payer", "protocol"] };
  s.tools = s.tools.filter((t) => t.name !== "estimate_fee");
  s.chainConfig = { ok: true, raw: { network: "n", chain_id: 133, token: chain.token, decimals: 6, protocol: "x402-exact" } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`prepare_payment: we send "payer_address"`);
  expect(text).toContain(`prepare_payment: the live schema requires "payer"`);
  expect(text).toContain("estimate_fee: tool is missing");
  expect(text).toContain(`get_chain_config: the result has no "token_address"`);
  expect(text).toContain(`protocol "x402-exact"`);
});

test("output schemas are compared when present", () => {
  const s = matching();
  s.tools.find((t) => t.name === "query_payment")!.outputSchema = { type: "object", properties: { status: {}, tx_hash: {} } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`query_payment: we read "tx_signature"`);
  expect(text).toContain(`query_payment: we read "attribution_verified"`);
});

test("a failed get_chain_config is a mismatch", () => {
  const s = { ...matching(), chainConfig: { ok: false as const, error: "HTTP 403: Sorry, you have been blocked" } };
  expect(formatFindings(compareSnapshot(s))).toContain("get_chain_config: the call failed: HTTP 403");
});

test("extractSnapshot reads the block between the markers, ignoring fly ssh noise", () => {
  const s = matching();
  const text = `Connecting to fdaa::2... complete\n${SNAPSHOT_BEGIN}\n${JSON.stringify(s, null, 2)}\n${SNAPSHOT_END}\nError: ssh shell: Process exited with status 0\n`;
  expect(extractSnapshot(text)).toEqual(s);
  expect(extractSnapshot(JSON.stringify(s))).toEqual(s);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd server && bun test test/compare.test.ts`
Expected: FAIL, with `Cannot find module '../src/hsp/compare'` (or `EXPECTED` is not exported).

- [ ] **Step 3: Add `EXPECTED` to `fields.ts`**

Append this to `server/src/hsp/fields.ts`:
```ts
export type HspToolName = (typeof TOOLS)[keyof typeof TOOLS];

/**
 * What this file sends (args) and reads (result) for each tool. compare.ts checks a
 * live HSP snapshot against it (build step 5). Keep it in step with the functions above;
 * test/compare.test.ts fails if the args drift.
 */
export const EXPECTED: Record<HspToolName, { args: readonly string[]; result: readonly string[] }> = {
  get_chain_config: { args: [], result: ["network", "chain_id", "token_address", "decimals", "protocol"] },
  create_order: { args: ["merchant_name", "pay_to", "cart_mandate"], result: ["flow_id", "payment_request_id"] },
  get_order: { args: ["flow_id"], result: [] },
  prepare_payment: {
    args: ["flow_id", "payer_address", "protocol"],
    result: ["eip712", "token_total_raw", "quote_expires_at", "cart_hash", "payment_payload", "payment_mandate_contents"],
  },
  finalize_payment: { args: ["signature", "cart_hash", "payment_payload", "payment_mandate_contents"], result: ["payment_mandate_json"] },
  estimate_fee: { args: ["flow_id"], result: [] },
  submit_payment: { args: ["payment_mandate_json"], result: ["status"] },
  query_payment: { args: ["flow_id", "expected_merchant_name"], result: ["status", "tx_signature", "attribution_verified", "status_reason"] },
};
```

- [ ] **Step 4: Write `compare.ts`**

`server/src/hsp/compare.ts`:
```ts
import { EXPECTED, TOOLS, parseChainConfig } from "./fields";

export const SNAPSHOT_BEGIN = "-----BEGIN HSP SNAPSHOT-----";
export const SNAPSHOT_END = "-----END HSP SNAPSHOT-----";

export interface ToolSchema {
  name: string;
  description?: string;
  inputSchema?: { type?: string; properties?: Record<string, unknown>; required?: string[] };
  outputSchema?: { type?: string; properties?: Record<string, unknown> };
}

/** What the probe saw on the live HSP server. Holds no secrets. */
export interface HspSnapshot {
  probedAt: string;
  url: string;
  server: unknown;
  tools: ToolSchema[];
  chainConfig: { ok: true; raw: Record<string, unknown> } | { ok: false; error: string };
}

export interface Finding {
  level: "mismatch" | "info";
  tool: string;
  message: string;
}

/** Every difference between the live schema and what fields.ts sends and reads. */
export function compareSnapshot(s: HspSnapshot): Finding[] {
  const out: Finding[] = [];
  const miss = (tool: string, message: string) => out.push({ level: "mismatch", tool, message });
  const byName = new Map(s.tools.map((t) => [t.name, t]));

  for (const [tool, exp] of Object.entries(EXPECTED)) {
    const live = byName.get(tool);
    if (!live) {
      miss(tool, "tool is missing on the live server");
      continue;
    }
    const props = Object.keys(live.inputSchema?.properties ?? {});
    for (const a of exp.args) {
      if (!props.includes(a)) miss(tool, `we send "${a}", the live input schema has no such field (it has: ${props.join(", ") || "none"})`);
    }
    for (const r of live.inputSchema?.required ?? []) {
      if (!exp.args.includes(r)) miss(tool, `the live schema requires "${r}", which we do not send`);
    }
    const outProps = live.outputSchema?.properties;
    if (outProps) {
      for (const r of exp.result) if (!(r in outProps)) miss(tool, `we read "${r}", the live output schema has no such field`);
    } else if (exp.result.length > 0) {
      out.push({ level: "info", tool, message: "no output schema; its result fields are confirmed on the first live call" });
    }
  }
  for (const t of s.tools) {
    if (!(t.name in EXPECTED)) out.push({ level: "info", tool: t.name, message: "extra live tool, not used" });
  }

  const cc = TOOLS.getChainConfig;
  if (!s.chainConfig.ok) {
    miss(cc, `the call failed: ${s.chainConfig.error}`);
  } else {
    const raw = s.chainConfig.raw;
    for (const k of EXPECTED.get_chain_config.result) {
      if (!(k in raw)) miss(cc, `the result has no "${k}" (it has: ${Object.keys(raw).join(", ")})`);
    }
    try {
      const c = parseChainConfig(raw);
      if (!Number.isInteger(c.chainId) || c.chainId <= 0) miss(cc, `chain_id ${String(raw.chain_id)} is not a positive integer`);
      if (!Number.isInteger(c.decimals) || c.decimals < 2) miss(cc, `decimals ${String(raw.decimals)} is not an integer of 2 or more`);
      if (c.protocol !== "eip3009" && c.protocol !== "permit2") miss(cc, `protocol "${c.protocol}" is neither eip3009 nor permit2`);
      out.push({ level: "info", tool: cc, message: `chain ${c.chainId} (${c.network}), token ${c.token}, ${c.decimals} decimals, protocol ${c.protocol}` });
    } catch (e) {
      miss(cc, `parseChainConfig failed: ${(e as Error).message}`);
    }
  }
  return out;
}

export function formatFindings(f: Finding[]): string {
  const lines = f.map((x) => `${x.level === "mismatch" ? "MISMATCH" : "note    "} ${x.tool}: ${x.message}`);
  const n = f.filter((x) => x.level === "mismatch").length;
  lines.push(`${n} mismatches, ${f.length - n} notes`);
  return lines.join("\n");
}

/** Reads a snapshot from probe output: the JSON between the markers, or the whole text. */
export function extractSnapshot(text: string): HspSnapshot {
  const a = text.indexOf(SNAPSHOT_BEGIN);
  const b = text.indexOf(SNAPSHOT_END);
  const body = a >= 0 && b > a ? text.slice(a + SNAPSHOT_BEGIN.length, b) : text;
  return JSON.parse(body) as HspSnapshot;
}
```

- [ ] **Step 5: Run the tests**

Run: `cd server && bun test test/compare.test.ts && bunx tsc --noEmit -p .`
Expected: 6 pass, 0 fail; `tsc` prints nothing.

- [ ] **Step 6: Commit**

```bash
git add server/src/hsp/fields.ts server/src/hsp/compare.ts server/test/compare.test.ts
git commit -m "feat(hsp): EXPECTED field table and a live-schema comparison

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: The read-only HSP probe and its two scripts

**Files:**
- Create: `server/src/hsp/probe.ts`
- Create: `server/scripts/hsp-probe.ts`
- Create: `server/scripts/hsp-compare.ts`
- Test: `server/test/probe.test.ts`

**Interfaces:**
- Consumes: `TOOLS` (from `fields.ts`); `HspSnapshot`, `ToolSchema`, `SNAPSHOT_BEGIN`, `SNAPSHOT_END`, `compareSnapshot`, `formatFindings` and `extractSnapshot` (from Task 1); `LIVE_HSP_URL` (from `server/src/config.ts`); `errText` (from `server/src/redact.ts`); `Standin` (for the tests).
- Produces:
  - `PROBE_CALLS`, which is `["get_chain_config"]`.
  - `probeHsp(url: string): Promise<HspSnapshot>`, which never throws.
  - The commands `bun server/scripts/hsp-probe.ts` (exit 0 if `get_chain_config` worked, else 1) and `bun server/scripts/hsp-compare.ts <file>` (exit 0 if there are no mismatches, else 1).

- [ ] **Step 1: Write the failing test**

`server/test/probe.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { Standin } from "../src/hsp/standin";
import { PROBE_CALLS, probeHsp } from "../src/hsp/probe";
import { compareSnapshot } from "../src/hsp/compare";

setDefaultTimeout(60_000);

let anvil: Anvil;
let fx: Fixture;
let standin: Standin;
let server: ReturnType<typeof Bun.serve>;
let blockPage: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  standin = new Standin({ rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer });
  server = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  // What HSP's Cloudflare answers today.
  blockPage = Bun.serve({
    port: 0,
    fetch: () => new Response(`<!DOCTYPE html>\n<html><head><title>Attention Required! | Cloudflare</title></head>\n<body><h1>Sorry, you have been blocked</h1>${"x".repeat(5000)}</body></html>`, {
      status: 403, headers: { "content-type": "text/html" },
    }),
  });
});
afterAll(() => {
  server?.stop(true);
  blockPage?.stop(true);
  anvil?.stop();
});

test("the probe lists all eight tools and reads the chain config, calling nothing else", async () => {
  const s = await probeHsp(`http://127.0.0.1:${server.port}/mcp`);
  expect(s.tools.map((t) => t.name).sort()).toEqual([
    "create_order", "estimate_fee", "finalize_payment", "get_chain_config", "get_order", "prepare_payment", "query_payment", "submit_payment",
  ]);
  expect(s.tools.find((t) => t.name === "create_order")!.inputSchema!.properties).toHaveProperty("pay_to");
  expect(s.chainConfig.ok).toBe(true);
  if (s.chainConfig.ok) expect(s.chainConfig.raw.chain_id).toBe(31337);
  expect([...new Set(standin.calls.map((c) => c.tool))]).toEqual([...PROBE_CALLS]);
});

test("the stand-in snapshot has no mismatches against fields.ts", async () => {
  const s = await probeHsp(`http://127.0.0.1:${server.port}/mcp`);
  expect(compareSnapshot(s).filter((f) => f.level === "mismatch")).toEqual([]);
});

test("a Cloudflare block page gives a failed snapshot with a short one-line error, not a throw", async () => {
  const s = await probeHsp(`http://127.0.0.1:${blockPage.port}/mcp`);
  expect(s.chainConfig.ok).toBe(false);
  if (!s.chainConfig.ok) {
    expect(s.chainConfig.error).toContain("Sorry, you have been blocked");
    expect(s.chainConfig.error.length).toBeLessThanOrEqual(300);
    expect(s.chainConfig.error).not.toContain("\n");
  }
});

test("an unreachable HSP gives a failed snapshot, not a throw", async () => {
  const s = await probeHsp("http://127.0.0.1:1/mcp");
  expect(s.chainConfig.ok).toBe(false);
  expect(s.tools).toEqual([]);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `(cd contracts && forge build) && cd server && bun test test/probe.test.ts`
Expected: FAIL, with `Cannot find module '../src/hsp/probe'`.

(Step 3 and Step 4 write the module and the scripts. The four tests above must then pass before Step 5 adds the process test.)

- [ ] **Step 3: Write `probe.ts`**

`server/src/hsp/probe.ts`:
```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TOOLS } from "./fields";
import type { HspSnapshot, ToolSchema } from "./compare";
import { errText } from "../redact";

/** The only tool the probe calls. It creates nothing: no order, no payment. */
export const PROBE_CALLS = [TOOLS.getChainConfig] as const;

/** One line, at most 300 characters: the title and headline of an HTML page, or the start of any text. */
function short(text: string): string {
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1];
  const h1 = /<h1[^>]*>([^<]*)<\/h1>/i.exec(text)?.[1];
  const s = title || h1 ? [title, h1].filter(Boolean).join(" | ") : text;
  return s.replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * Reads the live HSP schema: tools with their input and output schemas, and get_chain_config.
 * Never throws; a failure is recorded in the snapshot. Run it on the allowlisted machine.
 */
export async function probeHsp(url: string): Promise<HspSnapshot> {
  const snap: HspSnapshot = { probedAt: new Date().toISOString(), url, server: null, tools: [], chainConfig: { ok: false, error: "not run" } };
  const client = new Client({ name: "agent-knock-probe", version: "0.5.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  } catch (e) {
    snap.chainConfig = { ok: false, error: short(`connect failed: ${errText(e)}`) };
    return snap;
  }
  try {
    snap.server = client.getServerVersion() ?? null;
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      for (const t of page.tools) {
        snap.tools.push({
          name: t.name, description: t.description,
          inputSchema: t.inputSchema as ToolSchema["inputSchema"],
          outputSchema: (t as { outputSchema?: ToolSchema["outputSchema"] }).outputSchema,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);

    const res = await client.callTool({ name: PROBE_CALLS[0], arguments: {} });
    const text = (res.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
    if (res.isError) {
      snap.chainConfig = { ok: false, error: short(`get_chain_config error: ${text}`) };
    } else {
      try {
        snap.chainConfig = { ok: true, raw: JSON.parse(text) as Record<string, unknown> };
      } catch {
        snap.chainConfig = { ok: false, error: short(`get_chain_config answered text that is not JSON: ${text}`) };
      }
    }
  } catch (e) {
    snap.chainConfig = { ok: false, error: short(errText(e)) };
  } finally {
    await client.close().catch(() => undefined);
  }
  return snap;
}
```

- [ ] **Step 4: Write the two scripts**

`server/scripts/hsp-probe.ts`:
```ts
/**
 * Read-only live HSP probe. Run it on the Fly machine (only its IP is allowlisted):
 *   fly ssh console -a agent-knock -C "bun server/scripts/hsp-probe.ts"
 * It calls get_chain_config and nothing else, and prints one snapshot between markers.
 */
import { LIVE_HSP_URL } from "../src/config";
import { SNAPSHOT_BEGIN, SNAPSHOT_END } from "../src/hsp/compare";
import { probeHsp } from "../src/hsp/probe";

const snap = await probeHsp(process.env.HSP_URL || LIVE_HSP_URL);
console.log(SNAPSHOT_BEGIN);
console.log(JSON.stringify(snap, null, 2));
console.log(SNAPSHOT_END);
process.exit(snap.chainConfig.ok ? 0 : 1);
```

`server/scripts/hsp-compare.ts`:
```ts
/** Compares a probe snapshot with server/src/hsp/fields.ts. Usage: bun server/scripts/hsp-compare.ts <snapshot file> */
import { compareSnapshot, extractSnapshot, formatFindings } from "../src/hsp/compare";

const file = process.argv[2];
if (!file) {
  console.error("usage: bun server/scripts/hsp-compare.ts <snapshot file>");
  process.exit(2);
}
const findings = compareSnapshot(extractSnapshot(await Bun.file(file).text()));
console.log(formatFindings(findings));
process.exit(findings.some((f) => f.level === "mismatch") ? 1 : 0);
```

- [ ] **Step 5: Test both scripts as processes**

Append to `server/test/probe.test.ts`:
```ts
test("hsp-probe.ts prints a marked snapshot and exits 0; hsp-compare.ts reads it and exits 0", async () => {
  const dir = new URL("../scripts/", import.meta.url).pathname;
  const probe = Bun.spawnSync(["bun", `${dir}hsp-probe.ts`], { env: { ...process.env, HSP_URL: `http://127.0.0.1:${server.port}/mcp` } });
  expect(probe.exitCode).toBe(0);
  const out = probe.stdout.toString();
  expect(out).toContain("-----BEGIN HSP SNAPSHOT-----");
  const file = `${process.env.TMPDIR ?? "/tmp"}/hsp-snap-${Date.now()}.txt`;
  await Bun.write(file, `noise before\n${out}noise after\n`);
  const cmp = Bun.spawnSync(["bun", `${dir}hsp-compare.ts`, file]);
  expect(cmp.exitCode).toBe(0);
  expect(cmp.stdout.toString()).toContain("0 mismatches");
  const bad = Bun.spawnSync(["bun", `${dir}hsp-probe.ts`], { env: { ...process.env, HSP_URL: `http://127.0.0.1:${blockPage.port}/mcp` } });
  expect(bad.exitCode).toBe(1);
});
```

Run: `cd server && bun test test/probe.test.ts && bunx tsc --noEmit -p .`
Expected: 5 pass, 0 fail; `tsc` prints nothing.

- [ ] **Step 6: Commit**

```bash
git add server/src/hsp/probe.ts server/scripts/hsp-probe.ts server/scripts/hsp-compare.ts server/test/probe.test.ts
git commit -m "feat(hsp): read-only live probe (get_chain_config only) and compare script

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Permit2 in `shared/`, with a test double on anvil

**Files:**
- Create: `shared/src/permit2.ts`
- Modify: `shared/src/typedData.ts` (`PaymentTarget` and `paymentTarget`)
- Modify: `shared/src/index.ts` (add `export * from "./permit2";`)
- Create: `contracts/test/mocks/Permit2Double.sol`
- Create: `shared/src/testing/permit2.ts`
- Modify: `shared/src/testing/index.ts` (add `export * from "./permit2";`)
- Test: `shared/test/permit2.test.ts`

**Interfaces:**
- Produces:
  - `PERMIT2_ADDRESS: Address`, `permit2Abi` (the `nonceBitmap` view) and `permit2NonceSlot(nonce: bigint): { wordPos: bigint; bit: bigint }`.
  - `PaymentTarget` gains `kind: "eip3009" | "permit2"`, `spender: Address | null` and `verifyingContract: Address`. Its `from` becomes `Address | null`, and is `null` for Permit2, whose signer is the payer.
  - `installPermit2Double(rpcUrl): Promise<Address>` and `usePermit2Nonce(rpcUrl, owner, nonce): Promise<void>` in `@agent-knock/shared/testing`.
- **Test double, not canonical Permit2:** `Permit2Double` implements only `nonceBitmap` plus a test setter. Anvil places it at the canonical address with `anvil_setCode`. The canonical Permit2 bytecode would need the Uniswap repo and its exact compiler settings. The sender reads only `nonceBitmap` and checks that the address has code, so the double covers everything the sender reads.

- [ ] **Step 1: Write the failing test**

`shared/test/permit2.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, getAddress, http, verifyTypedData, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, hydrateTypedData, paymentTarget, permit2Abi, permit2NonceSlot, type TypedDataJson } from "../src";
import { ANVIL_KEYS, installPermit2Double, startAnvil, usePermit2Nonce, type Anvil } from "../src/testing";

setDefaultTimeout(60_000);

const payer = privateKeyToAccount(ANVIL_KEYS.payer);
const token: Address = "0x00000000000000000000000000000000000000aa";
const deposit: Address = "0x00000000000000000000000000000000000000dd";
const spender: Address = "0x00000000000000000000000000000000000000ee";

function permit2(nonce: string, withWitness = true): TypedDataJson {
  return {
    domain: { name: "Permit2", chainId: 31337, verifyingContract: PERMIT2_ADDRESS },
    types: withWitness
      ? {
          PermitWitnessTransferFrom: [
            { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
            { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "witness", type: "Witness" },
          ],
          TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
          Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
        }
      : {
          PermitTransferFrom: [
            { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
            { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
          ],
          TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
        },
    primaryType: withWitness ? "PermitWitnessTransferFrom" : "PermitTransferFrom",
    message: {
      permitted: { token, amount: "1000000" }, spender, nonce, deadline: "1800000000",
      ...(withWitness ? { witness: { to: deposit, validAfter: "0" } } : {}),
    },
  };
}

let anvil: Anvil;
beforeAll(async () => { anvil = await startAnvil(); });
afterAll(() => anvil?.stop());

test("the canonical Permit2 address is checksummed", () => {
  expect(getAddress(PERMIT2_ADDRESS)).toBe(PERMIT2_ADDRESS);
});

test("paymentTarget reads a PermitWitnessTransferFrom", () => {
  const t = paymentTarget(permit2("7"));
  expect(t).toMatchObject({
    kind: "permit2", from: null, to: getAddress(deposit), value: 1_000_000n, token: getAddress(token), chainId: 31337,
    validAfter: 0n, validBefore: 1_800_000_000n, spender: getAddress(spender), verifyingContract: PERMIT2_ADDRESS,
  });
  expect(BigInt(t.nonce)).toBe(7n);
});

test("a hex nonce and a decimal nonce give the same target nonce", () => {
  expect(paymentTarget(permit2("0x10")).nonce).toBe(paymentTarget(permit2("16")).nonce);
});

test("a PermitTransferFrom without a witness is refused: it does not bind the recipient", () => {
  expect(() => paymentTarget(permit2("7", false))).toThrow("does not bind the recipient");
});

test("EIP-3009 still parses, as kind eip3009 with no spender", () => {
  const t = paymentTarget({
    domain: { name: "USD Coin", version: "2", chainId: 31337, verifyingContract: token },
    types: { TransferWithAuthorization: [] },
    primaryType: "TransferWithAuthorization",
    message: { from: payer.address, to: deposit, value: "5", validAfter: "0", validBefore: "9", nonce: `0x${"33".repeat(32)}` },
  });
  expect(t).toMatchObject({ kind: "eip3009", from: payer.address, spender: null, verifyingContract: getAddress(token) });
});

test("viem signs and verifies the hydrated Permit2 typed data", async () => {
  const data = hydrateTypedData(permit2("7"));
  const signature = await payer.signTypedData(data as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect(await verifyTypedData({ ...(data as any), address: payer.address, signature })).toBe(true);
});

test("the Permit2 double answers nonceBitmap at the canonical address", async () => {
  await installPermit2Double(anvil.rpcUrl);
  const pub = createPublicClient({ transport: http(anvil.rpcUrl) });
  expect((await pub.getCode({ address: PERMIT2_ADDRESS }))?.length).toBeGreaterThan(2);
  const nonce = 300n; // word 1, bit 44
  const { wordPos, bit } = permit2NonceSlot(nonce);
  expect([wordPos, bit]).toEqual([1n, 44n]);
  const read = () => pub.readContract({ address: PERMIT2_ADDRESS, abi: permit2Abi, functionName: "nonceBitmap", args: [payer.address, wordPos] });
  expect(await read()).toBe(0n);
  await usePermit2Nonce(anvil.rpcUrl, payer.address, nonce);
  expect(((await read()) >> bit) & 1n).toBe(1n);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd shared && bun test test/permit2.test.ts`
Expected: FAIL, because `PERMIT2_ADDRESS` and `installPermit2Double` are not exported.

- [ ] **Step 3: Write the double and the shared module**

`contracts/test/mocks/Permit2Double.sol`:
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// TEST DOUBLE. Not Permit2. Only Permit2's unordered-nonce bitmap, which is all the sender reads.
/// Tests place its runtime code at the canonical Permit2 address with anvil_setCode.
contract Permit2Double {
    mapping(address => mapping(uint256 => uint256)) public nonceBitmap;

    /// Marks a nonce used, the way Permit2 does when a signature is spent.
    function useNonce(address owner, uint256 nonce) external {
        nonceBitmap[owner][nonce >> 8] |= uint256(1) << (nonce & 0xff);
    }
}
```

`shared/src/permit2.ts`:
```ts
import type { Address } from "viem";

/** Uniswap Permit2's canonical address. Hard-coded: never taken from a server; checked for code on the pinned chain. */
export const PERMIT2_ADDRESS: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

export const permit2Abi = [
  {
    type: "function", name: "nonceBitmap", stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }, { name: "wordPos", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** Permit2 nonces are unordered: the word is nonce >> 8 and the bit is nonce & 0xff. */
export function permit2NonceSlot(nonce: bigint): { wordPos: bigint; bit: bigint } {
  return { wordPos: nonce >> 8n, bit: nonce & 0xffn };
}
```

Add `export * from "./permit2";` to `shared/src/index.ts`.

- [ ] **Step 4: Rewrite `PaymentTarget` and `paymentTarget` in `shared/src/typedData.ts`**

Change the import line to `import { getAddress, toHex, type Address, type Hex } from "viem";`. Then replace everything from `export interface PaymentTarget {` to the end of the file with this:
```ts
export interface PaymentTarget {
  /** EIP-3009 TransferWithAuthorization, or Permit2 PermitWitnessTransferFrom. */
  kind: "eip3009" | "permit2";
  /** The payer named in the data; null for Permit2, where the signer is the payer. */
  from: Address | null;
  /** The recipient: EIP-3009 `to`, or Permit2 `witness.to`. */
  to: Address;
  value: bigint;
  token: Address;
  /** The EIP-712 domain's chainId, or null when the domain has none. */
  chainId: number | null;
  /** Validity window (unix seconds): EIP-3009 validAfter/validBefore, or Permit2 witness.validAfter (else 0) and deadline. */
  validAfter: bigint;
  validBefore: bigint;
  /** EIP-3009 bytes32 nonce, or the Permit2 uint256 nonce as 32-byte hex. */
  nonce: Hex;
  /** Permit2 only: the address allowed to pull the funds. */
  spender: Address | null;
  /** The domain's verifyingContract: the token for EIP-3009, Permit2 itself for Permit2. */
  verifyingContract: Address;
}

/**
 * Who pays whom, read from the payment's typed data. Known: EIP-3009
 * TransferWithAuthorization and Permit2 PermitWitnessTransferFrom with a
 * witness.to recipient. Anything else is refused, so a sender stops.
 */
export function paymentTarget(t: TypedDataJson): PaymentTarget {
  const chainId = t.domain.chainId === undefined || t.domain.chainId === null ? null : Number(t.domain.chainId);
  const verifyingContract = getAddress(String(t.domain.verifyingContract));
  const m = t.message;
  if (t.primaryType === "TransferWithAuthorization") {
    return {
      kind: "eip3009",
      from: getAddress(String(m.from)),
      to: getAddress(String(m.to)),
      value: BigInt(String(m.value)),
      token: verifyingContract,
      chainId,
      validAfter: BigInt(String(m.validAfter)),
      validBefore: BigInt(String(m.validBefore)),
      nonce: String(m.nonce) as Hex,
      spender: null,
      verifyingContract,
    };
  }
  if (t.primaryType === "PermitWitnessTransferFrom") {
    const permitted = m.permitted as { token?: unknown; amount?: unknown } | undefined;
    const witness = m.witness as { to?: unknown; validAfter?: unknown } | undefined;
    if (!permitted || !witness || witness.to === undefined) {
      throw new Error("Permit2 typed data does not bind the recipient (no witness.to); refusing");
    }
    return {
      kind: "permit2",
      from: null,
      to: getAddress(String(witness.to)),
      value: BigInt(String(permitted.amount)),
      token: getAddress(String(permitted.token)),
      chainId,
      validAfter: BigInt(String(witness.validAfter ?? 0)),
      validBefore: BigInt(String(m.deadline)),
      nonce: toHex(BigInt(String(m.nonce)), { size: 32 }),
      spender: getAddress(String(m.spender)),
      verifyingContract,
    };
  }
  if (t.primaryType === "PermitTransferFrom") {
    throw new Error("Permit2 PermitTransferFrom has no witness, so it does not bind the recipient; refusing");
  }
  throw new Error(`unsupported payment typed data: ${t.primaryType}`);
}
```

- [ ] **Step 5: Write the testing helpers**

`shared/src/testing/permit2.ts`:
```ts
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { PERMIT2_ADDRESS } from "../permit2";
import { ANVIL_KEYS } from "./fixture";

const OUT = new URL("../../../contracts/out/", import.meta.url).pathname;
const USE_NONCE_ABI = [
  {
    type: "function", name: "useNonce", stateMutability: "nonpayable",
    inputs: [{ name: "owner", type: "address" }, { name: "nonce", type: "uint256" }], outputs: [],
  },
] as const;

/** Places the Permit2Double's runtime code at the canonical Permit2 address (anvil only). Needs `forge build`. */
export async function installPermit2Double(rpcUrl: string): Promise<Address> {
  const j = await Bun.file(`${OUT}Permit2Double.sol/Permit2Double.json`).json();
  const code = j.deployedBytecode.object as Hex;
  const res = await fetch(rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setCode", params: [PERMIT2_ADDRESS, code] }),
  });
  const body = (await res.json()) as { error?: { message: string } };
  if (body.error) throw new Error(`anvil_setCode failed: ${body.error.message}`);
  return PERMIT2_ADDRESS;
}

/** Marks a Permit2 nonce used for `owner` on the double. */
export async function usePermit2Nonce(rpcUrl: string, owner: Address, nonce: bigint): Promise<void> {
  const account = privateKeyToAccount(ANVIL_KEYS.deployer);
  const wallet = createWalletClient({ account, chain: foundry, transport: http(rpcUrl) });
  const pub = createPublicClient({ chain: foundry, transport: http(rpcUrl) });
  const hash = await wallet.writeContract({ address: PERMIT2_ADDRESS, abi: USE_NONCE_ABI, functionName: "useNonce", args: [owner, nonce] });
  await pub.waitForTransactionReceipt({ hash });
}
```

Add `export * from "./permit2";` to `shared/src/testing/index.ts`.

- [ ] **Step 6: Run the tests**

Run: `(cd contracts && forge build) && cd shared && bun test && bunx tsc --noEmit -p .`
Expected: every shared test passes, including the 7 new ones; `tsc` prints nothing.

- [ ] **Step 7: Commit**

```bash
git add contracts/test/mocks/Permit2Double.sol shared/src/permit2.ts shared/src/typedData.ts shared/src/index.ts shared/src/testing/permit2.ts shared/src/testing/index.ts shared/test/permit2.test.ts
git commit -m "feat(shared): Permit2 PermitWitnessTransferFrom in paymentTarget; Permit2 test double

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Permit2 in the sender: checks, run loop and CLI

**Files:**
- Modify: `agents/sender/src/chain.ts` (`ChainReader` and `OnChainReader`)
- Modify: `agents/sender/src/checks.ts` (`Pinned` and `checkStart`)
- Modify: `agents/sender/src/run.ts` (`previous`, `stopIfUsed` and the sign prompt)
- Modify: `agents/sender/src/cli.ts` (`PERMIT2_SPENDER`)
- Modify: `agents/sender/.env.example`
- Modify: `agents/sender/test/fixtures.ts` (`permit2Json`, `HSP_SPENDER`)
- Modify: `agents/sender/test/run.test.ts` (`requoteSetup` and new tests)
- Test: `agents/sender/test/permit2.test.ts`

**Interfaces:**
- Consumes: from Task 3, `PERMIT2_ADDRESS`, `permit2Abi`, `permit2NonceSlot`, the new `PaymentTarget` fields, `installPermit2Double` and `usePermit2Nonce`.
- Produces:
  - Three new methods on `ChainReader`: `hasCode(address): Promise<boolean>`, `allowance(token, owner, spender): Promise<bigint>` and `permit2NonceUsed(owner, nonce: bigint): Promise<boolean | null>`.
  - `Pinned.permit2Spender?: Address`.
  - New check codes: `permit2_domain`, `permit2_missing`, `permit2_spender` and `permit2_not_approved`.

- [ ] **Step 1: Add the fixtures**

Append to `agents/sender/test/fixtures.ts`, and add `PERMIT2_ADDRESS` to its existing `@agent-knock/shared` import:
```ts
/** HSP's Permit2 spender in the fixtures (any fixed address). */
export const HSP_SPENDER: Address = "0x4020615294c913F045dc10f0a5cdEbd86c280001";

export function permit2Json(
  to: Address, amount: string, token: Address, deadline: number = quoteEnd(), nonce: bigint = 7n, spender: Address = HSP_SPENDER,
): TypedDataJson {
  return {
    domain: { name: "Permit2", chainId: 31337, verifyingContract: PERMIT2_ADDRESS },
    types: {
      PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "witness", type: "Witness" },
      ],
      TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
      Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
    },
    primaryType: "PermitWitnessTransferFrom",
    message: { permitted: { token, amount }, spender, nonce: nonce.toString(), deadline: String(deadline), witness: { to, validAfter: "0" } },
  };
}

/** validResponse, but the payment is Permit2. */
export function validPermit2Response(f: Fixture): StartKnockResponse {
  const v = validResponse(f);
  return { ...v, eip712: permit2Json(v.depositAddress, "1000000", f.token) };
}
```

- [ ] **Step 2: Write the failing checks test**

`agents/sender/test/permit2.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createWalletClient, erc20Abi, http, maxUint256 } from "viem";
import { foundry } from "viem/chains";
import { PERMIT2_ADDRESS } from "@agent-knock/shared";
import {
  ANVIL_KEYS, deployFixture, installPermit2Double, ownerSetTerms, startAnvil, usePermit2Nonce, type Anvil, type Fixture,
} from "@agent-knock/shared/testing";
import { OnChainReader, type ChainReader } from "../src/chain";
import { SenderCheckError, checkStart } from "../src/checks";
import type { StartKnockResponse } from "../src/client";
import { MESSAGE, owner, payer, permit2Json, validPermit2Response } from "./fixtures";

setDefaultTimeout(60_000);

let anvil: Anvil;
let fx: Fixture;
let reader: OnChainReader;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, 100n, 300n, true);
  reader = new OnChainReader({ paymentRpcUrl: anvil.rpcUrl, contract: fx.bond, termsRpcUrl: anvil.rpcUrl, termsContract: fx.bond });
});
afterAll(() => anvil?.stop());

const ctx = (chain: ChainReader = reader, spender?: `0x${string}`) => ({
  owner: owner.address, payer: payer.address, message: MESSAGE, chain,
  pinned: { contract: fx.bond, chainId: 31337, token: fx.token, ...(spender ? { permit2Spender: spender } : {}) },
});

async function failsWith(r: StartKnockResponse, check: string, chain?: ChainReader, spender?: `0x${string}`) {
  const err = await checkStart(r, ctx(chain, spender)).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe(check);
}

async function approvePermit2() {
  const wallet = createWalletClient({ account: payer, chain: foundry, transport: http(anvil.rpcUrl) });
  await wallet.writeContract({ address: fx.token, abi: erc20Abi, functionName: "approve", args: [PERMIT2_ADDRESS, maxUint256] });
}

test("Permit2 is refused when there is no Permit2 code on the pinned chain", async () => {
  await failsWith(validPermit2Response(fx), "permit2_missing");
});

test("Permit2 is refused before the payer has approved Permit2", async () => {
  await installPermit2Double(anvil.rpcUrl);
  await failsWith(validPermit2Response(fx), "permit2_not_approved");
});

test("a valid Permit2 quote passes once Permit2 is approved", async () => {
  await approvePermit2();
  await checkStart(validPermit2Response(fx), ctx());
});

test("a Permit2 domain that is not the canonical address is refused", async () => {
  const v = validPermit2Response(fx);
  await failsWith({ ...v, eip712: { ...v.eip712, domain: { ...v.eip712.domain, verifyingContract: fx.bond } } }, "permit2_domain");
});

test("the Permit2 recipient (witness.to), token and amount are checked like EIP-3009's", async () => {
  const v = validPermit2Response(fx);
  await failsWith({ ...v, eip712: permit2Json(fx.bond, "1000000", fx.token) }, "eip712_recipient");
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000001", fx.token) }, "eip712_value");
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000000", fx.bond) }, "eip712_token");
});

test("a Permit2 deadline past the bounds is refused", async () => {
  const v = validPermit2Response(fx);
  const hourAway = Math.floor(Date.now() / 1000) + 3600;
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000000", fx.token, hourAway) }, "authorization_too_long");
});

test("a pinned Permit2 spender must match", async () => {
  await failsWith(validPermit2Response(fx), "permit2_spender", reader, "0x00000000000000000000000000000000000000ff");
});

test("OnChainReader reads the Permit2 nonce bitmap", async () => {
  expect(await reader.permit2NonceUsed(payer.address, 300n)).toBe(false);
  await usePermit2Nonce(anvil.rpcUrl, payer.address, 300n);
  expect(await reader.permit2NonceUsed(payer.address, 300n)).toBe(true);
});
```

- [ ] **Step 3: Run it and watch it fail**

Run: `(cd contracts && forge build) && cd agents/sender && bun test test/permit2.test.ts`
Expected: FAIL. The first test gets `undefined is not a function` (`hasCode`) or a wrong check code.

- [ ] **Step 4: Extend `ChainReader` and `OnChainReader`**

In `agents/sender/src/chain.ts`, change the shared import to `import { knockBondAbi, PERMIT2_ADDRESS, permit2Abi, permit2NonceSlot, type KnockParams } from "@agent-knock/shared";`. Add these three methods to the `ChainReader` interface:
```ts
  /** True if the address has contract code on the pinned payment chain. */
  hasCode(address: Address): Promise<boolean>;
  /** ERC-20 allowance(owner, spender) on the pinned payment chain. */
  allowance(token: Address, owner: Address, spender: Address): Promise<bigint>;
  /** Permit2 nonceBitmap bit for this nonce: true if used; null if Permit2 cannot be read. */
  permit2NonceUsed(owner: Address, nonce: bigint): Promise<boolean | null>;
```
Add to `OnChainReader`:
```ts
  async hasCode(address: Address): Promise<boolean> {
    const code = await this.pay.getCode({ address });
    return !!code && code !== "0x";
  }

  allowance(token: Address, owner: Address, spender: Address): Promise<bigint> {
    return this.pay.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  }

  async permit2NonceUsed(owner: Address, nonce: bigint): Promise<boolean | null> {
    const { wordPos, bit } = permit2NonceSlot(nonce);
    try {
      const word = await this.pay.readContract({ address: PERMIT2_ADDRESS, abi: permit2Abi, functionName: "nonceBitmap", args: [owner, wordPos] });
      return ((word >> bit) & 1n) === 1n;
    } catch {
      return null;
    }
  }
```

- [ ] **Step 5: Add the Permit2 checks to `checks.ts`**

Change the shared import to `import { PERMIT2_ADDRESS, faceAmount, messageHash, paymentTarget } from "@agent-knock/shared";`. Add this to `Pinned`:
```ts
  /** Optional: HSP's Permit2 spender (PERMIT2_SPENDER). When set, a Permit2 quote must name it. */
  permit2Spender?: Address;
```
Replace the line
```ts
  if (!same(t.from, x.payer)) fail("eip712_payer", `the signature would pay from ${t.from}, not ${x.payer}`);
```
with
```ts
  if (t.from !== null && !same(t.from, x.payer)) fail("eip712_payer", `the signature would pay from ${t.from}, not ${x.payer}`);
```
Directly after the `eip712_value` line, insert:
```ts
  if (t.kind === "permit2") {
    if (!same(t.verifyingContract, PERMIT2_ADDRESS)) {
      fail("permit2_domain", `the signature names ${t.verifyingContract} as Permit2, not the canonical ${PERMIT2_ADDRESS}`);
    }
    if (!(await x.chain.hasCode(PERMIT2_ADDRESS))) fail("permit2_missing", `Permit2 has no code at ${PERMIT2_ADDRESS} on the pinned chain`);
    if (x.pinned.permit2Spender && !same(t.spender ?? "", x.pinned.permit2Spender)) {
      fail("permit2_spender", `the Permit2 spender is ${t.spender}; pinned is ${x.pinned.permit2Spender}`);
    }
    const allowed = await x.chain.allowance(t.token, x.payer, PERMIT2_ADDRESS);
    if (allowed < BigInt(r.tokenTotalRaw)) {
      fail("permit2_not_approved", `approve Permit2 (${PERMIT2_ADDRESS}) for at least ${r.tokenTotalRaw} of token ${t.token} first`);
    }
  }
```

- [ ] **Step 6: Run the checks test**

Run: `cd agents/sender && bun test test/permit2.test.ts`
Expected: 8 pass, 0 fail.

- [ ] **Step 7: Extend the run loop for Permit2, test first**

In `agents/sender/test/run.test.ts`:

1. Add `permit2Json` to the import from `./fixtures`.

2. Change the signature of `requoteSetup` to `function requoteSetup(secondEndsAfterS: number, o: { chainLagS?: number; used?: boolean; permit2?: boolean } = {})`.

3. Replace its two `eip712:` builders. In `first`, use this:
   ```ts
   eip712: o.permit2 ? permit2Json(v.depositAddress, "1000000", fx.token, firstEnd, 3n) : transferJson(payer.address, v.depositAddress, "1000000", fx.token, firstEnd)
   ```
   In `second`, use this:
   ```ts
   eip712: o.permit2
     ? permit2Json(v.depositAddress, "1000000", fx.token, secondEnd, 4n)
     : transferJson(payer.address, v.depositAddress, "1000000", fx.token, secondEnd, `0x${"44".repeat(32)}`)
   ```

4. Add these three methods to the `chain: ChainReader` object literal in `requoteSetup`:
   ```ts
       hasCode: async () => true,
       allowance: async () => 10n ** 30n,
       permit2NonceUsed: async (_owner, nonce) => { usedQueries.push(`permit2:${nonce}`); return o.used ?? false; },
   ```

5. Append these tests:
```ts
test("Permit2: after a requote the sender waits for the old deadline to lapse, then asks again and signs", async () => {
  const { client, firstEnd, opts, usedQueries } = requoteSetup(600, { permit2: true });
  const prompts: string[] = [];
  const r = await runKnock(opts(prompts));
  expect(r.status.state).toBe("held");
  expect(client.chainAtRequote[0]!).toBeGreaterThan(firstEnd + 60);
  expect(usedQueries).toContain("permit2:3");
  expect(prompts[0]).toContain("Permit2 spender");
});

test("Permit2: if the old nonce was used, the sender stops before requoting", async () => {
  const { client, opts } = requoteSetup(600, { permit2: true, used: true });
  const err = await runKnock(opts([])).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("previous_authorization_used");
  expect(client.calls).toEqual(["start", "finalize"]);
});
```

Run: `cd agents/sender && bun test test/run.test.ts`
Expected: FAIL. `usedQueries` has no `permit2:3`, and the prompt has no "Permit2 spender".

- [ ] **Step 8: Change `run.ts`**

In `agents/sender/src/run.ts`:

1. Replace the declaration of `previous` with:
   ```ts
     let previous: { kind: "eip3009" | "permit2"; validBefore: bigint; nonce: Hex; token: Address } | null = null;
   ```

2. Replace `stopIfUsed` with:
   ```ts
     const stopIfUsed = async (p: { kind: "eip3009" | "permit2"; nonce: Hex; token: Address }) => {
       const used = p.kind === "permit2"
         ? await o.chain.permit2NonceUsed(o.account.address, BigInt(p.nonce))
         : await o.chain.authorizationUsed(p.token, o.account.address, p.nonce);
       if (used === true) {
         throw new SenderCheckError("previous_authorization_used", "the previous payment authorization was already used; not signing again");
       }
     };
   ```

3. Change the parameter type of `waitForLapse` to `(p: { kind: "eip3009" | "permit2"; validBefore: bigint; nonce: Hex; token: Address })`.

4. Replace the two lines
   ```ts
       const what = `${amount} from ${r.payer} to deposit address ${r.depositAddress} (inbox ${r.owner})`;
   ```
   and
   ```ts
       const signed = paymentTarget(r.eip712);
       previous = { validBefore: signed.validBefore, nonce: signed.nonce, token: signed.token };
   ```
   so that the target is read once, before the prompt:
   ```ts
       const target = paymentTarget(r.eip712);
       const via = target.kind === "permit2" ? ` via Permit2 spender ${target.spender}` : "";
       const what = `${amount} from ${r.payer} to deposit address ${r.depositAddress} (inbox ${r.owner})${via}`;
   ```
   and, after `signTypedData`:
   ```ts
       previous = { kind: target.kind, validBefore: target.validBefore, nonce: target.nonce, token: target.token };
   ```

`permit2Spender` travels inside `o.pinned`, so `RunOptions` does not change.

In `agents/sender/src/cli.ts`, inside `pinned: { ... }`, add:
```ts
      ...(env.PERMIT2_SPENDER ? { permit2Spender: getAddress(env.PERMIT2_SPENDER) } : {}),
```
Append `PERMIT2_SPENDER=` to `agents/sender/.env.example`.

- [ ] **Step 9: Run the whole sender suite and the type check**

Run: `cd agents/sender && bun test && bunx tsc --noEmit -p .`
Expected: every test passes; this is 25 earlier tests plus 8 new Permit2 tests plus 2 new run tests. `tsc` prints nothing.

- [ ] **Step 10: Commit**

```bash
git add agents/sender
git commit -m "feat(sender): Permit2 checks (canonical address, code, allowance, spender) and nonce-bitmap lapse rule

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: The stand-in speaks Permit2; `knock.md` and the MCP rules name it

**Files:**
- Modify: `server/src/hsp/standin.ts` (`StandinOptions.protocol`, `get_chain_config`, `prepare_payment`)
- Modify: `server/src/knockmd.ts` (steps 2 and 3, rule 1)
- Modify: `server/src/mcp/sender.ts` (`SENDER_RULES`)
- Test: `server/test/standin.permit2.test.ts`, plus new assertions in `server/test/knockmd.test.ts` and `server/test/mcp.test.ts`

**Interfaces:**
- Consumes: `PERMIT2_ADDRESS` and `paymentTarget` (Task 3), and the harness helpers `harness`, `startKnock` and `submittedKnock` from `server/test/harness.ts`.
- Produces: `StandinOptions.protocol?: "eip3009" | "permit2"` (default `"eip3009"`) and `StandinOptions.permit2Spender?: Address`.

- [ ] **Step 1: Write the failing tests**

`server/test/standin.permit2.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { PERMIT2_ADDRESS, paymentTarget } from "@agent-knock/shared";
import { harness, startKnock, submittedKnock } from "./harness";

setDefaultTimeout(90_000);

test("a Permit2 stand-in quotes a PermitWitnessTransferFrom to the deposit address, and the flow submits", async () => {
  const h = await harness({ standin: { protocol: "permit2" } });
  try {
    const { res, body } = await startKnock(h);
    expect(res.status).toBe(200);
    expect(body.eip712.primaryType).toBe("PermitWitnessTransferFrom");
    const t = paymentTarget(body.eip712);
    expect(t.kind).toBe("permit2");
    expect(t.verifyingContract).toBe(PERMIT2_ADDRESS);
    expect(t.to.toLowerCase()).toBe(String(body.depositAddress).toLowerCase());
    expect(t.value).toBe(BigInt(body.tokenTotalRaw));
    const s = await submittedKnock(h, "Hello over Permit2");
    expect(s.knockId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(h.standin.calls.some((c) => c.tool === "submit_payment")).toBe(true);
  } finally {
    await h.stop();
  }
});
```

Append to `server/test/knockmd.test.ts` (the file already imports `renderKnockMd`; reuse whatever config fixture its other tests use for a ready config):
```ts
test("knock.md explains Permit2: canonical address, witness.to, deadline, approval", () => {
  const md = renderKnockMd(null, "https://x.example", "starting");
  expect(md).toContain("PermitWitnessTransferFrom");
  expect(md).toContain("0x000000000022D473030F116dDEE9F6B43aC78BA3");
  expect(md).toContain("witness.to");
  expect(md).toContain("deadline");
});
```

In `server/test/mcp.test.ts`, extend the test that asserts every description contains `validBefore` and `pinned`, so that it also asserts `expect(t.description).toContain("Permit2");`.

- [ ] **Step 2: Run them and watch them fail**

Run: `cd server && bun test test/standin.permit2.test.ts test/knockmd.test.ts test/mcp.test.ts`
Expected: FAIL. The primary type is `TransferWithAuthorization`, and neither text contains Permit2.

- [ ] **Step 3: Teach the stand-in Permit2**

In `server/src/hsp/standin.ts`:

1. Change the shared import to `import { PERMIT2_ADDRESS, hydrateTypedData, type TypedDataJson } from "@agent-knock/shared";`.

2. Add to `StandinOptions`:
   ```ts
     /** The payment protocol it reports and quotes (default eip3009). */
     protocol?: "eip3009" | "permit2";
     /** Permit2 spender in its quotes (default a fixed stand-in address). */
     permit2Spender?: Address;
   ```

3. In `get_chain_config`, replace `protocol: "eip3009",` with `protocol: this.o.protocol ?? "eip3009",`.

4. In `prepare_payment`, directly after the closing `};` of the existing `o.eip712 = { … };` assignment, insert:
   ```ts
      if (this.o.protocol === "permit2") {
        o.eip712 = {
          domain: { name: "Permit2", chainId: this.o.chainId, verifyingContract: PERMIT2_ADDRESS },
          types: {
            EIP712Domain: [
              { name: "name", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
            ],
            PermitWitnessTransferFrom: [
              { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
              { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "witness", type: "Witness" },
            ],
            TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
            Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
          },
          primaryType: "PermitWitnessTransferFrom",
          message: {
            permitted: { token: this.o.token, amount: o.tokenTotalRaw.toString() },
            spender: this.o.permit2Spender ?? "0x4020615294c913F045dc10f0a5cdEbd86c280001",
            nonce: BigInt(o.cartHash).toString(),
            deadline: String(Math.floor(o.quoteExpiresAt / 1000)),
            witness: { to: o.payTo, validAfter: "0" },
          },
        };
      }
   ```
   `finalize_payment` already checks the payer's signature over `o.eip712`, and `submit_payment` still "pays" by minting. The stand-in does not call Permit2.

- [ ] **Step 4: Name Permit2 in `knock.md` and in the MCP rules**

In `server/src/knockmd.ts`, add `import { PERMIT2_ADDRESS } from "@agent-knock/shared";`. Replace the line that starts with `2. If HSP's protocol is \`permit2\`` with:
```
2. If \`protocol\` in \`GET ${origin}/api/config\` is \`permit2\`, approve Permit2 (\`${PERMIT2_ADDRESS}\`) for at least the quoted total of that token before you sign. The sample sender checks the allowance and stops otherwise.
```
Directly after the line that starts with `   - **Then check the EIP-712 data itself**`, insert:
```
   - **If the data is Permit2** (\`PermitWitnessTransferFrom\`): the domain's \`verifyingContract\` must be the canonical Permit2 \`${PERMIT2_ADDRESS}\`, with code on the pinned chain (never an address a server gives you). Then the token is \`permitted.token\` (your pinned token), the amount is \`permitted.amount\` (\`tokenTotalRaw\`), the recipient is \`witness.to\` (the deposit address), and \`deadline\` takes the place of \`validBefore\` in the rules below. Refuse a \`PermitTransferFrom\` without a witness: it does not bind the recipient. Check \`spender\` and show it to your user.
```

In `server/src/mcp/sender.ts`, add `import { PERMIT2_ADDRESS } from "@agent-knock/shared";`. Insert this element into `SENDER_RULES`, directly before the element that starts with `"Never sign a second authorization`:
```ts
  `If the payment is Permit2 (PermitWitnessTransferFrom), its domain's verifyingContract must be the canonical Permit2 ${PERMIT2_ADDRESS} with code on the pinned chain; then the token is permitted.token, the amount is permitted.amount, the recipient is witness.to, and deadline stands in for validBefore. Refuse PermitTransferFrom without a witness. Approve Permit2 for the token before signing.`,
```

- [ ] **Step 5: Run the server suite**

Run: `cd server && bun test && bunx tsc --noEmit -p .`
Expected: every server test passes, including the 3 changed or new tests; `tsc` prints nothing.

- [ ] **Step 6: Commit**

```bash
git add server/src/hsp/standin.ts server/src/knockmd.ts server/src/mcp/sender.ts server/test/standin.permit2.test.ts server/test/knockmd.test.ts server/test/mcp.test.ts
git commit -m "feat(server): Permit2 stand-in quotes; knock.md and MCP rules cover Permit2

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Live-path fixes: knock IDs, the `knock.md` origin and MCP client errors

**Files:**
- Create: `server/src/knocks/id.ts`
- Modify: `server/src/knocks/service.ts` (`find`)
- Modify: `server/src/owners/service.ts` (`ownKnock`)
- Modify: `server/src/app.ts` (`deps.publicOrigin`), `server/src/startup.ts` (`bootServer` passes it on), `server/src/index.ts`
- Modify: `agents/sender/src/mcpClient.ts`
- Test: `server/test/knockid.test.ts`, `server/test/origin.test.ts`, `agents/sender/test/mcpErrors.test.ts`

**Interfaces:**
- Produces:
  - `assertKnockId(id: string): string`, which returns the ID lowercased, or throws `ApiError(400, "invalid_knock_id")`.
  - `createApp` deps gain `publicOrigin?: string`, and so do `bootServer` deps.
  - `McpKnockClient` maps a plain-text tool error to `KnockApiError(400, "mcp_invalid_arguments")`, retries a failed connection, and never throws from `close()`.

- [ ] **Step 1: Write the failing server tests**

`server/test/knockid.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness, signIn, startKnock, json } from "./harness";

setDefaultTimeout(90_000);

test("non-hex knock IDs get 400 invalid_knock_id; uppercase hex finds the knock", async () => {
  const h = await harness();
  try {
    for (const bad of ["not-hex", "0x1234", `0x${"zz".repeat(32)}`, "%00"]) {
      const res = await h.app.request(`/knocks/${bad}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_knock_id");
    }
    const { body } = await startKnock(h);
    const upper = `0x${String(body.knockId).slice(2).toUpperCase()}`;
    const res = await h.app.request(`/knocks/${upper}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { knockId: string }).knockId).toBe(body.knockId);
    const junk = await h.app.request("/knocks/not-hex/junk", json({ signature: "0x00" }, await signIn(h)));
    expect(junk.status).toBe(400);
  } finally {
    await h.stop();
  }
});
```

`server/test/origin.test.ts`:
```ts
import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { bootServer } from "../src/startup";

test("without a runtime, knock.md uses PUBLIC_ORIGIN, not the request's internal origin", async () => {
  const app = createApp({ startupReason: "starting", publicOrigin: "https://agent-knock.fly.dev" });
  const md = await (await app.request("http://10.0.0.5:3000/knock.md")).text();
  expect(md).toContain("https://agent-knock.fly.dev/mcp");
  expect(md).not.toContain("http://10.0.0.5");
});

test("bootServer passes PUBLIC_ORIGIN on while the database is unavailable", async () => {
  const s = bootServer({ create: () => Promise.reject(new Error("db down")), retryMs: 60_000, publicOrigin: "https://agent-knock.fly.dev" });
  try {
    await Bun.sleep(50);
    const md = await (await s.fetch(new Request("http://10.0.0.5:3000/knock.md"))).text();
    expect(md).toContain("https://agent-knock.fly.dev/mcp");
  } finally {
    s.stop();
  }
});
```

Run: `cd server && bun test test/knockid.test.ts test/origin.test.ts`
Expected: FAIL. `/knocks/not-hex` gives 404 (or 500 for `%00`), and the origin is `http://10.0.0.5:3000`.

- [ ] **Step 2: Implement the server fixes**

`server/src/knocks/id.ts`:
```ts
import { ApiError } from "../errors";

const KNOCK_ID = /^0x[0-9a-fA-F]{64}$/;

/** A knock ID is 0x plus 64 hex characters. Returns it lowercased, as stored. */
export function assertKnockId(id: string): string {
  if (!KNOCK_ID.test(id)) throw new ApiError(400, "invalid_knock_id", "a knock ID is 0x followed by 64 hex characters");
  return id.toLowerCase();
}
```
- In `server/src/knocks/service.ts`, import `assertKnockId` from `./id`. Make the first line of `find(id)` this: `id = assertKnockId(id);`.
- In `server/src/owners/service.ts`, import it from `../knocks/id`. Make the first line of `ownKnock(owner, id)` this: `id = assertKnockId(id);`.
- In `server/src/app.ts`, change the deps type to `{ fetcher?: Fetcher; runtime?: Runtime; startupReason?: string; webDist?: string | null; publicOrigin?: string }`. In the `/knock.md` handler, replace `new URL(c.req.url).origin` with `deps.publicOrigin ?? new URL(c.req.url).origin`.
- In `server/src/startup.ts`, add `publicOrigin?: string` to the deps type of `bootServer`, and pass `publicOrigin: deps.publicOrigin` into each of its three `createApp({ … })` calls.
- In `server/src/index.ts`, add this after `const webDist = …`:
  ```ts
  const publicOrigin = (() => {
    try {
      return process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : undefined;
    } catch {
      return undefined;
    }
  })();
  ```
  Then pass `publicOrigin` into all three `createApp({ … })` and `bootServer({ … })` calls in that file.

Run: `cd server && bun test test/knockid.test.ts test/origin.test.ts`
Expected: 3 pass, 0 fail.

- [ ] **Step 3: Write the failing MCP client test**

`agents/sender/test/mcpErrors.test.ts`:
```ts
import { afterAll, beforeAll, expect, test } from "bun:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { KnockApiError } from "../src/client";
import { McpKnockClient } from "../src/mcpClient";

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const s = new McpServer({ name: "t", version: "0" });
      // Requires an argument the client never sends, so the SDK answers with a plain-text argument error.
      s.registerTool("start_knock", { description: "t", inputSchema: { must_have: z.string() } }, async () => ({ content: [{ type: "text", text: "{}" }] }));
      const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await s.connect(t);
      return t.handleRequest(req);
    },
  });
});
afterAll(() => server?.stop(true));

test("a plain-text tool error becomes KnockApiError 400 mcp_invalid_arguments", async () => {
  const c = new McpKnockClient(`http://127.0.0.1:${server.port}/mcp`);
  const err = await c.startKnock({ owner: "0x0000000000000000000000000000000000000001", message: "m", payer: "0x0000000000000000000000000000000000000002" }).catch((e) => e);
  expect(err).toBeInstanceOf(KnockApiError);
  expect((err as KnockApiError).status).toBe(400);
  expect((err as KnockApiError).code).toBe("mcp_invalid_arguments");
  await c.close();
});

test("a failed connection is retried on the next call, and close() never throws", async () => {
  const c = new McpKnockClient("http://127.0.0.1:1/mcp");
  await expect(c.status(`0x${"11".repeat(32)}`, "t")).rejects.toThrow();
  await expect(c.close()).resolves.toBeUndefined();
});
```

Run: `cd agents/sender && bun test test/mcpErrors.test.ts`
Expected: FAIL. The code is `mcp_bad_response`, with status 502.

- [ ] **Step 4: Fix `McpKnockClient`**

In `agents/sender/src/mcpClient.ts`:

1. In `conn()`, wrap the connect so that a failure clears the cached promise:
   ```ts
     private conn(): Promise<Client> {
       this.connecting ??= (async () => {
         const client = new Client({ name: "agent-knock-sender", version: "0.5.0" });
         const f = this.fetcher;
         const transport = new StreamableHTTPClientTransport(
           new URL(this.url),
           f ? { fetch: (u: string | URL, init?: RequestInit) => f(u.toString(), init) } : undefined,
         );
         await client.connect(transport);
         return client;
       })().catch((e) => {
         this.connecting = null; // retry on the next call
         throw e;
       });
       return this.connecting;
     }
   ```

2. In `call()`, replace the `catch` branch of the JSON parse with:
   ```ts
       } catch {
         if (res.isError) throw new KnockApiError(400, "mcp_invalid_arguments", text.replace(/\s+/g, " ").slice(0, 200));
         throw new KnockApiError(502, "mcp_bad_response", "the MCP server answered with text that is not JSON");
       }
   ```

3. Replace `close()` with:
   ```ts
     async close(): Promise<void> {
       const c = this.connecting;
       this.connecting = null;
       if (!c) return;
       try {
         await (await c).close();
       } catch {
         // the connection never opened, or is already closed
       }
     }
   ```

- [ ] **Step 5: Run the suites**

Run: `cd agents/sender && bun test && bunx tsc --noEmit -p . && cd ../../server && bun test && bunx tsc --noEmit -p .`
Expected: every sender test and every server test passes; neither `tsc` prints anything.

- [ ] **Step 6: Commit**

```bash
git add server/src/knocks/id.ts server/src/knocks/service.ts server/src/owners/service.ts server/src/app.ts server/src/startup.ts server/src/index.ts server/test/knockid.test.ts server/test/origin.test.ts agents/sender/src/mcpClient.ts agents/sender/test/mcpErrors.test.ts
git commit -m "fix: 400 for malformed knock IDs; knock.md uses PUBLIC_ORIGIN; MCP client errors and close()

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Fly live settings, the step-5 runbook and a gated deploy

**Files:**
- Modify: `fly.toml` (`[env]`)
- Create: `docs/runbooks/step-5-live-hsp.md`
- No code tests. The checks are the commands below, with their Expected output.

**Prerequisites:**
- The whole suite is green: `bun run test` from the root, and `cd contracts && forge test`.
- flyctl is logged in as the account that owns the `agent-knock` app. Check: `fly apps list | grep agent-knock` shows the app.
- The root `.env` holds `RELAYER_PRIVATE_KEY`. Check: `grep -c '^RELAYER_PRIVATE_KEY=' .env` prints `1`.

**Facts found while writing this plan:** Fly has only the secrets `DATABASE_URL`, `SESSION_SECRET` and `DELEGATE_MASTER_SECRET`, and `fly.toml` sets no terms-chain or payment-chain settings. Without this task, the server would stay not ready with `chain_settings_missing` even after HSP unblocks the IP.

- [ ] **Step 1: Add the chain settings for HSK testnet 133**

In `fly.toml`, add these lines under `[env]`, after `PUBLIC_TERMS_RPC_URL`. The KnockBond address and its deploy block come from `shared/deployments.json`.
```toml
  # Terms live on HSK testnet 133 until mainnet (spec D7).
  TERMS_CHAIN_ID = "133"
  TERMS_RPC_URL = "https://testnet.hsk.xyz"
  TERMS_CONTRACT = "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b"
  # The payment chain, assuming HSP pays on 133. If get_chain_config names another chain, the server reports
  # payment_chain_mismatch and the runbook (docs/runbooks/step-5-live-hsp.md, step 6) replaces these three.
  PAYMENT_RPC_URL = "https://testnet.hsk.xyz"
  PAYMENT_CONTRACT = "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b"
  PUBLIC_PAYMENT_RPC_URL = "https://testnet.hsk.xyz"
```
Check: `grep -c "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b" fly.toml shared/deployments.json`
Expected: 2 for `fly.toml` and 1 for `shared/deployments.json`.

- [ ] **Step 2: Stage the relayer key without printing it**

Run:
```bash
grep '^RELAYER_PRIVATE_KEY=' .env | fly secrets import --stage -a agent-knock
fly secrets list -a agent-knock | awk '{print $1}'
```
Expected: the list shows `RELAYER_PRIVATE_KEY`, marked `Staged`, next to the three existing secrets. No key value appears anywhere in the output.

Check the relayer balance on chain 133, which must be above the 0.02 HSK floor:
`cast balance 0xa4d8f2fFe7380d8ff0d6366dCB95151D8177dC5b --rpc-url https://testnet.hsk.xyz --ether`
Expected: `0.1` or close to it.

- [ ] **Step 3: Write the runbook**

`docs/runbooks/step-5-live-hsp.md`:
````markdown
# Step 5 runbook: switch to live HSP

Run it from the repo root on the Mac that holds `.env`, with flyctl logged in as the owner of `agent-knock`.
It starts when HSP has unblocked the Fly egress IP `209.71.120.156`.

**Decision point (spec D9):** If step 1 still fails at **Wed 2 Dec 2026, 18:00 KST**, stop here.
The end-to-end run then uses the stand-in on testnet 133, and the README and video say so plainly.

1. **Check access and save the snapshot.**
   ```bash
   mkdir -p docs/hsp
   fly ssh console -a agent-knock -C "bun server/scripts/hsp-probe.ts" > docs/hsp/snapshot-$(date +%Y%m%d-%H%M).txt
   echo "exit $?"
   ```
   - **Expected when access works:** `exit 0`. The file holds `-----BEGIN HSP SNAPSHOT-----` and `"ok": true`.
   - **Expected while HSP still blocks the IP:** `exit 1`, and the error contains `Sorry, you have been blocked`. Stop, and tell the user, who follows up on HSP's allowlist spreadsheet.
2. **Compare it with `fields.ts`.**
   ```bash
   bun server/scripts/hsp-compare.ts docs/hsp/snapshot-*.txt
   ```
   - **Expected:** a line `N mismatches, M notes`.
   - The `note get_chain_config` line names the chain, the token, the decimals and the protocol. Write all four down.
3. **Fix each MISMATCH, only in `server/src/hsp/fields.ts`.** Also update `EXPECTED` and the stand-in (`server/src/hsp/standin.ts`), which mirrors the same field names.
   - Then run: `cd server && bun test test/compare.test.ts test/probe.test.ts test/standin.test.ts test/flow.test.ts`.
   - **Expected:** every test passes.
   - Run the comparison from step 2 again. **Expected:** `0 mismatches`.
4. **If the protocol is `permit2`:** the sender already supports `PermitWitnessTransferFrom` with `witness.to`. If the live quote uses other type or field names, change `paymentTarget` in `shared/src/typedData.ts` and the stand-in's Permit2 quote together. Then run `cd shared && bun test && cd ../agents/sender && bun test`.
5. **Commit and deploy.**
   ```bash
   git add -A server shared docs/hsp && git commit -m "fix(hsp): field names from the live schema"
   curl -s https://agent-knock.fly.dev/api/ip
   fly deploy --ha=false -a agent-knock
   curl -s https://agent-knock.fly.dev/api/ip
   curl -s https://agent-knock.fly.dev/api/config
   ```
   - **Expected:** `{"ip":"209.71.120.156"}` both times.
   - If HSP pays on chain 133: `/api/config` shows `"ready":true`, `"paymentChainId":133` and `"hspMode":"live"`.
6. **If `get_chain_config` names a chain other than 133** (`/api/config` then shows `payment_chain_mismatch`):
   1. The user funds the deployer `0x75F00Ec426D0a5167Ab2C7409713C4864E89fD4e` and the relayer `0xa4d8f2fFe7380d8ff0d6366dCB95151D8177dC5b` with native gas on that chain, and supplies an RPC URL for it.
   2. Deploy KnockBond there:
      ```bash
      cd contracts && set -a && source ../.env && set +a
      forge script script/Deploy.s.sol --rpc-url <that RPC URL> --broadcast
      ```
      **Expected:** `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL` and a `KnockBond` address.
   3. Add the chain to `shared/deployments.json` with its address, deploy transaction, deploy block and commit. Take them from `contracts/broadcast/Deploy.s.sol/<chainId>/run-latest.json`.
   4. In `fly.toml`, set `PAYMENT_RPC_URL`, `PAYMENT_CONTRACT`, `PUBLIC_PAYMENT_RPC_URL` and `PAYMENT_FROM_BLOCK` to the new values. Then deploy as in step 5.
      **Expected:** `/api/config` shows `"ready":true` with the new `paymentChainId`.
7. **The demo owner's terms.** In `https://agent-knock.fly.dev/inbox`, the owner signs in, sets the deposit to `1.00` USD and the window to `300` seconds, and turns the delegate on.
   **Expected:** `GET /i/<owner>/terms` shows `amountUsd` `100` and `active` `true`.
8. **The first live knock, for 1 USD**, from a sender wallet that holds HSP's test token. If the protocol is `permit2`, the wallet must have approved Permit2 for that token first.
   ```bash
   cd agents/sender
   # .env: SENDER_PRIVATE_KEY, PAYMENT_RPC_URL, KNOCKBOND_ADDRESS, TERMS_RPC_URL, TERMS_KNOCKBOND_ADDRESS, PAYMENT_TOKEN_ADDRESS (from step 2)
   bun src/cli.ts --server https://agent-knock.fly.dev --owner <demo owner> --message "First live knock" --transport http
   ```
   - **Expected:** both prompts appear (sign, then submit). The final status shows `"state":"held"`, or `"replied"` if the agent answered.
   - If it stops with `authorization_too_long`, go to step 9.
9. **Set the authorization bounds from the first live quote.** Read the last `prepare_payment` response from `hsp_events` in the Neon database that `DATABASE_URL` in `.env` names, and compare `validBefore` (or the Permit2 `deadline`) with `quote_expires_at`:
   ```sql
   select response->'eip712'->'message' as msg, response->>'quote_expires_at' as quote_end
   from hsp_events where tool = 'prepare_payment' order by id desc limit 1;
   ```
   - If HSP's authorization ends more than 60 s after the quote, raise the defaults **together**: `DEFAULT_MAX_AUTH_PAST_QUOTE_S` and `DEFAULT_MAX_AUTH_LIFETIME_S` in `agents/sender/src/checks.ts`, and `AUTH_PAST_QUOTE_S` and `AUTH_LIFETIME_S` in `server/src/knockmd.ts`. A test keeps them equal.
   - If the lifetime is longer than the sender's 15-minute wait, `knock.md` must say that a knock gets only one signature (spec 5.1). Never loosen the wait rule.
   - Then repeat step 8.
10. **Check attribution.**
    ```bash
    curl -s -H "Authorization: Bearer <knock token>" https://agent-knock.fly.dev/knocks/<knockId>
    ```
    **Expected:** `"attributionVerified": true`. If it is `false`, `HSP_MERCHANT_NAME` (`onchaintom`) differs from HSP's registration; tell the user.
````

- [ ] **Step 4: Run the whole suite and the local memory check**

Run: `bun run test` from the root, then `cd contracts && forge test`.
Expected: every suite passes; forge reports `55 tests passed`.

Run the local container with only three variables (Plan 4, amendment C4):
```bash
docker build -t agent-knock:plan5 .
docker run -d --name ak5 -p 3999:3000 -e DATABASE_URL="$(grep '^DATABASE_URL=' .env | cut -d= -f2-)" -e HSP_MODE=live -e HSP_MERCHANT_NAME=onchaintom agent-knock:plan5
sleep 10; docker stats --no-stream ak5 --format '{{.MemUsage}}'; curl -s localhost:3999/knock.md | head -1
docker rm -f ak5
```
Expected:
- The memory use is well under 400 MiB.
- `knock.md` starts with `# Knock on an Agent Knock inbox`.

- [ ] **Step 5: Commit, then deploy**

```bash
git add fly.toml docs/runbooks/step-5-live-hsp.md
git commit -m "chore(fly): chain 133 terms and payment settings; step-5 live HSP runbook

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
curl -s https://agent-knock.fly.dev/api/ip
fly releases -a agent-knock | head -3
fly deploy --ha=false -a agent-knock
curl -s https://agent-knock.fly.dev/api/ip
curl -s https://agent-knock.fly.dev/api/config
fly logs -a agent-knock --no-tail | grep -c "Out of memory"
```
Expected:
- `{"ip":"209.71.120.156"}` before and after the deploy.
- The deploy ends with `is now in a good state`. Record the previous image from `fly releases` for a rollback.
- `/api/config` still shows `"notReadyReason":"hsp_unreachable"`. That is expected while HSP blocks the IP; it is no longer `chain_settings_missing`.
- The `grep -c` prints `0`.

- [ ] **Step 6: Run the probe on Fly once, as a smoke test**

Run: `fly ssh console -a agent-knock -C "bun server/scripts/hsp-probe.ts"; echo "exit $?"`
Expected while HSP still blocks the IP:
- The snapshot block, with `"ok": false` and an error that contains `Sorry, you have been blocked`.
- `exit 1`.
- No order or payment calls. The probe makes none.

This proves that the probe runs inside the production image.

---

## Amendments from the plan review (binding; apply in the named task and step)

Fable reviewed this plan on 2026-11-30 and gave GO, with D1 and D2 as conditions. Fable strongly advises D3 and D4, and both are applied too. Each amendment overrides the plan text that it names, gets its test where stated, and a `Ruling:` line in the ledger. Ruling 3 of the plan ("spender not pinned by default") is **reversed** by D1.

- **D1. The Permit2 spender must be pinned, and the sender refuses without a pin.** This applies to Task 4 Steps 5 and 8, Task 5 Step 4, and the runbook.
  - **Why:** In Permit2, the spender is the caller, and the caller chooses where the tokens go. Permit2 only hashes the witness; it does not enforce `witness.to`. So a hostile server could name its own address as the spender and pull the funds anywhere.
  - **Check:** When `t.kind === "permit2"` and `pinned.permit2Spender` is unset, fail with `permit2_spender_unpinned`. When it is set, require equality.
  - **Tests:** Replace the Review Focus 1 test ("unpinned spender is shown in the prompt") with "unpinned spender is refused".
  - **Wording:** In `knock.md` and `SENDER_RULES`, replace "Check `spender` and show it to your user" with: "the spender must equal the Permit2 spender pinned in the project README; refuse otherwise".
  - **Runbook step 4:** Read the spender from the first live quote. Confirm on the explorer that it is a verified contract that can pay only `witness.to`. Then publish it in the README as `PERMIT2_SPENDER`.
  - **Runbook step 8:** Add `PERMIT2_SPENDER` to the `.env` list.
- **D2. Read what is signed, not only what is in the message** (Task 3 Step 4, `paymentTarget`). For `PermitWitnessTransferFrom`, throw unless all of these hold:
  - `types.PermitWitnessTransferFrom` has the members `permitted`, `spender`, `nonce`, `deadline` and `witness`;
  - the witness type has a member `to` of type `address`;
  - `TokenPermissions` has `token` and `amount`.

  Add a test: a message with `witness.to` whose types leave it out is refused.
- **D3. The D9 fallback section in the runbook** (Task 7 Step 3). Add a short section for Wed 2 Dec, 18:00 KST, with exact commands:
  1. Deploy the mock token on testnet 133.
  2. Set `HSP_MODE=standin` and `STANDIN_TOKEN` in `fly.toml`, and stage a throwaway, funded `STANDIN_MINTER_KEY` as a secret through stdin.
  3. Deploy.
  4. Confirm that `/api/config` shows `"hspMode":"standin"` and that the stand-in banner is visible.
  5. The README and the video say that HSP was a stand-in, and show no HSP hashes or attribution results.

  Note in the runbook that this fallback should be rehearsed once before Wednesday. The executor only writes the section. It does **not** switch the live app to stand-in mode, and it does not create or stage a minter key.
- **D4. Back off the readiness loop** (Task 6, or Task 7 Step 5). After the first failure, `startConfigLoop` retries every 5 minutes, not every 10 seconds. The value is set by `CONFIG_RETRY_MS`, with a default of 300000. Add a test with an injected clock. The probe covers the manual "is it open yet" check.
