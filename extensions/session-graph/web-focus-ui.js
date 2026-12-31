export function createWebFocusButton(focus, request, notify, className = "") {
  if (!focus) return null;
  const button = document.createElement("button");
  button.type = "button"; button.className = className;
  button.textContent = "跳到网页"; button.dataset.action = "web-focus";
  button.disabled = !focus.enabled;
  const choices = focus.enabled && focus.choices?.length > 1 ? focus.choices : null;
  button.title = focus.reason || (choices ? `打开最相关的对话：${choices[0].label}` : "打开对应的 GPT/Claude/Gemini 对话网页");
  const jump = async target => {
    button.disabled = true; button.textContent = "跳转中…";
    try {
      const result = await request("SG_FF_WEB_FOCUS", { conversationId: target.conversationId, url: target.url });
      notify(result.message || "已跳到对应网页");
    } catch (error) { notify(error.message || "跳转失败", true); }
    finally { button.disabled = !focus.enabled; button.textContent = "跳到网页"; }
  };
  button.onclick = event => { event.stopPropagation(); void jump(focus.target); };
  if (!choices) return button;

  // Several chats feed this task: the main button opens the best match, the
  // caret lists every conversation so none is unreachable.
  const group = document.createElement("span");
  group.className = "web-focus-group"; group.style.display = "inline-flex";
  const more = document.createElement("button");
  more.type = "button"; more.className = `${className} web-focus-more`;
  more.textContent = "▾"; more.title = `共 ${choices.length} 个对话，选择要打开的`;
  more.setAttribute("aria-haspopup", "menu");
  const menu = choiceMenu(group, choices, jump);
  more.onclick = event => { event.stopPropagation(); menu.toggle(); };
  for (const type of ["pointerdown", "dblclick"]) group.addEventListener(type, event => event.stopPropagation());
  // Callers reveal the returned element; the inner buttons follow it.
  button.style.display = more.style.display = "inline-flex";
  group.append(button, more, menu.element);
  return group;
}

// The source chip itself is the jump: one chat jumps straight away, several
// open a list to pick from.
export function bindWebSourceChip(chip, focus, request, notify, fallback) {
  const choices = focus?.enabled && focus.choices?.length > 1 ? focus.choices : null;
  const jump = async target => {
    chip.setAttribute("aria-busy", "true");
    try {
      const result = await request("SG_FF_WEB_FOCUS", { conversationId: target.conversationId, url: target.url });
      notify(result.message || "已跳到对应网页");
    } catch (error) { notify(error.message || "跳转失败", true); }
    finally { chip.removeAttribute("aria-busy"); }
  };
  const group = document.createElement("span");
  group.className = "web-focus-group source-jump";
  const menu = choices ? choiceMenu(group, choices, jump) : null;
  chip.title = choices ? `${choices.length} 个对话，点开选择` : focus?.enabled ? "跳到这个对话" : focus?.reason || "跳到这个对话";
  if (choices) chip.setAttribute("aria-haspopup", "menu");
  chip.addEventListener("click", event => {
    event.preventDefault(); event.stopPropagation();
    if (menu) menu.toggle();
    else if (focus?.enabled) void jump(focus.target);
    else fallback?.();
  });
  for (const type of ["pointerdown", "dblclick"]) group.addEventListener(type, event => event.stopPropagation());
  group.append(chip);
  if (menu) group.append(menu.element);
  return group;
}

function choiceMenu(group, choices, jump) {
  const element = document.createElement("span");
  element.className = "web-focus-menu"; element.setAttribute("role", "menu"); element.hidden = true;
  for (const choice of choices) {
    const item = document.createElement("button");
    item.type = "button"; item.setAttribute("role", "menuitem");
    item.textContent = choice.label; item.title = choice.url;
    item.onclick = event => { event.stopPropagation(); element.hidden = true; void jump(choice); };
    element.append(item);
  }
  const close = event => {
    if (event && group.contains(event.target)) return;
    element.hidden = true; document.removeEventListener("pointerdown", close, true);
  };
  return {
    element,
    toggle() {
      element.hidden = !element.hidden;
      if (!element.hidden) document.addEventListener("pointerdown", close, true);
    },
  };
}
