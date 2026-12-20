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
  const element = $("#status");
  element.textContent = message;
  element.className = `status ${tone}`.trim();
}

function options() {
  return {
    collectionId: $("#collection").value,
    tags: $("#tags").value,
    note: $("#note").value
  };
}

async function refreshStatus() {
  const response = await sendMessage({ type: "get-status" });
  const queue = response.queue || { pending: 0, failed: 0 };
  $("#queue-count").textContent = `同步队列 ${queue.pending + queue.failed}`;
  if (response.status?.status === "failed") {
    setStatus(`上次失败：${response.status.message}`, "error");
  } else if (response.status?.message) {
    setStatus(response.status.message, response.status.status === "indexed" ? "success" : "");
  }
}

async function loadMetadata() {
  const response = await sendMessage({ type: "load-metadata" });
  for (const collection of response.collections || []) {
    const option = document.createElement("option");
    option.value = collection.id || collection.value || "";
    option.textContent = collection.name || collection.title || option.value;
    $("#collection").append(option);
  }
  if (response.error) {
    $("#collection").title = "无法加载集合，默认保存到 Inbox";
  }
}

async function capture(mode, button) {
  document.querySelectorAll(".capture-button").forEach((element) => {
    element.disabled = true;
  });
  button.textContent = "保存中…";
  setStatus("正在抽取页面并保存…");
  const response = await sendMessage({ type: "capture", mode, options: options() });
  document.querySelectorAll(".capture-button").forEach((element) => {
    element.disabled = false;
  });

  if (response.error || response.status === "failed") {
    setStatus(`保存失败：${response.error || response.message || "请稍后重试"}`, "error");
  } else if (response.status === "duplicate") {
    setStatus("检测到重复内容，已跳过重复提交", "success");
  } else if (response.status === "indexed") {
    setStatus("已保存并完成索引", "success");
  } else {
    setStatus("已保存，正在索引");
  }
  await refreshStatus();
}

document.querySelectorAll(".capture-button").forEach((button) => {
  button.addEventListener("click", () => capture(button.dataset.mode, button));
});

$("#retry").addEventListener("click", async () => {
  setStatus("正在重试失败项…");
  const response = await sendMessage({ type: "retry-failed" });
  if (response?.error) {
    setStatus(`重试失败：${response.error}`, "error");
  } else {
    setStatus("重试已启动");
  }
  await refreshStatus();
});

$("#open-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

loadMetadata();
refreshStatus();
