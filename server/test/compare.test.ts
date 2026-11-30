import { expect, test } from "bun:test";
import type { Address, Hex } from "viem";
import {
  EXPECTED, TOOLS, createOrderArgs, finalizeArgs, prepareArgs, queryArgs, submitArgs,
} from "../src/hsp/fields";
import {
  SNAPSHOT_BEGIN, SNAPSHOT_END, compareSnapshot, extractSnapshot, formatFindings, type HspSnapshot,
} from "../src/hsp/compare";

const chain = { network: "hashkey-testnet", chainId: 133, token: "0x0000000000000000000000000000000000000abc" as Address, decimals: 6, protocol: "eip3009" };
const sorted = (o: object) => Object.keys(o).sort();

test("EXPECTED args are exactly the keys fields.ts sends", () => {
  const knockId = `0x${"11".repeat(32)}` as Hex;
  expect(sorted(createOrderArgs({ knockId, payTo: chain.token, amountUsdCents: 100n, cartExpiry: new Date(), chain }, "m")))
    .toEqual([...EXPECTED.create_order.args].sort());
  expect(sorted(prepareArgs({ flowId: "f", payer: chain.token, protocol: "eip3009" }))).toEqual([...EXPECTED.prepare_payment.args].sort());
  expect(sorted(finalizeArgs({
    signature: "0x00",
    prepared: { eip712: { domain: {}, types: {}, primaryType: "X", message: {} }, tokenTotalRaw: 1n, quoteExpiresAt: new Date(), cartHash: "c", paymentPayload: {}, paymentMandateContents: {} },
  }))).toEqual([...EXPECTED.finalize_payment.args].sort());
  expect(sorted(submitArgs({ paymentMandateJson: "{}" }))).toEqual([...EXPECTED.submit_payment.args].sort());
  expect(sorted(queryArgs("f", "m"))).toEqual([...EXPECTED.query_payment.args].sort());
  expect(Object.keys(EXPECTED).sort()).toEqual(Object.values(TOOLS).sort());
});

/** A snapshot that matches fields.ts exactly. */
function matching(): HspSnapshot {
  return {
    probedAt: "2026-12-01T00:00:00.000Z", url: "https://hsp.example/", server: { name: "hsp" },
    tools: Object.entries(EXPECTED).map(([name, e]) => ({
      name, inputSchema: { type: "object", properties: Object.fromEntries(e.args.map((a) => [a, {}])), required: [...e.args] },
    })),
    chainConfig: { ok: true, raw: { network: "hashkey-testnet", chain_id: 133, token_address: chain.token, decimals: 6, protocol: "eip3009" } },
  };
}

test("a matching snapshot has no mismatches", () => {
  const f = compareSnapshot(matching());
  expect(f.filter((x) => x.level === "mismatch")).toEqual([]);
  expect(formatFindings(f)).toContain("0 mismatches");
});

test("renamed, newly required and missing fields are mismatches", () => {
  const s = matching();
  const prep = s.tools.find((t) => t.name === "prepare_payment")!;
  prep.inputSchema = { type: "object", properties: { flow_id: {}, payer: {}, protocol: {} }, required: ["flow_id", "payer", "protocol"] };
  s.tools = s.tools.filter((t) => t.name !== "estimate_fee");
  s.chainConfig = { ok: true, raw: { network: "n", chain_id: 133, token: chain.token, decimals: 6, protocol: "x402-exact" } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`prepare_payment: we send "payer_address"`);
  expect(text).toContain(`prepare_payment: the live schema requires "payer"`);
  expect(text).toContain("estimate_fee: tool is missing");
  expect(text).toContain(`get_chain_config: the result has no "token_address"`);
  expect(text).toContain(`protocol "x402-exact"`);
});

test("output schemas are compared when present", () => {
  const s = matching();
  s.tools.find((t) => t.name === "query_payment")!.outputSchema = { type: "object", properties: { status: {}, tx_hash: {} } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`query_payment: we read "tx_signature"`);
  expect(text).toContain(`query_payment: we read "attribution_verified"`);
});

test("a failed get_chain_config is a mismatch", () => {
  const s = { ...matching(), chainConfig: { ok: false as const, error: "HTTP 403: Sorry, you have been blocked" } };
  expect(formatFindings(compareSnapshot(s))).toContain("get_chain_config: the call failed: HTTP 403");
});

test("extractSnapshot reads the block between the markers, ignoring fly ssh noise", () => {
  const s = matching();
  const text = `Connecting to fdaa::2... complete\n${SNAPSHOT_BEGIN}\n${JSON.stringify(s, null, 2)}\n${SNAPSHOT_END}\nError: ssh shell: Process exited with status 0\n`;
  expect(extractSnapshot(text)).toEqual(s);
  expect(extractSnapshot(JSON.stringify(s))).toEqual(s);
});

// Final review, Important 2: the runbook globs docs/hsp/snapshot-*.txt, which sorts oldest first.
test("hsp-compare.ts compares the last (newest) snapshot when given several", () => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/hsp-cmp-${Date.now()}`;
  const blocked = { ...matching(), tools: [], chainConfig: { ok: false as const, error: "Sorry, you have been blocked" } };
  require("node:fs").mkdirSync(dir, { recursive: true });
  require("node:fs").writeFileSync(`${dir}/snapshot-20261201-0900.txt`, `${SNAPSHOT_BEGIN}\n${JSON.stringify(blocked)}\n${SNAPSHOT_END}\n`);
  require("node:fs").writeFileSync(`${dir}/snapshot-20261201-1000.txt`, `${SNAPSHOT_BEGIN}\n${JSON.stringify(matching())}\n${SNAPSHOT_END}\n`);
  const script = new URL("../scripts/hsp-compare.ts", import.meta.url).pathname;
  const r = Bun.spawnSync(["bun", script, `${dir}/snapshot-20261201-0900.txt`, `${dir}/snapshot-20261201-1000.txt`]);
  expect(r.stdout.toString()).toContain("snapshot-20261201-1000.txt");
  expect(r.stdout.toString()).toContain("0 mismatches");
  expect(r.exitCode).toBe(0);
});
