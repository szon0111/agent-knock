import { expect, setDefaultTimeout, test } from "bun:test";
import { PERMIT2_ADDRESS, paymentTarget } from "@agent-knock/shared";
import { harness, startKnock, submittedKnock } from "./harness";

setDefaultTimeout(90_000);

test("a Permit2 stand-in quotes a PermitWitnessTransferFrom to the deposit address, and the flow submits", async () => {
  const h = await harness({ standin: { protocol: "permit2" } });
  try {
    const { res, body } = await startKnock(h);
    expect(res.status).toBe(201);
    expect(body.eip712.primaryType).toBe("PermitWitnessTransferFrom");
    const t = paymentTarget(body.eip712);
    expect(t.kind).toBe("permit2");
    expect(t.verifyingContract).toBe(PERMIT2_ADDRESS);
    expect(t.to.toLowerCase()).toBe(String(body.depositAddress).toLowerCase());
    expect(t.value).toBe(BigInt(body.tokenTotalRaw));
    const s = await submittedKnock(h, "Hello over Permit2");
    expect(s.knockId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(h.standin.calls.some((c) => c.tool === "submit_payment")).toBe(true);
  } finally {
    await h.stop();
  }
});
