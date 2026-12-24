# Server

Owns the task graph. The extension, the overlay and the phone page are clients. Node.js 24, no packages.

| File | What it does |
| --- | --- |
| [store.mjs](store.mjs) | SQLite in WAL mode, versions per row, receipts, undo |
| [journal.mjs](journal.mjs), [snapshots.mjs](snapshots.mjs), [restore.mjs](restore.mjs) | daily journal on a second disk, snapshots, point-in-time restore |
| [server.mjs](server.mjs) | HTTP API on 127.0.0.1, change feed |
| [ai-jobs.mjs](ai-jobs.mjs) | queue for model calls: quick update, priority review, reorganization |
| [herdr-feed.mjs](herdr-feed.mjs) | reads finished agent sessions from their transcripts |
| [mobile.mjs](mobile.mjs) | phone page |
| [shared](shared) | modules shared with the extension, pinned to the version the server was tested with |

```sh
npm test
```

`node server.mjs` reads the JSON file named in `SG_CORE_CONFIG`. It needs `port`, `token` (20 characters or more), `database`, `journalDirectory`, `snapshotDirectory` and `legacyDirectory` (the `shared` folder). The first data comes from the extension.

| Endpoint | Returns |
| --- | --- |
| `GET /sidebar` | tasks waiting for me or for something else |
| `GET /tasks` | top-level tasks and counts |
| `GET /subtree?id=…` | one task with its branches |
| `GET /changes?since=…` | everything after a sequence number |
