import { useState } from "react";
import type { Address } from "viem";
import { useApp } from "../../app/context";
import { signSetDelegate, type Wallet } from "../../sign/flow";
import { messageOf } from "./errors";

export function DelegateSwitch(
  { owner, wallet, delegateAddress, on, onDone }: { owner: Address; wallet: Wallet; delegateAddress: Address | null; on: boolean; onDone: () => void },
) {
  const { api, cfg } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (!delegateAddress) return;
    setStatus(null);
    setBusy(true);
    try {
      const body = await signSetDelegate(wallet, cfg, { on: !on, delegateAddress, owner });
      const r = await api.setDelegate(body);
      setStatus(`Sent. Transaction ${r.txHash}.`);
      onDone();
    } catch (err) {
      setStatus(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Receiving agent</h2>
      <p className="text-sm">
        When this is on, your agent may answer routine knocks and refund them itself. It can never keep a deposit.
        {delegateAddress ? (
          <>Agent address: <span className="break-all font-mono">{delegateAddress}</span></>
        ) : null}
      </p>
      {/* B3: the server has no DELEGATE_MASTER_SECRET, so there is no agent address to sign. */}
      {delegateAddress ? null : <p className="text-sm">Delegate not configured on this server</p>}
      <p className="text-sm">Now: {on ? "on" : "off"}.</p>
      <button type="button" disabled={busy || !delegateAddress} onClick={toggle} className="rounded border px-3 py-1 text-sm disabled:opacity-50">
        {on ? "Turn off" : "Turn on"}
      </button>
      {status ? <p className="text-sm">{status}</p> : null}
    </section>
  );
}
