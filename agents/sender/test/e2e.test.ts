import { expect, setDefaultTimeout, test } from "bun:test";
import { createWalletClient, erc20Abi, http, keccak256, toBytes } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi } from "@agent-knock/shared";
import { harness } from "../../../server/test/harness";
import { hspEvents } from "../../../server/src/db/schema";
import { OnChainReader } from "../src/chain";
import { HttpKnockClient } from "../src/client";
import { runKnock } from "../src/run";

setDefaultTimeout(90_000);

test("sender agent → server → stand-in → deposit → poller opens → owner replies on-chain → sender sees it", async () => {
  const h = await harness();
  let driving = true;
  try {
    const client = new HttpKnockClient("http://knock.test", async (url, init) => h.app.request(url, init));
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
      message: "Hi! Can I book a table for two on Friday?",
      prompt: async (q) => { prompts.push(q); return true; },
      log: () => {}, pollMs: 50, maxPolls: 200,
    });
    driving = false;
    await driver;

    expect(result.status.state).toBe("held");
    expect(prompts).toHaveLength(2);

    // The owner replies directly on-chain (owner endpoints arrive in Plan 3).
    const payerBefore = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
    const ownerWallet = createWalletClient({ account: h.owner, chain: foundry, transport: http(h.anvil.rpcUrl) });
    const hash = await ownerWallet.writeContract({
      address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [result.knockId, keccak256(toBytes("Yes, see you Friday"))],
    });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();

    expect(await client.status(result.knockId, result.knockToken)).toMatchObject({ state: "replied", repliedBy: h.owner.address });
    const payerAfter = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
    expect(payerAfter - payerBefore).toBe(1_000_000n);

    const tools = (await h.db.select().from(hspEvents)).filter((e) => e.knockId === result.knockId).map((e) => e.tool);
    expect(tools).toEqual(expect.arrayContaining(["create_order", "prepare_payment", "finalize_payment", "submit_payment", "query_payment"]));
  } finally {
    driving = false;
    await h.stop();
  }
});
