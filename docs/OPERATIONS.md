# Operations

How Agent Knock runs in production, and what to do when something breaks. The live service is https://agent-knock.fly.dev (Fly.io app `agent-knock`, region `nrt`).

## What runs

| Component | Value |
| --- | --- |
| Server | One Fly machine, `shared-cpu-1x`, 512 MB. Measured resident memory: about 155 MiB |
| Outbound IP | Dedicated IPv4 `209.71.120.156`, allowlisted by HSP. HSP is called over IPv4 only (`server/src/hsp/ipv4fetch.ts`), because Fly's IPv6 egress is not allowlisted |
| Database | Neon Postgres (`DATABASE_URL`, a Fly secret) |
| HSP | `https://mcp-qa.hashkeymerchant.com/`, merchant name `HSP_MERCHANT_NAME` |
| Payment network | `HSP_CHAIN_ID` and `HSP_TOKEN_SYMBOL` in `fly.toml`, checked against HSP's `get_chain_config` at start |
| Secrets | `fly secrets`: `DATABASE_URL`, `RELAYER_PRIVATE_KEY`, `SESSION_SECRET`, `DELEGATE_MASTER_SECRET`, `ANTHROPIC_API_KEY`. Never in the repository |

Background jobs: the poller queries HSP every 15 seconds for submitted knocks and opens the deposit on `payment-safe`; the sweeper expires knocks after their deadline and reconciles the database with on-chain events.

## Health checks

```bash
curl -s https://agent-knock.fly.dev/api/ip       # {"ip":"209.71.120.156"}
curl -s https://agent-knock.fly.dev/api/config   # "ready":true, the payment chain and token
curl -s https://agent-knock.fly.dev/api/health   # database, RPCs, relayer balance, last HSP success, commit
fly logs -a agent-knock --no-tail | grep -ci 'out of memory'   # 0
```

## Deploy

Every deploy passes these gates, in order:

1. All suites pass: `bun run test` and `(cd contracts && forge test)`.
2. A local memory check of the Docker image: resident memory well under 512 MB, no "out of memory" lines.
3. `/api/ip` returns `209.71.120.156` before the deploy.
4. `fly deploy --ha=false -a agent-knock --build-arg GIT_COMMIT=$(git rev-parse --short HEAD)`. Keep `--ha=false`: relay caps assume one machine. `/api/health` then shows the commit.
5. After the deploy: `/api/ip` returns the same address, `/api/config` shows `"ready":true`, and the logs show no "out of memory".

**Rollback:** `fly releases -a agent-knock`, then `fly deploy --image <previous image> --ha=false -a agent-knock`.

## Incidents

| Symptom | Likely cause | Action |
| --- | --- | --- |
| `/api/config` shows `"ready":false` | HSP unreachable, or `get_chain_config` no longer lists the configured chain or token | Check `/api/config`'s reason. The server retries on its own; knocks in progress keep their state. If HSP changed the network, follow `docs/runbooks/step-5-live-hsp.md`, step 6 |
| HSP answers 403 "you have been blocked" | The request left over IPv6, or the egress IP changed | Check `/api/ip`. Calls must go through `ipv4Fetch` |
| Knocks stay `submitted` for more than 10 minutes | HSP has not reached `payment-safe` | Normal settlement took about 3.5 minutes on Sepolia (2 December 2026). The poller keeps querying the same payment; never create a second order |
| Relays refused with "low relayer balance" | Relayer gas below `RELAYER_MIN_BALANCE_WEI` (0.02 ETH by default) | Fund the relayer address on the affected network |
| A knock is `held` past its deadline | The sweeper has not run, or `expire` failed | The sweeper retries. Anyone may call `expire(knockId)` on KnockBond; it can only refund the sender |
| Sign-in fails with "Chain Id not supported" | The wallet does not know the terms or payment chain | The web app asks the wallet to add the chain; otherwise add it by hand (see the README's network pins) |

## Settlement times (measured)

| Date | Network | Submit to `payment-safe` | Source |
| --- | --- | --- | --- |
| 2 Dec 2026 | Sepolia, USDC | 3 min 37 s, 3 min 30 s | Receipts of knocks `0x4ccd701f…`, `0xb3c1a6c9…` |

HSP's authorization (`validBefore`) lasts 3600 s after `prepare_payment`; the quote lasts 300 s. A knock therefore gets one signature (see the runbook, step 9).
