// Phone-originated graph actions: policy only.
//
// The cloud page can never edit the graph. It records an intent; the worker
// applies it here through the same primitives the desktop UI uses
// (patchNode / setAcceptance / deleteNode), so acceptance bookkeeping, Taskquay
// session closing and rewards all stay on one path.
import { isNodeHidden, effectiveType } from "./graph-core.js";

/// Same guard the desktop acceptance path enforces: in-flight work must not be
/// accepted behind the user's back.
const BLOCKING_PHASES = new Set([
  "queued", "intent", "sending", "running", "unknown", "waiting_input",
]);

export const PHONE_ACTIONS = ["complete_task", "cancel_waiting", "delete_task", "delete_inbox"];

export function phoneActionNodeId(command) {
  return String(command?.payload?.nodeId || command?.payload?.id || "");
}

/// Which buttons the phone may show for a node. Kept in sync with the cloud's
/// _actions_for() so a button never appears without a working handler.
export function phoneActionsFor(node) {
  if (!node || isNodeHidden(node)) return [];
  const actions = [];
  if (effectiveType(node) === "Task") actions.push("complete_task");
  if (node.user?.waiting === true) actions.push("cancel_waiting");
  actions.push("delete_task");
  return actions;
}

/// Throws when the phone must not complete this node. Returns the node so the
/// caller can report its title.
export function assertCompletable(graph, nodeId) {
  const node = graph?.nodes?.[nodeId];
  if (!node || isNodeHidden(node)) throw new Error("任务不存在或已删除");
  if (effectiveType(node) !== "Task") throw new Error("只有 Task 可以在手机上完成");
  if (node.user?.executionPhase && BLOCKING_PHASES.has(node.user.executionPhase)) {
    throw new Error("任务仍在执行或等待输入，请先查看执行反馈");
  }
  return node;
}

export function assertDeletable(graph, nodeId) {
  const node = graph?.nodes?.[nodeId];
  if (!node || isNodeHidden(node)) throw new Error("任务不存在或已删除");
  return node;
}
