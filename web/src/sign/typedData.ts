import { knockBondDomain, knockBondTypes, messageHash } from "@agent-knock/shared";
import type { Address, Hex } from "viem";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

/** A signature deadline: now plus `seconds`, in Unix seconds. */
export function deadlineIn(seconds: number, nowMs: number = Date.now()): bigint {
  return BigInt(Math.floor(nowMs / 1000) + seconds);
}

export function setTermsTypedData(p: {
  chainId: number; contract: Address; owner: Address;
  amountUsd: bigint; replyWindow: bigint; active: boolean; nonce: bigint; deadline: bigint;
}) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { SetTerms: knockBondTypes.SetTerms },
    primaryType: "SetTerms" as const,
    message: {
      owner: p.owner, amountUsd: p.amountUsd, replyWindow: p.replyWindow,
      active: p.active, nonce: p.nonce, deadline: p.deadline,
    },
  };
}

export function setDelegateTypedData(p: {
  chainId: number; contract: Address; owner: Address; delegate: Address; nonce: bigint; deadline: bigint;
}) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { SetDelegate: knockBondTypes.SetDelegate },
    primaryType: "SetDelegate" as const,
    message: { owner: p.owner, delegate: p.delegate, nonce: p.nonce, deadline: p.deadline },
  };
}

/** replyHash is keccak256 of the exact UTF-8 bytes of `text`. Never trim it. */
export function replyTypedData(p: { chainId: number; contract: Address; knockId: Hex; text: string }) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { Reply: knockBondTypes.Reply },
    primaryType: "Reply" as const,
    message: { knockId: p.knockId, replyHash: messageHash(p.text) },
  };
}

export function junkTypedData(p: { chainId: number; contract: Address; knockId: Hex }) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { Junk: knockBondTypes.Junk },
    primaryType: "Junk" as const,
    message: { knockId: p.knockId },
  };
}

export type AnyTypedData =
  | ReturnType<typeof setTermsTypedData>
  | ReturnType<typeof setDelegateTypedData>
  | ReturnType<typeof replyTypedData>
  | ReturnType<typeof junkTypedData>;
