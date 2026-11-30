import { getAddress, toHex, type Address, type Hex } from "viem";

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
  /** EIP-3009 TransferWithAuthorization, or Permit2 PermitWitnessTransferFrom. */
  kind: "eip3009" | "permit2";
  /** The payer named in the data; null for Permit2, where the signer is the payer. */
  from: Address | null;
  /** The recipient: EIP-3009 `to`, or Permit2 `witness.to`. */
  to: Address;
  value: bigint;
  token: Address;
  /** The EIP-712 domain's chainId, or null when the domain has none. */
  chainId: number | null;
  /** Validity window (unix seconds): EIP-3009 validAfter/validBefore, or Permit2 witness.validAfter (else 0) and deadline. */
  validAfter: bigint;
  validBefore: bigint;
  /** EIP-3009 bytes32 nonce, or the Permit2 uint256 nonce as 32-byte hex. */
  nonce: Hex;
  /** Permit2 only: the address allowed to pull the funds. */
  spender: Address | null;
  /** The domain's verifyingContract: the token for EIP-3009, Permit2 itself for Permit2. */
  verifyingContract: Address;
}

/**
 * Who pays whom, read from the payment's typed data. Known: EIP-3009
 * TransferWithAuthorization and Permit2 PermitWitnessTransferFrom with a
 * witness.to recipient. Anything else is refused, so a sender stops.
 */
export function paymentTarget(t: TypedDataJson): PaymentTarget {
  const chainId = t.domain.chainId === undefined || t.domain.chainId === null ? null : Number(t.domain.chainId);
  const verifyingContract = getAddress(String(t.domain.verifyingContract));
  const m = t.message;
  if (t.primaryType === "TransferWithAuthorization") {
    return {
      kind: "eip3009",
      from: getAddress(String(m.from)),
      to: getAddress(String(m.to)),
      value: BigInt(String(m.value)),
      token: verifyingContract,
      chainId,
      validAfter: BigInt(String(m.validAfter)),
      validBefore: BigInt(String(m.validBefore)),
      nonce: String(m.nonce) as Hex,
      spender: null,
      verifyingContract,
    };
  }
  if (t.primaryType === "PermitWitnessTransferFrom") {
    assertPermit2Types(t.types);
    const permitted = m.permitted as { token?: unknown; amount?: unknown } | undefined;
    const witness = m.witness as { to?: unknown; validAfter?: unknown } | undefined;
    if (!permitted || !witness || witness.to === undefined) {
      throw new Error("Permit2 typed data does not bind the recipient (no witness.to); refusing");
    }
    return {
      kind: "permit2",
      from: null,
      to: getAddress(String(witness.to)),
      value: BigInt(String(permitted.amount)),
      token: getAddress(String(permitted.token)),
      chainId,
      validAfter: BigInt(String(witness.validAfter ?? 0)),
      validBefore: BigInt(String(m.deadline)),
      nonce: toHex(BigInt(String(m.nonce)), { size: 32 }),
      spender: getAddress(String(m.spender)),
      verifyingContract,
    };
  }
  if (t.primaryType === "PermitTransferFrom") {
    throw new Error("Permit2 PermitTransferFrom has no witness, so it does not bind the recipient; refusing");
  }
  throw new Error(`unsupported payment typed data: ${t.primaryType}`);
}

function hasMember(types: TypedDataJson["types"], struct: string, name: string, type?: string): boolean {
  return (types[struct] ?? []).some((f) => f.name === name && (type === undefined || f.type === type));
}

/**
 * Amendment D2: a field in the message counts only if the signed types include it.
 * viem signs only the members the types name, so witness.to outside the types binds nothing.
 */
function assertPermit2Types(types: TypedDataJson["types"]): void {
  for (const n of ["permitted", "spender", "nonce", "deadline", "witness"]) {
    if (!hasMember(types, "PermitWitnessTransferFrom", n)) throw new Error(`Permit2 PermitWitnessTransferFrom type lacks "${n}"; refusing`);
  }
  const witnessType = types.PermitWitnessTransferFrom!.find((f) => f.name === "witness")!.type;
  if (!hasMember(types, witnessType, "to", "address")) {
    throw new Error(`Permit2 witness type has no address member "to", so it does not bind the recipient; refusing`);
  }
  const permittedType = types.PermitWitnessTransferFrom!.find((f) => f.name === "permitted")!.type;
  for (const n of ["token", "amount"]) {
    if (!hasMember(types, permittedType, n)) throw new Error(`Permit2 TokenPermissions type lacks "${n}"; refusing`);
  }
}
