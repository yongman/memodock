import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("declares an Android-compatible Web Share Target", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url)));
  assert.equal(manifest.share_target.action, "/share-target");
  assert.equal(manifest.share_target.method, "POST");
  assert.equal(manifest.share_target.enctype, "multipart/form-data");
  assert.deepEqual(manifest.share_target.params.files[0].accept, ["image/*", "application/pdf"]);
});

test("Docker web manifest keeps the share target and icon contract", async () => {
  const manifest = JSON.parse(await readFile(new URL("../apps/web/public/manifest.webmanifest", import.meta.url)));
  assert.equal(manifest.share_target.action, "/share-target");
  assert.equal(manifest.share_target.method, "POST");
  assert.equal(manifest.icons[0].src, "/icons/icon.svg");
  assert.match(await readFile(new URL("../apps/web/public/icons/icon.svg", import.meta.url), "utf8"), /<svg/);
});

test("service worker persists share payloads before opening the app", async () => {
  const serviceWorker = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(serviceWorker, /requestUrl\.pathname === "\/share-target"/);
  assert.match(serviceWorker, /request\.formData\(\)/);
  assert.match(serviceWorker, /putShared/);
  assert.match(serviceWorker, /Response\.redirect\("\/\?shared=1"/);
  assert.match(serviceWorker, /requestUrl\.pathname\.startsWith\("\/api\/"\)/);
});
