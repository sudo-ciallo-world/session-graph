import { TASKQUAY_KEY, taskquayStatus } from "./taskquay-core.js";
import { vikunjaStatus } from "./vikunja-status.js";

const $ = id => document.getElementById(id);
const time = value => value ? new Date(value).toLocaleString() : "尚无记录";
function rows(id, values) {
  $(id).replaceChildren(...Object.entries(values).flatMap(([label, value]) => {
    const dt = document.createElement("dt"), dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value === null || value === undefined || value === "" ? "无" :
      typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
    return [dt, dd];
  }));
}
async function refresh() {
  $("refresh").disabled = true;
  try {
    const [data, stored] = await Promise.all([
      chrome.runtime.sendMessage({ type: "SG_FF_DIAGNOSTICS" }),
      chrome.storage.local.get(TASKQUAY_KEY),
    ]);
    if (!data?.ok) throw Error(data?.error || "扩展后台未响应");
    if (data.core) {
      $("status").textContent = `读取于 ${time(Date.now())}`;
      rows("sync", { "数据来源": "SG Core", "迁移": data.core.ready ? "已完成" : data.core.running ? "进行中" : "未开始",
        "改动流水号": data.core.seq, "本地待补交": data.pending });
      return;
    }
    const backend = data.backend || {}, runtime = backend.runtime || {};
    const desktop = runtime.desktop || {}, detector = runtime.guidance || {};
    const queue = stored[TASKQUAY_KEY] || {};
    const queueState = taskquayStatus({ ...queue, connected: Boolean(queue.token) });
    $("status").textContent = `读取于 ${time(Date.now())}${data.backendError ? " · " + data.backendError : ""}`;
    rows("sync", {
      "加载版本": `${data.contractVersion || "旧扩展"} / ${backend.contract_version || "后台未确认"}`,
      "配对": data.connected ? (data.disabled ? "已配对 · 同步关闭" : "已配对") : "未连接",
      "实例": data.instanceId,
      "主实例": backend.primary === undefined ? "未确认" : backend.primary ? "是" : "否",
      "Graph 聚焦": data.focus?.nodeId,
      "聚焦来源": data.focus?.source === "manual" ? "手动" : "自动",
      "后台聚焦": backend.focus?.focus_node_id,
      "浮窗任务": desktop.display_task_id,
      "执行阶段": desktop.execution_phase,
      "最近同步成功": time(data.sync.lastSuccessAt || data.lastSync),
      "同步阶段": data.sync.stage,
      "最近错误阶段": data.sync.lastErrorStage,
      "待同步 / 冲突": `${data.pending.length} / ${data.pending.filter(p => p.conflict).length}`,
      "同步错误": data.error,
      "奖励同步错误": data.rewardError,
    });
    rows("reminders", {
      "运行状态": !runtime.available ? "当前实例无本机浮窗诊断权限" : desktop.running ? "运行中" : "未运行",
      "最近检测": time(detector.checked_at),
      "阻止原因": detector.blocked_by || "无",
      "等待秒数": detector.waiting_seconds,
      "符合条件": detector.eligible,
      "冷却中": detector.cooldown,
      "候选提醒": detector.candidate,
      "实际展示": desktop.notice,
      "操作进行中": desktop.busy ? `${Math.round(desktop.action_age_seconds)} 秒` : "否",
      "最近操作": desktop.last_action,
      "操作错误": desktop.last_error,
    });
    rows("queue", {
      "TaskQuay": queueState.label,
      "最近连接成功": time(queue.lastSuccessAt),
      "Herdr 连接": queue.herdrTransport,
      "Herdr 最近观察": time(queue.herdrLastSuccessAt),
      "状态错误": queue.herdrStatusError || queue.lastError,
      "提交记录": (queue.herdrSubmissions || []).map(job => ({
        nodeId: job.nodeId, taskId: job.taskId,
        phase: vikunjaStatus(queue, job.nodeId).phase, observedAt: job.updatedAt,
      })),
    });
    $("details").textContent = JSON.stringify({
      pending: data.pending, events: backend.recent_events || [],
      actions: desktop.recent_actions || [], focus: backend.focus,
    }, null, 2);
  } catch (error) {
    $("status").textContent = error.message;
  } finally {
    $("refresh").disabled = false;
  }
}
$("refresh").addEventListener("click", refresh);
refresh();
