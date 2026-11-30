import { describe, expect, test } from "bun:test";
import { ConfigError, LIVE_HSP_URL, loadConfig } from "../src/config";

const base = { HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team" };

describe("loadConfig", () => {
  test("requires HSP_MODE and HSP_MERCHANT_NAME, with no defaults", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ HSP_MERCHANT_NAME: "x" })).toThrow("HSP_MODE");
    expect(() => loadConfig({ HSP_MODE: "live" })).toThrow("HSP_MERCHANT_NAME");
    expect(() => loadConfig({ HSP_MODE: "LIVE", HSP_MERCHANT_NAME: "x" })).toThrow("HSP_MODE");
  });

  test("live mode defaults the HSP URL; standin has none until the server mounts it", () => {
    expect(loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x" }).hspUrl).toBe(LIVE_HSP_URL);
    expect(loadConfig(base).hspUrl).toBeNull();
  });

  test("rate limits and intervals have defaults and can be overridden", () => {
    const c = loadConfig(base);
    expect([c.rateIpPerHour, c.rateInboxPerHour, c.pollMs, c.sweepMs, c.cartTtlMs]).toEqual([10, 50, 15_000, 30_000, 1_800_000]);
    expect(loadConfig({ ...base, RATE_IP_PER_HOUR: "2" }).rateIpPerHour).toBe(2);
  });

  test("PAYMENT_FROM_BLOCK defaults to 0 and is parsed as a bigint (A6)", () => {
    expect(loadConfig(base).paymentFromBlock).toBe(0n);
    expect(loadConfig({ ...base, PAYMENT_FROM_BLOCK: "36421769" }).paymentFromBlock).toBe(36421769n);
    expect(() => loadConfig({ ...base, PAYMENT_FROM_BLOCK: "-1" })).toThrow("PAYMENT_FROM_BLOCK");
  });

  test("chain settings are optional, checksummed, and validated", () => {
    expect(loadConfig(base).terms).toBeNull();
    const c = loadConfig({
      ...base, TERMS_CHAIN_ID: "133", TERMS_RPC_URL: "https://testnet.hsk.xyz",
      TERMS_CONTRACT: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
      PAYMENT_RPC_URL: "http://x", PAYMENT_CONTRACT: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
    });
    expect(c.terms).toEqual({ chainId: 133, rpcUrl: "https://testnet.hsk.xyz", contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3" });
    expect(c.payment?.contract).toBe("0x5FbDB2315678afecb367f032d93F642f64180aa3");
    expect(() => loadConfig({ ...base, PAYMENT_RPC_URL: "http://x", PAYMENT_CONTRACT: "nope" })).toThrow("PAYMENT_CONTRACT");
  });
});
