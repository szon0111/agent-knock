import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPublicClient, erc20Abi, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { hydrateTypedData } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { cartMandate } from "../src/hsp/fields";
import { Standin } from "../src/hsp/standin";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let standin: Standin;
let server: ReturnType<typeof Bun.serve>;
let client: Client;
const payer = privateKeyToAccount(ANVIL_KEYS.payer);
const payTo = "0x00000000000000000000000000000000000000aa";

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: r.isError === true, body: JSON.parse(text) };
}

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  standin = new Standin({ rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer });
  server = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
});
afterAll(async () => {
  await client?.close();
  server?.stop(true);
  anvil?.stop();
});

async function newOrder(merchant = "test-team") {
  const cart = cartMandate({
    knockId: `0x${"ab".repeat(32)}`, payTo, amountUsdCents: 100n, cartExpiry: new Date(Date.now() + 1_800_000),
    chain: { network: "standin-anvil", chainId: 31337, token: fx.token, decimals: 6, protocol: "eip3009", symbol: "USDC" },
  });
  return (await call("create_order", { merchant_name: merchant, pay_to: payTo, cart_mandate: cart })).body.flow_id as string;
}

test("lists the eight HSP tool names", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  expect(names).toEqual([
    "create_order", "estimate_fee", "finalize_payment", "get_chain_config",
    "get_order", "prepare_payment", "query_payment", "submit_payment",
  ]);
});

test("get_chain_config names the token and its decimals", async () => {
  const { body } = await call("get_chain_config", {});
  expect(body.networks).toEqual([expect.objectContaining({ chain_id: 31337, name: "standin-anvil" })]);
  expect(body.tokens).toEqual([expect.objectContaining({ chain_id: 31337, address: fx.token, decimals: 6, payment_protocol: "eip3009", symbol: "USDC" })]);
});

test("happy path: prepare, sign, finalize, submit, query; the token reaches pay_to", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer: payer.address, protocol: "eip3009" })).body;
  expect(prep.token_total_raw).toBe("1000000");
  const signature = await payer.signTypedData(hydrateTypedData(prep.eip712) as never);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(false);
  const sub = await call("submit_payment", { payment_mandate_json: fin.body.payment_mandate_json });
  expect(sub.body.data.status).toBe("payment-submitted");
  const q = await call("query_payment", { flow_id: flowId, expected_merchant_name: "test-team" });
  expect(q.body).toMatchObject({ status: "payment-safe", attribution_verified: true });
  const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
  expect(await pub.readContract({ address: fx.token, abi: erc20Abi, functionName: "balanceOf", args: [payTo] })).toBe(1_000_000n);
});

test("an expired quote is refused with code 30043", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer: payer.address, protocol: "eip3009" })).body;
  const signature = await payer.signTypedData(hydrateTypedData(prep.eip712) as never);
  standin.expireQuote(flowId);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(true);
  expect(fin.body.code).toBe(30043);
});

test("a signature from someone else is refused", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer: payer.address, protocol: "eip3009" })).body;
  const stranger = privateKeyToAccount(ANVIL_KEYS.stranger);
  const signature = await stranger.signTypedData(hydrateTypedData(prep.eip712) as never);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(true);
  expect(fin.body.code).toBe(40001);
});

test("attribution is false for a different merchant name; setStatus and failNext work", async () => {
  const flowId = await newOrder("someone-else");
  const q = await call("query_payment", { flow_id: flowId, expected_merchant_name: "test-team" });
  expect(q.body.attribution_verified).toBe(false);
  standin.setStatus(flowId, "payment-timeout");
  expect((await call("query_payment", { flow_id: flowId, expected_merchant_name: "someone-else" })).body.status).toBe("payment-timeout");
  standin.failNext("get_order", 50300, "busy");
  const r = await call("get_order", { flow_id: flowId });
  expect(r).toEqual({ isError: true, body: { code: 50300, message: "busy" } });
});
