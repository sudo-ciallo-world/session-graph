import { normalizeGoalChannel } from "./goal-channels.js";
import { effectiveTitle, effectiveSummary, effectiveType, effectiveStatus,
  effectiveParentId, effectiveUserPriority, taskDependencyIds, isNodeHidden } from "./graph-core.js";

export const editResultKey = id => `ctg:editor-result:v1:${id}`;
export const sameEditValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function editorSnapshot(graph, node) {
  return { title: effectiveTitle(node), summary: effectiveSummary(node),
    type: effectiveType(node), status: effectiveStatus(node), parentId: effectiveParentId(node) || "",
    priority: effectiveUserPriority(node), waitingReminder: node.user?.waitingReminder || null,
    goalChannel: normalizeGoalChannel(node.user?.goalChannel),
    estimatedMinutesP50: Number(node.user?.estimatedMinutesP50) || null,
    estimatedMinutesP80: Number(node.user?.estimatedMinutesP80) || null,
    locked: Boolean(node.user?.locked), dependsOn: taskDependencyIds(graph, node.id) };
}
export function changedEditorFields(current, original) {
  return Object.fromEntries(Object.entries(current).filter(([key, value]) => !sameEditValue(value, original[key])));
}
export function assertEditorBase(graph, nodeId, expected = {}) {
  const node = graph.nodes[nodeId];
  if (!node || isNodeHidden(node)) throw Error("节点已删除或合并；草稿保留，请先查看最新状态");
  const latest = editorSnapshot(graph, node);
  const conflicts = Object.keys(expected).filter(key => !sameEditValue(latest[key], expected[key]));
  if (conflicts.length) throw Error(`同一字段已在其他页面更改：${conflicts.join("、")}。请核对最新值后再保存`);
}
