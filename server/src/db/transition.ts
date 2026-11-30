import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "./index";
import { knocks, type Knock, type KnockState, type NewKnock } from "./schema";

/** Moves a knock from one of `from` to `to` atomically. Returns null if it was not in `from`. */
export async function transition(
  db: Db, id: string, from: KnockState[], to: KnockState, patch: Partial<NewKnock> = {},
): Promise<Knock | null> {
  const rows = await db
    .update(knocks)
    .set({ ...patch, state: to })
    .where(and(eq(knocks.id, id), inArray(knocks.state, from)))
    .returning();
  return rows[0] ?? null;
}
