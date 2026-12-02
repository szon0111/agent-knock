/** True for a wallet's "user rejected" error (EIP-1193 code 4001), in any of the shapes viem and wallets use. */
function isUserRejection(e: unknown): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur && typeof cur === "object"; i++) {
    const o = cur as { name?: string; code?: number; cause?: unknown };
    if (o.name === "UserRejectedRequestError" || o.code === 4001) return true;
    cur = o.cause;
  }
  return false;
}

/**
 * Switches the wallet's chain. wagmi adds an unknown chain only on error code 4902 (MetaMask). Rainbow
 * answers "Chain Id not supported" instead, so on any other failure this asks the wallet to add the
 * chain (wallet_addEthereumChain) and switches again. A user rejection stops at once.
 */
export async function switchOrAdd(switchFn: () => Promise<void>, addFn: () => Promise<void>): Promise<void> {
  try {
    await switchFn();
  } catch (first) {
    if (isUserRejection(first)) throw first;
    try {
      await addFn();
    } catch {
      throw first;
    }
    await switchFn();
  }
}
