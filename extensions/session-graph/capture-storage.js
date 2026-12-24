const DB_NAME = "ctg-capture-v1";
const STORE_NAME = "handles";
const DIRECTORY_KEY = "backup-directory";
const DOWNLOAD_BACKUP_MODE = "download";

export function supportsDirectoryBackup() {
  return typeof globalThis.showDirectoryPicker === "function";
}

export function isDownloadBackup(value) {
  return value?.kind === DOWNLOAD_BACKUP_MODE;
}


function openDatabase() {
  if (!globalThis.indexedDB) {
    throw new Error("当前页面不支持本地目录权限存储");
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开本地目录设置"));
  });
}

export async function getBackupDirectory() {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database
      .transaction(STORE_NAME, "readonly")
      .objectStore(STORE_NAME)
      .get(DIRECTORY_KEY);
    request.onsuccess = () => {
      database.close();
      resolve(request.result || null);
    };
    request.onerror = () => {
      database.close();
      reject(request.error || new Error("无法读取备份目录设置"));
    };
  });
}

export async function setBackupDirectory(handle) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database
      .transaction(STORE_NAME, "readwrite")
      .objectStore(STORE_NAME)
      .put(handle, DIRECTORY_KEY);
    request.onsuccess = () => {
      database.close();
      resolve(handle);
    };
    request.onerror = () => {
      database.close();
      reject(request.error || new Error("无法保存备份目录设置"));
    };
  });
}

export async function pickBackupDirectory() {
  if (!supportsDirectoryBackup()) {
    const mode = { kind: DOWNLOAD_BACKUP_MODE };
    await setBackupDirectory(mode);
    return mode;
  }
  const handle = await window.showDirectoryPicker({ mode: "readwrite" });
  await setBackupDirectory(handle);
  return handle;
}


async function ensureWritePermission(handle) {
  if (!handle) {
    throw new Error("请先选择 Markdown 备份目录");
  }
  const current = await handle.queryPermission({ mode: "readwrite" });
  if (current === "granted") return;
  const next = await handle.requestPermission({ mode: "readwrite" });
  if (next !== "granted") {
    throw new Error("未授予备份目录写入权限");
  }
}

function interruptedDownloadError(reason) {
  return new Error(
    reason === "USER_CANCELED"
      ? "已取消 Markdown 备份保存"
      : `Markdown 备份下载失败：${reason || "未知原因"}`
  );
}

function waitForDownload(downloadId) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      chrome.downloads.onChanged.removeListener(onChanged);
      callback(value);
    };
    const onChanged = (delta) => {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === "complete") finish(resolve);
      if (delta.state?.current === "interrupted") {
        finish(reject, interruptedDownloadError(delta.error?.current));
      }
    };
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads.search({ id: downloadId }, (items) => {
      if (chrome.runtime.lastError) {
        finish(reject, new Error(chrome.runtime.lastError.message));
        return;
      }
      const item = items[0];
      if (!item) return;
      if (item.state === "complete") finish(resolve);
      if (item.state === "interrupted") {
        finish(reject, interruptedDownloadError(item.error));
      }
    });
  });
}

async function downloadMarkdownBackup(captureId, text) {
  if (!globalThis.chrome?.downloads) {
    throw new Error("当前浏览器不支持 Markdown 文件保存");
  }
  const fileName = `inbox-${captureId}.md`;
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/markdown;charset=utf-8" })
  );
  try {
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download(
        {
          url,
          filename: fileName,
          saveAs: true,
          conflictAction: "overwrite"
        },
        (id) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(id);
        }
      );
    });
    await waitForDownload(downloadId);
  } finally {
    URL.revokeObjectURL(url);
  }
  return fileName;
}

export async function writeMarkdownBackup(handle, captureId, text) {
  if (isDownloadBackup(handle) || !supportsDirectoryBackup()) {
    return downloadMarkdownBackup(captureId, text);
  }
  await ensureWritePermission(handle);
  const fileName = `inbox-${captureId}.md`;
  const fileHandle = await handle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return fileName;
}

// Worker follow-up never asks for permission or falls back to saveAs.
export async function writeConfiguredCaptureBackup(receipt) {
  const handle = await getBackupDirectory();
  if (!handle) return { state: "unconfigured" };
  if (isDownloadBackup(handle)) return { state: "permission", error: "请在完整收集页选择备份目录；后台不会打开保存对话框" };
  if (await handle.queryPermission({ mode: "readwrite" }) !== "granted")
    return { state: "permission", error: "备份目录需要授权，请在完整收集页重新选择目录" };
  const fileName = `inbox-${receipt.id}.md`;
  const file = await handle.getFileHandle(fileName, { create: true });
  const writer = await file.createWritable();
  try { await writer.write(receipt.text); await writer.close(); }
  catch (error) { await writer.abort().catch(() => {}); throw error; }
  return { state: "done", fileName, savedAt: Date.now() };
}
