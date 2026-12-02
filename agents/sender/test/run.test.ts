import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader, type ChainReader } from "../src/chain";
import { SenderCheckError } from "../src/checks";
import type { KnockClient, KnockStatus, StartKnockResponse } from "../src/client";
import { SenderStopped, runKnock } from "../src/run";
import { KnockApiError } from "../src/client";
import { HSP_SPENDER, MESSAGE, owner, payer, permit2Json, stranger, transferJson, validResponse } from "./fixtures";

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

test("a quote whose authorization lasts two hours is refused before any prompt or signature", async () => {
  const v = validResponse(fx);
  const hourAway = Math.floor(Date.now() / 1000) + 7200;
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
  chainAtFinalize: number[] = [];
  constructor(
    private first: StartKnockResponse, private second: StartKnockResponse,
    private clock: { t: number }, private chainT: { t: number },
  ) {
    super(first);
  }
  override async finalize() {
    this.calls.push("finalize");
    this.finalizedAt.push(this.clock.t);
    this.chainAtFinalize.push(this.chainT.t);
    if (this.finalizedAt.length === 1) throw new KnockApiError(409, "requote_required", "the quote expired");
    return {};
  }
  chainAtRequote: number[] = [];
  override async requote() { this.calls.push("requote"); this.chainAtRequote.push(this.chainT.t); return this.second; }
}

function requoteSetup(
  secondEndsAfterS: number,
  o: { chainLagS?: number; used?: boolean; permit2?: boolean; unreadable?: ChainReader } = {},
) {
  const clock = { t: Date.now() };
  // Block time: starts chainLagS behind the local clock and advances with it.
  const chainT = { t: Math.floor(clock.t / 1000) - (o.chainLagS ?? 0) };
  const v = validResponse(fx);
  const firstEnd = Math.floor(clock.t / 1000) + 300;
  const first = { ...v, eip712: o.permit2 ? permit2Json(v.depositAddress, "1000000", fx.token, firstEnd, 3n) : transferJson(payer.address, v.depositAddress, "1000000", fx.token, firstEnd) };
  const secondEnd = Math.floor(clock.t / 1000) + secondEndsAfterS + (o.chainLagS ?? 0);
  const second = {
    ...v, quoteExpiresAt: new Date(secondEnd * 1000).toISOString(),
    eip712: o.permit2
      ? permit2Json(v.depositAddress, "1000000", fx.token, secondEnd, 4n)
      : transferJson(payer.address, v.depositAddress, "1000000", fx.token, secondEnd, `0x${"44".repeat(32)}`),
  };
  const client = new RequoteClient(first, second, clock, chainT);
  const usedQueries: string[] = [];
  const chain: ChainReader = {
    knockIdOf: (p) => reader.knockIdOf(p),
    depositAddress: (id) => reader.depositAddress(id),
    termsOf: (a) => reader.termsOf(a),
    decimals: (t) => reader.decimals(t),
    symbol: (t) => reader.symbol(t),
    blockTime: async () => BigInt(chainT.t),
    authorizationUsed: async (t, a, nonce) => {
      usedQueries.push(nonce);
      return o.unreadable ? o.unreadable.authorizationUsed(t, a, nonce) : o.used ?? false;
    },
    hasCode: async () => true,
    allowance: async () => 10n ** 30n,
    permit2NonceUsed: async (owner, nonce) => {
      usedQueries.push(`permit2:${nonce}`);
      return o.unreadable ? o.unreadable.permit2NonceUsed(owner, nonce) : o.used ?? false;
    },
  };
  const opts = (prompts: string[], extra: Record<string, unknown> = {}) => ({
    client, chain, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token, permit2Spender: HSP_SPENDER }, owner: owner.address,
    message: MESSAGE, prompt: async (q: string) => { prompts.push(q); return true; }, log: () => {}, pollMs: 1,
    now: () => clock.t, sleep: async (ms: number) => { clock.t += ms; chainT.t += Math.floor(ms / 1000); }, ...extra,
  });
  return { client, firstEnd, opts, usedQueries };
}

test("after a requote, the sender waits for the old authorization to lapse, then asks again and signs", async () => {
  const { client, firstEnd, opts } = requoteSetup(600);
  const prompts: string[] = [];
  const r = await runKnock(opts(prompts));
  expect(r.status.state).toBe("held");
  expect(client.calls).toEqual(["start", "finalize", "requote", "finalize", "submit", "status"]);
  expect(client.chainAtFinalize[1]!).toBeGreaterThan(firstEnd + 60); // signed only after block time passed validBefore + 60 s
  expect(client.chainAtRequote[0]!).toBeGreaterThan(firstEnd + 60); // requoted only after the old authorization lapsed, so the new quote is fresh
  expect(prompts).toHaveLength(3); // sign, sign again, submit
  expect(prompts[0]).not.toContain("This replaces an expired payment authorization");
  expect(prompts[1]).toContain("This replaces an expired payment authorization");
});

test("if the old authorization does not lapse within the timeout, the sender stops", async () => {
  const { client, opts } = requoteSetup(600);
  const err = await runKnock(opts([], { prevAuthTimeoutMs: 60_000 })).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe("previous_authorization_live");
  expect(client.calls).toEqual(["start", "finalize"]); // no requote while the old authorization is live
});

test("the wait uses block time: a local clock past validBefore is not enough", async () => {
  // The chain runs 200 s behind the local clock.
  const { client, firstEnd, opts } = requoteSetup(600, { chainLagS: 200 });
  const r = await runKnock(opts([]));
  expect(r.status.state).toBe("held");
  expect(client.finalizedAt[1]! / 1000).toBeGreaterThan(firstEnd + 200); // local clock went well past validBefore
  expect(client.chainAtFinalize[1]!).toBeGreaterThan(firstEnd + 60);
});

test("block time short of validBefore + 60 s within the timeout: no second signature", async () => {
  const { client, opts } = requoteSetup(600, { chainLagS: 200 });
  // 7 minutes: the local clock passes validBefore (5 min away), block time does not reach validBefore + 60 s.
  const err = await runKnock(opts([], { prevAuthTimeoutMs: 420_000 })).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("previous_authorization_live");
  expect(client.calls).toEqual(["start", "finalize"]); // no requote while the old authorization is live
});

test("if the old authorization was already used, the sender stops and does not sign again", async () => {
  const { client, opts, usedQueries } = requoteSetup(600, { used: true });
  const prompts: string[] = [];
  const err = await runKnock(opts(prompts)).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("previous_authorization_used");
  expect(usedQueries).toEqual([`0x${"33".repeat(32)}`]);
  expect(client.calls).toEqual(["start", "finalize"]); // stops before requoting: the first payment went through
  expect(prompts).toHaveLength(1);
});

test("Permit2: after a requote the sender waits for the old deadline to lapse, then asks again and signs", async () => {
  const { client, firstEnd, opts, usedQueries } = requoteSetup(600, { permit2: true });
  const prompts: string[] = [];
  const r = await runKnock(opts(prompts));
  expect(r.status.state).toBe("held");
  expect(client.chainAtRequote[0]!).toBeGreaterThan(firstEnd + 60);
  expect(usedQueries).toContain("permit2:3");
  expect(prompts[0]).toContain("Permit2 spender");
});

test("Permit2: if the old nonce was used, the sender stops before requoting", async () => {
  const { client, opts } = requoteSetup(600, { permit2: true, used: true });
  const err = await runKnock(opts([])).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("previous_authorization_used");
  expect(client.calls).toEqual(["start", "finalize"]);
});

// Security finding (fail-open): a failed read of the old authorization's state must block re-signing.
/** A real OnChainReader whose payment RPC does not answer, so every read throws. */
const deadRpc = () => new OnChainReader({ paymentRpcUrl: "http://127.0.0.1:1", contract: fx.bond, termsRpcUrl: "http://127.0.0.1:1", termsContract: fx.bond });

test("Permit2: if the old nonce cannot be read, the sender stops and does not sign again", async () => {
  const { client, opts } = requoteSetup(600, { permit2: true, unreadable: deadRpc() });
  const prompts: string[] = [];
  const err = await runKnock(opts(prompts)).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe("previous_authorization_unknown");
  expect(client.calls).toEqual(["start", "finalize"]); // one signature only, no requote
  expect(prompts).toHaveLength(1);
});

test("EIP-3009: if authorizationState cannot be read because the RPC fails, the sender stops", async () => {
  const { client, opts } = requoteSetup(600, { unreadable: deadRpc() });
  const err = await runKnock(opts([])).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("previous_authorization_unknown");
  expect(client.calls).toEqual(["start", "finalize"]);
});

test("OnChainReader: a token without authorizationState gives null; an RPC failure throws", async () => {
  expect(await reader.authorizationUsed(fx.token, payer.address, `0x${"33".repeat(32)}`)).toBeNull();
  await expect(deadRpc().authorizationUsed(fx.token, payer.address, `0x${"33".repeat(32)}`)).rejects.toThrow();
});

test("after submit, the receipt link is logged once, before the wait for the outcome", async () => {
  const client = new FakeClient(validResponse(fx));
  const lines: string[] = [];
  await runKnock({
    client, chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, owner: owner.address,
    message: MESSAGE, prompt: async () => true, log: (l) => lines.push(`${l} @${client.calls.length}`), pollMs: 1,
    receiptUrl: (id, token) => `https://srv.example/k/${id}#t=${token}`,
  });
  const receipt = lines.filter((l) => l.startsWith("receipt: "));
  expect(receipt.length).toBe(1);
  expect(receipt[0]).toContain(`https://srv.example/k/${validResponse(fx).knockId}#t=tok`);
  expect(receipt[0]).toEndWith(`@${client.calls.indexOf("submit") + 1}`); // logged right after submit, before status
});

test("waitForOutcome keeps polling after held until the outcome, and logs the reply", async () => {
  const states: KnockStatus[] = [
    { knockId: validResponse(fx).knockId, state: "held", hspStatus: "payment-safe", replyBy: null },
    { knockId: validResponse(fx).knockId, state: "held", hspStatus: "payment-safe", replyBy: null },
    { knockId: validResponse(fx).knockId, state: "replied", hspStatus: "payment-safe", replyBy: null, replyText: "Yes, 7 pm works.", repliedBy: "0xagent" },
  ];
  class Seq extends FakeClient {
    async status(): Promise<KnockStatus> { this.calls.push("status"); return states.shift() ?? states[states.length - 1]!; }
  }
  const client = new Seq(validResponse(fx));
  const lines: string[] = [];
  const r = await runKnock({
    client, chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, owner: owner.address,
    message: MESSAGE, prompt: async () => true, log: (l) => lines.push(l), pollMs: 1, waitForOutcome: true,
  });
  expect(r.status.state).toBe("replied");
  expect(lines.some((l) => l.includes("Yes, 7 pm works."))).toBe(true);
});

test("without waitForOutcome the run returns at held, as before", async () => {
  const client = new FakeClient(validResponse(fx));
  const r = await run(client, [true, true], []);
  expect(r.status.state).toBe("held");
});

test("a reply with terminal control characters is printed with them replaced", async () => {
  const esc = "\u001b[2J\u001b]0;pwned\u0007Hello\u009bX\nline two";
  class Replied extends FakeClient {
    async status(): Promise<KnockStatus> {
      this.calls.push("status");
      return { knockId: validResponse(fx).knockId, state: "replied", hspStatus: "payment-safe", replyBy: null, replyText: esc };
    }
  }
  const lines: string[] = [];
  await runKnock({
    client: new Replied(validResponse(fx)), chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337, token: fx.token },
    owner: owner.address, message: MESSAGE, prompt: async () => true, log: (l) => lines.push(l), pollMs: 1,
  });
  const reply = lines.find((l) => l.startsWith("reply: "))!;
  expect(reply).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  expect(reply).toContain("Hello");
  expect(reply).toContain("\nline two");
});
