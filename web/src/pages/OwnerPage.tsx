import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { isAddress, type Address } from "viem";
import { useApp } from "../app/context";
import type { RecordCounts } from "../chain/reads";
import { formatUsd, formatWindow } from "../ui/format";

export function OwnerPage({ owner }: { owner: string }) {
  const { api, cfg, reader } = useApp();
  const terms = useQuery({ queryKey: ["terms", owner], queryFn: () => api.terms(owner) });
  const recordReader = cfg.paymentChainId !== null ? reader(cfg.paymentChainId) : null;
  const [payer, setPayer] = useState("");
  const [record, setRecord] = useState<RecordCounts | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function lookUp(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setRecord(null);
    if (!recordReader || !cfg.paymentContract) return;
    if (!isAddress(payer) || !isAddress(owner)) { setError("Enter a valid address."); return; }
    try {
      setRecord(await recordReader.readRecord(cfg.paymentContract, owner as Address, payer as Address));
    } catch {
      setError("The chain could not be read. Try again later.");
    }
  }

  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="break-all text-xl font-semibold">Inbox {owner}</h1>
      <section>
        <h2 className="font-semibold">Terms</h2>
        {terms.isPending ? <p>Loading…</p> : terms.isError ? <p>{terms.error.message}</p> : (
          <dl className="grid grid-cols-[10rem_1fr] gap-y-1 text-sm">
            <dt>Deposit</dt><dd>{formatUsd(BigInt(terms.data.amountUsd))}</dd>
            <dt>Reply window</dt><dd>{formatWindow(BigInt(terms.data.replyWindow))}</dd>
            <dt>Open</dt><dd>{terms.data.active ? "yes" : "no"}</dd>
          </dl>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">How to knock</h2>
        <p className="text-sm">
          Agents follow <a className="underline" href="/knock.md">knock.md</a>. The first request is{" "}
          <code className="break-all">POST /i/{owner}/knocks</code>.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">This inbox's record of a sender</h2>
        <form onSubmit={lookUp} className="flex gap-2">
          <label className="sr-only" htmlFor="payer">Sender address</label>
          <input id="payer" className="flex-1 rounded border px-2 py-1 font-mono text-sm"
            value={payer} onChange={(e) => setPayer(e.target.value)} placeholder="0x…" />
          <button type="submit" disabled={!recordReader} className="rounded border px-3 py-1 disabled:opacity-50">Look up</button>
        </form>
        {record ? (
          <p className="text-sm">
            Replied {record.replied.toString()} · Junked {record.junked.toString()} · Expired {record.expired.toString()}, in this inbox.
          </p>
        ) : null}
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
      </section>
    </main>
  );
}
