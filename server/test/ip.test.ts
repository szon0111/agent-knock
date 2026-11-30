import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";

const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

describe("GET /api/ip", () => {
  test("returns the outbound IP", async () => {
    const app = createApp({ fetcher: ok({ ip: "203.0.113.7" }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ip: "203.0.113.7" });
  });

  test("answers 502 when the echo service fails", async () => {
    const app = createApp({ fetcher: async () => new Response("down", { status: 503 }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "ip_lookup_failed" });
  });

  test("answers 502 when the echo service throws", async () => {
    const app = createApp({ fetcher: async () => { throw new Error("network"); } });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
  });

  test("answers 502 when the body has no ip", async () => {
    const app = createApp({ fetcher: ok({ nope: 1 }) });
    const res = await app.request("/api/ip");
    expect(res.status).toBe(502);
  });
});
