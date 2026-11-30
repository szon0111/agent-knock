import type { Address, Hex } from "viem";
import type { ApiConfig, DelegateBody, JunkBody, ReplyBody, TermsBody } from "../api/types";
import {
  deadlineIn, junkTypedData, replyTypedData, setDelegateTypedData, setTermsTypedData, ZERO_ADDRESS, type AnyTypedData,
} from "./typedData";

const DEADLINE_SECONDS = 600;

export type Action = "terms" | "delegate" | "reply" | "junk";

export class FlowError extends Error {
  constructor(readonly code: "not_ready" | "no_wallet" | "wrong_chain", message: string) {
    super(message);
    this.name = "FlowError";
  }
}

/** The page's only view of a wallet. Production: wagmiWallet(); tests: a fake. */
export interface Wallet {
  address(): Address | undefined;
  chainId(): number | undefined;
  connect(): Promise<void>;
  switchChain(chainId: number): Promise<void>;
  signTypedData(td: AnyTypedData): Promise<Hex>;
  signMessage(message: string): Promise<Hex>;
  readNonce(chainId: number, contract: Address, owner: Address): Promise<bigint>;
}

export function targetFor(action: Action, cfg: ApiConfig): { chainId: number; contract: Address } {
  const [chainId, contract] = action === "terms"
    ? [cfg.termsChainId, cfg.termsContract]
    : [cfg.paymentChainId, cfg.paymentContract];
  if (chainId === null || contract === null) {
    throw new FlowError("not_ready", "The server does not know this chain yet. Try again later.");
  }
  return { chainId, contract };
}

export function needsSwitch(current: number | undefined, target: number): boolean {
  return current !== target;
}

function ownerOf(w: Wallet): Address {
  const a = w.address();
  if (!a) throw new FlowError("no_wallet", "Connect a wallet first.");
  return a;
}

/** Switches when needed, and refuses to sign unless the wallet then reports the target chain. */
async function onChain(w: Wallet, chainId: number): Promise<void> {
  if (needsSwitch(w.chainId(), chainId)) await w.switchChain(chainId);
  if (w.chainId() !== chainId) throw new FlowError("wrong_chain", `Switch your wallet to chain ${chainId}, then try again.`);
}

export async function signSetTerms(
  w: Wallet, cfg: ApiConfig, input: { amountUsd: bigint; replyWindow: bigint; active: boolean }, nowMs = Date.now(),
): Promise<TermsBody> {
  const owner = ownerOf(w);
  const { chainId, contract } = targetFor("terms", cfg);
  await onChain(w, chainId);
  const nonce = await w.readNonce(chainId, contract, owner);
  const deadline = deadlineIn(DEADLINE_SECONDS, nowMs);
  const signature = await w.signTypedData(setTermsTypedData({ chainId, contract, owner, ...input, nonce, deadline }));
  return {
    amountUsd: input.amountUsd.toString(), replyWindow: input.replyWindow.toString(),
    active: input.active, deadline: deadline.toString(), signature,
  };
}

export async function signSetDelegate(
  w: Wallet, cfg: ApiConfig, input: { on: boolean; delegateAddress: Address }, nowMs = Date.now(),
): Promise<DelegateBody> {
  const owner = ownerOf(w);
  const { chainId, contract } = targetFor("delegate", cfg);
  await onChain(w, chainId);
  const nonce = await w.readNonce(chainId, contract, owner);
  const deadline = deadlineIn(DEADLINE_SECONDS, nowMs);
  const delegate = input.on ? input.delegateAddress : ZERO_ADDRESS;
  const signature = await w.signTypedData(setDelegateTypedData({ chainId, contract, owner, delegate, nonce, deadline }));
  return { on: input.on, deadline: deadline.toString(), signature };
}

export async function signReply(w: Wallet, cfg: ApiConfig, input: { knockId: Hex; text: string }): Promise<ReplyBody> {
  ownerOf(w);
  const { chainId, contract } = targetFor("reply", cfg);
  await onChain(w, chainId);
  const signature = await w.signTypedData(replyTypedData({ chainId, contract, knockId: input.knockId, text: input.text }));
  return { text: input.text, signature };
}

export async function signJunk(w: Wallet, cfg: ApiConfig, input: { knockId: Hex }): Promise<JunkBody> {
  ownerOf(w);
  const { chainId, contract } = targetFor("junk", cfg);
  await onChain(w, chainId);
  const signature = await w.signTypedData(junkTypedData({ chainId, contract, knockId: input.knockId }));
  return { signature };
}
