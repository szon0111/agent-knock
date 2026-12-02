import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { MICRO_LABEL, Panel, StatusPill } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApp } from "../../app/context";
import { signSetTerms, type Wallet } from "../../sign/flow";
import { formatUsd, formatWindow, parseUsd } from "../../ui/format";
import { OutcomeText, PhaseLabel, SELECT, type Outcome, type Phase } from "../../ui/status";
import { messageOf } from "./errors";

const WINDOWS = [300n, 3600n, 86400n, 259200n, 604800n];

export function TermsForm({ owner, wallet }: { owner: Address; wallet: Wallet }) {
  const { api, cfg } = useApp();
  const current = useQuery({ queryKey: ["terms", owner], queryFn: () => api.terms(owner), retry: false });
  const [amount, setAmount] = useState("1.00");
  const [window, setWindow] = useState("259200");
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    let amountUsd: bigint;
    try {
      amountUsd = parseUsd(amount);
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
      return;
    }
    setBusy(true);
    try {
      setPhase("wallet");
      const body = await signSetTerms(wallet, cfg, { amountUsd, replyWindow: BigInt(window), active, owner });
      setPhase("chain");
      const r = await api.setTerms(body);
      setStatus({ text: "Terms published", ok: true, tx: r.txHash, chainId: cfg.termsChainId });
      await current.refetch();
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    } finally {
      setBusy(false);
      setPhase(null);
    }
  }

  return (
    <Panel
      title="Terms"
      subtitle={current.data ? (
        <span className="flex flex-wrap items-center gap-1.5">
          Now: <span className="font-money font-semibold text-foreground">{formatUsd(BigInt(current.data.amountUsd))}</span>,{" "}
          {formatWindow(BigInt(current.data.replyWindow))},{" "}
          <StatusPill tone={current.data.active ? "ok" : "muted"}>{current.data.active ? "open" : "closed"}</StatusPill>
        </span>
      ) : undefined}
    >
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="flex w-40 flex-col gap-1.5">
          <span className={MICRO_LABEL}>Deposit in US dollars</span>
          <Input className="h-11 rounded-lg px-3 font-money text-base sm:h-9 sm:text-sm" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="flex w-40 flex-col gap-1.5">
          <span className={MICRO_LABEL}>Reply window</span>
          <select className={SELECT} value={window} onChange={(e) => setWindow(e.target.value)}>
            {WINDOWS.map((w) => <option key={w.toString()} value={w.toString()}>{formatWindow(w)}</option>)}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
          <input type="checkbox" className="size-4 accent-primary" checked={active} onChange={(e) => setActive(e.target.checked)} /> Open for knocks
        </label>
        <Button type="submit" disabled={busy}>
          <PhaseLabel phase={phase} idle="Publish terms" />
        </Button>
      </form>
      <p className="mt-3 text-muted-foreground text-xs">Your wallet switches to the terms chain to sign.</p>
      <OutcomeText outcome={status} className="mt-2" />
    </Panel>
  );
}
