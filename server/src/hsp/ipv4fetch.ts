import { resolve4 as dnsResolve4 } from "node:dns/promises";
import { isIP } from "node:net";

type Deps = { resolve4?: (host: string) => Promise<string[]>; base?: typeof fetch };

/**
 * A fetch that reaches an https host over IPv4 only.
 *
 * HSP allowlists our IPv4 egress (209.71.120.156). The Fly app also has an IPv6 egress, and HSP's
 * host has AAAA records, so a plain fetch leaves over IPv6 and Cloudflare blocks it. Bun's fetch has
 * no address-family option, so this connects to the host's A record and keeps the host name for the
 * Host header and for TLS (SNI and certificate check). Plain http and IP literals pass through.
 */
export function makeIpv4Fetch(deps: Deps = {}): typeof fetch {
  const resolve4 = deps.resolve4 ?? dnsResolve4;
  const base = deps.base ?? fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.protocol !== "https:" || isIP(url.hostname.replace(/^\[|\]$/g, ""))) return base(input, init);
    const addrs = await resolve4(url.hostname);
    const addr = addrs[0];
    if (!addr) throw new Error(`no IPv4 address for ${url.hostname}`);
    const host = url.host;
    const serverName = url.hostname;
    url.hostname = addr;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("host", host);
    const next = { ...(init ?? {}), headers, tls: { serverName } } as RequestInit;
    if (input instanceof Request && !init) {
      Object.assign(next, { method: input.method, body: input.body, signal: input.signal });
    }
    return base(url.toString(), next);
  }) as typeof fetch;
}

export const ipv4Fetch = makeIpv4Fetch();
