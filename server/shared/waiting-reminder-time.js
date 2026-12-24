export const DEFAULT_WAITING_DAYS = 30;

export function normalizeReminder(value) {
  if (value === null || value === undefined || value === "") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(String(value));
  if (!match) throw new Error("请填写有效的提醒日期和时间");
  const [, y, m, d, h = "09", min = "00"] = match;
  const date = new Date(Number(y), Number(m) - 1, Number(d), Number(h), Number(min));
  if (Number(y) < 1000 || date.getFullYear() !== Number(y) || date.getMonth() !== Number(m) - 1 ||
      date.getDate() !== Number(d) || date.getHours() !== Number(h) || date.getMinutes() !== Number(min)) {
    throw new Error("提醒日期或本地时间无效");
  }
  return `${y}-${m}-${d}T${h}:${min}`;
}

export function reminderTime(value) {
  try {
    const normalized = normalizeReminder(value);
    return normalized ? new Date(normalized).getTime() : null;
  } catch { return null; }
}

export function reminderLabel(value) {
  try { return normalizeReminder(value)?.replace("T", " ") || ""; }
  catch { return ""; }
}

function timestamp(value) {
  const result = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))
    ? Number(value) : Date.parse(value);
  return Number.isFinite(result) && result > 0 ? result : null;
}

export function waitingSortTime(node, now = Date.now()) {
  return reminderTime(node.user?.waitingReminder) ??
    ((timestamp(node.user?.waitingAt) || timestamp(node.source?.createdAt) ||
      timestamp(node.createdAt) || now) + DEFAULT_WAITING_DAYS * 86400000);
}
