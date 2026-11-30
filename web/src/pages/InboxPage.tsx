import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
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
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: () => api.inbox(), enabled: cfg.ready && wallet !== null });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["inbox"] });

  if (!cfg.ready) return <main className="p-6"><NotReady cfg={cfg} /></main>;
  if (!wallet) return <main className="p-6"><p>No chain is configured for wallets yet. Try again later.</p></main>;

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

  if (inbox.isPending) return <main className="p-6">Loading…</main>;
  if (inbox.isError) {
    const signedOut = inbox.error instanceof ApiError && inbox.error.status === 401;
    return (
      <main className="mx-auto max-w-2xl space-y-3 p-6">
        {signedOut ? (
          <>
            <p>Sign in with the wallet that owns this inbox.</p>
            <button type="button" onClick={connectAndSignIn} className="rounded border px-3 py-1">Sign in</button>
          </>
        ) : (
          <p>{messageOf(inbox.error)}</p>
        )}
        {status ? <p className="text-sm text-red-700">{status}</p> : null}
      </main>
    );
  }

  const data = inbox.data;
  return (
    <main className="mx-auto max-w-2xl space-y-8 p-6">
      <div className="flex items-center justify-between">
        <h1 className="break-all text-xl font-semibold">Your inbox {data.owner}</h1>
        <button type="button" onClick={signOut} className="text-sm underline">Sign out</button>
      </div>
      <TermsForm owner={data.owner} wallet={wallet} />
      <DelegateSwitch owner={data.owner} wallet={wallet} delegateAddress={data.delegateAddress} on={data.delegateOn} onDone={refresh} />
      <NoteForm initial={data.note} />
      <section className="space-y-2">
        <h2 className="font-semibold">Knocks</h2>
        {data.knocks.length === 0 ? <p className="text-sm">No knocks yet.</p> : (
          <ul className="space-y-3">
            {data.knocks.map((k) => <KnockCard key={k.knockId} k={k} owner={data.owner} wallet={wallet} onDone={refresh} />)}
          </ul>
        )}
      </section>
    </main>
  );
}
