import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { hydrateTypedData } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { createDb, type Db } from "../src/db";
import { hspEvents } from "../src/db/schema";
import { McpHspClient } from "../src/hsp/client";
import { Standin } from "../src/hsp/standin";
import { HspError, isQuoteExpired } from "../src/hsp/types";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let standin: Standin;
let server: ReturnType<typeof Bun.serve>;
let db: Db;
let hsp: McpHspClient;
const payer = privateKeyToAccount(ANVIL_KEYS.payer);

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  standin = new Standin({ rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer });
  server = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  db = await createDb();
  hsp = new McpHspClient(`http://127.0.0.1:${server.port}/mcp`, "test-team", db);
});
afterAll(async () => {
  await hsp?.close();
  server?.stop(true);
  anvil?.stop();
});

test("getChainConfig parses the stand-in's answer", async () => {
  expect(await hsp.getChainConfig()).toEqual({ network: "standin-anvil", chainId: 31337, token: fx.token, decimals: 6, protocol: "eip3009", symbol: "USDC" });
});

test("order, prepare, finalize, submit and query, each logged with its knock ID", async () => {
  const cc = await hsp.getChainConfig();
  const knockId = `0x${"cd".repeat(32)}` as const;
  const order = await hsp.createOrder(
    { knockId, payTo: "0x00000000000000000000000000000000000000bB", amountUsdCents: 250n, cartExpiry: new Date(Date.now() + 60_000), chain: cc },
    { knockId },
  );
  const prepared = await hsp.preparePayment({ flowId: order.flowId, payer: payer.address, protocol: cc.protocol }, { knockId });
  expect(prepared.tokenTotalRaw).toBe(2_500_000n);
  const signature = await payer.signTypedData(hydrateTypedData(prepared.eip712) as never);
  const fin = await hsp.finalizePayment({ signature, prepared }, { knockId });
  expect(typeof fin.paymentMandateJson).toBe("string");
  expect((await hsp.submitPayment({ paymentMandateJson: fin.paymentMandateJson }, { knockId })).status).toBe("payment-submitted");
  expect(await hsp.queryPayment({ flowId: order.flowId }, { knockId })).toMatchObject({ status: "payment-safe", attributionVerified: true });

  const rows = (await db.select().from(hspEvents)).filter((r) => r.knockId === knockId);
  expect(rows.map((r) => r.tool)).toEqual(["create_order", "prepare_payment", "finalize_payment", "submit_payment", "query_payment"]);
  expect(rows.every((r) => r.error === null && r.response !== null)).toBe(true);
});

test("a tool error becomes HspError with its code, and is logged", async () => {
  standin.failNext("prepare_payment", 30043, "quote expired");
  const err = await hsp.preparePayment({ flowId: "flow-1", payer: payer.address, protocol: "eip3009" }).catch((e) => e);
  expect(err).toBeInstanceOf(HspError);
  expect(isQuoteExpired(err)).toBe(true);
  const last = (await db.select().from(hspEvents)).at(-1)!;
  expect(last).toMatchObject({ tool: "prepare_payment", error: "quote expired" });
});

test("an unreachable HSP throws a plain error (not HspError) and is logged", async () => {
  const dead = new McpHspClient("http://127.0.0.1:9/mcp", "test-team", db);
  const err = await dead.getChainConfig().catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(HspError);
  const last = (await db.select().from(hspEvents)).at(-1)!;
  expect(last.tool).toBe("get_chain_config");
  expect(last.error).not.toBeNull();
});

test("a plain-text tool error becomes HspError with a null code (A11)", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { WebStandardStreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js");
  const plain = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const s = new McpServer({ name: "plain", version: "0" });
      s.registerTool("get_chain_config", { description: "x", inputSchema: {} }, async () => ({
        isError: true, content: [{ type: "text" as const, text: "Internal gateway failure" }],
      }));
      const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await s.connect(t);
      return t.handleRequest(req);
    },
  });
  const c = new McpHspClient(`http://127.0.0.1:${plain.port}/mcp`, "test-team", db);
  const err = await c.getChainConfig().catch((e) => e);
  await c.close();
  plain.stop(true);
  expect(err).toBeInstanceOf(HspError);
  expect(err.message).toBe("Internal gateway failure");
  expect(err.code).toBeNull();
  expect(err.tool).toBe("get_chain_config");
  const last = (await db.select().from(hspEvents)).at(-1)!;
  expect(last).toMatchObject({ tool: "get_chain_config", error: "Internal gateway failure" });
});
