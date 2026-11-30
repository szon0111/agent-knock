import { Hono } from "hono";
import { outboundIp, type Fetcher } from "./ip";

export function createApp(deps: { fetcher?: Fetcher } = {}): Hono {
  const app = new Hono();

  app.get("/api/ip", async (c) => {
    try {
      return c.json({ ip: await outboundIp(deps.fetcher) });
    } catch {
      return c.json({ error: "ip_lookup_failed" }, 502);
    }
  });

  return app;
}
