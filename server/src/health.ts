import { desc, isNull, sql } from "drizzle-orm";
import type { PublicClient } from "viem";
import type { TxQueue } from "./chain";
import { hspEvents } from "./db/schema";
import type { Runtime } from "./runtime";

const TIMEOUT_MS = 4_000;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), TIMEOUT_MS))]);
}

async function chainHealth(rt: Runtime, chain: { pub: PublicClient; queue: TxQueue | null; chainId: number } | null) {
  if (!chain) return { ok: false, chainId: null, block: null, relayerAboveFloor: null };
  try {
    const [block, bal] = await withTimeout(Promise.all([
      chain.pub.getBlockNumber(),
      chain.queue ? chain.pub.getBalance({ address: chain.queue.account.address }) : Promise.resolve(null),
    ]));
    const above = bal === null ? null : bal >= rt.config.relayerMinBalanceWei;
    return { ok: above !== false, chainId: chain.chainId, block: block.toString(), relayerAboveFloor: above };
  } catch {
    return { ok: false, chainId: chain.chainId, block: null, relayerAboveFloor: null };
  }
}

/**
 * GET /api/health: the database, both chains (block height, relayer balance above the floor), HSP's
 * mode and last successful call, and the deployed commit. 200 when everything is ok, else 503.
 * It names no address, key or error text. It is not wired to Fly's restart checks on purpose.
 */
export async function health(rt: Runtime) {
  let database = { ok: true };
  let lastSuccessAt: string | null = null;
  try {
    await withTimeout(rt.db.execute(sql`select 1`));
    const [last] = await withTimeout(rt.db.select({ at: hspEvents.createdAt }).from(hspEvents)
      .where(isNull(hspEvents.error)).orderBy(desc(hspEvents.id)).limit(1));
    lastSuccessAt = last?.at.toISOString() ?? null;
  } catch {
    database = { ok: false };
  }
  const [payment, terms] = await Promise.all([
    chainHealth(rt, rt.payment ? { pub: rt.payment.pub, queue: rt.payment.queue, chainId: rt.payment.chainId } : null),
    chainHealth(rt, rt.terms ? { pub: rt.terms.pub, queue: rt.terms.queue, chainId: rt.terms.chainId } : null),
  ]);
  const ready = rt.isReady();
  const ok = ready && database.ok && payment.ok && terms.ok;
  return {
    ok, ready, commit: rt.config.gitCommit, checkedAt: new Date().toISOString(),
    database, payment, terms,
    hsp: { mode: rt.config.hspMode, lastSuccessAt },
  };
}
