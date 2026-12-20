import { captureToFormData } from "./capture.js";

const API_BASE = (window.MEMODOCK_API_BASE || "").replace(/\/$/, "");
let csrfToken = "";

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  if (options.method && !["GET", "HEAD", "OPTIONS"].includes(options.method.toUpperCase()) && csrfToken) {
    headers.set("x-csrf-token", csrfToken);
  }
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...options,
    headers
  });
  if (!response.ok) {
    let detail = `服务端返回 ${response.status}`;
    try {
      const payload = await response.json();
      detail = payload.message || payload.error || detail;
    } catch { /* keep status detail */ }
    throw new Error(detail);
  }
  if (response.status === 204) return null;
  const data = await response.json();
  if (data?.csrfToken) csrfToken = data.csrfToken;
  return data;
}

export async function syncCapture(capture) {
  return request("/api/items", {
    method: "POST",
    headers: {
      "Idempotency-Key": capture.idempotencyKey,
      "X-MemoDock-Client-Id": capture.id
    },
    body: captureToFormData(capture)
  });
}

export async function fetchInbox() {
  return request("/api/items?view=inbox&limit=50");
}

export async function searchItems(query) {
  return request(`/api/search?q=${encodeURIComponent(query)}&limit=20`);
}

export async function askQuestion(question) {
  return request("/api/ai/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, scope: "inbox" })
  });
}

export async function fetchItem(id) {
  return request(`/api/items/${encodeURIComponent(id)}`);
}
