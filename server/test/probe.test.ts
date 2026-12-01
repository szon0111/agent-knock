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
  if (s.chainConfig.ok) expect((s.chainConfig.raw.networks as { chain_id: number }[])[0]!.chain_id).toBe(31337);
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

/** Runs a script as a child process without blocking this process, which serves the stand-in. */
async function run(cmd: string[], env: Record<string, string | undefined> = process.env) {
  const p = Bun.spawn(cmd, { env, stdout: "pipe", stderr: "pipe" });
  const [stdout, exitCode] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return { stdout, exitCode };
}

test("hsp-probe.ts prints a marked snapshot and exits 0; hsp-compare.ts reads it and exits 0", async () => {
  const dir = new URL("../scripts/", import.meta.url).pathname;
  const probe = await run(["bun", `${dir}hsp-probe.ts`], { ...process.env, HSP_URL: `http://127.0.0.1:${server.port}/mcp` });
  expect(probe.exitCode).toBe(0);
  const out = probe.stdout;
  expect(out).toContain("-----BEGIN HSP SNAPSHOT-----");
  const file = `${process.env.TMPDIR ?? "/tmp"}/hsp-snap-${Date.now()}.txt`;
  await Bun.write(file, `noise before\n${out}noise after\n`);
  const cmp = await run(["bun", `${dir}hsp-compare.ts`, file]);
  expect(cmp.exitCode).toBe(0);
  expect(cmp.stdout).toContain("0 mismatches");
  const bad = await run(["bun", `${dir}hsp-probe.ts`], { ...process.env, HSP_URL: `http://127.0.0.1:${blockPage.port}/mcp` });
  expect(bad.exitCode).toBe(1);
});
