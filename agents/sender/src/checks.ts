import type { Address } from "viem";
import { faceAmount, messageHash, paymentTarget } from "@agent-knock/shared";
import type { ChainReader } from "./chain";
import type { StartKnockResponse } from "./client";

export interface Pinned {
  contract: Address;
  chainId: number;
  /** The payment token, pinned from the README (PAYMENT_TOKEN_ADDRESS). */
  token: Address;
}

/** Default quote cap: refuse a total more than 10% above the deposit (A1). */
export const DEFAULT_CAP_PCT = 10;
/**
 * Default bounds: an authorization may end at most 60 s after its quote, and at most 10 minutes from now.
 * They are options because no live HSP quote has been seen yet: on the first live quote (step 5),
 * record validBefore - quote_expires_at and set MAX_AUTH_PAST_QUOTE_S / MAX_AUTH_LIFETIME_S from it.
 */
export const DEFAULT_MAX_AUTH_PAST_QUOTE_S = 60;
export const DEFAULT_MAX_AUTH_LIFETIME_S = 600;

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
  const expected = faceAmount(terms.amountUsd, decimals);
  if (BigInt(r.amount) !== expected) fail("amount", `server says ${r.amount}; terms say ${expected}`);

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
  if (t.from === null || !same(t.from, x.payer)) fail("eip712_payer", `the signature would pay from ${t.from}, not ${x.payer}`);
  if (!same(t.token, r.token)) fail("eip712_token", `the signature is for token ${t.token}, not ${r.token}`);
  if (t.value !== BigInt(r.tokenTotalRaw)) fail("eip712_value", `the signature is for ${t.value}; the quote is ${r.tokenTotalRaw}`);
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
