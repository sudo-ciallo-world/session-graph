import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, createTaskProjectionIndex, nodeEstimateSnapshot, patchUserNode } from "./graph-core.js";
import { createNodeEstimateReader, shareGraphTree } from "./graph-render-cache.js";
import { graphTaskPayloads } from "./focusflow-bridge.js";
import { buildFocusFlowContext } from "./focusflow-handoff.js";

function fixture(count = 3) {
  const graph = emptyGraph();
  for (let p = 0; p < count; p++) {
    const id = `p${p}`, conversationId = `TEST_ONLY_chat_${p}`;
    graph.nodes[id] = { id, type: "Project", auto: { title: id, order: p }, user: {} };
    graph.tabToConversation[p + 1] = conversationId;
    graph.bindings[conversationId] = { projectId: id };
    for (let t = 0; t < 11; t++) {
      const taskId = `${id}t${t}`;
      graph.nodes[taskId] = { id: taskId, type: "Task",
        auto: { title: taskId, parentId: id, messageRefs: [{ conversationId, messageId: taskId }] },
        user: { estimatedMinutesP50: 20, estimatedMinutesP80: 30 } };
      graph.priority.orderedTaskIds.push(taskId);
    }
  }
  return graph;
}

test("indexed estimates and contexts preserve waiting, hidden, accepted and manual estimate semantics", () => {
  const graph = fixture();
  graph.nodes.p0t0.user.waiting = true;
  graph.nodes.p0t1.user.accepted = true;
  graph.nodes.p0t2.user.deleted = true;
  graph.nodes.p0t3.user.status = "resolved";
  graph.nodes.p1.user.estimatedMinutesP50 = 60;
  graph.nodes.p1.user.estimatedMinutesP80 = 90;
  const index = createTaskProjectionIndex(graph);
  for (const node of Object.values(graph.nodes))
    assert.deepEqual(nodeEstimateSnapshot(graph, node, index), nodeEstimateSnapshot(graph, node));
  for (const payload of graphTaskPayloads(graph)) {
    const context = buildFocusFlowContext(graph, payload.node_id);
    for (const key of ["nodes", "parents", "title", "summary"]) assert.deepEqual(payload[key], context[key]);
  }
});

test("estimate reader invalidates after core edits, parent changes and closed conversations", () => {
  let graph = fixture(), read = createNodeEstimateReader();
  assert.equal(read(graph, graph.nodes.p0).estimatedMinutesP50, 220);
  const same = shareGraphTree(graph, structuredClone(graph)).graph;
  assert.equal(read(same, same.nodes.p0), read(graph, graph.nodes.p0));
  graph = patchUserNode(graph, "p0t0", { estimatedMinutesP50: 60, estimatedMinutesP80: 90 });
  assert.equal(read(graph, graph.nodes.p0).estimatedMinutesP50, 260);
  graph = patchUserNode(graph, "p0t0", { parentId: "p1" });
  assert.equal(read(graph, graph.nodes.p0).estimatedMinutesP50, 200);
  assert.equal(read(graph, graph.nodes.p1).estimatedMinutesP50, 280);
  graph = { ...graph, tabToConversation: {} };
  assert.equal(read(graph, graph.nodes.p1).estimatedMinutesP50, 0);
});

test("projection indices are local to each call, including in-place route and ancestry changes", () => {
  const graph = fixture();
  assert.equal(graphTaskPayloads(graph).find(p => p.node_id === "p0").estimated_minutes_p50, 220);
  graph.nodes.p0t0.user.executionRoute = "agent";
  graph.nodes.p0t0.user.executionPhase = "queued";
  assert.equal(graphTaskPayloads(graph).find(p => p.node_id === "p0").estimated_minutes_p50, 200);
  graph.nodes.p0t1.user.parentId = "p1";
  assert.equal(graphTaskPayloads(graph).find(p => p.node_id === "p0").estimated_minutes_p50, 180);
  graph.nodes.p1.user.parentId = "p2";
  graph.nodes.p2.user.parentId = "p1";
  assert.doesNotThrow(() => graphTaskPayloads(graph));
});

test("1200-node projection and card estimates use bounded full-map scans", () => {
  const graph = fixture(100);
  let scans = 0;
  graph.nodes = new Proxy(graph.nodes, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
  const payloads = graphTaskPayloads(graph);
  assert.equal(payloads.length, 100);
  assert.ok(scans < 20, `projection scanned all nodes ${scans} times`);
  scans = 0;
  const read = createNodeEstimateReader();
  for (let p = 0; p < 100; p++) assert.equal(read(graph, graph.nodes[`p${p}`]).estimatedMinutesP50, 220);
  assert.ok(scans < 10, `cards scanned all nodes ${scans} times`);
});
