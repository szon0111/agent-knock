import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, getAddress, http, verifyTypedData, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { PERMIT2_ADDRESS, hydrateTypedData, paymentTarget, permit2Abi, permit2NonceSlot, type TypedDataJson } from "../src";
import { ANVIL_KEYS, installPermit2Double, startAnvil, usePermit2Nonce, type Anvil } from "../src/testing";

setDefaultTimeout(60_000);

const payer = privateKeyToAccount(ANVIL_KEYS.payer);
const token: Address = "0x00000000000000000000000000000000000000aa";
const deposit: Address = "0x00000000000000000000000000000000000000dd";
const spender: Address = "0x00000000000000000000000000000000000000ee";

function permit2(nonce: string, withWitness = true): TypedDataJson {
  return {
    domain: { name: "Permit2", chainId: 31337, verifyingContract: PERMIT2_ADDRESS },
    types: withWitness
      ? {
          PermitWitnessTransferFrom: [
            { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
            { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }, { name: "witness", type: "Witness" },
          ],
          TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
          Witness: [{ name: "to", type: "address" }, { name: "validAfter", type: "uint256" }],
        }
      : {
          PermitTransferFrom: [
            { name: "permitted", type: "TokenPermissions" }, { name: "spender", type: "address" },
            { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
          ],
          TokenPermissions: [{ name: "token", type: "address" }, { name: "amount", type: "uint256" }],
        },
    primaryType: withWitness ? "PermitWitnessTransferFrom" : "PermitTransferFrom",
    message: {
      permitted: { token, amount: "1000000" }, spender, nonce, deadline: "1800000000",
      ...(withWitness ? { witness: { to: deposit, validAfter: "0" } } : {}),
    },
  };
}

let anvil: Anvil;
beforeAll(async () => { anvil = await startAnvil(); });
afterAll(() => anvil?.stop());

test("the canonical Permit2 address is checksummed", () => {
  expect(getAddress(PERMIT2_ADDRESS)).toBe(PERMIT2_ADDRESS);
});

test("paymentTarget reads a PermitWitnessTransferFrom", () => {
  const t = paymentTarget(permit2("7"));
  expect(t).toMatchObject({
    kind: "permit2", from: null, to: getAddress(deposit), value: 1_000_000n, token: getAddress(token), chainId: 31337,
    validAfter: 0n, validBefore: 1_800_000_000n, spender: getAddress(spender), verifyingContract: PERMIT2_ADDRESS,
  });
  expect(BigInt(t.nonce)).toBe(7n);
});

test("a hex nonce and a decimal nonce give the same target nonce", () => {
  expect(paymentTarget(permit2("0x10")).nonce).toBe(paymentTarget(permit2("16")).nonce);
});

test("a PermitTransferFrom without a witness is refused: it does not bind the recipient", () => {
  expect(() => paymentTarget(permit2("7", false))).toThrow("does not bind the recipient");
});

test("EIP-3009 still parses, as kind eip3009 with no spender", () => {
  const t = paymentTarget({
    domain: { name: "USD Coin", version: "2", chainId: 31337, verifyingContract: token },
    types: { TransferWithAuthorization: [] },
    primaryType: "TransferWithAuthorization",
    message: { from: payer.address, to: deposit, value: "5", validAfter: "0", validBefore: "9", nonce: `0x${"33".repeat(32)}` },
  });
  expect(t).toMatchObject({ kind: "eip3009", from: payer.address, spender: null, verifyingContract: getAddress(token) });
});

test("viem signs and verifies the hydrated Permit2 typed data", async () => {
  const data = hydrateTypedData(permit2("7"));
  const signature = await payer.signTypedData(data as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  expect(await verifyTypedData({ ...(data as any), address: payer.address, signature })).toBe(true);
});

test("the Permit2 double answers nonceBitmap at the canonical address", async () => {
  await installPermit2Double(anvil.rpcUrl);
  const pub = createPublicClient({ transport: http(anvil.rpcUrl) });
  expect((await pub.getCode({ address: PERMIT2_ADDRESS }))?.length).toBeGreaterThan(2);
  const nonce = 300n; // word 1, bit 44
  const { wordPos, bit } = permit2NonceSlot(nonce);
  expect([wordPos, bit]).toEqual([1n, 44n]);
  const read = () => pub.readContract({ address: PERMIT2_ADDRESS, abi: permit2Abi, functionName: "nonceBitmap", args: [payer.address, wordPos] });
  expect(await read()).toBe(0n);
  await usePermit2Nonce(anvil.rpcUrl, payer.address, nonce);
  expect(((await read()) >> bit) & 1n).toBe(1n);
});

// Amendment D2: read what is signed, not only what is in the message.
test("a message with witness.to whose types leave it out is refused", () => {
  const t = permit2("7");
  t.types.Witness = [{ name: "validAfter", type: "uint256" }];
  expect(() => paymentTarget(t)).toThrow("witness type has no address member \"to\"");
});

test("a witness.to typed as something other than address is refused", () => {
  const t = permit2("7");
  t.types.Witness = [{ name: "to", type: "bytes32" }, { name: "validAfter", type: "uint256" }];
  expect(() => paymentTarget(t)).toThrow("witness type has no address member \"to\"");
});

test("a PermitWitnessTransferFrom type without spender or deadline is refused", () => {
  const t = permit2("7");
  t.types.PermitWitnessTransferFrom = t.types.PermitWitnessTransferFrom!.filter((f) => f.name !== "spender");
  expect(() => paymentTarget(t)).toThrow("PermitWitnessTransferFrom type lacks \"spender\"");
});

test("a TokenPermissions type without amount is refused", () => {
  const t = permit2("7");
  t.types.TokenPermissions = [{ name: "token", type: "address" }];
  expect(() => paymentTarget(t)).toThrow("TokenPermissions type lacks \"amount\"");
});
