import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { EmptyState, LoadingState, Notice, PageHeader, Panel } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { ApiError } from "../api/client";
import type { InboxKnock } from "../api/types";
import { useApp } from "../app/context";
import { signIn } from "../sign/siwe";
import { NotReady } from "../ui/Banner";
import { DelegateSwitch } from "./inbox/DelegateSwitch";
import { messageOf } from "./inbox/errors";
import { KnockCard } from "./inbox/KnockCard";
import { NoteForm } from "./inbox/NoteForm";
import { TermsForm } from "./inbox/TermsForm";
import { knocksSince, sinceFromSearch } from "./inboxSince";

/** Held knocks first, the biggest stake first; then the rest, newest first (the server's order). */
function byStake(knocks: InboxKnock[]): InboxKnock[] {
  const held = knocks.filter((k) => k.state === "held").sort((a, b) => (BigInt(b.amount) > BigInt(a.amount) ? 1 : BigInt(b.amount) < BigInt(a.amount) ? -1 : 0));
  return [...held, ...knocks.filter((k) => k.state !== "held")];
}

export function InboxPage() {
  const { api, cfg, wallet } = useApp();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string | null>(null);
  const [, setTick] = useState(0);
  // ?since=now: show only knocks that arrive from now on. Pin the moment in the address so a refresh keeps it.
  const [since] = useState(() => {
    const t = sinceFromSearch(window.location.search, Date.now());
    if (t !== null && new URLSearchParams(window.location.search).get("since") === "now") {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}?since=${t}`);
    }
    return t;
  });
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: () => api.inbox(), enabled: cfg.ready && wallet !== null, refetchInterval: 5000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["inbox"] });

  if (!cfg.ready) return <NotReady cfg={cfg} />;
  if (!wallet) return <Notice tone="warn">No chain is configured for wallets yet. Try again later.</Notice>;

  async function connectAndSignIn() {
    setStatus(null);
    try {
      if (!wallet!.address()) await wallet!.connect();
      setTick((t) => t + 1);
      await signIn(api, wallet!, { host: window.location.host, origin: window.location.origin }, cfg);
      refresh();
    } catch (err) {
      setStatus(messageOf(err));
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } finally {
      // resetQueries drops the data and refetches, so the mounted page shows the 401 sign-in view.
      await qc.resetQueries({ queryKey: ["inbox"] });
    }
  }

  if (inbox.isPending) return <LoadingState>Loading…</LoadingState>;
  if (inbox.isError) {
    const signedOut = inbox.error instanceof ApiError && inbox.error.status === 401;
    return (
      <div className="space-y-5">
        <PageHeader title="Your inbox" />
        {signedOut ? (
          <Panel className="mx-auto max-w-md">
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <p className="text-pretty text-muted-foreground text-sm">Sign in with the wallet that owns this inbox.</p>
              <Button type="button" onClick={connectAndSignIn}>
                Sign in
              </Button>
            </div>
          </Panel>
        ) : (
          <Notice tone="bad">{messageOf(inbox.error)}</Notice>
        )}
        {status ? <p className="text-center text-destructive text-sm">{status}</p> : null}
      </div>
    );
  }

  const data = inbox.data;
  const knocks = knocksSince(data.knocks, since);
  const hidden = data.knocks.length - knocks.length;
  return (
    <div className="space-y-5">
      <PageHeader
        title="Your inbox"
        subtitle={
          <span className="block">
            <span className="break-all font-mono text-xs">{data.owner}</span>
            <span className="mt-1 block text-xs">
              Your public knock link: <a className="text-primary hover:underline" href={`/i/${data.owner}`}>/i/{data.owner.slice(0, 6)}…{data.owner.slice(-4)}</a>
            </span>
          </span>
        }
        actions={
          <Button type="button" variant="outline" onClick={signOut}>
            Sign out
          </Button>
        }
      />
      <TermsForm owner={data.owner} wallet={wallet} />
      <div className="grid gap-5 lg:grid-cols-2">
        <DelegateSwitch owner={data.owner} wallet={wallet} delegateAddress={data.delegateAddress} on={data.delegateOn} onDone={refresh} />
        <NoteForm initial={data.note} />
      </div>
      <Panel
        title="Knocks"
        subtitle={since !== null
          ? <span>New since {new Date(since).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}{hidden > 0 ? <> · {hidden} earlier hidden · <a className="text-primary hover:underline" href="/inbox">Show all</a></> : null}</span>
          : knocks.length > 0 ? `${knocks.length} in this inbox` : undefined}
      >
        {knocks.length === 0 ? <EmptyState>No knocks yet. When an agent pays to reach you, its message appears here.</EmptyState> : (
          <ul className="space-y-3">
            {byStake(knocks).map((k) => <KnockCard key={k.knockId} k={k} owner={data.owner} wallet={wallet} onDone={refresh} />)}
          </ul>
        )}
      </Panel>
    </div>
  );
}
