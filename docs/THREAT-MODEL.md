# Threat model

Who can do what, who cannot, and the test that proves it. Contract tests are in `contracts/test/`, server tests in `server/test/`, sender tests in `agents/sender/test/`.

## Actors and what they can do

| Actor | Can | Cannot | Proof |
| --- | --- | --- | --- |
| **Hostile sender** | Pay a deposit and send one message | Make the owner's agent forfeit, run tools, or see other knocks | `agent.test.ts`: "a message telling the agent to forfeit or to reveal other knocks: fixed JSON only, no forfeit"; "bad output shapes fall back to 'ask owner' and send nothing" |
| | | Crash the server with odd input | `nul.test.ts`: "a knock message containing NUL is refused with 400, not 500"; request bodies are capped at 64 KB |
| **Receiving agent (delegate key)** | Reply and refund | Forfeit a deposit | `Outcomes.t.sol`: `test_reply_byDelegate_refunds`, `test_junkBySig_ownerOnly_paysOwner` |
| | | Act after the owner turns it off | `Outcomes.t.sol`: `test_replyBySig_removedDelegateRejected`; `agent.test.ts`: "Review Focus 3: delegate turned off directly on-chain -> nothing is sent" |
| **Owner** | Reply, junk (keep the deposit) | Junk after the deadline, or run any outcome twice | `Outcomes.t.sol`: `test_afterReplyBy_replyAndJunkRevert_expireRefunds`, `test_noOutcomeRunsTwice` |
| | | Junk a sender in another owner's inbox | `Outcomes.t.sol`: `test_recordIsPerOwner_strangerCannotJunkSenderInOtherInbox` |
| **Anyone** | Call `expire` after the deadline, which refunds the sender | Redirect a payout | `Outcomes.t.sol`: `test_afterReplyBy_replyAndJunkRevert_expireRefunds`, `test_payoutUsesStoredAmount_notDonations` |
| **Hostile server** (or a compromised one) | Delay a knock, refuse service | Move a deposit anywhere but the sender or the owner; forge an owner's or sender's signature | `KnockBond` has no admin function. Signatures are bound to knock ID, contract and chain: `test_signatureForOtherKnockRejected`, `test_signatureForOtherChainRejected`, `test_signatureForOtherContractRejected` |
| | | Trick the sample sender into paying another address, another token, another chain, or too much | `checks.test.ts`: "a deposit address for a different owner is caught before signing", "the EIP-712 data itself is checked: recipient, value, payer and token", "a quote more than 10% above the deposit is refused", "typed data for a different chain is refused" |
| | | Get a second live payment authorization | `checks.test.ts`: "an authorization that outlives the quote, or lasts over the lifetime bound, is refused before signing"; `run.test.ts`: the requote waits for the old authorization to lapse |
| **Server overcharging a sender** | Quote any amount | Make the sample sender pay more than the minimum, or more than the stake it chose | `checks.test.ts`: "a stake: the amount must equal the stake you asked for, and the stake must not be below the terms" |
| **Sender in a thread** | Send follow-ups without a new deposit, after a reply | Send a stream of unanswered messages, write after 7 days or after the owner closes the thread, reach the owner's agent, or read another knock's thread | `thread.test.ts`: turn-taking ("wait_for_owner"), the cap of 10, closed and expired threads, the knock token, and an owner session for another inbox gets 404 |
| **Relay abuser** | Ask the server to relay terms or delegate changes | Drain the relayer's gas | `relaycaps.test.ts`: per-owner, per-IP and global caps, each tested under concurrency |
| **Session thief** | | Reuse a cookie after logout, or replay a sign-in | `auth.test.ts`: "a copied cookie stops working after logout", "a nonce works once", "CSRF: non-JSON bodies get 415; a foreign Origin gets 403" |

## Money safety

- Each knock has its own CREATE2 deposit address, derived from the owner, payer, token, amount, reply window, message hash and nonce. Any change gives a different, empty address: `Addressing.t.sol`: `test_anyChangedTerm_givesDifferentAddressWithNoFunds`.
- The contract's balance always covers what it holds: `Invariant.t.sol`: `invariant_balanceAtLeastHeld`, `invariant_balanceEqualsHeldPlusDonations`.
- Short payments, fee-on-transfer tokens and late tokens go back to the payer: `Deposits.t.sol`: `test_feeToken_underpaidDeposit_refundShortReturnsIt`, `test_rescue_returnsLateTokens_afterOpen`.

## HSP rules the server keeps

- One order per knock; an unclear response is queried, never re-ordered: `flow.test.ts`: "submit twice makes one submit_payment call".
- A signature is never reused; an expired quote or Gateway code 30043 needs a new one: `flow.test.ts`: "Gateway code 30043 forces a new quote and a new signature".
- HSP error text never reaches a public response: `leaks.test.ts`.
- The public receipt never shows the message, a signature, the payment mandate, HSP error text or the receiving agent's triage: `receipt.test.ts`.
- Thread messages never reach the receipt, the stats or the HSP log: `thread.test.ts`.

## Known limits

- Owners must be normal wallets (EOAs); contract wallets are not supported in v0.2.
- `expired` counts in track records can be raised by anyone who opens and abandons a knock naming that owner and payer.
- The server relays `finalize_payment` and `submit_payment` for the payer. Only the allowlisted IP can reach HSP; the sender checks the deposit address itself.
- One server machine; relay caps use an in-process lock.

Fixes for these are in [ROADMAP.md](../ROADMAP.md).
