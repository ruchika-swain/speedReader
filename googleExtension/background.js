// Background service worker: opens the custom viewer for a given source URL
// or hands a locally-picked file over to the viewer via chrome.storage.session.

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "OPEN_VIEWER_FOR_URL") {
    const viewerUrl =
      chrome.runtime.getURL("viewer.html") +
      "?src=" +
      encodeURIComponent(message.url) +
      "&name=" +
      encodeURIComponent(message.name || "");
    chrome.tabs.create({ url: viewerUrl });
    sendResponse({ ok: true });
  }
  return true;
});

// Detect direct navigations to a raw .pdf/.txt/.docx/.doc file and offer to open it
// in the reader (the content script can't run inside Chrome's native PDF viewer,
// so this catches the case where the tab IS the file).
chrome.webNavigation.onCompleted.addListener(
  (details) => {
    if (details.frameId !== 0) return;
    const url = details.url;
    if (/\.(pdf|txt|docx?)(\?.*)?$/i.test(url) && !url.startsWith(chrome.runtime.getURL(""))) {
      chrome.action.setBadgeText({ tabId: details.tabId, text: "Rd" });
      chrome.action.setBadgeBackgroundColor({ tabId: details.tabId, color: "#3A2D8F" });
    } else {
      chrome.action.setBadgeText({ tabId: details.tabId, text: "" });
    }
  },
  { url: [{ schemes: ["http", "https", "file"] }] }
);
