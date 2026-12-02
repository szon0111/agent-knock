import type { Context, Hono } from "hono";
import { ApiError } from "../errors";
import { OwnerAuth } from "../owners/auth";
import { ownerGuard } from "../owners/guard";
import { ThreadService } from "../knocks/thread";
import { OwnerService } from "../owners/service";
import type { Runtime } from "../runtime";

export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    throw new ApiError(400, "invalid_json", "the body must be JSON");
  }
}

/** Owner routes. Tasks 4 and 5 add the owner endpoints below the auth routes. */
export function mountOwnerRoutes(app: Hono, rt: Runtime): void {
  const auth = new OwnerAuth(rt);
  const guard = ownerGuard(rt.config.publicOrigin);
  app.use("/auth/*", guard);

  const ip = (c: Context) => c.req.header("fly-client-ip") ?? "local";
  app.get("/auth/nonce", async (c) => c.json({ nonce: await auth.newNonce(ip(c)) }));
  app.post("/auth/verify", async (c) => c.json({ address: await auth.signIn(c, await jsonBody(c)) }));
  app.post("/auth/logout", async (c) => {
    await auth.signOut(c);
    return c.json({ ok: true });
  });
  app.get("/auth/me", async (c) => c.json({ owner: await auth.owner(c) }));

  const owners = new OwnerService(rt);
  app.use("/owners/*", guard);
  app.use("/inbox", guard);
  app.use("/inbox/*", guard);
  app.post("/owners/terms", async (c) => c.json(await owners.setTerms(await auth.owner(c), await jsonBody(c), ip(c))));
  app.post("/owners/delegate", async (c) => c.json(await owners.setDelegate(await auth.owner(c), await jsonBody(c), ip(c))));
  app.put("/inbox/note", async (c) => c.json(await owners.setNote(await auth.owner(c), await jsonBody(c))));
  app.get("/inbox", async (c) => {
    const body = await owners.inbox(await auth.owner(c));
    // Private, and the same URL as the page: never store it, and key any cache on Accept.
    c.header("cache-control", "no-store");
    c.header("vary", "accept");
    return c.json(body);
  });
  const threads = new ThreadService(rt);
  app.post("/inbox/knocks/:id/thread", async (c) => c.json(await threads.ownerPost(await auth.owner(c), c.req.param("id"), await jsonBody(c)), 201));
  app.post("/inbox/knocks/:id/thread/close", async (c) => c.json(await threads.ownerClose(await auth.owner(c), c.req.param("id"))));
  app.post("/knocks/:id/reply", guard, async (c) => c.json(await owners.reply(await auth.owner(c), c.req.param("id"), await jsonBody(c))));
  app.post("/knocks/:id/junk", guard, async (c) => c.json(await owners.junk(await auth.owner(c), c.req.param("id"), await jsonBody(c))));
}
