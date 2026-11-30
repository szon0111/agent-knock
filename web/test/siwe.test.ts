import { describe, expect, test } from "bun:test";
import { parseSiweMessage } from "viem/siwe";
import { buildSiweMessage, signIn } from "../src/sign/siwe";
import type { Wallet } from "../src/sign/flow";

const ADDR = "0x00000000000000000000000000000000000000c3" as const;

describe("SIWE", () => {
  test("the message names this host, origin, chain and nonce, and expires in 10 minutes", () => {
    const msg = buildSiweMessage({
      address: ADDR, chainId: 133, nonce: "abc12345", host: "agent-knock.fly.dev",
      origin: "https://agent-knock.fly.dev", nowMs: Date.UTC(2026, 10, 30, 0, 0, 0),
    });
    const p = parseSiweMessage(msg);
    expect(p.domain).toBe("agent-knock.fly.dev");
    expect(p.uri).toBe("https://agent-knock.fly.dev");
    expect(p.chainId).toBe(133);
    expect(p.nonce).toBe("abc12345");
    expect(p.expirationTime!.getTime() - p.issuedAt!.getTime()).toBe(600_000);
  });

  // B4: the SIWE chain comes from the server's config, not the wallet's current chain.
  test("signIn gets a nonce, signs a message on the terms chain (whatever the wallet is on) and verifies it", async () => {
    const calls: string[] = [];
    const api = {
      authNonce: async () => { calls.push("nonce"); return { nonce: "n0nce123" }; },
      authVerify: async (message: string, signature: string) => {
        calls.push(`verify:${signature}`);
        const p = parseSiweMessage(message);
        expect(p.nonce).toBe("n0nce123");
        expect(p.chainId).toBe(177);
        return { address: ADDR };
      },
    };
    const wallet = { address: () => ADDR, chainId: () => 1, signMessage: async () => "0xmsgsig" } as unknown as Wallet;
    const r = await signIn(api, wallet, { host: "localhost:3000", origin: "http://localhost:3000" }, { termsChainId: 177, paymentChainId: 133 });
    expect(r.address).toBe(ADDR);
    expect(calls).toEqual(["nonce", "verify:0xmsgsig"]);
  });

  test("signIn uses the payment chain when the terms chain is unknown, and refuses when both are", async () => {
    let chainId = 0;
    const api = {
      authNonce: async () => ({ nonce: "n0nce123" }),
      authVerify: async (message: string) => { chainId = parseSiweMessage(message).chainId!; return { address: ADDR }; },
    };
    const wallet = { address: () => ADDR, chainId: () => 1, signMessage: async () => "0xmsgsig" } as unknown as Wallet;
    await signIn(api, wallet, { host: "localhost:3000", origin: "http://localhost:3000" }, { termsChainId: null, paymentChainId: 133 });
    expect(chainId).toBe(133);
    const e = await signIn(api, wallet, { host: "localhost:3000", origin: "http://localhost:3000" }, { termsChainId: null, paymentChainId: null }).catch((x) => x);
    expect(e.code).toBe("not_ready");
  });
});
