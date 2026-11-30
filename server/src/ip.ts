export type Fetcher = (url: string) => Promise<Response>;

const ECHO_URL = "https://api.ipify.org?format=json";

export async function outboundIp(fetcher: Fetcher = fetch): Promise<string> {
  const res = await fetcher(ECHO_URL);
  if (!res.ok) throw new Error(`ip lookup failed: ${res.status}`);
  const body = (await res.json()) as { ip?: unknown };
  if (typeof body.ip !== "string") throw new Error("ip lookup returned no ip");
  return body.ip;
}
