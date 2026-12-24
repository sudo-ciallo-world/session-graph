# Session Graph

English | [简体中文](README.zh-CN.md)

I run many AI chats and coding agents at the same time, and I kept losing track of which one had finished and what I had to do next. Session Graph reads their replies, sorts them into one tree of tasks and shows me the next step.

A model keeps updating the tree while I rearrange it by hand. My changes always win.

![Task tree before the move. The question card sits under Build the dashboard](docs/task-tree.png)

Here I moved the question card, framed in red, to the left branch. The model then rewrote its title and asked for the old place back. The new title was accepted and the card stayed where I put it.

![The same tree after the move and a model update. The question card now sits under Store readings without gaps](docs/after-manual-move.png)

The screenshots show the browser extension with synthetic data. The interface is in Chinese, its labels were translated for this page.

I have used it every day since August 2026. On 24 December my own tree held about 26,000 cards from 1,600 conversations.

## Try it in ten seconds

You need **Node.js 24**. There is nothing to install, and the demos need no browser, account or model key.

```sh
git clone https://github.com/sudo-ciallo-world/session-graph.git
cd session-graph
node examples/manual-move.mjs
node examples/crash-recovery.mjs
```

The first demo moves a task by hand, then lets a model patch and a full reorganization ask for the old place. The task stays.

The second one kills the database process in the middle of writing and opens it again:

```text
confirmed before the kill: 201
still there after reopening: 201
```

## How the pieces fit

![Architecture. Web chats go through the browser extension and terminal agents through their transcripts into a local server that owns the task graph. The overlay, the phone page and the focus app read from it](docs/architecture.svg)

| Folder | What it does | Built with |
| --- | --- | --- |
| [extensions/session-graph](extensions/session-graph) | Captures finished replies from ChatGPT and Claude, shows the task tree and a side panel. The graph engine lives here too. | JavaScript, Manifest V3 |
| [server](server) | Owns the graph. Stores it, ranks tasks, calls the models and sends only what changed. | Node.js, SQLite, no packages |
| [extensions/tab-grouper](extensions/tab-grouper) | Puts each new browser tab into the group of the task it belongs to. | JavaScript |
| [extensions/tab-activator](extensions/tab-activator) | Brings an open tab to the front instead of opening it twice. | JavaScript |

These used to be separate repositories. The server imports the same modules as the extension, so neither of them worked alone, and I put them together in December 2026.

The desktop overlay and the focus app around it (schedule, computer activity, reminders) are a separate Python program. It holds a lot of my private life, so it stays private. This is how it uses the graph:

![The overlay backend and the phone page read the task graph and write edits back. Schedule and activity live in a second, private database](docs/focus-app.svg)

## How my changes win

Every card has three layers: what the source said, what the model thinks and what I set. The page always shows my layer first.

- A manual move stores the parent and the position I chose.
- A model patch can only fill fields I have not touched.
- A reorganization that would merge or split a protected part is rejected as a whole.
- A result that was computed on an old state of the graph is thrown away.
- The model can suggest that a task is done. Only I can close it.

The code is in [graph-core.js](extensions/session-graph/graph-core.js), [priority-core.js](extensions/session-graph/priority-core.js) and [reorganization-safety.js](extensions/session-graph/reorganization-safety.js).

## How the server keeps data safe

- Clients send small operations with an id. A repeated request gets the old receipt and is not applied twice.
- Every row has a version. An edit made on an old version is refused, not merged silently.
- Each transaction is also appended to a daily file on a second disk. A snapshot plus this file restores any moment ([restore.mjs](server/restore.mjs)).
- A forced kill loses nothing that was confirmed. I have not tested a real power cut.

## What broke in daily use

These four problems taught me the most. Each link has the symptom, my wrong first guess and how I measured it.

- **The extension ran out of memory.** Every small change rewrote the whole graph, 5.8 MB compressed. Everyday writes now touch only the current task. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-09-extension-out-of-memory-storage-fanout.md)
- **One sync round took 4.7 seconds.** Each dependency lookup scanned about 14,000 edges. One index per round brought it down to 0.4 seconds with identical output. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-dependency-scan-and-state-fingerprint.md)
- **About 2,000 model calls returned broken JSON.** Thinking tokens counted toward the output limit, so answers were cut off. A cut answer now raises its own error. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-thinking-tokens-truncated-json.md)
- **Capture stopped for six days without an error.** The browser had switched the extension's site access to "on click". The extension now reports a missing permission. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-25-extension-capture-off-for-6-days.md)

## Tests

```sh
npm test
```

About 690 tests, all with synthetic data. They run on every push. I left out around 20 tests that need my own data or still expect older behaviour. Good places to start reading are [storage-journal-recovery](server/test/storage-journal-recovery.test.mjs) for crash and restore cases and [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs) for manual moves.

## Limits

- This is my own daily setup, not an installer. The server starts from a config file but expects its first data from the extension, and the model settings are mine.
- I only use it on Windows with one user and one Chromium browser.
- Code comments and the interface are mostly in Chinese. "FocusFlow" in file names is the old name of the focus app.
- Private wording and model provider details were replaced in this copy. All sample data is synthetic.

## Who wrote it

The idea, requirements, architecture and debugging are mine. Most of the code was written with AI coding agents, and I decide what goes in by testing it in daily use. The first public snapshot is from 18 October 2026. Before that I worked locally.

[MIT license](LICENSE)
