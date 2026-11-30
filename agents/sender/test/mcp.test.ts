import { expect, setDefaultTimeout, test } from "bun:test";
import { harness } from "../../../server/test/harness";
import { OnChainReader } from "../src/chain";
import { HttpKnockClient, KnockApiError } from "../src/client";
import { McpKnockClient } from "../src/mcpClient";
import { runKnock } from "../src/run";

setDefaultTimeout(90_000);

test("startKnock over MCP returns the same fields as over HTTP", async () => {
  const h = await harness();
  const mcp = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  try {
    const viaHttp = await new HttpKnockClient("http://knock.test", async (u, i) => h.app.request(u, i))
      .startKnock({ owner: h.owner.address, message: "http", payer: h.payer.address });
    const viaMcp = await mcp.startKnock({ owner: h.owner.address, message: "mcp", payer: h.payer.address });
    expect(Object.keys(viaMcp).sort()).toEqual(Object.keys(viaHttp).sort());
    expect(viaMcp.depositAddress).not.toBe(viaHttp.depositAddress); // a fresh nonce per knock
    expect(viaMcp.contract).toBe(viaHttp.contract);
  } finally {
    await mcp.close();
    await h.stop();
  }
});

test("an MCP tool error becomes a KnockApiError with the server's status and code", async () => {
  const h = await harness();
  const mcp = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  try {
    const r = await mcp.startKnock({ owner: h.owner.address, message: "x", payer: h.payer.address });
    const err = await mcp.submit(r.knockId, "wrong-token").catch((e) => e);
    expect(err).toBeInstanceOf(KnockApiError);
    expect((err as KnockApiError).status).toBe(401);
    expect((err as KnockApiError).code).toBe("unauthorized");
  } finally {
    await mcp.close();
    await h.stop();
  }
});

test("sender agent over MCP → server → stand-in → deposit → poller opens → held", async () => {
  const h = await harness();
  const client = new McpKnockClient("http://knock.test/mcp", async (u, i) => h.app.request(u, i));
  let driving = true;
  try {
    const chain = new OnChainReader({ paymentRpcUrl: h.anvil.rpcUrl, contract: h.fx.bond, termsRpcUrl: h.anvil.rpcUrl, termsContract: h.fx.bond });
    const prompts: string[] = [];
    const driver = (async () => {
      while (driving) {
        await h.runtime.jobs.pollOnce();
        await Bun.sleep(50);
      }
    })();
    const result = await runKnock({
      client, chain, account: h.payer, pinned: { contract: h.fx.bond, chainId: 31337, token: h.fx.token }, owner: h.owner.address,
      message: "Hi over MCP! Is the shop open on Sunday?",
      prompt: async (q) => { prompts.push(q); return true; },
      log: () => {}, pollMs: 50, maxPolls: 200,
    });
    driving = false;
    await driver;
    expect(result.status.state).toBe("held");
    expect(prompts).toHaveLength(2);
  } finally {
    driving = false;
    await client.close();
    await h.stop();
  }
});
