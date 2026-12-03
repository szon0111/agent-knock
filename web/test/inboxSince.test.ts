import { describe, expect, test } from "bun:test";
import { knocksSince, sinceFromSearch } from "../src/pages/inboxSince";

const NOW = Date.parse("2026-12-03T06:10:00Z");

describe("sinceFromSearch", () => {
  test("no parameter means no filter", () => {
    expect(sinceFromSearch("", NOW)).toBeNull();
    expect(sinceFromSearch("?x=1", NOW)).toBeNull();
  });
  test("since=now pins the moment the page opened", () => {
    expect(sinceFromSearch("?since=now", NOW)).toBe(NOW);
  });
  test("since=<ms> keeps a pinned moment across a refresh", () => {
    expect(sinceFromSearch(`?since=${NOW - 5000}`, NOW)).toBe(NOW - 5000);
  });
  test("anything else is ignored", () => {
    expect(sinceFromSearch("?since=yesterday", NOW)).toBeNull();
    expect(sinceFromSearch("?since=-5", NOW)).toBeNull();
  });
});

describe("knocksSince", () => {
  const k = (createdAt: string) => ({ createdAt });
  test("keeps only knocks created at or after the moment", () => {
    const list = [k("2026-12-03T06:11:00Z"), k("2026-12-03T06:10:00Z"), k("2026-12-03T05:59:00Z")];
    expect(knocksSince(list, NOW)).toEqual(list.slice(0, 2));
  });
  test("null keeps everything", () => {
    const list = [k("2026-12-02T00:00:00Z")];
    expect(knocksSince(list, null)).toEqual(list);
  });
});
