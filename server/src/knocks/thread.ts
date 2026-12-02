import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Address } from "viem";
import { ApiError } from "../errors";
import { knocks, threadMessages, type Knock } from "../db/schema";
import type { Runtime } from "../runtime";
import { assertKnockId } from "./id";
import { bearerToken, tokenMatches } from "./token";

/** A thread stays open this long after the reply. */
export const THREAD_DAYS = 7;
/** At most this many sender messages per thread. */
export const THREAD_SENDER_CAP = 10;
export const THREAD_TEXT_MAX = 2000;

type Message = { author: "sender" | "owner"; text: string; at: string };

/**
 * Threads: after a reply, the sender and the owner keep talking without a new deposit. Off-chain, in
 * the database. Turn-taking: the sender may post one message, then waits for the owner's answer, so a
 * reply never buys a stream of unanswered messages. Only the sender (knock token) and the owner
 * (session) can read a thread; it never reaches the receipt, the stats or the HSP log.
 */
export class ThreadService {
  constructor(private rt: Runtime) {}

  /** Open when the knock was replied with a stored reply text, within THREAD_DAYS, and not closed. */
  static closesAt(k: Knock): Date | null {
    if (k.state !== "replied" || k.replyText === null || k.threadClosedAt !== null) return null;
    const base = k.repliedAt ?? k.deliveredAt ?? k.createdAt;
    const closes = new Date(base.getTime() + THREAD_DAYS * 86400_000);
    return closes.getTime() > Date.now() ? closes : null;
  }

  private async messages(ids: string[]): Promise<Map<string, Message[]>> {
    const out = new Map<string, Message[]>();
    if (ids.length === 0) return out;
    const rows = await this.rt.db.select().from(threadMessages).where(inArray(threadMessages.knockId, ids)).orderBy(asc(threadMessages.id));
    for (const r of rows) {
      const list = out.get(r.knockId) ?? [];
      list.push({ author: r.author, text: r.text, at: r.createdAt.toISOString() });
      out.set(r.knockId, list);
    }
    return out;
  }

  private view(k: Knock, messages: Message[], as: "sender" | "owner") {
    const closes = ThreadService.closesAt(k);
    const last = messages.at(-1);
    const senderCount = messages.filter((m) => m.author === "sender").length;
    const canSend = closes !== null && (as === "owner" || ((last === undefined || last.author === "owner") && senderCount < THREAD_SENDER_CAP));
    return { open: closes !== null, closesAt: closes?.toISOString() ?? null, canSend, messages };
  }

  private async senderKnock(rawId: string, header: string | undefined): Promise<Knock> {
    const id = assertKnockId(rawId);
    const token = bearerToken(header);
    if (!token) throw new ApiError(401, "unauthorized", "send the knock token as 'Authorization: Bearer <token>'");
    const [k] = await this.rt.db.select().from(knocks).where(eq(knocks.id, id));
    if (!k) throw new ApiError(404, "not_found", "no such knock");
    if (!tokenMatches(token, k.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");
    return k;
  }

  private async ownerKnock(owner: Address, rawId: string): Promise<Knock> {
    const id = assertKnockId(rawId);
    const [k] = await this.rt.db.select().from(knocks).where(eq(knocks.id, id));
    if (!k || k.owner.toLowerCase() !== owner.toLowerCase()) throw new ApiError(404, "not_found", "no such knock");
    return k;
  }

  private text(body: Record<string, unknown>): string {
    const t = body.text;
    if (typeof t !== "string" || t.trim() === "") throw new ApiError(400, "invalid_text", "text must be a non-empty string");
    if (t.length > THREAD_TEXT_MAX) throw new ApiError(400, "invalid_text", `text must be at most ${THREAD_TEXT_MAX} characters`);
    if (t.includes("\u0000")) throw new ApiError(400, "invalid_text", "text must not contain NUL characters");
    return t;
  }

  async forSender(rawId: string, header: string | undefined) {
    const k = await this.senderKnock(rawId, header);
    return this.view(k, (await this.messages([k.id])).get(k.id) ?? [], "sender");
  }

  async senderPost(rawId: string, header: string | undefined, body: Record<string, unknown>) {
    const k0 = await this.senderKnock(rawId, header);
    const text = this.text(body);
    // Check and insert under a row lock on the knock, so concurrent follow-ups cannot both pass the
    // turn rule or the cap (security review). The open check is repeated inside the lock.
    await this.rt.db.transaction(async (tx) => {
      const [k] = await tx.select().from(knocks).where(eq(knocks.id, k0.id)).for("update");
      if (!k || !ThreadService.closesAt(k)) {
        throw new ApiError(409, "thread_closed", "this knock has no open thread: it needs a reply first, and closes after 7 days or when the owner closes it");
      }
      const rows = await tx.select({ author: threadMessages.author }).from(threadMessages)
        .where(eq(threadMessages.knockId, k.id)).orderBy(asc(threadMessages.id));
      if (rows.filter((m) => m.author === "sender").length >= THREAD_SENDER_CAP) {
        throw new ApiError(409, "thread_full", `a thread holds at most ${THREAD_SENDER_CAP} sender messages; knock again for more`);
      }
      if (rows.at(-1)?.author === "sender") throw new ApiError(409, "wait_for_owner", "wait for the owner's answer before you send another message");
      await tx.insert(threadMessages).values({ knockId: k.id, author: "sender", text });
    });
    const [k] = await this.rt.db.select().from(knocks).where(eq(knocks.id, k0.id));
    return this.view(k!, (await this.messages([k0.id])).get(k0.id) ?? [], "sender");
  }

  async ownerPost(owner: Address, rawId: string, body: Record<string, unknown>) {
    const k0 = await this.ownerKnock(owner, rawId);
    const text = this.text(body);
    await this.rt.db.transaction(async (tx) => {
      const [k] = await tx.select().from(knocks).where(eq(knocks.id, k0.id)).for("update");
      if (!k || !ThreadService.closesAt(k)) throw new ApiError(409, "thread_closed", "this thread is closed");
      await tx.insert(threadMessages).values({ knockId: k.id, author: "owner", text });
    });
    const [k] = await this.rt.db.select().from(knocks).where(eq(knocks.id, k0.id));
    return this.view(k!, (await this.messages([k0.id])).get(k0.id) ?? [], "owner");
  }

  async ownerClose(owner: Address, rawId: string) {
    const k = await this.ownerKnock(owner, rawId);
    await this.rt.db.update(knocks).set({ threadClosedAt: new Date() }).where(and(eq(knocks.id, k.id), isNull(knocks.threadClosedAt)));
    return { open: false };
  }

  /** Threads for the owner's inbox, keyed by knock ID. */
  async forOwner(rows: Knock[]) {
    const msgs = await this.messages(rows.filter((k) => k.state === "replied").map((k) => k.id));
    return new Map(rows.map((k) => [k.id, k.state === "replied" ? this.view(k, msgs.get(k.id) ?? [], "owner") : null]));
  }
}
