import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader } from "../src/chain";
import { SenderCheckError } from "../src/checks";
import type { KnockClient, KnockStatus, StartKnockResponse } from "../src/client";
import { SenderStopped, runKnock } from "../src/run";
import { KnockApiError } from "../src/client";
import { MESSAGE, owner, payer, stranger, transferJson, validResponse } from "./fixtures";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let reader: OnChainReader;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, 100n, 300n, true);
  reader = new OnChainReader({ paymentRpcUrl: anvil.rpcUrl, contract: fx.bond, termsRpcUrl: anvil.rpcUrl, termsContract: fx.bond });
});
afterAll(() => anvil?.stop());

class FakeClient implements KnockClient {
  calls: string[] = [];
  constructor(private r: StartKnockResponse) {}
  async startKnock() { this.calls.push("start"); return this.r; }
  async finalize() { this.calls.push("finalize"); return {}; }
  async submit() { this.calls.push("submit"); return { state: "submitted", hspStatus: null }; }
  async requote() { this.calls.push("requote"); return this.r; }
  async status(): Promise<KnockStatus> {
    this.calls.push("status");
    return { knockId: this.r.knockId, state: "held", hspStatus: "payment-safe", replyBy: null };
  }
}

const run = (client: KnockClient, answers: boolean[], prompts: string[]) =>
  runKnock({
    client, chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, owner: owner.address,
    message: MESSAGE, prompt: async (q) => { prompts.push(q); return answers.shift() ?? false; }, log: () => {}, pollMs: 1,
  });

test("a response for a different owner stops the agent before any prompt or signature", async () => {
  const client = new FakeClient(validResponse(fx, stranger.address));
  const prompts: string[] = [];
  const err = await run(client, [true, true], prompts).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect(prompts).toEqual([]);
  expect(client.calls).toEqual(["start"]);
});

test("declining to sign stops before finalize", async () => {
  const client = new FakeClient(validResponse(fx));
  const prompts: string[] = [];
  expect(await run(client, [false], prompts).catch((e) => e)).toBeInstanceOf(SenderStopped);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(owner.address);
  expect(prompts[0]).toContain(payer.address);
  expect(prompts[0]).toContain("1000000");
  expect(prompts[0]).toContain("1 USDC"); // A1: decimal amount with the token symbol, as well as raw units
  expect(client.calls).toEqual(["start"]);
});

test("declining to submit stops after finalize", async () => {
  const client = new FakeClient(validResponse(fx));
  expect(await run(client, [true, false], []).catch((e) => e)).toBeInstanceOf(SenderStopped);
  expect(client.calls).toEqual(["start", "finalize"]);
});

test("two yeses: start, finalize, submit, then status", async () => {
  const client = new FakeClient(validResponse(fx));
  const r = await run(client, [true, true], []);
  expect(client.calls).toEqual(["start", "finalize", "submit", "status"]);
  expect(r.status.state).toBe("held");
  expect(r.knockToken).toBe("tok");
});

test("a quote whose authorization lasts an hour is refused before any prompt or signature", async () => {
  const v = validResponse(fx);
  const hourAway = Math.floor(Date.now() / 1000) + 3600;
  const client = new FakeClient({ ...v, eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, hourAway) });
  const prompts: string[] = [];
  const err = await run(client, [true, true], prompts).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe("authorization_too_long");
  expect(prompts).toEqual([]);
});

/** First finalize says requote_required; requote returns a fresh quote that ends later. Clock is fake. */
class RequoteClient extends FakeClient {
  finalizedAt: number[] = [];
  constructor(private first: StartKnockResponse, private second: StartKnockResponse, private clock: { t: number }) {
    super(first);
  }
  override async finalize() {
    this.calls.push("finalize");
    this.finalizedAt.push(this.clock.t);
    if (this.finalizedAt.length === 1) throw new KnockApiError(409, "requote_required", "the quote expired");
    return {};
  }
  override async requote() { this.calls.push("requote"); return this.second; }
}

function requoteSetup(secondEndsAfterS: number) {
  const clock = { t: Date.now() };
  const v = validResponse(fx);
  const firstEnd = Math.floor(clock.t / 1000) + 300;
  const first = { ...v, eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, firstEnd) };
  const secondEnd = Math.floor(clock.t / 1000) + secondEndsAfterS;
  const second = {
    ...v, quoteExpiresAt: new Date(secondEnd * 1000).toISOString(),
    eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, secondEnd, `0x${"44".repeat(32)}`),
  };
  const client = new RequoteClient(first, second, clock);
  const opts = (prompts: string[], extra: Record<string, unknown> = {}) => ({
    client, chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, owner: owner.address,
    message: MESSAGE, prompt: async (q: string) => { prompts.push(q); return true; }, log: () => {}, pollMs: 1,
    now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; }, ...extra,
  });
  return { client, firstEnd, opts };
}

test("after a requote, the sender waits for the old authorization to lapse, then asks again and signs", async () => {
  const { client, firstEnd, opts } = requoteSetup(600);
  const prompts: string[] = [];
  const r = await runKnock(opts(prompts));
  expect(r.status.state).toBe("held");
  expect(client.calls).toEqual(["start", "finalize", "requote", "finalize", "submit", "status"]);
  expect(client.finalizedAt[1]! / 1000).toBeGreaterThan(firstEnd); // signed only after validBefore passed
  expect(prompts).toHaveLength(3); // sign, sign again, submit
  expect(prompts[0]).not.toContain("This replaces an expired payment authorization");
  expect(prompts[1]).toContain("This replaces an expired payment authorization");
});

test("if the old authorization does not lapse within the timeout, the sender stops", async () => {
  const { client, opts } = requoteSetup(600);
  const err = await runKnock(opts([], { prevAuthTimeoutMs: 60_000 })).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe("previous_authorization_live");
  expect(client.calls).toEqual(["start", "finalize", "requote"]);
});
