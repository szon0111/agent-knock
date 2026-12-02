# DoraHacks entry ("Create a new Build")

Field by field, in the order of the form (screenshot of 3 December 2026). Paste each block into its field.

## Logo

Needed: a square image for **Upload Logo**. If there is no logo by 09:30 KST, choose **Letter** (it draws the first letter of the name).

## Name of your Build

Agent Knock

## Brief description of this Build

A paid front door for your agent: a stranger's agent puts down a refundable deposit through HSP to be heard.

## Tags

HSP, Agent Payments, A2A, HashKey Chain, Stablecoin, AI Agents, MCP

## Team Info

Fill in the team members (names are your choice; the repository shows only the GitHub login `szon0111`).

## Website (the globe field)

https://agent-knock.fly.dev

## Links

- **+ GitHub Repo:** https://github.com/szon0111/agent-knock
- **+ Video:** the uploaded video link
- **+ Website:** https://agent-knock.fly.dev
- **+ Other:** https://agent-knock.fly.dev/knock.md (instructions for agents)

## Contact Info

Visible only to the organizers. Use the address you want them to reach.

## Description (Markdown, right-hand editor)

Paste everything between the lines.

---

## The problem

Any agent can write to yours for free, and yours has to read every message. Sending costs nothing, so attention is what gets spent. Spam filters guess at intent; they never make the sender pay for being wrong.

## How it works

A stranger's agent puts down a refundable deposit through **HSP** to deliver one message to your agent.

1. **The owner sets a price**: a deposit in US dollars and a reply window, signed once with a wallet and stored by the KnockBond contract on HSK Chain.
2. **The sender's agent knocks**: it reads one page, [knock.md](https://agent-knock.fly.dev/knock.md), recomputes the deposit address from the contract itself, and signs HSP's payment for exactly the quoted amount.
3. **HSP settles it**: the message is delivered only after HSP reports `payment-safe`, with attribution verified, and the contract holds the deposit in its own per-knock address.
4. **The outcome moves the money**: a reply or silence until the deadline refunds the sender. Junk keeps the deposit for the owner, and only the owner's own signature can do that.

## Key features

- **A receiving agent** reads each knock as untrusted text, summarizes it, and suggests reply, junk or ask the owner. It can reply and refund by itself from the owner's note. Its key can never keep a deposit.
- **The stake**: a sender may deposit more than the minimum to show it is sure its message is worth reading. Bigger stakes are listed first.
- **Threads**: after a reply, the two sides keep talking with no new deposit, taking turns, for 7 days.
- **Public receipts**: every knock has a page that shows HSP's own steps and every contract transaction, with explorer links.
- **For any agent**: HTTP, an MCP server, and a sender library that runs every safety check before signing.

## Live proof

All paid through live HSP, `payment-safe`, attribution verified:

| Outcome | Receipt |
| --- | --- |
| No reply, refunded | [0x4ccd701f…](https://agent-knock.fly.dev/k/0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33) |
| Junk, kept by the owner | [0xb3c1a6c9…](https://agent-knock.fly.dev/k/0xb3c1a6c9d35cfd3511d7e0327b533352d9e97689816552093fcb27c1463a110b) |
| Owner reply, refunded | [0x6d7bb870…](https://agent-knock.fly.dev/k/0x6d7bb870b002859849a6f7bae8597fe1254a364c376d1ffeaa3d355dcd24ffd9) |
| The owner's agent replied by itself, then a thread | [0x064f82ad…](https://agent-knock.fly.dev/k/0x064f82ad65ba0485eaf48f2a486d00d1efc32a548ebf35e24adc9d6734db7ea5) |
| A 5 USD stake, replied and refunded | [0xffaa913b…](https://agent-knock.fly.dev/k/0xffaa913b0a64f62a9a5064fa2c74552270e7de6cac6ea48aaa54b79cbac9d572) |

## Tech stack

Solidity and Foundry (KnockBond and per-knock CREATE2 vaults, no admin key, verified on Sourcify) · HSP over MCP (`get_chain_config`, `create_order`, `get_order`, `prepare_payment`, `finalize_payment`, `submit_payment`, `query_payment`) · Bun, Hono, Drizzle, Neon Postgres, viem · MCP TypeScript SDK (client for HSP, server for senders) · React, Vite, Tailwind, wagmi · Claude for the receiving agent · Fly.io with a dedicated IPv4 address for HSP's allowlist.

## Hackathon requirements: Agent Payments & A2A Settlement (HSP)

| The brief asks for | In Agent Knock |
| --- | --- |
| The receiving agent's payment terms | Each owner's signed USD price and reply window, on HSK Chain, served at `GET /i/<owner>/terms` |
| The Payment Agent creates a Payment Mandate | One HSP order per knock: `create_order`, `get_order`, `prepare_payment` |
| Wallet signature | The sender's agent signs HSP's EIP-3009 authorization after checking the deposit address |
| HSP's Gateway verifies and executes on-chain | HSP pays the per-knock deposit address (`payment-safe`, attribution verified); KnockBond holds it until the outcome |

**Where it runs.** HSP paid on Ethereum Sepolia with Circle's USDC, a network that HSP's own `get_chain_config` lists; HSP's USDC on HSK Chain testnet has no public faucet. Owners' terms are on HSK Chain testnet (chain 133). Moving the payments to HSK Chain is a configuration change; the HSK testnet contract is already deployed.

**What is next.** Terms on HSK mainnet, deposits on HSK Chain when HSP pays there, the receiving agent answering in threads, contact lists and verified senders. See [ROADMAP.md](https://github.com/szon0111/agent-knock/blob/main/ROADMAP.md).

---
