import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import type { Hex } from "viem";
import { ApiError } from "../errors";
import { hspEvents, knocks, relays, type KnockState } from "../db/schema";
import type { Runtime } from "../runtime";
import { assertKnockId } from "./id";
import { bearerToken, tokenMatches } from "./token";

/** One HSP call, without its request, response body or error text. */
export interface ReceiptHspStep {
  tool: string;
  at: string;
  ok: boolean;
  /** The payment status HSP returned (query_payment, submit_payment), if any. */
  status: string | null;
}

export interface ReceiptChainEvent {
  event: string;
  txHash: Hex;
  blockNumber: string;
}

const FINAL: KnockState[] = ["replied", "junked", "expired", "failed", "refunded_short"];
const CACHE_MS = 10_000;
const CACHE_MAX = 500;

/**
 * The knock receipt: a public settlement trail, from HSP's own calls and statuses to the KnockBond
 * transactions. It never carries the message, a signature, the payment mandate or HSP error text.
 * With the knock token it adds HSP's status reason, the receiving agent's summary and suggestion,
 * and the reply text.
 */
export class ReceiptService {
  private logCache = new Map<string, { at: number; final: boolean; events: ReceiptChainEvent[] }>();

  constructor(private rt: Runtime) {}

  async get(rawId: string, header: string | undefined) {
    const id = assertKnockId(rawId);
    const db = this.rt.db;
    const [row] = await db.select().from(knocks).where(eq(knocks.id, id));
    if (!row) throw new ApiError(404, "not_found", "no such knock");
    const token = bearerToken(header);
    const authed = token !== null;
    if (authed && !tokenMatches(token, row.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");

    const events = await db.select({ tool: hspEvents.tool, at: hspEvents.createdAt, error: hspEvents.error, response: hspEvents.response })
      .from(hspEvents).where(eq(hspEvents.knockId, id)).orderBy(asc(hspEvents.id));
    const hsp: ReceiptHspStep[] = [];
    let lastQueryStatus: string | null = null;
    for (const e of events) {
      const status = statusOf(e.tool, e.response);
      if (e.tool === "query_payment" && e.error === null) {
        if (status === lastQueryStatus) continue;
        lastQueryStatus = status;
      }
      hsp.push({ tool: e.tool, at: e.at.toISOString(), ok: e.error === null, status });
    }

    const final = FINAL.includes(row.state);
    let chain: ReceiptChainEvent[] | null;
    try {
      chain = await this.chainEvents(id as Hex, final);
    } catch {
      chain = null; // the RPC failed: show no links rather than guess
    }

    const [terms] = await db.select({ txHash: relays.txHash, at: relays.createdAt }).from(relays)
      .where(and(
        sql`lower(${relays.owner}) = ${row.owner.toLowerCase()}`, eq(relays.kind, "terms"), eq(relays.status, "sent"),
        lte(relays.createdAt, row.createdAt),
      ))
      .orderBy(desc(relays.createdAt)).limit(1);

    const cc = this.rt.chainConfig;
    const pub = {
      knockId: row.id, state: row.state, final, hspMode: this.rt.config.hspMode,
      owner: row.owner, payer: row.payer, depositAddress: row.depositAddress,
      token: row.token, decimals: cc?.decimals ?? null, symbol: cc?.symbol ?? null,
      amount: row.amount, tokenTotalRaw: row.tokenTotalRaw,
      createdAt: row.createdAt.toISOString(), deliveredAt: row.deliveredAt?.toISOString() ?? null, replyBy: row.replyBy,
      hspStatus: row.hspStatus, paymentTx: row.paymentTx, attributionVerified: row.attributionVerified,
      paymentChainId: this.rt.payment?.chainId ?? cc?.chainId ?? null,
      paymentContract: this.rt.payment?.contract ?? null,
      termsChainId: this.rt.config.terms?.chainId ?? null,
      termsTx: terms?.txHash ?? null,
      hsp, chain,
    };
    if (!authed) return pub;
    const replied = row.state === "replied";
    return {
      ...pub,
      statusReason: row.statusReason,
      agent: row.agentSuggestion ? { summary: row.agentSummary, suggestion: row.agentSuggestion } : null,
      replyText: replied ? row.replyText : null,
      repliedBy: replied ? row.repliedBy : null,
    };
  }

  private async chainEvents(id: Hex, final: boolean): Promise<ReceiptChainEvent[]> {
    const payment = this.rt.payment;
    if (!payment) return [];
    const hit = this.logCache.get(id);
    if (hit && (hit.final || Date.now() - hit.at < CACHE_MS)) return hit.events;
    const events = (await payment.knockLogs(id)).map((l) => ({ event: l.event, txHash: l.txHash, blockNumber: l.blockNumber.toString() }));
    if (this.logCache.size >= CACHE_MAX) this.logCache.delete(this.logCache.keys().next().value!);
    this.logCache.set(id, { at: Date.now(), final, events });
    return events;
  }
}

function statusOf(tool: string, response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const r = response as Record<string, unknown>;
  const s = tool === "query_payment" ? r.status : tool === "submit_payment" ? (r.data as Record<string, unknown> | undefined)?.status : null;
  return typeof s === "string" ? s : null;
}
