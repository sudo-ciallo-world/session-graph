import { rewardState } from "./reward-store.js";

// A preview never spends local rewards. FIFO and partial deductions belong to
// the server transaction; the summary is its last confirmed balance.
export function rewardExchangePreview(stored, nodeId) {
  const state = rewardState(stored), points = stored["ctg:reward-ledger:v1"]?.points;
  let remaining = 6;
  const selected = [];
  for (const entry of state.entries) {
    if (entry.status && entry.status !== "available") continue;
    const deduction = Math.min(remaining, entry.units_remaining);
    if (deduction > 0) selected.push({ ...entry, deduction });
    remaining -= deduction;
    if (!remaining) break;
  }
  const units = points?.units;
  return { ...state, units, count: points?.plays, remainder: points?.remainder,
    ids: selected.map(entry => entry.nodeId), selected, ready: Number.isInteger(units) && units >= 6,
    error: !Number.isInteger(units) ? "余额服务未同步" : units < 6 ? `还差 ${6 - units} 点` : "" };
}

// Old imported entry points fail explicitly rather than spending offline.
export function classifyReward() { throw new Error("奖励档位已在完成时锁定"); }
export function selectRewardExchange() { throw new Error("请通过后台点数账本领取"); }
export const reserveRewardExchange = selectRewardExchange;
export const finishRewardExchange = selectRewardExchange;
export function assertExchangeSelection(ids, expectedIds) {
  if (expectedIds && JSON.stringify(ids) !== JSON.stringify(expectedIds)) throw new Error("奖励列表已变化");
}
