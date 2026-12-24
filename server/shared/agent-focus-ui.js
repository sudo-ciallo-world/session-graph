export function createAgentFocusButton(focus, request, notify, className = "") {
  if (!focus) return null;
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = "跳到 Herdr";
  button.dataset.action = "agent-focus";
  button.disabled = !focus.enabled;
  button.title = focus.reason || "切到对应 Agent 会话并将 Herdr 终端提到前台";
  button.onclick = async event => {
    event.stopPropagation();
    button.disabled = true;
    button.textContent = "跳转中…";
    try {
      const result = await request("SG_FF_AGENT_FOCUS", focus.target);
      notify(result.message || "已跳到 Herdr 对应会话");
    } catch (error) { notify(error.message, true); }
    finally {
      button.textContent = "跳到 Herdr";
      button.disabled = !focus.enabled;
    }
  };
  return button;
}
