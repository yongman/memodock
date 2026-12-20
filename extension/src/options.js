const $ = (selector) => document.querySelector(selector);

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || {});
    });
  });
}

function setStatus(message, tone = "") {
  $("#status").textContent = message;
  $("#status").className = `status ${tone}`.trim();
}

function formSettings() {
  return {
    apiBaseUrl: $("#api-base-url").value.trim(),
    apiToken: $("#api-token").value
  };
}

async function requestApiPermission(baseUrl) {
  try {
    const url = new URL(baseUrl);
    const origin = `${url.protocol}//${url.host}/*`;
    const alreadyGranted = await new Promise((resolve) => {
      chrome.permissions.contains({ origins: [origin] }, resolve);
    });
    if (alreadyGranted) {
      return true;
    }
    return new Promise((resolve) => {
      chrome.permissions.request({ origins: [origin] }, (granted) => resolve(Boolean(granted)));
    });
  } catch {
    return false;
  }
}

async function load() {
  const settings = await sendMessage({ type: "get-settings" });
  $("#api-base-url").value = settings.apiBaseUrl || "http://localhost:4000";
  $("#api-token").value = settings.apiToken || "";
}

$("#save").addEventListener("click", async () => {
  const settings = formSettings();
  const permissionGranted = await requestApiPermission(settings.apiBaseUrl);
  const response = await sendMessage({ type: "save-settings", settings });
  if (response.error) {
    setStatus(`保存失败：${response.error}`, "error");
    return;
  }
  if (!permissionGranted) {
    setStatus("设置已保存，但浏览器未授予 API 访问权限，请允许扩展访问该地址", "error");
    return;
  }
  setStatus("设置已保存", "success");
});

$("#test").addEventListener("click", async () => {
  setStatus("正在测试连接…");
  const permissionGranted = await requestApiPermission($("#api-base-url").value.trim());
  if (!permissionGranted) {
    setStatus("浏览器未授予 API 访问权限", "error");
    return;
  }
  const response = await sendMessage({ type: "test-connection", settings: formSettings() });
  if (response.error) {
    setStatus(`连接失败：${response.error}`, "error");
    return;
  }
  setStatus("连接成功", "success");
});

load();
