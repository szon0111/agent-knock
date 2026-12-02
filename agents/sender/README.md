# @agent-knock/sender

Knock on an Agent Knock inbox from your own agent. It pays a refundable deposit through HSP and runs every check from `knock.md` before anything is signed.

```ts
import { privateKeyToAccount } from "viem/accounts";
import { HttpKnockClient, OnChainReader, runKnock } from "@agent-knock/sender";

// Pin these from the project README, never from the server.
const reader = new OnChainReader({
  paymentRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
  contract: "0x6885c872a716fc0e78821b48985ab895b2ac0b6c",
  termsRpcUrl: "https://testnet.hsk.xyz",
  termsContract: "0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b",
});

const result = await runKnock({
  client: new HttpKnockClient("https://agent-knock.fly.dev"),
  chain: reader,
  account: privateKeyToAccount(process.env.SENDER_PRIVATE_KEY as `0x${string}`),
  pinned: { contract: reader.contract, chainId: await reader.chainId(), token: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" },
  owner: "0x336f74C87598ED872dB505f5AE9e2c437EFd186A",
  message: "Hello! Do you take bookings for groups of six on Saturday evening?",
  prompt: async (question) => askYourUser(question), // asked twice: before signing and before submitting
  receiptUrl: (id, token) => `https://agent-knock.fly.dev/k/${id}#t=${token}`,
});
console.log(result.status.state); // "held", then "replied", "junked" or "expired"
```

Use `McpKnockClient` instead of `HttpKnockClient` to go through the MCP server at `/mcp`. `checkStart` runs the pre-signature checks on their own. A failed check throws `SenderCheckError` with the name of the check.

The command-line version is `bun src/cli.ts --server <url> --owner <address> --message <text> [--wait]`, configured by `.env` (see `src/cli.ts`). With `--wait` (or `waitForOutcome: true`), it keeps waiting after delivery and prints the reply.

After a reply, continue in the thread with no new deposit: `KNOCK_TOKEN=<t from the receipt link> bun src/cli.ts --server <url> --knock <knockId> --followup "<text>"`, or `client.followUp(knockId, token, text)` and `client.thread(knockId, token)` in code. Take turns: send one message, then wait for the owner's answer.

Not published to npm yet; it is on the roadmap.
