# Step 5 runbook: switch to live HSP

Run it from the repo root on the Mac that holds `.env`, with flyctl logged in as the owner of `agent-knock`.
It starts when HSP has unblocked the Fly egress IP `209.71.120.156`.

**Decision point (spec D9):** If step 1 still fails at **Wed 2 Dec 2026, 18:00 KST**, stop here.
The end-to-end run then uses the stand-in on testnet 133, and the README and video say so plainly.

1. **Check access and save the snapshot.**
   ```bash
   mkdir -p docs/hsp
   SNAP=docs/hsp/snapshot-$(date +%Y%m%d-%H%M%S).txt
   fly ssh console -a agent-knock -C "bun server/scripts/hsp-probe.ts" > "$SNAP"
   echo "exit $?"
   ```
   - **Expected when access works:** `exit 0`. The file holds `-----BEGIN HSP SNAPSHOT-----` and `"ok": true`.
   - **Expected while HSP still blocks the IP:** `exit 1`, and the error contains `Sorry, you have been blocked`. Stop, and tell the user, who follows up on HSP's allowlist spreadsheet.
   - **Found on 2026-12-01:** the app also has an IPv6 egress (`2a09:8280:e625:1:0:22f:6667:0`, see `fly ips list -a agent-knock`), and HSP's host has AAAA records. A plain `fetch` therefore left over IPv6 and was blocked even after HSP allowlisted the IPv4 address. The HSP client and the probe now connect over IPv4 only (`server/src/hsp/ipv4fetch.ts`). If the block page names an IPv6 address, that code path is not in use.
2. **Compare it with `fields.ts`.**
   ```bash
   HSP_CHAIN_ID=133 HSP_TOKEN_SYMBOL=USDC bun server/scripts/hsp-compare.ts "$SNAP"
   ```
   - `get_chain_config` lists several networks and tokens. `HSP_CHAIN_ID` and `HSP_TOKEN_SYMBOL` choose one, the same as the settings in `fly.toml`.
   - **Result on 2026-12-01** (`docs/hsp/snapshot-20261201-150441.txt`): 5 testnets, 11 tokens. On chain 133: USDC `0x8FE3cB719Ee4410E236Cd6b72ab1fCDC06eF53c6` (6 decimals, `eip3009`) and USDT `0x372325443233fEbaC1F6998aC750276468c83CC6` (`permit2`). Agent Knock pays with chain 133 USDC, so KnockBond stays where it is, and step 4 does not apply. After the fixes in commit `7031cd1`: `0 mismatches`.
   - Use the same shell as step 1, so `$SNAP` names the snapshot you just took. In a new shell, pass `docs/hsp/snapshot-*.txt`: the script compares the last file, which is the newest.
   - **Expected:** a line `N mismatches, M notes`.
   - The `note get_chain_config` line names the chain, the token, the decimals and the protocol. Write all four down.
3. **Fix each MISMATCH, only in `server/src/hsp/fields.ts`.** Also update `EXPECTED` and the stand-in (`server/src/hsp/standin.ts`), which mirrors the same field names.
   - Then run: `cd server && bun test test/compare.test.ts test/probe.test.ts test/standin.test.ts test/flow.test.ts`.
   - **Expected:** every test passes.
   - Run the comparison from step 2 again. **Expected:** `0 mismatches`.
4. **If the protocol is `permit2`:** the sender already supports `PermitWitnessTransferFrom` with `witness.to`. If the live quote uses other type or field names, change `paymentTarget` in `shared/src/typedData.ts` and the stand-in's Permit2 quote together. Then run `cd shared && bun test && cd ../agents/sender && bun test`.
   - **Pin the Permit2 spender (amendment D1).** Permit2 does not enforce `witness.to`: the spender is the caller, and the caller chooses where the tokens go. The sender therefore refuses every Permit2 quote until a spender is pinned (`permit2_spender_unpinned`).
     1. Read the spender from the first live quote: the `spender` field of `eip712.message` in the last `prepare_payment` response (the SQL in step 9 shows it).
     2. Open that address on the payment chain's explorer. Confirm that it is a verified contract, and that its code can pay only to `witness.to`. If you cannot confirm both, stop and tell the user.
     3. Publish it in the README as `PERMIT2_SPENDER`, next to the KnockBond address and the payment token.
5. **Commit and deploy.**
   ```bash
   git add -A server shared docs/hsp && git commit -m "fix(hsp): field names from the live schema"
   curl -s https://agent-knock.fly.dev/api/ip
   fly deploy --ha=false -a agent-knock
   curl -s https://agent-knock.fly.dev/api/ip
   curl -s https://agent-knock.fly.dev/api/config
   ```
   - **Expected:** `{"ip":"209.71.120.156"}` both times.
   - If HSP pays on chain 133: `/api/config` shows `"ready":true`, `"paymentChainId":133` and `"hspMode":"live"`.
6. **If `get_chain_config` names a chain other than 133** (`/api/config` then shows `payment_chain_mismatch`):
   1. The user funds the deployer `0x75F00Ec426D0a5167Ab2C7409713C4864E89fD4e` and the relayer `0xa4d8f2fFe7380d8ff0d6366dCB95151D8177dC5b` with native gas on that chain, and supplies an RPC URL for it.
   2. Deploy KnockBond there:
      ```bash
      ( cd contracts && DEPLOYER_PRIVATE_KEY=$(grep '^DEPLOYER_PRIVATE_KEY=' ../.env | cut -d= -f2-) && export DEPLOYER_PRIVATE_KEY && \
        forge script script/Deploy.s.sol --rpc-url <that RPC URL> --broadcast )
      ```
      **Expected:** `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL` and a `KnockBond` address.
   3. Add the chain to `shared/deployments.json` with its address, deploy transaction, deploy block and commit. Take them from `contracts/broadcast/Deploy.s.sol/<chainId>/run-latest.json`.
   4. In `fly.toml`, set `PAYMENT_RPC_URL`, `PAYMENT_CONTRACT`, `PUBLIC_PAYMENT_RPC_URL` and `PAYMENT_FROM_BLOCK` to the new values. Then deploy as in step 5.
      **Expected:** `/api/config` shows `"ready":true` with the new `paymentChainId`.
   - **Result on 2026-12-02:** USDC on chain 133 has no public faucet (Circle FiatToken; only HashKey's minters can mint), so payments moved to Sepolia 11155111, which `get_chain_config` lists with Circle's USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` (`eip3009`). KnockBond on Sepolia: `0x6885c872a716fc0e78821b48985ab895b2ac0b6c`, block 12256655 (commit `4fe9687`). Terms stay on chain 133. Switching back needs only the old `fly.toml` values.
7. **The demo owner's terms.** In `https://agent-knock.fly.dev/inbox`, the owner signs in, sets the deposit to `1.00` USD and the window to `300` seconds, and turns the delegate on.
   **Expected:** `GET /i/<owner>/terms` shows `amountUsd` `100` and `active` `true`.
8. **The first live knock, for 1 USD**, from a sender wallet that holds HSP's test token. If the protocol is `permit2`, the wallet must have approved Permit2 for that token first.
   ```bash
   cd agents/sender
   # .env: SENDER_PRIVATE_KEY, PAYMENT_RPC_URL, KNOCKBOND_ADDRESS, TERMS_RPC_URL, TERMS_KNOCKBOND_ADDRESS, PAYMENT_TOKEN_ADDRESS (from step 2),
   #       and PERMIT2_SPENDER (from step 4) if the protocol is permit2
   bun src/cli.ts --server https://agent-knock.fly.dev --owner <demo owner> --message "First live knock" --transport http
   ```
   - **Expected:** both prompts appear (sign, then submit). The final status shows `"state":"held"`, or `"replied"` if the agent answered.
   - If it stops with `authorization_too_long`, go to step 9.
9. **Set the authorization bounds from the first live quote.** Read the last `prepare_payment` response from `hsp_events` in the Neon database that `DATABASE_URL` in `.env` names, and compare `validBefore` (or the Permit2 `deadline`) with `quote_expires_at`:
   ```sql
   select response->'eip712'->'message' as msg, response->>'quote_expires_at' as quote_end
   from hsp_events where tool = 'prepare_payment' order by id desc limit 1;
   ```
   - If HSP's authorization ends more than 60 s after the quote, raise the defaults **together**: `DEFAULT_MAX_AUTH_PAST_QUOTE_S` and `DEFAULT_MAX_AUTH_LIFETIME_S` in `agents/sender/src/checks.ts`, and `AUTH_PAST_QUOTE_S` and `AUTH_LIFETIME_S` in `server/src/knockmd.ts`. A test keeps them equal.
   - If the lifetime is longer than the sender's 15-minute wait, `knock.md` must say that a knock gets only one signature (spec 5.1). Never loosen the wait rule.
   - Then repeat step 8.
   - **Result on 2026-12-02:** HSP sets `validBefore` to `prepare_payment` + 3600 s and `quote_expires_at` to + 300 s. The bounds are now 3360 s and 3660 s (commit `434287d`), so a knock gets one signature only.
10. **Check attribution.**
    ```bash
    curl -s -H "Authorization: Bearer <knock token>" https://agent-knock.fly.dev/knocks/<knockId>
    ```
    **Expected:** `"attributionVerified": true`. If it is `false`, `HSP_MERCHANT_NAME` (`onchaintom`) differs from HSP's registration; tell the user.
    - **Result on 2026-12-02, 21:44 KST:** knock `0x4ccd701fc638b5ce4702750cc72cea1cf967be407404b0e3c78778775e67dc33`, 1.000201 USDC on Sepolia, `payment-safe`, `attributionVerified: true`, payment tx `0x545c7a5e24d7a7f326503d5cd2e31379f0de81dc9d49d9018619e58ef3904e90`. The sample sender needs a real terminal for its two prompts; piped input closes them.

## Contract verification

Explorers: HSK testnet 133 is Blockscout at `https://testnet-explorer.hskchain.net` (API `https://testnet-explorer.hskchain.net/api/`). HSK mainnet 177 is Blockscout at `https://hsk.blockscout.com`. Sourcify supports both chains (`https://sourcify.dev/server/chains` lists 133 and 177). No API key or account is needed for Sourcify.

**What worked (2026-11-30, chain 133, KnockBond `0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b`):** Sourcify, `exact_match`. Run it from `contracts/`, with the source of the commit in `shared/deployments.json` (`git diff <commit> HEAD -- contracts/src contracts/foundry.toml contracts/lib` must be empty):
```bash
( cd contracts && forge verify-contract --chain-id 133 --rpc-url https://testnet.hsk.xyz --verifier sourcify --watch \
    0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b src/KnockBond.sol:KnockBond )
```
**Expected:** `Contract successfully verified` and `Status: exact_match`. The source is then public at `https://repo.sourcify.dev/133/<address>`. For mainnet 177, use `--chain-id 177 --rpc-url https://mainnet.hsk.xyz` and the mainnet address.

**What did not work:** Blockscout's own API on chain 133.
```bash
( cd contracts && forge verify-contract --chain-id 133 --rpc-url https://testnet.hsk.xyz --verifier blockscout \
    --verifier-url https://testnet-explorer.hskchain.net/api/ --watch 0xb206c96dfbf8ca2eff1b9ac330c4d076b55f190b src/KnockBond.sol:KnockBond )
```
It fails with `413 Request Entity Too Large`: the explorer's gateway refuses request bodies above a limit between 64 KB and 100 KB (measured), and the standard JSON input is about 140 KB (the flattened source is about 138 KB). The explorer offers no Sourcify import (`/api/v2/smart-contracts/verification/config`), so the Blockscout page still shows the contract as unverified. Ways forward: ask HashKey to raise the limit on `testnet-explorer.hskchain.net`, or try `hsk.blockscout.com` for mainnet 177, which runs on a different host.

## Fallback (spec D9): the stand-in on testnet 133

Use this section only if step 1 still fails at **Wed 2 Dec 2026, 18:00 KST**. The stand-in mints a mock token to the deposit address instead of paying through HSP, so this changes what the demo proves.

The section was rehearsed locally on 2026-11-30 (see "Local rehearsal" below): the production image in stand-in mode reached `"ready":true` and showed the banner.

Prerequisites:
- Run from the repo root on the Mac that holds `.env`. Foundry is on `PATH`.
- flyctl is logged in as the owner of `agent-knock`.
- The relayer `0xa4d8f2fFe7380d8ff0d6366dCB95151D8177dC5b` holds testnet HSK on 133. It pays for `open`, `expire` and the relays, as in live mode.
- Do not `source` `.env`: `DATABASE_URL` holds an unquoted `&`. Read one value at a time with `grep`/`cut`, inside a subshell, so no key stays in your shell and the shell does not stay in `contracts/`.

1. **Deploy the mock token on testnet 133.** The deployer pays the gas.
   ```bash
   ( cd contracts && DEPLOYER_PRIVATE_KEY=$(grep '^DEPLOYER_PRIVATE_KEY=' ../.env | cut -d= -f2-) && \
     forge create test/mocks/Tokens.sol:MockERC20 --rpc-url https://testnet.hsk.xyz --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast --constructor-args "Agent Knock Test USD" "akUSD" 6 )
   ```
   **Expected:** `Deployed to: 0x…`. Write that address down as the mock token. Anyone can call its `mint`; it is a test token.
2. **Confirm that no `HSP_URL` secret is set.** The server uses the built-in stand-in only when `HSP_URL` is empty; an `HSP_URL` secret would send stand-in mode to that URL instead.
   ```bash
   fly secrets list -a agent-knock
   ```
   **Expected:** no `HSP_URL` row. If there is one, run `fly secrets unset HSP_URL --stage -a agent-knock`.
3. **Set stand-in mode and stage a minter key.**
   1. In `fly.toml` under `[env]`, set `HSP_MODE = "standin"` and add `STANDIN_TOKEN = "<the mock token>"`. Keep `PAYMENT_RPC_URL`, `PAYMENT_CONTRACT`, `TERMS_*` and `DATABASE_URL` as they are.
   2. Make a new throwaway key (`cast wallet new`), and fund its address with about 0.05 testnet HSK for the mint transactions. Never reuse the deployer or relayer key.
   3. Stage it through stdin, so it is never printed or stored in a file:
      ```bash
      ( printf 'STANDIN_MINTER_KEY: '; read -rs K; echo
        printf 'STANDIN_MINTER_KEY=%s\n' "$K" | fly secrets import --stage -a agent-knock )
      fly secrets list -a agent-knock
      ```
      **Expected:** the list shows `STANDIN_MINTER_KEY` as `Staged`. No key value appears.
4. **Deploy.**
   ```bash
   curl -s https://agent-knock.fly.dev/api/ip
   fly deploy --ha=false -a agent-knock
   curl -s https://agent-knock.fly.dev/api/ip
   ```
   **Expected:** `{"ip":"209.71.120.156"}` both times, and the deploy ends with `is now in a good state`.
5. **Confirm the mode.**
   ```bash
   curl -s https://agent-knock.fly.dev/api/config
   ```
   **Expected:** `"hspMode":"standin"`, `"ready":true`, `"paymentChainId":133` and `"token"` equal to the mock token. Open `https://agent-knock.fly.dev` and confirm the banner "Test mode: payments go to a stand-in for HSP, not to HSP. No real payment is made." The banner is drawn by the browser, so `curl` of the home page does not show it.
6. **Point the sender at the mock token.** In `agents/sender/.env`, set `PAYMENT_TOKEN_ADDRESS` to the mock token. Keep `PAYMENT_RPC_URL=https://testnet.hsk.xyz`, `KNOCKBOND_ADDRESS` and `TERMS_KNOCKBOND_ADDRESS` as the KnockBond in `shared/deployments.json`, and `TERMS_RPC_URL=https://testnet.hsk.xyz`. Without this the sender stops with `pinned_token`. The stand-in mints the deposit, so the sender wallet needs no tokens.
7. **Say so plainly.** The README and the video say that HSP was a stand-in. They show no HSP transaction hashes and no attribution results.

**Return to live mode** (when HSP unblocks the IP):
1. In `fly.toml`, set `HSP_MODE = "live"` and delete the `STANDIN_TOKEN` line.
2. Run `fly secrets unset STANDIN_MINTER_KEY --stage -a agent-knock`.
3. Deploy and check as in step 5 of the live runbook. **Expected:** `"hspMode":"live"`.
4. Set `PAYMENT_TOKEN_ADDRESS` in `agents/sender/.env` back to HSP's token from `get_chain_config`.

**Demo timing.** On testnet 133, blocks come on their own, so the sweeper expires a knock soon after its reply window ends. On a local anvil, block time advances only when a transaction is mined, so after a reply window ends, mine a block (`cast rpc evm_mine --rpc-url <anvil URL>`) before you expect the expiry.

### Local rehearsal (no Fly, no Neon, no testnet)

Done on 2026-11-30, 23:28 to 23:40 KST. Every value below is a public anvil test key or a throwaway local password; nothing reaches Fly, Neon or testnet 133.

```bash
export PATH="$PATH:$HOME/.foundry/bin"
anvil --host 0.0.0.0 --port 8546 &                      # chain 31337
A0=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80   # anvil key 0: deployer
( cd contracts && \
  forge create test/mocks/Tokens.sol:MockERC20 --rpc-url http://127.0.0.1:8546 --private-key $A0 --broadcast --constructor-args "Agent Knock Test USD" "akUSD" 6 && \
  forge create src/KnockBond.sol:KnockBond --rpc-url http://127.0.0.1:8546 --private-key $A0 --broadcast )
docker network create akrehearsal
docker run -d --name ak-pg --network akrehearsal -e POSTGRES_PASSWORD=rehearsal -e POSTGRES_DB=agentknock postgres:17
docker build -t agent-knock:rehearsal .
docker run -d --name ak-server --network akrehearsal -p 3300:3000 \
  -e HSP_MODE=standin -e HSP_MERCHANT_NAME=rehearsal-team \
  -e DATABASE_URL=postgres://postgres:rehearsal@ak-pg:5432/agentknock \
  -e RELAYER_PRIVATE_KEY=<anvil key 1> -e STANDIN_MINTER_KEY=<anvil key 2> -e STANDIN_TOKEN=<mock token> \
  -e TERMS_CHAIN_ID=31337 -e TERMS_RPC_URL=http://host.docker.internal:8546 -e TERMS_CONTRACT=<KnockBond> \
  -e PAYMENT_RPC_URL=http://host.docker.internal:8546 -e PAYMENT_CONTRACT=<KnockBond> \
  -e PUBLIC_ORIGIN=http://localhost:3300 agent-knock:rehearsal
curl -s localhost:3300/api/config
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --virtual-time-budget=8000 --dump-dom http://localhost:3300/ | grep -o "Test mode: payments go to a stand-in for HSP"
docker rm -f ak-server ak-pg && docker network rm akrehearsal && kill %1
```

Measured times (warm Foundry and Docker caches): anvil start 2 s; both `forge create` under 1 s; Postgres ready 3 s; image build 2 s (cached layers; a cold build was not timed); container start to `"ready":true` 2 s; banner check 1 s. Result: `"hspMode":"standin"`, `"ready":true`, `"paymentChainId":31337`, `"protocol":"eip3009"`, and the banner text in the rendered page.
