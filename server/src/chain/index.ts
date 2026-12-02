import {
  createPublicClient, createWalletClient, decodeEventLog, defineChain, erc20Abi, getAddress, http, numberToHex, parseEventLogs,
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

/** Simulation failed: nothing was signed or sent, so no gas was spent. */
export class TxNotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TxNotSentError";
  }
}

/** A transaction was broadcast (gas paid) but its receipt failed or it reverted on-chain. */
export class TxSentError extends Error {
  constructor(readonly hash: Hex, message: string) {
    super(message);
    this.name = "TxSentError";
  }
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
      let request: unknown;
      try {
        ({ request } = await this.pub.simulateContract({ ...req, account: this.account } as never));
      } catch (e) {
        throw new TxNotSentError((e as Error).message);
      }
      const hash = await this.wallet.writeContract(request as never);
      // From here on the transaction is out and gas is spent: failures carry the hash.
      let receipt: TransactionReceipt;
      try {
        receipt = await this.pub.waitForTransactionReceipt({ hash });
      } catch (e) {
        throw new TxSentError(hash, `transaction ${hash} sent, receipt failed: ${(e as Error).message}`);
      }
      if (receipt.status !== "success") throw new TxSentError(hash, `transaction ${hash} reverted`);
      return receipt;
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}

/** A relayer queue for one chain. Share it between objects on the same chain ID. */
export function makeQueue(chainId: number, rpcUrl: string, key: Hex): TxQueue {
  const chain = chainFor(chainId, rpcUrl);
  const account = privateKeyToAccount(key);
  const pub = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
  return new TxQueue(pub, createWalletClient({ chain, account, transport: http(rpcUrl) }), account);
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
    queue?: TxQueue,
  ) {
    const chain = chainFor(chainId, rpcUrl);
    this.pub = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
    this.queue = queue ?? makeQueue(chainId, rpcUrl, relayerKey);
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

  nonces(owner: Address): Promise<bigint> {
    return this.pub.readContract({ address: this.contract, abi: knockBondAbi, functionName: "nonces", args: [owner] });
  }

  async delegateOf(owner: Address): Promise<Address> {
    return getAddress(await this.pub.readContract({ address: this.contract, abi: knockBondAbi, functionName: "delegateOf", args: [owner] }));
  }

  /** Per-inbox counters (contract keys them by owner and payer). */
  async recordOf(owner: Address, payer: Address): Promise<{ replied: bigint; junked: bigint; expired: bigint }> {
    const [replied, junked, expired] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "recordOf", args: [owner, payer],
    });
    return { replied: BigInt(replied), junked: BigInt(junked), expired: BigInt(expired) };
  }

  /** The Replied event in a receipt, if any. */
  repliedFrom(receipt: TransactionReceipt): { knockId: Hex; replyHash: Hex; by: Address } | null {
    const logs = parseEventLogs({ abi: knockBondAbi, logs: receipt.logs, eventName: "Replied" });
    const a = logs[0]?.args;
    return a ? { knockId: a.knockId, replyHash: a.replyHash, by: getAddress(a.by) } : null;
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

  /**
   * Every KnockBond event whose first indexed argument is this knock ID (Opened, Replied, Junked,
   * Expired, Rescued, RefundedShort), oldest first, with the transaction hash. For the knock receipt.
   */
  async knockLogs(id: Hex): Promise<{ event: string; txHash: Hex; blockNumber: bigint }[]> {
    const raw = (await this.pub.request({
      method: "eth_getLogs",
      params: [{ address: this.contract, fromBlock: numberToHex(this.fromBlock), toBlock: "latest", topics: [null, id] }],
    } as never)) as { topics: [Hex, ...Hex[]]; data: Hex; transactionHash: Hex; blockNumber: Hex; logIndex: Hex }[];
    const out: { event: string; txHash: Hex; blockNumber: bigint; logIndex: number }[] = [];
    for (const l of raw) {
      try {
        const d = decodeEventLog({ abi: knockBondAbi, topics: l.topics, data: l.data });
        out.push({ event: d.eventName, txHash: l.transactionHash, blockNumber: BigInt(l.blockNumber), logIndex: Number(l.logIndex) });
      } catch {
        // not a KnockBond event with this layout: skip it
      }
    }
    out.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
    return out.map(({ event, txHash, blockNumber }) => ({ event, txHash, blockNumber }));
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

  constructor(readonly chainId: number, rpcUrl: string, readonly contract: Address, readonly queue: TxQueue | null = null) {
    this.pub = createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient;
  }

  async termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }> {
    const [amountUsd, replyWindow, active] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "termsOf", args: [owner],
    });
    return { amountUsd: BigInt(amountUsd), replyWindow: BigInt(replyWindow), active };
  }

  nonces(owner: Address): Promise<bigint> {
    return this.pub.readContract({ address: this.contract, abi: knockBondAbi, functionName: "nonces", args: [owner] });
  }

  send(functionName: string, args: readonly unknown[]): Promise<TransactionReceipt> {
    if (!this.queue) throw new TxNotSentError("no relayer for the terms chain");
    return this.queue.send({ address: this.contract, abi: knockBondAbi as unknown as Abi, functionName, args });
  }
}
