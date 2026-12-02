import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { erc20Abi } from "viem";
import { bearer, harness, json, knockRow, ownerJson, signIn, signQuote, type Harness } from "./harness";

setDefaultTimeout(90_000);

let h: Harness;
let n = 0;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); });
afterAll(async () => { await h?.stop(); });

const start = async (stakeUsd?: unknown) => {
  const res = await h.request(`/i/${h.owner.address}/knocks`, json({ message: `stake knock ${++n}`, payer: h.payer.address, ...(stakeUsd === undefined ? {} : { stakeUsd }) }, { "fly-client-ip": `198.51.100.${150 + n}` }));
  return { res, body: (await res.json()) as any };
};

test("without a stake nothing changes: the amount is the terms' floor", async () => {
  const { res, body } = await start();
  expect(res.status).toBe(201);
  expect(body.amount).toBe("1000000"); // 1.00 USD in 6-decimal units
  expect(body.floorAmount).toBe("1000000");
  expect((await knockRow(h, body.knockId)).floorUsd).toBe("100");
});

test("a stake above the floor sets the deposit, the HSP order and the knock ID", async () => {
  const { res, body } = await start(500);
  expect(res.status).toBe(201);
  expect(body.amount).toBe("5000000");
  expect(body.floorAmount).toBe("1000000");
  const order = h.standin.calls.filter((c) => c.tool === "create_order").at(-1)!;
  expect(JSON.stringify(order.args)).toContain("5.00");
  const onchainId = await h.pub.readContract({
    address: h.fx.bond, abi: (await import("@agent-knock/shared")).knockBondAbi, functionName: "knockIdOf",
    args: [body.owner, body.payer, body.token, 5000000n, BigInt(body.replyWindow), body.messageHash, body.nonce],
  });
  expect(onchainId).toBe(body.knockId);
});

test("a stake below the floor, above the cap, or not a whole number of cents is refused", async () => {
  for (const bad of [99, 0, -5, 10001, 5001, 1.5, "500"]) {
    const { res, body } = await start(bad);
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_stake");
  }
});

test("junk forfeits the whole stake to the owner; the inbox shows the floor next to the amount", async () => {
  const { body } = await start(300);
  const sig = await signQuote(h, body);
  await h.request(`/knocks/${body.knockId}/finalize`, json({ signature: sig }, bearer(body.knockToken)));
  await h.request(`/knocks/${body.knockId}/submit`, json({}, bearer(body.knockToken)));
  await h.runtime.jobs.pollOnce();
  expect((await knockRow(h, body.knockId)).state).toBe("held");
  const session = await signIn(h);
  const inbox = (await (await h.request("/inbox", { headers: { ...session, accept: "application/json" } })).json()) as any;
  const card = inbox.knocks.find((k: any) => k.knockId === body.knockId);
  expect(card).toMatchObject({ amount: "3000000", floorAmount: "1000000" });

  const before = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.owner.address] });
  const { signJunkForTest } = await import("./stakeHelpers");
  const junk = await h.request(`/knocks/${body.knockId}/junk`, ownerJson(await signJunkForTest(h, body.knockId), session));
  expect(junk.status).toBe(200);
  const after = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.owner.address] });
  expect(after - before).toBe(3000000n);
});
