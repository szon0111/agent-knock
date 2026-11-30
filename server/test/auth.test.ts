import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { authNonces } from "../src/db/schema";
import { harness, json, signIn, signInMessage, type Harness } from "./harness";

setDefaultTimeout(60_000);

describe("owner sign-in (spec 4.1)", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(async () => { await h?.stop(); });

  const me = async (headers: Record<string, string>) => h.request("/auth/me", { headers });

  test("sign in, read the session, sign out", async () => {
    const s = await signIn(h);
    expect(s.cookie).toStartWith("ak_session=");
    const r = await me(s);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ owner: h.owner.address });
    expect((await h.request("/auth/logout", json({}, s))).status).toBe(200);
    expect((await me(s)).status).toBe(401);
  });

  test("Review Focus 1: a copied cookie stops working after logout", async () => {
    const s = await signIn(h);
    const copy = { ...s };
    await h.request("/auth/logout", json({}, s));
    expect((await me(copy)).status).toBe(401);
  });

  test("the cookie is HttpOnly, SameSite=Lax, lasts 24 hours", async () => {
    const { message, signature } = await signInMessage(h, h.owner);
    const res = await h.request("/auth/verify", json({ message, signature }));
    const c = res.headers.get("set-cookie")!;
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain("Max-Age=86400");
  });

  test("a nonce works once; verify answers { address }", async () => {
    const { message, signature } = await signInMessage(h, h.owner);
    const first = await h.request("/auth/verify", json({ message, signature }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ address: h.owner.address });
    const again = await h.request("/auth/verify", json({ message, signature }));
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ error: "siwe_nonce" });
  });

  test("a nonce older than 10 minutes is refused", async () => {
    const { message, signature, nonce } = await signInMessage(h, h.owner);
    await h.db.update(authNonces).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(authNonces.nonce, nonce));
    const r = await h.request("/auth/verify", json({ message, signature }));
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ error: "siwe_nonce" });
  });

  test("another site's domain or uri, a wrong chain, or a wrong signer is refused", async () => {
    for (const [over, code] of [
      [{ domain: "evil.example" }, "siwe_domain"],
      [{ uri: "https://evil.example" }, "siwe_uri"],
      [{ chainId: 999 }, "siwe_chain"],
    ] as const) {
      const { message, signature } = await signInMessage(h, h.owner, over);
      const r = await h.request("/auth/verify", json({ message, signature }));
      expect(r.status).toBe(401);
      expect(await r.json()).toMatchObject({ error: code });
    }
    const { message } = await signInMessage(h, h.owner);
    const r = await h.request("/auth/verify", json({ message, signature: await h.stranger.signMessage({ message }) }));
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ error: "bad_signature" });
  });

  test("a tampered or missing cookie is refused", async () => {
    const s = await signIn(h);
    expect((await me({ cookie: s.cookie!.replace(/.$/, (ch) => (ch === "A" ? "B" : "A")) })).status).toBe(401);
    expect((await me({})).status).toBe(401);
  });

  test("CSRF: non-JSON bodies get 415; a foreign Origin gets 403", async () => {
    const s = await signIn(h);
    const form = await h.request("/auth/logout", { method: "POST", headers: { ...s, "content-type": "application/x-www-form-urlencoded" }, body: "a=1" });
    expect([403, 415]).toContain(form.status);
    const text = await h.request("/auth/logout", { method: "POST", headers: { ...s, "content-type": "text/plain" }, body: "{}" });
    expect([403, 415]).toContain(text.status);
    const foreign = await h.request("/auth/logout", json({}, { ...s, origin: "https://evil.example" }));
    expect(foreign.status).toBe(403);
    expect((await me(s)).status).toBe(200); // none of those signed the owner out
  });
});

// Final review Important 2: GET /auth/nonce stores a row per call, so it is limited per client IP.
test("AUTH_NONCE_IP_PER_HOUR limits nonces per Fly-Client-IP; other IPs still get one", async () => {
  const h = await harness({ env: { AUTH_NONCE_IP_PER_HOUR: "3" } });
  try {
    const get = (ip: string) => h.request("/auth/nonce", { headers: { "fly-client-ip": ip } });
    for (let i = 0; i < 3; i++) expect((await get("203.0.113.90")).status).toBe(200);
    const over = await get("203.0.113.90");
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "nonce_rate_limited" });
    expect((await get("203.0.113.91")).status).toBe(200);
  } finally {
    await h.stop();
  }
});
