import assert from "node:assert/strict";
import test from "node:test";
import { incrementalWire } from "./semantic-wire.js";
import { boundSemanticInput } from "./semantic-work.js";
import { assertContentGraphScope, recoverContentFailure } from "./agent-content.js";
import { emptyGraph } from "./graph-core.js";
import * as core from "./graph-core.js";
import * as work from "./semantic-work.js";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("wire IDs round-trip every structured reference without changing evidence or manual fields", () => {
  const id = "task_" + "long_original_identity_".repeat(4), closed = "task_closed_identity";
  const input = { conversation: { current_binding: { taskId: id } },
    new_messages: [{ id: "source", text: `Original ${id}`, source_chunk: { start: 0, end: 10 },
      existing_task_ids: [id], previous_findings: [{ node_id: id, parent_id: closed, summary: id }] }],
    local_graph: { nodes: [{ id, type: "Task", parent_id: "", user_locked: true, user_structure_fields: ["parentId"] }],
      closed_tasks: [{ id: closed, title: "Do not reopen", accepted: true }],
      now: { active_task_id: id }, binding: { taskId: id }, focus_node_id: id,
      edges: [{ from: id, to: closed, type: "related_to" }] } };
  const original = structuredClone(input), wire = incrementalWire(input);
  const alias = wire.input.local_graph.nodes[0].id, closedAlias = wire.input.local_graph.closed_tasks[0].id;
  assert.notEqual(alias, id);
  assert.equal(wire.input.new_messages[0].text, input.new_messages[0].text);
  assert.equal(wire.input.new_messages[0].id, "source");
  assert.equal(wire.input.new_messages[0].previous_findings[0].node_id, alias);
  assert.deepEqual(wire.input.local_graph.nodes[0].user_structure_fields, ["parentId"]);
  const restored = wire.restore({
    add_nodes: [{ id: "conclusion_new", parent_id: alias, source_message_ids: ["source"] }],
    update_nodes: [{ id: alias, summary: "New finding" }],
    add_edges: [{ id: "edge_id", from: alias, to: "conclusion_new" }],
    active_node: alias, now: { active_task_id: alias }, conversation_binding: { taskId: alias },
  });
  assert.equal(restored.add_nodes[0].parent_id, id);
  assert.equal(restored.update_nodes[0].id, id);
  assert.equal(restored.add_edges[0].from, id);
  assert.equal(restored.active_node, id);
  assert.equal(restored.now.active_task_id, id);
  assert.equal(restored.conversation_binding.taskId, id);
  assert.deepEqual(restored.add_nodes[0].source_message_ids, ["source"]);
  assert.equal(wire.restore({ update_nodes: [{ id: closedAlias }] }).update_nodes[0].id, closed);
  assert.deepEqual(input, original);
});

test("short transport IDs cannot collide with an existing node ID", () => {
  const wire = incrementalWire({ local_graph: { nodes: [{ id: "sgref_0" }, { id: "task_other" }], edges: [] } });
  assert.notEqual(wire.input.local_graph.nodes[0].id, "sgref_0");
  assert.equal(wire.restore({ active_node: wire.input.local_graph.nodes[0].id }).active_node, "sgref_0");
});

test("context slots cannot advertise existing nodes omitted from the patch target catalog", () => {
  const input = boundSemanticInput({ conversation: { current_binding: { taskId: "outside" } },
    local_graph: { nodes: [{ id: "task" }], edges: [],
      binding: { taskId: "outside" }, now: { active_task_id: "task", current_question_id: "outside" } } });
  assert.equal(input.local_graph.now.active_task_id, "task");
  assert.equal(input.local_graph.now.current_question_id, null);
  assert.equal(input.conversation.current_binding.taskId, null);
});

test("invalid nodes remain rejected but recover once with bounded retry and unchanged progress", () => {
  const graph = emptyGraph();
  assert.throws(() => assertContentGraphScope(graph, { update_nodes: [{ id: "outside" }] }, []),
    error => error.code === "MODEL_INVALID_NODE" && error.retryable && error.message.includes("outside"));
  const evidence = { messages: { m: { id: "m", source: { text: "TEST ONLY pending" }, auto: {} } },
    semantic: { retryable: false, retryCount: 1, recoveryVersion: 1,
      lastErrorCode: "MODEL_INVALID_NODE", lastError: "模型引用了本批任务目录以外的节点，未应用结果。",
      chunkProgress: { m: { end: 4 } } } };
  assert.equal(recoverContentFailure(evidence), true);
  assert.equal(evidence.semantic.chunkProgress.m.end, 4);
  assert.equal(evidence.semantic.nodeRecoveryVersion, 1);
  evidence.semantic.retryCount = 3;
  assert.equal(recoverContentFailure(evidence), false);
  delete evidence.semantic.nodeRecoveryVersion;
  assert.equal(recoverContentFailure(evidence), false, "new retryable failures cannot reset the three-attempt ceiling");
});

test("earlier chunk findings remain valid targets beyond the normal branch expansion limit", () => {
  const graph = emptyGraph();
  const node = (id, parentId, type) => ({ id, type, auto: { title: id, parentId, status: "normal" }, user: {} });
  graph.nodes.task = node("task", "", "Task");
  for (let i = 0; i < 180; i++) graph.nodes["finding" + i] = node("finding" + i, "task", "Conclusion");
  graph.bindings["herdr:TEST_ONLY"] = { taskId: "task" };
  const source = readFileSync(new URL("./background.js", import.meta.url), "utf8");
  const context = vm.createContext({ ...core, ...work });
  for (const name of ["nodeView", "activeContextReferences", "buildLocalGraph", "semanticInput"])
    vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], context);
  const part = { id: "message", text: "TEST ONLY full source", previous_findings: [{ node_id: "finding179" }] };
  const input = context.semanticInput(graph, { id: "herdr:TEST_ONLY", auto: {}, source: {} }, [], [part]);
  assert.ok(input.local_graph.nodes.some(n => n.id === "finding179"));
  assert.equal(input.new_messages[0].text, part.text);
});
