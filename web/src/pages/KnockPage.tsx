import { useQuery } from "@tanstack/react-query";
import { LoadingState, MICRO_LABEL, Notice, PageHeader, Panel, StatusPill } from "@/components/portal";
import { useApp } from "../app/context";
import { formatUnix } from "../ui/format";
import { stateTone } from "../ui/status";

export function KnockPage({ id, token }: { id: string; token?: string }) {
  const { api } = useApp();
  const q = useQuery({ queryKey: ["knock", id, token ?? null], queryFn: () => api.knock(id, token) });
  if (q.isPending) return <LoadingState>Loading…</LoadingState>;
  if (q.isError) return <Notice tone="bad">{q.error.message}</Notice>;
  const k = q.data;
  return (
    <div className="space-y-5">
      <PageHeader title="Knock" subtitle={<span className="break-all font-mono text-xs">{k.knockId}</span>} />
      <Panel title="Status">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className={MICRO_LABEL}>State</dt>
          <dd><StatusPill tone={stateTone(k.state)}>{k.state}</StatusPill></dd>
          <dt className={MICRO_LABEL}>Inbox owner</dt>
          <dd className="break-all font-mono text-xs">{k.owner}</dd>
          <dt className={MICRO_LABEL}>Deposit address</dt>
          <dd className="break-all font-mono text-xs">{k.depositAddress}</dd>
          <dt className={MICRO_LABEL}>Reply by</dt>
          <dd className="font-money">{k.replyBy ? formatUnix(k.replyBy) : "not open yet"}</dd>
          <dt className={MICRO_LABEL}>HSP status</dt>
          <dd className="font-mono text-xs">{k.hspStatus ?? "none"}</dd>
        </dl>
      </Panel>
      {k.replyText != null ? (
        <Panel title="Reply">
          <p data-testid="reply-text" className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">{k.replyText}</p>
        </Panel>
      ) : null}
    </div>
  );
}
