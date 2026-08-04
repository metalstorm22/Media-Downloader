# Media Shelf

A lightweight Manifest V3 Chrome extension that finds media on the current page and opens a full-page preview shelf. It supports images, GIFs, video, audio, CSS background images, media links, and media discovered through the browser's resource timing entries.

## Install locally

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and choose this folder.
4. Pin **Media Shelf**, open any normal web page, and click the extension icon.

You can also use `Alt+Shift+M` to open it. Press `Escape` or use the close button to return to the page.

## Notes

- Chrome prevents extensions from running on internal pages such as `chrome://extensions` and the Chrome Web Store.
- Downloads are placed in a `Media Shelf` folder within Chrome's configured downloads location.
- Sites using encrypted streaming, Media Source Extensions, or segmented HLS/DASH video may expose only stream fragments rather than a single downloadable media file.
- Some sites intentionally block or expire direct media URLs; Media Shelf reports those failures without interrupting the rest of a bulk download.
