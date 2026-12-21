# MemoDock cross-platform boundaries

MemoDock exposes a stable JSON capture contract under `/api/v1/items` and bearer-token authentication for integrations. A client can submit a note, link, selection or attachment without depending on the Web UI. The server remains the owner of authentication, privacy policy evaluation, idempotency, indexing state and conflict handling.

## Android and Web Share Target

The [React web app](../apps/web/) is the client served by Vite and Docker Compose. Open it over HTTPS in Android Chrome and use the browser's install option where available. Capture text, links and files directly in the inbox. Offline queuing in the open app covers captures without attachments.

The [web manifest](../apps/web/public/manifest.webmanifest) declares a multipart `POST /share-target` for text, URLs, images and PDFs. The [deployed service worker](../apps/web/public/sw.js) handles GET requests only. System shares therefore lack a receiver in this build.

The separate [static example](../public/) has a [share receiver](../public/sw.js) that writes to IndexedDB and redirects to a draft. Its [API client](../public/lib/api.js) uses unversioned paths. The [manifest tests](../test/manifest.test.js) exercise both manifests and check the static example's receiver. End-to-end Android sharing still requires integration with the React app and device verification. The repository contains no native APK.

## Firefox and Safari

The delivered extension is Chromium Manifest V3 and is validated as a standalone `extension/` directory. Firefox and Safari packaging is not included in this release.

The reusable path for those browsers is the capture API with a small host-specific adapter. The adapter should send the current URL, title, selected text, cleaned content, capture method, content hash and an idempotency key. It must use an API Token with the smallest scopes needed for the operation. The API does not require Chromium-specific permissions.

The Chromium extension uses `chrome.scripting`, `chrome.contextMenus`, `chrome.commands`, `chrome.tabs.captureVisibleTab` and IndexedDB queue APIs. Firefox adapters should map these calls to `browser.*`. Safari requires a Safari Web Extension wrapper and an iOS/macOS host application for distribution.

## iOS

On iOS, open the web app in the browser. Native iOS and system share integration remain future work.

The next native client can reuse the PWA payload shape and the same API Token or session boundary. It should add a native share extension, Keychain-backed session storage, background retry and a user-visible offline queue. The API has no client-side provider credentials, so the native client does not need to embed model keys.

## Verification boundary

The repository tests cover the capture payload contract, PWA Share Target declaration, service-worker persistence and Chromium manifest structure. Browser store installation, Firefox/Safari packaging, native iOS share invocation and external provider calls require device or vendor environments and are recorded as SKIPPED in the release review.
