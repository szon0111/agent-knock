import { defineChain, type Chain } from "viem";
import type { ApiConfig } from "../api/types";

/** Public RPCs we know (CLAUDE.md). Every other chain needs termsRpcUrl or paymentRpcUrl from /api/config. */
export const KNOWN_RPC: Record<number, string> = {
  133: "https://testnet.hsk.xyz",
  177: "https://mainnet.hsk.xyz",
};

/** Block explorers (runbook "Contract verification"; Sepolia: Etherscan). */
const EXPLORERS: Record<number, string> = {
  133: "https://testnet-explorer.hskchain.net",
  177: "https://hsk.blockscout.com",
  11155111: "https://sepolia.etherscan.io",
};

/** The explorer page of a transaction, or null for a chain without a known explorer (a local test chain). */
export function explorerTx(chainId: number | null, hash: string | null): string | null {
  if (chainId === null || !hash) return null;
  const base = EXPLORERS[chainId];
  return base ? `${base}/tx/${hash}` : null;
}

/** The explorer page of an address, or null for a chain without a known explorer. */
export function explorerAddress(chainId: number | null, address: string): string | null {
  if (chainId === null) return null;
  const base = EXPLORERS[chainId];
  return base ? `${base}/address/${address}` : null;
}

export function chainName(chainId: number | null): string {
  return chainId === null ? "unknown chain" : (NAMES[chainId] ?? `Chain ${chainId}`);
}

const NAMES: Record<number, string> = { 133: "HSK Testnet", 177: "HSK Mainnet", 11155111: "Sepolia" };

export function chainsFromConfig(cfg: ApiConfig): { chains: Chain[]; missing: number[] } {
  const chains: Chain[] = [];
  const missing: number[] = [];
  const ids = [cfg.termsChainId, cfg.paymentChainId].filter((x): x is number => x !== null);
  for (const id of [...new Set(ids)]) {
    const rpc =
      (id === cfg.termsChainId ? cfg.termsRpcUrl : null) ??
      (id === cfg.paymentChainId ? cfg.paymentRpcUrl : null) ??
      KNOWN_RPC[id];
    if (!rpc) {
      missing.push(id);
      continue;
    }
    const hsk = id === 133 || id === 177;
    chains.push(defineChain({
      id,
      name: NAMES[id] ?? `Chain ${id}`,
      nativeCurrency: hsk ? { name: "HSK", symbol: "HSK", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [rpc] } },
    }));
  }
  return { chains, missing };
}
