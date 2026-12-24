import { emptyGraph } from "./graph-core.js";
import { resolveInboxTask } from "./inbox-task.js";

export function decisionFixture(now = Date.now()) {
  const graph = emptyGraph(), inbox = { version: 1, items: [] }, ids = {};
  function task(key, title, route) {
    const item = { id: `TEST_ONLY_${key}`, text: `TEST ONLY ${title}`, capturedAt: now };
    const { nodeId } = resolveInboxTask(graph, item);
    ids[key] = nodeId;
    graph.nodes[nodeId].user.executionRouteAt = 1;
    graph.priority.items[nodeId] = { id: nodeId, importanceTier: "medium", decision: "keep" };
    if (route) item.autoRoute = { nodeId, state: "review", routeAt: 1, text: item.text,
      suggestedRoute: route, reason: "TEST ONLY classification" };
    inbox.items.push(item);
    return item;
  }
  task("agent", "本地 Agent 路线确认", "agent");
  task("human", "自己做建议", "human");
  task("web", "GPT 网页建议", "web");
  task("legacy", "旧记录缺少建议").autoRoute = { nodeId: ids.legacy, state: "ready", routeAt: 1 };
  task("plain", "旧 Inbox 没有 autoRoute");
  task("blocked", "blocked Agent 原会话");
  task("herdr", "Herdr 等待输入");
  task("plan", "Plan 待批准");
  graph.priority.questions = [
    { id: "TEST_ONLY_priority", question: "TEST ONLY 有截止日期的任务是否优先？", recommendation: "先处理硬截止" },
    { id: "clarify:TEST_ONLY_agent:output", taskId: ids.agent, required: true,
      question: "TEST ONLY 请确认任务的交付文件", answer: "" },
  ];
  graph.agentSessions = { "herdr:TEST_ONLY_blocked": {
    id: "herdr:TEST_ONLY_blocked", title: "TEST ONLY blocked Agent 原会话",
    state: "blocked", open: true, hasTask: true, agent: "codex", observedAt: now,
    questions: [{ question: "TEST ONLY Agent 需要哪个文件？" }],
  } };
  graph.bindings["herdr:TEST_ONLY_blocked"] = { taskId: ids.blocked };
  graph.view.userFocusNodeId = ids.agent;
  graph.priority.orderedTaskIds = Object.values(ids);
  const taskquay = {
    endpoint: "http://127.0.0.1:7676", token: "TEST_ONLY", transport: "online",
    herdrTransport: "online", lastCheckedAt: new Date(now).toISOString(),
    herdrLastCheckedAt: new Date(now).toISOString(), workspaces: {},
    herdrSubmissions: [{ id: "TEST_ONLY_herdr", nodeId: ids.herdr,
      title: "TEST ONLY Herdr 等待输入", phase: "waiting_input",
      question: "TEST ONLY 请补充路径", createdAt: new Date(now).toISOString() }],
    jobs: [{ id: "TEST_ONLY_plan", input: { nodeId: ids.plan, title: "TEST ONLY Plan 待批准" },
      phase: "plan_ready", stage: "plan", plan: "TEST ONLY 先读取，再交付。",
      revision: 1, policy: { version: 1 }, route: "ordinary" }],
  };
  return { graph, inbox, taskquay, ids };
}
