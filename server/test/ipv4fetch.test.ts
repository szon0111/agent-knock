import { describe, expect, test } from "bun:test";
import { makeIpv4Fetch } from "../src/hsp/ipv4fetch";

type Seen = { url: string; init: RequestInit & { tls?: { serverName?: string } } };

function recorder() {
  const seen: Seen[] = [];
  const base = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: (init ?? {}) as Seen["init"] });
    return new Response("ok");
  }) as typeof fetch;
  return { seen, base };
}

describe("ipv4 fetch (HSP allowlists only the IPv4 egress 209.71.120.156)", () => {
  test("an https host name is sent to its IPv4 address, with the host name kept for Host and TLS", async () => {
    const { seen, base } = recorder();
    const f = makeIpv4Fetch({ resolve4: async () => ["172.67.168.196"], base });
    await f(new URL("https://mcp-qa.hashkeymerchant.com/mcp?x=1"), { method: "POST", headers: { accept: "text/event-stream" } });
    expect(seen[0]!.url).toBe("https://172.67.168.196/mcp?x=1");
    const h = new Headers(seen[0]!.init.headers);
    expect(h.get("host")).toBe("mcp-qa.hashkeymerchant.com");
    expect(h.get("accept")).toBe("text/event-stream");
    expect(seen[0]!.init.tls?.serverName).toBe("mcp-qa.hashkeymerchant.com");
    expect(seen[0]!.init.method).toBe("POST");
  });

  test("a non-default port is kept in the URL and the Host header", async () => {
    const { seen, base } = recorder();
    const f = makeIpv4Fetch({ resolve4: async () => ["1.2.3.4"], base });
    await f("https://example.test:8443/", {});
    expect(seen[0]!.url).toBe("https://1.2.3.4:8443/");
    expect(new Headers(seen[0]!.init.headers).get("host")).toBe("example.test:8443");
  });

  test("plain http (the local stand-in) and IP literals pass through unchanged", async () => {
    const { seen, base } = recorder();
    let lookups = 0;
    const f = makeIpv4Fetch({ resolve4: async () => { lookups++; return ["9.9.9.9"]; }, base });
    await f("http://localhost:3000/mcp", {});
    await f("https://10.0.0.1/", {});
    expect(seen.map((s) => s.url)).toEqual(["http://localhost:3000/mcp", "https://10.0.0.1/"]);
    expect(lookups).toBe(0);
  });

  test("a host with no IPv4 address fails instead of falling back to IPv6", async () => {
    const { seen, base } = recorder();
    const f = makeIpv4Fetch({ resolve4: async () => [], base });
    await expect(f("https://v6only.test/", {})).rejects.toThrow("no IPv4 address");
    expect(seen.length).toBe(0);
  });
});

describe("the HSP client and the probe use the IPv4 fetch", () => {
  test("probeHsp sends its requests through the given fetch", async () => {
    const { probeHsp } = await import("../src/hsp/probe");
    const urls: string[] = [];
    const spy = (async (u: string | URL | Request) => { urls.push(String(u)); return new Response("blocked", { status: 403 }); }) as typeof fetch;
    await probeHsp("https://hsp.example.test/", spy);
    expect(urls.length).toBeGreaterThan(0);
  });

  test("McpHspClient sends its requests through the given fetch", async () => {
    const { McpHspClient } = await import("../src/hsp/client");
    const urls: string[] = [];
    const spy = (async (u: string | URL | Request) => { urls.push(String(u)); return new Response("blocked", { status: 403 }); }) as typeof fetch;
    const c = new McpHspClient("https://hsp.example.test/", "team", null, { fetch: spy });
    await c.getChainConfig().catch(() => {});
    expect(urls.length).toBeGreaterThan(0);
  });
});
