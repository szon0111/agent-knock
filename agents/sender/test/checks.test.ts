import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { messageHash } from "@agent-knock/shared";
import { ANVIL_KEYS, deployFixture, ownerSetTerms, startAnvil, type Anvil, type Fixture } from "@agent-knock/shared/testing";
import { OnChainReader } from "../src/chain";
import { SenderCheckError, checkStart } from "../src/checks";
import type { StartKnockResponse } from "../src/client";
import { MESSAGE, owner, payer, stranger, transferJson, validResponse } from "./fixtures";

setDefaultTimeout(30_000);

let anvil: Anvil;
let fx: Fixture;
let reader: OnChainReader;

beforeAll(async () => {
  anvil = await startAnvil();
  fx = await deployFixture(anvil.rpcUrl);
  await ownerSetTerms(anvil.rpcUrl, fx.bond, ANVIL_KEYS.owner, 100n, 300n, true);
  reader = new OnChainReader({ paymentRpcUrl: anvil.rpcUrl, contract: fx.bond, termsRpcUrl: anvil.rpcUrl, termsContract: fx.bond });
});
afterAll(() => anvil?.stop());

const ctx = () => ({ owner: owner.address, payer: payer.address, message: MESSAGE, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, chain: reader });

async function failsWith(r: StartKnockResponse, check: string) {
  const err = await checkStart(r, ctx()).catch((e) => e);
  expect(err).toBeInstanceOf(SenderCheckError);
  expect((err as SenderCheckError).check).toBe(check);
}

test("a correct response passes every check", async () => {
  await checkStart(validResponse(fx), ctx());
});

test("a deposit address for a different owner is caught before signing", async () => {
  await failsWith(validResponse(fx, stranger.address), "knock_id");
});

test("a server that names another contract or chain is refused", async () => {
  await failsWith({ ...validResponse(fx), contract: stranger.address }, "pinned_contract");
  await failsWith({ ...validResponse(fx), chainId: 1 }, "pinned_contract");
});

test("tampered fields are each caught", async () => {
  const v = validResponse(fx);
  await failsWith({ ...v, owner: stranger.address }, "owner");
  await failsWith({ ...v, payer: stranger.address }, "payer");
  await failsWith({ ...v, messageHash: messageHash("something else") }, "message_hash");
  await failsWith({ ...v, replyWindow: "60" }, "reply_window");
  await failsWith({ ...v, amount: "1" }, "amount");
});

test("the EIP-712 data itself is checked: recipient, value, payer and token", async () => {
  const v = validResponse(fx);
  await failsWith({ ...v, eip712: transferJson(payer.address, stranger.address, "1000000", fx.token) }, "eip712_recipient");
  await failsWith({ ...v, eip712: transferJson(payer.address, v.depositAddress, "2000000", fx.token) }, "eip712_value");
  await failsWith({ ...v, eip712: transferJson(stranger.address, v.depositAddress, "1000000", fx.token) }, "eip712_payer");
  await failsWith({ ...v, eip712: transferJson(payer.address, v.depositAddress, "1000000", stranger.address) }, "eip712_token");
  await failsWith({ ...v, tokenTotalRaw: "999999", eip712: transferJson(payer.address, v.depositAddress, "999999", fx.token) }, "token_total_below_amount");
});

test("a quote more than 10% above the deposit is refused (A1)", async () => {
  const v = validResponse(fx);
  await checkStart({ ...v, tokenTotalRaw: "1100000", eip712: transferJson(payer.address, v.depositAddress, "1100000", fx.token) }, ctx());
  await failsWith({ ...v, tokenTotalRaw: "1100001", eip712: transferJson(payer.address, v.depositAddress, "1100001", fx.token) }, "token_total_above_cap");
});

test("the cap is a setting (A1)", async () => {
  const v = validResponse(fx);
  const r = { ...v, tokenTotalRaw: "1050000", eip712: transferJson(payer.address, v.depositAddress, "1050000", fx.token) };
  const err = await checkStart(r, { ...ctx(), capPct: 2 }).catch((e) => e);
  expect((err as SenderCheckError).check).toBe("token_total_above_cap");
});

test("a server that names a token other than the pinned one is refused (A1)", async () => {
  await failsWith({ ...validResponse(fx), token: stranger.address }, "pinned_token");
});

test("typed data for a different chain is refused (A1)", async () => {
  const v = validResponse(fx);
  const other = transferJson(payer.address, v.depositAddress, "1000000", fx.token);
  await failsWith({ ...v, eip712: { ...other, domain: { ...other.domain, chainId: 1 } } }, "eip712_chain");
  const { chainId: _drop, ...noChain } = other.domain;
  await failsWith({ ...v, eip712: { ...other, domain: noChain } }, "eip712_chain");
});

test("the authorization bounds are options: a 2-hour authorization passes when the bounds allow it", async () => {
  const v = validResponse(fx);
  const twoHours = Math.floor(Date.now() / 1000) + 7200;
  const r = { ...v, quoteExpiresAt: new Date(twoHours * 1000).toISOString(), eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, twoHours) };
  await failsWith(r, "authorization_too_long"); // default bounds: 3660 s
  await checkStart(r, { owner: owner.address, payer: payer.address, message: MESSAGE, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, chain: reader, maxAuthPastQuoteS: 60, maxAuthLifetimeS: 7300 });
});

test("the live HSP shape passes the defaults: a 5-minute quote and an authorization that ends 1 hour after prepare", async () => {
  const v = validResponse(fx);
  const now = Math.floor(Date.now() / 1000);
  const r = { ...v, quoteExpiresAt: new Date((now + 300) * 1000).toISOString(), eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, now + 3600) };
  await checkStart(r, { owner: owner.address, payer: payer.address, message: MESSAGE, pinned: { contract: fx.bond, chainId: 31337, token: fx.token }, chain: reader });
});

test("an authorization that outlives the quote, or lasts over the lifetime bound, is refused before signing", async () => {
  const v = validResponse(fx);
  const twoHours = Math.floor(Date.now() / 1000) + 7200;
  await failsWith({ ...v, eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, twoHours) }, "authorization_too_long");
  const farQuote = { ...v, quoteExpiresAt: new Date(twoHours * 1000).toISOString() };
  await failsWith({ ...farQuote, eip712: transferJson(payer.address, v.depositAddress, "1000000", fx.token, twoHours) }, "authorization_too_long");
  await failsWith({ ...v, quoteExpiresAt: null }, "authorization_too_long");
});

test("a stake: the amount must equal the stake you asked for, and the stake must not be below the terms", async () => {
  const staked = validResponse(fx, owner.address, 5_000_000n);
  await checkStart(staked, { ...ctx(), stakeUsd: 500n });
  // The server quietly charges the stake when you asked for none, or charges another stake: refused.
  await expect(checkStart(staked, ctx())).rejects.toThrow("amount");
  await expect(checkStart(staked, { ...ctx(), stakeUsd: 400n })).rejects.toThrow("amount");
  // Asking for less than the inbox's minimum is refused before anything else.
  await expect(checkStart(validResponse(fx), { ...ctx(), stakeUsd: 50n })).rejects.toThrow("stake_below_terms");
});
