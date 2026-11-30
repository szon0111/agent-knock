import { expect, setDefaultTimeout, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import type { HspClient } from "../src/hsp/types";
import { Runtime } from "../src/runtime";
import { bearer, harness, json, signQuote, startKnock } from "./harness";

setDefaultTimeout(60_000);

const SECRET = "https://secret.example/key123";
const leaks = (text: string) => text.includes("secret.example") || text.includes("key123");
const owner = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

test("a get_chain_config error's text never reaches /api/config or a 503 body", async () => {
  const hsp = {
    getChainConfig: async () => { throw new Error(`fetch failed: ${SECRET}`); },
    close: async () => undefined,
  } as unknown as HspClient;
  const rt = await Runtime.create(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team" }), { db: await createDb(), hsp });
  expect(await rt.loadChainConfigOnce()).toBe(false);
  const app = createApp({ runtime: rt });
  const cfg = await (await app.request("/api/config")).text();
  expect(leaks(cfg)).toBe(false);
  expect(JSON.parse(cfg).notReadyReason).toBe("hsp_unreachable");
  const r = await app.request(`/i/${owner}/knocks`, json({ message: "hi", payer: owner }));
  expect(r.status).toBe(503);
  const body = await r.text();
  expect(leaks(body)).toBe(false);
  expect(JSON.parse(body)).toMatchObject({ error: "not_ready", message: "hsp_unreachable" });
});

test("HSP error text never reaches a knock response or its statusReason", async () => {
  const h = await harness({ env: { RATE_IP_PER_HOUR: "100", RATE_INBOX_PER_HOUR: "100" } });
  try {
    h.standin.failNext("create_order", 50300, SECRET);
    const failed = await startKnock(h, "one", "203.0.113.50");
    expect(failed.res.status).toBe(502);
    expect(leaks(JSON.stringify(failed.body))).toBe(false);
    expect(failed.body).toMatchObject({ error: "hsp_error", code: 50300 });
    const row = (await h.db.query.knocks.findMany()).find((k) => k.message === "one")!;
    expect(row.statusReason).toBe("create_order_failed");

    const { body: k } = await startKnock(h, "two", "203.0.113.51");
    h.standin.failNext("finalize_payment", 50000, SECRET);
    const fin = await h.request(`/knocks/${k.knockId}/finalize`, json({ signature: await signQuote(h, k) }, bearer(k.knockToken)));
    expect(fin.status).toBe(502);
    const finText = await fin.text();
    expect(leaks(finText)).toBe(false);
    expect(JSON.parse(finText)).toMatchObject({ error: "hsp_error", code: 50000 });
  } finally {
    await h.stop();
  }
});
