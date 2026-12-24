import { REWARD_STORAGE_KEYS, SAVED_REWARDS_KEY, REWARD_RECORDS_KEY, rewardTier, normalizeReward } from "./reward-store.js";
import { rewardExchangePreview } from "./reward-exchange.js";

export const REWARD_OPTIONS = [{
  type: "elliptical_game_30m", title: "30 分钟游戏 + 椭圆机",
  detail: "6 点兑换 30 分钟；已有已付窗口时沿用剩余时间。",
  pending: "正在启动 游戏 + 椭圆机流程…",
}];

async function command(type, nodeId, payload = {}) {
  const response = await chrome.runtime.sendMessage({ type, nodeId, payload });
  if (!response?.ok) throw new Error(response?.error || "余额服务没开");
  return response;
}

export async function sendRewardCommand(nodeId, rewardType) {
  let timer;
  try {
    return await Promise.race([
      command("SG_FF_REWARD", nodeId, { reward_type: rewardType }),
      new Promise((_, reject) => { timer = setTimeout(() =>
        reject(new Error("领取记录尚未确认，请查看侧栏状态；不要重复领取")), 10000); }),
    ]);
  } finally { clearTimeout(timer); }
}
export const saveRewardCommand = nodeId => command("SG_FF_REWARD_SAVE", nodeId);
export const acknowledgeRewardCommand = (nodeId, _complexity, _ids, opId, count = 1) =>
  command("SG_FF_REWARD_ACK", nodeId, {
    op_id: opId || `manual:${nodeId}`,
    count: Number.isInteger(count) ? count : 1,
  });

export function openRewardPicker({
  nodeId, title, toast, saved = false, recordOnly = false,
  onSaveStart, onSaveSettled, onClaimStart, onClaimSettled,
}) {
  const previous = document.querySelector("dialog.reward-dialog");
  if (previous) { previous.close(); previous.remove(); }
  const dialog = document.createElement("dialog");
  dialog.className = "reward-dialog"; dialog.dataset.nodeId = nodeId;
  const element = (tag, className, text = "") => {
    const el = document.createElement(tag); el.className = className; el.textContent = text; return el;
  };
  const heading = element("h2", "", saved ? "领取已存奖励" : "任务完成，领取奖励");
  const task = element("p", "reward-task", title);
  const hint = element("p", "reward-hint");
  const balance = element("p", "reward-balance", "正在读取余额…");
  const deduction = element("div", "reward-deduction");
  const status = element("p", "reward-status");
  status.setAttribute("role", "status");
  const close = element("button", "reward-close", "×");
  close.type = "button"; close.title = "关闭"; close.setAttribute("aria-label", "关闭奖励弹窗");
  const dismiss = () => { if (dialog.open) dialog.close(); dialog.remove(); };
  close.onclick = dismiss;
  const options = element("div", "reward-options");
  const launch = element("button", "reward-option", REWARD_OPTIONS[0].title);
  launch.dataset.rewardType = REWARD_OPTIONS[0].type;
  options.append(launch); options.hidden = recordOnly;
  const save = element("button", "reward-save", "先存着");
  const claimed = element("button", "reward-ack", "已自行使用，记账扣除");
  const quantity = element("div", "reward-quantity");
  const decrease = element("button", "reward-quantity-button", "−");
  const quantityValue = element("output", "reward-quantity-value", "1");
  const increase = element("button", "reward-quantity-button", "+");
  decrease.type = increase.type = "button";
  decrease.setAttribute("aria-label", "减少记账次数");
  increase.setAttribute("aria-label", "增加记账次数");
  quantity.append(decrease, quantityValue, increase);
  quantity.hidden = !recordOnly;
  let banked = saved, busy = false, preview, connected = false;
  const opId = crypto.randomUUID();
  let count = 1;

  function setCount(next) {
    const maximum = Math.min(20, Number.isInteger(preview?.count) ? preview.count : 1);
    count = Math.max(1, Math.min(maximum, Number(next) || 1));
    quantityValue.textContent = String(count);
    claimed.textContent = `记已用 ${count} 次（扣 ${count * 6} 点）`;
  }

  async function refresh(network = false) {
    if (network) {
      try { await command("SG_FF_REWARD_BALANCE"); connected = true; }
      catch (error) { connected = false; status.textContent = error.message; }
    }
    const stored = await chrome.storage.local.get([...REWARD_STORAGE_KEYS, "ctg:reward-ledger:v1", "ctg:graph:v2"]);
    const graph = stored["ctg:graph:v2"];
    const found = stored[SAVED_REWARDS_KEY]?.find(entry => entry.nodeId === nodeId)
      || stored[REWARD_RECORDS_KEY]?.[nodeId]?.entry;
    const entry = found ? normalizeReward(found) : rewardTier(graph?.nodes?.[nodeId], graph?.priority?.items);
    hint.replaceChildren(
      element("span", `reward-tier tier-${entry.tier}`,
        `${{ high: "高", medium: "中", low: "低" }[entry.tier]}重要度 · ${entry.units} 点`),
      element("span", "reward-lock", banked ? "完成时已锁定" : "完成时锁定"));
    preview = rewardExchangePreview(stored, nodeId);
    if (connected && Number.isInteger(preview.units)) {
      const remainder = preview.remainder;
      const meter = element("span", "reward-meter");
      meter.style?.setProperty("--fill", `${Math.round(remainder / 6 * 100)}%`);
      balance.dataset.state = preview.count > 0 ? "ready" : "short";
      balance.replaceChildren(
        element("strong", "reward-units", `${preview.units} 点`),
        element("span", "reward-plays", preview.count > 0 ? `还能玩 ${preview.count} 次` : "还不够玩 1 次"),
        meter,
        element("span", "reward-next", preview.count === 0 ? `再攒 ${6 - remainder} 点就能玩 30 分钟`
          : remainder ? `余 ${remainder} 点 · 再攒 ${6 - remainder} 点多 1 次` : "6 点 = 30 分钟"));
    } else {
      balance.dataset.state = "offline";
      balance.replaceChildren(element("span", "reward-plays", "余额服务未连接"));
    }
    deduction.textContent = preview.ready ? REWARD_OPTIONS[0].detail : preview.error;
    if (recordOnly) {
      setCount(count);
      deduction.textContent = preview.ready
        ? `将一次记 ${count} 次，扣 ${count * 6} 点；记账后剩 ${Math.max(0, preview.units - count * 6)} 点。`
        : preview.error;
    }
    const launchState = stored[REWARD_RECORDS_KEY]?.[nodeId]?.launch;
    if (launchState?.error) status.textContent = launchState.error;
    const starting = ["queued", "starting"].includes(launchState?.state) &&
      Date.now() - launchState.updatedAt < 150000;
    launch.disabled = busy || !connected || starting || (banked && !preview.ready && launchState?.state !== "error");
    launch.textContent = starting ? "启动中，可关闭此窗口" : launchState?.state === "error"
      ? "重试启动 游戏 + 椭圆机" : REWARD_OPTIONS[0].title;
    save.hidden = banked; save.disabled = busy;
    claimed.hidden = !banked;
    claimed.disabled = busy || !connected || !preview.ready || count > Math.min(20, preview.count || 0);
    decrease.disabled = busy || !preview.ready || count <= 1;
    increase.disabled = busy || !preview.ready || count >= Math.min(20, preview.count || 0);
  }
  async function bank() {
    if (banked) return;
    onSaveStart?.();
    try {
      const result = await saveRewardCommand(nodeId);
      banked = true; onSaveSettled?.(undefined, result);
    } catch (error) { onSaveSettled?.(error); throw error; }
  }
  async function perform(fn) {
    if (busy) return;
    busy = true;
    launch.disabled = save.disabled = claimed.disabled = decrease.disabled = increase.disabled = true;
    try { await fn(); }
    catch (error) { status.className = "reward-status error"; status.textContent = error.message; }
    finally { busy = false; if (dialog.isConnected) await refresh(); }
  }
  save.onclick = () => perform(async () => { await bank(); toast?.("奖励已存到侧栏"); dismiss(); });
  launch.onclick = () => perform(async () => {
    await bank();
    status.textContent = REWARD_OPTIONS[0].pending;
    const result = await sendRewardCommand(nodeId, REWARD_OPTIONS[0].type);
    toast?.(result.queued ? "已登记，正在启动" : "奖励已启动"); dismiss();
  });
  claimed.onclick = () => perform(async () => {
    onClaimStart?.([]);
    try {
      const used = count;
      const result = await acknowledgeRewardCommand(nodeId, undefined, undefined, opId, used);
      onClaimSettled?.(undefined, result);
      const remaining = result.balance?.units;
      toast?.(`已记 ${used} 次，扣 ${result.charged} 点，剩 ${Number.isInteger(remaining) ? remaining : "未知"} 点`);
      dismiss();
    } catch (error) { onClaimSettled?.(error); throw error; }
  });
  decrease.onclick = () => setCount(count - 1);
  increase.onclick = () => setCount(count + 1);
  dialog.append(heading, close, task, hint, balance, quantity, options, deduction, status, save, claimed);
  const changed = (changes, area) => {
    if (area === "local" && !busy && [...REWARD_STORAGE_KEYS, "ctg:reward-ledger:v1"].some(key => changes[key])) void refresh();
  };
  chrome.storage.onChanged?.addListener(changed);
  const timer = setInterval(() => { if (!busy) void refresh(true); }, 10000);
  timer.unref?.();
  dialog.addEventListener("close", () => {
    clearInterval(timer); chrome.storage.onChanged?.removeListener(changed); dialog.remove();
  }, { once: true });
  document.body.append(dialog); dialog.showModal(); void refresh(true);
}
