import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { KnockChainState } from "../chain";
import { authNonces, knocks, sessions, type Knock } from "../db/schema";
import { transition } from "../db/transition";
import { resolveReply } from "../knocks/replies";
import { HSP_STATUSES } from "../hsp/types";
import type { Runtime } from "../runtime";
import { errText } from "../redact";

/** Reconcile transactions per knock, so dust sent again and again cannot drain the relayer. */
export const RECONCILE_TX_PER_KNOCK = 3;

export interface JobHooks {
  /** Called once after a knock becomes `held`. Plan 3 runs the receiving agent here. */
  onDelivered?: (knockId: string) => Promise<void>;
}

/**
 * Poller (every POLL_MS) and sweeper (every SWEEP_MS). Both work from the
 * database and read on-chain state before every transaction, so a restart or
 * an overlapping tick cannot open or expire a knock twice.
 */
export class Jobs {
  private polling = false;
  private sweeping = false;
  private reconciling = false;
  /** Reconcile transactions sent per knock since this process started. */
  private reconcileTxs = new Map<string, number>();
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(private rt: Runtime, private hooks: JobHooks = {}) {}

  setHooks(h: JobHooks) {
    this.hooks = h;
  }

  start() {
    this.stop();
    this.timers.push(
      setInterval(() => void this.pollOnce(), this.rt.config.pollMs),
      setInterval(() => void this.sweepOnce(), this.rt.config.sweepMs),
      setInterval(() => void this.reconcileOnce(), this.rt.config.reconcileMs),
    );
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private get db() {
    return this.rt.db;
  }

  async pollOnce(): Promise<number> {
    if (this.polling || !this.rt.isReady()) return 0;
    this.polling = true;
    try {
      const rows = await this.db.select().from(knocks).where(eq(knocks.state, "submitted"));
      for (const r of rows) {
        try {
          await this.pollKnock(r);
        } catch (e) {
          console.error(`[poller] ${r.id}: ${errText(e)}`);
        }
      }
      return rows.length;
    } finally {
      this.polling = false;
    }
  }

  private async pollKnock(r: Knock) {
    const q = await this.rt.hsp.queryPayment({ flowId: r.flowId! }, { knockId: r.id });
    await this.db.update(knocks).set({
      hspStatus: q.status,
      attributionVerified: q.attributionVerified,
      paymentTx: q.txSignature ?? r.paymentTx,
      statusReason: q.statusReason ?? r.statusReason,
    }).where(eq(knocks.id, r.id));
    if (q.status === "payment-failed") {
      await transition(this.db, r.id, ["submitted"], "failed", { statusReason: q.statusReason ?? "payment failed" });
      return;
    }
    if (q.status === "payment-safe" || q.status === "payment-finalized") return this.deliver(r);
    // A4.3: HSP knows no payment for this flow (the submit never reached it) and the order has
    // expired. With nothing at the deposit address, nothing can still arrive: fail the knock.
    if (!HSP_STATUSES.includes(q.status) && r.cartExpiry.getTime() < Date.now()) {
      if ((await this.rt.payment!.balanceOf(r.depositAddress as Address)) === 0n) {
        await transition(this.db, r.id, ["submitted"], "failed", { statusReason: "never_submitted" });
      }
    }
  }

  private params(r: Knock) {
    return [r.owner, r.payer, r.token, BigInt(r.amount), BigInt(r.replyWindow), r.messageHash, r.nonce] as const;
  }

  private async deliver(r: Knock): Promise<void> {
    const p = this.rt.payment!;
    const id = r.id as Hex;
    const onChain = await p.readKnock(id);
    if (onChain.state === KnockChainState.Held) return this.markHeld(r.id, onChain.amount, onChain.replyBy);
    if (onChain.state !== KnockChainState.None) {
      // A4.2: opened and already settled on-chain (Refunded or Forfeited) while the row said submitted.
      // Record it as held with the chain's values, without delivering; the sweeper then syncs the outcome.
      await transition(this.db, r.id, ["submitted"], "held", {
        amount: onChain.amount.toString(), replyBy: onChain.replyBy.toString(),
      });
      return;
    }
    const balance = await p.balanceOf(r.depositAddress as Address);
    if (balance === 0n) {
      // A4.1: a vault exists only after a sweep. With no knock and no balance, refundShort already ran
      // (the server stopped before it recorded that).
      const code = await p.pub.getCode({ address: r.depositAddress as Address });
      if (code && code !== "0x") {
        await transition(this.db, r.id, ["submitted"], "refunded_short", { statusReason: "short deposit refunded to the payer" });
      }
      return; // otherwise the RPC may lag HSP; retry next tick
    }
    if (balance < BigInt(r.amount)) return this.refundShort(r, `deposit ${balance} is below ${r.amount}`);
    try {
      await p.send("open", this.params(r));
    } catch (e) {
      // A fee-on-transfer token can deliver less to KnockBond than the vault holds.
      if (/ShortDeposit/.test((e as Error).message)) return this.refundShort(r, "less than the deposit reached KnockBond");
      throw e;
    }
    const k = await p.readKnock(id);
    if (k.state !== KnockChainState.Held) throw new Error("open succeeded but the knock is not Held");
    await this.markHeld(r.id, k.amount, k.replyBy);
  }

  private async refundShort(r: Knock, reason: string) {
    await this.rt.payment!.send("refundShort", this.params(r));
    await transition(this.db, r.id, ["submitted"], "refunded_short", { statusReason: `${reason}; refunded to the payer` });
  }

  private async markHeld(id: string, amount: bigint, replyBy: bigint) {
    const row = await transition(this.db, id, ["submitted"], "held", {
      amount: amount.toString(), replyBy: replyBy.toString(), deliveredAt: new Date(),
    });
    if (row && this.hooks.onDelivered) {
      await this.hooks.onDelivered(id).catch((e) => console.error(`[deliver] ${id}: ${errText(e)}`));
    }
  }

  async sweepOnce(): Promise<number> {
    if (this.sweeping || !this.rt.isReady()) return 0;
    this.sweeping = true;
    try {
      const p = this.rt.payment!;
      const now = await p.blockTime();
      const rows = await this.db.select().from(knocks).where(eq(knocks.state, "held"));
      let changed = 0;
      for (const r of rows) {
        try {
          const k = await p.readKnock(r.id as Hex);
          if (k.state === KnockChainState.Held) {
            if (now > k.replyBy) {
              await p.send("expire", [r.id]);
              if (await transition(this.db, r.id, ["held"], "expired")) changed++;
            }
          } else if (await this.syncSettled(r, k.state)) {
            changed++;
          }
        } catch (e) {
          console.error(`[sweeper] ${r.id}: ${errText(e)}`);
        }
      }
      changed += await this.failAbandoned();
      await this.retryAgents();
      await this.pruneAuth();
      return changed;
    } finally {
      this.sweeping = false;
    }
  }

  /** A held knock that was settled on-chain by someone else: record what happened. */
  private async syncSettled(r: Knock, state: number): Promise<boolean> {
    if (state === KnockChainState.Forfeited) return !!(await transition(this.db, r.id, ["held"], "junked"));
    if (state === KnockChainState.Refunded) {
      const rep = await this.rt.payment!.repliedLog(r.id as Hex);
      if (rep) return !!(await resolveReply(this.db, r.id, rep.replyHash!, rep.by!));
      if (await this.rt.payment!.expiredLog(r.id as Hex)) return !!(await transition(this.db, r.id, ["held"], "expired"));
      // Neither log is in range (for example PAYMENT_FROM_BLOCK is past the event): never guess. Stay held, retry.
      console.error(`[sweeper] ${r.id}: Refunded on-chain but no Replied or Expired log from block ${this.rt.payment!.fromBlock}`);
      return false;
    }
    return false;
  }

  /** B7: sign-in nonces older than an hour and sessions that expired over a day ago. */
  async pruneAuth(): Promise<void> {
    try {
      await this.db.delete(authNonces).where(lt(authNonces.createdAt, new Date(Date.now() - 3_600_000)));
      await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date(Date.now() - 86_400_000)));
    } catch (e) {
      console.error(`[sweeper] prune auth: ${errText(e)}`);
    }
  }

  /** created, quoted and finalized knocks past cart_expiry: nothing was submitted, so nothing can arrive. */
  async failAbandoned(): Promise<number> {
    const rows = await this.db.update(knocks).set({ state: "failed", statusReason: "cart_expired" })
      .where(and(inArray(knocks.state, ["created", "quoted", "finalized"]), lt(knocks.cartExpiry, new Date())))
      .returning({ id: knocks.id });
    return rows.length;
  }

  /** Held knocks whose agent never stored a result, delivered over 2 minutes ago. */
  async retryAgents(): Promise<number> {
    if (!this.hooks.onDelivered) return 0;
    const rows = await this.db.select({ id: knocks.id }).from(knocks)
      .where(and(eq(knocks.state, "held"), isNull(knocks.agentSummary), lt(knocks.deliveredAt, new Date(Date.now() - 120_000))));
    for (const r of rows) {
      await this.hooks.onDelivered(r.id).catch((e) => console.error(`[agent retry] ${r.id}: ${errText(e)}`));
    }
    return rows.length;
  }

  /**
   * Money at a deposit address outside the normal flow (gaps spec 3.11), for the
   * server's own knocks from the last 7 days:
   * - knock never opened (failed or refunded_short): a short amount goes back with
   *   refundShort. A full amount is opened and delivered only if HSP reported the
   *   knock's flow as paid (B1); tokens sent straight to the address are never
   *   delivered, and the payer can call open and then expire directly.
   * - knock opened: late money goes back to the payer with rescue.
   */
  async reconcileOnce(): Promise<number> {
    if (this.reconciling || !this.rt.isReady()) return 0;
    this.reconciling = true;
    let n = 0;
    try {
      const p = this.rt.payment!;
      const rows = await this.db.select().from(knocks).where(and(
        inArray(knocks.state, ["failed", "refunded_short", "held", "replied", "junked", "expired"]),
        gt(knocks.createdAt, new Date(Date.now() - 7 * 86_400_000)),
      ));
      for (const r of rows) {
        try {
          const bal = await p.balanceOf(r.depositAddress as Address);
          if (bal === 0n) continue;
          const sent = this.reconcileTxs.get(r.id) ?? 0;
          if (sent >= RECONCILE_TX_PER_KNOCK) {
            if (sent === RECONCILE_TX_PER_KNOCK) console.error(`[reconcile] ${r.id}: ${sent} transactions already; skipping it from now on`);
            this.reconcileTxs.set(r.id, sent + 1);
            continue;
          }
          const k = await p.readKnock(r.id as Hex);
          if (k.state === KnockChainState.None) {
            if (r.state !== "failed" && r.state !== "refunded_short") continue;
            if (bal < BigInt(r.amount)) {
              this.reconcileTxs.set(r.id, sent + 1);
              await p.send("refundShort", this.params(r));
            } else {
              if (!(await this.paidByHsp(r))) {
                console.error(`[reconcile] ${r.id}: full deposit but HSP reports no payment; not delivered`);
                continue;
              }
              this.reconcileTxs.set(r.id, sent + 1);
              const moved = await transition(this.db, r.id, ["failed", "refunded_short"], "submitted", { statusReason: null });
              if (moved) await this.deliver(moved);
            }
          } else {
            this.reconcileTxs.set(r.id, sent + 1);
            await p.send("rescue", [r.id, r.token]);
          }
          n++;
        } catch (e) {
          console.error(`[reconcile] ${r.id}: ${errText(e)}`);
        }
      }
      return n;
    } finally {
      this.reconciling = false;
    }
  }

  /** B1: only a flow that HSP reports as payment-safe or payment-finalized counts as paid. */
  private async paidByHsp(r: Knock): Promise<boolean> {
    if (!r.flowId) return false;
    const q = await this.rt.hsp.queryPayment({ flowId: r.flowId }, { knockId: r.id });
    return q.status === "payment-safe" || q.status === "payment-finalized";
  }
}
