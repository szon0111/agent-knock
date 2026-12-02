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

export function KnockCard({ k, owner, wallet, onDone }: { k: InboxKnock; owner: Address; wallet: Wallet; onDone: () => void }) {
  const { api, cfg } = useApp();
  const [text, setText] = useState(k.draft ?? "");
  const [status, setStatus] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<{ txHash: string }>) {
    setStatus(null);
    setBusy(true);
    try {
      const r = await action();
      setStatus({ text: `Sent. Transaction ${r.txHash}.`, ok: true });
      onDone();
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  const reply = () => run(async () => api.reply(k.knockId, await signReply(wallet, cfg, { knockId: k.knockId, text, owner })));
  const junk = () => run(async () => api.junk(k.knockId, await signJunk(wallet, cfg, { knockId: k.knockId, owner })));

  return (
    <li className="space-y-3 rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-baseline gap-1.5">
            <span className="font-money font-semibold text-[22px] text-foreground leading-none">
              {cfg.decimals !== null ? formatToken(k.amount, cfg.decimals) : k.amount}
            </span>
            <span className="text-muted-foreground text-sm">deposited</span>
          </p>
          <p className="mt-1.5 break-all font-mono text-muted-foreground text-xs">from {k.payer}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <StatusPill tone={stateTone(k.state)}>{k.state}</StatusPill>
          <span className="font-money text-[11.5px] text-muted-foreground">reply by {formatUnix(k.replyBy)}</span>
          <a href={`/k/${k.knockId}`} className="inline-flex items-center gap-1 text-[11.5px] text-primary hover:underline">
            <ReceiptText aria-hidden className="size-3.5" /> Receipt
          </a>
        </div>
      </div>
      {k.summary ? <p className="font-semibold text-foreground">{k.summary}</p> : null}
      {k.suggestion ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <Bot aria-hidden className="size-3.5" strokeWidth={1.9} />
          Agent suggests: {k.suggestion}
        </p>
      ) : null}
      <p data-testid={`message-${k.knockId}`} className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
        {k.message}
      </p>
      {k.replyText != null ? (
        <p className="whitespace-pre-wrap break-words rounded-lg bg-primary/5 p-3 text-sm">Reply ({k.repliedBy ?? "unknown"}): {k.replyText}</p>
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
      <OutcomeText outcome={status} />
    </li>
  );
}
