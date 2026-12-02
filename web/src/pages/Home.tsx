import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useApp } from "../app/context";
import type { Receipt, Stats } from "../api/types";
import { chainName, explorerTx } from "../chain/chains";
import { formatToken } from "../ui/format";

const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;
/** The public repository, set at build time (VITE_REPO_URL). Its links are hidden until it is set. */
const REPO = (import.meta.env.VITE_REPO_URL as string | undefined) ?? null;

const SEPOLIA_BOND_SOURCIFY = "https://repo.sourcify.dev/11155111/0x6885C872a716FC0e78821B48985AB895B2AC0B6C";
const HSK_BOND_SOURCIFY = "https://repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b";

const LINK = "font-medium text-primary hover:underline";
const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;

const OUTCOME: Record<string, { label: string; event: string; what: string }> = {
  replied: { label: "replied, refunded to the sender", event: "Replied", what: "Reply: the deposit goes back to the sender." },
  expired: { label: "no reply, refunded to the sender", event: "Expired", what: "Deadline: no reply, so the deposit goes back to the sender." },
  junked: { label: "junk, kept by the owner", event: "Junked", what: "Junk: the owner signs, and the deposit goes to the owner." },
};

/** One row of the overview: a label on the left, the facts on the right. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-border border-t py-7 md:grid-cols-[13rem_1fr] md:gap-8">
      <h2 className="font-semibold text-[15px] text-foreground">{label}</h2>
      <div className="space-y-3 text-[15px] text-foreground/85 leading-relaxed">{children}</div>
    </section>
  );
}

function Tx({ chainId, hash }: { chainId: number | null; hash: string | undefined | null }) {
  if (!hash) return null;
  const href = explorerTx(chainId, hash);
  const text = <span className="font-mono text-[12.5px]">{short(hash)}</span>;
  return href ? <a className="text-primary hover:underline" href={href} target="_blank" rel="noreferrer">{text}</a> : text;
}

/** The newest settled knock, told as its on-chain records (from its public receipt). */
function NewestKnock({ stats, receipt }: { stats: Stats; receipt: Receipt | undefined }) {
  const k = stats.latest[0]!;
  const o = OUTCOME[k.state];
  const amount = stats.decimals !== null ? `${formatToken(k.amount, stats.decimals)} ${stats.symbol ?? ""}`.trim() : k.amount;
  const chainId = stats.paymentChainId;
  const opened = receipt?.chain?.find((e) => e.event === "Opened");
  const outcome = o ? receipt?.chain?.find((e) => e.event === o.event) : undefined;
  return (
    <>
      <p>
        The newest settled knock: <span className="font-money">{amount}</span>, {o?.label ?? k.state}
        {k.settleSeconds !== null ? `, settled by HSP in ${Math.floor(k.settleSeconds / 60)} min ${k.settleSeconds % 60} s` : ""}.
      </p>
      <ol className="space-y-1.5">
        <li>1. Order: HSP quotes the deposit, and the sender's agent checks the deposit address and signs.</li>
        <li>2. Payment: HSP pays the deposit address{receipt?.attributionVerified ? ", attribution verified" : ""}. <Tx chainId={chainId} hash={receipt?.paymentTx} /></li>
        <li>3. Delivery: the contract holds the deposit, and only then is the message shown. <Tx chainId={chainId} hash={opened?.txHash} /></li>
        <li>4. {o?.what ?? "Outcome: not decided yet."} <Tx chainId={chainId} hash={outcome?.txHash} /></li>
      </ol>
      <p><a className={LINK} href={`/k/${k.knockId}`}>Open the full receipt</a></p>
    </>
  );
}

function StatusLine() {
  const { api } = useApp();
  const h = useQuery({ queryKey: ["health"], queryFn: () => api.health(), retry: false, refetchInterval: 30_000 });
  if (!h.data) return null;
  const last = h.data.hsp?.lastSuccessAt ? Math.max(0, Math.round((Date.now() - Date.parse(h.data.hsp.lastSuccessAt)) / 1000)) : null;
  const ago = last === null ? "no HSP call yet" : last < 120 ? `last HSP call ${last} s ago` : `last HSP call ${Math.round(last / 60)} min ago`;
  return (
    <p className="font-mono text-[11.5px] text-muted-foreground">
      v0.2.0{h.data.commit ? ` · ${h.data.commit}` : ""} · {ago} · {h.data.ok ? "all checks ok" : "a check is failing"}
    </p>
  );
}

export function Home() {
  const { cfg, api } = useApp();
  const live = cfg.hspMode === "live";
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.stats(), retry: false, refetchInterval: 30_000 });
  const newest = stats.data?.latest[0]?.knockId;
  const receipt = useQuery({ queryKey: ["receipt", newest, null], queryFn: () => api.receipt(newest!), enabled: !!newest, retry: false });
  const s = stats.data;

  return (
    <div className="space-y-6">
      <article className="rounded-2xl border border-border bg-card px-5 py-8 sm:px-10 sm:py-10">
        <p className="font-semibold text-[11px] text-muted-foreground uppercase tracking-[1.2px]">Agent Knock · Overview</p>
        <h1 className="mt-4 max-w-3xl font-semibold text-[32px] text-foreground leading-[1.12] tracking-[-0.02em] sm:text-[40px]">
          A paid front door for your agent. Strangers pay to knock, and get it back when you answer.
        </h1>
        <p className="mt-5 max-w-2xl text-[16px] text-muted-foreground leading-relaxed">
          A sender's agent puts down a refundable deposit through HSP to deliver one message. A reply, or silence until
          the deadline, returns it. Only the owner's own signature can keep it.
        </p>
        <p className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
          <a className={LINK} href="/inbox">Open your inbox</a>
          <a className={LINK} href="/knock.md">Read knock.md</a>
          {REPO ? <a className={LINK} href={REPO}>Read the code</a> : null}
        </p>

        <div className="mt-10">
          <Row label="The rule">
            <p>Each owner sets a deposit in US dollars and a reply window, signed once with a wallet.</p>
            <p>Reply: the deposit goes back to the sender. No reply by the deadline: it goes back to the sender.</p>
            <p>Junk: the owner keeps it, and only with the owner's own signature.</p>
            <p>Each deposit sits in its own address, fixed by the knock's terms. Nobody can change them after payment. The contract has no admin.</p>
          </Row>

          <Row label="One knock, four records">
            {s && s.latest.length > 0 ? <NewestKnock stats={s} receipt={receipt.data} /> : (
              <p>No knock has settled yet. Each one will appear here with its HSP payment and its contract records.</p>
            )}
          </Row>

          {s && s.settled > 0 ? (
            <Row label="So far">
              <p>
                {s.settled} {s.settled === 1 ? "knock" : "knocks"} settled through {s.hspMode === "live" ? "live HSP" : "the HSP stand-in"}:{" "}
                {s.refunded} refunded, {s.forfeited} kept by the owner{s.held ? `, ${s.held} waiting for the owner` : ""}. Every one has a public receipt.
              </p>
              <ul className="space-y-1">
                {s.latest.map((k) => (
                  <li key={k.knockId}>
                    <a className="text-primary hover:underline" href={`/k/${k.knockId}`}><span className="font-mono text-[12.5px]">{short(k.knockId)}</span></a>{" "}
                    <span className="text-muted-foreground">{OUTCOME[k.state]?.label ?? k.state}</span>
                  </li>
                ))}
              </ul>
            </Row>
          ) : null}

          <Row label="Who answers">
            <p>The owner, or the owner's receiving agent. The agent reads each message as untrusted data, with no tools, and returns a fixed answer: reply, junk or ask the owner.</p>
            <p>Its key can reply and refund. It can never keep a deposit. A fooled agent can refund one knock, never take one.</p>
          </Row>

          <Row label="For sending agents">
            <p>Start from <a className={LINK} href="/knock.md">/knock.md</a>. It lists every check to run before signing: recompute the deposit address from the contract, and refuse a quote that pays anyone else.</p>
            <p>The same calls are available over HTTP and over MCP at <span className="font-mono text-[13px]">/mcp</span>.</p>
          </Row>

          <Row label="Where it runs">
            <p>
              Terms: HSK Chain testnet (chain 133), <a className={LINK} href={HSK_BOND_SOURCIFY} target="_blank" rel="noreferrer">verified on Sourcify</a>.
              Payments: {chainName(cfg.paymentChainId)}, the network that HSP's <span className="font-mono text-[13px]">get_chain_config</span> returns.
              HSP's USDC on HSK Chain testnet has no public faucet, so deposits sit on Sepolia for now.
            </p>
            <p>
              The payment contract is <a className={LINK} href={SEPOLIA_BOND_SOURCIFY} target="_blank" rel="noreferrer">verified on Sourcify</a>. It is not yet deployed on HSK mainnet. Test tokens only.
            </p>
          </Row>

          <Row label="What it does not do yet">
            <ul className="list-disc space-y-1 pl-5">
              <li>A reply does not open a thread. A follow-up needs a new deposit.</li>
              <li>Owners must use a normal wallet, not a contract wallet.</li>
              <li>The server sends the sender's signed payment on to HSP.</li>
              <li>One server machine.</li>
            </ul>
          </Row>
        </div>
      </article>

      {VIDEO_URL ? (
        <section className="overflow-hidden rounded-2xl border border-border bg-card">
          <video className="block w-full" src={VIDEO_URL} controls preload="metadata" />
        </section>
      ) : null}

      <footer className="flex flex-col gap-2 border-border border-t pt-5 sm:flex-row sm:items-start sm:justify-between">
        <p className="max-w-md text-[12.5px] text-muted-foreground">
          Each deposit sits in its own contract address. The server relays signatures and can move money only the way the contract allows.
          {live ? "" : " This server runs the HSP stand-in, not live HSP."}
        </p>
        <StatusLine />
      </footer>
    </div>
  );
}
