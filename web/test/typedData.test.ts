import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPublicClient, createWalletClient, hashStruct, hashTypedData, http, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { knockBondAbi } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import {
  deadlineIn, junkTypedData, replyTypedData, setDelegateTypedData, setTermsTypedData, ZERO_ADDRESS,
} from "../src/sign/typedData";

let anvil: Anvil;
let fx: Fixture;
const owner = privateKeyToAccount(ANVIL_KEYS.owner);
const delegate = privateKeyToAccount(ANVIL_KEYS.stranger);

function clients() {
  const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
  const relayer = createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS.relayer), chain: foundry, transport: http(anvil.rpcUrl) });
  return { pub, relayer };
}

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
});
afterAll(() => anvil?.stop());

describe("EIP-712 builders match KnockBond", () => {
  test("SetTerms signed by the page is accepted by setTermsBySig", async () => {
    const { pub, relayer } = clients();
    const nonce = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "nonces", args: [owner.address] });
    const td = setTermsTypedData({
      chainId: anvil.chainId, contract: fx.bond, owner: owner.address,
      amountUsd: 100n, replyWindow: 300n, active: true, nonce, deadline: deadlineIn(600),
    });
    const sig = await owner.signTypedData(td);
    const hash = await relayer.writeContract({
      address: fx.bond, abi: knockBondAbi, functionName: "setTermsBySig",
      args: [owner.address, 100n, 300n, true, td.message.deadline, sig],
    });
    await pub.waitForTransactionReceipt({ hash });
    const terms = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "termsOf", args: [owner.address] });
    expect(terms).toEqual([100n, 300n, true]);
  });

  test("SetDelegate on, then off with the zero address, is accepted by setDelegateBySig", async () => {
    const { pub, relayer } = clients();
    for (const d of [delegate.address, ZERO_ADDRESS]) {
      const nonce = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "nonces", args: [owner.address] });
      const td = setDelegateTypedData({
        chainId: anvil.chainId, contract: fx.bond, owner: owner.address, delegate: d, nonce, deadline: deadlineIn(600),
      });
      const sig = await owner.signTypedData(td);
      const hash = await relayer.writeContract({
        address: fx.bond, abi: knockBondAbi, functionName: "setDelegateBySig",
        args: [owner.address, d, td.message.deadline, sig],
      });
      await pub.waitForTransactionReceipt({ hash });
      const now = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "delegateOf", args: [owner.address] });
      expect(now).toBe(d);
    }
  });

  test("Reply and Junk digests equal the contract's hashTypedData", async () => {
    const { pub } = clients();
    const knockId = keccak256(toBytes("knock")) as Hex;
    for (const td of [
      replyTypedData({ chainId: anvil.chainId, contract: fx.bond, knockId, text: "thanks" }),
      junkTypedData({ chainId: anvil.chainId, contract: fx.bond, knockId }),
    ]) {
      const structHash = hashStruct({ data: td.message, primaryType: td.primaryType, types: td.types } as never);
      const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "hashTypedData", args: [structHash] });
      expect(onChain).toBe(hashTypedData(td as never));
    }
  });

  test("replyTypedData keeps the text byte for byte", () => {
    const text = "  hi 👋\nsecond line  ";
    const td = replyTypedData({ chainId: 1, contract: fx.bond, knockId: `0x${"11".repeat(32)}`, text });
    expect(td.message.replyHash).toBe(keccak256(toBytes(text)));
    expect(td.message.replyHash).not.toBe(keccak256(toBytes(text.trim())));
  });

  test("deadlineIn adds seconds to the current time", () => {
    expect(deadlineIn(600, 1_000_000)).toBe(1600n);
    expect(deadlineIn(600, 1_000_999)).toBe(1600n);
  });
});
