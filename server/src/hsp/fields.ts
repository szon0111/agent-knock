/**
 * HSP wire format. EVERY tool name and field name in this file is from
 * docs/SPEC.md ("HSP integration"); confirm on first live connection
 * (build step 5). No other file knows HSP field names: change only this file
 * (and the stand-in, which mirrors it) when the live schema differs.
 */
import { getAddress, type Address, type Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";
import type { ChainConfig, CreateOrderInput, FinalizedPayment, Order, PaymentQuery, PreparedPayment } from "./types";

export const TOOLS = {
  getChainConfig: "get_chain_config",
  createOrder: "create_order",
  getOrder: "get_order",
  preparePayment: "prepare_payment",
  finalizePayment: "finalize_payment",
  estimateFee: "estimate_fee",
  submitPayment: "submit_payment",
  queryPayment: "query_payment",
} as const;

type Raw = Record<string, unknown>;

export function usdString(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

export function parseUsdCents(v: string): bigint {
  const [whole = "0", frac = ""] = v.split(".");
  return BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
}

/** The cart mandate (SPEC.md "The cart mandate"). Shape: confirm on first live connection. */
export function cartMandate(i: CreateOrderInput): Raw {
  return {
    contents: {
      id: i.knockId,
      user_cart_confirmation_required: false,
      payment_request: {
        method_data: [
          {
            supported_methods: "https://www.x402.org/",
            data: { x402Version: 2, network: i.chain.network, asset: i.chain.token, pay_to: i.payTo },
          },
        ],
        details: {
          id: i.knockId,
          display_items: [],
          total: { label: "Knock deposit", amount: { currency: "USD", value: usdString(i.amountUsdCents) } },
        },
      },
      cart_expiry: i.cartExpiry.toISOString(),
    },
  };
}

/** Reads the USD value back out of a cart built by cartMandate (stand-in only). */
export function cartUsdCents(cart: unknown): bigint {
  const c = cart as { contents: { payment_request: { details: { total: { amount: { value: string } } } } } };
  return parseUsdCents(c.contents.payment_request.details.total.amount.value);
}

export function createOrderArgs(i: CreateOrderInput, merchantName: string): Raw {
  return { merchant_name: merchantName, pay_to: i.payTo, cart_mandate: cartMandate(i) };
}

export function parseChainConfig(r: Raw): ChainConfig {
  return {
    network: String(r.network),
    chainId: Number(r.chain_id),
    token: getAddress(String(r.token_address)),
    decimals: Number(r.decimals),
    protocol: String(r.protocol),
  };
}

export function parseOrder(r: Raw): Order {
  return { flowId: String(r.flow_id), paymentRequestId: String(r.payment_request_id) };
}

export function prepareArgs(i: { flowId: string; payer: Address; protocol: string }): Raw {
  return { flow_id: i.flowId, payer_address: i.payer, protocol: i.protocol };
}

export function parsePrepared(r: Raw): PreparedPayment {
  return {
    eip712: r.eip712 as TypedDataJson,
    tokenTotalRaw: BigInt(String(r.token_total_raw)),
    quoteExpiresAt: new Date(String(r.quote_expires_at)),
    cartHash: String(r.cart_hash),
    paymentPayload: r.payment_payload,
    paymentMandateContents: r.payment_mandate_contents,
  };
}

/** The signature plus the three prepare values, unchanged. */
export function finalizeArgs(i: { signature: Hex; prepared: PreparedPayment }): Raw {
  return {
    signature: i.signature,
    cart_hash: i.prepared.cartHash,
    payment_payload: i.prepared.paymentPayload,
    payment_mandate_contents: i.prepared.paymentMandateContents,
  };
}

export function parseFinalized(r: Raw): FinalizedPayment {
  const m = r.payment_mandate_json;
  return { paymentMandateJson: typeof m === "string" ? m : JSON.stringify(m), summary: r.summary ?? null };
}

export function submitArgs(i: { paymentMandateJson: string }): Raw {
  return { payment_mandate_json: i.paymentMandateJson };
}

export function parseSubmit(r: Raw): { status: string } {
  return { status: String(r.status) };
}

export function queryArgs(flowId: string, merchantName: string): Raw {
  return { flow_id: flowId, expected_merchant_name: merchantName };
}

export function parseQuery(r: Raw): PaymentQuery {
  return {
    status: String(r.status),
    txSignature: r.tx_signature ? String(r.tx_signature) : null,
    attributionVerified: r.attribution_verified === true,
    statusReason: r.status_reason ? String(r.status_reason) : null,
  };
}

export function parseError(r: unknown): { code: number | null; message: string } {
  const e = (r ?? {}) as Raw;
  const code = e.code ?? e.error_code ?? null;
  return { code: code === null ? null : Number(code), message: String(e.message ?? e.error ?? "HSP error") };
}

export type HspToolName = (typeof TOOLS)[keyof typeof TOOLS];

/**
 * What this file sends (args) and reads (result) for each tool. compare.ts checks a
 * live HSP snapshot against it (build step 5). Keep it in step with the functions above;
 * test/compare.test.ts fails if the args drift.
 */
export const EXPECTED: Record<HspToolName, { args: readonly string[]; result: readonly string[] }> = {
  get_chain_config: { args: [], result: ["network", "chain_id", "token_address", "decimals", "protocol"] },
  create_order: { args: ["merchant_name", "pay_to", "cart_mandate"], result: ["flow_id", "payment_request_id"] },
  get_order: { args: ["flow_id"], result: [] },
  prepare_payment: {
    args: ["flow_id", "payer_address", "protocol"],
    result: ["eip712", "token_total_raw", "quote_expires_at", "cart_hash", "payment_payload", "payment_mandate_contents"],
  },
  finalize_payment: { args: ["signature", "cart_hash", "payment_payload", "payment_mandate_contents"], result: ["payment_mandate_json"] },
  estimate_fee: { args: ["flow_id"], result: [] },
  submit_payment: { args: ["payment_mandate_json"], result: ["status"] },
  query_payment: { args: ["flow_id", "expected_merchant_name"], result: ["status", "tx_signature", "attribution_verified", "status_reason"] },
};
