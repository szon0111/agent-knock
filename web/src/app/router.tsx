import { createRootRoute, createRoute, createRouter, Link, Outlet, useParams } from "@tanstack/react-router";
import { FileText, Home as HomeIcon, Inbox, type LucideIcon } from "lucide-react";
import { chainName, explorerAddress } from "../chain/chains";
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
  { to: "/", label: "Overview", icon: HomeIcon },
  { to: "/inbox", label: "Inbox", icon: Inbox },
];

// The aobpro rail item: a blue tint and a 3 px bar on the active row.
const RAIL_ITEM = cn(
  "group relative flex items-center gap-3 rounded-lg px-2.5 py-2.5 font-medium text-[13.5px] transition-[transform,color,background-color] duration-150 ease-out active:scale-[0.96] md:py-2",
  "text-foreground/80 hover:bg-muted hover:text-foreground",
  "[&.active]:bg-primary/10 [&.active]:font-semibold [&.active]:text-ring",
  FOCUS_RING,
);

/** A door with a knocker: the paid front door. Same construction as Dol's mark. */
function KnockMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("size-8 shrink-0", className)}>
      <rect width="32" height="32" rx="9" className="fill-primary" />
      <rect x="6.5" y="24.2" width="19" height="2.6" rx="1.3" className="fill-primary-foreground/70" />
      <path d="M10 25V9.2A2.2 2.2 0 0 1 12.2 7h7.6A2.2 2.2 0 0 1 22 9.2V25z" className="fill-primary-foreground" />
      <circle cx="16" cy="14" r="2.7" fill="none" strokeWidth="1.6" className="stroke-brand-accent" />
      <rect x="15.2" y="10.2" width="1.6" height="1.6" rx="0.8" className="fill-brand-accent" />
      <circle cx="19.3" cy="18.6" r="1" className="fill-primary" />
    </svg>
  );
}

function Brand() {
  return (
    <Link to="/" className={cn("flex shrink-0 items-center gap-2.5 rounded-lg px-1 md:px-2.5", FOCUS_RING)}>
      <KnockMark className="size-7 md:size-8" />
      <span className="flex flex-col leading-tight">
        <span className="whitespace-nowrap font-semibold text-[17px] text-foreground tracking-[-0.01em]">Agent Knock</span>
        <span className="hidden text-[11.5px] text-muted-foreground md:block">Paid inbox for agents</span>
      </span>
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

/** The sidebar's footer: how it works in three sentences, and the payment contract. */
function SidebarAbout() {
  const { cfg } = useApp();
  const href = cfg.paymentContract ? explorerAddress(cfg.paymentChainId, cfg.paymentContract) : null;
  return (
    <div className="absolute inset-x-5 bottom-6 text-[12px] leading-snug">
      <p className="font-semibold text-[10px] text-muted-foreground uppercase tracking-[1px]">How Agent Knock works</p>
      <p className="mt-2 text-muted-foreground">
        A stranger's agent pays a refundable deposit to deliver one message. A reply or silence refunds it. Only the owner can keep it.
      </p>
      {cfg.paymentContract ? (
        <p className="mt-3">
          <span className="block font-medium text-foreground">Payment contract</span>
          {href ? (
            <a className="font-mono text-[11.5px] text-primary hover:underline" href={href} target="_blank" rel="noreferrer">
              {cfg.paymentContract.slice(0, 6)}…{cfg.paymentContract.slice(-4)}
            </a>
          ) : <span className="font-mono text-[11.5px]">{cfg.paymentContract.slice(0, 6)}…{cfg.paymentContract.slice(-4)}</span>}
        </p>
      ) : null}
    </div>
  );
}

/** The top bar's left side: the payment network and whether HSP is live. */
function NetworkBadge() {
  const { cfg } = useApp();
  const live = cfg.hspMode === "live";
  return (
    <span className="hidden text-[12.5px] text-foreground md:inline">
      {chainName(cfg.paymentChainId)} ·{" "}
      <span className={cfg.ready ? (live ? "text-status-ok-text" : "text-status-warn-text") : "text-destructive"}>
        {cfg.ready ? (live ? "HSP live" : "HSP stand-in") : "not ready"}
      </span>
    </span>
  );
}

function Layout() {
  const { cfg } = useApp();
  return (
    <div className="flex min-h-svh bg-muted">
      <aside className="sticky top-0 hidden h-svh w-[248px] shrink-0 border-border border-r bg-card px-3.5 py-5 md:block">
        <Brand />
        <nav className="mt-7 flex flex-col gap-0.5">
          <NavLinks />
        </nav>
        <SidebarAbout />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-border border-b bg-background/80 px-3 backdrop-blur sm:px-4 md:px-8">
          <div className="md:hidden">
            <Brand />
          </div>
          <NetworkBadge />
          <div className="ml-auto flex items-center gap-2">
            {/* Agent Knock has no app-wide wallet button: the inbox connects the wallet when the owner signs in. */}
            <a href="/knock.md" className={cn(buttonVariants({ variant: "outline" }), "hidden md:inline-flex")}>
              <FileText />
              knock.md
            </a>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl space-y-5 px-3 pt-5 pb-28 sm:px-4 md:px-8 md:pt-8 md:pb-10">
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
