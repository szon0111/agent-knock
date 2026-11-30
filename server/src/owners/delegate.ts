import { hkdfSync } from "node:crypto";
import { getAddress, hexToBytes, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

const INFO_PREFIX = new TextEncoder().encode("agent-knock/delegate/v1");
/** secp256k1 group order. A derived key must be in [1, n-1]. */
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** Spec 4.5: HKDF-SHA256(master, salt empty, info = "agent-knock/delegate/v1" || owner's 20 bytes), 32 bytes. */
export function deriveDelegateKey(master: Hex, owner: Address): Hex {
  const info = new Uint8Array([...INFO_PREFIX, ...hexToBytes(getAddress(owner))]);
  const key = toHex(new Uint8Array(hkdfSync("sha256", hexToBytes(master), new Uint8Array(0), info, 32)));
  const k = BigInt(key);
  if (k === 0n || k >= N) throw new Error("derived delegate key is out of range");
  return key;
}

export function delegateAccount(master: Hex, owner: Address): PrivateKeyAccount {
  return privateKeyToAccount(deriveDelegateKey(master, owner));
}
