import { createApp } from "./app";
import { loadConfig } from "./config";
import { Runtime } from "./runtime";
import { bootServer, startupBlocker } from "./startup";
import { errText } from "./redact";

const port = Number(process.env.PORT ?? 3000);

// Never exit on missing configuration: /api/ip must stay up (spec 3.2).
let fetchFn: (req: Request) => Response | Promise<Response>;
try {
  const config = loadConfig(process.env);
  const blocker = startupBlocker(config);
  if (blocker) {
    console.error(`[startup] running without knock routes: ${blocker}`);
    fetchFn = createApp({ startupReason: blocker }).fetch;
  } else {
    // B8: a failing database connection is retried in the background.
    fetchFn = bootServer({
      create: () => Runtime.create(config, { selfUrl: `http://127.0.0.1:${port}/hsp-standin/mcp` }),
    }).fetch;
  }
} catch (e) {
  console.error("[startup] running without knock routes:", errText(e));
  fetchFn = createApp().fetch;
}

export default { port, fetch: fetchFn };
