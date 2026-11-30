import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { closeDb, createDb } from "../src/db";

// Runs only with NEON_SMOKE=1 and DATABASE_URL set. Applies the migrations to that database.
test.skipIf(!process.env.NEON_SMOKE || !process.env.DATABASE_URL)("Neon: migrations apply and a query runs", async () => {
  const db = await createDb({ databaseUrl: process.env.DATABASE_URL! });
  try {
    const r = await db.execute(sql`select count(*)::int as n from knocks`);
    expect(Array.isArray(r) ? r.length : 1).toBeGreaterThan(0);
  } finally {
    await closeDb(db);
  }
});
