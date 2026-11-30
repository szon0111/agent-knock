import { describe, expect, test } from "bun:test";
import { delegateAccount, deriveDelegateKey } from "../src/owners/delegate";

const MASTER = `0x${"11".repeat(32)}` as const;
const OWNER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

describe("delegate keys (spec 4.5)", () => {
  test("fixed vector: HKDF-SHA256, info 'agent-knock/delegate/v1' || owner bytes", () => {
    expect(deriveDelegateKey(MASTER, OWNER)).toBe("0x0e663971e600d4f73d514726e9f9defdd1b800112d522436ed572b31573228cd");
    expect(delegateAccount(MASTER, OWNER).address).toBe("0xf8Bb8DB8651D00f6Fc5B3510106FC666a58124CB");
  });

  test("the owner's checksum does not matter; other owners and other masters give other keys", () => {
    expect(deriveDelegateKey(MASTER, OWNER.toLowerCase() as `0x${string}`)).toBe(deriveDelegateKey(MASTER, OWNER));
    expect(deriveDelegateKey(MASTER, "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC")).not.toBe(deriveDelegateKey(MASTER, OWNER));
    expect(deriveDelegateKey(`0x${"22".repeat(32)}`, OWNER)).not.toBe(deriveDelegateKey(MASTER, OWNER));
  });
});
