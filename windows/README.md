# Install on Windows

[简体中文](README.zh-CN.md)

Download [Session-Graph-Windows.zip](https://github.com/sudo-ciallo-world/session-graph/releases/latest/download/Session-Graph-Windows.zip) and extract it to a local folder. Open PowerShell in the folder containing `install.cmd` and run one command as a regular user.

```powershell
.\install.cmd
```

Wait for `Self-check passed.` Open the **Built-in tree** address printed above it. This interactive demo uses 24 sample chats and works without an account, model or browser extension. The background service also starts with 36 sample cards in its own local database. The extension shows that live tree.

Keep the extracted folder for restarting and uninstalling. Setup uses Windows PowerShell 5.1 and Node.js 24 or newer. If Node is missing on x64 or ARM64, it downloads a private copy from nodejs.org and verifies both the archive and executable. For offline use, install Node.js 24 first and set `$env:SG_OFFLINE='1'`. No npm packages or administrator access are needed.

**Optional reply classification.** Use an OpenAI-compatible Chat Completions endpoint that returns JSON. In the same PowerShell window, supply the base URL including `/v1`, the model name and, if required, a key. Use HTTPS for remote providers. Local models may use HTTP on loopback. Only classified replies go to the configured endpoint, which may charge for use.

```powershell
.\install.cmd stop
$env:SG_MODEL_BASE_URL = Read-Host 'API base URL ending in /v1'
$env:SG_MODEL = Read-Host 'Model name'
$env:SG_MODEL_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'API key, or Enter for none' -AsSecureString)).Password
.\install.cmd
Remove-Item Env:\SG_MODEL_API_KEY -ErrorAction SilentlyContinue
```

**Load the extension once** in Chrome 138+ or a compatible Chromium browser. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select the printed **Extension folder**. Browser approval is manual. Open **Sample reply**, click the extension icon, expand the new task using the number beside it, then double-click its next step to return to the original reply. The demo page is separate and does not display live replies.

By default only the local sample page is captured. To include ChatGPT, Claude and Gemini chats, set `$env:SG_CAPTURE_CHATS='1'` before starting the service. Captured replies are stored locally and their text is sent to your model if configured. Settings come from the shell at startup. Stop first to change them, supply the key again if needed, then reload the extension and the chat pages.

- `.\install.cmd check` verifies the running service and shows the most recent classification error. If the port is busy, set `$env:SG_PORT='0'`, rerun setup and reload the extension.
- `.\install.cmd stop` keeps your data. Run `.\install.cmd` again after signing in or restarting Windows. Setup does not add a startup task.
- To uninstall, remove **Session Graph (local)** from the browser if you loaded it. Run `.\install.cmd uninstall` to stop the service and **delete its database, replies, extension files and downloaded Node** under `%LOCALAPPDATA%\SessionGraph-Standalone` and its `.runtime` sibling. Back up any data you want to keep first. Other files and system Node are left alone.
