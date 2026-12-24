# Session Graph extension

Captures finished replies from ChatGPT and Claude and shows the task tree.

| Files | What they do |
| --- | --- |
| [graph-core.js](graph-core.js), [priority-core.js](priority-core.js), [reorganization-safety.js](reorganization-safety.js) | graph engine, no browser needed |
| [content.js](content.js), [content-claude.js](content-claude.js) | read the conversation on the page |
| [core-background.js](core-background.js), [core-client.js](core-client.js) | background worker, sends operations to the server |
| [graph.html](graph.html), [graph.js](graph.js) | full tree page |
| [sidepanel.html](sidepanel.html), [core-sidepanel.js](core-sidepanel.js) | side panel with tasks waiting for me |
| [semantic-adapter.js](semantic-adapter.js) | prompts and JSON schema for the model calls |

To look at the interface, open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick this folder. Without the server it stays empty.
