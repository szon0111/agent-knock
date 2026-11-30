import { formatUnits } from "viem";

export function formatUsd(cents: bigint): string {
  const d = cents / 100n;
  const c = (cents % 100n).toString().padStart(2, "0");
  return `$${d}.${c}`;
}

/** "1", "1.5", "2.05" → cents. At least 1 cent; at most two decimals. */
export function parseUsd(text: string): bigint {
  const t = text.trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) throw new Error("Enter an amount in US dollars, such as 1 or 1.50.");
  const cents = BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  if (cents < 1n) throw new Error("The deposit must be at least $0.01.");
  return cents;
}

export function formatWindow(seconds: bigint): string {
  const s = Number(seconds);
  if (s % 3600 === 0) return s === 3600 ? "1 hour" : `${s / 3600} hours`;
  if (s % 60 === 0) return s === 60 ? "1 minute" : `${s / 60} minutes`;
  return `${s} seconds`;
}

export function formatToken(raw: string, decimals: number): string {
  return formatUnits(BigInt(raw), decimals);
}

export function formatUnix(secondsText: string): string {
  const d = new Date(Number(secondsText) * 1000);
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The knock token travels only in the URL fragment (#t=…), which the browser never sends to the server. */
export function tokenFromHash(hash: string): string | undefined {
  const m = /(?:^#|&)t=([A-Za-z0-9_-]+)(?:&|$)/.exec(hash);
  return m?.[1];
}
