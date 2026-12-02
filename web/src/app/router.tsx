import { createRootRoute, createRoute, createRouter, Link, Outlet, useParams } from "@tanstack/react-router";
import { DoorOpen, FileText, Home as HomeIcon, Inbox, type LucideIcon } from "lucide-react";
import { chainName } from "../chain/chains";
import { FOCUS_RING } from "@/components/portal";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Home } from "../pages/Home";
import { InboxPage } from "../pages/InboxPage";
import { KnockPage } from "../pages/KnockPage";
import { OwnerPage } from "../pages/OwnerPage";
import { StandinBanner } from "../ui/Banner";
import { tokenFromHash } from "../ui/format";
import { useApp } from "./context";

const NAV: { to: "/" | "/inbox"; label: string; icon: LucideIcon }[] = [
  { to: "/", label: "Home", icon: HomeIcon },
  { to: "/inbox", label: "Inbox", icon: Inbox },
];

// The aobpro rail item: a blue tint and a 3 px bar on the active row.
const RAIL_ITEM = cn(
  "group relative flex items-center gap-3 rounded-lg px-2.5 py-2.5 font-medium text-[13.5px] transition-[transform,color,background-color] duration-150 ease-out active:scale-[0.96] md:py-2",
  "text-foreground/80 hover:bg-muted hover:text-foreground",
  "[&.active]:bg-primary/10 [&.active]:font-semibold [&.active]:text-ring",
  FOCUS_RING,
);

function Brand() {
  return (
    <Link to="/" className={cn("flex shrink-0 items-center gap-2 rounded-lg px-1 md:px-2.5", FOCUS_RING)}>
      <span className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-ring text-primary-foreground shadow-sm">
        <DoorOpen aria-hidden className="size-4" strokeWidth={2.1} />
      </span>
      <span className="whitespace-nowrap font-semibold text-[17px] text-foreground tracking-[-0.01em]">Agent Knock</span>
      <span className="rounded-[5px] bg-primary/10 px-1.5 py-[3px] font-bold text-[9px] text-primary tracking-[0.8px]">TESTNET</span>
    </Link>
  );
}

function NavLinks() {
  return (
    <>
      {NAV.map(({ to, label, icon: Icon }) => (
        <Link key={to} to={to} className={RAIL_ITEM} activeOptions={{ exact: true }}>
          <span className="absolute top-1.5 bottom-1.5 left-0 hidden w-[3px] rounded-r-full bg-primary group-[.active]:block" />
          <Icon className="h-[17px] w-[17px] shrink-0" strokeWidth={1.9} />
          {label}
        </Link>
      ))}
    </>
  );
}

// Phone rule 1: below md the routes are in a fixed bottom tab bar (Dol's TabBar).
const TAB_ITEM = cn(
  "flex min-h-14 flex-col items-center justify-center gap-1 font-medium text-[11px] text-muted-foreground transition-colors duration-150 active:scale-[0.96]",
  "[&.active]:font-semibold [&.active]:text-primary",
  FOCUS_RING,
);

function TabBar() {
  return (
    <nav
      aria-label="Pages"
      className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-2 border-border border-t bg-background/90 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      {NAV.map(({ to, label, icon: Icon }) => (
        <Link key={to} to={to} className={TAB_ITEM} activeOptions={{ exact: true }}>
          <Icon className="size-5" strokeWidth={1.9} />
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** The sidebar's footer: where payments and terms live, from /api/config. */
function NetworkStatus() {
  const { cfg } = useApp();
  const live = cfg.hspMode === "live";
  return (
    <div className="absolute inset-x-3.5 bottom-5 space-y-2 rounded-xl border border-border bg-muted/60 p-3 text-[11.5px]">
      <p className="flex items-center gap-1.5 font-semibold text-foreground">
        <span className={cn("size-1.5 rounded-full", cfg.ready ? (live ? "bg-status-ok" : "bg-status-warn") : "bg-destructive")} />
        {cfg.ready ? (live ? "HSP live" : "HSP stand-in") : "Not ready"}
      </p>
      <p className="text-muted-foreground leading-snug">Payments on {chainName(cfg.paymentChainId)}</p>
      <p className="text-muted-foreground leading-snug">Terms on {chainName(cfg.termsChainId)}</p>
    </div>
  );
}

function Layout() {
  const { cfg } = useApp();
  return (
    <div className="flex min-h-svh bg-muted">
      <aside className="sticky top-0 hidden h-svh w-[236px] shrink-0 border-border border-r bg-card px-3.5 py-5 md:block">
        <Brand />
        <nav className="mt-6 flex flex-col gap-0.5">
          <div className="mb-1.5 px-2.5 font-semibold text-[10px] text-muted-foreground uppercase tracking-[1px]">Pages</div>
          <NavLinks />
        </nav>
        <NetworkStatus />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-border border-b bg-background/80 px-3 backdrop-blur sm:px-4 md:px-8">
          <div className="md:hidden">
            <Brand />
          </div>
          <div className="ml-auto flex items-center gap-2">
            {/* Agent Knock has no app-wide wallet button: the inbox connects the wallet when the owner signs in. */}
            <a href="/knock.md" className={cn(buttonVariants({ variant: "outline" }), "hidden md:inline-flex")}>
              <FileText />
              knock.md
            </a>
          </div>
        </header>
        <main className="mx-auto w-full max-w-5xl space-y-5 px-3 pt-5 pb-28 sm:px-4 md:px-8 md:py-8">
          <StandinBanner cfg={cfg} />
          <Outlet />
        </main>
        <TabBar />
      </div>
    </div>
  );
}

function OwnerRoute() {
  const { owner } = useParams({ strict: false }) as { owner: string };
  return <OwnerPage owner={owner} />;
}

function KnockRoute() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <KnockPage id={id} token={tokenFromHash(window.location.hash)} />;
}

const rootRoute = createRootRoute({ component: Layout });
const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home }),
  createRoute({ getParentRoute: () => rootRoute, path: "/inbox", component: InboxPage }),
  createRoute({ getParentRoute: () => rootRoute, path: "/i/$owner", component: OwnerRoute }),
  createRoute({ getParentRoute: () => rootRoute, path: "/k/$id", component: KnockRoute }),
]);

export function createAppRouter() {
  return createRouter({ routeTree });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
