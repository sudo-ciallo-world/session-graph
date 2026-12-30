// The extension's labels are Chinese. This turns them into English while the page runs.
const EN = {
  "任务树": "Tree", "节点组": "Groups", "排序变化": "Ranking changes", "更多": "More", "筛选": "Filter", "图例": "Legend",
  "GPT 网页": "ChatGPT", "Claude 网页": "Claude", "高": "High", "极高": "Top", "中": "Medium", "低": "Low", "紧急": "Urgent",
  "下一步": "Next step", "结论": "Conclusion", "问题": "Question", "任务": "Task", "项目": "Project", "决定": "Decision", "假设": "Hypothesis",
  "验收": "Done", "撤回": "Undo", "等待": "Wait", "拆解": "Split", "等待中": "Waiting", "已验收": "Done", "详情": "Details",
  "显示已验收/已完成": "Show finished", "隐藏已验收/已完成": "Hide finished", "模型与统计": "Models and usage",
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
};
const RULES = [[/^✓ 已解决 (\d+) 条，点开看$/, "✓ $1 done, click to see"], [/^(.*) · 正在保存…$/, "Saving…"], [/^← 另外 (\d+) 张同级$/, "← $1 more at this level"], [/^(\d+) 个任务 · (\d+) 条没做完$/, "$1 tasks · $2 open"], [/^(\d+) 个任务$/, "$1 tasks"], [/^已验收[「“](.+)[」”]$/, "Done: $1"], [/^搜索任务(\s*\/?)$/, "Search tasks$1"]];
const HAN = /[\u4e00-\u9fff]/;
export const missing = new Set();
function translate(text) {
  if (!text || !HAN.test(text)) return text;
  const key = text.trim();
  if (key in EN) return text.replace(key, () => EN[key]);
  for (const [pattern, to] of RULES) if (pattern.test(key)) return key.replace(pattern, to);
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
