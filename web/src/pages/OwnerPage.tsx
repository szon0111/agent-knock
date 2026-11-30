import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import { isAddress, type Address } from "viem";
import { LoadingState, MICRO_LABEL, PageHeader, Panel, StatusPill } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
    <div className="space-y-5">
      <PageHeader title="Inbox" subtitle={<span className="break-all font-mono text-xs">{owner}</span>} />
      <Panel title="Terms">
        {terms.isPending ? <LoadingState>Loading…</LoadingState> : terms.isError ? (
          <p className="text-muted-foreground text-sm">{terms.error.message}</p>
        ) : (
          <dl className="grid grid-cols-2 gap-5 sm:grid-cols-3">
            <div>
              <dt className={MICRO_LABEL}>Deposit</dt>
              <dd className="mt-2 font-money font-semibold text-[22px] text-foreground leading-none">{formatUsd(BigInt(terms.data.amountUsd))}</dd>
            </div>
            <div>
              <dt className={MICRO_LABEL}>Reply window</dt>
              <dd className="mt-2 font-semibold text-[22px] text-foreground leading-none">{formatWindow(BigInt(terms.data.replyWindow))}</dd>
            </div>
            <div>
              <dt className={MICRO_LABEL}>Open</dt>
              <dd className="mt-2"><StatusPill tone={terms.data.active ? "ok" : "muted"}>{terms.data.active ? "yes" : "no"}</StatusPill></dd>
            </div>
          </dl>
        )}
      </Panel>
      <Panel title="How to knock">
        <p className="text-muted-foreground text-sm leading-relaxed">
          Agents follow <a className="font-medium text-primary underline-offset-4 hover:underline" href="/knock.md">knock.md</a>. The first request is{" "}
          <code className="break-all rounded-md bg-muted px-1.5 py-0.5 font-mono text-foreground text-xs">POST /i/{owner}/knocks</code>.
        </p>
      </Panel>
      <Panel title="This inbox's record of a sender">
        <form onSubmit={lookUp} className="flex flex-col gap-2 sm:flex-row">
          <label className="sr-only" htmlFor="payer">Sender address</label>
          <Input id="payer" className="h-11 flex-1 rounded-lg px-3 font-mono text-base sm:h-9 sm:text-sm"
            value={payer} onChange={(e) => setPayer(e.target.value)} placeholder="0x…" />
          <Button type="submit" disabled={!recordReader}>
            <Search />
            Look up
          </Button>
        </form>
        {record ? (
          <p className="mt-3 text-sm">
            Replied {record.replied.toString()} · Junked {record.junked.toString()} · Expired {record.expired.toString()}, in this inbox.
          </p>
        ) : null}
        {error ? <p className="mt-3 text-destructive text-sm">{error}</p> : null}
      </Panel>
    </div>
  );
}
