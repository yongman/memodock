const HASH_OFFSET = 2166136261;
const HASH_PRIME = 16777619;

export function normalizeUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(value.trim());
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = "";
    }
    return url.toString();
  } catch {
    return value.trim();
  }
}

export function hashText(value) {
  let hash = HASH_OFFSET;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, HASH_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function createCaptureKey({ title = "", body = "", sourceUrl = "", attachments = [] }) {
  const attachmentKey = attachments.map((file) => `${file.name}:${file.type}:${file.size}`).join("|");
  return `memodock-${hashText([title.trim(), body.trim(), normalizeUrl(sourceUrl), attachmentKey].join("\n"))}`;
}

export function buildCapture({ title = "", body = "", sourceUrl = "", files = [], captureMethod = "manual", createdAt = new Date().toISOString() }) {
  const cleanTitle = title.trim() || inferTitle({ body, sourceUrl });
  const cleanBody = body.trim();
  const normalizedUrl = normalizeUrl(sourceUrl);
  const capture = {
    id: crypto.randomUUID(),
    idempotencyKey: createCaptureKey({ title: cleanTitle, body: cleanBody, sourceUrl, attachments: files }),
    title: cleanTitle,
    titleProvided: Boolean(title.trim()),
    body: cleanBody,
    sourceUrl: sourceUrl.trim(),
    sourceUrlNormalized: normalizedUrl,
    captureMethod,
    createdAt,
    status: "pending",
    retryCount: 0,
    lastError: "",
    serverId: "",
    attachments: files.map((file) => ({
      name: file.name,
      type: file.type || "application/octet-stream",
      size: file.size,
      blob: file
    }))
  };
  return capture;
}

export function inferTitle({ body = "", sourceUrl = "" }) {
  if (sourceUrl) {
    try { return new URL(sourceUrl).hostname; } catch { /* use text below */ }
  }
  const firstLine = body.trim().split(/\r?\n/)[0];
  return firstLine.slice(0, 80);
}

// Older receivers hashed the UI label for attachment-only shares. Use the
// original file types here, just as buildCapture does before normalizing them.
export function legacyUntitledKeys(capture) {
  if (capture.title || capture.body || capture.sourceUrl) return [];
  const attachments = capture.attachments.map(file => file.blob);
  return ["未命名记录", "Untitled item"].map(title => createCaptureKey({ title, attachments }));
}

export function captureToFormData(capture) {
  const formData = new FormData();
  formData.set("client_id", capture.id);
  formData.set("idempotency_key", capture.idempotencyKey);
  formData.set("title", capture.title);
  formData.set("body", capture.body);
  formData.set("source_url", capture.sourceUrl);
  formData.set("source_url_normalized", capture.sourceUrlNormalized);
  formData.set("capture_method", capture.captureMethod);
  formData.set("captured_at", capture.createdAt);
  for (const attachment of capture.attachments || []) {
    if (attachment.blob instanceof Blob) {
      formData.append("attachments", attachment.blob, attachment.name);
    }
    formData.append("attachment_metadata", JSON.stringify({
      name: attachment.name,
      type: attachment.type,
      size: attachment.size
    }));
  }
  return formData;
}
