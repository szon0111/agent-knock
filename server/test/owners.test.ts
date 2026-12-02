import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import type { PrivateKeyAccount } from "viem/accounts";
import { harness, ownerJson, signIn, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);
const DELEGATE = "0xf8Bb8DB8651D00f6Fc5B3510106FC666a58124CB"; // fixed vector for master 0x11..11 and the anvil owner
const ZERO = "0x0000000000000000000000000000000000000000";
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 600);

async function termsSig(h: Harness, acct: PrivateKeyAccount, m: { amountUsd: bigint; replyWindow: bigint; active: boolean }, nonce?: bigint, dl = deadline()) {
  const n = nonce ?? (await h.runtime.terms!.nonces(h.owner.address));
  const signature = await acct.signTypedData({
    domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "SetTerms",
    message: { owner: h.owner.address, ...m, nonce: n, deadline: dl },
  });
  return { amountUsd: m.amountUsd.toString(), replyWindow: m.replyWindow.toString(), active: m.active, deadline: dl.toString(), signature };
}

async function delegateSig(h: Harness, on: boolean) {
  const nonce = await h.runtime.payment!.nonces(h.owner.address);
  const dl = deadline();
  const signature = await h.owner.signTypedData({
    domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "SetDelegate",
    message: { owner: h.owner.address, delegate: on ? DELEGATE : ZERO, nonce, deadline: dl },
  });
  return { on, deadline: dl.toString(), signature };
}

describe("owner endpoints (spec 4.2)", () => {
  let h: Harness;
  let s: Record<string, string>;
  const relayerTxs = () => h.pub.getTransactionCount({ address: h.relayer.address });
  beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); s = await signIn(h); });
  afterAll(async () => { await h?.stop(); });

  test("POST /owners/terms relays setTermsBySig; the terms change on-chain", async () => {
    const r = await h.request("/owners/terms", ownerJson(await termsSig(h, h.owner, { amountUsd: 250n, replyWindow: 600n, active: true }), s));
    expect(r.status).toBe(200);
    expect((await r.json()).txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await h.runtime.terms!.termsOf(h.owner.address)).toEqual({ amountUsd: 250n, replyWindow: 600n, active: true });
  });

  test("a stranger's signature, a stale nonce or a passed deadline sends nothing", async () => {
    const before = await relayerTxs();
    const bad = await h.request("/owners/terms", ownerJson(await termsSig(h, h.stranger, { amountUsd: 1n, replyWindow: 60n, active: true }), s));
    expect(bad.status).toBe(401);
    const stale = await h.request("/owners/terms", ownerJson(await termsSig(h, h.owner, { amountUsd: 1n, replyWindow: 60n, active: true }, 0n), s));
    expect(stale.status).toBe(401);
    const past = await h.request("/owners/terms", ownerJson(await termsSig(h, h.owner, { amountUsd: 1n, replyWindow: 60n, active: true }, undefined, 1n), s));
    expect(past.status).toBe(400);
    expect(await relayerTxs()).toBe(before);
  });

  test("out-of-range inputs are refused before any signature check", async () => {
    for (const m of [{ amountUsd: 0n, replyWindow: 600n, active: true }, { amountUsd: 1n, replyWindow: 59n, active: true }, { amountUsd: 1n, replyWindow: 2_592_001n, active: true }]) {
      expect((await h.request("/owners/terms", ownerJson(await termsSig(h, h.owner, m), s))).status).toBe(400);
    }
  });

  test("without a session: 401", async () => {
    expect((await h.request("/owners/terms", ownerJson({}, {}))).status).toBe(401);
    expect((await h.request("/inbox")).status).toBe(401);
  });

  test("POST /owners/delegate turns the derived delegate on and off", async () => {
    const on = await h.request("/owners/delegate", ownerJson(await delegateSig(h, true), s));
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ delegate: DELEGATE });
    expect(await h.runtime.payment!.delegateOf(h.owner.address)).toBe(DELEGATE);
    const box = await (await h.request("/inbox", { headers: s })).json();
    expect(box).toMatchObject({ delegateAddress: DELEGATE, delegateOn: true });
    const off = await h.request("/owners/delegate", ownerJson(await delegateSig(h, false), s));
    expect(off.status).toBe(200);
    expect(await h.runtime.payment!.delegateOf(h.owner.address)).toBe(ZERO);
  });

  test("RELAY_PER_OWNER_PER_DAY caps terms and delegate relays", async () => {
    const h2 = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const s2 = await signIn(h2);
      expect((await h2.request("/owners/delegate", ownerJson(await delegateSig(h2, true), s2))).status).toBe(200);
      const r = await h2.request("/owners/delegate", ownerJson(await delegateSig(h2, false), s2));
      expect(r.status).toBe(429);
      expect(await r.json()).toMatchObject({ error: "relay_limit" });
    } finally {
      await h2.stop();
    }
  });

  test("PUT /inbox/note stores the note; 500 code points at most; no NUL", async () => {
    expect((await h.request("/inbox/note", ownerJson({ note: "Book calls only on Tuesdays." }, s, "PUT"))).status).toBe(200);
    expect((await (await h.request("/inbox", { headers: s })).json()).note).toBe("Book calls only on Tuesdays.");
    expect((await h.request("/inbox/note", ownerJson({ note: "x".repeat(501) }, s, "PUT"))).status).toBe(400);
    expect((await h.request("/inbox/note", ownerJson({ note: "a\u0000b" }, s, "PUT"))).status).toBe(400);
  });

  test("GET /inbox shows only delivered knocks, newest first, in the web's shape", async () => {
    const k = await submittedKnock(h, "inbox test");
    let box = await (await h.request("/inbox", { headers: s })).json();
    expect(box.knocks.map((x: { knockId: string }) => x.knockId)).not.toContain(k.knockId);
    await h.runtime.jobs.pollOnce();
    box = await (await h.request("/inbox", { headers: s })).json();
    expect(Object.keys(box).sort()).toEqual(["delegateAddress", "delegateOn", "knocks", "note", "owner"]);
    expect(Object.keys(box.knocks[0]).sort()).toEqual([
      "amount", "createdAt", "draft", "floorAmount", "knockId", "message", "payer", "repliedBy", "replyBy", "replyText", "state", "suggestion", "summary", "thread",
    ]);
    expect(box.knocks[0].thread).toBeNull(); // a held knock has no thread
    expect(box.knocks[0]).toMatchObject({ knockId: k.knockId, state: "held", message: "inbox test", payer: h.payer.address });
    expect(box.knocks[0].amount).toMatch(/^\d+$/);
    expect(box.knocks[0].replyBy).toMatch(/^\d+$/);
  });

  test("Review Focus 5: an owner with nothing gets an empty inbox, not a 500", async () => {
    const s3 = await signIn(h, h.stranger);
    const r = await h.request("/inbox", { headers: s3 });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ owner: h.stranger.address, note: "", knocks: [] });
  });
});
