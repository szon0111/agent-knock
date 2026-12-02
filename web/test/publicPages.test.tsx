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
    expect(screen.getAllByRole("link", { name: /knock\.md/i }).every((a) => a.getAttribute("href") === "/knock.md")).toBe(true);
    expect(screen.getByRole("link", { name: /open your inbox/i }).getAttribute("href")).toBe("/inbox");
  });
});

const TX_PAY = "0x545c7a5e24d7a7f326503d5cd2e31379f0de81dc9d49d9018619e58ef3904e90";
const TX_OPEN = "0xc462dc644110d5f3a5228a6de1b3a64064a3f59b9a26ca14bd89d852e6da5029";
const TX_EXP = "0xb4e5169d5a57a64f64f3ba5835831a42921f7b2f8f79c44951f98e168e43b197";
const t0 = Date.parse("2026-12-02T12:40:25Z");
const at = (s: number) => new Date(t0 + s * 1000).toISOString();
function receipt(over: Record<string, unknown> = {}) {
  return {
    knockId: "0xk1", state: "expired", final: true, hspMode: "live", owner: OWNER, payer: PAYER,
    depositAddress: "0x00000000000000000000000000000000000000e5", token: "0x00000000000000000000000000000000000000f6",
    decimals: 6, symbol: "USDC", amount: "1000201", tokenTotalRaw: "1000201", createdAt: at(0), deliveredAt: at(218),
    replyBy: "1796215728", hspStatus: "payment-safe", paymentTx: TX_PAY, attributionVerified: true,
    paymentChainId: 11155111, paymentContract: "0x6885c872a716fc0e78821b48985ab895b2ac0b6c", termsChainId: 133, termsTx: null,
    hsp: [
      { tool: "create_order", at: at(1), ok: true, status: null },
      { tool: "get_order", at: at(1), ok: true, status: null },
      { tool: "prepare_payment", at: at(2), ok: true, status: null },
      { tool: "finalize_payment", at: at(5), ok: true, status: null },
      { tool: "submit_payment", at: at(6), ok: true, status: "payment-submitted" },
      { tool: "query_payment", at: at(20), ok: true, status: "payment-included" },
      { tool: "query_payment", at: at(215), ok: true, status: "payment-safe" },
    ],
    chain: [
      { event: "Opened", txHash: TX_OPEN, blockNumber: "12256775" },
      { event: "Expired", txHash: TX_EXP, blockNumber: "12256801" },
    ],
    ...over,
  } as never;
}

describe("Home overview", () => {
  test("tells the newest knock as its records with explorer links, and lists the counts and receipts", async () => {
    renderWith(<Home />, {
      api: {
        stats: async () => ({
          hspMode: "live", paymentChainId: 11155111, decimals: 6, symbol: "USDC", settled: 3, refunded: 2, forfeited: 1, held: 0,
          latest: [
            { knockId: "0xk1", state: "expired", amount: "1000201", attributionVerified: true, deliveredAt: at(210), settleSeconds: 210 },
            { knockId: "0xbb", state: "junked", amount: "1000201", attributionVerified: true, deliveredAt: at(217), settleSeconds: 217 },
          ],
        }) as never,
        receipt: async () => receipt(),
      },
    });
    expect(await screen.findByText("settled through HSP")).toBeTruthy();
    const count = (label: string) => screen.getByText(label, { selector: "p" }).previousSibling?.textContent;
    expect(count("settled through HSP")).toBe("3");
    expect(count("refunded")).toBe("2");
    expect(count("kept by the owner")).toBe("1");
    expect(screen.getByText(/All on live HSP/i)).toBeTruthy();
    expect(screen.getByText(/settled by HSP in 3 min 30 s/i)).toBeTruthy();
    await screen.findByText(/attribution verified/i);
    const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/k/0xk1");
    expect(hrefs).toContain("/k/0xbb");
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_PAY}`);
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_OPEN}`);
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_EXP}`);
  });
});

describe("KnockPage (the knock receipt)", () => {
  test("shows HSP's steps, the payment, attribution and each transaction with an explorer link", async () => {
    renderWith(<KnockPage id="0xk1" />, { api: { receipt: async () => receipt() } });
    expect(await screen.findByText("create_order")).toBeTruthy();
    for (const tool of ["get_order", "prepare_payment", "finalize_payment", "submit_payment"]) expect(screen.getByText(tool)).toBeTruthy();
    expect(screen.getByText("payment-safe")).toBeTruthy();
    expect(screen.getByText(/attribution verified/i)).toBeTruthy();
    expect(screen.getByText("1.000201 USDC")).toBeTruthy();
    const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_PAY}`);
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_OPEN}`);
    expect(hrefs).toContain(`https://sepolia.etherscan.io/tx/${TX_EXP}`);
    expect(screen.getByText(/refunded to the sender/i)).toBeTruthy();
  });

  test("a junked knock says the deposit went to the owner", async () => {
    renderWith(<KnockPage id="0xk1" />, {
      api: { receipt: async () => receipt({ state: "junked", chain: [{ event: "Opened", txHash: TX_OPEN, blockNumber: "1" }, { event: "Junked", txHash: TX_EXP, blockNumber: "2" }] }) },
    });
    expect(await screen.findByText(/kept by the owner/i)).toBeTruthy();
  });

  test("a knock still settling shows what it waits for, and no outcome yet", async () => {
    renderWith(<KnockPage id="0xk1" />, {
      api: { receipt: async () => receipt({ state: "submitted", final: false, hspStatus: "payment-included", paymentTx: null, attributionVerified: null, chain: [], hsp: (receipt() as any).hsp.slice(0, 6) }) },
    });
    expect(await screen.findByText(/waiting for payment-safe/i)).toBeTruthy();
    expect(screen.queryByText(/refunded to the sender/i)).toBeNull();
  });

  test("with the token: the token is sent, and the reply shows as plain text", async () => {
    let tokenSeen: string | undefined;
    renderWith(<KnockPage id="0xk1" token="tok" />, {
      api: {
        receipt: async (_id: string, token?: string) => {
          tokenSeen = token;
          return receipt({ state: "replied", replyText: "<b>thanks</b>\nbye", repliedBy: "agent",
            chain: [{ event: "Opened", txHash: TX_OPEN, blockNumber: "1" }, { event: "Replied", txHash: TX_EXP, blockNumber: "2" }] });
        },
      },
    });
    expect(await screen.findByTestId("reply-text")).toBeTruthy();
    expect(tokenSeen).toBe("tok");
    expect(screen.getByTestId("reply-text").textContent).toBe("<b>thanks</b>\nbye");
    expect(document.querySelector("b")).toBeNull();
  });

  test("when the chain could not be read, no transaction link is guessed", async () => {
    renderWith(<KnockPage id="0xk1" />, { api: { receipt: async () => receipt({ chain: null }) } });
    expect(await screen.findByText("create_order")).toBeTruthy();
    const hrefs = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).not.toContain(`https://sepolia.etherscan.io/tx/${TX_OPEN}`);
    expect(screen.getByText(/could not read the payment chain/i)).toBeTruthy();
  });

  test("an unknown knock shows the server's message", async () => {
    renderWith(<KnockPage id="0xnope" />, {
      api: { receipt: async () => { const { ApiError } = await import("../src/api/client"); throw new ApiError(404, "not_found", "No such knock."); } },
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
    expect(screen.getByTestId("knock-instruction").textContent).toContain(`/knock.md and follow it to deliver one message to the Agent Knock inbox ${OWNER}`);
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
