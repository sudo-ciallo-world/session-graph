// The execution inventory is independent of canvas visibility/acceptance.
import { manualCompletionAt } from "./completion-core.js";

export function agentQueueRows(graph, submissions = []) {
  const sessions = Object.values(graph?.agentSessions || {});
  const represented = new Set();
  const rows = submissions.map(job => {
    const session = sessions.find(s => job.sessionId ? s.sessionId === job.sessionId :
      job.paneId && s.paneId === job.paneId && s.open !== false);
    if (session) represented.add(session.id);
    const nodeId = graph?.nodes?.[job.nodeId] ? job.nodeId : graph?.bindings?.[session?.id]?.taskId;
    const accepted = graph?.nodes?.[nodeId]?.user?.accepted;
    const manualCompletedAt = job.manualCompletedAt || manualCompletionAt(graph, nodeId);
    return { ...job, nodeId, session, graphAccepted: Boolean(accepted), manualCompletedAt,
      phase: manualCompletedAt ? "manual_completed" :
        accepted && (job.sessionClosed || session?.open === false) ? "accepted" : job.phase };
  });
  for (const session of sessions) {
    if (represented.has(session.id) || session.hasTask === false) continue;
    const nodeId = graph?.bindings?.[session.id]?.taskId;
    const accepted = graph?.nodes?.[nodeId]?.user?.accepted;
    const manualCompletedAt = manualCompletionAt(graph, nodeId);
    rows.push({ id: session.id, nodeId, title: session.title || "未命名 Agent 任务", session, native: true, manualCompletedAt,
      graphAccepted: Boolean(accepted), createdAt: session.observedAt || 0,
      phase: manualCompletedAt ? "manual_completed" : session.open === false ? accepted ? "accepted" : "closed" :
        session.dormant ? "dormant" : session.state === "working" ? "running" :
        session.state === "blocked" ? "waiting_input" :
        ["idle", "done"].includes(session.state) ? "completed" : "unknown" });
  }
  return rows;
}
