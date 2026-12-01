import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Address, Hex } from "viem";
import type { Db } from "../db";
import { hspEvents } from "../db/schema";
import * as f from "./fields";
import {
  HspError, type CallCtx, type ChainConfig, type CreateOrderInput, type FinalizedPayment, type HspClient,
  type Order, type PaymentQuery, type PreparedPayment,
} from "./types";
import { errText } from "../redact";
import { ipv4Fetch } from "./ipv4fetch";

type Raw = Record<string, unknown>;

/** JSON.stringify with bigints as strings, for logging. */
function jsonSafe(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
}

export class McpHspClient implements HspClient {
  private client: Client | null = null;

  private fetchImpl: typeof fetch;
  private pick: f.ChainPick;

  constructor(
    private url: string, private merchantName: string, private db: Db | null,
    opts: { fetch?: typeof fetch; pick?: f.ChainPick } = {},
  ) {
    this.fetchImpl = opts.fetch ?? ipv4Fetch;
    this.pick = opts.pick ?? {};
  }

  private async conn(): Promise<Client> {
    if (!this.client) {
      const c = new Client({ name: "agent-knock", version: "0.1.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(this.url), { fetch: this.fetchImpl }));
      this.client = c;
    }
    return this.client;
  }

  private async call(tool: string, args: Raw, ctx?: CallCtx): Promise<Raw> {
    let response: unknown = null;
    let error: string | null = null;
    try {
      const c = await this.conn();
      const res = await c.callTool({ name: tool, arguments: args });
      const parts = res.content as { type: string; text?: string }[];
      const text = parts.find((p) => p.type === "text")?.text ?? "null";
      let body: Raw;
      try {
        body = JSON.parse(text) as Raw;
      } catch (parseErr) {
        // A11: a plain-text tool error is still an HSP answer, not a transport failure.
        if (!res.isError) throw parseErr;
        response = text;
        error = text;
        throw new HspError(text, null, tool);
      }
      response = body;
      if (res.isError) {
        const e = f.parseError(body);
        error = e.message;
        throw new HspError(e.message, e.code, tool);
      }
      return body;
    } catch (e) {
      if (!(e instanceof HspError)) {
        error = (e as Error).message ?? String(e);
        this.client = null; // reconnect next time
      }
      throw e;
    } finally {
      await this.log(tool, args, response, error, ctx);
    }
  }

  private async log(tool: string, request: unknown, response: unknown, error: string | null, ctx?: CallCtx) {
    if (!this.db) return;
    try {
      await this.db.insert(hspEvents).values({
        knockId: ctx?.knockId ?? null, tool, request: jsonSafe(request), response: jsonSafe(response), error,
      });
    } catch (e) {
      console.error("[hsp] could not log event:", errText(e));
    }
  }

  async getChainConfig(ctx?: CallCtx): Promise<ChainConfig> {
    return f.parseChainConfig(await this.call(f.TOOLS.getChainConfig, {}, ctx), this.pick);
  }

  async createOrder(i: CreateOrderInput, ctx?: CallCtx): Promise<Order> {
    return f.parseOrder(await this.call(f.TOOLS.createOrder, f.createOrderArgs(i, this.merchantName), ctx));
  }

  async preparePayment(i: { flowId: string; payer: Address; protocol: string }, ctx?: CallCtx): Promise<PreparedPayment> {
    return f.parsePrepared(await this.call(f.TOOLS.preparePayment, f.prepareArgs(i), ctx));
  }

  async finalizePayment(i: { signature: Hex; prepared: PreparedPayment }, ctx?: CallCtx): Promise<FinalizedPayment> {
    return f.parseFinalized(await this.call(f.TOOLS.finalizePayment, f.finalizeArgs(i), ctx));
  }

  async submitPayment(i: { paymentMandateJson: string }, ctx?: CallCtx): Promise<{ status: string | null }> {
    return f.parseSubmit(await this.call(f.TOOLS.submitPayment, f.submitArgs(i), ctx));
  }

  async queryPayment(i: { flowId: string }, ctx?: CallCtx): Promise<PaymentQuery> {
    return f.parseQuery(await this.call(f.TOOLS.queryPayment, f.queryArgs(i.flowId, this.merchantName), ctx));
  }

  async getOrder(i: { flowId: string }, ctx?: CallCtx): Promise<unknown> {
    return this.call(f.TOOLS.getOrder, { flow_id: i.flowId }, ctx);
  }

  async estimateFee(i: { paymentRequestId: string; paymentPayloadBase64: string }, ctx?: CallCtx): Promise<unknown> {
    return this.call(f.TOOLS.estimateFee, f.estimateArgs(i, this.merchantName), ctx);
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => undefined);
    this.client = null;
  }
}
