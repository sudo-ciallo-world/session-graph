// 顶栏「今日目标」：按钮只写进度，点开是今天的目标 + 四条线本周的进度（来自 8767「本周计划」）。
// 读不到时保留上一次读到的数，不把报错写到按钮上。
const LAST_KEY = "sg:daily-goals:last";
const WEEK_URL = "http://127.0.0.1:8767/focus-loop/#week";
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const clock = at => new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const monthDay = date => { const [, m, d] = String(date).split("-"); return `${+m}月${+d}日`; };
const daysUntil = (date, today) => Math.round((Date.parse(date) - Date.parse(today)) / 864e5);

const container = document.querySelector(".canvas-actions");
if (container) {
  const button = el("button", "toolbar-button", "今日目标");
  button.id = "daily-goals-button";
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  container.prepend(button);
  const panel = el("section", "daily-goals-panel");
  panel.hidden = true;
  panel.setAttribute("aria-label", "今日目标和本周进度");
  const today = el("div", "dg-section"), week = el("div", "dg-section"), actions = el("div", "dg-actions"), notice = el("p", "dg-notice");
  notice.setAttribute("role", "status");
  panel.append(today, week, actions, notice);
  document.body.append(panel);

  let last = null, busy = false;
  try { last = JSON.parse(localStorage.getItem(LAST_KEY) || "null"); } catch {}

  async function command(type) {
    const result = await chrome.runtime.sendMessage({ type });
    if (!result?.ok) throw new Error(result?.error || "本机服务没有回应");
    return result;
  }

  function drawButton(stale = "") {
    const plan = last?.plan;
    if (!plan) button.textContent = "今日目标";
    else if (plan.confirmed && plan.items?.length) {
      const reached = plan.floor_total && plan.floor_done === plan.floor_total;
      button.textContent = `今日 ${reached ? "保底 ✓" : `保底 ${plan.floor_done}/${plan.floor_total}`} · 冲刺 ${plan.stretch_done}/${plan.stretch_total}`;
    } else button.textContent = "今日目标 · 未设定";
    button.dataset.stale = String(Boolean(stale));
    button.title = stale ? (last ? `${clock(last.at)} 的进度，这次没读到：${stale}` : `没读到：${stale}`) : "今天的目标和本周进度";
  }

  function drawToday(stale = "") {
    today.replaceChildren(el("h2", "", "今天"));
    const plan = last?.plan;
    if (stale) today.append(el("p", "dg-stale", last ? `这次没读到，下面是 ${clock(last.at)} 的进度（${stale}）` : `没读到：${stale}`));
    if (!plan) return;
    if (!plan.items?.length) {
      today.append(el("p", "dg-empty", plan.default_task?.title ? `还没设定。默认先做「${plan.default_task.title}」` : "还没设定"));
      return;
    }
    const list = el("ul", "dg-goals");
    for (const item of plan.items) for (const [key, label] of [["floor", "保底"], ["stretch", "冲刺"]]) {
      if (!item[key]) continue;
      const row = el("li");
      row.dataset.done = String(Boolean(item[key].done));
      const copy = el("span", "dg-copy", item.title);
      if (item[key].label && item[key].label !== "完成整个任务") copy.append(el("small", "", item[key].label));
      row.append(el("b", "", item[key].done ? `${label} ✓` : label), copy);
      list.append(row);
    }
    today.append(list);
  }

  function drawWeek(data, error = "") {
    week.replaceChildren(el("h2", "", data ? `本周 · 还剩 ${data.daysLeft} 天` : "本周"));
    if (!data) { week.append(el("p", "dg-stale", `每周计划没读到：${error}`)); return; }
    if (data.sgError) week.append(el("p", "dg-stale", data.sgError));
    const list = el("ul", "dg-week");
    for (const group of data.groups) {
      const row = el("li");
      const goal = Math.max(group.goal, 0), total = Math.max(goal, group.days);
      const dots = el("span", "dg-dots");
      for (let i = 0; i < total; i++) dots.append(el("i", i < group.days ? "on" : ""));
      dots.title = goal ? `本周动了 ${group.days} 天，目标 ${goal} 天` : `本周动了 ${group.days} 天`;
      row.append(el("b", "", group.label.replace(/（.*$/, "")), dots, el("span", "dg-count", goal ? `${group.days}/${goal} 天` : `${group.days} 天`));
      const due = group.overdue[0] ? `${group.overdue[0].label}：原定 ${monthDay(group.overdue[0].date)}，还没标办完`
        : group.dates[0] ? `${group.dates[0].label}：${monthDay(group.dates[0].date)}${(n => n > 0 ? `，剩 ${n} 天` : n === 0 ? "，今天" : "")(daysUntil(group.dates[0].date, data.today))}` : "";
      if (due) { const note = el("small", "dg-due", due); note.dataset.late = String(Boolean(group.overdue[0])); row.append(note); }
      list.append(row);
    }
    week.append(list);
  }

  async function run(type) {
    if (busy) return;
    busy = true;
    notice.textContent = "正在连接…";
    try {
      const result = await command(type);
      notice.textContent = type === "SG_FF_PHONE_PAIR" ? `手机配对码：${result.code}（5 分钟有效）`
        : type === "SG_FF_DAILY_SHOW" ? "已在左屏打开" : "记录窗口已切换";
      if (result.url) {
        const link = el("a", "", "手机记录入口");
        link.href = result.url; link.target = "_blank"; link.rel = "noopener noreferrer";
        notice.append(document.createElement("br"), link);
      }
    } catch (error) { notice.textContent = error.message; }
    finally { busy = false; }
  }
  for (const [label, type] of [["编辑今日目标", "SG_FF_DAILY_SHOW"], ["记录窗", "SG_FF_RECORDER_SHOW"], ["配对手机", "SG_FF_PHONE_PAIR"]]) {
    const action = el("button", type === "SG_FF_DAILY_SHOW" ? "primary" : "", label);
    action.type = "button";
    action.onclick = () => run(type);
    actions.append(action);
  }
  const open = el("a", "dg-link", "打开每周计划");
  open.href = WEEK_URL; open.target = "_blank"; open.rel = "noopener noreferrer";
  actions.append(open);

  async function refresh() {
    try {
      const { plan } = await command("SG_FF_DAILY_STATUS");
      last = { plan, at: Date.now() };
      try { localStorage.setItem(LAST_KEY, JSON.stringify(last)); } catch {}
      drawButton();
      if (!panel.hidden) drawToday();
    } catch (error) {
      drawButton(error.message);
      if (!panel.hidden) drawToday(error.message);
    }
  }
  async function refreshWeek() {
    try { drawWeek((await command("SG_FF_WEEK")).week); } catch (error) { drawWeek(null, error.message); }
  }
  const show = visible => {
    panel.hidden = !visible;
    button.setAttribute("aria-expanded", String(visible));
    if (!visible) return;
    notice.textContent = "";
    drawToday();
    refresh();
    refreshWeek();
  };
  button.onclick = () => show(panel.hidden);
  document.addEventListener("pointerdown", event => {
    if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) show(false);
  }, true);
  document.addEventListener("keydown", event => { if (event.key === "Escape" && !panel.hidden) { show(false); button.focus(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  drawButton();
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 60000);
}
