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

const OUTCOME: Record<string, { label: string; event: string; title: string; detail: string }> = {
  replied: { label: "replied, refunded to the sender", event: "Replied", title: "Reply", detail: "The deposit went back to the sender." },
  expired: { label: "no reply, refunded to the sender", event: "Expired", title: "Deadline", detail: "No reply in time, so the deposit went back to the sender." },
  junked: { label: "junk, kept by the owner", event: "Junked", title: "Junk", detail: "The owner signed, and the deposit went to the owner." },
};

/** Label and value pairs, read across. */
function Facts({ items }: { items: { k: string; v: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-border rounded-xl border border-border">
      {items.map((i) => (
        <div key={i.k} className="grid gap-1 px-4 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-[13.5px] text-muted-foreground">{i.k}</dt>
          <dd className="text-[14.5px] text-foreground">{i.v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Numbered steps: a short title, one line of detail, and an optional transaction on the right. */
function Steps({ items }: { items: { title: string; detail: string; tx?: ReactNode }[] }) {
  return (
    <ol className="divide-y divide-border rounded-xl border border-border">
      {items.map((i, n) => (
        <li key={i.title} className="grid grid-cols-[1.75rem_1fr] gap-x-2 px-4 py-3 sm:grid-cols-[1.75rem_1fr_auto] sm:items-baseline">
          <span className="font-money text-[13px] text-muted-foreground">{n + 1}</span>
          <div>
            <p className="font-semibold text-[14.5px] text-foreground">{i.title}</p>
            <p className="mt-0.5 text-[13.5px] text-muted-foreground leading-snug">{i.detail}</p>
          </div>
          {i.tx ? <div className="col-start-2 mt-1 sm:col-start-3 sm:mt-0">{i.tx}</div> : null}
        </li>
      ))}
    </ol>
  );
}

/** One row of the overview: a label on the left, the facts on the right. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-border border-t py-7 md:grid-cols-[13rem_1fr] md:gap-8">
      <h2 className="font-semibold text-[15px] text-foreground">{label}</h2>
      <div className="space-y-4 text-[15px] text-foreground/85 leading-relaxed">{children}</div>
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
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-money font-semibold text-[22px] text-foreground">{amount}</span>
        <span className={k.state === "junked" ? "text-status-warn-text" : "text-status-ok-text"}>{o?.label ?? k.state}</span>
        {k.settleSeconds !== null ? (
          <span className="text-[13.5px] text-muted-foreground">settled by HSP in {Math.floor(k.settleSeconds / 60)} min {k.settleSeconds % 60} s</span>
        ) : null}
      </p>
      <Steps
        items={[
          { title: "Order", detail: "HSP quotes the deposit. The sender's agent checks the deposit address and signs." },
          { title: "Payment", detail: `HSP pays the deposit address${receipt?.attributionVerified ? ", attribution verified" : ""}.`, tx: <Tx chainId={chainId} hash={receipt?.paymentTx} /> },
          { title: "Delivery", detail: "The contract holds the deposit. Only then is the message shown.", tx: <Tx chainId={chainId} hash={opened?.txHash} /> },
          { title: o?.title ?? "Outcome", detail: o?.detail ?? "Not decided yet.", tx: <Tx chainId={chainId} hash={outcome?.txHash} /> },
        ]}
      />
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
            <Facts
              items={[
                { k: "Reply", v: <span className="text-status-ok-text">Refunded to the sender</span> },
                { k: "No reply by the deadline", v: <span className="text-status-ok-text">Refunded to the sender</span> },
                { k: "Junk", v: <><span className="text-status-warn-text">Kept by the owner</span> <span className="text-muted-foreground">· only with the owner's own signature</span></> },
              ]}
            />
            <p className="text-[14px] text-muted-foreground">
              Each owner sets the minimum in US dollars and a reply window. A sender may stake more to show it is sure its message is worth reading; the whole stake follows the same rule. Each deposit gets its own address, fixed by the knock's terms. The contract has no admin.
            </p>
          </Row>

          <Row label="The newest knock">
            {s && s.latest.length > 0 ? <NewestKnock stats={s} receipt={receipt.data} /> : (
              <p>No knock has settled yet. Each one will appear here with its HSP payment and its contract records.</p>
            )}
          </Row>

          {s && s.settled > 0 ? (
            <Row label="So far">
              <div className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border text-center">
                {[
                  { n: s.settled, l: "settled through HSP" },
                  { n: s.refunded, l: "refunded" },
                  { n: s.forfeited, l: "kept by the owner" },
                ].map((c) => (
                  <div key={c.l} className="px-2 py-3">
                    <p className="font-money font-semibold text-[22px] text-foreground leading-none">{c.n}</p>
                    <p className="mt-1.5 text-[12.5px] text-muted-foreground">{c.l}</p>
                  </div>
                ))}
              </div>
              <ul className="divide-y divide-border rounded-xl border border-border">
                {s.latest.map((k) => (
                  <li key={k.knockId} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-[14px]">
                    <span className={k.state === "junked" ? "text-status-warn-text first-letter:uppercase" : "text-foreground first-letter:uppercase"}>{OUTCOME[k.state]?.label ?? k.state}</span>
                    <a className="text-primary hover:underline" href={`/k/${k.knockId}`}><span className="font-mono text-[12.5px]">{short(k.knockId)}</span></a>
                  </li>
                ))}
              </ul>
              <p className="text-[13.5px] text-muted-foreground">{s.hspMode === "live" ? "All on live HSP." : "On the HSP stand-in."} Every knock has a public receipt.</p>
            </Row>
          ) : null}

          <Row label="Who answers">
            <Facts
              items={[
                { k: "The owner", v: "Replies, or marks a knock as junk and keeps the deposit." },
                { k: "The owner's agent", v: "Reads each message as untrusted data, with no tools. It can reply and refund, never keep a deposit." },
              ]}
            />
          </Row>

          <Row label="For sending agents">
            <p>Start from <a className={LINK} href="/knock.md">/knock.md</a>. It lists every check to run before signing.</p>
            <pre className="overflow-x-auto rounded-xl border border-border bg-muted/40 px-4 py-3 font-mono text-[12.5px] text-foreground leading-relaxed">
{`GET  /knock.md          instructions and checks
POST /i/<owner>/knocks  start a knock (HTTP)
POST /mcp               the same tools over MCP`}
            </pre>
          </Row>

          <Row label="Where it runs">
            <Facts
              items={[
                { k: "Terms", v: <>HSK Chain testnet (133) · <a className={LINK} href={HSK_BOND_SOURCIFY} target="_blank" rel="noreferrer">verified contract</a></> },
                { k: "Payments", v: <>{chainName(cfg.paymentChainId)}, from HSP's <span className="font-mono text-[13px]">get_chain_config</span> · <a className={LINK} href={SEPOLIA_BOND_SOURCIFY} target="_blank" rel="noreferrer">verified contract</a></> },
                { k: "HSK mainnet", v: <span className="text-muted-foreground">Not deployed yet. Test tokens only.</span> },
              ]}
            />
            <p className="text-[14px] text-muted-foreground">HSP's USDC on HSK Chain testnet has no public faucet, so deposits sit on Sepolia for now. Moving them back is a configuration change.</p>
          </Row>

          <Row label="What it does not do yet">
            <ul className="list-disc space-y-1.5 pl-5 text-[14.5px] marker:text-muted-foreground">
              <li>The owner's agent does not answer in threads; the owner does.</li>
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
