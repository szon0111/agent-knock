import "./index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api/client";
import type { ApiConfig } from "./api/types";
import { AppProvider, type AppDeps } from "./app/context";
import { createAppRouter } from "./app/router";
import { chainsFromConfig } from "./chain/chains";
import { makeReader } from "./chain/reads";
import { reconnect } from "wagmi/actions";
import { makeWagmiConfig, wagmiWallet } from "./wallet/wagmiWallet";
import { settleWithin } from "./startup";

const api = createApi();
const root = createRoot(document.getElementById("root")!);

async function start() {
  let cfg: ApiConfig;
  try {
    cfg = await api.config();
  } catch {
    root.render(
      <div className="flex min-h-svh items-center justify-center bg-muted p-6">
        <p className="rounded-2xl bg-card px-5 py-4 text-muted-foreground text-sm shadow-border">The server could not be reached. Try again later.</p>
      </div>,
    );
    return;
  }
  const { chains } = chainsFromConfig(cfg);
  const wagmiConfig = makeWagmiConfig(chains);
  // A wallet the owner connected before a reload is restored here; otherwise every signature would say "Connect a wallet first."
  // Wait at most 1 s: a wallet extension that is slow to answer must not keep the page blank.
  if (wagmiConfig) await settleWithin(reconnect(wagmiConfig), 1000);
  const deps: AppDeps = {
    api, cfg,
    wallet: wagmiConfig ? wagmiWallet(wagmiConfig) : null,
    reader: makeReader(chains),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AppProvider deps={deps}>
          <RouterProvider router={createAppRouter()} />
        </AppProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}

void start();
