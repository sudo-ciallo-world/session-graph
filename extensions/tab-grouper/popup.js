const $ = id => document.getElementById(id);

const VIA = { ai: 'AI', rule: '规则', jev: 'JEV', 'jev-unsure': 'JEV 拿不准', error: '出错' };
const ACTION = { moved: '移入', created: '新建组', already: '已在组里', left: '没动', closed: '标签已关', pinned: '固定标签', failed: '移动失败' };
const DOT = { grey:'#80868b', blue:'#1a73e8', red:'#d93025', yellow:'#f9ab00', green:'#188038', pink:'#d01884', purple:'#a142f4', cyan:'#007b83', orange:'#fa903e' };

function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  return `${Math.round(s / 3600)} 小时前`;
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

async function renderLog() {
  const { log = [] } = await chrome.storage.local.get('log');
  const list = $('log');
  list.replaceChildren();
  if (!log.length) { list.append(el('div', 'empty', '还没有判断记录。新开一个标签试试。')); return; }
  for (const e of log) {
    const li = el('li');
    li.append(el('div', 't', e.title || e.host || '(无标题)'));
    const m = el('div', 'm');
    if (e.group) {
      const g = el('span', 'g', e.group);
      if (DOT[e.color]) g.style.color = DOT[e.color];
      m.append(g, ` · ${ACTION[e.action] || e.action}${e.reason ? `（${e.reason}）` : ''}`);
    } else {
      m.append(el('span', e.via === 'error' ? 'err' : 'left', e.via === 'error' ? (e.reason || '出错') : (e.reason || '不分组')));
    }
    const conf = typeof e.confidence === 'number' && !['rule', 'ai'].includes(e.via) ? ` ${Math.round(e.confidence * 100)}%` : '';
    m.append(` · ${VIA[e.via] || e.via}${conf} · ${ago(e.at)}`);
    li.append(m);
    if (Object.hasOwn(e, 'category')) {
      const c = e.category;
      const t = e.task;
      const category = c ? `${c.name}${c.via === 'jev' ? ` ${Math.round(c.confidence * 100)}%` : ''}`
        : e.reason === '纯工具，排除' ? '已排除' : e.group === '本地管理面板' ? '本地管理面板' : '未识别';
      const task = t?.name ? `${t.name} ${Math.round(t.confidence * 100)}%${t.matched ? '' : '（未达 70%）'}`
        : c ? '无匹配' : '不适用';
      li.append(el('div', 'm', `细类：${category} / 任务：${task}`));
    }
    list.append(li);
  }
}

async function renderRules() {
  const { rules = [] } = await chrome.storage.local.get('rules');
  const list = $('rules');
  list.replaceChildren();
  if (!rules.length) { list.append(el('div', 'empty', '还没有。上面写一条并勾「以后都按这条来」。')); return; }
  rules.forEach((r, i) => {
    const li = el('li');
    const del = el('button', null, '删除');
    del.addEventListener('click', async () => {
      const { rules: cur = [] } = await chrome.storage.local.get('rules');
      cur.splice(i, 1);
      await chrome.storage.local.set({ rules: cur });
    });
    li.append(el('span', null, r.text), del);
    list.append(li);
  });
}

// 勾了「以后都按这条来」就先存下，再把这次的文字当作本次额外要求发出去（存下的会自动带上，不重复发）。
async function takeInstruction() {
  const text = $('text').value.trim();
  if (!text) return '';
  if (!$('keep').checked) return text;
  const { rules = [] } = await chrome.storage.local.get('rules');
  if (!rules.some(r => r.text === text)) rules.push({ text, at: Date.now() });
  await chrome.storage.local.set({ rules });
  $('text').value = '';
  $('keep').checked = false;
  return '';
}

async function run(btn, label, message) {
  const buttons = [$('regroup'), $('sort')];
  buttons.forEach(b => { b.disabled = true; });
  btn.textContent = 'AI 分组中…';
  $('result').textContent = '';
  const r = await chrome.runtime.sendMessage({ ...message, instruction: await takeInstruction() });
  btn.textContent = label;
  buttons.forEach(b => { b.disabled = false; });
  $('result').textContent = r?.error ? `出错，没有改动：${r.error}`
    : message.type === 'regroup-all'
      ? `看了 ${r.total} 个标签，分成 ${r.groups} 组${r.partial ? `（${r.partial}）` : ''}`
      : `看了 ${r.total} 个，移动了 ${r.moved} 个`;
  renderLog();
}

async function checkBackend() {
  const s = $('status');
  try {
    const res = await fetch('http://127.0.0.1:3210/api/tab-group/hints', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const n = (data.hints || []).length;
    s.replaceChildren('后端 ', el('b', 'ok', '正常'), ` · AI 自己分组，参考 ${n} 个高/中优先级任务`);
  } catch (err) {
    s.replaceChildren('后端 ', el('b', 'bad', '连不上'), ' · 只有本地页面会自动分组');
  }
}

(async () => {
  const { enabled = true } = await chrome.storage.local.get('enabled');
  $('enabled').checked = enabled;
  $('enabled').addEventListener('change', e => chrome.storage.local.set({ enabled: e.target.checked }));
  $('regroup').addEventListener('click', () => run($('regroup'), '全部重新分组', { type: 'regroup-all' }));
  $('sort').addEventListener('click', async () => {
    const win = await chrome.windows.getCurrent();
    run($('sort'), '只整理没分组的', { type: 'sort-window', windowId: win.id });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.log) renderLog();
    if (changes.rules) renderRules();
  });
  renderLog();
  renderRules();
  checkBackend();
})();
