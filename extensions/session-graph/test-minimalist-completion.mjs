import test from "node:test";
import assert from "node:assert/strict";
import { emptyGraph } from "./graph-core.js";
import { hydrateInboxTasks, completeMinimalistItem, partitionInboxItems } from "./inbox-task.js";
import { applyCloudCommands } from "./cloud-sync.js";

function fixture() {
  const graph = emptyGraph();
  const inbox = { items: [{ id: "TEST-ONLY-minimalist-A", text: "TEST ONLY A",
    source: "minimalist", listKey: "TEST ONLY list" }] };
  hydrateInboxTasks(graph, inbox.items);
  const payload = { id: inbox.items[0].id, source: "minimalist",
    listKey: "TEST ONLY list", snapshotRevision: 2, completedAt: 100 };
  return { graph, inbox, payload, id: "inbox_task_" + payload.id };
}

test("source completion accepts the user's completed task and preserves structure and execution history", () => {
  const { graph, inbox, payload, id } = fixture();
  graph.nodes[id].user.order = 7;
  graph.nodes[id].user.parentId = null;
  graph.nodes[id].user.executionPhase = "running";
  graph.nodes[id].user.executionRoute = "agent";
  inbox.items[0].autoRoute = { state: "ready" };
  const { graph: updated } = completeMinimalistItem(graph, inbox, payload);
  assert.equal(updated.nodes[id].user.status, "resolved");
  assert.equal(updated.nodes[id].user.accepted, true);
  assert.equal(updated.nodes[id].user.acceptedAt, payload.completedAt);
  assert.equal(updated.nodes[id].user.executionPhase, "running");
  assert.equal(updated.nodes[id].user.order, 7);
  assert.equal(updated.nodes[id].user.parentId, null);
  assert.equal(inbox.items[0].autoRoute.state, "completed");
  assert.equal(partitionInboxItems(updated, inbox.items).history.length, 1);
  assert.deepEqual(hydrateInboxTasks(updated, inbox.items).created, []);
  assert.equal(completeMinimalistItem(updated, inbox, payload).changed, false);
});

test("legacy completion is accepted once; replay preserves a later manual undo", () => {
  const { graph, inbox, payload, id } = fixture();
  inbox.items[0].completion = { source: "minimalist_snapshot", listKey: payload.listKey,
    revision: 2, at: 100 };
  graph.nodes[id].user.status = "resolved";
  assert.equal(completeMinimalistItem(graph, inbox, payload).changed, true);
  assert.equal(graph.nodes[id].user.accepted, true);
  graph.nodes[id].user.accepted = false;
  assert.equal(completeMinimalistItem(graph, inbox, payload).changed, false);
  assert.equal(graph.nodes[id].user.accepted, false);
});

test("completion cannot affect another source or a different list", () => {
  const { graph, inbox, payload } = fixture();
  assert.throws(() => completeMinimalistItem(graph, inbox, { ...payload, source: "mobile-cloud" }));
  assert.throws(() => completeMinimalistItem(graph, inbox, { ...payload, listKey: "OTHER" }));
  inbox.items[0].source = "raycast";
  assert.equal(completeMinimalistItem(graph, inbox, payload).changed, false);
});

test("a shared task remains open while another Inbox source is unfinished", () => {
  const { graph, inbox, payload, id } = fixture();
  inbox.items.push({ id: "TEST-ONLY-B", text: "TEST ONLY B", source: "minimalist", listKey: payload.listKey });
  graph.nodes[id].auto.messageRefs.push({ conversationId: "ctg-inbox", messageId: "TEST-ONLY-B" });
  let result = completeMinimalistItem(graph, inbox, payload);
  assert.notEqual(result.graph.nodes[id].user.status, "resolved");
  result = completeMinimalistItem(result.graph, inbox, { ...payload, id: "TEST-ONLY-B" });
  assert.equal(result.graph.nodes[id].user.status, "resolved");
});

test("cloud commands apply in order and only successful supported commands are acknowledged", async () => {
  const { graph, inbox, payload, id } = fixture();
  const events = [];
  const commands = [
    { id: "add", type: "add_inbox", payload: { id: payload.id, text: "TEST ONLY", source: "minimalist" } },
    { id: "complete", type: "complete_inbox", payload },
    { id: "unknown", type: "future_command", payload: {} },
  ];
  const { acknowledged, results } = await applyCloudCommands(commands, {
    addInboxItem: async () => events.push("add"),
    completeInboxItem: async value => {
      events.push("complete");
      const result = completeMinimalistItem(graph, inbox, value);
      assert.equal(result.graph.nodes[id].user.status, "resolved");
    },
  });
  assert.deepEqual(events, ["add", "complete"]);
  assert.deepEqual(acknowledged, ["add", "complete"]);
  assert.deepEqual(results, []);
  await assert.rejects(applyCloudCommands([commands[1]], {
    completeInboxItem: async () => { throw Error("TEST ONLY write failure"); },
  }), /write failure/);
});

test("phone actions are reported per command and a failure still consumes the command", async () => {
  const seen = [];
  const { acknowledged, results } = await applyCloudCommands([
    { id: "p-ok", type: "complete_task", payload: { nodeId: "n1" } },
    { id: "p-fail", type: "delete_task", payload: { nodeId: "n2" } },
    { id: "p-unsupported", type: "cancel_waiting", payload: { nodeId: "n3" } },
  ], {
    phoneAction: async action => {
      seen.push(action);
      if (action.targetId === "n2") throw new Error("任务仍在执行或等待输入");
      return { ok: true, message: `已处理 ${action.type}` };
    },
  });
  assert.deepEqual(seen.map(a => [a.type, a.targetId]), [
    ["complete_task", "n1"], ["delete_task", "n2"], ["cancel_waiting", "n3"],
  ]);
  assert.deepEqual(results, [
    { id: "p-ok", ok: true, result: "已处理 complete_task" },
    { id: "p-fail", ok: false, result: "任务仍在执行或等待输入" },
    { id: "p-unsupported", ok: true, result: "已处理 cancel_waiting" },
  ]);
  // Every phone action is consumed, so the queue never wedges on a bad target.
  assert.deepEqual(acknowledged, ["p-ok", "p-fail", "p-unsupported"]);
});

test("phone action without a worker is reported rather than acknowledged silently", async () => {
  const { acknowledged, results } = await applyCloudCommands(
    [{ id: "p1", type: "delete_task", payload: { nodeId: "n1" } }], {}
  );
  assert.deepEqual(results, [{ id: "p1", ok: false, result: "当前扩展版本不支持手机操作" }]);
  assert.deepEqual(acknowledged, []);
});
