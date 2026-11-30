import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { foundry } from "viem/chains";
import { eq } from "drizzle-orm";
import { hydrateTypedData, type TypedDataJson } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import type { AgentModel } from "../src/agent/model";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { closeDb, createDb, type Db } from "../src/db";
import postgres from "postgres";
import { knocks } from "../src/db/schema";
import { Standin, type StandinOptions } from "../src/hsp/standin";
import { Runtime } from "../src/runtime";

async function freshPgDatabase(adminUrl: string): Promise<string> {
  const name = `t_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  return u.toString();
}

export interface HarnessOptions {
  env?: Record<string, string>;
  standin?: Partial<StandinOptions>;
  decimals?: number;
  /** null = publish no terms. Default: 100 cents, 300 seconds, active. */
  terms?: { amountUsd: bigint; replyWindow: bigint; active: boolean } | null;
  agentModel?: AgentModel;
}

export async function harness(opts: HarnessOptions = {}) {
  const anvil: Anvil = await startAnvil();
  const fx: Fixture = await deployFixture(anvil.rpcUrl, { decimals: opts.decimals });
  // TEST_PG_URL (a real Postgres, e.g. docker postgres:17): each harness gets its own fresh
  // database through postgres-js, the driver production uses. Otherwise in-memory PGlite.
  const pg = process.env.TEST_PG_URL ? await freshPgDatabase(process.env.TEST_PG_URL) : null;
  const db: Db = pg ? await createDb({ databaseUrl: pg }) : await createDb();
  const standin = new Standin({
    rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer, ...opts.standin,
  });
  const standinServer = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  const env: Record<string, string> = {
    HSP_MODE: "standin",
    HSP_MERCHANT_NAME: "test-team",
    HSP_URL: `http://127.0.0.1:${standinServer.port}/mcp`,
    TERMS_CHAIN_ID: String(anvil.chainId),
    TERMS_RPC_URL: anvil.rpcUrl,
    TERMS_CONTRACT: fx.bond,
    PAYMENT_RPC_URL: anvil.rpcUrl,
    PAYMENT_CONTRACT: fx.bond,
    RELAYER_PRIVATE_KEY: ANVIL_KEYS.relayer,
    PUBLIC_ORIGIN: "http://localhost",
    SESSION_SECRET: "test-session-secret-0123456789abcdef",
    DELEGATE_MASTER_SECRET: `0x${"11".repeat(32)}`,
    RELAY_PER_OWNER_PER_DAY: "1000",
    AUTH_NONCE_IP_PER_HOUR: "1000",
    ...opts.env,
  };
  const runtime = await Runtime.create(loadConfig(env), { db, agentModel: opts.agentModel });
  await runtime.loadChainConfigOnce();
  runtime.wireHooks();
  const app = createApp({ runtime });
  const terms = opts.terms === undefined ? { amountUsd: 100n, replyWindow: 300n, active: true } : opts.terms;
  if (terms) await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, terms.amountUsd, terms.replyWindow, terms.active);
  return {
    anvil, fx, db, standin, runtime, app, env,
    pub: createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) }),
    owner: privateKeyToAccount(ANVIL_KEYS.owner),
    payer: privateKeyToAccount(ANVIL_KEYS.payer),
    stranger: privateKeyToAccount(ANVIL_KEYS.stranger),
    relayer: privateKeyToAccount(ANVIL_KEYS.relayer),
    request: (path: string, init?: RequestInit) => app.request(path, init),
    async stop() {
      runtime.stop();
      await runtime.hsp.close();
      standinServer.stop(true);
      anvil.stop();
      if (pg) await closeDb(db);
    },
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

export function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", "fly-client-ip": "198.51.100.1", ...headers },
    body: JSON.stringify(body),
  };
}

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export async function startKnock(h: Harness, message = "Hello, owner", ip = "198.51.100.1") {
  const res = await h.request(`/i/${h.owner.address}/knocks`, json({ message, payer: h.payer.address }, { "fly-client-ip": ip }));
  return { res, body: (await res.json()) as any };
}

export function signQuote(h: Harness, body: { eip712: TypedDataJson }): Promise<Hex> {
  return h.payer.signTypedData(hydrateTypedData(body.eip712) as never);
}

export async function knockRow(h: Harness, id: string) {
  const [row] = await h.db.select().from(knocks).where(eq(knocks.id, id));
  return row!;
}

/** start, finalize, submit. Optional `beforeSubmit` runs with the flow ID (e.g. to set a stand-in control). */
export async function submittedKnock(h: Harness, message = "Hello, owner", beforeSubmit?: (flowId: string) => void) {
  const { body } = await startKnock(h, message);
  const sig = await signQuote(h, body);
  const fin = await h.request(`/knocks/${body.knockId}/finalize`, json({ signature: sig }, bearer(body.knockToken)));
  if (fin.status !== 200) throw new Error(`finalize failed: ${await fin.text()}`);
  beforeSubmit?.((await knockRow(h, body.knockId)).flowId!);
  const sub = await h.request(`/knocks/${body.knockId}/submit`, json({}, bearer(body.knockToken)));
  if (sub.status !== 200) throw new Error(`submit failed: ${await sub.text()}`);
  return { knockId: body.knockId as Hex, knockToken: body.knockToken as string, start: body };
}

export async function signInMessage(h: Harness, account: PrivateKeyAccount, over: Partial<Parameters<typeof createSiweMessage>[0]> = {}) {
  const { nonce } = (await (await h.request("/auth/nonce")).json()) as { nonce: string };
  const message = createSiweMessage({
    address: account.address, chainId: h.anvil.chainId, domain: "localhost", nonce,
    uri: "http://localhost", version: "1", issuedAt: new Date(), ...over,
  });
  return { message, signature: await account.signMessage({ message }), nonce };
}

/** Signs in and returns headers carrying the session cookie. */
export async function signIn(h: Harness, account: PrivateKeyAccount = h.owner): Promise<Record<string, string>> {
  const { message, signature } = await signInMessage(h, account);
  const res = await h.request("/auth/verify", json({ message, signature }));
  if (res.status !== 200) throw new Error(`sign-in failed: ${await res.text()}`);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return { cookie };
}

export function ownerJson(body: unknown, session: Record<string, string>, method = "POST"): RequestInit {
  return { ...json(body, session), method };
}
