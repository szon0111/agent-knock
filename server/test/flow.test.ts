import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { knocks } from "../src/db/schema";
import { bearer, harness, json, knockRow, signQuote, startKnock, type Harness } from "./harness";

setDefaultTimeout(60_000);

let h: Harness;
let ip = 0;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); });
afterAll(async () => { await h?.stop(); });

const start = async () => (await startKnock(h, `knock ${++ip}`, `198.51.100.${ip}`)).body;
const post = (id: string, action: string, token: string | null, body: unknown = {}) =>
  h.request(`/knocks/${id}/${action}`, json(body, token ? bearer(token) : {}));
const calls = (tool: string) => h.standin.calls.filter((c) => c.tool === tool).length;

test("finalize then submit", async () => {
  const k = await start();
  const fin = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  expect(fin.status).toBe(200);
  expect(await fin.json()).toMatchObject({ state: "finalized" });
  const sub = await post(k.knockId, "submit", k.knockToken);
  expect(await sub.json()).toMatchObject({ state: "submitted", hspStatus: "payment-submitted" });
  expect((await knockRow(h, k.knockId)).paymentMandateJson).not.toBeNull();
});

test("missing or wrong token is 401 on finalize, submit and requote", async () => {
  const k = await start();
  for (const action of ["finalize", "submit", "requote"]) {
    expect((await post(k.knockId, action, null)).status).toBe(401);
    expect((await post(k.knockId, action, "not-the-token")).status).toBe(401);
  }
});

test("submit twice makes one submit_payment call", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  const before = calls("submit_payment");
  await post(k.knockId, "submit", k.knockToken);
  const again = await post(k.knockId, "submit", k.knockToken);
  expect(again.status).toBe(200);
  expect(await again.json()).toMatchObject({ state: "submitted" });
  expect(calls("submit_payment")).toBe(before + 1);
});

test("requote after submit is refused", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  await post(k.knockId, "submit", k.knockToken);
  const r = await post(k.knockId, "requote", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "bad_state" });
});

test("an expired quote (server clock) needs a requote; HSP is not called", async () => {
  const k = await start();
  await h.db.update(knocks).set({ quoteExpiresAt: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const before = calls("finalize_payment");
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect(calls("finalize_payment")).toBe(before);
});

test("Gateway code 30043 forces a new quote and a new signature", async () => {
  const k = await start();
  const oldSig = await signQuote(h, k);
  h.standin.failNext("finalize_payment", 30043, "quote expired");
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: oldSig });
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");

  const rq = await post(k.knockId, "requote", k.knockToken);
  expect(rq.status).toBe(200);
  const fresh = await rq.json();
  expect(fresh.knockId).toBe(k.knockId);
  expect(fresh.depositAddress).toBe(k.depositAddress);
  expect(fresh.eip712.message.nonce).not.toBe(k.eip712.message.nonce);

  const reuse = await post(k.knockId, "finalize", k.knockToken, { signature: oldSig });
  expect(reuse.status).toBe(502); // the stand-in refuses a signature for the old quote
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");
  const ok = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, fresh) });
  expect(ok.status).toBe(200);
});

test("a quote that expires between finalize and submit needs a requote", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  await h.db.update(knocks).set({ quoteExpiresAt: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const before = calls("submit_payment");
  const r = await post(k.knockId, "submit", k.knockToken);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect(calls("submit_payment")).toBe(before);
  const row = await knockRow(h, k.knockId);
  expect(row.state).toBe("quoted");
  expect(row.paymentMandateJson).toBeNull();
});

test("requote after cart expiry fails the knock", async () => {
  const k = await start();
  await h.db.update(knocks).set({ cartExpiry: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const r = await post(k.knockId, "requote", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "cart_expired" });
  expect((await knockRow(h, k.knockId)).state).toBe("failed");
});

test("a malformed signature is 400 and changes nothing", async () => {
  const k = await start();
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: "hello" });
  expect(r.status).toBe(400);
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");
});

test("a definite submit refusal (not 30043) puts the knock back to quoted, with no mandate (A2)", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  h.standin.failNext("submit_payment", 50000, "rejected");
  const r = await post(k.knockId, "submit", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  const row = await knockRow(h, k.knockId);
  expect(row.state).toBe("quoted");
  expect(row.paymentMandateJson).toBeNull();
  const refinalize = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  expect(await refinalize.json()).toMatchObject({ error: "requote_required" });
});

test("submit with no stored mandate is 409 bad_state and calls no HSP tool (A2)", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  await h.db.update(knocks).set({ paymentMandateJson: null }).where(eq(knocks.id, k.knockId));
  const before = calls("submit_payment");
  const r = await post(k.knockId, "submit", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "bad_state" });
  expect(calls("submit_payment")).toBe(before);
  expect((await knockRow(h, k.knockId)).state).toBe("finalized");
});

// HSP's create_order description (live, 2026-12-01): call get_order with flow_id before signing.
test("get_order is called once, after create_order and before prepare_payment", async () => {
  const from = h.standin.calls.length;
  const k = await start();
  const tools = h.standin.calls.slice(from).map((c) => c.tool);
  expect(tools).toEqual(["create_order", "get_order", "prepare_payment"]);
  expect(h.standin.calls.slice(from).find((c) => c.tool === "get_order")!.args).toEqual({ flow_id: (await knockRow(h, k.knockId)).flowId });
});
