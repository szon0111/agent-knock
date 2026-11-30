import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Hono } from "hono";

/** Page paths of the web app: /, /inbox, /i/:owner, /k/:id (one segment each, optional trailing slash). */
const PAGE = /^\/(?:inbox|i\/[^/]+|k\/[^/]+)?\/?$/;

/**
 * /inbox and /i/:owner are also API paths (GET /inbox, GET /i/:owner/terms is
 * separate). A browser navigation sends Accept: text/html; the web app's API
 * client sends Accept: application/json. Only the first gets the page.
 */
export function isPageRequest(method: string, path: string, accept: string | undefined): boolean {
  return method === "GET" && PAGE.test(path) && (accept ?? "").includes("text/html");
}

/** Serves web/dist from the same origin. Registered before every other route. */
export function mountWeb(app: Hono, distDir: string | null): void {
  if (!distDir) return;
  const root = resolve(distDir);
  const indexPath = join(root, "index.html");
  if (!existsSync(indexPath)) return;
  const assets = join(root, "assets") + sep;

  app.use("*", async (c, next) => {
    if (isPageRequest(c.req.method, c.req.path, c.req.header("accept"))) {
      return c.body(await Bun.file(indexPath).text(), 200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-cache",
        // /inbox and /i/:owner are also API paths: the cache must key on Accept.
        vary: "accept",
      });
    }
    await next();
  });

  app.get("/assets/*", (c) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(c.req.path);
    } catch {
      return c.notFound();
    }
    const file = resolve(root, `.${decoded}`);
    if (!file.startsWith(assets) || !existsSync(file) || !statSync(file).isFile()) return c.notFound();
    return new Response(Bun.file(file), { headers: { "cache-control": "public, max-age=31536000, immutable" } });
  });
}
