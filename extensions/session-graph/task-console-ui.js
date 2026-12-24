import { decoratePendingSource, sourceLogo } from "./pending-source-ui.js";

const sections = [["pending", "待处理"], ["waiting", "手动等待"], ["active", "当前活动"], ["reviewed", "最近完成"]];
const fields = [["goal", "当前目标"], ["done", "已做"], ["next", "下一小步"],
  ["projectNext", "项目后续"], ["latest", "最近成果"], ["resume", "任务恢复点"]];
const make = (tag, content = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = content;
  if (cls) node.className = cls;
  return node;
};

export function installConsole(host, { load, review, open, resume, wait, title: headingText = "任务" } = {}) {
  let snapshot, busy = "", generation = 0, notice = "", reviewNoticeId = "";
  const expanded = new Set();
  const heading = make("header", "", "tc-header");
  const title = make("h2", headingText);
  const refresh = make("button", "刷新"); refresh.type = "button";
  refresh.onclick = () => refreshData();
  const status = make("p", "", "tc-notice"); status.setAttribute("role", "status");
  const body = make("div", "", "tc-sections");
  heading.append(title, refresh); host.classList.add("task-console");
  host.replaceChildren(heading, status, body);
  function render() {
    status.textContent = notice; status.hidden = !notice;
    body.replaceChildren();
    for (const [state, label] of sections) {
      const rows = (snapshot?.rows || []).filter(row => row.state === state)
        .sort(state === "reviewed" ? (a, b) => b.updatedAt - a.updatedAt : () => 0);
      const section = make("section", "", `tc-section tc-${state}`);
      const head = make("h3", `${label} · ${rows.length}`);
      section.append(head);
      const list = make("div", "", "tc-grid");
      for (const row of rows) {
        const card = make("article", "", "tc-card");
        card.dataset.consoleId = row.id; card.dataset.state = state;
        const source = decoratePendingSource(card, row);
        const meta = make("p", `${source.label} · ${row.status}`, "tc-meta");
        const name = make("h4", "", "tc-title");
        const logo = sourceLogo(source);
        if (logo) name.append(logo);
        name.append(make("span", row.title));
        card.append(meta, name);
        const details = make("dl");
        for (const [key, label] of fields) {
          const value = row[key] || "尚未记录";
          details.append(make("dt", label), make("dd", value, key === "resume" ? "tc-resume" : ""));
        }
        const disclosure = make("details");
        disclosure.open = expanded.has(row.id);
        disclosure.ontoggle = () => disclosure.open ? expanded.add(row.id) : expanded.delete(row.id);
        disclosure.append(make("summary", "交接与恢复点"), details);
        const next = make("p", row.next ? `下一步：${row.next}` : row.latest || "尚未记录下一小步", "tc-preview");
        card.append(next, disclosure);
        if (row.reviewError) card.append(make("p", `验收未应用：${row.reviewError}`, "tc-notice"));
        const actions = make("div", "", "tc-actions");
        if (open) {
          const view = make("button", row.kind === "reply" ? "查看回复" : "查看任务"); view.type = "button";
          view.onclick = async () => {
            try { await open(row); } catch (error) { notice = error.message; render(); }
          };
          actions.append(view);
        }
        if (row.reviewable && review) {
          const accept = make("button", busy === row.id ? "正在保存…" :
            row.reviewRequested ? "等待 Graph 确认" : row.kind === "reply" ? "验收回复" : "验收任务", "tc-accept");
          accept.type = "button"; accept.disabled = Boolean(busy || row.reviewRequested);
          accept.onclick = async () => {
            if (busy) return;
            busy = row.id; notice = ""; render();
            try {
              const result = await review(row);
              reviewNoticeId = row.id;
              notice = result?.pending ? "验收请求已保存，等待 Graph 同步确认" : "已验收";
              await refreshData();
            } catch (error) { notice = error.message; }
            finally { busy = ""; render(); }
          };
          actions.append(accept);
        }
        const command = (label, fn) => {
          const button = make("button", label); button.type = "button"; button.disabled = Boolean(busy);
          button.onclick = async () => {
            if (busy) return;
            busy = row.id; render();
            try { await fn(row); await refreshData(); } catch (error) { notice = error.message; }
            finally { busy = ""; render(); }
          };
          actions.append(button);
        };
        if (row.resumable && resume) command("恢复任务", resume);
        if (state === "active" && wait) command("放入等待", wait);
        card.append(actions); list.append(card);
      }
      if (!rows.length) list.append(make("p", "暂无事项", "tc-empty"));
      section.append(list); body.append(section);
    }
  }
  async function refreshData() {
    const version = ++generation; refresh.disabled = true;
    try {
      const result = await load();
      if (version !== generation) return;
      snapshot = result;
      if (reviewNoticeId) {
        const row = snapshot.rows?.find(r => r.id === reviewNoticeId);
        if (row?.state === "reviewed") { notice = "已验收，已同步"; reviewNoticeId = ""; }
        else if (row?.reviewError) { notice = `验收未应用：${row.reviewError}`; reviewNoticeId = ""; }
      }
      render();
    } catch (error) { notice = `读取失败：${error.message}`; render(); }
    finally { if (version === generation) refresh.disabled = false; }
  }
  refreshData();
  return { refresh: refreshData };
}

