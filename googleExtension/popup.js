const statusEl = document.getElementById("status");

document.getElementById("openCurrent").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) {
    statusEl.textContent = "No active tab found.";
    return;
  }
  const isFile = /\.(pdf|txt|docx?)(\?.*)?$/i.test(tab.url);
  if (!isFile) {
    statusEl.textContent = "This tab isn't a PDF/DOC/TXT file. Try 'Open a file' instead.";
    return;
  }
  chrome.runtime.sendMessage(
    { type: "OPEN_VIEWER_FOR_URL", url: tab.url, name: tab.title },
    () => window.close()
  );
});

document.getElementById("filePick").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  statusEl.textContent = "Loading file…";

  const ext = file.name.split(".").pop().toLowerCase();
  const reader = new FileReader();

  reader.onload = async () => {
    const payload = {
      name: file.name,
      ext,
      dataUrl: reader.result, // base64 data URL, works for any binary type
    };
    await chrome.storage.local.set({ pendingFile: payload });
    const viewerUrl = chrome.runtime.getURL("viewer.html") + "?src=pending";
    chrome.tabs.create({ url: viewerUrl });
    window.close();
  };
  reader.onerror = () => {
    statusEl.textContent = "Could not read that file.";
  };
  reader.readAsDataURL(file);
});
