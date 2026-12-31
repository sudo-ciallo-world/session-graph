// 2026-11-20: settings drawer "每天 AI 用量" — split by the three roles the user configures
// (快速 / 重整 / 细拆) plus 其他. Reads sg-core GET /usage (rows already aggregated per day+model+purpose).
import { coreClient } from "./core-client.js";

const client = coreClient();
const ROLES = [
  { id: "quick", label: "快速整理", purposes: ["quick"] },
  { id: "reorganization", label: "重整理", purposes: ["reorganization"] },
  { id: "steps", label: "细拆", purposes: ["steps", "refine"] },
  { id: "other", label: "其他", purposes: null },
];
const WHAT = { quick: "新消息进来时更新任务", reorganization: "定期把整棵树理一遍", steps: "把一步拆成小步", other: "排序、总结、简报" };
const DAYS = 7;
const compact = new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 });
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const roleOf = purpose => ROLES.find(role => role.purposes?.includes(purpose)) || ROLES[3];

export function summarizeUsage(rows) {
  const days = new Map();
  for (const row of rows || []) {
    const day = days.get(row.day) || new Map();
    days.set(row.day, day);
    const role = roleOf(row.purpose);
    const sum = day.get(role.id) || { calls: 0, failed: 0, input: 0, output: 0, cost: 0, priced: false, models: new Set() };
    day.set(role.id, sum);
    sum.calls += Number(row.count) || 0;
    sum.failed += Number(row.failure) || 0;
    sum.input += Number(row.input) || 0;
    sum.output += Number(row.output) || 0;
    if (row.priced) { sum.cost += Number(row.cost) || 0; sum.priced = true; }
    if (row.model) sum.models.add(row.model);
  }
  return [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, DAYS);
}

export async function renderDailyUsage(container) {
  if (!container) return;
  let rows;
  try {
    rows = (await client.request("/usage", { timeout: 5000 })).rows;
  } catch (error) {
    container.replaceChildren(el("p", "usage-empty", `读不到用量（SG Core：${error.message}）`));
    return;
  }
  const days = summarizeUsage(rows);
  if (!days.length) {
    container.replaceChildren(el("p", "usage-empty", "还没有用量记录。AI 整理过一次，这里就会有数。"));
    return;
  }
  const total = roles => [...roles.values()].reduce((sum, row) => ({ calls: sum.calls + row.calls, failed: sum.failed + row.failed,
    input: sum.input + row.input, output: sum.output + row.output, cost: sum.cost + row.cost, priced: sum.priced || row.priced }),
  { calls: 0, failed: 0, input: 0, output: 0, cost: 0, priced: false });
  const now = new Date(), iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const name = day => {
    if (day === iso(now)) return "今天";
    const [, month, date] = day.split("-"); return `${Number(month)}月${Number(date)}日`;
  };
  const most = Math.max(1, ...days.map(([, roles]) => total(roles).calls));
  const lead = el("p", "usage-lead"), chart = el("div", "usage-chart"), detail = el("div", "more-card usage-detail");
  chart.setAttribute("role", "group"); chart.setAttribute("aria-label", "最近几天每天的调用次数，点一天看明细");

  function pick(day, roles) {
    const sum = total(roles);
    for (const bar of chart.children) bar.setAttribute("aria-pressed", String(bar.dataset.day === day));
    lead.replaceChildren(`${name(day)}调用了 `, el("b", "", String(sum.calls)), " 次",
      ...(sum.failed ? ["，失败 ", el("b", sum.failed * 5 >= sum.calls ? "bad" : "", String(sum.failed)), " 次"] : ["，全部成功"]),
      ...(sum.priced ? ["，按量付费的部分花了 ", el("b", "", `$${sum.cost.toFixed(2)}`)] : []), "。");
    const table = el("table", "usage-table"), head = el("tr"), body = el("tbody"), thead = el("thead");
    for (const text of ["用在哪", "调用", "失败", "输入", "输出", "费用"]) head.append(el("th", "", text));
    thead.append(head); table.append(thead, body);
    ROLES.forEach((role, index) => {
      const row = roles.get(role.id);
      if (!row) return;
      const tr = el("tr", row.failed && row.failed * 2 >= row.calls ? "usage-bad" : "");
      const cell = el("td", "usage-role"), line = el("div"), key = el("i", "usage-key");
      key.style.background = `var(--u${index + 1})`;
      line.append(key, el("strong", "", role.label));
      cell.append(line, el("small", "", `${WHAT[role.id]} · ${[...row.models].join("、")}`));
      tr.append(cell, el("td", "", String(row.calls)), el("td", row.failed ? "usage-failed" : "", String(row.failed)),
        el("td", "", compact.format(row.input)), el("td", "", compact.format(row.output)), el("td", "", row.priced ? `$${row.cost.toFixed(2)}` : "订阅"));
      body.append(tr);
    });
    detail.replaceChildren(table);
  }

  for (const [day, roles] of [...days].reverse()) {
    const sum = total(roles), bar = el("button", "usage-bar"), column = el("span", "usage-col");
    bar.type = "button"; bar.dataset.day = day;
    bar.title = `${name(day)}：${ROLES.filter(role => roles.get(role.id)).map(role => `${role.label} ${roles.get(role.id).calls}`).join("，")}`;
    ROLES.forEach((role, index) => {
      const calls = roles.get(role.id)?.calls;
      if (!calls) return;
      const part = el("i"); part.style.height = `${Math.max(2, calls / most * 122)}px`; part.style.background = `var(--u${index + 1})`;
      column.append(part);
    });
    bar.append(el("span", "num", String(sum.calls)), column, el("span", "", name(day)));
    bar.addEventListener("click", () => pick(day, roles));
    chart.append(bar);
  }
  const legend = el("div", "usage-legend");
  ROLES.forEach((role, index) => { const item = el("span"), key = el("i", "usage-key"); key.style.background = `var(--u${index + 1})`; item.append(key, role.label); legend.append(item); });
  container.replaceChildren(lead, chart, legend, detail,
    el("p", "usage-note", "输入、输出的单位是 token。费用只算按量付费的模型，走订阅的写「订阅」。失败过半的那一行标红。"));
  pick(...days[0]);
}
