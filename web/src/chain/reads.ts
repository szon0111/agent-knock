import { createPublicClient, http, type Address, type Chain, type PublicClient } from "viem";
import { knockBondAbi } from "@agent-knock/shared";

export type RecordCounts = { replied: bigint; junked: bigint; expired: bigint };

export interface RecordReader {
  readRecord(contract: Address, owner: Address, payer: Address): Promise<RecordCounts>;
}

/** Records are per inbox: recordOf(owner, payer). */
export async function readRecord(
  client: Pick<PublicClient, "readContract">, contract: Address, owner: Address, payer: Address,
): Promise<RecordCounts> {
  const [replied, junked, expired] = (await client.readContract({
    address: contract, abi: knockBondAbi, functionName: "recordOf", args: [owner, payer],
  })) as readonly [bigint, bigint, bigint];
  return { replied, junked, expired };
}

export function makeReader(chains: Chain[]): (chainId: number) => RecordReader | null {
  return (chainId) => {
    const chain = chains.find((c) => c.id === chainId);
    if (!chain) return null;
    const client = createPublicClient({ chain, transport: http() });
    return { readRecord: (contract, owner, payer) => readRecord(client, contract, owner, payer) };
  };
}
