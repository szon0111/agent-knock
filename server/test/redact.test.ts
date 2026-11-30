import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { redact } from "../src/redact";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import type { HspClient } from "../src/hsp/types";
import { Runtime } from "../src/runtime";
import { harness, startKnock } from "./harness";

setDefaultTimeout(60_000);

test("redact keeps only the scheme and host of every URL", () => {
  const out = redact("fetch failed https://u:p@rpc.example/v2/key123?x=1");
  expect(out).toContain("https://rpc.example");
  expect(out).not.toContain("key123");
  expect(out).not.toContain("u:p");
  expect(out).not.toContain("x=1");
  expect(redact("a http://h1.example:8545/k1 and wss://h2.example/k2#f end")).toBe("a http://h1.example:8545 and wss://h2.example end");
  expect(redact("no url here")).toBe("no url here");
});

let spies: { mockRestore(): void }[] = [];
afterEach(() => { for (const s of spies) s.mockRestore(); spies = []; });

test("runtime and knock-service error logs carry no URL path (an RPC key)", async () => {
  const lines: string[] = [];
  const capture = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  spies = [spyOn(console, "error").mockImplementation(capture), spyOn(console, "warn").mockImplementation(capture)];
  const SECRET = "https://u:p@secret.example/key123?x=1";
  const hsp = {
    getChainConfig: async () => { throw new Error(`fetch failed: ${SECRET}`); },
    close: async () => undefined,
  } as unknown as HspClient;
  const rt = await Runtime.create(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team" }), { db: await createDb(), hsp });
  await rt.loadChainConfigOnce();
  const h = await harness();
  try {
    h.standin.failNext("create_order", 50300, SECRET);
    await startKnock(h, "redact me", "203.0.113.60");
  } finally {
    await h.stop();
  }
  const log = lines.join("\n");
  expect(log).toContain("https://secret.example");
  expect(log).toContain("create_order");
  expect(log).not.toContain("key123");
  expect(log).not.toContain("u:p");
});

// Final review (Minor 4, re-graded Important): a failed query's params (session IDs, notes, reply text) never reach the log.
test("errText and the API error log drop a failed query's params", async () => {
  const { DrizzleQueryError } = await import("drizzle-orm/errors");
  const { errText } = await import("../src/redact");
  const { createApp } = await import("../src/app");
  const e = new DrizzleQueryError('insert into "sessions" values ($1, $2)', ["SECRET-SESSION-ID", "private note"], new Error("duplicate key value"));
  const t = errText(e);
  expect(t).toContain("duplicate key value");
  expect(t).not.toContain("SECRET-SESSION-ID");
  expect(t).not.toContain("private note");

  const lines: string[] = [];
  spies = [spyOn(console, "error").mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(" ")); })];
  const app = createApp();
  app.get("/boom", () => { throw e; });
  expect((await app.request("/boom")).status).toBe(500);
  const log = lines.join("\n");
  expect(log).toContain("duplicate key value");
  expect(log).not.toContain("SECRET-SESSION-ID");
  expect(log).not.toContain("private note");
});
