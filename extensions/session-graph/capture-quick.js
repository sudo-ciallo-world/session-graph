import { QUICK_DRAFT_KEY, newCaptureId, persistCaptureReceipt } from "./capture-receipts.js";

const text = document.querySelector("#capture-text"), submit = document.querySelector("#submit-capture");
const notice = document.querySelector("#capture-notice");
const launcher = new URLSearchParams(location.search).get("launcher");
document.title = `Session Graph Inbox [${launcher === "raycast-debug" ? "Debug 9222" : "Profile 2"}]`;
text.placeholder = "收进 Inbox";
submit.textContent = "收下";
let draft = { id: newCaptureId(), capturedAt: Date.now(), text: "" };
let busy = false, received = false, timer, write = Promise.resolve(), edited = false, composing = false;
const say = (message, error = false) => {
  notice.textContent = message; notice.className = `capture-notice${error ? " error" : ""}`;
};
const ready = chrome.storage.local.get(QUICK_DRAFT_KEY).then(stored => {
  const saved = stored[QUICK_DRAFT_KEY];
  if (saved?.text && !saved.submitted && !edited) {
    draft = saved; text.value = saved.text;
    say("已恢复草稿");
  }
}).catch(error => say(`草稿读取失败：${error.message}`, true));
chrome.runtime.sendMessage({ type: "SG_CLAIM_CAPTURE" }).then(async result => {
  if (result?.ok && result.ownerTabId !== result.ownTabId) {
    if (edited) await saveDraft();
    await closeOwnTab();
  }
}).catch(error => say(`窗口复用未确认：${error.message}`, true));

function saveDraft() {
  clearTimeout(timer);
  const snapshot = { ...draft, text: text.value };
  write = write.catch(() => {}).then(() => ready).then(() =>
    chrome.storage.local.set({ [QUICK_DRAFT_KEY]: snapshot }));
  return write;
}
async function closeOwnTab() {
  const tab = await chrome.tabs.getCurrent();
  if (!Number.isInteger(tab?.id) || !tab.url?.startsWith(chrome.runtime.getURL("capture.html")))
    throw Error("无法确认收集窗口，请手动关闭");
  await chrome.tabs.remove(tab.id);
}
async function finish() {
  received = true; text.readOnly = true; submit.textContent = "关闭";
  say("已本地收下");
  chrome.runtime.sendMessage({ type: "SG_RESUME_CAPTURES" }).catch(() => {});
  try { await closeOwnTab(); }
  catch (error) { say(`已本地收下；${error.message}`, true); submit.disabled = false; }
}
async function capture() {
  if (busy) return;
  if (received) { await closeOwnTab().catch(error => say(error.message, true)); return; }
  if (!text.value.trim()) { say("请输入要保存的内容", true); return; }
  busy = true; submit.disabled = true; text.readOnly = true; clearTimeout(timer);
  try {
    await ready;
    await write.catch(() => {});
    const snapshot = { ...draft, text: text.value };
    await persistCaptureReceipt(chrome.storage.local, snapshot);
    await finish();
  } catch (error) {
    say(`保存未确认：${error.message}。原文已保留，重试会先核对收件 ID。`, true);
    submit.textContent = "重试保存"; submit.disabled = false; text.readOnly = false;
  } finally { busy = false; }
}
text.addEventListener("compositionstart", () => { composing = true; });
text.addEventListener("compositionend", () => { composing = false; });
text.addEventListener("input", () => {
  edited = true; if (busy || received) return;
  clearTimeout(timer); timer = setTimeout(() => saveDraft().catch(error => say(error.message, true)), 250);
});
document.addEventListener("keydown", event => {
  if (event.isComposing || composing || event.keyCode === 229) return;
  if (event.key === "Enter" && event.target === text && !event.shiftKey) {
    event.preventDefault(); void capture();
  }
  if (event.key === "Escape") {
    event.preventDefault();
    if (busy) return;
    if (received) { void closeOwnTab().catch(error => say(error.message, true)); return; }
    busy = true;
    saveDraft().then(closeOwnTab).catch(error => { say(`草稿未保存：${error.message}`, true); })
      .finally(() => { busy = false; });
  }
});
submit.addEventListener("click", () => void capture());
document.querySelector("#open-graph").onclick = () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("graph.html#inbox") }).catch(error => say(error.message, true));
};
document.querySelector("#open-full-capture").onclick = async () => {
  if (busy || received) return;
  try {
    await saveDraft();
    await chrome.storage.local.set({ "ctg:capture-draft:v1": { ...draft, text: text.value } });
    location.search = "?mode=full";
  } catch (error) { say(error.message, true); }
};
