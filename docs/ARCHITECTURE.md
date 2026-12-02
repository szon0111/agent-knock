# Architecture

Agent Knock has four parts: a contract on two networks, one server, a web app for inbox owners, and a sample sender agent. HSP (HashKey Settlement Platform) moves the money in; the contract decides where it goes out.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| `KnockBond` and `Vault` (`contracts/`) | HSK Chain testnet 133 (terms) and the payment network (deposits) | Stores owners' terms, computes a CREATE2 deposit address per knock, holds each deposit, and pays it out by the rules: reply or expiry refunds the sender, junk pays the owner |
| Server (`server/`, Bun, Hono, Drizzle, viem) | Fly.io, one machine, dedicated IPv4 egress `209.71.120.156` | The HSP client (MCP), the sender API (HTTP and MCP), owner sign-in, relays of owners' signatures, the poller and the sweeper, the receiving agent, and the public knock receipt |
| Web app (`web/`, React, Vite, TanStack, wagmi) | Served by the server | Landing page, the owner's inbox, the knock receipt |
| Sample sender (`agents/sender/`) | The sender's machine | Starts a knock, checks everything against the contract, asks its user twice, signs, submits, prints the receipt link |
| Database | Neon Postgres | Knocks, HSP call log (`hsp_events`), sessions, relay log |

## Two networks

Terms and deposits live on different networks on purpose.

- **Terms network (HSK Chain).** Owners publish a USD amount and a reply window with `setTermsBySig`. Terms name no token, so they stay valid whatever token HSP pays in.
- **Payment network (whatever HSP's `get_chain_config` returns).** Deposits, the delegate key, outcomes and track records. The server never hard-codes it: `HSP_CHAIN_ID` and `HSP_TOKEN_SYMBOL` choose one entry from HSP's list. On 3 December 2026 this is Ethereum Sepolia with Circle's USDC, because USDC on chain 133 has no faucet. Moving back to chain 133 is configuration only; the chain 133 KnockBond is deployed.

## One knock, step by step

```
Sender's agent        Server                    HSP                 KnockBond (payment network)
     | start knock -->  |                          |                         |
     |                  | read terms (HSK Chain)   |                         |
     |                  | create_order, get_order, |                         |
     |                  | prepare_payment -------->|                         |
     | <-- quote, deposit address, EIP-712 data    |                         |
     | recompute knockId and deposit address on its own RPC; check amount, recipient, token, chain, validBefore
     | ask user, sign   |                          |                         |
     | finalize ------> | finalize_payment ------->|                         |
     | ask user         |                          |                         |
     | submit --------> | submit_payment --------->| pays deposit address -->|
     |                  | query_payment every 15 s |                         |
     |                  | payment-safe, attribution verified                 |
     |                  | open(knock) ------------------------------------- >| Opened, replyBy set
     |                  | deliver to the owner and the receiving agent       |
     |                  | reply / junk (owner's signature) or expire ------->| Replied / Junked / Expired
```

The message is shown to anyone only after `payment-safe` and a successful `open`. Every step is visible on the public receipt at `/k/<knockId>`.

## Trust boundaries

- **The server holds no owner key.** Owners sign typed data; the server relays it and pays the gas.
- **The delegate key** (one per inbox, derived with HKDF from a server secret) can refund, never forfeit. The contract enforces this.
- **Senders trust nothing the server says** about addresses: they pin the contract, chain and token from this repository's README and read the contract through their own RPC.
- **Knock messages are untrusted data.** The receiving agent sees one message as quoted text, has no tools, and must return a fixed JSON shape; anything else falls back to "ask owner".

Details and the tests behind each claim: [THREAT-MODEL.md](THREAT-MODEL.md). Running it: [OPERATIONS.md](OPERATIONS.md). Full design: [SPEC.md](SPEC.md).
