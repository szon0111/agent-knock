import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { getAddress, isHex, recoverMessageAddress, type Address } from "viem";
import { generateSiweNonce, parseSiweMessage } from "viem/siwe";
import { authNonces, sessions } from "../db/schema";
import { ApiError } from "../errors";
import type { Runtime } from "../runtime";

export const SESSION_COOKIE = "ak_session";
export const NONCE_TTL_MS = 10 * 60_000;
export const SESSION_TTL_S = 86_400;

export class OwnerAuth {
  constructor(private rt: Runtime) {}

  private secret(): string {
    const s = this.rt.config.sessionSecret;
    if (!s) throw new ApiError(503, "not_configured", "owner sign-in is not configured");
    return s;
  }

  /** A single-use nonce. Each one stores a row, so they are limited per client IP per hour. */
  async newNonce(ip: string): Promise<string> {
    this.secret();
    const [r] = await this.rt.db.select({ n: sql<number>`count(*)::int` }).from(authNonces)
      .where(and(eq(authNonces.ip, ip), gt(authNonces.createdAt, new Date(Date.now() - 3_600_000))));
    if (r!.n >= this.rt.config.authNonceIpPerHour) {
      throw new ApiError(429, "nonce_rate_limited", "too many sign-in attempts from your network; try again later");
    }
    const nonce = generateSiweNonce();
    await this.rt.db.insert(authNonces).values({ nonce, ip });
    return nonce;
  }

  /** Checks the SIWE message, consumes its nonce, opens a session and sets the cookie. */
  async signIn(c: Context, body: Record<string, unknown>): Promise<Address> {
    const secret = this.secret();
    const { message, signature } = body;
    if (typeof message !== "string" || typeof signature !== "string" || !isHex(signature)) {
      throw new ApiError(400, "invalid_siwe", "send { message, signature }");
    }
    let f: ReturnType<typeof parseSiweMessage>;
    try {
      f = parseSiweMessage(message);
    } catch {
      throw new ApiError(400, "invalid_siwe", "the message is not a sign-in message");
    }
    if (!f.address || !f.nonce || !f.chainId || !f.domain || !f.uri) throw new ApiError(400, "invalid_siwe", "the sign-in message is incomplete");
    const site = new URL(this.rt.config.publicOrigin);
    if (f.domain !== site.host) throw new ApiError(401, "siwe_domain", "the message is for another site");
    let uriOrigin: string;
    try {
      uriOrigin = new URL(f.uri).origin;
    } catch {
      throw new ApiError(401, "siwe_uri", "the message is for another site");
    }
    if (uriOrigin !== site.origin) throw new ApiError(401, "siwe_uri", "the message is for another site");
    const chains = [this.rt.config.terms?.chainId, this.rt.chainConfig?.chainId].filter((x): x is number => typeof x === "number");
    if (!chains.includes(f.chainId)) throw new ApiError(401, "siwe_chain", "sign in on the terms chain or the payment chain");
    const now = new Date();
    if (f.expirationTime && f.expirationTime <= now) throw new ApiError(401, "siwe_expired", "the sign-in message has expired");
    if (f.notBefore && f.notBefore > now) throw new ApiError(401, "siwe_not_yet", "the sign-in message is not valid yet");

    const address = getAddress(f.address);
    let signer: Address;
    try {
      signer = getAddress(await recoverMessageAddress({ message, signature }));
    } catch {
      throw new ApiError(401, "bad_signature", "the signature does not match the message");
    }
    if (signer !== address) throw new ApiError(401, "bad_signature", "the signature does not match the message");

    const used = await this.rt.db.update(authNonces).set({ usedAt: now })
      .where(and(eq(authNonces.nonce, f.nonce), isNull(authNonces.usedAt), gt(authNonces.createdAt, new Date(now.getTime() - NONCE_TTL_MS))))
      .returning();
    if (!used.length) throw new ApiError(401, "siwe_nonce", "the nonce is unknown, used or expired; get a new one");

    const id = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    await this.rt.db.insert(sessions).values({ id, owner: address, expiresAt: new Date(now.getTime() + SESSION_TTL_S * 1000) });
    await setSignedCookie(c, SESSION_COOKIE, id, secret, {
      httpOnly: true, secure: site.protocol === "https:", sameSite: "Lax", path: "/", maxAge: SESSION_TTL_S,
    });
    return address;
  }

  /** The signed-in owner, or 401. */
  async owner(c: Context): Promise<Address> {
    const id = await getSignedCookie(c, this.secret(), SESSION_COOKIE);
    if (!id) throw new ApiError(401, "not_signed_in", "sign in first");
    const [s] = await this.rt.db.select().from(sessions).where(eq(sessions.id, id));
    if (!s || s.revokedAt || s.expiresAt.getTime() <= Date.now()) throw new ApiError(401, "not_signed_in", "sign in first");
    return getAddress(s.owner);
  }

  async signOut(c: Context): Promise<void> {
    const id = await getSignedCookie(c, this.secret(), SESSION_COOKIE);
    if (id) await this.rt.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, id));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
  }
}
