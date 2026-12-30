# Session Graph

English | [简体中文](README.zh-CN.md)

Turns your open ChatGPT and Claude chats into one task tree, so you can see what to do next when you come back.

**[Live demo](https://sudo-ciallo-world.github.io/session-graph/demo/?lang=en)** (no install, 12 sample chats) · [How it works](#how-it-works) · [Data and privacy](#data-and-privacy) · [Status and plans](#status-and-plans) · [Limits](#limits)

![Twelve chats fly into one task tree. One card stays lit, the pointer marks it done and the next card takes its place](docs/next-step.gif)

> [!NOTE]
> This is the setup the author uses every day. **There is no one-click install yet**, and it has only been used on Windows with one Chromium browser. To see what it does, open the live demo above. Before you try to run it yourself, read [Limits](#limits).

## How it works

With a pile of ChatGPT and Claude chats open, it is easy to lose track of which ones have finished and what you meant to do with the answers.

Session Graph is a browser extension plus a local server. Together they sort those chats into one task tree:

- **Reads and sorts replies.** The extension reads finished replies on the ChatGPT and Claude web pages. **A model you configure** decides which task each one belongs to and turns the tasks, questions, conclusions and next steps in it into cards.
- **Takes you back to the reply.** Double-click a card to open the original chat, scrolled to the reply the card came from.

## Drag a card, and the AI can't move it back

![A card is dragged into another task. The model then renames it and asks for the old place. The new title is accepted, the move is refused](docs/drag.gif)

The AI keeps updating the tree while you use it. It files new replies under the right task and improves titles, but it does not override your own decisions:

- A card you have dragged stays where you put it.
- Only you can close a task. The AI can at most suggest that it is done.

See [How my changes win](#how-my-changes-win) for the mechanism.

## Data and privacy

- **Stored locally.** The task tree and the replies the extension reads are kept in a SQLite file on your own computer.
- **Sorted by the model you choose.** To sort replies, their text is sent to the model you configure.

## Status and plans

- **In daily use** since August 2026. On 24 December the author's tree held about **26,000 cards** from more than **1,600 conversations**.
- **Planned: agents.** The author already uses this part every day, but it is built around one personal setup and has to be reworked before it can be open-sourced.

## How the pieces fit

![Architecture. Web chats go through the browser extension and terminal agents through their transcripts into a local server that owns the task graph. The overlay, the phone page and the focus app read from it](docs/architecture.svg)

The part of the diagram that reads terminal agents is not open source yet. What works today is the browser route.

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

To run the demo from the top of this page locally, use `node examples/task-tree.mjs`. It needs Node.js 24 and no packages.

Two more demos check manual moves and recovery in code. `node examples/manual-move.mjs` lets a model patch and a full reorganization ask for the old place. `node examples/crash-recovery.mjs` kills the database process in the middle of writing and opens it again:

```text
confirmed before the kill: 201
still there after reopening: 201
```

```sh
npm test
```

About 690 tests, all with synthetic data. They run on every push. I left out around 20 tests that need my own data or still expect older behaviour. Good places to start reading are [storage-journal-recovery](server/test/storage-journal-recovery.test.mjs) for crash and restore cases and [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs) for manual moves.

## Limits

- You need Windows, Chrome 138 or a newer Chromium browser, Node.js 24 and access to a model of your own. Other systems are untested.
- This is my own daily setup, not an installer. The server starts from a config file but expects its first data from the extension, and the model settings are mine.
- I am the only user so far, on one browser.
- Code comments and the interface are mostly in Chinese. "FocusFlow" in file names is the old name of the focus app.
- Private wording and model provider details were replaced in this copy. All sample data is synthetic.

## Who wrote it

The idea, requirements, architecture and debugging are mine. Most of the code was written with AI coding agents, and I decide what goes in by testing it in daily use. The first public snapshot is from 18 October 2026. Before that I worked locally.

[MIT license](LICENSE)
