// 2026-11-20: settings drawer "每天 AI 用量" — split by the three roles the user configures
// (快速 / 重整 / 细拆) plus 其他. Reads sg-core GET /usage (rows already aggregated per day+model+purpose).
import { coreClient } from "./core-client.js";

const client = coreClient();
const ROLES = [
  { id: "quick", label: "快速整理", purposes: ["quick"] },
  { id: "reorganization", label: "重整理", purposes: ["reorganization"] },
  { id: "steps", label: "细拆（执行小步）", purposes: ["steps", "refine"] },
  { id: "other", label: "其他（排序/总结/简报）", purposes: null },
];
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
    container.replaceChildren(el("p", "usage-empty", "还没有用量记录。"));
    return;
  }
  const table = el("table", "usage-table");
  const head = el("tr");
  for (const name of ["用途", "调用", "失败", "输入", "输出", "费用"]) head.append(el("th", "", name));
  const thead = el("thead");
  thead.append(head);
  table.append(thead);
  const body = el("tbody");
  for (const [day, roles] of days) {
    let dayInput = 0, dayOutput = 0;
    for (const sum of roles.values()) { dayInput += sum.input; dayOutput += sum.output; }
    const dayRow = el("tr", "usage-day");
    const cell = el("td", "", `${day}　合计 输入 ${compact.format(dayInput)} · 输出 ${compact.format(dayOutput)}`);
    cell.colSpan = 6;
    dayRow.append(cell);
    body.append(dayRow);
    for (const role of ROLES) {
      const sum = roles.get(role.id);
      if (!sum) continue;
      const tr = el("tr", sum.failed && sum.failed * 2 >= sum.calls ? "usage-bad" : "");
      const name = el("td", "usage-role");
      name.append(el("strong", "", role.label), el("span", "", [...sum.models].join("、")));
      tr.append(name,
        el("td", "", String(sum.calls)),
        el("td", sum.failed ? "usage-failed" : "", String(sum.failed)),
        el("td", "", compact.format(sum.input)),
        el("td", "", compact.format(sum.output)),
        el("td", "", sum.priced ? `$${sum.cost.toFixed(2)}` : "订阅"));
      body.append(tr);
    }
  }
  table.append(body);
  const wrap = el("div", "usage-table-wrap");
  wrap.append(table);
  container.replaceChildren(wrap,
    el("p", "usage-note", "按天统计（失败次数过半标红）。费用只算按量付费的 Vertex；Sol 走订阅显示「订阅」。"));
}
