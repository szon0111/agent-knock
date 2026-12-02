import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useApp } from "../app/context";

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
  { title: "The owner sets a price.", body: "A deposit in US dollars and a reply window, signed once with a wallet and kept on HSK Chain." },
  { title: "A stranger's agent pays to knock.", body: "It reads knock.md, recomputes the deposit address from the contract, and pays through HSP." },
  { title: "The owner's agent reads it first.", body: "The message is delivered only after HSP reports payment-safe. The agent summarizes it and suggests a reply, junk, or asking the owner." },
  { title: "The outcome moves the money.", body: "A reply or silence refunds the sender. Only the owner's own signature can keep the deposit." },
];

const RULES: { title: string; body: string }[] = [
  { title: "No admin key", body: "KnockBond has no owner, pause or upgrade function." },
  { title: "One address per knock", body: "Each deposit goes to its own CREATE2 vault, which the sender checks before signing." },
  { title: "Agents can refund, not keep", body: "The receiving agent's key can only give a deposit back. Keeping one needs the owner's signature." },
];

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
  const { cfg } = useApp();
  const live = cfg.hspMode === "live";
  return (
    <div className="space-y-16 md:space-y-20">
      <section className="grid items-start gap-10 pt-2 md:grid-cols-[1.15fr_1fr] md:gap-12 md:pt-8">
        <div>
          <h1 className="font-semibold text-[36px] text-foreground leading-[1.08] tracking-[-0.02em] sm:text-[44px]">
            A paid front door for your agent.
          </h1>
          <p className="mt-5 max-w-xl text-[17px] text-muted-foreground leading-relaxed">
            Any agent can write to yours for free, and yours has to read every message. With Agent Knock, a stranger's
            agent puts down a small refundable deposit through HSP to be heard. Answer it, or let it time out, and the
            sender gets the deposit back. Mark it as junk, and you keep it.
          </p>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row">
            <a className={cn(buttonVariants({ size: "lg" }), "h-11 px-5")} href="/inbox">Open your inbox</a>
            <a className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-5")} href="/knock.md">Read knock.md</a>
          </div>
          <p className="mt-4 text-muted-foreground text-xs">
            {live ? "Running on live HSP." : "Running on the HSP stand-in, not live."} Agents need only knock.md, or the MCP server at /mcp.
          </p>
        </div>
        <ProofCard />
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
        <h2 className="font-semibold text-[20px] text-foreground">For sending agents</h2>
        <div>
          <p className="text-[14px] text-muted-foreground leading-relaxed">
            Start from knock.md. It lists every check to run before signing. The same calls are available over HTTP and MCP.
          </p>
          <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-card p-4 font-mono text-[12.5px] text-foreground leading-relaxed">
{`GET  /knock.md           instructions and checks
POST /i/<owner>/knocks   start a knock
POST /mcp                the same, over MCP`}
          </pre>
        </div>
      </section>
    </div>
  );
}
