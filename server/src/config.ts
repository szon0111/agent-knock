import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";

export type HspMode = "standin" | "live";
export const LIVE_HSP_URL = "https://mcp-qa.hashkeymerchant.com/";

export class ConfigError extends Error {}

export interface Config {
  hspMode: HspMode;
  merchantName: string;
  /** null in standin mode: the server mounts the stand-in on itself. */
  hspUrl: string | null;
  terms: { chainId: number; rpcUrl: string; contract: Address } | null;
  payment: { rpcUrl: string; contract: Address } | null;
  /** Deploy block of PAYMENT_CONTRACT; event-log reads start here (A6). Default 0. */
  paymentFromBlock: bigint;
  relayerKey: Hex | null;
  standin: { token: Address; minterKey: Hex } | null;
  rateIpPerHour: number;
  rateInboxPerHour: number;
  pollMs: number;
  sweepMs: number;
  cartTtlMs: number;
  pgliteDir: string | null;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const problems: string[] = [];
  const mode = env.HSP_MODE;
  if (mode !== "standin" && mode !== "live") problems.push("HSP_MODE must be 'standin' or 'live'");
  const merchantName = env.HSP_MERCHANT_NAME?.trim() ?? "";
  if (!merchantName) problems.push("HSP_MERCHANT_NAME is required");
  if (problems.length) throw new ConfigError(problems.join("; "));

  const address = (key: string): Address | null => {
    const v = env[key];
    if (!v) return null;
    if (!isAddress(v, { strict: false })) throw new ConfigError(`${key} is not an address`);
    return getAddress(v);
  };
  const key = (name: string): Hex | null => {
    const v = env[name];
    if (!v) return null;
    if (!isHex(v) || v.length !== 66) throw new ConfigError(`${name} is not a 32-byte hex key`);
    return v;
  };
  const num = (name: string, fallback: number): number => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} must be a non-negative number`);
    return n;
  };

  const block = (name: string): bigint => {
    const v = env[name];
    if (v === undefined || v === "") return 0n;
    if (!/^\d+$/.test(v)) throw new ConfigError(`${name} must be a block number`);
    return BigInt(v);
  };

  const termsContract = address("TERMS_CONTRACT");
  const paymentContract = address("PAYMENT_CONTRACT");
  const standinToken = address("STANDIN_TOKEN");
  const standinKey = key("STANDIN_MINTER_KEY");

  return {
    hspMode: mode as HspMode,
    merchantName,
    hspUrl: env.HSP_URL || (mode === "live" ? LIVE_HSP_URL : null),
    terms:
      env.TERMS_CHAIN_ID && env.TERMS_RPC_URL && termsContract
        ? { chainId: num("TERMS_CHAIN_ID", 0), rpcUrl: env.TERMS_RPC_URL, contract: termsContract }
        : null,
    payment: env.PAYMENT_RPC_URL && paymentContract ? { rpcUrl: env.PAYMENT_RPC_URL, contract: paymentContract } : null,
    paymentFromBlock: block("PAYMENT_FROM_BLOCK"),
    relayerKey: key("RELAYER_PRIVATE_KEY"),
    standin: mode === "standin" && standinToken && standinKey ? { token: standinToken, minterKey: standinKey } : null,
    rateIpPerHour: num("RATE_IP_PER_HOUR", 10),
    rateInboxPerHour: num("RATE_INBOX_PER_HOUR", 50),
    pollMs: num("POLL_MS", 15_000),
    sweepMs: num("SWEEP_MS", 30_000),
    cartTtlMs: num("CART_TTL_MS", 30 * 60_000),
    pgliteDir: env.PGLITE_DIR || null,
  };
}
