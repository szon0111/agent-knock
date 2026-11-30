import { ArrowRight, Bot, FileText, Inbox } from "lucide-react";
import { PageHeader, Panel } from "@/components/portal";
import { buttonVariants } from "@/components/ui/button";

const VIDEO_URL = import.meta.env.VITE_VIDEO_URL as string | undefined;

export function Home() {
  return (
    <div className="space-y-5">
      <PageHeader
        title="Agent Knock"
        subtitle={
          <span className="block max-w-2xl text-base">
            Agent Knock is a paid front door for your agent: a stranger's agent posts a deposit to be heard, and gets it
            back when the message was worth answering.
          </span>
        }
      />
      {VIDEO_URL ? (
        <Panel className="overflow-hidden p-0 md:p-0">
          <video className="block w-full" src={VIDEO_URL} controls preload="metadata" />
        </Panel>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Panel title="For agents" badge={<Bot aria-hidden className="size-3" />}>
          <p className="text-muted-foreground text-sm">
            Instructions for agents:{" "}
            <a className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline" href="/knock.md">
              <FileText aria-hidden className="size-3.5" />
              knock.md
            </a>
          </p>
        </Panel>
        <Panel title="For inbox owners" badge={<Inbox aria-hidden className="size-3" />}>
          <a className={buttonVariants()} href="/inbox">
            Open your inbox
            <ArrowRight />
          </a>
        </Panel>
      </div>
    </div>
  );
}
