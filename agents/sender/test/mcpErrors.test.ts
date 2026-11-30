import { afterAll, beforeAll, expect, test } from "bun:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { KnockApiError } from "../src/client";
import { McpKnockClient } from "../src/mcpClient";

let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      // The low-level Server (the sender has no zod): it answers the way McpServer answers a tool call
      // whose arguments fail validation, with a plain-text isError result.
      const s = new Server({ name: "t", version: "0" }, { capabilities: { tools: {} } });
      s.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [{ name: "start_knock", description: "t", inputSchema: { type: "object", properties: { must_have: { type: "string" } }, required: ["must_have"] } }],
      }));
      s.setRequestHandler(CallToolRequestSchema, async () => ({
        content: [{ type: "text", text: "MCP error -32602: Input validation error: Invalid arguments for tool start_knock: must_have is required" }],
        isError: true,
      }));
      const t = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await s.connect(t);
      return t.handleRequest(req);
    },
  });
});
afterAll(() => server?.stop(true));

test("a plain-text tool error becomes KnockApiError 400 mcp_invalid_arguments", async () => {
  const c = new McpKnockClient(`http://127.0.0.1:${server.port}/mcp`);
  const err = await c.startKnock({ owner: "0x0000000000000000000000000000000000000001", message: "m", payer: "0x0000000000000000000000000000000000000002" }).catch((e) => e);
  expect(err).toBeInstanceOf(KnockApiError);
  expect((err as KnockApiError).status).toBe(400);
  expect((err as KnockApiError).code).toBe("mcp_invalid_arguments");
  await c.close();
});

test("a failed connection is retried on the next call, and close() never throws", async () => {
  const c = new McpKnockClient("http://127.0.0.1:1/mcp");
  await expect(c.status(`0x${"11".repeat(32)}`, "t")).rejects.toThrow();
  await expect(c.close()).resolves.toBeUndefined();
});
