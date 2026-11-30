import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import type { Runtime } from "../src/runtime";
import { bootServer, hasDurableDb, startupBlocker } from "../src/startup";

describe("startup and the durable database", () => {
  test("live mode without DATABASE_URL or PGLITE_DIR is blocked before any database starts", () => {
    const config = loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x" });
    expect(hasDurableDb(config)).toBe(false);
    expect(startupBlocker(config)).toBe("no_durable_database");
  });

  test("live mode with DATABASE_URL and stand-in mode are not blocked", () => {
    expect(startupBlocker(loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x", DATABASE_URL: "postgres://u@h/db" }))).toBeNull();
    expect(startupBlocker(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x" }))).toBeNull();
  });

  // B2: PGlite needs ~1.1 GB, so a PGlite directory is not a durable database for live mode.
  test("live mode with only PGLITE_DIR is blocked", () => {
    const config = loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x", PGLITE_DIR: "/data" });
    expect(hasDurableDb(config)).toBe(false);
    expect(startupBlocker(config)).toBe("no_durable_database");
  });

  test("/api/config reports the blocker, and /api/ip still answers", async () => {
    const app = createApp({
      startupReason: "no_durable_database",
      fetcher: async () => new Response(JSON.stringify({ ip: "203.0.113.7" })),
    });
    const cfg = await app.request("/api/config");
    expect(cfg.status).toBe(503);
    expect(await cfg.json()).toEqual({ ready: false, notReadyReason: "no_durable_database" });
    expect((await app.request("/api/ip")).status).toBe(200);
  });
});

// B8: a failing Runtime.create (for example, Neon unreachable) is retried in the background.
describe("bootServer retries the runtime", () => {
  test("a failing factory is retried while /api/ip answers, and the runtime is used once it starts", async () => {
    let calls = 0;
    let started = 0;
    const fake = {
      config: loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x" }),
      apiConfig: () => ({ ready: false, notReadyReason: "starting" }),
      startConfigLoop: () => { started++; },
      startJobs: () => {},
      isReady: () => false,
      standin: null,
      stop: () => {},
    } as unknown as Runtime;
    const server = bootServer({
      create: async () => {
        calls++;
        if (calls < 3) throw new Error("connect ECONNREFUSED");
        return fake;
      },
      retryMs: 100,
      fetcher: async () => new Response(JSON.stringify({ ip: "203.0.113.7" })),
    });
    try {
      for (let i = 0; i < 50 && calls < 1; i++) await Bun.sleep(1);
      await Bun.sleep(5);
      const first = await server.fetch(new Request("http://x/api/config"));
      expect(first.status).toBe(503);
      expect(await first.json()).toEqual({ ready: false, notReadyReason: "database_unavailable" });
      expect((await server.fetch(new Request("http://x/api/ip"))).status).toBe(200);
      for (let i = 0; i < 50 && !server.runtime(); i++) await Bun.sleep(20);
      expect(calls).toBe(3);
      expect(started).toBe(1);
      expect(server.runtime()).toBe(fake);
      expect(await (await server.fetch(new Request("http://x/api/config"))).json()).toEqual({ ready: false, notReadyReason: "starting" });
    } finally {
      server.stop();
    }
  });
});

describe("Plan 3 config", () => {
  test("defaults", () => {
    const c = loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x" });
    expect(c).toMatchObject({
      databaseUrl: null, publicOrigin: "http://localhost", sessionSecret: null, delegateMasterSecret: null,
      relayPerOwnerPerDay: 5, agentModel: "claude-opus-5-5", agentEnabled: false, agentTimeoutMs: 60_000, reconcileMs: 300_000,
      publicTermsRpcUrl: null, publicPaymentRpcUrl: null,
    });
  });

  test("/api/config shows the PUBLIC RPC URLs, never the private ones", () => {
    const c = loadConfig({
      HSP_MODE: "standin", HSP_MERCHANT_NAME: "x",
      TERMS_CHAIN_ID: "133", TERMS_RPC_URL: "https://private.example/key123", TERMS_CONTRACT: "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b",
      PUBLIC_TERMS_RPC_URL: "https://testnet.hsk.xyz", PUBLIC_PAYMENT_RPC_URL: "https://pay.example",
    });
    expect(c.publicTermsRpcUrl).toBe("https://testnet.hsk.xyz");
    expect(c.publicPaymentRpcUrl).toBe("https://pay.example");
  });

  test("short secrets are refused", () => {
    expect(() => loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x", SESSION_SECRET: "short" })).toThrow("SESSION_SECRET");
    expect(() => loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x", DELEGATE_MASTER_SECRET: "0x1234" })).toThrow("DELEGATE_MASTER_SECRET");
  });

  test("ANTHROPIC_API_KEY turns the agent on; its value is never kept in the config", () => {
    const c = loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x", ANTHROPIC_API_KEY: "sk-test" });
    expect(c.agentEnabled).toBe(true);
    expect(JSON.stringify(c, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain("sk-test");
  });
});
