import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import vm from "node:vm";
import * as core from "./graph-core.js";
import * as safety from "./reorganization-safety.js";
import * as batches from "./reorganization-batches.js";
import * as scope from "./reorganization-scope.js";
import { applyReorganization, applyPriorityReview, batchTaskMetadata, hasUserStructureOverride } from "./priority-core.js";
import { openSourceConversationIds } from "./conversation-presence.js";
import { priorityTaskIds } from "./priority-coverage.js";
import { recoverSemanticState } from "./semantic-lifecycle.js";
import { baselinePartition } from "./audit-reorg-cost-baseline.mjs";
import { withGoalChannels } from "./goal-channels.js";
import { supplementTaskMessageRefs } from "./task-message-evidence.js";

const source = await readFile(new URL("./background.js", import.meta.url), "utf8");
function context(extra = {}) {
  const ctx = vm.createContext({ ...core, ...safety, ...batches, ...scope, batchTaskMetadata,
    hasUserStructureOverride, openSourceConversationIds, priorityTaskIds, console,
    structuredClone, Set, Map, Date, applyReorganization, applyPriorityReview,
    withGoalChannels, supplementTaskMessageRefs, loadEvidence: async () => ({ messages: {} }),
    refreshGoalChannels: async () => {},
    INBOX_CONVERSATION_ID: "ctg-inbox", ...extra });
  const start = source.indexOf("function liveNode(");
  vm.runInContext(source.slice(start, source.indexOf("function schedulePriorityReview(", start)), ctx);
  return ctx;
}
function node(id, parentId = null, type = "Task", user = {}) {
  return { id, type, source: {}, user, auto: { title: id, summary: "", status: "normal", parentId,
    messageRefs: [{ conversationId: "ctg-inbox", messageId: id }] } };
}
const noop = () => ({ patch: { merges: [], splits: [], update_nodes: [], add_edges: [], remove_edge_ids: [] }, model: "MOCK" });
function fixture(count = 2000) {
  const graph = core.emptyGraph();
  graph.conversationIds = ["ctg-inbox"];
  const evidence = [];
  for (let i = 0; i < count; i++) {
    const id = `TEST_ONLY_task_${i}`;
    graph.nodes[id] = node(id);
    graph.nodes[id].auto.title = `TEST ONLY 第${i}项交付目标`;
    graph.nodes[id].auto.summary = "TEST ONLY material and visible output. ".repeat(12);
    if (i) graph.edges[`edge_${i}`] = { id: `edge_${i}`, from: `TEST_ONLY_task_${i - 1}`, to: id, type: "related_to", user: {} };
    evidence.push({ conversation_id: "ctg-inbox", message_id: id, chunks: [
      { start: 0, end: 1500, facts: [{ node_id: id, title: id, summary: "TEST ONLY source fact. ".repeat(50) }] },
    ] });
  }
  const ctx = context();
  const raw = ctx.buildRawReorganizationInput(graph, "", ctx.openTaskSnapshot(graph), evidence);
  return { graph, raw };
}

test("active mixed scope sends complete evidence on every round", async () => {
  const { raw } = fixture();
  const original = structuredClone(raw);
  for (const n of raw.graph.nodes.slice(300)) n.status = "resolved";
  const active = batches.activeReorganizationInput(raw);
  assert.equal(active.tasks.length, 300);
  assert.equal(active.source_evidence.length, 300);
  const first = { input: active };
  const second = { input: batches.activeReorganizationInput(raw) };
  assert.deepEqual(second.input.source_evidence, first.input.source_evidence);
  assert.ok(!source.includes("partitionReorganizationInput(incremental.input)"));
  const rows = [];
  // The old builder already excluded resolved Task details, but still sent all
  // session evidence. Keep that distinction in the realistic baseline.
  const legacyMixed = { ...original,
    graph: { nodes: original.graph.nodes.slice(0, 300), edges: original.graph.edges.slice(0, 299) },
    tasks: original.tasks.slice(0, 300) };
  for (const [name, input] of [["before-2000-active", original], ["before-300-active", legacyMixed]]) {
    const structure = baselinePartition(input);
    if (name === "before-2000-active") assert.equal(structure.length, 23);
    const reviews = batches.finalReorganizationReviewInputs(input, structure.length);
    const order = batches.priorityOrderInput(input, reviews.map(r => ({
      tasks: r.tasks.map(t => ({ id: t.id, importance_tier: "medium", reason: "TEST ONLY" })),
    })), structure.length + reviews.length + 1);
    const bytes = [...structure, ...reviews, order].reduce((sum, x) => sum + batches.reorganizationInputBytes(x), 0);
    rows.push({ name, structure: structure.length, reviews: reviews.length, ordering: 1,
      calls: structure.length + reviews.length + 1, input_bytes: bytes,
      estimated_input_tokens_bytes_div_3: Math.ceil(bytes / 3) });
  }
  for (const [name, input] of [["2000-active", original], ["300-active-first", first.input],
    ["300-active-repeat-full", second.input]]) {
    const structure = batches.partitionReorganizationInput(input);
    const reviews = batches.finalReorganizationReviewInputs(input, structure.length);
    const order = batches.priorityOrderInput(input, reviews.map(r => ({
      tasks: r.tasks.map(t => ({ id: t.id, importance_tier: "medium", reason: "TEST ONLY" })),
    })), structure.length + reviews.length + 1);
    const bytes = [...structure, ...reviews, order].reduce((sum, x) => sum + batches.reorganizationInputBytes(x), 0);
    const row = { name, structure: structure.length, reviews: reviews.length, ordering: 1,
      calls: structure.length + reviews.length + 1, input_bytes: bytes,
      estimated_input_tokens_bytes_div_3: Math.ceil(bytes / 3),
      serial_request_units: structure.length + reviews.length + 1,
      parallel_3_request_units: Math.ceil(structure.length / 3) + Math.ceil(reviews.length / 3) + 1 };
    rows.push(row);
    if (name.startsWith("300")) {
      // 120 listed cards per structure batch keeps replies under the output cap.
      assert.ok(row.calls <= 7, JSON.stringify(row));
      assert.ok(row.estimated_input_tokens_bytes_div_3 <= 600000);
    }
  }
  await mkdir(new URL("./artifacts/merge-regen-20261030/", import.meta.url), { recursive: true });
  await writeFile(new URL("./artifacts/merge-regen-20261030/cost.json", import.meta.url), JSON.stringify(rows, null, 2));
});

test("inactive ancestors are catalog-only; parked tasks remain reviewable", () => {
  const { raw } = fixture(4);
  raw.graph.nodes[0].status = "resolved";
  raw.graph.nodes[1].parent_id = raw.graph.nodes[0].id;
  raw.graph.nodes[2].status = "parked";
  raw.graph.nodes[3].hidden = true;
  const scoped = batches.activeReorganizationInput(raw);
  assert.equal(scoped.tasks.length, 2);
  assert.equal(scoped.graph.nodes[0].context_only, true);
  assert.equal(scoped.graph.nodes[0].summary, undefined);
  assert.equal(scoped.source_evidence.length, 2);
  assert.equal(scoped.graph.edges.length, raw.graph.edges.length);
  assert.equal(scoped.graph.nodes.find(n => n.id === raw.graph.nodes[3].id).summary, undefined);
  assert.ok(batches.partitionReorganizationInput(scoped).every(b => b.batch_catalog.length === 3));
});

test("finished cards inside an active Task are movable structure_only nodes", () => {
  const raw = { tasks: [{ id: "task" }], source_evidence: [], graph: { edges: [], nodes: [
    { id: "project", type: "Project", title: "P", status: "normal", parent_id: "" },
    { id: "task", type: "Task", title: "T", status: "active", parent_id: "project" },
    { id: "entry", type: "Decision", title: "TEST ONLY entry", status: "normal", parent_id: "task" },
    { id: "done", type: "Question", title: "TEST ONLY finished question with a long title over 64 chars ......",
      summary: "S", status: "resolved", parent_id: "task", message_refs: [{ conversation_id: "c", message_id: "m" }] },
    { id: "doneKid", type: "Conclusion", title: "K", status: "resolved", parent_id: "done" },
    { id: "openKid", type: "Question", title: "O", status: "normal", parent_id: "done" },
    { id: "oldTask", type: "Task", title: "R", status: "resolved", parent_id: "project" },
    { id: "oldKid", type: "Question", title: "RK", status: "resolved", parent_id: "oldTask" },
    { id: "gone", type: "Question", title: "G", status: "resolved", parent_id: "task", hidden: true },
  ] } };
  const first = batches.activeReorganizationInput(raw);
  const byId = Object.fromEntries(first.graph.nodes.map(n => [n.id, n]));
  for (const id of ["done", "doneKid"]) assert.equal(byId[id].structure_only, true);
  assert.equal(byId.done.title, raw.graph.nodes[3].title);
  assert.equal(byId.done.message_refs, undefined);
  assert.equal(byId.done.context_only, undefined);
  assert.equal(byId.project.structure_only, undefined);
  for (const id of ["oldTask", "oldKid", "gone"]) assert.equal(byId[id], undefined);
  assert.deepEqual(batches.activeReorganizationInput(first).graph.nodes, first.graph.nodes);
  const catalog = batches.partitionReorganizationInput(raw)[0].batch_catalog.map(row => row[0]);
  assert.ok(catalog.includes("done") && catalog.includes("doneKid"));

  const graph = core.emptyGraph();
  for (const [id, parent, type, status] of [["project", null, "Project"], ["task", "project", "Task"],
    ["entry", "task", "Decision"], ["done", "task", "Question", "resolved"], ["other", "task", "Question"]]) {
    graph.nodes[id] = node(id, parent, type);
    if (status) graph.nodes[id].auto.status = status;
  }
  graph.nodes.locked = node("locked", "task", "Question", { type: "Question", lockedFields: { type: true } });
  const result = { merges: [{ source_id: "done", target_id: "entry", reason: "" }], splits: [], add_edges: [],
    remove_edge_ids: [], update_nodes: [
      { id: "done", title: "renamed", summary: "x", status: "normal", type: null, parent_id: "entry", order: 1 },
      { id: "other", title: null, summary: null, status: null, type: "Task", parent_id: "project", order: null },
      { id: "locked", title: null, summary: null, status: null, type: "Task", parent_id: null, order: null },
    ] };
  const after = applyReorganization(graph, result, { nodeIds: Object.keys(graph.nodes), edgeIds: [],
    structureOnlyIds: ["done"] });
  assert.equal(core.effectiveParentId(after.nodes.done), "entry");
  assert.equal(core.effectiveTitle(after.nodes.done), "done");
  assert.equal(core.effectiveStatus(after.nodes.done), "resolved");
  assert.equal(core.isNodeHidden(after.nodes.done), false);
  assert.equal(core.effectiveType(after.nodes.other), "Task");
  assert.equal(core.effectiveParentId(after.nodes.other), "project");
  assert.equal(core.effectiveType(after.nodes.locked), "Question");
});

test("reorganization rewords finished Questions and moves order-only locked cards", () => {
  const graph = core.emptyGraph();
  for (const [id, parent, type] of [["project", null, "Project"], ["task", "project", "Task"],
    ["entry", "task", "Question"], ["done", "task", "Question"], ["note", "task", "Conclusion"],
    ["other", "project", "Task"]]) graph.nodes[id] = node(id, parent, type);
  for (const id of ["done", "note"]) graph.nodes[id].auto.status = "resolved";
  // Dragging "entry" stamped a manual order on its whole sibling row.
  graph.nodes.row = node("row", "task", "NextAction", { order: 2, manualOrder: true, lockedFields: { order: true } });
  graph.nodes.pinned = node("pinned", "task", "NextAction", { parentId: "task", lockedFields: { parentId: true } });
  const update = (id, fields) => ({ id, title: null, summary: null, status: null, type: null,
    parent_id: null, order: null, ...fields });
  const after = applyReorganization(graph, { merges: [], splits: [], add_edges: [], remove_edge_ids: [],
    update_nodes: [
      update("done", { title: "TEST ONLY 这个方案可行吗？", summary: "x", parent_id: "entry" }),
      update("note", { title: "TEST ONLY 改写结论？", parent_id: "done" }),
      update("row", { parent_id: "entry" }),
      update("pinned", { parent_id: "other" }),
    ] }, { nodeIds: Object.keys(graph.nodes), edgeIds: [], structureOnlyIds: ["done", "note"] });
  assert.equal(core.effectiveTitle(after.nodes.done), "TEST ONLY 这个方案可行吗？");
  assert.equal(core.effectiveSummary(after.nodes.done), core.effectiveSummary(graph.nodes.done));
  assert.equal(core.effectiveTitle(after.nodes.note), "note");
  assert.equal(core.effectiveParentId(after.nodes.note), "done");
  assert.equal(core.effectiveParentId(after.nodes.row), "entry");
  assert.equal(after.nodes.row.user.lockedFields.order, undefined);
  assert.equal(core.effectiveParentId(after.nodes.pinned), "task");
});

test("structure batches keep each Task subtree contiguous and cap listed cards", () => {
  const nodes = [{ id: "project", type: "Project", title: "P", status: "normal", parent_id: "", order: 0 }];
  for (const t of [0, 1, 2]) {
    nodes.push({ id: `t${t}`, type: "Task", title: `T${t}`, status: "active", parent_id: "project", order: t });
    for (let i = 0; i < 6; i++) nodes.push({ id: `t${t}c${i}`, type: "Question", title: "TEST ONLY",
      status: "normal", parent_id: `t${t}`, order: i });
  }
  const raw = { tasks: [0, 1, 2].map(t => ({ id: `t${t}` })), source_evidence: [], graph: { nodes, edges: [] } };
  const inputs = batches.partitionReorganizationInput(raw, { ...safety.REORGANIZATION_LIMITS, maxDetailNodes: 8 });
  assert.equal(inputs.length, 3);
  const owners = inputs.map(input => new Set(input.graph.nodes.filter(n => n.type === "Question")
    .map(n => n.parent_id)));
  assert.deepEqual(owners.map(set => [...set]), [["t0"], ["t1"], ["t2"]]);
});

test("edges ride with their cards and their endpoints count toward the card cap", () => {
  const nodes = [{ id: "project", type: "Project", title: "P", status: "normal", parent_id: "", order: 0 }];
  const edges = [];
  for (const t of [0, 1, 2]) {
    nodes.push({ id: `t${t}`, type: "Task", title: `T${t}`, status: "active", parent_id: "project", order: t });
    for (let i = 0; i < 6; i++) nodes.push({ id: `t${t}c${i}`, type: "Question", title: "TEST ONLY",
      status: "normal", parent_id: `t${t}`, order: i });
    for (let i = 1; i < 6; i++) edges.push({ id: `e${t}-${i}`, from: `t${t}c0`, to: `t${t}c${i}`, type: "related" });
  }
  edges.push({ id: "cross", from: "t0c1", to: "t2c3", type: "related" });
  const raw = { tasks: [0, 1, 2].map(t => ({ id: `t${t}` })), source_evidence: [], graph: { nodes, edges } };
  const inputs = batches.partitionReorganizationInput(raw, { ...safety.REORGANIZATION_LIMITS, maxDetailNodes: 8 });
  // No trailing edge-only batch: each Task's edges arrive with its own cards.
  assert.equal(inputs.length, 3);
  for (const [t, input] of inputs.entries()) {
    const ids = input.graph.edges.map(e => e.id);
    for (let i = 1; i < 6; i++) assert.ok(ids.includes(`e${t}-${i}`), `e${t}-${i} in batch ${t}`);
  }
  assert.ok(inputs[2].graph.edges.some(e => e.id === "cross"));
  const listed = inputs.map(input => input.graph.nodes.filter(n => n.type === "Question").length);
  assert.ok(listed.every(n => n <= 8), String(listed));
});

test("2000-task input: bytes, complete topology/tasks/evidence, every batch <=768KiB", async () => {
  const { raw } = fixture();
  assert.throws(() => safety.boundReorganizationInput(raw),
    error => error.code === "REORGANIZATION_INPUT_TOO_LARGE");
  const inputs = batches.partitionReorganizationInput(raw);
  assert.ok(inputs.length > 1 && inputs.length <= batches.REORGANIZATION_MAX_BATCHES);
  const nodeIds = new Set(), edges = new Set(), tasks = new Set(), facts = [];
  for (const input of inputs) {
    assert.ok(batches.reorganizationInputBytes(input) <= safety.REORGANIZATION_LIMITS.maxBytes);
    const local = new Set(input.graph.nodes.map(n => n.id));
    input.graph.nodes.forEach(n => { nodeIds.add(n.id); if (n.parent_id) assert.ok(local.has(n.parent_id)); });
    input.graph.edges.forEach(e => { edges.add(e.id); assert.ok(local.has(e.from) && local.has(e.to)); });
    input.tasks.forEach(t => tasks.add(t.id));
    input.source_evidence.forEach(e => facts.push(...e.chunks.flatMap(c => c.facts)));
    assert.equal(input.batch_catalog.length, 2000);
  }
  assert.equal(nodeIds.size, raw.graph.nodes.length);
  assert.equal(edges.size, raw.graph.edges.length);
  assert.equal(tasks.size, raw.tasks.length);
  assert.equal(facts.length, 2000);
  assert.deepEqual(new Set(facts.map(f => f.node_id)), tasks);
  const finals = batches.finalReorganizationReviewInputs(raw, inputs.length);
  assert.ok(finals.every(input => input.tasks.length <= 100 &&
    batches.reorganizationInputBytes(input) <= safety.REORGANIZATION_LIMITS.maxBytes));
  assert.equal(finals.flatMap(input => input.tasks).length, 2000);
  const orderInput = batches.priorityOrderInput(raw, finals.map(input => ({
    tasks: input.tasks.map(task => ({ id: task.id, importance_tier: "medium", reason: "TEST ONLY" })),
  })), inputs.length + finals.length + 1);
  assert.ok(batches.reorganizationInputBytes(orderInput) <= safety.REORGANIZATION_LIMITS.maxBytes);
  const report = { kind: "synthetic_not_live", tasks: 2000, fields: batches.reorganizationFieldBytes(raw),
    graph_fields: batches.reorganizationFieldBytes(raw.graph),
    raw_bytes: batches.reorganizationInputBytes(raw), old_single_input: "REORGANIZATION_INPUT_TOO_LARGE",
    batches: inputs.length, total_calls: inputs.length + finals.length + 1,
    batch_bytes: inputs.map(batches.reorganizationInputBytes),
    review_batch_bytes: finals.map(batches.reorganizationInputBytes),
    order_bytes: batches.reorganizationInputBytes(orderInput) };
  await mkdir(new URL("./artifacts/reorg-size-20261030/", import.meta.url), { recursive: true });
  await writeFile(new URL("./artifacts/reorg-size-20261030/size.json", import.meta.url), JSON.stringify(report, null, 2));
});

test("cross-batch merges preserve refs, children and bindings; manual target stays unchanged", async () => {
  const graph = core.emptyGraph();
  graph.nodes.target = node("target", null, "Task", { title: "manual target", order: 5 });
  graph.nodes.source = node("source");
  graph.nodes.child = node("child", "source", "Conclusion");
  graph.bindings["ctg-inbox"] = { taskId: "source" };
  const result = await batches.requestReorganizationBatches([{ graph: { nodes: [graph.nodes.source] } },
    { graph: { nodes: [graph.nodes.target] } }], async (_, index) =>
    ({ ...noop(), patch: { merges: [{ source_id: "source", target_id: "target" }] } }));
  const updated = applyReorganization(graph, result.patch, {
    nodeIds: Object.keys(graph.nodes), edgeIds: [], conversationIds: ["ctg-inbox"],
  });
  assert.equal(updated.nodes.source.auto.mergedInto, "target");
  assert.equal(updated.nodes.child.auto.parentId, "target");
  assert.equal(updated.bindings["ctg-inbox"].taskId, "target");
  assert.equal(core.effectiveMessageRefs(updated.nodes.target).length, 2);
  assert.deepEqual(updated.nodes.target.user, { title: "manual target", order: 5, lockedFields: {}, messageRefs: [] });
  assert.equal(graph.nodes.source.auto.mergedInto, undefined);
});

test("protection, target completion/lock, child lock and scope still reject", () => {
  const graph = core.emptyGraph();
  graph.nodes.source = node("source");
  graph.nodes.target = node("target");
  const patch = { merges: [{ source_id: "source", target_id: "target" }] };
  for (const [id, user] of [["source", { title: "manual" }], ["target", { locked: true }],
    ["target", { accepted: true }], ["target", { status: "resolved" }]]) {
    const copy = structuredClone(graph); copy.nodes[id].user = user;
    assert.throws(() => applyReorganization(copy, patch));
  }
  graph.nodes.child = node("child", "source", "Branch", { lockedFields: { parentId: true } });
  assert.throws(() => applyReorganization(graph, patch));
  assert.throws(() => applyReorganization(graph, patch, { nodeIds: ["source"], edgeIds: [] }), /快照范围/);
});

test("old same-budget failure is requeued once; retries stop at three; worker recovers", () => {
  const state = { inputBudgetBytes: safety.REORGANIZATION_LIMITS.maxBytes, retryable: false,
    retryCount: 3, lastError: "重整快照超过扩容后的安全上限" };
  assert.equal(safety.refreshReorganizationBudget(state), true);
  assert.equal(safety.reorganizationRetryDelay(state), 0);
  assert.equal(safety.refreshReorganizationBudget(state), false);
  let next = state;
  for (let i = 0; i < 3; i++) next = safety.recordReorganizationFailure(next, 15, new Error("mock"), 0);
  assert.equal(safety.reorganizationRetryDelay(next, 1e9), null);
  const graph = core.emptyGraph();
  Object.assign(graph.reorganization, { status: "analyzing", historyPending: true });
  assert.equal(recoverSemanticState(graph), true);
  assert.equal(safety.reorganizationRetryDelay(graph.reorganization), 0);
});

test("batch failure aborts collection; conflicting/cyclic merge results reject", async () => {
  let calls = 0;
  await assert.rejects(batches.requestReorganizationBatches([{}, {}, {}], async () => {
    if (++calls === 2) throw new Error("MOCK failure");
    return noop();
  }), e => e.batchIndex === 2 && e.batchCount === 3);
  assert.equal(calls, 3);
  assert.throws(() => batches.combineReorganizationPatches([
    { patch: { merges: [{ source_id: "aaa", target_id: "bbb" }, { source_id: "bbb", target_id: "aaa" }] } },
  ]), /循环/);
  assert.throws(() => batches.combineReorganizationPatches([
    { patch: { merges: [{ source_id: "aaa", target_id: "bbb" }, { source_id: "aaa", target_id: "ccc" }] } },
  ]), /冲突/);
});

test("a later batch cannot redirect or reverse an earlier batch's merge", () => {
  const patch = batches.combineReorganizationPatches([
    { patch: { merges: [{ source_id: "aaa", target_id: "bbb" }, { source_id: "ccc", target_id: "ddd" }] } },
    { patch: { merges: [{ source_id: "aaa", target_id: "eee" }, { source_id: "ddd", target_id: "ccc" },
      { source_id: "bbb", target_id: "fff" }] } },
  ]);
  assert.deepEqual(patch.merges.map(m => [m.source_id, m.target_id]),
    [["aaa", "fff"], ["ccc", "ddd"], ["bbb", "fff"]]);
});

test("two batches rewording a shared ancestor merge field by field, owner first", () => {
  const patch = batches.combineReorganizationPatches([
    { patch: { update_nodes: [{ id: "aaa", title: "TEST ONLY owner", summary: "", source_message_ids: ["m1"] }] } },
    { patch: { update_nodes: [{ id: "aaa", title: "TEST ONLY context", summary: "TEST ONLY filled",
      status: "active", source_message_ids: ["m2"] }] } },
  ]);
  assert.deepEqual(patch.update_nodes, [{ id: "aaa", title: "TEST ONLY owner", summary: "TEST ONLY filled",
    source_message_ids: ["m1", "m2"], status: "active" }]);
  assert.throws(() => batches.combineReorganizationPatches([
    { patch: { splits: [{ source_id: "aaa", parts: [1] }, { source_id: "aaa", parts: [2] }] } },
  ]), /冲突/);
});

test("a shared card split differently by two batches keeps the owner's split", () => {
  const split = (tag, ids) => ({ source_id: "shared", reason: tag,
    new_nodes: ids.map(id => ({ id, title: `TEST ONLY ${tag} ${id}`, parent_id: null })),
    child_assignments: [{ child_id: "kid", new_parent_id: ids[0] }],
    add_edges: [{ from: ids[0], to: ids[1], type: "next" }] });
  const patch = batches.combineReorganizationPatches([
    { patch: { splits: [split("owner", ["own_a", "own_b"])] } },
    { patch: {
      splits: [split("context", ["ctx_a", "own_b"]),
        { source_id: "other", new_nodes: [{ id: "oth_a", parent_id: "ctx_a" }, { id: "oth_b", parent_id: null }],
          child_assignments: [{ child_id: "kid2", new_parent_id: "ctx_a" }, { child_id: "kid3", new_parent_id: "oth_b" }],
          add_edges: [{ from: "ctx_a", to: "oth_a" }] }],
      update_nodes: [{ id: "ctx_a", title: "TEST ONLY gone" }, { id: "kid4", parent_id: "ctx_a", title: "TEST ONLY kept" }],
      add_edges: [{ from: "ctx_a", to: "kid4" }, { from: "own_b", to: "kid4" }],
      merges: [{ source_id: "dup", target_id: "ctx_a" }, { source_id: "dup2", target_id: "own_a" }],
    } },
  ]);
  assert.deepEqual(patch.splits.map(s => [s.source_id, s.reason || ""]), [["shared", "owner"], ["other", ""]]);
  const other = patch.splits[1];
  assert.deepEqual(other.new_nodes.map(n => n.parent_id), [null, null]);
  assert.deepEqual(other.child_assignments, [{ child_id: "kid3", new_parent_id: "oth_b" }]);
  assert.deepEqual(other.add_edges, []);
  assert.deepEqual(patch.update_nodes, [{ id: "kid4", parent_id: null, title: "TEST ONLY kept" }]);
  assert.deepEqual(patch.add_edges, [{ from: "own_b", to: "kid4" }]);
  assert.deepEqual(patch.merges.map(m => [m.source_id, m.target_id]), [["dup2", "own_a"]]);
});

test("oversized atomic unit fails before calls; no silent evidence truncation", () => {
  const { raw } = fixture(1);
  raw.source_evidence[0].chunks[0].facts[0].summary = "x".repeat(900000);
  assert.throws(() => batches.partitionReorganizationInput(raw), e => e.retryable === false);
});

async function runMock(failure, evidence = null) {
  let stored = fixture(4).graph, calls = 0;
  if (evidence) Object.assign(stored.nodes.TEST_ONLY_task_0.auto, {
    title: "German Web3 career portfolio", summary: "",
    messageRefs: [{ conversationId: evidence.id, messageId: "answer" }],
  });
  const original = structuredClone(stored.nodes);
  Object.assign(stored.reorganization, { historyPending: true, evidenceBaseline: { old: "TEST ONLY old" } });
  const ctx = context({
    GRAPH_KEY: "graph", AGENT_SETTINGS_KEY: "agent", reorganizationRunning: false,
    reloadGraph: async () => structuredClone(stored),
    readLocal: async () => ({}), writeLocal: async values => { stored = structuredClone(values.graph); },
    writeGraphRuntime: async values => { stored = structuredClone(values.graph); },
    enqueueWrite: async fn => fn(), loadPrioritySettings: async () => ({ preferenceText: "" }),
    beginSemanticMetric: () => 1, finishSemanticMetric: () => {}, notifyStateChanged: () => {},
    scheduleReorganizationRetry: async () => {}, chrome: { alarms: { clear: async () => {} } },
    sourceEvidence: () => [],
    loadEvidence: async id => id === evidence?.id ? evidence : { messages: {} },
    incrementalReorganizationEvidence: async input => ({ input, baseline: { fresh: "TEST ONLY new" } }),
    requestReorganization: async input => {
      calls++;
      if (input.batch.phase === "priority_order") return { model: "MOCK",
        patch: { order: failure === "order" ? [] : input.tasks.map(t => t.index) } };
      if (input.batch.phase === "priority") {
        if (failure === "stale") stored.nodes.TEST_ONLY_task_0.user.title = "new user edit";
        if (failure === "priority") throw new Error("MOCK priority failure");
        return { model: "MOCK", patch: { priority_review: { tasks: input.tasks.map((t, i) =>
          ({ id: t.id, importance_tier: "medium", rank: i + 1, decision: "keep" })) } } };
      }
      if (failure === "batch") throw new Error("MOCK structure failure");
      return { model: "MOCK", patch: { merges: [{ source_id: "TEST_ONLY_task_1", target_id: "TEST_ONLY_task_0" }] } };
    },
  });
  const start = source.indexOf("async function runReorganization(");
  vm.runInContext(source.slice(start, source.indexOf("async function scheduleReorganizationRetry(", start)), ctx);
  const result = await ctx.runReorganization();
  return { result, stored, original, calls };
}
test("actual background entry commits once only after global review", async () => {
  const { result, stored, calls } = await runMock();
  assert.equal(result.ok, true, result.error);
  assert.equal(calls, 3);
  assert.equal(stored.nodes.TEST_ONLY_task_1.auto.mergedInto, "TEST_ONLY_task_0");
  assert.deepEqual(stored.reorganization.evidenceBaseline, {});
});

test("actual reorganization commit supplements only its changed local-session target", async () => {
  const id = "herdr:codex:TEST_ONLY_reorg";
  const messages = Object.fromEntries([
    ["question", "user", "German Web3 career portfolio?"],
    ["answer", "assistant", "German Web3 career portfolio research"],
    ["decision", "user", "1. Yes, choose the second route."],
    ["other", "user", "Another topic: thesis vibration measurement."],
  ].map(([key, role, text], order) => [key, { id: key, source: { role, text }, auto: { order } }]));
  const { result, stored, calls } = await runMock(null, { id, messages });
  assert.equal(result.ok, true, result.error);
  assert.equal(calls, 3);
  const refs = core.effectiveMessageRefs(stored.nodes.TEST_ONLY_task_0).map(ref => ref.messageId);
  assert.ok(refs.includes("question") && refs.includes("decision"));
  assert.ok(!refs.includes("other"));
});
for (const failure of ["batch", "priority", "stale", "order"]) test(`background ${failure}: no half commit`, async () => {
  const { result, stored, original } = await runMock(failure);
  assert.equal(result.ok, false);
  assert.equal(stored.nodes.TEST_ONLY_task_1.auto.mergedInto, undefined);
  assert.deepEqual(stored.reorganization.evidenceBaseline, { old: "TEST ONLY old" });
  if (failure === "stale") assert.equal(stored.nodes.TEST_ONLY_task_0.user.title, "new user edit");
  else assert.deepEqual(stored.nodes, original);
});

test("global short-index ranking covers every reviewed task and keeps task judgments", () => {
  const reviews = [{ tasks: [{ id: "aaa", reason: "first" }] }, { tasks: [{ id: "bbb", reason: "second" }] }];
  const result = batches.orderedPriorityReview(reviews, [1, 0]);
  assert.deepEqual(result.tasks.map(t => [t.id, t.rank, t.reason]), [["bbb", 1, "second"], ["aaa", 2, "first"]]);
  for (const order of [[0], [0, 0], [0, 2], [0, "1"]])
    assert.throws(() => batches.orderedPriorityReview(reviews, order), /覆盖/);
});

test("batch-count ceiling stops growth before any requests", () => {
  const { raw } = fixture(140);
  assert.throws(() => batches.partitionReorganizationInput(raw, {
    ...safety.REORGANIZATION_LIMITS, maxNodes: 2,
  }), /批上限/);
});

test("startup really persists the size migration and schedules the retry alarm", async () => {
  let graph = core.emptyGraph(), scheduled = null;
  Object.assign(graph.reorganization, { inputBudgetBytes: safety.REORGANIZATION_LIMITS.maxBytes,
    retryable: false, retryCount: 3, lastError: "重整快照超过扩容后的安全上限" });
  const ctx = context({
    GRAPH_KEY: "graph", recoverSemanticState, priorityRetryDue: () => false,
    readLocal: async () => ({ graph: structuredClone(graph) }),
    writeLocal: async value => { graph = structuredClone(value.graph); },
    scheduleReorganizationRetry: async value => { scheduled = value; },
    chrome: { runtime: { getContexts: async () => [] },
      storage: { local: { get: async () => ({ graph: { agentSessionsStorageVersion: 1 } }) } } },
  });
  const start = source.indexOf("async function initializeGraph(");
  vm.runInContext(source.slice(start, source.indexOf("async function loadGraph(", start)), ctx);
  await ctx.initializeGraph();
  assert.equal(scheduled, 1200);
  assert.equal(graph.reorganization.status, "queued");
  assert.equal(graph.reorganization.retryable, true);
});

test("four-node mock merges eligible sources, preserves canonical plan; manual source rejected", () => {
  const ids = ["task_kit_master_thesis", "task_kit_thesis_topic_screening_and_delivery",
    "task_kit_master_thesis_application", "task_thesis_materials_organization"];
  const titles = ["硕士毕业设计选题与推进", "硕士论文课题筛选与联系推进",
    "硕士毕业论文申请与题目选型", "硕士论文选题调研与材料推进"];
  const graph = core.emptyGraph();
  graph.conversationIds = ["ctg-inbox"];
  ids.forEach((id, i) => { graph.nodes[id] = node(id); graph.nodes[id].auto.title = titles[i]; });
  graph.nodes[ids[0]].user.title = titles[0];
  const plans = { [ids[0]]: { materials: [{ actions: [{ id: "TEST_ONLY_step", completed: true }] }] } };
  const beforePlans = structuredClone(plans);
  const ctx = context();
  const raw = ctx.buildRawReorganizationInput(graph, "", ctx.openTaskSnapshot(graph));
  assert.equal(batches.partitionReorganizationInput(raw).length, 1);
  const patch = { merges: ids.slice(1).map(source_id => ({ source_id, target_id: ids[0] })) };
  const result = applyReorganization(graph, patch, { nodeIds: ids, edgeIds: [], conversationIds: ["ctg-inbox"] });
  assert.equal(core.effectiveMessageRefs(result.nodes[ids[0]]).length, 4);
  assert.ok(ids.slice(1).every(id => result.nodes[id].auto.mergedInto === ids[0]));
  assert.deepEqual(plans, beforePlans, "Graph mutation does not migrate or rewrite backend plans");
  graph.nodes[ids[1]].user.order = 7;
  assert.throws(() => applyReorganization(graph, patch), new RegExp(ids[1]));
});

test("an ID that exists nowhere (model typo) drops only that operation", () => {
  const graph = core.emptyGraph();
  for (const id of ["b", "c"]) graph.nodes[id] = node(id);
  graph.nodes.a = node("a", "c", "Question");
  graph.edges["edge_f7de7c1d"] = { id: "edge_f7de7c1d", type: "supports", from: "a", to: "b" };
  const patch = {
    remove_edge_ids: ["edge_f7de7c1f", "edge_f7de7c1d"],
    update_nodes: [{ id: "ghost", title: "x" }, { id: "a", title: "A2", parent_id: "ghost_parent" },
      { id: "b", parent_id: "c" }],
    merges: [{ source_id: "ghost", target_id: "c" }, { source_id: "c", target_id: "ghost" }],
    splits: [{ source_id: "ghost_src", new_nodes: [{ id: "n_dead", title: "dead" }] },
      { source_id: "c", new_nodes: [{ id: "n1", title: "one", parent_id: "ghost_parent" }],
        child_assignments: [{ child_id: "ghost", new_parent_id: "n1" }],
        add_edges: [{ from: "n1", to: "ghost" }, { from: "n1", to: "a" }] }],
    add_edges: [{ from: "a", to: "ghost" }, { from: "a", to: "n_dead" }, { from: "a", to: "n1" }],
  };
  const { patch: out, dropped } = safety.dropMissingReorganizationRefs(graph, patch);
  assert.deepEqual(out.remove_edge_ids, ["edge_f7de7c1d"]);
  assert.deepEqual(out.update_nodes.map(n => [n.id, n.parent_id ?? null]), [["a", null], ["b", "c"]]);
  assert.equal(out.update_nodes[0].title, "A2", "the typo'd parent is dropped, the rest of the update stays");
  assert.deepEqual(out.merges, []);
  assert.deepEqual(out.splits.map(s => s.source_id), ["c"]);
  assert.equal(out.splits[0].new_nodes[0].parent_id, null);
  assert.deepEqual(out.splits[0].child_assignments, []);
  assert.deepEqual(out.splits[0].add_edges, [{ from: "n1", to: "a" }]);
  assert.deepEqual(out.add_edges, [{ from: "a", to: "n1" }], "IDs from a dropped split do not count as existing");
  assert.equal(dropped, 11);
  // null parent keeps the card where it is
  const after = applyReorganization(graph, { update_nodes: out.update_nodes,
    remove_edge_ids: out.remove_edge_ids }, { nodeIds: ["a", "b", "c"], edgeIds: ["edge_f7de7c1d"] });
  assert.equal(core.effectiveParentId(after.nodes.a), "c", "a stays under its old parent");

  assert.equal(after.edges.edge_f7de7c1d, undefined);
});

test("an ID that exists but is outside the snapshot still fails the whole batch", () => {
  const graph = core.emptyGraph();
  for (const id of ["a", "b", "outside"]) graph.nodes[id] = node(id);
  graph.edges.e_out = { id: "e_out", type: "supports", from: "outside", to: "b" };
  const ctx = { nodeIds: ["a", "b"], edgeIds: [] };
  for (const patch of [{ update_nodes: [{ id: "outside", title: "x" }] },
    { update_nodes: [{ id: "a", parent_id: "outside" }] },
    { remove_edge_ids: ["e_out"] },
    { merges: [{ source_id: "a", target_id: "outside" }] }]) {
    const { patch: out, dropped } = safety.dropMissingReorganizationRefs(graph, patch);
    assert.equal(dropped, 0);
    assert.throws(() => applyReorganization(graph, out, ctx), /快照范围/);
  }
});
