import { createPublicClient, createWalletClient, getAddress, http, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { knockBondAbi } from "../abi";

/** anvil's well-known development keys. Never use them on a real network. */
export const ANVIL_KEYS = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  owner: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  payer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  relayer: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  stranger: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
} as const satisfies Record<string, Hex>;

export const MINT_ABI = [
  {
    type: "function", name: "mint", stateMutability: "nonpayable",
    inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [],
  },
] as const;

export interface Fixture {
  bond: Address;
  token: Address;
  vaultCodeHash: Hex;
  rpcUrl: string;
}

const OUT = new URL("../../../contracts/out/", import.meta.url).pathname;

async function artifact(file: string, name: string): Promise<{ abi: Abi; bytecode: Hex }> {
  const j = await Bun.file(`${OUT}${file}/${name}.json`).json();
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
}

function clients(rpcUrl: string, key: Hex) {
  const account = privateKeyToAccount(key);
  return {
    account,
    wallet: createWalletClient({ account, chain: foundry, transport: http(rpcUrl) }),
    pub: createPublicClient({ chain: foundry, transport: http(rpcUrl) }),
  };
}

/** Deploys KnockBond and a mintable MockERC20 (6 decimals unless told otherwise). Needs `forge build` output. */
export async function deployFixture(rpcUrl: string, opts: { decimals?: number } = {}): Promise<Fixture> {
  const { wallet, pub } = clients(rpcUrl, ANVIL_KEYS.deployer);
  const kb = await artifact("KnockBond.sol", "KnockBond");
  const tk = await artifact("Tokens.sol", "MockERC20");
  const h1 = await wallet.deployContract({ abi: kb.abi, bytecode: kb.bytecode, args: [] });
  const bond = getAddress((await pub.waitForTransactionReceipt({ hash: h1 })).contractAddress!);
  const h2 = await wallet.deployContract({ abi: tk.abi, bytecode: tk.bytecode, args: ["USD Coin", "USDC", opts.decimals ?? 6] });
  const token = getAddress((await pub.waitForTransactionReceipt({ hash: h2 })).contractAddress!);
  const vaultCodeHash = await pub.readContract({ address: bond, abi: knockBondAbi, functionName: "vaultCodeHash" });
  return { bond, token, vaultCodeHash, rpcUrl };
}

/** The owner publishes terms directly (tests only; production relays setTermsBySig). */
export async function ownerSetTerms(
  rpcUrl: string, bond: Address, ownerKey: Hex, amountUsd: bigint, replyWindow: bigint, active: boolean,
): Promise<void> {
  const { wallet, pub } = clients(rpcUrl, ownerKey);
  const hash = await wallet.writeContract({ address: bond, abi: knockBondAbi, functionName: "setTerms", args: [amountUsd, replyWindow, active] });
  await pub.waitForTransactionReceipt({ hash });
}
