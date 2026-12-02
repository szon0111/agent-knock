import type { Address } from "viem";
import { PERMIT2_ADDRESS, faceAmount, messageHash, paymentTarget } from "@agent-knock/shared";
import type { ChainReader } from "./chain";
import type { StartKnockResponse } from "./client";

export interface Pinned {
  contract: Address;
  chainId: number;
  /** The payment token, pinned from the README (PAYMENT_TOKEN_ADDRESS). */
  token: Address;
  /**
   * HSP's Permit2 spender (PERMIT2_SPENDER), pinned from the README. Required for a Permit2 quote
   * (amendment D1): Permit2 does not enforce witness.to, so the spender decides where the tokens go.
   */
  permit2Spender?: Address;
}

/** Default quote cap: refuse a total more than 10% above the deposit (A1). */
export const DEFAULT_CAP_PCT = 10;
/**
 * Default bounds, from the first live HSP quote (2026-12-02, Sepolia USDC): HSP sets validBefore to
 * prepare_payment + 3600 s and quote_expires_at to prepare_payment + 300 s, so an authorization ends
 * 3300 s after its quote and 3600 s from now. Each bound adds 60 s of margin. Because this is longer
 * than the 15-minute wait for an old authorization to lapse, a knock gets one signature only (spec 5.1).
 */
export const DEFAULT_MAX_AUTH_PAST_QUOTE_S = 3360;
export const DEFAULT_MAX_AUTH_LIFETIME_S = 3660;

export class SenderCheckError extends Error {
  constructor(readonly check: string, message: string) {
    super(`${check}: ${message}`);
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Every check in spec 5.1, against the pinned contract, before anything is
 * signed. Throws SenderCheckError on the first mismatch.
 */
export async function checkStart(
  r: StartKnockResponse,
  x: {
    owner: Address; payer: Address; message: string; pinned: Pinned; chain: ChainReader; capPct?: number;
    maxAuthPastQuoteS?: number; maxAuthLifetimeS?: number;
    /** The stake you asked for, in US cents. Absent: you pay the inbox's minimum. */
    stakeUsd?: bigint;
    /** Clock in milliseconds (injectable for tests). */
    now?: () => number;
  },
): Promise<void> {
  const fail = (check: string, message: string): never => {
    throw new SenderCheckError(check, message);
  };
  if (!same(r.contract, x.pinned.contract) || r.chainId !== x.pinned.chainId) {
    fail("pinned_contract", `server named ${r.contract} on chain ${r.chainId}; pinned is ${x.pinned.contract} on ${x.pinned.chainId}`);
  }
  if (!same(r.token, x.pinned.token)) fail("pinned_token", `server named token ${r.token}; pinned is ${x.pinned.token}`);
  if (!same(r.owner, x.owner)) fail("owner", `server says owner ${r.owner}; you asked for ${x.owner}`);
  if (!same(r.payer, x.payer)) fail("payer", `server says payer ${r.payer}; you are ${x.payer}`);
  if (r.messageHash !== messageHash(x.message)) fail("message_hash", "the message hash is not the hash of your message");

  const terms = await x.chain.termsOf(x.owner);
  if (!terms.active) fail("terms_inactive", "the owner's terms are not active");
  if (BigInt(r.replyWindow) !== terms.replyWindow) fail("reply_window", `server says ${r.replyWindow}s; terms say ${terms.replyWindow}s`);
  const decimals = await x.chain.decimals(r.token);
  // The deposit is your stake if you chose one, else the inbox's minimum. Either way it must be exactly
  // what you asked for: a server that charges more than you chose is refused.
  if (x.stakeUsd !== undefined && x.stakeUsd < terms.amountUsd) {
    fail("stake_below_terms", `your stake ${x.stakeUsd} US cents is below the inbox's minimum ${terms.amountUsd}`);
  }
  const expected = faceAmount(x.stakeUsd ?? terms.amountUsd, decimals);
  if (BigInt(r.amount) !== expected) fail("amount", `server says ${r.amount}; you asked for ${expected}`);

  const id = await x.chain.knockIdOf({
    owner: x.owner, payer: x.payer, token: r.token, amount: expected, replyWindow: terms.replyWindow,
    messageHash: messageHash(x.message), nonce: r.nonce,
  });
  if (id !== r.knockId) fail("knock_id", `the contract computes knock ${id}; server says ${r.knockId}`);
  const dep = await x.chain.depositAddress(id);
  if (!same(dep, r.depositAddress)) fail("deposit_address", `the contract computes ${dep}; server says ${r.depositAddress}`);

  let t;
  try {
    t = paymentTarget(r.eip712);
  } catch (e) {
    return fail("eip712_type", (e as Error).message);
  }
  if (!same(t.to, dep)) fail("eip712_recipient", `the signature would pay ${t.to}, not the deposit address ${dep}`);
  if (t.from !== null && !same(t.from, x.payer)) fail("eip712_payer", `the signature would pay from ${t.from}, not ${x.payer}`);
  if (!same(t.token, r.token)) fail("eip712_token", `the signature is for token ${t.token}, not ${r.token}`);
  if (t.value !== BigInt(r.tokenTotalRaw)) fail("eip712_value", `the signature is for ${t.value}; the quote is ${r.tokenTotalRaw}`);
  if (t.kind === "permit2") {
    if (!x.pinned.permit2Spender) {
      fail("permit2_spender_unpinned", `no Permit2 spender is pinned (PERMIT2_SPENDER from the README); the quote names ${t.spender}, and an unpinned spender could pull the funds anywhere`);
    }
    if (!same(t.spender ?? "", x.pinned.permit2Spender!)) {
      fail("permit2_spender", `the Permit2 spender is ${t.spender}; pinned is ${x.pinned.permit2Spender}`);
    }
    if (!same(t.verifyingContract, PERMIT2_ADDRESS)) {
      fail("permit2_domain", `the signature names ${t.verifyingContract} as Permit2, not the canonical ${PERMIT2_ADDRESS}`);
    }
    if (!(await x.chain.hasCode(PERMIT2_ADDRESS))) fail("permit2_missing", `Permit2 has no code at ${PERMIT2_ADDRESS} on the pinned chain`);
    const allowed = await x.chain.allowance(t.token, x.payer, PERMIT2_ADDRESS);
    if (allowed < BigInt(r.tokenTotalRaw)) {
      fail("permit2_not_approved", `approve Permit2 (${PERMIT2_ADDRESS}) for at least ${r.tokenTotalRaw} of token ${t.token} first`);
    }
  }
  // An authorization must not outlive its quote: on a requote the old one could otherwise still be
  // submitted next to the new one, and the sender would pay twice (amends spec 5.1).
  const nowS = BigInt(Math.floor((x.now ?? Date.now)() / 1000));
  const quoteEnd = r.quoteExpiresAt ? Date.parse(r.quoteExpiresAt) : NaN;
  if (Number.isNaN(quoteEnd)) fail("authorization_too_long", "the server gave no quote expiry");
  const pastQuote = BigInt(x.maxAuthPastQuoteS ?? DEFAULT_MAX_AUTH_PAST_QUOTE_S);
  const lifetime = BigInt(x.maxAuthLifetimeS ?? DEFAULT_MAX_AUTH_LIFETIME_S);
  if (t.validBefore > BigInt(Math.floor(quoteEnd / 1000)) + pastQuote || t.validBefore > nowS + lifetime) {
    fail("authorization_too_long", `the authorization stays valid until ${t.validBefore}, more than ${pastQuote} s past the quote or more than ${lifetime} s away`);
  }
  if (t.chainId !== x.pinned.chainId) fail("eip712_chain", `the signature is for chain ${t.chainId}, not the pinned chain ${x.pinned.chainId}`);
  if (BigInt(r.tokenTotalRaw) < expected) fail("token_total_below_amount", `the quote ${r.tokenTotalRaw} is below the deposit ${expected}`);
  const cap = expected + (expected * BigInt(x.capPct ?? DEFAULT_CAP_PCT)) / 100n;
  if (BigInt(r.tokenTotalRaw) > cap) {
    fail("token_total_above_cap", `the quote ${r.tokenTotalRaw} is more than ${x.capPct ?? DEFAULT_CAP_PCT}% above the deposit ${expected}`);
  }
}
