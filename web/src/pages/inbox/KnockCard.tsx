import { Ban, Bot, ReceiptText, Reply } from "lucide-react";
import { useState } from "react";
import type { Address } from "viem";
import { MICRO_LABEL, StatusPill } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import type { InboxKnock } from "../../api/types";
import { signJunk, signReply, type Wallet } from "../../sign/flow";
import { formatToken, formatUnix } from "../../ui/format";
import { OutcomeText, stateTone, TEXT_AREA, type Outcome } from "../../ui/status";
import { messageOf } from "./errors";

const SUGGESTION_TONE: Record<string, "ok" | "warn" | "info"> = { reply: "ok", junk: "warn", "ask owner": "info" };

/** Where the deposit stands, in one line. */
function fate(k: InboxKnock): string {
  if (k.state === "replied") return "Refunded to the sender";
  if (k.state === "junked") return "Deposit kept by you";
  if (k.state === "expired") return "Refunded at the deadline";
  return `Reply by ${formatUnix(k.replyBy)}`;
}

export function KnockCard({ k, owner, wallet, onDone }: { k: InboxKnock; owner: Address; wallet: Wallet; onDone: () => void }) {
  const { api, cfg } = useApp();
  const [text, setText] = useState(k.draft ?? "");
  const [status, setStatus] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);

  async function run(done: string, action: () => Promise<{ txHash: string }>) {
    setStatus(null);
    setBusy(true);
    try {
      const r = await action();
      setStatus({ text: done, ok: true, tx: r.txHash, chainId: cfg.paymentChainId });
      onDone();
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  const reply = () => run("Reply sent. The deposit goes back to the sender.", async () => api.reply(k.knockId, await signReply(wallet, cfg, { knockId: k.knockId, text, owner })));
  const junk = () => run("Marked as junk. The deposit is yours.", async () => api.junk(k.knockId, await signJunk(wallet, cfg, { knockId: k.knockId, owner })));

  return (
    <li className="space-y-4 rounded-xl border border-border bg-card p-4 transition-shadow duration-150 hover:shadow-[0_6px_20px_-12px_rgb(30_50_120/0.25)] sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-baseline gap-1.5">
            <span className="font-money font-semibold text-[24px] text-foreground leading-none">
              {cfg.decimals !== null ? formatToken(k.amount, cfg.decimals) : k.amount}
            </span>
            <span className="text-muted-foreground text-sm">deposit</span>
          </p>
          <p className="mt-1.5 font-mono text-muted-foreground text-xs" title={k.payer}>
            from {k.payer.slice(0, 6)}…{k.payer.slice(-4)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <StatusPill tone={stateTone(k.state)}>{k.state}</StatusPill>
          <span className="text-[11.5px] text-muted-foreground">{fate(k)}</span>
        </div>
      </div>
      {k.summary || k.suggestion ? (
        <div className="rounded-lg border border-border bg-muted/40 p-3">
          <p className="flex items-center gap-1.5 font-semibold text-[10px] text-muted-foreground uppercase tracking-[0.8px]">
            <Bot aria-hidden className="size-3.5" strokeWidth={1.9} /> Your receiving agent
          </p>
          {k.summary ? <p className="mt-1.5 font-semibold text-[14.5px] text-foreground leading-snug">{k.summary}</p> : null}
          {k.suggestion ? (
            <p className="mt-2 flex items-center gap-1.5 text-muted-foreground text-xs">
              Suggests <StatusPill tone={SUGGESTION_TONE[k.suggestion] ?? "info"}>{k.suggestion}</StatusPill>
            </p>
          ) : null}
        </div>
      ) : null}
      <div>
        <p className={MICRO_LABEL}>Message</p>
        <p data-testid={`message-${k.knockId}`} className="mt-1.5 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
          {k.message}
        </p>
      </div>
      {k.replyText != null ? (
        <div>
          <p className={MICRO_LABEL}>{k.repliedBy?.toLowerCase() === owner.toLowerCase() ? "Your reply" : "Your agent's reply"}</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words rounded-lg border border-status-ok/30 bg-status-ok/5 p-3 text-sm">{k.replyText}</p>
        </div>
      ) : null}
      {k.state === "held" ? (
        <div className="space-y-3">
          <label className="flex flex-col gap-1.5">
            <span className={MICRO_LABEL}>Reply text</span>
            <textarea className={TEXT_AREA} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || text.length === 0} onClick={reply}>
              <Reply />
              Reply and refund
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={junk}>
              <Ban />
              Junk (keep the deposit)
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <OutcomeText outcome={status} />
        <a href={`/k/${k.knockId}`} className="ml-auto inline-flex items-center gap-1 font-medium text-[12.5px] text-primary hover:underline">
          <ReceiptText aria-hidden className="size-3.5" /> Receipt
        </a>
      </div>
    </li>
  );
}
