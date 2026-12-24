function formatStatus(config) {
  if (!config?.enabled) return "未启用";
  if (config.lastError) return `同步失败：${config.lastError}`;
  if (!config.lastSyncedAt) return "已配置，等待首次同步";
  return `已同步 · ${new Date(config.lastSyncedAt).toLocaleString()}`;
}

function permissionPattern(endpoint) {
  const url = new URL(endpoint);
  if (url.protocol !== "http:") {
    throw new Error("只接受 Tailscale 私网 HTTP 地址");
  }
  return `${url.origin}/*`;
}

export function installCloudSyncSettings({ request, showToast }) {
  const endpoint = document.querySelector("#cloud-sync-endpoint");
  const token = document.querySelector("#cloud-sync-token");
  const connect = document.querySelector("#cloud-sync-connect");
  const syncNow = document.querySelector("#cloud-sync-now");
  const disable = document.querySelector("#cloud-sync-disable");
  const status = document.querySelector("#cloud-sync-status");
  if (!endpoint || !token || !connect || !syncNow || !disable || !status) return;

  async function refresh() {
    const result = await request("SG_CLOUD_SYNC_GET_CONFIG");
    endpoint.value = result.config.endpoint || endpoint.value;
    token.value = "";
    token.placeholder = result.config.tokenConfigured
      ? "令牌已保存；留空表示不修改"
      : "粘贴云端同步令牌";
    status.textContent = formatStatus(result.config);
    status.classList.toggle("error", Boolean(result.config.lastError));
    syncNow.disabled = !result.config.enabled;
    disable.disabled = !result.config.enabled;
  }

  connect.addEventListener("click", async () => {
    connect.disabled = true;
    status.classList.remove("error");
    status.textContent = "正在请求私网地址权限…";
    try {
      const origin = permissionPattern(endpoint.value.trim());
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) throw new Error("未授权访问该 Tailscale 地址");
      status.textContent = "正在连接并执行首次同步…";
      const result = await request("SG_CLOUD_SYNC_SET_CONFIG", {
        endpoint: endpoint.value.trim(),
        token: token.value.trim(),
        enabled: true
      });
      showToast(
        `云同步已连接：${result.pushedNodes || 0} 个节点，拉取 ${result.pulled || 0} 条 Inbox`
      );
      await refresh();
    } catch (error) {
      status.textContent = error.message;
      status.classList.add("error");
      showToast(error.message, true);
    } finally {
      connect.disabled = false;
    }
  });

  syncNow.addEventListener("click", async () => {
    syncNow.disabled = true;
    try {
      const result = await request("SG_CLOUD_SYNC_NOW");
      showToast(
        `云同步完成：${result.pushedNodes || 0} 个节点，拉取 ${result.pulled || 0} 条 Inbox`
      );
      await refresh();
    } catch (error) {
      showToast(error.message, true);
      await refresh();
    } finally {
      syncNow.disabled = false;
    }
  });

  disable.addEventListener("click", async () => {
    await request("SG_CLOUD_SYNC_DISABLE");
    showToast("云同步已停用；云端现有快照未删除");
    await refresh();
  });

  refresh().catch((error) => {
    status.textContent = error.message;
    status.classList.add("error");
  });
}
