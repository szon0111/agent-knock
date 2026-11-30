/**
 * Read-only live HSP probe. Run it on the Fly machine (only its IP is allowlisted):
 *   fly ssh console -a agent-knock -C "bun server/scripts/hsp-probe.ts"
 * It calls get_chain_config and nothing else, and prints one snapshot between markers.
 */
import { LIVE_HSP_URL } from "../src/config";
import { SNAPSHOT_BEGIN, SNAPSHOT_END } from "../src/hsp/compare";
import { probeHsp } from "../src/hsp/probe";

const snap = await probeHsp(process.env.HSP_URL || LIVE_HSP_URL);
console.log(SNAPSHOT_BEGIN);
console.log(JSON.stringify(snap, null, 2));
console.log(SNAPSHOT_END);
process.exit(snap.chainConfig.ok ? 0 : 1);
