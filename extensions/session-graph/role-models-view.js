// 2026-11-20: settings drawer "三个模型" — the only model settings sg-core actually uses.
// 快速 / 重整 / 细拆 (细拆 = 悬浮窗细拆 + 「执行小步」). Reads/writes via SG_MODELS_GET / SG_MODELS_SET.
import { coreClient } from "./core-client.js";

const client = coreClient();
const ROLE_TEXT = {
  quick: { title: "快速整理", what: "新消息进来时更新任务，顺便重排优先级" },
  reorganization: { title: "重整理", what: "定期把整棵树理一遍，写一份全局简报" },
  steps: { title: "细拆", what: "把一步拆成能马上动手的小步，也写状态总结" },
};
const EFFORT = { low: "低", medium: "中", high: "高", xhigh: "超高" };
const el = (name, cls, text) => {
  const node = document.createElement(name);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const optionKey = option => JSON.stringify([option.route, option.model, option.effort]);
const optionLabel = option => `${option.model} · 推理${EFFORT[option.effort] || option.effort} · ${option.route}`;
const when = iso => {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

async function loadRoles() {
  try {
    const reply = await chrome.runtime.sendMessage({ type: "SG_MODELS_GET" });
    if (reply?.roles) return reply.roles;
  } catch { /* fall through to a direct read */ }
  return (await client.request("/models", { timeout: 5000 })).roles;
}

function roleCard(id, role, onSaved) {
  const text = ROLE_TEXT[id] || { title: role.label || id, what: (role.uses || []).join(" / ") };
  const card = el("article", "role-model");
  card.dataset.role = id;
  const head = el("div", "role-model-head");
  head.append(el("strong", "", text.title), el("span", "role-model-what", text.what));
  const select = el("select");
  select.setAttribute("aria-label", `${text.title}用的模型`);
  const current = optionKey(role);
  const options = role.options?.length ? role.options : [role];
  for (const option of options) {
    const item = el("option", "", optionLabel(option));
    item.value = optionKey(option);
    if (item.value === current) item.selected = true;
    select.append(item);
  }
  if (![...select.options].some(item => item.selected)) {
    const item = el("option", "", `${optionLabel(role)}（当前）`);
    item.value = current;
    item.selected = true;
    select.prepend(item);
  }
  const health = el("p", "role-model-health");
  if (role.lastError) {
    health.classList.add("bad");
    health.textContent = `最近出错：${String(role.lastError.message || role.lastError).slice(0, 80)}${role.lastError.at ? `（${when(role.lastError.at)}）` : ""}`;
  } else if (role.lastOk) {
    health.textContent = `最近一次成功：${when(role.lastOk)}`;
  } else {
    health.classList.add("idle");
    health.textContent = "还没有调用记录";
  }
  select.addEventListener("change", async () => {
    const [route, model, effort] = JSON.parse(select.value);
    select.disabled = true;
    health.className = "role-model-health";
    health.textContent = "保存中…";
    try {
      const reply = await chrome.runtime.sendMessage({ type: "SG_MODELS_SET", payload: { role: id, route, model, effort } });
      if (!reply?.ok) throw new Error(reply?.error || "保存失败");
      health.textContent = "已保存，下一次调用起生效";
      onSaved?.();
    } catch (error) {
      health.classList.add("bad");
      health.textContent = `没保存上：${error.message}`;
      select.value = current;
    } finally {
      select.disabled = false;
    }
  });
  const label = el("label", "role-model-pick");
  label.append(el("span", "", "用哪个模型"), select);
  card.append(head, label, health);
  return card;
}

export async function renderRoleModels(container) {
  if (!container) return;
  let roles;
  try {
    roles = await loadRoles();
  } catch (error) {
    container.replaceChildren(el("p", "usage-empty", `读不到模型设置（SG Core：${error.message}）`));
    return;
  }
  const order = ["quick", "reorganization", "steps", ...Object.keys(roles || {}).filter(id => !ROLE_TEXT[id])];
  container.replaceChildren(...order.filter(id => roles?.[id])
    .map(id => roleCard(id, roles[id])));
}
