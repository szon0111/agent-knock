import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createWalletClient, erc20Abi, http, keccak256, toBytes, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { ANVIL_KEYS, MINT_ABI } from "@agent-knock/shared/testing";
import { knocks } from "../src/db/schema";
import type { AgentModel } from "../src/agent/model";
import { harness, knockRow, startKnock, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(120_000);

describe("jobs: agent retry, abandoned knocks, reconciliation", () => {
  let h: Harness;
  let calls = 0;
  let fail = true;
  const model: AgentModel = { decide: async () => { calls++; if (fail) throw new Error("model down"); return { summary: "s", suggestion: "ask owner", draft: "" }; } };
  const mint = async (to: Address, v: bigint) => {
    const w = createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS.deployer), chain: foundry, transport: http(h.anvil.rpcUrl) });
    await h.pub.waitForTransactionReceipt({ hash: await w.writeContract({ address: h.fx.token, abi: MINT_ABI, functionName: "mint", args: [to, v] }) });
  };
  const payerBal = () => h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });

  beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" }, agentModel: model }); });
  afterAll(async () => { await h?.stop(); });

  test("an agent that failed is retried by the sweeper; a stored fallback is not re-run", async () => {
    // A failure stores the fallback, so for a real retry case the summary must still be null: clear it.
    const k = await submittedKnock(h, "retry me");
    await h.runtime.jobs.pollOnce();
    await h.db.update(knocks).set({ agentSummary: null, deliveredAt: new Date(Date.now() - 3 * 60_000) }).where(eq(knocks.id, k.knockId));
    fail = false;
    const before = calls;
    await h.runtime.jobs.sweepOnce();
    expect(calls).toBe(before + 1);
    expect((await knockRow(h, k.knockId)).agentSummary).toBe("s");
    await h.runtime.jobs.sweepOnce();
    expect(calls).toBe(before + 1);
  });

  test("created, quoted and finalized knocks past cart_expiry become failed", async () => {
    const { body } = await startKnock(h, "abandoned");
    await h.db.update(knocks).set({ cartExpiry: new Date(Date.now() - 1000) }).where(eq(knocks.id, body.knockId));
    await h.runtime.jobs.sweepOnce();
    expect(await knockRow(h, body.knockId)).toMatchObject({ state: "failed", statusReason: "cart_expired" });
  });

  // B1 (spec 3.11): reconcile never delivers a knock that HSP did not report as paid.
  test("a knock paid through the stand-in and then set to failed is revived to held", async () => {
    const k = await submittedKnock(h, "paid then failed");
    await h.db.update(knocks).set({ state: "failed", statusReason: "test" }).where(eq(knocks.id, k.knockId));
    await h.runtime.jobs.reconcileOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held");
  });

  test("a never-submitted failed knock with tokens sent straight to its deposit address stays failed; nothing is sent", async () => {
    const { body } = await startKnock(h, "direct deposit, never paid through HSP");
    await h.db.update(knocks).set({ state: "failed", statusReason: "never_submitted" }).where(eq(knocks.id, body.knockId));
    await mint(body.depositAddress, 1_000_000n);
    const before = await h.pub.getTransactionCount({ address: h.relayer.address });
    await h.runtime.jobs.reconcileOnce();
    expect((await knockRow(h, body.knockId)).state).toBe("failed");
    expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before);
  });

  test("a failed knock with a short late deposit is refunded to the payer", async () => {
    const { body } = await startKnock(h, "late short deposit");
    await h.db.update(knocks).set({ state: "failed" }).where(eq(knocks.id, body.knockId));
    const before = await payerBal();
    await mint(body.depositAddress, 400n);
    await h.runtime.jobs.reconcileOnce();
    expect((await payerBal()) - before).toBe(400n);
  });

  test("late money at an opened knock's deposit address is rescued to the payer", async () => {
    const k = await submittedKnock(h, "late top-up");
    await h.runtime.jobs.pollOnce();
    const row = await knockRow(h, k.knockId);
    const before = await payerBal();
    await mint(row.depositAddress as Address, 33n);
    await h.runtime.jobs.reconcileOnce();
    expect((await payerBal()) - before).toBe(33n);
    void keccak256; void toBytes;
  });

  // B7: the sweeper prunes old sign-in nonces and long-expired sessions.
  test("the sweeper deletes nonces older than an hour and sessions expired over a day ago", async () => {
    const { authNonces, sessions } = await import("../src/db/schema");
    const hour = 3_600_000;
    await h.db.insert(authNonces).values([
      { nonce: "old-nonce", createdAt: new Date(Date.now() - 2 * hour) },
      { nonce: "new-nonce", createdAt: new Date(Date.now() - 10 * 60_000) },
    ]);
    await h.db.insert(sessions).values([
      { id: "long-expired", owner: h.owner.address, expiresAt: new Date(Date.now() - 25 * hour) },
      { id: "just-expired", owner: h.owner.address, expiresAt: new Date(Date.now() - hour) },
      { id: "live", owner: h.owner.address, expiresAt: new Date(Date.now() + hour) },
    ]);
    await h.runtime.jobs.sweepOnce();
    const nonces = (await h.db.select().from(authNonces)).map((r) => r.nonce);
    expect(nonces).toContain("new-nonce");
    expect(nonces).not.toContain("old-nonce");
    const ids = (await h.db.select().from(sessions)).map((r) => r.id).sort();
    expect(ids).toEqual(["just-expired", "live"]);
  });

  // Final review Important 1: dust sent again and again to a deposit address cannot make the relayer pay forever.
  test("reconcile sends at most RECONCILE_TX_PER_KNOCK transactions for one knock", async () => {
    const { RECONCILE_TX_PER_KNOCK } = await import("../src/jobs");
    const k = await submittedKnock(h, "dust target");
    await h.runtime.jobs.pollOnce();
    const row = await knockRow(h, k.knockId);
    const txs = () => h.pub.getTransactionCount({ address: h.relayer.address });
    for (let i = 0; i < RECONCILE_TX_PER_KNOCK; i++) {
      await mint(row.depositAddress as Address, 1n);
      const before = await txs();
      await h.runtime.jobs.reconcileOnce();
      expect(await txs()).toBe(before + 1);
    }
    await mint(row.depositAddress as Address, 1n);
    const before = await txs();
    await h.runtime.jobs.reconcileOnce();
    expect(await txs()).toBe(before);
  });

});
