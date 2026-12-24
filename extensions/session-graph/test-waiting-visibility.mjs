import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as core from "./graph-core.js";
import * as presentation from "./task-presentation.js";
import { aiExcludedTaskIds } from "./decision-queue.js";

// Exercise the shipping function, not a second implementation of its filters.
const source = readFileSync(new URL("./graph.js", import.meta.url), "utf8");
const start = source.indexOf("function visibleNodesForFilter(nodes) {");
const end = source.indexOf("\nlet lastGraphVisualSignature", start);
assert.ok(start > 0 && end > start);

function fixture(viewFilter = "open") {
  const graph = core.emptyGraph();
  const add = (id, type, parentId, status = "normal", waiting = false) => {
    graph.nodes[id] = { id, type, auto: { title: `TEST ONLY ${id}`,
      parentId, status, order: 0 }, user: { waiting } };
  };
  add("open", "Project", null, "active");
  add("closed", "Project", null, "resolved");
  add("letter", "Task", "open", "parked", true);
  add("buyer", "Task", "open", "parked", true);
  add("other", "Task", "open");
  add("insurance", "Task", "closed", "parked", true);
  add("statement", "Task", "closed", "normal", true);
  add("closedSibling", "Task", "closed");
  add("evidence", "Conclusion", "insurance");
  add("finishedChild", "Task", "insurance", "resolved");
  add("acceptedChild", "Task", "insurance");
  graph.nodes.acceptedChild.user.accepted = true;
  const state = { graph, viewFilter, showAccepted: false, settledCounts: new Map(), settledShown: new Set(), scopeTasks: [] };
  const env = { window: {}, nodeById: id => graph.nodes[id], ...core, ...presentation, aiExcludedTaskIds, state, openIdsCache: { graph: null },
    openIds: () => core.openConversationNodeIds(graph) };
  const filter = Function(...Object.keys(env), `${source.slice(start, end)}\nreturn visibleNodesForFilter;`)(...Object.values(env));
  const visible = () => new Set(filter(Object.values(graph.nodes).filter(node => !core.isNodeHidden(node))).map(node => node.id));
  const shelf = () => [...presentation.waitingPresentation(graph).roots].filter(id => visible().has(id));
  return { graph, state, visible, shelf };
}

for (const mode of ["open", "all"]) {
  test(`${mode}: four waiting items survive a resolved parent without restoring its other work`, () => {
    const { graph, visible, shelf } = fixture(mode);
    const before = JSON.stringify(graph);
    assert.equal(core.waitingTaskNodes(graph).length, 4);
    assert.deepEqual(new Set(shelf()), new Set(["letter", "buyer", "insurance", "statement"]));
    assert.ok(visible().has("evidence"), "unfinished descendants of a waiting branch remain expandable");
    for (const id of ["closed", "closedSibling", "finishedChild", "acceptedChild"]) {
      assert.ok(!visible().has(id), `${id} must remain hidden`);
    }
    assert.equal(JSON.stringify(graph), before, "visibility never changes completion or structure");
  });
}

test("an accepted parent still hides the whole branch and removes its waiting reminders", () => {
  const { graph, visible, shelf } = fixture();
  graph.nodes.closed.user.accepted = true;
  assert.equal(core.waitingTaskNodes(graph).length, 2);
  assert.deepEqual(new Set(shelf()), new Set(["letter", "buyer"]));
  assert.ok(!visible().has("insurance"));
  assert.ok(!visible().has("statement"));
});

test("a waiting item that is itself completed is never restored", () => {
  const { graph, visible, shelf } = fixture();
  graph.nodes.insurance.user.status = "resolved";
  assert.equal(core.waitingTaskNodes(graph).length, 3);
  assert.equal(shelf().length, 3);
  assert.ok(!visible().has("insurance"));
  assert.ok(!visible().has("evidence"));
  assert.ok(visible().has("statement"));
});

test("explicit user completion of a parent also preserves its unfinished waiting child", () => {
  const { graph, visible } = fixture();
  graph.nodes.closed.auto.status = "active";
  graph.nodes.closed.user.status = "resolved";
  assert.ok(visible().has("insurance"));
  assert.ok(!visible().has("closed"));
});

test("archived view does not swallow unfinished waiting work into completed history", () => {
  const { graph, visible } = fixture("archived");
  delete graph.nodes.finishedChild;
  delete graph.nodes.acceptedChild;
  assert.ok(visible().has("closed"));
  assert.ok(!visible().has("insurance"));
  assert.ok(!visible().has("statement"));
});

test("show-completed toggle remains an explicit way to reveal the full branch", () => {
  const { state, visible } = fixture("all");
  state.showAccepted = true;
  assert.ok(visible().has("closed"));
  assert.ok(visible().has("closedSibling"));
  assert.ok(visible().has("acceptedChild"));
});

test("a resolved card below task level leaves the tree and is counted on its task", () => {
  const { graph, state, visible } = fixture();
  graph.nodes.answered = { id: "answered", type: "Question", auto: { title: "TEST ONLY answered", parentId: "letter", status: "resolved", order: 0 }, user: {} };
  graph.nodes.followup = { id: "followup", type: "NextAction", auto: { title: "TEST ONLY followup", parentId: "answered", status: "normal", order: 0 }, user: {} };
  assert.ok(!visible().has("answered"));
  assert.ok(visible().has("followup"), "open work under a resolved card stays");
  state.settledCounts.clear(); visible();
  assert.equal(state.settledCounts.get("letter"), 1);
  state.settledShown.add("letter");
  assert.ok(visible().has("answered"));
});
