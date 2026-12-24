import assert from "node:assert/strict";
import test from "node:test";
import { shareGraphTree, graphTreeIdentity } from "./graph-render-cache.js";
import { emptyGraph, patchUserNode } from "./graph-core.js";

test("status-only snapshots share tree references and have identical render identity", () => {
  const original = emptyGraph();
  original.nodes.a = { id: "a", type: "Task", auto: {}, user: {}, source: {} };
  const incoming = structuredClone(original);
  incoming.semantic.status = "analyzing";
  incoming.priority.status = "analyzing";
  incoming.replyChecks = { test: {} };
  const { graph, changed } = shareGraphTree(original, incoming);
  assert.equal(changed, false);
  assert.equal(graph.nodes, original.nodes);
  assert.equal(graphTreeIdentity(graph), graphTreeIdentity(original));
  assert.equal(graph.semantic.status, "analyzing");
});

test("node changes, manual parent changes and scope changes invalidate the tree", () => {
  const original = emptyGraph();
  original.nodes.a = { id: "a", type: "Task", auto: {}, user: {}, source: {} };
  for (const mutate of [
    g => { g.nodes.a.user.parentId = "manual"; },
    g => { g.tabToConversation[1] = "open"; },
    g => { g.priority.items.a = { decision: "exclude" }; },
  ]) {
    const incoming = structuredClone(original); mutate(incoming);
    const { graph, changed } = shareGraphTree(original, incoming);
    assert.equal(changed, true);
    assert.notEqual(graphTreeIdentity(graph), graphTreeIdentity(original));
  }
});

test("render identity never reads or serializes graph nodes and edges", () => {
  const graph = emptyGraph();
  graph.nodes = new Proxy({}, { ownKeys() { throw Error("node scan during render"); } });
  graph.edges = new Proxy({}, { ownKeys() { throw Error("edge scan during render"); } });
  for (let i = 0; i < 100; i++) graphTreeIdentity(graph);
});

test("in-place core user edits still invalidate identity through normalized view state", () => {
  const graph = emptyGraph();
  graph.nodes.a = { id: "a", type: "Task", auto: {}, user: {}, source: {} };
  const before = graphTreeIdentity(graph);
  patchUserNode(graph, "a", { waiting: true });
  assert.notEqual(graphTreeIdentity(graph), before);
});

test("Agent lifecycle and title changes invalidate both surfaces without node changes", () => {
  const original = emptyGraph();
  original.agentSessions = {
    "herdr:test": { id: "herdr:test", agent: "codex", open: true, dormant: false, hasTask: true, title: "TEST ONLY" },
  };
  for (const patch of [{ open: false }, { dormant: true }, { hasTask: false }, { title: "Renamed" }]) {
    const incoming = structuredClone(original);
    Object.assign(incoming.agentSessions["herdr:test"], patch);
    const { graph, changed } = shareGraphTree(original, incoming);
    assert.equal(graph.nodes, original.nodes);
    assert.equal(changed, true);
    assert.notEqual(graphTreeIdentity(graph), graphTreeIdentity(original));
  }
});
