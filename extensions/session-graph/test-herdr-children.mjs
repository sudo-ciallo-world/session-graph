import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyGraph, isNodeHidden, effectiveParentId } from "./graph-core.js";
import { hydrateAgentSession, childAgentConversationIds, purgeChildAgentSessions,
  hasChildAgentTraces } from "./herdr-source.js";
import { installHerdrSources } from "./herdr-source-bridge.js";

const parent = { id: "herdr:claude:PARENT", agent: "claude", sessionId: "PARENT", paneId: "T:p1",
  terminalId: "t1", title: "TEST parent", state: "idle", dormant: false, parentSessionId: "" };
const child = { id: "herdr:codex:CHILD", agent: "codex", sessionId: "CHILD", paneId: "T:p2",
  terminalId: "t2", title: "TEST child", state: "idle", dormant: false, parentSessionId: "PARENT" };

test("child-only cards are deleted, mixed cards keep parent refs, closed history stays", () => {
  const graph = emptyGraph();
  hydrateAgentSession(graph, parent, [{ id: "pu", role: "user", text: "parent task" }]);
  const { nodeId: childTask } = hydrateAgentSession(graph, child, [{ id: "cu", role: "user", text: "child task" }]);
  graph.nodes.project = { id: "project", type: "Project", auto: { title: "P", status: "normal", parentId: null,
    order: 9, messageRefs: [{ conversationId: parent.id, messageId: "pu" }, { conversationId: child.id, messageId: "cu" }] }, user: {} };
  graph.nodes.next = { id: "next", type: "Task", auto: { title: "child-only next action", status: "normal",
    parentId: "project", order: 10, messageRefs: [{ conversationId: child.id, messageId: "cu" }] }, user: {} };
  graph.nodes.step = { id: "step", type: "Step", auto: { title: "manual step", status: "normal",
    parentId: "next", order: 11, messageRefs: [] }, user: {} };
  graph.nodes.done = { id: "done", type: "Task", auto: { title: "old accepted", status: "resolved",
    parentId: null, order: 12, messageRefs: [{ conversationId: child.id, messageId: "old" }] }, user: { accepted: true } };

  const ids = childAgentConversationIds(graph);
  assert.deepEqual([...ids], [child.id]);
  const result = purgeChildAgentSessions(graph, ids);
  assert.deepEqual(result.removed, [child.id]);
  assert.deepEqual(result.deleted.sort(), [childTask, "next"].sort());
  assert.equal(graph.agentSessions[child.id], undefined);
  assert.equal(graph.bindings[child.id], undefined);
  assert.ok(!graph.conversationIds.includes(child.id));
  assert.ok(graph.agentSessions[parent.id]);
  assert.ok(isNodeHidden(graph.nodes.next));
  assert.equal(graph.nodes.next.user.deletedReason, "herdr_child_agent");
  assert.equal(isNodeHidden(graph.nodes.project), false);
  assert.deepEqual(graph.nodes.project.auto.messageRefs.map(r => r.conversationId), [parent.id]);
  assert.equal(effectiveParentId(graph.nodes.step), "project", "manual step is promoted, not lost");
  assert.equal(isNodeHidden(graph.nodes.done), false, "closed history is not rewritten");
  assert.equal(graph.nodes.done.auto.messageRefs.length, 0);
  assert.equal(hasChildAgentTraces(graph, ids), false);
  const again = purgeChildAgentSessions(graph, ids);
  assert.deepEqual([again.removed.length, again.deleted.length, again.stripped], [0, 0, 0]);
});

test("the bridge never lists or reads child sessions and hands their ids to the purge", async () => {
  const listeners = [];
  globalThis.chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    runtime: { onStartup: { addListener() {} }, onMessage: { addListener: fn => listeners.push(fn) },
      id: "x", getURL: path => "chrome-extension://x/" + path },
  };
  const reads = [], purged = [], presented = [];
  const sources = installHerdrSources({
    service: async (route, body) => {
      if (route === "/herdr/sessions") return { complete: true, observedAt: 1, sessions: [parent, child] };
      if (route === "/herdr/session") { reads.push(body.conversationId); return { complete: true, messages: [] }; }
      if (route === "/herdr/changes") return new Promise(() => {});
      throw Error(route);
    },
    ingest: async () => {}, presence: async sessions => presented.push(sessions.map(s => s.id)),
    state: async () => ({}), evidence: async () => ({ auto: {}, semantic: {} }), closed: async () => {},
    purgeChildren: async ids => purged.push(ids),
  });
  await sources.sync(undefined, true);
  assert.ok(purged.some(ids => ids.length === 1 && ids[0] === child.id));
  assert.ok(presented.every(ids => !ids.includes(child.id)));
  assert.ok(!reads.includes(child.id));
  assert.ok(reads.includes(parent.id));
  await sources.sync(child.id, true);
  assert.ok(!reads.includes(child.id), "an explicit sync of a child is a no-op");
});
