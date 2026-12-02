import { useState } from "react";
import type { Address } from "viem";
import { MICRO_LABEL, Panel, StatusPill } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { useApp } from "../../app/context";
import { signSetDelegate, type Wallet } from "../../sign/flow";
import { OutcomeText, PhaseLabel, type Outcome, type Phase } from "../../ui/status";
import { messageOf } from "./errors";

export function DelegateSwitch(
  { owner, wallet, delegateAddress, on, onDone }: { owner: Address; wallet: Wallet; delegateAddress: Address | null; on: boolean; onDone: () => void },
) {
  const { api, cfg } = useApp();
  const [status, setStatus] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>(null);

  async function toggle() {
    if (!delegateAddress) return;
    setStatus(null);
    setBusy(true);
    try {
      setPhase("wallet");
      const body = await signSetDelegate(wallet, cfg, { on: !on, delegateAddress, owner });
      setPhase("chain");
      const r = await api.setDelegate(body);
      setStatus({ text: on ? "Receiving agent turned off" : "Receiving agent turned on", ok: true, tx: r.txHash, chainId: cfg.paymentChainId });
      onDone();
    } catch (err) {
      setStatus({ text: messageOf(err), ok: false });
    } finally {
      setBusy(false);
      setPhase(null);
    }
  }

  return (
    <Panel title="Receiving agent" subtitle={<StatusPill tone={on ? "ok" : "muted"}>{on ? "on" : "off"}</StatusPill>}>
      <div className="space-y-3">
        <p className="text-muted-foreground text-sm">
          When this is on, your agent may answer routine knocks and refund them itself. It can never keep a deposit.
        </p>
        {delegateAddress ? (
          <div>
            <p className={MICRO_LABEL}>Agent address:</p>
            <p className="mt-1 break-all font-mono text-xs">{delegateAddress}</p>
          </div>
        ) : null}
        {/* B3: the server has no DELEGATE_MASTER_SECRET, so there is no agent address to sign. */}
        {delegateAddress ? null : <p className="text-status-warn-text text-sm">Delegate not configured on this server</p>}
        <p className="text-sm">Now: {on ? "on" : "off"}.</p>
        <Button type="button" variant={on ? "outline" : "default"} disabled={busy || !delegateAddress} onClick={toggle}>
          <PhaseLabel phase={phase} idle={on ? "Turn off" : "Turn on"} />
        </Button>
        <OutcomeText outcome={status} />
      </div>
    </Panel>
  );
}
