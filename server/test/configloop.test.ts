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
  // Stands in for a blocked HSP: each failed try leaves the reason a real one would.
  rt.loadChainConfigOnce = async () => {
    if (++tries >= readyOn) return true;
    (rt as unknown as { notReadyReason: string }).notReadyReason = "hsp_unreachable";
    return false;
  };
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

// Final review, Important 3: the 5-minute back-off is for a blocked HSP only. Any other failure
// (here a payment RPC that does not answer at boot) keeps the short retry.
test("a failure other than hsp_unreachable retries after 10 seconds, not 5 minutes", async () => {
  const okHsp = {
    getChainConfig: async () => ({ network: "n", chainId: 133, token: "0x0000000000000000000000000000000000000abc", decimals: 6, protocol: "eip3009" }),
    close: async () => undefined,
  } as unknown as HspClient;
  const rt = await Runtime.create(loadConfig({
    HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team",
    TERMS_CHAIN_ID: "133", TERMS_RPC_URL: "http://127.0.0.1:1", TERMS_CONTRACT: "0x00000000000000000000000000000000000000b1",
    PAYMENT_RPC_URL: "http://127.0.0.1:1", PAYMENT_CONTRACT: "0x00000000000000000000000000000000000000b1",
    RELAYER_PRIVATE_KEY: `0x${"11".repeat(32)}`,
  }), { db: await createDb(), hsp: okHsp });
  const t = fakeTimer();
  rt.startConfigLoop({ timer: t });
  const until = Date.now() + 15_000;
  while (t.scheduled.length === 0 && Date.now() < until) await Bun.sleep(20);
  expect(rt.notReadyReason).toBe("payment_rpc_unreachable");
  expect(t.scheduled.map((s) => s.ms)).toEqual([10_000]);
  rt.stop();
});

test("hsp_unreachable from a real failing get_chain_config uses the 5-minute back-off", async () => {
  const rt = await Runtime.create(loadConfig({ HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team" }), { db: await createDb(), hsp });
  const t = fakeTimer();
  rt.startConfigLoop({ timer: t });
  const until = Date.now() + 15_000;
  while (t.scheduled.length === 0 && Date.now() < until) await Bun.sleep(20);
  expect(rt.notReadyReason).toBe("hsp_unreachable");
  expect(t.scheduled.map((s) => s.ms)).toEqual([300_000]);
  rt.stop();
});
