import test from "node:test";
import assert from "node:assert/strict";
import {
  emptyGraph, createUserNode, mergeUserNodes, patchUserNode, effectiveParentId,
  isActionableTask, nextActionableTaskId, createRelationCandidateValidator, validateNodePatch,
} from "./graph-core.js";
import { focusedTaskPayload, graphTaskPayloads } from "./focusflow-bridge.js";
import { closeConversationTasks } from "./task-lifecycle.js";
import { createOptimisticEdits } from "./optimistic-edits.js";

function fixture() {
  const graph = emptyGraph();
  for (const id of ["a", "b", "c"]) {
    const result = createUserNode(graph, { type: "Task", title: "TEST ONLY " + id });
    graph.nodes[id] = { ...graph.nodes[result.nodeId], id };
    delete graph.nodes[result.nodeId];
    graph.nodes[id].auto.messageRefs = [{ conversationId: id, messageId: "m" }];
    graph.tabToConversation[id] = id;
    graph.bindings[id] = { taskId: id };
  }
  graph.priority.orderedTaskIds = ["a", "b", "c"];
  return graph;
}

test("manual merge retains children, edge evidence, focus and reply ownership", () => {
  const graph = fixture();
  const child = createUserNode(graph, { type: "Conclusion", title: "TEST ONLY child", parentId: "a" });
  graph.edges.proof = { id: "proof", from: "a", to: "c", type: "supports",
    auto: { messageRefs: [{ conversationId: "a", messageId: "proof" }] }, user: { locked: true } };
  graph.view.userFocusNodeId = "a";
  graph.view.autoFocusNodeId = "a";
  graph.replyChecks = { a: { taskId: "a", messageId: "reply" } };
  const original = structuredClone(graph.nodes.a);
  mergeUserNodes(graph, "a", "b");
  assert.equal(effectiveParentId(graph.nodes[child.nodeId]), "b");
  assert.equal(graph.edges.proof.from, "b");
  assert.deepEqual(graph.edges.proof.auto.messageRefs, [{ conversationId: "a", messageId: "proof" }]);
  assert.equal(graph.edges.proof.user.locked, true);
  assert.equal(graph.view.userFocusNodeId, "b");
  assert.equal(graph.view.autoFocusNodeId, "b");
  assert.equal(graph.replyChecks.a.taskId, "b");
  assert.deepEqual(graph.priority.orderedTaskIds, ["b", "c"]);
  assert.equal(graph.bindings.a.taskId, "b");
  assert.deepEqual(graph.nodes.a.auto, original.auto);
  assert.equal(focusedTaskPayload(graph).node_id, "b");
});

test("invalid and ancestor merges reject before altering tasks", () => {
  for (const kind of ["ancestor", "hidden", "type"]) {
    const graph = fixture();
    if (kind === "ancestor") patchUserNode(graph, "b", { parentId: "a" });
    if (kind === "hidden") graph.nodes.b.user.deleted = true;
    if (kind === "type") graph.nodes.b.user.type = "Project";
    const before = JSON.stringify(graph);
    assert.throws(() => mergeUserNodes(graph, "a", "b"));
    assert.equal(JSON.stringify(graph), before);
  }
});

test("dependencies persist as directed edges and block focus until accepted", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b", "b"] });
  const edges = Object.values(graph.edges).filter(e => e.type === "depends_on");
  assert.equal(edges.length, 1);
  assert.equal(edges[0].from, "a");
  assert.equal(edges[0].to, "b");
  assert.equal(edges[0].user.locked, true);
  assert.equal(isActionableTask(graph, graph.nodes.a), false);
  assert.equal(nextActionableTaskId(graph), "b");
  graph.view.userFocusNodeId = "a";
  assert.equal(focusedTaskPayload(graph).node_id, "b");
  const blocked = graphTaskPayloads(graph).find(t => t.node_id === "a");
  assert.equal(blocked.dependency_blocked, true);
  assert.deepEqual(blocked.blocking_dependencies.map(t => t.node_id), ["b"]);
  patchUserNode(graph, "b", { accepted: true });
  assert.equal(isActionableTask(graph, graph.nodes.a), true);
  assert.equal(focusedTaskPayload(graph).node_id, "a");
  patchUserNode(graph, "a", { dependsOn: [] });
  assert.equal(Object.values(graph.edges).filter(e => e.type === "depends_on").length, 0);
});

test("cycles, missing targets and merge-induced dependency cycles are atomic", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  patchUserNode(graph, "b", { dependsOn: ["c"] });
  for (const patch of [{ dependsOn: ["a"] }, { dependsOn: ["missing"] }]) {
    const before = JSON.stringify(graph);
    assert.throws(() => patchUserNode(graph, "c", { title: "must not change", ...patch }));
    assert.equal(JSON.stringify(graph), before);
  }
  const before = JSON.stringify(graph);
  assert.throws(() => mergeUserNodes(graph, "a", "c"));
  assert.equal(JSON.stringify(graph), before);
});

test("merging a prerequisite retargets its edges without moving unrelated manual structure", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  patchUserNode(graph, "c", { order: 17 });
  mergeUserNodes(graph, "b", "c");
  const edge = Object.values(graph.edges).find(e => e.type === "depends_on");
  assert.equal(edge.to, "c");
  assert.equal(graph.nodes.c.user.order, 17);
  assert.equal(isActionableTask(graph, graph.nodes.a), false);
});

test("automatic resolution does not accept prerequisites; hidden predecessors remain blocked", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  graph.nodes.b.auto.status = "resolved";
  assert.equal(isActionableTask(graph, graph.nodes.a), false);
  graph.nodes.b.user.deleted = true;
  assert.equal(isActionableTask(graph, graph.nodes.a), false);
});

test("a parent move cannot turn a dependency into an ancestor deadlock", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  const before = JSON.stringify(graph);
  assert.throws(() => patchUserNode(graph, "b", { parentId: "a" }));
  assert.equal(JSON.stringify(graph), before);
});

test("merge keeps the target priority slot and every conversation reference", () => {
  const graph = fixture();
  graph.priority.orderedTaskIds = ["a", "c", "b"];
  graph.priority.excludedTaskIds = ["a"];
  graph.nodes.a.auto.messageRefs = Array.from({ length: 8 }, (_, i) => ({
    conversationId: "source-" + i, messageId: "message-" + i,
  }));
  mergeUserNodes(graph, "a", "b");
  assert.deepEqual(graph.priority.orderedTaskIds, ["c", "b"]);
  assert.deepEqual(graph.priority.excludedTaskIds, []);
  assert.equal(focusedTaskPayload(graph).nodes[0].message_refs.length >= 1, true);
  graph.view.userFocusNodeId = "b";
  assert.equal(focusedTaskPayload(graph).nodes[0].message_refs.length, 9);
});

test("blocked Inbox and closed-tab manual focus remain synced, not hidden tombstones", () => {
  const graph = fixture();
  graph.tabToConversation = {};
  graph.nodes.a.source = { createdBy: "inbox", inboxId: "a" };
  graph.view.userFocusNodeId = "c";
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  patchUserNode(graph, "c", { dependsOn: ["b"] });
  const payloads = graphTaskPayloads(graph);
  for (const id of ["a", "c"]) {
    const task = payloads.find(value => value.node_id === id);
    assert.ok(task);
    assert.equal(task.hidden, false);
    assert.equal(task.waiting, false);
    assert.equal(task.dependency_blocked, true);
  }
});

test("ordinary GPT close does not falsely unlock a prerequisite", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  closeConversationTasks(graph, "b", new Set(["a", "c"]));
  assert.equal(graph.nodes.b.user.completionReason, undefined);
  assert.equal(isActionableTask(graph, graph.nodes.a), false);
});

test("failed dependency save restores local edges and retains the edit draft", async () => {
  const graph = fixture();
  const state = { graph, editingNodeId: "a" };
  const draft = { title: "TEST ONLY preserved draft", dependsOn: ["b"] };
  const edits = createOptimisticEdits({
    state, render() {}, toast() {}, request: async () => { throw Error("TEST ONLY offline"); },
  });
  await edits.save("a", draft, draft);
  assert.equal(Object.values(state.graph.edges).filter(edge => edge.type === "depends_on").length, 0);
  assert.equal(state.graph.nodes.a.user.title, "TEST ONLY a");
  assert.equal(state.editingNodeId, "a");
  assert.deepEqual(edits.draft("a"), draft);
});

test("combined type, parent and dependencies validate the final state atomically", () => {
  const graph = fixture();
  for (const patch of [
    { title: "must not leak", parentId: "b", dependsOn: ["b"] },
    { title: "must not leak", type: "Question", dependsOn: ["b"] },
    { title: "must not leak", parentId: "missing" },
    { title: "must not leak", estimatedMinutesP50: 120, estimatedMinutesP80: 30 },
    { title: "must not leak", executionRoute: "invalid" },
    { title: "must not leak", order: "invalid" },
  ]) {
    const before = structuredClone(graph);
    assert.throws(() => patchUserNode(graph, "a", patch));
    assert.deepEqual(graph, before);
  }
  graph.nodes.b.user.deleted = true;
  const before = structuredClone(graph);
  assert.throws(() => patchUserNode(graph, "a", { title: "must not leak", parentId: "b" }));
  assert.deepEqual(graph, before);
});
test("removing dependencies and changing type together is valid; changing an incoming target is not", () => {
  const graph = fixture();
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  patchUserNode(graph, "a", { type: "Question", dependsOn: [] });
  assert.equal(graph.nodes.a.user.type, "Question");
  patchUserNode(graph, "c", { dependsOn: ["b"] });
  const before = structuredClone(graph);
  assert.throws(() => patchUserNode(graph, "b", { type: "Question" }));
  assert.deepEqual(graph, before);
});
test("valid ancestors remain parents; historical invalid relations do not block unrelated edits", () => {
  const graph = fixture();
  patchUserNode(graph, "b", { parentId: "a" }); patchUserNode(graph, "c", { parentId: "b" });
  patchUserNode(graph, "c", { parentId: "a" });
  assert.equal(effectiveParentId(graph.nodes.c), "a");
  graph.edges.legacy = { id: "legacy", type: "depends_on", from: "a", to: "missing" };
  patchUserNode(graph, "b", { title: "unrelated" });
  patchUserNode(graph, "a", { summary: "still editable" });
  assert.equal(graph.nodes.b.user.title, "unrelated");
  assert.equal(graph.nodes.a.user.summary, "still editable");
});
test("merge validates ancestry after child migration, without any partial mutation", () => {
  const graph = fixture();
  patchUserNode(graph, "c", { parentId: "a" });
  patchUserNode(graph, "b", { dependsOn: ["c"] });
  const before = structuredClone(graph);
  assert.throws(() => mergeUserNodes(graph, "a", "b"), /父子任务/);
  assert.deepEqual(graph, before);
});
test("selector index matches final relationship rules and handles 5000 candidates without graph copies", () => {
  const graph = fixture();
  patchUserNode(graph, "b", { parentId: "a" });
  const parentReason = createRelationCandidateValidator(graph, "b", {}, "parent");
  assert.equal(parentReason("a"), ""); assert.ok(parentReason("b"));
  const dependencyReason = createRelationCandidateValidator(graph, "b", {}, "dependency");
  assert.match(dependencyReason("a"), /父子/); assert.equal(dependencyReason("c"), "");
  graph.nodes.b.user.parentId = null;
  patchUserNode(graph, "a", { dependsOn: ["b"] });
  assert.match(createRelationCandidateValidator(graph, "b", {}, "dependency")("a"), /循环/);
  for (let index = 0; index < 5000; index++) graph.nodes["bulk" + index] = {
    id: "bulk" + index, type: "Task", auto: { title: "TEST ONLY " + index }, user: {} };
  const started = performance.now(), reason = createRelationCandidateValidator(graph, "a", {}, "parent");
  for (const node of Object.values(graph.nodes)) reason(node.id);
  assert.ok(performance.now() - started < 1000, "candidate index must remain bounded work");
});
