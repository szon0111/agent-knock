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
    const td = signed[0] as { domain: Record<string, unknown>; message: Record<string, unknown> };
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

// Final review Important 1: after a reload wagmi is disconnected until connect() or reconnect().
describe("connection and account before signing", () => {
  function lazyWallet(account: Address = OWNER) {
    let connected = false;
    const log: string[] = [];
    const w: Wallet = {
      address: () => (connected ? account : undefined),
      chainId: () => (connected ? 133 : undefined),
      connect: async () => { log.push("connect"); connected = true; },
      switchChain: async (id) => { log.push(`switch:${id}`); },
      signTypedData: async () => { log.push("sign"); return "0xsig" as Hex; },
      signMessage: async () => "0xmsg" as Hex,
      readNonce: async () => 0n,
    };
    return { w, log };
  }

  test("a wallet that is not connected is connected first, then signs", async () => {
    const { w, log } = lazyWallet();
    await signReply(w, cfg, { knockId: `0x${"11".repeat(32)}`, text: "x", owner: OWNER });
    expect(log).toEqual(["connect", "sign"]);
  });

  test("a different account than the inbox owner is refused before any signature", async () => {
    const { w, log } = lazyWallet(DELEGATE);
    const e = await signJunk(w, cfg, { knockId: `0x${"11".repeat(32)}`, owner: OWNER }).catch((x) => x);
    expect(e).toBeInstanceOf(FlowError);
    expect(e.code).toBe("wrong_account");
    expect(e.message).toContain(OWNER);
    expect(log).not.toContain("sign");
  });
});
