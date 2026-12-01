import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { TOOLS } from "./fields";
import type { HspSnapshot, ToolSchema } from "./compare";
import { errText } from "../redact";
import { ipv4Fetch } from "./ipv4fetch";

/** The only tool the probe calls. It creates nothing: no order, no payment. */
export const PROBE_CALLS = [TOOLS.getChainConfig] as const;

/** One line, at most 300 characters: the title and headline of an HTML page, or the start of any text. */
function short(text: string): string {
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1];
  const h1 = /<h1[^>]*>([^<]*)<\/h1>/i.exec(text)?.[1];
  const s = title || h1 ? [title, h1].filter(Boolean).join(" | ") : text;
  return s.replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * Reads the live HSP schema: tools with their input and output schemas, and get_chain_config.
 * Never throws; a failure is recorded in the snapshot. Run it on the allowlisted machine.
 */
export async function probeHsp(url: string, fetchImpl: typeof fetch = ipv4Fetch): Promise<HspSnapshot> {
  const snap: HspSnapshot = { probedAt: new Date().toISOString(), url, server: null, tools: [], chainConfig: { ok: false, error: "not run" } };
  const client = new Client({ name: "agent-knock-probe", version: "0.5.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { fetch: fetchImpl }));
  } catch (e) {
    snap.chainConfig = { ok: false, error: short(`connect failed: ${errText(e)}`) };
    return snap;
  }
  try {
    snap.server = client.getServerVersion() ?? null;
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      for (const t of page.tools) {
        snap.tools.push({
          name: t.name, description: t.description,
          inputSchema: t.inputSchema as ToolSchema["inputSchema"],
          outputSchema: (t as { outputSchema?: ToolSchema["outputSchema"] }).outputSchema,
        });
      }
      cursor = page.nextCursor;
    } while (cursor);

    const res = await client.callTool({ name: PROBE_CALLS[0], arguments: {} });
    const text = (res.content as { type: string; text?: string }[]).find((p) => p.type === "text")?.text ?? "";
    if (res.isError) {
      snap.chainConfig = { ok: false, error: short(`get_chain_config error: ${text}`) };
    } else {
      try {
        snap.chainConfig = { ok: true, raw: JSON.parse(text) as Record<string, unknown> };
      } catch {
        snap.chainConfig = { ok: false, error: short(`get_chain_config answered text that is not JSON: ${text}`) };
      }
    }
  } catch (e) {
    snap.chainConfig = { ok: false, error: short(errText(e)) };
  } finally {
    await client.close().catch(() => undefined);
  }
  return snap;
}
