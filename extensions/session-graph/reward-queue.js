import { SAVED_REWARDS_KEY, REWARD_RECORDS_KEY, savedRewards } from "./reward-store.js";
import { openRewardPicker } from "./reward-picker.js";
import { rewardExchangePreview } from "./reward-exchange.js";
import { formatMinutes } from "./reward-history.js";

// Shared by Full Graph and the ChatGPT sidepanel. Optimistic removals stay
// over storage broadcasts until the local write confirms or explicitly fails.
export function installRewardQueue({ root, toast, limit = Infinity, isVisible = () => !document.hidden }) {
  const count = root.querySelector("#saved-rewards-count");
  const items = root.querySelector("#saved-rewards-items");
  const consume = root.querySelector("#reward-consume-one");
  const pending = new Set();
  const consumed = new Set();
  let entries = [], records = {}, ledger = {}, generation = 0;
  const visible = () => savedRewards(entries).filter(entry => !pending.has(entry.nodeId) && !consumed.has(entry.nodeId));
  async function removeOne(nodeId) {
    const entry = visible().find(item => item.nodeId === nodeId) ||
      (!nodeId && (visible().find(item => item.complexity === "complex" && !records[item.nodeId]?.exchangeOwner) ||
        visible().find(item => !records[item.nodeId]?.exchangeOwner)));
    if (!entry) return;
    showPicker(entry, true);
  }
  function showPicker(entry, recordOnly = false) {
    let selection = [];
    openRewardPicker({
      nodeId: entry.nodeId, title: entry.title, saved: true, recordOnly, toast,
      onClaimStart: ids => { selection = ids; ids.forEach(id => pending.add(id)); render(); },
      onClaimSettled: (error, result) => {
        if (!error) {
          const ids = result?.nodeIds || selection;
          ids.forEach(id => consumed.add(id));
          entries = entries.filter(item => !ids.includes(item.nodeId));
        }
        selection.forEach(id => pending.delete(id)); render();
      },
    });
  }
  function render(next) {
    if (next) entries = savedRewards(next);
    if (!isVisible()) return;
    const queue = visible();
    root.hidden = queue.length === 0;
    const summary = rewardExchangePreview({ [SAVED_REWARDS_KEY]: queue, [REWARD_RECORDS_KEY]: records,
      "ctg:reward-ledger:v1": ledger }, queue[0]?.nodeId);
    const known = Number.isInteger(summary.units);
    const minutes = known ? summary.units * 5 : 0;
    count.textContent = !known ? "余额未同步"
      : minutes >= 0 ? `还能娱乐 ${formatMinutes(minutes)}` : `已超支 ${formatMinutes(minutes)}`;
    count.classList.toggle("owed", known && minutes < 0);
    count.title = known ? `${summary.units} 点（1 点 = 5 分钟）` +
      (ledger.points?.debt > 0 ? `，已扣游戏/娱乐超支 ${ledger.points.debt} 点` : "") : "后台余额还没同步";
    consume.textContent = "记已用 1 次";
    consume.disabled = !summary.ready;
    items.replaceChildren();
    for (const [index, entry] of queue.slice(0, limit).entries()) {
      const row = document.createElement("div"); row.className = "saved-reward-item";
      row.dataset.rewardNodeId = entry.nodeId;
      const title = document.createElement("span"); title.className = "saved-reward-title";
      title.textContent = `${index + 1}. ${entry.title}`;
      title.title = `${entry.title} · ${entry.tier} · 剩余 ${entry.units_remaining} 点`;
      const claim = document.createElement("button"); claim.className = "saved-reward-claim"; claim.type = "button";
      const record = records[entry.nodeId], owner = record?.exchangeOwner;
      const launch = record?.launch;
      const meta = document.createElement("small"); meta.className = "reward-meta";
      meta.textContent = `${{high: "高", medium: "中", low: "低"}[entry.tier]} · ${entry.units} 点 · 剩余 ${entry.units_remaining} 点`;
      if (launch?.state === "error") meta.textContent += ` · ${launch.error}`;
      else if (["queued", "starting"].includes(launch?.state)) meta.textContent += " · 启动中";
      title.append(meta);
      claim.textContent = owner && owner !== entry.nodeId ? "同组" : owner ? "查看" : "领取";
      claim.setAttribute("aria-label", `领取已存奖励：${entry.title}`);
      claim.disabled = entry.saving === true;
      claim.onclick = () => showPicker(entries.find(item => item.nodeId === owner) || entry);
      row.append(title, claim); items.append(row);
    }
    if (queue.length > limit) {
      const more = document.createElement("div");
      more.className = "saved-reward-more";
      more.textContent = `还有 ${queue.length - limit} 项`;
      items.append(more);
    }
  }
  consume.onclick = () => { void removeOne(); };
  function updateRecords(value) {
    records = value || {};
    for (const [nodeId, record] of Object.entries(records)) {
      if (record.consumedAt) consumed.add(nodeId);
      else consumed.delete(nodeId);
    }
  }
  const changed = (changes, area) => {
    if (area !== "local" || (!changes[SAVED_REWARDS_KEY] && !changes[REWARD_RECORDS_KEY] && !changes["ctg:reward-ledger:v1"])) return;
    generation++;
    if (changes[REWARD_RECORDS_KEY]) updateRecords(changes[REWARD_RECORDS_KEY].newValue);
    if (changes["ctg:reward-ledger:v1"]) ledger = changes["ctg:reward-ledger:v1"].newValue || {};
    render(changes[SAVED_REWARDS_KEY]?.newValue);
  };
  chrome.storage.onChanged.addListener(changed);
  const initialGeneration = generation;
  chrome.storage.local.get([SAVED_REWARDS_KEY, REWARD_RECORDS_KEY, "ctg:reward-ledger:v1"]).then(stored => {
    if (generation === initialGeneration) {
      updateRecords(stored[REWARD_RECORDS_KEY]);
      ledger = stored["ctg:reward-ledger:v1"] || {};
      render(stored[SAVED_REWARDS_KEY] || []);
    }
  });
  let polling = false;
  const poll = async () => {
    if (!root.isConnected) { dispose(); return; }
    if (!isVisible() || polling) return;
    polling = true;
    try { await chrome.runtime.sendMessage({ type: "SG_FF_REWARD_BALANCE", automatic: true }); }
    catch {}
    finally { polling = false; }
  };
  const visibilityChanged = () => { if (isVisible()) { render(); void poll(); } };
  const dispose = () => {
    clearInterval(pollTimer);
    document.removeEventListener("visibilitychange", visibilityChanged);
    chrome.storage.onChanged.removeListener(changed);
  };
  const pollTimer = setInterval(() => { void poll(); }, 30000);
  document.addEventListener("visibilitychange", visibilityChanged);
  void poll();
  return { render, removeOne, refreshVisibility: visibilityChanged };
}
