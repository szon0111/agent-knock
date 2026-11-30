import type { Config } from "./config";

/**
 * A reason not to start the runtime at all. PGlite needs about 1.1 GB of memory
 * (measured 2026-11-30: RSS 22 MB -> 1,109 MB), so it must not start on the
 * 512 MB Fly machine just to sit idle: live mode without a durable database
 * takes no knocks anyway (A8). /api/ip keeps working.
 */
export function startupBlocker(config: Config): "no_durable_database" | null {
  if (config.hspMode === "live" && !config.pgliteDir) return "no_durable_database";
  return null;
}
