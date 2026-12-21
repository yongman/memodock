import { loadLanguage } from "./i18n.js";
import {
  DEFAULT_API_BASE_URL,
  getApiUrl,
  getCaptureEndpoint,
  getCollectionsEndpoint,
  getTagsEndpoint,
  getHealthEndpoint,
  isSuccessStatus,
  makeCapturePayload,
  readApiError,
  toApiItemRequest
} from "./common.js";
import { CaptureQueue } from "./queue.js";

const queue = new CaptureQueue();
let syncPromise = null;
const csrfTokens = new Map();

function extensionSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(
      {
        apiBaseUrl: DEFAULT_API_BASE_URL,
        apiToken: ""
      },
      resolve
    );
  });
}

function saveSettings(settings) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(settings, () => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }
      resolve();
    });
  });
}

async function requestApiPermission(baseUrl) {
  try {
    const url = new URL(baseUrl);
    const origin = `${url.protocol}//${url.host}/*`;
    if (!chrome.permissions?.contains || !chrome.permissions?.request) {
      return true;
    }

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

function updateBadge(counts) {
  const total = counts.pending + counts.failed;
  chrome.action.setBadgeText({ text: total ? String(total > 99 ? "99+" : total) : "" });
  chrome.action.setBadgeBackgroundColor({ color: counts.failed ? "#b42318" : "#2563eb" });
}

async function updateQueueSummary() {
  const counts = await queue.counts();
  updateBadge(counts);
  await saveSettings({ queueSummary: counts });
  return counts;
}

async function setCaptureStatus(status, message, extra = {}) {
  await saveSettings({
    lastCaptureStatus: {
      status,
      message,
      updatedAt: new Date().toISOString(),
      ...extra
    }
  });
  await updateQueueSummary();
}

async function rememberContentHash(contentHash) {
  const settings = await extensionSettings();
  const recentContentHashes = [
    contentHash,
    ...(settings.recentContentHashes || []).filter((hash) => hash !== contentHash)
  ].slice(0, 200);
  await saveSettings({ recentContentHashes });
}

async function getCsrfToken(baseUrl, headers) {
  if (csrfTokens.has(baseUrl)) {
    return csrfTokens.get(baseUrl);
  }
  const response = await fetch(getApiUrl(baseUrl, "/auth/me"), {
    headers,
    credentials: "include"
  });
  if (!response.ok) {
    const error = await readApiError(response);
    throw new Error(error.message);
  }
  const body = await response.json();
  if (!body.csrfToken) {
    throw new Error("MemoDock did not return a CSRF token");
  }
  csrfTokens.set(baseUrl, body.csrfToken);
  return body.csrfToken;
}

function getActiveTab(tabId = null) {
  if (tabId) {
    return new Promise((resolve, reject) => {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError) {
          reject(chrome.runtime.lastError);
          return;
        }
        resolve(tab);
      });
    });
  }

  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(chrome.runtime.lastError);
        return;
      }
      resolve(tabs[0]);
    });
  });
}

async function captureVisibleScreenshot(windowId) {
  try {
    return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  } catch {
    return "";
  }
}

function extractPage(mode, fallbackSelection) {
  const normalize = (value) =>
    String(value || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n[ \t]+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  const metadata = (selectors) => {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      const value =
        element?.getAttribute("content") ||
        element?.getAttribute("datetime") ||
        element?.textContent;
      if (value?.trim()) {
        return value.trim();
      }
    }
    return "";
  };
  const visibleClone = (root) => {
    const clone = root.cloneNode(true);
    clone.querySelectorAll("script,style,noscript,template,iframe,object,embed,canvas,svg").forEach((element) => {
      element.remove();
    });
    clone.querySelectorAll("[hidden],[aria-hidden='true']").forEach((element) => element.remove());
    clone.querySelectorAll("*").forEach((element) => {
      for (const attribute of [...element.attributes]) {
        if (attribute.name.toLowerCase().startsWith("on")) {
          element.removeAttribute(attribute.name);
        }
        if (attribute.name.toLowerCase() === "style") {
          element.removeAttribute(attribute.name);
        }
        if (
          ["href", "src", "action", "formaction", "srcdoc"].includes(attribute.name.toLowerCase()) &&
          attribute.value.trim().toLowerCase().startsWith("javascript:")
        ) {
          element.removeAttribute(attribute.name);
        }
      }
    });
    return clone;
  };
  const root = document.querySelector("article") || document.querySelector("main") || document.body;
  const bodyClone = visibleClone(document.body);
  const content = mode === "url" ? "" : normalize(visibleClone(root).innerText || visibleClone(root).textContent);
  const selection = normalize(window.getSelection()?.toString() || fallbackSelection || "");
  const fullText = normalize(bodyClone.innerText || bodyClone.textContent);
  const selectionStart = selection ? fullText.indexOf(selection) : -1;
  const selectionContext =
    selection && selectionStart >= 0
      ? normalize(
          `${fullText.slice(Math.max(0, selectionStart - 280), selectionStart)}\n[...]\n${fullText.slice(
            selectionStart + selection.length,
            selectionStart + selection.length + 280
          )}`
        )
      : "";
  const snapshot = mode === "url" ? "" : visibleClone(document.documentElement).outerHTML;

  return {
    url: location.href,
    title: metadata(["meta[property='og:title']", "meta[name='twitter:title']"]) || document.title,
    author: metadata(["meta[name='author']", "meta[property='article:author']", "[rel='author']"]),
    published_at: metadata([
      "meta[property='article:published_time']",
      "meta[property='og:published_time']",
      "meta[itemprop='datePublished']",
      "time[datetime]"
    ]),
    site_name: metadata(["meta[property='og:site_name']", "meta[name='application-name']"]) || location.hostname,
    language: document.documentElement.lang || "",
    content: mode === "selection" ? selection : content,
    selection_text: mode === "selection" ? selection : "",
    selection_context: mode === "selection" ? selectionContext : "",
    snapshot_html: snapshot,
    capture_method: mode,
    extraction_error: ""
  };
}

async function extractFromTab(tab, mode, fallbackSelection = "") {
  if (!tab?.id) {
    throw new Error("No active tab is available");
  }

  try {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPage,
      args: [mode, fallbackSelection]
    });
    return result?.[0]?.result || { url: tab.url || "", title: tab.title || "" };
  } catch (error) {
    return {
      url: tab.url || "",
      title: tab.title || "",
      content: fallbackSelection || "",
      selection_text: fallbackSelection || "",
      selection_context: "",
      snapshot_html: "",
      capture_method: mode === "selection" ? "selection-fallback" : "url-fallback",
      extraction_error: error?.message || "Page extraction was unavailable"
    };
  }
}

async function uploadEntry(entry) {
  const settings = await extensionSettings();
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": entry.payload.idempotency_key
  };
  if (settings.apiToken) {
    headers.Authorization = `Bearer ${settings.apiToken}`;
  }
  headers["X-CSRF-Token"] = await getCsrfToken(settings.apiBaseUrl, headers);

  const response = await fetch(getCaptureEndpoint(settings.apiBaseUrl), {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(toApiItemRequest(entry.payload))
  });

  if (!response.ok) {
    const error = await readApiError(response);
    const requestError = new Error(error.message);
    requestError.code = error.code;
    requestError.retryable = error.retryable;
    throw requestError;
  }

  return response.json().catch(() => ({}));
}

async function syncEntry(entry, { force = false } = {}) {
  const current = await queue.get(entry.id);
  if (!current) {
    return { status: "removed" };
  }
  if (!force && current.status === "failed" && current.next_retry_at > Date.now()) {
    return { status: "waiting" };
  }

  const syncing = {
    ...current,
    status: "syncing",
    last_error: "",
    updated_at: Date.now()
  };
  await queue.put(syncing);
  await updateQueueSummary();

  try {
    const response = await uploadEntry(syncing);
    const serverStatus = response.processing_status || response.item?.indexStatus || response.status || "processing";
    const finalStatus = serverStatus === "duplicate" ? "duplicate" : isSuccessStatus(serverStatus) ? "indexed" : "processing";
    await queue.remove(syncing.id);
    await rememberContentHash(syncing.payload.content_hash);
    await saveSettings({
      lastCaptureStatus: {
        status: finalStatus,
        message: response.message || (finalStatus === "indexed" ? "已保存并完成索引" : "已保存，正在索引"),
        updatedAt: new Date().toISOString(),
        url: syncing.payload.source_url,
        contentHash: syncing.payload.content_hash,
        serverId: response.id || response.item_id || ""
      }
    });
    await updateQueueSummary();
    return { status: finalStatus, response };
  } catch (error) {
    const attempts = (syncing.attempts || 0) + 1;
    const delay = Math.min(60 * 60 * 1000, 2 ** Math.min(attempts, 8) * 1000);
    const failed = {
      ...syncing,
      status: "failed",
      attempts,
      next_retry_at: error.retryable === false ? Number.MAX_SAFE_INTEGER : Date.now() + delay,
      last_error: error.message || "Sync failed",
      updated_at: Date.now()
    };
    await queue.put(failed);
    await setCaptureStatus("failed", failed.last_error, {
      retryable: error.retryable !== false,
      url: syncing.payload.source_url,
      contentHash: syncing.payload.content_hash
    });
    return { status: "failed", error: failed.last_error };
  }
}

async function syncDueEntries() {
  if (syncPromise) {
    return syncPromise;
  }

  syncPromise = (async () => {
    const entries = await queue.due();
    const results = [];
    for (const entry of entries) {
      results.push(await syncEntry(entry));
    }
    await updateQueueSummary();
    return results;
  })().finally(() => {
    syncPromise = null;
  });

  return syncPromise;
}

async function capture(mode, options = {}, contextSelection = "", tabId = null) {
  const tab = await getActiveTab(tabId);
  const extraction = await extractFromTab(tab, mode, contextSelection);
  let screenshotDataUrl = "";
  if (mode === "screenshot") {
    screenshotDataUrl = await captureVisibleScreenshot(tab.windowId);
  }

  const payload = await makeCapturePayload(extraction, {
    ...options,
    captureMethod: mode,
    screenshotDataUrl
  });
  const previous = await queue.findByHash(payload.content_hash);
  const settings = await extensionSettings();
  const alreadyUploaded = (settings.recentContentHashes || []).includes(payload.content_hash);
  if (alreadyUploaded || previous?.status === "indexed" || previous?.status === "duplicate") {
    await setCaptureStatus("duplicate", "检测到相同内容，已跳过重复提交", {
      url: payload.source_url,
      contentHash: payload.content_hash
    });
    return { status: "duplicate", contentHash: payload.content_hash };
  }

  const entry = {
    id: payload.idempotency_key,
    payload,
    status: "pending",
    attempts: 0,
    next_retry_at: 0,
    last_error: "",
    created_at: Date.now(),
    updated_at: Date.now()
  };
  await queue.put(entry);
  await setCaptureStatus("queued", "已加入同步队列", { url: payload.source_url, contentHash: payload.content_hash });
  return syncEntry(entry, { force: true });
}

async function retryFailed() {
  const entries = await queue.all();
  for (const entry of entries.filter((item) => item.status === "failed")) {
    await queue.put({ ...entry, status: "pending", next_retry_at: 0, updated_at: Date.now() });
  }
  return syncDueEntries();
}

async function loadMetadata() {
  const settings = await extensionSettings();
  const headers = settings.apiToken ? { Authorization: `Bearer ${settings.apiToken}` } : {};
  const readList = async (url) => {
    const response = await fetch(url, { headers, credentials: "include" });
    if (!response.ok) {
      throw new Error(`Metadata request failed with status ${response.status}`);
    }
    const body = await response.json();
    return Array.isArray(body) ? body : body.items || body.data || [];
  };

  try {
    const [collections, tags] = await Promise.all([
      readList(getCollectionsEndpoint(settings.apiBaseUrl)),
      readList(getTagsEndpoint(settings.apiBaseUrl))
    ]);
    return { collections, tags, error: "" };
  } catch (error) {
    return { collections: [], tags: [], error: error.message || "Metadata unavailable" };
  }
}

async function testConnection(settings) {
  const headers = settings.apiToken ? { Authorization: `Bearer ${settings.apiToken}` } : {};
  const response = await fetch(getHealthEndpoint(settings.apiBaseUrl), { headers, credentials: "include" });
  if (!response.ok) {
    const error = await readApiError(response);
    throw new Error(error.message);
  }
  return response.json().catch(() => ({ ok: true }));
}

async function createContextMenus() {
  const { text } = await loadLanguage();
  chrome.action.setTitle({ title: text("saveTo") });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "memodock-capture-page",
      title: text("pageMenu"),
      contexts: ["page", "frame", "selection", "link", "image"]
    });
    chrome.contextMenus.create({
      id: "memodock-capture-selection",
      title: text("selectionMenu"),
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "memodock-capture-url",
      title: text("urlMenu"),
      contexts: ["page", "frame", "link"]
    });
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.language) createContextMenus();
});

chrome.runtime.onInstalled.addListener(() => {
  createContextMenus();
  chrome.alarms.create("memodock-sync", { periodInMinutes: 1 });
  updateQueueSummary();
});

chrome.runtime.onStartup.addListener(() => {
  createContextMenus();
  chrome.alarms.create("memodock-sync", { periodInMinutes: 1 });
  syncDueEntries();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "memodock-sync") {
    syncDueEntries();
  }
});

chrome.contextMenus.onClicked.addListener((info) => {
  const mode =
    info.menuItemId === "memodock-capture-selection"
      ? "selection"
      : info.menuItemId === "memodock-capture-url"
        ? "url"
        : "page";
  capture(mode, {}, info.selectionText || "", info.tabId).catch((error) => {
    setCaptureStatus("failed", error.message || "Capture failed", { retryable: false });
  });
});

chrome.commands.onCommand.addListener((command) => {
  const mode =
    command === "capture-selection"
      ? "selection"
      : command === "capture-url"
        ? "url"
        : command === "capture-screenshot"
          ? "screenshot"
          : "page";
  capture(mode).catch((error) => {
    setCaptureStatus("failed", error.message || "Capture failed", { retryable: false });
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "capture":
        return capture(message.mode || "page", message.options || {}, message.selectionText || "");
      case "get-status":
        return {
          status: (await chrome.storage.local.get("lastCaptureStatus")).lastCaptureStatus || null,
          queue: await updateQueueSummary()
        };
      case "retry-failed":
        return retryFailed();
      case "load-metadata":
        return loadMetadata();
      case "get-settings":
        return extensionSettings();
      case "save-settings":
        {
          const apiBaseUrl = String(message.settings?.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
          const permissionGranted = await requestApiPermission(apiBaseUrl);
          await saveSettings({
            apiBaseUrl,
            apiToken: String(message.settings?.apiToken || "")
          });
          return { ok: true, permissionGranted };
        }
      case "test-connection":
        await requestApiPermission(message.settings?.apiBaseUrl || DEFAULT_API_BASE_URL);
        return testConnection(message.settings || {});
      default:
        return { error: "Unknown message type" };
    }
  })()
    .then(sendResponse)
    .catch((error) => sendResponse({ error: error.message || "Extension request failed" }));
  return true;
});

createContextMenus();
