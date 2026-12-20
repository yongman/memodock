export const EXTENSION_VERSION = "0.1.0";
export const DEFAULT_API_BASE_URL = "http://localhost:4000";
export const CAPTURE_SCHEMA_VERSION = "memodock.capture.v1";

const TRACKING_PARAMETERS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "utm_campaign",
  "utm_content",
  "utm_medium",
  "utm_source",
  "utm_term"
]);

export function canonicalizeUrl(input) {
  if (!input) {
    return "";
  }

  try {
    const url = new URL(input);
    url.hash = "";

    for (const parameter of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMETERS.has(parameter.toLowerCase()) || parameter.toLowerCase().startsWith("utm_")) {
        url.searchParams.delete(parameter);
      }
    }

    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = "";
    }
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }

    return url.toString();
  } catch {
    return input.trim();
  }
}

export function normalizeWhitespace(value) {
  return String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseTags(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((tag) => String(tag).trim()).filter(Boolean))];
  }

  return [
    ...new Set(
      String(value || "")
        .split(/[,\n]/)
        .map((tag) => tag.trim())
        .filter(Boolean)
    )
  ];
}

export function createIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }

  return `clip-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function sha256(value) {
  const encoded = new TextEncoder().encode(String(value || ""));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function getApiUrl(baseUrl, path) {
  const base = String(baseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
  const cleanPath = `/${String(path || "").replace(/^\/+/, "")}`;

  if (base.endsWith("/api/v1")) {
    return `${base}${cleanPath}`;
  }

  return `${base}/api/v1${cleanPath}`;
}

export function getCaptureEndpoint(baseUrl) {
  return getApiUrl(baseUrl, "/items");
}

export function getHealthEndpoint(baseUrl) {
  const base = String(baseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
  return base.endsWith("/api/v1") ? `${base.slice(0, -"/api/v1".length)}/healthz` : `${base}/healthz`;
}

export function getCollectionsEndpoint(baseUrl) {
  return getApiUrl(baseUrl, "/collections");
}

export function getTagsEndpoint(baseUrl) {
  return getApiUrl(baseUrl, "/tags");
}

export function toApiItemRequest(payload) {
  const type = payload.capture_method === "url" ? "link" : payload.capture_method === "page" ? "clip" : "clip";
  const body = payload.content || payload.selection_text || payload.source_url;

  return {
    title: payload.title,
    body,
    type,
    sourceUrl: payload.source_url || undefined,
    idempotencyKey: payload.idempotency_key,
    capture: payload
  };
}

export async function makeCapturePayload(extraction, options = {}) {
  const content = normalizeWhitespace(extraction.content);
  const selectionText = normalizeWhitespace(extraction.selection_text);
  const hashInput = [
    canonicalizeUrl(extraction.url),
    normalizeWhitespace(extraction.title),
    content,
    selectionText
  ].join("\n");
  const contentHash = extraction.content_hash || (await sha256(hashInput));
  const capturedAt = extraction.captured_at || new Date().toISOString();
  const idempotencyKey = options.idempotencyKey || createIdempotencyKey();
  const screenshotDataUrl = options.screenshotDataUrl || "";

  return {
    schema_version: CAPTURE_SCHEMA_VERSION,
    idempotency_key: idempotencyKey,
    source_url: extraction.url || "",
    canonical_url: canonicalizeUrl(extraction.url),
    title: normalizeWhitespace(extraction.title) || extraction.url || "Untitled capture",
    author: normalizeWhitespace(extraction.author),
    published_at: extraction.published_at || null,
    site_name: normalizeWhitespace(extraction.site_name),
    captured_at: capturedAt,
    capture_method: options.captureMethod || extraction.capture_method || "page",
    content_type: extraction.content_type || "text/html",
    content,
    selection_text: selectionText,
    selection_context: normalizeWhitespace(extraction.selection_context),
    snapshot_html: extraction.snapshot_html || "",
    extraction_error: extraction.extraction_error || "",
    content_hash: contentHash,
    language: extraction.language || "",
    collection_id: options.collectionId || null,
    tags: parseTags(options.tags),
    note: normalizeWhitespace(options.note),
    attachments: screenshotDataUrl
      ? [
          {
            kind: "screenshot",
            filename: `memodock-${contentHash.slice(0, 12)}.png`,
            mime_type: "image/png",
            data_url: screenshotDataUrl
          }
        ]
      : [],
    client: {
      name: "memodock-web-clipper",
      version: EXTENSION_VERSION
    }
  };
}

export async function readApiError(response) {
  let body = null;

  try {
    body = await response.clone().json();
  } catch {
    body = await response.text().catch(() => "");
  }

  const error = body?.error;
  const message =
    (typeof error === "object" && error?.message) ||
    (typeof error === "string" && error) ||
    body?.message ||
    (typeof body === "string" && body) ||
    response.statusText ||
    `Request failed with status ${response.status}`;

  return {
    code: (typeof error === "object" && error?.code) || body?.code || `HTTP_${response.status}`,
    message: String(message),
    retryable:
      response.status === 408 ||
      response.status === 425 ||
      response.status === 429 ||
      response.status >= 500
  };
}

export function isSuccessStatus(status) {
  return status === "indexed" || status === "completed" || status === "duplicate";
}
