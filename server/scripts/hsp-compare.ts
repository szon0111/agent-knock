/**
 * Compares a probe snapshot with server/src/hsp/fields.ts.
 * Usage: bun server/scripts/hsp-compare.ts <snapshot file> [more files...]
 * Given several files (for example the glob docs/hsp/snapshot-*.txt, which sorts oldest first),
 * it compares the LAST one, the newest timestamped snapshot.
 * HSP_CHAIN_ID and HSP_TOKEN_SYMBOL choose the network and token, as on the server.
 */
import { compareSnapshot, extractSnapshot, formatFindings } from "../src/hsp/compare";

const files = process.argv.slice(2);
const file = files.at(-1);
if (!file) {
  console.error("usage: bun server/scripts/hsp-compare.ts <snapshot file> [more files...]");
  process.exit(2);
}
console.log(`comparing ${file}`);
const pick = { chainId: process.env.HSP_CHAIN_ID ? Number(process.env.HSP_CHAIN_ID) : null, symbol: process.env.HSP_TOKEN_SYMBOL || "USDC" };
const findings = compareSnapshot(extractSnapshot(await Bun.file(file).text()), pick);
console.log(formatFindings(findings));
process.exit(findings.some((f) => f.level === "mismatch") ? 1 : 0);
