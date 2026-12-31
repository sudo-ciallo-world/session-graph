# 在 Windows 上安装

[English](README.md)

下载 [Session-Graph-Windows.zip](https://github.com/sudo-ciallo-world/session-graph/releases/latest/download/Session-Graph-Windows.zip) 并解压到本地。在有 `install.cmd` 的文件夹打开 PowerShell，用普通用户身份运行这一条命令。

```powershell
.\install.cmd
```

看到 `Self-check passed.` 就表示安装、启动和自检完成。打开上面 **Built-in tree** 后面的网址，可以看 24 个示例聊天组成的任务树，不需要账号、模型或浏览器扩展。后台服务也会在本地数据库里放入 36 张示例卡片。要看实时更新的树，请用下面的扩展。

保留解压目录，重启和卸载都要用。安装程序使用系统自带的 Windows PowerShell 5.1 和 Node.js 24 或更新版本。x64 或 ARM64 电脑缺少 Node 时，会从 nodejs.org 下载独立副本，分别校验压缩包和可执行文件。要断网使用，先装好 Node.js 24，再设置 `$env:SG_OFFLINE='1'`。全程无需管理员权限，也不用安装 npm 依赖。

**可选的回复归类。** 准备一个兼容 OpenAI Chat Completions、能返回 JSON 的模型接口。在同一个 PowerShell 窗口依次填入以 `/v1` 结尾的接口地址、模型名和密钥。远程接口需使用 HTTPS，本机回环地址可用 HTTP。要归类的回复正文会发给你配置的接口，服务商可能收费。

```powershell
.\install.cmd stop
$env:SG_MODEL_BASE_URL = Read-Host '接口地址，末尾包含 /v1'
$env:SG_MODEL = Read-Host '模型名'
$env:SG_MODEL_API_KEY = [Net.NetworkCredential]::new('', (Read-Host '密钥，不需要就直接回车' -AsSecureString)).Password
.\install.cmd
Remove-Item Env:\SG_MODEL_API_KEY -ErrorAction SilentlyContinue
```

**首次加载扩展需在浏览器里手动授权。** 用 Chrome 138 或更新的兼容 Chromium 浏览器打开 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」，选择命令输出中 **Extension folder** 后面的目录。打开 **Sample reply** 后面的网址，点扩展图标，再点新任务旁的数字展开卡片。双击「下一步」卡片，就能回到原回复。前面的演示网页单独运行，不显示新回复。

默认只读取本机示例页。如果也要读取 ChatGPT、Claude 和 Gemini 网页，在启动前设置 `$env:SG_CAPTURE_CHATS='1'`。采集的回复会存在本机，配好模型后会把回复正文交给它归类。服务只在启动时读取当前窗口的设置。修改设置时先停止服务，需要密钥就重新输入，启动后重新加载扩展并刷新聊天页。

- `.\install.cmd check` 自检并显示最近的归类错误。遇到端口占用，设置 `$env:SG_PORT='0'`，重跑安装命令，再重新加载扩展。
- `.\install.cmd stop` 停止服务并保留数据。重新登录或重启 Windows 后，再运行 `.\install.cmd` 即可。安装程序不添加开机任务。
- 要卸载，先在浏览器里移除自己加载的 **Session Graph (local)**。再运行 `.\install.cmd uninstall`，停止服务并**删除数据库、回复、扩展文件和下载的 Node**。需要的数据请先备份。清理范围是 `%LOCALAPPDATA%\SessionGraph-Standalone` 和旁边的 `SessionGraph-Standalone.runtime`，保留无关文件和系统里的 Node。
