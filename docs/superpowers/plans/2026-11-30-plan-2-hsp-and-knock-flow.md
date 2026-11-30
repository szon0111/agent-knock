# Plan 2: HSP module, stand-in and the sender knock flow — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build steps 3 and 4 of `CLAUDE.md` against a labelled HSP stand-in: one inbox works end to end, from a sample sender agent through the server and the stand-in to a deposit opened on a local chain, with the knock's state visible to the sender.

**Architecture:** A `shared/` workspace holds the ABI, the knock-ID and deposit-address math, and the EIP-712 types, so the server and the sender compute the same values. The server keeps HSP behind one `HspClient` interface over the MCP client; a stand-in MCP server with the same eight tool names runs in tests (and in `HSP_MODE=standin`), and the only file that knows HSP field names is `server/src/hsp/fields.ts`. Knocks live in Postgres (PGlite until Neon exists), move through guarded state transitions, and a poller and a sweeper drive them on-chain through one serial relayer queue per chain.

**Tech Stack:** Bun 1.3.6, Hono 4.13.23, viem 2.58.8, drizzle-orm 0.45.4, @electric-sql/pglite 0.6.1, @modelcontextprotocol/sdk 1.32.2, zod 4.6.7, Foundry (anvil) 1.10.1.

**Spec:** `docs/superpowers/specs/2026-11-30-agent-knock-gaps-design.md` (sections 1, 3, 5.1, 5.3, 6, 7) and `docs/SPEC.md` ("Server", "HSP integration", "Tests and acceptance"). Read both before starting.

**Out of scope (later plans):** live HSP (step 5), Neon (`DATABASE_URL`), owner sign-in, owner endpoints and the inbox page, the receiving agent, the MCP server for senders, `knock.md`.

**Before Task 1:** Plan 1 is complete through Task 6 on branch `plan-1-fly-and-contracts`, and `cd contracts && forge build` succeeds. Work on branch `plan-2-hsp-and-knock-flow`. Foundry is at `~/.foundry/bin` (`export PATH="$PATH:$HOME/.foundry/bin"`).

## Global Constraints

- `knockId = keccak256(abi.encode(address owner, address payer, address token, uint256 amount, uint64 replyWindow, bytes32 messageHash, bytes32 nonce))`; `amount = amountUsd × 10^(decimals − 2)`; refuse `decimals < 2`.
- `messageHash = keccak256(UTF-8 bytes of the message exactly as sent)`. No trim, no normalisation. The message limit is 2,000 characters, counted in Unicode code points.
- Required env: `HSP_MODE=standin|live` (no default) and `HSP_MERCHANT_NAME` (no default in code; tests use `test-team`). The real value is `onchaintom`.
- `HSP_MERCHANT_NAME` is sent as both `merchant_name` and `expected_merchant_name`.
- Every HSP field name lives in `server/src/hsp/fields.ts` and is marked "from SPEC.md; confirm on first live connection".
- Every HSP call and response is written to `hsp_events`.
- The server never exits because HSP or chain config is missing: `GET /api/ip` keeps working, and the knock endpoints answer `503`.
- Cart expiry is the created time plus 30 minutes. Quotes last 5 minutes.
- `create_order` is called at most once per knock ID. A lost or unclear `create_order` makes the knock `failed`.
- Every sender step is a guarded state transition (`UPDATE … WHERE state IN (…) RETURNING`) made before the HSP call.
- `requote` only from `quoted` or `finalized`, and never after `cart_expiry`. An old signature is never reused.
- Rate limits: `RATE_IP_PER_HOUR` (default 10) and `RATE_INBOX_PER_HOUR` (default 50), counted from `knocks.created_at`; the IP comes from `Fly-Client-IP`.
- Knock token: 32 random bytes, base64url, sent as `Authorization: Bearer <token>`; only its SHA-256 is stored.
- Poller every 15 seconds; sweeper every 30 seconds; the sweeper decides "past `replyBy`" from the latest block timestamp, not the server clock.
- One serial transaction queue per chain for the relayer wallet.
- No secrets in the repo. Tests use anvil's well-known development keys only.

## Review Focus

1. **Unicode messages.** A message of 2,000 emoji is accepted, 2,001 code points are refused, and the hash the server stores equals `keccak256` of the exact UTF-8 bytes (leading and trailing spaces kept). Tests in Tasks 1 and 7.
2. **Owner addresses in URLs.** A lowercase owner address is accepted and normalised to its checksum form; a malformed one gets `400`, not a crash or a `500`. Test in Task 7.
3. **Knock token misuse.** A missing or wrong token gets `401` on finalize, submit and requote; `GET /knocks/:id` without a token shows state only and never `statusReason`, the quote or the reply. Tests in Tasks 7 and 8.
4. **HSP down or slow.** An unreachable HSP at startup leaves the server up with `503` on knock routes; a failed `create_order` marks the knock `failed` and is never retried with a second order. Tests in Tasks 6 and 7.
5. **Overlapping job ticks.** Two poller ticks that run at the same time (slow RPC) open a knock once, never twice. Test in Task 9.

---

### Task 1: The `shared/` package — ABI, knock math, EIP-712 types and anvil test helpers

**Files:**
- Modify: `package.json` (root workspaces)
- Modify: `scripts/copy-abi.sh`
- Create: `shared/package.json`, `shared/tsconfig.json`
- Create: `shared/src/abi.ts` (generated), `shared/abi/KnockBond.json` (generated)
- Create: `shared/src/knock.ts`, `shared/src/eip712.ts`, `shared/src/typedData.ts`, `shared/src/index.ts`
- Create: `shared/src/testing/anvil.ts`, `shared/src/testing/fixture.ts`, `shared/src/testing/index.ts`
- Test: `shared/test/knock.test.ts`

**Interfaces:**
- Produces (from `@agent-knock/shared`): `knockBondAbi` (const ABI); `MAX_MESSAGE_CHARS = 2000`; `messageLength(message: string): number`; `messageHash(message: string): Hex`; `faceAmount(amountUsdCents: bigint, decimals: number): bigint`; `type KnockParams = { owner: Address; payer: Address; token: Address; amount: bigint; replyWindow: bigint; messageHash: Hex; nonce: Hex }`; `knockIdOf(p: KnockParams): Hex`; `depositAddress(bond: Address, vaultCodeHash: Hex, knockId: Hex): Address`; `randomBytes32(): Hex`; `knockBondDomain(chainId: number, verifyingContract: Address)`; `knockBondTypes`; `interface TypedDataJson { domain; types; primaryType; message }`; `hydrateTypedData(t: TypedDataJson)`; `interface PaymentTarget { from: Address; to: Address; value: bigint; token: Address }`; `paymentTarget(t: TypedDataJson): PaymentTarget`.
- Produces (from `@agent-knock/shared/testing`): `startAnvil(): Promise<Anvil>` with `Anvil = { rpcUrl: string; chainId: number; stop(): void }`; `ANVIL_KEYS` (`deployer`, `owner`, `payer`, `relayer`, `stranger`); `deployFixture(rpcUrl: string, opts?: { decimals?: number }): Promise<Fixture>` with `Fixture = { bond: Address; token: Address; vaultCodeHash: Hex; rpcUrl: string }`; `MINT_ABI`; `ownerSetTerms(rpcUrl, bond, ownerKey, amountUsd: bigint, replyWindow: bigint, active: boolean): Promise<void>`.

- [ ] **Step 1: Generate the ABI as a TypeScript constant**

Replace `scripts/copy-abi.sh` with:
```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p shared/abi shared/src
jq '.abi' contracts/out/KnockBond.sol/KnockBond.json > shared/abi/KnockBond.json
{
  echo "// Generated by scripts/copy-abi.sh from contracts/out. Do not edit."
  printf "export const knockBondAbi = "
  cat shared/abi/KnockBond.json
  echo " as const;"
} > shared/src/abi.ts
echo "wrote shared/abi/KnockBond.json and shared/src/abi.ts"
```

Run: `(cd contracts && forge build) && ./scripts/copy-abi.sh`
Expected: `wrote shared/abi/KnockBond.json and shared/src/abi.ts`; `grep -c '"name": "rescue"' shared/abi/KnockBond.json` prints `1`.

- [ ] **Step 2: Create the package**

Root `package.json`:
```json
{
  "name": "agent-knock",
  "private": true,
  "workspaces": ["server", "shared"]
}
```

`shared/package.json`:
```json
{
  "name": "@agent-knock/shared",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./testing": "./src/testing/index.ts"
  },
  "scripts": { "test": "bun test" }
}
```

`shared/tsconfig.json`: copy `server/tsconfig.json` unchanged.

Run: `cd shared && bun add viem@2.58.8 && bun add -d bun-types typescript`
Expected: `installed viem@2.58.8`.

- [ ] **Step 3: Write the failing tests**

`shared/test/knock.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, encodeAbiParameters, hashTypedData, http, keccak256, type Hex } from "viem";
import { foundry } from "viem/chains";
import {
  depositAddress, faceAmount, hydrateTypedData, knockBondAbi, knockBondDomain, knockBondTypes,
  knockIdOf, messageHash, messageLength, paymentTarget, type KnockParams, type TypedDataJson,
} from "../src";
import { deployFixture, startAnvil, type Anvil, type Fixture } from "../src/testing";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let pub: ReturnType<typeof createPublicClient>;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
});
afterAll(() => anvil?.stop());

const p: KnockParams = {
  owner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  payer: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  token: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  amount: 1_000_000n,
  replyWindow: 300n,
  messageHash: messageHash("hello"),
  nonce: `0x${"11".repeat(32)}`,
};

test("knockIdOf matches the contract", async () => {
  const onChain = await pub.readContract({
    address: fx.bond, abi: knockBondAbi, functionName: "knockIdOf",
    args: [p.owner, p.payer, p.token, p.amount, p.replyWindow, p.messageHash, p.nonce],
  });
  expect(knockIdOf(p)).toBe(onChain);
});

test("depositAddress matches the contract", async () => {
  const id = knockIdOf(p);
  const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "depositAddress", args: [id] });
  expect(depositAddress(fx.bond, fx.vaultCodeHash, id)).toBe(onChain);
});

test("messageHash is keccak256 of the exact UTF-8 bytes", () => {
  const m = "  héllo 👋  ";
  expect(messageHash(m)).toBe(keccak256(new TextEncoder().encode(m)));
  expect(messageHash(m)).not.toBe(messageHash(m.trim()));
});

test("messageLength counts code points", () => {
  expect(messageLength("👋".repeat(2000))).toBe(2000);
  expect(messageLength("a".repeat(2001))).toBe(2001);
});

test("faceAmount converts cents and refuses fewer than 2 decimals", () => {
  expect(faceAmount(100n, 6)).toBe(1_000_000n);
  expect(faceAmount(1n, 2)).toBe(1n);
  expect(() => faceAmount(100n, 1)).toThrow("decimals");
});

test("the Reply digest matches the contract's hashTypedData", async () => {
  const id = knockIdOf(p);
  const rh = messageHash("thanks");
  const typehash = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "REPLY_TYPEHASH" });
  const structHash = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [typehash, id, rh]));
  const onChain = await pub.readContract({ address: fx.bond, abi: knockBondAbi, functionName: "hashTypedData", args: [structHash] });
  const local = hashTypedData({
    domain: knockBondDomain(31337, fx.bond), types: knockBondTypes, primaryType: "Reply",
    message: { knockId: id, replyHash: rh },
  });
  expect(local).toBe(onChain);
});

test("hydrateTypedData turns JSON numbers into bigints; paymentTarget reads the transfer", () => {
  const json: TypedDataJson = {
    domain: { name: "USD Coin", version: "2", chainId: "31337", verifyingContract: p.token },
    types: {
      EIP712Domain: [{ name: "name", type: "string" }],
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from: p.payer, to: p.owner, value: "1000000", validAfter: "0", validBefore: "99", nonce: p.nonce },
  };
  const t = hydrateTypedData(json);
  expect(t.domain.chainId).toBe(31337);
  expect(t.message.value).toBe(1_000_000n);
  expect("EIP712Domain" in t.types).toBe(false);
  expect(paymentTarget(json)).toEqual({ from: p.payer, to: p.owner, value: 1_000_000n, token: p.token });
  expect(() => paymentTarget({ ...json, primaryType: "PermitTransferFrom" })).toThrow("unsupported");
});
```

- [ ] **Step 4: Run them to verify they fail**

Run: `cd shared && bun test`
Expected: FAIL with `Cannot find module '../src'` (or `../src/testing`).

- [ ] **Step 5: Write the implementation**

`shared/src/knock.ts`:
```ts
import { encodeAbiParameters, getAddress, getContractAddress, keccak256, toBytes, toHex, type Address, type Hex } from "viem";

export const MAX_MESSAGE_CHARS = 2000;

/** Length in Unicode code points, so one emoji counts as one character. */
export function messageLength(message: string): number {
  return Array.from(message).length;
}

/** keccak256 of the exact UTF-8 bytes. No trim, no normalisation. */
export function messageHash(message: string): Hex {
  return keccak256(toBytes(message));
}

export function faceAmount(amountUsdCents: bigint, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 2) throw new Error(`token decimals must be >= 2, got ${decimals}`);
  return amountUsdCents * 10n ** BigInt(decimals - 2);
}

export interface KnockParams {
  owner: Address;
  payer: Address;
  token: Address;
  amount: bigint;
  replyWindow: bigint;
  messageHash: Hex;
  nonce: Hex;
}

export function knockIdOf(p: KnockParams): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" },
        { type: "uint64" }, { type: "bytes32" }, { type: "bytes32" },
      ],
      [getAddress(p.owner), getAddress(p.payer), getAddress(p.token), p.amount, p.replyWindow, p.messageHash, p.nonce],
    ),
  );
}

export function depositAddress(bond: Address, vaultCodeHash: Hex, knockId: Hex): Address {
  return getContractAddress({ opcode: "CREATE2", from: bond, salt: knockId, bytecodeHash: vaultCodeHash });
}

export function randomBytes32(): Hex {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}
```

`shared/src/eip712.ts`:
```ts
import type { Address } from "viem";

export function knockBondDomain(chainId: number, verifyingContract: Address) {
  return { name: "KnockBond", version: "1", chainId, verifyingContract } as const;
}

export const knockBondTypes = {
  SetTerms: [
    { name: "owner", type: "address" },
    { name: "amountUsd", type: "uint64" },
    { name: "replyWindow", type: "uint64" },
    { name: "active", type: "bool" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
  SetDelegate: [
    { name: "owner", type: "address" },
    { name: "delegate", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
  Reply: [
    { name: "knockId", type: "bytes32" },
    { name: "replyHash", type: "bytes32" },
  ],
  Junk: [{ name: "knockId", type: "bytes32" }],
} as const;
```

`shared/src/typedData.ts`:
```ts
import { getAddress, type Address } from "viem";

/** EIP-712 data as it travels in JSON: numbers may be strings. */
export interface TypedDataJson {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

type Types = Record<string, { name: string; type: string }[]>;
const INTEGER = /^u?int\d*$/;

function hydrateValue(type: string, value: unknown, types: Types): unknown {
  if (type.endsWith("[]")) return (value as unknown[]).map((v) => hydrateValue(type.slice(0, -2), v, types));
  if (INTEGER.test(type)) return BigInt(value as string | number | bigint);
  if (types[type]) return hydrateStruct(type, value as Record<string, unknown>, types);
  return value;
}

function hydrateStruct(name: string, obj: Record<string, unknown>, types: Types): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of types[name] ?? []) out[f.name] = hydrateValue(f.type, obj[f.name], types);
  return out;
}

/** Converts JSON typed data into the shape viem signs and verifies. */
export function hydrateTypedData(t: TypedDataJson) {
  const types = Object.fromEntries(Object.entries(t.types).filter(([k]) => k !== "EIP712Domain")) as Types;
  const domain: Record<string, unknown> = { ...t.domain };
  if (domain.chainId !== undefined) domain.chainId = Number(domain.chainId);
  return { domain, types, primaryType: t.primaryType, message: hydrateStruct(t.primaryType, t.message, types) };
}

export interface PaymentTarget {
  from: Address;
  to: Address;
  value: bigint;
  token: Address;
}

/**
 * Who pays whom, read from the payment's typed data. Only EIP-3009
 * TransferWithAuthorization is known today; permit2 is added when HSP's live
 * schema is read (build step 5). Anything else is refused, so a sender stops.
 */
export function paymentTarget(t: TypedDataJson): PaymentTarget {
  if (t.primaryType !== "TransferWithAuthorization") throw new Error(`unsupported payment typed data: ${t.primaryType}`);
  const m = t.message;
  return {
    from: getAddress(String(m.from)),
    to: getAddress(String(m.to)),
    value: BigInt(String(m.value)),
    token: getAddress(String(t.domain.verifyingContract)),
  };
}
```

`shared/src/index.ts`:
```ts
export * from "./abi";
export * from "./knock";
export * from "./eip712";
export * from "./typedData";
```

`shared/src/testing/anvil.ts`:
```ts
export interface Anvil {
  rpcUrl: string;
  chainId: number;
  stop(): void;
}

/** Starts a fresh anvil on a random port and waits until it answers. */
export async function startAnvil(): Promise<Anvil> {
  const bin = process.env.ANVIL_BIN ?? `${process.env.HOME}/.foundry/bin/anvil`;
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc = Bun.spawn([bin, "--port", String(port), "--chain-id", "31337", "--silent"], { stdout: "ignore", stderr: "ignore" });
  const rpcUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (r.ok) return { rpcUrl, chainId: 31337, stop: () => proc.kill() };
    } catch {
      // not up yet
    }
    await Bun.sleep(25);
  }
  proc.kill();
  throw new Error(`anvil did not start on ${rpcUrl}`);
}
```

`shared/src/testing/fixture.ts`:
```ts
import { createPublicClient, createWalletClient, http, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { knockBondAbi } from "../abi";

/** anvil's well-known development keys. Never use them on a real network. */
export const ANVIL_KEYS = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  owner: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  payer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  relayer: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  stranger: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
} as const satisfies Record<string, Hex>;

export const MINT_ABI = [
  {
    type: "function", name: "mint", stateMutability: "nonpayable",
    inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [],
  },
] as const;

export interface Fixture {
  bond: Address;
  token: Address;
  vaultCodeHash: Hex;
  rpcUrl: string;
}

const OUT = new URL("../../../contracts/out/", import.meta.url).pathname;

async function artifact(file: string, name: string): Promise<{ abi: Abi; bytecode: Hex }> {
  const j = await Bun.file(`${OUT}${file}/${name}.json`).json();
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
}

function clients(rpcUrl: string, key: Hex) {
  const account = privateKeyToAccount(key);
  return {
    account,
    wallet: createWalletClient({ account, chain: foundry, transport: http(rpcUrl) }),
    pub: createPublicClient({ chain: foundry, transport: http(rpcUrl) }),
  };
}

/** Deploys KnockBond and a mintable MockERC20 (6 decimals unless told otherwise). Needs `forge build` output. */
export async function deployFixture(rpcUrl: string, opts: { decimals?: number } = {}): Promise<Fixture> {
  const { wallet, pub } = clients(rpcUrl, ANVIL_KEYS.deployer);
  const kb = await artifact("KnockBond.sol", "KnockBond");
  const tk = await artifact("Tokens.sol", "MockERC20");
  const h1 = await wallet.deployContract({ abi: kb.abi, bytecode: kb.bytecode, args: [] });
  const bond = (await pub.waitForTransactionReceipt({ hash: h1 })).contractAddress!;
  const h2 = await wallet.deployContract({ abi: tk.abi, bytecode: tk.bytecode, args: ["USD Coin", "USDC", opts.decimals ?? 6] });
  const token = (await pub.waitForTransactionReceipt({ hash: h2 })).contractAddress!;
  const vaultCodeHash = await pub.readContract({ address: bond, abi: knockBondAbi, functionName: "vaultCodeHash" });
  return { bond, token, vaultCodeHash, rpcUrl };
}

/** The owner publishes terms directly (tests only; production relays setTermsBySig). */
export async function ownerSetTerms(
  rpcUrl: string, bond: Address, ownerKey: Hex, amountUsd: bigint, replyWindow: bigint, active: boolean,
): Promise<void> {
  const { wallet, pub } = clients(rpcUrl, ownerKey);
  const hash = await wallet.writeContract({ address: bond, abi: knockBondAbi, functionName: "setTerms", args: [amountUsd, replyWindow, active] });
  await pub.waitForTransactionReceipt({ hash });
}
```

`shared/src/testing/index.ts`:
```ts
export * from "./anvil";
export * from "./fixture";
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd shared && bun test`
Expected: 7 pass, 0 fail.

- [ ] **Step 7: Commit**

```bash
git add package.json bun.lock scripts/copy-abi.sh shared
git commit -m "feat(shared): ABI, knock ID and deposit address, EIP-712 types, anvil helpers"
```

---

### Task 2: Server configuration and the database

**Files:**
- Modify: `server/package.json` (dependencies)
- Create: `server/src/config.ts`
- Create: `server/src/db/schema.ts`, `server/src/db/sql.ts`, `server/src/db/index.ts`, `server/src/db/transition.ts`
- Test: `server/test/config.test.ts`, `server/test/db.test.ts`

**Interfaces:**
- Produces: `type HspMode = "standin" | "live"`; `LIVE_HSP_URL`; `class ConfigError extends Error`; `interface Config { hspMode; merchantName: string; hspUrl: string | null; terms: { chainId: number; rpcUrl: string; contract: Address } | null; payment: { rpcUrl: string; contract: Address } | null; relayerKey: Hex | null; standin: { token: Address; minterKey: Hex } | null; rateIpPerHour: number; rateInboxPerHour: number; pollMs: number; sweepMs: number; cartTtlMs: number; pgliteDir: string | null }`; `loadConfig(env: Record<string, string | undefined>): Config`.
- Produces: tables `inboxes`, `knocks`, `hspEvents`; `type Knock = typeof knocks.$inferSelect`; `type KnockState`; `KNOCK_STATES`; `DELIVERED_STATES`; `type Db`; `createDb(opts?: { dataDir?: string }): Promise<Db>`; `transition(db: Db, id: string, from: KnockState[], to: KnockState, patch?: Partial<typeof knocks.$inferInsert>): Promise<Knock | null>`.

- [ ] **Step 1: Add dependencies**

Add to `server/package.json`:
```json
  "dependencies": {
    "@agent-knock/shared": "workspace:*"
  }
```
(keep the existing `hono` entry inside the same `dependencies` object).

Run: `cd server && bun install && bun add viem@2.58.8 drizzle-orm@0.45.4 @electric-sql/pglite@0.6.1 zod@4.6.7 @modelcontextprotocol/sdk@1.32.2`
Expected: all five installed; `bun pm ls | grep -c "@agent-knock/shared"` prints at least `1`.

- [ ] **Step 2: Write the failing tests**

`server/test/config.test.ts`:
```ts
import { describe, expect, test } from "bun:test";
import { ConfigError, LIVE_HSP_URL, loadConfig } from "../src/config";

const base = { HSP_MODE: "standin", HSP_MERCHANT_NAME: "test-team" };

describe("loadConfig", () => {
  test("requires HSP_MODE and HSP_MERCHANT_NAME, with no defaults", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ HSP_MERCHANT_NAME: "x" })).toThrow("HSP_MODE");
    expect(() => loadConfig({ HSP_MODE: "live" })).toThrow("HSP_MERCHANT_NAME");
    expect(() => loadConfig({ HSP_MODE: "LIVE", HSP_MERCHANT_NAME: "x" })).toThrow("HSP_MODE");
  });

  test("live mode defaults the HSP URL; standin has none until the server mounts it", () => {
    expect(loadConfig({ HSP_MODE: "live", HSP_MERCHANT_NAME: "x" }).hspUrl).toBe(LIVE_HSP_URL);
    expect(loadConfig(base).hspUrl).toBeNull();
  });

  test("rate limits and intervals have defaults and can be overridden", () => {
    const c = loadConfig(base);
    expect([c.rateIpPerHour, c.rateInboxPerHour, c.pollMs, c.sweepMs, c.cartTtlMs]).toEqual([10, 50, 15_000, 30_000, 1_800_000]);
    expect(loadConfig({ ...base, RATE_IP_PER_HOUR: "2" }).rateIpPerHour).toBe(2);
  });

  test("chain settings are optional, checksummed, and validated", () => {
    expect(loadConfig(base).terms).toBeNull();
    const c = loadConfig({
      ...base, TERMS_CHAIN_ID: "133", TERMS_RPC_URL: "https://testnet.hsk.xyz",
      TERMS_CONTRACT: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
      PAYMENT_RPC_URL: "http://x", PAYMENT_CONTRACT: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
    });
    expect(c.terms).toEqual({ chainId: 133, rpcUrl: "https://testnet.hsk.xyz", contract: "0x5FbDB2315678afecb367f032d93F642f64180aa3" });
    expect(c.payment?.contract).toBe("0x5FbDB2315678afecb367f032d93F642f64180aa3");
    expect(() => loadConfig({ ...base, PAYMENT_RPC_URL: "http://x", PAYMENT_CONTRACT: "nope" })).toThrow("PAYMENT_CONTRACT");
  });
});
```

`server/test/db.test.ts`:
```ts
import { expect, test } from "bun:test";
import { createDb } from "../src/db";
import { knocks } from "../src/db/schema";
import { transition } from "../src/db/transition";

test("a guarded transition happens once", async () => {
  const db = await createDb();
  await db.insert(knocks).values({
    id: "0x01", owner: "0xo", payer: "0xp", token: "0xt", message: "hi", messageHash: "0xh", amount: "1",
    replyWindow: "300", nonce: "0xn", depositAddress: "0xd", state: "quoted", ip: "1.2.3.4",
    knockTokenHash: "abc", cartExpiry: new Date(Date.now() + 60_000),
  });
  const first = await transition(db, "0x01", ["quoted"], "finalized", { paymentMandateJson: "{}" });
  const second = await transition(db, "0x01", ["quoted"], "finalized");
  expect(first?.state).toBe("finalized");
  expect(first?.paymentMandateJson).toBe("{}");
  expect(second).toBeNull();
  expect(first?.replyCandidates).toEqual([]);
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd server && bun test test/config.test.ts test/db.test.ts`
Expected: FAIL with `Cannot find module '../src/config'`.

- [ ] **Step 4: Write the implementation**

`server/src/config.ts`:
```ts
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";

export type HspMode = "standin" | "live";
export const LIVE_HSP_URL = "https://mcp-qa.hashkeymerchant.com/";

export class ConfigError extends Error {}

export interface Config {
  hspMode: HspMode;
  merchantName: string;
  /** null in standin mode: the server mounts the stand-in on itself. */
  hspUrl: string | null;
  terms: { chainId: number; rpcUrl: string; contract: Address } | null;
  payment: { rpcUrl: string; contract: Address } | null;
  relayerKey: Hex | null;
  standin: { token: Address; minterKey: Hex } | null;
  rateIpPerHour: number;
  rateInboxPerHour: number;
  pollMs: number;
  sweepMs: number;
  cartTtlMs: number;
  pgliteDir: string | null;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const problems: string[] = [];
  const mode = env.HSP_MODE;
  if (mode !== "standin" && mode !== "live") problems.push("HSP_MODE must be 'standin' or 'live'");
  const merchantName = env.HSP_MERCHANT_NAME?.trim() ?? "";
  if (!merchantName) problems.push("HSP_MERCHANT_NAME is required");
  if (problems.length) throw new ConfigError(problems.join("; "));

  const address = (key: string): Address | null => {
    const v = env[key];
    if (!v) return null;
    if (!isAddress(v, { strict: false })) throw new ConfigError(`${key} is not an address`);
    return getAddress(v);
  };
  const key = (name: string): Hex | null => {
    const v = env[name];
    if (!v) return null;
    if (!isHex(v) || v.length !== 66) throw new ConfigError(`${name} is not a 32-byte hex key`);
    return v;
  };
  const num = (name: string, fallback: number): number => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} must be a non-negative number`);
    return n;
  };

  const termsContract = address("TERMS_CONTRACT");
  const paymentContract = address("PAYMENT_CONTRACT");
  const standinToken = address("STANDIN_TOKEN");
  const standinKey = key("STANDIN_MINTER_KEY");

  return {
    hspMode: mode as HspMode,
    merchantName,
    hspUrl: env.HSP_URL || (mode === "live" ? LIVE_HSP_URL : null),
    terms:
      env.TERMS_CHAIN_ID && env.TERMS_RPC_URL && termsContract
        ? { chainId: num("TERMS_CHAIN_ID", 0), rpcUrl: env.TERMS_RPC_URL, contract: termsContract }
        : null,
    payment: env.PAYMENT_RPC_URL && paymentContract ? { rpcUrl: env.PAYMENT_RPC_URL, contract: paymentContract } : null,
    relayerKey: key("RELAYER_PRIVATE_KEY"),
    standin: mode === "standin" && standinToken && standinKey ? { token: standinToken, minterKey: standinKey } : null,
    rateIpPerHour: num("RATE_IP_PER_HOUR", 10),
    rateInboxPerHour: num("RATE_INBOX_PER_HOUR", 50),
    pollMs: num("POLL_MS", 15_000),
    sweepMs: num("SWEEP_MS", 30_000),
    cartTtlMs: num("CART_TTL_MS", 30 * 60_000),
    pgliteDir: env.PGLITE_DIR || null,
  };
}
```

`server/src/db/schema.ts`:
```ts
import { boolean, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const KNOCK_STATES = [
  "created", "quoted", "finalized", "submitted", "held", "replied", "junked", "expired", "failed", "refunded_short",
] as const;
export type KnockState = (typeof KNOCK_STATES)[number];
/** States an owner may see: the deposit was opened on-chain. */
export const DELIVERED_STATES: KnockState[] = ["held", "replied", "junked", "expired"];

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const inboxes = pgTable("inboxes", {
  owner: text("owner").primaryKey(),
  note: text("note").notNull().default(""),
  delegateAddress: text("delegate_address"),
  delegateOn: boolean("delegate_on").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const knocks = pgTable("knocks", {
  id: text("id").primaryKey(),
  owner: text("owner").notNull(),
  payer: text("payer").notNull(),
  token: text("token").notNull(),
  message: text("message").notNull(),
  messageHash: text("message_hash").notNull(),
  /** Face amount (raw units) until open; the received amount after. */
  amount: text("amount").notNull(),
  replyWindow: text("reply_window").notNull(),
  nonce: text("nonce").notNull(),
  depositAddress: text("deposit_address").notNull(),
  state: text("state").$type<KnockState>().notNull(),
  ip: text("ip").notNull(),
  knockTokenHash: text("knock_token_hash").notNull(),
  flowId: text("flow_id"),
  paymentRequestId: text("payment_request_id"),
  hspStatus: text("hsp_status"),
  statusReason: text("status_reason"),
  paymentTx: text("payment_tx"),
  attributionVerified: boolean("attribution_verified"),
  quoteExpiresAt: ts("quote_expires_at"),
  cartExpiry: ts("cart_expiry").notNull(),
  eip712: jsonb("eip712"),
  tokenTotalRaw: text("token_total_raw"),
  prepared: jsonb("prepared"),
  paymentMandateJson: text("payment_mandate_json"),
  /** Unix seconds from the Opened event, as a decimal string. */
  replyBy: text("reply_by"),
  deliveredAt: ts("delivered_at"),
  replyText: text("reply_text"),
  replyHash: text("reply_hash"),
  repliedBy: text("replied_by"),
  agentSummary: text("agent_summary"),
  agentSuggestion: text("agent_suggestion"),
  agentDraft: text("agent_draft"),
  replyCandidates: jsonb("reply_candidates").notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const hspEvents = pgTable("hsp_events", {
  id: serial("id").primaryKey(),
  knockId: text("knock_id"),
  tool: text("tool").notNull(),
  request: jsonb("request"),
  response: jsonb("response"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type Knock = typeof knocks.$inferSelect;
export type NewKnock = typeof knocks.$inferInsert;
```

`server/src/db/sql.ts`:
```ts
/** Applied on every start. Idempotent. Mirrors schema.ts. */
export const SCHEMA_SQL = `
create table if not exists inboxes (
  owner text primary key,
  note text not null default '',
  delegate_address text,
  delegate_on boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists knocks (
  id text primary key,
  owner text not null,
  payer text not null,
  token text not null,
  message text not null,
  message_hash text not null,
  amount text not null,
  reply_window text not null,
  nonce text not null,
  deposit_address text not null,
  state text not null,
  ip text not null,
  knock_token_hash text not null,
  flow_id text,
  payment_request_id text,
  hsp_status text,
  status_reason text,
  payment_tx text,
  attribution_verified boolean,
  quote_expires_at timestamptz,
  cart_expiry timestamptz not null,
  eip712 jsonb,
  token_total_raw text,
  prepared jsonb,
  payment_mandate_json text,
  reply_by text,
  delivered_at timestamptz,
  reply_text text,
  reply_hash text,
  replied_by text,
  agent_summary text,
  agent_suggestion text,
  agent_draft text,
  reply_candidates jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists knocks_owner_idx on knocks (owner);
create index if not exists knocks_state_idx on knocks (state);
create index if not exists knocks_ip_created_idx on knocks (ip, created_at);
create table if not exists hsp_events (
  id serial primary key,
  knock_id text,
  tool text not null,
  request jsonb,
  response jsonb,
  error text,
  created_at timestamptz not null default now()
);
`;
```

`server/src/db/index.ts`:
```ts
import { PGlite } from "@electric-sql/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "./schema";
import { SCHEMA_SQL } from "./sql";

export type Db = PgliteDatabase<typeof schema>;

/**
 * PGlite: in memory without a dataDir, on disk with one. Neon (DATABASE_URL)
 * arrives in Plan 3, behind this same function.
 */
export async function createDb(opts: { dataDir?: string } = {}): Promise<Db> {
  const client = new PGlite(opts.dataDir);
  await client.exec(SCHEMA_SQL);
  return drizzle(client, { schema });
}
```

`server/src/db/transition.ts`:
```ts
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "./index";
import { knocks, type Knock, type KnockState, type NewKnock } from "./schema";

/** Moves a knock from one of `from` to `to` atomically. Returns null if it was not in `from`. */
export async function transition(
  db: Db, id: string, from: KnockState[], to: KnockState, patch: Partial<NewKnock> = {},
): Promise<Knock | null> {
  const rows = await db
    .update(knocks)
    .set({ ...patch, state: to })
    .where(and(eq(knocks.id, id), inArray(knocks.state, from)))
    .returning();
  return rows[0] ?? null;
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test`
Expected: all pass (4 ip, 4 config, 1 db).

- [ ] **Step 6: Commit**

```bash
git add bun.lock server
git commit -m "feat(server): config loading, schema and guarded knock transitions"
```

---

### Task 3: HSP types, the field-mapping module and the stand-in MCP server

**Files:**
- Create: `server/src/hsp/types.ts`, `server/src/hsp/fields.ts`, `server/src/hsp/standin.ts`
- Test: `server/test/standin.test.ts`

**Interfaces:**
- Consumes: `hydrateTypedData`, `TypedDataJson` (Task 1).
- Produces (`types.ts`): `type HspStatus`; `IN_PROGRESS_STATUSES`; `interface ChainConfig { network: string; chainId: number; token: Address; decimals: number; protocol: string }`; `interface Order { flowId: string; paymentRequestId: string }`; `interface PreparedPayment { eip712: TypedDataJson; tokenTotalRaw: bigint; quoteExpiresAt: Date; cartHash: string; paymentPayload: unknown; paymentMandateContents: unknown }`; `serializePrepared(p): StoredPrepared`; `deserializePrepared(s: unknown): PreparedPayment`; `interface FinalizedPayment { paymentMandateJson: string; summary: unknown }`; `interface PaymentQuery { status: string; txSignature: string | null; attributionVerified: boolean; statusReason: string | null }`; `class HspError extends Error { code: number | null; tool: string }`; `QUOTE_EXPIRED_CODE = 30043`; `isQuoteExpired(e: unknown): boolean`; `interface CallCtx { knockId?: string }`; `interface HspClient` (Task 4 implements it).
- Produces (`fields.ts`): `TOOLS`; `usdString(cents: bigint): string`; `parseUsdCents(v: string): bigint`; `cartMandate(i)`; `createOrderArgs(i, merchantName)`; `parseChainConfig`, `parseOrder`, `prepareArgs`, `parsePrepared`, `finalizeArgs`, `parseFinalized`, `submitArgs`, `parseSubmit`, `queryArgs`, `parseQuery`, `parseError`.
- Produces (`standin.ts`): `class Standin` with `constructor(o: StandinOptions)`, `handle(req: Request): Promise<Response>`, test controls `expireQuote(flowId)`, `setStatus(flowId, status, reason?)`, `deliverAmount(flowId, raw: bigint)`, `failNext(tool, code, message?)`, `flowIds()`, and `calls: { tool: string; args: Record<string, unknown> }[]`. `StandinOptions = { rpcUrl: string; chainId: number; token: Address; minterKey: Hex; tokenName?: string; quoteTtlMs?: number; feeRaw?: bigint }`.

- [ ] **Step 1: Write the failing tests**

`server/test/standin.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPublicClient, erc20Abi, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { hydrateTypedData } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { cartMandate } from "../src/hsp/fields";
import { Standin } from "../src/hsp/standin";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let standin: Standin;
let server: ReturnType<typeof Bun.serve>;
let client: Client;
const payer = privateKeyToAccount(ANVIL_KEYS.payer);
const payTo = "0x00000000000000000000000000000000000000aA";

async function call(name: string, args: Record<string, unknown>) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: r.isError === true, body: JSON.parse(text) };
}

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  standin = new Standin({ rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer });
  server = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
});
afterAll(async () => {
  await client?.close();
  server?.stop(true);
  anvil?.stop();
});

async function newOrder(merchant = "test-team") {
  const cart = cartMandate({
    knockId: `0x${"ab".repeat(32)}`, payTo, amountUsdCents: 100n, cartExpiry: new Date(Date.now() + 1_800_000),
    chain: { network: "standin-anvil", chainId: 31337, token: fx.token, decimals: 6, protocol: "eip3009" },
  });
  return (await call("create_order", { merchant_name: merchant, pay_to: payTo, cart_mandate: cart })).body.flow_id as string;
}

test("lists the eight HSP tool names", async () => {
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  expect(names).toEqual([
    "create_order", "estimate_fee", "finalize_payment", "get_chain_config",
    "get_order", "prepare_payment", "query_payment", "submit_payment",
  ]);
});

test("get_chain_config names the token and its decimals", async () => {
  const { body } = await call("get_chain_config", {});
  expect(body).toMatchObject({ chain_id: 31337, token_address: fx.token, decimals: 6, protocol: "eip3009" });
});

test("happy path: prepare, sign, finalize, submit, query; the token reaches pay_to", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer_address: payer.address, protocol: "eip3009" })).body;
  expect(prep.token_total_raw).toBe("1000000");
  const signature = await payer.signTypedData(hydrateTypedData(prep.eip712) as never);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(false);
  const sub = await call("submit_payment", { payment_mandate_json: fin.body.payment_mandate_json });
  expect(sub.body.status).toBe("payment-submitted");
  const q = await call("query_payment", { flow_id: flowId, expected_merchant_name: "test-team" });
  expect(q.body).toMatchObject({ status: "payment-safe", attribution_verified: true });
  const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
  expect(await pub.readContract({ address: fx.token, abi: erc20Abi, functionName: "balanceOf", args: [payTo] })).toBe(1_000_000n);
});

test("an expired quote is refused with code 30043", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer_address: payer.address, protocol: "eip3009" })).body;
  const signature = await payer.signTypedData(hydrateTypedData(prep.eip712) as never);
  standin.expireQuote(flowId);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(true);
  expect(fin.body.code).toBe(30043);
});

test("a signature from someone else is refused", async () => {
  const flowId = await newOrder();
  const prep = (await call("prepare_payment", { flow_id: flowId, payer_address: payer.address, protocol: "eip3009" })).body;
  const stranger = privateKeyToAccount(ANVIL_KEYS.stranger);
  const signature = await stranger.signTypedData(hydrateTypedData(prep.eip712) as never);
  const fin = await call("finalize_payment", {
    signature, cart_hash: prep.cart_hash, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents,
  });
  expect(fin.isError).toBe(true);
  expect(fin.body.code).toBe(40001);
});

test("attribution is false for a different merchant name; setStatus and failNext work", async () => {
  const flowId = await newOrder("someone-else");
  const q = await call("query_payment", { flow_id: flowId, expected_merchant_name: "test-team" });
  expect(q.body.attribution_verified).toBe(false);
  standin.setStatus(flowId, "payment-timeout");
  expect((await call("query_payment", { flow_id: flowId, expected_merchant_name: "someone-else" })).body.status).toBe("payment-timeout");
  standin.failNext("get_order", 50300, "busy");
  const r = await call("get_order", { flow_id: flowId });
  expect(r).toEqual({ isError: true, body: { code: 50300, message: "busy" } });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/standin.test.ts`
Expected: FAIL with `Cannot find module '../src/hsp/fields'`.

- [ ] **Step 3: Write the types**

`server/src/hsp/types.ts`:
```ts
import type { Address, Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";

export type HspStatus =
  | "payment-submitted" | "payment-verified" | "payment-processing" | "payment-included"
  | "payment-timeout" | "payment-safe" | "payment-finalized" | "payment-failed";

/** Keep polling on these. `payment-timeout` keeps polling the same payment; never a new order. */
export const IN_PROGRESS_STATUSES: string[] = [
  "payment-submitted", "payment-verified", "payment-processing", "payment-included", "payment-timeout",
];

export interface ChainConfig {
  network: string;
  chainId: number;
  token: Address;
  decimals: number;
  protocol: string;
}

export interface Order {
  flowId: string;
  paymentRequestId: string;
}

export interface PreparedPayment {
  eip712: TypedDataJson;
  tokenTotalRaw: bigint;
  quoteExpiresAt: Date;
  cartHash: string;
  paymentPayload: unknown;
  paymentMandateContents: unknown;
}

/** PreparedPayment as stored in knocks.prepared (JSON-safe). */
export interface StoredPrepared {
  eip712: TypedDataJson;
  tokenTotalRaw: string;
  quoteExpiresAt: string;
  cartHash: string;
  paymentPayload: unknown;
  paymentMandateContents: unknown;
}

export function serializePrepared(p: PreparedPayment): StoredPrepared {
  return { ...p, tokenTotalRaw: p.tokenTotalRaw.toString(), quoteExpiresAt: p.quoteExpiresAt.toISOString() };
}

export function deserializePrepared(s: unknown): PreparedPayment {
  const v = s as StoredPrepared;
  return { ...v, tokenTotalRaw: BigInt(v.tokenTotalRaw), quoteExpiresAt: new Date(v.quoteExpiresAt) };
}

export interface FinalizedPayment {
  paymentMandateJson: string;
  summary: unknown;
}

export interface PaymentQuery {
  status: string;
  txSignature: string | null;
  attributionVerified: boolean;
  statusReason: string | null;
}

export const QUOTE_EXPIRED_CODE = 30043;

export class HspError extends Error {
  constructor(message: string, readonly code: number | null, readonly tool: string) {
    super(message);
  }
}

export function isQuoteExpired(e: unknown): boolean {
  return e instanceof HspError && e.code === QUOTE_EXPIRED_CODE;
}

export interface CallCtx {
  knockId?: string;
}

export interface CreateOrderInput {
  knockId: Hex;
  payTo: Address;
  amountUsdCents: bigint;
  cartExpiry: Date;
  chain: ChainConfig;
}

export interface HspClient {
  getChainConfig(ctx?: CallCtx): Promise<ChainConfig>;
  createOrder(i: CreateOrderInput, ctx?: CallCtx): Promise<Order>;
  preparePayment(i: { flowId: string; payer: Address; protocol: string }, ctx?: CallCtx): Promise<PreparedPayment>;
  finalizePayment(i: { signature: Hex; prepared: PreparedPayment }, ctx?: CallCtx): Promise<FinalizedPayment>;
  submitPayment(i: { paymentMandateJson: string }, ctx?: CallCtx): Promise<{ status: string }>;
  queryPayment(i: { flowId: string }, ctx?: CallCtx): Promise<PaymentQuery>;
  getOrder(i: { flowId: string }, ctx?: CallCtx): Promise<unknown>;
  estimateFee(i: { flowId: string }, ctx?: CallCtx): Promise<unknown>;
  close(): Promise<void>;
}
```

- [ ] **Step 4: Write the field-mapping module**

`server/src/hsp/fields.ts`:
```ts
/**
 * HSP wire format. EVERY tool name and field name in this file is from
 * docs/SPEC.md ("HSP integration"); confirm on first live connection
 * (build step 5). No other file knows HSP field names: change only this file
 * (and the stand-in, which mirrors it) when the live schema differs.
 */
import { getAddress, type Address, type Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";
import type { ChainConfig, CreateOrderInput, FinalizedPayment, Order, PaymentQuery, PreparedPayment } from "./types";

export const TOOLS = {
  getChainConfig: "get_chain_config",
  createOrder: "create_order",
  getOrder: "get_order",
  preparePayment: "prepare_payment",
  finalizePayment: "finalize_payment",
  estimateFee: "estimate_fee",
  submitPayment: "submit_payment",
  queryPayment: "query_payment",
} as const;

type Raw = Record<string, unknown>;

export function usdString(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

export function parseUsdCents(v: string): bigint {
  const [whole = "0", frac = ""] = v.split(".");
  return BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
}

/** The cart mandate (SPEC.md "The cart mandate"). Shape: confirm on first live connection. */
export function cartMandate(i: CreateOrderInput): Raw {
  return {
    contents: {
      id: i.knockId,
      user_cart_confirmation_required: false,
      payment_request: {
        method_data: [
          {
            supported_methods: "https://www.x402.org/",
            data: { x402Version: 2, network: i.chain.network, asset: i.chain.token, pay_to: i.payTo },
          },
        ],
        details: {
          id: i.knockId,
          display_items: [],
          total: { label: "Knock deposit", amount: { currency: "USD", value: usdString(i.amountUsdCents) } },
        },
      },
      cart_expiry: i.cartExpiry.toISOString(),
    },
  };
}

/** Reads the USD value back out of a cart built by cartMandate (stand-in only). */
export function cartUsdCents(cart: unknown): bigint {
  const c = cart as { contents: { payment_request: { details: { total: { amount: { value: string } } } } } };
  return parseUsdCents(c.contents.payment_request.details.total.amount.value);
}

export function createOrderArgs(i: CreateOrderInput, merchantName: string): Raw {
  return { merchant_name: merchantName, pay_to: i.payTo, cart_mandate: cartMandate(i) };
}

export function parseChainConfig(r: Raw): ChainConfig {
  return {
    network: String(r.network),
    chainId: Number(r.chain_id),
    token: getAddress(String(r.token_address)),
    decimals: Number(r.decimals),
    protocol: String(r.protocol),
  };
}

export function parseOrder(r: Raw): Order {
  return { flowId: String(r.flow_id), paymentRequestId: String(r.payment_request_id) };
}

export function prepareArgs(i: { flowId: string; payer: Address; protocol: string }): Raw {
  return { flow_id: i.flowId, payer_address: i.payer, protocol: i.protocol };
}

export function parsePrepared(r: Raw): PreparedPayment {
  return {
    eip712: r.eip712 as TypedDataJson,
    tokenTotalRaw: BigInt(String(r.token_total_raw)),
    quoteExpiresAt: new Date(String(r.quote_expires_at)),
    cartHash: String(r.cart_hash),
    paymentPayload: r.payment_payload,
    paymentMandateContents: r.payment_mandate_contents,
  };
}

/** The signature plus the three prepare values, unchanged. */
export function finalizeArgs(i: { signature: Hex; prepared: PreparedPayment }): Raw {
  return {
    signature: i.signature,
    cart_hash: i.prepared.cartHash,
    payment_payload: i.prepared.paymentPayload,
    payment_mandate_contents: i.prepared.paymentMandateContents,
  };
}

export function parseFinalized(r: Raw): FinalizedPayment {
  const m = r.payment_mandate_json;
  return { paymentMandateJson: typeof m === "string" ? m : JSON.stringify(m), summary: r.summary ?? null };
}

export function submitArgs(i: { paymentMandateJson: string }): Raw {
  return { payment_mandate_json: i.paymentMandateJson };
}

export function parseSubmit(r: Raw): { status: string } {
  return { status: String(r.status) };
}

export function queryArgs(flowId: string, merchantName: string): Raw {
  return { flow_id: flowId, expected_merchant_name: merchantName };
}

export function parseQuery(r: Raw): PaymentQuery {
  return {
    status: String(r.status),
    txSignature: r.tx_signature ? String(r.tx_signature) : null,
    attributionVerified: r.attribution_verified === true,
    statusReason: r.status_reason ? String(r.status_reason) : null,
  };
}

export function parseError(r: unknown): { code: number | null; message: string } {
  const e = (r ?? {}) as Raw;
  const code = e.code ?? e.error_code ?? null;
  return { code: code === null ? null : Number(code), message: String(e.message ?? e.error ?? "HSP error") };
}
```

- [ ] **Step 5: Write the stand-in**

`server/src/hsp/standin.ts`:
```ts
/**
 * HSP STAND-IN. Not HSP. A local MCP server with HSP's eight tool names, for
 * tests and HSP_MODE=standin. It "pays" by minting the mock token to pay_to.
 * Its wire format mirrors fields.ts and changes with it.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, getAddress, http, keccak256, toHex, verifyTypedData,
  type Address, type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hydrateTypedData, type TypedDataJson } from "@agent-knock/shared";
import { cartUsdCents } from "./fields";
import type { HspStatus } from "./types";

export interface StandinOptions {
  rpcUrl: string;
  chainId: number;
  token: Address;
  minterKey: Hex;
  tokenName?: string;
  quoteTtlMs?: number;
  /** Added to the face amount in each quote. Negative simulates a short quote. */
  feeRaw?: bigint;
}

const MINT_ABI = [
  {
    type: "function", name: "mint", stateMutability: "nonpayable",
    inputs: [{ name: "to", type: "address" }, { name: "v", type: "uint256" }], outputs: [],
  },
] as const;

class StandinError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

interface StandinOrder {
  flowId: string;
  paymentRequestId: string;
  merchantName: string;
  payTo: Address;
  amountUsdCents: bigint;
  payer?: Address;
  quoteSeq: number;
  quoteExpiresAt: number;
  cartHash?: Hex;
  tokenTotalRaw?: bigint;
  eip712?: TypedDataJson;
  submitted: boolean;
  status: string;
  forced: boolean;
  statusReason?: string;
  deliverRaw?: bigint;
  txSignature?: Hex;
}

export class Standin {
  readonly calls: { tool: string; args: Record<string, unknown> }[] = [];
  private orders = new Map<string, StandinOrder>();
  private seq = 0;
  private nextError = new Map<string, { code: number; message: string }>();
  private decimals?: number;
  private pub;
  private wallet;

  constructor(private o: StandinOptions) {
    const chain = defineChain({
      id: o.chainId, name: "standin", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [o.rpcUrl] } },
    });
    this.pub = createPublicClient({ chain, transport: http(o.rpcUrl) });
    this.wallet = createWalletClient({ chain, account: privateKeyToAccount(o.minterKey), transport: http(o.rpcUrl) });
  }

  // ---------- test controls ----------
  expireQuote(flowId: string) { this.order(flowId).quoteExpiresAt = 0; }
  setStatus(flowId: string, status: HspStatus, reason?: string) {
    const o = this.order(flowId);
    o.status = status;
    o.forced = true;
    o.statusReason = reason;
  }
  /** How much the next submit actually delivers to pay_to (default: the quoted total). */
  deliverAmount(flowId: string, raw: bigint) { this.order(flowId).deliverRaw = raw; }
  /** The next call to `tool` fails with this code. */
  failNext(tool: string, code: number, message = "stand-in forced error") { this.nextError.set(tool, { code, message }); }
  flowIds(): string[] { return [...this.orders.keys()]; }

  // ---------- transport ----------
  async handle(req: Request): Promise<Response> {
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await this.buildServer().connect(transport);
    return transport.handleRequest(req);
  }

  private order(flowId: string): StandinOrder {
    const o = this.orders.get(flowId);
    if (!o) throw new StandinError(40404, `unknown flow ${flowId}`);
    return o;
  }

  private async tokenDecimals(): Promise<number> {
    this.decimals ??= await this.pub.readContract({ address: this.o.token, abi: erc20Abi, functionName: "decimals" });
    return this.decimals;
  }

  private register(server: McpServer, name: string, schema: Record<string, z.ZodType>, fn: (a: any) => Promise<unknown>) {
    server.registerTool(name, { description: `HSP stand-in: ${name}`, inputSchema: schema }, async (args: any) => {
      this.calls.push({ tool: name, args });
      try {
        const forced = this.nextError.get(name);
        if (forced) {
          this.nextError.delete(name);
          throw new StandinError(forced.code, forced.message);
        }
        const out = await fn(args);
        return { content: [{ type: "text" as const, text: JSON.stringify(out) }] };
      } catch (e) {
        const code = e instanceof StandinError ? e.code : 50000;
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code, message: (e as Error).message }) }] };
      }
    });
  }

  private buildServer(): McpServer {
    const s = new McpServer({ name: "hsp-standin", version: "0.1.0" });

    this.register(s, "get_chain_config", {}, async () => ({
      network: "standin-anvil",
      chain_id: this.o.chainId,
      token_address: this.o.token,
      decimals: await this.tokenDecimals(),
      protocol: "eip3009",
    }));

    this.register(s, "create_order", { merchant_name: z.string(), pay_to: z.string(), cart_mandate: z.any() }, async (a) => {
      const flowId = `flow-${++this.seq}`;
      this.orders.set(flowId, {
        flowId, paymentRequestId: `pr-${this.seq}`, merchantName: a.merchant_name, payTo: getAddress(a.pay_to),
        amountUsdCents: cartUsdCents(a.cart_mandate), quoteSeq: 0, quoteExpiresAt: 0, submitted: false,
        status: "created", forced: false,
      });
      return { flow_id: flowId, payment_request_id: `pr-${this.seq}` };
    });

    this.register(s, "prepare_payment", { flow_id: z.string(), payer_address: z.string(), protocol: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      const decimals = await this.tokenDecimals();
      o.payer = getAddress(a.payer_address);
      o.quoteSeq += 1;
      o.quoteExpiresAt = Date.now() + (this.o.quoteTtlMs ?? 300_000);
      o.tokenTotalRaw = o.amountUsdCents * 10n ** BigInt(decimals - 2) + (this.o.feeRaw ?? 0n);
      o.cartHash = keccak256(toHex(`${o.flowId}:${o.quoteSeq}`));
      o.eip712 = {
        domain: { name: this.o.tokenName ?? "USD Coin", version: "2", chainId: this.o.chainId, verifyingContract: this.o.token },
        types: {
          EIP712Domain: [
            { name: "name", type: "string" }, { name: "version", type: "string" },
            { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
          ],
          TransferWithAuthorization: [
            { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
          ],
        },
        primaryType: "TransferWithAuthorization",
        message: {
          from: o.payer, to: o.payTo, value: o.tokenTotalRaw.toString(), validAfter: "0",
          validBefore: String(Math.floor(o.quoteExpiresAt / 1000)), nonce: o.cartHash,
        },
      };
      return {
        eip712: o.eip712,
        token_total_raw: o.tokenTotalRaw.toString(),
        quote_expires_at: new Date(o.quoteExpiresAt).toISOString(),
        cart_hash: o.cartHash,
        payment_payload: { flow_id: o.flowId, quote: o.quoteSeq },
        payment_mandate_contents: { flow_id: o.flowId, pay_to: o.payTo, payer: o.payer, amount_raw: o.tokenTotalRaw.toString() },
      };
    });

    this.register(
      s, "finalize_payment",
      { signature: z.string(), cart_hash: z.string(), payment_payload: z.any(), payment_mandate_contents: z.any() },
      async (a) => {
        const o = [...this.orders.values()].find((x) => x.cartHash === a.cart_hash);
        if (!o || !o.eip712 || !o.payer) throw new StandinError(40400, "unknown cart_hash");
        if (Date.now() > o.quoteExpiresAt) throw new StandinError(30043, "quote expired");
        const t = hydrateTypedData(o.eip712);
        const ok = await verifyTypedData({ ...(t as any), address: o.payer, signature: a.signature as Hex });
        if (!ok) throw new StandinError(40001, "signature does not match the quote");
        return {
          payment_mandate_json: JSON.stringify({ flow_id: o.flowId, cart_hash: o.cartHash, signature: a.signature }),
          summary: { pay_to: o.payTo, payer: o.payer, amount_raw: o.tokenTotalRaw!.toString() },
        };
      },
    );

    this.register(s, "submit_payment", { payment_mandate_json: z.string() }, async (a) => {
      const m = JSON.parse(a.payment_mandate_json) as { flow_id: string; cart_hash: string };
      const o = this.order(m.flow_id);
      if (m.cart_hash !== o.cartHash) throw new StandinError(30043, "mandate is for an old quote");
      if (!o.submitted) {
        if (Date.now() > o.quoteExpiresAt) throw new StandinError(30043, "quote expired");
        o.submitted = true;
        if (!o.forced) o.status = "payment-submitted";
        const raw = o.deliverRaw ?? o.tokenTotalRaw!;
        if (raw > 0n) {
          const hash = await this.wallet.writeContract({ address: this.o.token, abi: MINT_ABI, functionName: "mint", args: [o.payTo, raw] });
          await this.pub.waitForTransactionReceipt({ hash });
          o.txSignature = hash;
        }
      }
      return { status: o.status };
    });

    this.register(s, "query_payment", { flow_id: z.string(), expected_merchant_name: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      if (!o.forced && o.submitted) o.status = "payment-safe";
      return {
        status: o.status,
        tx_signature: o.txSignature ?? null,
        attribution_verified: a.expected_merchant_name === o.merchantName,
        status_reason: o.statusReason ?? null,
      };
    });

    this.register(s, "get_order", { flow_id: z.string() }, async (a) => {
      const o = this.order(a.flow_id);
      return { flow_id: o.flowId, status: o.status, pay_to: o.payTo, merchant_name: o.merchantName };
    });

    this.register(s, "estimate_fee", { flow_id: z.string() }, async () => ({ fee_raw: "0", gas_fee_advanced: true }));

    return s;
  }
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd server && bun test test/standin.test.ts`
Expected: 6 pass.

- [ ] **Step 7: Commit**

```bash
git add server
git commit -m "feat(server): HSP types, field mapping and the labelled HSP stand-in"
```

---

### Task 4: `McpHspClient` with `hsp_events` logging

**Files:**
- Create: `server/src/hsp/client.ts`
- Test: `server/test/hspClient.test.ts`

**Interfaces:**
- Consumes: `HspClient`, `HspError`, every `fields.ts` function (Task 3); `Db`, `hspEvents` (Task 2).
- Produces: `class McpHspClient implements HspClient` with `constructor(url: string, merchantName: string, db: Db | null)`.

- [ ] **Step 1: Write the failing tests**

`server/test/hspClient.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { hydrateTypedData } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { createDb, type Db } from "../src/db";
import { hspEvents } from "../src/db/schema";
import { McpHspClient } from "../src/hsp/client";
import { Standin } from "../src/hsp/standin";
import { HspError, isQuoteExpired } from "../src/hsp/types";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let standin: Standin;
let server: ReturnType<typeof Bun.serve>;
let db: Db;
let hsp: McpHspClient;
const payer = privateKeyToAccount(ANVIL_KEYS.payer);

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  standin = new Standin({ rpcUrl: anvil.rpcUrl, chainId: anvil.chainId, token: fx.token, minterKey: ANVIL_KEYS.deployer });
  server = Bun.serve({ port: 0, fetch: (r) => standin.handle(r) });
  db = await createDb();
  hsp = new McpHspClient(`http://127.0.0.1:${server.port}/mcp`, "test-team", db);
});
afterAll(async () => {
  await hsp?.close();
  server?.stop(true);
  anvil?.stop();
});

test("getChainConfig parses the stand-in's answer", async () => {
  expect(await hsp.getChainConfig()).toEqual({ network: "standin-anvil", chainId: 31337, token: fx.token, decimals: 6, protocol: "eip3009" });
});

test("order, prepare, finalize, submit and query, each logged with its knock ID", async () => {
  const cc = await hsp.getChainConfig();
  const knockId = `0x${"cd".repeat(32)}` as const;
  const order = await hsp.createOrder(
    { knockId, payTo: "0x00000000000000000000000000000000000000bB", amountUsdCents: 250n, cartExpiry: new Date(Date.now() + 60_000), chain: cc },
    { knockId },
  );
  const prepared = await hsp.preparePayment({ flowId: order.flowId, payer: payer.address, protocol: cc.protocol }, { knockId });
  expect(prepared.tokenTotalRaw).toBe(2_500_000n);
  const signature = await payer.signTypedData(hydrateTypedData(prepared.eip712) as never);
  const fin = await hsp.finalizePayment({ signature, prepared }, { knockId });
  expect(typeof fin.paymentMandateJson).toBe("string");
  expect((await hsp.submitPayment({ paymentMandateJson: fin.paymentMandateJson }, { knockId })).status).toBe("payment-submitted");
  expect(await hsp.queryPayment({ flowId: order.flowId }, { knockId })).toMatchObject({ status: "payment-safe", attributionVerified: true });

  const rows = (await db.select().from(hspEvents)).filter((r) => r.knockId === knockId);
  expect(rows.map((r) => r.tool)).toEqual(["create_order", "prepare_payment", "finalize_payment", "submit_payment", "query_payment"]);
  expect(rows.every((r) => r.error === null && r.response !== null)).toBe(true);
});

test("a tool error becomes HspError with its code, and is logged", async () => {
  standin.failNext("prepare_payment", 30043, "quote expired");
  const err = await hsp.preparePayment({ flowId: "flow-1", payer: payer.address, protocol: "eip3009" }).catch((e) => e);
  expect(err).toBeInstanceOf(HspError);
  expect(isQuoteExpired(err)).toBe(true);
  const last = (await db.select().from(hspEvents)).at(-1)!;
  expect(last).toMatchObject({ tool: "prepare_payment", error: "quote expired" });
});

test("an unreachable HSP throws a plain error (not HspError) and is logged", async () => {
  const dead = new McpHspClient("http://127.0.0.1:9/mcp", "test-team", db);
  const err = await dead.getChainConfig().catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(HspError);
  const last = (await db.select().from(hspEvents)).at(-1)!;
  expect(last.tool).toBe("get_chain_config");
  expect(last.error).not.toBeNull();
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/hspClient.test.ts`
Expected: FAIL with `Cannot find module '../src/hsp/client'`.

- [ ] **Step 3: Write the implementation**

`server/src/hsp/client.ts`:
```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Address, Hex } from "viem";
import type { Db } from "../db";
import { hspEvents } from "../db/schema";
import * as f from "./fields";
import {
  HspError, type CallCtx, type ChainConfig, type CreateOrderInput, type FinalizedPayment, type HspClient,
  type Order, type PaymentQuery, type PreparedPayment,
} from "./types";

type Raw = Record<string, unknown>;

/** JSON.stringify with bigints as strings, for logging. */
function jsonSafe(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
}

export class McpHspClient implements HspClient {
  private client: Client | null = null;

  constructor(private url: string, private merchantName: string, private db: Db | null) {}

  private async conn(): Promise<Client> {
    if (!this.client) {
      const c = new Client({ name: "agent-knock", version: "0.1.0" });
      await c.connect(new StreamableHTTPClientTransport(new URL(this.url)));
      this.client = c;
    }
    return this.client;
  }

  private async call(tool: string, args: Raw, ctx?: CallCtx): Promise<Raw> {
    let response: unknown = null;
    let error: string | null = null;
    try {
      const c = await this.conn();
      const res = await c.callTool({ name: tool, arguments: args });
      const parts = res.content as { type: string; text?: string }[];
      const text = parts.find((p) => p.type === "text")?.text ?? "null";
      const body = JSON.parse(text) as Raw;
      response = body;
      if (res.isError) {
        const e = f.parseError(body);
        error = e.message;
        throw new HspError(e.message, e.code, tool);
      }
      return body;
    } catch (e) {
      if (!(e instanceof HspError)) {
        error = (e as Error).message ?? String(e);
        this.client = null; // reconnect next time
      }
      throw e;
    } finally {
      await this.log(tool, args, response, error, ctx);
    }
  }

  private async log(tool: string, request: unknown, response: unknown, error: string | null, ctx?: CallCtx) {
    if (!this.db) return;
    try {
      await this.db.insert(hspEvents).values({
        knockId: ctx?.knockId ?? null, tool, request: jsonSafe(request), response: jsonSafe(response), error,
      });
    } catch (e) {
      console.error("[hsp] could not log event:", (e as Error).message);
    }
  }

  async getChainConfig(ctx?: CallCtx): Promise<ChainConfig> {
    return f.parseChainConfig(await this.call(f.TOOLS.getChainConfig, {}, ctx));
  }

  async createOrder(i: CreateOrderInput, ctx?: CallCtx): Promise<Order> {
    return f.parseOrder(await this.call(f.TOOLS.createOrder, f.createOrderArgs(i, this.merchantName), ctx));
  }

  async preparePayment(i: { flowId: string; payer: Address; protocol: string }, ctx?: CallCtx): Promise<PreparedPayment> {
    return f.parsePrepared(await this.call(f.TOOLS.preparePayment, f.prepareArgs(i), ctx));
  }

  async finalizePayment(i: { signature: Hex; prepared: PreparedPayment }, ctx?: CallCtx): Promise<FinalizedPayment> {
    return f.parseFinalized(await this.call(f.TOOLS.finalizePayment, f.finalizeArgs(i), ctx));
  }

  async submitPayment(i: { paymentMandateJson: string }, ctx?: CallCtx): Promise<{ status: string }> {
    return f.parseSubmit(await this.call(f.TOOLS.submitPayment, f.submitArgs(i), ctx));
  }

  async queryPayment(i: { flowId: string }, ctx?: CallCtx): Promise<PaymentQuery> {
    return f.parseQuery(await this.call(f.TOOLS.queryPayment, f.queryArgs(i.flowId, this.merchantName), ctx));
  }

  async getOrder(i: { flowId: string }, ctx?: CallCtx): Promise<unknown> {
    return this.call(f.TOOLS.getOrder, { flow_id: i.flowId }, ctx);
  }

  async estimateFee(i: { flowId: string }, ctx?: CallCtx): Promise<unknown> {
    return this.call(f.TOOLS.estimateFee, { flow_id: i.flowId }, ctx);
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => undefined);
    this.client = null;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && bun test test/hspClient.test.ts`
Expected: 4 pass.

- [ ] **Step 5: Commit**

```bash
git add server
git commit -m "feat(server): McpHspClient over MCP, every call logged to hsp_events"
```

---

### Task 5: Chain access and the relayer's serial transaction queue

**Files:**
- Create: `server/src/chain/index.ts`
- Test: `server/test/chain.test.ts`

**Interfaces:**
- Consumes: `knockBondAbi` (Task 1).
- Produces: `chainFor(id: number, rpcUrl: string)`; `class TxQueue { send(req: TxRequest): Promise<TransactionReceipt> }`; `KnockChainState = { None: 0, Held: 1, Refunded: 2, Forfeited: 3 }`; `interface OnChainKnock { owner; payer; token; amount: bigint; replyBy: bigint; state: number }`; `class PaymentChain { chainId; contract; token; decimals; pub; queue; vaultCodeHash(); readKnock(id); balanceOf(addr); blockTime(); send(functionName, args); openedFrom(receipt); repliedLog(id) }` with `constructor(chainId: number, rpcUrl: string, contract: Address, token: Address, decimals: number, relayerKey: Hex)`; `class TermsChain { chainId; contract; pub; termsOf(owner): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }> }` with `constructor(chainId: number, rpcUrl: string, contract: Address)`.

- [ ] **Step 1: Write the failing tests**

`server/test/chain.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { privateKeyToAccount } from "viem/accounts";
import { knockIdOf, messageHash } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { KnockChainState, PaymentChain, TermsChain } from "../src/chain";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let pc: PaymentChain;
const relayer = privateKeyToAccount(ANVIL_KEYS.relayer).address;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  pc = new PaymentChain(31337, anvil.rpcUrl, fx.bond, fx.token, 6, ANVIL_KEYS.relayer);
});
afterAll(() => anvil?.stop());

test("concurrent sends go out one at a time; a revert fails only its own send", async () => {
  const results = await Promise.allSettled([
    pc.send("setTerms", [101n, 300n, true]),
    pc.send("setTerms", [0n, 300n, true]), // reverts in simulation: ZeroAmount
    pc.send("setTerms", [103n, 300n, true]),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  expect(String((results[1] as PromiseRejectedResult).reason)).toContain("ZeroAmount");
  expect(await pc.pub.getTransactionCount({ address: relayer })).toBe(2);
  const terms = new TermsChain(31337, anvil.rpcUrl, fx.bond);
  expect(await terms.termsOf(relayer)).toEqual({ amountUsd: 103n, replyWindow: 300n, active: true });
});

test("reads: vault code hash, an unknown knock, balances and block time", async () => {
  expect(await pc.vaultCodeHash()).toBe(fx.vaultCodeHash);
  const id = knockIdOf({
    owner: relayer, payer: relayer, token: fx.token, amount: 1n, replyWindow: 60n,
    messageHash: messageHash("x"), nonce: `0x${"00".repeat(32)}`,
  });
  expect((await pc.readKnock(id)).state).toBe(KnockChainState.None);
  expect(await pc.balanceOf(relayer)).toBe(0n);
  expect(await pc.blockTime()).toBeGreaterThan(0n);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/chain.test.ts`
Expected: FAIL with `Cannot find module '../src/chain'`.

- [ ] **Step 3: Write the implementation**

`server/src/chain/index.ts`:
```ts
import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, http, parseEventLogs,
  type Abi, type Account, type Address, type Hex, type PublicClient, type TransactionReceipt, type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { knockBondAbi } from "@agent-knock/shared";

export function chainFor(id: number, rpcUrl: string) {
  return defineChain({
    id, name: `chain-${id}`, nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export interface TxRequest {
  address: Address;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

/**
 * One relayer wallet, one chain, one transaction at a time, so nonces never
 * collide. Each send simulates first, so a revert spends no gas.
 */
export class TxQueue {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly pub: PublicClient, readonly wallet: WalletClient, readonly account: Account) {}

  send(req: TxRequest): Promise<TransactionReceipt> {
    const run = async () => {
      const { request } = await this.pub.simulateContract({ ...req, account: this.account } as never);
      const hash = await this.wallet.writeContract(request as never);
      const receipt = await this.pub.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
      return receipt;
    };
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}

export const KnockChainState = { None: 0, Held: 1, Refunded: 2, Forfeited: 3 } as const;

export interface OnChainKnock {
  owner: Address;
  payer: Address;
  token: Address;
  amount: bigint;
  replyBy: bigint;
  state: number;
}

export class PaymentChain {
  readonly pub: PublicClient;
  readonly queue: TxQueue;
  private codeHash?: Hex;

  constructor(
    readonly chainId: number, rpcUrl: string, readonly contract: Address,
    readonly token: Address, readonly decimals: number, relayerKey: Hex,
  ) {
    const chain = chainFor(chainId, rpcUrl);
    this.pub = createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient;
    const account = privateKeyToAccount(relayerKey);
    const wallet = createWalletClient({ chain, account, transport: http(rpcUrl) });
    this.queue = new TxQueue(this.pub, wallet, account);
  }

  async vaultCodeHash(): Promise<Hex> {
    this.codeHash ??= await this.pub.readContract({ address: this.contract, abi: knockBondAbi, functionName: "vaultCodeHash" });
    return this.codeHash;
  }

  async readKnock(id: Hex): Promise<OnChainKnock> {
    const [owner, payer, token, amount, replyBy, state] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "knocks", args: [id],
    });
    return { owner, payer, token, amount, replyBy: BigInt(replyBy), state: Number(state) };
  }

  balanceOf(addr: Address): Promise<bigint> {
    return this.pub.readContract({ address: this.token, abi: erc20Abi, functionName: "balanceOf", args: [addr] });
  }

  async blockTime(): Promise<bigint> {
    return (await this.pub.getBlock()).timestamp;
  }

  send(functionName: string, args: readonly unknown[]): Promise<TransactionReceipt> {
    return this.queue.send({ address: this.contract, abi: knockBondAbi as unknown as Abi, functionName, args });
  }

  openedFrom(receipt: TransactionReceipt) {
    const logs = parseEventLogs({ abi: knockBondAbi, logs: receipt.logs, eventName: "Opened" });
    return logs[0]?.args ?? null;
  }

  /** The Replied event for a knock, if any. Scans from block 0: fine for a hackathon-sized chain history. */
  async repliedLog(id: Hex) {
    const logs = await this.pub.getContractEvents({
      address: this.contract, abi: knockBondAbi, eventName: "Replied", args: { knockId: id }, fromBlock: 0n,
    });
    return logs[0]?.args ?? null;
  }
}

export class TermsChain {
  readonly pub: PublicClient;

  constructor(readonly chainId: number, rpcUrl: string, readonly contract: Address) {
    this.pub = createPublicClient({ chain: chainFor(chainId, rpcUrl), transport: http(rpcUrl) }) as PublicClient;
  }

  async termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }> {
    const [amountUsd, replyWindow, active] = await this.pub.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "termsOf", args: [owner],
    });
    return { amountUsd: BigInt(amountUsd), replyWindow: BigInt(replyWindow), active };
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd server && bun test test/chain.test.ts`
Expected: 2 pass.

- [ ] **Step 5: Commit**

```bash
git add server
git commit -m "feat(server): payment and terms chain access, serial relayer queue"
```

---

### Task 6: Runtime readiness, `GET /api/config`, and a startup that never exits

**Files:**
- Create: `server/src/errors.ts`, `server/src/runtime.ts`
- Modify: `server/src/app.ts`, `server/src/index.ts`
- Create: `server/test/harness.ts`
- Test: `server/test/runtime.test.ts`

**Interfaces:**
- Consumes: `Config`, `loadConfig`, `ConfigError` (Task 2); `createDb`, `Db` (Task 2); `McpHspClient` (Task 4); `Standin` (Task 3); `PaymentChain`, `TermsChain` (Task 5).
- Produces: `class ApiError extends Error { status: number; code: string }`; `class Runtime { config; db; hsp; standin: Standin | null; chainConfig: ChainConfig | null; payment: PaymentChain | null; terms: TermsChain | null; notReadyReason: string | null; static create(config, opts?: { db?: Db; hsp?: HspClient; selfUrl?: string }): Promise<Runtime>; loadChainConfigOnce(): Promise<boolean>; startConfigLoop(ms?: number): void; isReady(): boolean; readyParts(): { cc: ChainConfig; payment: PaymentChain; terms: TermsChain }; apiConfig(): ApiConfig; stop(): void }`; `createApp(deps?: { fetcher?: Fetcher; runtime?: Runtime }): Hono`.
- Produces (tests): `harness(opts?)` returning `Harness`, plus `json(body, headers?)`, `bearer(token)`, `startKnock(h, message?, ip?)`, `signQuote(h, body)`, `submittedKnock(h, message?)`, `knockRow(h, id)`.

- [ ] **Step 1: Write the test harness**

`server/test/harness.ts`:
```ts
import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { eq } from "drizzle-orm";
import { hydrateTypedData, type TypedDataJson } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { createDb, type Db } from "../src/db";
import { knocks } from "../src/db/schema";
import { Standin, type StandinOptions } from "../src/hsp/standin";
import { Runtime } from "../src/runtime";

export interface HarnessOptions {
  env?: Record<string, string>;
  standin?: Partial<StandinOptions>;
  decimals?: number;
  /** null = publish no terms. Default: 100 cents, 300 seconds, active. */
  terms?: { amountUsd: bigint; replyWindow: bigint; active: boolean } | null;
}

export async function harness(opts: HarnessOptions = {}) {
  const anvil: Anvil = await startAnvil();
  const fx: Fixture = await deployFixture(anvil.rpcUrl, { decimals: opts.decimals });
  const db: Db = await createDb();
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
    ...opts.env,
  };
  const runtime = await Runtime.create(loadConfig(env), { db });
  await runtime.loadChainConfigOnce();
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
```

- [ ] **Step 2: Write the failing tests**

`server/test/runtime.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createApp } from "../src/app";
import { harness, json } from "./harness";

setDefaultTimeout(60_000);

const owner = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

test("without a runtime: /api/ip works, /api/config and knock routes answer 503", async () => {
  const app = createApp({ fetcher: async () => new Response(JSON.stringify({ ip: "203.0.113.9" })) });
  expect((await app.request("/api/ip")).status).toBe(200);
  expect((await app.request("/api/config")).status).toBe(503);
  const r = await app.request(`/i/${owner}/knocks`, json({ message: "hi", payer: owner }));
  expect(r.status).toBe(503);
  expect(await r.json()).toMatchObject({ error: "not_configured" });
});

test("HSP unreachable: not ready, 503 on knock routes, no crash", async () => {
  const h = await harness({ env: { HSP_URL: "http://127.0.0.1:9/mcp" } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.apiConfig()).toMatchObject({ ready: false, hspMode: "standin" });
    expect(h.runtime.notReadyReason).toContain("get_chain_config");
    const r = await h.request(`/i/${owner}/knocks`, json({ message: "hi", payer: owner }));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "not_ready" });
  } finally {
    await h.stop();
  }
});

test("ready with the stand-in: /api/config shows both chains and the token", async () => {
  const h = await harness();
  try {
    expect(h.runtime.isReady()).toBe(true);
    const r = await h.request("/api/config");
    expect(await r.json()).toEqual({
      termsChainId: 31337, termsContract: h.fx.bond, paymentChainId: 31337, paymentContract: h.fx.bond,
      token: h.fx.token, decimals: 6, hspMode: "standin", ready: true, notReadyReason: null,
    });
  } finally {
    await h.stop();
  }
});

test("a token with fewer than 2 decimals keeps the server not ready", async () => {
  const h = await harness({ decimals: 1 });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toContain("decimals");
  } finally {
    await h.stop();
  }
});

test("HSP's chain differs from PAYMENT_RPC_URL's chain: not ready", async () => {
  const h = await harness({ standin: { chainId: 999 } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toContain("999");
  } finally {
    await h.stop();
  }
});

test("missing relayer key: not ready, says which setting", async () => {
  const h = await harness({ env: { RELAYER_PRIVATE_KEY: "" } });
  try {
    expect(h.runtime.isReady()).toBe(false);
    expect(h.runtime.notReadyReason).toContain("RELAYER_PRIVATE_KEY");
  } finally {
    await h.stop();
  }
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd server && bun test test/runtime.test.ts`
Expected: FAIL with `Cannot find module '../src/runtime'`.

- [ ] **Step 4: Write the implementation**

`server/src/errors.ts`:
```ts
/** An error the API returns to its caller as `{ error: code, message }` with this HTTP status. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
```

`server/src/runtime.ts`:
```ts
import { createPublicClient, http, type Address } from "viem";
import { PaymentChain, TermsChain } from "./chain";
import { ConfigError, type Config, type HspMode } from "./config";
import { createDb, type Db } from "./db";
import { ApiError } from "./errors";
import { McpHspClient } from "./hsp/client";
import { Standin } from "./hsp/standin";
import type { ChainConfig, HspClient } from "./hsp/types";

export interface ApiConfig {
  termsChainId: number | null;
  termsContract: Address | null;
  paymentChainId: number | null;
  paymentContract: Address | null;
  token: Address | null;
  decimals: number | null;
  hspMode: HspMode;
  ready: boolean;
  notReadyReason: string | null;
}

export class Runtime {
  chainConfig: ChainConfig | null = null;
  payment: PaymentChain | null = null;
  terms: TermsChain | null = null;
  notReadyReason: string | null = "starting";
  private loop: ReturnType<typeof setInterval> | null = null;

  private constructor(
    readonly config: Config, readonly db: Db, readonly hsp: HspClient, readonly standin: Standin | null,
  ) {}

  /**
   * Builds the runtime. In standin mode with no HSP_URL, the stand-in is
   * mounted on this server and `selfUrl` must point at it.
   */
  static async create(config: Config, opts: { db?: Db; hsp?: HspClient; selfUrl?: string } = {}): Promise<Runtime> {
    const db = opts.db ?? (await createDb({ dataDir: config.pgliteDir ?? undefined }));
    let standin: Standin | null = null;
    if (config.hspMode === "standin" && !config.hspUrl && config.standin && config.payment) {
      const chainId = await createPublicClient({ transport: http(config.payment.rpcUrl) }).getChainId();
      standin = new Standin({ rpcUrl: config.payment.rpcUrl, chainId, token: config.standin.token, minterKey: config.standin.minterKey });
    }
    const hspUrl = config.hspUrl ?? (standin ? opts.selfUrl : null);
    if (!opts.hsp && !hspUrl) throw new ConfigError("HSP_URL is required (or STANDIN_TOKEN and STANDIN_MINTER_KEY in standin mode)");
    const hsp = opts.hsp ?? new McpHspClient(hspUrl!, config.merchantName, db);
    return new Runtime(config, db, hsp, standin);
  }

  private notReady(reason: string): false {
    this.notReadyReason = reason;
    return false;
  }

  /** One attempt to read HSP's chain config and wire up both chains. Never throws. */
  async loadChainConfigOnce(): Promise<boolean> {
    try {
      const cc = await this.hsp.getChainConfig();
      if (cc.decimals < 2) return this.notReady(`HSP token decimals ${cc.decimals} < 2`);
      const { payment, terms, relayerKey } = this.config;
      if (!payment || !terms || !relayerKey) {
        return this.notReady("PAYMENT_RPC_URL, PAYMENT_CONTRACT, TERMS_CHAIN_ID, TERMS_RPC_URL, TERMS_CONTRACT and RELAYER_PRIVATE_KEY are required");
      }
      const pc = new PaymentChain(cc.chainId, payment.rpcUrl, payment.contract, cc.token, cc.decimals, relayerKey);
      const rpcChainId = await pc.pub.getChainId();
      if (rpcChainId !== cc.chainId) return this.notReady(`PAYMENT_RPC_URL is chain ${rpcChainId}, but HSP pays on chain ${cc.chainId}`);
      this.chainConfig = cc;
      this.payment = pc;
      this.terms = new TermsChain(terms.chainId, terms.rpcUrl, terms.contract);
      this.notReadyReason = null;
      return true;
    } catch (e) {
      return this.notReady(`get_chain_config failed: ${(e as Error).message}`);
    }
  }

  /** Retries until ready, then stops. */
  startConfigLoop(ms = 10_000): void {
    const tick = async () => {
      if (this.isReady()) return;
      if ((await this.loadChainConfigOnce()) && this.loop) {
        clearInterval(this.loop);
        this.loop = null;
      }
    };
    this.loop = setInterval(() => void tick(), ms);
    void tick();
  }

  isReady(): boolean {
    return this.notReadyReason === null;
  }

  readyParts(): { cc: ChainConfig; payment: PaymentChain; terms: TermsChain } {
    if (!this.isReady() || !this.chainConfig || !this.payment || !this.terms) {
      throw new ApiError(503, "not_ready", this.notReadyReason ?? "not ready");
    }
    return { cc: this.chainConfig, payment: this.payment, terms: this.terms };
  }

  apiConfig(): ApiConfig {
    return {
      termsChainId: this.config.terms?.chainId ?? null,
      termsContract: this.config.terms?.contract ?? null,
      paymentChainId: this.chainConfig?.chainId ?? null,
      paymentContract: this.config.payment?.contract ?? null,
      token: this.chainConfig?.token ?? null,
      decimals: this.chainConfig?.decimals ?? null,
      hspMode: this.config.hspMode,
      ready: this.isReady(),
      notReadyReason: this.notReadyReason,
    };
  }

  stop(): void {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
  }
}
```

Replace `server/src/app.ts` with:
```ts
import { Hono, type MiddlewareHandler } from "hono";
import { ApiError } from "./errors";
import { outboundIp, type Fetcher } from "./ip";
import type { Runtime } from "./runtime";

export function createApp(deps: { fetcher?: Fetcher; runtime?: Runtime } = {}): Hono {
  const app = new Hono();
  const rt = deps.runtime;

  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({ error: e.code, message: e.message }, e.status as 400);
    console.error("[api]", e);
    return c.json({ error: "internal", message: "internal error" }, 500);
  });

  app.get("/api/ip", async (c) => {
    try {
      return c.json({ ip: await outboundIp(deps.fetcher) });
    } catch {
      return c.json({ error: "ip_lookup_failed" }, 502);
    }
  });

  app.get("/api/config", (c) =>
    rt ? c.json(rt.apiConfig()) : c.json({ ready: false, notReadyReason: "server is not configured" }, 503),
  );

  if (rt?.standin) {
    const standin = rt.standin;
    app.all("/hsp-standin/mcp", (c) => standin.handle(c.req.raw));
  }

  const requireReady: MiddlewareHandler = async (_c, next) => {
    if (!rt) throw new ApiError(503, "not_configured", "server is not configured");
    if (!rt.isReady()) throw new ApiError(503, "not_ready", rt.notReadyReason ?? "not ready");
    await next();
  };
  app.use("/i/*", requireReady);
  app.use("/knocks/*", requireReady);

  return app;
}
```

Replace `server/src/index.ts` with:
```ts
import { createApp } from "./app";
import { loadConfig } from "./config";
import { Runtime } from "./runtime";

const port = Number(process.env.PORT ?? 3000);

// Never exit on missing configuration: /api/ip must stay up (spec 3.2).
let runtime: Runtime | undefined;
try {
  runtime = await Runtime.create(loadConfig(process.env), { selfUrl: `http://127.0.0.1:${port}/hsp-standin/mcp` });
  runtime.startConfigLoop();
} catch (e) {
  console.error("[startup] running without knock routes:", (e as Error).message);
}

const app = createApp({ runtime });

export default { port, fetch: app.fetch };
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test`
Expected: all pass (ip 4, config 4, db 1, standin 6, hspClient 4, chain 2, runtime 6).

- [ ] **Step 6: Check the real entry point by hand**

Run: `cd server && (PORT=3999 bun src/index.ts > /tmp/ak-plain.log 2>&1 &) && sleep 1 && curl -s localhost:3999/api/config; echo; curl -s -o /dev/null -w "%{http_code}\n" localhost:3999/api/ip; pkill -f "bun src/index.ts"`
Expected: `{"ready":false,"notReadyReason":"server is not configured"}` then `200`. The log says `running without knock routes: HSP_MODE must be 'standin' or 'live'; HSP_MERCHANT_NAME is required`.

Run: `cd server && (PORT=3999 HSP_MODE=live HSP_MERCHANT_NAME=onchaintom bun src/index.ts > /tmp/ak-live.log 2>&1 &) && sleep 3 && curl -s localhost:3999/api/config; echo; pkill -f "bun src/index.ts"`
Expected: JSON with `"hspMode":"live","ready":false` and a `notReadyReason` that starts with `get_chain_config failed` (this Mac's IP is not allowlisted by HSP).

- [ ] **Step 7: Commit**

```bash
git add server
git commit -m "feat(server): runtime readiness, /api/config, startup that never exits"
```

---

### Task 7: Terms, starting a knock, and reading one

**Files:**
- Create: `server/src/knocks/token.ts`, `server/src/knocks/service.ts`, `server/src/routes/knocks.ts`
- Modify: `server/src/app.ts` (mount the routes)
- Test: `server/test/knocks.test.ts`

**Interfaces:**
- Consumes: `Runtime.readyParts()` (Task 6); `transition` (Task 2); `HspClient` (Task 3); shared knock math (Task 1).
- Produces: `newKnockToken(): { token: string; hash: string }`, `hashKnockToken(token)`, `tokenMatches(token, hash)`, `bearerToken(header)`; `parseAddress(v, field): Address`; `class KnockService` with `terms(owner)`, `create({ owner, message, payer, ip })`, `get(id, authHeader?)`, `listDelivered(owner: Address): Promise<Knock[]>` (Plan 3 uses it for `/inbox`), and (Task 8) `finalize`, `submit`, `requote`; `mountKnockRoutes(app, rt)`.
- HTTP: `GET /i/:owner/terms`; `POST /i/:owner/knocks` → `201` with `{ knockId, state, owner, payer, token, amount, replyWindow, messageHash, nonce, depositAddress, contract, chainId, eip712, tokenTotalRaw, quoteExpiresAt, hspMode, knockToken }`; `GET /knocks/:id`.

- [ ] **Step 1: Write the failing tests**

`server/test/knocks.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createPublicClient, http } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi, knockIdOf, messageHash } from "@agent-knock/shared";
import { KnockService } from "../src/knocks/service";
import { bearer, harness, json, knockRow, startKnock, type Harness } from "./harness";

setDefaultTimeout(60_000);

describe("with one harness", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(async () => { await h?.stop(); });

  test("GET /i/:owner/terms reads the terms chain", async () => {
    const r = await h.request(`/i/${h.owner.address}/terms`);
    expect(await r.json()).toMatchObject({
      owner: h.owner.address, amountUsd: "100", replyWindow: "300", active: true,
      paymentChainId: 31337, paymentContract: h.fx.bond, token: h.fx.token, decimals: 6, hspMode: "standin",
    });
  });

  test("starting a knock: one order, one quote, and every value the sender needs to check", async () => {
    const before = h.standin.calls.filter((c) => c.tool === "create_order").length;
    const message = "  Hello 👋 owner  ";
    const { res, body } = await startKnock(h, message);
    expect(res.status).toBe(201);
    expect(body).toMatchObject({
      state: "quoted", owner: h.owner.address, payer: h.payer.address, token: h.fx.token,
      amount: "1000000", replyWindow: "300", messageHash: messageHash(message), contract: h.fx.bond,
      chainId: 31337, tokenTotalRaw: "1000000", hspMode: "standin",
    });
    expect(body.knockToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(knockIdOf({ ...body, amount: BigInt(body.amount), replyWindow: BigInt(body.replyWindow) })).toBe(body.knockId);
    const pub = createPublicClient({ chain: foundry, transport: http(h.anvil.rpcUrl) });
    const dep = await pub.readContract({ address: h.fx.bond, abi: knockBondAbi, functionName: "depositAddress", args: [body.knockId] });
    expect(body.depositAddress).toBe(dep);
    expect(body.eip712.message.to).toBe(dep);
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(before + 1);
    const row = await knockRow(h, body.knockId);
    expect(row.message).toBe(message);
    expect(row.knockTokenHash).not.toBe(body.knockToken);
    expect(row.cartExpiry.getTime() - row.createdAt.getTime()).toBeGreaterThan(29 * 60_000);
  });

  test("a lowercase owner is normalised; a malformed one is 400", async () => {
    const ok = await h.request(`/i/${h.owner.address.toLowerCase()}/terms`);
    expect((await ok.json()).owner).toBe(h.owner.address);
    const bad = await h.request(`/i/0x1234/knocks`, json({ message: "hi", payer: h.payer.address }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_owner" });
    const badPayer = await h.request(`/i/${h.owner.address}/knocks`, json({ message: "hi", payer: "nope" }));
    expect(await badPayer.json()).toMatchObject({ error: "invalid_payer" });
  });

  test("2,000 emoji are accepted; 2,001 code points are refused; empty is refused", async () => {
    expect((await startKnock(h, "👋".repeat(2000), "203.0.113.10")).res.status).toBe(201);
    const long = await startKnock(h, "a".repeat(2001), "203.0.113.10");
    expect(long.res.status).toBe(400);
    expect(long.body.error).toBe("message_too_long");
    expect((await startKnock(h, "", "203.0.113.10")).body.error).toBe("invalid_message");
  });

  test("GET /knocks/:id without a token shows state only; with it, more; a wrong token is 401", async () => {
    const { body } = await startKnock(h, "status please", "203.0.113.11");
    const pub = await (await h.request(`/knocks/${body.knockId}`)).json();
    expect(pub).toMatchObject({ knockId: body.knockId, state: "quoted", hspMode: "standin" });
    expect(pub).not.toHaveProperty("statusReason");
    expect(pub).not.toHaveProperty("tokenTotalRaw");
    expect(pub).not.toHaveProperty("replyText");
    const priv = await (await h.request(`/knocks/${body.knockId}`, { headers: bearer(body.knockToken) })).json();
    expect(priv).toMatchObject({ tokenTotalRaw: "1000000", replyText: null });
    expect((await h.request(`/knocks/${body.knockId}`, { headers: bearer("wrong") })).status).toBe(401);
    expect((await h.request(`/knocks/0x${"00".repeat(32)}`)).status).toBe(404);
  });

  test("listDelivered shows nothing before payment-safe and open", async () => {
    const { body } = await startKnock(h, "secret until paid", "203.0.113.12");
    const svc = new KnockService(h.runtime);
    const delivered = await svc.listDelivered(h.owner.address);
    expect(delivered.map((k) => k.id)).not.toContain(body.knockId);
  });

  test("create_order fails: the knock is failed and no second order is made", async () => {
    const before = h.standin.calls.filter((c) => c.tool === "create_order").length;
    h.standin.failNext("create_order", 50300, "busy");
    const { res, body } = await startKnock(h, "unlucky", "203.0.113.13");
    expect(res.status).toBe(502);
    expect(body.error).toBe("hsp_error");
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(before + 1);
    const failed = (await h.db.query.knocks.findMany()).filter((k) => k.message === "unlucky");
    expect(failed.map((k) => k.state)).toEqual(["failed"]);
  });
});

test("inactive terms are refused with 409", async () => {
  const h = await harness({ terms: { amountUsd: 100n, replyWindow: 300n, active: false } });
  try {
    expect((await startKnock(h)).body).toMatchObject({ error: "terms_inactive" });
  } finally {
    await h.stop();
  }
});

test("a quote below the deposit floor cancels the knock", async () => {
  const h = await harness({ standin: { feeRaw: -1n } });
  try {
    const { res, body } = await startKnock(h);
    expect(res.status).toBe(422);
    expect(body.error).toBe("quote_below_floor");
    expect((await h.db.query.knocks.findMany()).map((k) => k.state)).toEqual(["failed"]);
  } finally {
    await h.stop();
  }
});

test("rate limits per IP and per inbox", async () => {
  const h = await harness({ env: { RATE_IP_PER_HOUR: "2", RATE_INBOX_PER_HOUR: "3" } });
  try {
    expect((await startKnock(h, "1", "192.0.2.1")).res.status).toBe(201);
    expect((await startKnock(h, "2", "192.0.2.1")).res.status).toBe(201);
    const third = await startKnock(h, "3", "192.0.2.1");
    expect(third.res.status).toBe(429);
    expect((await startKnock(h, "4", "192.0.2.2")).res.status).toBe(201);
    expect((await startKnock(h, "5", "192.0.2.3")).res.status).toBe(429); // inbox limit 3
  } finally {
    await h.stop();
  }
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/knocks.test.ts`
Expected: FAIL with `Cannot find module '../src/knocks/service'`.

- [ ] **Step 3: Write the knock token helpers**

`server/src/knocks/token.ts`:
```ts
import { createHash, timingSafeEqual } from "node:crypto";

/** 32 random bytes, base64url. Only the SHA-256 is stored. */
export function newKnockToken(): { token: string; hash: string } {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  return { token, hash: hashKnockToken(token) };
}

export function hashKnockToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function tokenMatches(token: string, hash: string): boolean {
  const a = Buffer.from(hashKnockToken(token), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bearerToken(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1]! : null;
}
```

- [ ] **Step 4: Write the service (create, terms, get, listDelivered)**

`server/src/knocks/service.ts`:
```ts
import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { getAddress, isAddress, type Address } from "viem";
import {
  MAX_MESSAGE_CHARS, depositAddress, faceAmount, knockIdOf, messageHash, messageLength, randomBytes32,
} from "@agent-knock/shared";
import { DELIVERED_STATES, knocks, type Knock, type KnockState } from "../db/schema";
import { transition } from "../db/transition";
import { ApiError } from "../errors";
import { serializePrepared, type PreparedPayment } from "../hsp/types";
import type { Runtime } from "../runtime";
import { bearerToken, newKnockToken, tokenMatches } from "./token";

export function parseAddress(v: unknown, field: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) {
    throw new ApiError(400, `invalid_${field}`, `${field} must be an address`);
  }
  return getAddress(v);
}

export class KnockService {
  constructor(protected rt: Runtime) {}

  protected get db() {
    return this.rt.db;
  }

  async terms(ownerParam: string) {
    const { cc, payment, terms } = this.rt.readyParts();
    const owner = parseAddress(ownerParam, "owner");
    const t = await terms.termsOf(owner);
    return {
      owner, amountUsd: t.amountUsd.toString(), replyWindow: t.replyWindow.toString(), active: t.active,
      termsChainId: terms.chainId, termsContract: terms.contract,
      paymentChainId: payment.chainId, paymentContract: payment.contract,
      token: cc.token, decimals: cc.decimals, hspMode: this.rt.config.hspMode,
    };
  }

  async create(input: { owner: string; message: unknown; payer: unknown; ip: string }) {
    const { cc, payment, terms } = this.rt.readyParts();
    const owner = parseAddress(input.owner, "owner");
    const payer = parseAddress(input.payer, "payer");
    const message = input.message;
    if (typeof message !== "string" || message.length === 0) {
      throw new ApiError(400, "invalid_message", "message must be a non-empty string");
    }
    if (messageLength(message) > MAX_MESSAGE_CHARS) {
      throw new ApiError(400, "message_too_long", `message is longer than ${MAX_MESSAGE_CHARS} characters`);
    }
    await this.checkRateLimits(input.ip, owner);

    const t = await terms.termsOf(owner);
    if (!t.active) throw new ApiError(409, "terms_inactive", "this inbox has no active terms");

    const amount = faceAmount(t.amountUsd, cc.decimals);
    const nonce = randomBytes32();
    const mh = messageHash(message);
    const knockId = knockIdOf({ owner, payer, token: cc.token, amount, replyWindow: t.replyWindow, messageHash: mh, nonce });
    const dep = depositAddress(payment.contract, await payment.vaultCodeHash(), knockId);
    const { token, hash } = newKnockToken();
    const cartExpiry = new Date(Date.now() + this.rt.config.cartTtlMs);

    // The row exists before HSP hears of it, so create_order is never sent twice for one knock ID.
    await this.db.insert(knocks).values({
      id: knockId, owner, payer, token: cc.token, message, messageHash: mh, amount: amount.toString(),
      replyWindow: t.replyWindow.toString(), nonce, depositAddress: dep, state: "created", ip: input.ip,
      knockTokenHash: hash, cartExpiry,
    });

    let flowId: string;
    try {
      const order = await this.rt.hsp.createOrder(
        { knockId, payTo: dep, amountUsdCents: t.amountUsd, cartExpiry, chain: cc }, { knockId },
      );
      flowId = order.flowId;
      await this.db.update(knocks).set({ flowId: order.flowId, paymentRequestId: order.paymentRequestId }).where(eq(knocks.id, knockId));
    } catch (e) {
      await this.fail(knockId, `create_order failed: ${(e as Error).message}`);
      throw new ApiError(502, "hsp_error", "HSP did not create the order; start a new knock");
    }

    const row = await this.quote(knockId, flowId, payer, amount, ["created"]);
    return { ...this.startView(row), knockToken: token };
  }

  /** prepare_payment, check the total against the floor, store the quote, set `quoted`. */
  protected async quote(id: string, flowId: string, payer: Address, amount: bigint, from: KnockState[]): Promise<Knock> {
    const { cc } = this.rt.readyParts();
    let p: PreparedPayment;
    try {
      p = await this.rt.hsp.preparePayment({ flowId, payer, protocol: cc.protocol }, { knockId: id });
    } catch (e) {
      await this.fail(id, `prepare_payment failed: ${(e as Error).message}`);
      throw new ApiError(502, "hsp_error", "HSP did not prepare the payment; start a new knock");
    }
    if (p.tokenTotalRaw < amount) {
      await this.fail(id, `HSP quoted ${p.tokenTotalRaw}, below the deposit floor ${amount}`);
      throw new ApiError(422, "quote_below_floor", "HSP quoted less than the deposit; this knock is cancelled");
    }
    const row = await transition(this.db, id, from, "quoted", {
      eip712: p.eip712, tokenTotalRaw: p.tokenTotalRaw.toString(), quoteExpiresAt: p.quoteExpiresAt,
      prepared: serializePrepared(p), paymentMandateJson: null,
    });
    if (!row) throw new ApiError(409, "bad_state", "the knock changed state while it was being quoted");
    return row;
  }

  protected startView(k: Knock) {
    const payment = this.rt.payment!;
    return {
      knockId: k.id, state: k.state, owner: k.owner, payer: k.payer, token: k.token, amount: k.amount,
      replyWindow: k.replyWindow, messageHash: k.messageHash, nonce: k.nonce, depositAddress: k.depositAddress,
      contract: payment.contract, chainId: payment.chainId, eip712: k.eip712, tokenTotalRaw: k.tokenTotalRaw,
      quoteExpiresAt: k.quoteExpiresAt?.toISOString() ?? null, hspMode: this.rt.config.hspMode,
    };
  }

  protected async fail(id: string, reason: string) {
    await this.db.update(knocks).set({ state: "failed", statusReason: reason }).where(eq(knocks.id, id));
  }

  private async checkRateLimits(ip: string, owner: Address) {
    const since = new Date(Date.now() - 3_600_000);
    const count = async (cond: SQL) =>
      (await this.db.select({ n: sql<number>`count(*)::int` }).from(knocks).where(and(cond, gt(knocks.createdAt, since))))[0]!.n;
    if ((await count(eq(knocks.ip, ip))) >= this.rt.config.rateIpPerHour) {
      throw new ApiError(429, "rate_limited", "too many knocks from this address; try again later");
    }
    if ((await count(eq(knocks.owner, owner))) >= this.rt.config.rateInboxPerHour) {
      throw new ApiError(429, "rate_limited", "this inbox has had too many knocks; try again later");
    }
  }

  protected async find(id: string): Promise<Knock> {
    const [row] = await this.db.select().from(knocks).where(eq(knocks.id, id));
    if (!row) throw new ApiError(404, "not_found", "no such knock");
    return row;
  }

  protected async authed(id: string, header: string | undefined): Promise<Knock> {
    const token = bearerToken(header);
    if (!token) throw new ApiError(401, "unauthorized", "send the knock token as 'Authorization: Bearer <token>'");
    const row = await this.find(id);
    if (!tokenMatches(token, row.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");
    return row;
  }

  async get(id: string, header: string | undefined) {
    const row = await this.find(id);
    const pub = {
      knockId: row.id, state: row.state, owner: row.owner, depositAddress: row.depositAddress,
      replyBy: row.replyBy, hspStatus: row.hspStatus, hspMode: this.rt.config.hspMode,
    };
    const token = bearerToken(header);
    if (!token) return pub;
    if (!tokenMatches(token, row.knockTokenHash)) throw new ApiError(401, "unauthorized", "wrong knock token");
    const replied = row.state === "replied";
    return {
      ...pub, statusReason: row.statusReason, attributionVerified: row.attributionVerified, paymentTx: row.paymentTx,
      tokenTotalRaw: row.tokenTotalRaw, quoteExpiresAt: row.quoteExpiresAt?.toISOString() ?? null,
      replyText: replied ? row.replyText : null, repliedBy: replied ? row.repliedBy : null,
    };
  }

  /** Knocks the owner may see: opened on-chain. Messages of other knocks never leave the database. */
  async listDelivered(owner: Address): Promise<Knock[]> {
    return this.db.select().from(knocks)
      .where(and(eq(knocks.owner, owner), inArray(knocks.state, DELIVERED_STATES)))
      .orderBy(desc(knocks.createdAt));
  }
}
```

- [ ] **Step 5: Write the routes and mount them**

`server/src/routes/knocks.ts`:
```ts
import type { Context, Hono } from "hono";
import { ApiError } from "../errors";
import { KnockService } from "../knocks/service";
import type { Runtime } from "../runtime";

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" ? (b as Record<string, unknown>) : {};
  } catch {
    throw new ApiError(400, "invalid_json", "the body must be JSON");
  }
}

export function mountKnockRoutes(app: Hono, rt: Runtime, svc = new KnockService(rt)): KnockService {
  const ip = (c: Context) => c.req.header("fly-client-ip") ?? "local";
  const auth = (c: Context) => c.req.header("authorization");

  app.get("/i/:owner/terms", async (c) => c.json(await svc.terms(c.req.param("owner"))));

  app.post("/i/:owner/knocks", async (c) => {
    const b = await body(c);
    return c.json(await svc.create({ owner: c.req.param("owner"), message: b.message, payer: b.payer, ip: ip(c) }), 201);
  });

  app.get("/knocks/:id", async (c) => c.json(await svc.get(c.req.param("id"), auth(c))));

  return svc;
}
```

In `server/src/app.ts`, add the import `import { mountKnockRoutes } from "./routes/knocks";` and, directly after the two `app.use(...)` lines, add:
```ts
  if (rt) mountKnockRoutes(app, rt);
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `cd server && bun test test/knocks.test.ts`
Expected: 10 pass.

Run: `cd server && bun test`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add server
git commit -m "feat(server): terms, start a knock with one HSP order, read a knock with its token"
```

---

### Task 8: Finalize, submit and requote

**Files:**
- Modify: `server/src/knocks/service.ts` (add three methods)
- Modify: `server/src/routes/knocks.ts` (add three routes)
- Test: `server/test/flow.test.ts`

**Interfaces:**
- Consumes: `KnockService` internals (Task 7); `deserializePrepared`, `isQuoteExpired` (Task 3).
- Produces: `KnockService.finalize(id, authHeader, body: { signature?: unknown })` → `{ knockId, state: "finalized", summary }`; `KnockService.submit(id, authHeader)` → `{ knockId, state, hspStatus }`; `KnockService.requote(id, authHeader)` → the start view (no `knockToken`). HTTP: `POST /knocks/:id/finalize|submit|requote`. Error codes: `401 unauthorized`, `409 requote_required`, `409 bad_state`, `409 cart_expired`, `400 invalid_signature`, `502 hsp_error`.

- [ ] **Step 1: Write the failing tests**

`server/test/flow.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { knocks } from "../src/db/schema";
import { bearer, harness, json, knockRow, signQuote, startKnock, type Harness } from "./harness";

setDefaultTimeout(60_000);

let h: Harness;
let ip = 0;
beforeAll(async () => { h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } }); });
afterAll(async () => { await h?.stop(); });

const start = async () => (await startKnock(h, `knock ${++ip}`, `198.51.100.${ip}`)).body;
const post = (id: string, action: string, token: string | null, body: unknown = {}) =>
  h.request(`/knocks/${id}/${action}`, json(body, token ? bearer(token) : {}));
const calls = (tool: string) => h.standin.calls.filter((c) => c.tool === tool).length;

test("finalize then submit", async () => {
  const k = await start();
  const fin = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  expect(fin.status).toBe(200);
  expect(await fin.json()).toMatchObject({ state: "finalized" });
  const sub = await post(k.knockId, "submit", k.knockToken);
  expect(await sub.json()).toMatchObject({ state: "submitted", hspStatus: "payment-submitted" });
  expect((await knockRow(h, k.knockId)).paymentMandateJson).not.toBeNull();
});

test("missing or wrong token is 401 on finalize, submit and requote", async () => {
  const k = await start();
  for (const action of ["finalize", "submit", "requote"]) {
    expect((await post(k.knockId, action, null)).status).toBe(401);
    expect((await post(k.knockId, action, "not-the-token")).status).toBe(401);
  }
});

test("submit twice makes one submit_payment call", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  const before = calls("submit_payment");
  await post(k.knockId, "submit", k.knockToken);
  const again = await post(k.knockId, "submit", k.knockToken);
  expect(again.status).toBe(200);
  expect(await again.json()).toMatchObject({ state: "submitted" });
  expect(calls("submit_payment")).toBe(before + 1);
});

test("requote after submit is refused", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  await post(k.knockId, "submit", k.knockToken);
  const r = await post(k.knockId, "requote", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "bad_state" });
});

test("an expired quote (server clock) needs a requote; HSP is not called", async () => {
  const k = await start();
  await h.db.update(knocks).set({ quoteExpiresAt: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const before = calls("finalize_payment");
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect(calls("finalize_payment")).toBe(before);
});

test("Gateway code 30043 forces a new quote and a new signature", async () => {
  const k = await start();
  const oldSig = await signQuote(h, k);
  h.standin.failNext("finalize_payment", 30043, "quote expired");
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: oldSig });
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");

  const rq = await post(k.knockId, "requote", k.knockToken);
  expect(rq.status).toBe(200);
  const fresh = await rq.json();
  expect(fresh.knockId).toBe(k.knockId);
  expect(fresh.depositAddress).toBe(k.depositAddress);
  expect(fresh.eip712.message.nonce).not.toBe(k.eip712.message.nonce);

  const reuse = await post(k.knockId, "finalize", k.knockToken, { signature: oldSig });
  expect(reuse.status).toBe(502); // the stand-in refuses a signature for the old quote
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");
  const ok = await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, fresh) });
  expect(ok.status).toBe(200);
});

test("a quote that expires between finalize and submit needs a requote", async () => {
  const k = await start();
  await post(k.knockId, "finalize", k.knockToken, { signature: await signQuote(h, k) });
  await h.db.update(knocks).set({ quoteExpiresAt: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const before = calls("submit_payment");
  const r = await post(k.knockId, "submit", k.knockToken);
  expect(await r.json()).toMatchObject({ error: "requote_required" });
  expect(calls("submit_payment")).toBe(before);
  const row = await knockRow(h, k.knockId);
  expect(row.state).toBe("quoted");
  expect(row.paymentMandateJson).toBeNull();
});

test("requote after cart expiry fails the knock", async () => {
  const k = await start();
  await h.db.update(knocks).set({ cartExpiry: new Date(Date.now() - 1000) }).where(eq(knocks.id, k.knockId));
  const r = await post(k.knockId, "requote", k.knockToken);
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ error: "cart_expired" });
  expect((await knockRow(h, k.knockId)).state).toBe("failed");
});

test("a malformed signature is 400 and changes nothing", async () => {
  const k = await start();
  const r = await post(k.knockId, "finalize", k.knockToken, { signature: "hello" });
  expect(r.status).toBe(400);
  expect((await knockRow(h, k.knockId)).state).toBe("quoted");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/flow.test.ts`
Expected: FAIL; the first test gets `404` from `POST /knocks/:id/finalize` (no route yet).

- [ ] **Step 3: Add the methods to `KnockService`**

In `server/src/knocks/service.ts`, change the import line `import { serializePrepared, type PreparedPayment } from "../hsp/types";` to:
```ts
import { deserializePrepared, isQuoteExpired, serializePrepared, type PreparedPayment } from "../hsp/types";
```
add `isHex` to the `viem` import, and add these members inside the class, after `create`:
```ts
  private static requoteRequired() {
    return new ApiError(409, "requote_required", "the quote expired; call requote, then sign and finalize again");
  }

  private static badState(state: string, action: string) {
    return new ApiError(409, "bad_state", `cannot ${action} a knock in state ${state}`);
  }

  async finalize(id: string, header: string | undefined, b: { signature?: unknown }) {
    const row = await this.authed(id, header);
    const signature = b.signature;
    if (typeof signature !== "string" || !isHex(signature) || signature.length < 132) {
      throw new ApiError(400, "invalid_signature", "signature must be a 65-byte hex string");
    }
    if (row.state !== "quoted") throw KnockService.badState(row.state, "finalize");
    if (!row.prepared || !row.quoteExpiresAt || row.quoteExpiresAt.getTime() <= Date.now()) {
      throw KnockService.requoteRequired();
    }
    const moved = await transition(this.db, id, ["quoted"], "finalized");
    if (!moved) throw KnockService.badState(row.state, "finalize");
    try {
      const f = await this.rt.hsp.finalizePayment({ signature, prepared: deserializePrepared(row.prepared) }, { knockId: id });
      await this.db.update(knocks).set({ paymentMandateJson: f.paymentMandateJson }).where(eq(knocks.id, id));
      return { knockId: id, state: "finalized" as const, summary: f.summary };
    } catch (e) {
      await transition(this.db, id, ["finalized"], "quoted");
      if (isQuoteExpired(e)) throw KnockService.requoteRequired();
      throw new ApiError(502, "hsp_error", `HSP refused finalize: ${(e as Error).message}`);
    }
  }

  async submit(id: string, header: string | undefined) {
    const row = await this.authed(id, header);
    if (["submitted", "held", "replied", "junked", "expired", "refunded_short"].includes(row.state)) {
      return { knockId: id, state: row.state, hspStatus: row.hspStatus };
    }
    if (row.state !== "finalized") throw KnockService.badState(row.state, "submit");
    if (!row.quoteExpiresAt || row.quoteExpiresAt.getTime() <= Date.now()) {
      await transition(this.db, id, ["finalized"], "quoted", { paymentMandateJson: null });
      throw KnockService.requoteRequired();
    }
    const moved = await transition(this.db, id, ["finalized"], "submitted");
    if (!moved) {
      const cur = await this.find(id);
      if (cur.state === "submitted") return { knockId: id, state: cur.state, hspStatus: cur.hspStatus };
      throw KnockService.badState(cur.state, "submit");
    }
    try {
      const s = await this.rt.hsp.submitPayment({ paymentMandateJson: row.paymentMandateJson! }, { knockId: id });
      await this.db.update(knocks).set({ hspStatus: s.status }).where(eq(knocks.id, id));
      return { knockId: id, state: "submitted" as const, hspStatus: s.status };
    } catch (e) {
      if (isQuoteExpired(e)) {
        await transition(this.db, id, ["submitted"], "quoted", { paymentMandateJson: null });
        throw KnockService.requoteRequired();
      }
      // Unclear outcome: ask about the existing payment. Never a new order.
      try {
        const q = await this.rt.hsp.queryPayment({ flowId: row.flowId! }, { knockId: id });
        await this.db.update(knocks).set({ hspStatus: q.status }).where(eq(knocks.id, id));
        return { knockId: id, state: "submitted" as const, hspStatus: q.status };
      } catch {
        return { knockId: id, state: "submitted" as const, hspStatus: null };
      }
    }
  }

  async requote(id: string, header: string | undefined) {
    const row = await this.authed(id, header);
    if (row.state !== "quoted" && row.state !== "finalized") throw KnockService.badState(row.state, "requote");
    if (row.cartExpiry.getTime() <= Date.now()) {
      await transition(this.db, id, ["quoted", "finalized"], "failed", { statusReason: "cart expired" });
      throw new ApiError(409, "cart_expired", "the order expired; start a new knock");
    }
    // Clear the old quote first, so nothing can finalize or submit it while HSP prepares a new one.
    const cleared = await transition(this.db, id, ["quoted", "finalized"], "quoted", {
      paymentMandateJson: null, quoteExpiresAt: null, prepared: null, eip712: null, tokenTotalRaw: null,
    });
    if (!cleared) throw KnockService.badState(row.state, "requote");
    const fresh = await this.quote(id, row.flowId!, getAddress(row.payer), BigInt(row.amount), ["quoted"]);
    return this.startView(fresh);
  }
```

- [ ] **Step 4: Add the routes**

In `server/src/routes/knocks.ts`, before `return svc;`, add:
```ts
  app.post("/knocks/:id/finalize", async (c) => c.json(await svc.finalize(c.req.param("id"), auth(c), await body(c))));
  app.post("/knocks/:id/submit", async (c) => c.json(await svc.submit(c.req.param("id"), auth(c))));
  app.post("/knocks/:id/requote", async (c) => c.json(await svc.requote(c.req.param("id"), auth(c))));
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test test/flow.test.ts`
Expected: 9 pass.

Run: `cd server && bun test`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add server
git commit -m "feat(server): finalize, submit and requote as guarded transitions"
```

---

### Task 9: The poller and the sweeper

**Files:**
- Create: `server/src/jobs/index.ts`
- Modify: `server/src/runtime.ts` (own a `Jobs`, start and stop it), `server/src/index.ts` (start the jobs)
- Test: `server/test/jobs.test.ts`

**Interfaces:**
- Consumes: `Runtime` (Task 6); `PaymentChain`, `KnockChainState` (Task 5); `transition` (Task 2).
- Produces: `interface JobHooks { onDelivered?: (knockId: string) => Promise<void> }` (Plan 3 runs the receiving agent here); `class Jobs { start(); stop(); setHooks(h: JobHooks); pollOnce(): Promise<number>; sweepOnce(): Promise<number> }`; `Runtime.jobs: Jobs`; `Runtime.startJobs(): void`.

- [ ] **Step 1: Write the failing tests**

`server/test/jobs.test.ts`:
```ts
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createTestClient, createWalletClient, erc20Abi, http, keccak256, toBytes, type Hex } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi, knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { KnockService } from "../src/knocks/service";
import { bearer, harness, knockRow, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(90_000);

const HIGH_LIMITS = { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" };
let n = 0;
const msg = () => `job knock ${++n}`;
const relayerTxs = (h: Harness) => h.pub.getTransactionCount({ address: h.relayer.address });
const payerBalance = (h: Harness) =>
  h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
const paramsOf = async (h: Harness, id: string) => {
  const r = await knockRow(h, id);
  return [r.owner, r.payer, r.token, BigInt(r.amount), BigInt(r.replyWindow), r.messageHash, r.nonce] as const;
};

describe("poller", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness({ env: HIGH_LIMITS }); });
  afterAll(async () => { await h?.stop(); });

  test("payment-safe: opens the deposit, stores replyBy and the received amount, delivers", async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.jobs.pollOnce();
    const row = await knockRow(h, k.knockId);
    expect(row).toMatchObject({ state: "held", amount: "1000000", attributionVerified: true, hspStatus: "payment-safe" });
    const now = (await h.pub.getBlock()).timestamp;
    expect(BigInt(row.replyBy!)).toBeGreaterThan(now);
    expect(BigInt(row.replyBy!)).toBeLessThanOrEqual(now + 300n);
    const delivered = await new KnockService(h.runtime).listDelivered(h.owner.address);
    expect(delivered.map((x) => x.id)).toContain(k.knockId);
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s.state).toBe("held");
  });

  test("payment-timeout keeps polling the same payment; no new order", async () => {
    let flow = "";
    const k = await submittedKnock(h, msg(), (f) => { flow = f; h.standin.setStatus(f, "payment-timeout"); });
    const orders = h.standin.calls.filter((c) => c.tool === "create_order").length;
    await h.runtime.jobs.pollOnce();
    expect(await knockRow(h, k.knockId)).toMatchObject({ state: "submitted", hspStatus: "payment-timeout" });
    expect(h.standin.calls.filter((c) => c.tool === "create_order").length).toBe(orders);
    h.standin.setStatus(flow, "payment-safe");
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held");
  });

  test("payment-failed: the knock fails and the sender sees status_reason", async () => {
    const k = await submittedKnock(h, msg(), (f) => h.standin.setStatus(f, "payment-failed", "insufficient balance"));
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("failed");
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s.statusReason).toBe("insufficient balance");
  });

  test("a short deposit is refunded with refundShort", async () => {
    const before = await payerBalance(h);
    const k = await submittedKnock(h, msg(), (f) => h.standin.deliverAmount(f, 400_000n));
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("refunded_short");
    expect((await payerBalance(h)) - before).toBe(400_000n);
  });

  test("payment-safe with a zero balance sends no transaction", async () => {
    const k = await submittedKnock(h, msg(), (f) => h.standin.deliverAmount(f, 0n));
    const before = await relayerTxs(h);
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("submitted");
    expect(await relayerTxs(h)).toBe(before);
  });

  test("already Held on-chain (a crash after open): no second open", async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.payment!.send("open", await paramsOf(h, k.knockId));
    const before = await relayerTxs(h);
    await h.runtime.jobs.pollOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held");
    expect(await relayerTxs(h)).toBe(before);
  });

  test("two ticks at once open a knock once", async () => {
    const k = await submittedKnock(h, msg());
    const before = await relayerTxs(h);
    await Promise.all([h.runtime.jobs.pollOnce(), h.runtime.jobs.pollOnce()]);
    expect((await knockRow(h, k.knockId)).state).toBe("held");
    expect(await relayerTxs(h)).toBe(before + 1);
  });
});

describe("sweeper", () => {
  let h: Harness;
  beforeAll(async () => { h = await harness({ env: HIGH_LIMITS }); });
  afterAll(async () => { await h?.stop(); });

  const held = async () => {
    const k = await submittedKnock(h, msg());
    await h.runtime.jobs.pollOnce();
    return k;
  };
  const ownerWallet = () => createWalletClient({ account: h.owner, chain: foundry, transport: http(h.anvil.rpcUrl) });

  test("an owner's reply on-chain is synced as replied, with who replied", async () => {
    const k = await held();
    const hash = await ownerWallet().writeContract({
      address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [k.knockId, keccak256(toBytes("thanks"))],
    });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();
    expect(await knockRow(h, k.knockId)).toMatchObject({ state: "replied", repliedBy: h.owner.address, replyHash: keccak256(toBytes("thanks")) });
    const s = await (await h.request(`/knocks/${k.knockId}`, { headers: bearer(k.knockToken) })).json();
    expect(s).toMatchObject({ state: "replied", repliedBy: h.owner.address, replyText: null });
  });

  test("a junk on-chain is synced as junked", async () => {
    const k = await held();
    const sig = await h.owner.signTypedData({
      domain: knockBondDomain(31337, h.fx.bond), types: knockBondTypes, primaryType: "Junk", message: { knockId: k.knockId as Hex },
    });
    const hash = await ownerWallet().writeContract({ address: h.fx.bond, abi: knockBondAbi, functionName: "junkBySig", args: [k.knockId, sig] });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("junked");
  });

  test("past replyBy by block time: expire refunds the payer", async () => {
    const k = await held();
    const before = await payerBalance(h);
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("held"); // not yet past replyBy
    const t = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
    await t.increaseTime({ seconds: 301 });
    await t.mine({ blocks: 1 });
    await h.runtime.jobs.sweepOnce();
    expect((await knockRow(h, k.knockId)).state).toBe("expired");
    expect((await payerBalance(h)) - before).toBe(1_000_000n);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd server && bun test test/jobs.test.ts`
Expected: FAIL with `TypeError: undefined is not an object (evaluating 'h.runtime.jobs.pollOnce')` (or similar: `jobs` does not exist).

- [ ] **Step 3: Write the jobs**

`server/src/jobs/index.ts`:
```ts
import { eq } from "drizzle-orm";
import type { Address, Hex } from "viem";
import { KnockChainState } from "../chain";
import { knocks, type Knock } from "../db/schema";
import { transition } from "../db/transition";
import type { Runtime } from "../runtime";

export interface JobHooks {
  /** Called once after a knock becomes `held`. Plan 3 runs the receiving agent here. */
  onDelivered?: (knockId: string) => Promise<void>;
}

/**
 * Poller (every POLL_MS) and sweeper (every SWEEP_MS). Both work from the
 * database and read on-chain state before every transaction, so a restart or
 * an overlapping tick cannot open or expire a knock twice.
 */
export class Jobs {
  private polling = false;
  private sweeping = false;
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(private rt: Runtime, private hooks: JobHooks = {}) {}

  setHooks(h: JobHooks) {
    this.hooks = h;
  }

  start() {
    this.stop();
    this.timers.push(
      setInterval(() => void this.pollOnce(), this.rt.config.pollMs),
      setInterval(() => void this.sweepOnce(), this.rt.config.sweepMs),
    );
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private get db() {
    return this.rt.db;
  }

  async pollOnce(): Promise<number> {
    if (this.polling || !this.rt.isReady()) return 0;
    this.polling = true;
    try {
      const rows = await this.db.select().from(knocks).where(eq(knocks.state, "submitted"));
      for (const r of rows) {
        try {
          await this.pollKnock(r);
        } catch (e) {
          console.error(`[poller] ${r.id}: ${(e as Error).message}`);
        }
      }
      return rows.length;
    } finally {
      this.polling = false;
    }
  }

  private async pollKnock(r: Knock) {
    const q = await this.rt.hsp.queryPayment({ flowId: r.flowId! }, { knockId: r.id });
    await this.db.update(knocks).set({
      hspStatus: q.status,
      attributionVerified: q.attributionVerified,
      paymentTx: q.txSignature ?? r.paymentTx,
      statusReason: q.statusReason ?? r.statusReason,
    }).where(eq(knocks.id, r.id));
    if (q.status === "payment-failed") {
      await transition(this.db, r.id, ["submitted"], "failed", { statusReason: q.statusReason ?? "payment failed" });
      return;
    }
    if (q.status === "payment-safe" || q.status === "payment-finalized") await this.deliver(r);
  }

  private params(r: Knock) {
    return [r.owner, r.payer, r.token, BigInt(r.amount), BigInt(r.replyWindow), r.messageHash, r.nonce] as const;
  }

  private async deliver(r: Knock): Promise<void> {
    const p = this.rt.payment!;
    const id = r.id as Hex;
    const onChain = await p.readKnock(id);
    if (onChain.state === KnockChainState.Held) return this.markHeld(r.id, onChain.amount, onChain.replyBy);
    if (onChain.state !== KnockChainState.None) return; // settled elsewhere; the sweeper syncs it
    const balance = await p.balanceOf(r.depositAddress as Address);
    if (balance === 0n) return; // the RPC may lag HSP; retry next tick
    if (balance < BigInt(r.amount)) return this.refundShort(r, `deposit ${balance} is below ${r.amount}`);
    try {
      await p.send("open", this.params(r));
    } catch (e) {
      // A fee-on-transfer token can deliver less to KnockBond than the vault holds.
      if (/ShortDeposit/.test((e as Error).message)) return this.refundShort(r, "less than the deposit reached KnockBond");
      throw e;
    }
    const k = await p.readKnock(id);
    if (k.state !== KnockChainState.Held) throw new Error("open succeeded but the knock is not Held");
    await this.markHeld(r.id, k.amount, k.replyBy);
  }

  private async refundShort(r: Knock, reason: string) {
    await this.rt.payment!.send("refundShort", this.params(r));
    await transition(this.db, r.id, ["submitted"], "refunded_short", { statusReason: `${reason}; refunded to the payer` });
  }

  private async markHeld(id: string, amount: bigint, replyBy: bigint) {
    const row = await transition(this.db, id, ["submitted"], "held", {
      amount: amount.toString(), replyBy: replyBy.toString(), deliveredAt: new Date(),
    });
    if (row && this.hooks.onDelivered) {
      await this.hooks.onDelivered(id).catch((e) => console.error(`[deliver] ${id}: ${(e as Error).message}`));
    }
  }

  async sweepOnce(): Promise<number> {
    if (this.sweeping || !this.rt.isReady()) return 0;
    this.sweeping = true;
    try {
      const p = this.rt.payment!;
      const now = await p.blockTime();
      const rows = await this.db.select().from(knocks).where(eq(knocks.state, "held"));
      let changed = 0;
      for (const r of rows) {
        try {
          const k = await p.readKnock(r.id as Hex);
          if (k.state === KnockChainState.Held) {
            if (now > k.replyBy) {
              await p.send("expire", [r.id]);
              if (await transition(this.db, r.id, ["held"], "expired")) changed++;
            }
          } else if (await this.syncSettled(r, k.state)) {
            changed++;
          }
        } catch (e) {
          console.error(`[sweeper] ${r.id}: ${(e as Error).message}`);
        }
      }
      return changed;
    } finally {
      this.sweeping = false;
    }
  }

  /** A held knock that was settled on-chain by someone else: record what happened. */
  private async syncSettled(r: Knock, state: number): Promise<boolean> {
    if (state === KnockChainState.Forfeited) return !!(await transition(this.db, r.id, ["held"], "junked"));
    if (state === KnockChainState.Refunded) {
      const rep = await this.rt.payment!.repliedLog(r.id as Hex);
      if (rep) return !!(await transition(this.db, r.id, ["held"], "replied", { replyHash: rep.replyHash, repliedBy: rep.by }));
      return !!(await transition(this.db, r.id, ["held"], "expired"));
    }
    return false;
  }
}
```

- [ ] **Step 4: Wire the jobs into the runtime and the entry point**

In `server/src/runtime.ts`:
1. Add `import { Jobs } from "./jobs";`.
2. Add the field `readonly jobs: Jobs;` next to the other fields.
3. Give the private constructor a body: replace `) {}` at the end of the constructor with
```ts
  ) {
    this.jobs = new Jobs(this);
  }
```
4. Add this method after `startConfigLoop`:
```ts
  startJobs(): void {
    this.jobs.start();
  }
```
5. In `stop()`, add `this.jobs.stop();` as the first line.

In `server/src/index.ts`, after `runtime.startConfigLoop();` add:
```ts
  runtime.startJobs();
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cd server && bun test test/jobs.test.ts`
Expected: 10 pass.

Run: `cd server && bun test`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add server
git commit -m "feat(server): poller opens deposits, sweeper expires and syncs outcomes"
```

---

### Task 10: The sample sender agent (`agents/sender/`)

**Files:**
- Modify: `package.json` (root workspaces: add `agents/sender`)
- Create: `agents/sender/package.json`, `agents/sender/tsconfig.json`, `agents/sender/.env.example`
- Create: `agents/sender/src/client.ts`, `agents/sender/src/chain.ts`, `agents/sender/src/checks.ts`, `agents/sender/src/run.ts`, `agents/sender/src/cli.ts`
- Test: `agents/sender/test/fixtures.ts` (helpers), `agents/sender/test/checks.test.ts`, `agents/sender/test/run.test.ts`

**Interfaces:**
- Consumes: `knockBondAbi`, `messageHash`, `faceAmount`, `hydrateTypedData`, `paymentTarget`, `TypedDataJson` (Task 1). The HTTP API of Tasks 7 and 8.
- Produces: `interface StartKnockResponse`; `interface KnockStatus`; `interface KnockClient { startKnock; finalize; submit; requote; status }`; `class KnockApiError { status; code }`; `class HttpKnockClient implements KnockClient` with `constructor(baseUrl: string, fetcher?: (url: string, init?: RequestInit) => Promise<Response>)`; `interface ChainReader { knockIdOf(p: KnockParams): Promise<Hex>; depositAddress(id: Hex): Promise<Address>; termsOf(owner): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }>; decimals(token): Promise<number> }`; `class OnChainReader implements ChainReader` with `constructor({ paymentRpcUrl, contract, termsRpcUrl, termsContract })`, `chainId()`; `interface Pinned { contract: Address; chainId: number }`; `class SenderCheckError { check: string }`; `checkStart(r, ctx)`; `class SenderStopped`; `type Prompt`; `runKnock(o: RunOptions): Promise<{ knockId: Hex; knockToken: string; status: KnockStatus }>`. Plan 4 adds `McpKnockClient` behind `KnockClient`.

- [ ] **Step 1: Create the package**

Root `package.json` `workspaces` becomes `["server", "shared", "agents/sender"]`.

`agents/sender/package.json`:
```json
{
  "name": "@agent-knock/sender",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "bun test",
    "knock": "bun src/cli.ts"
  },
  "dependencies": {
    "@agent-knock/shared": "workspace:*"
  }
}
```

`agents/sender/tsconfig.json`: copy `server/tsconfig.json` unchanged.

`agents/sender/.env.example`:
```
# The sender's own wallet. Never commit the real value.
SENDER_PRIVATE_KEY=
# Pin these from the README, not from the server.
KNOCKBOND_ADDRESS=
PAYMENT_RPC_URL=
TERMS_KNOCKBOND_ADDRESS=
TERMS_RPC_URL=
```

Run: `bun install && cd agents/sender && bun add viem@2.58.8 && bun add -d bun-types typescript`
Expected: installs succeed.

- [ ] **Step 2: Write the failing tests**

`agents/sender/test/fixtures.ts`:
```ts
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { depositAddress, knockIdOf, messageHash, type TypedDataJson } from "@agent-knock/shared";
import { ANVIL_KEYS, type Fixture } from "@agent-knock/shared/testing";
import type { StartKnockResponse } from "../src/client";

export const MESSAGE = "Hello, can we talk?";
export const owner = privateKeyToAccount(ANVIL_KEYS.owner);
export const payer = privateKeyToAccount(ANVIL_KEYS.payer);
export const stranger = privateKeyToAccount(ANVIL_KEYS.stranger);

export function transferJson(from: Address, to: Address, value: string, token: Address): TypedDataJson {
  return {
    domain: { name: "USD Coin", version: "2", chainId: 31337, verifyingContract: token },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from, to, value, validAfter: "0", validBefore: "9999999999", nonce: `0x${"33".repeat(32)}` },
  };
}

/** A correct start response for `owner` (terms 100 cents, 300 s). Pass another address to build one for that owner's knock. */
export function validResponse(f: Fixture, forOwner: Address = owner.address): StartKnockResponse {
  const nonce: Hex = `0x${"22".repeat(32)}`;
  const mh = messageHash(MESSAGE);
  const knockId = knockIdOf({ owner: forOwner, payer: payer.address, token: f.token, amount: 1_000_000n, replyWindow: 300n, messageHash: mh, nonce });
  const dep = depositAddress(f.bond, f.vaultCodeHash, knockId);
  return {
    knockId, state: "quoted", owner: owner.address, payer: payer.address, token: f.token, amount: "1000000",
    replyWindow: "300", messageHash: mh, nonce, depositAddress: dep, contract: f.bond, chainId: 31337,
    eip712: transferJson(payer.address, dep, "1000000", f.token), tokenTotalRaw: "1000000",
    quoteExpiresAt: new Date(Date.now() + 300_000).toISOString(), hspMode: "standin", knockToken: "tok",
  };
}
```

`agents/sender/test/checks.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { messageHash } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader } from "../src/chain";
import { SenderCheckError, checkStart } from "../src/checks";
import type { StartKnockResponse } from "../src/client";
import { MESSAGE, owner, payer, stranger, transferJson, validResponse } from "./fixtures";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let reader: OnChainReader;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, 100n, 300n, true);
  reader = new OnChainReader({ paymentRpcUrl: anvil.rpcUrl, contract: fx.bond, termsRpcUrl: anvil.rpcUrl, termsContract: fx.bond });
});
afterAll(() => anvil?.stop());

const ctx = () => ({ owner: owner.address, payer: payer.address, message: MESSAGE, pinned: { contract: fx.bond, chainId: 31337 }, chain: reader });

async function failsWith(r: StartKnockResponse, check: string) {
  const err = await checkStart(r, ctx()).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe(check);
}

test("a correct response passes every check", async () => {
  await checkStart(validResponse(fx), ctx());
});

test("a deposit address for a different owner is caught before signing", async () => {
  await failsWith(validResponse(fx, stranger.address), "knock_id");
});

test("a server that names another contract or chain is refused", async () => {
  await failsWith({ ...validResponse(fx), contract: stranger.address }, "pinned_contract");
  await failsWith({ ...validResponse(fx), chainId: 1 }, "pinned_contract");
});

test("tampered fields are each caught", async () => {
  const v = validResponse(fx);
  await failsWith({ ...v, owner: stranger.address }, "owner");
  await failsWith({ ...v, payer: stranger.address }, "payer");
  await failsWith({ ...v, messageHash: messageHash("something else") }, "message_hash");
  await failsWith({ ...v, replyWindow: "60" }, "reply_window");
  await failsWith({ ...v, amount: "1" }, "amount");
});

test("the EIP-712 data itself is checked: recipient, value, payer and token", async () => {
  const v = validResponse(fx);
  await failsWith({ ...v, eip712: transferJson(payer.address, stranger.address, "1000000", fx.token) }, "eip712_recipient");
  await failsWith({ ...v, eip712: transferJson(payer.address, v.depositAddress, "2000000", fx.token) }, "eip712_value");
  await failsWith({ ...v, eip712: transferJson(stranger.address, v.depositAddress, "1000000", fx.token) }, "eip712_payer");
  await failsWith({ ...v, eip712: transferJson(payer.address, v.depositAddress, "1000000", stranger.address) }, "eip712_token");
  await failsWith({ ...v, tokenTotalRaw: "999999", eip712: transferJson(payer.address, v.depositAddress, "999999", fx.token) }, "token_total_below_amount");
});
```

`agents/sender/test/run.test.ts`:
```ts
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader } from "../src/chain";
import { SenderCheckError } from "../src/checks";
import type { KnockClient, KnockStatus, StartKnockResponse } from "../src/client";
import { SenderStopped, runKnock } from "../src/run";
import { MESSAGE, owner, payer, stranger, validResponse } from "./fixtures";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let reader: OnChainReader;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, 100n, 300n, true);
  reader = new OnChainReader({ paymentRpcUrl: anvil.rpcUrl, contract: fx.bond, termsRpcUrl: anvil.rpcUrl, termsContract: fx.bond });
});
afterAll(() => anvil?.stop());

class FakeClient implements KnockClient {
  calls: string[] = [];
  constructor(private r: StartKnockResponse) {}
  async startKnock() { this.calls.push("start"); return this.r; }
  async finalize() { this.calls.push("finalize"); return {}; }
  async submit() { this.calls.push("submit"); return { state: "submitted", hspStatus: null }; }
  async requote() { this.calls.push("requote"); return this.r; }
  async status(): Promise<KnockStatus> {
    this.calls.push("status");
    return { knockId: this.r.knockId, state: "held", hspStatus: "payment-safe", replyBy: null };
  }
}

const run = (client: KnockClient, answers: boolean[], prompts: string[]) =>
  runKnock({
    client, chain: reader, account: payer, pinned: { contract: fx.bond, chainId: 31337 }, owner: owner.address,
    message: MESSAGE, prompt: async (q) => { prompts.push(q); return answers.shift() ?? false; }, log: () => {}, pollMs: 1,
  });

test("a response for a different owner stops the agent before any prompt or signature", async () => {
  const client = new FakeClient(validResponse(fx, stranger.address));
  const prompts: string[] = [];
  const err = await run(client, [true, true], prompts).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect(prompts).toEqual([]);
  expect(client.calls).toEqual(["start"]);
});

test("declining to sign stops before finalize", async () => {
  const client = new FakeClient(validResponse(fx));
  const prompts: string[] = [];
  expect(await run(client, [false], prompts).catch((e) => e)).toBeInstanceOf(SenderStopped);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(owner.address);
  expect(prompts[0]).toContain(payer.address);
  expect(prompts[0]).toContain("1000000");
  expect(client.calls).toEqual(["start"]);
});

test("declining to submit stops after finalize", async () => {
  const client = new FakeClient(validResponse(fx));
  expect(await run(client, [true, false], []).catch((e) => e)).toBeInstanceOf(SenderStopped);
  expect(client.calls).toEqual(["start", "finalize"]);
});

test("two yeses: start, finalize, submit, then status", async () => {
  const client = new FakeClient(validResponse(fx));
  const r = await run(client, [true, true], []);
  expect(client.calls).toEqual(["start", "finalize", "submit", "status"]);
  expect(r.status.state).toBe("held");
  expect(r.knockToken).toBe("tok");
});
```

- [ ] **Step 3: Run them to verify they fail**

Run: `cd agents/sender && bun test`
Expected: FAIL with `Cannot find module '../src/chain'`.

- [ ] **Step 4: Write the client**

`agents/sender/src/client.ts`:
```ts
import type { Address, Hex } from "viem";
import type { TypedDataJson } from "@agent-knock/shared";

export interface StartKnockResponse {
  knockId: Hex;
  state: string;
  owner: Address;
  payer: Address;
  token: Address;
  amount: string;
  replyWindow: string;
  messageHash: Hex;
  nonce: Hex;
  depositAddress: Address;
  contract: Address;
  chainId: number;
  eip712: TypedDataJson;
  tokenTotalRaw: string;
  quoteExpiresAt: string | null;
  hspMode: string;
  knockToken?: string;
}

export interface KnockStatus {
  knockId: Hex;
  state: string;
  hspStatus: string | null;
  replyBy: string | null;
  statusReason?: string | null;
  replyText?: string | null;
  repliedBy?: string | null;
}

/** How the sender talks to a knock server. HTTP now; MCP in Plan 4. */
export interface KnockClient {
  startKnock(i: { owner: Address; message: string; payer: Address }): Promise<StartKnockResponse>;
  finalize(knockId: Hex, token: string, signature: Hex): Promise<unknown>;
  submit(knockId: Hex, token: string): Promise<{ state: string; hspStatus: string | null }>;
  requote(knockId: Hex, token: string): Promise<StartKnockResponse>;
  status(knockId: Hex, token: string): Promise<KnockStatus>;
}

export class KnockApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(`${status} ${code}: ${message}`);
  }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpKnockClient implements KnockClient {
  constructor(private baseUrl: string, private fetcher: Fetcher = fetch) {}

  private async call<T>(method: "GET" | "POST", path: string, token?: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (method === "POST") headers["content-type"] = "application/json";
    const res = await this.fetcher(new URL(path, this.baseUrl).toString(), {
      method, headers, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    if (!res.ok) throw new KnockApiError(res.status, data.error ?? "http_error", data.message ?? res.statusText);
    return data as T;
  }

  startKnock(i: { owner: Address; message: string; payer: Address }) {
    return this.call<StartKnockResponse>("POST", `/i/${i.owner}/knocks`, undefined, { message: i.message, payer: i.payer });
  }
  finalize(knockId: Hex, token: string, signature: Hex) {
    return this.call<unknown>("POST", `/knocks/${knockId}/finalize`, token, { signature });
  }
  submit(knockId: Hex, token: string) {
    return this.call<{ state: string; hspStatus: string | null }>("POST", `/knocks/${knockId}/submit`, token);
  }
  requote(knockId: Hex, token: string) {
    return this.call<StartKnockResponse>("POST", `/knocks/${knockId}/requote`, token);
  }
  status(knockId: Hex, token: string) {
    return this.call<KnockStatus>("GET", `/knocks/${knockId}`, token);
  }
}
```

- [ ] **Step 5: Write the chain reader and the checks**

`agents/sender/src/chain.ts`:
```ts
import { createPublicClient, erc20Abi, http, type Address, type Hex, type PublicClient } from "viem";
import { knockBondAbi, type KnockParams } from "@agent-knock/shared";

export interface ChainReader {
  knockIdOf(p: KnockParams): Promise<Hex>;
  depositAddress(knockId: Hex): Promise<Address>;
  termsOf(owner: Address): Promise<{ amountUsd: bigint; replyWindow: bigint; active: boolean }>;
  decimals(token: Address): Promise<number>;
}

/** Reads the PINNED contracts directly, never through the knock server. */
export class OnChainReader implements ChainReader {
  readonly contract: Address;
  readonly termsContract: Address;
  private pay: PublicClient;
  private terms: PublicClient;

  constructor(o: { paymentRpcUrl: string; contract: Address; termsRpcUrl: string; termsContract: Address }) {
    this.contract = o.contract;
    this.termsContract = o.termsContract;
    this.pay = createPublicClient({ transport: http(o.paymentRpcUrl) }) as PublicClient;
    this.terms = createPublicClient({ transport: http(o.termsRpcUrl) }) as PublicClient;
  }

  chainId(): Promise<number> {
    return this.pay.getChainId();
  }

  knockIdOf(p: KnockParams): Promise<Hex> {
    return this.pay.readContract({
      address: this.contract, abi: knockBondAbi, functionName: "knockIdOf",
      args: [p.owner, p.payer, p.token, p.amount, p.replyWindow, p.messageHash, p.nonce],
    });
  }

  depositAddress(knockId: Hex): Promise<Address> {
    return this.pay.readContract({ address: this.contract, abi: knockBondAbi, functionName: "depositAddress", args: [knockId] });
  }

  async termsOf(owner: Address) {
    const [amountUsd, replyWindow, active] = await this.terms.readContract({
      address: this.termsContract, abi: knockBondAbi, functionName: "termsOf", args: [owner],
    });
    return { amountUsd: BigInt(amountUsd), replyWindow: BigInt(replyWindow), active };
  }

  decimals(token: Address): Promise<number> {
    return this.pay.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
  }
}
```

`agents/sender/src/checks.ts`:
```ts
import type { Address } from "viem";
import { faceAmount, messageHash, paymentTarget } from "@agent-knock/shared";
import type { ChainReader } from "./chain";
import type { StartKnockResponse } from "./client";

export interface Pinned {
  contract: Address;
  chainId: number;
}

export class SenderCheckError extends Error {
  constructor(readonly check: string, message: string) {
    super(`${check}: ${message}`);
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Every check in spec 5.1, against the pinned contract, before anything is
 * signed. Throws SenderCheckError on the first mismatch.
 */
export async function checkStart(
  r: StartKnockResponse,
  x: { owner: Address; payer: Address; message: string; pinned: Pinned; chain: ChainReader },
): Promise<void> {
  const fail = (check: string, message: string): never => {
    throw new SenderCheckError(check, message);
  };
  if (!same(r.contract, x.pinned.contract) || r.chainId !== x.pinned.chainId) {
    fail("pinned_contract", `server named ${r.contract} on chain ${r.chainId}; pinned is ${x.pinned.contract} on ${x.pinned.chainId}`);
  }
  if (!same(r.owner, x.owner)) fail("owner", `server says owner ${r.owner}; you asked for ${x.owner}`);
  if (!same(r.payer, x.payer)) fail("payer", `server says payer ${r.payer}; you are ${x.payer}`);
  if (r.messageHash !== messageHash(x.message)) fail("message_hash", "the message hash is not the hash of your message");

  const terms = await x.chain.termsOf(x.owner);
  if (!terms.active) fail("terms_inactive", "the owner's terms are not active");
  if (BigInt(r.replyWindow) !== terms.replyWindow) fail("reply_window", `server says ${r.replyWindow}s; terms say ${terms.replyWindow}s`);
  const decimals = await x.chain.decimals(r.token);
  const expected = faceAmount(terms.amountUsd, decimals);
  if (BigInt(r.amount) !== expected) fail("amount", `server says ${r.amount}; terms say ${expected}`);

  const id = await x.chain.knockIdOf({
    owner: x.owner, payer: x.payer, token: r.token, amount: expected, replyWindow: terms.replyWindow,
    messageHash: messageHash(x.message), nonce: r.nonce,
  });
  if (id !== r.knockId) fail("knock_id", `the contract computes knock ${id}; server says ${r.knockId}`);
  const dep = await x.chain.depositAddress(id);
  if (!same(dep, r.depositAddress)) fail("deposit_address", `the contract computes ${dep}; server says ${r.depositAddress}`);

  let t;
  try {
    t = paymentTarget(r.eip712);
  } catch (e) {
    return fail("eip712_type", (e as Error).message);
  }
  if (!same(t.to, dep)) fail("eip712_recipient", `the signature would pay ${t.to}, not the deposit address ${dep}`);
  if (!same(t.from, x.payer)) fail("eip712_payer", `the signature would pay from ${t.from}, not ${x.payer}`);
  if (!same(t.token, r.token)) fail("eip712_token", `the signature is for token ${t.token}, not ${r.token}`);
  if (t.value !== BigInt(r.tokenTotalRaw)) fail("eip712_value", `the signature is for ${t.value}; the quote is ${r.tokenTotalRaw}`);
  if (BigInt(r.tokenTotalRaw) < expected) fail("token_total_below_amount", `the quote ${r.tokenTotalRaw} is below the deposit ${expected}`);
}
```

- [ ] **Step 6: Write the run loop and the CLI**

`agents/sender/src/run.ts`:
```ts
import type { Address, Hex, LocalAccount } from "viem";
import { hydrateTypedData } from "@agent-knock/shared";
import type { ChainReader } from "./chain";
import { SenderCheckError, checkStart, type Pinned } from "./checks";
import { KnockApiError, type KnockClient, type KnockStatus } from "./client";

export class SenderStopped extends Error {}
export type Prompt = (question: string) => Promise<boolean>;

export interface RunOptions {
  client: KnockClient;
  chain: ChainReader;
  account: LocalAccount;
  pinned: Pinned;
  owner: Address;
  message: string;
  prompt: Prompt;
  log?: (line: string) => void;
  pollMs?: number;
  maxPolls?: number;
}

const MAX_QUOTES = 3;

/** Start, check, ask, sign, finalize, ask, submit, then wait while the payment is submitted. */
export async function runKnock(o: RunOptions): Promise<{ knockId: Hex; knockToken: string; status: KnockStatus }> {
  const log = o.log ?? ((line: string) => console.log(line));
  let r = await o.client.startKnock({ owner: o.owner, message: o.message, payer: o.account.address });
  const token = r.knockToken;
  if (!token) throw new Error("the server returned no knock token");
  const knockId = r.knockId;

  for (let attempt = 1; ; attempt++) {
    if (r.knockId !== knockId) throw new SenderCheckError("knock_id", "the requote changed the knock ID");
    await checkStart(r, { owner: o.owner, payer: o.account.address, message: o.message, pinned: o.pinned, chain: o.chain });
    log(`checked: deposit address ${r.depositAddress} matches the pinned contract for inbox ${r.owner}`);
    const what = `${r.tokenTotalRaw} raw units of token ${r.token} from ${r.payer} to deposit address ${r.depositAddress} (inbox ${r.owner})`;
    if (!(await o.prompt(`Sign a payment of ${what}?`))) throw new SenderStopped("you declined to sign");
    const signature = await o.account.signTypedData(hydrateTypedData(r.eip712) as never);
    try {
      await o.client.finalize(knockId, token, signature);
      if (!(await o.prompt(`Submit the signed payment of ${what}?`))) throw new SenderStopped("you declined to submit");
      await o.client.submit(knockId, token);
      break;
    } catch (e) {
      if (e instanceof KnockApiError && e.code === "requote_required" && attempt < MAX_QUOTES) {
        log("the quote expired; asking for a new one");
        r = await o.client.requote(knockId, token);
        continue;
      }
      throw e;
    }
  }

  let status = await o.client.status(knockId, token);
  for (let i = 0; i < (o.maxPolls ?? 60) && status.state === "submitted"; i++) {
    await Bun.sleep(o.pollMs ?? 5_000);
    status = await o.client.status(knockId, token);
  }
  return { knockId, knockToken: token, status };
}
```

`agents/sender/src/cli.ts`:
```ts
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { OnChainReader } from "./chain";
import { HttpKnockClient } from "./client";
import { runKnock } from "./run";

function need(name: string, v: string | undefined): string {
  if (!v) {
    console.error(`missing ${name}`);
    process.exit(2);
  }
  return v;
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    server: { type: "string" },
    owner: { type: "string" },
    message: { type: "string" },
    transport: { type: "string", default: "http" },
  },
});
if (values.transport !== "http") {
  console.error("only --transport http exists until Plan 4 adds MCP");
  process.exit(2);
}

const env = process.env;
const reader = new OnChainReader({
  paymentRpcUrl: need("PAYMENT_RPC_URL", env.PAYMENT_RPC_URL),
  contract: getAddress(need("KNOCKBOND_ADDRESS", env.KNOCKBOND_ADDRESS)),
  termsRpcUrl: need("TERMS_RPC_URL", env.TERMS_RPC_URL),
  termsContract: getAddress(need("TERMS_KNOCKBOND_ADDRESS", env.TERMS_KNOCKBOND_ADDRESS)),
});
const rl = createInterface({ input: process.stdin, output: process.stdout });

try {
  const result = await runKnock({
    client: new HttpKnockClient(need("--server", values.server)),
    chain: reader,
    account: privateKeyToAccount(need("SENDER_PRIVATE_KEY", env.SENDER_PRIVATE_KEY) as Hex),
    pinned: { contract: reader.contract, chainId: await reader.chainId() },
    owner: getAddress(need("--owner", values.owner)),
    message: need("--message", values.message),
    prompt: async (q) => /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim()),
  });
  console.log(JSON.stringify(result.status, null, 2));
} catch (e) {
  console.error(`stopped: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  rl.close();
}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `cd agents/sender && bun test`
Expected: 9 pass (5 in `checks.test.ts`, 4 in `run.test.ts`).

- [ ] **Step 8: Commit**

```bash
git add package.json bun.lock agents
git commit -m "feat(sender): sample sender agent with every pre-signing check and two approvals"
```

---

### Task 11: End-to-end test, the container image, and the Fly deployment

**Files:**
- Test: `agents/sender/test/e2e.test.ts`
- Modify: `package.json` (root `test` script), `Dockerfile`, `fly.toml`

**Interfaces:**
- Consumes: everything above. The harness from `server/test/harness.ts` (Task 6).

- [ ] **Step 1: Write the end-to-end test**

`agents/sender/test/e2e.test.ts`:
```ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createWalletClient, erc20Abi, http, keccak256, toBytes } from "viem";
import { foundry } from "viem/chains";
import { knockBondAbi } from "@agent-knock/shared";
import { harness } from "../../../server/test/harness";
import { hspEvents } from "../../../server/src/db/schema";
import { OnChainReader } from "../src/chain";
import { HttpKnockClient } from "../src/client";
import { runKnock } from "../src/run";

setDefaultTimeout(90_000);

test("sender agent → server → stand-in → deposit → poller opens → owner replies on-chain → sender sees it", async () => {
  const h = await harness();
  let driving = true;
  try {
    const client = new HttpKnockClient("http://knock.test", (url, init) => h.app.request(url, init));
    const chain = new OnChainReader({ paymentRpcUrl: h.anvil.rpcUrl, contract: h.fx.bond, termsRpcUrl: h.anvil.rpcUrl, termsContract: h.fx.bond });
    const prompts: string[] = [];
    const driver = (async () => {
      while (driving) {
        await h.runtime.jobs.pollOnce();
        await Bun.sleep(50);
      }
    })();

    const result = await runKnock({
      client, chain, account: h.payer, pinned: { contract: h.fx.bond, chainId: 31337 }, owner: h.owner.address,
      message: "Hi! Can I book a table for two on Friday?",
      prompt: async (q) => { prompts.push(q); return true; },
      log: () => {}, pollMs: 50, maxPolls: 200,
    });
    driving = false;
    await driver;

    expect(result.status.state).toBe("held");
    expect(prompts).toHaveLength(2);

    // The owner replies directly on-chain (owner endpoints arrive in Plan 3).
    const payerBefore = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
    const ownerWallet = createWalletClient({ account: h.owner, chain: foundry, transport: http(h.anvil.rpcUrl) });
    const hash = await ownerWallet.writeContract({
      address: h.fx.bond, abi: knockBondAbi, functionName: "reply", args: [result.knockId, keccak256(toBytes("Yes, see you Friday"))],
    });
    await h.pub.waitForTransactionReceipt({ hash });
    await h.runtime.jobs.sweepOnce();

    expect(await client.status(result.knockId, result.knockToken)).toMatchObject({ state: "replied", repliedBy: h.owner.address });
    const payerAfter = await h.pub.readContract({ address: h.fx.token, abi: erc20Abi, functionName: "balanceOf", args: [h.payer.address] });
    expect(payerAfter - payerBefore).toBe(1_000_000n);

    const tools = (await h.db.select().from(hspEvents)).filter((e) => e.knockId === result.knockId).map((e) => e.tool);
    expect(tools).toEqual(expect.arrayContaining(["create_order", "prepare_payment", "finalize_payment", "submit_payment", "query_payment"]));
  } finally {
    driving = false;
    await h.stop();
  }
});
```

- [ ] **Step 2: Run it**

Run: `cd agents/sender && bun test test/e2e.test.ts`
Expected: 1 pass. If it fails, the fault is in Tasks 1 to 10, not this test: use superpowers:systematic-debugging on the first failing assertion.

- [ ] **Step 3: Add a root test script and run everything**

Root `package.json` becomes:
```json
{
  "name": "agent-knock",
  "private": true,
  "workspaces": ["server", "shared", "agents/sender"],
  "scripts": {
    "test": "(cd contracts && forge build) && ./scripts/copy-abi.sh && (cd shared && bun test) && (cd server && bun test) && (cd agents/sender && bun test)"
  }
}
```

Run: `export PATH="$PATH:$HOME/.foundry/bin" && bun run test && git status --short shared/src/abi.ts`
Expected: every suite passes; `git status` shows no change to `shared/src/abi.ts` (the committed ABI matches the contract).

- [ ] **Step 4: Update the container image**

`Dockerfile`:
```dockerfile
FROM oven/bun:1.3.6
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY shared/package.json shared/
COPY agents/sender/package.json agents/sender/
RUN bun install --frozen-lockfile --production
COPY shared shared
COPY server server
ENV PORT=3000
EXPOSE 3000
CMD ["bun", "server/src/index.ts"]
```

Add to `fly.toml` (after `primary_region`):
```toml
[env]
  HSP_MODE = "live"
  HSP_MERCHANT_NAME = "onchaintom"
```

Run: `docker build -t agent-knock-local . 2>&1 | tail -3` if Docker is installed; otherwise skip this check and rely on Step 6.
Expected: `naming to docker.io/library/agent-knock-local` (or the image ID line).

- [ ] **Step 5: Commit**

```bash
git add package.json Dockerfile fly.toml agents/sender/test/e2e.test.ts
git commit -m "test: end-to-end knock against the stand-in; image includes shared/"
```

- [ ] **Step 6: Deploy and check that `/api/ip` still answers**

This replaces the running image of the Fly app `agent-knock` (in the owner's personal Fly organization). The app has no users yet; the only thing that must keep working is `GET /api/ip`, which HSP's allowlist request depends on.

Run: `fly deploy --ha=false 2>&1 | tail -4`
Expected: `Visit your newly deployed app at https://agent-knock.fly.dev/`.

Run: `curl -s https://agent-knock.fly.dev/api/ip; echo; curl -s https://agent-knock.fly.dev/api/config; echo`
Expected: `{"ip":"209.71.120.156"}`, then JSON with `"hspMode":"live","ready":false` and a `notReadyReason` starting with `get_chain_config failed` (HSP has not allowlisted the IP yet) or naming the missing chain settings. If `/api/ip` does not return `209.71.120.156`, stop and report.

---

## Amendments from the plan review (binding; apply in the named task and step)

Fable reviewed this plan on 2026-11-30 and agreed with all nine author rulings, on condition that fixes A1 to A8 are applied. A9 to A11 are cheap hardening and are applied too. Each amendment overrides the plan text that it names. Each one gets its own test where stated, and a `Ruling:` line in the ledger.

- **A1. Three more sender checks.** Applies to Task 10 Step 5 (`checks.ts`), Task 1 Step 5 (`paymentTarget`) and Task 10 Step 1 (`.env.example`).
  - **Quote cap:** fail with `token_total_above_cap` when `tokenTotalRaw > expected + expected / 10`. The cap is a `RunOptions` value, with a default of 10%.
  - **Pinned token:** add the env value `PAYMENT_TOKEN_ADDRESS` and add `token` to `Pinned`. Fail with `pinned_token` on a mismatch.
  - **Typed-data chain:** fail with `eip712_chain` when the EIP-712 domain `chainId` differs from `pinned.chainId`.
  - **Tests and display:** add one test for each check in Step 2. Step 6 shows the amount in decimal form with the token symbol, as well as in raw units.
- **A2. `submit` state holes.** Applies to Task 8 Step 3.
  - **Null mandate:** before the transition, return `409 bad_state` if `paymentMandateJson` is null.
  - **Definite refusal:** when `submit_payment` fails with an `HspError` other than 30043, call `query_payment`. If the status is not one of the eight in `HspStatus`, change the state from `submitted` to `quoted`, clear the mandate, and return `409 requote_required`. Transport errors keep the current behaviour.
  - **Test:** `failNext("submit_payment", 50000)` leaves the knock `quoted`.
- **A3. Guarded fail.** Applies to Task 7 Step 4. `fail()` becomes `transition(db, id, ["created","quoted"], "failed", …)`.
- **A4. Knocks stuck in `submitted`.** Applies to Task 9 Step 3 (`deliver`).
  1. **Crash after `refundShort`:** if the state is `None`, the balance is 0, and the deposit address has code, set `refunded_short`.
  2. **Already settled on the chain:** if the on-chain state is `Refunded` or `Forfeited`, change `submitted` to `held` with the chain's `amount` and `replyBy`, without calling `onDelivered`, so that the sweeper syncs the knock.
  3. **Never reached HSP:** after `cart_expiry`, if `hspStatus` is not one of the eight statuses and the balance is 0, set `failed` with the reason "never submitted".
  4. **Tests:** add tests for cases 1 and 2.
- **A5. Prepared values stay unchanged.** Applies to Task 2 Step 4 (`schema.ts`, `sql.ts`). Store `prepared` as `text`, not `jsonb`, because `jsonb` reorders keys. `serializePrepared` and `deserializePrepared` keep the exact JSON string.
- **A6. Log start block.** Applies to Task 5 Step 3. Add `PAYMENT_FROM_BLOCK` (the deploy block; default 0) to `Config`, and use it as `fromBlock` for the event-log reads.
- **A7. Reply-window range.** Applies to Task 7 Step 4. Return `409 terms_invalid` when `replyWindow < 60` or `> 2592000`. Add a test.
- **A8. No live knocks on a RAM database.** Applies to Task 6 Step 4. If `hspMode === "live"` and `pgliteDir` is null, the runtime stays not ready, with the reason "no durable database". Add a test.
- **A9. Two guards.** Applies to Task 6 Step 4.
  - **Stand-in route:** refuse `/hsp-standin/mcp` when a `Fly-Client-IP` header is present.
  - **Body size:** put Hono `bodyLimit` (64 KB) on the POST routes.
- **A10. Root `.env.example`.** Applies to Task 2. List every new server env name, with no values.
- **A11. Plain-text HSP errors.** Applies to Task 4 Step 3. When `res.isError` is true and the text is not JSON, throw `HspError(text, null, tool)`.
