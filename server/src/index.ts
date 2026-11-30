import { createApp } from "./app";
import { loadConfig } from "./config";
import { Runtime } from "./runtime";
import { bootServer, startupBlocker } from "./startup";
import { errText } from "./redact";

const port = Number(process.env.PORT ?? 3000);
const webDist = process.env.WEB_DIST ?? new URL("../../web/dist", import.meta.url).pathname;
const publicOrigin = (() => {
  try {
    return process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : undefined;
  } catch {
    return undefined;
  }
})();

// Never exit on missing configuration: /api/ip must stay up (spec 3.2).
let fetchFn: (req: Request) => Response | Promise<Response>;
try {
  const config = loadConfig(process.env);
  const blocker = startupBlocker(config);
  if (blocker) {
    console.error(`[startup] running without knock routes: ${blocker}`);
    fetchFn = createApp({ startupReason: blocker, webDist, publicOrigin }).fetch;
  } else {
    // B8: a failing database connection is retried in the background.
    fetchFn = bootServer({
      create: () => Runtime.create(config, { selfUrl: `http://127.0.0.1:${port}/hsp-standin/mcp` }),
      webDist,
      publicOrigin,
    }).fetch;
  }
} catch (e) {
  console.error("[startup] running without knock routes:", errText(e));
  fetchFn = createApp({ webDist, publicOrigin }).fetch;
}

export default { port, fetch: fetchFn };
