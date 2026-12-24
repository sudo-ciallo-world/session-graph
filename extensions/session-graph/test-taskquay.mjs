import assert from "node:assert/strict";
import { createUserNode, emptyGraph, nextActionableTaskId } from "./graph-core.js";
import { fullTaskContext, graphJobProjection, mayPlan, taskquayStatus, selectedWorkId } from "./taskquay-core.js";

const { graph, nodeId } = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY 完整上下文" });
graph.nodes[nodeId].auto.messageRefs = [{ conversationId: "ctg-inbox", messageId: "m1" }];
assert.equal(mayPlan(graph, nodeId), true);
const original = "原文".repeat(12000);
const context = await fullTaskContext(graph, nodeId,
  async () => ({ messages: { m1: { source: { text: original, role: "assistant" } } } }), "F:/TEST-ONLY");
assert.ok(context.context.includes(original));
await assert.rejects(fullTaskContext(graph, nodeId, async () => undefined, "F:/TEST-ONLY"), /尚未保存完整/);
graph.priority.excludedTaskIds = [nodeId];
assert.equal(mayPlan(graph, nodeId), false);
assert.equal(nextActionableTaskId(graph), null, "排除任务不能从备用选择中重新出现");
await assert.rejects(fullTaskContext(graph, nodeId, async () => undefined, "F:/TEST-ONLY"), /已排除/);
assert.equal(graphJobProjection({ phase: "plan_ready", dispatched: false }), null);
assert.deepEqual(graphJobProjection({ phase: "running", dispatched: true }), { waiting: false, status: "normal" });
assert.deepEqual(graphJobProjection({ phase: "needs_human", dispatched: true }), { waiting: true, status: "normal" });
assert.deepEqual(graphJobProjection({ phase: "submitted", dispatched: true }), { waiting: true, status: "normal" });
assert.deepEqual(graphJobProjection({ phase: "accepted", dispatched: true }), { waiting: false, accepted: true, status: "resolved" });
console.log("taskquay: full sources, excluded dispatch, manual acceptance passed");
const now = Date.now();
const cfg = { connected: true, transport: "online", lastCheckedAt: new Date(now).toISOString(),
  herdrTransport: "online", herdrLastCheckedAt: new Date(now).toISOString(), jobs: [{ phase: "running" }] };
assert.equal(taskquayStatus(cfg, now).short, "运行 1");
assert.equal(taskquayStatus({ ...cfg, transport: "offline" }, now).online, false);
assert.match(taskquayStatus({ ...cfg, transport: "offline" }, now).label, /状态未知/);
assert.equal(taskquayStatus(cfg, now + 76000).online, false, "stale cache must never claim running");
assert.equal(taskquayStatus({ ...cfg, connected: false }, now).online, false);
assert.equal(taskquayStatus({ ...cfg, jobs: [{ phase: "blocked" }] }, now).short, "受阻 1");
assert.match(taskquayStatus({ ...cfg, jobs: [] }, now).label, /空闲/);
assert.match(taskquayStatus({ ...cfg, jobs: [], herdrSubmissions: [{ phase: "waiting_input" }, { phase: "running" }] }, now).label,
  /运行 1.*需要你 1/);
assert.match(taskquayStatus({ ...cfg, jobs: [], herdrTransport: "offline" }, now).label, /Herdr 状态未知/);
console.log("taskquay: live, stale, offline, unpaired and blocked status passed");
const project = createUserNode(emptyGraph(), { type: "Project", title: "TEST ONLY 项目整体推进" });
const pg = project.graph, pid = project.nodeId;
for (let i = 0; i < 25; i++) {
  const child = createUserNode(pg, { type: "Task", title: `子任务${i}`, parentId: pid });
  pg.nodes[child.nodeId].auto.messageRefs = [{ conversationId: "project-source", messageId: String(i) }];
}
assert.equal(mayPlan(pg, pid), true);
assert.equal(selectedWorkId({ graph: pg, selectedNodeId: pid }), pid);
const pc = await fullTaskContext(pg, pid, async () => ({ messages: Object.fromEntries(
  Array.from({length:25}, (_, i) => [String(i), { source: { role:"user", text:`完整项目原文${i}` } }])) }), "F:/TEST-ONLY");
const parsed = JSON.parse(pc.context);
assert.equal(parsed.graphContext.scope, "project");
assert.equal(parsed.graphContext.nodes.length, 26);
assert.equal(parsed.sources.length, 25, "project context must not use the small-task 20-node truncation");
assert.equal(parsed.graphContext.task_id, pid);
assert.match(parsed.graphContext.instructions, /不逐个派发/);
pg.priority.excludedTaskIds = [pid];
assert.equal(mayPlan(pg, pid), false);
console.log("taskquay: project scope and complete descendant context passed");
