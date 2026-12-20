# MemoDock cross-platform boundaries

MemoDock exposes a stable JSON capture contract under `/api/v1/items` and bearer-token authentication for integrations. A client can submit a note, link, selection or attachment without depending on the Web UI. The server remains the owner of authentication, privacy policy evaluation, idempotency, indexing state and conflict handling.

## Firefox and Safari

The delivered extension is Chromium Manifest V3 and is validated as a standalone `extension/` directory. Firefox and Safari packaging is not included in this release.

The reusable path for those browsers is the capture API with a small host-specific adapter. The adapter should send the current URL, title, selected text, cleaned content, capture method, content hash and an idempotency key. It must use an API Token with the smallest scopes needed for the operation. The API does not require Chromium-specific permissions.

The Chromium extension uses `chrome.scripting`, `chrome.contextMenus`, `chrome.commands`, `chrome.tabs.captureVisibleTab` and IndexedDB queue APIs. Firefox adapters should map these calls to `browser.*`. Safari requires a Safari Web Extension wrapper and an iOS/macOS host application for distribution.

## iOS

Native iOS is not delivered. The supported path is the installed PWA Web Share Target where supported by the browser. The PWA stores shared text, URLs, images and PDFs locally before it attempts synchronization. It can be opened from a shared citation or item link.

The next native client can reuse the PWA payload shape and the same API Token or session boundary. It should add a native share extension, Keychain-backed session storage, background retry and a user-visible offline queue. The API has no client-side provider credentials, so the native client does not need to embed model keys.

## Verification boundary

The repository tests cover the capture payload contract, PWA Share Target declaration, service-worker persistence and Chromium manifest structure. Browser store installation, Firefox/Safari packaging, native iOS share invocation and external provider calls require device or vendor environments and are recorded as SKIPPED in the release review.
