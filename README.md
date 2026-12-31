# Session Graph

English | [简体中文](README.zh-CN.md)

Turns your open ChatGPT, Claude and Gemini chats into one task tree, so you can see what to do next when you come back.

**[Live demo](https://sudo-ciallo-world.github.io/session-graph/demo/?lang=en)** (no install, 24 sample chats) · [How it works](#how-it-works) · [Data and privacy](#data-and-privacy) · [Status and plans](#status-and-plans) · [Limits](#limits)

![24 chats fly into one task tree. A task with 13 branches opens, one card stays lit, the pointer marks it done and the next card takes its place](docs/next-step.gif)

> [!NOTE]
> This is the setup I use every day, and it has only been used on Windows with one Chromium browser. To see what it does, open the live demo above. To run it yourself, see [Install on Windows](#install-on-windows), and read [Limits](#limits) first.

## How it works

With a pile of ChatGPT, Claude and Gemini chats open, it is easy to lose track of which ones have finished and what you meant to do with the answers.

Session Graph is a browser extension plus a local server. Together they sort those chats into one task tree:

- **Reads and sorts replies.** The extension reads finished replies on the ChatGPT, Claude and Gemini web pages. **A model you configure** decides which task each one belongs to and turns the tasks, questions, conclusions and next steps in it into cards.
- **Takes you back to the reply.** Double-click a card to open the original chat, scrolled to the reply the card came from.

## Drag a card, and the AI can't move it back

![A card is dragged into another task. The model then renames it and asks for the old place. The new title is accepted, the move is refused](docs/drag.gif)

The AI keeps updating the tree while you use it. It files new replies under the right task and improves titles, but it does not override your own decisions:

- A card you have dragged stays where you put it.
- Only you can close a task. The AI can at most suggest that it is done.

See [Protecting manual edits](#protecting-manual-edits) for the mechanism.

## Data and privacy

- **Stored locally.** The task tree and the replies the extension reads are kept in a SQLite file on your own computer.
- **Sorted by the model you choose.** To sort replies, their text is sent to the model you configure.

## Status and plans

- **In daily use** since August 2026. On 24 December my tree held about **26,000 cards** from more than **1,600 conversations**.
- **Planned: agents.** I already use this part every day, but it is built around one personal setup and has to be reworked before it can be open-sourced.

## Running locally

To see the task tree without setting up the browser extension or a model, run the standalone demo. It uses synthetic sample data and only needs Node.js 24, with no dependencies to install:

```sh
node examples/task-tree.mjs
```

### Install on Windows

The task tree lives in the local server, so the browser extension does not work on its own. The download contains both.

1. Download [Session-Graph-Windows.zip](https://github.com/sudo-ciallo-world/session-graph/releases/latest/download/Session-Graph-Windows.zip), extract it, open PowerShell in the extracted folder and run:

   ```powershell
   .\install.cmd
   ```

   It does not need administrator rights. If Node.js 24 is missing, setup downloads a private copy.
2. In Chrome 138 or a newer Chromium browser, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the `Extension folder` printed by the command.
3. By default it only reads a local sample page. To read ChatGPT, Claude and Gemini and have a model sort the replies, add your own model endpoint as described in the [setup guide](windows/README.md).

The packaged version sorts replies in a simpler way: each reply becomes one card under its task. The code for full-tree reorganization and prioritization is in the repo, but needs a config file of your own. `.\install.cmd uninstall` removes everything, including your data.

## Limits

- Session Graph has only been used by me so far, on Windows and in a single browser. The installer is Windows-only, and other operating systems have not been tested.
- The part that reads terminal agents (Claude Code, Codex) is not open-sourced yet, even though it appears in the architecture diagram below.
- The desktop overlay and focus app is a separate Python program containing a lot of personal content, so it is not public.
- The UI and most code comments are in Chinese. Some filenames still contain `FocusFlow`, an older name for the focus app.

## Architecture

![Architecture: the extension reads web chats and hands finished replies to the local server. The task tree, the sidebar and the other views read from that server](docs/architecture.svg)

- [extensions/session-graph](extensions/session-graph): Manifest V3 extension in JavaScript. Captures completed replies on chat pages, renders the task tree and sidebar, and runs the task graph engine.
- [server](server): Local server, and the only place that can mutate the task graph. Handles storage, prioritization, and model calls, and pushes only changes. Uses Node.js's built-in SQLite with no third-party dependencies.
- [extensions/tab-grouper](extensions/tab-grouper): Puts newly opened tabs into their task's tab group.
- [extensions/tab-activator](extensions/tab-activator): Switches to an already-open tab instead of opening a duplicate.

If you want to read the code, start with [storage-journal-recovery.test.mjs](server/test/storage-journal-recovery.test.mjs).

## Protecting manual edits

Each card stores three values: the original source text, what the model inferred, and any manual override. The manual value takes precedence when displayed.

- Moving a card manually records the chosen parent and position. Model updates can only write fields that have not been manually edited.
- During a full-tree reorganization, if the result would merge or split a protected part, the entire result is discarded.
- If the tree changes while the model is running, that result is discarded too.
- The model can only suggest marking a task done; closing a task requires a manual click.

The code is in [graph-core.js](extensions/session-graph/graph-core.js), [priority-core.js](extensions/session-graph/priority-core.js), and [reorganization-safety.js](extensions/session-graph/reorganization-safety.js). Tests are in [test-manual-structure.mjs](extensions/session-graph/test-manual-structure.mjs), and `node examples/manual-move.mjs` is a runnable example.

## Storage and recovery

Every write carries an operation ID; resending one returns the previous receipt. Each row has a version number, and updates against an older version are rejected.

Transactions are also copied to a daily log on a second drive. Snapshots plus the daily logs restore the database to any point in time via [restore.mjs](server/restore.mjs).

In the forced-kill test (`node examples/crash-recovery.mjs`), 201 writes were acknowledged before killing the process, and all 201 were still present after restart. A real power loss has not been tested.

```text
confirmed before the kill: 201
still there after reopening: 201
```

## Bugs from daily use

- The extension kept crashing with out-of-memory errors. I first thought it was writing too often and cut write frequency three times with no effect. The actual cause was rewriting the whole graph (5.8 MB compressed) every 7 to 60 seconds even for a single-character edit. Writing only the active task brought full-graph writes down to one in four minutes. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-09-extension-out-of-memory-storage-fanout.md)
- A sync pass took 4.7 seconds because thousands of dependency lookups scanned roughly 14,000 edges from scratch each time. Building an index at the start of each pass dropped it to 0.4 seconds with byte-for-byte identical output. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-dependency-scan-and-state-fingerprint.md)
- Around 2,000 model calls returned cut-off JSON that showed up as parse errors. Gemini counts thinking tokens toward the output limit, which had been set to 2,400 or 7,000. Raising the limit to at least 65,536 and surfacing truncation directly fixed it. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-10-thinking-tokens-truncated-json.md)
- Capture stopped for six days with no error. I assumed the chat site had changed, but the browser had switched the extension's site access to "on click", so the script never ran. Re-granting access recovered 59 replies, and missing permissions now trigger a prompt. [Details](https://github.com/sudo-ciallo-world/build-log/blob/main/entries/2026-11-25-extension-capture-off-for-6-days.md)

## Tests

```sh
npm test
```

The public test suite has 700+ tests using synthetic data and runs automatically on every push. About 20 other tests are left out because they depend on my local data or still test older behavior.

## Authorship and license

The idea, requirements, architecture, and debugging are mine. Most of the code was written by AI coding agents; what stays is decided by daily use.

[MIT License](LICENSE).
