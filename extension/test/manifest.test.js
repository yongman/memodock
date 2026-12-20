import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Manifest V3 exposes the required extension entry points", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, "src/background.js");
  assert.equal(manifest.action.default_popup, "src/popup.html");
  assert.ok(manifest.permissions.includes("activeTab"));
  assert.ok(manifest.permissions.includes("scripting"));
  assert.ok(manifest.permissions.includes("contextMenus"));
  assert.ok(manifest.optional_host_permissions.includes("https://*/*"));
  assert.ok(manifest.commands["capture-page"]);
});

test("all manifest files exist", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "manifest.json"), "utf8"));
  const files = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    "src/popup.js",
    "src/popup.css",
    "src/options.js",
    "src/options.css"
  ];
  for (const file of files) {
    assert.equal(fs.existsSync(path.join(extensionRoot, file)), true, file);
  }
});
