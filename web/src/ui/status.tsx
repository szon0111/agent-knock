import { Spinner, type Tone } from "@/components/portal";
import { chainName, explorerTx } from "../chain/chains";
import { cn } from "@/lib/utils";
import type { KnockState } from "../api/types";

/** The tone of each knock state, for StatusPill. */
export const STATE_TONE: Record<KnockState, Tone> = {
  created: "muted",
  quoted: "muted",
  finalized: "info",
  submitted: "info",
  held: "info",
  replied: "ok",
  junked: "bad",
  expired: "muted",
  failed: "bad",
  refunded_short: "warn",
};

export function stateTone(state: string): Tone {
  return (STATE_TONE as Record<string, Tone>)[state] ?? "muted";
}

/**
 * The result line under a form. A success can carry the relayed transaction: it then shows as a
 * compact chip with a short hash linked to the chain's explorer. A failure is a red sentence.
 */
export type Outcome = { text: string; ok: boolean; tx?: string; chainId?: number | null } | null;

export function OutcomeText({ outcome, className }: { outcome: Outcome; className?: string }) {
  if (!outcome) return null;
  if (!outcome.ok) return <p className={cn("break-words text-destructive text-sm", className)}>{outcome.text}</p>;
  const tx = outcome.tx;
  const short = tx ? `${tx.slice(0, 8)}…${tx.slice(-4)}` : null;
  const href = tx ? explorerTx(outcome.chainId ?? null, tx) : null;
  return (
    <p
      className={cn(
        "inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-status-ok/10 px-3 py-1.5 font-medium text-[13px] text-status-ok-text",
        className,
      )}
    >
      <span>{outcome.text}</span>
      {short ? (
        href ? (
          <a href={href} target="_blank" rel="noreferrer" className="font-mono text-[12px] text-primary hover:underline">
            {short} on {chainName(outcome.chainId ?? null)}
          </a>
        ) : (
          <span className="font-mono text-[12px] text-muted-foreground">{short}</span>
        )
      ) : null}
    </p>
  );
}

/** A multi-line text field in the look of the shadcn Input. */
export const TEXT_AREA =
  "w-full rounded-lg border border-border bg-background px-3 py-2 font-normal text-base text-foreground outline-none sm:text-sm transition-[border-color] duration-150 ease-out placeholder:text-muted-foreground/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50";

/** A native select in the look of the shadcn Input. */
export const SELECT =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground outline-none sm:h-9 sm:text-sm focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50";

/** What an on-chain action is waiting for: the owner's wallet signature, then the relayed transaction. */
export type Phase = "wallet" | "chain" | null;

const PHASE_TEXT: Record<Exclude<Phase, null>, string> = {
  wallet: "Confirm in your wallet…",
  chain: "Waiting for the chain…",
};

/** A button's label: a spinner and what it waits for while busy, else the idle label. */
export function PhaseLabel({ phase, idle }: { phase: Phase; idle: string }) {
  if (!phase) return <>{idle}</>;
  return (
    <span className="inline-flex items-center gap-2" aria-live="polite">
      <Spinner />
      {PHASE_TEXT[phase]}
    </span>
  );
}
