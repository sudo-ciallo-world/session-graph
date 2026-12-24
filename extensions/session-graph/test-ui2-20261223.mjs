// 2026-12-23：优先级继承、逻辑顺序、单一搜索框、三个双字按钮。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { effectiveTiers, taskPresentation } from "./task-presentation.js";
import { prerequisitesFirst } from "./logical-order.js";
import { localActions } from "./core-local-actions.js";

const node = (id, type, parentId = null, user = {}) => ({ id, type, parentId, title: id, user, auto: { parentId }, status: "unfinished", nodeStatus: "normal" });
const graph = {
  nodes: Object.fromEntries([node("p", "Project"), node("a", "Task", "p"), node("b", "Task", "p"), node("b1", "Task", "b"), node("q", "Question", "b")].map(n => [n.id, n])),
  edges: {}, bindings: {}, agentSessions: {},
  priority: { orderedTaskIds: ["a", "b"], items: { a: { importanceTier: "high", goalChannel: "job" }, b: { importanceTier: "low", goalChannel: "job", priorityLayer: "P5" } } },
};
const tiers = effectiveTiers(graph);
assert.deepEqual(["p", "a", "b", "b1"].map(id => tiers.get(id)), ["high", "high", "high", "high"]);
assert.equal(taskPresentation(graph).get("b1").tier, "high");
assert.equal(taskPresentation(graph).get("q").tier, "");

const order = (ids, deps) => prerequisitesFirst(ids.map(id => ({ id })), new Map(Object.entries(deps).map(([k, v]) => [k, new Set(v)]))).map(n => n.id).join("");
assert.equal(order(["a", "b", "c"], { a: ["c"] }), "cab");
assert.equal(order(["a", "b", "c"], { a: ["b"], b: ["a"] }).length, 3);
assert.equal(order(["a", "b"], { a: ["elsewhere"] }), "ab");

const html = readFileSync(new URL("./graph.html", import.meta.url), "utf8");
const js = readFileSync(new URL("./graph.js", import.meta.url), "utf8");
assert.ok(!/core-card-search/.test(html) && !/sg-accepted-search/.test(readFileSync(new URL("./acceptance-ui.js", import.meta.url), "utf8")));
assert.ok(!/执行小步/.test(readFileSync(new URL("./focusflow-execution.js", import.meta.url), "utf8").replace(/\/\/.*$/gm, "")));
assert.ok(!/等待反馈"\n|验收任务"/.test(js) && !/createNodeEstimate\(/.test(js));

// 今日目标：补录任务失败不影响显示；本周计划只读。
const storage = { get: async () => ({ "ctg:focusflow:v1": { token: "t" } }) };
const calls = [];
const run = localActions({ storage, permissions: { contains: async () => true },
  core: { request: async () => { throw Error("core busy"); } },
  fetcher: async url => { calls.push(url); return new Response(JSON.stringify(url.includes("/week")
    ? { today: "2026-12-23", days_left_week: 5, groups: [{ id: "x", label: "毕设", days: ["2026-12-22"], targets: [{ days: 5 }, { days: null }], done: [], overdue: [], dates: [{ date: "2027-01-13", label: "这步" }, { date: "2027-05-31" }] }] }
    : { plan: { items: [] }, tasks: [{ id: 1 }] })); } });
const warn = console.warn; console.warn = () => {};
assert.deepEqual((await run("SG_FF_DAILY_STATUS", {})).plan, { items: [] });
const { week } = await run("SG_FF_WEEK", {});
console.warn = warn;
assert.deepEqual([week.daysLeft, week.groups[0].days, week.groups[0].goal, week.groups[0].dates.length], [5, 1, 5, 1]);
console.log("ui2 ok");
