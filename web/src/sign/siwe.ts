import { createSiweMessage } from "viem/siwe";
import type { Address } from "viem";
import type { Api } from "../api/client";
import type { ApiConfig, VerifyResponse } from "../api/types";
import { FlowError, type Wallet } from "./flow";

export function buildSiweMessage(p: {
  address: Address; chainId: number; nonce: string; host: string; origin: string; nowMs?: number;
}): string {
  const now = new Date(p.nowMs ?? Date.now());
  return createSiweMessage({
    domain: p.host,
    address: p.address,
    statement: "Sign in to Agent Knock.",
    uri: p.origin,
    version: "1",
    chainId: p.chainId,
    nonce: p.nonce,
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 600_000),
  });
}

/**
 * Gets a nonce, signs a SIWE message with the wallet, and lets the server set
 * the session cookie. B4: the message names the terms chain (or the payment
 * chain), never the wallet's current chain, because the server accepts only those.
 */
export async function signIn(
  api: Pick<Api, "authNonce" | "authVerify">,
  wallet: Wallet,
  where: { host: string; origin: string },
  cfg: Pick<ApiConfig, "termsChainId" | "paymentChainId">,
  nowMs?: number,
): Promise<VerifyResponse> {
  const address = wallet.address();
  if (!address) throw new FlowError("no_wallet", "Connect a wallet first.");
  const chainId = cfg.termsChainId ?? cfg.paymentChainId;
  if (chainId === null) throw new FlowError("not_ready", "The server does not know its chains yet. Try again later.");
  const { nonce } = await api.authNonce();
  const message = buildSiweMessage({ address, chainId, nonce, ...where, nowMs });
  const signature = await wallet.signMessage(message);
  return api.authVerify(message, signature);
}
