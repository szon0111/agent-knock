import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { OutcomeText } from "../src/ui/status";

afterEach(cleanup);
const TX = "0x491cbb45ab4a08ea0eb27a4810d7165c3f55877297db635df08aa86a73e50957";

test("a sent transaction shows a short hash linked to the explorer, not the full hash", () => {
  render(<OutcomeText outcome={{ text: "Reply sent", ok: true, tx: TX, chainId: 11155111 }} />);
  expect(screen.getByText("Reply sent")).toBeTruthy();
  const a = screen.getByRole("link");
  expect(a.getAttribute("href")).toBe(`https://sepolia.etherscan.io/tx/${TX}`);
  expect(a.textContent).toContain("0x491cbb…0957");
  expect(document.body.textContent).not.toContain(TX);
});

test("without a known explorer the short hash is plain text", () => {
  render(<OutcomeText outcome={{ text: "Reply sent", ok: true, tx: TX, chainId: 31337 }} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(document.body.textContent).toContain("0x491cbb…0957");
});

test("an error stays a red sentence", () => {
  render(<OutcomeText outcome={{ text: "The wallet refused.", ok: false }} />);
  expect(screen.getByText("The wallet refused.").className).toContain("text-destructive");
});
