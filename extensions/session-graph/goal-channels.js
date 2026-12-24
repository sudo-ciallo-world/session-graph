// 长期目标通道：定义只存在 FocusFlow 那份 JSON 里，这里只取来拼进整理提示词。
// 只在优先级评审 / 15 轮整理开始前取一次（最多每 10 分钟真正请求一次），不轮询。
// 12-24 用户定：学生工和全职是同一个项目「求职」。旧卡上的 werkstudent 读出来一律当 job。
export const GOAL_CHANNEL_IDS = ["job", "thesis", "side", "growth", "none"];
export const GOAL_CHANNEL_LABELS = {
  job: "求职", thesis: "毕设", side: "个人项目", growth: "长期复利", none: "无分类",
};
const REFRESH_MS = 10 * 60 * 1000;
const FALLBACK_PROMPT = `长期目标通道（每个 Task 的 goal_channel 必须从中选一个）：
排序规则：先看硬截止（10 天内的硬截止进最前），再按通道顺序 求职 > 毕设 > 个人项目 > 长期复利 > 无分类，同通道内再按 preference_text 的分层和评分。通道之间可以并行推进。
- job（求职）：学生工（Werkstudent / 学生兼职）和毕业后全职的岗位筛选、投递、跟进、通用简历、作品集、求职雷达、面试准备
- thesis（毕设）：Masterarbeit 选题、注册、写作，以及依赖毕设的学业行政
- side（个人项目）：有外部用户或产出的个人项目
- growth（长期复利）：语言学习、作品集、长期知识资产
- none（无分类，排在以上各类之后）：以上都放不进去的事
拿不准时选最接近的通道；确实都不相关才选 none。只有有外部用户的才算个人项目。`;
let cache = { prompt: FALLBACK_PROMPT, fetchedAt: 0, source: "fallback" };

export function normalizeGoalChannel(value) {
  const raw = String(value || "").trim(), id = raw === "werkstudent" ? "job" : raw;
  return GOAL_CHANNEL_IDS.includes(id) ? id : "";
}

export function goalChannelLabel(value) {
  return GOAL_CHANNEL_LABELS[normalizeGoalChannel(value)] || "";
}

// 手动设的通道优先；否则用评审给的。"" 表示还没分过。
export function effectiveGoalChannel(graph, node) {
  return normalizeGoalChannel(node?.user?.goalChannel) ||
    normalizeGoalChannel(graph?.priority?.items?.[node?.id]?.goalChannel);
}

export async function refreshGoalChannels({ force = false } = {}) {
  if (!force && Date.now() - cache.fetchedAt < REFRESH_MS) return cache;
  try {
    const cfg = (await chrome.storage.local.get("ctg:focusflow:v1"))["ctg:focusflow:v1"];
    if (!cfg?.token) return cache;
    const response = await fetch("http://127.0.0.1:8767/api/session-graph/goal-channels", {
      headers: { "X-Session-Graph-Token": cfg.token }, signal: AbortSignal.timeout(4000),
    });
    if (response.ok) {
      const body = await response.json();
      if (typeof body?.prompt === "string" && body.prompt.trim())
        cache = { prompt: body.prompt.trim(), fetchedAt: Date.now(), source: "focusflow" };
    } else {
      cache = { ...cache, fetchedAt: Date.now() };
    }
  } catch {
    // FocusFlow 没开时沿用上一次（或内置）定义；下次整理再试。
    cache = { ...cache, fetchedAt: Date.now() };
  }
  return cache;
}

// 拼在偏好文本后面发给模型；不改用户保存的偏好文本，也不进整理版本号。
export function withGoalChannels(preferenceText) {
  return `${String(preferenceText || "").trimEnd()}\n\n${cache.prompt}`;
}
