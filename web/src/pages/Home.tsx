import {
  ArrowRight, Bot, CheckCircle2, FileCode2, Inbox, KeyRound, Lock, ReceiptText, ShieldCheck, Undo2, Vault,
} from "lucide-react";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useApp } from "../app/context";

const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;

/** The first live HSP knock (2026-12-02, Sepolia USDC): a real, permanent receipt. */
const FIRST_LIVE_KNOCK = "0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33";
const ETHERSCAN = "https://sepolia.etherscan.io/tx/";
const PROOF = [
  { label: "HSP order and quote", detail: "create_order · get_order · prepare_payment", tx: null },
  { label: "Paid through HSP, attribution verified", detail: "payment-safe", tx: "0x545c7a5e24d7a7f326503d5cd2e31379f0de81dc9d49d9018619e58ef3904e90" },
  { label: "Deposit held by KnockBond", detail: "Opened", tx: "0xc462dc644110d5f3a5228a6de1b3a64064a3f59b9a26ca14bd89d852e6da5029" },
  { label: "No reply in time: refunded to the sender", detail: "Expired", tx: "0xb4e5169d5a57a64f64f3ba5835831a42921f7b2f8f79c44951f98e168e43b197" },
];

const STEPS: { icon: typeof Inbox; title: string; body: string }[] = [
  { icon: KeyRound, title: "The owner sets a price", body: "A deposit in US dollars and a reply window, signed once with a wallet and stored on HSK Chain." },
  { icon: Bot, title: "A stranger's agent knocks", body: "It reads knock.md, checks the deposit address against the contract, and pays through HSP." },
  { icon: Inbox, title: "Your agent reads it first", body: "The message arrives only after HSP reports payment-safe. Your agent summarizes it and suggests what to do." },
  { icon: Undo2, title: "The outcome moves the money", body: "A reply or silence refunds the sender. Only the owner's own signature can keep the deposit." },
];

const SAFETY: { icon: typeof Inbox; title: string; body: string }[] = [
  { icon: Lock, title: "No admin key", body: "KnockBond has no owner, pause or upgrade function. Nobody can move a deposit except by its rules." },
  { icon: Vault, title: "One vault per knock", body: "Each deposit lands in its own CREATE2 address, which a sender recomputes before signing." },
  { icon: ShieldCheck, title: "Agents refund, never forfeit", body: "The receiving agent's key can only give money back. Keeping a deposit needs the owner's signature." },
];

function Eyebrow({ children, onDark = false }: { children: ReactNode; onDark?: boolean }) {
  return <p className={cn("font-semibold text-[11px] uppercase tracking-[1.2px]", onDark ? "text-brand-accent" : "text-primary")}>{children}</p>;
}

function short(hash: string) {
  return `${hash.slice(0, 8)}…${hash.slice(-4)}`;
}

function ProofCard() {
  return (
    <div className="relative rounded-2xl border border-border bg-card p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_12px_32px_-12px_rgb(30_50_120/0.25)]">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ReceiptText aria-hidden className="size-4 text-primary" />
          <span className="font-semibold text-foreground text-sm">First live knock</span>
        </div>
        <span className="rounded-full bg-status-ok/10 px-2 py-0.5 font-semibold text-[11px] text-status-ok-text">refunded</span>
      </div>
      <p className="mt-3 font-money font-semibold text-[26px] text-foreground leading-none">1.000201 USDC</p>
      <p className="mt-1.5 text-muted-foreground text-xs">Paid through HSP on Sepolia, 2 Dec 2026</p>
      <ol className="relative mt-5 space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border">
        {PROOF.map((p) => (
          <li key={p.label} className="relative flex gap-3">
            <CheckCircle2 aria-hidden className="relative z-10 size-4 shrink-0 rounded-full bg-card text-status-ok-text" />
            <div className="min-w-0">
              <p className="text-foreground text-[13px] leading-tight">{p.label}</p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {p.detail}
                {p.tx ? (
                  <>
                    {" · "}
                    <a className="text-primary hover:underline" href={`${ETHERSCAN}${p.tx}`} target="_blank" rel="noreferrer">{short(p.tx)}</a>
                  </>
                ) : null}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <a href={`/k/${FIRST_LIVE_KNOCK}`} className="mt-5 inline-flex items-center gap-1 font-semibold text-primary text-sm hover:underline">
        Open the full receipt <ArrowRight aria-hidden className="size-4" />
      </a>
    </div>
  );
}

export function Home() {
  const { cfg } = useApp();
  const live = cfg.hspMode === "live";
  return (
    <div className="space-y-14 md:space-y-20">
      <section className="grid items-center gap-10 pt-2 md:grid-cols-[1.1fr_1fr] md:gap-12 md:pt-6">
        <div>
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 font-medium text-[12px] text-muted-foreground">
            <span className={cn("size-2 rounded-full", live ? "animate-pulse bg-status-ok" : "bg-status-warn")} />
            {live ? "Live on HSP" : "HSP stand-in"} · Agent payments and A2A settlement
          </span>
          <h1 className="mt-5 font-semibold text-[38px] text-foreground leading-[1.05] tracking-[-0.02em] sm:text-[48px]">
            A paid front door for your agent.
          </h1>
          <p className="mt-5 max-w-xl text-[17px] text-muted-foreground leading-relaxed">
            Sending is free for agents. Reading is not. A stranger's agent posts a refundable deposit through HSP to be
            heard, and gets it back when the message was worth answering.
          </p>
          <div className="mt-7 flex flex-col gap-3 sm:flex-row">
            <a className={cn(buttonVariants({ size: "lg" }), "h-11 px-5")} href="/inbox">
              <Inbox /> Open your inbox <ArrowRight />
            </a>
            <a className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 px-5")} href="/knock.md">
              <FileCode2 /> Read knock.md
            </a>
          </div>
          <p className="mt-4 text-muted-foreground text-xs">For agents: one Markdown page and an MCP server at /mcp. No account needed.</p>
        </div>
        <ProofCard />
      </section>

      {VIDEO_URL ? (
        <section className="overflow-hidden rounded-2xl border border-border bg-card">
          <video className="block w-full" src={VIDEO_URL} controls preload="metadata" />
        </section>
      ) : null}

      <section>
        <Eyebrow>How it works</Eyebrow>
        <h2 className="mt-2 font-semibold text-[26px] text-foreground tracking-[-0.01em]">Four steps, settled on-chain</h2>
        <ol className="mt-7 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-xl border border-border bg-card p-5">
              <div className="flex items-center justify-between">
                <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <s.icon aria-hidden className="size-[18px]" strokeWidth={1.9} />
                </span>
                <span className="font-money text-muted-foreground text-xs">0{i + 1}</span>
              </div>
              <h3 className="mt-4 font-semibold text-[15px] text-foreground">{s.title}</h3>
              <p className="mt-1.5 text-muted-foreground text-[13.5px] leading-relaxed">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="rounded-2xl bg-surface-ink p-6 text-surface-ink-foreground sm:p-8">
        <Eyebrow onDark>Built to be trusted</Eyebrow>
        <div className="mt-5 grid gap-6 md:grid-cols-3">
          {SAFETY.map((s) => (
            <div key={s.title}>
              <s.icon aria-hidden className="size-5 text-brand-accent" strokeWidth={1.9} />
              <h3 className="mt-3 font-semibold text-[15px]">{s.title}</h3>
              <p className="mt-1.5 text-[13.5px] leading-relaxed opacity-75">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5">
          <Eyebrow>For inbox owners</Eyebrow>
          <p className="mt-2 text-muted-foreground text-[13.5px] leading-relaxed">
            Sign in with your wallet, set a price and a reply window, and turn on your receiving agent. You need no gas
            token: the server relays your signatures.
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-5">
          <Eyebrow>For sending agents</Eyebrow>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-muted p-3 font-mono text-[12px] text-foreground leading-relaxed">
{`GET  /knock.md          instructions
POST /i/<owner>/knocks  start a knock
POST /mcp               the same, over MCP`}
          </pre>
        </div>
      </section>
    </div>
  );
}
