import type { Address, Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";

export type HspStatus =
  | "payment-submitted" | "payment-verified" | "payment-processing" | "payment-included"
  | "payment-timeout" | "payment-safe" | "payment-finalized" | "payment-failed";

/** The eight payment statuses HSP reports (SPEC.md). Anything else means no payment exists yet. */
export const HSP_STATUSES: string[] = [
  "payment-submitted", "payment-verified", "payment-processing", "payment-included",
  "payment-timeout", "payment-safe", "payment-finalized", "payment-failed",
];

/** Keep polling on these. `payment-timeout` keeps polling the same payment; never a new order. */
export const IN_PROGRESS_STATUSES: string[] = [
  "payment-submitted", "payment-verified", "payment-processing", "payment-included", "payment-timeout",
];

export interface ChainConfig {
  network: string;
  chainId: number;
  token: Address;
  decimals: number;
  protocol: string;
  /** The token symbol, sent as `coin` in the cart (for example USDC). */
  symbol: string;
}

export interface Order {
  flowId: string;
  paymentRequestId: string;
}

export interface PreparedPayment {
  eip712: TypedDataJson;
  tokenTotalRaw: bigint;
  quoteExpiresAt: Date;
  cartHash: string;
  paymentPayload: unknown;
  paymentMandateContents: unknown;
}

/** PreparedPayment in JSON-safe form (bigint and Date as strings). */
export interface StoredPrepared {
  eip712: TypedDataJson;
  tokenTotalRaw: string;
  quoteExpiresAt: string;
  cartHash: string;
  paymentPayload: unknown;
  paymentMandateContents: unknown;
}

/**
 * The exact JSON string stored in knocks.prepared (a text column, A5), so the
 * prepare values go back to finalize_payment with their key order unchanged.
 */
export function serializePrepared(p: PreparedPayment): string {
  const stored: StoredPrepared = { ...p, tokenTotalRaw: p.tokenTotalRaw.toString(), quoteExpiresAt: p.quoteExpiresAt.toISOString() };
  return JSON.stringify(stored);
}

export function deserializePrepared(s: unknown): PreparedPayment {
  const v = (typeof s === "string" ? JSON.parse(s) : s) as StoredPrepared;
  return { ...v, tokenTotalRaw: BigInt(v.tokenTotalRaw), quoteExpiresAt: new Date(v.quoteExpiresAt) };
}

export interface FinalizedPayment {
  paymentMandateJson: string;
  summary: unknown;
}

export interface PaymentQuery {
  status: string;
  txSignature: string | null;
  attributionVerified: boolean;
  statusReason: string | null;
}

export const QUOTE_EXPIRED_CODE = 30043;

export class HspError extends Error {
  constructor(message: string, readonly code: number | null, readonly tool: string) {
    super(message);
  }
}

export function isQuoteExpired(e: unknown): boolean {
  return e instanceof HspError && e.code === QUOTE_EXPIRED_CODE;
}

export interface CallCtx {
  knockId?: string;
}

export interface CreateOrderInput {
  knockId: Hex;
  payTo: Address;
  amountUsdCents: bigint;
  cartExpiry: Date;
  chain: ChainConfig;
}

export interface HspClient {
  getChainConfig(ctx?: CallCtx): Promise<ChainConfig>;
  createOrder(i: CreateOrderInput, ctx?: CallCtx): Promise<Order>;
  preparePayment(i: { flowId: string; payer: Address; protocol: string }, ctx?: CallCtx): Promise<PreparedPayment>;
  finalizePayment(i: { signature: Hex; prepared: PreparedPayment }, ctx?: CallCtx): Promise<FinalizedPayment>;
  submitPayment(i: { paymentMandateJson: string }, ctx?: CallCtx): Promise<{ status: string | null }>;
  queryPayment(i: { flowId: string }, ctx?: CallCtx): Promise<PaymentQuery>;
  getOrder(i: { flowId: string }, ctx?: CallCtx): Promise<unknown>;
  estimateFee(i: { paymentRequestId: string; paymentPayloadBase64: string }, ctx?: CallCtx): Promise<unknown>;
  close(): Promise<void>;
}
