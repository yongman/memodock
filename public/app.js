import { buildCapture, normalizeUrl } from "./lib/capture.js";
import { askQuestion, fetchInbox, fetchItem, searchItems, syncCapture } from "./lib/api.js";
import { findCaptureByKey, getCapture, getCaptures, putCapture, takeShared } from "./lib/store.js";

const elements = {
  captureForm: document.querySelector("#capture-form"),
  captureTitle: document.querySelector("#capture-title"),
  captureBody: document.querySelector("#capture-body"),
  captureUrl: document.querySelector("#capture-url"),
  captureFiles: document.querySelector("#capture-files"),
  captureMessage: document.querySelector("#capture-message"),
  inboxList: document.querySelector("#inbox-list"),
  queueCount: document.querySelector("#queue-count"),
  syncIndicator: document.querySelector("#sync-indicator"),
  refreshButton: document.querySelector("#refresh-button"),
  searchForm: document.querySelector("#search-form"),
  searchInput: document.querySelector("#search-input"),
  searchResults: document.querySelector("#search-results"),
  askForm: document.querySelector("#ask-form"),
  questionInput: document.querySelector("#question-input"),
  answerPanel: document.querySelector("#answer-panel"),
  installButton: document.querySelector("#install-button")
};

let deferredInstallPrompt;

boot();

async function boot() {
  registerServiceWorker();
  window.addEventListener("online", syncPendingCaptures);
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    elements.installButton.hidden = false;
  });
  elements.installButton.addEventListener("click", installApp);
  elements.captureForm.addEventListener("submit", handleCaptureSubmit);
  elements.refreshButton.addEventListener("click", refreshInbox);
  elements.searchForm.addEventListener("submit", handleSearch);
  elements.askForm.addEventListener("submit", handleQuestion);
  await importSharedCaptures();
  await syncPendingCaptures();
  await refreshInbox();
  openDeepLink();
}

async function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    try { await navigator.serviceWorker.register("/sw.js", { scope: "/" }); } catch (error) { console.warn("Service worker registration failed", error); }
  }
}

async function installApp() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = undefined;
  elements.installButton.hidden = true;
}

async function importSharedCaptures() {
  const shared = await takeShared();
  if (!shared.length) return;
  const latest = shared.at(-1);
  elements.captureTitle.value = latest.title;
  elements.captureBody.value = latest.text;
  elements.captureUrl.value = latest.url;
  for (const file of latest.files || []) {
    const transfer = new DataTransfer();
    const blob = new File([file.blob], file.name, { type: file.type });
    transfer.items.add(blob);
    elements.captureFiles.files = transfer.files;
  }
  elements.captureMessage.textContent = `已接收分享内容${shared.length > 1 ? `（${shared.length} 条）` : ""}，点击保存到 Inbox`;
  elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function handleCaptureSubmit(event) {
  event.preventDefault();
  const files = [...elements.captureFiles.files];
  const capture = buildCapture({
    title: elements.captureTitle.value,
    body: elements.captureBody.value,
    sourceUrl: elements.captureUrl.value,
    files,
    captureMethod: new URLSearchParams(location.search).has("shared") ? "android_share" : "pwa"
  });
  const existing = await findCaptureByKey(capture.idempotencyKey);
  if (existing) {
    elements.captureMessage.textContent = "这条内容已经在 Inbox 中，已避免重复保存";
    await refreshInbox();
    return;
  }
  await putCapture(capture);
  elements.captureForm.reset();
  elements.captureMessage.textContent = "已保存到本机队列，正在同步";
  await syncPendingCaptures();
  await refreshInbox();
}

async function syncPendingCaptures() {
  if (!navigator.onLine) {
    setSyncStatus("离线，内容保存在本机");
    await updateQueueCount();
    return;
  }
  const captures = await getCaptures();
  const pending = captures.filter((capture) => capture.status === "pending" || capture.status === "failed");
  if (!pending.length) {
    setSyncStatus("已同步");
    await updateQueueCount();
    return;
  }
  setSyncStatus(`同步中 · ${pending.length} 条`);
  for (const capture of pending) {
    await putCapture({ ...capture, status: "syncing", lastError: "" });
    try {
      const result = await syncCapture(capture);
      await putCapture({
        ...capture,
        status: "synced",
        serverId: result?.id || result?.item?.id || capture.serverId,
        lastError: ""
      });
    } catch (error) {
      await putCapture({
        ...capture,
        status: "failed",
        retryCount: (capture.retryCount || 0) + 1,
        lastError: error.message || "同步失败"
      });
    }
  }
  const remaining = (await getCaptures()).filter((capture) => capture.status === "pending" || capture.status === "failed");
  setSyncStatus(remaining.length ? `${remaining.length} 条待同步` : "已同步");
  await updateQueueCount();
}

async function refreshInbox() {
  const localCaptures = await getCaptures();
  let serverItems = [];
  try {
    const response = await fetchInbox();
    serverItems = asItems(response);
  } catch {
    // Local captures keep the Inbox usable while the API is unavailable.
  }
  const items = mergeItems(serverItems, localCaptures);
  renderItems(items);
  await updateQueueCount();
}

function mergeItems(serverItems, localCaptures) {
  const mappedLocal = localCaptures.map((capture) => ({
    id: capture.serverId || capture.id,
    title: capture.title,
    body: capture.body,
    source_url: capture.sourceUrl,
    created_at: capture.createdAt,
    sync_status: capture.status,
    sync_error: capture.lastError,
    localCapture: capture
  }));
  const knownKeys = new Set(mappedLocal.map((item) => `${item.title}\n${item.body}\n${normalizeUrl(item.source_url || "")}`));
  const remote = serverItems.filter((item) => !knownKeys.has(`${item.title || ""}\n${item.body || item.content || ""}\n${normalizeUrl(item.source_url || item.sourceUrl || "")}`));
  return [...mappedLocal, ...remote].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

function renderItems(items) {
  elements.inboxList.replaceChildren();
  if (!items.length) {
    elements.inboxList.innerHTML = '<div class="empty-state">还没有内容。可以从 Android 分享菜单发送一条内容，或在上方快速记录。</div>';
    return;
  }
  for (const item of items) {
    const template = document.querySelector("#item-template").content.cloneNode(true);
    const card = template.querySelector(".item-card");
    const title = template.querySelector(".item-title");
    const body = template.querySelector(".item-body");
    const meta = template.querySelector(".item-meta");
    const status = template.querySelector(".item-status");
    const source = template.querySelector(".item-source");
    const retry = template.querySelector(".retry-button");
    title.textContent = item.title || "未命名记录";
    body.textContent = item.body || item.content || "（无正文）";
    meta.textContent = formatDate(item.created_at);
    status.textContent = statusLabel(item.sync_status || item.status);
    if (item.source_url || item.sourceUrl) {
      source.href = item.source_url || item.sourceUrl;
      source.textContent = item.source_url || item.sourceUrl;
    } else {
      source.remove();
    }
    const localCapture = item.localCapture;
    if (localCapture?.status === "failed") {
      retry.hidden = false;
      retry.title = localCapture.lastError;
      retry.addEventListener("click", async () => {
        await putCapture({ ...localCapture, status: "pending" });
        await syncPendingCaptures();
        await refreshInbox();
      });
    }
    if (item.id) {
      card.addEventListener("click", (event) => {
        if (event.target.closest("a,button")) return;
        history.pushState({}, "", `#note/${encodeURIComponent(item.id)}`);
        openDeepLink();
      });
    }
    elements.inboxList.append(template);
  }
}

async function handleSearch(event) {
  event.preventDefault();
  const query = elements.searchInput.value.trim();
  if (!query) return;
  elements.searchResults.textContent = "搜索中…";
  try {
    const response = await searchItems(query);
    const results = asItems(response);
    renderSearchResults(results);
  } catch {
    const local = (await getCaptures()).filter((capture) => `${capture.title}\n${capture.body}\n${capture.sourceUrl}`.toLowerCase().includes(query.toLowerCase()));
    renderSearchResults(local);
  }
}

function renderSearchResults(results) {
  elements.searchResults.replaceChildren();
  if (!results.length) {
    elements.searchResults.textContent = "没有找到匹配内容";
    return;
  }
  for (const result of results.slice(0, 20)) {
    const button = document.createElement("button");
    button.className = "text-button";
    button.textContent = result.title || "未命名记录";
    button.addEventListener("click", () => {
      const id = result.id || result.serverId;
      if (id) {
        history.pushState({}, "", `#note/${encodeURIComponent(id)}`);
        openDeepLink();
      }
    });
    elements.searchResults.append(button);
  }
}

async function handleQuestion(event) {
  event.preventDefault();
  const question = elements.questionInput.value.trim();
  if (!question) return;
  elements.answerPanel.textContent = "思考中…";
  try {
    const response = await askQuestion(question);
    elements.answerPanel.textContent = formatAnswer(response);
  } catch {
    elements.answerPanel.textContent = "当前无法连接 AI 服务。你的内容仍已保存在 Inbox，配置 API 后可以再次提问。";
  }
}

function formatAnswer(response) {
  const answer = response.answer || response.content || response.message || "没有生成回答";
  const citations = response.citations || [];
  const citationText = citations.length ? `\n\n引用\n${citations.map((citation, index) => `[${index + 1}] ${citation.title || "来源"}${citation.url ? ` · ${citation.url}` : ""}`).join("\n")}` : "";
  return `${answer}${citationText}`;
}

function asItems(response) {
  if (Array.isArray(response)) return response;
  if (Array.isArray(response?.items)) return response.items;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

async function openDeepLink() {
  const match = location.hash.match(/^#note\/(.+)$/);
  if (!match) return;
  const id = decodeURIComponent(match[1]);
  const local = await getCapture(id);
  if (local) {
    elements.captureTitle.value = local.title;
    elements.captureBody.value = local.body;
    elements.captureUrl.value = local.sourceUrl;
    elements.captureMessage.textContent = local.lastError || statusLabel(local.status);
    elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  try {
    const item = await fetchItem(id);
    elements.captureTitle.value = item.title || "";
    elements.captureBody.value = item.body || item.content || "";
    elements.captureUrl.value = item.source_url || item.sourceUrl || "";
    elements.captureMessage.textContent = "已打开笔记";
    elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    elements.captureMessage.textContent = "找不到这条笔记，可能已被删除或尚未同步";
  }
}

function statusLabel(status) {
  return {
    pending: "待同步",
    syncing: "同步中",
    failed: "同步失败",
    synced: "已同步",
    indexed: "已索引"
  }[status] || "Inbox";
}

function formatDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function updateQueueCount() {
  const count = (await getCaptures()).filter((capture) => capture.status !== "synced").length;
  elements.queueCount.textContent = `${count} 条待同步`;
}

function setSyncStatus(text) {
  elements.syncIndicator.textContent = text;
}

window.addEventListener("popstate", openDeepLink);
