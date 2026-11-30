import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, http } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi, knockIdOf, messageHash } from "@agent-knock/shared";
import { eq } from "drizzle-orm";
import { knocks } from "../src/db/schema";
import { KnockService } from "../src/knocks/service";
import { bearer, harness, json, knockRow, signQuote, startKnock, type Harness } from "./harness";

setDefaultTimeout(60_000);

describe("with one harness", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(async () => { await h?.stop(); });

  test("GET /i/:owner/terms reads the terms chain", async () => {
    const r = await h.request(`/i/${h.owner.address}/terms`);
    expect(await r.json()).toMatchObject({
      owner: h.owner.address, amountUsd: "100", replyWindow: "300", active: true,
      paymentChainId: 31337, paymentContract: h.fx.bond, token: h.fx.token, decimals: 6, hspMode: "standin",
    });
  });

  test("starting a knock: one order, one quote, and every value the sender needs to check", async () => {
    const before = h.standin.calls.filter((c) => c.tool === "create_order").length;
    const message = "  Hello 👋 owner  ";
    const { res, body } = await startKnock(h, message);
    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      state: "quoted", owner: h.owner.address, payer: h.payer.address, token: h.fx.token,
      amount: "1000000", replyWindow: "300", messageHash: messageHash(message), contract: h.fx.bond,
      chainId: 31337, tokenTotalRaw: "1000000", hspMode: "standin",
    });
    expect(body.knockToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(knockIdOf({ ...body, amount: BigInt(body.amount), replyWindow: BigInt(body.replyWindow) })).toBe(body.knockId);
    const pub = createPublicClient({ chain: foundry, transport: http(h.anvil.rpcUrl) });
    const dep = await pub.readContract({ address: h.fx.bond, abi: knockBondAbi, functionName: "depositAddress", args: [body.knockId] });
    expect(body.depositAddress).toBe(dep);
    expect(body.eip712.message.to).toBe(dep);
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(before + 1);
    const row = await knockRow(h, body.knockId);
    expect(row.message).toBe(message);
    expect(row.knockTokenHash).not.toBe(body.knockToken);
    expect(row.cartExpiry.getTime() - row.createdAt.getTime()).toBeGreaterThan(29 * 60_000);
  });

  test("a lowercase owner is normalised; a malformed one is 400", async () => {
    const ok = await h.request(`/i/${h.owner.address.toLowerCase()}/terms`);
    expect((await ok.json()).owner).toBe(h.owner.address);
    const bad = await h.request(`/i/0x1234/knocks`, json({ message: "hi", payer: h.payer.address }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_owner" });
    const badPayer = await h.request(`/i/${h.owner.address}/knocks`, json({ message: "hi", payer: "nope" }));
    expect(await badPayer.json()).toMatchObject({ error: "invalid_payer" });
  });

  test("2,000 emoji are accepted; 2,001 code points are refused; empty is refused", async () => {
    expect((await startKnock(h, "👋".repeat(2000), "203.0.113.10")).res.status).toBe(201);
    const long = await startKnock(h, "a".repeat(2001), "203.0.113.10");
    expect(long.res.status).toBe(400);
    expect(long.body.error).toBe("message_too_long");
    expect((await startKnock(h, "", "203.0.113.10")).body.error).toBe("invalid_message");
  });

  test("GET /knocks/:id without a token shows state only; with it, more; a wrong token is 401", async () => {
    const { body } = await startKnock(h, "status please", "203.0.113.11");
    const pub = await (await h.request(`/knocks/${body.knockId}`)).json();
    expect(pub).toMatchObject({ knockId: body.knockId, state: "quoted", hspMode: "standin" });
    expect(pub).not.toHaveProperty("statusReason");
    expect(pub).not.toHaveProperty("tokenTotalRaw");
    expect(pub).not.toHaveProperty("replyText");
    const priv = await (await h.request(`/knocks/${body.knockId}`, { headers: bearer(body.knockToken) })).json();
    expect(priv).toMatchObject({ tokenTotalRaw: "1000000", replyText: null });
    expect((await h.request(`/knocks/${body.knockId}`, { headers: bearer("wrong") })).status).toBe(401);
    expect((await h.request(`/knocks/0x${"00".repeat(32)}`)).status).toBe(404);
  });

  test("listDelivered shows nothing before payment-safe and open", async () => {
    const { body } = await startKnock(h, "secret until paid", "203.0.113.12");
    const svc = new KnockService(h.runtime);
    const delivered = await svc.listDelivered(h.owner.address);
    expect(delivered.map((k) => k.id)).not.toContain(body.knockId);
  });

  test("create_order fails: the knock is failed and no second order is made", async () => {
    const before = h.standin.calls.filter((c) => c.tool === "create_order").length;
    h.standin.failNext("create_order", 50300, "busy");
    const { res, body } = await startKnock(h, "unlucky", "203.0.113.13");
    expect(res.status).toBe(502);
    expect(body.error).toBe("hsp_error");
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(before + 1);
    const failed = (await h.db.query.knocks.findMany()).filter((k) => k.message === "unlucky");
    expect(failed.map((k) => k.state)).toEqual(["failed"]);
  });
});

test("inactive terms are refused with 409", async () => {
  const h = await harness({ terms: { amountUsd: 100n, replyWindow: 300n, active: false } });
  try {
    expect((await startKnock(h)).body).toMatchObject({ error: "terms_inactive" });
  } finally {
    await h.stop();
  }
});

test("a quote below the deposit floor cancels the knock", async () => {
  const h = await harness({ standin: { feeRaw: -1n } });
  try {
    const { res, body } = await startKnock(h);
    expect(res.status).toBe(422);
    expect(body.error).toBe("quote_below_floor");
    expect((await h.db.query.knocks.findMany()).map((k) => k.state)).toEqual(["failed"]);
  } finally {
    await h.stop();
  }
});

test("rate limits per IP and per inbox", async () => {
  const h = await harness({ env: { RATE_IP_PER_HOUR: "2", RATE_INBOX_PER_HOUR: "3" } });
  try {
    expect((await startKnock(h, "1", "192.0.2.1")).res.status).toBe(201);
    expect((await startKnock(h, "2", "192.0.2.1")).res.status).toBe(201);
    const third = await startKnock(h, "3", "192.0.2.1");
    expect(third.res.status).toBe(429);
    expect((await startKnock(h, "4", "192.0.2.2")).res.status).toBe(201);
  } finally {
    await h.stop();
  }
});

test("unpaid knocks do not count toward the inbox limit; submitted and later ones do", async () => {
  const h = await harness({ env: { RATE_IP_PER_HOUR: "1", RATE_INBOX_PER_HOUR: "6" } });
  try {
    const ids: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const k = await startKnock(h, `unpaid ${i}`, `192.0.2.${10 + i}`);
      expect(k.res.status).toBe(201);
      ids.push(k.body.knockId);
    }
    // 6 unpaid knocks (quoted) for one inbox: a 7th sender is still accepted.
    const seventh = await startKnock(h, "seventh", "192.0.2.17");
    expect(seventh.res.status).toBe(201);
    // Now 6 of them paid (submitted or later): the next knock is refused.
    const paidStates = ["submitted", "held", "replied", "junked", "expired", "refunded_short"] as const;
    for (const [i, id] of ids.entries()) {
      await h.db.update(knocks).set({ state: paidStates[i]! }).where(eq(knocks.id, id));
    }
    const eighth = await startKnock(h, "eighth", "192.0.2.18");
    expect(eighth.res.status).toBe(429);
  } finally {
    await h.stop();
  }
});

test("a reply window under 60 seconds is refused with 409 terms_invalid, before any HSP call (A7)", async () => {
  const h = await harness({ terms: { amountUsd: 100n, replyWindow: 59n, active: true } });
  try {
    const { res, body } = await startKnock(h);
    expect(res.status).toBe(409);
    expect(body).toMatchObject({ error: "terms_invalid" });
    expect(h.standin.calls.filter((c) => c.tool === "create_order")).toHaveLength(0);
    expect(await h.db.query.knocks.findMany()).toHaveLength(0);
  } finally {
    await h.stop();
  }
});

test("submit is refused with 429 when the inbox's paid knocks already fill the hour's cap", async () => {
  const h = await harness({ env: { RATE_IP_PER_HOUR: "100", RATE_INBOX_PER_HOUR: "2" } });
  try {
    const finalized = [];
    for (let i = 1; i <= 2; i++) {
      const { body } = await startKnock(h, `waiting ${i}`, `192.0.2.${30 + i}`);
      const fin = await h.request(`/knocks/${body.knockId}/finalize`, json({ signature: await signQuote(h, body) }, bearer(body.knockToken)));
      expect(fin.status).toBe(200);
      finalized.push(body);
    }
    for (let i = 3; i <= 4; i++) {
      const { body } = await startKnock(h, `paid ${i}`, `192.0.2.${30 + i}`);
      await h.db.update(knocks).set({ state: "submitted" }).where(eq(knocks.id, body.knockId));
    }
    const before = h.standin.calls.filter((c) => c.tool === "submit_payment").length;
    for (const k of finalized) {
      const r = await h.request(`/knocks/${k.knockId}/submit`, json({}, bearer(k.knockToken)));
      expect(r.status).toBe(429);
      expect(await r.json()).toMatchObject({ error: "inbox_rate_limited" });
      expect((await knockRow(h, k.knockId)).state).toBe("finalized");
    }
    expect(h.standin.calls.filter((c) => c.tool === "submit_payment").length).toBe(before);
  } finally {
    await h.stop();
  }
});
