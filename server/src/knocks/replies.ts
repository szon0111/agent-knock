import { eq, sql } from "drizzle-orm";
import { getAddress, type Address, type Hex } from "viem";
import { KnockChainState } from "../chain";
import type { Db } from "../db";
import { knocks, type Knock, type ReplyCandidate } from "../db/schema";
import { transition } from "../db/transition";
import { ApiError } from "../errors";
import type { Runtime } from "../runtime";
import { errText } from "../redact";

/** Appends a candidate atomically (jsonb concatenation), so two writers never lose each other's. */
export async function addCandidate(db: Db, id: string, c: ReplyCandidate): Promise<void> {
  await db.update(knocks)
    .set({ replyCandidates: sql`${knocks.replyCandidates} || ${JSON.stringify([c])}::jsonb` })
    .where(eq(knocks.id, id));
}

/** held -> replied, with the text of the candidate whose hash is the on-chain replyHash (null if none). */
export async function resolveReply(db: Db, id: string, replyHash: Hex, by: Address): Promise<Knock | null> {
  const [row] = await db.select().from(knocks).where(eq(knocks.id, id));
  if (!row) return null;
  const match = (row.replyCandidates ?? []).find((c) => c.hash.toLowerCase() === replyHash.toLowerCase());
  return transition(db, id, ["held"], "replied", { replyHash, repliedBy: getAddress(by), replyText: match?.text ?? null, repliedAt: new Date() });
}

/** 409 unless the knock is Held on-chain and replyBy has not passed (block time). */
export async function liveWindow(rt: Runtime, id: string): Promise<void> {
  const p = rt.payment!;
  const k = await p.readKnock(id as Hex);
  if (k.state !== KnockChainState.Held) throw new ApiError(409, "bad_state", "this knock is no longer held");
  if ((await p.blockTime()) > k.replyBy) throw new ApiError(409, "window_closed", "the reply window has closed");
}

/**
 * Stores the candidate, relays replyBySig through the serial queue (which
 * simulates first, so a knock that left Held meanwhile reverts and costs
 * nothing), then records the outcome from the Replied event.
 */
export async function relayReply(
  rt: Runtime, id: string, text: string, replyHash: Hex, signature: Hex, source: ReplyCandidate["source"],
): Promise<{ txHash: Hex; state: "replied" }> {
  const p = rt.payment!;
  await addCandidate(rt.db, id, { text, hash: replyHash, source });
  let receipt;
  try {
    receipt = await p.send("replyBySig", [id, replyHash, signature]);
  } catch (e) {
    console.error(`[reply ${id}] relay failed:`, errText(e));
    throw new ApiError(409, "relay_reverted", "the reply was not sent: the knock is no longer held, or its window closed");
  }
  const ev = p.repliedFrom(receipt);
  if (ev) await resolveReply(rt.db, id, ev.replyHash, ev.by);
  return { txHash: receipt.transactionHash, state: "replied" };
}
