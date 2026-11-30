import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createTestClient, erc20Abi, http, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { knockBondAbi, knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { bearer, harness, knockRow, ownerJson, signIn, submittedKnock, type Harness } from "./harness";
import { deriveDelegateKey } from "../src/owners/delegate";

setDefaultTimeout(90_000);
const MASTER = `0x${"11".repeat(32)}` as const;

describe("owner reply and junk (spec 4.2)", () => {
  let h: Harness;
  let s: Record<string, string>;
  let n = 0;
  const relayerTxs = () => h.pub.getTransactionCount({ address: h.relayer.address });
  const held = async () => {
    const k = await submittedKnock(h, `reply test ${++n}`);
    await h.runtime.jobs.pollOnce();
    return k;
  };
  const domain = () => knockBondDomain(h.anvil.chainId, h.fx.bond);
  const replySig = (id: Hex, text: string, acct = h.owner) =>
    acct.signTypedData({ domain: domain(), types: knockBondTypes, primaryType: "Reply", message: { knockId: id, replyHash: keccak256(toBytes(text)) } });
  const junkSig = (id: Hex, acct = h.owner) =>
    acct.signTypedData({ domain: domain(), types: knockBondTypes, primaryType: "Junk", message: { knockId: id } });

  beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); s = await signIn(h); });
  afterAll(async () => { await h?.stop(); });

  test("reply: relayed, stored from the Replied event, visible to the sender", async () => {
    const k = await held();
    const text = "Thanks — Tuesday at 10 works. 🙂";
    const r = await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text, signature: await replySig(k.knockId, text) }, s));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ state: "replied" });
    const row = await knockRow(h, k.knockId);
    expect(row).toMatchObject({ state: "replied", replyText: text, repliedBy: h.owner.address, replyHash: keccak256(toBytes(text)) });
    const seen = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(seen).toMatchObject({ state: "replied", replyText: text });
  });

  test("Review Focus 4: a double-clicked reply relays once; the text stays the first", async () => {
    const k = await held();
    const body = { text: "first", signature: await replySig(k.knockId, "first") };
    const [a, b] = await Promise.all([
      h.request(`/knocks/${k.knockId}/reply`, ownerJson(body, s)),
      h.request(`/knocks/${k.knockId}/reply`, ownerJson(body, s)),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await knockRow(h, k.knockId)).replyText).toBe("first");
  });

  test("a signature over other text is refused; nothing is sent", async () => {
    const k = await held();
    const before = await relayerTxs();
    const r = await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text: "shown text", signature: await replySig(k.knockId, "signed text") }, s));
    expect(r.status).toBe(401);
    expect(await relayerTxs()).toBe(before);
  });

  test("Review Focus 2: NUL in a reply is a 400", async () => {
    const k = await held();
    const text = "a\u0000b";
    const r = await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text, signature: await replySig(k.knockId, text) }, s));
    expect(r.status).toBe(400);
  });

  test("owner A cannot reply to or junk owner B's knock", async () => {
    const k = await held();
    const sb = await signIn(h, h.stranger);
    const before = await relayerTxs();
    expect((await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text: "x", signature: await replySig(k.knockId, "x", h.stranger) }, sb))).status).toBe(404);
    expect((await h.request(`/knocks/${k.knockId}/junk`, ownerJson({ signature: await junkSig(k.knockId, h.stranger) }, sb))).status).toBe(404);
    expect(await relayerTxs()).toBe(before);
  });

  test("junk: the owner's signature forfeits the deposit to the owner", async () => {
    const k = await held();
    const bal = () => h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.owner.address] });
    const before = await bal();
    const r = await h.request(`/knocks/${k.knockId}/junk`, ownerJson({ signature: await junkSig(k.knockId) }, s));
    expect(r.status).toBe(200);
    expect((await knockRow(h, k.knockId)).state).toBe("junked");
    expect((await bal()) - before).toBe(1_000_000n);
  });

  test("the server refuses a delegate's junk signature before relaying", async () => {
    const k = await held();
    const delegate = privateKeyToAccount(deriveDelegateKey(MASTER, h.owner.address));
    const before = await relayerTxs();
    const r = await h.request(`/knocks/${k.knockId}/junk`, ownerJson({ signature: await junkSig(k.knockId, delegate) }, s));
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: "delegate_cannot_junk" });
    expect(await relayerTxs()).toBe(before);
  });

  test("after replyBy: 409 window_closed, nothing sent", async () => {
    const k = await held();
    const row = await knockRow(h, k.knockId);
    const test = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
    const now = (await h.pub.getBlock()).timestamp;
    await test.increaseTime({ seconds: Number(BigInt(row.replyBy!) - now + 5n) });
    await test.mine({ blocks: 1 });
    const before = await relayerTxs();
    const r = await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text: "late", signature: await replySig(k.knockId, "late") }, s));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: "window_closed" });
    expect(await relayerTxs()).toBe(before);
  });

  test("a reply made directly on-chain gets its text from the candidate when one matches", async () => {
    const k = await held();
    const text = "replied outside the server";
    const { addCandidate } = await import("../src/knocks/replies");
    await addCandidate(h.db, k.knockId, { text, hash: keccak256(toBytes(text)), source: "owner" });
    const sig = await replySig(k.knockId, text);
    await h.runtime.payment!.send("replyBySig", [k.knockId, keccak256(toBytes(text)), sig]);
    await h.runtime.jobs.sweepOnce();
    expect(await knockRow(h, k.knockId)).toMatchObject({ state: "replied", replyText: text });
    void knockBondAbi;
  });
});
