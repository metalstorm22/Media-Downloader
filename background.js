const SUPPORTED_PROTOCOLS = new Set(["http:", "https:", "ftp:", "data:"]);

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"],
    });
  } catch (error) {
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#DC2626" });
    await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
    setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: "" }), 1800);
    console.warn("Media Shelf cannot run on this page.", error);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "MEDIA_SHELF_DOWNLOAD") return false;

  (async () => {
    try {
      const url = new URL(message.url);
      if (!SUPPORTED_PROTOCOLS.has(url.protocol)) {
        throw new Error(`Unsupported URL protocol: ${url.protocol}`);
      }

      const options = {
        url: message.url,
        saveAs: Boolean(message.saveAs),
        conflictAction: "uniquify",
      };

      if (message.filename) options.filename = `Media Shelf/${safeFilename(message.filename)}`;
      const downloadId = await chrome.downloads.download(options);
      sendResponse({ ok: true, downloadId });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || "Download failed" });
    }
  })();

  return true;
});

function safeFilename(filename) {
  return String(filename)
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180) || "media-download";
}
