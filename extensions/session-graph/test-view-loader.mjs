import assert from "node:assert/strict";
import test from "node:test";
import { createViewLoader, mergeConversationStatistics } from "./view-loader.js";

const turn = () => new Promise(resolve => setImmediate(resolve));

test("notifications cannot supersede first paint and share one trailing read", async () => {
  const finish = [], modes = [], committed = [];
  let active = 0, maxActive = 0;
  const load = createViewLoader(async initial => {
    modes.push(initial);
    maxActive = Math.max(maxActive, ++active);
    const value = await new Promise(resolve => finish.push(resolve));
    active--;
    committed.push(value);
    return value;
  });
  const first = load(true);
  await turn();
  const next = Array.from({ length: 30 }, () => load(true));
  finish[0]("first paint");
  assert.equal(await first, "first paint");
  assert.deepEqual(committed, ["first paint"]);
  await turn();
  assert.deepEqual(modes, [true, true]);
  finish[1]("latest");
  assert.deepEqual(await Promise.all(next), Array(30).fill("latest"));
  assert.equal(maxActive, 1);
});

test("full reads take precedence and callers wait for their queued snapshot", async () => {
  const finish = [], modes = [];
  const load = createViewLoader(initial => {
    modes.push(initial);
    return new Promise(resolve => finish.push(resolve));
  });
  const first = load(true);
  await turn();
  const quick = load(true), full = load(), latest = load(true);
  assert.equal(quick, full);
  assert.equal(full, latest);
  finish[0](1);
  await first;
  await turn();
  assert.deepEqual(modes, [true, false]);
  finish[1](2);
  assert.equal(await full, 2);
});

test("a failed read rejects its callers but does not poison queued refreshes", async () => {
  let fail, count = 0;
  const load = createViewLoader(() => ++count === 1
    ? new Promise((_, reject) => { fail = reject; }) : "recovered");
  const first = load(true);
  await turn();
  const queued = load();
  const rejected = assert.rejects(first, /storage unavailable/);
  fail(Error("storage unavailable"));
  await rejected;
  assert.equal(await queued, "recovered");
  await turn();
  assert.equal(await load(), "recovered");
});

test("late full statistics cannot roll back live presence, titles or bindings", () => {
  const current = { web: { title: "renamed", openTabs: [], binding: { taskId: "new" }, messageCount: 0 },
    fresh: { title: "new source", messageCount: 1 } };
  const incoming = { web: { title: "old", openTabs: [123], binding: { taskId: "old" },
    messageCount: 42, pendingCount: 3 }, removed: { title: "closed source" } };
  const merged = mergeConversationStatistics(current, incoming);
  assert.deepEqual(merged, {
    web: { title: "renamed", openTabs: [], binding: { taskId: "new" }, messageCount: 42, pendingCount: 3 },
    fresh: current.fresh,
  });
  assert.equal(current.web.messageCount, 0);
});

test("history statistics fill unresolved source names without changing live bindings", () => {
  const merged = mergeConversationStatistics({
    source: { title: "会话统计加载中", url: "", binding: { taskId: "current" }, openTabs: [] },
  }, { source: { title: "Archived conversation", url: "https://chatgpt.com/c/TEST_ONLY_history",
    binding: { taskId: "old" }, openTabs: [123] } });
  assert.equal(merged.source.title, "Archived conversation");
  assert.equal(merged.source.url, "https://chatgpt.com/c/TEST_ONLY_history");
  assert.deepEqual(merged.source.binding, { taskId: "current" });
  assert.deepEqual(merged.source.openTabs, []);
});
