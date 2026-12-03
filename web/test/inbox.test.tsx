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

  test("?since=now hides earlier knocks, pins the moment in the address and offers Show all", async () => {
    window.history.replaceState(null, "", "/inbox?since=now");
    try {
      renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
      expect((await screen.findByText(/1 earlier hidden/)).textContent).toContain("New since");
      expect(screen.queryByTestId(`message-${KID}`)).toBeNull();
      expect(screen.getByText(/No knocks yet/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Show all" }).getAttribute("href")).toBe("/inbox");
      expect(window.location.search).toMatch(/^\?since=\d+$/);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  test("a hostile message renders as text", async () => {
    renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
    const msg = await screen.findByTestId(`message-${KID}`);
    expect(msg.textContent).toBe("<script>alert(1)</script>‮gnp.exe");
    expect(document.querySelector("script")).toBeNull();
  });

  test("a replied knock shows its thread; the owner answers and can close it", async () => {
    const calls: unknown[] = [];
    const replied = inbox({
      knocks: [{
        ...inbox().knocks[0]!, state: "replied", replyText: "Yes, which day?", repliedBy: OWNER,
        thread: { open: true, closesAt: "2026-12-10T00:00:00Z", canSend: true, messages: [{ author: "sender", text: "<b>Saturday</b> please", at: "2026-12-03T00:00:00Z" }] },
      }],
    });
    renderWith(<InboxPage />, {
      wallet: wallet().w,
      api: {
        inbox: async () => replied, terms: termsApi,
        threadReply: async (id: string, text: string) => { calls.push(["reply", id, text]); return {} as never; },
        closeThread: async (id: string) => { calls.push(["close", id]); return {}; },
      },
    });
    const msg = await screen.findByText("<b>Saturday</b> please");
    expect(screen.getByText(/Open until 2026-12-10 00:00 UTC/)).toBeTruthy(); // never the browser's locale
    // One conversation in time order: the paid knock, the reply that refunded it, then the free follow-up.
    const notes = [...document.querySelectorAll("li li p:first-child")].map((p) => p.textContent);
    expect(notes).toEqual(["Sender · paid knock with a deposit", "You · reply, deposit refunded to the sender", "Sender · follow-up, no deposit"]);
    expect(document.querySelector("b")).toBeNull();
    expect(msg).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/answer in the thread/i), { target: { value: "Booked for Saturday." } });
    fireEvent.click(screen.getByRole("button", { name: /send in thread/i }));
    await waitFor(() => expect(calls).toContainEqual(["reply", KID, "Booked for Saturday."]));
    fireEvent.click(screen.getByRole("button", { name: /close thread/i }));
    await waitFor(() => expect(calls).toContainEqual(["close", KID]));
  });

  test("held knocks are listed by stake, biggest first, with the multiple of the minimum", async () => {
    const base = inbox().knocks[0]!;
    const k = (id: string, amount: string) => ({ ...base, knockId: id as `0x${string}`, amount, floorAmount: "1000000", message: `msg ${id}` });
    renderWith(<InboxPage />, {
      wallet: wallet().w,
      api: { inbox: async () => inbox({ knocks: [k("0x01", "1000000"), k("0x02", "5000000"), k("0x03", "2500000")] }), terms: termsApi },
    });
    await screen.findByTestId("message-0x02");
    const order = [...document.querySelectorAll("[data-testid^='message-']")].map((e) => e.getAttribute("data-testid"));
    expect(order).toEqual(["message-0x02", "message-0x03", "message-0x01"]);
    expect(screen.getByText("5× the minimum")).toBeTruthy();
    expect(screen.getByText("2.5× the minimum")).toBeTruthy();
    expect(screen.queryByText("1× the minimum")).toBeNull();
  });

  test("while junking, the button shows a spinner and what it waits for: the wallet, then the chain", async () => {
    let releaseSign!: () => void;
    let releaseChain!: () => void;
    const { w } = wallet();
    const slow: Wallet = { ...w, signTypedData: () => new Promise((r) => { releaseSign = () => r("0xsig" as Hex); }) };
    renderWith(<InboxPage />, {
      wallet: slow,
      api: {
        inbox: async () => inbox(), terms: termsApi,
        junk: () => new Promise((r) => { releaseChain = () => r({ txHash: "0xabc" } as never); }),
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /junk/i }));
    expect(await screen.findByText("Confirm in your wallet…")).toBeTruthy();
    expect(document.querySelector(".animate-spin, [class*='animate-spin']")).not.toBeNull();
    releaseSign();
    expect(await screen.findByText("Waiting for the chain…")).toBeTruthy();
    releaseChain();
    await waitFor(() => expect(screen.queryByText("Waiting for the chain…")).toBeNull());
    expect(await screen.findByText(/Marked as junk/)).toBeTruthy();
  });

  test("each knock links to its receipt", async () => {
    renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
    const link = await screen.findByRole("link", { name: /receipt/i });
    expect(link.getAttribute("href")).toBe(`/k/${KID}`);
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
    const box = await screen.findByLabelText(/your reply/i);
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

  test("the note is capped at 500 characters and carries the label 'may appear in replies; no secrets'", async () => {
    renderWith(<InboxPage />, { wallet: wallet().w, api: { inbox: async () => inbox(), terms: termsApi } });
    const note = await screen.findByLabelText(/note for your agent/i);
    expect(note.getAttribute("maxlength")).toBe("500");
    expect(note.closest("label")!.textContent).toContain("may appear in replies; no secrets");
  });

  // B3: the server returns delegateAddress null when DELEGATE_MASTER_SECRET is unset.
  test("with no delegate address the switch is disabled and says the delegate is not configured", async () => {
    const { w, log } = wallet();
    renderWith(<InboxPage />, { wallet: w, api: { inbox: async () => inbox({ delegateAddress: null }), terms: termsApi } });
    expect(await screen.findByText("Delegate not configured on this server")).toBeTruthy();
    expect(screen.getByRole("button", { name: /turn on/i }).hasAttribute("disabled")).toBe(true);
    expect(log).toEqual([]);
  });

  // Final review Important 1: the signed-in view works after a reload, when the wallet starts disconnected.
  test("after a reload, Reply connects the wallet first and then signs", async () => {
    let connected = false;
    const log: string[] = [];
    const w: Wallet = {
      address: () => (connected ? OWNER : undefined),
      chainId: () => (connected ? 133 : undefined),
      connect: async () => { log.push("connect"); connected = true; },
      switchChain: async (id) => { log.push(`switch:${id}`); },
      signTypedData: async () => { log.push("sign"); return "0xsig" as Hex; },
      signMessage: async () => "0xmsg" as Hex,
      readNonce: async () => 0n,
    };
    const sent: unknown[] = [];
    renderWith(<InboxPage />, {
      wallet: w,
      api: { inbox: async () => inbox(), terms: termsApi, reply: async (id: string, b: unknown) => { sent.push(id, b); return { txHash: "0xtx" as Hex }; } },
    });
    fireEvent.click(await screen.findByRole("button", { name: /reply and refund/i }));
    await waitFor(() => expect(sent.length).toBe(2));
    expect(log).toEqual(["connect", "sign"]);
  });

  test("a wallet on another account is told to switch account, and no API is called", async () => {
    const other = { ...wallet().w, address: () => "0x00000000000000000000000000000000000000f6" as Address };
    let junked = false;
    renderWith(<InboxPage />, { wallet: other, api: { inbox: async () => inbox(), terms: termsApi, junk: async () => { junked = true; return { txHash: "0x" as Hex }; } } });
    fireEvent.click(await screen.findByRole("button", { name: /junk/i }));
    expect(await screen.findByText(/switch your wallet to account/i)).toBeTruthy();
    expect(junked).toBe(false);
  });

  // Final review Important 2: Sign out must clear the inbox from the screen.
  test("Sign out shows the sign-in view and no message text", async () => {
    let signedIn = true;
    renderWith(<InboxPage />, {
      wallet: wallet().w,
      api: {
        inbox: async () => { if (!signedIn) throw new ApiError(401, "not_signed_in", "Sign in first."); return inbox(); },
        logout: async () => { signedIn = false; return {}; },
        terms: termsApi,
      },
    });
    fireEvent.click(await screen.findByRole("button", { name: /sign out/i }));
    expect(await screen.findByRole("button", { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByText("Asks about pricing")).toBeNull();
  });

});
