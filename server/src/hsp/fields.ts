/**
 * HSP wire format. The field names were confirmed against the live schema on
 * 2026-12-01 (docs/hsp/snapshot-20261201-150441.txt, build step 5). No other file knows HSP field names: change only this file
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
            data: {
              x402Version: 2, network: i.chain.network, chain_id: i.chain.chainId,
              contract_address: i.chain.token, pay_to: i.payTo, coin: i.chain.symbol,
            },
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

/** Which of HSP's networks and tokens to pay with (HSP_CHAIN_ID, HSP_TOKEN_SYMBOL). */
export interface ChainPick {
  chainId?: number | null;
  symbol?: string;
}

/**
 * get_chain_config lists every enabled network and token. This picks one network by chain ID
 * (needed when HSP lists more than one) and one token on it by symbol (default USDC).
 */
export function parseChainConfig(r: Raw, pick: ChainPick = {}): ChainConfig {
  const networks = Array.isArray(r.networks) ? (r.networks as Raw[]) : [];
  const tokens = Array.isArray(r.tokens) ? (r.tokens as Raw[]) : [];
  let chainId = pick.chainId ?? null;
  if (chainId === null) {
    if (networks.length !== 1) throw new Error(`HSP lists ${networks.length} networks; set HSP_CHAIN_ID to choose one`);
    chainId = Number(networks[0]!.chain_id);
  }
  const net = networks.find((n) => Number(n.chain_id) === chainId);
  if (!net) throw new Error(`HSP lists no network with chain ID ${chainId}`);
  const symbol = pick.symbol || "USDC";
  const tok = tokens.find((t) => Number(t.chain_id) === chainId && String(t.symbol) === symbol);
  if (!tok) throw new Error(`HSP lists no ${symbol} token on chain ${chainId}`);
  return {
    network: String(net.name),
    chainId,
    token: getAddress(String(tok.address)),
    decimals: Number(tok.decimals),
    protocol: String(tok.payment_protocol),
    symbol,
  };
}

export function parseOrder(r: Raw): Order {
  return { flowId: String(r.flow_id), paymentRequestId: String(r.payment_request_id) };
}

export function prepareArgs(i: { flowId: string; payer: Address; protocol: string }): Raw {
  return { flow_id: i.flowId, payer: i.payer, protocol: i.protocol };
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

/** submit_payment returns the Gateway's result as `data`. A status is read only if it is there. */
export function parseSubmit(r: Raw): { status: string | null } {
  const d = (r.data ?? null) as Raw | null;
  const s = d && typeof d === "object" ? d.status : undefined;
  return { status: typeof s === "string" && s ? s : null };
}

/** estimate_fee needs the x402 payload as standard base64. The flow does not call it: prepare_payment locks the quote. */
export function estimateArgs(i: { paymentRequestId: string; paymentPayloadBase64: string }, merchantName: string): Raw {
  return { payment_request_id: i.paymentRequestId, payment_payload: i.paymentPayloadBase64, merchant_name: merchantName };
}

export function queryArgs(flowId: string, merchantName: string): Raw {
  return { flow_id: flowId, expected_merchant_name: merchantName };
}

/** The status and attribution are top level; the transaction hash and reason are in the payment record. */
export function parseQuery(r: Raw): PaymentQuery {
  const p = (r.payment && typeof r.payment === "object" ? r.payment : {}) as Raw;
  return {
    status: String(r.status),
    txSignature: p.tx_signature ? String(p.tx_signature) : null,
    attributionVerified: r.attribution_verified === true,
    statusReason: p.status_reason ? String(p.status_reason) : null,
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
  get_chain_config: { args: [], result: ["networks", "tokens"] },
  create_order: { args: ["merchant_name", "pay_to", "cart_mandate"], result: ["flow_id", "payment_request_id"] },
  get_order: { args: ["flow_id"], result: [] },
  prepare_payment: {
    args: ["flow_id", "payer", "protocol"],
    result: ["eip712", "token_total_raw", "quote_expires_at", "cart_hash", "payment_payload", "payment_mandate_contents"],
  },
  finalize_payment: { args: ["signature", "cart_hash", "payment_payload", "payment_mandate_contents"], result: ["payment_mandate_json"] },
  estimate_fee: { args: ["payment_request_id", "payment_payload", "merchant_name"], result: [] },
  submit_payment: { args: ["payment_mandate_json"], result: ["data"] },
  query_payment: { args: ["flow_id", "expected_merchant_name"], result: ["status", "attribution_verified", "payment"] },
};
