import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("reward balance polling skips hidden views, resumes, serializes and disposes", async () => {
  let tick, visibility, calls = 0, resolve, reject, removed = 0, cleared = 0;
  const element = { classList: { toggle() {} }, replaceChildren() {} };
  const root = { isConnected: true, querySelector: () => element };
  const document = {
    hidden: true,
    addEventListener(name, handler) { visibility = handler; },
    removeEventListener(name, handler) { assert.equal(handler, visibility); removed++; },
  };
  const context = vm.createContext({
    document, Set, Map, Number, Object, Infinity,
    SAVED_REWARDS_KEY: "saved", REWARD_RECORDS_KEY: "records",
    savedRewards: value => value || [],
    rewardExchangePreview: () => ({ units: 0, ready: true }),
    formatMinutes: String,
    setInterval(handler, delay) { assert.equal(delay, 30000); tick = handler; return 1; },
    clearInterval(id) { assert.equal(id, 1); cleared++; },
    chrome: {
      storage: {
        local: { get: async () => ({}) },
        onChanged: { addListener() {}, removeListener() { removed++; } },
      },
      runtime: {
        sendMessage(message) {
          assert.equal(message.automatic, true);
          calls++;
          return new Promise((yes, no) => { resolve = yes; reject = no; });
        },
      },
    },
  });
  const source = readFileSync(new URL("./reward-queue.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?$/gm, "").replace("export function", "function");
  vm.runInContext(source, context);
  context.installRewardQueue({ root, toast() {} });
  tick();
  assert.equal(calls, 0);
  document.hidden = false;
  visibility();
  assert.equal(calls, 1);
  tick();
  assert.equal(calls, 1);
  resolve({});
  await new Promise(setImmediate);
  tick();
  assert.equal(calls, 2);
  reject(new Error("offline"));
  await new Promise(setImmediate);
  tick();
  assert.equal(calls, 3);
  resolve({});
  await new Promise(setImmediate);
  document.hidden = true;
  tick();
  assert.equal(calls, 3);
  root.isConnected = false;
  tick();
  assert.equal(cleared, 1);
  assert.equal(removed, 2);
});
