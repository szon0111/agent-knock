import { useState } from "react";
import type { Address } from "viem";
import { useApp } from "../../app/context";
import type { InboxKnock } from "../../api/types";
import { signJunk, signReply, type Wallet } from "../../sign/flow";
import { formatToken, formatUnix } from "../../ui/format";
import { messageOf } from "./errors";

export function KnockCard({ k, owner, wallet, onDone }: { k: InboxKnock; owner: Address; wallet: Wallet; onDone: () => void }) {
  const { api, cfg } = useApp();
  const [text, setText] = useState(k.draft ?? "");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<{ txHash: string }>) {
    setStatus(null);
    setBusy(true);
    try {
      const r = await action();
      setStatus(`Sent. Transaction ${r.txHash}.`);
      onDone();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const reply = () => run(async () => api.reply(k.knockId, await signReply(wallet, cfg, { knockId: k.knockId, text, owner })));
  const junk = () => run(async () => api.junk(k.knockId, await signJunk(wallet, cfg, { knockId: k.knockId, owner })));

  return (
    <li className="space-y-2 rounded border p-3">
      <div className="flex flex-wrap gap-x-4 text-xs text-slate-600">
        <span>{k.state}</span>
        <span className="break-all">from {k.payer}</span>
        <span>{cfg.decimals !== null ? formatToken(k.amount, cfg.decimals) : k.amount} deposited</span>
        <span>reply by {formatUnix(k.replyBy)}</span>
      </div>
      {k.summary ? <p className="font-semibold">{k.summary}</p> : null}
      {k.suggestion ? <p className="text-xs">Agent suggests: {k.suggestion}</p> : null}
      <p data-testid={`message-${k.knockId}`} className="whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-sm">
        {k.message}
      </p>
      {k.replyText != null ? (
        <p className="whitespace-pre-wrap break-words text-sm">Reply ({k.repliedBy ?? "unknown"}): {k.replyText}</p>
      ) : null}
      {k.state === "held" ? (
        <div className="space-y-2">
          <label className="flex flex-col text-sm">
            Reply text
            <textarea className="rounded border p-2" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={busy || text.length === 0} onClick={reply} className="rounded border px-3 py-1 text-sm disabled:opacity-50">
              Reply and refund
            </button>
            <button type="button" disabled={busy} onClick={junk} className="rounded border border-red-300 px-3 py-1 text-sm text-red-800 disabled:opacity-50">
              Junk (keep the deposit)
            </button>
          </div>
        </div>
      ) : null}
      {status ? <p className="text-sm">{status}</p> : null}
    </li>
  );
}
