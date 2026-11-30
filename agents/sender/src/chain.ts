import {
  BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, createPublicClient, erc20Abi, http,
  type Address, type Hex, type PublicClient,
} from "viem";
import { knockBondAbi, PERMIT2_ADDRESS, permit2Abi, permit2NonceSlot, type KnockParams } from "@agent-knock/shared";

export interface ChainReader {
  knockIdOf(p: KnockParams): Promise<Hex>;
  depositAddress(knockId: Hex): Promise<Address>;
  termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }>;
  decimals(token: Address): Promise<number>;
  symbol(token: Address): Promise<string>;
  /** Latest block timestamp on the pinned payment chain (EIP-3009 checks validBefore against it). */
  blockTime(): Promise<bigint>;
  /**
   * EIP-3009 authorizationState(authorizer, nonce): true if used; null if the token answers but does
   * not expose it. Throws if the state cannot be read (an RPC failure), so the caller can fail closed.
   */
  authorizationUsed(token: Address, authorizer: Address, nonce: Hex): Promise<boolean | null>;
  /** True if the address has contract code on the pinned payment chain. */
  hasCode(address: Address): Promise<boolean>;
  /** ERC-20 allowance(owner, spender) on the pinned payment chain. */
  allowance(token: Address, owner: Address, spender: Address): Promise<bigint>;
  /** Permit2 nonceBitmap bit for this nonce: true if used. Throws if it cannot be read. */
  permit2NonceUsed(owner: Address, nonce: bigint): Promise<boolean>;
}

const AUTHORIZATION_STATE_ABI = [
  {
    type: "function", name: "authorizationState", stateMutability: "view",
    inputs: [{ name: "authorizer", type: "address" }, { name: "nonce", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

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

  async blockTime(): Promise<bigint> {
    return (await this.pay.getBlock()).timestamp;
  }

  async authorizationUsed(token: Address, authorizer: Address, nonce: Hex): Promise<boolean | null> {
    try {
      return await this.pay.readContract({
        address: token, abi: AUTHORIZATION_STATE_ABI, functionName: "authorizationState", args: [authorizer, nonce],
      });
    } catch (e) {
      // The token answered without the function (empty data or a revert): it has no authorizationState.
      // Anything else (the RPC failed) is rethrown: "cannot read" must not look like "not used".
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionZeroDataError || x instanceof ContractFunctionRevertedError)) {
        return null;
      }
      throw e;
    }
  }

  async hasCode(address: Address): Promise<boolean> {
    const code = await this.pay.getCode({ address });
    return !!code && code !== "0x";
  }

  allowance(token: Address, owner: Address, spender: Address): Promise<bigint> {
    return this.pay.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  }

  /** Throws on a failed read: Permit2's code is checked before signing, so the read is expected to work. */
  async permit2NonceUsed(owner: Address, nonce: bigint): Promise<boolean> {
    const { wordPos, bit } = permit2NonceSlot(nonce);
    const word = await this.pay.readContract({ address: PERMIT2_ADDRESS, abi: permit2Abi, functionName: "nonceBitmap", args: [owner, wordPos] });
    return ((word >> bit) & 1n) === 1n;
  }
}
