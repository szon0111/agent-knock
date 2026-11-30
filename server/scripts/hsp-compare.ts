/**
 * Compares a probe snapshot with server/src/hsp/fields.ts.
 * Usage: bun server/scripts/hsp-compare.ts <snapshot file> [more files...]
 * Given several files (for example the glob docs/hsp/snapshot-*.txt, which sorts oldest first),
 * it compares the LAST one, the newest timestamped snapshot.
 */
import { compareSnapshot, extractSnapshot, formatFindings } from "../src/hsp/compare";

const files = process.argv.slice(2);
const file = files.at(-1);
if (!file) {
  console.error("usage: bun server/scripts/hsp-compare.ts <snapshot file> [more files...]");
  process.exit(2);
}
console.log(`comparing ${file}`);
const findings = compareSnapshot(extractSnapshot(await Bun.file(file).text()));
console.log(formatFindings(findings));
process.exit(findings.some((f) => f.level === "mismatch") ? 1 : 0);
