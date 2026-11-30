import { expect, setDefaultTimeout, test } from "bun:test";
import { loadConfig } from "../src/config";
import { createDb } from "../src/db";
import type { HspClient } from "../src/hsp/types";
import { Runtime } from "../src/runtime";

setDefaultTimeout(60_000);

// Amendment D4: after the first failure, the readiness loop backs off to CONFIG_RETRY_MS (default 5 minutes).
const hsp = { getChainConfig: async () => { throw new Error("HTTP 403"); }, close: async () => undefined } as unknown as HspClient;

/** An injected clock: records each scheduled retry; `fire` runs the next one. */
function fakeTimer() {
  const scheduled: { fn: () => void; ms: number }[] = [];
  return {
    scheduled,
    set: (fn: () => void, ms: number) => { scheduled.push({ fn, ms }); return scheduled.length; },
    clear: () => {},
  };
}

async function runtimeWith(env: Record<string, string> = {}) {
  const rt = await Runtime.create(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team", ...env }), { db: await createDb(), hsp });
  let tries = 0;
  let readyOn = Infinity;
  rt.loadChainConfigOnce = async () => ++tries >= readyOn;
  return { rt, tries: () => tries, readyAfter: (n: number) => { readyOn = n; } };
}

test("CONFIG_RETRY_MS defaults to 300000", () => {
  expect(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x" }).configRetryMs).toBe(300_000);
  expect(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "x", CONFIG_RETRY_MS: "1234" }).configRetryMs).toBe(1234);
});

test("after the first failure the loop retries every 5 minutes, and stops once ready", async () => {
  const { rt, tries, readyAfter } = await runtimeWith();
  const t = fakeTimer();
  rt.startConfigLoop({ timer: t });
  await Bun.sleep(5);
  expect(tries()).toBe(1); // the first try is immediate
  expect(t.scheduled.map((s) => s.ms)).toEqual([300_000]);
  t.scheduled[0]!.fn();
  await Bun.sleep(5);
  expect(tries()).toBe(2);
  expect(t.scheduled.map((s) => s.ms)).toEqual([300_000, 300_000]);
  readyAfter(3);
  t.scheduled[1]!.fn();
  await Bun.sleep(5);
  expect(tries()).toBe(3);
  expect(t.scheduled).toHaveLength(2); // ready: nothing more is scheduled
  rt.stop();
});

test("CONFIG_RETRY_MS sets the retry interval", async () => {
  const { rt } = await runtimeWith({ CONFIG_RETRY_MS: "1234" });
  const t = fakeTimer();
  rt.startConfigLoop({ timer: t });
  await Bun.sleep(5);
  expect(t.scheduled.map((s) => s.ms)).toEqual([1234]);
  rt.stop();
});
