# 悬浮窗与 Session Graph 卡顿复查

2026-12-25，柏林时间。原始结果和测量脚本在 pomodoro 的 `.smooth-local`，以下命令从 pomodoro 根目录运行。`p=.venv/Scripts/python.exe`，`export PYTHONPATH="$PWD/src" PYTHONUTF8=1`。时间单位为毫秒。每组三个数依次为 P50、P95、最大值，取排序后第 13、24、25 项。

## 按影响排序的证据

1. **依赖扫描占住 SQLite 唯一的写入位置**。旧版 `project_dependencies` 先 `BEGIN IMMEDIATE`，再从 2,815 条任务的 JSON 中筛前置关系。副本中人为把同一条扫描阻塞 6.5 秒，5 个写线程各提交 10 次，旧版只成功 45 次，新版 50 次全部成功。现将扫描提前，拿到写锁再用同一连接的 `data_version` 核对。如期间有人提交，放弃旧清单并重读，连续 3 次冲突交回原来的同步重试逻辑。没有加长超时，也没有改表。
2. **打开任务选择器逐卡查来源**。`node .smooth-local/live.mjs` 的旧版热读有 7,235 次 `SELECT data FROM meta WHERE id=?`，合计 306.63 毫秒。现在仅缓存每个可见节点的来源会话 ID，来源变化或卡片移出时失效，每次仍按当前会话开关判断。热读重复查询降到 0。
3. **侧栏同一次刷新重复检查大优先级记录并移动卡片**。旧版热读检查优先级版本 20 次、合计 59.05 毫秒。新版复用同一提交序号的结果，事务内仍读当前数据。侧栏整批刷新后只更新一次计数和顺序。任务树推送在 60 毫秒内合并，内容相同不替换树对象，手动刷新仍立即执行。
4. **重复读取历史记录和不可见页面刷新**。`pre2-snapshot.log` 记录一次快照读两轮运动记录、800 次日期换算。现在按原始记录内容缓存解析结果，仍查最新记录、实时判定当天状态。`py-spy record --pid 34708 --duration 65 --rate 12 --nonblocking --format raw -o .smooth-local/idle-8767.txt` 有 179 样本、0 错误，看到状态请求在读目标历史。8767 的 `healthz` 中浏览器 `/api/state` 与 `/api/reward-policy` 各 441 次。页面原来隐藏也每 5 秒发起请求。`node .smooth-local/dashboard-check.mjs` 输出 `PASS hidden=0 return=1 overlapping=0 next=1`。未确认当时有多少隐藏标签页。
5. **机器负载和测试传输也有长尾**。旧版采样整机 96.6% 时，游戏进程占单核 80.29%，PowerShell 占单核 57.62%，桌面合成进程占单核 47.39%。高负载测试中后台页面跟副本之间的传输和调度会超过一秒，无法仅凭后端耗时认定桌面已经达标。

## 时间对照

### 同一只读数据，交替执行新旧核心

`node .smooth-local/paired.mjs`，同一 SQLite 只读事务、固定时间，交替顺序，预热一轮后各 25 次，整机 CPU 64.55%。每轮比对序列化结果，100 组全部一致。包含生成 JSON 的时间，不含 HTTP。生产启动会先构建树。单独从空缓存首次调用 `/overlay` 旧版 1,286.2，新版 1,900.2，未纳入热读。

|项目|改前|改后|
|---|---|---|
|`/overlay`|52.68 / 90.56 / 137.84|44.42 / 74.39 / 76.11|
|`/sidebar`|50.46 / 93.71 / 106.22|20.28 / 29.61 / 37.79|
|`/task-choices`|164.06 / 288.00 / 503.16|40.74 / 68.01 / 79.13|
|任务树数据|18.62 / 29.72 / 54.94|9.37 / 15.33 / 22.48|

### 9222 后台页，加载真实构建产物

`$p .smooth-local/ui.py 25 old` 和 `$p .smooth-local/ui.py 25 new`。每项 25 次，整机 50.9% / 42.6%。使用同一尺寸、同一任务树夹具、预热树的核心只读实现和 7 张侧栏卡，扩展消息及 WebView 桥用测试适配器。终点是页面元素更新且完成布局，不含显示器出帧。首轮新版发现批处理时读取空元素，修复后整组重跑。

|项目|改前|改后|
|---|---|---|
|展开已载入的任务树|7.5 / 29.0 / 29.8|6.0 / 13.8 / 17.8|
|点更换主任务到出现输入框|8.8 / 35.7 / 48.3|7.1 / 15.0 / 31.1|
|任务列表可选|207.9 / 641.5 / 676.7|58.6 / 104.6 / 511.4|
|侧栏刷新到布局完成|49.6 / 96.6 / 218.6|23.4 / 42.3 / 151.6|

### 9222 实际点选测试卡，后端只写副本

`$p .smooth-local/snapshot.py old click 25` 和 `$p .smooth-local/snapshot.py new click 25`。同一份副本、两张测试卡交替选择，固定模拟白天，禁用外部写入和自动规划。通过 9222 的页面绑定传递操作和状态，各 25 次。整机 97.4% / 85.2%。

|项目|改前|改后|
|---|---|---|
|按钮变为处理中|12.3 / 78.5 / 78.7|9.4 / 21.1 / 23.9|
|点击到新任务名可见|221.3 / 960.9 / 1140.9|163.5 / 750.9 / 1494.1|
|其中副本业务处理及生成界面数据|191.99 / 348.14 / 354.85|142.45 / 197.49 / 271.30|
|测试页面消息传输及调度|10.87 / 505.86 / 904.35|9.13 / 420.53 / 1155.88|
|收到结果到页面布局完成|10.9 / 39.1 / 65.8|8.4 / 63.5 / 146.8|

点击反馈通过。高负载切任务总时间未过 300 毫秒。各阶段分位数不能相加。早期采用本地 HTTP 模拟消息的独立试跑中，新版整机 83.9% 时 25 次切换 P95 2,751.1 毫秒、反馈最大 110.1 毫秒，另一次整机 95% 时第 27 次出现页面等待超时。两种测试通道都不是 Windows 原生桥。

### 线上接口

`$p .smooth-local/probe.py pre 25` 和 `$p .smooth-local/probe.py post 25`，每轮依次读三项，间隔 280 毫秒，整机 CPU 93.2% / 44.4%。第二轮只有 8789 进程已更换，8767 仍为旧版。负载和数据量变化，不能把差异全部归于代码。

|线上入口|基线|第二轮|
|---|---|---|
|悬浮窗 `surface-state`|77.22 / 87.41 / 87.72|44.92 / 75.48 / 111.54|
|核心 `/overlay`|151.80 / 494.90 / 1990.77|47.12 / 66.74 / 146.22|
|核心 `/sidebar`|137.94 / 413.42 / 433.53|23.03 / 53.95 / 107.02|

## 锁、历史重启和回归

- `$p .smooth-local/locks.py pre` 在改前执行，`$p .smooth-local/locks.py post` 在改后执行。`scan in transaction True → False`，`committed 45 → 50`，`database is locked 5 → 0`，写入耗时 `21.42 / 5552.32 / 5602.94 → 28.27 / 179.48 / 214.68`，扫描线程均无错误。
- 将 `.port-dashboard-logs/session-graph-desktop.log` 按 `Started server process` 分段。65776、18400、34708 启动前累计 `database is locked` 都是 183，`timed out` 都是 51。报错栈是等锁方，没有历史持锁方证据。可重现的是一条锁竞争路径，无法据此解释历史全部错误。
- 2026-12-24 23:42:35 和 2026-12-25 00:01:41 可见性日志都出现 `no_task` 后转为 `meeting_pause`。18400 启动前有 `WebView2 host exited`，未找到看门狗退出行。旧会话 `91668f45` 在 00:01:21 先报告服务不可达，00:05:03 明确执行重启，34708 创建于 00:05:09。最后一次可归于部署，之前两次的退出原因未证实。
- `$p .smooth-local/tests.py pre` 和 `$p .smooth-local/tests.py post` 均为 `430 passed, 23 failed, 1 deselected`，比较两份日志中 `FAILED` 的完整测试名，新增 0。仅覆盖相关子集，未使用约 82 个旧失败作为基线。`$p .smooth-local/tests.py pre core` 和 `post core` 为 185 成功、1 失败、1 超时取消 → 187 成功、1 旧失败、0 取消。旧失败为主备用额度切换适配器。核心单进程串行，排除会自行启动外部进程的测试。
- `$p .smooth-local/isolated.py tests/test_main_pick_20261224.py tests/test_smooth_20261225.py` 输出 `9 passed`。用 12 月 24 日备份差异复查。完成另一张计划卡会把手选的 `thesis 1` 换为 `other 0`。临时任务计时中完成原主任务会丢失 `attempt_id`。新增两例改前均失败，现均通过。保留真正完成当前主任务时原有的衔接规则。
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.overlay.json` 和 `node node_modules/vite/bin/vite.js build --config vite.overlay.config.ts --outDir <临时目录>` 均退出 0。手机与桌面共用产物，`main_pick` 已在转发白名单。

## 当前运行证据

`$p .smooth-local/probe.py cpu 70 32220`，01:29:03 至 01:30:13，70.125 秒，整机 59.7%。单核百分比为进程用户时间加内核时间的增量除以墙钟时间。8767 为 4.724%，8768 为 0.490%，8789 为 0.980%，悬浮窗宿主 0.201%、连 WebView2 合计 2.095%。9222 扩展后台渲染进程 32220 为 0.067%，前后两次 `node .smooth-local/worker.mjs` 识别到同一进程。未涵盖主浏览器侧栏。

- 8789 进程从 66836 变为 74408，01:24:54 从 `X:\projects\research-build\sg-core\server.mjs` 启动，晚于三个修改模块。未由本次操作触发，未取得进程内模块哈希。
- 8768 静态文件逐字节回读通过。`/record/` 的 SHA-256 前 14 位 `936958c7158d6e`，`/record/assets/index-Dd4_F1ia.js` 为 `18bad48d5eee6b`，`/record/sw.js` 为 `3e997a6c23c0f8`。无法由此证明手机已刷新。
- 01:41:02 只读检查，主任务暂停 27 秒、副任务暂停 2,862 秒，冥想 `running` 14.079 秒，`practice_focus.watching=1`。重启恢复会把它暂停。此时尚未重启 8767 或 8768。

## 改动行数

对比本次编辑前副本，排除并发修改及测量脚本。`+` 为新增，`−` 为删除。

|文件|新增 / 删除|
|---|---|
|`src/focusflow_web/session_graph.py`|+21 / −5|
|`src/focusflow_web/daily_routines.py`|+15 / −6|
|`src/focusflow_web/focus_loop.py`|+10 / −1|
|`web/desktop-overlay/taskTree.ts`|+13 / −4|
|`src/focusflow_web/recorder_web/sw.js`|+1 / −1|
|`tests/test_smooth_20261225.py`|+29 / −0|
|`sg-core/store.mjs`|+16 / −7|
|`sg-core/task-tree.mjs`|+16 / −5|
|`sg-core/visible-tree.mjs`|+4 / −0|
|`sg-core/test/task-tree.test.mjs`|+18 / −0|
|`ChatGPT-Session-Graph/core-sidepanel.js`|+27 / −6|

构建产物为 `desktop_web_assets/index.html` 替换一行脚本引用、新增 `assets/index-Dd4_F1ia.js` 468,736 字节，保留旧脚本，CSS 未变。

## 顺手修了什么

隐藏的状态页停止 5 秒轮询，回到页面补刷，避免前一次没结束又发起相同轮询。给来源缓存补了空列表覆盖、删除、会话关闭回归。任务树连续变更合并时仍保留失败重试。
