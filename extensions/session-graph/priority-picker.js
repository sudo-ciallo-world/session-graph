import { normalizeUserPriority } from "./graph-core.js";

// "No priority" is the default: the user has not made a decision yet and the AI
// review ranks the Task on its own. The three explicit tiers are user
// instructions that the review must respect (see PRIORITY_SYSTEM_PROMPT).
export const PRIORITY_CHOICES = [
  { value: "", label: "无", title: "不指定：由 AI 按偏好文本自行判断" },
  { value: "low", label: "低", title: "手动低优先级：排到队列后部" },
  { value: "medium", label: "中", title: "手动中优先级：正常排入队列" },
  { value: "high", label: "高", title: "手动高优先级：优先处理，AI 不会排除" }
];

export const PRIORITY_LABELS = Object.fromEntries(
  PRIORITY_CHOICES.map((choice) => [choice.value, choice.label])
);

// One segmented control shared by the capture page, the Inbox rail and the node
// editors, so a priority looks and behaves the same everywhere it is set.
export function createPriorityPicker({ value = "", onChange, label = "手动优先级" } = {}) {
  if (value === "extreme") {
    const element = priorityBadge("extreme", { prefix: "" });
    element.title = "仅限悬浮窗新建时手动设置 · 完成奖励 60 分钟";
    return { element, value: () => "extreme", set: () => {} };
  }
  const group = document.createElement("div");
  group.className = "priority-picker";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);
  const buttons = new Map();
  let current = normalizeUserPriority(value);

  const render = () => {
    for (const [key, button] of buttons) {
      const active = key === current;
      button.classList.toggle("active", active);
      button.setAttribute("aria-checked", String(active));
    }
  };

  for (const choice of PRIORITY_CHOICES) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `priority-choice${choice.value ? ` ${choice.value}` : ""}`;
    button.dataset.priority = choice.value;
    button.textContent = choice.label;
    button.title = choice.title;
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => {
      current = normalizeUserPriority(choice.value);
      render();
      onChange?.(current);
    });
    buttons.set(choice.value, button);
    group.append(button);
  }
  render();

  return {
    element: group,
    value: () => current,
    // Lets a caller reflect an externally normalized value without firing
    // onChange, which is what an optimistic revert needs.
    set: (next) => {
      current = normalizeUserPriority(next);
      render();
    }
  };
}

// Compact inline indicator for read-only surfaces (a Task card, a priority
// list row). Returns null when the user never set a priority, so the caller can
// leave the layout untouched.
export function priorityBadge(value, { prefix = "手动" } = {}) {
  const priority = value === "extreme" ? value : normalizeUserPriority(value);
  if (!priority) return null;
  const badge = document.createElement("span");
  badge.className = `priority-user-badge ${priority}`;
  const name = priority === "extreme" ? "极高" : PRIORITY_LABELS[priority];
  badge.textContent = `${prefix}${name}`;
  badge.title = `你在创建时设为${name}优先级`;
  return badge;
}
