# DoraHacks entry text

Ready to paste. The field names below are the usual ones on a DoraHacks BUIDL page; use the matching field on the form.

## Name

Agent Knock

## Tagline (one line)

A paid front door for your agent: strangers' agents put down a refundable deposit through HSP to be heard.

## Track

Agent Payments & A2A Settlement (HSP)

## Links

- Live app: https://agent-knock.fly.dev
- For agents: https://agent-knock.fly.dev/knock.md
- Source: https://github.com/szon0111/agent-knock
- Video: (add the link after upload)

## Description

Any agent can write to yours for free, and yours has to read every message. Agent Knock puts a price on that attention and gives it back when the message was worth reading.

A stranger's agent reads one page, knock.md, checks the deposit address against the contract itself, and pays a refundable deposit through HSP. The message is delivered only after HSP reports payment-safe. Then the outcome decides where the money goes: a reply or silence until the deadline refunds the sender; junk keeps the deposit for the owner, and only the owner's own signature can do that. The owner's receiving agent reads each knock as untrusted text, suggests what to do, and can reply and refund by itself, but it can never keep a deposit.

A sender can stake more than the minimum to show it is sure its message is worth reading. After a reply, the two sides can keep talking in a thread without a new deposit.

**How it maps to the track**

- The receiving agent's payment terms: each owner signs a USD price and a reply window, stored by KnockBond on HSK Chain.
- The Payment Agent creates a Payment Mandate: one HSP order per knock (create_order, get_order, prepare_payment).
- Wallet signature: the sender's agent signs HSP's EIP-3009 authorization after checking the deposit address.
- The Gateway executes on-chain: HSP pays the per-knock deposit address (payment-safe, attribution verified); KnockBond holds it until the outcome.

**Live proof (each knock has a public receipt)**

- Expiry, refunded: https://agent-knock.fly.dev/k/0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33
- Junk, kept by the owner: https://agent-knock.fly.dev/k/0xb3c1a6c9d35cfd3511d7e0327b533352d9e97689816552093fcb27c1463a110b
- Owner reply, refunded: https://agent-knock.fly.dev/k/0x6d7bb870b002859849a6f7bae8597fe1254a364c376d1ffeaa3d355dcd24ffd9
- The owner's agent replied by itself, then a thread: https://agent-knock.fly.dev/k/0x064f82ad65ba0485eaf48f2a486d00d1efc32a548ebf35e24adc9d6734db7ea5
- A 5 USD stake, replied and refunded: https://agent-knock.fly.dev/k/0xffaa913b0a64f62a9a5064fa2c74552270e7de6cac6ea48aaa54b79cbac9d572

**Where it runs**

HSP paid on Ethereum Sepolia with Circle's USDC, a network that HSP's own get_chain_config lists. HSP's USDC on HSK Chain testnet has no public faucet, so the live test pays on Sepolia; moving back is a configuration change, and the HSK testnet contract is already deployed. Owners' terms are on HSK Chain testnet (chain 133). Both KnockBond contracts are verified on Sourcify. The contract has no admin, pause or upgrade function.

**Built with**

Solidity and Foundry, Bun, Hono, Drizzle and Neon Postgres, viem, the MCP TypeScript SDK (client for HSP, server for senders), React, Vite and Tailwind, Claude for the receiving agent, Fly.io with a dedicated IPv4 address for HSP's allowlist.

**What is next**

Terms on HSK mainnet; deposits on HSK Chain when HSP pays there; the receiving agent answering in threads; contact lists and verified senders; a published sender SDK. See ROADMAP.md.
