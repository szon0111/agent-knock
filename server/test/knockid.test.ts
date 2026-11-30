import { expect, setDefaultTimeout, test } from "bun:test";
import { bearer, harness, knockRow, signIn, signQuote, startKnock, json } from "./harness";

setDefaultTimeout(90_000);

test("non-hex knock IDs get 400 invalid_knock_id; uppercase hex finds the knock", async () => {
  const h = await harness();
  try {
    for (const bad of ["not-hex", "0x1234", `0x${"zz".repeat(32)}`, "%00"]) {
      const res = await h.app.request(`/knocks/${bad}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_knock_id");
    }
    const { body } = await startKnock(h);
    const upper = `0x${String(body.knockId).slice(2).toUpperCase()}`;
    const res = await h.app.request(`/knocks/${upper}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { knockId: string }).knockId).toBe(body.knockId);
    const junk = await h.app.request("/knocks/not-hex/junk", json({ signature: "0x00" }, await signIn(h)));
    expect(junk.status).toBe(400);
  } finally {
    await h.stop();
  }
});

test("finalize and submit through an uppercase knock ID move the stored knock", async () => {
  const h = await harness();
  try {
    const { body } = await startKnock(h);
    const upper = `0x${String(body.knockId).slice(2).toUpperCase()}`;
    const fin = await h.app.request(`/knocks/${upper}/finalize`, json({ signature: await signQuote(h, body) }, bearer(body.knockToken)));
    expect(fin.status).toBe(200);
    expect(((await fin.json()) as { knockId: string }).knockId).toBe(body.knockId);
    expect((await knockRow(h, body.knockId)).state).toBe("finalized");
    const sub = await h.app.request(`/knocks/${upper}/submit`, json({}, bearer(body.knockToken)));
    expect(sub.status).toBe(200);
    expect((await knockRow(h, body.knockId)).state).toBe("submitted");
  } finally {
    await h.stop();
  }
});
