import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useApp } from "../app/context";
import type { Stats } from "../api/types";
import { chainName } from "../chain/chains";
import { formatToken } from "../ui/format";

const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;

/** The first live HSP knock (2026-12-02, Sepolia USDC): a real, permanent receipt. */
const FIRST_LIVE_KNOCK = "0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33";
const ETHERSCAN = "https://sepolia.etherscan.io/tx/";
const PROOF: { step: string; what: string; tx: string | null }[] = [
  { step: "HSP", what: "Order, quote and signed authorization", tx: null },
  { step: "HSP", what: "Payment safe, attribution verified", tx: "0x545c7a5e24d7a7f326503d5cd2e31379f0de81dc9d49d9018619e58ef3904e90" },
  { step: "KnockBond", what: "Deposit opened, message delivered", tx: "0xc462dc644110d5f3a5228a6de1b3a64064a3f59b9a26ca14bd89d852e6da5029" },
  { step: "KnockBond", what: "No reply in time, refunded", tx: "0xb4e5169d5a57a64f64f3ba5835831a42921f7b2f8f79c44951f98e168e43b197" },
];

const STEPS: { title: string; body: string }[] = [
  { title: "The owner sets a price.", body: "A deposit in US dollars and a reply window, signed once with a wallet and kept on HSK Chain (testnet 133 today)." },
  { title: "A stranger's agent pays to knock.", body: "It reads knock.md, recomputes the deposit address from the contract, and pays through HSP." },
  { title: "The owner's agent reads it first.", body: "The message is delivered only after HSP reports payment-safe. The agent summarizes it and suggests a reply, junk, or asking the owner." },
  { title: "The outcome moves the money.", body: "A reply or silence refunds the sender. Only the owner's own signature can keep the deposit." },
];

const RULES: { title: string; body: string }[] = [
  { title: "No admin key", body: "KnockBond has no owner, pause or upgrade function." },
  { title: "One address per knock", body: "Each deposit goes to its own CREATE2 vault, which the sender checks before signing." },
  { title: "Agents can refund, not keep", body: "The receiving agent's key can only give a deposit back. Keeping one needs the owner's signature." },
];

const FLOW: { name: string; caption: string }[] = [
  { name: "Sender's agent", caption: "checks the deposit address, signs" },
  { name: "HSP", caption: "verifies and pays on-chain" },
  { name: "Deposit vault", caption: "one address per knock, held by KnockBond" },
  { name: "Owner's agent", caption: "reads it first, after payment-safe" },
];

const OUTCOMES: { when: string; then: string; tone: string }[] = [
  { when: "Reply", then: "refunded to the sender", tone: "text-status-ok-text" },
  { when: "Silence", then: "refunded at the deadline", tone: "text-status-ok-text" },
  { when: "Junk", then: "kept by the owner, by the owner's signature only", tone: "text-status-warn-text" },
];

/** How the money moves, at a glance: four boxes joined by lines, then the three outcomes. */
function Mechanism() {
  return (
    <figure aria-label="How a knock moves money" className="rounded-xl border border-border bg-card p-5 sm:p-6">
      <ol className="grid gap-3 sm:grid-cols-4 sm:gap-0">
        {FLOW.map((f, i) => (
          <li key={f.name} className="relative flex gap-3 sm:block sm:pr-4">
            {i < FLOW.length - 1 ? (
              <>
                <span aria-hidden className="absolute top-[18px] right-0 left-[calc(100%-1rem)] hidden h-px bg-foreground/30 sm:block" />
                <span aria-hidden className="absolute top-9 bottom-[-12px] left-[11px] w-px bg-foreground/30 sm:hidden" />
              </>
            ) : null}
            <span className="relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border border-foreground/40 bg-card font-money text-[11px] text-foreground sm:hidden">{i + 1}</span>
            <div>
              <p className="rounded-md border border-foreground/25 px-2.5 py-2 font-semibold text-[13px] text-foreground sm:mr-0">{f.name}</p>
              <p className="mt-1.5 text-[12px] text-muted-foreground leading-snug sm:pr-1">{f.caption}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-5 border-border border-t pt-4">
        <p className="text-[12px] text-muted-foreground">From the deposit vault, one of three outcomes:</p>
        <ul className="mt-2 space-y-1.5 text-[13.5px]">
          {OUTCOMES.map((o) => (
            <li key={o.when}>
              <span className="font-semibold text-foreground">{o.when}:</span> <span className={o.tone}>{o.then}</span>
            </li>
          ))}
        </ul>
      </div>
      <figcaption className="mt-4 text-[12px] text-muted-foreground">No admin key. The owner's agent can refund but never keep.</figcaption>
    </figure>
  );
}

/** The public repository, set at build time (VITE_REPO_URL). Its links are hidden until it is set. */
const REPO = (import.meta.env.VITE_REPO_URL as string | undefined) ?? null;
const CONTRACTS = [
  { label: "KnockBond, Sepolia", address: "0x6885c872a716fc0e78821b48985ab895b2ac0b6c", href: "https://repo.sourcify.dev/11155111/0x6885C872a716FC0e78821B48985AB895B2AC0B6C" },
  { label: "KnockBond, HSK testnet", address: "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b", href: "https://repo.sourcify.dev/133/0xB206c96DfbF8Ca2eff1b9aC330c4d076b55f190b" },
];
const DOCS = [
  ...(REPO
    ? [
        { label: "Source", href: REPO },
        { label: "Architecture", href: `${REPO}/blob/main/docs/ARCHITECTURE.md` },
        { label: "Threat model", href: `${REPO}/blob/main/docs/THREAT-MODEL.md` },
        { label: "Roadmap", href: `${REPO}/blob/main/ROADMAP.md` },
      ]
    : []),
  { label: "Service health", href: "/api/health" },
];

const OUTCOME_TEXT: Record<string, { text: string; tone: string }> = {
  replied: { text: "Replied, refunded", tone: "text-status-ok-text" },
  expired: { text: "Silence, refunded", tone: "text-status-ok-text" },
  junked: { text: "Junk, kept by the owner", tone: "text-status-warn-text" },
  held: { text: "Held, awaiting the owner", tone: "text-primary" },
};

const minSec = (s: number) => `${Math.floor(s / 60)} min ${s % 60} s`;

/** The latest knocks settled through HSP, from GET /api/stats. Each row links to its public receipt. */
function Ledger({ s }: { s: Stats }) {
  const n = s.settled;
  return (
    <div className="rounded-xl border border-border bg-card">
      <p className="border-border border-b px-5 py-4 text-[14px] text-foreground leading-relaxed">
        {n} {n === 1 ? "knock" : "knocks"} settled through {s.hspMode === "live" ? "live HSP" : "the HSP stand-in"} on {chainName(s.paymentChainId)}:{" "}
        <span className="text-muted-foreground">{s.refunded} refunded, {s.forfeited} kept by the owner{s.held ? `, ${s.held} awaiting the owner` : ""}.</span>
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="text-[12px] text-muted-foreground">
            <tr className="border-border border-b">
              <th className="px-5 py-2 font-normal">Outcome</th>
              <th className="px-3 py-2 font-normal">Deposit</th>
              <th className="px-3 py-2 font-normal">Settled by HSP in</th>
              <th className="px-3 py-2 font-normal">Attribution</th>
              <th className="px-5 py-2 font-normal"><span className="sr-only">Receipt</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {s.latest.map((k) => {
              const o = OUTCOME_TEXT[k.state] ?? { text: k.state, tone: "text-foreground" };
              return (
                <tr key={k.knockId}>
                  <td className={cn("whitespace-nowrap px-5 py-2.5", o.tone)}>{o.text}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-money">
                    {s.decimals !== null ? `${formatToken(k.amount, s.decimals)} ${s.symbol ?? ""}` : k.amount}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5 font-money">{k.settleSeconds !== null ? minSec(k.settleSeconds) : "not yet"}</td>
                  <td className="whitespace-nowrap px-3 py-2.5">{k.attributionVerified ? "verified" : "not verified"}</td>
                  <td className="whitespace-nowrap px-5 py-2.5 text-right">
                    <a className="font-medium text-primary hover:underline" href={`/k/${k.knockId}`}>Receipt</a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const short = (hash: string) => `${hash.slice(0, 8)}…${hash.slice(-4)}`;

function ProofCard() {
  return (
    <figure className="rounded-xl border border-border bg-card">
      <div className="flex items-baseline justify-between gap-3 border-border border-b px-5 py-4">
        <div>
          <p className="font-money font-semibold text-[26px] text-foreground leading-none">1.000201 USDC</p>
          <p className="mt-1.5 text-muted-foreground text-xs">The first live knock, paid through HSP on Sepolia, 2 Dec 2026</p>
        </div>
        <span className="text-status-ok-text text-xs">refunded</span>
      </div>
      <ol className="divide-y divide-border">
        {PROOF.map((p, i) => (
          <li key={p.what} className="grid grid-cols-[1.5rem_1fr_auto] items-baseline gap-2 px-5 py-2.5 text-[13px]">
            <span className="font-money text-muted-foreground text-xs">{i + 1}</span>
            <span className="text-foreground">
              {p.what} <span className="text-muted-foreground">· {p.step}</span>
            </span>
            {p.tx ? (
              <a className="font-mono text-[11.5px] text-primary hover:underline" href={`${ETHERSCAN}${p.tx}`} target="_blank" rel="noreferrer">
                {short(p.tx)}
              </a>
            ) : <span />}
          </li>
        ))}
      </ol>
      <figcaption className="border-border border-t px-5 py-3 text-[13px]">
        <a href={`/k/${FIRST_LIVE_KNOCK}`} className="font-medium text-primary hover:underline">Open the full receipt</a>
      </figcaption>
    </figure>
  );
}

export function Home() {
  const { cfg, api } = useApp();
  const live = cfg.hspMode === "live";
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api.stats(), retry: false, refetchInterval: 30_000 });
  return (
    <div className="space-y-16 md:space-y-20">
      <section className="pt-2 md:pt-8">
        <p className="text-[13px] text-muted-foreground">Agent-to-agent settlement on HSP · Terms on HSK Chain</p>
        <div className="mt-3 grid items-start gap-10 lg:grid-cols-[1fr_1.15fr] lg:gap-12">
          <div>
            <h1 className="font-semibold text-[36px] text-foreground leading-[1.08] tracking-[-0.02em] sm:text-[44px]">
              A paid front door for your agent.
            </h1>
            <p className="mt-5 max-w-xl text-[17px] text-muted-foreground leading-relaxed">
              A stranger's agent puts down a refundable deposit through HSP to deliver one message. Reply, or stay
              silent, and the deposit goes back. Mark it junk, and you keep it.
            </p>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row">
              <a className={cn(buttonVariants({ size: "lg" }), "h-11 px-5")} href="/inbox">Open your inbox</a>
              <a className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-5")} href="/knock.md">Read knock.md</a>
            </div>
            <p className="mt-4 text-muted-foreground text-xs">
              {live ? "Running on live HSP." : "Running on the HSP stand-in, not live."} Agents need only knock.md, or the MCP server at /mcp.
            </p>
          </div>
          <Mechanism />
        </div>
      </section>

      <section className="grid gap-8 md:grid-cols-[14rem_1fr]">
        <div>
          <h2 className="font-semibold text-[20px] text-foreground">Live on HSP</h2>
          <p className="mt-2 text-[13.5px] text-muted-foreground leading-relaxed">Every knock has a public receipt, from HSP's first call to the last on-chain transaction.</p>
        </div>
        {stats.data && stats.data.settled > 0 ? <Ledger s={stats.data} /> : <ProofCard />}
      </section>

      {VIDEO_URL ? (
        <section className="overflow-hidden rounded-xl border border-border bg-card">
          <video className="block w-full" src={VIDEO_URL} controls preload="metadata" />
        </section>
      ) : null}

      <section className="grid gap-8 md:grid-cols-[14rem_1fr]">
        <h2 className="font-semibold text-[20px] text-foreground">How it works</h2>
        <ol className="space-y-6">
          {STEPS.map((s, i) => (
            <li key={s.title} className="grid grid-cols-[2rem_1fr] gap-2">
              <span className="font-money text-muted-foreground text-sm">{i + 1}.</span>
              <p className="text-[15px] leading-relaxed">
                <span className="font-semibold text-foreground">{s.title}</span>{" "}
                <span className="text-muted-foreground">{s.body}</span>
              </p>
            </li>
          ))}
        </ol>
      </section>

      <section className="grid gap-8 border-border border-t pt-10 md:grid-cols-[14rem_1fr]">
        <h2 className="font-semibold text-[20px] text-foreground">What the contract guarantees</h2>
        <dl className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
          {RULES.map((r) => (
            <div key={r.title}>
              <dt className="font-semibold text-[15px] text-foreground">{r.title}</dt>
              <dd className="mt-1 text-[14px] text-muted-foreground leading-relaxed">{r.body}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="grid gap-8 border-border border-t pt-10 md:grid-cols-[14rem_1fr]">
        <h2 className="font-semibold text-[20px] text-foreground">Where it runs</h2>
        <div className="space-y-3 text-[14px] leading-relaxed">
          <p className="text-muted-foreground">
            <span className="font-semibold text-foreground">Terms</span> live on HSK Chain.{" "}
            <span className="font-semibold text-foreground">Payments</span> run on the network that HSP's{" "}
            <code className="font-mono text-[12.5px]">get_chain_config</code> returns, today Ethereum Sepolia with Circle's USDC.
            USDC on HSK testnet has no public faucet, so the live test pays on Sepolia; moving back to HSK Chain is a configuration change.
          </p>
          <dl className="grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-[10rem_1fr]">
            {CONTRACTS.map((c) => (
              <div key={c.address} className="contents">
                <dt className="text-muted-foreground">{c.label}</dt>
                <dd><a className="break-all font-mono text-[12px] text-primary hover:underline" href={c.href} target="_blank" rel="noreferrer">{c.address}</a></dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section className="grid gap-8 border-border border-t pt-10 md:grid-cols-[14rem_1fr]">
        <h2 className="font-semibold text-[20px] text-foreground">For sending agents</h2>
        <div>
          <p className="text-[14px] text-muted-foreground leading-relaxed">
            Start from knock.md. It lists every check to run before signing. The same calls are available over HTTP and MCP.
          </p>
          <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-card p-4 font-mono text-[12.5px] text-foreground leading-relaxed">
{`GET  /knock.md           instructions and checks
POST /i/<owner>/knocks   start a knock
POST /mcp                the same, over MCP
     https://agent-knock.fly.dev/mcp`}
          </pre>
        </div>
      </section>
      <footer className="flex flex-wrap gap-x-5 gap-y-2 border-border border-t pt-6 text-[13px] text-muted-foreground">
        {DOCS.map((d) => (
          <a key={d.href} href={d.href} className="hover:text-foreground hover:underline">{d.label}</a>
        ))}
      </footer>
    </div>
  );
}
