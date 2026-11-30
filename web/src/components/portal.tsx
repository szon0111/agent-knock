/* aobpro.com merchant-portal helpers (apps/web/src/components/merchant/ui.tsx and
   status-badge.tsx), copied class for class. shadcn's own components live in ./ui. */
import { Info, LoaderCircle, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export const MICRO_LABEL = "font-semibold text-[10px] text-muted-foreground uppercase tracking-[0.6px]";

export const TEXT_INPUT =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-foreground text-sm outline-none transition-[border-color] duration-150 ease-out placeholder:text-muted-foreground/40 focus:border-primary sm:h-9";

export const PILL_BTN = cn(
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-card px-3.5 font-medium text-[13px] text-foreground shadow-border transition-[transform,box-shadow,background-color] duration-150 ease-out hover:bg-muted active:not-disabled:scale-[0.96] disabled:opacity-50 sm:min-h-9",
  FOCUS_RING,
);

export const PILL_BTN_PRIMARY = cn(
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 font-semibold text-[13px] text-primary-foreground shadow-sm transition-[transform,background-color,opacity] duration-150 ease-out hover:bg-primary/90 active:not-disabled:scale-[0.96] disabled:opacity-50 sm:min-h-9",
  FOCUS_RING,
);

export type Tone = "ok" | "warn" | "bad" | "muted" | "info";

export const TONE_CLASS: Record<Tone, string> = {
  ok: "bg-status-ok/10 text-status-ok-text",
  warn: "bg-status-warn/10 text-status-warn-text",
  bad: "bg-destructive/10 text-destructive",
  muted: "bg-muted text-muted-foreground",
  info: "bg-primary/10 text-primary",
};

export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 font-semibold text-[11px]", TONE_CLASS[tone])}>{children}</span>;
}

/** aobpro's merchant Card: the portal's panel. */
export function Panel({
  title,
  badge,
  subtitle,
  className,
  children,
}: {
  title?: ReactNode;
  badge?: ReactNode;
  subtitle?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const hasHeader = title != null || badge != null || subtitle != null;
  return (
    <section className={cn("rounded-2xl bg-card p-5 shadow-border md:p-6", className)}>
      {hasHeader && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-2">
            {title != null && <h2 className="font-semibold text-[13px] text-foreground">{title}</h2>}
            {badge != null && <span className="rounded-[5px] bg-primary/10 px-1.5 py-0.5 font-semibold text-[9.5px] text-primary">{badge}</span>}
          </div>
          {subtitle != null && <span className="min-w-0 text-[11.5px] text-muted-foreground">{subtitle}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-balance font-heading text-2xl text-foreground">{title}</h1>
          {subtitle != null && <p className="mt-1 text-pretty text-muted-foreground text-sm">{subtitle}</p>}
        </div>
        {actions != null && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export function EmptyState({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      {icon != null && (
        <span aria-hidden className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          {icon}
        </span>
      )}
      <p className="text-pretty text-muted-foreground text-sm">{children}</p>
    </div>
  );
}

/** A notice strip in a status tone (aobpro's banners). */
export function Notice({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon = tone === "bad" || tone === "warn" ? TriangleAlert : Info;
  return (
    <p className={cn("flex items-start gap-2 rounded-xl px-4 py-2.5 font-medium text-[13px]", TONE_CLASS[tone])}>
      <Icon aria-hidden className="mt-px size-4 shrink-0" strokeWidth={2} />
      {children}
    </p>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden className={cn("size-4 shrink-0 motion-safe:animate-spin", className)} />;
}

/** aobpro's LoadingState: a spinner and one line. */
export function LoadingState({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
      <Spinner className="size-5" />
      <span className="text-sm">{children}</span>
    </div>
  );
}
