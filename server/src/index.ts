import { createApp } from "./app";
import { loadConfig } from "./config";
import { Runtime } from "./runtime";

const port = Number(process.env.PORT ?? 3000);

// Never exit on missing configuration: /api/ip must stay up (spec 3.2).
let runtime: Runtime | undefined;
try {
  runtime = await Runtime.create(loadConfig(process.env), { selfUrl: `http://127.0.0.1:${port}/hsp-standin/mcp` });
  runtime.startConfigLoop();
  runtime.startJobs();
} catch (e) {
  console.error("[startup] running without knock routes:", (e as Error).message);
}

const app = createApp({ runtime });

export default { port, fetch: app.fetch };
