import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { bootServer } from "../src/startup";

test("without a runtime, knock.md uses PUBLIC_ORIGIN, not the request's internal origin", async () => {
  const app = createApp({ startupReason: "starting", publicOrigin: "https://agent-knock.fly.dev" });
  const md = await (await app.request("http://10.0.0.5:3000/knock.md")).text();
  expect(md).toContain("https://agent-knock.fly.dev/mcp");
  expect(md).not.toContain("http://10.0.0.5");
});

test("bootServer passes PUBLIC_ORIGIN on while the database is unavailable", async () => {
  const s = bootServer({ create: () => Promise.reject(new Error("db down")), retryMs: 60_000, publicOrigin: "https://agent-knock.fly.dev" });
  try {
    await Bun.sleep(50);
    const md = await (await s.fetch(new Request("http://10.0.0.5:3000/knock.md"))).text();
    expect(md).toContain("https://agent-knock.fly.dev/mcp");
  } finally {
    s.stop();
  }
});
