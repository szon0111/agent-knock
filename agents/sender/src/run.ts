import { formatUnits, type Address, type Hex, type LocalAccount } from "viem";
import { hydrateTypedData, paymentTarget } from "@agent-knock/shared";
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
  /** Clock in milliseconds and a sleep, both injectable for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** After a requote, how long to wait for the previous authorization to lapse. Default 15 minutes. */
  prevAuthTimeoutMs?: number;
  /**
   * Keep waiting after the knock is held, until the owner or the owner's agent replies, junks it, or the
   * deadline passes; then log the reply. Polls every `outcomePollMs` (default 15 s) for at most
   * `maxOutcomePolls` (default 480, about 2 hours).
   */
  waitForOutcome?: boolean;
  /** Deposit more than the inbox's minimum: the stake in US cents. Checked like the minimum. */
  stakeUsd?: bigint;
  outcomePollMs?: number;
  maxOutcomePolls?: number;
  /** The knock receipt page, logged once after submit so the sender can watch the settlement. */
  receiptUrl?: (knockId: Hex, knockToken: string) => string;
  /** Authorization bounds in seconds (defaults 3360 and 3660); see checks.ts. */
  maxAuthPastQuoteS?: number;
  maxAuthLifetimeS?: number;
}

const REPLACES = "This replaces an expired payment authorization.";
const LAPSE_MARGIN_S = 60n;

const MAX_QUOTES = 3;

/** Start, check, ask, sign, finalize, ask, submit, then wait while the payment is submitted. */
export async function runKnock(o: RunOptions): Promise<{ knockId: Hex; knockToken: string; status: KnockStatus }> {
  const log = o.log ?? ((line: string) => console.log(line));
  let r = await o.client.startKnock({ owner: o.owner, message: o.message, payer: o.account.address, stakeUsd: o.stakeUsd });
  const token = r.knockToken;
  if (!token) throw new Error("the server returned no knock token");
  const knockId = r.knockId;

  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms));
  let previous: { kind: "eip3009" | "permit2"; validBefore: bigint; nonce: Hex; token: Address } | null = null;

  const stopIfUsed = async (p: { kind: "eip3009" | "permit2"; nonce: Hex; token: Address }) => {
    // Fail closed: if the old authorization's state cannot be read, it may have been used, so never sign again.
    let used: boolean | null;
    try {
      used = p.kind === "permit2"
        ? await o.chain.permit2NonceUsed(o.account.address, BigInt(p.nonce))
        : await o.chain.authorizationUsed(p.token, o.account.address, p.nonce);
    } catch (e) {
      throw new SenderCheckError(
        "previous_authorization_unknown",
        `cannot read whether the previous payment authorization was used (${(e as Error).message.split("\n")[0]}); not signing again`,
      );
    }
    if (used === null && p.kind === "permit2") {
      throw new SenderCheckError("previous_authorization_unknown", "cannot read the previous Permit2 nonce; not signing again");
    }
    if (used === true) {
      throw new SenderCheckError("previous_authorization_used", "the previous payment authorization was already used; not signing again");
    }
  };

  /**
   * Never hold two live authorizations. EIP-3009 checks validBefore against block time, so wait until
   * the pinned chain's latest block is more than 60 s past the old validBefore (bounded by the timeout).
   * If the token shows the old authorization as used, the first payment went through: stop.
   */
  const waitForLapse = async (p: { kind: "eip3009" | "permit2"; validBefore: bigint; nonce: Hex; token: Address }) => {
    await stopIfUsed(p);
    const deadline = now() + (o.prevAuthTimeoutMs ?? 15 * 60_000);
    while ((await o.chain.blockTime()) <= p.validBefore + LAPSE_MARGIN_S) {
      if (now() >= deadline) {
        throw new SenderCheckError("previous_authorization_live", `the previous authorization is valid until ${p.validBefore}`);
      }
      log("waiting for the previous payment authorization to expire on-chain before signing again");
      await sleep(5_000);
    }
    await stopIfUsed(p);
  };

  for (let attempt = 1; ; attempt++) {
    if (r.knockId !== knockId) throw new SenderCheckError("knock_id", "the requote changed the knock ID");
    await checkStart(r, {
      owner: o.owner, payer: o.account.address, message: o.message, pinned: o.pinned, chain: o.chain, capPct: o.capPct, now,
      maxAuthPastQuoteS: o.maxAuthPastQuoteS, maxAuthLifetimeS: o.maxAuthLifetimeS, stakeUsd: o.stakeUsd,
    });
    log(`checked: deposit address ${r.depositAddress} matches the pinned contract for inbox ${r.owner}`);
    const [decimals, symbol] = await Promise.all([o.chain.decimals(r.token), o.chain.symbol(r.token)]);
    const amount = `${formatUnits(BigInt(r.tokenTotalRaw), decimals)} ${symbol} (${r.tokenTotalRaw} raw units of token ${r.token})`;
    const target = paymentTarget(r.eip712);
    const via = target.kind === "permit2" ? ` via Permit2 spender ${target.spender}` : "";
    const what = `${amount} from ${r.payer} to deposit address ${r.depositAddress} (inbox ${r.owner})${via}`;
    const ask = `${previous !== null ? `${REPLACES} ` : ""}Sign a payment of ${what}?`;
    if (!(await o.prompt(ask))) throw new SenderStopped("you declined to sign");
    const signature = await o.account.signTypedData(hydrateTypedData(r.eip712) as never);
    previous = { kind: target.kind, validBefore: target.validBefore, nonce: target.nonce, token: target.token };
    try {
      await o.client.finalize(knockId, token, signature);
      if (!(await o.prompt(`Submit the signed payment of ${what}?`))) throw new SenderStopped("you declined to submit");
      await o.client.submit(knockId, token);
      break;
    } catch (e) {
      if (e instanceof KnockApiError && e.code === "requote_required" && attempt < MAX_QUOTES) {
        log("the quote expired; asking for a new one");
        // Wait for the old authorization to lapse BEFORE requoting, so the new 5-minute quote is fresh when signed.
        await waitForLapse(previous);
        r = await o.client.requote(knockId, token);
        continue;
      }
      throw e;
    }
  }

  if (o.receiptUrl) log(`receipt: ${o.receiptUrl(knockId, token)}`);
  let status = await o.client.status(knockId, token);
  for (let i = 0; i < (o.maxPolls ?? 60) && status.state === "submitted"; i++) {
    await Bun.sleep(o.pollMs ?? 5_000);
    status = await o.client.status(knockId, token);
  }
  if (o.waitForOutcome && status.state === "held") {
    log("delivered; waiting for a reply, a junk mark or the deadline");
    for (let i = 0; i < (o.maxOutcomePolls ?? 480) && status.state === "held"; i++) {
      await Bun.sleep(o.outcomePollMs ?? o.pollMs ?? 15_000);
      status = await o.client.status(knockId, token);
    }
  }
  // The reply is untrusted text from the other side: replace terminal control characters, keep newlines.
  if (status.state === "replied" && status.replyText != null) log(`reply: ${status.replyText.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "?")}`);
  else if (status.state === "junked") log("the owner marked this knock as junk and kept the deposit");
  else if (status.state === "expired") log("no reply before the deadline; the deposit was refunded");
  return { knockId, knockToken: token, status };
}
