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
