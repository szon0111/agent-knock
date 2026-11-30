import type { Tone } from "@/components/portal";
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

/** The result line under a form: green when it worked, red when it did not. */
export type Outcome = { text: string; ok: boolean } | null;

export function OutcomeText({ outcome, className }: { outcome: Outcome; className?: string }) {
  if (!outcome) return null;
  return (
    <p className={cn("break-words text-sm", outcome.ok ? "text-status-ok-text" : "text-destructive", className)}>{outcome.text}</p>
  );
}

/** A multi-line text field in the look of the shadcn Input. */
export const TEXT_AREA =
  "w-full rounded-lg border border-border bg-background px-3 py-2 font-normal text-base text-foreground outline-none sm:text-sm transition-[border-color] duration-150 ease-out placeholder:text-muted-foreground/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50";

/** A native select in the look of the shadcn Input. */
export const SELECT =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground outline-none sm:h-9 sm:text-sm focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/50";
