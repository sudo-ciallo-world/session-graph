export const SAVED_REWARDS_KEY = "ctg:saved-rewards:v1";
export const REWARD_RECORDS_KEY = "ctg:reward-records:v1";
export const REWARD_STORAGE_KEYS = [SAVED_REWARDS_KEY, REWARD_RECORDS_KEY];
export const TIER_UNITS = { low: 1, medium: 3, high: 6 };

export function rewardTier(node, priorityItems = {}) {
  const manual = node?.user?.priority;
  const ai = priorityItems[node?.id]?.aiImportanceTier;
  const tier = Object.hasOwn(TIER_UNITS, manual) ? manual :
    Object.hasOwn(TIER_UNITS, ai) ? ai : "low";
  return { tier, units: TIER_UNITS[tier], units_remaining: TIER_UNITS[tier], pointsVersion: 2 };
}

export function normalizeReward(entry) {
  const tier = entry.pointsVersion === 2 && Object.hasOwn(TIER_UNITS, entry.tier) ? entry.tier : "low";
  const units = TIER_UNITS[tier];
  return { ...entry, tier, units, pointsVersion: 2,
    units_remaining: entry.pointsVersion === 2 && Number.isInteger(entry.units_remaining)
      ? Math.max(0, Math.min(units, entry.units_remaining)) : units };
}

export function savedRewards(value) {
  return Array.isArray(value)
    ? value.filter(item => item && typeof item.nodeId === "string" && typeof item.title === "string")
      .map(normalizeReward)
      .sort((a, b) => (Number(a.savedAt) || 0) - (Number(b.savedAt) || 0))
    : [];
}

export function rewardState(stored) {
  const records = structuredClone(stored[REWARD_RECORDS_KEY] || {});
  for (const entry of savedRewards(stored[SAVED_REWARDS_KEY])) {
    records[entry.nodeId] ||= { entry, issuedAt: entry.savedAt || Date.now(), source: "saved" };
  }
  return {
    records,
    entries: structuredClone(savedRewards(stored[SAVED_REWARDS_KEY])).filter(entry => !records[entry.nodeId]?.consumedAt),
  };
}

export function rewardWrites(entries, records) {
  return { [SAVED_REWARDS_KEY]: savedRewards(entries), [REWARD_RECORDS_KEY]: records };
}

// One credit per directly completed/accepted node, never per descendant or poll.
export function awardRewards(stored, nodes, source, now = Date.now(), priorityItems = {}) {
  const { entries, records } = rewardState(stored), added = [];
  let savedAt = Math.max(now, ...entries.map(entry => (Number(entry.savedAt) || 0) + 1));
  for (const node of nodes) {
    if (!node || node.user?.deleted || node.user?.mergedInto || node.auto?.mergedInto || records[node.id]) continue;
    const entry = { nodeId: node.id, title: node.user?.title || node.auto?.title || "未命名任务",
      savedAt: savedAt++, ...rewardTier(node, priorityItems) };
    records[node.id] = { entry, issuedAt: now, source };
    entries.push(entry); added.push(entry);
  }
  return { ...rewardWrites(entries, records), added };
}

export function completionRewardNodes(graph) {
  return Object.values(graph.nodes || {}).filter(node => node.user?.accepted === true);
}

export function consumeReward(stored, nodeId, now = Date.now()) {
  const { entries, records } = rewardState(stored);
  const entry = nodeId ? entries.find(item => item.nodeId === nodeId) : entries[0];
  if (!entry) {
    if (nodeId && records[nodeId]?.consumedAt) return { ...rewardWrites(entries, records), duplicate: true, nodeId };
    throw new Error("当前没有待领奖励");
  }
  if (entry.status === "claiming") throw new Error("这项奖励正在领取，请稍后再试");
  const ledger = stored["ctg:reward-ledger:v1"];
  if (entry.id && ledger?.matches?.some(match => match.reward_id === entry.id && ["observed", "pending"].includes(match.status))) {
    throw new Error("这项奖励正在等待比赛结算");
  }
  records[entry.nodeId] = { ...records[entry.nodeId], entry, consumedAt: now, syncPending: true };
  return { ...rewardWrites(entries.filter(item => item.nodeId !== entry.nodeId), records), nodeId: entry.nodeId, duplicate: false };
}
