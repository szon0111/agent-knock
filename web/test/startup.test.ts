import { expect, test } from "bun:test";
import { settleWithin } from "../src/startup";

test("settleWithin returns when the work finishes first", async () => {
  const t0 = Date.now();
  await settleWithin(Promise.resolve("done"), 1000);
  expect(Date.now() - t0).toBeLessThan(200);
});

test("settleWithin stops waiting after the limit when the work hangs", async () => {
  const t0 = Date.now();
  await settleWithin(new Promise(() => {}), 100);
  expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
  expect(Date.now() - t0).toBeLessThan(500);
});

test("settleWithin never throws when the work fails", async () => {
  await settleWithin(Promise.reject(new Error("wallet refused")), 100);
});
