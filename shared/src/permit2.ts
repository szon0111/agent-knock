import type { Address } from "viem";

/** Uniswap Permit2's canonical address. Hard-coded: never taken from a server; checked for code on the pinned chain. */
export const PERMIT2_ADDRESS: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

export const permit2Abi = [
  {
    type: "function", name: "nonceBitmap", stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }, { name: "wordPos", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/** Permit2 nonces are unordered: the word is nonce >> 8 and the bit is nonce & 0xff. */
export function permit2NonceSlot(nonce: bigint): { wordPos: bigint; bit: bigint } {
  return { wordPos: nonce >> 8n, bit: nonce & 0xffn };
}
