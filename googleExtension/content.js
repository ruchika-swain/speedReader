(function () {
  const url = window.location.href;
  const isDoc = /\.(pdf|txt|docx?)(\?.*)?$/i.test(url);
  if (!isDoc) return;
  if (window.top !== window.self) return; // ignore iframes

  const btn = document.createElement("button");
  btn.textContent = "Open in Pacer Reader";
  Object.assign(btn.style, {
    position: "fixed",
    top: "16px",
    right: "16px",
    zIndex: 2147483647,
    background: "#3A2D8F",
    color: "#fff",
    border: "none",
    borderRadius: "8px",
    padding: "10px 14px",
    fontSize: "13px",
    fontFamily: "system-ui, sans-serif",
    fontWeight: "600",
    boxShadow: "0 4px 14px rgba(0,0,0,0.25)",
    cursor: "pointer",
  });
  btn.addEventListener("click", () => {
    chrome.runtime.sendMessage({
      type: "OPEN_VIEWER_FOR_URL",
      url,
      name: document.title,
    });
  });
  document.documentElement.appendChild(btn);
})();
