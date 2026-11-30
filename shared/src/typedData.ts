import { getAddress, type Address, type Hex } from "viem";

/** EIP-712 data as it travels in JSON: numbers may be strings. */
export interface TypedDataJson {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

type Types = Record<string, { name: string; type: string }[]>;
const INTEGER = /^u?int\d*$/;

function hydrateValue(type: string, value: unknown, types: Types): unknown {
  if (type.endsWith("[]")) return (value as unknown[]).map((v) => hydrateValue(type.slice(0, -2), v, types));
  if (INTEGER.test(type)) return BigInt(value as string | number | bigint);
  if (types[type]) return hydrateStruct(type, value as Record<string, unknown>, types);
  return value;
}

function hydrateStruct(name: string, obj: Record<string, unknown>, types: Types): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of types[name] ?? []) out[f.name] = hydrateValue(f.type, obj[f.name], types);
  return out;
}

/** Converts JSON typed data into the shape viem signs and verifies. */
export function hydrateTypedData(t: TypedDataJson) {
  const types = Object.fromEntries(Object.entries(t.types).filter(([k]) => k !== "EIP712Domain")) as Types;
  const domain: Record<string, unknown> = { ...t.domain };
  if (domain.chainId !== undefined) domain.chainId = Number(domain.chainId);
  return { domain, types, primaryType: t.primaryType, message: hydrateStruct(t.primaryType, t.message, types) };
}

export interface PaymentTarget {
  from: Address;
  to: Address;
  value: bigint;
  token: Address;
  /** The EIP-712 domain's chainId, or null when the domain has none. */
  chainId: number | null;
  /** EIP-3009 validity window (unix seconds) and nonce of the authorization. */
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

/**
 * Who pays whom, read from the payment's typed data. Only EIP-3009
 * TransferWithAuthorization is known today; permit2 is added when HSP's live
 * schema is read (build step 5). Anything else is refused, so a sender stops.
 */
export function paymentTarget(t: TypedDataJson): PaymentTarget {
  if (t.primaryType !== "TransferWithAuthorization") throw new Error(`unsupported payment typed data: ${t.primaryType}`);
  const m = t.message;
  return {
    from: getAddress(String(m.from)),
    to: getAddress(String(m.to)),
    value: BigInt(String(m.value)),
    token: getAddress(String(t.domain.verifyingContract)),
    chainId: t.domain.chainId === undefined || t.domain.chainId === null ? null : Number(t.domain.chainId),
    validAfter: BigInt(String(m.validAfter)),
    validBefore: BigInt(String(m.validBefore)),
    nonce: String(m.nonce) as Hex,
  };
}
