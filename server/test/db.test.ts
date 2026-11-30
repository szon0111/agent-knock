import { expect, test } from "bun:test";
import { createDb } from "../src/db";
import { knocks } from "../src/db/schema";
import { transition } from "../src/db/transition";

test("a guarded transition happens once", async () => {
  const db = await createDb();
  await db.insert(knocks).values({
    id: "0x01", owner: "0xo", payer: "0xp", token: "0xt", message: "hi", messageHash: "0xh", amount: "1",
    replyWindow: "300", nonce: "0xn", depositAddress: "0xd", state: "quoted", ip: "1.2.3.4",
    knockTokenHash: "abc", cartExpiry: new Date(Date.now() + 60_000),
  });
  const first = await transition(db, "0x01", ["quoted"], "finalized", { paymentMandateJson: "{}" });
  const second = await transition(db, "0x01", ["quoted"], "finalized");
  expect(first?.state).toBe("finalized");
  expect(first?.paymentMandateJson).toBe("{}");
  expect(second).toBeNull();
  expect(first?.replyCandidates).toEqual([]);
});

test("prepared is stored as text, so its JSON key order survives (A5)", async () => {
  const db = await createDb();
  const prepared = '{"z":1,"a":{"y":"2","b":[3]}}';
  await db.insert(knocks).values({
    id: "0x02", owner: "0xo", payer: "0xp", token: "0xt", message: "hi", messageHash: "0xh", amount: "1",
    replyWindow: "300", nonce: "0xn", depositAddress: "0xd", state: "quoted", ip: "1.2.3.4",
    knockTokenHash: "abc", cartExpiry: new Date(Date.now() + 60_000), prepared,
  });
  const row = await transition(db, "0x02", ["quoted"], "quoted");
  expect(row?.prepared).toBe(prepared);
});

import { migrate } from "drizzle-orm/pglite/migrator";
import { MIGRATIONS_DIR } from "../src/db";
import { authNonces, relays, sessions } from "../src/db/schema";

test("migrations create every table and run twice without error", async () => {
  const db = await createDb();
  await migrate(db as never, { migrationsFolder: MIGRATIONS_DIR });
  expect(await db.select().from(authNonces)).toEqual([]);
  expect(await db.select().from(sessions)).toEqual([]);
  expect(await db.select().from(relays)).toEqual([]);
});
