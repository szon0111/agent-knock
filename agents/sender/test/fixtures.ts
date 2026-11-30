import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { depositAddress, knockIdOf, messageHash, type TypedDataJson } from "@agent-knock/shared";
import { ANVIL_KEYS, type Fixture } from "@agent-knock/shared/testing";
import type { StartKnockResponse } from "../src/client";

export const MESSAGE = "Hello, can we talk?";
export const owner = privateKeyToAccount(ANVIL_KEYS.owner);
export const payer = privateKeyToAccount(ANVIL_KEYS.payer);
export const stranger = privateKeyToAccount(ANVIL_KEYS.stranger);

/** Quotes in the fixtures expire 5 minutes from now; their authorization ends then too. */
export const quoteEnd = () => Math.floor(Date.now() / 1000) + 300;

export function transferJson(
  from: Address, to: Address, value: string, token: Address, validBefore: number = quoteEnd(), nonce: Hex = `0x${"33".repeat(32)}`,
): TypedDataJson {
  return {
    domain: { name: "USD Coin", version: "2", chainId: 31337, verifyingContract: token },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from, to, value, validAfter: "0", validBefore: String(validBefore), nonce },
  };
}

/** A correct start response for `owner` (terms 100 cents, 300 s). Pass another address to build one for that owner's knock. */
export function validResponse(f: Fixture, forOwner: Address = owner.address): StartKnockResponse {
  const nonce: Hex = `0x${"22".repeat(32)}`;
  const mh = messageHash(MESSAGE);
  const knockId = knockIdOf({ owner: forOwner, payer: payer.address, token: f.token, amount: 1_000_000n, replyWindow: 300n, messageHash: mh, nonce });
  const dep = depositAddress(f.bond, f.vaultCodeHash, knockId);
  return {
    knockId, state: "quoted", owner: owner.address, payer: payer.address, token: f.token, amount: "1000000",
    replyWindow: "300", messageHash: mh, nonce, depositAddress: dep, contract: f.bond, chainId: 31337,
    eip712: transferJson(payer.address, dep, "1000000", f.token), tokenTotalRaw: "1000000",
    quoteExpiresAt: new Date(quoteEnd() * 1000).toISOString(), hspMode: "standin", knockToken: "tok",
  };
}
