# Plan 3W: the web app (owner inbox, public pages, one-page site) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the browser side of Agent Knock: the one-page site (`/`), the owner's inbox (`/inbox`), the public inbox page (`/i/$owner`) and the public knock page (`/k/$id`). Owners sign in with their wallet, publish terms, turn the delegate on or off, and reply or junk knocks by EIP-712 signature. The server serves the built files from the same origin.

**Architecture:** A new Bun workspace `web/`. It is a React single-page app built by Vite, with TanStack Router (code-based routes) and TanStack Query, styled with Tailwind 4. It talks only to the server's HTTP API, through one client (`web/src/api/client.ts`) whose response types live in one file (`web/src/api/types.ts`). Wallet work goes through one small `Wallet` interface. The production implementation uses wagmi 3 *actions* (not hooks) with the injected connector, so every signing flow can be tested with a fake wallet. The EIP-712 builders reuse the domain and types in `shared/`. The tests prove the builders against the real `KnockBond` on anvil. The chain list is built at run time from `GET /api/config`, because the payment network is known only after HSP answers. The server serves `web/dist` and answers page paths with `index.html` only when the browser asks for HTML, because `/inbox` and `/i/:owner/terms` are also API paths.

**Tech Stack:** Bun 1.3.6, React 19.3.1, Vite 8.4.0, @vitejs/plugin-react 6.3.0, @tanstack/react-router 1.170.46, @tanstack/react-query 5.108.4, wagmi 3.7.11, viem 2.58.8, Tailwind 4.3.5 (@tailwindcss/vite 4.3.5), TypeScript 7.0.2. Tests use bun test, @testing-library/react 16.3.3 and @happy-dom/global-registrator 21.0.4. I checked every version with `npm view` on 2026-11-30, and I ran these in the scratchpad: `wagmi/actions` (`connect`, `getConnection`, `switchChain`, `signTypedData`, `signMessage`, `readContract`), the `mock` connector, `viem/siwe` `createSiweMessage`, TanStack Router's `createRootRoute`, `createRoute`, `createRouter` and `RouterProvider`, `hono/bun` `serveStatic`, and Testing Library under bun test with happy-dom.

**Spec:** `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md` (sections 2.5, 4.1, 4.2 and 4.3) and `docs/SPEC.md` (the "Pitch and demo" section and the deliverables). Read both before starting.

**Depends on Plan 3 (server):** Plan 3 adds `/auth/*`, `/owners/*`, `GET /inbox`, `PUT /inbox/note` and `POST /knocks/:id/reply|junk`. This plan does **not** implement those endpoints. It assumes the request and response shapes in `web/src/api/types.ts`, which must match Plan 3. If the two differ, change `types.ts` and nothing else. Tasks 1 to 6 can run before Plan 3 is merged, because every test uses a fake API. The manual check in Task 7 needs Plan 3.

**Before Task 1:** Work on the branch the coordinator names (Plan 3's branch or one cut from it). `cd contracts && forge build` must succeed, because the tests in Task 2 deploy `KnockBond` on anvil through `@agent-knock/shared/testing`. Foundry is at `~/.foundry/bin`.

## Global Constraints

- **Stack:** React, Vite, TanStack Router and Query, wagmi, Tailwind, everything type-safe. No Next.js.
- **Plain text only:** Every message, summary, draft, reply and note is rendered as a plain React text node. No `dangerouslySetInnerHTML` anywhere. The check is `grep -rn dangerouslySetInnerHTML web/src`, which must find nothing.
- **EIP-712:** The domain is `("KnockBond", "1", chainId, verifyingContract)`. The types are exactly `knockBondTypes` from `@agent-knock/shared`.
- **Reply hash:** `replyHash = keccak256(UTF-8 bytes of the reply text exactly as typed)`. The text is never trimmed or normalised. Use `messageHash()` from `@agent-knock/shared`.
- **Which chain signs what:** `SetTerms` is signed on the terms chain (`termsChainId`, `termsContract`). `SetDelegate`, `Reply` and `Junk` are signed on the payment chain (`paymentChainId`, `paymentContract`). Before each signature, the page switches the wallet to the right chain, and it signs nothing if the switch fails.
- **SetDelegate:** "On" signs the server's `delegateAddress`. "Off" signs `0x0000000000000000000000000000000000000000`.
- **Nonces:** `nonces(owner)` is read on the same chain as the signature, immediately before signing.
- **Deadlines:** A signature's deadline is now plus 600 seconds.
- **JSON bodies:** `bigint` values (`amountUsd`, `replyWindow`, `deadline`) are sent as decimal strings.
- **Requests:** Every API request sends `Accept: application/json` and `credentials: "same-origin"`. Requests with a body also send `Content-Type: application/json`, which the server's CSRF rule requires.
- **Limits:** The owner's note is at most 500 characters. A reply is at most 2,000 characters. The terms form accepts reply windows from 60 to 2,592,000 seconds.
- **Track records:** These are per inbox. Read `recordOf(owner, payer)` on the payment chain.
- **Stand-in banner:** While `hspMode` is `standin`, every page shows a banner saying that payments go to a stand-in and not to HSP.
- **Docker image:** The image stays small, and the Fly machine stays at 512 MB. The web build runs in a Docker build stage, and only `web/dist` is copied into the final image. All web packages are `devDependencies`, so the production install skips them.
- **No secrets:** Tests use anvil's development keys only.

## Review Focus

1. **Reply text with leading or trailing spaces, newlines and emoji.** The hash that is signed must equal `keccak256` of the exact bytes, and the page must send the text untrimmed. The test for the hash is in Task 2 (`replyTypedData keeps the text byte for byte`). The test for the untrimmed text is in Task 5 (`the reply is sent untrimmed`).
2. **The wallet is on the wrong network, or the user rejects the switch.** No signature is requested, and the page shows a readable error. The test for the flow is in Task 2 (`a rejected switch signs nothing`). The test for the page is in Task 5 (`a failed switch shows an error and calls no API`).
3. **The server is not ready, or the payment chain has no public RPC.** `/api/config` answers `503`, or it names a chain with no public RPC. The public pages still render, `/inbox` says the server is not ready, and the record lookup is disabled, without a crash. The tests are in Task 1 (`config() accepts a 503 body`) and Task 3 (`an unknown chain without an RPC is reported as missing`, `the inbox says the server is not ready`).
4. **Hostile message content.** HTML or script, a 2,000-character message and right-to-left marks all render as inert text that wraps. The test is in Task 5 (`a hostile message renders as text`).
5. **Page paths that are also API paths.** A `GET` of `/inbox` or `/i/:owner` with `Accept: application/json` must reach the API. The same `GET` with `Accept: text/html` gets the page. `/i/:owner/terms` never gets HTML. The test is in Task 6 (`page paths answer HTML only to browsers`).

---

### Task 1: The `web/` workspace, the API types and the API client

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/bunfig.toml`, `web/test/happydom.ts`
- Create: `web/src/api/types.ts`, `web/src/api/client.ts`
- Test: `web/test/client.test.ts`
- Modify: `package.json` (root: workspaces and the test script)

**Interfaces:**
- Produces: `createApi(fetcher?, base?) → Api`, `type Api`, `class ApiError { status: number; code: string; message: string; extra: Record<string, unknown> }`, `normalizeConfig(partial) → ApiConfig`, and every type in `types.ts` (`ApiConfig`, `TermsResponse`, `KnockView`, `NonceResponse`, `VerifyResponse`, `InboxResponse`, `InboxKnock`, `Suggestion`, `TermsBody`, `DelegateBody`, `ReplyBody`, `JunkBody`, `RelayResponse`, `Address`, `Hex`).

- [ ] **Step 1: Create the workspace**

`web/package.json`:
```json
{
  "name": "@agent-knock/web",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "vite build",
    "watch": "vite build --watch",
    "test": "bun test",
    "typecheck": "tsc --noEmit -p ."
  }
}
```

Run:
```bash
cd web
bun add -d react@19.3.1 react-dom@19.3.1 @types/react@19.3.3 @types/react-dom@19.3.0 vite@8.4.0 @vitejs/plugin-react@6.3.0 @tanstack/react-router@1.170.46 @tanstack/react-query@5.108.4 wagmi@3.7.11 viem@2.58.8 tailwindcss@4.3.5 @tailwindcss/vite@4.3.5 @testing-library/react@16.3.3 @happy-dom/global-registrator@21.0.4 typescript@7.0.2 bun-types
bun add -d @agent-knock/shared@workspace:*
```
Expected: `web/package.json` lists every package under `devDependencies`, and `bun.lock` at the repo root changes. If bun rejects the `workspace:*` form, add `"@agent-knock/shared": "workspace:*"` to `devDependencies` by hand and run `bun install` from the repo root.

`web/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "skipLibCheck": true,
    "types": ["bun-types", "vite/client"]
  },
  "include": ["src", "test", "vite.config.ts"]
}
```

`web/bunfig.toml`:
```toml
[test]
preload = ["./test/happydom.ts"]
```

`web/test/happydom.ts`:
```ts
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
```

Root `package.json`: add `"web"` to `workspaces`, and append ` && (cd web && bun test)` to the `test` script. The result:
```json
{
  "name": "agent-knock",
  "private": true,
  "workspaces": ["server", "shared", "agents/sender", "web"],
  "scripts": {
    "test": "(cd contracts && forge build) && ./scripts/copy-abi.sh && (cd shared && bun test) && (cd server && bun test) && (cd agents/sender && bun test) && (cd web && bun test)"
  }
}
```

- [ ] **Step 2: Write the API types**

`web/src/api/types.ts`:
```ts
/**
 * Every request and response shape the web app uses. Shapes for endpoints that
 * already exist were read from the server on 2026-11-30 (server/src/runtime.ts
 * apiConfig, server/src/knocks/service.ts terms and get). Shapes marked
 * "Plan 3" are what Plan 3 (server) must produce; if Plan 3 differs, fix it here
 * and nowhere else.
 */
export type Hex = `0x${string}`;
export type Address = `0x${string}`;

export type HspMode = "standin" | "live";

export interface ApiConfig {
  termsChainId: number | null;
  termsContract: Address | null;
  paymentChainId: number | null;
  paymentContract: Address | null;
  token: Address | null;
  decimals: number | null;
  hspMode: HspMode | null;
  ready: boolean;
  notReadyReason: string | null;
  /** Plan 3: a public RPC URL for each chain (never the server's private RPC). Optional until then. */
  termsRpcUrl: string | null;
  paymentRpcUrl: string | null;
}

/** GET /i/:owner/terms (exists). Integers are decimal strings. */
export interface TermsResponse {
  owner: Address;
  amountUsd: string;
  replyWindow: string;
  active: boolean;
  termsChainId: number;
  termsContract: Address;
  paymentChainId: number;
  paymentContract: Address;
  token: Address;
  decimals: number;
  hspMode: HspMode;
}

export type KnockState =
  | "created" | "quoted" | "finalized" | "submitted" | "held"
  | "replied" | "junked" | "expired" | "failed" | "refunded_short";

/** GET /knocks/:id (exists). The private fields appear only with the knock token. */
export interface KnockView {
  knockId: Hex;
  state: KnockState;
  owner: Address;
  depositAddress: Address;
  replyBy: string | null;
  hspStatus: string | null;
  hspMode: HspMode;
  statusReason?: string | null;
  attributionVerified?: boolean | null;
  paymentTx?: Hex | null;
  tokenTotalRaw?: string | null;
  quoteExpiresAt?: string | null;
  replyText?: string | null;
  repliedBy?: string | null;
}

/** Plan 3: GET /auth/nonce */
export interface NonceResponse {
  nonce: string;
}

/** Plan 3: POST /auth/verify, body { message, signature } */
export interface VerifyResponse {
  address: Address;
}

export type Suggestion = "reply" | "junk" | "ask owner";

/** Plan 3: one knock in GET /inbox. Only held, replied, junked and expired knocks appear. */
export interface InboxKnock {
  knockId: Hex;
  state: "held" | "replied" | "junked" | "expired";
  payer: Address;
  message: string;
  /** Received token amount, raw units, decimal string. */
  amount: string;
  /** Unix seconds, decimal string. */
  replyBy: string;
  summary: string | null;
  suggestion: Suggestion | null;
  draft: string | null;
  replyText: string | null;
  repliedBy: string | null;
  createdAt: string;
}

/** Plan 3: GET /inbox for the signed-in owner. 401 when there is no session. */
export interface InboxResponse {
  owner: Address;
  note: string;
  delegateAddress: Address;
  delegateOn: boolean;
  knocks: InboxKnock[];
}

/** Plan 3: POST /owners/terms */
export interface TermsBody {
  amountUsd: string;
  replyWindow: string;
  active: boolean;
  deadline: string;
  signature: Hex;
}

/** Plan 3: POST /owners/delegate */
export interface DelegateBody {
  on: boolean;
  deadline: string;
  signature: Hex;
}

/** Plan 3: POST /knocks/:id/reply */
export interface ReplyBody {
  text: string;
  signature: Hex;
}

/** Plan 3: POST /knocks/:id/junk */
export interface JunkBody {
  signature: Hex;
}

/** Plan 3: every relayed action answers with the transaction hash. */
export interface RelayResponse {
  txHash: Hex;
}
```

- [ ] **Step 3: Write the failing client tests**

`web/test/client.test.ts`:
```ts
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
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `cd web && bun test test/client.test.ts`
Expected: FAIL with `Cannot find module '../src/api/client'`.

- [ ] **Step 5: Write the client**

`web/src/api/client.ts`:
```ts
import type {
  ApiConfig, DelegateBody, InboxResponse, JunkBody, KnockView, NonceResponse,
  RelayResponse, ReplyBody, TermsBody, TermsResponse, VerifyResponse, Hex,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function normalizeConfig(p: Partial<ApiConfig>): ApiConfig {
  return {
    termsChainId: p.termsChainId ?? null,
    termsContract: p.termsContract ?? null,
    paymentChainId: p.paymentChainId ?? null,
    paymentContract: p.paymentContract ?? null,
    token: p.token ?? null,
    decimals: p.decimals ?? null,
    hspMode: p.hspMode ?? null,
    ready: p.ready === true,
    notReadyReason: p.notReadyReason ?? null,
    termsRpcUrl: p.termsRpcUrl ?? null,
    paymentRpcUrl: p.paymentRpcUrl ?? null,
  };
}

export function createApi(fetcher: Fetcher = (i, n) => fetch(i, n), base = "") {
  async function call<T>(
    method: string,
    path: string,
    opts: { body?: unknown; token?: string; okStatuses?: number[] } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let res: Response;
    try {
      res = await fetcher(base + path, {
        method,
        headers,
        credentials: "same-origin",
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch {
      throw new ApiError(0, "network", "The server could not be reached.");
    }
    const json = await readJson(res);
    if (res.ok || opts.okStatuses?.includes(res.status)) {
      if (json === undefined) throw new ApiError(res.status, "bad_response", "The server sent a response that is not JSON.");
      return json as T;
    }
    const j = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
    const { error, message, ...extra } = j;
    throw new ApiError(
      res.status,
      typeof error === "string" ? error : `http_${res.status}`,
      typeof message === "string" ? message : res.statusText || "The request failed.",
      extra,
    );
  }

  const enc = encodeURIComponent;
  return {
    config: async (): Promise<ApiConfig> =>
      normalizeConfig(await call<Partial<ApiConfig>>("GET", "/api/config", { okStatuses: [503] })),
    terms: (owner: string) => call<TermsResponse>("GET", `/i/${enc(owner)}/terms`),
    knock: (id: string, token?: string) => call<KnockView>("GET", `/knocks/${enc(id)}`, { token }),
    authNonce: () => call<NonceResponse>("GET", "/auth/nonce"),
    authVerify: (message: string, signature: Hex) =>
      call<VerifyResponse>("POST", "/auth/verify", { body: { message, signature } }),
    logout: () => call<unknown>("POST", "/auth/logout", { body: {} }),
    inbox: () => call<InboxResponse>("GET", "/inbox"),
    setNote: (note: string) => call<unknown>("PUT", "/inbox/note", { body: { note } }),
    setTerms: (b: TermsBody) => call<RelayResponse>("POST", "/owners/terms", { body: b }),
    setDelegate: (b: DelegateBody) => call<RelayResponse>("POST", "/owners/delegate", { body: b }),
    reply: (id: string, b: ReplyBody) => call<RelayResponse>("POST", `/knocks/${enc(id)}/reply`, { body: b }),
    junk: (id: string, b: JunkBody) => call<RelayResponse>("POST", `/knocks/${enc(id)}/junk`, { body: b }),
  };
}

export type Api = ReturnType<typeof createApi>;
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd web && bun test test/client.test.ts`
Expected: 8 pass, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add package.json bun.lock web/package.json web/tsconfig.json web/bunfig.toml web/test/happydom.ts web/src/api web/test/client.test.ts
git commit -m "feat(web): workspace, API types and API client"
```

---

### Task 2: EIP-712 builders, the chain decision and the signing flow

**Files:**
- Create: `web/src/sign/typedData.ts`, `web/src/sign/flow.ts`, `web/src/sign/siwe.ts`
- Test: `web/test/typedData.test.ts` (against `KnockBond` on anvil), `web/test/flow.test.ts`, `web/test/siwe.test.ts`

**Interfaces:**
- Consumes: `knockBondDomain`, `knockBondTypes`, `messageHash`, `knockBondAbi` from `@agent-knock/shared`; `startAnvil`, `deployFixture`, `ANVIL_KEYS` from `@agent-knock/shared/testing`; `ApiConfig`, `TermsBody`, `DelegateBody`, `ReplyBody`, `JunkBody` from Task 1.
- Produces:
  - `setTermsTypedData`, `setDelegateTypedData`, `replyTypedData`, `junkTypedData`, `deadlineIn(seconds, nowMs?) → bigint`, `ZERO_ADDRESS`.
  - `type Action = "terms" | "delegate" | "reply" | "junk"`, `targetFor(action, cfg) → { chainId, contract }`, `needsSwitch(current, target) → boolean`.
  - `interface Wallet { address(); chainId(); connect(); switchChain(id); signTypedData(td); signMessage(msg); readNonce(chainId, contract, owner) }`.
  - `class FlowError { code: "not_ready" | "no_wallet" | "wrong_chain" }`.
  - `signSetTerms(w, cfg, input, nowMs?) → TermsBody`, `signSetDelegate(w, cfg, input, nowMs?) → DelegateBody`, `signReply(w, cfg, input) → ReplyBody`, `signJunk(w, cfg, input) → JunkBody`.
  - `buildSiweMessage(input) → string`, `signIn(api, wallet, where, nowMs?) → VerifyResponse`.

- [ ] **Step 1: Write the failing typed-data tests (on anvil)**

`web/test/typedData.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createPublicClient, createWalletClient, hashStruct, hashTypedData, http, keccak256, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { knockBondAbi } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import {
  deadlineIn, junkTypedData, replyTypedData, setDelegateTypedData, setTermsTypedData, ZERO_ADDRESS,
} from "../src/sign/typedData";

let anvil: Anvil;
let fx: Fixture;
const owner = privateKeyToAccount(ANVIL_KEYS.owner);
const delegate = privateKeyToAccount(ANVIL_KEYS.stranger);

function clients() {
  const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
  const relayer = createWalletClient({ account: privateKeyToAccount(ANVIL_KEYS.relayer), chain: foundry, transport: http(anvil.rpcUrl) });
  return { pub, relayer };
}

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
});
afterAll(() => anvil?.stop());

describe("EIP-712 builders match KnockBond", () => {
  test("SetTerms signed by the page is accepted by setTermsBySig", async () => {
    const { pub, relayer } = clients();
    const nonce = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "nonces", args: [owner.address] });
    const td = setTermsTypedData({
      chainId: anvil.chainId, contract: fx.bond, owner: owner.address,
      amountUsd: 100n, replyWindow: 300n, active: true, nonce, deadline: deadlineIn(600),
    });
    const sig = await owner.signTypedData(td);
    const hash = await relayer.writeContract({
      address: fx.bond, abi: knockBondAbi, functionName: "setTermsBySig",
      args: [owner.address, 100n, 300n, true, td.message.deadline, sig],
    });
    await pub.waitForTransactionReceipt({ hash });
    const terms = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "termsOf", args: [owner.address] });
    expect(terms).toEqual([100n, 300n, true]);
  });

  test("SetDelegate on, then off with the zero address, is accepted by setDelegateBySig", async () => {
    const { pub, relayer } = clients();
    for (const d of [delegate.address, ZERO_ADDRESS]) {
      const nonce = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "nonces", args: [owner.address] });
      const td = setDelegateTypedData({
        chainId: anvil.chainId, contract: fx.bond, owner: owner.address, delegate: d, nonce, deadline: deadlineIn(600),
      });
      const sig = await owner.signTypedData(td);
      const hash = await relayer.writeContract({
        address: fx.bond, abi: knockBondAbi, functionName: "setDelegateBySig",
        args: [owner.address, d, td.message.deadline, sig],
      });
      await pub.waitForTransactionReceipt({ hash });
      const now = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "delegateOf", args: [owner.address] });
      expect(now).toBe(d);
    }
  });

  test("Reply and Junk digests equal the contract's hashTypedData", async () => {
    const { pub } = clients();
    const knockId = keccak256(toBytes("knock")) as Hex;
    for (const td of [
      replyTypedData({ chainId: anvil.chainId, contract: fx.bond, knockId, text: "thanks" }),
      junkTypedData({ chainId: anvil.chainId, contract: fx.bond, knockId }),
    ]) {
      const structHash = hashStruct({ data: td.message, primaryType: td.primaryType, types: td.types });
      const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "hashTypedData", args: [structHash] });
      expect(onChain).toBe(hashTypedData(td));
    }
  });

  test("replyTypedData keeps the text byte for byte", () => {
    const text = "  hi 👋\nsecond line  ";
    const td = replyTypedData({ chainId: 1, contract: fx.bond, knockId: `0x${"11".repeat(32)}`, text });
    expect(td.message.replyHash).toBe(keccak256(toBytes(text)));
    expect(td.message.replyHash).not.toBe(keccak256(toBytes(text.trim())));
  });

  test("deadlineIn adds seconds to the current time", () => {
    expect(deadlineIn(600, 1_000_000)).toBe(1600n);
    expect(deadlineIn(600, 1_000_999)).toBe(1600n);
  });
});
```

- [ ] **Step 2: Write the failing flow and SIWE tests**

`web/test/flow.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import type { Address, Hex } from "viem";
import type { ApiConfig } from "../src/api/types";
import { FlowError, needsSwitch, signJunk, signReply, signSetDelegate, signSetTerms, targetFor, type Wallet } from "../src/sign/flow";
import { ZERO_ADDRESS } from "../src/sign/typedData";

const TERMS = "0x00000000000000000000000000000000000000a1" as Address;
const PAY = "0x00000000000000000000000000000000000000b2" as Address;
const OWNER = "0x00000000000000000000000000000000000000c3" as Address;
const DELEGATE = "0x00000000000000000000000000000000000000d4" as Address;

const cfg: ApiConfig = {
  termsChainId: 177, termsContract: TERMS, paymentChainId: 133, paymentContract: PAY,
  token: "0x00000000000000000000000000000000000000e5", decimals: 6, hspMode: "live",
  ready: true, notReadyReason: null, termsRpcUrl: null, paymentRpcUrl: null,
};

function fakeWallet(opts: { chainId?: number; address?: Address | undefined; rejectSwitch?: boolean } = {}) {
  let chain = opts.chainId ?? 1;
  const log: string[] = [];
  const signed: unknown[] = [];
  const w: Wallet = {
    address: () => ("address" in opts ? opts.address : OWNER),
    chainId: () => chain,
    connect: async () => { log.push("connect"); },
    switchChain: async (id) => {
      log.push(`switch:${id}`);
      if (opts.rejectSwitch) throw new Error("User rejected the request.");
      chain = id;
    },
    signTypedData: async (td) => { log.push("sign"); signed.push(td); return "0xsig" as Hex; },
    signMessage: async () => "0xmsg" as Hex,
    readNonce: async (chainId, contract, owner) => { log.push(`nonce:${chainId}:${contract}:${owner}`); return 7n; },
  };
  return { w, log, signed };
}

describe("chain decisions", () => {
  test("terms go to the terms chain; the rest go to the payment chain", () => {
    expect(targetFor("terms", cfg)).toEqual({ chainId: 177, contract: TERMS });
    for (const a of ["delegate", "reply", "junk"] as const) expect(targetFor(a, cfg)).toEqual({ chainId: 133, contract: PAY });
  });

  test("a missing chain is not_ready", () => {
    expect(() => targetFor("reply", { ...cfg, paymentChainId: null })).toThrow(FlowError);
  });

  test("needsSwitch", () => {
    expect(needsSwitch(undefined, 133)).toBe(true);
    expect(needsSwitch(177, 133)).toBe(true);
    expect(needsSwitch(133, 133)).toBe(false);
  });
});

describe("signing flows", () => {
  test("SetTerms switches to the terms chain, reads the nonce there, and returns string integers", async () => {
    const { w, log, signed } = fakeWallet({ chainId: 133 });
    const body = await signSetTerms(w, cfg, { amountUsd: 150n, replyWindow: 300n, active: true }, 1_000_000);
    expect(log).toEqual(["switch:177", `nonce:177:${TERMS}:${OWNER}`, "sign"]);
    const td = signed[0] as { domain: { chainId: number; verifyingContract: Address }; message: Record<string, unknown> };
    expect(td.domain).toEqual({ name: "KnockBond", version: "1", chainId: 177, verifyingContract: TERMS });
    expect(td.message.nonce).toBe(7n);
    expect(body).toEqual({ amountUsd: "150", replyWindow: "300", active: true, deadline: "1600", signature: "0xsig" });
  });

  test("SetDelegate on signs the delegate address; off signs the zero address", async () => {
    const on = fakeWallet({ chainId: 133 });
    await signSetDelegate(on.w, cfg, { on: true, delegateAddress: DELEGATE }, 1_000_000);
    expect((on.signed[0] as { message: { delegate: Address } }).message.delegate).toBe(DELEGATE);
    expect(on.log[0]).toBe(`nonce:133:${PAY}:${OWNER}`);

    const off = fakeWallet({ chainId: 133 });
    const body = await signSetDelegate(off.w, cfg, { on: false, delegateAddress: DELEGATE }, 1_000_000);
    expect((off.signed[0] as { message: { delegate: Address } }).message.delegate).toBe(ZERO_ADDRESS);
    expect(body.on).toBe(false);
  });

  test("Reply on the right chain does not switch and reads no nonce", async () => {
    const { w, log } = fakeWallet({ chainId: 133 });
    const body = await signReply(w, cfg, { knockId: `0x${"11".repeat(32)}`, text: " ok " });
    expect(log).toEqual(["sign"]);
    expect(body).toEqual({ text: " ok ", signature: "0xsig" });
  });

  test("Junk from the terms chain switches to the payment chain first", async () => {
    const { w, log } = fakeWallet({ chainId: 177 });
    await signJunk(w, cfg, { knockId: `0x${"11".repeat(32)}` });
    expect(log).toEqual(["switch:133", "sign"]);
  });

  test("a rejected switch signs nothing", async () => {
    const { w, log } = fakeWallet({ chainId: 177, rejectSwitch: true });
    await expect(signJunk(w, cfg, { knockId: `0x${"11".repeat(32)}` })).rejects.toThrow("User rejected");
    expect(log).toEqual(["switch:133"]);
  });

  test("no connected wallet is no_wallet", async () => {
    const { w } = fakeWallet({ address: undefined });
    const e = await signReply(w, cfg, { knockId: `0x${"11".repeat(32)}`, text: "x" }).catch((x) => x);
    expect(e).toBeInstanceOf(FlowError);
    expect(e.code).toBe("no_wallet");
  });
});
```

`web/test/siwe.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { parseSiweMessage } from "viem/siwe";
import { buildSiweMessage, signIn } from "../src/sign/siwe";
import type { Wallet } from "../src/sign/flow";

const ADDR = "0x00000000000000000000000000000000000000c3" as const;

describe("SIWE", () => {
  test("the message names this host, origin, chain and nonce, and expires in 10 minutes", () => {
    const msg = buildSiweMessage({
      address: ADDR, chainId: 133, nonce: "abc12345", host: "agent-knock.fly.dev",
      origin: "https://agent-knock.fly.dev", nowMs: Date.UTC(2026, 10, 30, 0, 0, 0),
    });
    const p = parseSiweMessage(msg);
    expect(p.domain).toBe("agent-knock.fly.dev");
    expect(p.uri).toBe("https://agent-knock.fly.dev");
    expect(p.chainId).toBe(133);
    expect(p.nonce).toBe("abc12345");
    expect(p.expirationTime!.getTime() - p.issuedAt!.getTime()).toBe(600_000);
  });

  test("signIn gets a nonce, signs the message and verifies it", async () => {
    const calls: string[] = [];
    const api = {
      authNonce: async () => { calls.push("nonce"); return { nonce: "n0nce123" }; },
      authVerify: async (message: string, signature: string) => {
        calls.push(`verify:${signature}`);
        expect(parseSiweMessage(message).nonce).toBe("n0nce123");
        return { address: ADDR };
      },
    };
    const wallet = { address: () => ADDR, chainId: () => 133, signMessage: async () => "0xmsgsig" } as unknown as Wallet;
    const r = await signIn(api, wallet, { host: "localhost:3000", origin: "http://localhost:3000" });
    expect(r.address).toBe(ADDR);
    expect(calls).toEqual(["nonce", "verify:0xmsgsig"]);
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `export PATH="$PATH:$HOME/.foundry/bin" && (cd contracts && forge build) && cd web && bun test test/typedData.test.ts test/flow.test.ts test/siwe.test.ts`
Expected: FAIL with `Cannot find module '../src/sign/typedData'`.

- [ ] **Step 4: Write the builders**

`web/src/sign/typedData.ts`:
```ts
import { knockBondDomain, knockBondTypes, messageHash } from "@agent-knock/shared";
import type { Address, Hex } from "viem";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

/** A signature deadline: now plus `seconds`, in Unix seconds. */
export function deadlineIn(seconds: number, nowMs: number = Date.now()): bigint {
  return BigInt(Math.floor(nowMs / 1000) + seconds);
}

export function setTermsTypedData(p: {
  chainId: number; contract: Address; owner: Address;
  amountUsd: bigint; replyWindow: bigint; active: boolean; nonce: bigint; deadline: bigint;
}) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { SetTerms: knockBondTypes.SetTerms },
    primaryType: "SetTerms" as const,
    message: {
      owner: p.owner, amountUsd: p.amountUsd, replyWindow: p.replyWindow,
      active: p.active, nonce: p.nonce, deadline: p.deadline,
    },
  };
}

export function setDelegateTypedData(p: {
  chainId: number; contract: Address; owner: Address; delegate: Address; nonce: bigint; deadline: bigint;
}) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { SetDelegate: knockBondTypes.SetDelegate },
    primaryType: "SetDelegate" as const,
    message: { owner: p.owner, delegate: p.delegate, nonce: p.nonce, deadline: p.deadline },
  };
}

/** replyHash is keccak256 of the exact UTF-8 bytes of `text`. Never trim it. */
export function replyTypedData(p: { chainId: number; contract: Address; knockId: Hex; text: string }) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { Reply: knockBondTypes.Reply },
    primaryType: "Reply" as const,
    message: { knockId: p.knockId, replyHash: messageHash(p.text) },
  };
}

export function junkTypedData(p: { chainId: number; contract: Address; knockId: Hex }) {
  return {
    domain: knockBondDomain(p.chainId, p.contract),
    types: { Junk: knockBondTypes.Junk },
    primaryType: "Junk" as const,
    message: { knockId: p.knockId },
  };
}

export type AnyTypedData =
  | ReturnType<typeof setTermsTypedData>
  | ReturnType<typeof setDelegateTypedData>
  | ReturnType<typeof replyTypedData>
  | ReturnType<typeof junkTypedData>;
```

- [ ] **Step 5: Write the flow**

`web/src/sign/flow.ts`:
```ts
import type { Address, Hex } from "viem";
import type { ApiConfig, DelegateBody, JunkBody, ReplyBody, TermsBody } from "../api/types";
import {
  deadlineIn, junkTypedData, replyTypedData, setDelegateTypedData, setTermsTypedData, ZERO_ADDRESS, type AnyTypedData,
} from "./typedData";

const DEADLINE_SECONDS = 600;

export type Action = "terms" | "delegate" | "reply" | "junk";

export class FlowError extends Error {
  constructor(readonly code: "not_ready" | "no_wallet" | "wrong_chain", message: string) {
    super(message);
    this.name = "FlowError";
  }
}

/** The page's only view of a wallet. Production: wagmiWallet(); tests: a fake. */
export interface Wallet {
  address(): Address | undefined;
  chainId(): number | undefined;
  connect(): Promise<void>;
  switchChain(chainId: number): Promise<void>;
  signTypedData(td: AnyTypedData): Promise<Hex>;
  signMessage(message: string): Promise<Hex>;
  readNonce(chainId: number, contract: Address, owner: Address): Promise<bigint>;
}

export function targetFor(action: Action, cfg: ApiConfig): { chainId: number; contract: Address } {
  const [chainId, contract] = action === "terms"
    ? [cfg.termsChainId, cfg.termsContract]
    : [cfg.paymentChainId, cfg.paymentContract];
  if (chainId === null || contract === null) {
    throw new FlowError("not_ready", "The server does not know this chain yet. Try again later.");
  }
  return { chainId, contract };
}

export function needsSwitch(current: number | undefined, target: number): boolean {
  return current !== target;
}

function ownerOf(w: Wallet): Address {
  const a = w.address();
  if (!a) throw new FlowError("no_wallet", "Connect a wallet first.");
  return a;
}

/** Switches when needed, and refuses to sign unless the wallet then reports the target chain. */
async function onChain(w: Wallet, chainId: number): Promise<void> {
  if (needsSwitch(w.chainId(), chainId)) await w.switchChain(chainId);
  if (w.chainId() !== chainId) throw new FlowError("wrong_chain", `Switch your wallet to chain ${chainId}, then try again.`);
}

export async function signSetTerms(
  w: Wallet, cfg: ApiConfig, input: { amountUsd: bigint; replyWindow: bigint; active: boolean }, nowMs = Date.now(),
): Promise<TermsBody> {
  const owner = ownerOf(w);
  const { chainId, contract } = targetFor("terms", cfg);
  await onChain(w, chainId);
  const nonce = await w.readNonce(chainId, contract, owner);
  const deadline = deadlineIn(DEADLINE_SECONDS, nowMs);
  const signature = await w.signTypedData(setTermsTypedData({ chainId, contract, owner, ...input, nonce, deadline }));
  return {
    amountUsd: input.amountUsd.toString(), replyWindow: input.replyWindow.toString(),
    active: input.active, deadline: deadline.toString(), signature,
  };
}

export async function signSetDelegate(
  w: Wallet, cfg: ApiConfig, input: { on: boolean; delegateAddress: Address }, nowMs = Date.now(),
): Promise<DelegateBody> {
  const owner = ownerOf(w);
  const { chainId, contract } = targetFor("delegate", cfg);
  await onChain(w, chainId);
  const nonce = await w.readNonce(chainId, contract, owner);
  const deadline = deadlineIn(DEADLINE_SECONDS, nowMs);
  const delegate = input.on ? input.delegateAddress : ZERO_ADDRESS;
  const signature = await w.signTypedData(setDelegateTypedData({ chainId, contract, owner, delegate, nonce, deadline }));
  return { on: input.on, deadline: deadline.toString(), signature };
}

export async function signReply(w: Wallet, cfg: ApiConfig, input: { knockId: Hex; text: string }): Promise<ReplyBody> {
  ownerOf(w);
  const { chainId, contract } = targetFor("reply", cfg);
  await onChain(w, chainId);
  const signature = await w.signTypedData(replyTypedData({ chainId, contract, knockId: input.knockId, text: input.text }));
  return { text: input.text, signature };
}

export async function signJunk(w: Wallet, cfg: ApiConfig, input: { knockId: Hex }): Promise<JunkBody> {
  ownerOf(w);
  const { chainId, contract } = targetFor("junk", cfg);
  await onChain(w, chainId);
  const signature = await w.signTypedData(junkTypedData({ chainId, contract, knockId: input.knockId }));
  return { signature };
}
```

- [ ] **Step 6: Write SIWE**

`web/src/sign/siwe.ts`:
```ts
import { createSiweMessage } from "viem/siwe";
import type { Address } from "viem";
import type { Api } from "../api/client";
import type { VerifyResponse } from "../api/types";
import { FlowError, type Wallet } from "./flow";

export function buildSiweMessage(p: {
  address: Address; chainId: number; nonce: string; host: string; origin: string; nowMs?: number;
}): string {
  const now = new Date(p.nowMs ?? Date.now());
  return createSiweMessage({
    domain: p.host,
    address: p.address,
    statement: "Sign in to Agent Knock.",
    uri: p.origin,
    version: "1",
    chainId: p.chainId,
    nonce: p.nonce,
    issuedAt: now,
    expirationTime: new Date(now.getTime() + 600_000),
  });
}

/** Gets a nonce, signs a SIWE message with the wallet, and lets the server set the session cookie. */
export async function signIn(
  api: Pick<Api, "authNonce" | "authVerify">,
  wallet: Wallet,
  where: { host: string; origin: string },
  nowMs?: number,
): Promise<VerifyResponse> {
  const address = wallet.address();
  if (!address) throw new FlowError("no_wallet", "Connect a wallet first.");
  const { nonce } = await api.authNonce();
  const message = buildSiweMessage({ address, chainId: wallet.chainId() ?? 1, nonce, ...where, nowMs });
  const signature = await wallet.signMessage(message);
  return api.authVerify(message, signature);
}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `export PATH="$PATH:$HOME/.foundry/bin" && cd web && bun test test/typedData.test.ts test/flow.test.ts test/siwe.test.ts`
Expected: 15 pass, 0 fail (5 typed data, 8 flow, 2 SIWE).

- [ ] **Step 8: Commit**

```bash
git add web/src/sign web/test/typedData.test.ts web/test/flow.test.ts web/test/siwe.test.ts
git commit -m "feat(web): EIP-712 builders, chain decisions, signing flow and SIWE"
```

---

### Task 3: Chains from the config, the wagmi wallet, the record reader and the app shell

**Files:**
- Create: `web/src/chain/chains.ts`, `web/src/chain/reads.ts`, `web/src/wallet/wagmiWallet.ts`
- Create: `web/src/app/context.tsx`, `web/src/ui/format.ts`, `web/src/ui/Banner.tsx`
- Test: `web/test/chains.test.ts`, `web/test/format.test.ts`, `web/test/banner.test.tsx`

**Interfaces:**
- Consumes: `ApiConfig`, `Api` (Task 1), `Wallet` (Task 2), `knockBondAbi`.
- Produces:
  - `KNOWN_RPC`, `chainsFromConfig(cfg) → { chains: Chain[]; missing: number[] }`.
  - `type RecordCounts = { replied: bigint; junked: bigint; expired: bigint }`, `readRecord(client, contract, owner, payer) → RecordCounts`, `type RecordReader`, `makeReader(chains) → (chainId) => RecordReader | null`.
  - `makeWagmiConfig(chains) → Config | null`, `wagmiWallet(config) → Wallet`.
  - `interface AppDeps { api; cfg; wallet: Wallet | null; reader: (chainId) => RecordReader | null }`, `AppProvider`, `useApp()`.
  - `formatUsd(cents) → string`, `parseUsd(text) → bigint`, `formatWindow(seconds) → string`, `formatToken(raw, decimals) → string`, `formatUnix(secondsText) → string`, `tokenFromHash(hash) → string | undefined`.
  - `<StandinBanner cfg />`, `<NotReady cfg />`.

- [ ] **Step 1: Write the failing tests**

`web/test/chains.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import type { ApiConfig } from "../src/api/types";
import { chainsFromConfig } from "../src/chain/chains";
import { readRecord } from "../src/chain/reads";

const base: ApiConfig = {
  termsChainId: 177, termsContract: "0x00000000000000000000000000000000000000a1",
  paymentChainId: 133, paymentContract: "0x00000000000000000000000000000000000000b2",
  token: null, decimals: null, hspMode: "live", ready: true, notReadyReason: null, termsRpcUrl: null, paymentRpcUrl: null,
};

describe("chainsFromConfig", () => {
  test("HSK mainnet and testnet use their known public RPCs", () => {
    const { chains, missing } = chainsFromConfig(base);
    expect(chains.map((c) => c.id)).toEqual([177, 133]);
    expect(chains[1]!.rpcUrls.default.http[0]).toBe("https://testnet.hsk.xyz");
    expect(missing).toEqual([]);
  });

  test("the same chain for terms and payment appears once", () => {
    const { chains } = chainsFromConfig({ ...base, termsChainId: 133 });
    expect(chains.map((c) => c.id)).toEqual([133]);
  });

  test("an unknown chain without an RPC is reported as missing", () => {
    const { chains, missing } = chainsFromConfig({ ...base, paymentChainId: 11155111 });
    expect(chains.map((c) => c.id)).toEqual([177]);
    expect(missing).toEqual([11155111]);
  });

  test("a public RPC from the config wins", () => {
    const { chains } = chainsFromConfig({ ...base, paymentChainId: 11155111, paymentRpcUrl: "https://rpc.example" });
    expect(chains[1]!.rpcUrls.default.http[0]).toBe("https://rpc.example");
  });

  test("a config without chains gives no chains", () => {
    expect(chainsFromConfig({ ...base, termsChainId: null, paymentChainId: null }).chains).toEqual([]);
  });
});

describe("readRecord", () => {
  test("asks recordOf(owner, payer) in that order and names the counts", async () => {
    const seen: unknown[] = [];
    const client = {
      readContract: async (args: { functionName: string; args: unknown[] }) => { seen.push(args.functionName, args.args); return [2n, 1n, 1n]; },
    };
    const r = await readRecord(client as never, "0x00000000000000000000000000000000000000b2", "0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000d4");
    expect(seen).toEqual(["recordOf", ["0x00000000000000000000000000000000000000c3", "0x00000000000000000000000000000000000000d4"]]);
    expect(r).toEqual({ replied: 2n, junked: 1n, expired: 1n });
  });
});
```

`web/test/format.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { formatToken, formatUnix, formatUsd, formatWindow, parseUsd, tokenFromHash } from "../src/ui/format";

describe("format", () => {
  test("USD cents", () => {
    expect(formatUsd(100n)).toBe("$1.00");
    expect(formatUsd(5n)).toBe("$0.05");
    expect(parseUsd("1")).toBe(100n);
    expect(parseUsd("1.5")).toBe(150n);
    expect(parseUsd(" 2.05 ")).toBe(205n);
    for (const bad of ["", "abc", "1.234", "-1", "0", "0.00"]) expect(() => parseUsd(bad)).toThrow();
  });

  test("reply windows", () => {
    expect(formatWindow(300n)).toBe("5 minutes");
    expect(formatWindow(3600n)).toBe("1 hour");
    expect(formatWindow(259200n)).toBe("72 hours");
    expect(formatWindow(90n)).toBe("90 seconds");
  });

  test("token amounts and times", () => {
    expect(formatToken("1000000", 6)).toBe("1");
    expect(formatToken("1500000", 6)).toBe("1.5");
    expect(formatUnix("0")).toBe("1970-01-01 00:00 UTC");
  });

  test("the knock token comes from the URL fragment only", () => {
    expect(tokenFromHash("#t=abc_DEF-123")).toBe("abc_DEF-123");
    expect(tokenFromHash("#x=1&t=tok")).toBe("tok");
    expect(tokenFromHash("")).toBeUndefined();
    expect(tokenFromHash("#t=<script>")).toBeUndefined();
  });
});
```

`web/test/banner.test.tsx`:
```tsx
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { normalizeConfig } from "../src/api/client";
import { NotReady, StandinBanner } from "../src/ui/Banner";

afterEach(cleanup);

describe("banners", () => {
  test("the stand-in banner shows only in stand-in mode", () => {
    const { rerender } = render(<StandinBanner cfg={normalizeConfig({ hspMode: "standin", ready: true })} />);
    expect(screen.getByRole("status").textContent).toContain("stand-in");
    rerender(<StandinBanner cfg={normalizeConfig({ hspMode: "live", ready: true })} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("NotReady shows the server's reason code", () => {
    render(<NotReady cfg={normalizeConfig({ ready: false, notReadyReason: "no_durable_database" })} />);
    expect(screen.getByText(/not ready/i).textContent).toContain("no_durable_database");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd web && bun test test/chains.test.ts test/format.test.ts test/banner.test.tsx`
Expected: FAIL with `Cannot find module '../src/chain/chains'`.

- [ ] **Step 3: Write chains and reads**

`web/src/chain/chains.ts`:
```ts
import { defineChain, type Chain } from "viem";
import type { ApiConfig } from "../api/types";

/** Public RPCs we know (CLAUDE.md). Every other chain needs termsRpcUrl or paymentRpcUrl from /api/config. */
export const KNOWN_RPC: Record<number, string> = {
  133: "https://testnet.hsk.xyz",
  177: "https://mainnet.hsk.xyz",
};

const NAMES: Record<number, string> = { 133: "HSK Testnet", 177: "HSK Mainnet" };

export function chainsFromConfig(cfg: ApiConfig): { chains: Chain[]; missing: number[] } {
  const chains: Chain[] = [];
  const missing: number[] = [];
  const ids = [cfg.termsChainId, cfg.paymentChainId].filter((x): x is number => x !== null);
  for (const id of [...new Set(ids)]) {
    const rpc =
      (id === cfg.termsChainId ? cfg.termsRpcUrl : null) ??
      (id === cfg.paymentChainId ? cfg.paymentRpcUrl : null) ??
      KNOWN_RPC[id];
    if (!rpc) {
      missing.push(id);
      continue;
    }
    const hsk = id === 133 || id === 177;
    chains.push(defineChain({
      id,
      name: NAMES[id] ?? `Chain ${id}`,
      nativeCurrency: hsk ? { name: "HSK", symbol: "HSK", decimals: 18 } : { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [rpc] } },
    }));
  }
  return { chains, missing };
}
```

`web/src/chain/reads.ts`:
```ts
import { createPublicClient, http, type Address, type Chain, type PublicClient } from "viem";
import { knockBondAbi } from "@agent-knock/shared";

export type RecordCounts = { replied: bigint; junked: bigint; expired: bigint };

export interface RecordReader {
  readRecord(contract: Address, owner: Address, payer: Address): Promise<RecordCounts>;
}

/** Records are per inbox: recordOf(owner, payer). */
export async function readRecord(
  client: Pick<PublicClient, "readContract">, contract: Address, owner: Address, payer: Address,
): Promise<RecordCounts> {
  const [replied, junked, expired] = (await client.readContract({
    address: contract, abi: knockBondAbi, functionName: "recordOf", args: [owner, payer],
  })) as readonly [bigint, bigint, bigint];
  return { replied, junked, expired };
}

export function makeReader(chains: Chain[]): (chainId: number) => RecordReader | null {
  return (chainId) => {
    const chain = chains.find((c) => c.id === chainId);
    if (!chain) return null;
    const client = createPublicClient({ chain, transport: http() });
    return { readRecord: (contract, owner, payer) => readRecord(client, contract, owner, payer) };
  };
}
```

- [ ] **Step 4: Write the wagmi wallet**

`web/src/wallet/wagmiWallet.ts`:
```ts
import { createConfig, http, type Config } from "wagmi";
import { injected } from "wagmi/connectors";
import { connect, getConnection, readContract, signMessage, signTypedData, switchChain } from "wagmi/actions";
import type { Chain } from "viem";
import { knockBondAbi } from "@agent-knock/shared";
import type { Wallet } from "../sign/flow";

export function makeWagmiConfig(chains: Chain[]): Config | null {
  if (chains.length === 0) return null;
  return createConfig({
    chains: chains as [Chain, ...Chain[]],
    connectors: [injected()],
    transports: Object.fromEntries(chains.map((c) => [c.id, http()])),
  });
}

/** Thin adapter over wagmi actions. Covered by the manual check in Task 7; the flows are tested with a fake. */
export function wagmiWallet(config: Config): Wallet {
  return {
    address: () => getConnection(config).address,
    chainId: () => getConnection(config).chainId,
    connect: async () => {
      const connector = config.connectors[0];
      if (!connector) throw new Error("No browser wallet was found.");
      await connect(config, { connector });
    },
    switchChain: async (chainId) => {
      await switchChain(config, { chainId } as never);
    },
    signTypedData: (td) => signTypedData(config, td as never),
    signMessage: (message) => signMessage(config, { message }),
    readNonce: async (chainId, contract, owner) =>
      (await readContract(config, {
        chainId, address: contract, abi: knockBondAbi, functionName: "nonces", args: [owner],
      } as never)) as bigint,
  };
}
```

- [ ] **Step 5: Write the context, formatting and banners**

`web/src/app/context.tsx`:
```tsx
import { createContext, useContext, type ReactNode } from "react";
import type { Api } from "../api/client";
import type { ApiConfig } from "../api/types";
import type { RecordReader } from "../chain/reads";
import type { Wallet } from "../sign/flow";

export interface AppDeps {
  api: Api;
  cfg: ApiConfig;
  wallet: Wallet | null;
  reader: (chainId: number) => RecordReader | null;
}

const Ctx = createContext<AppDeps | null>(null);

export function AppProvider({ deps, children }: { deps: AppDeps; children: ReactNode }) {
  return <Ctx.Provider value={deps}>{children}</Ctx.Provider>;
}

export function useApp(): AppDeps {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}
```

`web/src/ui/format.ts`:
```ts
import { formatUnits } from "viem";

export function formatUsd(cents: bigint): string {
  const d = cents / 100n;
  const c = (cents % 100n).toString().padStart(2, "0");
  return `$${d}.${c}`;
}

/** "1", "1.5", "2.05" → cents. At least 1 cent; at most two decimals. */
export function parseUsd(text: string): bigint {
  const t = text.trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) throw new Error("Enter an amount in US dollars, such as 1 or 1.50.");
  const cents = BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  if (cents < 1n) throw new Error("The deposit must be at least $0.01.");
  return cents;
}

export function formatWindow(seconds: bigint): string {
  const s = Number(seconds);
  if (s % 3600 === 0) return s === 3600 ? "1 hour" : `${s / 3600} hours`;
  if (s % 60 === 0) return s === 60 ? "1 minute" : `${s / 60} minutes`;
  return `${s} seconds`;
}

export function formatToken(raw: string, decimals: number): string {
  return formatUnits(BigInt(raw), decimals);
}

export function formatUnix(secondsText: string): string {
  const d = new Date(Number(secondsText) * 1000);
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The knock token travels only in the URL fragment (#t=…), which the browser never sends to the server. */
export function tokenFromHash(hash: string): string | undefined {
  const m = /(?:^#|&)t=([A-Za-z0-9_-]+)(?:&|$)/.exec(hash);
  return m?.[1];
}
```

`web/src/ui/Banner.tsx`:
```tsx
import type { ApiConfig } from "../api/types";

export function StandinBanner({ cfg }: { cfg: ApiConfig }) {
  if (cfg.hspMode !== "standin") return null;
  return (
    <div role="status" className="bg-amber-100 px-4 py-2 text-sm text-amber-900">
      Test mode: payments go to a stand-in for HSP, not to HSP. No real payment is made.
    </div>
  );
}

export function NotReady({ cfg }: { cfg: ApiConfig }) {
  return (
    <p className="rounded border border-slate-300 p-3 text-sm">
      The server is not ready to take knocks yet (reason: {cfg.notReadyReason ?? "unknown"}). Try again later.
    </p>
  );
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd web && bun test test/chains.test.ts test/format.test.ts test/banner.test.tsx`
Expected: 12 pass, 0 fail.

- [ ] **Step 7: Type-check**

Run: `cd web && bunx tsc --noEmit -p .`
Expected: no output, exit 0. If wagmi's generic types reject a call in `wagmiWallet.ts`, keep the `as never` casts on the parameter objects (they are already there). Do not widen the `Wallet` interface.

- [ ] **Step 8: Commit**

```bash
git add web/src/chain web/src/wallet web/src/app web/src/ui web/test/chains.test.ts web/test/format.test.ts web/test/banner.test.tsx
git commit -m "feat(web): chains from config, wagmi wallet, record reader, banners"
```

---

### Task 4: Public pages: `/`, `/k/$id`, `/i/$owner`, and the router

**Files:**
- Create: `web/src/pages/Home.tsx`, `web/src/pages/KnockPage.tsx`, `web/src/pages/OwnerPage.tsx`
- Create: `web/src/app/router.tsx`, `web/src/main.tsx`, `web/src/index.css`, `web/index.html`, `web/vite.config.ts`
- Test: `web/test/publicPages.test.tsx`, `web/test/render.tsx` (test helper)

**Interfaces:**
- Consumes: `useApp`, `AppProvider`, `AppDeps` (Task 3); `Api` (Task 1); the format helpers and banners (Task 3).
- Produces: `<Home />`, `<KnockPage id token? />`, `<OwnerPage owner />`, `createAppRouter()`, and the test helper `renderWith(ui, deps)`.

- [ ] **Step 1: Write the test helper and the failing tests**

`web/test/render.tsx`:
```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { normalizeConfig } from "../src/api/client";
import type { Api } from "../src/api/client";
import { AppProvider, type AppDeps } from "../src/app/context";

export const CFG = normalizeConfig({
  termsChainId: 177, termsContract: "0x00000000000000000000000000000000000000a1",
  paymentChainId: 133, paymentContract: "0x00000000000000000000000000000000000000b2",
  token: "0x00000000000000000000000000000000000000e5", decimals: 6, hspMode: "live", ready: true,
});

export function renderWith(ui: ReactElement, deps: Partial<AppDeps> & { api: Partial<Api> }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const full: AppDeps = {
    cfg: CFG, wallet: null, reader: () => null, ...deps, api: deps.api as Api,
  };
  return render(
    <QueryClientProvider client={qc}>
      <AppProvider deps={full}>{ui}</AppProvider>
    </QueryClientProvider>,
  );
}
```

`web/test/publicPages.test.tsx`:
```tsx
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { Home } from "../src/pages/Home";
import { KnockPage } from "../src/pages/KnockPage";
import { OwnerPage } from "../src/pages/OwnerPage";
import { CFG, renderWith } from "./render";

afterEach(cleanup);

const OWNER = "0x00000000000000000000000000000000000000c3";
const PAYER = "0x00000000000000000000000000000000000000d4";

describe("Home", () => {
  test("shows the pitch line and links to knock.md and the inbox", () => {
    renderWith(<Home />, { api: {} });
    expect(screen.getByText(/a paid front door for your agent/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /knock\.md/i }).getAttribute("href")).toBe("/knock.md");
    expect(screen.getByRole("link", { name: /open your inbox/i }).getAttribute("href")).toBe("/inbox");
  });
});

describe("KnockPage", () => {
  test("shows the public state, and the reply as plain text when the token is given", async () => {
    let tokenSeen: string | undefined;
    renderWith(<KnockPage id="0xk1" token="tok" />, {
      api: {
        knock: async (_id: string, token?: string) => {
          tokenSeen = token;
          return {
            knockId: "0xk1", state: "replied", owner: OWNER, depositAddress: PAYER, replyBy: "0",
            hspStatus: "payment-safe", hspMode: "live", replyText: "<b>thanks</b>\nbye", repliedBy: "owner",
          } as never;
        },
      },
    });
    expect(await screen.findByText("replied")).toBeTruthy();
    expect(tokenSeen).toBe("tok");
    expect(screen.getByTestId("reply-text").textContent).toBe("<b>thanks</b>\nbye");
    expect(document.querySelector("b")).toBeNull();
  });

  test("an unknown knock shows the server's message", async () => {
    renderWith(<KnockPage id="0xnope" />, {
      api: { knock: async () => { const { ApiError } = await import("../src/api/client"); throw new ApiError(404, "not_found", "No such knock."); } },
    });
    expect(await screen.findByText("No such knock.")).toBeTruthy();
  });
});

describe("OwnerPage", () => {
  test("shows the terms and looks up this inbox's record of a sender", async () => {
    const asked: unknown[] = [];
    renderWith(<OwnerPage owner={OWNER} />, {
      api: {
        terms: async () => ({
          owner: OWNER, amountUsd: "100", replyWindow: "259200", active: true,
          termsChainId: 177, termsContract: CFG.termsContract!, paymentChainId: 133, paymentContract: CFG.paymentContract!,
          token: CFG.token!, decimals: 6, hspMode: "live",
        }) as never,
      },
      reader: (chainId) => chainId === 133
        ? { readRecord: async (c, o, p) => { asked.push(c, o, p); return { replied: 2n, junked: 1n, expired: 1n }; } }
        : null,
    });
    expect(await screen.findByText("$1.00")).toBeTruthy();
    expect(screen.getByText("72 hours")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/sender address/i), { target: { value: PAYER } });
    fireEvent.click(screen.getByRole("button", { name: /look up/i }));
    expect(await screen.findByText(/replied 2/i)).toBeTruthy();
    expect(asked).toEqual([CFG.paymentContract, OWNER, PAYER]);
  });

  test("without a reader for the payment chain the lookup is disabled", async () => {
    renderWith(<OwnerPage owner={OWNER} />, {
      api: { terms: async () => { const { ApiError } = await import("../src/api/client"); throw new ApiError(503, "not_ready", "not ready"); } },
    });
    expect((await screen.findByRole("button", { name: /look up/i })).hasAttribute("disabled")).toBe(true);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd web && bun test test/publicPages.test.tsx`
Expected: FAIL with `Cannot find module '../src/pages/Home'`.

- [ ] **Step 3: Write the pages**

`web/src/pages/Home.tsx`:
```tsx
const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;

export function Home() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-3xl font-semibold">Agent Knock</h1>
      <p className="text-lg">
        Agent Knock is a paid front door for your agent: a stranger's agent posts a deposit to be heard, and gets it
        back when the message was worth answering.
      </p>
      {VIDEO_URL ? (
        <video className="w-full rounded" src={VIDEO_URL} controls preload="metadata" />
      ) : null}
      <ul className="list-disc space-y-1 pl-6">
        <li>
          Instructions for agents: <a className="underline" href="/knock.md">knock.md</a>
        </li>
        <li>
          <a className="underline" href="/inbox">Open your inbox</a>
        </li>
      </ul>
    </main>
  );
}
```

`web/src/pages/KnockPage.tsx`:
```tsx
import { useQuery } from "@tanstack/react-query";
import { useApp } from "../app/context";
import { formatUnix } from "../ui/format";

export function KnockPage({ id, token }: { id: string; token?: string }) {
  const { api } = useApp();
  const q = useQuery({ queryKey: ["knock", id, token ?? null], queryFn: () => api.knock(id, token) });
  if (q.isPending) return <main className="p-6">Loading…</main>;
  if (q.isError) return <main className="p-6"><p>{q.error.message}</p></main>;
  const k = q.data;
  return (
    <main className="mx-auto max-w-2xl space-y-3 p-6">
      <h1 className="text-xl font-semibold">Knock</h1>
      <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 break-all text-sm">
        <dt>State</dt><dd>{k.state}</dd>
        <dt>Inbox owner</dt><dd>{k.owner}</dd>
        <dt>Deposit address</dt><dd>{k.depositAddress}</dd>
        <dt>Reply by</dt><dd>{k.replyBy ? formatUnix(k.replyBy) : "not open yet"}</dd>
        <dt>HSP status</dt><dd>{k.hspStatus ?? "none"}</dd>
      </dl>
      {k.replyText != null ? (
        <section>
          <h2 className="font-semibold">Reply</h2>
          <p data-testid="reply-text" className="whitespace-pre-wrap break-words">{k.replyText}</p>
        </section>
      ) : null}
    </main>
  );
}
```

`web/src/pages/OwnerPage.tsx`:
```tsx
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { isAddress, type Address } from "viem";
import { useApp } from "../app/context";
import type { RecordCounts } from "../chain/reads";
import { formatUsd, formatWindow } from "../ui/format";

export function OwnerPage({ owner }: { owner: string }) {
  const { api, cfg, reader } = useApp();
  const terms = useQuery({ queryKey: ["terms", owner], queryFn: () => api.terms(owner) });
  const recordReader = cfg.paymentChainId !== null ? reader(cfg.paymentChainId) : null;
  const [payer, setPayer] = useState("");
  const [record, setRecord] = useState<RecordCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function lookUp(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setRecord(null);
    if (!recordReader || !cfg.paymentContract) return;
    if (!isAddress(payer) || !isAddress(owner)) { setError("Enter a valid address."); return; }
    try {
      setRecord(await recordReader.readRecord(cfg.paymentContract, owner as Address, payer as Address));
    } catch {
      setError("The chain could not be read. Try again later.");
    }
  }

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="break-all text-xl font-semibold">Inbox {owner}</h1>
      <section>
        <h2 className="font-semibold">Terms</h2>
        {terms.isPending ? <p>Loading…</p> : terms.isError ? <p>{terms.error.message}</p> : (
          <dl className="grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
            <dt>Deposit</dt><dd>{formatUsd(BigInt(terms.data.amountUsd))}</dd>
            <dt>Reply window</dt><dd>{formatWindow(BigInt(terms.data.replyWindow))}</dd>
            <dt>Open</dt><dd>{terms.data.active ? "yes" : "no"}</dd>
          </dl>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">How to knock</h2>
        <p className="text-sm">
          Agents follow <a className="underline" href="/knock.md">knock.md</a>. The first request is{" "}
          <code className="break-all">POST /i/{owner}/knocks</code>.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">This inbox's record of a sender</h2>
        <form onSubmit={lookUp} className="flex gap-2">
          <label className="sr-only" htmlFor="payer">Sender address</label>
          <input id="payer" className="flex-1 rounded border px-2 py-1 font-mono text-sm"
            value={payer} onChange={(e) => setPayer(e.target.value)} placeholder="0x…" />
          <button type="submit" disabled={!recordReader} className="rounded border px-3 py-1 disabled:opacity-50">Look up</button>
        </form>
        {record ? (
          <p className="text-sm">
            Replied {record.replied.toString()} · Junked {record.junked.toString()} · Expired {record.expired.toString()}, in this inbox.
          </p>
        ) : null}
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
      </section>
    </main>
  );
}
```

- [ ] **Step 4: Write the router, entry and build files**

`web/src/app/router.tsx`:
```tsx
import { createRootRoute, createRoute, createRouter, Link, Outlet, useParams } from "@tanstack/react-router";
import { Home } from "../pages/Home";
import { InboxPage } from "../pages/InboxPage";
import { KnockPage } from "../pages/KnockPage";
import { OwnerPage } from "../pages/OwnerPage";
import { StandinBanner } from "../ui/Banner";
import { tokenFromHash } from "../ui/format";
import { useApp } from "./context";

function Layout() {
  const { cfg } = useApp();
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <StandinBanner cfg={cfg} />
      <nav className="flex gap-4 border-b px-6 py-3 text-sm">
        <Link to="/">Agent Knock</Link>
        <Link to="/inbox">Inbox</Link>
      </nav>
      <Outlet />
    </div>
  );
}

function OwnerRoute() {
  const { owner } = useParams({ strict: false }) as { owner: string };
  return <OwnerPage owner={owner} />;
}

function KnockRoute() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <KnockPage id={id} token={tokenFromHash(window.location.hash)} />;
}

const rootRoute = createRootRoute({ component: Layout });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home }),
  createRoute({ getParentRoute: () => rootRoute, path: "/inbox", component: InboxPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/i/$owner", component: OwnerRoute }),
  createRoute({ getParentRoute: () => rootRoute, path: "/k/$id", component: KnockRoute }),
]);

export function createAppRouter() {
  return createRouter({ routeTree });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
```

The router imports `InboxPage`, which Task 5 writes. Create a stub now so the build works, and Task 5 replaces it.

`web/src/pages/InboxPage.tsx` (stub for Task 4 only):
```tsx
export function InboxPage() {
  return <main className="p-6">Inbox</main>;
}
```

`web/src/main.tsx`:
```tsx
import "./index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api/client";
import type { ApiConfig } from "./api/types";
import { AppProvider, type AppDeps } from "./app/context";
import { createAppRouter } from "./app/router";
import { chainsFromConfig } from "./chain/chains";
import { makeReader } from "./chain/reads";
import { makeWagmiConfig, wagmiWallet } from "./wallet/wagmiWallet";

const api = createApi();
const root = createRoot(document.getElementById("root")!);

async function start() {
  let cfg: ApiConfig;
  try {
    cfg = await api.config();
  } catch {
    root.render(<p className="p-6">The server could not be reached. Try again later.</p>);
    return;
  }
  const { chains } = chainsFromConfig(cfg);
  const wagmiConfig = makeWagmiConfig(chains);
  const deps: AppDeps = {
    api, cfg,
    wallet: wagmiConfig ? wagmiWallet(wagmiConfig) : null,
    reader: makeReader(chains),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AppProvider deps={deps}>
          <RouterProvider router={createAppRouter()} />
        </AppProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
```

`web/src/index.css`:
```css
@import "tailwindcss";
```

`web/index.html`:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="Agent Knock: a paid front door for your agent." />
    <title>Agent Knock</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`web/vite.config.ts`:
```ts
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// No dev server proxy: /inbox and /i/:owner are both page paths and API paths,
// and only the server can tell them apart (by Accept). Develop with
// `bun run watch` here and the server serving web/dist (Task 6).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { target: "es2022", outDir: "dist", emptyOutDir: true },
});
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd web && bun test test/publicPages.test.tsx`
Expected: 5 pass, 0 fail.

- [ ] **Step 6: Build**

Run: `cd web && bun run build`
Expected: Vite prints `✓ built in …`, and `web/dist/index.html` plus `web/dist/assets/*.js` and `*.css` exist (`ls web/dist/assets`).

- [ ] **Step 7: Commit**

```bash
git add web/src/pages web/src/app/router.tsx web/src/main.tsx web/src/index.css web/index.html web/vite.config.ts web/test/render.tsx web/test/publicPages.test.tsx
git commit -m "feat(web): router and public pages (/, /k/\$id, /i/\$owner)"
```

---

### Task 5: The owner's inbox `/inbox`

**Files:**
- Modify: `web/src/pages/InboxPage.tsx` (replace the stub)
- Create: `web/src/pages/inbox/TermsForm.tsx`, `web/src/pages/inbox/DelegateSwitch.tsx`, `web/src/pages/inbox/NoteForm.tsx`, `web/src/pages/inbox/KnockCard.tsx`, `web/src/pages/inbox/errors.ts`
- Test: `web/test/inbox.test.tsx`

**Interfaces:**
- Consumes: `useApp` (Task 3), `Api` and `ApiError` (Task 1), `signIn` (Task 2), `signSetTerms`, `signSetDelegate`, `signReply`, `signJunk` and `FlowError` (Task 2), the format helpers (Task 3), `renderWith` (Task 4).
- Produces: `<InboxPage />`, and `messageOf(error) → string`.

- [ ] **Step 1: Write the failing tests**

`web/test/inbox.test.tsx`:
```tsx
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Address, Hex } from "viem";
import { ApiError } from "../src/api/client";
import type { InboxResponse } from "../src/api/types";
import { InboxPage } from "../src/pages/InboxPage";
import type { Wallet } from "../src/sign/flow";
import { CFG, renderWith } from "./render";

afterEach(cleanup);

const OWNER = "0x00000000000000000000000000000000000000c3" as Address;
const KID = `0x${"11".repeat(32)}` as Hex;

function wallet(opts: { chainId?: number; rejectSwitch?: boolean } = {}) {
  let chain = opts.chainId ?? 133;
  const log: string[] = [];
  const w: Wallet = {
    address: () => OWNER,
    chainId: () => chain,
    connect: async () => { log.push("connect"); },
    switchChain: async (id) => { log.push(`switch:${id}`); if (opts.rejectSwitch) throw new Error("User rejected the request."); chain = id; },
    signTypedData: async () => { log.push("sign"); return "0xsig" as Hex; },
    signMessage: async () => { log.push("signMessage"); return "0xmsg" as Hex; },
    readNonce: async () => 0n,
  };
  return { w, log };
}

function inbox(over: Partial<InboxResponse> = {}): InboxResponse {
  return {
    owner: OWNER, note: "", delegateAddress: "0x00000000000000000000000000000000000000d4", delegateOn: false,
    knocks: [{
      knockId: KID, state: "held", payer: "0x00000000000000000000000000000000000000e5",
      message: "<script>alert(1)</script>‮gnp.exe", amount: "1000000", replyBy: "4102444800",
      summary: "Asks about pricing", suggestion: "reply", draft: "  Thanks! See our site.  ",
      replyText: null, repliedBy: null, createdAt: "2026-11-30T00:00:00Z",
    }],
    ...over,
  };
}

const termsApi = async () => ({
  owner: OWNER, amountUsd: "100", replyWindow: "300", active: true,
  termsChainId: 177, termsContract: CFG.termsContract!, paymentChainId: 133, paymentContract: CFG.paymentContract!,
  token: CFG.token!, decimals: 6, hspMode: "live" as const,
});

describe("InboxPage", () => {
  test("the inbox says the server is not ready", async () => {
    renderWith(<InboxPage />, { api: {}, cfg: { ...CFG, ready: false, notReadyReason: "no_durable_database" } });
    expect((await screen.findByText(/not ready/i)).textContent).toContain("no_durable_database");
  });

  test("without a session it offers sign-in, which signs a SIWE message and reloads", async () => {
    const { w, log } = wallet();
    let signedIn = false;
    const calls: string[] = [];
    renderWith(<InboxPage />, {
      wallet: w,
      api: {
        inbox: async () => { if (!signedIn) throw new ApiError(401, "not_signed_in", "Sign in first."); return inbox(); },
        authNonce: async () => { calls.push("nonce"); return { nonce: "abc12345" }; },
        authVerify: async () => { calls.push("verify"); signedIn = true; return { address: OWNER }; },
        terms: termsApi,
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /sign in/i }));
    expect(await screen.findByText("Asks about pricing")).toBeTruthy();
    expect(calls).toEqual(["nonce", "verify"]);
    expect(log).toContain("signMessage");
  });

  test("a hostile message renders as text", async () => {
    renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
    const msg = await screen.findByTestId(`message-${KID}`);
    expect(msg.textContent).toBe("<script>alert(1)</script>‮gnp.exe");
    expect(document.querySelector("script")).toBeNull();
  });

  test("the reply is sent untrimmed, after switching to the payment chain", async () => {
    const { w, log } = wallet({ chainId: 177 });
    const sent: unknown[] = [];
    renderWith(<InboxPage />, {
      wallet: w,
      api: {
        inbox: async () => inbox(), terms: termsApi,
        reply: async (id: string, b: unknown) => { sent.push(id, b); return { txHash: "0xtx" as Hex }; },
      },
    });
    const box = await screen.findByLabelText(/reply text/i);
    expect((box as HTMLTextAreaElement).value).toBe("  Thanks! See our site.  ");
    fireEvent.click(screen.getByRole("button", { name: /reply and refund/i }));
    await waitFor(() => expect(sent.length).toBe(2));
    expect(log).toEqual(["switch:133", "sign"]);
    expect(sent).toEqual([KID, { text: "  Thanks! See our site.  ", signature: "0xsig" }]);
  });

  test("a failed switch shows an error and calls no API", async () => {
    const { w } = wallet({ chainId: 177, rejectSwitch: true });
    let junked = false;
    renderWith(<InboxPage />, {
      wallet: w,
      api: { inbox: async () => inbox(), terms: termsApi, junk: async () => { junked = true; return { txHash: "0x" as Hex }; } },
    });
    fireEvent.click(await screen.findByRole("button", { name: /junk/i }));
    expect(await screen.findByText(/user rejected/i)).toBeTruthy();
    expect(junked).toBe(false);
  });

  test("turning the delegate on signs and posts on: true", async () => {
    const bodies: unknown[] = [];
    renderWith(<InboxPage />, {
      wallet: wallet().w,
      api: { inbox: async () => inbox(), terms: termsApi, setDelegate: async (b: unknown) => { bodies.push(b); return { txHash: "0xtx" as Hex }; } },
    });
    fireEvent.click(await screen.findByRole("button", { name: /turn on/i }));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect((bodies[0] as { on: boolean }).on).toBe(true);
  });

  test("the terms form refuses a bad amount without signing", async () => {
    const { w, log } = wallet({ chainId: 177 });
    renderWith(<InboxPage />, { wallet: w, api: { inbox: async () => inbox(), terms: termsApi } });
    const amount = await screen.findByLabelText(/deposit in us dollars/i);
    fireEvent.change(amount, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: /publish terms/i }));
    expect(await screen.findByText(/enter an amount/i)).toBeTruthy();
    expect(log).toEqual([]);
  });

  test("the note is capped at 500 characters", async () => {
    renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
    const note = await screen.findByLabelText(/note for your agent/i);
    expect(note.getAttribute("maxlength")).toBe("500");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd web && bun test test/inbox.test.tsx`
Expected: FAIL. The stub `InboxPage` has no sign-in button, so the first `findByRole` or `findByText` times out.

- [ ] **Step 3: Write the inbox parts**

`web/src/pages/inbox/errors.ts`:
```ts
import { ApiError } from "../../api/client";
import { FlowError } from "../../sign/flow";

/** A short message for the owner. Server and flow errors keep their own text; anything else keeps its message. */
export function messageOf(e: unknown): string {
  if (e instanceof ApiError || e instanceof FlowError) return e.message;
  if (e instanceof Error && e.message) return e.message;
  return "Something went wrong. Try again.";
}
```

`web/src/pages/inbox/TermsForm.tsx`:
```tsx
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { useApp } from "../../app/context";
import { signSetTerms, type Wallet } from "../../sign/flow";
import { formatUsd, formatWindow, parseUsd } from "../../ui/format";
import { messageOf } from "./errors";

const WINDOWS = [300n, 3600n, 86400n, 259200n, 604800n];

export function TermsForm({ owner, wallet }: { owner: Address; wallet: Wallet }) {
  const { api, cfg } = useApp();
  const current = useQuery({ queryKey: ["terms", owner], queryFn: () => api.terms(owner), retry: false });
  const [amount, setAmount] = useState("1.00");
  const [window, setWindow] = useState("259200");
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    let amountUsd: bigint;
    try {
      amountUsd = parseUsd(amount);
    } catch (err) {
      setStatus(messageOf(err));
      return;
    }
    setBusy(true);
    try {
      const body = await signSetTerms(wallet, cfg, { amountUsd, replyWindow: BigInt(window), active });
      const r = await api.setTerms(body);
      setStatus(`Terms sent. Transaction ${r.txHash}.`);
      await current.refetch();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Terms</h2>
      {current.data ? (
        <p className="text-sm">
          Now: {formatUsd(BigInt(current.data.amountUsd))}, {formatWindow(BigInt(current.data.replyWindow))},{" "}
          {current.data.active ? "open" : "closed"}.
        </p>
      ) : null}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col">
          Deposit in US dollars
          <input className="rounded border px-2 py-1" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="flex flex-col">
          Reply window
          <select className="rounded border px-2 py-1" value={window} onChange={(e) => setWindow(e.target.value)}>
            {WINDOWS.map((w) => <option key={w.toString()} value={w.toString()}>{formatWindow(w)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Open for knocks
        </label>
        <button type="submit" disabled={busy} className="rounded border px-3 py-1 disabled:opacity-50">Publish terms</button>
      </form>
      <p className="text-xs text-slate-600">Your wallet switches to the terms chain to sign.</p>
      {status ? <p className="text-sm">{status}</p> : null}
    </section>
  );
}
```

`web/src/pages/inbox/DelegateSwitch.tsx`:
```tsx
import { useState } from "react";
import type { Address } from "viem";
import { useApp } from "../../app/context";
import { signSetDelegate, type Wallet } from "../../sign/flow";
import { messageOf } from "./errors";

export function DelegateSwitch(
  { wallet, delegateAddress, on, onDone }: { wallet: Wallet; delegateAddress: Address; on: boolean; onDone: () => void },
) {
  const { api, cfg } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setStatus(null);
    setBusy(true);
    try {
      const body = await signSetDelegate(wallet, cfg, { on: !on, delegateAddress });
      const r = await api.setDelegate(body);
      setStatus(`Sent. Transaction ${r.txHash}.`);
      onDone();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Receiving agent</h2>
      <p className="text-sm">
        When this is on, your agent may answer routine knocks and refund them itself. It can never keep a deposit.
        Agent address: <span className="break-all font-mono">{delegateAddress}</span>
      </p>
      <p className="text-sm">Now: {on ? "on" : "off"}.</p>
      <button type="button" disabled={busy} onClick={toggle} className="rounded border px-3 py-1 text-sm disabled:opacity-50">
        {on ? "Turn off" : "Turn on"}
      </button>
      {status ? <p className="text-sm">{status}</p> : null}
    </section>
  );
}
```

`web/src/pages/inbox/NoteForm.tsx`:
```tsx
import { useState, type FormEvent } from "react";
import { useApp } from "../../app/context";
import { messageOf } from "./errors";

export function NoteForm({ initial }: { initial: string }) {
  const { api } = useApp();
  const [note, setNote] = useState(initial);
  const [status, setStatus] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.setNote(note);
      setStatus("Saved.");
    } catch (err) {
      setStatus(messageOf(err));
    }
  }

  return (
    <form onSubmit={save} className="space-y-2">
      <label className="flex flex-col text-sm font-semibold">
        Note for your agent (may appear in replies; no secrets)
        <textarea className="rounded border p-2 font-normal" maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="submit" className="rounded border px-3 py-1 text-sm">Save note</button>
      {status ? <p className="text-sm">{status}</p> : null}
    </form>
  );
}
```

`web/src/pages/inbox/KnockCard.tsx`:
```tsx
import { useState } from "react";
import { useApp } from "../../app/context";
import type { InboxKnock } from "../../api/types";
import { signJunk, signReply, type Wallet } from "../../sign/flow";
import { formatToken, formatUnix } from "../../ui/format";
import { messageOf } from "./errors";

export function KnockCard({ k, wallet, onDone }: { k: InboxKnock; wallet: Wallet; onDone: () => void }) {
  const { api, cfg } = useApp();
  const [text, setText] = useState(k.draft ?? "");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<{ txHash: string }>) {
    setStatus(null);
    setBusy(true);
    try {
      const r = await action();
      setStatus(`Sent. Transaction ${r.txHash}.`);
      onDone();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const reply = () => run(async () => api.reply(k.knockId, await signReply(wallet, cfg, { knockId: k.knockId, text })));
  const junk = () => run(async () => api.junk(k.knockId, await signJunk(wallet, cfg, { knockId: k.knockId })));

  return (
    <li className="space-y-2 rounded border p-3">
      <div className="flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span>{k.state}</span>
        <span className="break-all">from {k.payer}</span>
        <span>{cfg.decimals !== null ? formatToken(k.amount, cfg.decimals) : k.amount} deposited</span>
        <span>reply by {formatUnix(k.replyBy)}</span>
      </div>
      {k.summary ? <p className="font-semibold">{k.summary}</p> : null}
      {k.suggestion ? <p className="text-xs">Agent suggests: {k.suggestion}</p> : null}
      <p data-testid={`message-${k.knockId}`} className="whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-sm">
        {k.message}
      </p>
      {k.replyText != null ? (
        <p className="whitespace-pre-wrap break-words text-sm">Reply ({k.repliedBy ?? "unknown"}): {k.replyText}</p>
      ) : null}
      {k.state === "held" ? (
        <div className="space-y-2">
          <label className="flex flex-col text-sm">
            Reply text
            <textarea className="rounded border p-2" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={busy || text.length === 0} onClick={reply} className="rounded border px-3 py-1 text-sm disabled:opacity-50">
              Reply and refund
            </button>
            <button type="button" disabled={busy} onClick={junk} className="rounded border border-red-300 px-3 py-1 text-sm text-red-800 disabled:opacity-50">
              Junk (keep the deposit)
            </button>
          </div>
        </div>
      ) : null}
      {status ? <p className="text-sm">{status}</p> : null}
    </li>
  );
}
```

`web/src/pages/InboxPage.tsx` (replaces the stub):
```tsx
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError } from "../api/client";
import { useApp } from "../app/context";
import { signIn } from "../sign/siwe";
import { NotReady } from "../ui/Banner";
import { DelegateSwitch } from "./inbox/DelegateSwitch";
import { messageOf } from "./inbox/errors";
import { KnockCard } from "./inbox/KnockCard";
import { NoteForm } from "./inbox/NoteForm";
import { TermsForm } from "./inbox/TermsForm";

export function InboxPage() {
  const { api, cfg, wallet } = useApp();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: () => api.inbox(), enabled: cfg.ready && wallet !== null });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["inbox"] });

  if (!cfg.ready) return <main className="p-6"><NotReady cfg={cfg} /></main>;
  if (!wallet) return <main className="p-6"><p>No chain is configured for wallets yet. Try again later.</p></main>;

  async function connectAndSignIn() {
    setStatus(null);
    try {
      if (!wallet!.address()) await wallet!.connect();
      setTick((t) => t + 1);
      await signIn(api, wallet!, { host: window.location.host, origin: window.location.origin });
      refresh();
    } catch (err) {
      setStatus(messageOf(err));
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } finally {
      qc.removeQueries({ queryKey: ["inbox"] });
      refresh();
    }
  }

  if (inbox.isPending) return <main className="p-6">Loading…</main>;
  if (inbox.isError) {
    const signedOut = inbox.error instanceof ApiError && inbox.error.status === 401;
    return (
      <main className="mx-auto max-w-2xl space-y-3 p-6">
        {signedOut ? (
          <>
            <p>Sign in with the wallet that owns this inbox.</p>
            <button type="button" onClick={connectAndSignIn} className="rounded border px-3 py-1">Sign in</button>
          </>
        ) : (
          <p>{messageOf(inbox.error)}</p>
        )}
        {status ? <p className="text-sm text-red-700">{status}</p> : null}
      </main>
    );
  }

  const data = inbox.data;
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <div className="flex items-center justify-between">
        <h1 className="break-all text-xl font-semibold">Your inbox {data.owner}</h1>
        <button type="button" onClick={signOut} className="text-sm underline">Sign out</button>
      </div>
      <TermsForm owner={data.owner} wallet={wallet} />
      <DelegateSwitch wallet={wallet} delegateAddress={data.delegateAddress} on={data.delegateOn} onDone={refresh} />
      <NoteForm initial={data.note} />
      <section className="space-y-2">
        <h2 className="font-semibold">Knocks</h2>
        {data.knocks.length === 0 ? <p className="text-sm">No knocks yet.</p> : (
          <ul className="space-y-3">
            {data.knocks.map((k) => <KnockCard key={k.knockId} k={k} wallet={wallet} onDone={refresh} />)}
          </ul>
        )}
      </section>
    </main>
  );
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd web && bun test test/inbox.test.tsx`
Expected: 8 pass, 0 fail.

- [ ] **Step 5: Check the plain-text rule, the whole web suite and the types**

Run: `grep -rn dangerouslySetInnerHTML web/src; echo "exit $?"`
Expected: `exit 1` (no match).

Run: `export PATH="$PATH:$HOME/.foundry/bin" && cd web && bun test && bunx tsc --noEmit -p . && bun run build`
Expected: 48 pass, 0 fail (8 client, 15 signing, 12 chains, format and banners, 5 public pages, 8 inbox). tsc prints nothing. Vite prints `✓ built in …`.

- [ ] **Step 6: Commit**

```bash
git add web/src/pages web/test/inbox.test.tsx
git commit -m "feat(web): owner inbox with sign-in, terms, delegate, note, reply and junk"
```

---

### Task 6: The server serves `web/dist`, and the Docker image builds it

**Files:**
- Create: `server/src/web.ts`
- Modify: `server/src/app.ts` (one dependency and one call, before every other route), `server/src/index.ts` (pass `WEB_DIST`)
- Modify: `Dockerfile`, `.dockerignore`
- Test: `server/test/web.test.ts`

**Interfaces:**
- Consumes: `createApp(deps)` from `server/src/app.ts`.
- Produces: `isPageRequest(method, path, accept) → boolean` and `mountWeb(app, distDir)` in `server/src/web.ts`. `createApp` accepts `webDist?: string | null`.

- [ ] **Step 1: Write the failing tests**

`server/test/web.test.ts`:
```ts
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd server && bun test test/web.test.ts`
Expected: FAIL with `Cannot find module '../src/web'`.

- [ ] **Step 3: Write `server/src/web.ts`**

```ts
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
```

- [ ] **Step 4: Wire it into `createApp` and `index.ts`**

In `server/src/app.ts`:
- Import: `import { mountWeb } from "./web";`.
- Add `webDist?: string | null` to the `deps` type of `createApp`.
- Immediately after the `app.onError(...)` block, and before `app.get("/api/ip", …)`, add:
  ```ts
  mountWeb(app, deps.webDist ?? null);
  ```

If Plan 3 has changed `createApp`'s `deps` type, add the one field to that type. The `mountWeb` call must stay before every route and middleware that Plan 3 adds, including `/auth`, `/owners`, `/inbox` and the readiness check.

In `server/src/index.ts`, pass the dist folder to `createApp`:
```ts
const webDist = process.env.WEB_DIST ?? new URL("../../web/dist", import.meta.url).pathname;
```
Then add `webDist` to the object passed to `createApp`. For example, `createApp({ runtime, startupReason, webDist })`, keeping whatever fields Plan 3 passes.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test test/web.test.ts && bun test`
Expected: `web.test.ts` gives 4 pass, 0 fail. The whole server suite passes, with no regressions.

- [ ] **Step 6: Build the web app inside the Docker image**

`Dockerfile`:
```dockerfile
FROM oven/bun:1.3.6 AS web
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
COPY web/package.json web/
RUN bun install --frozen-lockfile
COPY shared shared
COPY web web
RUN cd web && bun run build

FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
COPY web/package.json web/
RUN bun install --frozen-lockfile --production
COPY shared shared
COPY server server
COPY --from=web /app/web/dist web/dist
ENV PORT=3000
ENV WEB_DIST=/app/web/dist
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
```

`.dockerignore` (replace):
```
.git
.env
.env.*
**/node_modules
contracts
docs
.superpowers
web/dist
```

The web packages are all `devDependencies`, so the final stage's `--production` install does not add them.

- [ ] **Step 7: Build the image locally and check its memory**

Run: `docker build -t agent-knock-web-check . && docker run --rm -d --name akw -p 3998:3000 -m 512m -e HSP_MODE=live -e HSP_MERCHANT_NAME=onchaintom agent-knock-web-check`
Then run: `curl -s -H 'accept: text/html' localhost:3998/ | head -c 200; echo; curl -s localhost:3998/api/ip; echo; docker stats --no-stream --format '{{.MemUsage}}' akw; docker stop akw`
Expected: the first `curl` prints the start of `index.html` (`<!doctype html>`). `/api/ip` prints `{"ip":"…"}`. Memory use is far below 512 MiB (under 200 MiB). If Docker is not installed, skip this step and write a `Ruling:` line in the ledger. The Fly deploy in Task 7 is then the first image build.

- [ ] **Step 8: Commit**

```bash
git add server/src/web.ts server/src/app.ts server/src/index.ts server/test/web.test.ts Dockerfile .dockerignore
git commit -m "feat(server): serve web/dist on page paths that ask for HTML; build web in the image"
```

---

### Task 7: Manual check against Plan 3, then deploy

**Prerequisites:** Plan 3 (server) is merged into this branch, so `/auth/*`, `/owners/*`, `/inbox` and the reply and junk routes exist. A browser with an injected wallet such as MetaMask is installed. The whole suite is green (`bun run test` from the repo root).

**Files:**
- None. If Plan 3's response shapes differ from `web/src/api/types.ts`, change only `types.ts` and the code that reads the changed field. Run `cd web && bun test`, and commit with the message `fix(web): match Plan 3 response shapes`.

- [ ] **Step 1: Check the types against Plan 3's real responses**

Run the server locally in the mode Plan 3 documents for local runs (stand-in on anvil, with a database). Then run:
```bash
curl -s localhost:3000/api/config
```
Expected: the fields of `ApiConfig`. Compare them with `web/src/api/types.ts`. Do the same for `GET /inbox`, with the session cookie from a browser sign-in (copy it from the browser's developer tools). For each field that differs, fix `types.ts` and record a `Ruling:` line.

- [ ] **Step 2: Walk the pages in a browser**

Build with `cd web && bun run build`, and restart the server. Then, at `http://localhost:3000`, do these steps:
1. Open `/`. The pitch line shows, and the `knock.md` and **Open your inbox** links work.
2. Open `/inbox`. Click **Sign in**. The wallet asks to connect, then to sign a message that names `localhost:3000`. The inbox loads.
3. Under **Terms**, enter `1.00`, choose **5 minutes**, and click **Publish terms**. The wallet asks to switch to the terms chain, then shows a `SetTerms` request. A transaction hash appears, and `/i/<your address>` shows `$1.00` and `5 minutes`.
4. Click **Turn on**. The wallet asks to switch to the payment chain, then shows a `SetDelegate` request whose `delegate` is the agent address on the page. **Now: on** appears after the page refreshes.
5. Send a knock to this inbox with the sample sender agent (Plan 2, `agents/sender`). When it shows on `/inbox`, edit the reply text, and click **Reply and refund**. The wallet shows a `Reply` request. Open `/k/<id>#t=<knock token>`, and the reply text appears exactly as typed.
6. Send a second knock, and click **Junk (keep the deposit)**. The wallet shows a `Junk` request, and the knock becomes `junked`.
7. In the wallet, reject a network switch once. The page shows the wallet's error, and nothing is sent.

Expected: every step behaves as written. Write the result of each step in the ledger.

- [ ] **Step 3: Deploy**

Do this only if the whole suite is green, and only if `curl -s https://agent-knock.fly.dev/api/ip` returns `{"ip":"209.71.120.156"}` before the deploy.

Run: `fly deploy --ha=false`
Then run: `curl -s https://agent-knock.fly.dev/api/ip; echo; curl -s -H 'accept: text/html' https://agent-knock.fly.dev/ | head -c 120; echo; fly status | tail -2`
Expected:
- `{"ip":"209.71.120.156"}`.
- The start of `index.html`.
- The machine is `started`.

If `/api/ip` differs, or the machine is `stopped`, run `fly logs -a agent-knock --no-tail | tail -40`, report it, and do nothing else on Fly.

---

## Self-review notes (writer)

- **Spec coverage:**
  - §4.3: routes (Tasks 4 and 5); the network switch before each signature (Task 2 `onChain`, tested); plain text (Tasks 4 and 5, plus the grep); the stand-in banner (Task 3); the wagmi chain list from `/api/config` (Task 3).
  - §2.5: the domain and types reused from `shared/`, proven against the contract (Task 2).
  - §4.1: SIWE (Task 2); same-origin serving (Task 6); JSON bodies for the CSRF rule (Task 1).
  - §4.2: every owner endpoint has a client method (Task 1); the note is limited to 500 characters (Task 5).
  - Records are per inbox (Task 4).
  - SPEC "one-page site with the pitch line, video and link to knock.md" (Task 4).
- **Type consistency:** The names that one task produces and a later task consumes match: `createApi`/`Api`/`ApiError`, `Wallet`, `signSetTerms`/`signSetDelegate`/`signReply`/`signJunk`, `signIn`, `chainsFromConfig`, `makeReader`/`RecordReader`, `useApp`/`AppDeps`, `renderWith`/`CFG`.
- **Test counts:** Task 1: 8. Task 2: 15. Task 3: 12 (6 chains and record, 4 format, 2 banner). Task 4: 5. Task 5: 8. That is 48 in the web suite. Server: plus 4.

---

## Amendments from the plan review (binding; apply in the named task and step)

Fable reviewed this plan on 2026-11-30. These two fixes are conditions of its agreement.

- **B3. `delegateAddress` can be null** (Task 1 Step 2 and Task 5 Step 3). Plan 3 returns `null` when `DELEGATE_MASTER_SECRET` is unset. Type the field as `Address | null` in `InboxResponse`. When it is null, disable `DelegateSwitch` and show the line "Delegate not configured on this server". Add a test.
- **B4. SIWE does not use the wallet's current chain** (Task 2 Step 6, `signIn`). Replace `wallet.chainId() ?? 1` with `cfg.termsChainId ?? cfg.paymentChainId`, with the config passed in. Otherwise sign-in fails with `siwe_chain` whenever the wallet is on another network. Update the test at plan line 729 to match.
