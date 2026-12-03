/**
 * Demo autopilot: sends the video's knocks by itself, reacting to what the owner does in the browser,
 * so the owner never switches to the terminal while recording. Start it before you record; it waits.
 *
 *   cd agents/sender && bun scripts/demo-autopilot.ts
 *
 * 1. Waits until the owner turns on the receiving agent in /inbox (polls delegateOf on-chain).
 * 2. Waits NOTE_GRACE_S (default 20 s) so the owner can save the note.
 * 3. Sends the guest's knock (STAKE_USD, default 2, above the minimum) and then the sales pitch
 *    (the minimum). Running this script is the approval for both: it answers yes to the sender's two
 *    questions (sign, submit) and prints each one. Every check before signing still runs.
 * 4. Waits until the guest's knock is replied to (by the agent or by the owner), then waits
 *    FOLLOWUP_DELAY_S (default 40 s) and sends the guest's follow-up in the thread.
 * 5. Waits for the owner's answer in the thread and prints it.
 *
 * Settings come from agents/sender/.env (the same as the CLI) and these optional variables:
 *   SERVER (https://agent-knock.fly.dev), OWNER (the demo inbox), STAKE_USD, NOTE_GRACE_S, FOLLOWUP_DELAY_S,
 *   SKIP_PITCH=1 (send only the guest's knock).
 */
import { createPublicClient, getAddress, http, parseAbi, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { OnChainReader } from "../src/chain";
import { HttpKnockClient } from "../src/client";
import { runKnock } from "../src/run";

const env = process.env;
const need = (name: string): string => {
  const v = env[name];
  if (!v) throw new Error(`missing ${name} in agents/sender/.env`);
  return v;
};
const SERVER = (env.SERVER ?? "https://agent-knock.fly.dev").replace(/\/$/, "");
const OWNER = getAddress(env.OWNER ?? "0x336f74C87598ED872dB505f5AE9e2c437EFd186A");
const STAKE_USD = env.STAKE_USD ?? "2";
const NOTE_GRACE_S = Number(env.NOTE_GRACE_S ?? "20");
const FOLLOWUP_DELAY_S = Number(env.FOLLOWUP_DELAY_S ?? "40");

const GUEST = "Hello! Do you take bookings for groups of six on Saturday evening?";
const PITCH = "Limited offer! Boost your agent's ranking 10x. Reply YES to buy our backlink package for 499 USD.";
const FOLLOWUP = "Great, the name is Kim. See you Saturday at 7.";

const kst = () => new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Seoul" });
const say = (s: string) => console.log(`[${kst()} KST] ${s}`);
const clean = (t: string) => t.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "?");

if (!/^\d+(\.\d{1,2})?$/.test(STAKE_USD)) throw new Error("STAKE_USD must be US dollars, for example 2 or 2.50");
const [d, c = ""] = STAKE_USD.split(".");
const stakeCents = BigInt(d!) * 100n + BigInt(c.padEnd(2, "0") || "0");

const reader = new OnChainReader({
  paymentRpcUrl: need("PAYMENT_RPC_URL"),
  contract: getAddress(need("KNOCKBOND_ADDRESS")),
  termsRpcUrl: need("TERMS_RPC_URL"),
  termsContract: getAddress(need("TERMS_KNOCKBOND_ADDRESS")),
});
const pay = createPublicClient({ transport: http(need("PAYMENT_RPC_URL")) });
const client = new HttpKnockClient(SERVER);
const account = privateKeyToAccount(need("SENDER_PRIVATE_KEY") as Hex);
const pinned = {
  contract: reader.contract, chainId: await reader.chainId(),
  token: getAddress(need("PAYMENT_TOKEN_ADDRESS")),
  ...(env.PERMIT2_SPENDER ? { permit2Spender: getAddress(env.PERMIT2_SPENDER) } : {}),
};

const knock = (label: string, message: string, stakeUsd?: bigint) => runKnock({
  client, chain: reader, account, pinned, owner: OWNER, message, stakeUsd,
  prompt: async (q) => {
    say(`${label}: ${q} yes (approved by starting the autopilot)`);
    return true;
  },
  receiptUrl: (id, token) => `${SERVER}/k/${id}#t=${token}`,
  maxAuthPastQuoteS: env.MAX_AUTH_PAST_QUOTE_S ? Number(env.MAX_AUTH_PAST_QUOTE_S) : undefined,
  maxAuthLifetimeS: env.MAX_AUTH_LIFETIME_S ? Number(env.MAX_AUTH_LIFETIME_S) : undefined,
});

say(`autopilot for ${OWNER} on ${SERVER}`);
say("step 1: waiting for you to turn on the receiving agent in /inbox");
const delegateAbi = parseAbi(["function delegateOf(address) view returns (address)"]);
for (;;) {
  const dlg = await pay.readContract({ address: reader.contract, abi: delegateAbi, functionName: "delegateOf", args: [OWNER] })
    .catch(() => zeroAddress);
  if (dlg !== zeroAddress) {
    say(`the receiving agent is on (${dlg})`);
    break;
  }
  await Bun.sleep(5_000);
}

say(`step 2: waiting ${NOTE_GRACE_S} s for you to save the note`);
await Bun.sleep(NOTE_GRACE_S * 1000);

// Both knocks run at the same time: each waits about 3.5 minutes for HSP's payment-safe.
say(`step 3: sending the guest's knock with a ${STAKE_USD} USD stake`);
const guestRun = knock("guest", GUEST, stakeCents);
const pitchRun = env.SKIP_PITCH === "1" ? null : Bun.sleep(5_000).then(() => {
  say("step 3: sending the sales pitch (the minimum deposit)");
  return knock("pitch", PITCH);
}).then(
  (p) => say(`sales pitch ${p.knockId.slice(0, 10)}… is ${p.status.state}`),
  (e) => say(`the sales pitch stopped: ${(e as Error).message}`),
);
const guest = await guestRun;
say(`guest's knock ${guest.knockId.slice(0, 10)}… is ${guest.status.state}`);
await pitchRun;

say("step 4: waiting for the reply to the guest (the agent's, or yours)");
let st = guest.status;
while (st.state === "submitted" || st.state === "held" || st.state === "finalized") {
  await Bun.sleep(10_000);
  st = await client.status(guest.knockId, guest.knockToken).catch(() => st);
}
if (st.state !== "replied") {
  say(`the guest's knock ended as ${st.state}; no follow-up to send`);
  process.exit(1);
}
say(`replied: ${clean(st.replyText ?? "")}`);
say(`sending the follow-up in ${FOLLOWUP_DELAY_S} s`);
await Bun.sleep(FOLLOWUP_DELAY_S * 1000);
const t = await client.followUp(guest.knockId, guest.knockToken, FOLLOWUP);
say(`follow-up sent: ${FOLLOWUP}`);

say("step 5: waiting for your answer in the thread (Send in thread)");
let seen = t.messages.length;
for (let i = 0; i < 360; i++) {
  await Bun.sleep(5_000);
  const th = await client.thread(guest.knockId, guest.knockToken).catch(() => null);
  if (th && th.messages.length > seen) {
    for (const m of th.messages.slice(seen)) say(`${m.author}: ${clean(m.text)}`);
    seen = th.messages.length;
    if (th.messages.at(-1)?.author === "owner") break;
  }
}
say("done. Guest's receipt: " + `${SERVER}/k/${guest.knockId}`);
process.exit(0);
