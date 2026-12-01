<!-- Synced from the shared source (see shared.json): change it there, not here. -->

# Installing from GitHub

The [latest release](../../releases/latest) holds the same files the browser stores got. Use them when a store doesn't offer the extension. The links below always download the latest release's files. A new version shows on the [releases page](../../releases) as a pre-release until every store offers it, and only then becomes the latest release.

## Firefox

1. In Firefox, click [`firefox.xpi`](../../releases/latest/download/firefox.xpi). It's the file Mozilla signed for its add-on store.
2. When Firefox asks whether to install it, allow it, then click **Add**.

If you saved the file instead, open `about:addons` in Firefox, click the gear icon, choose **Install Add-on From File...** and pick it.

It stays installed when Firefox restarts, and Firefox keeps it up to date from Mozilla's add-on store, like any other add-on, as long as the store lists it.

## Chrome, Edge and other Chromium browsers

1. Download [`chrome.zip`](../../releases/latest/download/chrome.zip). In Edge, take `edge.zip` from the [latest release](../../releases/latest) when it has one.
2. Unzip it into a folder you'll keep, for example in Documents. The browser loads the extension from that folder each time it starts, and keeps the extension's settings under the folder's location, so don't move, rename or delete it.
3. Open `chrome://extensions` (in Edge, `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and choose the folder.

A copy loaded this way doesn't update itself.

### Updating

1. Download the new [`chrome.zip`](../../releases/latest/download/chrome.zip) (or `edge.zip`) and unzip it.
2. Copy everything in it into your folder, replacing the files there.
3. On the extensions page, click the reload arrow on the extension's card.

Loading the new version from another folder adds a second copy instead, without your settings.
