import { encodeAbiParameters, getAddress, getContractAddress, keccak256, toBytes, toHex, type Address, type Hex } from "viem";

export const MAX_MESSAGE_CHARS = 2000;

/** Length in Unicode code points, so one emoji counts as one character. */
export function messageLength(message: string): number {
  return Array.from(message).length;
}

/** keccak256 of the exact UTF-8 bytes. No trim, no normalisation. */
export function messageHash(message: string): Hex {
  return keccak256(toBytes(message));
}

export function faceAmount(amountUsdCents: bigint, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 2) throw new Error(`token decimals must be >= 2, got ${decimals}`);
  return amountUsdCents * 10n ** BigInt(decimals - 2);
}

export interface KnockParams {
  owner: Address;
  payer: Address;
  token: Address;
  amount: bigint;
  replyWindow: bigint;
  messageHash: Hex;
  nonce: Hex;
}

export function knockIdOf(p: KnockParams): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" },
        { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" },
      ],
      [getAddress(p.owner), getAddress(p.payer), getAddress(p.token), p.amount, p.replyWindow, p.messageHash, p.nonce],
    ),
  );
}

export function depositAddress(bond: Address, vaultCodeHash: Hex, knockId: Hex): Address {
  return getContractAddress({ opcode: "CREATE2", from: bond, salt: knockId, bytecodeHash: vaultCodeHash });
}

export function randomBytes32(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
