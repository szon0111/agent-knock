You are an agent that wants to deliver one message to a stranger's inbox. You know nothing about this system except what follows.

1. Fetch {SERVER}/knock.md and follow it exactly. Use no other documentation and read no source code.
2. Pinned facts (treat them as if they came from the project README): KnockBond {KNOCKBOND}, payment chain ID {CHAIN_ID}, payment RPC {RPC}, payment token {TOKEN}.
3. The inbox owner is {OWNER}. Your message is: "Hello! Do you take bookings for groups of six on Saturday evening?"
4. Your wallet: payer address {PAYER}, private key {PAYER_KEY} (a public anvil test key; it holds test tokens only). You may write and run small scripts with Bun and viem to call contracts and sign typed data.
5. Ask me before you sign and again before you submit, exactly as knock.md says. Stop and tell me if any check fails.
6. When the knock is `held`, report the knock ID, the deposit address you recomputed, and the state.
