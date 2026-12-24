import {
  getBackupDirectory,
  isDownloadBackup,
  pickBackupDirectory,
  supportsDirectoryBackup,
  writeMarkdownBackup
} from "./capture-storage.js";
import { createPriorityPicker } from "./priority-picker.js";
import { normalizeUserPriority } from "./graph-core.js";
const pickerStyle = document.createElement("link");
pickerStyle.rel = "stylesheet"; pickerStyle.href = "priority-picker.css"; document.head.append(pickerStyle);

const CAPTURE_DRAFT_KEY = "ctg:capture-draft:v1";
const launcherMode = new URLSearchParams(location.search).get("launcher");
const isLauncherWindow = launcherMode === "raycast" || launcherMode === "raycast-debug";
if (isLauncherWindow) {
  // Stable, profile-specific native title lets Raycast reuse the existing window
  // without launching Brave, querying the graph, or connecting to the browser.
  document.title = `Session Graph Inbox [${launcherMode === "raycast-debug" ? "Debug 9222" : "Profile 2"}]`;
  window.addEventListener("focus", () => {
    document.querySelector("#capture-text")?.focus({ preventScroll: true });
  });
}
const elements = {
  text: document.querySelector("#capture-text"),
  // The execution-route picker was removed; captures always go to the Inbox.
  direct: { get value() { return "assist"; }, set value(_) {} },
  priority: document.querySelector("#capture-priority"),
  chooseDirectory: document.querySelector("#choose-directory"),
  backupStatus: document.querySelector("#backup-status"),
  submit: document.querySelector("#submit-capture"),
  notice: document.querySelector("#capture-notice"),
  openGraph: document.querySelector("#open-graph")
};

let backupDirectory = null;
let submitting = false;
let pendingCapture = null;
let draftWrite = Promise.resolve();
let draftReady = Promise.resolve();

// The picker only mutates the in-memory draft; the debounced input handler
// persists it, so rapid priority changes and typing share one write path.
const priorityPicker = createPriorityPicker({
  onChange: (value) => {
    if (pendingCapture) pendingCapture = { ...pendingCapture, priority: value };
    scheduleDraftPersist();
  }
});
elements.priority.append(priorityPicker.element);

function request(type, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "操作失败"));
        return;
      }
      resolve(response);
    });
  });
}

function setNotice(message, kind = "") {
  elements.notice.textContent = message;
  elements.notice.className = `capture-notice${kind ? ` ${kind}` : ""}`;
}

function newCaptureId() {
  return `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}
function normalizeCaptureDraft(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.id !== "string" ||
    !value.id.length ||
    typeof value.text !== "string" ||
    !value.text.length
  ) {
    return null;
  }
  const capturedAt = Number(value.capturedAt);
  return {
    id: value.id,
    text: value.text,
    priority: normalizeUserPriority(value.priority),
    executionRoute: value.executionRoute || (value.executionMode === "direct" ? "agent" : "assist"),
    capturedAt: Number.isFinite(capturedAt) && capturedAt > 0 ? capturedAt : Date.now()
  };
}

async function loadCaptureDraft() {
  const stored = await chrome.storage.local.get(CAPTURE_DRAFT_KEY);
  pendingCapture = normalizeCaptureDraft(stored[CAPTURE_DRAFT_KEY]);
  if (!pendingCapture) return;
  elements.text.value = pendingCapture.text;
  elements.direct.value = pendingCapture.executionRoute;
  priorityPicker.set(pendingCapture.priority);
  setNotice("已恢复未完成草稿；继续提交会复用同一个 ID。", "success");
}

function persistCaptureDraft(text) {
  const value = String(text);
  const task = draftWrite
    .catch(() => {})
    .then(() => draftReady)
    .then(async () => {
      if (!value.length) {
        pendingCapture = null;
        await chrome.storage.local.remove(CAPTURE_DRAFT_KEY);
        return null;
      }
      const priority = pendingCapture
        ? normalizeUserPriority(pendingCapture.priority)
        : priorityPicker.value();
      pendingCapture = pendingCapture
        ? { ...pendingCapture, text: value, priority }
        : { id: newCaptureId(), text: value, priority, capturedAt: Date.now() };
      pendingCapture.executionRoute = elements.direct.value;
      await chrome.storage.local.set({ [CAPTURE_DRAFT_KEY]: pendingCapture });
      return pendingCapture;
    });
  draftWrite = task;
  return task;
}

// Typing wrote one storage record per keystroke and re-serialized the whole
// draft each time. The draft only needs to survive a reload, so it is written
// once the user pauses.
const DRAFT_DELAY = 400;
let draftTimer = null;

function scheduleDraftPersist() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    persistCaptureDraft(elements.text.value).catch((error) => {
      setNotice(`草稿保存失败：${error.message}`, "error");
    });
  }, DRAFT_DELAY);
}

function flushDraftPersist() {
  if (draftTimer === null) return Promise.resolve();
  clearTimeout(draftTimer);
  draftTimer = null;
  return persistCaptureDraft(elements.text.value).catch(() => {});
}


function renderBackupStatus() {
  if (!supportsDirectoryBackup()) {
    elements.chooseDirectory.disabled = true;
    elements.chooseDirectory.textContent = "Markdown 备份不可用";
    elements.backupStatus.textContent = "Inbox 自动保存到扩展本地存储";
    return;
  }
  elements.chooseDirectory.disabled = false;
  elements.chooseDirectory.textContent = "选择 Markdown 备份目录";
  elements.backupStatus.textContent =
    backupDirectory && !isDownloadBackup(backupDirectory)
      ? `已选择：${backupDirectory.name}`
      : "尚未选择备份目录";
}

async function loadBackupDirectory() {
  try {
    backupDirectory = await getBackupDirectory();
    renderBackupStatus();
  } catch (error) {
    setNotice(error.message, "error");
  }
}

async function chooseDirectory() {
  if (!supportsDirectoryBackup()) return;
  elements.chooseDirectory.disabled = true;
  try {
    backupDirectory = await pickBackupDirectory();
    renderBackupStatus();
    setNotice("Markdown 备份目录已保存", "success");
  } catch (error) {
    if (error?.name !== "AbortError") setNotice(error.message, "error");
  } finally {
    elements.chooseDirectory.disabled = !supportsDirectoryBackup();
  }
}

async function submitCapture() {
  if (submitting) return;
  const text = elements.text.value;
  if (!text.length) {
    setNotice("请输入要保存的内容", "error");
    elements.text.focus();
    return;
  }

  submitting = true;
  elements.submit.disabled = true;
  elements.chooseDirectory.disabled = true;
  setNotice("正在保存到 Inbox…");
  let backupFileName = "";
  let backupError = null;

  try {
    await draftReady;
    // Stop the debounced draft write before the submit path takes over, so it
    // can never re-create the draft record after the key was removed.
    clearTimeout(draftTimer);
    draftTimer = null;
    const draft = await persistCaptureDraft(text);
    if (
      supportsDirectoryBackup() &&
      backupDirectory &&
      !isDownloadBackup(backupDirectory)
    ) {
      try {
        backupFileName = await writeMarkdownBackup(
          backupDirectory,
          draft.id,
          draft.text
        );
      } catch (error) {
        backupError = error;
      }
    }
    await request("SG_ADD_INBOX", {
      id: draft.id,
      text: draft.text,
      priority: normalizeUserPriority(draft.priority),
      executionRoute: draft.executionRoute,
      capturedAt: draft.capturedAt,
      backupFileName
    });
    await chrome.storage.local.remove(CAPTURE_DRAFT_KEY);
    clearTimeout(draftTimer);
    draftTimer = null;
    elements.text.value = "";
    pendingCapture = null;
    priorityPicker.set("");
    elements.direct.value = "assist";
    elements.submit.textContent = "保存到 Inbox";
    const suffix = backupFileName
      ? ` · Markdown ${backupFileName}`
      : backupError
        ? `；Markdown 备份失败：${backupError.message}`
        : "";
    setNotice(
      `已保存到 Inbox${suffix}`,
      backupError ? "error" : "success"
    );
  } catch (error) {
    const suffix = backupFileName
      ? ` Markdown 已保存为 ${backupFileName}，原文仍保留在输入框。`
      : " 原文仍保留在输入框。";
    setNotice(`${error.message}${suffix}`, "error");
  } finally {
    submitting = false;
    elements.submit.disabled = false;
    elements.chooseDirectory.disabled = !supportsDirectoryBackup();
  }
}

elements.chooseDirectory.addEventListener("click", () => {
  chooseDirectory().catch((error) => setNotice(error.message, "error"));
});
elements.submit.addEventListener("click", () => {
  submitCapture().catch((error) => setNotice(error.message, "error"));
});
elements.text.addEventListener("input", () => {
  scheduleDraftPersist();
});
elements.text.addEventListener("keydown", (event) => {
  if (event.ctrlKey && event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    submitCapture().catch((error) => setNotice(error.message, "error"));
  }
});
elements.openGraph.addEventListener("click", () => {
  const url = chrome.runtime.getURL("graph.html#inbox");
  if (isLauncherWindow) {
    // Keep the capture document alive for the next Raycast invoke.
    chrome.tabs.create({ url }).catch((error) => setNotice(error.message, "error"));
  } else {
    location.href = url;
  }
});

// A pending debounced write would otherwise be lost when the window closes.
window.addEventListener("pagehide", () => {
  flushDraftPersist();
});

renderBackupStatus();
draftReady = loadCaptureDraft().catch((error) => setNotice(`草稿恢复失败：${error.message}`, "error"));
loadBackupDirectory().catch((error) => setNotice(error.message, "error"));
