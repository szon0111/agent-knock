import { createConfig, http, type Config } from "wagmi";
import { injected } from "wagmi/connectors";
import { connect, getConnection, readContract, signMessage, signTypedData, switchChain } from "wagmi/actions";
import type { Chain } from "viem";
import { knockBondAbi } from "@agent-knock/shared";
import { numberToHex } from "viem";
import { switchOrAdd } from "./switchOrAdd";
import type { Wallet } from "../sign/flow";

export function makeWagmiConfig(chains: Chain[]): Config | null {
  if (chains.length === 0) return null;
  return createConfig({
    chains: chains as [Chain, ...Chain[]],
    connectors: [injected()],
    transports: Object.fromEntries(chains.map((c) => [c.id, http()])),
  });
}

/** Thin adapter over wagmi actions. Covered by the manual check in Task 7; the flows are tested with a fake. */
export function wagmiWallet(config: Config): Wallet {
  return {
    address: () => getConnection(config).address,
    chainId: () => getConnection(config).chainId,
    connect: async () => {
      const connector = config.connectors[0];
      if (!connector) throw new Error("No browser wallet was found.");
      await connect(config, { connector });
    },
    switchChain: async (chainId) => {
      const chain = config.chains.find((c) => c.id === chainId);
      await switchOrAdd(
        async () => { await switchChain(config, { chainId } as never); },
        async () => {
          const connector = getConnection(config).connector ?? config.connectors[0];
          if (!chain || !connector) throw new Error("no chain or connector to add");
          const provider = (await connector.getProvider()) as { request(a: { method: string; params: unknown[] }): Promise<unknown> };
          await provider.request({
            method: "wallet_addEthereumChain",
            params: [{
              chainId: numberToHex(chain.id), chainName: chain.name, nativeCurrency: chain.nativeCurrency,
              rpcUrls: chain.rpcUrls.default.http,
            }],
          });
        },
      );
    },
    signTypedData: (td) => signTypedData(config, td as never),
    signMessage: (message) => signMessage(config, { message }),
    readNonce: async (chainId, contract, owner) =>
      (await readContract(config, {
        chainId, address: contract, abi: knockBondAbi, functionName: "nonces", args: [owner],
      } as never)) as bigint,
  };
}
