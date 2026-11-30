import { isHex, type Hex } from "viem";
import { messageLength } from "@agent-knock/shared";
import { ApiError } from "../errors";

export function uintIn(v: unknown, min: bigint, max: bigint, field: string): bigint {
  let n: bigint;
  if (typeof v === "number" && Number.isSafeInteger(v)) n = BigInt(v);
  else if (typeof v === "string" && /^\d{1,78}$/.test(v)) n = BigInt(v);
  else throw new ApiError(400, `invalid_${field}`, `${field} must be a whole number`);
  if (n < min || n > max) throw new ApiError(400, `invalid_${field}`, `${field} must be from ${min} to ${max}`);
  return n;
}

export function boolField(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw new ApiError(400, `invalid_${field}`, `${field} must be true or false`);
  return v;
}

export function sigField(v: unknown): Hex {
  if (typeof v !== "string" || !isHex(v) || v.length !== 132) throw new ApiError(400, "invalid_signature", "signature must be a 65-byte hex string");
  return v;
}

/** Text of at most `max` code points, never containing NUL (Postgres text rejects it). */
export function textField(v: unknown, max: number, field: string, allowEmpty = false): string {
  if (typeof v !== "string" || (!allowEmpty && v.length === 0)) throw new ApiError(400, `invalid_${field}`, `${field} must be a non-empty string`);
  if (v.includes("\u0000")) throw new ApiError(400, `invalid_${field}`, `${field} must not contain a NUL character`);
  if (messageLength(v) > max) throw new ApiError(400, `${field}_too_long`, `${field} is longer than ${max} characters`);
  return v;
}

export const nowSec = () => BigInt(Math.floor(Date.now() / 1000));
