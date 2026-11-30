import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, encodeAbiParameters, hashTypedData, http, keccak256, type Hex } from "viem";
import { foundry } from "viem/chains";
import {
  depositAddress, faceAmount, hydrateTypedData, knockBondAbi, knockBondDomain, knockBondTypes,
  knockIdOf, messageHash, messageLength, paymentTarget, type KnockParams, type TypedDataJson,
} from "../src";
import { deployFixture, startAnvil, type Anvil, type Fixture } from "../src/testing";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let pub: ReturnType<typeof createPublicClient>;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
});
afterAll(() => anvil?.stop());

const p: KnockParams = {
  owner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  payer: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  token: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  amount: 1_000_000n,
  replyWindow: 300n,
  messageHash: messageHash("hello"),
  nonce: `0x${"11".repeat(32)}`,
};

test("knockIdOf matches the contract", async () => {
  const onChain = await pub.readContract({
    address: fx.bond, abi: knockBondAbi, functionName: "knockIdOf",
    args: [p.owner, p.payer, p.token, p.amount, p.replyWindow, p.messageHash, p.nonce],
  });
  expect(knockIdOf(p)).toBe(onChain);
});

test("depositAddress matches the contract", async () => {
  const id = knockIdOf(p);
  const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "depositAddress", args: [id] });
  expect(depositAddress(fx.bond, fx.vaultCodeHash, id)).toBe(onChain);
});

test("messageHash is keccak256 of the exact UTF-8 bytes", () => {
  const m = "  héllo 👋  ";
  expect(messageHash(m)).toBe(keccak256(new TextEncoder().encode(m)));
  expect(messageHash(m)).not.toBe(messageHash(m.trim()));
});

test("messageLength counts code points", () => {
  expect(messageLength("👋".repeat(2000))).toBe(2000);
  expect(messageLength("a".repeat(2001))).toBe(2001);
});

test("faceAmount converts cents and refuses fewer than 2 decimals", () => {
  expect(faceAmount(100n, 6)).toBe(1_000_000n);
  expect(faceAmount(1n, 2)).toBe(1n);
  expect(() => faceAmount(100n, 1)).toThrow("decimals");
});

test("the Reply digest matches the contract's hashTypedData", async () => {
  const id = knockIdOf(p);
  const rh = messageHash("thanks");
  const typehash = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "REPLY_TYPEHASH" });
  const structHash = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [typehash, id, rh]));
  const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "hashTypedData", args: [structHash] });
  const local = hashTypedData({
    domain: knockBondDomain(31337, fx.bond), types: knockBondTypes, primaryType: "Reply",
    message: { knockId: id, replyHash: rh },
  });
  expect(local).toBe(onChain);
});

test("hydrateTypedData turns JSON numbers into bigints; paymentTarget reads the transfer", () => {
  const json: TypedDataJson = {
    domain: { name: "USD Coin", version: "2", chainId: "31337", verifyingContract: p.token },
    types: {
      EIP712Domain: [{ name: "name", type: "string" }],
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from: p.payer, to: p.owner, value: "1000000", validAfter: "0", validBefore: "99", nonce: p.nonce },
  };
  const t = hydrateTypedData(json);
  expect(t.domain.chainId).toBe(31337);
  expect(t.message.value).toBe(1_000_000n);
  expect("EIP712Domain" in t.types).toBe(false);
  expect(paymentTarget(json)).toEqual({
    kind: "eip3009", from: p.payer, to: p.owner, value: 1_000_000n, token: p.token, chainId: 31337,
    validAfter: 0n, validBefore: 99n, nonce: p.nonce, spender: null, verifyingContract: p.token,
  });
  const noChain: TypedDataJson = { ...json, domain: { name: "USD Coin", version: "2", verifyingContract: p.token } };
  expect(paymentTarget(noChain).chainId).toBeNull();
  expect(() => paymentTarget({ ...json, primaryType: "PermitTransferFrom" })).toThrow("does not bind the recipient");
  expect(() => paymentTarget({ ...json, primaryType: "Permit" })).toThrow("unsupported");
});
