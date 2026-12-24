import assert from "node:assert/strict";
import { sidebarReplyRows, sidebarNext, sidebarQueueSections } from "./reply-checks.js";
import { sidebarSnapshot } from "./sidebar-queue-bridge.js";
import { pendingSourceCounts } from "./pending-source.js";
import { pendingAgentsFixture } from "./pending-agents-fixture.mjs";
import { hydrateAgentSession } from "./herdr-source.js";

const now = Date.now(), graph = pendingAgentsFixture(now), before = structuredClone(graph);
const rows = sidebarReplyRows(graph, new Set(["TEST_ONLY_web"]), now);
assert.deepEqual(rows.map(r => r.status), ["blocked", "web_reply", "done", "working", "idle"]);
assert.deepEqual(sidebarQueueSections(rows).attention.map(r => r.status), ["blocked", "web_reply", "done"]);
assert.equal(rows[0].priorityTier, "high");
assert.equal(rows[1].priorityTier, "medium");
assert.ok(rows[2].title.includes("未绑定任务"));
assert.ok(rows[2].agentFocus.enabled);
assert.deepEqual(graph, before, "queue projection never changes acceptance, reply or task state");
const snapshot = sidebarSnapshot(graph, now);
assert.equal(snapshot.pendingCount, 3);
assert.equal(snapshot.next, "sidebar:herdr:TEST_ONLY_blocked");
assert.equal(snapshot.rows.filter(r => r.reviewable).length, 1);
assert.equal(pendingSourceCounts(snapshot.rows).reduce((n, r) => n + r.count, 0), 3,
  "informational rows are excluded from counters and source summaries");
assert.deepEqual(snapshot.rows.map(r => r.badge), ["等你回答", "中优先级", "已完成", "执行中", "空闲"]);
const done = graph.agentSessions["herdr:TEST_ONLY_done"];
const revision = snapshot.rows.find(r => r.conversationId === done.id).revision;
done.state = "idle";
const moved = sidebarSnapshot(graph, now);
assert.equal(moved.pendingCount, 2);
assert.equal(moved.sections.informational.length, 3);
assert.notEqual(moved.rows.find(r => r.conversationId === done.id).revision, revision);
assert.equal(sidebarNext(moved.rows).agentState, "blocked");
delete graph.agentSessions["herdr:TEST_ONLY_blocked"];
assert.equal(sidebarNext(sidebarSnapshot(graph, now).rows).sourceKind, "gpt_web");
graph.replyChecks.TEST_ONLY_web.dismissed = true;
assert.equal(sidebarNext(sidebarSnapshot(graph, now).rows), null);

const sameRank = pendingAgentsFixture(now);
sameRank.priority.orderedTaskIds = [];
assert.deepEqual(sidebarReplyRows(sameRank, undefined, now).map(r => r.status),
  ["blocked", "done", "web_reply", "working", "idle"], "state breaks equal priority ranks");
const peer = structuredClone(sameRank.agentSessions["herdr:TEST_ONLY_done"]);
peer.id += "_newer"; peer.sidebarStateAt = now + 100;
sameRank.agentSessions[peer.id] = peer;
assert.equal(sidebarReplyRows(sameRank, undefined, now)[1].conversationId, peer.id);
hydrateAgentSession(sameRank, { ...peer, observedAt: now + 1000 }, [], { now: now + 1000 });
assert.equal(sameRank.agentSessions[peer.id].sidebarStateAt, peer.sidebarStateAt, "heartbeats do not reorder peers");
const family = pendingAgentsFixture(now);
const parent = family.agentSessions["herdr:TEST_ONLY_blocked"];
parent.sessionId = "TEST_ONLY_parent_session";
const child = family.agentSessions["herdr:TEST_ONLY_done"];
child.parentSessionId = parent.sessionId;
const ids = () => sidebarReplyRows(family, undefined, now).map(r => r.conversationId);
assert.ok(!ids().includes(child.id), "a delegated child stays silent while its parent is online");
assert.ok(ids().includes(parent.id));
parent.dormant = true;
assert.ok(ids().includes(child.id), "an orphaned child reminds again once its parent is gone");

const duplicateSession = pendingAgentsFixture(now);
const duplicateDone = duplicateSession.agentSessions["herdr:TEST_ONLY_done"];
const duplicateIdle = duplicateSession.agentSessions["herdr:TEST_ONLY_idle"];
duplicateIdle.sessionId = duplicateDone.sessionId;
duplicateIdle.agent = duplicateDone.agent;
duplicateIdle.sidebarStateAt = now + 1000;
assert.equal(sidebarReplyRows(duplicateSession, undefined, now)
  .filter(row => row.agentState).length, 3, "same session is counted once");
assert.equal(sidebarReplyRows(duplicateSession, undefined, now)
  .find(row => row.agentState === "done").conversationId, duplicateDone.id,
  "the stronger same-session state is retained");

const distinctSessions = pendingAgentsFixture(now);
const distinctDone = distinctSessions.agentSessions["herdr:TEST_ONLY_done"];
const distinctIdle = distinctSessions.agentSessions["herdr:TEST_ONLY_idle"];
distinctIdle.agent = distinctDone.agent;
assert.equal(sidebarReplyRows(distinctSessions, undefined, now)
  .filter(row => row.agentState).length, 4, "different session IDs remain separate");

const fallbackIdentity = pendingAgentsFixture(now);
const fallbackDone = fallbackIdentity.agentSessions["herdr:TEST_ONLY_done"];
const fallbackIdle = fallbackIdentity.agentSessions["herdr:TEST_ONLY_idle"];
delete fallbackDone.sessionId;
delete fallbackIdle.sessionId;
fallbackIdle.agent = fallbackDone.agent;
fallbackIdle.paneId = fallbackDone.paneId;
fallbackIdle.terminalId = fallbackDone.terminalId;
assert.equal(sidebarReplyRows(fallbackIdentity, undefined, now)
  .filter(row => row.agentState).length, 3, "pane and terminal identity deduplicates old records");
assert.equal(sidebarSnapshot(fallbackIdentity, now).pendingCount,
  sidebarQueueSections(sidebarSnapshot(fallbackIdentity, now).rows).attention.length,
  "snapshot count matches deduplicated attention rows");

const missingIdentity = pendingAgentsFixture(now);
const missingIdA = missingIdentity.agentSessions["herdr:TEST_ONLY_done"];
const missingIdB = missingIdentity.agentSessions["herdr:TEST_ONLY_idle"];
delete missingIdA.id; delete missingIdB.id;
delete missingIdA.sessionId; delete missingIdB.sessionId;
delete missingIdA.paneId; delete missingIdB.paneId;
delete missingIdA.terminalId; delete missingIdB.terminalId;
missingIdA.agent = missingIdB.agent = "codex";
assert.equal(sidebarReplyRows(missingIdentity, undefined, now)
  .filter(row => row.agentState).length, 4, "records without identity stay separate by storage key");
console.log("PASS pending Agent membership, unbound/accepted/body failure, sections, priority/state/time, counters, done->idle, next, parent/child folding and no acceptance writes");
