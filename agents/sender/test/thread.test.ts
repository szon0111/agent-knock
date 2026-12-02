import { expect, test } from "bun:test";
import { HttpKnockClient } from "../src/client";

test("HttpKnockClient reads a thread and sends a follow-up with the knock token", async () => {
  const seen: { url: string; method?: string; auth?: string; body?: string }[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    seen.push({ url, method: init?.method, auth: (init?.headers as Record<string, string>)?.authorization, body: init?.body as string | undefined });
    return new Response(JSON.stringify({ open: true, closesAt: "2026-12-10T00:00:00Z", canSend: true, messages: [] }), { status: url.endsWith("thread") && init?.method === "POST" ? 201 : 200 });
  };
  const c = new HttpKnockClient("https://srv.example", fetcher);
  const t = await c.thread("0xabc", "tok");
  expect(t.open).toBe(true);
  await c.followUp("0xabc", "tok", "Saturday works.");
  expect(seen).toEqual([
    { url: "https://srv.example/knocks/0xabc/thread", method: "GET", auth: "Bearer tok", body: undefined },
    { url: "https://srv.example/knocks/0xabc/thread", method: "POST", auth: "Bearer tok", body: JSON.stringify({ text: "Saturday works." }) },
  ]);
});
