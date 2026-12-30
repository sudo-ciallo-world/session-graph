// 大类整理的跑法：点一下「整理」，或者这个大类回复停了一阵、又攒了新卡时自动跑一次。
// 模型用 Claude Sonnet 5.6 high（走本机登录的 Claude 订阅，claude -p），2026-12-29 和 Terra 6.1 high 用同一份求职卡比过两轮后定的。
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyTidy, checkTidy, mergeRest, tidyCards, tidyEvidence, tidyInput,
  TIDY_PROMPT, TIDY_REST_PROMPT, TIDY_REST_SCHEMA, TIDY_SCHEMA } from './project-tidy.mjs';

export const TIDY_MODEL = Object.freeze({ route: 'Claude 订阅（claude -p）', model: 'claude-sonnet-5-6', effort: 'high' });
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const CLAUDE = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');

export function runClaude({ system, schema, input }, { exe = CLAUDE, timeout = 10 * MINUTE, signal } = {}) {
  const dir = join(tmpdir(), 'sg-tidy');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${schema === TIDY_SCHEMA ? 'plan' : 'rest'}.md`);
  writeFileSync(file, system);
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--model', TIDY_MODEL.model, '--effort', TIDY_MODEL.effort, '--system-prompt-file', file, '--json-schema', JSON.stringify(schema), '--output-format', 'json'],
    { cwd: dir, windowsHide: true, timeout, signal, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', part => { out += part; });
    child.stderr.setEncoding('utf8').on('data', part => { err = (err + part).slice(-400); });
    child.once('error', reject);
    child.once('close', code => {
      try {
        const value = JSON.parse(out);
        if (value.is_error || code) throw new Error(String(value.result ?? '').slice(0, 200) || `退出码 ${code}`);
        const plan = value.structured_output ?? JSON.parse(value.result.trim().replace(/^```json|```$/g, ''));
        resolve({ plan, usage: value.usage });
      } catch (error) { reject(Object.assign(new Error(`Claude 没给出可用的整理结果：${out ? error.message : err || `退出码 ${code}`}`), { code: 'TIDY_MODEL_FAILED' })); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export function makeTidyJobs({ store, ledger, run = runClaude, onEvent = () => {}, onError = () => {} }) {
  const jobs = new Map(), abort = new AbortController();
  const lastOf = root => store.row('meta', `tidy:last:${root}`)?.data ?? null;
  let timer;

  async function plan(root) {
    const view = tidyCards(store, root);
    if (!view) throw Object.assign(new Error('project_not_found'), { status: 404 });
    const evidence = tidyEvidence(store, root, view.cards, { ledger, now: store.clock() });
    const input = tidyInput(view, evidence, store.clock());
    let { plan: raw, usage } = await run({ system: TIDY_PROMPT, schema: TIDY_SCHEMA, input }, { signal: abort.signal });
    let checked = checkTidy(view, evidence, raw, store.clock());
    if (checked.lines.length && checked.left.length) {
      // 漏掉的卡再问一次；还不行就留在原处。
      const missing = new Set(checked.left.map(card => card.key));
      const rest = await run({ system: TIDY_REST_PROMPT, schema: TIDY_REST_SCHEMA, input: { plan: raw.lines.map((line, i) => ({ n: i + 1, title: line.title, lane: line.lane })),
        missing: input.cards.filter(card => missing.has(card.key)), evidence: input.evidence } }, { signal: abort.signal }).catch(error => (onError(error), null));
      if (rest) { raw = mergeRest(raw, rest.plan.rows); checked = checkTidy(view, evidence, raw, store.clock()); }
    }
    return { view, evidence, raw, checked, usage };
  }

  /** 模型跑的两分钟里卡可能变了：做完的、并走的不再动，新开的对话重新认。 */
  function commit(root, { view, evidence, raw }) {
    const now = new Map((tidyCards(store, root)?.cards ?? []).map(card => [card.id, card]));
    const cards = view.cards.filter(card => now.has(card.id)).map(card => ({ ...now.get(card.id), key: card.key }));
    const checked = checkTidy({ ...view, cards }, evidence, raw, store.clock());
    if (!checked.ok) throw Object.assign(new Error(checked.notes.join('；')), { code: 'TIDY_REJECTED' });
    return applyTidy(store, root, checked, { model: TIDY_MODEL.model });
  }

  function start(root, { reason = 'manual' } = {}) {
    const old = jobs.get(root);
    if (old?.state === 'running') return old;
    const job = { state: 'running', startedAt: store.clock(), reason };
    jobs.set(root, job);
    job.done = plan(root).then(result => {
      const { counts, group } = commit(root, result);
      Object.assign(job, { state: 'done', endedAt: store.clock(), counts, group });
      onEvent({ event: 'project-tidy', root, reason, ms: job.endedAt - job.startedAt, ...counts,
        output: result.usage?.output_tokens, input: (result.usage?.input_tokens ?? 0) + (result.usage?.cache_creation_input_tokens ?? 0) });
    }).catch(error => {
      Object.assign(job, { state: 'failed', endedAt: store.clock(), error: String(error.message).slice(0, 200) });
      onError(error);
    });
    return job;
  }

  function status(root) {
    const { done, ...job } = jobs.get(root) ?? { state: 'idle' }, last = lastOf(root);
    return { root, ...job, model: TIDY_MODEL, last: last && { at: last.at, group: last.group, counts: last.counts, done: last.done, drop: last.drop } };
  }

  function undo(root) {
    const last = lastOf(root);
    return last ? store.undoGroup(last.group) : null;
  }

  /** 只对他整理过的大类自动跑：安静 15 分钟、离上次 6 小时以上，且攒了 4 张新卡或隔了一天。 */
  function due(root, now = store.clock()) {
    const last = lastOf(root), job = jobs.get(root);
    if (!last || job?.state === 'running' || now - last.at < 6 * HOUR || job?.state === 'failed' && now - job.endedAt < 6 * HOUR) return false;
    store.tree();
    const { nodes } = store.visibleTree;
    const within = id => { for (let at = id, n = 0; at && n < 80; n++) { if (at === root) return true; at = nodes.get(at)?.data.parentId; } return false; };
    const latest = store.db.prepare(`SELECT node, max(json_extract(data,'$.latestReplyAt')) AS at FROM sessions
      WHERE deleted=0 AND node IS NOT NULL AND json_extract(data,'$.latestReplyAt')>? GROUP BY node`).all(last.at)
      .filter(row => within(row.node)).reduce((max, row) => Math.max(max, row.at), 0);
    if (!latest || now - latest < 15 * MINUTE) return false;
    if (now - last.at >= 24 * HOUR) return true;
    return tidyCards(store, root).cards.filter(card => card.type !== 'Project' && !store.row('nodes', card.id)?.data?.tidy).length >= 4;
  }
  function sweep() {
    for (const { id } of store.db.prepare(`SELECT substr(id,11) AS id FROM meta WHERE deleted=0 AND id>='tidy:last:' AND id<'tidy:last;'`).all())
      if (due(id)) { start(id, { reason: 'auto' }); break; }
  }
  return { start, status, undo, due, sweep, plan, commit,
    listen() { timer ??= setInterval(() => { try { sweep(); } catch (error) { onError(error); } }, 10 * MINUTE); timer.unref(); },
    close() { clearInterval(timer); abort.abort(); return Promise.allSettled([...jobs.values()].map(job => job.done)); } };
}
