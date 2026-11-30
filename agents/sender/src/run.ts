import { formatUnits, type Address, type Hex, type LocalAccount } from "viem";
import { hydrateTypedData } from "@agent-knock/shared";
import type { ChainReader } from "./chain";
import { SenderCheckError, checkStart, type Pinned } from "./checks";
import { KnockApiError, type KnockClient, type KnockStatus } from "./client";

export class SenderStopped extends Error {}
export type Prompt = (question: string) => Promise<boolean>;

export interface RunOptions {
  client: KnockClient;
  chain: ChainReader;
  account: LocalAccount;
  pinned: Pinned;
  owner: Address;
  message: string;
  prompt: Prompt;
  log?: (line: string) => void;
  pollMs?: number;
  maxPolls?: number;
  /** Refuse a quote more than this % above the deposit (A1). Default 10. */
  capPct?: number;
}

const MAX_QUOTES = 3;

/** Start, check, ask, sign, finalize, ask, submit, then wait while the payment is submitted. */
export async function runKnock(o: RunOptions): Promise<{ knockId: Hex; knockToken: string; status: KnockStatus }> {
  const log = o.log ?? ((line: string) => console.log(line));
  let r = await o.client.startKnock({ owner: o.owner, message: o.message, payer: o.account.address });
  const token = r.knockToken;
  if (!token) throw new Error("the server returned no knock token");
  const knockId = r.knockId;

  for (let attempt = 1; ; attempt++) {
    if (r.knockId !== knockId) throw new SenderCheckError("knock_id", "the requote changed the knock ID");
    await checkStart(r, {
      owner: o.owner, payer: o.account.address, message: o.message, pinned: o.pinned, chain: o.chain, capPct: o.capPct,
    });
    log(`checked: deposit address ${r.depositAddress} matches the pinned contract for inbox ${r.owner}`);
    const [decimals, symbol] = await Promise.all([o.chain.decimals(r.token), o.chain.symbol(r.token)]);
    const amount = `${formatUnits(BigInt(r.tokenTotalRaw), decimals)} ${symbol} (${r.tokenTotalRaw} raw units of token ${r.token})`;
    const what = `${amount} from ${r.payer} to deposit address ${r.depositAddress} (inbox ${r.owner})`;
    if (!(await o.prompt(`Sign a payment of ${what}?`))) throw new SenderStopped("you declined to sign");
    const signature = await o.account.signTypedData(hydrateTypedData(r.eip712) as never);
    try {
      await o.client.finalize(knockId, token, signature);
      if (!(await o.prompt(`Submit the signed payment of ${what}?`))) throw new SenderStopped("you declined to submit");
      await o.client.submit(knockId, token);
      break;
    } catch (e) {
      if (e instanceof KnockApiError && e.code === "requote_required" && attempt < MAX_QUOTES) {
        log("the quote expired; asking for a new one");
        r = await o.client.requote(knockId, token);
        continue;
      }
      throw e;
    }
  }

  let status = await o.client.status(knockId, token);
  for (let i = 0; i < (o.maxPolls ?? 60) && status.state === "submitted"; i++) {
    await Bun.sleep(o.pollMs ?? 5_000);
    status = await o.client.status(knockId, token);
  }
  return { knockId, knockToken: token, status };
}
