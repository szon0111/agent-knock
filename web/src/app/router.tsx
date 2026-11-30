import { createRootRoute, createRoute, createRouter, Link, Outlet, useParams } from "@tanstack/react-router";
import { Home } from "../pages/Home";
import { InboxPage } from "../pages/InboxPage";
import { KnockPage } from "../pages/KnockPage";
import { OwnerPage } from "../pages/OwnerPage";
import { StandinBanner } from "../ui/Banner";
import { tokenFromHash } from "../ui/format";
import { useApp } from "./context";

function Layout() {
  const { cfg } = useApp();
  return (
    <div className="min-h-screen bg-white text-slate-900">
      <StandinBanner cfg={cfg} />
      <nav className="flex gap-4 border-b px-6 py-3 text-sm">
        <Link to="/">Agent Knock</Link>
        <Link to="/inbox">Inbox</Link>
      </nav>
      <Outlet />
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
