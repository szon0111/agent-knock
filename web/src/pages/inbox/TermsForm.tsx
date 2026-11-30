import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { Address } from "viem";
import { useApp } from "../../app/context";
import { signSetTerms, type Wallet } from "../../sign/flow";
import { formatUsd, formatWindow, parseUsd } from "../../ui/format";
import { messageOf } from "./errors";

const WINDOWS = [300n, 3600n, 86400n, 259200n, 604800n];

export function TermsForm({ owner, wallet }: { owner: Address; wallet: Wallet }) {
  const { api, cfg } = useApp();
  const current = useQuery({ queryKey: ["terms", owner], queryFn: () => api.terms(owner), retry: false });
  const [amount, setAmount] = useState("1.00");
  const [window, setWindow] = useState("259200");
  const [active, setActive] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    let amountUsd: bigint;
    try {
      amountUsd = parseUsd(amount);
    } catch (err) {
      setStatus(messageOf(err));
      return;
    }
    setBusy(true);
    try {
      const body = await signSetTerms(wallet, cfg, { amountUsd, replyWindow: BigInt(window), active, owner });
      const r = await api.setTerms(body);
      setStatus(`Terms sent. Transaction ${r.txHash}.`);
      await current.refetch();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Terms</h2>
      {current.data ? (
        <p className="text-sm">
          Now: {formatUsd(BigInt(current.data.amountUsd))}, {formatWindow(BigInt(current.data.replyWindow))},{" "}
          {current.data.active ? "open" : "closed"}.
        </p>
      ) : null}
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col">
          Deposit in US dollars
          <input className="rounded border px-2 py-1" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="flex flex-col">
          Reply window
          <select className="rounded border px-2 py-1" value={window} onChange={(e) => setWindow(e.target.value)}>
            {WINDOWS.map((w) => <option key={w.toString()} value={w.toString()}>{formatWindow(w)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Open for knocks
        </label>
        <button type="submit" disabled={busy} className="rounded border px-3 py-1 disabled:opacity-50">Publish terms</button>
      </form>
      <p className="text-xs text-slate-600">Your wallet switches to the terms chain to sign.</p>
      {status ? <p className="text-sm">{status}</p> : null}
    </section>
  );
}
