import test from "node:test";
import assert from "node:assert/strict";
import { acceptedClosedItems } from "./pending-completion.js";
import { sidebarSnapshot } from "./sidebar-queue-bridge.js";
import { activeGraph } from "./active-graph.js";

function fixture() {
  return {
    nodes: { task: { id: "task", type: "Task", user: {} } },
    bindings: { web: { taskId: "task" }, native: { taskId: "task" } },
    replyChecks: { web: { conversationId: "web", messageId: "answer", dismissed: false } },
    agentSessions: { native: { id: "native", agent: "codex", sessionId: "TEST_ONLY_session",
      open: true, state: "done", observedAt: Date.now() } },
  };
}

test("viewed, resumed, asleep, expired or simply closed sources earn no credit", () => {
  const graph = fixture();
  graph.replyChecks.web.dismissed = true;
  graph.agentSessions.native.state = "idle";
  assert.deepEqual(acceptedClosedItems(graph, new Set(["web"])), []);
  Object.assign(graph.agentSessions.native, { open: false, closedAt: Date.now() });
  graph.nodes.task.user = { accepted: true, completionReason: "agent_session_closed" };
  assert.deepEqual(acceptedClosedItems(graph, new Set()), []);
});

test("manual acceptance requires confirmed closure and never treats sleeping tabs as closed", () => {
  const graph = fixture();
  graph.nodes.task.user = { accepted: true, manualCompletedAt: Date.now() };
  assert.deepEqual(acceptedClosedItems(graph), [], "unknown browser inventory cannot prove closure");
  assert.deepEqual(acceptedClosedItems(graph, new Set(["web"])), []);
  Object.assign(graph.agentSessions.native, { open: false, closedAt: Date.now(), dormant: true,
    closureEvidence: { version: 2, kind: "explicit-close", conversationId: "native" } });
  assert.deepEqual(acceptedClosedItems(graph, new Set(["web"])), []);
  graph.agentSessions.native.dormant = false;
  const receipts = acceptedClosedItems(graph, new Set(["web"]));
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0], { key: "agent:session:codex:TEST_ONLY_session", accepted: true, closed: true,
    acceptedAt: graph.nodes.task.user.manualCompletedAt, closedAt: graph.agentSessions.native.closedAt });
  assert.equal(sidebarSnapshot(graph, Date.now(), {}, { openWebIds: new Set() }).acceptedClosed.length, 2);
  assert.equal(acceptedClosedItems(activeGraph(graph), new Set()).length, 2,
    "archiving an accepted task preserves its small completion projection");
  graph.nodes.task.user.accepted = false;
  assert.deepEqual(acceptedClosedItems(graph, new Set()), [], "undo acceptance removes eligibility");
});

test("duplicate panes of one session grant only one completion", () => {
  const graph = fixture();
  graph.nodes.task.user = { accepted: true, manualCompletedAt: Date.now() };
  Object.assign(graph.agentSessions.native, { open: false, closedAt: Date.now(),
    closureEvidence: { version: 2, kind: "observed-transition", conversationId: "native" } });
  graph.agentSessions.copy = { ...graph.agentSessions.native };
  graph.agentSessions.copy.closureEvidence = { ...graph.agentSessions.native.closureEvidence, conversationId: "copy" };
  graph.bindings.copy = { taskId: "task" };
  assert.equal(acceptedClosedItems(graph).length, 1);
  graph.agentSessions.copy.open = true;
  assert.equal(acceptedClosedItems(graph).length, 0, "a stale closed alias cannot override an open session");
});

test("an unconfirmed source disappearance never proves closure", () => {
  const graph = fixture();
  graph.nodes.task.user = { accepted: true, manualCompletedAt: Date.now() };
  Object.assign(graph.agentSessions.native, { open: false, closedAt: Date.now(), closureEvidence: null });
  assert.deepEqual(acceptedClosedItems(graph), []);
});

test("completion uses the same canonical Agent identity as the pending row", () => {
  const graph = fixture();
  graph.nodes.task.user = { accepted: true, manualCompletedAt: Date.now() };
  Object.assign(graph.agentSessions.native, { agent: "Claude Code", sessionClosed: true, open: false });
  assert.equal(acceptedClosedItems(graph)[0].key, "agent:session:claude:TEST_ONLY_session");
});

test("an Agent close that auto-accepts its task counts as accepted and closed", () => {
  const graph = fixture(), at = Date.now();
  const evidence = { version: 2, kind: "observed-transition", conversationId: "native" };
  Object.assign(graph.agentSessions.native, { open: false, closedAt: at, closureEvidence: evidence });
  graph.nodes.task.user = { accepted: true, acceptedAt: at, completionReason: "agent_session_closed",
    agentCloseEvidence: evidence };
  assert.deepEqual(acceptedClosedItems(graph), [{ key: "agent:session:codex:TEST_ONLY_session",
    accepted: true, closed: true, acceptedAt: at, closedAt: at }]);
  delete graph.nodes.task.user.agentCloseEvidence;
  assert.deepEqual(acceptedClosedItems(graph), [], "legacy auto-closes without evidence stay excluded");
});
