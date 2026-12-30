# Session Graph

[English](README.md) | 简体中文

把开着的 ChatGPT 和 Claude 聊天归成一棵任务树，回来一看就知道接着做什么。

**[在线试玩](https://sudo-ciallo-world.github.io/session-graph/demo/?lang=zh)**（免安装，内置 12 个示例聊天） · [工作原理](#它是怎么工作的) · [数据与隐私](#数据与隐私) · [现状与计划](#现状与计划) · [限制](#限制)

![12 个聊天飞进一棵任务树，只亮一张卡，鼠标点了验收，下一张补上来](docs/next-step.zh-CN.gif)

> [!NOTE]
> 目前是作者自用的一套，**暂不支持一键安装**，只在 Windows 加一个 Chromium 浏览器上用过。想先看效果，直接点上面的在线试玩；准备在本地部署，请先读[限制](#限制)。

## 它是怎么工作的

同时开着一堆 ChatGPT 和 Claude 聊天时，切走一会儿再回来，很容易分不清哪些已经答完，也忘了答完后本来要接着做什么。

Session Graph 由一个浏览器扩展和一个本地服务组成，把零散的聊天理成一棵任务树：

- **自动读取与归类**：扩展读取 ChatGPT 和 Claude 网页上已经写完的回复，交给**你自己配置的模型**判断属于哪个任务，再把其中的任务、问题、结论和下一步做成卡片。
- **双击直达原回复**：双击任意一张卡，会打开原来的聊天网页，并滚动到这张卡对应的那条回复。

## 你拖过的位置，AI 挪不走

![把一张卡拖进另一个任务，模型随后改了标题，还想把它放回原处。新标题被接受，挪动被拒绝](docs/drag.zh-CN.gif)

使用过程中，AI 会持续更新这棵树，把新回复挂进对应任务、更新标题，但不会覆盖你的手动决定：

- 你自己拖过的位置，AI 挪不走。
- 只有你能关掉任务，AI 最多建议「做完了」。

实现机制见[怎么保证手动改的不被覆盖](#怎么保证手动改的不被覆盖)。

## 数据与隐私

- **存在本地**：任务树和扩展读到的回复，都保存在你自己电脑上的 SQLite 文件里。
- **分类要用你指定的模型**：为了归类，回复里的文字会发送给你自己配置的那个模型。

## 现状与计划

- **长期自用**：2026 年 8 月起每天使用。截至 12 月 24 日，树里约有 **2.6 万张卡**，来自 **1,600 多个会话**。
- **后续计划**：接入 **Agent**。这部分作者已在日常自用，但架构是照个人环境搭的，需要先调整才能开源。

## 各部分怎么配合

![整体结构图](docs/architecture.zh-CN.svg)

图里读终端 Agent 的那部分还没有开源，现在能用的是浏览器这条路。

| 文件夹 | 做什么 | 用什么写的 |
| --- | --- | --- |
| [extensions/session-graph](extensions/session-graph) | 抓取 ChatGPT 和 Claude 写完的回复，显示任务树和侧栏。任务图引擎也在这里 | JavaScript，Manifest V3 |
| [server](server) | 任务图的唯一主人：存储、排优先级、调模型、只发改动的部分 | Node.js、SQLite，零依赖 |
| [extensions/tab-grouper](extensions/tab-grouper) | 新开的标签自动放进所属任务的分组 | JavaScript |
| [extensions/tab-activator](extensions/tab-activator) | 标签已经开着就切过去，不重复打开 | JavaScript |

这些以前是分开的仓库。核心服务和扩展用的是同一批模块，单独拿出来哪个都跑不起来，所以 2026 年 12 月合到了一起。

电脑悬浮窗和它背后的专注应用（日程、电脑活动、提醒）是另一个 Python 程序，里面有很多私人内容，所以不公开。它这样使用任务图：

![悬浮窗和专注应用怎么用任务图](docs/focus-app.zh-CN.svg)

## 怎么保证手动改的不被覆盖

每张卡有三层：来源原文、模型的判断、我手动设的值。页面总是先显示我那一层。

- 手动移动会记下我选的上级和位置。
- 模型更新只能填我没动过的字段。
- 重整如果要合并或拆开受保护的部分，整个结果作废。
- 用旧状态算出来的结果直接丢弃。
- 模型只能建议「做完了」，关闭任务只有我能点。

代码在 [graph-core.js](extensions/session-graph/graph-core.js)、[priority-core.js](extensions/session-graph/priority-core.js) 和 [reorganization-safety.js](extensions/session-graph/reorganization-safety.js)。

## 核心服务怎么保证数据不丢

- 客户端发带编号的小操作，重复的请求拿到旧回执，不会执行两次。
- 每行都有版本号，基于旧版本的修改会被拒绝，不会悄悄合并。
- 每笔事务同时追加到另一块硬盘上的当日流水。快照加流水可以恢复到任意时刻（[restore.mjs](server/restore.mjs)）。
- 强制结束进程，已确认的写入一条不丢。真实断电没有测过。

## 日常用坏过什么

这四个问题教会我最多。每个链接里有现象、我一开始猜错了什么、怎么量出来的。

- **扩展内存溢出。** 每次小改动都重写整张图（压缩后 5.8 MB）。现在平时只写当前任务。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-09-extension-out-of-memory-storage-fanout.md)
- **一轮同步要 4.7 秒。** 每查一次依赖都扫约 1.4 万条连线。每轮只建一次索引后降到 0.4 秒，输出完全一致。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-dependency-scan-and-state-fingerprint.md)
- **约 2,000 次模型调用返回残缺 JSON。** 思考 token 也算进输出上限，答案被截断。现在截断会单独报错。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-thinking-tokens-truncated-json.md)
- **抓取停了六天没有任何报错。** 浏览器把扩展的网站权限改成了「点击时运行」。现在缺权限会提示。[详情](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-25-extension-capture-off-for-6-days.md)

## 测试

想在本地跑首页那个演示，用 `node examples/task-tree.mjs`，需要 Node.js 24，不用装依赖。

另外两个演示用代码验证手动改动和断电恢复。`node examples/manual-move.mjs` 让模型更新和整图重整都要求把卡放回原处。`node examples/crash-recovery.mjs` 在写到一半时强制结束数据库进程，再重新打开：

```text
confirmed before the kill: 201
still there after reopening: 201
```

```sh
npm test
```

约 690 个测试，全部用合成数据，每次推送都会自动跑。另有约 20 个没放进来，它们要用我本机的数据，或者还在按旧行为检查。想看代码，可以先看崩溃与恢复 [storage-journal-recovery](server/test/storage-journal-recovery.test.mjs) 和手动移动 [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs)。

## 限制

- 需要 Windows、Chrome 138 或更新的 Chromium 浏览器、Node.js 24，以及一个你自己能调用的模型。其他系统没试过。
- 这是我自己每天用的环境，不是安装包。核心服务能用一个配置文件启动，但第一批数据要从扩展导入，模型设置也是我自己的。
- 只有我一个人、在一个浏览器上用过。
- 代码注释和界面大多是中文。文件名里的 FocusFlow 是专注应用的旧名字。
- 这份公开代码替换了私人用词和模型服务商细节，样例数据全是合成的。

## 谁写的

想法、需求、架构和排错是我做的。代码大部分由 AI 编程 Agent 写，留不留由我在日常使用中测试决定。第一个公开版本是 2026 年 10 月 18 日，之前在本地开发。

[MIT 许可](LICENSE)
