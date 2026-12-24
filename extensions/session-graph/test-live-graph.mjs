import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, normalizeGraph } from "./graph-core.js";
import { liveGraph } from "./live-graph.js";

const node = (id, type, parentId, conversationId) => ({
  id, type, user: {}, auto: { title: `TEST ${id}`, parentId, status: "normal",
    messageRefs: conversationId ? [{ conversationId, messageId: `m-${id}` }] : [] },
});

test("everyday view keeps open chats and the task skeleton, drops closed-chat reasoning", () => {
  const graph = normalizeGraph({ ...emptyGraph(), tabToConversation: { 1: "TEST-open" }, nodes: {
    openTask: node("openTask", "Task", null, "TEST-open"),
    openQ: node("openQ", "Question", "openTask", "TEST-open"),
    oldTask: node("oldTask", "Task", null, "TEST-closed"),
    oldQ: node("oldQ", "Question", "oldTask", "TEST-closed"),
    oldC: node("oldC", "Conclusion", "oldQ", "TEST-closed"),
  }, edges: {
    a: { from: "openQ", to: "openTask", type: "relates_to" },
    b: { from: "oldC", to: "openQ", type: "relates_to" },
  } });
  const live = liveGraph(graph);
  assert.deepEqual(Object.keys(live.nodes).sort(), ["oldTask", "openQ", "openTask"]);
  assert.deepEqual(Object.keys(live.edges), ["a"], "edges to dropped cards go too");
  assert.equal(Object.keys(graph.nodes).length, 5, "the stored graph is not touched");
  assert.ok(liveGraph(graph, { keepIds: ["oldQ"] }).nodes.oldC, "a selected card keeps its branch");
});
