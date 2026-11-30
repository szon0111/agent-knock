import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader } from "../src/chain";
import { SenderCheckError } from "../src/checks";
import type { KnockClient, KnockStatus, StartKnockResponse } from "../src/client";
import { SenderStopped, runKnock } from "../src/run";
import { MESSAGE, owner, payer, stranger, validResponse } from "./fixtures";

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
