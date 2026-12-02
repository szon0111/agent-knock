import { expect, test } from "bun:test";
import { switchOrAdd } from "../src/wallet/switchOrAdd";

test("a successful switch does not add the chain", async () => {
  const calls: string[] = [];
  await switchOrAdd(async () => { calls.push("switch"); }, async () => { calls.push("add"); });
  expect(calls).toEqual(["switch"]);
});

test("a refused switch (Rainbow: 'Chain Id not supported') adds the chain, then switches again", async () => {
  const calls: string[] = [];
  let n = 0;
  await switchOrAdd(
    async () => { calls.push("switch"); if (n++ === 0) throw new Error("Chain Id not supported"); },
    async () => { calls.push("add"); },
  );
  expect(calls).toEqual(["switch", "add", "switch"]);
});

test("if adding fails too, the first error is shown", async () => {
  await expect(switchOrAdd(
    async () => { throw new Error("Chain Id not supported"); },
    async () => { throw new Error("add refused"); },
  )).rejects.toThrow("Chain Id not supported");
});

test("a user who rejects the switch is not asked to add the chain", async () => {
  const calls: string[] = [];
  const rejected = Object.assign(new Error("User rejected the request."), { name: "UserRejectedRequestError" });
  await expect(switchOrAdd(async () => { calls.push("switch"); throw rejected; }, async () => { calls.push("add"); }))
    .rejects.toThrow("User rejected");
  expect(calls).toEqual(["switch"]);
});
