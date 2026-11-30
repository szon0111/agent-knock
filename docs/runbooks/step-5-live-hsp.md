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
2. **Compare it with `fields.ts`.**
   ```bash
   bun server/scripts/hsp-compare.ts "$SNAP"
   ```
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
      cd contracts && set -a && source ../.env && set +a
      forge script script/Deploy.s.sol --rpc-url <that RPC URL> --broadcast
      ```
      **Expected:** `ONCHAIN EXECUTION COMPLETE & SUCCESSFUL` and a `KnockBond` address.
   3. Add the chain to `shared/deployments.json` with its address, deploy transaction, deploy block and commit. Take them from `contracts/broadcast/Deploy.s.sol/<chainId>/run-latest.json`.
   4. In `fly.toml`, set `PAYMENT_RPC_URL`, `PAYMENT_CONTRACT`, `PUBLIC_PAYMENT_RPC_URL` and `PAYMENT_FROM_BLOCK` to the new values. Then deploy as in step 5.
      **Expected:** `/api/config` shows `"ready":true` with the new `paymentChainId`.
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
9. **Set the authorization bounds from the first live quote.** Read the last `prepare_payment` response from `hsp_events` in Neon (project `billowing-band-86568462`), and compare `validBefore` (or the Permit2 `deadline`) with `quote_expires_at`:
   ```sql
   select response->'eip712'->'message' as msg, response->>'quote_expires_at' as quote_end
   from hsp_events where tool = 'prepare_payment' order by id desc limit 1;
   ```
   - If HSP's authorization ends more than 60 s after the quote, raise the defaults **together**: `DEFAULT_MAX_AUTH_PAST_QUOTE_S` and `DEFAULT_MAX_AUTH_LIFETIME_S` in `agents/sender/src/checks.ts`, and `AUTH_PAST_QUOTE_S` and `AUTH_LIFETIME_S` in `server/src/knockmd.ts`. A test keeps them equal.
   - If the lifetime is longer than the sender's 15-minute wait, `knock.md` must say that a knock gets only one signature (spec 5.1). Never loosen the wait rule.
   - Then repeat step 8.
10. **Check attribution.**
    ```bash
    curl -s -H "Authorization: Bearer <knock token>" https://agent-knock.fly.dev/knocks/<knockId>
    ```
    **Expected:** `"attributionVerified": true`. If it is `false`, `HSP_MERCHANT_NAME` (`onchaintom`) differs from HSP's registration; tell the user.

## Fallback (spec D9): the stand-in on testnet 133

Use this section only if step 1 still fails at **Wed 2 Dec 2026, 18:00 KST**. Rehearse it once before Wednesday, on a scratch branch, so the commands are known to work. The stand-in mints a mock token instead of paying through HSP, so this changes what the demo proves.

Prerequisites: run from the repo root on the Mac that holds `.env`; flyctl is logged in as the owner of `agent-knock`; Foundry is on `PATH`.

1. **Deploy the mock token on testnet 133.** The deployer pays the gas.
   ```bash
   cd contracts && set -a && source ../.env && set +a
   forge create test/mocks/Tokens.sol:MockERC20 --rpc-url https://testnet.hsk.xyz --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast --constructor-args "Agent Knock Test USD" "akUSD" 6
   cd ..
   ```
   **Expected:** `Deployed to: 0x…`. Write that address down as the mock token.
2. **Set stand-in mode and stage a minter key.**
   1. In `fly.toml` under `[env]`, set `HSP_MODE = "standin"` and add `STANDIN_TOKEN = "<the mock token>"`.
   2. Make a new throwaway key (`cast wallet new`), and fund its address with about 0.05 testnet HSK for the mint transactions. Never reuse the deployer or relayer key.
   3. Stage it through stdin, so it is never printed or stored in a file:
      ```bash
      printf 'STANDIN_MINTER_KEY: '; read -rs K; echo
      printf 'STANDIN_MINTER_KEY=%s\n' "$K" | fly secrets import --stage -a agent-knock; unset K
      fly secrets list -a agent-knock
      ```
      **Expected:** the list shows `STANDIN_MINTER_KEY` as `Staged`. No key value appears.
3. **Deploy.**
   ```bash
   curl -s https://agent-knock.fly.dev/api/ip
   fly deploy --ha=false -a agent-knock
   curl -s https://agent-knock.fly.dev/api/ip
   ```
   **Expected:** `{"ip":"209.71.120.156"}` both times, and the deploy ends with `is now in a good state`.
4. **Confirm the mode.**
   ```bash
   curl -s https://agent-knock.fly.dev/api/config
   ```
   **Expected:** `"hspMode":"standin"` and `"ready":true`. Open `https://agent-knock.fly.dev` and confirm the banner "Test mode: payments go to a stand-in for HSP, not to HSP. No real payment is made."
5. **Say so plainly.** The README and the video say that HSP was a stand-in. They show no HSP transaction hashes and no attribution results.
