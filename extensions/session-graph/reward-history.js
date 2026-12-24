// Full Graph: entertainment-time history (task rewards in, play time out),
// read from the ledger snapshot the reward sync already stores.
const LEDGER_KEY = "ctg:reward-ledger:v1";
const COLLAPSED = 5;

export const formatMinutes = total => {
  const m = Math.abs(Math.round(total));
  if (m < 60) return `${m} 分钟`;
  return m % 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分钟` : `${m / 60} 小时`;
};

const stamp = at => {
  const d = new Date(at * 1000), now = new Date();
  const time = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === now.toDateString() ? `今天 ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
};

export function todayTotals(history, now = new Date()) {
  const today = now.toDateString();
  let plus = 0, minus = 0;
  for (const item of history) {
    if (new Date(item.at * 1000).toDateString() !== today) continue;
    if (item.minutes > 0) plus += item.minutes; else minus -= item.minutes;
  }
  return { plus, minus };
}

export function installRewardHistory({ root }) {
  const list = root.querySelector("#reward-history-items");
  const summary = root.querySelector("#reward-history-summary");
  const balance = root.querySelector("#reward-history-balance");
  const toggle = root.querySelector("#reward-history-toggle");
  let ledger = {}, expanded = false;

  function render() {
    const history = Array.isArray(ledger.history) ? ledger.history : [];
    root.hidden = history.length === 0;
    const minutes = ledger.points?.minutes;
    balance.textContent = Number.isFinite(minutes)
      ? (minutes >= 0 ? `还能娱乐 ${formatMinutes(minutes)}` : `已超支 ${formatMinutes(minutes)}`) : "";
    balance.classList.toggle("owed", Number.isFinite(minutes) && minutes < 0);
    const { plus, minus } = todayTotals(history);
    summary.textContent = `今天 +${formatMinutes(plus)} / −${formatMinutes(minus)}`;
    toggle.hidden = history.length <= COLLAPSED;
    toggle.textContent = expanded ? "收起" : `全部 ${history.length} 条`;
    toggle.setAttribute("aria-expanded", String(expanded));
    root.classList.toggle("expanded", expanded);
    list.replaceChildren(...history.slice(0, expanded ? history.length : COLLAPSED).map(item => {
      const row = document.createElement("li");
      row.className = `reward-history-row ${item.minutes > 0 ? "plus" : "minus"}`;
      const when = document.createElement("time");
      when.dateTime = new Date(item.at * 1000).toISOString();
      when.textContent = stamp(item.at);
      const label = document.createElement("span");
      label.className = "reward-history-label";
      label.textContent = label.title = item.label;
      const delta = document.createElement("b");
      delta.textContent = `${item.minutes > 0 ? "+" : "−"}${formatMinutes(item.minutes)}`;
      row.append(when, label, delta);
      return row;
    }));
  }

  toggle.onclick = () => { expanded = !expanded; render(); };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[LEDGER_KEY]) { ledger = changes[LEDGER_KEY].newValue || {}; render(); }
  });
  chrome.storage.local.get(LEDGER_KEY).then(stored => { ledger = stored[LEDGER_KEY] || {}; render(); });
  return { render };
}
