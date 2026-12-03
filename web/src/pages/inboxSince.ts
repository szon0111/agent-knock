/**
 * A clean inbox view for demos: `/inbox?since=now` shows only knocks created after the page opened.
 * The page then rewrites the address to `?since=<ms>`, so a refresh keeps the same moment.
 * It only hides knocks in this view; nothing is deleted, and every receipt stays public.
 */
export function sinceFromSearch(search: string, now: number): number | null {
  const v = new URLSearchParams(search).get("since");
  if (v === "now") return now;
  if (v !== null && /^\d{1,15}$/.test(v)) return Number(v);
  return null;
}

export function knocksSince<T extends { createdAt: string }>(knocks: T[], since: number | null): T[] {
  return since === null ? knocks : knocks.filter((k) => Date.parse(k.createdAt) >= since);
}
