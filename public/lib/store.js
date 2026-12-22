import { legacyUntitledKeys } from "./capture.js";

const DATABASE_NAME = "memodock";
const DATABASE_VERSION = 1;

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
      if (!database.objectStoreNames.contains("shared")) {
        database.createObjectStore("shared", { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(storeName, mode, callback) {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, mode);
  const result = await callback(transaction.objectStore(storeName));
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  database.close();
  return result;
}

export async function putCapture(capture) {
  return withStore("captures", "readwrite", (store) => requestResult(store.put(capture)));
}

export async function getCapture(id) {
  return withStore("captures", "readonly", (store) => requestResult(store.get(id)));
}

export async function getCaptures() {
  return withStore("captures", "readonly", (store) => requestResult(store.getAll())).then((captures) => captures.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
}

export async function enqueueCapture(capture) {
  return withStore("captures", "readwrite", async (store) => {
    const index = store.index("idempotencyKey");
    if (await requestResult(index.getKey(capture.idempotencyKey))) return false;
    for (const key of legacyUntitledKeys(capture)) {
      const previous = await requestResult(index.get(key));
      if (previous && previous.titleProvided === undefined) return false;
    }
    await requestResult(store.add(capture));
    return true;
  });
}

export async function putShared(shared) {
  return withStore("shared", "readwrite", (store) => requestResult(store.put(shared)));
}

export async function takeShared() {
  return withStore("shared", "readwrite", async (store) => {
    const records = await requestResult(store.getAll());
    for (const record of records) store.delete(record.id);
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  });
}
