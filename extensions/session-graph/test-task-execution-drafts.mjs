import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph } from "./graph-core.js";
import { fullTaskContext, sameTaskInput } from "./taskquay-core.js";

test("persisted Prompt input ignores object key order but rejects changed materials", () => {
  assert.equal(sameTaskInput({ title: "a", input: { b: 2, a: 1 } },
    { input: { a: 1, b: 2 }, title: "a" }), true);
  assert.equal(sameTaskInput({ title: "a", context: "original" },
    { context: "changed", title: "a" }), false);
});
test("Agent handoff includes all discussion steps and sources beyond the display budget", async () => {
  const graph = emptyGraph(), messages = {};
  const node = (id, type, parentId, refs = []) => ({ id, type, source: {},
    auto: { title: id, summary: "", status: "normal", parentId, messageRefs: refs }, user: {} });
  const ref = id => ({ conversationId: "TEST_ONLY_chat", messageId: id });
  const rootRefs = Array.from({ length: 8 }, (_, i) => ref("root" + i));
  graph.nodes.task = node("task", "Task", null, rootRefs);
  for (let i = 0; i < 30; i++) graph.nodes["step" + i] = node("step" + i, "Conclusion", "task", [ref("m" + i)]);
  graph.nodes.other = node("other", "Task", "task", [ref("must-not-share")]);
  for (const r of [...rootRefs, ...Array.from({ length: 30 }, (_, i) => ref("m" + i))])
    messages[r.messageId] = { source: { role: "assistant", text: "TEST ONLY full original " + r.messageId } };
  const result = await fullTaskContext(graph, "task", async () => ({ messages }), "C:\\work\\demo");
  const context = JSON.parse(result.context);
  assert.equal(context.graphContext.nodes.length, 31);
  assert.equal(context.sources.length, 38);
  assert.ok(result.context.includes("full original root7"));
  assert.ok(result.context.includes("full original m29"));
  assert.equal(result.context.includes("must-not-share"), false);
});
