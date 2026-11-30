import { EXPECTED, TOOLS, parseChainConfig } from "./fields";

export const SNAPSHOT_BEGIN = "-----BEGIN HSP SNAPSHOT-----";
export const SNAPSHOT_END = "-----END HSP SNAPSHOT-----";

export interface ToolSchema {
  name: string;
  description?: string;
  inputSchema?: { type?: string; properties?: Record<string, unknown>; required?: string[] };
  outputSchema?: { type?: string; properties?: Record<string, unknown> };
}

/** What the probe saw on the live HSP server. Holds no secrets. */
export interface HspSnapshot {
  probedAt: string;
  url: string;
  server: unknown;
  tools: ToolSchema[];
  chainConfig: { ok: true; raw: Record<string, unknown> } | { ok: false; error: string };
}

export interface Finding {
  level: "mismatch" | "info";
  tool: string;
  message: string;
}

/** Every difference between the live schema and what fields.ts sends and reads. */
export function compareSnapshot(s: HspSnapshot): Finding[] {
  const out: Finding[] = [];
  const miss = (tool: string, message: string) => out.push({ level: "mismatch", tool, message });
  const byName = new Map(s.tools.map((t) => [t.name, t]));

  for (const [tool, exp] of Object.entries(EXPECTED)) {
    const live = byName.get(tool);
    if (!live) {
      miss(tool, "tool is missing on the live server");
      continue;
    }
    const props = Object.keys(live.inputSchema?.properties ?? {});
    for (const a of exp.args) {
      if (!props.includes(a)) miss(tool, `we send "${a}", the live input schema has no such field (it has: ${props.join(", ") || "none"})`);
    }
    for (const r of live.inputSchema?.required ?? []) {
      if (!exp.args.includes(r)) miss(tool, `the live schema requires "${r}", which we do not send`);
    }
    const outProps = live.outputSchema?.properties;
    if (outProps) {
      for (const r of exp.result) if (!(r in outProps)) miss(tool, `we read "${r}", the live output schema has no such field`);
    } else if (exp.result.length > 0) {
      out.push({ level: "info", tool, message: "no output schema; its result fields are confirmed on the first live call" });
    }
  }
  for (const t of s.tools) {
    if (!(t.name in EXPECTED)) out.push({ level: "info", tool: t.name, message: "extra live tool, not used" });
  }

  const cc = TOOLS.getChainConfig;
  if (!s.chainConfig.ok) {
    miss(cc, `the call failed: ${s.chainConfig.error}`);
  } else {
    const raw = s.chainConfig.raw;
    for (const k of EXPECTED.get_chain_config.result) {
      if (!(k in raw)) miss(cc, `the result has no "${k}" (it has: ${Object.keys(raw).join(", ")})`);
    }
    // Checked on the raw value, so it is reported even when parseChainConfig throws.
    const protocol = String(raw.protocol);
    if (protocol !== "eip3009" && protocol !== "permit2") miss(cc, `protocol "${protocol}" is neither eip3009 nor permit2`);
    try {
      const c = parseChainConfig(raw);
      if (!Number.isInteger(c.chainId) || c.chainId <= 0) miss(cc, `chain_id ${String(raw.chain_id)} is not a positive integer`);
      if (!Number.isInteger(c.decimals) || c.decimals < 2) miss(cc, `decimals ${String(raw.decimals)} is not an integer of 2 or more`);
      out.push({ level: "info", tool: cc, message: `chain ${c.chainId} (${c.network}), token ${c.token}, ${c.decimals} decimals, protocol ${c.protocol}` });
    } catch (e) {
      miss(cc, `parseChainConfig failed: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return out;
}

export function formatFindings(f: Finding[]): string {
  const lines = f.map((x) => `${x.level === "mismatch" ? "MISMATCH" : "note    "} ${x.tool}: ${x.message}`);
  const n = f.filter((x) => x.level === "mismatch").length;
  lines.push(`${n} mismatches, ${f.length - n} notes`);
  return lines.join("\n");
}

/** Reads a snapshot from probe output: the JSON between the markers, or the whole text. */
export function extractSnapshot(text: string): HspSnapshot {
  const a = text.indexOf(SNAPSHOT_BEGIN);
  const b = text.indexOf(SNAPSHOT_END);
  const body = a >= 0 && b > a ? text.slice(a + SNAPSHOT_BEGIN.length, b) : text;
  return JSON.parse(body) as HspSnapshot;
}
