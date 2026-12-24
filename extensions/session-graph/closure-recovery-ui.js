// Tasks an older build accepted only because their Agent was closed. The user
// previews the list and picks what to bring back; only work that was still
// waiting is preselected. Restoring never sends a task or wakes an Agent.
const CATEGORY_LABELS = {
  waiting: "原来在等待",
  already_resolved: "原来已完成",
};

export function installClosureRecoveryUI({ anchor, request, notify, reload }) {
  const button = document.createElement("button");
  button.type = "button"; button.className = "sg-recovery-toggle";
  button.textContent = "找回误验收任务";
  button.title = "旧版本关掉 Agent 时顺手验收了的任务，可在这里预览后找回";
  anchor.append(button);
  let panel, results, submit, candidates = [];

  const close = () => { panel.hidden = true; button.focus(); };
  const time = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "时间未知";

  function renderResults() {
    results.replaceChildren();
    if (!candidates.length) {
      const empty = document.createElement("p");
      empty.textContent = "没有需要找回的任务。";
      results.append(empty); submit.disabled = true; return;
    }
    for (const candidate of candidates) {
      const row = document.createElement("label");
      row.className = "sg-recovery-row sg-closure-row";
      const box = document.createElement("input");
      box.type = "checkbox"; box.checked = candidate.category === "waiting";
      box.dataset.nodeId = candidate.nodeId;
      const copy = document.createElement("span");
      const title = document.createElement("h3"); title.textContent = candidate.title || "未命名任务";
      const meta = document.createElement("p");
      meta.textContent = `${CATEGORY_LABELS[candidate.category] || "原来进行中"} · 验收于 ${time(candidate.acceptedAt)}`;
      copy.append(title, meta); row.append(box, copy); results.append(row);
    }
    submit.disabled = false;
  }

  async function preview() {
    results.replaceChildren(Object.assign(document.createElement("p"), { textContent: "正在读取…" }));
    submit.disabled = true;
    try {
      candidates = (await request("SG_AGENT_CLOSURE_RECOVERY", { action: "preview" })).candidates || [];
      renderResults();
    } catch (error) {
      results.replaceChildren(Object.assign(document.createElement("p"), { textContent: error.message }));
    }
  }

  async function restore() {
    const chosen = new Set([...results.querySelectorAll("input:checked")].map((box) => box.dataset.nodeId));
    const selected = candidates.filter((candidate) => chosen.has(candidate.nodeId));
    if (!selected.length) { notify("先勾选要找回的任务", true); return; }
    submit.disabled = true;
    try {
      const response = await request("SG_AGENT_CLOSURE_RECOVERY", { action: "restore", candidates: selected });
      notify(`已找回 ${response.restored?.length ?? selected.length} 个任务；要执行请重新选执行方式`);
      close();
      await reload();
    } catch (error) {
      // The list changed since the preview: the backend refuses the whole batch.
      notify(`${error.message}，已重新读取列表`, true);
      await preview();
    }
  }

  button.addEventListener("click", () => {
    if (!panel) {
      panel = document.createElement("section"); panel.className = "sg-recovery-panel";
      panel.setAttribute("aria-label", "找回关 Agent 时被误验收的任务");
      const head = document.createElement("header");
      const heading = document.createElement("h2"); heading.textContent = "找回被误验收的任务";
      const closeButton = document.createElement("button");
      closeButton.type = "button"; closeButton.textContent = "关闭"; closeButton.onclick = close;
      head.append(heading, closeButton);
      const hint = document.createElement("p"); hint.className = "sg-closure-hint";
      hint.textContent = "旧版本关掉 Agent 时会顺手验收任务。勾选的会恢复原状态，不会自动开始执行。";
      results = document.createElement("div"); results.className = "sg-recovery-results";
      submit = document.createElement("button");
      submit.type = "button"; submit.className = "sg-closure-submit"; submit.textContent = "恢复所选";
      submit.onclick = restore;
      panel.append(head, hint, results, submit); document.body.append(panel);
      panel.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
    }
    panel.hidden = false;
    preview();
  });
}
