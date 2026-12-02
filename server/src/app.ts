import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ApiError } from "./errors";
import { outboundIp, type Fetcher } from "./ip";
import { renderKnockMd } from "./knockmd";
import { mountSenderMcp } from "./mcp/sender";
import { health } from "./health";
import { ReceiptService } from "./knocks/receipt";
import { stats } from "./knocks/stats";
import { mountKnockRoutes } from "./routes/knocks";
import { mountOwnerRoutes } from "./routes/owners";
import type { Runtime } from "./runtime";
import { errDetail } from "./redact";
import { mountWeb } from "./web";

export function createApp(
  deps: { fetcher?: Fetcher; runtime?: Runtime; startupReason?: string; webDist?: string | null; publicOrigin?: string } = {},
): Hono {
  const app = new Hono();
  const rt = deps.runtime;

  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({ error: e.code, message: e.message, ...e.extra }, e.status as 400);
    console.error("[api]", errDetail(e));
    return c.json({ error: "internal", message: "internal error" }, 500);
  });

  // The web app, before every other route and middleware (page paths that ask for HTML, and /assets).
  mountWeb(app, deps.webDist ?? null);

  app.get("/api/ip", async (c) => {
    try {
      return c.json({ ip: await outboundIp(deps.fetcher) });
    } catch {
      return c.json({ error: "ip_lookup_failed" }, 502);
    }
  });

  app.get("/api/config", (c) =>
    rt
      ? c.json(rt.apiConfig())
      : c.json({ ready: false, notReadyReason: deps.startupReason ?? "server is not configured" }, 503),
  );

  app.get("/api/health", async (c) => {
    if (!rt) return c.json({ ok: false, ready: false, reason: deps.startupReason ?? "server is not configured" }, 503);
    const h = await health(rt);
    return c.json(h, h.ok ? 200 : 503);
  });

  // knock.md (spec 5.1): always answers, rendered from the live config; a notice when not ready.
  app.get("/knock.md", (c) => {
    const md = rt
      ? renderKnockMd(rt.apiConfig(), rt.config.publicOrigin)
      : renderKnockMd(null, deps.publicOrigin ?? new URL(c.req.url).origin, deps.startupReason ?? null);
    return c.body(md, 200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-cache" });
  });

  if (rt?.standin) {
    const standin = rt.standin;
    // A9: the stand-in is for this machine only. A request through Fly's proxy carries Fly-Client-IP.
    app.all("/hsp-standin/mcp", async (c) => {
      if (c.req.header("fly-client-ip")) return c.json({ error: "forbidden", message: "the HSP stand-in is local only" }, 403);
      return standin.handle(c.req.raw);
    });
  }

  // A9: every POST body is at most 64 KB. Registered before the readiness check.
  const limit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ error: "body_too_large", message: "request body is over 64 KB" }, 413),
  });
  const postOnly: MiddlewareHandler = (c, next) => (c.req.method === "POST" || c.req.method === "PUT" ? limit(c, next) : next());
  app.use("/i/*", postOnly);
  app.use("/knocks/*", postOnly);
  app.use("/mcp", postOnly);

  const requireReady: MiddlewareHandler = async (_c, next) => {
    if (!rt) throw new ApiError(503, "not_configured", "server is not configured");
    if (!rt.isReady()) throw new ApiError(503, "not_ready", rt.notReadyReason ?? "not ready");
    await next();
  };
  app.use("/i/*", requireReady);
  app.use("/knocks/*", requireReady);
  app.use("/mcp", requireReady);
  if (rt) {
    // The knock receipt reads only the database and the payment chain, so it answers when HSP is not ready.
    const receipts = new ReceiptService(rt);
    app.get("/api/stats", async (c) => c.json(await stats(rt)));
    app.get("/api/receipts/:id", async (c) => c.json(await receipts.get(c.req.param("id"), c.req.header("authorization"))));
  }
  if (rt) {
    const knockService = mountKnockRoutes(app, rt);
    mountSenderMcp(app, knockService);
  }
  if (rt) {
    app.use("/auth/*", postOnly);
    app.use("/owners/*", postOnly);
    app.use("/inbox/*", postOnly);
    mountOwnerRoutes(app, rt);
  }

  return app;
}
