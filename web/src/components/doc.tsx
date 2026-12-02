import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The document layout shared by the overview, the receipt and the inbox profile: one card, a small
 * label, a heading, then rows with a label on the left and the facts on the right.
 */
export function DocCard({ children, className }: { children: ReactNode; className?: string }) {
  return <article className={cn("rounded-2xl border border-border bg-card px-5 py-7 sm:px-10 sm:py-10", className)}>{children}</article>;
}

export function DocLabel({ children }: { children: ReactNode }) {
  return <p className="font-semibold text-[11px] text-muted-foreground uppercase tracking-[1.2px]">{children}</p>;
}

/** One row: a label on the left (above on phones), the facts on the right. */
export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-border border-t py-7 md:grid-cols-[13rem_1fr] md:gap-8">
      <h2 className="text-balance font-semibold text-[15px] text-foreground">{label}</h2>
      <div className="min-w-0 space-y-4 text-pretty text-[15px] text-foreground/85 leading-relaxed">{children}</div>
    </section>
  );
}

/** Label and value pairs, read across (stacked on phones). */
export function Facts({ items }: { items: { k: ReactNode; v: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border rounded-xl border border-border">
      {items.map((i, n) => (
        <div key={n} className="grid gap-1 px-4 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-[13.5px] text-muted-foreground">{i.k}</dt>
          <dd className="min-w-0 break-words text-[14.5px] text-foreground">{i.v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Numbered steps: a short title, one line of detail, and an optional link on the right. */
export function Steps({ items }: { items: { title: string; detail: string; tx?: ReactNode }[] }) {
  return (
    <ol className="divide-y divide-border rounded-xl border border-border">
      {items.map((i, n) => (
        <li key={i.title} className="grid grid-cols-[1.75rem_1fr] gap-x-2 px-4 py-3 sm:grid-cols-[1.75rem_1fr_auto] sm:items-baseline">
          <span className="font-money text-[13px] text-muted-foreground">{n + 1}</span>
          <div>
            <p className="font-semibold text-[14.5px] text-foreground">{i.title}</p>
            <p className="mt-0.5 text-pretty text-[13.5px] text-muted-foreground leading-snug">{i.detail}</p>
          </div>
          {i.tx ? <div className="col-start-2 mt-1 sm:col-start-3 sm:mt-0">{i.tx}</div> : null}
        </li>
      ))}
    </ol>
  );
}
