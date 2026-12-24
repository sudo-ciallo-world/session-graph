import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as core from "./graph-core.js";
import { batchTaskMetadata, hasUserStructureOverride } from "./priority-core.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { priorityTaskIds } from "./priority-coverage.js";
import { inboxContextNodes, boundSemanticInput, contextEdges } from "./semantic-work.js";
import { boundReorganizationInput, REORGANIZATION_LIMITS } from "./reorganization-safety.js";
import { activeReorganizationInput } from "./reorganization-batches.js";
import { withGoalChannels } from "./goal-channels.js";

const source = await readFile(new URL("./background.js", import.meta.url), "utf8");
const context = vm.createContext({ ...core, batchTaskMetadata, hasUserStructureOverride, openSourceConversationIds, priorityTaskIds,
  inboxContextNodes, boundSemanticInput, contextEdges, boundReorganizationInput, activeReorganizationInput, withGoalChannels,
  INBOX_CONVERSATION_ID: "ctg-inbox" });
for (const [start, end] of [
  ["function nodeView(", "function pendingMessages("],
  ["function liveNode(", "function schedulePriorityReview("],
]) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  vm.runInContext(source.slice(from, to), context);
}
const audit = graph => {
  const tasks = context.openTaskSnapshot(graph);
  const input = context.buildReorganizationInput(graph, "", tasks);
  assert.equal(input.tasks.length, tasks.taskIds.length);
  const bytes = Buffer.byteLength(JSON.stringify(input));
  assert.ok(bytes <= REORGANIZATION_LIMITS.maxBytes);
  return { nodes: input.graph.nodes.length, tasks: input.tasks.length, bytes,
    limitBytes: REORGANIZATION_LIMITS.maxBytes, allScopeIdsPreserved: input.snapshot_budget.all_scope_ids_preserved };
};
{
  const graph = core.emptyGraph();
  graph.nodes.project = { id: "project", type: "Project", auto: {}, user: {} };
  graph.nodes.waiting = { id: "waiting", type: "Task", auto: { parentId: "project" }, user: { waiting: true } };
  graph.nodes.child = { id: "child", type: "Conclusion", auto: { parentId: "waiting" }, user: {} };
  const tasks = context.openTaskSnapshot(graph);
  const input = context.buildReorganizationInput(graph, "", tasks);
  assert.deepEqual(Array.from(tasks.taskIds), ["waiting"]);
  assert.deepEqual(Array.from(input.graph.nodes, n => n.id).sort(), ["child", "project", "waiting"]);
}

if (process.argv.includes("--audit-stdin")) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const graph = core.normalizeGraph(JSON.parse(Buffer.concat(chunks).toString()));
  console.log(JSON.stringify({ audit: audit(graph) }));
} else {
  const graph = core.emptyGraph();
  for (let i = 0; i < 1200; i++) {
    const id = `test_task_${i}`;
    graph.nodes[id] = { id, type: "Task", source: {}, user: {},
      auto: { title: id, status: "normal", parentId: null, summary: "TEST ONLY existing task",
        messageRefs: [{ conversationId: "ctg-inbox", messageId: id }] } };
  }
  graph.bindings["herdr:test"] = { taskId: "test_task_1199" };
  graph.nodes.test_result = { id: "test_result", type: "Conclusion", source: {}, user: {},
    auto: { title: "TEST ONLY result", parentId: "test_task_1199", status: "normal" } };
  graph.conversationIds.push("ctg-inbox");
  // Bound conversation: only its own Task branch goes to the model.
  const local = context.buildLocalGraph(graph, "herdr:test");
  assert.equal(local.scope, "task_branch");
  assert.equal(JSON.stringify(local.nodes.map(n => n.id).sort()), JSON.stringify(["test_result", "test_task_1199"]));
  assert.equal(local.binding.taskId, "test_task_1199");
  assert.equal(local.closed_tasks.length, 0);
  // Unbound conversation: the whole active catalog, titles only.
  const catalog = context.buildLocalGraph(graph, "herdr:unbound");
  assert.equal(catalog.scope, "task_catalog");
  assert.equal(catalog.nodes.filter(n => n.type === "Task").length, 1200);
  assert.ok(catalog.nodes.every(n => n.summary === ""), "catalog entries carry titles only");
  const bounded = boundSemanticInput({ local_graph: catalog, new_messages: [] });
  assert.equal(bounded.local_graph.nodes.length, 1200);
  assert.equal(Object.keys(bounded).slice(0, 2).join(), "local_graph,new_messages");
  console.log(JSON.stringify({ passed: true, boundBranch: local.nodes.length, existingTaskCatalog: 1200, reorganization: audit(graph) }));
}
