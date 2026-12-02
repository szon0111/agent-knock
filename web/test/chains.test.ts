import { describe, expect, test } from "bun:test";
import type { ApiConfig } from "../src/api/types";
import { chainsFromConfig } from "../src/chain/chains";
import { readRecord } from "../src/chain/reads";

const base: ApiConfig = {
  termsChainId: 177, termsContract: "0x00000000000000000000000000000000000000a1",
  paymentChainId: 133, paymentContract: "0x00000000000000000000000000000000000000b2",
  token: null, decimals: null, hspMode: "live", ready: true, notReadyReason: null, termsRpcUrl: null, paymentRpcUrl: null,
};

describe("chainsFromConfig", () => {
  test("HSK mainnet and testnet use their known public RPCs", () => {
    const { chains, missing } = chainsFromConfig(base);
    expect(chains.map((c) => c.id)).toEqual([177, 133]);
    expect(chains[1]!.rpcUrls.default.http[0]).toBe("https://testnet.hsk.xyz");
    expect(missing).toEqual([]);
  });

  test("the same chain for terms and payment appears once", () => {
    const { chains } = chainsFromConfig({ ...base, termsChainId: 133 });
    expect(chains.map((c) => c.id)).toEqual([133]);
  });

  test("an unknown chain without an RPC is reported as missing", () => {
    const { chains, missing } = chainsFromConfig({ ...base, paymentChainId: 11155111 });
    expect(chains.map((c) => c.id)).toEqual([177]);
    expect(missing).toEqual([11155111]);
  });

  test("a public RPC from the config wins", () => {
    const { chains } = chainsFromConfig({ ...base, paymentChainId: 11155111, paymentRpcUrl: "https://rpc.example" });
    expect(chains[1]!.rpcUrls.default.http[0]).toBe("https://rpc.example");
  });

  test("Sepolia (HSP's payment network since 2026-12-02) is named and pays gas in ETH", () => {
    const { chains } = chainsFromConfig({ ...base, paymentChainId: 11155111, paymentRpcUrl: "https://rpc.example" });
    expect(chains[1]!.name).toBe("Sepolia");
    expect(chains[1]!.nativeCurrency.symbol).toBe("ETH");
  });

  test("a config without chains gives no chains", () => {
    expect(chainsFromConfig({ ...base, termsChainId: null, paymentChainId: null }).chains).toEqual([]);
  });
});

describe("readRecord", () => {
  test("asks recordOf(owner, payer) in that order and names the counts", async () => {
    const seen: unknown[] = [];
    const client = {
      readContract: async (args: { functionName: string; args: unknown[] }) => { seen.push(args.functionName, args.args); return [2n, 1n, 1n]; },
    };
    const r = await readRecord(client as never, "0x00000000000000000000000000000000000000b2", "0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000d4");
    expect(seen).toEqual(["recordOf", ["0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000d4"]]);
    expect(r).toEqual({ replied: 2n, junked: 1n, expired: 1n });
  });
});

describe("explorerTx", () => {
  test("links Sepolia, HSK testnet and mainnet transactions, and nothing else", async () => {
    const { explorerTx } = await import("../src/chain/chains");
    expect(explorerTx(11155111, "0xabc")).toBe("https://sepolia.etherscan.io/tx/0xabc");
    expect(explorerTx(133, "0xabc")).toBe("https://testnet-explorer.hskchain.net/tx/0xabc");
    expect(explorerTx(177, "0xabc")).toBe("https://hsk.blockscout.com/tx/0xabc");
    expect(explorerTx(31337, "0xabc")).toBeNull();
    expect(explorerTx(133, null)).toBeNull();
  });
});
