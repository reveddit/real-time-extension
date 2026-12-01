<!-- Synced from the shared source (see shared.json): change it there, not here. -->

# Installing from GitHub

The [latest release](../../releases/latest) holds the same files the browser stores got. Use them when a store doesn't offer the extension, or doesn't offer its newest version yet.

## Firefox

1. Download `firefox.xpi` from the [latest release](../../releases/latest). It's the file Mozilla signed for its add-on store.
2. In Firefox, open `about:addons`, click the gear icon, and choose **Install Add-on From File...**. Pick the file, then click **Add**.

It stays installed when Firefox restarts, and Firefox keeps it up to date from Mozilla's add-on store, like any other add-on, as long as the store lists it.

## Chrome, Edge and other Chromium browsers

1. Download `chrome.zip` from the [latest release](../../releases/latest). In Edge, take `edge.zip` when the release has one.
2. Unzip it into a folder you'll keep, for example in Documents. The browser loads the extension from that folder each time it starts, and keeps the extension's settings under the folder's location, so don't move, rename or delete it.
3. Open `chrome://extensions` (in Edge, `edge://extensions`), turn on **Developer mode**, click **Load unpacked**, and choose the folder.

A copy loaded this way doesn't update itself.

### Updating

1. Download the new version's zip from the [latest release](../../releases/latest) and unzip it.
2. Copy everything in it into your folder, replacing the files there.
3. On the extensions page, click the reload arrow on the extension's card.

Loading the new version from another folder adds a second copy instead, without your settings.
