import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createTestClient, http } from "viem";
import { foundry } from "viem/chains";
import { hspEvents } from "../src/db/schema";
import { bearer, harness, knockRow, startKnock, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

let h: Harness;
let n = 0;
const msg = () => `receipt knock ${++n} secret-message-text`;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); });
afterAll(async () => { await h?.stop(); });

const receipt = async (id: string, headers: Record<string, string> = {}) => {
  const res = await h.request(`/api/receipts/${id}`, { headers });
  return { status: res.status, body: (await res.json()) as any, text: "" };
};

test("a held knock's receipt lists the HSP steps in order, the payment, attribution and the Opened transaction", async () => {
  const k = await submittedKnock(h, msg());
  await h.runtime.jobs.pollOnce();
  const row = await knockRow(h, k.knockId);
  const { status, body } = await receipt(k.knockId);
  expect(status).toBe(200);
  expect(body).toMatchObject({
    knockId: k.knockId, state: "held", final: false, paymentTx: row.paymentTx, attributionVerified: true,
    owner: row.owner, depositAddress: row.depositAddress, hspMode: "standin",
  });
  const tools = body.hsp.map((s: any) => s.tool);
  expect(tools.slice(0, 5)).toEqual(["create_order", "get_order", "prepare_payment", "finalize_payment", "submit_payment"]);
  const statuses = body.hsp.filter((s: any) => s.status).map((s: any) => s.status);
  expect(statuses).toContain("payment-safe");
  expect(body.chain.map((e: any) => e.event)).toEqual(["Opened"]);
  const opened = body.chain[0];
  const tx = await h.pub.getTransactionReceipt({ hash: opened.txHash });
  expect(tx.status).toBe("success");
  expect(tx.to?.toLowerCase()).toBe(h.fx.bond.toLowerCase());
});

test("an expired knock's receipt shows Opened then Expired, and is final", async () => {
  const k = await submittedKnock(h, msg());
  await h.runtime.jobs.pollOnce();
  await createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) }).increaseTime({ seconds: 301 });
  await createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) }).mine({ blocks: 1 });
  await h.runtime.jobs.sweepOnce();
  expect((await knockRow(h, k.knockId)).state).toBe("expired");
  const { body } = await receipt(k.knockId);
  expect(body.final).toBe(true);
  expect(body.chain.map((e: any) => e.event)).toEqual(["Opened", "Expired"]);
});

test("repeated query_payment calls with the same status show once", async () => {
  const k = await submittedKnock(h, msg(), (f) => h.standin.setStatus(f, "payment-timeout"));
  await h.runtime.jobs.pollOnce();
  await h.runtime.jobs.pollOnce();
  const { body } = await receipt(k.knockId);
  const q = body.hsp.filter((s: any) => s.tool === "query_payment");
  expect(q.map((s: any) => s.status)).toEqual(["payment-timeout"]);
});

test("no secrets: no signature, mandate, HSP error text, message or agent triage; status reason only with the token", async () => {
  const m = msg();
  const k = await submittedKnock(h, m);
  await h.runtime.jobs.pollOnce();
  await h.db.insert(hspEvents).values({ knockId: k.knockId, tool: "query_payment", error: "SECRET-HSP-ERROR detail" });
  const row = await knockRow(h, k.knockId);
  const pub = JSON.stringify((await receipt(k.knockId)).body);
  for (const bad of [m, "SECRET-HSP-ERROR", row.paymentMandateJson!, "signature", "knockToken", "statusReason", "agent"]) {
    expect(pub).not.toContain(bad);
  }
  const withToken = (await receipt(k.knockId, bearer(k.knockToken))).body;
  expect(JSON.stringify(withToken)).not.toContain(m);
  expect(JSON.stringify(withToken)).not.toContain("SECRET-HSP-ERROR");
  expect(withToken).toHaveProperty("statusReason");
  expect(withToken).not.toHaveProperty("agent");
  const triage = await knockRow(h, k.knockId);
  for (const t of [triage.agentSummary, triage.agentDraft].filter(Boolean)) expect(JSON.stringify(withToken)).not.toContain(t!);
});

test("a wrong token is 401, an unknown knock is 404, a malformed ID is 400", async () => {
  const { body } = await startKnock(h, msg(), "198.51.100.77");
  expect((await receipt(body.knockId, bearer("wrong"))).status).toBe(401);
  expect((await receipt(`0x${"ab".repeat(32)}`)).status).toBe(404);
  expect((await receipt("0x1234")).status).toBe(400);
});

test("a knock that never opened has no chain events and is not final", async () => {
  const { body } = await startKnock(h, msg(), "198.51.100.78");
  const r = (await receipt(body.knockId)).body;
  expect(r.chain).toEqual([]);
  expect(r.final).toBe(false);
  expect(r.hsp.map((s: any) => s.tool)).toEqual(["create_order", "get_order", "prepare_payment"]);
});
