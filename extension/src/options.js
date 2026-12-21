import { loadLanguage, translatePage } from "./i18n.js";

let language = await loadLanguage();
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
  $("#status").dataset.i18n = message;
  $("#status").textContent = language.text(message);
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
    setStatus("saveError", "error");
    return;
  }
  if (!permissionGranted) {
    setStatus("permissionError", "error");
    return;
  }
  setStatus("saved", "success");
});

$("#test").addEventListener("click", async () => {
  setStatus("testing");
  const permissionGranted = await requestApiPermission($("#api-base-url").value.trim());
  if (!permissionGranted) {
    setStatus("denied", "error");
    return;
  }
  const response = await sendMessage({ type: "test-connection", settings: formSettings() });
  if (response.error) {
    setStatus("connectionError", "error");
    return;
  }
  setStatus("connected", "success");
});

$("#language").value = language.locale;
$("#language").addEventListener("change", async (event) => {
  const locale = event.target.value;
  await chrome.storage.local.set({ language: locale });
  language = await loadLanguage();
  translatePage(language);
});

load();
