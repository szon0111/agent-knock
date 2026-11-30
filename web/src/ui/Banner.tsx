import type { ApiConfig } from "../api/types";

export function StandinBanner({ cfg }: { cfg: ApiConfig }) {
  if (cfg.hspMode !== "standin") return null;
  return (
    <div role="status" className="bg-amber-100 px-4 py-2 text-sm text-amber-900">
      Test mode: payments go to a stand-in for HSP, not to HSP. No real payment is made.
    </div>
  );
}

export function NotReady({ cfg }: { cfg: ApiConfig }) {
  return (
    <p className="rounded border border-slate-300 p-3 text-sm">
      The server is not ready to take knocks yet (reason: {cfg.notReadyReason ?? "unknown"}). Try again later.
    </p>
  );
}
