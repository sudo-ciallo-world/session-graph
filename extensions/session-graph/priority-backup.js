import { PRIORITY_SETTINGS_KEY } from "./priority-core.js";
const KEY = "ctg:priority-versions:v2";
let writes = Promise.resolve();
export const REPLACED_TEXT = "补充规则提案：无已知硬截止的必要学业、行政及健康行为行动，若具有明确外部提交、实际执行或可验证结果，按 P2 评估，但不标记为 AI 闭环；只有明确重大损失或硬截止的证据才进入 P0。截止日期未知时先核实，不自动判定高紧急。";

export function mergePreferenceAddition(current, diff) {
  if (current !== diff.before) throw new Error("偏好已变更，这份旧建议不能覆盖当前文本；请重新评审");
  const addition = String(diff.after || "").trim();
  if (!addition || current.includes(addition)) return current;
  // AI suggestions are additions, never a destructive replacement.
  return current + "\n\n补充建议：\n" + addition;
}

export function backupPreference(text, reason) {
  const operation = writes.catch(() => {}).then(async () => {
    text = text.trimEnd();
    const versions = (await chrome.storage.local.get(KEY))[KEY] || {};
    if (versions.current?.text !== text) {
      versions.before = versions.current || null;
      versions.current = { text, reason, createdAt: Date.now() };
      versions.file = null;
      await chrome.storage.local.set({ [KEY]: versions });
    }
    // Local storage is the offline cache. The backend owns the single current
    // file and timestamped revisions in the user's archive; never download.
    const cfg = (await chrome.storage.local.get("ctg:focusflow:v1"))["ctg:focusflow:v1"];
    if (cfg?.token) {
      try {
        const response = await fetch("http://127.0.0.1:8767/api/session-graph/preferences", {
          method: "POST", headers: { "Content-Type": "application/json", "X-Session-Graph-Token": cfg.token },
          body: JSON.stringify({ text, before_text: versions.before?.text || "" }),
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok) {
          versions.file = await response.json();
          await chrome.storage.local.set({ [KEY]: versions });
        }
      } catch { /* Keep the two local versions; retry on the next save. */ }
    }
    return { ...versions.current, ...versions.file };
  });
  writes = operation;
  return operation;
}

export async function priorityBackupInfo(text, { readOnly = false } = {}) {
  let versions = (await chrome.storage.local.get(KEY))[KEY] || {};
  if (!readOnly && !versions.file?.path?.includes("session优先级")) {
    await backupPreference(text, "同步到指定归档目录");
    versions = (await chrome.storage.local.get(KEY))[KEY] || {};
  }
  return versions.current?.text === text.trimEnd() ? versions.file || null : null;
}

export async function recoverReplacedPreference() {
  const data = await chrome.storage.local.get([PRIORITY_SETTINGS_KEY, "ctg:focusflow:before-smallsteps"]);
  if (data[PRIORITY_SETTINGS_KEY]?.preferenceText !== REPLACED_TEXT) return false;
  const original = data["ctg:focusflow:before-smallsteps"]?.graph?.priority?.pendingPreferenceDiff?.before;
  if (!original || original.length < REPLACED_TEXT.length) return false;
  await backupPreference(REPLACED_TEXT, "恢复前保留被替换文本");
  await backupPreference(original, "从改动前快照恢复");
  // Do not overwrite a newer manual edit while persistence was pending.
  const latest = await chrome.storage.local.get(PRIORITY_SETTINGS_KEY);
  if (latest[PRIORITY_SETTINGS_KEY]?.preferenceText !== REPLACED_TEXT) return false;
  await chrome.storage.local.set({ [PRIORITY_SETTINGS_KEY]: { preferenceText: original } });
  return true;
}
