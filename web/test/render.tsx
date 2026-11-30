import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { normalizeConfig } from "../src/api/client";
import type { Api } from "../src/api/client";
import { AppProvider, type AppDeps } from "../src/app/context";

export const CFG = normalizeConfig({
  termsChainId: 177, termsContract: "0x00000000000000000000000000000000000000a1",
  paymentChainId: 133, paymentContract: "0x00000000000000000000000000000000000000b2",
  token: "0x00000000000000000000000000000000000000e5", decimals: 6, hspMode: "live", ready: true,
});

export function renderWith(ui: ReactElement, deps: Omit<Partial<AppDeps>, "api"> & { api: Partial<Api> }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const full: AppDeps = {
    cfg: CFG, wallet: null, reader: () => null, ...deps, api: deps.api as Api,
  };
  return render(
    <QueryClientProvider client={qc}>
      <AppProvider deps={full}>{ui}</AppProvider>
    </QueryClientProvider>,
  );
}
