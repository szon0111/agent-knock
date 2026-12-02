import { useState } from "react";
import type { Address } from "viem";
import { MICRO_LABEL, StatusPill } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import type { InboxKnock } from "../../api/types";
import { signJunk, signReply, type Wallet } from "../../sign/flow";
import { formatToken, formatUnix } from "../../ui/format";
import { OutcomeText, PhaseLabel, stateTone, TEXT_AREA, type Outcome, type Phase } from "../../ui/status";
import { messageOf } from "./errors";
import { Conversation, ThreadComposer } from "./Thread";

const SUGGESTION_TONE: Record<string, "ok" | "warn" | "info"> = { reply: "ok", junk: "warn", "ask owner": "info" };

/** Where the deposit stands, in one line. */
function fate(k: InboxKnock): string {
  if (k.state === "replied") return "Refunded to the sender";
  if (k.state === "junked") return "Deposit kept by you";
  if (k.state === "expired") return "Refunded at the deadline";
  return `Reply by ${formatUnix(k.replyBy)}`;
}

/** "5× the minimum" when the sender staked more than the inbox's minimum. */
function stakeLabel(k: InboxKnock): string | null {
  if (!k.floorAmount) return null;
  const a = BigInt(k.amount);
  const f = BigInt(k.floorAmount);
  if (f <= 0n || a <= f) return null;
  const tenths = Number((a * 10n) / f);
  return `${tenths % 10 === 0 ? tenths / 10 : (tenths / 10).toFixed(1)}× the minimum`;
}

export function KnockCard({ k, owner, wallet, onDone }: { k: InboxKnock; owner: Address; wallet: Wallet; onDone: () => void }) {
  const { api, cfg } = useApp();
  const [text, setText] = useState(k.draft ?? "");
  const [status, setStatus] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>(null);
  const [active, setActive] = useState<"reply" | "junk" | null>(null);

  /** Sign with the wallet, then relay; the clicked button shows which wait it is in. */
  async function run(which: "reply" | "junk", done: string, sign: () => Promise<unknown>, send: (body: never) => Promise<{ txHash: string }>) {
    setStatus(null);
    setBusy(true);
    setActive(which);
    try {
      setPhase("wallet");
      const body = await sign();
      setPhase("chain");
      const r = await send(body as never);
      setStatus({ text: done, ok: true, tx: r.txHash, chainId: cfg.paymentChainId });
      onDone();
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    } finally {
      setBusy(false);
      setPhase(null);
      setActive(null);
    }
  }

  const reply = () => run("reply", "Reply sent. The deposit goes back to the sender.",
    () => signReply(wallet, cfg, { knockId: k.knockId, text, owner }), (b) => api.reply(k.knockId, b));
  const junk = () => run("junk", "Marked as junk. The deposit is yours.",
    () => signJunk(wallet, cfg, { knockId: k.knockId, owner }), (b) => api.junk(k.knockId, b));

  return (
    <li className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-baseline gap-1.5">
            <span className="font-money font-semibold text-[24px] text-foreground leading-none">
              {cfg.decimals !== null ? formatToken(k.amount, cfg.decimals) : k.amount}
            </span>
            <span className="text-muted-foreground text-sm">deposit</span>
            {stakeLabel(k) ? <span className="ml-1 rounded-full bg-primary/10 px-2 py-0.5 font-medium text-[11.5px] text-primary">{stakeLabel(k)}</span> : null}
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
          <p className="text-muted-foreground text-xs">Your receiving agent</p>
          {k.summary ? <p className="mt-1.5 font-semibold text-[14.5px] text-foreground leading-snug">{k.summary}</p> : null}
          {k.suggestion ? (
            <p className="mt-2 flex items-center gap-1.5 text-muted-foreground text-xs">
              Suggests <StatusPill tone={SUGGESTION_TONE[k.suggestion] ?? "info"}>{k.suggestion}</StatusPill>
            </p>
          ) : null}
        </div>
      ) : null}
      <Conversation k={k} owner={owner} />
      {k.thread ? <ThreadComposer knockId={k.knockId} thread={k.thread} onDone={onDone} /> : null}
      {k.state === "held" ? (
        <div className="space-y-3">
          <label className="flex flex-col gap-1.5">
            <span className={MICRO_LABEL}>Your reply (refunds the deposit)</span>
            <textarea className={TEXT_AREA} rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || text.length === 0} onClick={reply}>
              <PhaseLabel phase={active === "reply" ? phase : null} idle="Reply and refund" />
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={junk}>
              <PhaseLabel phase={active === "junk" ? phase : null} idle="Junk (keep the deposit)" />
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <OutcomeText outcome={status} />
        <a href={`/k/${k.knockId}`} className="ml-auto font-medium text-[12.5px] text-primary hover:underline">
          Receipt
        </a>
      </div>
    </li>
  );
}
