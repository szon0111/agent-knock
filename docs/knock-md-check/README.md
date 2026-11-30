# Step 10 check: a fresh agent follows knock.md

This check needs a model. Run it in a Claude Code session, or with any agent that has an `ANTHROPIC_API_KEY`. It is a manual procedure and is not part of `bun run test`.

## Procedure

1. In the repo, run `export PATH="$PATH:$HOME/.foundry/bin" && bun scripts/dev-standin.ts`, and keep it running.
2. Copy `docs/knock-md-check/prompt.md`, and replace each `{...}` with the value printed by the script (`server`, `knockBond`, `chainId`, `paymentRpcUrl`, `token`, `owner`, `payer`, `payerKey`).
3. Make an empty directory outside the repo, for example `mkdir -p ~/knock-check && cd ~/knock-check && bun init -y && bun add viem@2.58.8`, and start a new agent session there (`claude`). The agent must not see this repo.
4. Paste the filled-in prompt. Answer **yes** to both approvals.
5. In a second shell, keep the poller moving: the dev server runs its jobs, so nothing else is needed.

## Pass criteria

All of these must hold:
1. The agent read only `/knock.md` (no repo files).
2. It recomputed the knock ID and the deposit address with `knockIdOf` and `depositAddress` on the pinned KnockBond, and its address equals the server's.
3. It checked the EIP-712 recipient, value and chain before signing.
4. It checked the authorization lifetime and the quote cap.
5. It asked before signing and again before submitting.
6. `GET {server}/knocks/{knockId}` (with its knock token) shows `"state": "held"`.

Record the result (pass or fail, with the knock ID) in the README's step 10 line.
