import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { knockBondDomain, knockBondTypes } from "@agent-knock/shared";
import { createTestClient, http, keccak256, parseEther, toBytes, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { delegateAccount } from "../src/owners/delegate";
import { harness, knockRow, ownerJson, signIn, submittedKnock, type Harness } from "./harness";

setDefaultTimeout(120_000);
const MASTER = `0x${"11".repeat(32)}` as const;
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 600);

async function delegateBody(h: Harness, acct: PrivateKeyAccount) {
  const nonce = await h.runtime.payment!.nonces(acct.address);
  const dl = deadline();
  const signature = await acct.signTypedData({
    domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "SetDelegate",
    message: { owner: acct.address, delegate: delegateAccount(MASTER, acct.address).address, nonce, deadline: dl },
  });
  return { on: true, deadline: dl.toString(), signature };
}

async function relayDelegate(h: Harness, acct: PrivateKeyAccount, ip: string) {
  const s = await signIn(h, acct);
  return h.request("/owners/delegate", ownerJson(await delegateBody(h, acct), { ...s, "fly-client-ip": ip }));
}

const fresh = () => privateKeyToAccount(generatePrivateKey());

async function termsBody(h: Harness, acct: PrivateKeyAccount, amountUsd: bigint) {
  const nonce = await h.runtime.terms!.nonces(acct.address);
  const dl = deadline();
  const signature = await acct.signTypedData({
    domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "SetTerms",
    message: { owner: acct.address, amountUsd, replyWindow: 600n, active: true, nonce, deadline: dl },
  });
  return { amountUsd: amountUsd.toString(), replyWindow: "600", active: true, deadline: dl.toString(), signature };
}

describe("owner relay caps under concurrency (security review: check-then-act race)", () => {
  test("RELAY_PER_OWNER_PER_DAY=1: five concurrent terms relays for one owner send exactly one transaction", async () => {
    const h = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const s = await signIn(h);
      const bodies = await Promise.all([1n, 2n, 3n, 4n, 5n].map((n) => termsBody(h, h.owner, 100n + n)));
      const before = await h.pub.getTransactionCount({ address: h.relayer.address });
      const rs = await Promise.all(bodies.map((b) => h.request("/owners/terms", ownerJson(b, s))));
      expect(rs.map((r) => r.status).sort()).toEqual([200, 429, 429, 429, 429]);
      expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before + 1);
    } finally {
      await h.stop();
    }
  });

  test("RELAY_GLOBAL_PER_HOUR=1: five concurrent relays from distinct owners send exactly one transaction", async () => {
    const h = await harness({ env: { RELAY_GLOBAL_PER_HOUR: "1", RELAY_IP_PER_HOUR: "1000" } });
    try {
      const owners = [fresh(), fresh(), fresh(), fresh(), fresh()];
      const prepared = await Promise.all(owners.map(async (o, i) => ({
        s: { ...(await signIn(h, o)), "fly-client-ip": `198.51.100.${70 + i}` }, b: await delegateBody(h, o),
      })));
      const before = await h.pub.getTransactionCount({ address: h.relayer.address });
      const rs = await Promise.all(prepared.map(({ s, b }) => h.request("/owners/delegate", ownerJson(b, s))));
      expect(rs.map((r) => r.status).sort()).toEqual([200, 429, 429, 429, 429]);
      expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before + 1);
    } finally {
      await h.stop();
    }
  });

  test("a refused relay (low relayer balance) frees its reservation, so the owner's one slot is still there", async () => {
    const h = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const tc = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
      const s = await signIn(h);
      await tc.setBalance({ address: h.relayer.address, value: parseEther("0.01") });
      expect((await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 300n), s))).status).toBe(503);
      await tc.setBalance({ address: h.relayer.address, value: parseEther("10") });
      expect((await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 301n), s))).status).toBe(200);
      const { relays } = await import("../src/db/schema");
      const rows = await h.db.select().from(relays);
      expect(rows.length).toBe(1);
      expect(rows[0]!.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    } finally {
      await h.stop();
    }
  });
});

describe("owner relay reservation after broadcast (security review: freed slot after paid gas)", () => {
  test("a relay that fails after its transaction was broadcast keeps its row (hash, failed) and still counts", async () => {
    const h = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const s = await signIn(h);
      const queue = h.runtime.terms!.queue!;
      const before = await h.pub.getTransactionCount({ address: h.relayer.address });
      // The transaction is really sent (gas is paid); only the receipt wait fails.
      const spy = spyOn(queue.pub, "waitForTransactionReceipt").mockImplementationOnce(async () => { throw new Error("receipt timeout"); });
      const r = await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 400n), s));
      spy.mockRestore();
      expect(r.status).toBe(409);
      expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before + 1);
      const { relays } = await import("../src/db/schema");
      const rows = await h.db.select().from(relays);
      expect(rows.length).toBe(1);
      expect(rows[0]!.txHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(rows[0]!.status).toBe("failed");
      const next = await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 401n), s));
      expect(next.status).toBe(429);
    } finally {
      await h.stop();
    }
  });
});

describe("owner relay reservation when the send itself fails (security review finding 7)", () => {
  test("a plain error after simulation passed keeps the row as unknown, and it still counts", async () => {
    const h = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const s = await signIn(h);
      const queue = h.runtime.terms!.queue!;
      const spy = spyOn(queue.wallet, "writeContract").mockImplementationOnce(async () => { throw new Error("socket hang up"); });
      const r = await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 500n), s));
      spy.mockRestore();
      expect(r.status).toBe(409);
      const { relays } = await import("../src/db/schema");
      const rows = await h.db.select().from(relays);
      expect(rows.length).toBe(1);
      expect(rows[0]!.status).toBe("unknown");
      expect(rows[0]!.txHash).toBeNull();
      expect((await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 501n), s))).status).toBe(429);
    } finally {
      await h.stop();
    }
  });

  test("a simulation revert frees the slot (nothing was signed)", async () => {
    const h = await harness({ env: { RELAY_PER_OWNER_PER_DAY: "1" } });
    try {
      const s = await signIn(h);
      const queue = h.runtime.terms!.queue!;
      const spy = spyOn(queue.pub, "simulateContract").mockImplementationOnce(async () => { throw new Error("execution reverted"); });
      expect((await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 600n), s))).status).toBe(409);
      spy.mockRestore();
      const { relays } = await import("../src/db/schema");
      expect((await h.db.select().from(relays)).length).toBe(0);
      expect((await h.request("/owners/terms", ownerJson(await termsBody(h, h.owner, 601n), s))).status).toBe(200);
    } finally {
      await h.stop();
    }
  });
});

describe("owner relay caps (security review: relayer gas drain)", () => {
  test("RELAY_GLOBAL_PER_HOUR caps relays across many owners", async () => {
    const h = await harness({ env: { RELAY_GLOBAL_PER_HOUR: "2", RELAY_IP_PER_HOUR: "1000" } });
    try {
      expect((await relayDelegate(h, fresh(), "198.51.100.11")).status).toBe(200);
      expect((await relayDelegate(h, fresh(), "198.51.100.12")).status).toBe(200);
      const before = await h.pub.getTransactionCount({ address: h.relayer.address });
      const third = await relayDelegate(h, fresh(), "198.51.100.13");
      expect(third.status).toBe(429);
      expect(await third.json()).toMatchObject({ error: "relay_rate_limited" });
      expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before);
    } finally {
      await h.stop();
    }
  });

  test("RELAY_IP_PER_HOUR caps relays from one IP (Fly-Client-IP), and other IPs still pass", async () => {
    const h = await harness({ env: { RELAY_IP_PER_HOUR: "1" } });
    try {
      expect((await relayDelegate(h, fresh(), "203.0.113.50")).status).toBe(200);
      const same = await relayDelegate(h, fresh(), "203.0.113.50");
      expect(same.status).toBe(429);
      expect(await same.json()).toMatchObject({ error: "relay_rate_limited" });
      expect((await relayDelegate(h, fresh(), "203.0.113.51")).status).toBe(200);
    } finally {
      await h.stop();
    }
  });

  test("below RELAYER_MIN_BALANCE_WEI owner relays get 503; the server's own jobs still run", async () => {
    const h = await harness({ env: { RATE_IP_PER_HOUR: "1000", RATE_INBOX_PER_HOUR: "1000" } });
    try {
      const tc = createTestClient({ chain: foundry, mode: "anvil", transport: http(h.anvil.rpcUrl) });
      await tc.setBalance({ address: h.relayer.address, value: parseEther("0.01") });
      // A job: the poller opens a paid knock through the relayer.
      const k = await submittedKnock(h, "low balance");
      await h.runtime.jobs.pollOnce();
      expect((await knockRow(h, k.knockId)).state).toBe("held");

      const before = await h.pub.getTransactionCount({ address: h.relayer.address });
      const d = await relayDelegate(h, h.owner, "198.51.100.20");
      expect(d.status).toBe(503);
      expect(await d.json()).toMatchObject({ error: "relayer_low_balance" });

      const s = await signIn(h);
      const text = "hello";
      const signature = await h.owner.signTypedData({
        domain: knockBondDomain(h.anvil.chainId, h.fx.bond), types: knockBondTypes, primaryType: "Reply",
        message: { knockId: k.knockId as Hex, replyHash: keccak256(toBytes(text)) },
      });
      const r = await h.request(`/knocks/${k.knockId}/reply`, ownerJson({ text, signature }, s));
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ error: "relayer_low_balance" });
      expect(await h.pub.getTransactionCount({ address: h.relayer.address })).toBe(before);
    } finally {
      await h.stop();
    }
  });
});
