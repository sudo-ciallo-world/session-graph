// TEST ONLY: fake tabs/storage, synthetic conversations.
import assert from "node:assert/strict";
import { createKeepAwake, wantsAwake, generatingUpdate, GENERATING_TTL } from "./tab-keep-awake.js";

const url = id => `https://chatgpt.com/c/${id}`;
function fakeTabs(list) {
  const updates = [];
  return {
    updates, list,
    query: async () => list.map(t => ({ ...t })),
    update: async (id, patch) => { updates.push([id, patch]); Object.assign(list.find(t => t.id === id), patch); },
  };
}
function fakeStorage() {
  const data = {};
  return { data, get: async key => ({ [key]: data[key] && structuredClone(data[key]) }),
    set: async obj => Object.assign(data, structuredClone(obj)) };
}

// Decision rules.
assert.equal(wantsAwake({ dismissed: false }, 0), true);
assert.equal(wantsAwake({ dismissed: true }, 0), false);
assert.equal(wantsAwake({ dismissed: false, awaitingBaseline: true }, 0), false);
assert.equal(wantsAwake(undefined, Date.now() + 1000), true);
assert.equal(wantsAwake(undefined, Date.now() - 1000), false);
assert.equal(generatingUpdate([{ role: "user", id: "u1" }]), undefined);
assert.equal(generatingUpdate([{ role: "assistant", id: "a1", streaming: true }], 100), 100 + GENERATING_TTL);
assert.equal(generatingUpdate([{ role: "assistant", id: "a1", streaming: false }]), 0);

// Pending reply locks the tab; handling it unlocks; user's own lock is untouched.
const tabs = fakeTabs([
  { id: 1, url: url("aaaaaaaa-1111-2222-3333-444444444444"), autoDiscardable: true },
  { id: 2, url: url("bbbbbbbb-1111-2222-3333-444444444444"), autoDiscardable: false }, // user locked
  { id: 3, url: url("cccccccc-1111-2222-3333-444444444444"), autoDiscardable: true, discarded: true },
]);
const ids = tabs.list.map(t => t.url.split("/c/")[1]);
let checks = { [ids[0]]: { dismissed: false }, [ids[1]]: { dismissed: false }, [ids[2]]: { dismissed: false } };
const storage = fakeStorage();
const keep = createKeepAwake({ readReplyChecks: async () => checks, tabs, storage });
await keep.sync();
assert.deepEqual(tabs.updates, [[1, { autoDiscardable: false }]], "only the awake, unlocked pending tab is locked");
checks = { [ids[0]]: { dismissed: true }, [ids[1]]: { dismissed: true } };
await keep.sync();
assert.deepEqual(tabs.updates.at(-1), [1, { autoDiscardable: true }]);
assert.equal(tabs.list[1].autoDiscardable, false, "a lock the user set is never released");
assert.equal(tabs.updates.length, 2);

// Generating keeps the tab awake until a completed batch arrives.
await keep.noteMessages(ids[0], [{ role: "assistant", id: "m1", streaming: true }]);
await keep.sync();
assert.equal(tabs.list[0].autoDiscardable, false);
await keep.noteMessages(ids[0], [{ role: "user", id: "u2" }]);
await keep.sync();
assert.equal(tabs.list[0].autoDiscardable, false, "a user-only batch does not end generating");
await keep.noteMessages(ids[0], [{ role: "assistant", id: "m1", streaming: false }]);
await keep.sync();
assert.equal(tabs.list[0].autoDiscardable, true);

// Closed tabs are dropped from the lock list.
checks = { [ids[0]]: { dismissed: false } };
await keep.sync();
tabs.list.splice(0, 1);
await keep.sync();
assert.deepEqual(storage.data["ctg:keep-awake:v1"].locked, {});
console.log("tab-keep-awake: all passed");
