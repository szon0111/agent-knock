/** Compares a probe snapshot with server/src/hsp/fields.ts. Usage: bun server/scripts/hsp-compare.ts <snapshot file> */
import { compareSnapshot, extractSnapshot, formatFindings } from "../src/hsp/compare";

const file = process.argv[2];
if (!file) {
  console.error("usage: bun server/scripts/hsp-compare.ts <snapshot file>");
  process.exit(2);
}
const findings = compareSnapshot(extractSnapshot(await Bun.file(file).text()));
console.log(formatFindings(findings));
process.exit(findings.some((f) => f.level === "mismatch") ? 1 : 0);
