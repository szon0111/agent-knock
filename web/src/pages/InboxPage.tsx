import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, LockKeyhole, LogIn, LogOut } from "lucide-react";
import { useState } from "react";
import { EmptyState, LoadingState, Notice, PageHeader, Panel } from "@/components/portal";
import { Button } from "@/components/ui/button";
import { ApiError } from "../api/client";
import { useApp } from "../app/context";
import { signIn } from "../sign/siwe";
import { NotReady } from "../ui/Banner";
import { DelegateSwitch } from "./inbox/DelegateSwitch";
import { messageOf } from "./inbox/errors";
import { KnockCard } from "./inbox/KnockCard";
import { NoteForm } from "./inbox/NoteForm";
import { TermsForm } from "./inbox/TermsForm";

export function InboxPage() {
  const { api, cfg, wallet } = useApp();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string | null>(null);
  const [, setTick] = useState(0);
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
              <span aria-hidden className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
                <LockKeyhole className="size-[18px]" strokeWidth={1.9} />
              </span>
              <p className="text-pretty text-muted-foreground text-sm">Sign in with the wallet that owns this inbox.</p>
              <Button type="button" onClick={connectAndSignIn}>
                <LogIn />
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
  return (
    <div className="space-y-5">
      <PageHeader
        title="Your inbox"
        subtitle={<span className="break-all font-mono text-xs">{data.owner}</span>}
        actions={
          <Button type="button" variant="outline" onClick={signOut}>
            <LogOut />
            Sign out
          </Button>
        }
      />
      <TermsForm owner={data.owner} wallet={wallet} />
      <div className="grid gap-5 lg:grid-cols-2">
        <DelegateSwitch owner={data.owner} wallet={wallet} delegateAddress={data.delegateAddress} on={data.delegateOn} onDone={refresh} />
        <NoteForm initial={data.note} />
      </div>
      <Panel title="Knocks" subtitle={data.knocks.length > 0 ? `${data.knocks.length} in this inbox` : undefined}>
        {data.knocks.length === 0 ? <EmptyState icon={<Inbox className="size-[18px]" />}>No knocks yet.</EmptyState> : (
          <ul className="space-y-3">
            {data.knocks.map((k) => <KnockCard key={k.knockId} k={k} owner={data.owner} wallet={wallet} onDone={refresh} />)}
          </ul>
        )}
      </Panel>
    </div>
  );
}
