// The extension's labels are Chinese. This turns them into English while the page runs.
const EN = {
  "排序变化": "Ranking changes", "更多": "More", "筛选": "Filter", "图例": "Legend",
  "GPT 网页": "ChatGPT", "Claude 网页": "Claude", "Gemini 网页": "Gemini", "高": "High", "极高": "Top", "中": "Medium", "低": "Low", "紧急": "Urgent",
  "下一步": "Next step", "结论": "Conclusion", "问题": "Question", "任务": "Task", "项目": "Project", "决定": "Decision", "假设": "Hypothesis",
  "验收": "Done", "撤回": "Undo", "等待": "Wait", "拆解": "Split", "等待中": "Waiting", "已验收": "Done", "详情": "Details",
  "显示已验收/已完成": "Show finished", "隐藏已验收/已完成": "Hide finished",
  "优先级（卡片左上角标签）": "Priority (tag on the card)", "开着的来源": "Open sources", "状态": "Status", "正在推进": "In progress", "连线": "Lines",
  "上下级（空心圈=上级，实心点=下级）": "Parent (ring) and child (dot)", "前置：先做 → 后做": "Do first → do next",
  "鼠标停在卡片上：只亮它的线，相关卡片标出上级 / 下级 / 先做 / 后做": "Hover a card to see only its own lines.",
  "USER 修改已保存，AI 不会覆盖": "Saved. The AI won't overwrite your change",
  "左侧：插入同级之前 · 右侧：之后 · 中间：成为子节点 · Esc 取消": "Left: before · Right: after · Middle: inside · Esc to cancel",
  "不能移动到自己的子树中": "A card can't go inside itself", "新子节点位置": "Drops here",
  "松手：成为子节点（改变父级）": "Release: put it inside", "松手：插入目标同级之前（左侧）": "Release: place before", "松手：插入目标同级之后（右侧）": "Release: place after",
  "搜索任务  /": "Search tasks  /", "搜索任务": "Search tasks", "验收操作已撤销": "Undone", "已标记等待反馈": "Moved to Waiting", "已取消等待": "No longer waiting", "已固定顺序": "Order fixed by you",
  "等别人回复，或还没到时间": "Waiting for someone, or not due yet", "暂时没有等待中的任务": "Nothing is waiting", "＋独立任务": "+ Task", "只看下一步": "Next steps only",
  "编辑任务": "Edit card", "新任务": "New task", "节点标题": "Title", "提醒日期": "Remind me on", "本地时间": "Time", "节点摘要": "Notes", "完整结论 / 摘要": "What was decided", "节点类型": "Type", "节点状态": "Status",
  "未完成": "Open", "完成": "Done", "冻结": "Waiting", "此字段不可更改": "Fixed for this card", "手动优先级": "My priority", "无": "None", "锁定整个节点": "Lock the whole card", "保存中": "Saving", "正在保存…": "Saving…",
  "删除已撤回": "Card restored", "没有可撤回的验收或删除": "Nothing to undo", "清除筛选": "Clear filters", "节点位置已保存": "Position saved", "撤销验收": "Undo", "已验收，可撤销": "Marked done", "已恢复": "Restored", "已复制": "Copied", "取消": "Cancel", "保存": "Save", "删除": "Delete", "编辑": "Edit",
  // The More menu and its pages
  "更多操作": "More", "显示哪些任务": "Show", "在做的": "In progress", "全部": "All", "开着的对话，加上等待中的和手动建的": "Open chats, plus waiting and hand-made cards", "连对话已经关掉、还没做完的也列出来": "Also unfinished cards whose chat is closed",
  "用量与模型": "Usage and models", "完成历史": "Finished", "找回误验收的任务": "Closed by mistake", "找回误验收": "Closed by mistake", "整理规则": "Sorting rules", "同步与备份": "Sync and backup", "外观": "Theme", "随系统": "System", "浅色": "Light", "深色": "Dark",
  "用量": "Usage", "模型": "Models", "数据": "Data", "关闭": "Close", "更多里的各页": "Pages",
  "每天调用了多少次、花在哪一类活上": "Calls per day, by kind of work", "三类活各用哪个模型，改了下一次调用起生效": "One model for each kind of work. Changes apply to the next call", "告诉 AI 什么更重要，排序时它会读": "Tell the AI what matters more. It reads this when it ranks",
  "找到做完的任务，一键放回树上": "Find a finished task and put it back", "旧版本关掉 Agent 时顺手验收掉的任务，在这里找回": "Tasks an older version closed together with their agent", "换一台电脑也能看到同一棵树": "See the same tree on another computer",
  "次": "calls", "，全部成功": ", all of them fine", "，失败": ", failed:", "次，按量付费的部分花了": "calls. Paid by use:", "，按量付费的部分花了": ". Paid by use:", "。": ".", "今天": "Today", "昨天": "Yesterday",
  "快速整理": "Quick update", "重整理": "Full pass", "细拆": "Split", "其他": "Other", "用在哪": "Used for", "调用": "Calls", "失败": "Failed", "输入": "In", "输出": "Out", "费用": "Cost", "订阅": "Plan",
  "最近几天每天的调用次数，点一天看明细": "Calls per day. Click a day for details",
  "输入、输出的单位是 token。费用只算按量付费的模型，走订阅的写「订阅」。失败过半的那一行标红。": "In and Out are tokens. Cost covers models paid by use; models on a subscription say Plan. A row turns red when more than half its calls fail.",
  "新消息进来时更新任务，顺便重排优先级": "Updates the tree when a reply arrives, and re-ranks", "定期把整棵树理一遍，写一份全局简报": "Goes over the whole tree from time to time and writes a summary", "把一步拆成能马上动手的小步，也写状态总结": "Breaks a step into smaller ones, and writes status notes", "用哪个模型": "Model",
  "现在就整理一次": "Run it now", "还没整理过": "Not run yet", "还没重整过": "Not run yet", "还没手动跑过": "Not run by hand yet", "整理一次": "Run", "重整一次": "Run", "失败的正文": "Replies that failed", "之前没读成功的回复，再读一遍": "Read them again", "重试": "Retry",
  "什么更重要，用自己的话写": "What matters more, in your own words", "已评审 1 次": "Ranked once", "未评审": "Not ranked yet", "保存，重新排序": "Save and re-rank", "从备份恢复": "Restore a backup", "导出备份": "Export a backup",
  "每次改动，旧版都会按时间留档。AI 只能追加建议，不会整段覆盖。备份在": "Every change keeps the old version. The AI can add suggestions but never overwrites your text. Backups are in", "notes\\session-priority（连接后台后同步）": "notes\\session-priority (once the server is connected)",
  "AI 是怎么整理的": "How the AI sorts", "看哪些": "Looks at", "所有开着的对话": "Every open chat", "新消息来了": "On a new reply", "快速整理：更新这一支任务，顺便重排优先级": "Quick update: refreshes that branch and re-ranks", "每 15 个回复": "Every 15 replies", "重整理：把整棵树重新理一遍，写一份全局简报": "Full pass: goes over the whole tree and writes a summary",
  "点「拆解」时": "When you press Split", "细拆：把这一步拆成能马上动手的小步": "Breaks that step into smaller ones", "改规则": "Changing the rules", "AI 先列出改动，你点「采用」才生效": "The AI lists its edits. Nothing changes until you accept",
  "搜任务、结论或对话名称": "Search tasks, answers or chat titles", "搜索做完的任务": "Search finished tasks", "放回树上": "Put back", "正在放回…": "Putting it back…", "撤销验收，放回任务树并定位过去": "Undo Done, put the card back and go to it", "再往前看": "Older", "没找到": "Nothing found", "换个词试试。任务标题、摘要和对话名称都能搜。": "Try another word. Titles, notes and chat names are all searched.", "正在读取…": "Loading…", "读取中…": "Loading…", "找回已验收节点": "Finished tasks",
  "没有被误验收的任务": "Nothing was closed by mistake", "旧版本关掉一个 Agent 时，会顺手把它的任务也验收掉。真碰上了，这些任务会列在这里，勾一下就能放回树上。": "An older version marked a task done when its agent was closed. Such tasks show up here, and one click puts them back.", "先勾选要找回的任务": "Tick a task first",
  "私有云同步": "Your own server", "走 Tailscale 内网，只同步任务结构和收件箱，不传聊天正文、附件和 Cookie。": "Runs over Tailscale. Only the tree and the inbox are synced, never chat text, attachments or cookies.", "地址": "Address", "令牌": "Token", "授权并连接": "Allow and connect", "立即同步": "Sync now", "停用": "Turn off", "未启用": "Off",
  "收件箱备份": "Inbox backup", "另存一份 Markdown": "Keep a Markdown copy", "收件箱已自动保存在扩展里": "The inbox is already saved in the extension", "这个浏览器不支持": "Not supported in this browser", "选文件夹": "Choose a folder",
  "尚未得出结论": "No answer yet", "颜色图例": "Legend", "卡片颜色和标记代表什么": "What the colours and marks mean", "快速整理用的模型": "Model for quick updates", "重整理用的模型": "Model for the full pass", "细拆用的模型": "Model for splitting", "找回关 Agent 时被误验收的任务": "Closed by mistake",
  "当前状态": "Now", "没人在做": "Nobody on it", "来源": "Source", "没有 Agent 在跑，也没设当前或等待": "No agent is running, and it is not current or waiting", "搜索任务，默认只搜当前视图": "Search tasks", "按属性筛选任务": "Filter tasks",
  "新增子节点": "Add a card below", "新增同级节点": "Add a card beside", "收起": "Fold", "展开": "Open", "这个任务做完了": "This is finished", "在等别人回复或等时间：移到最上面的「等待中」，先做下一个任务": "Waiting for someone, or for a date: moves to Waiting", "拆成能马上动手的小步": "Break it into smaller steps",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const USED_FOR = { "新消息进来时更新任务": "updates the tree when a reply arrives", "定期把整棵树理一遍": "goes over the whole tree", "把一步拆成小步": "breaks a step into smaller ones", "排序、总结、简报": "ranking, summaries" };
const EFFORT = { "低": "low", "中": "medium", "高": "high", "超高": "very high" }, SITE = { "GPT 网页": "ChatGPT", "Claude 网页": "Claude", "Gemini 网页": "Gemini" };
const RULES = [
  [/^(\d+)月(\d+)日$/, (_, month, day) => `${MONTHS[month - 1]} ${day}`], [/^([\d.]+)万$/, (_, n) => `${Math.round(n * 10)}K`], [/^(.+)调用了$/, (_, day) => `${translate(day)}: `],
  [/^(.+?) · (model-.+)$/, (all, what, model) => USED_FOR[what] ? `${USED_FOR[what]} · ${model}` : all], [/^(model-\S+) · 推理(\S+) · (.+)$/, (_, model, effort, route) => `${model} · ${EFFORT[effort]} effort · ${route}`],
  [/^(.+)：快速整理 (\d+)，重整理 (\d+)，细拆 (\d+)，其他 (\d+)$/, (_, day, a, b, c, d) => `${translate(day)}: quick ${a}, full ${b}, split ${c}, other ${d}`],
  [/^最近一次成功：(.+)$/, "Last ran $1"], [/^(原来在等待|原来进行中|原来已完成) · 验收于 (.+)$/, (_, was, at) => `${{ "原来在等待": "Was waiting", "原来进行中": "Was in progress" }[was] || "Was finished"} · closed ${at}`],
  [/^展开下面 (\d+) 张卡$/, "Open the $1 cards below"], [/^选了 (\d+) 个，共 (\d+) 个$/, "$1 of $2 selected"], [/^共 (\d+) 个，还没选$/, "$1 tasks, none selected"], [/^已找回 (\d+) 个任务.*$/, "$1 tasks are back"], [/^「(.+)」回到树上了$/, "$1 is back on the tree"], [/^在「(.+)」下面$/, "under $1"], [/^其他任务 · (\d+)$/, "Other tasks · $1"],
  [/^(\d+) 个 ?(\S+ 网页)对话(?:（这张卡 (\d+) 个，下面 (\d+) 个）)?.*$/, (_, n, site, own, below) => `${n} ${SITE[site]} chats${own ? ` (${own} here, ${below} below)` : ""}. Click to choose one`],
  [/^([^]*)点一下跳到这个对话.*$/, "$1Click to open this chat"], [/^(\S+ 网页)：(.+)$/, (_, site, name) => `${SITE[site] || site}: ${name}`],
  [/^✓ 已解决 (\d+) 条，点开看$/, "✓ $1 done, click to see"], [/^(.*) · 正在保存…$/, "Saving…"], [/^← 另外 (\d+) 张同级$/, "← $1 more at this level"], [/^(\d+) 个任务 · (\d+) 条没做完$/, "$1 tasks · $2 open"], [/^(\d+) 个任务$/, "$1 tasks"], [/^已验收[「“](.+)[」”]$/, "Done: $1"], [/^搜索任务(\s*\/?)$/, "Search tasks$1"]];
const HAN = /[\u4e00-\u9fff]/;
export const missing = new Set();
function translate(text) {
  if (text === "。") return ".";
  if (!text || !HAN.test(text)) return text;
  const key = text.trim();
  if (key in EN) return text.replace(key, () => EN[key]);
  for (const [pattern, to] of RULES) if (pattern.test(key)) { const next = key.replace(pattern, to); if (next !== key) return next; }
  missing.add(key);
  return text;
}
const ATTRIBUTES = ["title", "placeholder", "aria-label"];
function visit(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    if (/^(SCRIPT|STYLE)$/.test(node.parentNode?.nodeName)) return;
    const next = translate(node.data);
    if (next !== node.data) node.data = next;
  } else if (node.nodeType === Node.ELEMENT_NODE) {
    for (const name of ATTRIBUTES) if (node.hasAttribute(name)) attribute(node, name);
    for (const child of node.childNodes) visit(child);
  }
}
function attribute(node, name) {
  const before = node.getAttribute(name), next = translate(before);
  if (next !== before) node.setAttribute(name, next);
}
export function english(root = document.body) {
  visit(root);
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "characterData") visit(record.target);
      else if (record.type === "attributes") attribute(record.target, record.attributeName);
      else for (const node of record.addedNodes) visit(node);
    }
  }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
}
