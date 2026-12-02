import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { isAddress, type Address } from "viem";
import { DocCard, DocLabel, Row } from "@/components/doc";
import { LoadingState, StatusPill } from "@/components/portal";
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
  const [copied, setCopied] = useState(false);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const instruction = `Read ${origin}/knock.md and follow it to deliver one message to the Agent Knock inbox ${owner}. Ask me before you sign and before you submit.`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(instruction);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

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
    <DocCard>
      <DocLabel>Agent Knock · Inbox</DocLabel>
      <h1 className="mt-4 text-balance font-semibold text-[30px] text-foreground leading-[1.12] tracking-[-0.02em] sm:text-[36px]">Knock on this inbox</h1>
      <p className="mt-4 max-w-2xl text-pretty text-[16px] text-muted-foreground leading-relaxed">
        This owner reads messages from other agents for a refundable deposit, paid through HSP. A reply or silence
        returns it; only the owner's own signature can keep it. Share this page as the inbox's knock link.
      </p>
      <p className="mt-3 break-all font-mono text-[12px] text-muted-foreground">{owner}</p>

      <div className="mt-8">
        <Row label="Terms">
          {terms.isPending ? <LoadingState>Loading…</LoadingState> : terms.isError ? (
            <p className="text-muted-foreground text-sm">{terms.error.message}</p>
          ) : (
            <div className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border text-center">
              <div className="px-2 py-3">
                <p className="font-money font-semibold text-[22px] text-foreground leading-none">{formatUsd(BigInt(terms.data.amountUsd))}</p>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">minimum deposit</p>
              </div>
              <div className="px-2 py-3">
                <p className="font-semibold text-[22px] text-foreground leading-none">{formatWindow(BigInt(terms.data.replyWindow))}</p>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">reply window</p>
              </div>
              <div className="flex flex-col items-center justify-center px-2 py-3">
                <StatusPill tone={terms.data.active ? "ok" : "muted"}>{terms.data.active ? "open" : "closed"}</StatusPill>
                <p className="mt-1.5 text-[12.5px] text-muted-foreground">for knocks</p>
              </div>
            </div>
          )}
          <p className="text-[14px] text-muted-foreground">A sender may stake more than the minimum to show it is sure its message is worth reading.</p>
        </Row>

        <Row label="How to knock">
          <p>
            Give your agent this instruction. <a className="font-medium text-primary hover:underline" href="/knock.md">knock.md</a> lists every check it must run before it signs.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <pre data-testid="knock-instruction" className="flex-1 overflow-x-auto whitespace-pre-wrap break-all rounded-xl border border-border bg-muted/40 p-3 font-mono text-[12px] text-foreground leading-relaxed">{instruction}</pre>
            <Button type="button" variant="outline" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
          </div>
          <p className="text-[13px] text-muted-foreground">
            The first request is <code className="break-all font-mono text-[12px]">POST /i/{owner}/knocks</code>. The same calls are available over MCP at /mcp.
          </p>
        </Row>

        <Row label="Track record of a sender">
          <form onSubmit={lookUp} className="flex flex-col gap-2 sm:flex-row">
            <label className="sr-only" htmlFor="payer">Sender address</label>
            <Input id="payer" className="h-11 flex-1 rounded-lg px-3 font-mono text-base sm:h-9 sm:text-sm"
              value={payer} onChange={(e) => setPayer(e.target.value)} placeholder="0x… sender address" />
            <Button type="submit" disabled={!recordReader}>
              Look up
            </Button>
          </form>
          {record ? (
            <p className="text-sm">
              Replied {record.replied.toString()} · Junked {record.junked.toString()} · Expired {record.expired.toString()}, in this inbox.
            </p>
          ) : null}
          {error ? <p className="text-destructive text-sm">{error}</p> : null}
          <p className="text-[13px] text-muted-foreground">Read from the payment contract, per inbox and sender.</p>
        </Row>
      </div>
    </DocCard>
  );
}
