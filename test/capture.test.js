import test from "node:test";
import assert from "node:assert/strict";
import { buildCapture, captureToFormData, createCaptureKey, legacyUntitledKeys, normalizeUrl } from "../public/lib/capture.js";

test("normalizes URLs for duplicate detection", () => {
  assert.equal(normalizeUrl(" HTTPS://Example.COM:443/article#comments "), "https://example.com/article");
  assert.equal(normalizeUrl("not a url"), "not a url");
});

test("uses a stable idempotency key for equivalent captures", () => {
  const first = createCaptureKey({ title: "A", body: "Text", sourceUrl: "https://EXAMPLE.com:443/a#x" });
  const second = createCaptureKey({ title: "A", body: "Text", sourceUrl: "https://example.com/a" });
  assert.equal(first, second);
});

test("attachment-only captures keep display labels out of the key and sync payload", () => {
  const files = [new File(["pdf"], "memo.pdf")];
  const capture = buildCapture({ title: " ", files });
  assert.equal(capture.idempotencyKey, createCaptureKey({ attachments: files }));
  assert.equal(captureToFormData(capture).get("title"), "");
  for (const title of ["未命名记录", "Untitled item"]) {
    const literal = buildCapture({ title, files });
    assert.equal(literal.titleProvided, true);
    assert.equal(captureToFormData(literal).get("title"), title);
    assert.notEqual(literal.idempotencyKey, capture.idempotencyKey);
    assert.ok(legacyUntitledKeys(capture).includes(literal.idempotencyKey));
    assert.deepEqual(legacyUntitledKeys(literal), []);
  }
});

test("builds a share capture with attachment metadata", () => {
  const file = new File(["pdf"], "note.pdf", { type: "application/pdf" });
  const capture = buildCapture({
    title: "",
    body: "https://example.com",
    sourceUrl: "https://example.com",
    files: [file],
    captureMethod: "android_share",
    createdAt: "2026-12-20T00:00:00.000Z"
  });
  assert.equal(capture.title, "example.com");
  assert.equal(capture.captureMethod, "android_share");
  assert.deepEqual(capture.attachments[0], {
    name: "note.pdf",
    type: "application/pdf",
    size: 3,
    blob: file
  });
});
