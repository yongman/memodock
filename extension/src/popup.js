import { loadLanguage, translatePage } from "./i18n.js";

const language = await loadLanguage();
const { text } = language;
translatePage(language);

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
  element.textContent = text(message);
  element.className = `status ${tone}`.trim();
}

function options() {
  return {
    collectionId: $("#collection").value,
    tags: $("#tags").value,
    note: $("#note").value
  };
}

async function refreshStatus(showLastCapture = false) {
  const response = await sendMessage({ type: "get-status" });
  const queue = response.queue || { pending: 0, failed: 0 };
  const total = (queue.pending + queue.failed).toLocaleString(language.locale);
  $("#queue-count").textContent = `${text("queue")} ${total}`;
  if (!showLastCapture) return;
  const status = response.status?.status;
  if (response.error) setStatus("requestError", "error");
  else if (status === "failed") setStatus("failed", "error");
  else if (status === "indexed" || status === "duplicate") setStatus(status, "success");
  else if (status === "queued" || status === "processing") setStatus(status);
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
    $("#collection").title = text("collectionError");
  }
}

async function capture(mode) {
  document.querySelectorAll(".capture-button").forEach((element) => {
    element.disabled = true;
  });
  setStatus("saving");
  const response = await sendMessage({ type: "capture", mode, options: options() });
  document.querySelectorAll(".capture-button").forEach((element) => {
    element.disabled = false;
  });

  if (response.error || response.status === "failed") {
    setStatus("failed", "error");
  } else if (response.status === "duplicate") {
    setStatus("duplicate", "success");
  } else if (response.status === "indexed") {
    setStatus("indexed", "success");
  } else {
    setStatus("processing");
  }
  await refreshStatus();
}

document.querySelectorAll(".capture-button").forEach((button) => {
  button.addEventListener("click", () => capture(button.dataset.mode));
});

$("#retry").addEventListener("click", async () => {
  setStatus("retrying");
  const response = await sendMessage({ type: "retry-failed" });
  if (response?.error) {
    setStatus("retryError", "error");
  } else {
    setStatus("started");
  }
  await refreshStatus();
});

$("#open-settings").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

loadMetadata();
refreshStatus(true);
