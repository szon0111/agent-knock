import { desc, inArray } from "drizzle-orm";
import { DELIVERED_STATES, knocks } from "../db/schema";
import type { Runtime } from "../runtime";

/**
 * GET /api/stats: knocks settled through HSP (opened on-chain), by outcome, and the latest five with
 * the fields their public receipt already shows. Never the message or the payer.
 */
export async function stats(rt: Runtime) {
  const rows = await rt.db.select({
    id: knocks.id, state: knocks.state, amount: knocks.amount, tokenTotalRaw: knocks.tokenTotalRaw,
    createdAt: knocks.createdAt, deliveredAt: knocks.deliveredAt, attributionVerified: knocks.attributionVerified,
  }).from(knocks).where(inArray(knocks.state, DELIVERED_STATES)).orderBy(desc(knocks.createdAt));
  const count = (s: string[]) => rows.filter((r) => s.includes(r.state)).length;
  return {
    hspMode: rt.config.hspMode,
    paymentChainId: rt.payment?.chainId ?? null,
    decimals: rt.chainConfig?.decimals ?? null,
    symbol: rt.chainConfig?.symbol ?? null,
    settled: rows.length,
    refunded: count(["replied", "expired"]),
    forfeited: count(["junked"]),
    held: count(["held"]),
    latest: rows.slice(0, 5).map((r) => ({
      knockId: r.id, state: r.state, amount: r.tokenTotalRaw ?? r.amount, attributionVerified: r.attributionVerified,
      deliveredAt: r.deliveredAt?.toISOString() ?? null,
      settleSeconds: r.deliveredAt ? Math.max(0, Math.round((r.deliveredAt.getTime() - r.createdAt.getTime()) / 1000)) : null,
    })),
  };
}
