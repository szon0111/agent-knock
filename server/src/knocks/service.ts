import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { getAddress, isAddress, type Address } from "viem";
import {
  MAX_MESSAGE_CHARS, depositAddress, faceAmount, knockIdOf, messageHash, messageLength, randomBytes32,
} from "@agent-knock/shared";
import { DELIVERED_STATES, knocks, type Knock, type KnockState } from "../db/schema";
import { transition } from "../db/transition";
import { ApiError } from "../errors";
import { serializePrepared, type PreparedPayment } from "../hsp/types";
import type { Runtime } from "../runtime";
import { bearerToken, newKnockToken, tokenMatches } from "./token";

export const MIN_REPLY_WINDOW = 60n;
export const MAX_REPLY_WINDOW = 2_592_000n;

export function parseAddress(v: unknown, field: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) {
    throw new ApiError(400, `invalid_${field}`, `${field} must be an address`);
  }
  return getAddress(v);
}

export class KnockService {
  constructor(protected rt: Runtime) {}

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

  async create(input: { owner: string; message: unknown; payer: unknown; ip: string }) {
    const { cc, payment, terms } = this.rt.readyParts();
    const owner = parseAddress(input.owner, "owner");
    const payer = parseAddress(input.payer, "payer");
    const message = input.message;
    if (typeof message !== "string" || message.length === 0) {
      throw new ApiError(400, "invalid_message", "message must be a non-empty string");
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

    const amount = faceAmount(t.amountUsd, cc.decimals);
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
      knockTokenHash: hash, cartExpiry,
    });

    let flowId: string;
    try {
      const order = await this.rt.hsp.createOrder(
        { knockId, payTo: dep, amountUsdCents: t.amountUsd, cartExpiry, chain: cc }, { knockId },
      );
      flowId = order.flowId;
      await this.db.update(knocks).set({ flowId: order.flowId, paymentRequestId: order.paymentRequestId }).where(eq(knocks.id, knockId));
    } catch (e) {
      await this.fail(knockId, `create_order failed: ${(e as Error).message}`);
      throw new ApiError(502, "hsp_error", "HSP did not create the order; start a new knock");
    }

    const row = await this.quote(knockId, flowId, payer, amount, ["created"]);
    return { ...this.startView(row), knockToken: token };
  }

  /** prepare_payment, check the total against the floor, store the quote, set `quoted`. */
  protected async quote(id: string, flowId: string, payer: Address, amount: bigint, from: KnockState[]): Promise<Knock> {
    const { cc } = this.rt.readyParts();
    let p: PreparedPayment;
    try {
      p = await this.rt.hsp.preparePayment({ flowId, payer, protocol: cc.protocol }, { knockId: id });
    } catch (e) {
      await this.fail(id, `prepare_payment failed: ${(e as Error).message}`);
      throw new ApiError(502, "hsp_error", "HSP did not prepare the payment; start a new knock");
    }
    if (p.tokenTotalRaw < amount) {
      await this.fail(id, `HSP quoted ${p.tokenTotalRaw}, below the deposit floor ${amount}`);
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
    };
  }

  /** A3: only a knock that has not yet been finalized can fail here. */
  protected async fail(id: string, reason: string) {
    await transition(this.db, id, ["created", "quoted"], "failed", { statusReason: reason });
  }

  private async checkRateLimits(ip: string, owner: Address) {
    const since = new Date(Date.now() - 3_600_000);
    const count = async (cond: SQL) =>
      (await this.db.select({ n: sql<number>`count(*)::int` }).from(knocks).where(and(cond, gt(knocks.createdAt, since))))[0]!.n;
    if ((await count(eq(knocks.ip, ip))) >= this.rt.config.rateIpPerHour) {
      throw new ApiError(429, "rate_limited", "too many knocks from this address; try again later");
    }
    if ((await count(eq(knocks.owner, owner))) >= this.rt.config.rateInboxPerHour) {
      throw new ApiError(429, "rate_limited", "this inbox has had too many knocks; try again later");
    }
  }

  protected async find(id: string): Promise<Knock> {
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
