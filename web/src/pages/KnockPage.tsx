import { useQuery } from "@tanstack/react-query";
import { useApp } from "../app/context";
import { formatUnix } from "../ui/format";

export function KnockPage({ id, token }: { id: string; token?: string }) {
  const { api } = useApp();
  const q = useQuery({ queryKey: ["knock", id, token ?? null], queryFn: () => api.knock(id, token) });
  if (q.isPending) return <main className="p-6">Loading…</main>;
  if (q.isError) return <main className="p-6"><p>{q.error.message}</p></main>;
  const k = q.data;
  return (
    <main className="mx-auto max-w-2xl space-y-3 p-6">
      <h1 className="text-xl font-semibold">Knock</h1>
      <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 break-all text-sm">
        <dt>State</dt><dd>{k.state}</dd>
        <dt>Inbox owner</dt><dd>{k.owner}</dd>
        <dt>Deposit address</dt><dd>{k.depositAddress}</dd>
        <dt>Reply by</dt><dd>{k.replyBy ? formatUnix(k.replyBy) : "not open yet"}</dd>
        <dt>HSP status</dt><dd>{k.hspStatus ?? "none"}</dd>
      </dl>
      {k.replyText != null ? (
        <section>
          <h2 className="font-semibold">Reply</h2>
          <p data-testid="reply-text" className="whitespace-pre-wrap break-words">{k.replyText}</p>
        </section>
      ) : null}
    </main>
  );
}
