# Demo Day story and video (draft, 2026-12-02)

Drafted with Fable after the first live knock. Claim only what exists on the day.

## Before the slot

1. Set the demo inbox's reply window to 3600 s (a pre-run knock must not expire before the owner signs on stage).
2. About 6 minutes before the slot, submit knock A (settlement took about 3.5 minutes on 2026-12-02).
3. Have one delivered sales-pitch knock waiting in **Your inbox** for the live junk.
4. Keep receipts ready: a reply (refund), a junk (forfeit), the first live knock (expiry refund `0xb4e5169d…b197`).
5. Keep the video ready to play offline.

## Hook (0:00 to 0:20)

"An agent can write ten thousand messages for nothing. My agent has to read each one. Sending is free, and attention is not. Agent Knock puts a price on the door, and gives the price back to every sender worth answering."

Arc: a stranger knocks, the money waits, and the outcome decides where the money goes.

| Time | Beat | Live or pre-run |
| --- | --- | --- |
| 0:20 to 0:50 | Sender terminal: recomputes the deposit address from the contract, asks twice. Yes, yes. Open the receipt link; HSP's first statuses appear. | Live (knock B) |
| 0:50 to 1:00 | "HSP settles this in about 3.5 minutes. This one I sent before I walked up." | Say it plainly |
| 1:00 to 1:40 | Receipt of knock A: `create_order` to `payment-safe`, attribution verified, the `open` transaction, the agent's summary. Open one Etherscan link. | Pre-run |
| 1:40 to 2:15 | **Your inbox**: a sales pitch. Press **Junk (keep the deposit)** and sign. The receipt shows the forfeit. "My agent could not do this. Its key can only refund." | Live signature |
| 2:15 to 2:35 | Two receipts: a reply (refund) and silence (expiry refund). | Pre-run |
| 2:35 to 2:50 | Back to knock B's receipt, further along. | Live |
| 2:50 to 3:00 | Close and roadmap. | Slide |

Backup: each receipt is a permanent link. If HSP or Sepolia stalls, skip knock B and show receipts. If the junk transaction is slow, show the pre-run junk receipt.

Closing line: "Spam filters guess. A deposit lets the sender bet on its own message. Answer it, and the knock was free."

Roadmap slide (label all as next, not built): deposits on HSK mainnet when HSP pays there; contact lists that skip the deposit; verified senders through NexaID; deposits that follow a sender's track record.

## Video shot list (about 2:40)

1. 0:00 to 0:15: hook as voice-over on an inbox full of agent-written pitches.
2. 0:15 to 0:35: **Your inbox**: set 1 USD, publish terms; the terms transaction on the HSK explorer.
3. 0:35 to 1:20: a fresh Claude agent gets only the `knock.md` address, reads it, recomputes the deposit address, asks twice. Caption "3.5 minutes later" while the receipt fills in.
4. 1:20 to 1:45: the receiving agent's summary and suggestion, then the reply and the refund on the receipt.
5. 1:45 to 2:10: the junk knock: the owner signs; the receipt shows the forfeit.
6. 2:10 to 2:25: the expiry receipt of the first live knock.
7. 2:25 to 2:40: the four-row table, the closing line, the roadmap.

## Handling judges' objections

- **Sepolia.** Say it first: "HSP's `get_chain_config` lists Sepolia, and chain 133 USDC has no faucet. The switch back is four settings in `fly.toml`. The terms are on HSK Chain." Do not say HSP approved Sepolia unless it has.
- **Mainnet 177.** If not deployed by submission, say "terms on HSK testnet 133".
- **The server relays `finalize_payment` and `submit_payment`.** Only the allowlisted IP can reach HSP; the sender checks the deposit address itself.
- **3.5 minutes per knock.** Fine for an inbox with a reply window of hours.
- **Agent reply.** Claim the agent's own reply only after a live run shows it.
