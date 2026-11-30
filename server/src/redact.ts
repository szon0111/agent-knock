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

/** The message of an unknown thrown value, redacted. */
export function errText(e: unknown): string {
  return redact(e instanceof Error ? e.message : e);
}
