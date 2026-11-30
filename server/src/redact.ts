import { DrizzleQueryError } from "drizzle-orm/errors";

/**
 * Replaces every URL in `text` with its scheme and host only: userinfo, path,
 * query and fragment are dropped, because RPC URLs can carry API keys. Use it on
 * every error message written to the log.
 */
export function redact(text: unknown): string {
  return String(text).replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s/?#"'<>()]*)[^\s"'<>()]*/gi, (_m, scheme: string, authority: string) => {
    const host = authority.slice(authority.lastIndexOf("@") + 1);
    return `${scheme}://${host}`;
  });
}

/**
 * The message of an unknown thrown value, redacted. A failed database query
 * (drizzle's DrizzleQueryError) is reduced to its cause: its own message lists
 * the query's params, which can hold session IDs, notes and reply text.
 */
export function errText(e: unknown): string {
  if (e instanceof DrizzleQueryError) return `database query failed: ${errText(e.cause ?? "unknown cause")}`;
  return redact(e instanceof Error ? e.message : e);
}

/** errText plus the stack frames (never the stack's first line, which repeats the message). */
export function errDetail(e: unknown): string {
  const frames = e instanceof Error && e.stack ? e.stack.split("\n").filter((l) => /^\s+at /.test(l)).join("\n") : "";
  return frames ? `${errText(e)}\n${redact(frames)}` : errText(e);
}
