const CACHE_NAME = "memodock-shell-v3";
const SHELL_FILES = [
  "/",
  "/index.html",
  "/styles.css",
  "/app.js",
  "/lib/capture.js",
  "/lib/store.js",
  "/lib/api.js",
  "/lib/language.js",
  "/manifest.en.webmanifest",
  "/manifest.webmanifest",
  "/icons/icon.svg"
];
const DATABASE_NAME = "memodock";
const DATABASE_VERSION = 1;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([
    caches.delete("memodock-shell-v1"),
    caches.delete("memodock-shell-v2")
  ]).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const requestUrl = new URL(event.request.url);
  if (requestUrl.pathname === "/share-target" && event.request.method === "POST") {
    event.respondWith(storeShareAndRedirect(event.request));
    return;
  }
  if (event.request.method !== "GET" || requestUrl.origin !== self.location.origin) return;
  if (requestUrl.pathname.startsWith("/api/")) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    const clone = response.clone();
    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
    return response;
  }).catch(() => caches.match("/index.html"))));
});

async function storeShareAndRedirect(request) {
  const form = await request.formData();
  const files = [];
  for (const entry of form.getAll("files")) {
    if (entry instanceof File && entry.size > 0) {
      files.push({ name: entry.name, type: entry.type, size: entry.size, blob: entry });
    }
  }
  await putShared({
    id: crypto.randomUUID(),
    title: String(form.get("title") || ""),
    text: String(form.get("text") || ""),
    url: String(form.get("url") || ""),
    files,
    createdAt: new Date().toISOString()
  });
  return Response.redirect("/?shared=1", 303);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("captures")) {
        const captures = database.createObjectStore("captures", { keyPath: "id" });
        captures.createIndex("createdAt", "createdAt");
        captures.createIndex("idempotencyKey", "idempotencyKey", { unique: true });
      }
      if (!database.objectStoreNames.contains("shared")) database.createObjectStore("shared", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putShared(record) {
  const database = await openDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction("shared", "readwrite");
    transaction.objectStore("shared").put(record);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}
