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
  /** RPC URLs the browser may use. Never the private TERMS_RPC_URL / PAYMENT_RPC_URL, which can carry API keys. */
  publicTermsRpcUrl: string | null;
  publicPaymentRpcUrl: string | null;
  /** Neon (or any Postgres) connection string. Every deployed server sets it. */
  databaseUrl: string | null;
  /** The site's own origin, for SIWE domain/uri checks and the Origin guard. */
  publicOrigin: string;
  /** Signs the session cookie. At least 32 characters. */
  sessionSecret: string | null;
  /** HKDF input for the per-inbox delegate keys. At least 32 bytes, 0x-hex. */
  delegateMasterSecret: Hex | null;
  relayPerOwnerPerDay: number;
  /** Owner-initiated terms/delegate relays across all owners per hour (gas-drain cap). */
  relayGlobalPerHour: number;
  /** Owner-initiated terms/delegate relays from one client IP per hour. */
  relayIpPerHour: number;
  /** Below this native balance, owner-initiated relays are refused. Jobs are never refused. */
  relayerMinBalanceWei: bigint;
  /** GET /auth/nonce calls per client IP per hour (each stores a row). */
  authNonceIpPerHour: number;
  agentModel: string;
  /** The deployed source commit (GIT_COMMIT, set at image build), shown by /api/health. */
  gitCommit: string | null;
  /** True when ANTHROPIC_API_KEY is set. The key itself is read by the SDK, never stored here. */
  agentEnabled: boolean;
  agentTimeoutMs: number;
  reconcileMs: number;
  /** How long the readiness loop waits between get_chain_config retries (CONFIG_RETRY_MS, default 5 minutes; D4). */
  configRetryMs: number;
  /** Which of HSP's networks and tokens to pay with (get_chain_config lists several). */
  hspChainId: number | null;
  hspTokenSymbol: string;
}

type Env = Record<string, string | undefined>;

function weiValue(v: string): bigint {
  if (!/^\d{1,78}$/.test(v)) throw new ConfigError("RELAYER_MIN_BALANCE_WEI must be a whole number of wei");
  return BigInt(v);
}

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

  const sessionSecret = env.SESSION_SECRET || null;
  if (sessionSecret !== null && sessionSecret.length < 32) throw new ConfigError("SESSION_SECRET must be at least 32 characters");
  const master = env.DELEGATE_MASTER_SECRET || null;
  if (master !== null && (!isHex(master) || master.length < 66)) {
    throw new ConfigError("DELEGATE_MASTER_SECRET must be 0x-hex of at least 32 bytes");
  }
  const publicOrigin = env.PUBLIC_ORIGIN || "http://localhost";
  try {
    new URL(publicOrigin);
  } catch {
    throw new ConfigError("PUBLIC_ORIGIN must be a URL such as https://agent-knock.fly.dev");
  }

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
    configRetryMs: num("CONFIG_RETRY_MS", 300_000),
    hspChainId: env.HSP_CHAIN_ID ? num("HSP_CHAIN_ID", 0) : null,
    hspTokenSymbol: env.HSP_TOKEN_SYMBOL?.trim() || "USDC",
    sweepMs: num("SWEEP_MS", 30_000),
    cartTtlMs: num("CART_TTL_MS", 30 * 60_000),
    pgliteDir: env.PGLITE_DIR || null,
    publicTermsRpcUrl: env.PUBLIC_TERMS_RPC_URL || null,
    publicPaymentRpcUrl: env.PUBLIC_PAYMENT_RPC_URL || null,
    databaseUrl: env.DATABASE_URL || null,
    publicOrigin: new URL(publicOrigin).origin,
    sessionSecret,
    delegateMasterSecret: master as Hex | null,
    relayPerOwnerPerDay: num("RELAY_PER_OWNER_PER_DAY", 5),
    relayGlobalPerHour: num("RELAY_GLOBAL_PER_HOUR", 60),
    authNonceIpPerHour: num("AUTH_NONCE_IP_PER_HOUR", 30),
    relayIpPerHour: num("RELAY_IP_PER_HOUR", 10),
    relayerMinBalanceWei: env.RELAYER_MIN_BALANCE_WEI ? weiValue(env.RELAYER_MIN_BALANCE_WEI) : 20_000_000_000_000_000n,
    agentModel: env.AGENT_MODEL || "claude-opus-5-5",
    gitCommit: env.GIT_COMMIT?.trim() || null,
    agentEnabled: !!env.ANTHROPIC_API_KEY,
    agentTimeoutMs: num("AGENT_TIMEOUT_MS", 60_000),
    reconcileMs: num("RECONCILE_MS", 300_000),
  };
}
