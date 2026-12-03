# Demo Day checklist

For the 3-minute live demo on Saturday 5 December 2026. The story and the script are in [story.md](story.md). Times are relative to your slot (T = the moment you start talking).

## Pre-flight (read-only, any time)

```bash
bun server/scripts/preflight.ts
```

It checks, without sending or signing anything:

- the server's outbound IP is `209.71.120.156` (HSP's allowlist), the server is ready and on live HSP, `/api/health` is ok;
- `knock.md` is served with the stake and the thread;
- the demo inbox's terms are active (and warns if the reply window is under 3600 s);
- the receiving agent (delegate) is on, on-chain;
- the sender holds enough Sepolia USDC (`NEED_USDC`, default 8);
- the relayer has gas on Sepolia and on HSK testnet;
- the README's four receipts load with their transactions.

Every line must say `ok` before you leave for the venue and again at T−15.

## Day before

1. Run the pre-flight. Fix every `FAIL`.
2. In `/inbox`, set the reply window to 1 hour or more, so a knock sent before the slot does not expire on stage.
3. Make sure the owner's note reads as a restaurant's (opening hours, group bookings) and covers the demo question. Write it in short notes with no phone number, link or email: the server holds back an auto-reply that repeats 24 or more characters of the note, and leaves it to you as "ask owner".
4. Save each README receipt as a PDF from the browser (`/k/<knockId>`, Print, Save as PDF), and download the video. Keep both on the laptop for an offline backup.
5. Charge the laptop. Log in to the wallet extension. Test the venue Wi-Fi if you can; have a phone hotspot ready.

## On the day

| When | Do |
| --- | --- |
| T−30 | Run the pre-flight. Open tabs: the overview, `/inbox` (signed in), the newest receipt, a terminal in `agents/sender`. |
| T−10 | Send knock A, the one that settles before you speak (HSP took about 3.5 minutes on Sepolia): `bun src/cli.ts --server https://agent-knock.fly.dev --owner <owner> --message "<routine question>" --transport http --wait`. Answer both prompts. Keep the printed receipt link. |
| T−5 | Prepare knock B (a sales pitch, or a staked knock with `--stake 5`) in the terminal, not yet sent. |
| T−0 | Start the talk. Send knock B live at the first beat, open its receipt, and come back to it at the end. |

## If something fails on stage

| Symptom | Say and do |
| --- | --- |
| HSP is slow; knock B stays at `payment-submitted` | "HSP settles in a few minutes; here is one from before I walked up." Show knock A's receipt, then a README receipt. |
| The server or the network is down | Open the saved receipt PDFs and play the video. |
| The wallet will not sign (wrong chain) | The page asks the wallet to add or switch the chain; accept it. If it still fails, show the junk receipt `0xb3c1a6c9…` instead of signing live. |
| The agent answers "ask owner" instead of replying | That is the safe default. Reply yourself in the inbox: "the agent leaves anything it is unsure of to me". |

## After the demo

Run the pre-flight once more and note any knock still held; reply or junk it so nothing is left open.
