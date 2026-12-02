import type { Address, Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";

export interface StartKnockResponse {
  knockId: Hex;
  state: string;
  owner: Address;
  payer: Address;
  token: Address;
  amount: string;
  replyWindow: string;
  messageHash: Hex;
  nonce: Hex;
  depositAddress: Address;
  contract: Address;
  chainId: number;
  eip712: TypedDataJson;
  tokenTotalRaw: string;
  quoteExpiresAt: string | null;
  hspMode: string;
  knockToken?: string;
}

export interface KnockStatus {
  knockId: Hex;
  state: string;
  hspStatus: string | null;
  replyBy: string | null;
  statusReason?: string | null;
  replyText?: string | null;
  repliedBy?: string | null;
}

/** A knock's thread after a reply. Messages are from the sender or the owner. */
export interface KnockThread {
  open: boolean;
  closesAt: string | null;
  canSend: boolean;
  messages: { author: "sender" | "owner"; text: string; at: string }[];
}

/** How the sender talks to a knock server: HttpKnockClient or McpKnockClient. */
export interface KnockClient {
  startKnock(i: { owner: Address; message: string; payer: Address; stakeUsd?: bigint }): Promise<StartKnockResponse>;
  finalize(knockId: Hex, token: string, signature: Hex): Promise<unknown>;
  submit(knockId: Hex, token: string): Promise<{ state: string; hspStatus: string | null }>;
  requote(knockId: Hex, token: string): Promise<StartKnockResponse>;
  status(knockId: Hex, token: string): Promise<KnockStatus>;
  /** After a reply: read the thread, or send one follow-up (then wait for the owner's answer). */
  thread?(knockId: Hex, token: string): Promise<KnockThread>;
  followUp?(knockId: Hex, token: string, text: string): Promise<KnockThread>;
}

export class KnockApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(`${status} ${code}: ${message}`);
  }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpKnockClient implements KnockClient {
  constructor(private baseUrl: string, private fetcher: Fetcher = fetch) {}

  private async call<T>(method: "GET" | "POST", path: string, token?: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (method === "POST") headers["content-type"] = "application/json";
    const res = await this.fetcher(new URL(path, this.baseUrl).toString(), {
      method, headers, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new KnockApiError(res.status, data.error ?? "http_error", data.message ?? res.statusText);
    return data as T;
  }

  startKnock(i: { owner: Address; message: string; payer: Address; stakeUsd?: bigint }) {
    return this.call<StartKnockResponse>("POST", `/i/${i.owner}/knocks`, undefined, {
      message: i.message, payer: i.payer, ...(i.stakeUsd !== undefined ? { stakeUsd: Number(i.stakeUsd) } : {}),
    });
  }
  finalize(knockId: Hex, token: string, signature: Hex) {
    return this.call<unknown>("POST", `/knocks/${knockId}/finalize`, token, { signature });
  }
  submit(knockId: Hex, token: string) {
    return this.call<{ state: string; hspStatus: string | null }>("POST", `/knocks/${knockId}/submit`, token);
  }
  requote(knockId: Hex, token: string) {
    return this.call<StartKnockResponse>("POST", `/knocks/${knockId}/requote`, token);
  }
  status(knockId: Hex, token: string) {
    return this.call<KnockStatus>("GET", `/knocks/${knockId}`, token);
  }
  thread(knockId: Hex, token: string) {
    return this.call<KnockThread>("GET", `/knocks/${knockId}/thread`, token);
  }
  followUp(knockId: Hex, token: string, text: string) {
    return this.call<KnockThread>("POST", `/knocks/${knockId}/thread`, token, { text });
  }
}
