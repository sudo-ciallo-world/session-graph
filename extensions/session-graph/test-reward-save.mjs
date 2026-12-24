import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";
import { prepareRewardSave, FOCUSFLOW_KEY, REWARD_COMPLETIONS_KEY } from "./reward-save.js";
import { SAVED_REWARDS_KEY as bank, REWARD_RECORDS_KEY as records, awardRewards, consumeReward } from "./reward-store.js";
import { GRAPH_STORAGE_KEY as graphKey, writeLocal, readLocal } from "./graph-storage.js";

function fixture(user = { waiting: true, manualWaiting: true }) {
  const graph = emptyGraph();
  graph.nodes.task = { id: "task", type: "Task", auto: { title: "TEST ONLY save" }, user };
  return { [graphKey]: graph, [FOCUSFLOW_KEY]: { state: {
    tasks: [{ id: "remote-task", node_id: "task", completed: false, version: 7 }],
  } } };
}

test("save prepares completion, bank, record and durable outbox in one write", () => {
  const stored = fixture();
  const { writes, result } = prepareRewardSave(stored[graphKey], stored, "task");
  assert.deepEqual(Object.keys(writes).sort(), [graphKey, bank, records, REWARD_COMPLETIONS_KEY].sort());
  assert.equal(writes[graphKey].nodes.task.user.status, "resolved");
  assert.notEqual(writes[graphKey].nodes.task.user.waiting, true);
  assert.equal(writes[graphKey].nodes.task.user.manualWaiting, false);
  assert.equal(writes[bank].length, 1);
  assert.deepEqual(result.entry, writes[records].task.entry);
  assert.equal(writes[REWARD_COMPLETIONS_KEY].task.body.version, 7);
  assert.equal(writes[REWARD_COMPLETIONS_KEY].task.body.action, "complete");
  assert.ok(writes[REWARD_COMPLETIONS_KEY].task.body.op_id);
});

test("repeat save and consumed retry never create another credit or completion", () => {
  const stored = fixture();
  Object.assign(stored, prepareRewardSave(stored[graphKey], stored, "task").writes);
  const repeat = prepareRewardSave(stored[graphKey], stored, "task");
  assert.equal(repeat.result.duplicate, true);
  assert.equal(repeat.writes, undefined);
  Object.assign(stored, consumeReward(stored, "task"));
  const consumed = prepareRewardSave(stored[graphKey], stored, "task");
  assert.equal(consumed.result.duplicate, true);
  assert.equal(consumed.result.entry, null);
  assert.equal(consumed.writes, undefined);
  assert.equal(stored[bank].length, 0);
});

test("accepted and resolved tasks clear waiting; invalid or merged nodes cannot earn a credit", () => {
  for (const user of [{ accepted: true, waiting: true }, { status: "resolved", waiting: true }]) {
    const stored = fixture(user);
    const { writes } = prepareRewardSave(stored[graphKey], stored, "task");
    assert.equal(writes[graphKey].nodes.task.user.status, "resolved");
    assert.notEqual(writes[graphKey].nodes.task.user.waiting, true);
  }
  for (const user of [{}, { waiting: true, deleted: true }, { waiting: true, mergedInto: "other" }]) {
    const stored = fixture(user);
    assert.throws(() => prepareRewardSave(stored[graphKey], stored, "task"), /等待任务/);
  }
});

test("a credit issued by acceptance still clears waiting without awarding twice", () => {
  const stored = fixture({ accepted: true, waiting: true, manualWaiting: true });
  Object.assign(stored, awardRewards(stored, [stored[graphKey].nodes.task], "acceptance"));
  const { writes, result } = prepareRewardSave(stored[graphKey], stored, "task");
  assert.equal(result.duplicate, true);
  assert.equal(writes[bank].length, 1);
  assert.equal(writes[records].task.source, "acceptance");
  assert.equal(writes[graphKey].nodes.task.user.status, "resolved");
  assert.notEqual(writes[graphKey].nodes.task.user.waiting, true);
  assert.equal(writes[graphKey].nodes.task.user.manualWaiting, false);
  assert.ok(writes[REWARD_COMPLETIONS_KEY].task);
});

test("storage rejection commits nothing; retry and decoded reload retain the full transaction", async () => {
  const previous = globalThis.chrome, durable = fixture(), writes = [];
  let fail = true;
  globalThis.chrome = { storage: { local: {
    get: async keys => Object.fromEntries(keys.map(key => [key, structuredClone(durable[key])])),
    set: async values => {
      writes.push(Object.keys(values).sort());
      if (fail) throw Error("TEST ONLY storage failure");
      Object.assign(durable, structuredClone(values));
    },
  } } };
  try {
    const original = structuredClone(durable);
    const attempt = () => {
      const snapshot = structuredClone(durable);
      return writeLocal(prepareRewardSave(snapshot[graphKey], snapshot, "task").writes);
    };
    await assert.rejects(attempt(), /storage failure/);
    assert.deepEqual(durable, original);
    fail = false;
    await attempt();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], writes[1]);
    const reloaded = await readLocal([graphKey, bank, records, REWARD_COMPLETIONS_KEY]);
    assert.equal(reloaded[graphKey].nodes.task.user.status, "resolved");
    assert.equal(reloaded[bank].length, 1);
    assert.ok(reloaded[records].task);
    assert.ok(reloaded[REWARD_COMPLETIONS_KEY].task);
  } finally { globalThis.chrome = previous; }
});
