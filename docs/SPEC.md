# Agent Knock: hackathon spec

> **Status, 3 December 2026.** This is the design target. In the live deployment, owners' terms are on HSK Chain testnet 133 (the mainnet 177 deployment is pending) and HSP pays on Ethereum Sepolia. See the README, "Networks and contracts".

Nov 27, 2026

Agent Knock lets a stranger's agent deliver one message to anyone's inbox by posting a refundable stablecoin deposit through HSP. This is the v0.2 scope for the HSK Chain hackathon, widened on 30 November; it replaces both v0.1 and the earlier x402 version.

## Scope

v0.2 is done when any wallet owner can open an inbox, a sender agent can knock on it through HSP, and the owner's own signature decides where the deposit goes.

**What v0.2 adds to v0.1**

| Addition | What changes | Why it matters |
| --- | --- | --- |
| Open inboxes | Any wallet can publish terms and receive knocks, not one preset owner | It becomes a service, not a personal page |
| Terms on-chain | Owners publish their terms in the contract on HSK mainnet | The mainnet deployment does real work during the hackathon |
| Owner-signed outcomes | Reply and junk need the owner's wallet signature; the server holds no owner keys | The server can no longer decide who gets a deposit |
| A receiving agent | The owner's agent summarizes each knock, drafts a reply, and may answer routine knocks itself | Both sides of the payment are now agents, as the track asks |
| Knock by MCP | Senders can knock through an MCP server as well as HTTPS | Any MCP-capable agent can knock by adding one URL |
| Sender track record | The contract counts, per inbox, each sender's replied, junked and expired knocks | Owners see who has been worth answering |

**Still out of scope**

- A contact list whose members skip the deposit.
- NexaID-verified senders skipping the deposit. This stays the stretch goal.
- Fees taken by the service.
- Threads were added on 3 December 2026: after a reply, the sender and the owner take turns in an off-chain thread for 7 days, with no new deposit (README, "Threads"). The receiving agent does not answer in threads.
- Deposit amounts that vary by sender.

**Fallback**

The contract carries every v0.2 feature from its first deployment, because redeploying late is costly. The server and page features are separable. If time runs short they are cut in this order: MCP server, receiving agent, open inboxes. What remains is v0.1 with owner-signed outcomes.

**Terms used here**

| Term | Meaning |
| --- | --- |
| Owner | The wallet whose inbox receives knocks |
| Sender | The agent that knocks, and the wallet that pays the deposit |
| Receiving agent | The owner's agent, which reads knocks and may refund but never forfeit |
| Deposit address | An address unique to one knock, where HSP sends the deposit |
| Reply window | Time the owner has to answer before the deposit returns. Default 72 hours; 5 minutes in the demo |

## Knock flow

The sender never calls HSP or the contract directly; the server relays both, and only the contract can release a deposit.

&#91;embedded content: knock sequence · 4 parties, 9 messages\]

Read top to bottom. Before the first arrow, the sender's agent reads the owner's terms from HSK mainnet. The last arrow covers three outcomes: a reply or a timeout refunds the sender, and junk forfeits the deposit to the owner. The server relays that last step, but only with a signature from the owner or, for refunds, the owner's receiving agent. The message is shown only after the eighth step.

## Bond contract

`KnockBond` holds every deposit and is the only thing that can release one. The server relays transactions and pays network fees, but it cannot choose an outcome: forfeiting needs the owner's signature, and refunding needs the owner or the owner's delegate.

The same contract is deployed on two networks and used differently on each.

| Network | What it is used for during the hackathon |
| --- | --- |
| HSK mainnet (chain ID 177) | Owners publish their terms. No deposits, because HSP's hackathon service does not pay on mainnet |
| The network HSP pays on | Delegates, deposits, outcomes and sender track records. Everything that decides where money goes is here, because a contract cannot read another network |

### Terms

Each owner stores one set of terms on HSK mainnet: deposit amount in USD, reply window and an `active` flag. Terms name no token, because the token is whatever HSP's `get_chain_config` returns on the payment network, and its address differs from any mainnet token. When a knock starts, the server converts the USD amount to token units. The token, amount and reply window are inputs to the knock ID, so a deposit can only be opened under the terms the sender agreed to.

### Deposit addresses

An HSP payment is a plain token transfer and carries no note saying which knock it belongs to. So each knock gets its own address.

- `knockId = keccak256(owner, payer, token, amount, replyWindow, messageHash, nonce)`.
- The deposit address is the CREATE2 address of a small `Vault` contract, with `knockId` as the salt. It can be computed before anything is deployed there.
- HSP sends the deposit to that address. `open` then deploys the vault, which forwards its whole token balance to `KnockBond` in its constructor.
- Changing any term changes the address.

### States

`None` → `Held` → `Refunded` or `Forfeited`. A knock leaves `Held` once and never returns to it.

### Functions

| Function | Caller | Effect |
| --- | --- | --- |
| `setTerms(amountUsd, replyWindow, active)` | Owner | Publishes or updates the caller's terms. Used on HSK mainnet |
| `setDelegate(delegate)` | Owner | Names an address that may refund on the owner's behalf. Zero address removes it. Used on the payment network |
| `termsOf(owner)`, `delegateOf(owner)` | Anyone (view) | Read an owner's terms and delegate |
| `depositAddress(knockId)` | Anyone (view) | Returns the address HSP should pay |
| `knockIdOf(owner, payer, token, amount, replyWindow, messageHash, nonce)` | Anyone (view) | Returns the knock ID for a set of terms, so a sender can check a deposit address before signing |
| `open(owner, payer, token, amount, replyWindow, messageHash, nonce)` | Anyone | Deploys the vault, sweeps the deposit, requires at least `amount` received, sets `Held` and `replyBy = now + replyWindow` |
| `reply(knockId, replyHash)` | Owner or delegate | Sends the deposit back to `payer`, sets `Refunded` |
| `replyBySig(knockId, replyHash, signature)` | Anyone | Same as `reply`, authorized by the owner's or delegate's EIP-712 signature |
| `junkBySig(knockId, signature)` | Anyone | Sends the deposit to `owner`, sets `Forfeited`. Only the owner's signature is accepted |
| `expire(knockId)` | Anyone, after `replyBy` | Sends the deposit back to `payer`, sets `Refunded` |
| `rescue(knockId)` | Anyone, after `open` | Sends any tokens that reached the deposit address late back to `payer` |
| `recordOf(owner, payer)` | Anyone (view) | Counts of this sender's replied, junked and expired knocks in this owner's inbox |

`setTermsBySig` and `setDelegateBySig` let the server relay an owner's setup and pay the network fee, so an owner needs neither HSK nor the payment network's fee token to open an inbox.

### Events

`TermsSet(owner, amountUsd, replyWindow, active)`, `DelegateSet(owner, delegate)`, `Opened(knockId, owner, payer, token, amount, replyBy)`, `Replied(knockId, replyHash, by)`, `Junked(knockId)`, `Expired(knockId)`, `Rescued(knockId, amount)`.

### Rules

- **The sender can check before paying.** `knockIdOf` and `depositAddress` are public, so a sender's agent can recompute the deposit address from the owner, the terms and its own message, and refuse to sign if the server's address differs. This is what stops the server from pointing a deposit at a different owner.
- **Late money is not lost.** A payment that reaches a deposit address after `open`, such as a duplicate, can be sent back to the payer with `rescue`.

* **A delegate can only refund.** The receiving agent's key can call `reply`, which returns money to the sender. It can never forfeit. The worst a compromised agent key can do is refund a deposit the owner wanted to keep.
* **Forfeiting always needs the owner's wallet.** `junkBySig` accepts no other signer.
* **Silence refunds.** `reply` and `junkBySig` are refused after `replyBy`. After that only `expire` works.
* **Signatures are single-use.** Each is bound to one knock ID, this contract and this chain ID, so it cannot be replayed on the other network.
* **Track records only count.** They are plain counters updated on each outcome. Nothing in the contract acts on them in v0.2.
* Any amount received above `amount` is refunded or forfeited with the rest.
* Token transfers use OpenZeppelin's `SafeERC20`, so USDT-style tokens that return no value work.
* No admin, pause or upgrade functions. The contract holds strangers' money and should have no back door.
* Solidity 0.8.24 or later, built and tested with Foundry. No constructor arguments.

## Knock server

The server is the only party that talks to HSP, because HSP accepts calls only from an allowlisted IP. It hosts every inbox, relays transactions and runs the receiving agents. It holds no owner wallet keys.

### Stack

Bun and Hono on Fly.io with a dedicated outbound IP, Neon Postgres with Drizzle, viem for chain calls, and the MCP TypeScript SDK both as a client for HSP and as a server for senders. The inbox is a React and Vite page with wallet connection through wagmi.

### Endpoints for senders

`:owner` is the owner's wallet address.

| Endpoint | Purpose |
| --- | --- |
| `GET /knock.md` | Instructions an agent can read and follow |
| `GET /i/:owner/terms` | The owner's terms as read from HSK mainnet, plus the payment network and contract address |
| `POST /i/:owner/knocks` | Body: message, payer address. Creates the HSP order and prepares the payment. Returns the knock ID, deposit address, data to sign, exact token amount and quote expiry |
| `POST /knocks/:id/finalize` | Body: signature. Hands the signature to HSP and returns the finished mandate summary |
| `POST /knocks/:id/submit` | Submits the payment through HSP |
| `POST /knocks/:id/requote` | Prepares a fresh quote after the 5-minute expiry |
| `GET /knocks/:id` | Status: payment state, on-chain state, reply text if any |

Finalize and submit are separate because HSP's guide asks the payer to approve twice: before signing and before submitting.

### MCP server for senders

The same actions are exposed at `/mcp` over Streamable HTTP, so an MCP-capable agent can knock after adding one URL.

| Tool | Maps to |
| --- | --- |
| `get_terms` | `GET /i/:owner/terms` |
| `start_knock` | `POST /i/:owner/knocks` |
| `finalize_knock` | `POST /knocks/:id/finalize` |
| `submit_knock` | `POST /knocks/:id/submit` |
| `knock_status` | `GET /knocks/:id` |

Each tool's description repeats two rules. First, check the deposit address: recompute it from the contract with the owner, the terms and your own message, and stop if it differs from what the server returned. Second, show the recipient, payer and exact amount to the user and wait for a yes before signing, and again before submitting. `knock.md` and the sample sender agent follow the same two rules.

### Endpoints for owners

Owners sign in by signing a one-time message with their wallet. There are no passwords and no accounts. Wallets sign typed data only for the network they are on, so the inbox page asks the owner to switch network: HSK mainnet to publish terms, and the payment network to set a delegate, reply or junk.

| Endpoint | Purpose |
| --- | --- |
| `POST /owners/terms` | Body: terms, signature. Relays `setTermsBySig` on HSK mainnet |
| `POST /owners/delegate` | Body: on or off, signature. Relays `setDelegateBySig`, naming the receiving agent's address, on the payment network |
| `GET /inbox` | The signed-in owner's knocks, newest first, each with the agent's summary, suggestion and draft |
| `POST /knocks/:id/reply` | Body: reply text, signature. Stores the reply and relays `replyBySig` |
| `POST /knocks/:id/junk` | Body: signature. Relays `junkBySig` |
| `GET /api/ip` | Shows the server's outbound IP, for the HSP allowlist request |

### Receiving agent

Each inbox has a receiving agent, which is one language-model call per delivered knock.

- **Input.** The message, the sender's on-chain track record, and a short note from the owner on what they want to hear about.
- **Output.** A fixed JSON shape: a one-line summary, a suggestion (`reply`, `junk` or `ask owner`), and a draft reply.
- **What it may do alone.** If the owner has turned the delegate on and the suggestion is `reply`, the agent sends its draft and refunds the deposit.
- **What it may never do.** Forfeit. A `junk` suggestion only marks the knock for the owner, who must sign.
- **Key.** One server-held key per inbox, used only as the delegate. The contract limits it to refunds.

### Stored data

- `inboxes`: owner address, owner's note for the agent, delegate address, delegate on or off.
- `knocks`: knock ID, owner, message, message hash, payer, token, amount, nonce, deposit address, HSP `flow_id` and `payment_request_id`, HSP status, payment transaction hash, on-chain state, agent summary, suggestion and draft, reply text, who replied, reply-by time, created time.
- `hsp_events`: every HSP call and response, for debugging.

### Background jobs

- **Poller.** Queries HSP every 15 seconds for each submitted payment. On `payment-safe` it calls `open` on the contract, marks the knock delivered and runs the receiving agent.
- **Sweeper.** Calls `expire` for held knocks past their reply-by time, so senders are not left to do it themselves.

### Safeguards

- **The server is not trusted with the destination.** It builds the HSP order, so it could name the wrong deposit address. Senders check the address against the contract before signing, and the sample sender agent refuses to continue on a mismatch.

* **Messages are data.** The receiving agent gets the message as quoted text with an instruction to treat it as content only. It has no tools, cannot browse, and can return only the fixed JSON shape.
* **The agent cannot take money.** Even if a message talks it into the wrong answer, the only on-chain action open to it is a refund to the sender.
* **Message limit.** 2,000 characters. Only the hash goes on-chain; the text stays in the database.
* **No delivery before settlement.** A message stays hidden from the owner and the agent until HSP reports `payment-safe` and `open` has succeeded.
* **Rate limits.** Knock creation is limited per IP and per inbox, since creating an order costs the sender nothing.
* **Relayer wallet.** The server's own wallet pays network fees on both networks. It has no rights in the contract beyond what any address has.

## HSP integration

The server connects to HSP's MCP server at `https://mcp-qa.hashkeymerchant.com/` over Streamable HTTP and uses its eight tools. HSP holds the app key and secret, so the server stores no HSP credentials.

### Calls in order

| Step | Tool | What the server sends | What it keeps |
| --- | --- | --- | --- |
| Startup | `get_chain_config` | Nothing | Network, chain ID, token address, decimals, payment protocol (`eip3009` or `permit2`) |
| New knock | `create_order` | `merchant_name` (team name), `pay_to` (the deposit address), `cart_mandate` | `flow_id`, `payment_request_id` |
| New knock | `prepare_payment` | `flow_id`, payer address, protocol | `eip712` data, `token_total_raw`, `quote_expires_at`, `cart_hash`, `payment_payload`, `payment_mandate_contents` |
| Finalize | `finalize_payment` | Signature plus the three values from prepare, unchanged | `payment_mandate_json` |
| Submit | `submit_payment` | `payment_mandate_json`, unchanged | Submission status |
| Poll | `query_payment` | `flow_id`, `expected_merchant_name` | Status, `tx_signature`, `attribution_verified` |

`get_order` and `estimate_fee` are available and used only for the status page and for showing the fee.

### The cart mandate

- `contents.id` is the knock ID.
- `contents.cart_expiry` is an RFC 3339 time.
- `amount.currency` is `USD`.
- Each `method_data` item has `supported_methods` set to `https://www.x402.org/` and `data.x402Version` set to `2`.
- Network and token values are copied from `get_chain_config`, never typed in.
- No `merchant_authorization` is supplied.

The exact field names and types come from the live `create_order` schema. This spec was written before the first connection, so the HSP module's first task is to read that schema and adjust.

### Statuses

| HSP status | Server action |
| --- | --- |
| `payment-submitted`, `payment-verified`, `payment-processing`, `payment-included` | Keep polling every 15 seconds |
| `payment-timeout` | Keep polling the same payment. Do not create a new order |
| `payment-safe` | Call `open` on the contract and deliver the message |
| `payment-finalized` | Mark final. Deliver if not already delivered |
| `payment-failed` | Mark the knock failed and show `status_reason` to the sender |

### Rules

- **Quotes last 5 minutes.** After expiry, or on Gateway code `30043`, call `prepare_payment` again and get a new signature. Never reuse an old signature.
- **Use `token_total_raw` exactly.** No rounding or recalculation.
- **One order per knock.** If a response is slow or unclear, query the existing payment before doing anything else.
- **Same team name everywhere.** `merchant_name` at creation and `expected_merchant_name` at query must match, and `attribution_verified` must be true.
- **Fee handling.** The order's `gas_fee_advanced` field says whether the payer's amount includes the network fee. The amount passed to `open` must be the amount that reaches the deposit address.
- **Sender prerequisites.** The sender's wallet must hold the exact test token and, for `permit2`, must have approved Permit2 beforehand. The instructions page says so.

Source: [HSP Agentic Payment Setup and Execution Guide](https://dorahacks.io/hackathon/hskchainseoul/agentic-payment-guide), revision 2026-10-30.

## Tests and acceptance

### Contract tests (Foundry)

- `open` with the full deposit at the address sets `Held` and the right `replyBy`.
- `open` with too little at the address reverts; `open` twice for the same knock reverts.
- `open` with any changed term computes a different address and finds no funds.
- `reply` refunds the payer when called by the owner or the delegate, and reverts for anyone else.
- `replyBySig` accepts the owner's or the delegate's signature and rejects any other.
- `junkBySig` accepts only the owner's signature. A delegate's signature is rejected.
- A signature for one knock, contract or chain ID is rejected on another.
- `reply` and `junkBySig` revert after `replyBy`; `expire` reverts before it and refunds after it.
- No outcome can run twice on one knock.
- `setTerms` and `setDelegate`, and their signed versions, change only the signer's own entry.
- Each outcome raises the right counter in the sender's track record.
- A token that returns no value on transfer works.
- Fuzz test: for any amount and reply window, the contract's balance always equals the sum of held deposits.

* `knockIdOf` and `depositAddress` return the same values the contract uses in `open`.
* `rescue` returns late tokens to the payer and cannot touch a held deposit.

### Server tests

- The HSP module against a local stand-in that mimics the eight tools, including an expired quote and a `payment-timeout`.
- A message stays hidden until both `payment-safe` and `open` have happened.
- The receiving agent, given a message that tells it to forfeit the deposit or reveal other knocks, returns only the fixed JSON shape and triggers no forfeit.
- With the delegate off, a `reply` suggestion sends nothing.
- An owner can see only their own inbox.

* The sample sender agent stops before signing when the server returns a deposit address for a different owner.

### End-to-end run on HSP's test network

1. A new owner connects a wallet, publishes terms on HSK mainnet, then switches to the payment network and turns the delegate on.
2. The sample sender agent reads the terms and knocks through the MCP server with a 1 USD deposit.
3. The receiving agent answers a routine question itself. The deposit returns to the sender.
4. A second knock is suggested as junk. The owner signs, and the owner's balance rises by the deposit.
5. A third knock is marked `ask owner`. The owner replies by signature and the deposit returns.
6. A fourth knock is left alone with a 5-minute window. The sweeper refunds it.
7. The sender's track record shows 2 replied, 1 junked, 1 expired.
8. `query_payment` shows `attribution_verified: true` for all four.

### Submission checklist

- [ ] Public Git repository with a README that states which network HSP paid on, and that the mainnet contract holds terms but no live deposits
- [ ] `KnockBond` deployed and verified on HSK mainnet and on the payment network, both addresses in the README
- [ ] Transaction hashes for the end-to-end outcomes in the README
- [ ] Demo video, under 3 minutes: the agent's own reply, a junk forfeit, and a timeout
- [ ] Project details filled in on DoraHacks before Thursday 3 December, 13:00 KST

## Pitch and demo

The judges score completeness, clarity, technical soundness and practical use. The build earns the first and third; this section is for the second and fourth.

### One line

Agent Knock is a paid front door for your agent: a stranger's agent posts a deposit to be heard, and gets it back when the message was worth answering.

### How it maps to the track brief

| The brief asks for | In Agent Knock |
| --- | --- |
| The receiving agent's payment terms | The owner's terms on HSK mainnet, served by the receiving agent's endpoint |
| The Payment Agent creates a Payment Mandate | The sender's agent starts a knock; the HSP order and mandate are built from those terms |
| Wallet signature | The sender signs HSP's EIP-712 data, after checking the deposit address |
| HSP's Gateway verifies and executes on-chain | The Gateway pays the deposit address; the contract holds it until the outcome |

This table goes at the top of the README, with a transaction hash beside each row.

### Where it stands in the field

On 30 November the hackathon listed 103 builds, 47 of them in this track. Their one-line descriptions are almost all one of three things: mandate and escrow for hired work, pay-per-call, or spending caps on a paying agent. A keyword scan of the 47 listings found none about paying for attention, inboxes or spam. Only the listings were read, not each repository. Source: [hackathon builds page](https://dorahacks.io/hackathon/hskchainseoul/build).

### Video, under 3 minutes

1. **The problem, 15 seconds.** An inbox filling with agent-written messages.
2. **Open an inbox, 25 seconds.** Connect a wallet, set a 1 USD deposit, publish terms. Show the transaction on HSK mainnet.
3. **A knock, 45 seconds.** A sender agent reads the terms, checks the deposit address, asks its user to approve, signs. Show the HSP status moving to on-chain.
4. **The agent answers, 25 seconds.** The receiving agent replies to a routine question and the deposit returns. Show the refund transaction.
5. **Junk, 25 seconds.** A sales pitch arrives. The agent suggests junk, the owner signs, the deposit is forfeited.
6. **Silence, 15 seconds.** An unanswered knock refunds itself at the deadline.
7. **Close, 20 seconds.** The four-row table above, then what comes next.

### Questions a judge will ask

- **Who needs this today?** Any business that puts an agent on its front door. Platforms have begun metering agent access: Google started tiering agent use of Workspace on 24 November ([Google's notice](https://developers.google.com/workspace/guides/quota-usage-tiers)). That fee goes to the platform. This one goes back to the sender or to the person interrupted.
- **Why not a spam filter?** A filter guesses. A deposit makes the sender carry the cost of being wrong, and costs an honest sender nothing.
- **Why does this need a contract?** The refund has to be believable. Neither the service nor the owner can keep a deposit by staying silent, and the owner's agent can only refund.
- **Why does the mainnet contract hold no deposits?** HSP's hackathon service pays on a test network. Terms live on mainnet now; deposits move there when HSP pays there. It is the same code.

### Also ship

The organizers' Q&A says they value a roadmap, a website and social accounts that show progress.

- [ ] A roadmap in the README: contact lists, verified senders through NexaID, deposits on HSK mainnet, deposit amounts that follow a sender's track record
- [ ] A one-page site with the pitch line, the video and a link to `knock.md`
- [ ] One post on X with the video

## Build order and open questions

### Build order

The first five steps are the v0.1 path with the v0.2 contract. Steps 6 to 9 are the additions, in the order they would be cut last to first.

1. **Fly.io app and IP.** Deploy an empty Hono app with `GET /api/ip`, get the dedicated outbound IP, and send it to HSP. Nothing can be tested against HSP until this is confirmed.
2. **Contract, complete.** `KnockBond` and `Vault` with every v0.2 function and the full Foundry test list. Deploy to HSK testnet (chain ID 133).
3. **HSP module with a stand-in.** The eight tool calls behind one interface, tested against a local fake.
4. **One inbox end to end against the stand-in.** Sender endpoints, sample sender agent, poller and sweeper.
5. **Switch to live HSP.** Read the live tool schemas, fix field names, and redeploy the contract on whichever network `get_chain_config` returns.
6. **Owner-signed outcomes.** Wallet sign-in, inbox page, `replyBySig` and `junkBySig`.
7. **Open inboxes.** Terms and delegate setup relayed to HSK mainnet; per-owner routes.
8. **Receiving agent.** The model call, the fixed output shape, and the delegate refund.
9. **MCP server for senders.**
10. **Instructions page.** `knock.md`, tested by giving it to a fresh agent with no other context.
11. **Mainnet and video.** Deploy and verify on HSK mainnet, run the end-to-end list, record.

Steps 2 to 4 need no HSP access, and steps 6 to 9 can be built against the stand-in, so none of this waits on HSP.

**Cut line.** Wednesday 2 December at noon. Whatever of steps 7 to 9 is not working by then is left out of the submission and listed in the README as next.

### Open questions

- [ ] Which network and token does `get_chain_config` return: Ethereum Sepolia, HSK testnet, or both?
- [ ] Does HSP accept an address with no contract deployed yet as `pay_to`? Another team's repository says yes; we have not tested it.
- [ ] When `gas_fee_advanced` is false, how much reaches the deposit address: the full authorized amount or the amount less the fee?
- [ ] May a server relay `finalize_payment` and `submit_payment` on behalf of an outside payer? The guide assumes the payer's own agent calls them, but outside senders cannot reach HSP from a non-allowlisted IP.
- [ ] Which model runs the receiving agent, and who pays for its calls once inboxes are open to anyone? For the hackathon the server's own API key covers it.
- [ ] How much real HSK does the relayer need to cover owners' setup transactions on mainnet during the demo?
- [ ] Does keeping forfeited deposits raise any licensing or tax question where an owner is based? With open inboxes this now applies to every owner, and the service should say so in its terms.
- [ ] Does NexaID offer anything a developer can integrate this week?
