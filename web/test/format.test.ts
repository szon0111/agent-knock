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
