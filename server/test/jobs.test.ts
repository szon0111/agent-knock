import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createTestClient, createWalletClient, erc20Abi, http, keccak256, toBytes, type Hex } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi, knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { eq } from "drizzle-orm";
import { knocks } from "../src/db/schema";
import { KnockService } from "../src/knocks/service";
import { bearer, harness, knockRow, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

const HIGH_LIMITS = { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" };
let n = 0;
const msg = () => `job knock ${++n}`;
const relayerTxs = (h: Harness) => h.pub.getTransactionCount({ address: h.relayer.address });
const payerBalance = (h: Harness) =>
  h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
const paramsOf = async (h: Harness, id: string) => {
  const r = await knockRow(h, id);
  return [r.owner, r.payer, r.token, BigInt(r.amount), BigInt(r.replyWindow), r.messageHash, r.nonce] as const;
};

describe("poller", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness({ env: HIGH_LIMITS }); });
  afterAll(async () => { await h?.stop(); });

  test("payment-safe: opens the deposit, stores replyBy and the received amount, delivers", async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.jobs.pollOnce();
    const row = await knockRow(h, k.knockId);
    expect(row).toMatchObject({ state: "held", amount: "1000000", attributionVerified: true, hspStatus: "payment-safe" });
    const now = (await h.pub.getBlock()).timestamp;
    expect(BigInt(row.replyBy!)).toBeGreaterThan(now);
    expect(BigInt(row.replyBy!)).toBeLessThanOrEqual(now + 300n);
    const delivered = await new KnockService(h.runtime).listDelivered(h.owner.address);
    expect(delivered.map((x) => x.id)).toContain(k.knockId);
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s.state).toBe("held");
  });

  test("payment-timeout keeps polling the same payment; no new order", async () => {
    let flow = "";
    const k = await submittedKnock(h, msg(), (f) => { flow = f; h.standin.setStatus(f, "payment-timeout"); });
    const orders = h.standin.calls.filter((c) => c.tool === "create_order").length;
    await h.runtime.jobs.pollOnce();
    expect(await knockRow(h, k.knockId)).toMatchObject({ state: "submitted", hspStatus: "payment-timeout" });
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(orders);
    h.standin.setStatus(flow, "payment-safe");
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held");
  });

  test("payment-failed: the knock fails and the sender sees status_reason", async () => {
    const k = await submittedKnock(h, msg(), (f) => h.standin.setStatus(f, "payment-failed", "insufficient balance"));
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("failed");
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s.statusReason).toBe("insufficient balance");
  });

  test("a short deposit is refunded with refundShort", async () => {
    const before = await payerBalance(h);
    const k = await submittedKnock(h, msg(), (f) => h.standin.deliverAmount(f, 400_000n));
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("refunded_short");
    expect((await payerBalance(h)) - before).toBe(400_000n);
  });

  test("payment-safe with a zero balance sends no transaction", async () => {
    const k = await submittedKnock(h, msg(), (f) => h.standin.deliverAmount(f, 0n));
    const before = await relayerTxs(h);
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("submitted");
    expect(await relayerTxs(h)).toBe(before);
  });

  test("already Held on-chain (a crash after open): no second open", async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.payment!.send("open", await paramsOf(h, k.knockId));
    const before = await relayerTxs(h);
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held");
    expect(await relayerTxs(h)).toBe(before);
  });

  test("a crash after refundShort: balance 0 and a deployed vault mean refunded_short (A4.1)", async () => {
    const k = await submittedKnock(h, msg(), (f) => h.standin.deliverAmount(f, 400_000n));
    await h.runtime.payment!.send("refundShort", await paramsOf(h, k.knockId)); // the tx landed, the row did not change
    expect((await knockRow(h, k.knockId)).state).toBe("submitted");
    const before = await relayerTxs(h);
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("refunded_short");
    expect(await relayerTxs(h)).toBe(before);
  });

  test("settled on-chain while the row says submitted: held with the chain's values, then the sweeper syncs (A4.2)", async () => {
    let delivered = 0;
    h.runtime.jobs.setHooks({ onDelivered: async () => { delivered++; } });
    try {
      const k = await submittedKnock(h, msg());
      await h.runtime.payment!.send("open", await paramsOf(h, k.knockId));
      const owner = createWalletClient({ account: h.owner, chain: foundry, transport: http(h.anvil.rpcUrl) });
      const hash = await owner.writeContract({
        address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [k.knockId, keccak256(toBytes("early"))],
      });
      await h.pub.waitForTransactionReceipt({ hash });
      await h.runtime.jobs.pollOnce();
      const row = await knockRow(h, k.knockId);
      expect(row.state).toBe("held");
      expect(row.amount).toBe("1000000");
      expect(BigInt(row.replyBy!)).toBeGreaterThan(0n);
      expect(delivered).toBe(0);
      await h.runtime.jobs.sweepOnce();
      expect(await knockRow(h, k.knockId)).toMatchObject({ state: "replied", repliedBy: h.owner.address });
    } finally {
      h.runtime.jobs.setHooks({});
    }
  });

  test("never reached HSP: after cart expiry with no payment and no balance, failed (A4.3)", async () => {
    const { body } = await (await import("./harness")).startKnock(h, msg(), "198.51.100.200");
    await h.db.update(knocks).set({ state: "submitted", cartExpiry: new Date(Date.now() - 1000) }).where(eq(knocks.id, body.knockId));
    await h.runtime.jobs.pollOnce();
    expect(await knockRow(h, body.knockId)).toMatchObject({ state: "failed", statusReason: "never_submitted" });
  });

  test("two ticks at once open a knock once", async () => {
    const k = await submittedKnock(h, msg());
    const before = await relayerTxs(h);
    await Promise.all([h.runtime.jobs.pollOnce(), h.runtime.jobs.pollOnce()]);
    expect((await knockRow(h, k.knockId)).state).toBe("held");
    expect(await relayerTxs(h)).toBe(before + 1);
  });
});

describe("sweeper", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness({ env: HIGH_LIMITS }); });
  afterAll(async () => { await h?.stop(); });

  const held = async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.jobs.pollOnce();
    return k;
  };
  const ownerWallet = () => createWalletClient({ account: h.owner, chain: foundry, transport: http(h.anvil.rpcUrl) });

  test("an owner's reply on-chain is synced as replied, with who replied", async () => {
    const k = await held();
    const hash = await ownerWallet().writeContract({
      address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [k.knockId, keccak256(toBytes("thanks"))],
    });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();
    expect(await knockRow(h, k.knockId)).toMatchObject({ state: "replied", repliedBy: h.owner.address, replyHash: keccak256(toBytes("thanks")) });
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s).toMatchObject({ state: "replied", repliedBy: h.owner.address, replyText: null });
  });

  test("a junk on-chain is synced as junked", async () => {
    const k = await held();
    const sig = await h.owner.signTypedData({
      domain: knockBondDomain(31337, h.fx.bond), types: knockBondTypes, primaryType: "Junk", message: { knockId: k.knockId as Hex },
    });
    const hash = await ownerWallet().writeContract({ address: h.fx.bond, abi: knockBondAbi, functionName: "junkBySig", args: [k.knockId, sig] });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("junked");
  });

  test("a Refunded knock with no Replied or Expired log in range stays held, never expired by guess", async () => {
    const k = await held();
    const hash = await ownerWallet().writeContract({
      address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [k.knockId, keccak256(toBytes("real reply"))],
    });
    const replyBlock = (await h.pub.waitForTransactionReceipt({ hash })).blockNumber;
    const t = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
    await t.mine({ blocks: 2 });
    const p = h.runtime.payment! as unknown as { fromBlock: bigint };
    const saved = p.fromBlock;
    p.fromBlock = replyBlock + 1n; // e.g. PAYMENT_FROM_BLOCK set for another deployment
    try {
      await h.runtime.jobs.sweepOnce();
      expect((await knockRow(h, k.knockId)).state).toBe("held");
    } finally {
      p.fromBlock = saved;
    }
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("replied");
  });

  test("a knock expired on-chain by someone else is synced as expired from its Expired log", async () => {
    const k = await held();
    const t = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
    await t.increaseTime({ seconds: 301 });
    await t.mine({ blocks: 1 });
    const stranger = createWalletClient({ account: h.stranger, chain: foundry, transport: http(h.anvil.rpcUrl) });
    const hash = await stranger.writeContract({ address: h.fx.bond, abi: knockBondAbi, functionName: "expire", args: [k.knockId] });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("expired");
  });

  test("past replyBy by block time: expire refunds the payer", async () => {
    const k = await held();
    const before = await payerBalance(h);
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held"); // not yet past replyBy
    const t = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
    await t.increaseTime({ seconds: 301 });
    await t.mine({ blocks: 1 });
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("expired");
    expect((await payerBalance(h)) - before).toBe(1_000_000n);
  });
});
