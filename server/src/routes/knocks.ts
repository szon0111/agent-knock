import type { Context, Hono } from "hono";
import { ApiError } from "../errors";
import { KnockService } from "../knocks/service";
import type { Runtime } from "../runtime";

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    throw new ApiError(400, "invalid_json", "the body must be JSON");
  }
}

export function mountKnockRoutes(app: Hono, rt: Runtime, svc = new KnockService(rt)): KnockService {
  const ip = (c: Context) => c.req.header("fly-client-ip") ?? "local";
  const auth = (c: Context) => c.req.header("authorization");

  app.get("/i/:owner/terms", async (c) => c.json(await svc.terms(c.req.param("owner"))));

  app.post("/i/:owner/knocks", async (c) => {
    const b = await body(c);
    return c.json(await svc.create({ owner: c.req.param("owner"), message: b.message, payer: b.payer, ip: ip(c) }), 201);
  });

  app.get("/knocks/:id", async (c) => c.json(await svc.get(c.req.param("id"), auth(c))));

  return svc;
}
