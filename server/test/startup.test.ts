import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { startupBlocker } from "../src/startup";

describe("startup without a durable database", () => {
  test("live mode without PGLITE_DIR is blocked before any database starts", () => {
    const config = loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x" });
    expect(startupBlocker(config)).toBe("no_durable_database");
  });

  test("live mode with PGLITE_DIR, and stand-in mode, are not blocked", () => {
    expect(startupBlocker(loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x", PGLITE_DIR: "/data" }))).toBeNull();
    expect(startupBlocker(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x" }))).toBeNull();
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
