/**
 * Demo Day pre-flight: read-only checks of everything the live demo depends on. Sends nothing, signs
 * nothing, needs no secret. Exit code 0 when every required check passes, 1 otherwise.
 *
 *   bun server/scripts/preflight.ts
 *
 * Settings (environment, all optional; defaults are the live demo):
 *   SERVER        https://agent-knock.fly.dev
 *   OWNER         the demo inbox owner
 *   SENDER        the demo sender wallet
 *   RELAYER       the server's relayer
 *   NEED_USDC     the sender's Sepolia USDC needed for the demo (default 8: a 5 USD stake, a 1 USD knock, margin)
 *   RECEIPTS      comma-separated knock IDs whose receipts must load (default: the four README receipts)
 */
import { createPublicClient, erc20Abi, formatEther, formatUnits, getAddress, http, parseAbi, zeroAddress, type Address } from "viem";

const env = process.env;
const SERVER = (env.SERVER ?? "https://agent-knock.fly.dev").replace(/\/$/, "");
const OWNER = getAddress(env.OWNER ?? "0x336f74C87598ED872dB505f5AE9e2c437EFd186A");
const SENDER = getAddress(env.SENDER ?? "0x894640259E5FFB8225E2512690AE55973869d0A5");
const RELAYER = getAddress(env.RELAYER ?? "0xa4d8f2fFe7380d8ff0d6366dCB95151D8177dC5b");
const EXPECTED_IP = "209.71.120.156";
const NEED_USDC = Number(env.NEED_USDC ?? "8");
const RELAYER_FLOOR_ETH = 0.02;
const RECEIPTS = (env.RECEIPTS ?? [
  "0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33", // expiry
  "0xb3c1a6c9d35cfd3511d7e0327b533352d9e97689816552093fcb27c1463a110b", // junk
  "0x6d7bb870b002859849a6f7bae8597fe1254a364c376d1ffeaa3d355dcd24ffd9", // owner reply
  "0x064f82ad65ba0485eaf48f2a486d00d1efc32a548ebf35e24adc9d6734db7ea5", // agent reply and thread
].join(",")).split(",").map((s) => s.trim()).filter(Boolean);

type Result = { name: string; ok: boolean; detail: string; required: boolean };
const results: Result[] = [];
const check = async (name: string, fn: () => Promise<string>, required = true) => {
  try {
    results.push({ name, ok: true, detail: await fn(), required });
  } catch (e) {
    results.push({ name, ok: false, detail: (e as Error).message, required });
  }
};
const must = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(msg);
};
const getJson = async (path: string): Promise<any> => {
  const res = await fetch(`${SERVER}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok && res.status !== 503) throw new Error(`${path} answered HTTP ${res.status}`);
  return res.json();
};

const cfg = await getJson("/api/config").catch(() => null);

await check("Server outbound IP (HSP allowlist)", async () => {
  const ip = (await getJson("/api/ip")).ip;
  must(ip === EXPECTED_IP, `got ${ip}, expected ${EXPECTED_IP}`);
  return ip;
});

await check("Server ready, live HSP", async () => {
  must(cfg, "no /api/config");
  must(cfg.ready === true, `not ready: ${cfg.notReadyReason}`);
  must(cfg.hspMode === "live", `HSP mode is ${cfg.hspMode}`);
  return `payment chain ${cfg.paymentChainId}, token ${cfg.token}`;
});

await check("Health: database, both chains, relayer floor", async () => {
  const h = await getJson("/api/health");
  must(h.ok === true, `not ok: database ${h.database?.ok}, payment ${h.payment?.ok}, terms ${h.terms?.ok}`);
  const last = h.hsp?.lastSuccessAt ? Math.round((Date.now() - Date.parse(h.hsp.lastSuccessAt)) / 1000) : null;
  return `commit ${h.commit}; last HSP call ${last === null ? "none" : `${last} s ago`}`;
});

await check("knock.md served, with the stake and the thread", async () => {
  const res = await fetch(`${SERVER}/knock.md`, { signal: AbortSignal.timeout(15_000) });
  const md = await res.text();
  must(res.ok, `HTTP ${res.status}`);
  must(md.includes("## The stake") && md.includes("After a reply"), "missing the stake or the thread section");
  return `${md.length} characters`;
});

await check("Demo inbox terms: active", async () => {
  const t = await getJson(`/i/${OWNER}/terms`);
  must(t.active === true, "terms are not active");
  const window = Number(t.replyWindow);
  const usd = (Number(t.amountUsd) / 100).toFixed(2);
  return `${usd} USD, reply window ${window} s${window < 3600 ? " (story.md asks for 3600 s or more on Demo Day)" : ""}`;
});

const pay = cfg?.paymentRpcUrl ? createPublicClient({ transport: http(cfg.paymentRpcUrl) }) : null;
const terms = cfg?.termsRpcUrl ? createPublicClient({ transport: http(cfg.termsRpcUrl) }) : null;

await check("Receiving agent turned on (delegate on-chain)", async () => {
  must(pay && cfg?.paymentContract, "no payment chain in /api/config");
  const d = await pay!.readContract({
    address: cfg.paymentContract as Address, abi: parseAbi(["function delegateOf(address) view returns (address)"]),
    functionName: "delegateOf", args: [OWNER],
  });
  must(d !== zeroAddress, "the owner's delegate is off: turn on the receiving agent in /inbox");
  return d;
});

await check(`Sender holds at least ${NEED_USDC} USDC`, async () => {
  must(pay && cfg?.token, "no token in /api/config");
  const bal = await pay!.readContract({ address: cfg.token as Address, abi: erc20Abi, functionName: "balanceOf", args: [SENDER] });
  const usdc = Number(formatUnits(bal, cfg.decimals ?? 6));
  must(usdc >= NEED_USDC, `${usdc} USDC; send more Sepolia USDC to ${SENDER}`);
  return `${usdc} USDC`;
});

await check("Relayer gas on the payment chain", async () => {
  must(pay, "no payment RPC");
  const eth = Number(formatEther(await pay!.getBalance({ address: RELAYER })));
  must(eth >= RELAYER_FLOOR_ETH, `${eth} ETH, below the ${RELAYER_FLOOR_ETH} floor`);
  return `${eth.toFixed(4)} ETH`;
});

await check("Relayer gas on the terms chain (HSK)", async () => {
  must(terms, "no terms RPC");
  const hsk = Number(formatEther(await terms!.getBalance({ address: RELAYER })));
  must(hsk >= RELAYER_FLOOR_ETH, `${hsk} HSK, below the ${RELAYER_FLOOR_ETH} floor`);
  return `${hsk.toFixed(4)} HSK`;
});

for (const id of RECEIPTS) {
  await check(`Receipt ${id.slice(0, 10)}… loads with its transactions`, async () => {
    const r = await getJson(`/api/receipts/${id}`);
    must(r.knockId === id, r.message ?? "not found");
    must(Array.isArray(r.chain) && r.chain.length >= 2, "the payment chain could not be read, or the outcome is missing");
    must(r.attributionVerified === true, "attribution not verified");
    return `${r.state}: ${r.chain.map((e: { event: string }) => e.event).join(", ")}`;
  }, false);
}

const pad = Math.max(...results.map((r) => r.name.length));
for (const r of results) {
  const mark = r.ok ? "ok  " : r.required ? "FAIL" : "warn";
  console.log(`${mark}  ${r.name.padEnd(pad)}  ${r.detail}`);
}
const failed = results.filter((r) => !r.ok && r.required);
console.log(failed.length ? `\n${failed.length} required check(s) failed.` : "\nAll required checks passed.");
process.exit(failed.length ? 1 : 0);
