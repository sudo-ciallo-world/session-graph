# Session Graph

[English](README.md) | 简体中文

我同时开着很多 AI 对话和编程 Agent，经常忘了哪个已经答完、接下来该做什么。Session Graph 读它们的回复，整理成一棵任务树，告诉我下一步。

模型一直在更新这棵树，我也会手动改。两边冲突时，永远以我改的为准。

![移动之前的任务树](docs/task-tree.png)

我把红框里的问题卡拖到了左边的分支。之后模型改了它的标题，还想把它放回原处。新标题被接受了，卡片留在我放的位置。

![手动移动并经过一次模型更新之后的任务树](docs/after-manual-move.png)

截图是浏览器扩展，数据是合成的，界面原本是中文，截图时把标签译成了英文。

2026 年 8 月起每天在用。12 月 24 日，我自己的树里有约 2.6 万张卡，来自 1,600 多个会话。

## 十秒试一下

需要 **Node.js 24**。不用装任何依赖，演示不需要浏览器、账号或模型 Key。

```sh
git clone https://github.com/sudo-ciallo-world/session-graph.git
cd session-graph
node examples/manual-move.mjs
node examples/crash-recovery.mjs
```

第一个演示手动移动一个任务，再让模型更新和整图重整都要求放回原处，任务不动。

第二个在写到一半时强制结束数据库进程，再重新打开：

```text
confirmed before the kill: 201
still there after reopening: 201
```

## 各部分怎么配合

![整体结构图](docs/architecture.zh-CN.svg)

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

```sh
npm test
```

约 690 个测试，全部用合成数据，每次推送都会自动跑。另有约 20 个没放进来，它们要用我本机的数据，或者还在按旧行为检查。想看代码，可以先看崩溃与恢复 [storage-journal-recovery](server/test/storage-journal-recovery.test.mjs) 和手动移动 [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs)。

## 限制

- 这是我自己每天用的环境，不是安装包。核心服务能用一个配置文件启动，但第一批数据要从扩展导入，模型设置也是我自己的。
- 只在 Windows、单用户、一个 Chromium 浏览器上用过。
- 代码注释和界面大多是中文。文件名里的 FocusFlow 是专注应用的旧名字。
- 这份公开代码替换了私人用词和模型服务商细节，样例数据全是合成的。

## 谁写的

想法、需求、架构和排错是我做的。代码大部分由 AI 编程 Agent 写，留不留由我在日常使用中测试决定。第一个公开版本是 2026 年 10 月 18 日，之前在本地开发。

[MIT 许可](LICENSE)
