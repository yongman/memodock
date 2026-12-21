import { applyLanguage, locale, showMessage, t } from "./lib/language.js";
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
let visibleItems = [];
let visibleResults;
let lastAnswer;

const language = document.querySelector("#language");
language.value = locale;
applyLanguage(locale);
language.addEventListener("change", () => {
  try {
    localStorage.setItem("memodock-language", language.value);
  } catch {
    // Keep the live preference when storage is blocked.
  }
  applyLanguage(language.value);
  renderItems(visibleItems);
  if (visibleResults) renderSearchResults(visibleResults);
  if (lastAnswer) elements.answerPanel.textContent = formatAnswer(lastAnswer);
});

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
  elements.captureFiles.addEventListener("change", showFileNames);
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

function showFileNames() {
  document.querySelector("#selected-files").textContent = Array.from(elements.captureFiles.files, file => file.name).join(", ");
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
  showFileNames();
  showMessage(elements.captureMessage, "Shares received: {count}. Save to Inbox to keep this draft.", shared.length);
  elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function handleCaptureSubmit(event) {
  event.preventDefault();
  const files = [...elements.captureFiles.files];
  const hasContent = elements.captureBody.value.trim() || elements.captureUrl.value.trim();
  const capture = buildCapture({
    title: elements.captureTitle.value.trim() || (hasContent ? "" : t("Untitled item")),
    body: elements.captureBody.value,
    sourceUrl: elements.captureUrl.value,
    files,
    captureMethod: new URLSearchParams(location.search).has("shared") ? "android_share" : "pwa"
  });
  const existing = await findCaptureByKey(capture.idempotencyKey);
  if (existing) {
    showMessage(elements.captureMessage, "Already in Inbox. Duplicate skipped.");
    await refreshInbox();
    return;
  }
  await putCapture(capture);
  elements.captureForm.reset();
  showFileNames();
  showMessage(elements.captureMessage, "Saved on this device. Syncing…");
  await syncPendingCaptures();
  await refreshInbox();
}

async function syncPendingCaptures() {
  if (!navigator.onLine) {
    showMessage(elements.syncIndicator, "Offline. Saved on this device.");
    await updateQueueCount();
    return;
  }
  const captures = await getCaptures();
  const pending = captures.filter((capture) => capture.status === "pending" || capture.status === "failed");
  if (!pending.length) {
    showMessage(elements.syncIndicator, "Synced");
    await updateQueueCount();
    return;
  }
  showMessage(elements.syncIndicator, "Syncing · {count}", pending.length);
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
        lastError: error.message || "Sync failed"
      });
    }
  }
  const remaining = (await getCaptures()).filter((capture) => capture.status === "pending" || capture.status === "failed");
  showMessage(elements.syncIndicator, remaining.length ? "Pending sync: {count}" : "Synced", remaining.length);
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
  visibleItems = items;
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
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = t("No items yet. Share from Android or capture a note above.");
    elements.inboxList.append(empty);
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
    title.textContent = item.title || t("Untitled item");
    body.textContent = item.body || item.content || t("(No body text)");
    meta.textContent = formatDate(item.created_at);
    status.textContent = t(statusLabel(item.sync_status || item.status));
    retry.textContent = t("Retry sync");
    if (item.source_url || item.sourceUrl) {
      source.href = item.source_url || item.sourceUrl;
      source.textContent = item.source_url || item.sourceUrl;
    } else {
      source.remove();
    }
    const localCapture = item.localCapture;
    if (localCapture?.status === "failed") {
      retry.hidden = false;
      retry.title = t("Sync failed");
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
  visibleResults = undefined;
  showMessage(elements.searchResults, "Searching…");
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
  visibleResults = results;
  delete elements.searchResults.dataset.text;
  elements.searchResults.replaceChildren();
  if (!results.length) {
    showMessage(elements.searchResults, "No matches found");
    return;
  }
  for (const result of results.slice(0, 20)) {
    const button = document.createElement("button");
    button.className = "text-button";
    button.textContent = result.title || t("Untitled item");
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
  lastAnswer = null;
  showMessage(elements.answerPanel, "Thinking…");
  try {
    const response = await askQuestion(question);
    lastAnswer = response;
    delete elements.answerPanel.dataset.text;
    elements.answerPanel.textContent = formatAnswer(response);
  } catch {
    showMessage(elements.answerPanel, "AI unavailable. Your items are in the Inbox. Configure the API and try again.");
  }
}

function formatAnswer(response) {
  const answer = response.answer || response.content || response.message || t("No answer generated");
  const citations = response.citations || [];
  const citationText = citations.length ? `\n\n${t("Citations")}\n${citations.map((citation, index) => `[${index + 1}] ${citation.title || t("Source")}${citation.url ? ` · ${citation.url}` : ""}`).join("\n")}` : "";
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
    showMessage(elements.captureMessage, statusLabel(local.status));
    elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  try {
    const item = await fetchItem(id);
    elements.captureTitle.value = item.title || "";
    elements.captureBody.value = item.body || item.content || "";
    elements.captureUrl.value = item.source_url || item.sourceUrl || "";
    showMessage(elements.captureMessage, "Note opened");
    elements.captureForm.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    showMessage(elements.captureMessage, "Note unavailable. It may have been deleted or still be waiting to sync.");
  }
}

function statusLabel(status) {
  return {
    pending: "Pending",
    syncing: "Syncing",
    failed: "Sync failed",
    synced: "Synced",
    indexed: "Indexed"
  }[status] || "Inbox";
}

function formatDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function updateQueueCount() {
  const count = (await getCaptures()).filter((capture) => capture.status !== "synced").length;
  showMessage(elements.queueCount, "Pending sync: {count}", count);
}

window.addEventListener("popstate", openDeepLink);
