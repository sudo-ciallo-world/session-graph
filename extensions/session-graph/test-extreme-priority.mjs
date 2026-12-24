import assert from "node:assert/strict";
import test from "node:test";
import { emptyGraph, effectiveUserPriority, normalizeUserPriority } from "./graph-core.js";
import { createPriorityPicker, PRIORITY_CHOICES, priorityBadge } from "./priority-picker.js";
import { taskPresentation, waitingAttentionOrder } from "./task-presentation.js";

test("extreme shown as a badge, never a choice or editable priority", () => {
  const prior = globalThis.document;
  try {
    globalThis.document = { createElement: tag => ({ tag }) };
    assert.deepEqual(PRIORITY_CHOICES.map(x => x.value), ["", "low", "medium", "high"]);
    assert.equal(normalizeUserPriority("extreme"), "");
    assert.equal(priorityBadge("extreme").textContent, "手动极高");
    const picker = createPriorityPicker({value: "extreme"});
    assert.equal(picker.element.tag, "span");
    assert.equal(picker.element.textContent, "极高");
    assert.match(picker.element.title, /60 分钟/);
    picker.set("high");
    assert.equal(picker.value(), "extreme");
  } finally { if (prior) globalThis.document = prior; else delete globalThis.document; }
});

test("only existing desktop records can display extreme and outrank high", () => {
  const graph = emptyGraph();
  const add = (id, priority, createdBy) => graph.nodes[id] = {
    id, type: "Task", source: { createdBy }, user: { priority, waiting: true },
    auto: { title: id, status: "normal", messageRefs: [] }
  };
  const top = add("desktop:1","extreme","desktop"), high = add("b","high","web");
  const other = add("desktop:2","extreme","web");
  graph.priority = {items:{[other.id]:{importanceTier:"extreme"}}};
  const rows = taskPresentation(graph);
  assert.equal(effectiveUserPriority(other), "");
  assert.equal(rows.get(other.id).tier, "");
  assert.equal(rows.get(top.id).tier, "extreme");
  assert.deepEqual(waitingAttentionOrder([high,top], rows).map(n=>n.id), [top.id, high.id]);
});
