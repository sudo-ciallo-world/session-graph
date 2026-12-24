import assert from "node:assert/strict";
import {
  ESTIMATE_MINUTE_BUCKETS,
  createUserNode,
  effectiveOrder,
  effectiveUserPriority,
  emptyGraph,
  isUserKept,
  nodeEstimateSnapshot,
  patchUserNode
} from "./graph-core.js";
import {
  applyManualNodeDrop,
  applyPriorityReview,
  recomputePriorityOrder,
  taskMetaFromGraph
} from "./priority-core.js";

// TEST ONLY: a user's hand-set priority is an instruction the review must
// respect, and an AI exclusion must stay visible and reversible.
function task(graph, title, priority) {
  const created = createUserNode(graph, { type: "Task", title });
  if (priority) patchUserNode(created.graph, created.nodeId, { priority });
  return created;
}

// A manual duration is stored on the node and always wins over the AI estimate.
// Clearing both values returns the node to the existing cold-start estimate.
{
  const created = task(emptyGraph(), "TEST ONLY manual estimate", "");
  const graph = review(
    created.graph,
    [created.nodeId],
    {},
    {},
    { [created.nodeId]: { p50: 30, p80: 60, basis: "AI cold start" } }
  );
  patchUserNode(graph, created.nodeId, {
    estimatedMinutesP50: 120,
    estimatedMinutesP80: 180
  });
  const manual = nodeEstimateSnapshot(graph, graph.nodes[created.nodeId]);
  assert.equal(manual.estimatedMinutesP50, 120);
  assert.equal(manual.estimatedMinutesP80, 180);
  assert.equal(manual.estimateModel, "manual");
  assert.equal(manual.estimateBasis, "用户手动设置");
  assert.throws(
    () => patchUserNode(graph, created.nodeId, {
      estimatedMinutesP50: 180,
      estimatedMinutesP80: 120
    }),
    /P80/
  );
  assert.deepEqual(ESTIMATE_MINUTE_BUCKETS, [15, 30, 60, 90, 120, 180, 240, 360]);
  patchUserNode(graph, created.nodeId, {
    estimatedMinutesP50: null,
    estimatedMinutesP80: null
  });
  const automatic = nodeEstimateSnapshot(graph, graph.nodes[created.nodeId]);
  assert.equal(automatic.estimatedMinutesP50, 0, "没有 AI 估时了，清掉手动值就是没有");
  assert.equal(automatic.estimatedMinutesP80, 0);
  console.log("priority: manual estimate override and clear passed");
}

function review(graph, ids, decisions, ranks = {}) {
  const taskMeta = Object.fromEntries(
    ids.map((id) => [id, taskMetaFromGraph(graph, graph.nodes[id])])
  );
  return applyPriorityReview(
    graph,
    {
      tasks: ids.map((id, index) => ({
        id,
        rank: ranks[id] ?? index + 1,
        priority_layer: "P3",
        importance_tier: "medium",
        urgency_tier: "low",
        decision: decisions[id] || "keep",
        waiting: false,
        reason: "TEST ONLY"
      })),
      questions: [],
      preference_diff: { summary: "", reason: "", replacement_text: "" }
    },
    {
      taskIds: ids,
      taskMeta,
      preferenceText: "TEST ONLY",
      model: "TEST ONLY"
    }
  );
}

// 12-24: 不再估任务时长。排序请求不带估时字段，旧记录里的估时也在下一次排序时清掉。
{
  const created = task(emptyGraph(), "TEST ONLY no estimate", "");
  const other = task(created.graph, "TEST ONLY untouched", "");
  const meta = taskMetaFromGraph(other.graph, other.graph.nodes[created.nodeId]);
  assert.ok(!Object.keys(meta).some((key) => key.includes("estimate")));
  const first = review(other.graph, [created.nodeId, other.nodeId], {});
  first.priority.items[other.nodeId].estimatedMinutesP50 = 60;
  first.priority.items[other.nodeId].estimateBasis = "old";
  const next = review(first, [created.nodeId], {});
  for (const id of [created.nodeId, other.nodeId])
    assert.ok(!Object.keys(next.priority.items[id]).some((key) => /estimate/i.test(key)), id);
  console.log("priority: no duration estimate requested or stored");
}

// 1. Priorities round-trip through the node and reject unknown values.
{
  const created = task(emptyGraph(), "TEST ONLY 高优先级", "high");
  const node = created.graph.nodes[created.nodeId];
  assert.equal(effectiveUserPriority(node), "high");
  patchUserNode(created.graph, created.nodeId, { priority: "urgent" });
  assert.equal(effectiveUserPriority(node), "", "unknown values must clear, not persist");
  patchUserNode(created.graph, created.nodeId, { priority: "low" });
  assert.equal(effectiveUserPriority(node), "low");
  console.log("priority: set, clear and reject passed");
}

// Waiting changes reuse the last review locally; no new model result is needed
// merely to refresh the priority rail's waiting badge.
{
  const created = task(emptyGraph(), "TEST ONLY 等待状态本地同步", "");
  const graph = review(created.graph, [created.nodeId], {});
  patchUserNode(graph, created.nodeId, { waiting: true });
  recomputePriorityOrder(graph);
  assert.equal(graph.priority.items[created.nodeId].waiting, true);
  patchUserNode(graph, created.nodeId, { waiting: false });
  recomputePriorityOrder(graph);
  assert.equal(graph.priority.items[created.nodeId].waiting, false);
  console.log("priority: waiting badge recomputes locally passed");
}

// 2. The AI may not exclude a Task the user prioritized; the AI opinion is kept.
{
  const a = task(emptyGraph(), "TEST ONLY 用户设为高", "high");
  const b = createUserNode(a.graph, { type: "Task", title: "TEST ONLY AI 要排除" });
  const ids = [a.nodeId, b.nodeId];
  const graph = review(a.graph, ids, { [a.nodeId]: "exclude", [b.nodeId]: "exclude" });
  assert.deepEqual(graph.priority.excludedTaskIds, [b.nodeId], "only the unprioritized task may be excluded");
  assert.ok(graph.priority.orderedTaskIds.includes(a.nodeId));
  assert.equal(graph.priority.items[a.nodeId].decision, "keep");
  assert.equal(graph.priority.items[a.nodeId].decisionOverride, "exclude");
  assert.equal(graph.priority.items[a.nodeId].userPriority, "high");
  assert.match(
    graph.priority.changes.find((c) => c.taskId === a.nodeId)?.reason || "",
    /手动保留/
  );
  console.log("priority: user priority overrides AI exclude passed");
}

// 3. A user-restored Task stays out of excludedTaskIds on the next review.
{
  const a = task(emptyGraph(), "TEST ONLY 被排除后恢复", "");
  const graph = review(a.graph, [a.nodeId], { [a.nodeId]: "exclude" });
  assert.deepEqual(graph.priority.excludedTaskIds, [a.nodeId]);
  patchUserNode(graph, a.nodeId, { keep: true });
  assert.ok(isUserKept(graph.nodes[a.nodeId]));
  const again = review(graph, [a.nodeId], { [a.nodeId]: "exclude" });
  assert.deepEqual(again.priority.excludedTaskIds, [], "a restored task must not be re-excluded");
  assert.ok(again.priority.orderedTaskIds.includes(a.nodeId));
  assert.equal(again.priority.items[a.nodeId].decisionOverride, "exclude");
  console.log("priority: user restore survives the next review passed");
}

// 4. When the AI returns the same rank for two Tasks, the hand-set priority
//    decides which comes first instead of the input order.
{
  const low = task(emptyGraph(), "TEST ONLY 低", "low");
  const high = createUserNode(low.graph, { type: "Task", title: "TEST ONLY 高" });
  patchUserNode(high.graph, high.nodeId, { priority: "high" });
  const base = high.graph;
  const graph = review(
    base,
    [low.nodeId, high.nodeId],
    {},
    { [low.nodeId]: 1, [high.nodeId]: 1 }
  );
  assert.deepEqual(
    graph.priority.orderedTaskIds,
    [high.nodeId, low.nodeId],
    "tied ranks must let the user priority break the tie"
  );
  console.log("priority: user priority breaks rank ties passed");
}

// 5. A Task with no user priority is still the AI's to exclude.
{
  const a = task(emptyGraph(), "TEST ONLY 由 AI 决定", "");
  const graph = review(a.graph, [a.nodeId], { [a.nodeId]: "exclude" });
  assert.deepEqual(graph.priority.excludedTaskIds, [a.nodeId]);
  assert.equal(graph.priority.items[a.nodeId].decisionOverride, "");
  console.log("priority: unassigned task still follows the AI passed");
}

// 6. A dragged slot outranks the AI order: the pinned Task keeps its position
//    even when the model ranks it last.
{
  const a = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY A" });
  const b = createUserNode(a.graph, { type: "Task", title: "TEST ONLY B" });
  const c = createUserNode(b.graph, { type: "Task", title: "TEST ONLY C" });
  const ids = [a.nodeId, b.nodeId, c.nodeId];
  // The user dragged C to the top of the list.
  patchUserNode(c.graph, c.nodeId, { priorityRank: 0 });
  const graph = review(
    c.graph,
    ids,
    {},
    // The AI believes A is first and C is last.
    { [a.nodeId]: 1, [b.nodeId]: 2, [c.nodeId]: 3 }
  );
  assert.equal(graph.priority.orderedTaskIds[0], c.nodeId,
    "a hand-dragged task must keep the slot the user gave it");
  assert.equal(graph.priority.items[c.nodeId].userRank, 0);
  assert.deepEqual(
    graph.priority.orderedTaskIds.slice().sort(),
    ids.slice().sort(),
    "pinning must not drop any task"
  );
  // The tasks the user never placed still follow the AI order.
  assert.deepEqual(graph.priority.orderedTaskIds.slice(1), [a.nodeId, b.nodeId]);
  console.log("priority: dragged slot outranks AI order passed");
}

// 7. Clearing a pin hands the Task back to the AI.
{
  const a = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY A" });
  const b = createUserNode(a.graph, { type: "Task", title: "TEST ONLY B" });
  patchUserNode(b.graph, b.nodeId, { priorityRank: 0 });
  const base = b.graph;
  patchUserNode(base, b.nodeId, { priorityRank: null });
  assert.equal(effectiveUserPriority(base.nodes[b.nodeId]), "");
  assert.equal(base.nodes[b.nodeId].user.priorityRank, undefined,
    "clearing must remove the pin, not store 0");
  // With no pin, release before pinning: the AI order decides again.
  const graph = review(base, [a.nodeId, b.nodeId], {}, { [a.nodeId]: 1, [b.nodeId]: 2 });
  assert.deepEqual(graph.priority.orderedTaskIds, [a.nodeId, b.nodeId]);
  assert.equal(graph.priority.items[b.nodeId].userRank, null);
  console.log("priority: releasing a pin returns control to the AI passed");
}

// 8. Two pinned tasks keep their relative slots; unpinned ones fill the gaps.
{
  const a = createUserNode(emptyGraph(), { type: "Task", title: "TEST ONLY A" });
  const b = createUserNode(a.graph, { type: "Task", title: "TEST ONLY B" });
  const c = createUserNode(b.graph, { type: "Task", title: "TEST ONLY C" });
  const d = createUserNode(c.graph, { type: "Task", title: "TEST ONLY D" });
  const ids = [a.nodeId, b.nodeId, c.nodeId, d.nodeId];
  patchUserNode(d.graph, c.nodeId, { priorityRank: 1 });
  patchUserNode(d.graph, d.nodeId, { priorityRank: 2 });
  const graph = review(
    d.graph,
    ids,
    {},
    // The AI wants A last, which would collide with the pinned block.
    { [a.nodeId]: 4, [b.nodeId]: 1, [c.nodeId]: 2, [d.nodeId]: 3 }
  );
  const order = graph.priority.orderedTaskIds;
  assert.deepEqual(order.slice().sort(), ids.slice().sort(), "no task may be lost");
  assert.ok(order.indexOf(c.nodeId) < order.indexOf(d.nodeId),
    "two pinned tasks keep their relative order");
  console.log("priority: multiple pins keep relative order passed");
}

// Manual importance must matter even when model ranks are distinct.
{
  const a = task(emptyGraph(), "TEST ONLY AI first", "");
  const b = task(a.graph, "TEST ONLY user high", "high");
  const ids = [a.nodeId, b.nodeId];
  const graph = review(b.graph, ids, {}, { [a.nodeId]: 1, [b.nodeId]: 99 });
  assert.equal(graph.priority.orderedTaskIds[0], b.nodeId);
  assert.equal(graph.priority.items[b.nodeId].importanceTier, "high");
}

// Deleted/completed neighbours can leave several pins beyond the list end.
{
  const a = task(emptyGraph(), "TEST ONLY clamped A", "");
  const b = task(a.graph, "TEST ONLY clamped B", "");
  patchUserNode(b.graph, a.nodeId, { priorityRank: 99 });
  patchUserNode(b.graph, b.nodeId, { priorityRank: 100 });
  const ids = [a.nodeId, b.nodeId];
  const graph = review(b.graph, ids, {});
  assert.deepEqual(graph.priority.orderedTaskIds, ids);
}

// A left/right canvas drop fixes the complete sibling row and rewrites only
// those Tasks' occupied global priority slots.
{
  const project = createUserNode(emptyGraph(), {
    type: "Project",
    title: "TEST ONLY project"
  });
  const a = createUserNode(project.graph, {
    type: "Task", title: "TEST ONLY A", parentId: project.nodeId
  });
  const b = createUserNode(a.graph, {
    type: "Task", title: "TEST ONLY B", parentId: project.nodeId
  });
  const c = createUserNode(b.graph, {
    type: "Task", title: "TEST ONLY C", parentId: project.nodeId
  });
  const outside = createUserNode(c.graph, {
    type: "Task", title: "TEST ONLY outside"
  });
  const reviewed = review(
    outside.graph,
    [a.nodeId, outside.nodeId, b.nodeId, c.nodeId],
    {}
  );
  const dropped = applyManualNodeDrop(reviewed, {
    nodeId: c.nodeId,
    targetId: a.nodeId,
    position: "before",
    orderedSiblingIds: [c.nodeId, a.nodeId, b.nodeId]
  });
  assert.deepEqual(
    [c.nodeId, a.nodeId, b.nodeId].map(
      (id) => effectiveOrder(dropped.graph.nodes[id])
    ),
    [0, 1, 2]
  );
  assert.deepEqual(
    dropped.graph.priority.orderedTaskIds,
    [c.nodeId, outside.nodeId, a.nodeId, b.nodeId],
    "unrelated global slots must stay in place"
  );
  assert.equal(dropped.priorityChanged, true);
  console.log("priority: canvas sibling order syncs occupied global slots passed");
}

console.log("priority contract: all checks passed");
