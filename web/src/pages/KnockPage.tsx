import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { DocCard, DocLabel, Facts, Row } from "@/components/doc";
import { LoadingState, Notice, Spinner, StatusPill } from "@/components/portal";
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
    <a href={href} target="_blank" rel="noreferrer" className="font-mono text-primary text-xs hover:underline">
      {short} on {chainName(chainId)}
    </a>
  );
}

function Step({ state, title, tool, time, children }: {
  state: "done" | "failed" | "waiting"; title: ReactNode; tool?: string; time?: string; children?: ReactNode;
}) {
  const icon = state === "waiting"
    ? <Spinner className="size-4" />
    : <span aria-hidden className="flex size-4 items-center justify-center"><span className={state === "done" ? "size-2 rounded-full bg-status-ok" : "size-2 rounded-full bg-destructive"} /></span>;
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      <span className="relative z-10 mt-0.5 shrink-0 rounded-full bg-card">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className={state === "waiting" ? "text-muted-foreground text-[14px]" : "text-foreground text-[14px]"}>{title}</p>
          {time ? <span className="font-money text-[11.5px] text-muted-foreground">{time}</span> : null}
        </div>
        {tool ? <p className="font-mono text-[11.5px] text-muted-foreground">{tool}</p> : null}
        {children ? <div className="mt-1">{children}</div> : null}
      </div>
    </li>
  );
}

/** One stage of the knock: a numbered label on the left, the steps on a rail on the right. */
function Act({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <Row label={<span className="flex items-baseline gap-2"><span className="font-money text-muted-foreground">{n}</span>{title}</span>}>
      <ol className="relative before:absolute before:top-2 before:bottom-2 before:left-[7.5px] before:w-px before:bg-border">{children}</ol>
    </Row>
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
    <div className="space-y-6">
      <DocCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DocLabel>Agent Knock · Knock receipt</DocLabel>
          <StatusPill tone={stateTone(r.state)}>{r.state}</StatusPill>
        </div>
        <p className="mt-4 font-money font-semibold text-[32px] text-foreground leading-none sm:text-[40px]">{amountText(r)}</p>
        <h1 className={`mt-3 text-balance font-semibold text-[18px] sm:text-[20px] ${headline(r).tone}`}>{headline(r).text}</h1>
        <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-4">
          <div><dt className="text-muted-foreground">Settled by HSP in</dt><dd className="mt-0.5 font-money text-foreground">{settleTime(r) ?? "not yet"}</dd></div>
          <div><dt className="text-muted-foreground">Attribution</dt><dd className={`mt-0.5 ${r.attributionVerified ? "text-status-ok-text" : "text-foreground"}`}>{r.attributionVerified ? "Attribution verified by HSP" : "not yet"}</dd></div>
          <div><dt className="text-muted-foreground">Payment network</dt><dd className="mt-0.5 text-foreground">{chainName(r.paymentChainId)}</dd></div>
          <div><dt className="text-muted-foreground">HSP</dt><dd className="mt-0.5 text-foreground">{live ? "Live" : "Stand-in (not live)"}</dd></div>
        </dl>
        <p className="mt-5 break-all font-mono text-[11px] text-muted-foreground">{r.knockId}</p>

        <div className="mt-8">
          <Row label="Parties">
            <Facts
              items={[
                { k: "Sender", v: <span className="break-all font-mono text-[12.5px]">{r.payer}</span> },
                { k: "Deposit address", v: <span className="break-all font-mono text-[12.5px]">{r.depositAddress}</span> },
                { k: "Inbox owner", v: <a className="break-all font-mono text-[12.5px] text-primary hover:underline" href={`/i/${r.owner}`}>{r.owner}</a> },
                ...(r.termsTx ? [{ k: "Owner's terms", v: <TxLink chainId={r.termsChainId} hash={r.termsTx} /> }] : []),
              ]}
            />
          </Row>

      <Act n={1} title="Order (HSP)">
        {order.map((s, i) => (
          <Step key={`o${i}`} state={s.ok ? "done" : "failed"} title={HSP_LABEL[s.tool] ?? s.tool} tool={s.tool} time={offset(t0, s.at)} />
        ))}
        {order.length === 0 ? <Step state="waiting" title="Waiting for HSP's order" /> : null}
      </Act>

      <Act n={2} title="Payment (HSP)">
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

      <Act n={3} title="Deposit (KnockBond)">
        {opened ? (
          <Step state="done" title="Deposit opened on-chain. The message is delivered." time={r.deliveredAt ? offset(t0, r.deliveredAt) : undefined}>
            <TxLink chainId={r.paymentChainId} hash={opened.txHash} />
            {r.replyBy && r.state === "held" ? <p className="mt-1 text-muted-foreground text-xs">Reply by {formatUnix(r.replyBy)}</p> : null}
          </Step>
        ) : r.chain === null ? null : <Step state="waiting" title="Waiting for HSP to settle before the deposit opens" />}
      </Act>

      <Act n={4} title="Outcome">
        {outcome ? (
          <Step state="done" title={<span className="font-semibold">{OUTCOME[outcome.event]!.label}</span>}>
            <TxLink chainId={r.paymentChainId} hash={outcome.txHash} />
          </Step>
        ) : r.state === "failed" ? (
          <Step state="failed" title="The payment failed. No deposit was taken." />
        ) : r.chain === null ? null : opened ? (
          <Step state="waiting" title="Waiting for a reply, a junk mark or the deadline" />
        ) : (
          <li className="text-muted-foreground text-sm">Not yet.</li>
        )}
        {r.replyText != null ? (
          <p data-testid="reply-text" className="mt-2 whitespace-pre-wrap break-words rounded-lg border border-status-ok/30 bg-status-ok/5 p-3 text-sm">{r.replyText}</p>
        ) : null}
      </Act>
        </div>
      </DocCard>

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
