import { expect, setDefaultTimeout, test } from "bun:test";
import { DEFAULT_CAP_PCT, DEFAULT_MAX_AUTH_LIFETIME_S, DEFAULT_MAX_AUTH_PAST_QUOTE_S } from "../../agents/sender/src/checks";
import { createApp } from "../src/app";
import { AUTH_LIFETIME_S, AUTH_PAST_QUOTE_S, QUOTE_CAP_PCT, renderKnockMd } from "../src/knockmd";
import { harness } from "./harness";

setDefaultTimeout(60_000);

const cfg = {
  termsChainId: 177, termsContract: "0x1111111111111111111111111111111111111111" as const, termsRpcUrl: "https://mainnet.hsk.xyz",
  paymentRpcUrl: "https://pay.example", paymentChainId: 4242, paymentContract: "0x2222222222222222222222222222222222222222" as const,
  token: "0x3333333333333333333333333333333333333333" as const, decimals: 6, protocol: "eip3009", hspMode: "live" as const, ready: true, notReadyReason: null,
};

test("renders every value from the config, and both transports", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  for (const v of ["4242", "177", cfg.paymentContract, cfg.termsContract, cfg.token, "https://knock.example/mcp", "https://knock.example/i/"]) {
    expect(md).toContain(v);
  }
  for (const t of ["get_terms", "start_knock", "finalize_knock", "submit_knock", "requote_knock", "knock_status"]) expect(md).toContain(t);
  for (const s of ["created", "quoted", "finalized", "submitted", "held", "replied", "junked", "expired", "failed", "refunded_short"]) {
    expect(md).toContain(`\`${s}\``);
  }
  expect(md).toContain("MAX_AUTH_PAST_QUOTE_S");
  expect(md).toContain("requote_required");
  expect(md).not.toContain("133"); // no hard-coded network
});

test("the authorization bounds and the quote cap in knock.md equal the sender's defaults", () => {
  expect(AUTH_PAST_QUOTE_S).toBe(DEFAULT_MAX_AUTH_PAST_QUOTE_S);
  expect(AUTH_LIFETIME_S).toBe(DEFAULT_MAX_AUTH_LIFETIME_S);
  expect(QUOTE_CAP_PCT).toBe(DEFAULT_CAP_PCT);
});

test("C2: rule 1 checks the pinned token (verifyingContract) and the 10% quote cap", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  const rule1 = md.slice(md.indexOf("1. **Check before you sign.**"), md.indexOf("2. **Ask before you sign"));
  expect(rule1).toContain("verifyingContract");
  expect(rule1).toContain("pinned token");
  expect(rule1).toContain(`more than ${QUOTE_CAP_PCT}% above the deposit`);
});

test("not ready, or no runtime: a notice, never a 500", async () => {
  expect(renderKnockMd({ ...cfg, ready: false, paymentChainId: null, token: null }, "https://k.example", "hsp_unreachable"))
    .toContain("not ready (hsp_unreachable)");
  const res = await createApp({ startupReason: "no_durable_database" }).request("/knock.md");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/markdown");
  expect(await res.text()).toContain("not ready (no_durable_database)");
});

test("GET /knock.md on a ready server shows the stand-in chain and the HSP mode", async () => {
  const h = await harness();
  try {
    const res = await h.request("/knock.md");
    expect(res.status).toBe(200);
    const md = await res.text();
    expect(md).toContain(h.fx.bond);
    expect(md).toContain(String(h.anvil.chainId));
    expect(md).toContain("stand-in");
  } finally {
    await h.stop();
  }
});

test("knock.md gives a fresh agent the contract signatures, the requote request and the amount conversion", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  expect(md).toContain("knockIdOf(address owner, address payer, address token, uint256 amount, uint64 replyWindow, bytes32 messageHash, bytes32 nonce) returns (bytes32)");
  expect(md).toContain("depositAddress(bytes32 knockId) returns (address)");
  expect(md).toContain("POST https://knock.example/knocks/{knockId}/requote");
  expect(md).toContain("amount = cents × 10^(decimals − 2)");
  expect(md).toContain("## The stake (optional)");
  // The knock inputs are checked against the start response, not as EIP-712 fields.
  const rule1 = md.slice(md.indexOf("1. **Check before you sign.**"), md.indexOf("2. **Ask before you sign"));
  const eip712Part = rule1.slice(rule1.indexOf("Then check the EIP-712 data itself"));
  expect(eip712Part).not.toContain("messageHash");
});

test("knock.md explains Permit2: canonical address, witness.to, deadline, approval", () => {
  const md = renderKnockMd(null, "https://x.example", "starting");
  expect(md).toContain("PermitWitnessTransferFrom");
  expect(md).toContain("0x000000000022D473030F116dDEE9F6B43aC78BA3");
  expect(md).toContain("witness.to");
  expect(md).toContain("deadline");
  // Amendment D1: the spender is pinned, never only shown.
  expect(md).toContain("the spender must equal the Permit2 spender pinned in the project README; refuse otherwise");
  expect(md).not.toContain("show it to your user");
});

test("knock.md gives the termsOf ABI, the terms chain, contract and RPC, and the compare-terms rule", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  expect(md).toContain("termsOf(address owner) view returns (uint64 amountUsd, uint64 replyWindow, bool active)");
  expect(md).toContain(cfg.termsRpcUrl);
  const rule = md.slice(md.indexOf("**Check the terms on-chain"));
  expect(rule.length).toBeGreaterThan(0);
  expect(md).toContain("**Check the terms on-chain before you start.**");
  expect(rule).toContain("termsOf");
  expect(rule).toContain("terms chain");
  expect(rule).toContain("Stop on a mismatch");
});

test("knock.md says what to do when the token has no authorizationState, as the sample sender does", () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  expect(md).toContain("authorizationState(address authorizer, bytes32 nonce) view returns (bool)");
  const part = md.slice(md.indexOf("**If the token does not expose `authorizationState`**"));
  expect(md).toContain("**If the token does not expose `authorizationState`**");
  expect(part).toContain("more than 60 seconds past the old `validBefore`");
  expect(part).toContain("never hold two live authorizations");
  expect(part).toContain("The sample sender follows this rule");
  // Fail closed: an RPC failure is not "no authorizationState".
  expect(part).toContain("cannot be read");
});

test("the MCP tool rules cover the on-chain terms check and a token without authorizationState", async () => {
  const { SENDER_RULES } = await import("../src/mcp/sender");
  expect(SENDER_RULES).toContain("termsOf");
  expect(SENDER_RULES).toContain("authorizationState");
  expect(SENDER_RULES).toContain("more than 60 seconds past the old validBefore");
});

test("server-supplied RPCs are labelled untrusted, and every on-chain check uses your own or a README-pinned RPC", async () => {
  const md = renderKnockMd(cfg, "https://knock.example");
  const termsRow = md.split("\n").find((l) => l.includes(cfg.termsRpcUrl))!;
  const payRow = md.split("\n").find((l) => l.includes(cfg.paymentRpcUrl))!;
  expect(termsRow).toContain("untrusted");
  expect(payRow).toContain("untrusted");
  expect(md).toContain("**Use your own RPC for every check.**");
  const rule = md.slice(md.indexOf("**Use your own RPC for every check.**"));
  expect(rule).toContain("pinned in the project README");
  expect(rule).toContain("never one supplied by this server");
  expect(rule).toContain("eth_chainId");
  const { SENDER_RULES } = await import("../src/mcp/sender");
  expect(SENDER_RULES).toContain("never an RPC supplied by this server");
  expect(SENDER_RULES).toContain("eth_chainId");
});
