import type { Address } from "viem";

export function knockBondDomain(chainId: number, verifyingContract: Address) {
  return { name: "KnockBond", version: "1", chainId, verifyingContract } as const;
}

export const knockBondTypes = {
  SetTerms: [
    { name: "owner", type: "address" },
    { name: "amountUsd", type: "uint64" },
    { name: "replyWindow", type: "uint64" },
    { name: "active", type: "bool" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
  SetDelegate: [
    { name: "owner", type: "address" },
    { name: "delegate", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
  Reply: [
    { name: "knockId", type: "bytes32" },
    { name: "replyHash", type: "bytes32" },
  ],
  Junk: [{ name: "knockId", type: "bytes32" }],
} as const;
