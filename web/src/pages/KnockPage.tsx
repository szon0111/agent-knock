import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, CircleDashed, ExternalLink, ShieldCheck, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { LoadingState, MICRO_LABEL, Notice, Panel, Spinner, StatusPill } from "@/components/portal";
import { useApp } from "../app/context";
import type { Receipt, ReceiptChainEvent } from "../api/types";
import { chainName, explorerTx } from "../chain/chains";
import { formatToken, formatUnix } from "../ui/format";
import { stateTone } from "../ui/status";

/** What each HSP tool does, in the receipt's words. The tool name is shown next to it. */
const HSP_LABEL: Record<string, string> = {
  create_order: "HSP order created for this knock",
  get_order: "Order read back before signing",
  prepare_payment: "HSP quotes the exact amount to sign",
  finalize_payment: "Sender's signed authorization handed to HSP",
  submit_payment: "Payment submitted to HSP",
  query_payment: "HSP payment status",
  estimate_fee: "Fee estimated",
};

const OUTCOME: Record<string, { label: string; tone: "ok" | "warn" | "bad" }> = {
  Replied: { label: "Replied. Deposit refunded to the sender.", tone: "ok" },
  Expired: { label: "No reply before the deadline. Deposit refunded to the sender.", tone: "ok" },
  Junked: { label: "Marked as junk. Deposit kept by the owner.", tone: "warn" },
  RefundedShort: { label: "Less than the deposit arrived. Refunded to the sender.", tone: "warn" },
  Rescued: { label: "Late tokens returned to the sender.", tone: "ok" },
};

function offset(fromIso: string, iso: string): string {
  const s = Math.max(0, Math.round((Date.parse(iso) - Date.parse(fromIso)) / 1000));
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function TxLink({ chainId, hash }: { chainId: number | null; hash: string }) {
  const href = explorerTx(chainId, hash);
  const short = `${hash.slice(0, 10)}…${hash.slice(-4)}`;
  if (!href) return <span className="font-mono text-muted-foreground text-xs">{short}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-primary text-xs hover:underline">
      {short} on {chainName(chainId)}
      <ExternalLink aria-hidden className="size-3" />
    </a>
  );
}

function Step({ state, title, tool, time, children }: {
  state: "done" | "failed" | "waiting"; title: ReactNode; tool?: string; time?: string; children?: ReactNode;
}) {
  const icon = state === "done"
    ? <CheckCircle2 aria-hidden className="size-4 text-status-ok-text" />
    : state === "failed" ? <XCircle aria-hidden className="size-4 text-destructive" /> : <Spinner className="size-4" />;
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      <span className="relative z-10 mt-0.5 shrink-0 rounded-full bg-card">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className={state === "waiting" ? "text-muted-foreground text-sm" : "text-foreground text-sm"}>{title}</p>
          {time ? <span className="font-money text-[11.5px] text-muted-foreground">{time}</span> : null}
        </div>
        {tool ? <p className="font-mono text-[11.5px] text-muted-foreground">{tool}</p> : null}
        {children ? <div className="mt-1">{children}</div> : null}
      </div>
    </li>
  );
}

function Act({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <Panel title={<span className="flex items-center gap-2"><span className={MICRO_LABEL}>{n}</span>{title}</span>}>
      <ol className="relative before:absolute before:top-2 before:bottom-2 before:left-[7.5px] before:w-px before:bg-border">{children}</ol>
    </Panel>
  );
}

function headline(r: Receipt): { text: string; tone: string } {
  const out = r.chain?.find((e) => e.event in OUTCOME && e.event !== "Opened");
  if (out?.event === "Junked") return { text: "Marked as junk. The owner kept the deposit.", tone: "text-status-warn-text" };
  if (out?.event === "Replied") return { text: "Answered. The deposit went back to the sender.", tone: "text-status-ok-text" };
  if (out?.event === "Expired") return { text: "No reply in time. The deposit went back to the sender.", tone: "text-status-ok-text" };
  if (out) return { text: OUTCOME[out.event]!.label, tone: "text-foreground" };
  if (r.state === "failed") return { text: "The payment failed. No deposit was taken.", tone: "text-destructive" };
  if (r.state === "held") return { text: "Delivered. The deposit is held until the owner decides.", tone: "text-primary" };
  return { text: "Settling through HSP…", tone: "text-primary" };
}

function settleTime(r: Receipt): string | null {
  const first = r.hsp[0];
  if (!first || !r.deliveredAt) return null;
  const s = Math.max(0, Math.round((Date.parse(r.deliveredAt) - Date.parse(first.at)) / 1000));
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

function amountText(r: Receipt): string {
  const raw = r.tokenTotalRaw ?? r.amount;
  return r.decimals !== null ? `${formatToken(raw, r.decimals)} ${r.symbol ?? ""}`.trim() : raw;
}

function ReceiptView({ r }: { r: Receipt }) {
  const t0 = r.createdAt;
  const order = r.hsp.filter((s) => ["create_order", "get_order", "prepare_payment", "estimate_fee"].includes(s.tool));
  const pay = r.hsp.filter((s) => ["finalize_payment", "submit_payment", "query_payment"].includes(s.tool));
  const ev = (name: string): ReceiptChainEvent | undefined => r.chain?.find((e) => e.event === name);
  const opened = ev("Opened");
  const outcome = r.chain?.find((e) => e.event in OUTCOME && e.event !== "Opened");
  const settling = !r.final && ["created", "quoted", "finalized", "submitted"].includes(r.state);
  const live = r.hspMode === "live";

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-16px_rgb(30_50_120/0.25)] sm:p-7">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="font-semibold text-[11px] text-primary uppercase tracking-[1.2px]">Knock receipt</p>
          <StatusPill tone={stateTone(r.state)}>{r.state}</StatusPill>
        </div>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-money font-semibold text-[34px] text-foreground leading-none sm:text-[40px]">{amountText(r)}</p>
            <p className={`mt-3 font-semibold text-[17px] ${headline(r).tone}`}>{headline(r).text}</p>
          </div>
          {r.attributionVerified ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-status-ok/10 px-3 py-1 font-semibold text-status-ok-text text-xs">
              <ShieldCheck aria-hidden className="size-4" /> Attribution verified by HSP
            </span>
          ) : null}
        </div>
        <div className="mt-5 grid grid-cols-2 gap-3 border-border border-t pt-4 text-xs sm:grid-cols-3">
          <div><p className={MICRO_LABEL}>Settled by HSP in</p><p className="mt-1 font-money text-foreground text-sm">{settleTime(r) ?? "not yet"}</p></div>
          <div><p className={MICRO_LABEL}>Payment network</p><p className="mt-1 text-foreground text-sm">{chainName(r.paymentChainId)}</p></div>
          <div className="col-span-2 sm:col-span-1"><p className={MICRO_LABEL}>HSP</p><p className="mt-1 text-foreground text-sm">{live ? "Live" : "Stand-in (not live)"}</p></div>
        </div>
        <p className="mt-4 break-all font-mono text-[11px] text-muted-foreground">{r.knockId}</p>
      </section>
      <Panel title="Parties">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-[9rem_1fr]">
          <dt className={MICRO_LABEL}>From (sender)</dt><dd className="break-all font-mono">{r.payer}</dd>
          <dt className={MICRO_LABEL}>Deposit address</dt><dd className="break-all font-mono">{r.depositAddress}</dd>
          <dt className={MICRO_LABEL}>Inbox owner</dt><dd className="break-all font-mono">{r.owner}</dd>
          {r.termsTx ? (<><dt className={MICRO_LABEL}>Owner's terms</dt><dd><TxLink chainId={r.termsChainId} hash={r.termsTx} /></dd></>) : null}
        </dl>
      </Panel>

      <Act n={1} title="The order (HSP)">
        {order.map((s, i) => (
          <Step key={`o${i}`} state={s.ok ? "done" : "failed"} title={HSP_LABEL[s.tool] ?? s.tool} tool={s.tool} time={offset(t0, s.at)} />
        ))}
        {order.length === 0 ? <Step state="waiting" title="Waiting for HSP's order" /> : null}
      </Act>

      <Act n={2} title="The payment (HSP)">
        {pay.map((s, i) => (
          <Step key={`p${i}`} state={s.ok ? "done" : "failed"} title={HSP_LABEL[s.tool] ?? s.tool} tool={s.tool} time={offset(t0, s.at)}>
            {s.status ? <StatusPill tone={s.status === "payment-safe" ? "ok" : s.status === "payment-failed" ? "bad" : "info"}>{s.status}</StatusPill> : null}
          </Step>
        ))}
        {r.paymentTx ? (
          <Step state="done" title="Payment transaction: the sender's USDC moves to the deposit address">
            <TxLink chainId={r.paymentChainId} hash={r.paymentTx} />
          </Step>
        ) : null}
        {settling ? <Step state="waiting" title={`Waiting for payment-safe (now ${r.hspStatus ?? "not submitted"})`} /> : null}
        {r.statusReason ? <p className="text-muted-foreground text-xs">HSP: {r.statusReason}</p> : null}
      </Act>

      <Act n={3} title="The deposit is held (KnockBond)">
        {opened ? (
          <Step state="done" title="Deposit opened on-chain. The message is delivered." time={r.deliveredAt ? offset(t0, r.deliveredAt) : undefined}>
            <TxLink chainId={r.paymentChainId} hash={opened.txHash} />
            {r.replyBy ? <p className="mt-1 text-muted-foreground text-xs">Reply by {formatUnix(r.replyBy)}</p> : null}
          </Step>
        ) : r.chain === null ? null : <Step state="waiting" title="Waiting for HSP to settle before the deposit opens" />}
      </Act>

      <Act n={4} title="The outcome">
        {outcome ? (
          <Step state="done" title={<span className="font-semibold">{OUTCOME[outcome.event]!.label}</span>}>
            <TxLink chainId={r.paymentChainId} hash={outcome.txHash} />
          </Step>
        ) : r.state === "failed" ? (
          <Step state="failed" title="The payment failed. No deposit was taken." />
        ) : r.chain === null ? null : opened ? (
          <Step state="waiting" title="Waiting for a reply, a junk mark or the deadline" />
        ) : (
          <li className="flex gap-3 text-muted-foreground text-sm"><CircleDashed aria-hidden className="size-4" /> Not yet.</li>
        )}
        {r.replyText != null ? (
          <p data-testid="reply-text" className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">{r.replyText}</p>
        ) : null}
      </Act>

      {r.chain === null ? (
        <Notice tone="warn">The server could not read the payment chain just now, so the KnockBond transactions are not shown. This page tries again.</Notice>
      ) : null}
    </div>
  );
}

export function KnockPage({ id, token }: { id: string; token?: string }) {
  const { api } = useApp();
  const q = useQuery({
    queryKey: ["receipt", id, token ?? null],
    queryFn: () => api.receipt(id, token),
    refetchInterval: (query) => (query.state.data?.final && query.state.data.chain !== null ? false : 3000),
  });
  if (q.isPending) return <LoadingState>Loading…</LoadingState>;
  if (q.isError) return <Notice tone="bad">{q.error.message}</Notice>;
  return <ReceiptView r={q.data} />;
}
