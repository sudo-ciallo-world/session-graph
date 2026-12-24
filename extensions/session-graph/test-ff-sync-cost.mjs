// FocusFlow sync must not redo whole-graph work per conversation, and must not
// resend every task forever because of a merge block only a graph edit can clear.
import assert from "node:assert/strict";
import { consoleSnapshot } from "./task-console-core.js";
import { needsMergeRetry } from "./focusflow-bridge.js";

// 1) Console snapshot: one conversation->Task index, not a node scan per open tab.
const nodes = {}, tabToConversation = {}, replyChecks = {};
for (let i = 0; i < 300; i++) {
  nodes["t" + i] = { id: "t" + i, type: "Task", auto: { title: "task " + i,
    messageRefs: [{ conversationId: "c" + (i % 60), messageId: "m" + i }] }, user: i % 7 ? {} : { manualWaiting: true } };
}
for (let i = 0; i < 60; i++) {
  tabToConversation[i] = "c" + i;
  replyChecks["c" + i] = { conversationId: "c" + i, messageId: "r" + i, completedAt: 1000 + i, preview: "done", taskId: "t" + i };
}
let scans = 0;
const counted = new Proxy(nodes, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
const graph = { nodes: counted, tabToConversation, replyChecks, bindings: {}, agentSessions: {} };
const snapshot = consoleSnapshot(graph, {}, 2000);
assert.ok(snapshot.rows.some(r => r.kind === "reply" && r.manualWaiting), "fixture exercises reply waiting");
assert.ok(snapshot.rows.some(r => r.kind === "task"), "fixture produces task rows");
assert.ok(scans < 40, `consoleSnapshot scanned all nodes ${scans} times for 60 conversations`);

// 2) Merge retry: graph-driven blocks wait for a graph edit (which uploads anyway).
const stuck = { id: "a", merged_into: "n1", merge_migration: { reason: "target_changed_requires_undo", pending_count: 0 } };
assert.equal(needsMergeRetry([stuck]), false, "a merge waiting for an undo must not force a full upload every sync");
for (const reason of ["target_missing_or_cycle", "today_goal", "target_unavailable", "plan_in_progress", "source_capacity"]) {
  assert.equal(needsMergeRetry([stuck, { merged_into: "n2", merge_migration: { reason, pending_count: 2 } }]), true, reason);
}
assert.equal(needsMergeRetry([{ merged_into: "n2", merge_migration: { reason: "", pending_count: 1 } }]), true, "per-step pending");
assert.equal(needsMergeRetry([{ merge_generation: { status: "error" } }]), true, "merge generation error");
assert.equal(needsMergeRetry([{ merged_into: "n2", merge_migration: { reason: "", pending_count: 0 } }]), false);
console.log("ok test-ff-sync-cost", { scans });
