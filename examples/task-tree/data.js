// Everything here is made up. Twelve chats about one invented project, in English and Chinese.
const zh = globalThis.SG_LANG === "zh";
const t = (en, cn) => zh ? cn : en;
export const T0 = Date.UTC(2026, 11, 22, 9);
// id, which site, title, last line of the reply, task it belongs to
export const CHATS = [
  ["chatgpt:c01", "ChatGPT", t("Why does the login loop?", "登录为什么一直转圈"), t("The cookie is dropped on redirect.", "跳转的时候 cookie 丢了。"), "task-login"],
  ["claude:c06", "Claude", t("Dashboard layout ideas", "看板怎么排版"), t("Put today first, the week below.", "今天放最上面，本周放下面。"), "task-chart"],
  ["chatgpt:c09", "ChatGPT", t("Title for the launch post", "发布帖起什么标题"), t("Lead with the garden.", "先讲院子，再讲技术。"), "task-post"],
  ["claude:c02", "Claude", t("Review my auth patch", "看看我的登录补丁"), t("Retest with a new account.", "没问题，换个新账号再测一遍。"), "task-login"],
  ["chatgpt:c05", "ChatGPT", t("Chart for hourly rain", "每小时降雨怎么画"), t("Bars. A line hides the gaps.", "用柱状图，折线会盖住空档。"), "task-chart"],
  ["claude:c10", "Claude", t("Cut my demo script", "把演示稿剪短"), t("Down to 40 seconds.", "剪到 40 秒了。"), "task-post"],
  ["chatgpt:c03", "ChatGPT", t("How long do logins last?", "登录状态留多久合适"), t("30 days is fine here.", "天气工具留 30 天就行。"), "task-login"],
  ["claude:c08", "Claude", t("What if there is no data?", "没有数据时显示什么"), t("Show when it was last seen.", "写上传感器最后在线的时间。"), "task-chart"],
  ["chatgpt:c11", "ChatGPT", t("Where should I post it?", "发到哪里合适"), t("A home automation forum.", "先发智能家居论坛。"), "task-post"],
  ["claude:c04", "Claude", t("Write a test for sign-up", "给注册写测试"), t("Start with these three cases.", "先写这三种情况。"), "task-login"],
  ["chatgpt:c07", "ChatGPT", t("Colours for heat and cold", "冷和热用什么颜色"), t("Keep red away from green.", "红和绿别挨着放。"), "task-chart"],
  ["claude:c12", "Claude", t("Check the README", "检查一遍 README"), t("The install step is missing.", "少了安装那一步。"), "task-post"],
];
// id, type, title, parent, chats it came from
export const CARDS = [
  ["proj", "Project", t("Launch the weather app", "上线天气小工具"), null, []],
  ["task-login", "Task", t("Fix the login loop", "修好登录转圈"), "proj", ["chatgpt:c01"]],
  ["next-retest", "NextAction", t("Retest with a new account", "换个新账号再测一遍"), "task-login", ["claude:c02"]],
  ["next-tests", "NextAction", t("Add the three sign-up tests", "补上注册的三个测试"), "task-login", ["claude:c04"]],
  ["task-chart", "Task", t("Build the dashboard", "做出数据看板"), "proj", ["claude:c06"]],
  ["next-bars", "NextAction", t("Draw hourly rain as bars", "把每小时降雨画成柱状图"), "task-chart", ["chatgpt:c05"]],
  ["ask-empty", "Question", t("What shows when the sensor is offline?", "传感器掉线时显示什么？"), "task-chart", ["claude:c08"]],
  ["task-post", "Task", t("Write the launch post", "写发布帖"), "proj", ["chatgpt:c09"]],
  ["next-script", "NextAction", t("Record the 40 second demo", "录 40 秒的演示"), "task-post", ["claude:c10"]],
  ["ask-where", "Question", t("Which community first?", "先发哪个社区？"), "task-post", ["chatgpt:c11"]],
];
// The second clip starts with this card in the wrong place.
export const STRAY = ["task-colour", "Task", t("Pick chart colours", "给图表选颜色"), "proj", ["chatgpt:c07"]];
export const STRAY_RENAMED = t("Pick colour-blind safe colours", "选色盲也分得清的颜色");
export const TIERS = {
  "task-login": ["high", "high", t("Nobody can try the app until sign-in works.", "登录修好之前，没人能试用。")],
  "task-chart": ["medium", "low", t("Useful once people can sign in.", "能登录之后才用得上。")],
  "task-post": ["low", "low", t("Needs a working demo first.", "要先有能跑的演示。")],
  "task-colour": ["low", "low", ""],
};

export function emptyGraph() {
  return { version: 3, nodes: {}, edges: {}, conversationIds: [], bindings: {}, tabToConversation: {}, replyChecks: {}, agentSessions: {}, view: {}, now: {}, semantic: { metrics: {} },
    reorganization: { countedAssistantMessageIds: {}, replyCount: 0, retryThreshold: 15, pendingThreshold: 15, lastScheduledThreshold: 0, currentBatch: null }, consoleReviewReceipts: {},
    priority: { items: {}, pendingTaskIds: [], orderedTaskIds: ["task-login", "task-chart", "task-post"], excludedTaskIds: [], lastRunAt: T0, reviewCount: 1, changes: [] } };
}
export function conversations() {
  return Object.fromEntries(CHATS.map(([id, , title], i) => [id, { id, title, url: `https://example.com/demo/${i + 1}`, lastSeen: T0, messageCount: 6, pendingCount: 0, openTabs: [{ id: i + 1, tabId: i + 1 }], binding: null }]));
}
export function card(id) {
  const all = [...CARDS, STRAY], order = all.findIndex(c => c[0] === id), [, type, title, parentId] = all[order];
  return { id, type, source: { createdBy: "semantic", createdAt: T0, conversationId: null },
    auto: { title, summary: "", parentId, status: "normal", order, messageRefs: [], updatedAt: T0 }, user: { lockedFields: {}, messageRefs: [] } };
}
// All chats are open in browser tabs from the start.
export function openChats(graph, chats = CHATS) {
  chats.forEach(([id], i) => { graph.conversationIds.push(id); graph.tabToConversation[i + 1] = id; });
}
// A chat reaches the tree: its task and the card made from it now point back to it.
export function linkChat(graph, id) {
  graph.bindings[id] = { taskId: CHATS.find(c => c[0] === id)[4] };
  for (const [cardId, , , , refs] of [...CARDS, STRAY]) if (refs.includes(id) && graph.nodes[cardId]) graph.nodes[cardId].auto.messageRefs = [{ conversationId: id, messageId: `${id}-m` }];
}
export function addTier(graph, id) {
  const [importanceTier, urgencyTier, reason] = TIERS[id];
  graph.priority.items[id] = { taskId: id, importanceTier, urgencyTier, decision: "keep", reason, estimatedAt: "2026-12-22" };
}
export function openingGraph() { const g = emptyGraph(); openChats(g); return g; }
export function fullGraph() { return build(CARDS, CHATS); }
// Second clip: two branches and one card in the wrong place.
export function dragGraph() {
  const g = build([...CARDS.filter(c => !["task-post", "next-script", "ask-where"].includes(c[0])), STRAY], CHATS.filter(c => c[4] !== "task-post"));
  g.bindings["chatgpt:c07"].taskId = "task-colour";
  return g;
}
function build(cards, chats) {
  const g = emptyGraph();
  for (const [id] of cards) g.nodes[id] = card(id);
  openChats(g, chats);
  for (const [id] of chats) linkChat(g, id);
  g.priority.orderedTaskIds = Object.keys(TIERS).filter(id => g.nodes[id]);
  for (const id of g.priority.orderedTaskIds) addTier(g, id);
  return g;
}
