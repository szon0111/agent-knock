import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { hspEvents, knocks, threadMessages } from "../src/db/schema";
import { bearer, harness, json, ownerJson, signIn, startKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

let h: Harness;
let session: Record<string, string>;
let n = 0;
beforeAll(async () => {
  h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } });
  session = await signIn(h);
});
afterAll(async () => { await h?.stop(); });

/** A knock already replied by the owner (the on-chain part is covered by the reply tests). */
async function repliedKnock(over: Partial<typeof knocks.$inferInsert> = {}) {
  const { body } = await startKnock(h, `thread knock ${++n}`, `198.51.100.${100 + n}`);
  await h.db.update(knocks).set({
    state: "replied", replyText: "Yes, we can. Which day?", repliedBy: h.owner.address, repliedAt: new Date(),
    deliveredAt: new Date(), ...over,
  }).where(eq(knocks.id, body.knockId));
  return { id: body.knockId as string, token: body.knockToken as string };
}
const senderGet = (k: { id: string; token: string }) => h.request(`/knocks/${k.id}/thread`, { headers: bearer(k.token) });
const senderPost = (k: { id: string; token: string }, text: unknown) => h.request(`/knocks/${k.id}/thread`, json({ text }, bearer(k.token)));
const ownerPost = (id: string, text: unknown) => h.request(`/inbox/knocks/${id}/thread`, ownerJson({ text }, session));

test("after a reply the thread is open: sender and owner take turns", async () => {
  const k = await repliedKnock();
  const t0 = (await (await senderGet(k)).json()) as any;
  expect(t0).toMatchObject({ open: true, messages: [], canSend: true });
  expect(Date.parse(t0.closesAt)).toBeGreaterThan(Date.now() + 6 * 86400_000);

  expect((await senderPost(k, "Saturday, 7 pm, name Kim, 010-0000-0000")).status).toBe(201);
  const wait = await senderPost(k, "hello again?");
  expect(wait.status).toBe(409);
  expect(((await wait.json()) as any).error).toBe("wait_for_owner");

  expect((await ownerPost(k.id, "Booked. See you Saturday.")).status).toBe(201);
  expect((await senderPost(k, "Thank you!")).status).toBe(201);

  const t = (await (await senderGet(k)).json()) as any;
  expect(t.messages.map((m: any) => [m.author, m.text])).toEqual([
    ["sender", "Saturday, 7 pm, name Kim, 010-0000-0000"], ["owner", "Booked. See you Saturday."], ["sender", "Thank you!"],
  ]);
  expect(t.canSend).toBe(false);
});

test("no thread without a reply, without stored reply text, after 7 days, or once the owner closes it", async () => {
  const { body } = await startKnock(h, "held only", "198.51.100.200");
  expect(((await (await senderGet({ id: body.knockId, token: body.knockToken })).json()) as any).open).toBe(false);
  expect((await senderPost({ id: body.knockId, token: body.knockToken }, "hi")).status).toBe(409);

  const noText = await repliedKnock({ replyText: null });
  expect((await senderPost(noText, "hi")).status).toBe(409);

  const old = await repliedKnock({ repliedAt: new Date(Date.now() - 8 * 86400_000) });
  expect((await senderPost(old, "hi")).status).toBe(409);

  const k = await repliedKnock();
  expect((await h.request(`/inbox/knocks/${k.id}/thread/close`, ownerJson({}, session))).status).toBe(200);
  expect((await senderPost(k, "hi")).status).toBe(409);
  expect((await ownerPost(k.id, "late")).status).toBe(409);
});

test("auth, validation and the cap of 10 sender messages", async () => {
  const k = await repliedKnock();
  expect((await h.request(`/knocks/${k.id}/thread`)).status).toBe(401);
  expect((await senderPost({ id: k.id, token: "wrong" }, "x")).status).toBe(401);
  expect((await senderPost(k, "")).status).toBe(400);
  expect((await senderPost(k, "a\u0000b")).status).toBe(400);
  expect((await senderPost(k, "x".repeat(2001))).status).toBe(400);
  expect((await senderPost(k, 42)).status).toBe(400);
  for (let i = 0; i < 10; i++) {
    expect((await senderPost(k, `message ${i}`)).status).toBe(201);
    expect((await ownerPost(k.id, `answer ${i}`)).status).toBe(201);
  }
  const capped = await senderPost(k, "one more");
  expect(capped.status).toBe(409);
  expect(((await capped.json()) as any).error).toBe("thread_full");
});

test("the owner sees threads in the inbox, and cannot post to another owner's knock", async () => {
  const k = await repliedKnock();
  await senderPost(k, "inbox thread message");
  const inbox = (await (await h.request("/inbox", { headers: { ...session, accept: "application/json" } })).json()) as any;
  const card = inbox.knocks.find((x: any) => x.knockId === k.id);
  expect(card.thread.open).toBe(true);
  expect(card.thread.messages.map((m: any) => m.text)).toEqual(["inbox thread message"]);

  const strangerSession = await signIn(h, h.stranger);
  const r = await h.request(`/inbox/knocks/${k.id}/thread`, ownerJson({ text: "not mine" }, strangerSession));
  expect(r.status).toBe(404);
});

test("thread text never reaches the receipt, the stats or the HSP log", async () => {
  const k = await repliedKnock();
  await senderPost(k, "PRIVATE-THREAD-TEXT");
  await ownerPost(k.id, "PRIVATE-OWNER-TEXT");
  const receipt = await (await h.request(`/api/receipts/${k.id}`, { headers: bearer(k.token) })).text();
  const stats = await (await h.request("/api/stats")).text();
  const log = JSON.stringify(await h.db.select().from(hspEvents));
  for (const s of [receipt, stats, log]) {
    expect(s).not.toContain("PRIVATE-THREAD-TEXT");
    expect(s).not.toContain("PRIVATE-OWNER-TEXT");
  }
  expect((await h.db.select().from(threadMessages).where(eq(threadMessages.knockId, k.id))).length).toBe(2);
});

test("concurrent follow-ups cannot bypass turn-taking: exactly one is stored", async () => {
  const k = await repliedKnock();
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => senderPost(k, `race ${i}`)));
  expect(results.filter((r) => r.status === 201).length).toBe(1);
  expect(results.filter((r) => r.status === 409).length).toBe(7);
  expect((await h.db.select().from(threadMessages).where(eq(threadMessages.knockId, k.id))).length).toBe(1);
});
