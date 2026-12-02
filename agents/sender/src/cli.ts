import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { getAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { OnChainReader } from "./chain";
import { HttpKnockClient } from "./client";
import { runKnock } from "./run";
import { McpKnockClient } from "./mcpClient";
import type { KnockClient } from "./client";

function need(name: string, v: string | undefined): string {
  if (!v) {
    console.error(`missing ${name}`);
    process.exit(2);
  }
  return v;
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    server: { type: "string" },
    owner: { type: "string" },
    message: { type: "string" },
    transport: { type: "string", default: "http" },
    wait: { type: "boolean", default: false },
  },
});
if (values.transport !== "http" && values.transport !== "mcp") {
  console.error("--transport must be http or mcp");
  process.exit(2);
}

const env = process.env;
const reader = new OnChainReader({
  paymentRpcUrl: need("PAYMENT_RPC_URL", env.PAYMENT_RPC_URL),
  contract: getAddress(need("KNOCKBOND_ADDRESS", env.KNOCKBOND_ADDRESS)),
  termsRpcUrl: need("TERMS_RPC_URL", env.TERMS_RPC_URL),
  termsContract: getAddress(need("TERMS_KNOCKBOND_ADDRESS", env.TERMS_KNOCKBOND_ADDRESS)),
});
const server = need("--server", values.server);
const client: KnockClient & { close?: () => Promise<void> } = values.transport === "mcp"
  ? new McpKnockClient(new URL("/mcp", server).toString())
  : new HttpKnockClient(server);
const rl = createInterface({ input: process.stdin, output: process.stdout });

try {
  const result = await runKnock({
    client,
    chain: reader,
    account: privateKeyToAccount(need("SENDER_PRIVATE_KEY", env.SENDER_PRIVATE_KEY) as Hex),
    pinned: {
      contract: reader.contract, chainId: await reader.chainId(),
      token: getAddress(need("PAYMENT_TOKEN_ADDRESS", env.PAYMENT_TOKEN_ADDRESS)),
      ...(env.PERMIT2_SPENDER ? { permit2Spender: getAddress(env.PERMIT2_SPENDER) } : {}),
    },
    owner: getAddress(need("--owner", values.owner)),
    message: need("--message", values.message),
    prompt: async (q) => /^y(es)?$/i.test((await rl.question(`${q} [y/N] `)).trim()),
    waitForOutcome: values.wait === true,
    receiptUrl: (id, token) => new URL(`/k/${id}#t=${token}`, server).toString(),
    maxAuthPastQuoteS: env.MAX_AUTH_PAST_QUOTE_S ? Number(env.MAX_AUTH_PAST_QUOTE_S) : undefined,
    maxAuthLifetimeS: env.MAX_AUTH_LIFETIME_S ? Number(env.MAX_AUTH_LIFETIME_S) : undefined,
  });
  console.log(JSON.stringify(result.status, null, 2));
} catch (e) {
  console.error(`stopped: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  rl.close();
  await client.close?.();
}
