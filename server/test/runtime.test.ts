import { expect, setDefaultTimeout, test } from "bun:test";
import { createApp } from "../src/app";
import { harness, json } from "./harness";

setDefaultTimeout(60_000);

const owner = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

test("without a runtime: /api/ip works, /api/config and knock routes answer 503", async () => {
  const app = createApp({ fetcher: async () => new Response(JSON.stringify({ ip: "203.0.113.9" })) });
  expect((await app.request("/api/ip")).status).toBe(200);
  expect((await app.request("/api/config")).status).toBe(503);
  const r = await app.request(`/i/${owner}/knocks`, json({ message: "hi", payer: owner }));
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ error: "not_configured" });
});

test("HSP unreachable: not ready, 503 on knock routes, no crash", async () => {
  const h = await harness({ env: { HSP_URL: "http://127.0.0.1:9/mcp" } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.apiConfig()).toMatchObject({ ready: false, hspMode: "standin" });
    expect(h.runtime.notReadyReason).toBe("hsp_unreachable");
    const r = await h.request(`/i/${owner}/knocks`, json({ message: "hi", payer: owner }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "not_ready" });
  } finally {
    await h.stop();
  }
});

test("ready with the stand-in: /api/config shows both chains and the token", async () => {
  const h = await harness();
  try {
    expect(h.runtime.isReady()).toBe(true);
    const r = await h.request("/api/config");
    expect(await r.json()).toEqual({
      termsChainId: 31337, termsContract: h.fx.bond, termsRpcUrl: null, paymentRpcUrl: null, paymentChainId: 31337, paymentContract: h.fx.bond,
      token: h.fx.token, decimals: 6, protocol: "eip3009", hspMode: "standin", ready: true, notReadyReason: null,
    });
  } finally {
    await h.stop();
  }
});

test("a token with fewer than 2 decimals keeps the server not ready", async () => {
  const h = await harness({ decimals: 1 });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toBe("token_decimals_unsupported");
  } finally {
    await h.stop();
  }
});

test("HSP's chain differs from PAYMENT_RPC_URL's chain: not ready", async () => {
  const h = await harness({ standin: { chainId: 999 } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toBe("payment_chain_mismatch");
  } finally {
    await h.stop();
  }
});

test("missing relayer key: not ready, says which setting", async () => {
  const h = await harness({ env: { RELAYER_PRIVATE_KEY: "" } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toBe("chain_settings_missing");
  } finally {
    await h.stop();
  }
});

test("live mode on an in-memory database stays not ready (A8)", async () => {
  const h = await harness({ env: { HSP_MODE: "live" } });
  try {
    expect(h.runtime.config.pgliteDir).toBeNull();
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toBe("no_durable_database");
  } finally {
    await h.stop();
  }
});

test("live mode with DATABASE_URL passes the durable-database check (A8)", async () => {
  const h = await harness({ env: { HSP_MODE: "live", DATABASE_URL: "postgres://unused@127.0.0.1:1/x" } });
  try {
    expect(h.runtime.notReadyReason).not.toBe("no_durable_database");
  } finally {
    await h.stop();
  }
});

test("/api/config never shows the private RPC URLs", async () => {
  const h = await harness({ env: { PUBLIC_TERMS_RPC_URL: "https://public.example" } });
  try {
    const body = await (await h.request("/api/config")).json();
    expect(body.termsRpcUrl).toBe("https://public.example");
    expect(body.paymentRpcUrl).toBeNull();
    expect(JSON.stringify(body)).not.toContain(h.anvil.rpcUrl);
  } finally {
    await h.stop();
  }
});

test("POST bodies over 64 KB are refused with 413 (A9)", async () => {
  const app = createApp();
  const big = "x".repeat(70 * 1024);
  const r = await app.request(`/i/${owner}/knocks`, json({ message: big, payer: owner }));
  expect(r.status).toBe(413);
  const k = await app.request(`/knocks/0x01/finalize`, json({ signature: big }));
  expect(k.status).toBe(413);
});

test("the mounted stand-in refuses requests that came through Fly's proxy (A9)", async () => {
  const { startAnvil, deployFixture, ANVIL_KEYS } = await import("@agent-knock/shared/testing");
  const { loadConfig } = await import("../src/config");
  const { createDb } = await import("../src/db");
  const { Runtime } = await import("../src/runtime");
  const anvil = await startAnvil();
  try {
    const fx = await deployFixture(anvil.rpcUrl);
    const rt = await Runtime.create(
      loadConfig({
        HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team", PAYMENT_RPC_URL: anvil.rpcUrl, PAYMENT_CONTRACT: fx.bond,
        STANDIN_TOKEN: fx.token, STANDIN_MINTER_KEY: ANVIL_KEYS.deployer,
      }),
      { db: await createDb(), selfUrl: "http://127.0.0.1:1/hsp-standin/mcp" },
    );
    expect(rt.standin).not.toBeNull();
    const app = createApp({ runtime: rt });
    const init = (extra: Record<string, string>) => ({
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...extra },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const outside = await app.request("/hsp-standin/mcp", init({ "fly-client-ip": "198.51.100.7" }));
    expect(outside.status).toBe(403);
    const local = await app.request("/hsp-standin/mcp", init({}));
    expect(local.status).toBe(200);
  } finally {
    anvil.stop();
  }
});

// Final review, Important 1: knock.md tells an agent to read `protocol` from /api/config before it starts a knock.
test("/api/config reports the payment protocol, and knock.md's pointer to it is real", async () => {
  const h = await harness({ standin: { protocol: "permit2" } });
  try {
    const cfg = (await (await h.request("/api/config")).json()) as { protocol: string };
    expect(cfg.protocol).toBe("permit2");
    const md = await (await h.request("/knock.md")).text();
    expect(md).toContain("If `protocol` in `GET");
  } finally {
    await h.stop();
  }
});
