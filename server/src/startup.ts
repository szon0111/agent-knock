import type { Hono } from "hono";
import { createApp } from "./app";
import type { Config } from "./config";
import type { Fetcher } from "./ip";
import type { Runtime } from "./runtime";
import { errText } from "./redact";

/**
 * Neon through DATABASE_URL. PGlite needs about 1.1 GB of memory (measured
 * 2026-11-30: RSS 22 MB -> 1,109 MB), so a PGlite directory never counts as a
 * durable database for a deployed server (B2): it is for tests and local runs.
 */
export function hasDurableDb(config: Config): boolean {
  return !!config.databaseUrl;
}

/**
 * A reason not to start the runtime at all. Live mode without a durable
 * database takes no knocks (A8), so it does not start PGlite just to sit idle
 * on the 512 MB Fly machine. /api/ip keeps working.
 */
export function startupBlocker(config: Config): "no_durable_database" | null {
  if (config.hspMode === "live" && !hasDurableDb(config)) return "no_durable_database";
  return null;
}

/**
 * Serves /api/ip at once and builds the runtime in the background (B8). If
 * `create` throws (for example, Neon is unreachable), it is retried every
 * `retryMs` until it succeeds; meanwhile /api/config answers 503
 * `database_unavailable`. The error text goes to the log only.
 */
export function bootServer(deps: {
  create: () => Promise<Runtime>; retryMs?: number; fetcher?: Fetcher; webDist?: string | null; publicOrigin?: string;
}) {
  const retryMs = deps.retryMs ?? 10_000;
  let app: Hono = createApp({ startupReason: "starting", fetcher: deps.fetcher, webDist: deps.webDist, publicOrigin: deps.publicOrigin });
  let runtime: Runtime | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const attempt = async () => {
    timer = null;
    try {
      const rt = await deps.create();
      if (stopped) return rt.stop();
      runtime = rt;
      rt.startConfigLoop();
      rt.startJobs();
      app = createApp({ runtime: rt, fetcher: deps.fetcher, webDist: deps.webDist, publicOrigin: deps.publicOrigin });
      console.log("[startup] runtime started");
    } catch (e) {
      console.error(`[startup] runtime failed, retrying in ${retryMs} ms: ${errText(e)}`);
      app = createApp({ startupReason: "database_unavailable", fetcher: deps.fetcher, webDist: deps.webDist, publicOrigin: deps.publicOrigin });
      if (!stopped) timer = setTimeout(() => void attempt(), retryMs);
    }
  };
  void attempt();

  return {
    fetch: (req: Request) => app.fetch(req),
    runtime: () => runtime,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      runtime?.stop();
    },
  };
}
