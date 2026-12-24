import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph, createUserNode, waitingTaskNodes } from "./graph-core.js";
import { recordReplyChecks, pruneClosedReplyChecks, replyCheckRows, suspendReplyChecks } from "./reply-checks.js";
import { consoleSnapshot, assertConsoleReview } from "./task-console-core.js";
import { closeConversationTasks } from "./task-lifecycle.js";

function fixture() {
  const one = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY first" });
  const two = createUserNode(one.graph, { type: "Task", title: "TEST ONLY second" });
  const graph = two.graph;
  graph.priority.orderedTaskIds = [two.nodeId, one.nodeId];
  return { graph, one: one.nodeId, two: two.nodeId };
}

test("manual waiting survives closure with its reply and recovery evidence", () => {
  const { graph, one } = fixture();
  graph.nodes[one].user.waiting = true;
  recordReplyChecks(graph, { source: { conversationId: "test" }, messages: {} },
    [{ id: "reply", role: "assistant", text: "TEST ONLY result", streaming: false }], false, 1);
  graph.replyChecks.test.taskId = one;
  graph.bindings.test = { taskId: one };
  assert.equal(pruneClosedReplyChecks(graph, new Set()), 0);
  closeConversationTasks(graph, "test", new Set());
  assert.equal(replyCheckRows(structuredClone(graph)).length, 0);
  const snapshot = consoleSnapshot(graph);
  assert.equal(snapshot.rows.some(row => row.kind === "reply" && row.state === "pending"), false,
    "a closed waiting conversation keeps recovery evidence, not a pending reply");
  assert.equal(snapshot.rows.find(row => row.nodeId === one).state, "waiting");
  assert.equal(graph.nodes[one].user.accepted, undefined);
  assert.equal(graph.nodes[one].user.waiting, true);
  recordReplyChecks(graph, { source: { conversationId: "test" }, messages: {
    reply: { source: { text: "TEST ONLY result" }, auto: { streaming: false } },
  } }, [{ id: "reply", role: "assistant", text: "TEST ONLY result", streaming: false }], true, 2);
  assert.equal(replyCheckRows(graph).length, 0, "closing dismisses the reminder without accepting the waiting task");
});

test("every wait is visible, completion needs human review, ordering stays intact", () => {
  const { graph, one, two } = fixture();
  graph.nodes[one].user.waiting = true;
  graph.nodes[two].user.executionRoute = "agent";
  graph.nodes[two].user.executionPhase = "running";
  const before = structuredClone(graph.priority);
  let snapshot = consoleSnapshot(graph, {});
  assert.equal(snapshot.rows.filter(r => r.state === "waiting").length, 1);
  assert.equal(snapshot.rows.find(r => r.nodeId === two).state, "active");
  graph.nodes[two].user.executionPhase = "completed";
  snapshot = consoleSnapshot(graph, {});
  const row = snapshot.rows.find(r => r.nodeId === two);
  assert.equal(row.state, "pending");
  assert.equal(graph.nodes[two].user.accepted, undefined);
  assertConsoleReview(snapshot, row.id, row.revision);
  assert.throws(() => assertConsoleReview(snapshot, row.id, "stale"), /变化/);
  assert.deepEqual(graph.priority, before);
});

test("context and recovery use completed steps and the exact saved attempt", () => {
  const { graph, one } = fixture();
  graph.nodes[one].user.waiting = true;
  const task = { id: "sg:test", node_id: one, title: "TEST ONLY",
    plan: { materials: [{ actions: [
      { id: "done", action: "TEST ONLY done", output: "TEST ONLY output", completed: true },
      { id: "resume", action: "TEST ONLY next" },
    ] }] } };
  const snapshot = consoleSnapshot(graph, { focusflow: { state: { tasks: [task],
    execution: { task_id: task.id, step_id: "resume", attempt_id: "TEST_ONLY_attempt", active_seconds: 37 } } } });
  const row = snapshot.rows.find(r => r.nodeId === one);
  assert.match(row.done, /TEST ONLY done/);
  assert.match(row.next, /TEST ONLY next/);
  assert.match(row.resume, /TEST_ONLY_attempt/);
  assert.match(row.resume, /37/);
});

test("GPT reply acceptance is scoped to its reply, not the whole task", () => {
  const { graph, one } = fixture();
  graph.tabToConversation = { 1: "c" };
  graph.replyChecks = { c: { conversationId: "c", messageId: "r", completedAt: 3,
    taskId: one, preview: "TEST ONLY result", dismissed: false } };
  const snapshot = consoleSnapshot(graph, {});
  const row = snapshot.rows.find(r => r.kind === "reply");
  assert.equal(row.state, "pending");
  graph.replyChecks.c.dismissed = true;
  const accepted = consoleSnapshot(graph, {});
  assert.equal(accepted.rows.find(r => r.kind === "reply").state, "reviewed");
  assert.equal(graph.nodes[one].user.accepted, undefined);
});

test("waiting scope and every handoff field survive the reply projection", () => {
  const { graph, one, two } = fixture();
  const project = createUserNode(graph, { type: "Project", title: "TEST ONLY project" });
  graph.nodes[one].user.parentId = project.nodeId;
  graph.nodes[two].user.parentId = project.nodeId;
  graph.nodes[project.nodeId].user.waiting = true;
  assert.equal(consoleSnapshot(graph).rows.some(r => r.nodeId === one), false,
    "a waiting project contributes one shelf entry, not all descendants");
  assert.equal(consoleSnapshot(graph).rows.find(r => r.nodeId === project.nodeId).state, "waiting");
  graph.tabToConversation = { 1: "c" };
  graph.replyChecks = { c: { conversationId: "c", messageId: "r", completedAt: 3,
    taskId: one, preview: "TEST ONLY latest", dismissed: false } };
  const row = consoleSnapshot(graph, { focusflow: { state: {
    tasks: [{ id: "sg:test", node_id: one, plan: { materials: [{ actions: [
      { id: "done", action: "TEST ONLY done", completed: true },
      { id: "next", action: "TEST ONLY next" },
    ] }] }, console_resume: { attempt_id: "TEST_ONLY_saved_attempt", step_id: "next", active_seconds: 17 } }],
  } } }).rows.find(r => r.kind === "reply");
  assert.equal(row.goal, graph.nodes[one].user.title);
  assert.equal(row.done, "TEST ONLY done");
  assert.equal(row.next, "TEST ONLY next");
  assert.equal(row.projectNext, graph.nodes[two].user.title);
  assert.equal(row.latest, "TEST ONLY latest");
  assert.match(row.resume, /TEST_ONLY_saved_attempt/);
  assert.match(row.resume, /17 秒/);
  assert.match(row.resume, /回复: r/);
  // Newer FocusFlow sends checkpoints beside the task list: same resume text.
  const beside = consoleSnapshot(graph, { focusflow: { state: {
    tasks: [{ id: "sg:test", node_id: one, plan: { materials: [{ actions: [
      { id: "done", action: "TEST ONLY done", completed: true },
      { id: "next", action: "TEST ONLY next" },
    ] }] } }],
    console_resume: { "sg:test": { attempt_id: "TEST_ONLY_saved_attempt", step_id: "next", active_seconds: 17 } },
  } } }).rows.find(r => r.kind === "reply");
  assert.deepEqual(beside, row);
});

test("a newer completed reply invalidates the old review revision", () => {
  const { graph, one } = fixture();
  graph.tabToConversation = { 1: "c" };
  graph.replyChecks = { c: { conversationId: "c", messageId: "old", completedAt: 3,
    taskId: one, dismissed: false } };
  const old = consoleSnapshot(graph).rows.find(r => r.kind === "reply");
  graph.replyChecks.c = { ...graph.replyChecks.c, messageId: "new", completedAt: 4 };
  const snapshot = consoleSnapshot(graph);
  assert.throws(() => assertConsoleReview(snapshot, old.id, old.revision), /变化/);
  assert.equal(snapshot.rows.find(r => r.kind === "reply").state, "pending");
});

test("an Agent accepted remotely still needs its local human acceptance receipt", () => {
  const { graph, one } = fixture();
  graph.nodes[one].user.executionPhase = "accepted";
  const row = consoleSnapshot(graph).rows.find(r => r.nodeId === one);
  assert.equal(row.state, "pending");
  assert.equal(row.reviewable, true);
  assert.equal(graph.nodes[one].user.accepted, undefined);
});

test("ordinary GPT close hides source without completing its Task", () => {
  const { graph, one, two } = fixture();
  const project = createUserNode(graph, { type: "Project", title: "TEST ONLY parent" });
  graph.nodes[one].user.parentId = project.nodeId;
  graph.bindings.c = { taskId: one, projectId: project.nodeId };
  const priority = structuredClone(graph.priority);
  closeConversationTasks(graph, "c", new Set(), 100);
  assert.notEqual(graph.nodes[one].user.status, "resolved");
  assert.equal(graph.nodes[two].user.status, undefined);
  assert.notEqual(graph.nodes[project.nodeId].user.status, "resolved");
  assert.deepEqual(graph.priority, priority);
});

test("AI reply is pending until explicit review or ordinary last tab closure", () => {
  const { graph, one } = fixture();
  graph.bindings.c = { taskId: one };
  graph.tabToConversation = { 1: "c", 2: "c" };
  recordReplyChecks(graph, { source: { conversationId: "c" }, messages: {} },
    [{ id: "r", role: "assistant", text: "TEST ONLY result" }], false, 20);
  assert.equal(consoleSnapshot(graph).rows.find(r => r.kind === "reply").state, "pending");
  assert.equal(closeConversationTasks(graph, "c", new Set(["c"])), false);
  graph.tabToConversation = {};
  assert.equal(closeConversationTasks(graph, "c", new Set()), true);
  assert.notEqual(graph.nodes[one].user.status, "resolved");
  assert.equal(graph.replyChecks.c.dismissed, true);
});

test("automated attention flags are not the manual-wait close exception", () => {
  const { graph, one } = fixture();
  graph.bindings.c = { taskId: one };
  Object.assign(graph.nodes[one].user, { waiting: true, executionPhase: "completed", manualWaiting: false });
  closeConversationTasks(graph, "c", new Set());
  assert.notEqual(graph.nodes[one].user.status, "resolved");
});

test("stale reply projection without a nodes table never crashes", () => {
  const staleTaskId = "task_niche_freelance_matchmaking_arbitrage";
  const graph = {
    tabToConversation: { 1: "c" },
    replyChecks: {
      c: {
        conversationId: "c",
        messageId: "r",
        completedAt: 10,
        taskId: staleTaskId,
        nodeId: staleTaskId,
        preview: "TEST ONLY stale reply",
        dismissed: false,
      },
    },
  };
  assert.doesNotThrow(() => consoleSnapshot(graph));
  const snapshot = consoleSnapshot(graph);
  assert.equal(snapshot.rows.find(row => row.kind === "reply")?.state, "pending");
});

test("native liveness overrides obsolete execution phases and stale observations", () => {
  const { graph, one } = fixture(), now = Date.now();
  const source = { id: "herdr:codex:TEST", sessionId: "TEST", terminalId: "TEST",
    state: "working", observedAt: now, open: true, lastAnswerId: "TEST_ONLY_answer" };
  graph.agentSessions = { [source.id]: source };
  graph.bindings[source.id] = { taskId: one };
  graph.nodes[one].user.executionPhase = "completed";
  graph.nodes[one].auto.summary = "TEST ONLY final answer";
  const row = () => consoleSnapshot(graph, {}, now).rows.find(r => r.nodeId === one && r.kind === "task");
  assert.equal(row().phase, "running");
  assert.equal(row().reviewable, false);
  source.state = "idle"; graph.nodes[one].user.executionPhase = "running";
  assert.equal(row().phase, "needs_review");
  assert.equal(row().reviewable, true);
  const previous = row();
  source.lastAnswerId = "TEST_ONLY_identical_new_answer";
  assert.throws(() => assertConsoleReview(consoleSnapshot(graph, {}, now), previous.id, previous.revision), /变化/);
  source.observedAt = now - 90001;
  assert.equal(row().phase, "unknown");
  assert.notEqual(row().state, "pending");
  assert.equal(row().status, "Agent 状态待核对");
  assert.equal(row().reviewable, false);
  source.dormant = true;
  assert.equal(row(), undefined, "dormancy alone is not a manually waiting task");
  graph.nodes[one].user.waiting = true;
  assert.equal(row().state, "waiting");
  assert.equal(row().status, "Agent 已休眠");
  assert.equal(row().reviewable, false);
  graph.nodes[one].user.accepted = true;
  delete graph.nodes[one].user.waiting;
  assert.equal(row().state, "reviewed", "dormancy does not erase accepted history");
});

test("only completed execution results enter pending; attention is not completion", () => {
  for (const phase of ["running", "waiting_input", "blocked", "failed", "unknown", "closed",
    "submitted", "needs_human", "plan_ready", "needs_review", "queued", "cancelled"]) {
    const { graph, one } = fixture();
    graph.nodes[one].user.executionPhase = phase;
    assert.equal(consoleSnapshot(graph).rows.filter(r => r.state === "pending").length, 0, phase);
    graph.nodes[one].user.waiting = true;
    assert.equal(consoleSnapshot(graph).rows.find(r => r.nodeId === one).state, "waiting", phase);
  }
});

test("unfinished native sources cannot reenter pending through their old reply", () => {
  const { graph, one } = fixture(), now = Date.now(), id = "herdr:TEST_ONLY_live";
  const source = { id, state: "working", observedAt: now, open: true, lastAnswerId: "r" };
  graph.agentSessions = { [id]: source };
  graph.bindings[id] = { taskId: one };
  graph.replyChecks = { [id]: { conversationId: id, taskId: one,
    messageId: "r", completedAt: now, dismissed: false } };
  const pending = () => consoleSnapshot(graph, {}, now).rows.filter(r => r.state === "pending");
  for (const state of ["working", "blocked", "unknown"]) {
    source.state = state;
    assert.equal(pending().length, 0, state);
    assert.equal(replyCheckRows(graph, undefined, now).length, 0, state);
  }
  source.state = "done";
  assert.equal(pending().length, 1);
  source.observedAt = now - 90001;
  assert.equal(pending().length, 0);
  source.observedAt = now;
  source.sourceError = "TEST ONLY disconnected";
  assert.equal(pending().length, 0);
});

test("a shared branch stays unreviewable while another native source is working", () => {
  const { graph, one } = fixture(), now = Date.now();
  for (const [id, state] of [["herdr:finished", "done"], ["herdr:running", "working"]]) {
    graph.agentSessions ||= {};
    graph.agentSessions[id] = { id, state, observedAt: now, open: true, lastAnswerId: "r" };
    graph.bindings[id] = { taskId: one };
  }
  const row = consoleSnapshot(graph, {}, now).rows.find(r => r.nodeId === one);
  assert.equal(row.phase, "running");
  assert.equal(row.state, "active");
  assert.equal(row.reviewable, false);
  graph.agentSessions["herdr:running"].state = "done";
  const previous = consoleSnapshot(graph, {}, now).rows.find(r => r.nodeId === one);
  assert.equal(previous.reviewable, true);
  graph.agentSessions["herdr:running"].lastAnswerId = "new-answer";
  assert.throws(() => assertConsoleReview(consoleSnapshot(graph, {}, now),
    previous.id, previous.revision), /变化/);
  graph.agentSessions["herdr:running"].dormant = true;
  assert.equal(consoleSnapshot(graph, {}, now).rows.some(r => r.id === previous.id && r.reviewable), false);
});

test("closed and dormant replies cannot bypass awake filtering through manual waiting", () => {
  const { graph, one, two } = fixture(), now = Date.now();
  graph.nodes[one].user.waiting = true;
  graph.nodes[two].user.waiting = true;
  const id = "herdr:TEST_ONLY_dormant";
  graph.agentSessions = { [id]: { id, open: true, dormant: true, state: "done", observedAt: now } };
  graph.bindings[id] = { taskId: two };
  graph.nodes[two].auto.summary = "TEST ONLY old native result";
  graph.replyChecks = Object.fromEntries([["closed", one], [id, two]].map(([conversationId, taskId]) =>
    [conversationId, { conversationId, taskId, messageId: "old", completedAt: 1, dismissed: false }]));
  const before = structuredClone(graph);
  const snapshot = consoleSnapshot(graph, {}, now);
  assert.equal(snapshot.rows.filter(row => row.state === "pending").length, 0);
  assert.equal(snapshot.rows.filter(row => row.state === "waiting").length, 2);
  assert.deepEqual(graph, before, "projection does not accept or mutate real work");
});

test("a native result is counted once and retains task acceptance rather than reply-only acknowledgement", () => {
  const { graph, one } = fixture(), now = Date.now(), id = "herdr:TEST_ONLY_result";
  graph.agentSessions = { [id]: { id, state: "idle", observedAt: now, open: true, lastAnswerId: "r" } };
  graph.bindings[id] = { taskId: one };
  graph.nodes[one].auto.summary = "TEST ONLY final result";
  graph.replyChecks = { [id]: { conversationId: id, taskId: one,
    messageId: "r", completedAt: now, dismissed: false, preview: "TEST ONLY native result preview" } };
  const pending = () => consoleSnapshot(graph, {}, now).rows.filter(row => row.state === "pending");
  assert.equal(pending().length, 1);
  assert.equal(pending()[0].id, `task:${one}`);
  assert.equal(pending()[0].reviewable, true);
  assert.equal(pending()[0].nativeConversationId, id);
  assert.equal(pending()[0].latest, "TEST ONLY native result preview");
  assert.match(pending()[0].resume, /回复: r/);
  assert.equal(pending()[0].updatedAt, now);
  suspendReplyChecks(graph, new Set([id]));
  assert.equal(pending().length, 0, "a suppressed old reply cannot return through the task row on wake");
  graph.replyChecks[id] = { ...graph.replyChecks[id], messageId: "new",
    completedAt: now + 1, dismissed: false, awaitingBaseline: false };
  assert.equal(pending().length, 1, "a new post-wake result returns exactly once");
});

test("waiting counts match the sidebar even when an awake reply belongs to a waiting task", () => {
  const { graph, one, two } = fixture();
  graph.nodes[one].user.waiting = true;
  graph.nodes[two].user.parentId = one;
  graph.nodes[two].user.waiting = true;
  graph.nodes[one].user.status = "resolved";
  // Marking a parent done is not accepting its waiting child.
  assert.deepEqual(waitingTaskNodes(graph).map(node => node.id), [two], "a resolved parent keeps an unaccepted waiting child");
  assert.equal(consoleSnapshot(graph).rows.filter(row => row.state === "waiting").length, 1);
  graph.nodes[one].user.accepted = true;
  assert.equal(waitingTaskNodes(graph).length, 0, "an accepted ancestor hides obsolete waiting marks");
  assert.equal(consoleSnapshot(graph).rows.filter(row => row.state === "waiting").length, 0);
  delete graph.nodes[one].user.status; delete graph.nodes[one].user.accepted;
  delete graph.nodes[two].user.waiting;
  graph.tabToConversation = { 1: "c", 2: "c" };
  graph.replyChecks = { c: { conversationId: "c", taskId: one, messageId: "r",
    completedAt: 1, dismissed: false } };
  const snapshot = consoleSnapshot(graph);
  assert.equal(snapshot.rows.filter(row => row.state === "waiting").length, waitingTaskNodes(graph).length);
  assert.equal(snapshot.rows.filter(row => row.state === "pending").length, 1, "duplicate tabs count once");
});

test("a native review and an explicit waiting mark each retain their own action", () => {
  const { graph, one } = fixture(), id = "herdr:TEST_ONLY_waiting_result", now = Date.now();
  Object.assign(graph.nodes[one].user, { waiting: true, manualWaiting: true });
  graph.nodes[one].auto.summary = "TEST ONLY result";
  graph.agentSessions = { [id]: { id, open: true, state: "done", observedAt: now, lastAnswerId: "r" } };
  graph.bindings[id] = { taskId: one };
  graph.replyChecks = { [id]: { conversationId: id, taskId: one, messageId: "r",
    completedAt: now, dismissed: false } };
  const rows = consoleSnapshot(graph, {}, now).rows;
  assert.equal(rows.filter(row => row.state === "pending").length, 1);
  assert.equal(rows.filter(row => row.state === "waiting").length, 1);
  assert.equal(rows.find(row => row.state === "pending").reviewable, true);
  assert.equal(rows.find(row => row.state === "waiting").resumable, true);
  assert.equal(rows.find(row => row.state === "waiting").reviewable, false);
});

test("independent Agent output is not deduplicated against an unrelated web reply", () => {
  const { graph, one } = fixture();
  graph.nodes[one].user.executionPhase = "completed";
  graph.tabToConversation = { 1: "c" };
  graph.replyChecks = { c: { conversationId: "c", taskId: one, messageId: "r",
    completedAt: 1, dismissed: false } };
  assert.equal(consoleSnapshot(graph).rows.filter(row => row.state === "pending").length, 2);
});

test("a dormant conversation without a reply creates no phantom result row", () => {
  const { graph } = fixture();
  suspendReplyChecks(graph, new Set(["TEST_ONLY_empty"]));
  assert.equal(consoleSnapshot(graph).rows.filter(row => row.kind === "reply").length, 0);
});

test("open Inbox tasks join current work with an Inbox source; web tasks name their chat", () => {
  const { graph, one, two } = fixture();
  const inbox = createUserNode(graph, { type: "Task", title: "TEST ONLY phone todo" }).nodeId;
  const deferred = createUserNode(graph, { type: "Task", title: "TEST ONLY deferred todo" }).nodeId;
  const done = createUserNode(graph, { type: "Task", title: "TEST ONLY done todo" }).nodeId;
  for (const id of [inbox, deferred, done])
    graph.nodes[id].auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "TEST-" + id }];
  graph.nodes[deferred].user.executionRoute = "defer";
  graph.nodes[done].user.accepted = true;
  graph.nodes[one].auto.messageRefs = [{ conversationId: "6ae8aaec-TEST", messageId: "m" }];
  graph.nodes[two].auto.messageRefs = [{ conversationId: "claude:TEST", messageId: "m" }];
  graph.tabToConversation = { 1: "6ae8aaec-TEST", 2: "claude:TEST" };
  const rows = consoleSnapshot(graph).rows;
  const row = id => rows.find(entry => entry.nodeId === id);
  assert.equal(row(inbox)?.state, "active", "no tab is needed for an open Inbox task");
  assert.equal(row(inbox).sourceKind, "inbox");
  assert.equal(row(deferred), undefined, "deferred Inbox items stay out of current work");
  assert.equal(row(done)?.state, "reviewed");
  assert.equal(row(one).sourceKind, "gpt_web");
  assert.equal(row(two).sourceKind, "claude_web");
});
