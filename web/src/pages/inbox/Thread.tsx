import { useState } from "react";
import { MICRO_LABEL } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import type { KnockThread } from "../../api/types";
import { formatUnix } from "../../ui/format";
import { TEXT_AREA } from "../../ui/status";
import { messageOf } from "./errors";

/** The thread after a reply: the sender's follow-ups and the owner's answers, as plain text. */
export function Thread({ knockId, thread, onDone }: { knockId: string; thread: KnockThread; onDone: () => void }) {
  const { api } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      onDone();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const send = () => run(async () => { await api.threadReply(knockId, text); setText(""); });
  const close = () => run(() => api.closeThread(knockId));
  // The app's one date format, independent of the browser's language.
  const closes = thread.closesAt ? formatUnix(String(Math.floor(Date.parse(thread.closesAt) / 1000))) : null;

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className={MICRO_LABEL}>Thread with the sender</p>
        <p className="text-[11.5px] text-muted-foreground">{thread.open ? `Open until ${closes} · no deposit needed` : "Closed"}</p>
      </div>
      {thread.messages.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">No follow-up yet. The sender can answer your reply here.</p>
      ) : (
        <ol className="space-y-2">
          {thread.messages.map((m, i) => (
            <li key={i} className={m.author === "owner" ? "ml-8" : "mr-8"}>
              <p className="text-[11px] text-muted-foreground">{m.author === "owner" ? "You" : "Sender"}</p>
              <p className={`mt-0.5 whitespace-pre-wrap break-words rounded-lg p-2.5 text-sm ${m.author === "owner" ? "border border-status-ok/30 bg-status-ok/5" : "bg-muted"}`}>
                {m.text}
              </p>
            </li>
          ))}
        </ol>
      )}
      {thread.open ? (
        <div className="space-y-2">
          <label className="flex flex-col gap-1.5">
            <span className="sr-only">Answer in the thread</span>
            <textarea aria-label="Answer in the thread" className={TEXT_AREA} rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Answer the sender" />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || text.trim().length === 0} onClick={send}>Send in thread</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>Close thread</Button>
          </div>
        </div>
      ) : null}
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
    </div>
  );
}
