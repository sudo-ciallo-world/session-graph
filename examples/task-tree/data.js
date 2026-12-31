// Everything here is made up: 24 chats about two invented projects, in English and Chinese.
const zh = globalThis.SG_LANG === "zh";
const t = (en, cn) => zh ? cn : en;
export const T0 = Date.UTC(2026, 11, 22, 9);
// id, which site, title, last line of the reply, task it belongs to. The first six start the six tasks.
export const CHATS = [
  ["chatgpt:c01", "ChatGPT", t("Why does the login loop?", "登录为什么一直转圈"), t("The cookie is dropped on redirect.", "跳转的时候 cookie 丢了。"), "task-fix"],
  ["claude:c02", "Claude", t("Dashboard layout ideas", "看板怎么排版"), t("Put today first, the week below.", "今天放最上面，本周放下面。"), "task-chart"],
  ["gemini:c03", "Gemini", t("Which pin is this wire?", "照片里这根线接哪"), t("Pin 4, next to the ground.", "接 4 号脚，挨着地线。"), "task-sensor"],
  ["chatgpt:c04", "ChatGPT", t("Title for the launch post", "发布帖起什么标题"), t("Lead with the garden.", "先讲院子，再讲技术。"), "task-post"],
  ["chatgpt:c05", "ChatGPT", t("Where to stay in Lisbon?", "里斯本住哪个区"), t("Baixa if you take trains.", "常坐火车就住拜萨。"), "task-book"],
  ["gemini:c06", "Gemini", t("Five days in Lisbon", "里斯本五天怎么排"), t("Save Sintra for a sunny day.", "晴天留给辛特拉。"), "task-days"],
  ["claude:c07", "Claude", t("Review my auth patch", "看看我的登录补丁"), t("Retest with a new account.", "没问题，换个新账号再测。"), "task-fix"],
  ["gemini:c08", "Gemini", t("Why is −3° shown as 3°?", "零下 3 度显示成 3 度"), t("The minus sign is cut off.", "负号被裁掉了。"), "task-fix"],
  ["chatgpt:c09", "ChatGPT", t("Chart for hourly rain", "每小时降雨怎么画"), t("Bars. A line hides the gaps.", "用柱状图，折线会盖住空档。"), "task-chart"],
  ["claude:c10", "Claude", t("Cut my demo script", "把演示稿剪短"), t("Down to 40 seconds.", "剪到 40 秒了。"), "task-post"],
  ["chatgpt:c11", "ChatGPT", t("How long do logins last?", "登录状态留多久合适"), t("30 days is fine here.", "天气工具留 30 天就行。"), "task-fix"],
  ["claude:c12", "Claude", t("Parse the sensor data", "传感器数据怎么解析"), t("Skip lines that fail the check.", "校验不过的行直接跳过。"), "task-sensor"],
  ["chatgpt:c13", "ChatGPT", t("A day with 23 hours?", "三月有天只有 23 小时"), t("The clocks went forward.", "那天改了夏令时。"), "task-fix"],
  ["gemini:c14", "Gemini", t("Readable on a phone?", "截图：手机上看得清吗"), t("Make the numbers bigger.", "数字要再大一点。"), "task-fix"],
  ["claude:c15", "Claude", t("What if there is no data?", "没有数据时显示什么"), t("Show when it was last seen.", "写上传感器最后在线的时间。"), "task-chart"],
  ["chatgpt:c16", "ChatGPT", t("Where should I post it?", "发到哪里合适"), t("A home automation forum.", "先发智能家居论坛。"), "task-post"],
  ["claude:c17", "Claude", t("Write a test for sign-up", "给注册写测试"), t("Start with these three cases.", "先写这三种情况。"), "task-fix"],
  ["chatgpt:c18", "ChatGPT", t("Colours for heat and cold", "冷和热用什么颜色"), t("Keep red away from green.", "红和绿别挨着放。"), "task-chart"],
  ["claude:c19", "Claude", t("Packing for Lisbon", "去里斯本带什么"), t("Layers and a rain jacket.", "多穿几层，带件雨衣。"), "task-days"],
  ["gemini:c20", "Gemini", t("Which wind chart is clearer?", "两张风向图哪张好懂"), t("The one with arrows.", "带箭头的那张。"), "task-chart"],
  ["claude:c21", "Claude", t("What if the wifi drops?", "断网了显示什么"), t("Show the last reading first.", "先显示上一次的数据。"), "task-fix"],
  ["chatgpt:c22", "ChatGPT", t("Will the battery last?", "电池能撑多久"), t("About four months.", "大概四个月。"), "task-sensor"],
  ["claude:c23", "Claude", t("Check the README", "检查一遍 README"), t("The install step is missing.", "少了安装那一步。"), "task-post"],
  ["chatgpt:c24", "ChatGPT", t("First load takes 4 seconds", "首页要等 4 秒"), t("Shrink the photos first.", "先把照片压小。"), "task-fix"],
];
// id, type, title, parent, chats it came from
export const CARDS = [
  ["proj", "Project", t("Launch the weather app", "上线天气小工具"), null, []],
  ["task-fix", "Task", t("Fix before launch", "上线前要修的"), "proj", []],
  ["next-retest", "NextAction", t("Retest sign-in with a new account", "换个新账号再测一遍登录"), "task-fix", ["claude:c07", "chatgpt:c01"]],
  ["next-tests", "NextAction", t("Add the three sign-up tests", "补上注册的三个测试"), "task-fix", ["claude:c17"]],
  ["next-minus", "NextAction", t("Bring back the minus sign", "把零下的负号补回来"), "task-fix", ["gemini:c08"]],
  ["ask-days", "Question", t("Keep people signed in for 30 days?", "登录状态留 30 天可以吗？"), "task-fix", ["chatgpt:c11"]],
  ["next-key", "NextAction", t("Move the API key off the page", "把接口密钥从网页里挪走"), "task-fix", ["claude:c07"]],
  ["next-photos", "NextAction", t("Shrink the photos on the home page", "把首页的照片压小"), "task-fix", ["chatgpt:c24"]],
  ["next-numbers", "NextAction", t("Bigger numbers on phones", "手机上把数字放大"), "task-fix", ["gemini:c14"]],
  ["next-hour", "NextAction", t("Handle the day with 23 hours", "处理只有 23 小时的那一天"), "task-fix", ["chatgpt:c13"]],
  ["next-offline", "NextAction", t("Show the last reading when offline", "断网时先显示上次的数据"), "task-fix", ["claude:c21"]],
  ["ask-delete", "Question", t("Keep data after an account is deleted?", "删掉账号后数据还留吗？"), "task-fix", ["chatgpt:c11"]],
  ["next-units", "NextAction", t("Choose °C or °F by region", "按地区切换 °C 和 °F"), "task-fix", ["gemini:c08"]],
  ["next-backup", "NextAction", t("Back up before the first real users", "第一批用户进来前先备份"), "task-fix", ["claude:c07"]],
  ["next-error", "NextAction", t("Write a clearer error for wrong passwords", "密码输错时提示写清楚"), "task-fix", ["claude:c17"]],
  ["task-chart", "Task", t("Build the dashboard", "做出数据看板"), "proj", []],
  ["next-layout", "NextAction", t("Move today to the top", "把今天挪到最上面"), "task-chart", ["claude:c02"]],
  ["next-bars", "NextAction", t("Draw hourly rain as bars", "把每小时降雨画成柱状图"), "task-chart", ["chatgpt:c09"]],
  ["ask-empty", "Question", t("What shows when the sensor is offline?", "传感器掉线时显示什么？"), "task-chart", ["claude:c15"]],
  ["next-wind", "NextAction", t("Use arrows for the wind", "风向用箭头表示"), "task-chart", ["gemini:c20"]],
  ["task-sensor", "Task", t("Connect the garden sensors", "把院子里的传感器接进来"), "proj", []],
  ["next-wire", "NextAction", t("Move the wire to pin 4", "把线换到 4 号脚"), "task-sensor", ["gemini:c03"]],
  ["next-parse", "NextAction", t("Skip broken readings", "跳过读坏的数据"), "task-sensor", ["claude:c12"]],
  ["ask-power", "Question", t("Battery or solar panel?", "用电池还是太阳能板？"), "task-sensor", ["chatgpt:c22"]],
  ["task-post", "Task", t("Write the launch post", "写发布帖"), "proj", []],
  ["next-script", "NextAction", t("Record the 40 second demo", "录 40 秒的演示"), "task-post", ["claude:c10"]],
  ["ask-where", "Question", t("Which community first?", "先发哪个社区？"), "task-post", ["chatgpt:c16"]],
  ["next-readme", "NextAction", t("Add the install step to the README", "给 README 补上安装步骤"), "task-post", ["claude:c23"]],
  ["trip", "Project", t("A week in Lisbon", "去里斯本玩一周"), null, []],
  ["task-book", "Task", t("Book the flight and a room", "订好机票和住处"), "trip", []],
  ["next-flight", "NextAction", t("Book the Tuesday flight", "订周二那班飞机"), "task-book", ["chatgpt:c05"]],
  ["ask-area", "Question", t("Stay in Alfama or Baixa?", "住阿尔法玛还是拜萨？"), "task-book", ["chatgpt:c05"]],
  ["task-days", "Task", t("Plan the days", "排好每天去哪"), "trip", []],
  ["next-sintra", "NextAction", t("Go to Sintra on the sunny day", "晴天那天去辛特拉"), "task-days", ["gemini:c06"]],
  ["next-tram", "NextAction", t("Buy the tram tickets online", "电车票先在网上买好"), "task-days", ["gemini:c06"]],
  ["next-pack", "NextAction", t("Pack a rain jacket", "行李里放一件雨衣"), "task-days", ["claude:c19"]],
];
// The second clip starts with this card in the wrong place.
export const STRAY = ["task-colour", "Task", t("Pick chart colours", "给图表选颜色"), "proj", ["chatgpt:c18"]];
export const STRAY_RENAMED = t("Pick colour-blind safe colours", "选色盲也分得清的颜色");
export const TIERS = {
  "task-fix": ["high", "high", t("Nobody can try the app until sign-in works.", "登录修好之前，没人能试用。")],
  "task-book": ["medium", "high", t("The fare goes up on Friday.", "机票周五涨价。")],
  "task-sensor": ["medium", "medium", t("The dashboard needs real readings.", "看板要有真数据才好调。")],
  "task-chart": ["medium", "low", t("Useful once people can sign in.", "能登录之后才用得上。")],
  "task-post": ["low", "low", t("Needs a working demo first.", "要先有能跑的演示。")],
  "task-days": ["low", "low", t("There are three weeks left.", "还有三周才出发。")],
  "task-colour": ["low", "low", ""],
};

export function emptyGraph() {
  return { version: 3, nodes: {}, edges: {}, conversationIds: [], bindings: {}, tabToConversation: {}, replyChecks: {}, agentSessions: {}, view: {}, now: {}, semantic: { metrics: {} },
    reorganization: { countedAssistantMessageIds: {}, replyCount: 0, retryThreshold: 15, pendingThreshold: 15, lastScheduledThreshold: 0, currentBatch: null }, consoleReviewReceipts: {},
    priority: { items: {}, pendingTaskIds: [], orderedTaskIds: Object.keys(TIERS).filter(id => id !== STRAY[0]), excludedTaskIds: [], lastRunAt: T0, reviewCount: 1, changes: [] } };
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
// A chat reaches the tree: its task and the cards made from it now point back to it.
export function linkChat(graph, id) {
  graph.bindings[id] = { taskId: CHATS.find(c => c[0] === id)[4] };
  for (const [cardId, , , , refs] of [...CARDS, STRAY]) if (refs.includes(id) && graph.nodes[cardId])
    graph.nodes[cardId].auto.messageRefs = [...graph.nodes[cardId].auto.messageRefs, { conversationId: id, messageId: `${id}-m` }];
}
export function addTier(graph, id) {
  const [importanceTier, urgencyTier, reason] = TIERS[id];
  graph.priority.items[id] = { taskId: id, importanceTier, urgencyTier, decision: "keep", reason, estimatedAt: "2026-12-22" };
}
export function openingGraph() { const g = emptyGraph(); openChats(g); return g; }
export function fullGraph() { return build(CARDS, CHATS); }
// Second clip: one project, with one card in the wrong place.
export function dragGraph() {
  const away = new Set(["task-post", "trip", "task-book", "task-days"]);
  const g = build([...CARDS.filter(c => !away.has(c[0]) && !away.has(c[3])), STRAY], CHATS.filter(c => !away.has(c[4])));
  g.bindings["chatgpt:c18"].taskId = "task-colour";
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

// The pages behind the More button. Times are counted back from now, so the lists read "today" and "yesterday".
const HOUR = 3_600_000, DAY = 24 * HOUR;
// hours ago, type, title, card it sat under, chat it came from
const FINISHED = [
  [2, "Task", t("Draw the app icon", "画好应用图标"), "proj", "gemini", t("App icon ideas", "图标画什么好")],
  [5, "Task", t("Buy the domain", "买好域名"), "proj", "chatgpt", t("Is this name taken?", "这个域名还在吗")],
  [26, "Task", t("Write the privacy page", "写好隐私说明"), "proj", "claude", t("Privacy page in plain words", "隐私说明怎么写得好懂")],
  [28, "Task", t("Find someone to water the plants", "找人帮忙浇花"), "trip", "chatgpt", t("Plants and a week away", "出门一周花怎么办")],
  [31, "Task", t("Test the rain gauge indoors", "在屋里试一遍雨量计"), "proj", "gemini", t("Photo of the rain gauge", "雨量计的照片")],
  [52, "Task", t("Compare three weather APIs", "比较三家天气接口"), "proj", "claude", t("Weather APIs with a free tier", "哪家天气接口免费额度够用")],
  [55, "Task", t("Choose the travel dates", "定下出发日期"), "trip", "gemini", t("Lisbon in January", "一月去里斯本冷吗")],
  [77, "Task", t("Set up the database", "建好数据库"), "proj", "chatgpt", t("SQLite or Postgres?", "用 SQLite 还是 Postgres")],
  [80, "Task", t("Sketch the first screen", "画出第一屏草图"), "proj", "claude", t("What goes on the first screen", "第一屏放什么")],
  [101, "Task", t("Ask three neighbours what they need", "问三个邻居想看什么"), "proj", "claude", t("Questions for neighbours", "问邻居哪几个问题")],
];
const idOf = i => `finished-${i + 1}`;
export function finishedCards(now = Date.now()) {
  return FINISHED.map(([ago, type, title, parentId, site, chat], i) => ({ id: idOf(i), version: 1, type, title, summary: "", acceptedAt: now - ago * HOUR, completedBy: "", parentId,
    parentTitle: CARDS.find(c => c[0] === parentId)[2], conversationId: `${site === "chatgpt" ? "" : `${site}:`}done${i + 1}`, conversationTitle: chat, createdBy: "semantic" }));
}
export function reopenedCard(done) {
  return { id: done.id, type: done.type, source: { createdBy: "semantic", createdAt: T0, conversationId: null },
    auto: { title: done.title, summary: "", parentId: done.parentId, status: "normal", order: 90, messageRefs: [], updatedAt: T0 }, user: { lockedFields: {}, messageRefs: [] } };
}
const day = (back, now) => { const d = new Date(now - back * DAY); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function usageRows(now = Date.now()) {
  const calls = [[21, 2, 6, 9], [34, 3, 9, 12], [27, 2, 4, 10], [41, 4, 11, 15], [18, 1, 3, 6], [30, 2, 8, 11], [24, 2, 5, 8]];
  return calls.flatMap(([quick, whole, steps, other], back) => [
    { day: day(back, now), purpose: "quick", model: "model-a", count: quick, failure: back === 3 ? 2 : 0, input: quick * 5200, output: quick * 610 },
    { day: day(back, now), purpose: "reorganization", model: "model-b", count: whole, failure: 0, input: whole * 48000, output: whole * 5200 },
    { day: day(back, now), purpose: "steps", model: "model-a", count: steps, failure: 0, input: steps * 2100, output: steps * 380 },
    { day: day(back, now), purpose: "other", model: "model-c", count: other, failure: 0, input: other * 1500, output: other * 210, cost: other * .0012, priced: true },
  ]);
}
export function modelRoles(now = Date.now()) {
  const option = (route, model, effort) => ({ route, model, effort }), at = minutes => new Date(now - minutes * 60_000).toISOString();
  const small = [option("my-gateway", "model-a", "medium"), option("local", "model-c", "low")], large = [option("my-gateway", "model-b", "high"), option("my-gateway", "model-a", "high")];
  return { quick: { ...small[0], options: small, lastOk: at(4) }, reorganization: { ...large[0], options: large, lastOk: at(190) }, steps: { ...small[0], options: small, lastOk: at(26) } };
}
export function wronglyClosed(now = Date.now()) {
  return [["lost-1", t("Reply to the forum moderator", "回复论坛管理员"), "waiting", 9], ["lost-2", t("Check the travel insurance", "核对旅行保险"), "active", 33]]
    .map(([nodeId, title, category, ago]) => ({ nodeId, title, category, acceptedAt: now - ago * HOUR }));
}
