import { useState } from "react";
import { Spinner } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import type { InboxKnock, KnockThread } from "../../api/types";
import { formatUnix } from "../../ui/format";
import { TEXT_AREA } from "../../ui/status";
import { messageOf } from "./errors";

type Bubble = { side: "sender" | "owner"; who: string; note: string; text: string; testId?: string };

/**
 * The whole conversation of one knock, in time order: the paid message, the reply that settled the
 * deposit, then any follow-ups. The sender is always on the left, the owner's side on the right. Each
 * message says who sent it and what it did with the money. Text is shown as plain text.
 */
export function Conversation({ k, owner }: { k: InboxKnock; owner: string }) {
  const mine = k.repliedBy?.toLowerCase() === owner.toLowerCase();
  const bubbles: Bubble[] = [
    { side: "sender", who: "Sender", note: "paid knock with a deposit", text: k.message, testId: `message-${k.knockId}` },
  ];
  if (k.replyText != null) {
    bubbles.push({ side: "owner", who: mine ? "You" : "Your agent", note: "reply, deposit refunded to the sender", text: k.replyText });
  }
  for (const m of k.thread?.messages ?? []) {
    bubbles.push(m.author === "sender"
      ? { side: "sender", who: "Sender", note: "follow-up, no deposit", text: m.text }
      : { side: "owner", who: "You", note: "answer", text: m.text });
  }
  const ending = k.state === "junked" ? "You marked this knock as junk and kept the deposit."
    : k.state === "expired" ? "No reply before the deadline. The deposit went back to the sender." : null;

  return (
    <ol className="space-y-3">
      {bubbles.map((b, i) => (
        <li key={i} className={b.side === "owner" ? "ml-6 sm:ml-12" : "mr-6 sm:mr-12"}>
          <p className={`text-[11.5px] text-muted-foreground ${b.side === "owner" ? "text-right" : ""}`}>
            <span className="font-medium text-foreground">{b.who}</span> · {b.note}
          </p>
          <p
            data-testid={b.testId}
            className={`mt-1 whitespace-pre-wrap break-words rounded-xl p-3 text-sm ${b.side === "owner" ? "border border-status-ok/30 bg-status-ok/5" : "bg-muted"}`}
          >
            {b.text}
          </p>
        </li>
      ))}
      {ending ? <li className="text-center text-[12.5px] text-muted-foreground">{ending}</li> : null}
    </ol>
  );
}

/** After a reply: answer the sender in the thread, or close it. No money moves. */
export function ThreadComposer({ knockId, thread, onDone }: { knockId: string; thread: KnockThread; onDone: () => void }) {
  const { api } = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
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

  // The app's one date format, independent of the browser's language.
  const closes = thread.closesAt ? formatUnix(String(Math.floor(Date.parse(thread.closesAt) / 1000))) : null;
  if (!thread.open) return <p className="text-[12.5px] text-muted-foreground">The conversation is closed. The sender can knock again.</p>;

  return (
    <div className="space-y-2">
      <label className="flex flex-col gap-1.5">
        <span className="sr-only">Answer in the thread</span>
        <textarea aria-label="Answer in the thread" className={TEXT_AREA} rows={2} maxLength={2000} value={text}
          onChange={(e) => setText(e.target.value)} placeholder="Answer the sender" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy || text.trim().length === 0} onClick={() => { setSending(true); void run(async () => { await api.threadReply(knockId, text); setText(""); }).finally(() => setSending(false)); }}>
          {sending ? <span className="inline-flex items-center gap-2"><Spinner /> Sending…</span> : "Send in thread"}
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => run(() => api.closeThread(knockId))}>Close thread</Button>
        <span className="text-[12px] text-muted-foreground">Open until {closes} · follow-ups need no deposit</span>
      </div>
      {error ? <p className="text-destructive text-sm">{error}</p> : null}
    </div>
  );
}
