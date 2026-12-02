import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { getAddress, isAddress, isHex, type Address } from "viem";
import {
  MAX_MESSAGE_CHARS, depositAddress, faceAmount, knockIdOf, messageHash, messageLength, randomBytes32,
} from "@agent-knock/shared";
import { DELIVERED_STATES, knocks, type Knock, type KnockState } from "../db/schema";
import { transition } from "../db/transition";
import { ApiError } from "../errors";
import { HSP_STATUSES, HspError, deserializePrepared, isQuoteExpired, serializePrepared, type PreparedPayment } from "../hsp/types";
import type { Runtime } from "../runtime";
import { bearerToken, newKnockToken, tokenMatches } from "./token";
import { assertKnockId } from "./id";
import { errText } from "../redact";

export const MIN_REPLY_WINDOW = 60n;
export const MAX_REPLY_WINDOW = 2_592_000n;

/** A 502 with a fixed message and, for an HSP answer, its numeric code. HSP's text stays in hsp_events and the log. */
function hspFailure(message: string, e: unknown): ApiError {
  const code = e instanceof HspError ? e.code : null;
  return new ApiError(502, "hsp_error", message, code === null ? {} : { code });
}

/** States in which the sender submitted a payment. */
const PAID_STATES: KnockState[] = ["submitted", "held", "replied", "junked", "expired", "refunded_short"];

export function parseAddress(v: unknown, field: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) {
    throw new ApiError(400, `invalid_${field}`, `${field} must be an address`);
  }
  return getAddress(v);
}

export class KnockService {
  constructor(readonly rt: Runtime) {}

  protected get db() {
    return this.rt.db;
  }

  async terms(ownerParam: string) {
    const { cc, payment, terms } = this.rt.readyParts();
    const owner = parseAddress(ownerParam, "owner");
    const t = await terms.termsOf(owner);
    return {
      owner, amountUsd: t.amountUsd.toString(), replyWindow: t.replyWindow.toString(), active: t.active,
      termsChainId: terms.chainId, termsContract: terms.contract,
      paymentChainId: payment.chainId, paymentContract: payment.contract,
      token: cc.token, decimals: cc.decimals, hspMode: this.rt.config.hspMode,
    };
  }

  async create(input: { owner: string; message: unknown; payer: unknown; ip: string; stakeUsd?: unknown }) {
    const { cc, payment, terms } = this.rt.readyParts();
    const owner = parseAddress(input.owner, "owner");
    const payer = parseAddress(input.payer, "payer");
    const message = input.message;
    if (typeof message !== "string" || message.length === 0) {
      throw new ApiError(400, "invalid_message", "message must be a non-empty string");
    }
    if (message.includes("\u0000")) {
      throw new ApiError(400, "invalid_message", "message must not contain NUL characters");
    }
    if (messageLength(message) > MAX_MESSAGE_CHARS) {
      throw new ApiError(400, "message_too_long", `message is longer than ${MAX_MESSAGE_CHARS} characters`);
    }
    await this.checkRateLimits(input.ip, owner);

    const t = await terms.termsOf(owner);
    if (!t.active) throw new ApiError(409, "terms_inactive", "this inbox has no active terms");
    // A7: the server accepts reply windows of 60 seconds to 30 days (spec 2.2).
    if (t.replyWindow < MIN_REPLY_WINDOW || t.replyWindow > MAX_REPLY_WINDOW) {
      throw new ApiError(409, "terms_invalid", `this inbox's reply window must be ${MIN_REPLY_WINDOW} to ${MAX_REPLY_WINDOW} seconds`);
    }

    // The stake: the sender may deposit more than the inbox's minimum (US cents, a whole number). The
    // owner's terms are the floor; a reply or silence returns the whole stake and junk forfeits it.
    const stakeUsd = parseStake(input.stakeUsd, t.amountUsd);
    const amount = faceAmount(stakeUsd, cc.decimals);
    const nonce = randomBytes32();
    const mh = messageHash(message);
    const knockId = knockIdOf({ owner, payer, token: cc.token, amount, replyWindow: t.replyWindow, messageHash: mh, nonce });
    const dep = depositAddress(payment.contract, await payment.vaultCodeHash(), knockId);
    const { token, hash } = newKnockToken();
    const cartExpiry = new Date(Date.now() + this.rt.config.cartTtlMs);

    // The row exists before HSP hears of it, so create_order is never sent twice for one knock ID.
    await this.db.insert(knocks).values({
      id: knockId, owner, payer, token: cc.token, message, messageHash: mh, amount: amount.toString(),
      replyWindow: t.replyWindow.toString(), nonce, depositAddress: dep, state: "created", ip: input.ip,
      knockTokenHash: hash, cartExpiry, floorUsd: t.amountUsd.toString(),
    });

    let flowId: string;
    try {
      const order = await this.rt.hsp.createOrder(
        { knockId, payTo: dep, amountUsdCents: stakeUsd, cartExpiry, chain: cc }, { knockId },
      );
      flowId = order.flowId;
      await this.db.update(knocks).set({ flowId: order.flowId, paymentRequestId: order.paymentRequestId }).where(eq(knocks.id, knockId));
      // HSP's create_order description: call get_order with flow_id before signing. Nothing is signed yet,
      // so a failure here fails the knock like a failed create_order.
      await this.rt.hsp.getOrder({ flowId: order.flowId }, { knockId });
    } catch (e) {
      await this.fail(knockId, "create_order_failed", e);
      throw hspFailure("HSP did not create the order; start a new knock", e);
    }

    const row = await this.quote(knockId, flowId, payer, amount, ["created"]);
    return { ...this.startView(row), knockToken: token };
  }

  private static requoteRequired() {
    return new ApiError(409, "requote_required", "the quote expired; call requote, then sign and finalize again");
  }

  private static badState(state: string, action: string) {
    return new ApiError(409, "bad_state", `cannot ${action} a knock in state ${state}`);
  }

  async finalize(id: string, header: string | undefined, b: { signature?: unknown }) {
    id = assertKnockId(id); // stored IDs are lowercase; later queries reuse this id
    const row = await this.authed(id, header);
    const signature = b.signature;
    if (typeof signature !== "string" || !isHex(signature) || signature.length < 132) {
      throw new ApiError(400, "invalid_signature", "signature must be a 65-byte hex string");
    }
    if (row.state !== "quoted") throw KnockService.badState(row.state, "finalize");
    if (!row.prepared || !row.quoteExpiresAt || row.quoteExpiresAt.getTime() <= Date.now()) {
      throw KnockService.requoteRequired();
    }
    const moved = await transition(this.db, id, ["quoted"], "finalized");
    if (!moved) throw KnockService.badState(row.state, "finalize");
    try {
      const f = await this.rt.hsp.finalizePayment({ signature, prepared: deserializePrepared(row.prepared) }, { knockId: id });
      await this.db.update(knocks).set({ paymentMandateJson: f.paymentMandateJson }).where(eq(knocks.id, id));
      return { knockId: id, state: "finalized" as const, summary: f.summary };
    } catch (e) {
      await transition(this.db, id, ["finalized"], "quoted");
      if (isQuoteExpired(e)) throw KnockService.requoteRequired();
      console.error(`[knock ${id}] finalize_payment failed:`, errText(e));
      throw hspFailure("HSP refused finalize; check the signature, or requote", e);
    }
  }

  async submit(id: string, header: string | undefined) {
    id = assertKnockId(id); // stored IDs are lowercase; later queries reuse this id
    const row = await this.authed(id, header);
    if (["submitted", "held", "replied", "junked", "expired", "refunded_short"].includes(row.state)) {
      return { knockId: id, state: row.state, hspStatus: row.hspStatus };
    }
    if (row.state !== "finalized") throw KnockService.badState(row.state, "submit");
    // A2: a finalized knock with no mandate cannot be submitted; nothing is sent.
    if (!row.paymentMandateJson) throw KnockService.badState("finalized without a mandate", "submit");
    // Knocks created in parallel could all submit past the inbox cap; check it again here, before any
    // HSP call. Two concurrent submits can both pass (cap + concurrency); each one costs a real deposit.
    if ((await this.paidInLastHour(row.owner)) >= this.rt.config.rateInboxPerHour) {
      throw new ApiError(429, "inbox_rate_limited", "this inbox has had too many paid knocks this hour; try submit again later");
    }
    if (!row.quoteExpiresAt || row.quoteExpiresAt.getTime() <= Date.now()) {
      await transition(this.db, id, ["finalized"], "quoted", { paymentMandateJson: null });
      throw KnockService.requoteRequired();
    }
    const moved = await transition(this.db, id, ["finalized"], "submitted");
    if (!moved) {
      const cur = await this.find(id);
      if (cur.state === "submitted") return { knockId: id, state: cur.state, hspStatus: cur.hspStatus };
      throw KnockService.badState(cur.state, "submit");
    }
    try {
      const s = await this.rt.hsp.submitPayment({ paymentMandateJson: row.paymentMandateJson! }, { knockId: id });
      await this.db.update(knocks).set({ hspStatus: s.status }).where(eq(knocks.id, id));
      return { knockId: id, state: "submitted" as const, hspStatus: s.status };
    } catch (e) {
      if (isQuoteExpired(e)) {
        await transition(this.db, id, ["submitted"], "quoted", { paymentMandateJson: null });
        throw KnockService.requoteRequired();
      }
      // Unclear outcome: ask about the existing payment. Never a new order.
      let q;
      try {
        q = await this.rt.hsp.queryPayment({ flowId: row.flowId! }, { knockId: id });
      } catch {
        return { knockId: id, state: "submitted" as const, hspStatus: null };
      }
      // A2: HSP answered submit with a definite refusal and knows no payment for this flow:
      // the knock goes back to quoted with no mandate, and the sender requotes and signs again.
      if (e instanceof HspError && !HSP_STATUSES.includes(q.status)) {
        // The old quote is dropped too, so its signature can never be sent again.
        await transition(this.db, id, ["submitted"], "quoted", { paymentMandateJson: null, prepared: null, quoteExpiresAt: null });
        throw KnockService.requoteRequired();
      }
      await this.db.update(knocks).set({ hspStatus: q.status }).where(eq(knocks.id, id));
      return { knockId: id, state: "submitted" as const, hspStatus: q.status };
    }
  }

  async requote(id: string, header: string | undefined) {
    id = assertKnockId(id); // stored IDs are lowercase; later queries reuse this id
    const row = await this.authed(id, header);
    if (row.state !== "quoted" && row.state !== "finalized") throw KnockService.badState(row.state, "requote");
    if (row.cartExpiry.getTime() <= Date.now()) {
      await transition(this.db, id, ["quoted", "finalized"], "failed", { statusReason: "cart_expired" });
      throw new ApiError(409, "cart_expired", "the order expired; start a new knock");
    }
    // Clear the old quote first, so nothing can finalize or submit it while HSP prepares a new one.
    const cleared = await transition(this.db, id, ["quoted", "finalized"], "quoted", {
      paymentMandateJson: null, quoteExpiresAt: null, prepared: null, eip712: null, tokenTotalRaw: null,
    });
    if (!cleared) throw KnockService.badState(row.state, "requote");
    const fresh = await this.quote(id, row.flowId!, getAddress(row.payer), BigInt(row.amount), ["quoted"]);
    return this.startView(fresh);
  }

  /** prepare_payment, check the total against the floor, store the quote, set `quoted`. */
  protected async quote(id: string, flowId: string, payer: Address, amount: bigint, from: KnockState[]): Promise<Knock> {
    const { cc } = this.rt.readyParts();
    let p: PreparedPayment;
    try {
      p = await this.rt.hsp.preparePayment({ flowId, payer, protocol: cc.protocol }, { knockId: id });
    } catch (e) {
      await this.fail(id, "prepare_payment_failed", e);
      throw hspFailure("HSP did not prepare the payment; start a new knock", e);
    }
    if (p.tokenTotalRaw < amount) {
      await this.fail(id, "quote_below_floor", new Error(`HSP quoted ${p.tokenTotalRaw}, below the deposit floor ${amount}`));
      throw new ApiError(422, "quote_below_floor", "HSP quoted less than the deposit; this knock is cancelled");
    }
    const row = await transition(this.db, id, from, "quoted", {
      eip712: p.eip712, tokenTotalRaw: p.tokenTotalRaw.toString(), quoteExpiresAt: p.quoteExpiresAt,
      prepared: serializePrepared(p), paymentMandateJson: null,
    });
    if (!row) throw new ApiError(409, "bad_state", "the knock changed state while it was being quoted");
    return row;
  }

  protected startView(k: Knock) {
    const payment = this.rt.payment!;
    return {
      knockId: k.id, state: k.state, owner: k.owner, payer: k.payer, token: k.token, amount: k.amount,
      replyWindow: k.replyWindow, messageHash: k.messageHash, nonce: k.nonce, depositAddress: k.depositAddress,
      contract: payment.contract, chainId: payment.chainId, eip712: k.eip712, tokenTotalRaw: k.tokenTotalRaw,
      quoteExpiresAt: k.quoteExpiresAt?.toISOString() ?? null, hspMode: this.rt.config.hspMode,
      floorAmount: floorAmountOf(k, this.rt.chainConfig?.decimals ?? null),
    };
  }

  /** A3: only a knock that has not yet been finalized can fail here. */
  protected async fail(id: string, reason: string, cause?: unknown) {
    // The reason is a fixed code: the token holder reads it. HSP's own text stays in hsp_events and the log.
    if (cause) console.error(`[knock ${id}] ${reason}:`, errText(cause));
    await transition(this.db, id, ["created", "quoted"], "failed", { statusReason: reason });
  }

  private async checkRateLimits(ip: string, owner: Address) {
    const since = new Date(Date.now() - 3_600_000);
    const count = async (cond: SQL) =>
      (await this.db.select({ n: sql<number>`count(*)::int` }).from(knocks).where(and(cond, gt(knocks.createdAt, since))))[0]!.n;
    if ((await count(eq(knocks.ip, ip))) >= this.rt.config.rateIpPerHour) {
      throw new ApiError(429, "rate_limited", "too many knocks from this address; try again later");
    }
    // Only knocks whose sender submitted a payment count toward the inbox limit, so unpaid
    // knocks (which cost nothing) cannot lock an inbox (amends spec 3.10). The IP limit counts every row.
    if ((await this.paidInLastHour(owner)) >= this.rt.config.rateInboxPerHour) {
      throw new ApiError(429, "rate_limited", "this inbox has had too many knocks; try again later");
    }
  }

  /** This inbox's knocks created in the last hour whose sender submitted a payment. */
  private async paidInLastHour(owner: string): Promise<number> {
    const since = new Date(Date.now() - 3_600_000);
    const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(knocks)
      .where(and(eq(knocks.owner, owner), inArray(knocks.state, PAID_STATES), gt(knocks.createdAt, since)));
    return r!.n;
  }

  protected async find(id: string): Promise<Knock> {
    id = assertKnockId(id); // stored IDs are lowercase; later queries reuse this id
    const [row] = await this.db.select().from(knocks).where(eq(knocks.id, id));
    if (!row) throw new ApiError(404, "not_found", "no such knock");
    return row;
  }

  protected async authed(id: string, header: string | undefined): Promise<Knock> {
    const token = bearerToken(header);
    if (!token) throw new ApiError(401, "unauthorized", "send the knock token as 'Authorization: Bearer <token>'");
    const row = await this.find(id);
    if (!tokenMatches(token, row.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");
    return row;
  }

  async get(id: string, header: string | undefined) {
    id = assertKnockId(id); // stored IDs are lowercase; later queries reuse this id
    const row = await this.find(id);
    const pub = {
      knockId: row.id, state: row.state, owner: row.owner, depositAddress: row.depositAddress,
      replyBy: row.replyBy, hspStatus: row.hspStatus, hspMode: this.rt.config.hspMode,
    };
    const token = bearerToken(header);
    if (!token) return pub;
    if (!tokenMatches(token, row.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");
    const replied = row.state === "replied";
    return {
      ...pub, statusReason: row.statusReason, attributionVerified: row.attributionVerified, paymentTx: row.paymentTx,
      tokenTotalRaw: row.tokenTotalRaw, quoteExpiresAt: row.quoteExpiresAt?.toISOString() ?? null,
      replyText: replied ? row.replyText : null, repliedBy: replied ? row.repliedBy : null,
    };
  }

  /** Knocks the owner may see: opened on-chain. Messages of other knocks never leave the database. */
  async listDelivered(owner: Address): Promise<Knock[]> {
    return this.db.select().from(knocks)
      .where(and(eq(knocks.owner, owner), inArray(knocks.state, DELIVERED_STATES)))
      .orderBy(desc(knocks.createdAt));
  }
}

/** A stake at most this many times the floor, and never above STAKE_MAX_USD_CENTS. */
export const STAKE_MAX_MULTIPLE = 100n;
export const STAKE_MAX_USD_CENTS = 5000n;

/** The stake in US cents: absent means the floor; otherwise a whole number from the floor to the cap. */
export function parseStake(v: unknown, floorUsd: bigint): bigint {
  if (v === undefined || v === null) return floorUsd;
  if (typeof v !== "number" || !Number.isSafeInteger(v)) {
    throw new ApiError(400, "invalid_stake", "stakeUsd must be a whole number of US cents");
  }
  const stake = BigInt(v);
  const cap = floorUsd * STAKE_MAX_MULTIPLE < STAKE_MAX_USD_CENTS ? floorUsd * STAKE_MAX_MULTIPLE : STAKE_MAX_USD_CENTS;
  if (stake < floorUsd || stake > cap) {
    throw new ApiError(400, "invalid_stake", `stakeUsd must be from ${floorUsd} (the inbox's minimum) to ${cap} US cents`);
  }
  return stake;
}

/** The inbox's minimum in token units, for showing a stake as a multiple. Falls back to the amount. */
export function floorAmountOf(k: Knock, decimals: number | null): string {
  if (!k.floorUsd || decimals === null) return k.amount;
  return faceAmount(BigInt(k.floorUsd), decimals).toString();
}
