# Session Graph

[English](README.md) | 简体中文

把开着的 ChatGPT、Claude 和 Gemini 聊天归成一棵任务树，回来一看就知道接着做什么。

**[在线试玩](https://sudo-ciallo-world.github.io/session-graph/demo/?lang=zh)**（免安装，内置 24 个示例聊天） · [工作原理](#它是怎么工作的) · [数据与隐私](#数据与隐私) · [现状与计划](#现状与计划) · [限制](#限制)

![24 个聊天飞进一棵任务树，打开一个有 13 个分支的任务，只亮一张卡，鼠标点了验收，下一张补上来](docs/next-step.zh-CN.gif)

> [!NOTE]
> 目前是作者自用的一套，只在 Windows 加一个 Chromium 浏览器上用过。想先看效果，直接点上面的在线试玩；要装到自己电脑上，看[在 Windows 上安装](#在-windows-上安装)，装之前先读[限制](#限制)。

## 它是怎么工作的

同时开着一堆 ChatGPT、Claude 和 Gemini 聊天时，切走一会儿再回来，很容易分不清哪些已经答完，也忘了答完后本来要接着做什么。

Session Graph 由一个浏览器扩展和一个本地服务组成，把零散的聊天理成一棵任务树：

- **自动读取与归类**：扩展读取 ChatGPT、Claude 和 Gemini 网页上已经写完的回复，交给**你自己配置的模型**判断属于哪个任务，再把其中的任务、问题、结论和下一步做成卡片。
- **双击直达原回复**：双击任意一张卡，会打开原来的聊天网页，并滚动到这张卡对应的那条回复。

## 你拖过的位置，AI 挪不走

![把一张卡拖进另一个任务，模型随后改了标题，还想把它放回原处。新标题被接受，挪动被拒绝](docs/drag.zh-CN.gif)

使用过程中，AI 会持续更新这棵树，把新回复挂进对应任务、更新标题，但不会覆盖你的手动决定：

- 你自己拖过的位置，AI 挪不走。
- 只有你能关掉任务，AI 最多建议「做完了」。

实现机制见[手动改动怎么不被覆盖](#手动改动怎么不被覆盖)。

## 数据与隐私

- **存在本地**：任务树和扩展读到的回复，都保存在你自己电脑上的 SQLite 文件里。
- **分类要用你指定的模型**：为了归类，回复里的文字会发送给你自己配置的那个模型。

## 现状与计划

- **长期自用**：2026 年 8 月起每天使用。截至 12 月 24 日，树里约有 **2.6 万张卡**，来自 **1,600 多个会话**。
- **后续计划**：接入 **Agent**。这部分作者已在日常自用，但架构是照个人环境搭的，需要先调整才能开源。

## 本地运行

只看效果的话，装好 Node.js 24 就能跑，不用装依赖，用的是编好的示例数据：

```sh
node examples/task-tree.mjs
```

### 在 Windows 上安装

任务树存在本地服务里，只装浏览器扩展跑不起来，所以安装包里两样都有。

1. 下载 [Session-Graph-Windows.zip](https://github.com/sudo-ciallo-world/session-graph/releases/latest/download/Session-Graph-Windows.zip) 并解压，在解压出来的文件夹里打开 PowerShell，运行：

   ```powershell
   .\install.cmd
   ```

   不需要管理员权限。电脑上没有 Node.js 24 时，会自动下载一份只给它自己用的。
2. 用 Chrome 138 或更新的 Chromium 浏览器打开 `chrome://extensions`，打开「开发者模式」，点「加载已解压的扩展程序」，选安装命令最后打印的 `Extension folder`。
3. 默认只读一个本地示例页。要读 ChatGPT、Claude 和 Gemini，并让模型归类，按[安装说明](windows/README.zh-CN.md)填上自己的模型接口。

安装包里的归类是简化版：每条回复生成一张卡，放在对应任务下面。整棵树重整、排优先级这些功能的代码在仓库里，要自己写配置才能启用。卸载用 `.\install.cmd uninstall`，会连数据一起删。

## 限制

- 只在 Windows 上跑过，安装脚本也只有 Windows 版，其他系统没试过；目前只有作者一个人、在一个浏览器上用。
- 读终端 Agent（Claude Code、Codex）的部分还没开源，下面结构图里画了它的位置，代码不在仓库里。
- 配套的电脑悬浮窗和专注应用（日程、电脑活动、提醒）是另一个 Python 程序，私人内容多，不公开。

## 代码结构

![结构图：扩展读网页聊天，把写完的回复交给本地服务，任务树、侧栏和其他界面都从本地服务读数据](docs/architecture.zh-CN.svg)

- [extensions/session-graph](extensions/session-graph)：主扩展（JavaScript，Manifest V3），抓网页上写完的回复，展示任务树和侧栏，任务图引擎也在这里。
- [server](server)：本地服务，只有它能修改任务图。负责存数据、排优先级、调模型，推送时只发变化的部分。直接用 Node.js 自带的 SQLite，没有第三方依赖。
- [extensions/tab-grouper](extensions/tab-grouper)：把新开的标签页自动收进对应任务的标签组。
- [extensions/tab-activator](extensions/tab-activator)：要打开的网页如果已经开着就直接切过去，不再新开一个。

想看代码可以从 [storage-journal-recovery.test.mjs](server/test/storage-journal-recovery.test.mjs) 入手。文件名里见到的 `FocusFlow` 是专注应用的旧名。

## 手动改动怎么不被覆盖

每张卡同时存三份数据：来源原文、模型判断结果，以及手动改过的值。展示时优先取手动值，模型更新也只能写没被手动动过的字段。

手动移动会记下选定的上级和位置。整棵树重整时，只要模型的结果要合并或拆开这些受保护的部分，整批都不采用；如果模型计算期间树已经变了，那次结果同样作废。模型对完成状态也只能给建议，关闭任务必须人来点。

相关代码在 [graph-core.js](extensions/session-graph/graph-core.js)、[priority-core.js](extensions/session-graph/priority-core.js) 和 [reorganization-safety.js](extensions/session-graph/reorganization-safety.js)，测试见 [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs)，可跑的例子是 `node examples/manual-move.mjs`。

## 存储与恢复

写操作都带编号，重发时直接返回上次的回执；每行记录都有版本号，拿旧版本来改会被拒绝。每笔事务还会多写一份到第二块硬盘的当天日志，用快照配合日志可以通过 [restore.mjs](server/restore.mjs) 恢复到任意时刻。

强杀进程恢复用 `node examples/crash-recovery.mjs` 测过：进程被强杀前确认了 201 条，重启后读回的还是 201 条。真断电没测过。

```text
confirmed before the kill: 201
still there after reopening: 201
```

## 出过的四次故障

- 扩展跑一阵就会内存溢出崩溃。起初以为写得太勤，减了三轮都没好转，最后查出是改一个字也会重写整张图（压缩后 5.8 MB，每 7 到 60 秒一次）。改成只写当前任务后，4 分钟里只剩一次整图写入。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-09-extension-out-of-memory-storage-fanout.md)
- 之前同步一轮要 4.7 秒，因为几千次依赖查询每次都在从头扫约 1.4 万条连线。改成每轮开头建一次索引后降到 0.4 秒，新旧输出逐字节一致。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-dependency-scan-and-state-fingerprint.md)
- 有约 2,000 次模型调用拿回半截 JSON，之前报的都是解析错误。原因是 Gemini 会把思考 token 算进输出上限，而当时只设了 2,400 或 7,000。上限提到至少 65,536，遇到截断也改成直接报截断。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-thinking-tokens-truncated-json.md)
- 抓取停了六天没有报错，起初以为聊天网站改版，实际是浏览器把扩展的网站权限切成了「点击时运行」，脚本根本没运行。重新授权后补回 59 条，现在缺权限会提示。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-25-extension-capture-off-for-6-days.md)

## 测试

```sh
npm test
```

仓库里有 700 多个测试，全部用合成数据，每次推送都会自动跑一遍。另有约 20 个测试没放出来，因为要读作者本机数据，或者还在按旧行为校验。

## 作者与许可

Session Graph 的想法、需求、架构和排错都由作者完成；代码大部分由 AI 编程 Agent 写，一段代码留不留，看作者日常用下来行不行。

采用 [MIT 许可](LICENSE)。
