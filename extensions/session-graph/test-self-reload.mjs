// TEST ONLY: mocked chrome storage and fetch.
import test from "node:test";
import assert from "node:assert/strict";

function mockChrome() {
  const session = {}, local = {};
  const area = store => ({ get: async k => ({ [k]: store[k] }), set: async v => Object.assign(store, v) });
  globalThis.chrome = { runtime: { getURL: p => `chrome-extension://x/${p}` },
    storage: { session: area(session), local: area(local) } };
  return { session, local };
}
const { checkSelfReload, APPLIED_KEY } = await import("./self-reload.js");
const fileWith = value => async () => ({ ok: true, text: async () => value });

test("first check records baseline and proof, later change reloads once", async () => {
  const { local } = mockChrome();
  let reloads = 0;
  const reload = () => { reloads += 1; };
  assert.equal(await checkSelfReload({ fetchImpl: fileWith("A\n"), reload }), false);
  assert.equal(local[APPLIED_KEY].token, "A");
  assert.equal(await checkSelfReload({ fetchImpl: fileWith("A"), reload }), false);
  assert.equal(await checkSelfReload({ fetchImpl: fileWith("B"), reload }), true);
  assert.equal(reloads, 1);
});

test("missing token file never reloads", async () => {
  mockChrome();
  let reloads = 0;
  const missing = async () => ({ ok: false });
  await checkSelfReload({ fetchImpl: missing, reload: () => { reloads += 1; } });
  await checkSelfReload({ fetchImpl: async () => { throw new Error("TEST ONLY"); }, reload: () => { reloads += 1; } });
  assert.equal(reloads, 0);
});
