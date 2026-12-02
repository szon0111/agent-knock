import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createApp } from "../src/app";
import { harness, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

let h: Harness;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000", GIT_COMMIT: "abc1234" } }); });
afterAll(async () => { await h?.stop(); });

test("health reports the database, both chains with relayer balances, HSP, and the commit", async () => {
  await submittedKnock(h, "health knock");
  const res = await h.request("/api/health");
  expect(res.status).toBe(200);
  const b = (await res.json()) as any;
  expect(b.ok).toBe(true);
  expect(b.commit).toBe("abc1234");
  expect(b.ready).toBe(true);
  expect(b.database.ok).toBe(true);
  expect(b.payment).toMatchObject({ ok: true, chainId: h.anvil.chainId, relayerAboveFloor: true });
  expect(typeof b.payment.block).toBe("string");
  expect(b.terms).toMatchObject({ ok: true, chainId: h.anvil.chainId });
  expect(b.hsp.mode).toBe("standin");
  expect(Date.parse(b.hsp.lastSuccessAt)).toBeGreaterThan(Date.now() - 120_000);
});

test("a relayer below the floor makes health not ok (503), and says why without secrets", async () => {
  const low = await harness({ env: { RELAYER_MIN_BALANCE_WEI: "1000000000000000000000000000" } });
  try {
    const res = await low.request("/api/health");
    expect(res.status).toBe(503);
    const b = (await res.json()) as any;
    expect(b.ok).toBe(false);
    expect(b.payment.relayerAboveFloor).toBe(false);
    expect(JSON.stringify(b)).not.toContain(low.env.RELAYER_PRIVATE_KEY!.slice(2));
  } finally {
    await low.stop();
  }
});

test("without a runtime, health answers 503 with the startup reason", async () => {
  const app = createApp({ startupReason: "DATABASE_URL is missing" });
  const res = await app.request("/api/health");
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ ok: false, ready: false });
});
