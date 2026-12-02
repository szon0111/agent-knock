import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createWalletClient, erc20Abi, http, maxUint256 } from "viem";
import { foundry } from "viem/chains";
import { PERMIT2_ADDRESS } from "@agent-knock/shared";
import {
  ANVIL_KEYS, deployFixture, installPermit2Double, ownerSetTerms, startAnvil, usePermit2Nonce, type Anvil, type Fixture,
} from "@agent-knock/shared/testing";
import { OnChainReader, type ChainReader } from "../src/chain";
import { SenderCheckError, checkStart } from "../src/checks";
import type { StartKnockResponse } from "../src/client";
import { HSP_SPENDER, MESSAGE, owner, payer, permit2Json, validPermit2Response } from "./fixtures";

setDefaultTimeout(60_000);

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

/** The Permit2 spender is pinned to HSP_SPENDER by default (amendment D1); null leaves it unpinned. */
const ctx = (chain: ChainReader = reader, spender: `0x${string}` | null = HSP_SPENDER) => ({
  owner: owner.address, payer: payer.address, message: MESSAGE, chain,
  pinned: { contract: fx.bond, chainId: 31337, token: fx.token, ...(spender ? { permit2Spender: spender } : {}) },
});

async function failsWith(r: StartKnockResponse, check: string, chain?: ChainReader, spender?: `0x${string}` | null) {
  const err = await checkStart(r, ctx(chain, spender)).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe(check);
}

async function approvePermit2() {
  const wallet = createWalletClient({ account: payer, chain: foundry, transport: http(anvil.rpcUrl) });
  await wallet.writeContract({ address: fx.token, abi: erc20Abi, functionName: "approve", args: [PERMIT2_ADDRESS, maxUint256] });
}

test("Permit2 is refused when there is no Permit2 code on the pinned chain", async () => {
  await failsWith(validPermit2Response(fx), "permit2_missing");
});

test("Permit2 is refused before the payer has approved Permit2", async () => {
  await installPermit2Double(anvil.rpcUrl);
  await failsWith(validPermit2Response(fx), "permit2_not_approved");
});

test("a valid Permit2 quote passes once Permit2 is approved", async () => {
  await approvePermit2();
  await checkStart(validPermit2Response(fx), ctx());
});

test("a Permit2 domain that is not the canonical address is refused", async () => {
  const v = validPermit2Response(fx);
  await failsWith({ ...v, eip712: { ...v.eip712, domain: { ...v.eip712.domain, verifyingContract: fx.bond } } }, "permit2_domain");
});

test("the Permit2 recipient (witness.to), token and amount are checked like EIP-3009's", async () => {
  const v = validPermit2Response(fx);
  await failsWith({ ...v, eip712: permit2Json(fx.bond, "1000000", fx.token) }, "eip712_recipient");
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000001", fx.token) }, "eip712_value");
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000000", fx.bond) }, "eip712_token");
});

test("a Permit2 deadline past the bounds is refused", async () => {
  const v = validPermit2Response(fx);
  const hourAway = Math.floor(Date.now() / 1000) + 7200;
  await failsWith({ ...v, eip712: permit2Json(v.depositAddress, "1000000", fx.token, hourAway) }, "authorization_too_long");
});

test("a pinned Permit2 spender must match", async () => {
  await failsWith(validPermit2Response(fx), "permit2_spender", reader, "0x00000000000000000000000000000000000000ff");
});

// Amendment D1 (replaces "unpinned spender is shown in the prompt"): Permit2 does not enforce
// witness.to; the spender chooses where the tokens go. So an unpinned spender is refused.
test("an unpinned Permit2 spender is refused", async () => {
  await failsWith(validPermit2Response(fx), "permit2_spender_unpinned", reader, null);
});

test("OnChainReader reads the Permit2 nonce bitmap", async () => {
  expect(await reader.permit2NonceUsed(payer.address, 300n)).toBe(false);
  await usePermit2Nonce(anvil.rpcUrl, payer.address, 300n);
  expect(await reader.permit2NonceUsed(payer.address, 300n)).toBe(true);
});
