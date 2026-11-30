import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import { knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { KnockChainState } from "../chain";
import { inboxes, knocks } from "../db/schema";
import { relayReply } from "../knocks/replies";
import { delegateAccount } from "../owners/delegate";
import { errText } from "../redact";
import type { Runtime } from "../runtime";
import { AgentOutputSchema, type AgentOutput, type TrackRecord } from "./model";

export const AGENT_UNAVAILABLE: AgentOutput = { summary: "Agent unavailable", suggestion: "ask owner", draft: "" };
export const AUTO_REPLY_MARGIN_S = 60n;

/** Postgres text rejects NUL (B5), so it is stripped before the length cut. */
const cut = (s: string, n: number) => Array.from(s.replaceAll("\u0000", "")).slice(0, n).join("");

export const NOTE_OVERLAP_MIN = 24;
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * True if the draft would carry the owner's note out: after lowercasing and
 * collapsing whitespace, it shares a substring of NOTE_OVERLAP_MIN or more
 * characters with the note, or contains a shorter non-empty note in full.
 */
export function draftOverlapsNote(draft: string, note: string): boolean {
  const d = norm(draft);
  const n = norm(note);
  if (!n) return false;
  if (n.length < NOTE_OVERLAP_MIN) return d.includes(n);
  for (let i = 0; i + NOTE_OVERLAP_MIN <= n.length; i++) {
    if (d.includes(n.slice(i, i + NOTE_OVERLAP_MIN))) return true;
  }
  return false;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`agent timed out after ${ms} ms`)), ms)));
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

export async function trackRecord(rt: Runtime, owner: Address, payer: Address): Promise<TrackRecord> {
  const rows = await rt.db.select({ state: knocks.state, n: sql<number>`count(*)::int` }).from(knocks)
    .where(and(eq(knocks.payer, payer), inArray(knocks.state, ["replied", "junked", "expired"])))
    .groupBy(knocks.state);
  const count = (s: string) => rows.find((r) => r.state === s)?.n ?? 0;
  let onChain: TrackRecord["onChainThisInbox"] = null;
  try {
    const r = await rt.payment!.recordOf(owner, payer);
    onChain = { replied: Number(r.replied), junked: Number(r.junked), expired: Number(r.expired) };
  } catch (e) {
    console.error("[agent] recordOf failed:", errText(e));
  }
  return { server: { replied: count("replied"), junked: count("junked"), expired: count("expired") }, onChainThisInbox: onChain };
}

/**
 * Runs once per delivered knock (guarded by agent_summary IS NULL). Stores the
 * fixed JSON; on any failure stores AGENT_UNAVAILABLE. Auto-replies only
 * through the derived delegate, and never junks: this module has no junk path.
 */
export async function runAgent(rt: Runtime, knockId: string): Promise<"done" | "skipped"> {
  const model = rt.agentModel;
  if (!model || !rt.payment) return "skipped";
  const [row] = await rt.db.select().from(knocks).where(eq(knocks.id, knockId));
  if (!row || row.state !== "held" || row.agentSummary !== null) return "skipped";
  const owner = getAddress(row.owner);
  const [box] = await rt.db.select().from(inboxes).where(eq(inboxes.owner, owner));

  let out = AGENT_UNAVAILABLE;
  let fromModel = false;
  try {
    const raw = await withTimeout(
      model.decide({ message: row.message, trackRecord: await trackRecord(rt, owner, getAddress(row.payer)), ownerNote: box?.note ?? "" },
        { timeoutMs: rt.config.agentTimeoutMs }),
      rt.config.agentTimeoutMs,
    );
    const parsed = AgentOutputSchema.strict().safeParse(raw);
    if (parsed.success) {
      out = parsed.data;
      fromModel = true;
    }
  } catch (e) {
    console.error(`[agent ${knockId}]`, errText(e));
  }
  const stored = { summary: cut(out.summary, 140), suggestion: out.suggestion, draft: cut(out.draft, 2000) };
  if (fromModel && stored.suggestion === "reply" && draftOverlapsNote(stored.draft, box?.note ?? "")) {
    // Never auto-send a draft that repeats the owner's note; the owner reviews it.
    console.warn(`[agent ${knockId}] auto-reply withheld: draft overlaps owner note`);
    stored.suggestion = "ask owner";
  }
  const saved = await rt.db.update(knocks)
    .set({ agentSummary: stored.summary, agentSuggestion: stored.suggestion, agentDraft: stored.draft })
    .where(and(eq(knocks.id, knockId), isNull(knocks.agentSummary)))
    .returning();
  if (!saved.length) return "skipped";
  if (fromModel && stored.suggestion === "reply" && stored.draft) {
    await autoReply(rt, knockId, owner, stored.draft).catch((e) => console.error(`[agent ${knockId}] auto-reply:`, errText(e)));
  }
  return "done";
}

async function autoReply(rt: Runtime, knockId: string, owner: Address, draft: string): Promise<void> {
  const master = rt.config.delegateMasterSecret;
  const p = rt.payment;
  if (!master || !p) return;
  const delegate = delegateAccount(master, owner);
  if ((await p.delegateOf(owner)) !== delegate.address) return; // delegate off, read from the chain
  const k = await p.readKnock(knockId as Hex);
  if (k.state !== KnockChainState.Held) return;
  if ((await p.blockTime()) + AUTO_REPLY_MARGIN_S > k.replyBy) return; // too close to replyBy: leave it to the owner
  const replyHash = keccak256(toBytes(draft));
  const signature = await delegate.signTypedData({
    domain: knockBondDomain(p.chainId, p.contract), types: knockBondTypes, primaryType: "Reply",
    message: { knockId: knockId as Hex, replyHash },
  });
  await relayReply(rt, knockId, draft, replyHash, signature, "agent");
}
