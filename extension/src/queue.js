const DATABASE_NAME = "memodock-clipper";
const DATABASE_VERSION = 1;
const CAPTURE_STORE = "captures";

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
  });
}

export class CaptureQueue {
  constructor(indexedDb = globalThis.indexedDB) {
    this.indexedDb = indexedDb;
    this.databasePromise = null;
  }

  async open() {
    if (!this.indexedDb) {
      throw new Error("IndexedDB is unavailable");
    }

    if (!this.databasePromise) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = this.indexedDb.open(DATABASE_NAME, DATABASE_VERSION);
        request.onupgradeneeded = () => {
          const database = request.result;
          const store = database.createObjectStore(CAPTURE_STORE, { keyPath: "id" });
          store.createIndex("status", "status", { unique: false });
          store.createIndex("content_hash", "payload.content_hash", { unique: false });
          store.createIndex("next_retry_at", "next_retry_at", { unique: false });
          store.createIndex("created_at", "created_at", { unique: false });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Unable to open IndexedDB"));
      });
    }

    return this.databasePromise;
  }

  async put(entry) {
    const database = await this.open();
    const transaction = database.transaction(CAPTURE_STORE, "readwrite");
    transaction.objectStore(CAPTURE_STORE).put(entry);
    await transactionDone(transaction);
    return entry;
  }

  async get(id) {
    const database = await this.open();
    const transaction = database.transaction(CAPTURE_STORE, "readonly");
    return requestResult(transaction.objectStore(CAPTURE_STORE).get(id));
  }

  async remove(id) {
    const database = await this.open();
    const transaction = database.transaction(CAPTURE_STORE, "readwrite");
    transaction.objectStore(CAPTURE_STORE).delete(id);
    await transactionDone(transaction);
  }

  async all() {
    const database = await this.open();
    const transaction = database.transaction(CAPTURE_STORE, "readonly");
    return requestResult(transaction.objectStore(CAPTURE_STORE).getAll());
  }

  async findByHash(contentHash) {
    const entries = await this.all();
    return entries.find((entry) => entry.payload?.content_hash === contentHash);
  }

  async due(now = Date.now(), limit = 20) {
    const entries = await this.all();
    return entries
      .filter(
        (entry) =>
          (entry.status === "pending" || entry.status === "failed") &&
          (!entry.next_retry_at || entry.next_retry_at <= now)
      )
      .sort((left, right) => left.created_at - right.created_at)
      .slice(0, limit);
  }

  async counts() {
    const entries = await this.all();
    return entries.reduce(
      (summary, entry) => {
        if (entry.status === "pending" || entry.status === "syncing") {
          summary.pending += 1;
        }
        if (entry.status === "failed") {
          summary.failed += 1;
        }
        return summary;
      },
      { pending: 0, failed: 0 }
    );
  }
}
