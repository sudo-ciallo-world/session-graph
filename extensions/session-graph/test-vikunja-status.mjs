import test from "node:test";
import assert from "node:assert/strict";
import { vikunjaStatus } from "./vikunja-status.js";
const now = Date.parse("2026-10-04T15:00:00Z");
const fixture = phase => ({
  transport: "online", lastCheckedAt: new Date(now).toISOString(),
  herdrSubmissions: [{ nodeId: "a", taskId: 13, phase,
    panelUrl: "http://127.0.0.1:3456/projects/2/9",
    createdAt: "2026-10-04T14:56:29Z",
    result: "[VHR] NEEDS_REVIEW · execute\nHerdr: w22 / t9 / p9\nqueue 内未找到 Nightlock 实现\n<!-- vhr:test -->" }],
});
test("Vikunja cards distinguish queue, execution and review, preserving Graph state", () => {
  for (const [phase, label] of [["queued", "排队中"], ["running", "执行中"], ["needs_review", "需要核对"], ["completed", "成果待验收"]]) {
    const cfg = fixture(phase), before = structuredClone(cfg);
    const status = vikunjaStatus(cfg, "a", now);
    assert.equal(status.label, label);
    assert.equal(status.taskLabel, "Vikunja #13");
    assert.equal(vikunjaStatus(cfg, "unsubmitted", now), null);
    assert.deepEqual(cfg, before);
  }
  assert.equal(vikunjaStatus(fixture("needs_review"), "a", now).reason, "queue 内未找到 Nightlock 实现");
});
test("stale or failed status polls never keep claiming current execution", () => {
  const cfg = fixture("running");
  assert.equal(vikunjaStatus(cfg, "a", now + 76000).phase, "stale");
  cfg.herdrStatusError = "offline";
  assert.equal(vikunjaStatus(cfg, "a", now).label, "状态待刷新");
});
test("receipts use the newest submission and only trusted local queue links", () => {
  const cfg = fixture("completed");
  cfg.herdrSubmissions.push({ nodeId: "a", phase: "queued", taskId: 14,
    createdAt: "2026-10-04T14:59:00Z", panelUrl: "javascript:alert(1)" });
  const status = vikunjaStatus(cfg, "a", now);
  assert.equal(status.taskLabel, "Vikunja #14");
  assert.equal(status.panelUrl, "");
});
