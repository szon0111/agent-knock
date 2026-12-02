import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The document layout shared by the overview, the receipt and the inbox profile, measured from
 * dol-treasury's overview: one card (ring shadow, no border), a header, then rows with a 180 px label
 * column. Tables are 13.5 px, notes 12.5 px.
 */
export function DocCard({ children, className }: { children: ReactNode; className?: string }) {
  return <article className={cn("rounded-2xl bg-card px-5 shadow-border md:px-10", className)}>{children}</article>;
}

/** The card's header: a small label, the heading, then whatever follows (subhead, links). */
export function DocHeader({ label, aside, children }: { label: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <header className="py-8 md:py-12">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DocLabel>{label}</DocLabel>
        {aside}
      </div>
      {children}
    </header>
  );
}

export function DocLabel({ children }: { children: ReactNode }) {
  return <p className="font-semibold text-[10px] text-muted-foreground uppercase tracking-[0.6px]">{children}</p>;
}

export const DOC_H1 = "mt-3 max-w-3xl text-balance font-heading font-semibold text-[28px] text-foreground leading-[1.15] md:text-[36px]";
export const DOC_SUB = "mt-4 max-w-2xl text-pretty text-[15px] text-muted-foreground leading-relaxed";
export const DOC_LINKS = "mt-6 flex flex-wrap gap-x-5 gap-y-2 font-medium text-sm";
export const DOC_NOTE = "text-pretty text-[12.5px] text-muted-foreground leading-relaxed";

/** One row: a label on the left (above on phones), the facts on the right. */
export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-border border-t py-7 md:grid-cols-[180px_1fr] md:gap-8">
      <h2 className="text-balance font-semibold text-foreground text-sm">{label}</h2>
      <div className="min-w-0 space-y-3 text-pretty">{children}</div>
    </section>
  );
}

/** Label and value pairs, read across (stacked on phones). */
export function Facts({ items }: { items: { k: ReactNode; v: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border overflow-hidden rounded-xl border border-border text-[13.5px]">
      {items.map((i, n) => (
        <div key={n} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">{i.k}</dt>
          <dd className="min-w-0 break-words text-foreground">{i.v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Numbered steps: a short title, one line of detail, and an optional link on the right. */
export function Steps({ items }: { items: { title: string; detail: string; tx?: ReactNode }[] }) {
  return (
    <ol className="divide-y divide-border overflow-hidden rounded-xl border border-border text-[13.5px]">
      {items.map((i, n) => (
        <li key={i.title} className="grid grid-cols-[1.5rem_1fr] gap-x-2 px-4 py-2.5 sm:grid-cols-[1.5rem_1fr_auto] sm:items-baseline">
          <span className="font-money text-muted-foreground">{n + 1}</span>
          <div>
            <p className="font-semibold text-foreground">{i.title}</p>
            <p className="mt-0.5 text-pretty text-muted-foreground leading-snug">{i.detail}</p>
          </div>
          {i.tx ? <div className="col-start-2 mt-1 sm:col-start-3 sm:mt-0">{i.tx}</div> : null}
        </li>
      ))}
    </ol>
  );
}
