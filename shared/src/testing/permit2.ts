import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { PERMIT2_ADDRESS } from "../permit2";
import { ANVIL_KEYS } from "./fixture";

const OUT = new URL("../../../contracts/out/", import.meta.url).pathname;
const USE_NONCE_ABI = [
  {
    type: "function", name: "useNonce", stateMutability: "nonpayable",
    inputs: [{ name: "owner", type: "address" }, { name: "nonce", type: "uint256" }], outputs: [],
  },
] as const;

/** Places the Permit2Double's runtime code at the canonical Permit2 address (anvil only). Needs `forge build`. */
export async function installPermit2Double(rpcUrl: string): Promise<Address> {
  const j = await Bun.file(`${OUT}Permit2Double.sol/Permit2Double.json`).json();
  const code = j.deployedBytecode.object as Hex;
  const res = await fetch(rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_setCode", params: [PERMIT2_ADDRESS, code] }),
  });
  const body = (await res.json()) as { error?: { message: string } };
  if (body.error) throw new Error(`anvil_setCode failed: ${body.error.message}`);
  return PERMIT2_ADDRESS;
}

/** Marks a Permit2 nonce used for `owner` on the double. */
export async function usePermit2Nonce(rpcUrl: string, owner: Address, nonce: bigint): Promise<void> {
  const account = privateKeyToAccount(ANVIL_KEYS.deployer);
  const wallet = createWalletClient({ account, chain: foundry, transport: http(rpcUrl) });
  const pub = createPublicClient({ chain: foundry, transport: http(rpcUrl) });
  const hash = await wallet.writeContract({ address: PERMIT2_ADDRESS, abi: USE_NONCE_ABI, functionName: "useNonce", args: [owner, nonce] });
  await pub.waitForTransactionReceipt({ hash });
}
