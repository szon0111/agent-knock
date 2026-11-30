import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { isPageRequest } from "../src/web";

let dist: string;
const HTML = { accept: "text/html,application/xhtml+xml" };
const JSON_ = { accept: "application/json" };

beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "web-dist-"));
  mkdirSync(join(dist, "assets"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dist, "assets", "app-1.js"), "console.log(1)");
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("isPageRequest", () => {
  test("only GETs of page paths that ask for HTML", () => {
    for (const p of ["/", "/inbox", "/i/0xabc", "/k/0x01", "/inbox/"]) expect(isPageRequest("GET", p, HTML.accept)).toBe(true);
    expect(isPageRequest("GET", "/inbox", JSON_.accept)).toBe(false);
    expect(isPageRequest("GET", "/i/0xabc/terms", HTML.accept)).toBe(false);
    expect(isPageRequest("POST", "/inbox", HTML.accept)).toBe(false);
    expect(isPageRequest("GET", "/api/config", HTML.accept)).toBe(false);
    expect(isPageRequest("GET", "/knocks/0x01", HTML.accept)).toBe(false);
  });
});

describe("serving web/dist", () => {
  test("page paths answer HTML only to browsers", async () => {
    const app = createApp({ webDist: dist });
    for (const p of ["/", "/inbox", "/i/0xabc", "/k/0x01"]) {
      const r = await app.request(p, { headers: HTML });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(await r.text()).toContain("id=root");
    }
    const api = await app.request("/inbox", { headers: JSON_ });
    expect(api.headers.get("content-type") ?? "").not.toContain("text/html");
    const terms = await app.request("/i/0xabc/terms", { headers: HTML });
    expect(await terms.text()).not.toContain("id=root");
  });

  test("assets are served, with no path traversal", async () => {
    const app = createApp({ webDist: dist });
    const js = await app.request("/assets/app-1.js");
    expect(js.status).toBe(200);
    expect(await js.text()).toBe("console.log(1)");
    expect((await app.request("/assets/missing.js")).status).toBe(404);
    expect((await app.request("/assets/%2e%2e/index.html")).status).toBe(404);
    expect((await app.request("/assets/..%2Findex.html")).status).toBe(404);
  });

  test("without a dist folder nothing is mounted and /api/ip still works", async () => {
    const app = createApp({ webDist: join(dist, "nope"), fetcher: async () => new Response(JSON.stringify({ ip: "203.0.113.7" })) });
    expect((await app.request("/", { headers: HTML })).status).toBe(404);
    expect((await app.request("/api/ip")).status).toBe(200);
  });
});

describe("serving web/dist next to Plan 3's routes", () => {
  test("GET /inbox: a browser gets the page, the API client still reaches the owner route (401 without a session)", async () => {
    const { harness } = await import("./harness");
    const h = await harness();
    try {
      const app = createApp({ runtime: h.runtime, webDist: dist });
      const page = await app.request("/inbox", { headers: HTML });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("id=root");
      const api = await app.request("/inbox", { headers: JSON_ });
      expect(api.status).toBe(401);
      expect(await api.json()).toMatchObject({ error: "not_signed_in" });
      const terms = await app.request(`/i/${h.owner.address}/terms`, { headers: HTML });
      expect(terms.status).toBe(200);
      expect(await terms.json()).toMatchObject({ active: true });
    } finally {
      await h.stop();
    }
  }, 60_000);
});

// Final review Important 3: one URL, two representations: say so, and never store the private JSON.
describe("caching headers for /inbox", () => {
  test("the page varies on Accept; the owner's JSON is no-store and varies on Accept", async () => {
    const { harness, signIn } = await import("./harness");
    const h = await harness();
    try {
      const app = createApp({ runtime: h.runtime, webDist: dist });
      const page = await app.request("/inbox", { headers: HTML });
      expect((page.headers.get("vary") ?? "").toLowerCase()).toContain("accept");
      const s = await signIn(h);
      const api = await app.request("/inbox", { headers: { ...JSON_, ...s } });
      expect(api.status).toBe(200);
      expect(api.headers.get("cache-control")).toBe("no-store");
      expect((api.headers.get("vary") ?? "").toLowerCase()).toContain("accept");
    } finally {
      await h.stop();
    }
  }, 60_000);
});
