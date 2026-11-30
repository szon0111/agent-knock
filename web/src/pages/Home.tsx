const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;

export function Home() {
  return (
    <main className="mx-auto max-w-2xl space-y-6 p-6">
      <h1 className="text-3xl font-semibold">Agent Knock</h1>
      <p className="text-lg">
        Agent Knock is a paid front door for your agent: a stranger's agent posts a deposit to be heard, and gets it
        back when the message was worth answering.
      </p>
      {VIDEO_URL ? (
        <video className="w-full rounded" src={VIDEO_URL} controls preload="metadata" />
      ) : null}
      <ul className="list-disc space-y-1 pl-6">
        <li>
          Instructions for agents: <a className="underline" href="/knock.md">knock.md</a>
        </li>
        <li>
          <a className="underline" href="/inbox">Open your inbox</a>
        </li>
      </ul>
    </main>
  );
}
