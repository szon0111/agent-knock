import { expect, test } from "bun:test";
import { deserializePrepared, serializePrepared, type PreparedPayment } from "../src/hsp/types";

test("serializePrepared keeps the exact JSON of the prepare values (A5)", () => {
  const p: PreparedPayment = {
    eip712: { domain: { name: "T" }, types: {}, primaryType: "X", message: { z: "1", a: "2" } },
    tokenTotalRaw: 1_000_001n,
    quoteExpiresAt: new Date("2026-12-01T00:00:00.000Z"),
    cartHash: "0xabc",
    paymentPayload: { z: 1, a: { y: 2, b: 3 } },
    paymentMandateContents: { q: [1, { w: 2, e: 3 }], a: null },
  };
  const s = serializePrepared(p);
  expect(typeof s).toBe("string");
  const back = deserializePrepared(s);
  expect(back.tokenTotalRaw).toBe(1_000_001n);
  expect(back.quoteExpiresAt.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  expect(JSON.stringify(back.paymentPayload)).toBe('{"z":1,"a":{"y":2,"b":3}}');
  expect(JSON.stringify(back.paymentMandateContents)).toBe('{"q":[1,{"w":2,"e":3}],"a":null}');
  expect(serializePrepared(back)).toBe(s);
});
