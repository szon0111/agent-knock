import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, http, parseEventLogs,
  type Abi, type Account, type Address, type Hex, type PublicClient, type TransactionReceipt, type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { knockBondAbi } from "@agent-knock/shared";

export function chainFor(id: number, rpcUrl: string) {
  return defineChain({
    id, name: `chain-${id}`, nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export interface TxRequest {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

/**
 * One relayer wallet, one chain, one transaction at a time, so nonces never
 * collide. Each send simulates first, so a revert spends no gas.
 */
export class TxQueue {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly pub: PublicClient, readonly wallet: WalletClient, readonly account: Account) {}

  send(req: TxRequest): Promise<TransactionReceipt> {
    const run = async () => {
      const { request } = await this.pub.simulateContract({ ...req, account: this.account } as never);
      const hash = await this.wallet.writeContract(request as never);
      const receipt = await this.pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
      return receipt;
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}

export const KnockChainState = { None: 0, Held: 1, Refunded: 2, Forfeited: 3 } as const;

export interface OnChainKnock {
  owner: Address;
  payer: Address;
  token: Address;
  amount: bigint;
  replyBy: bigint;
  state: number;
}

export class PaymentChain {
  readonly pub: PublicClient;
  readonly queue: TxQueue;
  private codeHash?: Hex;

  constructor(
    readonly chainId: number, rpcUrl: string, readonly contract: Address,
    readonly token: Address, readonly decimals: number, relayerKey: Hex,
    /** First block for event-log reads: the contract's deploy block (PAYMENT_FROM_BLOCK, A6). */
    readonly fromBlock: bigint = 0n,
  ) {
    const chain = chainFor(chainId, rpcUrl);
    this.pub = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
    const account = privateKeyToAccount(relayerKey);
    const wallet = createWalletClient({ chain, account, transport: http(rpcUrl) });
    this.queue = new TxQueue(this.pub, wallet, account);
  }

  async vaultCodeHash(): Promise<Hex> {
    this.codeHash ??= await this.pub.readContract({ address: this.contract, abi: knockBondAbi, functionName: "vaultCodeHash" });
    return this.codeHash;
  }

  async readKnock(id: Hex): Promise<OnChainKnock> {
    const [owner, payer, token, amount, replyBy, state] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "knocks", args: [id],
    });
    return { owner, payer, token, amount, replyBy: BigInt(replyBy), state: Number(state) };
  }

  balanceOf(addr: Address): Promise<bigint> {
    return this.pub.readContract({ address: this.token, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
  }

  async blockTime(): Promise<bigint> {
    return (await this.pub.getBlock()).timestamp;
  }

  send(functionName: string, args: readonly unknown[]): Promise<TransactionReceipt> {
    return this.queue.send({ address: this.contract, abi: knockBondAbi as unknown as Abi, functionName, args });
  }

  openedFrom(receipt: TransactionReceipt) {
    const logs = parseEventLogs({ abi: knockBondAbi, logs: receipt.logs, eventName: "Opened" });
    return logs[0]?.args ?? null;
  }

  /** The Replied event for a knock, if any. Scans from the contract's deploy block (A6). */
  async repliedLog(id: Hex) {
    const logs = await this.pub.getContractEvents({
      address: this.contract, abi: knockBondAbi, eventName: "Replied", args: { knockId: id }, fromBlock: this.fromBlock,
    });
    return logs[0]?.args ?? null;
  }

  /** The Expired event for a knock, if any, from the same start block. */
  async expiredLog(id: Hex) {
    const logs = await this.pub.getContractEvents({
      address: this.contract, abi: knockBondAbi, eventName: "Expired", args: { knockId: id }, fromBlock: this.fromBlock,
    });
    return logs[0]?.args ?? null;
  }
}

export class TermsChain {
  readonly pub: PublicClient;

  constructor(readonly chainId: number, rpcUrl: string, readonly contract: Address) {
    this.pub = createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient;
  }

  async termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }> {
    const [amountUsd, replyWindow, active] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "termsOf", args: [owner],
    });
    return { amountUsd: BigInt(amountUsd), replyWindow: BigInt(replyWindow), active };
  }
}
