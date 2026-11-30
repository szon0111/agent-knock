import { createContext, useContext, type ReactNode } from "react";
import type { Api } from "../api/client";
import type { ApiConfig } from "../api/types";
import type { RecordReader } from "../chain/reads";
import type { Wallet } from "../sign/flow";

export interface AppDeps {
  api: Api;
  cfg: ApiConfig;
  wallet: Wallet | null;
  reader: (chainId: number) => RecordReader | null;
}

const Ctx = createContext<AppDeps | null>(null);

export function AppProvider({ deps, children }: { deps: AppDeps; children: ReactNode }) {
  return <Ctx.Provider value={deps}>{children}</Ctx.Provider>;
}

export function useApp(): AppDeps {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}
