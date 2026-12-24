import { effectiveType, patchUserNode } from "./graph-core.js";
import { GRAPH_STORAGE_KEY } from "./graph-storage.js";
import { awardRewards, rewardState, rewardWrites, SAVED_REWARDS_KEY, REWARD_RECORDS_KEY } from "./reward-store.js";

export const REWARD_COMPLETIONS_KEY = "ctg:reward-completions:v1";
export const FOCUSFLOW_KEY = "ctg:focusflow:v1";

// Called inside the graph write queue. The caller commits every key in one set.
export function prepareRewardSave(graph, stored, nodeId, complexity = "simple") {
  const state = rewardState(stored);
  const node = graph?.nodes?.[nodeId];
  const existing = state.records[nodeId];
  const result = { saved: true, ...(existing ? { duplicate: true } : {}),
    entry: state.entries.find(entry => entry.nodeId === nodeId) || null };
  if (existing && (!node || node.user?.deleted || node.user?.mergedInto || node.auto?.mergedInto ||
      (node.user?.status === "resolved" && node.user?.waiting !== true && !node.user?.manualWaiting))) {
    return { result };
  }
  if (!node || node.user?.deleted || node.user?.mergedInto || node.auto?.mergedInto ||
      !["Task", "Project", "Branch", "Conclusion"].includes(effectiveType(node)) ||
      (!node.user?.accepted && node.user?.waiting !== true && node.user?.status !== "resolved")) {
    throw new Error("只有未完成的等待任务可以暂存奖励");
  }
  graph = patchUserNode(graph, nodeId, { status: "resolved", waiting: false });
  graph.nodes[nodeId].user.manualWaiting = false;
  const rewards = awardRewards(stored, [graph.nodes[nodeId]], "reward-save", Date.now(), graph.priority?.items);
  const completions = { ...stored[REWARD_COMPLETIONS_KEY] };
  const task = stored[FOCUSFLOW_KEY]?.state?.tasks?.find(item => item?.node_id === nodeId);
  if (task && !task.completed && !completions[nodeId]) {
    completions[nodeId] = { nodeId, taskId: task.id, body: {
      action: "complete", version: task.version, op_id: crypto.randomUUID(),
    } };
  }
  return {
    graph,
    writes: {
      [GRAPH_STORAGE_KEY]: graph,
      ...rewardWrites(rewards[SAVED_REWARDS_KEY], rewards[REWARD_RECORDS_KEY]),
      [REWARD_COMPLETIONS_KEY]: completions,
    },
    result: { ...result, entry: rewards.added[0] || result.entry },
  };
}
