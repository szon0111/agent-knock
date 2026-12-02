import { and, eq, gt, sql } from "drizzle-orm";
import { getAddress, keccak256, recoverTypedDataAddress, toBytes, zeroAddress, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { TxNotSentError, TxSentError, type TxQueue } from "../chain";
import { knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { inboxes, knocks, relays, type Knock } from "../db/schema";
import { transition } from "../db/transition";
import { liveWindow, relayReply } from "../knocks/replies";
import { ApiError } from "../errors";
import { ThreadService } from "../knocks/thread";
import { KnockService, floorAmountOf } from "../knocks/service";
import { assertKnockId } from "../knocks/id";
import type { Runtime } from "../runtime";
import { delegateAccount } from "./delegate";
import { boolField, nowSec, sigField, textField, uintIn } from "./input";
import { errText } from "../redact";

export const MIN_REPLY_WINDOW = 60n;
export const MAX_REPLY_WINDOW = 2_592_000n;
const UINT64_MAX = 2n ** 64n - 1n;
const UINT256_MAX = 2n ** 256n - 1n;

/**
 * One in-process lock for relay reservations. Correct only because the server
 * runs on exactly one machine (spec 3.8); two machines would need a database lock.
 */
let reserveTail: Promise<unknown> = Promise.resolve();
function withReserveLock<T>(fn: () => Promise<T>): Promise<T> {
  const p = reserveTail.then(fn, fn);
  reserveTail = p.catch(() => undefined);
  return p;
}

export class OwnerService {
  constructor(protected rt: Runtime) {}

  protected get db() {
    return this.rt.db;
  }

  protected master(): Hex {
    const m = this.rt.config.delegateMasterSecret;
    if (!m) throw new ApiError(503, "not_configured", "the delegate is not configured on this server");
    return m;
  }

  /** Recovers a typed-data signer; any malformed signature is a 401, never a 500. */
  protected async signer(args: Parameters<typeof recoverTypedDataAddress>[0]): Promise<Address> {
    try {
      return getAddress(await recoverTypedDataAddress(args));
    } catch {
      throw new ApiError(401, "bad_signature", "the signature does not match");
    }
  }

  protected async relay(send: () => Promise<TransactionReceipt>): Promise<TransactionReceipt> {
    try {
      return await send();
    } catch (e) {
      console.error("[relay]", errText(e));
      throw new ApiError(409, "relay_reverted", "the transaction would revert, so nothing was sent");
    }
  }

  /**
   * Gas-drain caps for owner-initiated terms/delegate relays: per owner per day,
   * across all owners per hour, and per client IP per hour (anyone can make new
   * wallets and sign in).
   */
  /**
   * Re-checks every cap and inserts a pending relays row (txHash NULL) under
   * one lock, so concurrent requests cannot all pass the count before any row
   * exists. Returns the reservation's ID.
   */
  private reserveRelay(owner: Address, ip: string, kind: "terms" | "delegate"): Promise<number> {
    return withReserveLock(async () => {
      await this.checkRelayCap(owner, ip);
      const [row] = await this.db.insert(relays).values({ owner, kind, ip, txHash: null }).returning({ id: relays.id });
      return row!.id;
    });
  }

  /**
   * Runs the floor check and the relay for a reservation. The row is deleted
   * only when nothing was signed: the floor refused, or simulation failed
   * (TxNotSentError). Any later error may have spent gas, so the row stays and
   * counts toward every cap: `failed` with the hash when one is known
   * (TxSentError), otherwise `unknown`.
   */
  private async relayReserved(id: number, chain: Parameters<OwnerService["relayerFloor"]>[0], send: () => Promise<TransactionReceipt>) {
    try {
      await this.relayerFloor(chain);
    } catch (e) {
      await this.db.delete(relays).where(eq(relays.id, id));
      throw e;
    }
    let receipt: TransactionReceipt;
    try {
      receipt = await send();
    } catch (e) {
      console.error("[relay]", errText(e));
      if (e instanceof TxNotSentError) {
        await this.db.delete(relays).where(eq(relays.id, id));
        throw new ApiError(409, "relay_reverted", "the transaction would revert, so nothing was sent");
      }
      if (e instanceof TxSentError) {
        await this.db.update(relays).set({ txHash: e.hash, status: "failed" }).where(eq(relays.id, id));
      } else {
        await this.db.update(relays).set({ status: "unknown" }).where(eq(relays.id, id));
      }
      throw new ApiError(409, "relay_failed", "the transaction may have been sent but did not succeed");
    }
    await this.db.update(relays).set({ txHash: receipt.transactionHash, status: "sent" }).where(eq(relays.id, id));
    return receipt;
  }

  private async checkRelayCap(owner: Address, ip: string) {
    const count = async (where: ReturnType<typeof and>) => {
      const [r] = await this.db.select({ n: sql<number>`count(*)::int` }).from(relays).where(where);
      return r!.n;
    };
    const day = new Date(Date.now() - 86_400_000);
    const hour = new Date(Date.now() - 3_600_000);
    if ((await count(and(eq(relays.owner, owner), gt(relays.createdAt, day)))) >= this.rt.config.relayPerOwnerPerDay) {
      throw new ApiError(429, "relay_limit", "too many terms or delegate changes today; try again tomorrow");
    }
    if ((await count(and(gt(relays.createdAt, hour)))) >= this.rt.config.relayGlobalPerHour) {
      throw new ApiError(429, "relay_rate_limited", "too many changes on this server in the last hour; try again later");
    }
    if ((await count(and(eq(relays.ip, ip), gt(relays.createdAt, hour)))) >= this.rt.config.relayIpPerHour) {
      throw new ApiError(429, "relay_rate_limited", "too many changes from your network in the last hour; try again later");
    }
  }

  /**
   * Balance floor for owner-initiated relays only. The server's own jobs (open,
   * refundShort, expire, the agent's reply) never check it: they protect senders' money.
   */
  protected async relayerFloor(chain: { pub: PublicClient; queue: TxQueue | null; chainId: number }) {
    if (!chain.queue) return;
    const bal = await chain.pub.getBalance({ address: chain.queue.account.address });
    if (bal < this.rt.config.relayerMinBalanceWei) {
      console.error(`[relay] relayer balance ${bal} wei on chain ${chain.chainId} is below the floor; owner relays refused`);
      throw new ApiError(503, "relayer_low_balance", "the server cannot relay right now; try again later");
    }
  }

  private deadline(v: unknown): bigint {
    const d = uintIn(v, 0n, UINT256_MAX, "deadline");
    if (d <= nowSec()) throw new ApiError(400, "deadline_passed", "the signature's deadline has passed");
    return d;
  }

  async setTerms(owner: Address, b: Record<string, unknown>, ip: string) {
    const { terms } = this.rt.readyParts();
    const amountUsd = uintIn(b.amountUsd, 1n, UINT64_MAX, "amountUsd");
    const replyWindow = uintIn(b.replyWindow, MIN_REPLY_WINDOW, MAX_REPLY_WINDOW, "replyWindow");
    const active = boolField(b.active, "active");
    const deadline = this.deadline(b.deadline);
    const signature = sigField(b.signature);
    const nonce = await terms.nonces(owner);
    const signer = await this.signer({
      domain: knockBondDomain(terms.chainId, terms.contract), types: knockBondTypes, primaryType: "SetTerms",
      message: { owner, amountUsd, replyWindow, active, nonce, deadline }, signature,
    });
    if (signer !== owner) throw new ApiError(401, "bad_signature", "the signature does not match");
    const reservation = await this.reserveRelay(owner, ip, "terms");
    const receipt = await this.relayReserved(reservation, terms,
      () => terms.send("setTermsBySig", [owner, amountUsd, replyWindow, active, deadline, signature]));
    return { txHash: receipt.transactionHash };
  }

  async setDelegate(owner: Address, b: Record<string, unknown>, ip: string) {
    const { payment } = this.rt.readyParts();
    const derived = delegateAccount(this.master(), owner).address;
    const on = boolField(b.on, "on");
    const delegate = on ? derived : zeroAddress;
    const deadline = this.deadline(b.deadline);
    const signature = sigField(b.signature);
    const nonce = await payment.nonces(owner);
    const signer = await this.signer({
      domain: knockBondDomain(payment.chainId, payment.contract), types: knockBondTypes, primaryType: "SetDelegate",
      message: { owner, delegate, nonce, deadline }, signature,
    });
    if (signer !== owner) throw new ApiError(401, "bad_signature", "the signature does not match");
    const reservation = await this.reserveRelay(owner, ip, "delegate");
    const receipt = await this.relayReserved(reservation, payment,
      () => payment.send("setDelegateBySig", [owner, delegate, deadline, signature]));
    await this.db.insert(inboxes).values({ owner, delegateAddress: derived, delegateOn: on })
      .onConflictDoUpdate({ target: inboxes.owner, set: { delegateAddress: derived, delegateOn: on } });
    return { txHash: receipt.transactionHash, delegate };
  }

  async setNote(owner: Address, b: Record<string, unknown>) {
    const note = textField(b.note, 500, "note", true);
    await this.db.insert(inboxes).values({ owner, note }).onConflictDoUpdate({ target: inboxes.owner, set: { note } });
    return { note };
  }

  async inbox(owner: Address) {
    const rows = await new KnockService(this.rt).listDelivered(owner);
    const [box] = await this.db.select().from(inboxes).where(eq(inboxes.owner, owner));
    const master = this.rt.config.delegateMasterSecret;
    const derived = master ? delegateAccount(master, owner).address : null;
    let delegateOn = false;
    if (this.rt.isReady() && derived) {
      try {
        delegateOn = (await this.rt.readyParts().payment.delegateOf(owner)) === derived;
      } catch (e) {
        console.error("[inbox] chain read failed:", errText(e));
      }
    }
    // Exact shape the web app reads (Plan 3W, web/src/api/types.ts). The web reads nonces from the chain itself.
    const threads = await new ThreadService(this.rt).forOwner(rows);
    return {
      owner, note: box?.note ?? "", delegateAddress: derived, delegateOn,
      knocks: rows.map((k) => ({ ...this.view(k), thread: threads.get(k.id) ?? null })),
    };
  }

  /** amount: raw units, decimal string. replyBy: Unix seconds, decimal string. */
  protected view(k: Knock) {
    return {
      knockId: k.id, state: k.state, payer: getAddress(k.payer), message: k.message, amount: k.amount, replyBy: k.replyBy,
      floorAmount: floorAmountOf(k, this.rt.chainConfig?.decimals ?? null),
      summary: k.agentSummary, suggestion: k.agentSuggestion, draft: k.agentDraft,
      replyText: k.replyText, repliedBy: k.repliedBy, createdAt: k.createdAt.toISOString(),
    };
  }

  /** The owner's own knock, or 404 (never 403, so knock IDs of other inboxes are not confirmed). */
  private async ownKnock(owner: Address, id: string): Promise<Knock> {
    id = assertKnockId(id);
    const [row] = await this.db.select().from(knocks).where(eq(knocks.id, id));
    if (!row || getAddress(row.owner) !== owner) throw new ApiError(404, "not_found", "no such knock in your inbox");
    if (row.state !== "held") throw new ApiError(409, "bad_state", `this knock is ${row.state}`);
    return row;
  }

  async reply(owner: Address, id: string, b: Record<string, unknown>) {
    const { payment } = this.rt.readyParts();
    const text = textField(b.text, 2000, "text");
    const signature = sigField(b.signature);
    const row = await this.ownKnock(owner, id);
    const replyHash = keccak256(toBytes(text));
    const signer = await this.signer({
      domain: knockBondDomain(payment.chainId, payment.contract), types: knockBondTypes, primaryType: "Reply",
      message: { knockId: row.id as Hex, replyHash }, signature,
    });
    if (signer !== owner) throw new ApiError(401, "bad_signature", "the signature does not match this text");
    await liveWindow(this.rt, row.id);
    await this.relayerFloor(payment);
    return relayReply(this.rt, row.id, text, replyHash, signature, "owner");
  }

  async junk(owner: Address, id: string, b: Record<string, unknown>) {
    const { payment } = this.rt.readyParts();
    const signature = sigField(b.signature);
    const row = await this.ownKnock(owner, id);
    const signer = await this.signer({
      domain: knockBondDomain(payment.chainId, payment.contract), types: knockBondTypes, primaryType: "Junk",
      message: { knockId: row.id as Hex }, signature,
    });
    const master = this.rt.config.delegateMasterSecret;
    if (master && signer === delegateAccount(master, owner).address) {
      throw new ApiError(403, "delegate_cannot_junk", "only the owner can mark a knock as junk");
    }
    if (signer !== owner) throw new ApiError(401, "bad_signature", "the signature does not match");
    await liveWindow(this.rt, row.id);
    await this.relayerFloor(payment);
    const receipt = await this.relay(() => payment.send("junkBySig", [row.id, signature]));
    await transition(this.db, row.id, ["held"], "junked");
    return { txHash: receipt.transactionHash, state: "junked" as const };
  }
}
