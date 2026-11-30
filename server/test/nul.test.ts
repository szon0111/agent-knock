import { expect, setDefaultTimeout, test } from "bun:test";
import { harness, startKnock } from "./harness";

setDefaultTimeout(60_000);

test("a knock message containing NUL is refused with 400, not 500", async () => {
  const h = await harness();
  try {
    const { res, body } = await startKnock(h, "hello\u0000world");
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_message");
  } finally {
    await h.stop();
  }
});
