import type { MiddlewareHandler } from "hono";
import { csrf } from "hono/csrf";
import { ApiError } from "../errors";

/**
 * For routes that use the session cookie. Every non-GET request must send a
 * JSON body, which a cross-site form cannot do without a CORS preflight that
 * this server never grants. A present Origin header must be our own. Hono's
 * csrf() additionally refuses form-like bodies from other origins.
 */
export function ownerGuard(publicOrigin: string): MiddlewareHandler {
  const allowed = new URL(publicOrigin).origin;
  const honoCsrf = csrf({ origin: allowed });
  return async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin && origin !== allowed) throw new ApiError(403, "bad_origin", "this request came from another site");
      const ct = (c.req.header("content-type") ?? "").toLowerCase();
      if (!ct.startsWith("application/json")) throw new ApiError(415, "json_required", "send a JSON body (Content-Type: application/json)");
    }
    return honoCsrf(c, next);
  };
}
