import { Notice } from "@/components/portal";
import type { ApiConfig } from "../api/types";

export function StandinBanner({ cfg }: { cfg: ApiConfig }) {
  if (cfg.hspMode !== "standin") return null;
  return (
    <div role="status">
      <Notice tone="warn">Test mode: payments go to a stand-in for HSP, not to HSP. No real payment is made.</Notice>
    </div>
  );
}

export function NotReady({ cfg }: { cfg: ApiConfig }) {
  return (
    <Notice tone="bad">
      The server is not ready to take knocks yet (reason: {cfg.notReadyReason ?? "unknown"}). Try again later.
    </Notice>
  );
}
