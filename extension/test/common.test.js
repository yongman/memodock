import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalizeUrl,
  getCaptureEndpoint,
  getHealthEndpoint,
  makeCapturePayload,
  normalizeWhitespace,
  parseTags,
  sha256,
  toApiItemRequest
} from "../src/common.js";

test("canonicalizeUrl removes tracking parameters and hashes", () => {
  assert.equal(
    canonicalizeUrl("HTTPS://Example.COM:443/article/?utm_source=mail&lang=zh#comments"),
    "https://example.com/article?lang=zh"
  );
});

test("normalizeWhitespace keeps readable paragraphs", () => {
  assert.equal(normalizeWhitespace("  中文  article \n\n\n  code\t sample  "), "中文 article\n\ncode sample");
});

test("parseTags accepts comma and newline separated values", () => {
  assert.deepEqual(parseTags("research, 中文\nresearch"), ["research", "中文"]);
});

test("sha256 is stable for content hashes", async () => {
  assert.equal(
    await sha256("MemoDock"),
    "fde1ef6984219bda106b3d9cb2b801da42bdd3ace231ac9d9151432e9d2f75cb"
  );
});

test("makeCapturePayload carries source metadata, selection and idempotency", async () => {
  const payload = await makeCapturePayload(
    {
      url: "https://example.com/article?utm_source=test",
      title: "Example",
      author: "Ada",
      published_at: "2026-12-20",
      site_name: "Example",
      content: "中文 English 123 code()",
      selection_text: "English",
      selection_context: "中文 [..] 123",
      snapshot_html: "<article>safe</article>",
      capture_method: "selection"
    },
    {
      idempotencyKey: "fixed-key",
      collectionId: "collection-1",
      tags: "research,中文",
      note: "Read this"
    }
  );

  assert.equal(payload.idempotency_key, "fixed-key");
  assert.equal(payload.canonical_url, "https://example.com/article");
  assert.equal(payload.capture_method, "selection");
  assert.deepEqual(payload.tags, ["research", "中文"]);
  assert.equal(payload.collection_id, "collection-1");
  assert.equal(payload.selection_text, "English");
  assert.equal(payload.content_hash.length, 64);
});

test("capture endpoint is stable for a root API URL", () => {
  assert.equal(getCaptureEndpoint("http://localhost:4000"), "http://localhost:4000/api/v1/items");
  assert.equal(getCaptureEndpoint("http://localhost:4000/api/v1"), "http://localhost:4000/api/v1/items");
  assert.equal(getHealthEndpoint("http://localhost:4000"), "http://localhost:4000/healthz");
});

test("toApiItemRequest matches the foundation item API and retains rich capture data", async () => {
  const payload = await makeCapturePayload(
    {
      url: "https://example.com",
      title: "Example",
      content: "Article body",
      capture_method: "page"
    },
    { idempotencyKey: "fixed-key" }
  );

  const request = toApiItemRequest(payload);
  assert.deepEqual(
    {
      title: request.title,
      body: request.body,
      type: request.type,
      sourceUrl: request.sourceUrl,
      idempotencyKey: request.idempotencyKey
    },
    {
      title: "Example",
      body: "Article body",
      type: "clip",
      sourceUrl: "https://example.com",
      idempotencyKey: "fixed-key"
    }
  );
  assert.equal(request.capture.content_hash, payload.content_hash);
});
