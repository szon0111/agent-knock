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
