import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { depositAddress, knockBondAbi, knockIdOf, messageHash } from "@agent-knock/shared";
import { ANVIL_KEYS, MINT_ABI, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { KnockChainState, PaymentChain, TermsChain } from "../src/chain";
import { harness } from "./harness";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let pc: PaymentChain;
const relayer = privateKeyToAccount(ANVIL_KEYS.relayer).address;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  pc = new PaymentChain(31337, anvil.rpcUrl, fx.bond, fx.token, 6, ANVIL_KEYS.relayer);
});
afterAll(() => anvil?.stop());

test("concurrent sends go out one at a time; a revert fails only its own send", async () => {
  const results = await Promise.allSettled([
    pc.send("setTerms", [101n, 300n, true]),
    pc.send("setTerms", [0n, 300n, true]), // reverts in simulation: ZeroAmount
    pc.send("setTerms", [103n, 300n, true]),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(String((results[1] as PromiseRejectedResult).reason)).toContain("ZeroAmount");
  expect(await pc.pub.getTransactionCount({ address: relayer })).toBe(2);
  const terms = new TermsChain(31337, anvil.rpcUrl, fx.bond);
  expect(await terms.termsOf(relayer)).toEqual({ amountUsd: 103n, replyWindow: 300n, active: true });
});

test("reads: vault code hash, an unknown knock, balances and block time", async () => {
  expect(await pc.vaultCodeHash()).toBe(fx.vaultCodeHash);
  const id = knockIdOf({
    owner: relayer, payer: relayer, token: fx.token, amount: 1n, replyWindow: 60n,
    messageHash: messageHash("x"), nonce: `0x${"00".repeat(32)}`,
  });
  expect((await pc.readKnock(id)).state).toBe(KnockChainState.None);
  expect(await pc.balanceOf(relayer)).toBe(0n);
  expect(await pc.blockTime()).toBeGreaterThan(0n);
});

test("repliedLog reads from PAYMENT_FROM_BLOCK, not from block 0 (A6)", async () => {
  const owner = privateKeyToAccount(ANVIL_KEYS.owner);
  const payer = privateKeyToAccount(ANVIL_KEYS.payer).address;
  const p = {
    owner: owner.address, payer, token: fx.token, amount: 1_000_000n, replyWindow: 600n,
    messageHash: messageHash("a6"), nonce: `0x${"a6".repeat(32)}` as const,
  };
  const id = knockIdOf(p);
  const minter = createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS.deployer), chain: foundry, transport: http(anvil.rpcUrl) });
  const mintHash = await minter.writeContract({
    address: fx.token, abi: MINT_ABI, functionName: "mint", args: [depositAddress(fx.bond, fx.vaultCodeHash, id), p.amount],
  });
  await pc.pub.waitForTransactionReceipt({ hash: mintHash });
  await pc.send("open", [p.owner, p.payer, p.token, p.amount, p.replyWindow, p.messageHash, p.nonce]);
  const ownerWallet = createWalletClient({ account: owner, chain: foundry, transport: http(anvil.rpcUrl) });
  const rh = messageHash("thanks");
  const replyTx = await ownerWallet.writeContract({ address: fx.bond, abi: knockBondAbi, functionName: "reply", args: [id, rh] });
  const replyBlock = (await pc.pub.waitForTransactionReceipt({ hash: replyTx })).blockNumber;
  await pc.send("setTerms", [104n, 300n, true]); // one more block after the reply

  expect((await pc.repliedLog(id))?.replyHash).toBe(rh);
  const late = new PaymentChain(31337, anvil.rpcUrl, fx.bond, fx.token, 6, ANVIL_KEYS.relayer, replyBlock + 1n);
  expect(await late.repliedLog(id)).toBeNull();
});

test("shared relayer queue and the new reads", async () => {
  const h = await harness();
  try {
    const p = h.runtime.payment!;
    const t = h.runtime.terms!;
    // Same chain ID for terms and payment in the harness: one queue, so nonces cannot collide.
    expect(t.queue).toBe(p.queue);
    expect(await p.nonces(h.owner.address)).toBe(0n);
    expect(await t.nonces(h.owner.address)).toBe(0n);
    expect(await p.delegateOf(h.owner.address)).toBe("0x0000000000000000000000000000000000000000");
    expect(await p.recordOf(h.owner.address, h.payer.address)).toEqual({ replied: 0n, junked: 0n, expired: 0n });
  } finally {
    await h.stop();
  }
});
