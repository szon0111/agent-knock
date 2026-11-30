import { createPublicClient, erc20Abi, http, type Address, type Hex, type PublicClient } from "viem";
import { knockBondAbi, type KnockParams } from "@agent-knock/shared";

export interface ChainReader {
  knockIdOf(p: KnockParams): Promise<Hex>;
  depositAddress(knockId: Hex): Promise<Address>;
  termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }>;
  decimals(token: Address): Promise<number>;
  symbol(token: Address): Promise<string>;
}

/** Reads the PINNED contracts directly, never through the knock server. */
export class OnChainReader implements ChainReader {
  readonly contract: Address;
  readonly termsContract: Address;
  private pay: PublicClient;
  private terms: PublicClient;

  constructor(o: { paymentRpcUrl: string; contract: Address; termsRpcUrl: string; termsContract: Address }) {
    this.contract = o.contract;
    this.termsContract = o.termsContract;
    this.pay = createPublicClient({ transport: http(o.paymentRpcUrl) }) as PublicClient;
    this.terms = createPublicClient({ transport: http(o.termsRpcUrl) }) as PublicClient;
  }

  chainId(): Promise<number> {
    return this.pay.getChainId();
  }

  knockIdOf(p: KnockParams): Promise<Hex> {
    return this.pay.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "knockIdOf",
      args: [p.owner, p.payer, p.token, p.amount, p.replyWindow, p.messageHash, p.nonce],
    });
  }

  depositAddress(knockId: Hex): Promise<Address> {
    return this.pay.readContract({ address: this.contract, abi: knockBondAbi, functionName: "depositAddress", args: [knockId] });
  }

  async termsOf(owner: Address) {
    const [amountUsd, replyWindow, active] = await this.terms.readContract({
      address: this.termsContract, abi: knockBondAbi, functionName: "termsOf", args: [owner],
    });
    return { amountUsd: BigInt(amountUsd), replyWindow: BigInt(replyWindow), active };
  }

  decimals(token: Address): Promise<number> {
    return this.pay.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
  }

  symbol(token: Address): Promise<string> {
    return this.pay.readContract({ address: token, abi: erc20Abi, functionName: "symbol" });
  }
}
