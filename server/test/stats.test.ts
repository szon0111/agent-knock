import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { harness, startKnock, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

let h: Harness;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); });
afterAll(async () => { await h?.stop(); });

test("stats count only delivered knocks, and list the latest five with receipt fields and no message", async () => {
  const empty = (await (await h.request("/api/stats")).json()) as any;
  expect(empty).toMatchObject({ settled: 0, refunded: 0, forfeited: 0, held: 0, latest: [] });

  const a = await submittedKnock(h, "stats secret message A");
  const b = await submittedKnock(h, "stats secret message B");
  await h.runtime.jobs.pollOnce();
  await startKnock(h, "never paid", "198.51.100.90"); // not delivered: not counted

  const s = (await (await h.request("/api/stats")).json()) as any;
  expect(s).toMatchObject({ settled: 2, refunded: 0, forfeited: 0, held: 2, hspMode: "standin" });
  expect(s.latest.map((k: any) => k.knockId)).toEqual([b.knockId, a.knockId]);
  expect(s.latest[0]).toMatchObject({ state: "held", attributionVerified: true });
  expect(typeof s.latest[0].settleSeconds).toBe("number");
  expect(s.latest[0].amount).toBe("1000000");
  const text = JSON.stringify(s);
  expect(text).not.toContain("secret message");
  expect(text).not.toContain("payer");
});
