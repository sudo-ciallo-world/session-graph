import { TASKQUAY_KEY } from "./taskquay-core.js";
import { EXECUTION_PHASES } from "./task-routing-core.js";
import { deferGraphWork } from "./graph-interaction.js";

const labels = EXECUTION_PHASES;
export function vikunjaStatus(config, nodeId, now = Date.now(), accepted = false) {
  const job = (config?.herdrSubmissions || []).filter(item => item.nodeId === nodeId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
  return statusForJob(config, job, now, accepted);
}

function statusForJob(config, job, now, accepted) {
  if (!job) return null;
  const checked = Date.parse(config.herdrLastSuccessAt || config.lastCheckedAt || "");
  const stale = config.transport !== "online" || Boolean(config.herdrStatusError) ||
    (config.herdrTransport && config.herdrTransport !== "online") ||
    !Number.isFinite(checked) || now - checked < 0 || now - checked >= 75000 ||
    job.observationStale === true;
  const label = stale ? "状态待刷新" : accepted ? "已验收"
    : labels[job.phase] || "状态未知";
  let panelUrl = "";
  try {
    const url = new URL(job.panelUrl);
    if (url.origin === "http://127.0.0.1:3456" && !url.username && !url.password) panelUrl = url.href;
  } catch {}
  const reason = String(job.error || job.result || "").split("\n")
    .map(line => line.trim()).filter(line => line && !/^(?:\[VHR|Herdr:|<!--|Router 当前状态：)/.test(line))[0] || "";
  return {
    phase: stale ? "stale" : job.phase,
    label, badge: `${job.taskId ? "Vikunja" : "Herdr"} · ${label}`,
    taskLabel: job.taskId ? `Vikunja #${job.taskId}` : "Herdr",
    panelUrl,
    reason: stale ? `上次状态：${labels[job.phase] || job.phase}。连接恢复后自动更新。`
      : ["needs_review", "failed", "unknown", "waiting_input", "closed", "blocked"].includes(job.phase) ? reason.slice(0, 180) : "",
    checkedAt: Number.isFinite(checked) ? new Date(checked).toLocaleTimeString("zh-CN", { hour12: false }) : "",
  };
}

// This is a read-only view of existing submission receipts. It never changes
// Graph waiting/completion flags and never submits or retries a task.
export function installVikunjaStatus(root, onLayout = () => {}) {
  if (!root) return;
  const style = document.createElement("link");
  style.rel = "stylesheet"; style.href = chrome.runtime.getURL("vikunja-status.css");
  document.head.append(style);
  const selector = ".mind-node[data-node-id], .semantic-node[data-node-id]";
  const signatures = new WeakMap();
  let config = {}, revision = 0, layoutFrame = 0, submissions = new Map();
  function setConfig(next) {
    config = next; submissions = new Map();
    for (const job of config.herdrSubmissions || []) {
      const previous = submissions.get(job.nodeId);
      if (!previous || String(job.createdAt || "").localeCompare(String(previous.createdAt || "")) > 0)
        submissions.set(job.nodeId, job);
    }
  }
  const layout = () => {
    if (!layoutFrame) layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; onLayout(); });
  };
  function update(card) {
    if (card.classList.contains("editing")) return;
    const nodeId = card.dataset.nodeId;
    const status = statusForJob(config, submissions.get(nodeId), Date.now(), card.classList.contains("accepted"));
    const { checkedAt, ...visible } = status || {};
    const signature = JSON.stringify(visible);
    const existing = card.querySelector(".vikunja-status");
    const tooltip = checkedAt ? `状态同步于 ${checkedAt}` : "正在等待状态同步";
    if (signatures.get(card) === signature) {
      if (existing && existing.title !== tooltip) existing.title = tooltip;
      return;
    }
    signatures.set(card, signature);
    existing?.remove();
    if (!status) {
      delete card.dataset.vikunjaLabel; delete card.dataset.vikunjaPhase;
      if (existing) layout();
      return;
    }
    card.dataset.vikunjaLabel = status.badge; card.dataset.vikunjaPhase = status.phase;
    const box = document.createElement("section"); box.className = "vikunja-status";
    box.setAttribute("role", "status"); box.setAttribute("aria-live", "polite");
    const line = document.createElement("div"); line.className = "vikunja-status-line";
    const link = document.createElement("button");
    link.type = "button";
    link.textContent = status.taskLabel;
    link.onclick = () => document.dispatchEvent(new CustomEvent("herdr-prompt-open", { detail: { nodeId } }));
    const label = document.createElement("strong"); label.textContent = status.label;
    line.append(link, label); box.append(line);
    if (status.reason) {
      const reason = document.createElement("p"); reason.textContent = status.reason; box.append(reason);
    }
    box.title = tooltip;
    box.addEventListener("click", event => event.stopPropagation());
    box.addEventListener("dblclick", event => event.stopPropagation());
    const header = card.querySelector(":scope > .node-topline, :scope > .node-row");
    const details = card.querySelector(":scope > .node-details");
    if (details) details.append(box);
    else if (header) header.after(box); else card.prepend(box);
    layout();
  }
  function updateTree(node) {
    if (deferGraphWork(root, () => updateTree(root))) return;
    if (!(node instanceof Element)) return;
    if (node.matches(selector)) update(node);
    node.querySelectorAll(selector).forEach(update);
  }
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) updateTree(node);
  });
  observer.observe(root, { childList: true, subtree: true });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[TASKQUAY_KEY]) return;
    revision++; setConfig(changes[TASKQUAY_KEY].newValue || {}); updateTree(root);
  });
  const initialRevision = revision;
  chrome.storage.local.get(TASKQUAY_KEY).then(stored => {
    if (revision !== initialRevision) return;
    setConfig(stored[TASKQUAY_KEY] || {}); updateTree(root);
  });
  // Expire a cached "running" label even if the worker stops sending updates.
  const timer = setInterval(() => {
    if (config.herdrSubmissions?.length) updateTree(root);
  }, 15000);
  window.addEventListener("pagehide", () => { clearInterval(timer); observer.disconnect(); }, { once: true });
}
