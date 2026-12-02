import type { Address, Hex } from "viem";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { KnockApiError, type Fetcher, type KnockClient, type KnockStatus, type KnockThread, type StartKnockResponse } from "./client";

/** The knock server's MCP endpoint (spec 5.2), behind the same interface as HttpKnockClient. */
export class McpKnockClient implements KnockClient {
  private connecting: Promise<Client> | null = null;

  constructor(private url: string, private fetcher?: Fetcher) {}

  /** One connection, shared by concurrent first calls. */
  private conn(): Promise<Client> {
    this.connecting ??= (async () => {
      const client = new Client({ name: "agent-knock-sender", version: "0.5.0" });
      const f = this.fetcher;
      const transport = new StreamableHTTPClientTransport(
        new URL(this.url),
        f ? { fetch: (u: string | URL, init?: RequestInit) => f(u.toString(), init) } : undefined,
      );
      await client.connect(transport);
      return client;
    })().catch((e) => {
      this.connecting = null; // retry on the next call
      throw e;
    });
    return this.connecting;
  }

  private async call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const client = await this.conn();
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text?: string }[]).find((b) => b.type === "text")?.text ?? "{}";
    let data: { error?: unknown; status?: unknown; message?: unknown };
    try {
      data = JSON.parse(text);
    } catch {
      // The SDK answers invalid arguments with a plain-text isError result, not the server's JSON error.
      if (res.isError) throw new KnockApiError(400, "mcp_invalid_arguments", text.replace(/\s+/g, " ").slice(0, 200));
      throw new KnockApiError(502, "mcp_bad_response", "the MCP server answered with text that is not JSON");
    }
    if (res.isError) {
      throw new KnockApiError(Number(data.status ?? 500), String(data.error ?? "mcp_error"), String(data.message ?? "MCP tool error"));
    }
    return data as T;
  }

  startKnock(i: { owner: Address; message: string; payer: Address; stakeUsd?: bigint }) {
    return this.call<StartKnockResponse>("start_knock", {
      owner: i.owner, message: i.message, payer: i.payer, ...(i.stakeUsd !== undefined ? { stake_usd: Number(i.stakeUsd) } : {}),
    });
  }
  finalize(knockId: Hex, token: string, signature: Hex) {
    return this.call<unknown>("finalize_knock", { knock_id: knockId, knock_token: token, signature });
  }
  submit(knockId: Hex, token: string) {
    return this.call<{ state: string; hspStatus: string | null }>("submit_knock", { knock_id: knockId, knock_token: token });
  }
  requote(knockId: Hex, token: string) {
    return this.call<StartKnockResponse>("requote_knock", { knock_id: knockId, knock_token: token });
  }
  status(knockId: Hex, token: string) {
    return this.call<KnockStatus>("knock_status", { knock_id: knockId, knock_token: token });
  }
  thread(knockId: Hex, token: string) {
    return this.call<KnockThread>("read_thread", { knock_id: knockId, knock_token: token });
  }
  followUp(knockId: Hex, token: string, text: string) {
    return this.call<KnockThread>("send_followup", { knock_id: knockId, knock_token: token, text });
  }

  async close(): Promise<void> {
    const c = this.connecting;
    this.connecting = null;
    if (!c) return;
    try {
      await (await c).close();
    } catch {
      // the connection never opened, or is already closed
    }
  }
}
