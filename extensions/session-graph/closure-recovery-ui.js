import { emptyNote } from "./history-view.js";
// Tasks an older build accepted only because their Agent was closed. The user
// previews the list and picks what to bring back; only work that was still
// waiting is preselected. Restoring never sends a task or wakes an Agent.
const CATEGORY_LABELS = {
  waiting: "原来在等待",
  already_resolved: "原来已完成",
};

const say = text => Object.assign(document.createElement("p"), { className: "usage-empty", textContent: text });
const time = value => value ? new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "时间未知";

// 住在「更多」面板的「找回误验收」页里：host 管开关，这里只画清单和恢复。
export function installClosureRecoveryUI({ host, request, notify, reload }) {
  let results, foot, count, submit, candidates = [];

  function recount() {
    const chosen = results.querySelectorAll("input:checked").length;
    count.textContent = chosen ? `选了 ${chosen} 个，共 ${candidates.length} 个` : `共 ${candidates.length} 个，还没选`;
    submit.disabled = !chosen;
  }

  function renderResults() {
    foot.hidden = !candidates.length;
    if (!candidates.length) {
      results.replaceChildren(emptyNote("没有被误验收的任务",
        "旧版本关掉一个 Agent 时，会顺手把它的任务也验收掉。真碰上了，这些任务会列在这里，勾一下就能放回树上。",
        "M20 12a8 8 0 1 1-3-6.2", "m8.5 11.5 3 3L20 6"));
      return;
    }
    const group = document.createElement("div"); group.className = "sg-history-group";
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
      copy.append(title, meta); row.append(box, copy); group.append(row);
    }
    results.replaceChildren(group);
    recount();
  }

  async function preview() {
    results.replaceChildren(say("正在读取…")); foot.hidden = true;
    try {
      candidates = (await request("SG_AGENT_CLOSURE_RECOVERY", { action: "preview" })).candidates || [];
      renderResults();
    } catch (error) {
      results.replaceChildren(emptyNote("没读到清单", error.message, "M12 3 21 20H3z", "M12 9v5M12 17h.01"));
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
      host.close();
      await reload();
    } catch (error) {
      // The list changed since the preview: the backend refuses the whole batch.
      notify(`${error.message}，已重新读取列表`, true);
      await preview();
    }
  }

  host.onShow(() => {
    if (!results) {
      const panel = document.createElement("section"); panel.className = "sg-recovery-panel";
      panel.setAttribute("aria-label", "找回关 Agent 时被误验收的任务");
      results = document.createElement("div"); results.className = "sg-recovery-results";
      results.addEventListener("change", recount);
      foot = document.createElement("div"); foot.className = "sg-closure-foot"; foot.hidden = true;
      count = document.createElement("span");
      submit = document.createElement("button");
      submit.type = "button"; submit.className = "toolbar-button primary sg-closure-submit"; submit.textContent = "放回树上";
      submit.onclick = restore;
      foot.append(count, submit); panel.append(results, foot); host.root.append(panel);
    }
    void preview();
  });
}
