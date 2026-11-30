import { describe, expect, test } from "bun:test";
import { ApiError, createApi } from "../src/api/client";

type Call = { url: string; init: RequestInit };

function fakeFetch(status: number, body: string, calls: Call[] = []) {
  return async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  };
}

describe("api client", () => {
  test("sends JSON headers, same-origin credentials and the bearer token", async () => {
    const calls: Call[] = [];
    const api = createApi(fakeFetch(200, JSON.stringify({ knockId: "0x01" }), calls));
    await api.knock("0xabc", "tok_1");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(calls[0]!.url).toBe("/knocks/0xabc");
    expect(h.Accept).toBe("application/json");
    expect(h.Authorization).toBe("Bearer tok_1");
    expect(h["Content-Type"]).toBeUndefined();
    expect(calls[0]!.init.credentials).toBe("same-origin");
  });

  test("a body sets Content-Type and is sent as JSON", async () => {
    const calls: Call[] = [];
    const api = createApi(fakeFetch(200, JSON.stringify({ txHash: "0x02" }), calls));
    await api.reply("0xabc", { text: " hi ", signature: "0x03" });
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(calls[0]!.init.method).toBe("POST");
    expect(h["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ text: " hi ", signature: "0x03" });
  });

  test("an error body becomes an ApiError with the server's code", async () => {
    const api = createApi(fakeFetch(409, JSON.stringify({ error: "terms_invalid", message: "bad window", min: 60 })));
    const e = await api.terms("0xabc").catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(409);
    expect(e.code).toBe("terms_invalid");
    expect(e.message).toBe("bad window");
    expect(e.extra).toEqual({ min: 60 });
  });

  test("a non-JSON error becomes http_<status>", async () => {
    const api = createApi(fakeFetch(502, "<html>bad gateway</html>"));
    const e = await api.inbox().catch((x) => x);
    expect(e.code).toBe("http_502");
  });

  test("a network failure becomes code network, status 0", async () => {
    const api = createApi(async () => { throw new TypeError("fetch failed"); });
    const e = await api.inbox().catch((x) => x);
    expect(e.code).toBe("network");
    expect(e.status).toBe(0);
  });

  test("a 200 that is not JSON is bad_response", async () => {
    const api = createApi(fakeFetch(200, "not json"));
    const e = await api.inbox().catch((x) => x);
    expect(e.code).toBe("bad_response");
  });

  test("config() accepts a 503 body and fills missing fields with null", async () => {
    const api = createApi(fakeFetch(503, JSON.stringify({ ready: false, notReadyReason: "no_durable_database" })));
    const cfg = await api.config();
    expect(cfg.ready).toBe(false);
    expect(cfg.notReadyReason).toBe("no_durable_database");
    expect(cfg.paymentChainId).toBeNull();
    expect(cfg.hspMode).toBeNull();
    expect(cfg.paymentRpcUrl).toBeNull();
  });

  test("path parameters are URL-encoded", async () => {
    const calls: Call[] = [];
    const api = createApi(fakeFetch(200, "{}", calls));
    await api.terms("a/b");
    expect(calls[0]!.url).toBe("/i/a%2Fb/terms");
  });
});
