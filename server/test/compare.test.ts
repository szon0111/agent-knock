import { expect, test } from "bun:test";
import { getAddress, type Address, type Hex } from "viem";
import {
  EXPECTED, TOOLS, createOrderArgs, finalizeArgs, parseChainConfig, parseQuery, parseSubmit, prepareArgs, queryArgs, submitArgs,
} from "../src/hsp/fields";
import {
  SNAPSHOT_BEGIN, SNAPSHOT_END, compareSnapshot, extractSnapshot, formatFindings, type HspSnapshot,
} from "../src/hsp/compare";

const chain = { network: "hashkey-testnet", chainId: 133, token: "0x0000000000000000000000000000000000000abc" as Address, decimals: 6, protocol: "eip3009", symbol: "USDC" };
/** get_chain_config in the live shape (2026-12-01): lists of networks and tokens. */
const liveRaw = (protocol = "eip3009") => ({
  networks: [{ chain_id: 133, name: "hashkey-testnet", display_name: "HashKey Chain Testnet", is_testnet: true }],
  tokens: [{ address: chain.token, chain_id: 133, decimals: 6, payment_protocol: protocol, symbol: "USDC", version: "2" }],
});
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
    chainConfig: { ok: true, raw: liveRaw() },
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
  prep.inputSchema = { type: "object", properties: { flow_id: {}, payer_address: {}, protocol: {} }, required: ["flow_id", "payer_address", "protocol"] };
  s.tools = s.tools.filter((t) => t.name !== "estimate_fee");
  s.chainConfig = { ok: true, raw: { network: "n", chain_id: 133, token_address: chain.token, decimals: 6, protocol: "eip3009" } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`prepare_payment: we send "payer"`);
  expect(text).toContain(`prepare_payment: the live schema requires "payer_address"`);
  expect(text).toContain("estimate_fee: tool is missing");
  expect(text).toContain(`get_chain_config: the result has no "networks"`);
});

test("a token protocol other than eip3009 or permit2 is a mismatch", () => {
  const s = { ...matching(), chainConfig: { ok: true as const, raw: liveRaw("x402-exact") } };
  expect(formatFindings(compareSnapshot(s))).toContain(`protocol "x402-exact"`);
});

test("output schemas are compared when present", () => {
  const s = matching();
  s.tools.find((t) => t.name === "query_payment")!.outputSchema = { type: "object", properties: { status: {}, tx_hash: {} } };
  const text = formatFindings(compareSnapshot(s));
  expect(text).toContain(`query_payment: we read "payment"`);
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

// Step 5 (2026-12-01): the first live snapshot, taken from the Fly machine over IPv4.
const LIVE = new URL("../../docs/hsp/snapshot-20261201-150441.txt", import.meta.url).pathname;

test("the live HSP snapshot of 2026-12-01 has no mismatches for chain 133 USDC", async () => {
  const f = compareSnapshot(extractSnapshot(await Bun.file(LIVE).text()), { chainId: 133, symbol: "USDC" });
  expect(f.filter((x) => x.level === "mismatch")).toEqual([]);
  expect(formatFindings(f)).toContain(
    "chain 133 (hashkey-testnet), token USDC 0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6, 6 decimals, protocol eip3009",
  );
});

test("with several networks and no chain chosen, the comparison says to set HSP_CHAIN_ID", async () => {
  const f = compareSnapshot(extractSnapshot(await Bun.file(LIVE).text()));
  expect(formatFindings(f)).toContain("HSP_CHAIN_ID");
});

test("parseChainConfig picks the network and token by chain ID and symbol", () => {
  const raw = {
    networks: [{ chain_id: 1, name: "a" }, { chain_id: 133, name: "hashkey-testnet" }],
    tokens: [
      { address: "0x0000000000000000000000000000000000000001", chain_id: 1, decimals: 6, payment_protocol: "eip3009", symbol: "USDC" },
      { address: "0x0000000000000000000000000000000000000002", chain_id: 133, decimals: 6, payment_protocol: "permit2", symbol: "USDT" },
      { address: chain.token, chain_id: 133, decimals: 6, payment_protocol: "eip3009", symbol: "USDC" },
    ],
  };
  expect(parseChainConfig(raw, { chainId: 133, symbol: "USDC" })).toEqual({ ...chain, token: getAddress(chain.token) });
  expect(parseChainConfig(raw, { chainId: 133, symbol: "USDT" }).protocol).toBe("permit2");
  expect(() => parseChainConfig(raw, { chainId: 133, symbol: "DAI" })).toThrow("no DAI token on chain 133");
  expect(() => parseChainConfig(raw, { chainId: 5, symbol: "USDC" })).toThrow("no network with chain ID 5");
  expect(() => parseChainConfig(raw, {})).toThrow("HSP_CHAIN_ID");
  // One network: no chain ID needed. The symbol defaults to USDC.
  expect(parseChainConfig(liveRaw()).chainId).toBe(133);
});

test("parseQuery reads the transaction hash and reason from the payment record", () => {
  const q = parseQuery({
    status: "payment-safe", attribution_verified: true, merchant_name: "m",
    payment: { tx_signature: "0xabc", status_reason: "ok", status: "payment-safe" },
  });
  expect(q).toEqual({ status: "payment-safe", txSignature: "0xabc", attributionVerified: true, statusReason: "ok" });
  expect(parseQuery({ status: "payment-required", attribution_verified: false, payment: { tx_signature: "" } }))
    .toEqual({ status: "payment-required", txSignature: null, attributionVerified: false, statusReason: null });
  expect(parseQuery({ status: "payment-required", attribution_verified: true }).txSignature).toBeNull();
});

test("parseSubmit reads a status from data, and never makes one up", () => {
  expect(parseSubmit({ data: { status: "payment-submitted" } })).toEqual({ status: "payment-submitted" });
  expect(parseSubmit({ data: { code: 0 } })).toEqual({ status: null });
  expect(parseSubmit({})).toEqual({ status: null });
});
