/* global pdfjsLib, mammoth */
(function () {
  "use strict";

  if (typeof pdfjsLib !== "undefined") {
    const workerSrc =
      typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL
        ? chrome.runtime.getURL("lib/pdf.worker.min.js")
        : "lib/pdf.worker.min.js";
    pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;
  }

  const els = {
    loading: document.getElementById("loading"),
    loadingText: document.getElementById("loadingText"),
    content: document.getElementById("reading-content"),
    pointer: document.getElementById("pointer"),
    cursor: document.getElementById("cursorMarker"),
    stage: document.getElementById("stage"),
    fileLabel: document.getElementById("fileLabel"),
    filePick: document.getElementById("filePick"),
    playPause: document.getElementById("playPause"),
    iconPlay: document.getElementById("iconPlay"),
    iconPause: document.getElementById("iconPause"),
    speed: document.getElementById("speed"),
    speedVal: document.getElementById("speedVal"),
    color: document.getElementById("color"),
    opacity: document.getElementById("opacity"),
    pacerStatus: document.getElementById("pacerStatus"),
    outlineToggle: document.getElementById("outlineToggle"),
    outlinePanel: document.getElementById("outlinePanel"),
    outlineList: document.getElementById("outlineList"),
  };

  const state = {
    words: [],          // flat array of word <span> elements, in reading order
    currentIndex: 0,     // where playback will resume from / cursor position
    playStartIndex: 0,   // where the current highlight trail began
    playing: false,
    wpm: 250,
    timer: null,
    pdfDoc: null,
    pageEls: [],          // page container elements, index = page number - 1 (PDF only)
  };

  // ---------- Settings persistence ----------
  function loadSettings() {
    chrome.storage.sync.get(
      { wpm: 250, color: "#ffc94d", opacity: 45 },
      (s) => {
        state.wpm = s.wpm;
        els.speed.value = s.wpm;
        els.speedVal.textContent = s.wpm + " wpm";
        els.color.value = s.color;
        els.opacity.value = s.opacity;
        applyHighlightColor();
      }
    );
  }
  function saveSettings() {
    chrome.storage.sync.set({
      wpm: state.wpm,
      color: els.color.value,
      opacity: Number(els.opacity.value),
    });
  }
  function applyHighlightColor() {
    const hex = els.color.value;
    const alpha = Number(els.opacity.value) / 100;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    document.documentElement.style.setProperty("--hl-bg", `rgba(${r},${g},${b},${alpha})`);
  }

  // ---------- Document loading ----------
  async function init() {
    const params = new URLSearchParams(window.location.search);
    const src = params.get("src");
    const nameParam = params.get("name") || "";

    if (!src) {
      setLoading(false, "No document supplied. Use the extension popup to open a file.");
      return;
    }

    try {
      if (src === "pending") {
        const { pendingFile } = await chrome.storage.local.get("pendingFile");
        if (!pendingFile) throw new Error("No file was handed off. Please try opening it again.");
        await chrome.storage.local.remove("pendingFile");
        els.fileLabel.textContent = pendingFile.name;
        const resp = await fetch(pendingFile.dataUrl);
        const buf = await resp.arrayBuffer();
        await loadFromArrayBuffer(buf, pendingFile.ext);
      } else {
        els.fileLabel.textContent = nameParam || src;
        const ext = (src.split("?")[0].split(".").pop() || "").toLowerCase();
        const resp = await fetch(src);
        if (!resp.ok) throw new Error("Could not fetch that file (" + resp.status + ").");
        const buf = await resp.arrayBuffer();
        await loadFromArrayBuffer(buf, ext);
      }
      setLoading(false);
      finalizeWords();
    } catch (err) {
      console.error(err);
      setLoading(false, "Couldn't load this document: " + err.message);
    }
  }

  function setLoading(isLoading, errorMsg) {
    if (isLoading) {
      els.loading.hidden = false;
      els.loading.querySelector(".spinner").style.display = "";
      els.content.hidden = true;
      return;
    }
    if (errorMsg) {
      els.loadingText.textContent = errorMsg;
      els.loading.querySelector(".spinner").style.display = "none";
      return;
    }
    els.loading.hidden = true;
    els.content.hidden = false;
    els.pointer.hidden = false;
    els.cursor.hidden = false;
  }

  async function loadFromArrayBuffer(buf, ext) {
    els.content.innerHTML = "";
    els.content.className = "";
    els.outlineToggle.hidden = true;
    els.outlinePanel.hidden = true;
    els.outlineList.innerHTML = "";
    document.body.classList.remove("outline-open");
    state.pageEls = [];
    state.pdfDoc = null;
    // Keep content in layout (not display:none) so PDF.js can measure the text layer.
    els.content.hidden = false;

    if (ext === "pdf") {
      await loadPdf(buf);
    } else if (ext === "docx") {
      els.content.classList.add("flowed");
      await loadDocx(buf);
    } else if (ext === "doc") {
      throw new Error("Old-format .doc files aren't supported — please save as .docx and try again.");
    } else {
      els.content.classList.add("flowed");
      const text = new TextDecoder("utf-8").decode(buf);
      loadPlainText(text);
    }
  }

  // ---------- PDF: real rendered pages + precise word-level text overlay ----------
async function loadPdf(buf) {
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  state.pdfDoc = pdf;
  const targetWidth = Math.min(800, window.innerWidth - 48);

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    els.loadingText.textContent = `Rendering page ${pageNum} of ${pdf.numPages}…`;
    const page = await pdf.getPage(pageNum);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = targetWidth / baseViewport.width;
    const viewport = page.getViewport({ scale });
    const outputScale = window.devicePixelRatio || 1;

    const pageDiv = document.createElement("div");
    pageDiv.className = "pdf-page";
    pageDiv.style.width = viewport.width + "px";
    pageDiv.style.height = viewport.height + "px";

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * outputScale);
    canvas.height = Math.floor(viewport.height * outputScale);
    canvas.style.width = viewport.width + "px";
    canvas.style.height = viewport.height + "px";
    const ctx = canvas.getContext("2d");

    await page.render({
      canvasContext: ctx,
      viewport,
      transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null,
    }).promise;

    const textLayerDiv = document.createElement("div");
    textLayerDiv.className = "textLayer";
    textLayerDiv.style.width = viewport.width + "px";
    textLayerDiv.style.height = viewport.height + "px";
    textLayerDiv.style.setProperty("--scale-factor", String(viewport.scale));

    pageDiv.appendChild(canvas);
    pageDiv.appendChild(textLayerDiv);
    els.content.appendChild(pageDiv);
    state.pageEls.push(pageDiv);

    const textContent = await page.getTextContent();

   // textDivs is an OUTPUT array — pdf.js fills it with the exact element
   // it created for each text run, in the same order as textContent.items.
   // Reading `textLayerDiv.children` back out instead is unreliable: tagged
   // PDFs wrap runs in an extra "markedContent" span, so the children
   // aren't always the elements pdf.js actually positioned.
   const textDivs = [];
   await pdfjsLib.renderTextLayer({
     textContentSource: textContent,
     container: textLayerDiv,
     viewport,
     textDivs,
   }).promise;

   if (textDivs.length) {
     textDivs.forEach((runEl) => {
       if (!runEl || runEl.tagName === "BR") return;
       if (runEl.classList && runEl.classList.contains("endOfContent")) return;
        const text = runEl.textContent;
        if (!text || !text.trim()) return;
        if (runEl.querySelector && runEl.querySelector(".word")) return;

        runEl.textContent = "";
        const tokens = text.split(/(\s+)/);

        tokens.forEach((tok) => {
          if (!tok.length) return;
          if (/^\s+$/.test(tok)) {
            runEl.appendChild(document.createTextNode(tok));
          } else {
            const wordSpan = document.createElement("span");
            wordSpan.className = "word";
            wordSpan.textContent = tok;
            runEl.appendChild(wordSpan);
          }
        });
      });
    }

    if (!textLayerDiv.querySelector(".word")) {
      wrapWordsInPlace(textLayerDiv);
    }
  }

  await buildPdfOutline(pdf);
}
  async function buildPdfOutline(pdf) {
    let outline;
    try {
      outline = await pdf.getOutline();
    } catch (e) {
      outline = null;
    }
    if (!outline || !outline.length) return;

    const entries = [];
    async function walk(items, level) {
      for (const item of items) {
        let pageIndex = null;
        try {
          let dest = item.dest;
          if (typeof dest === "string") dest = await pdf.getDestination(dest);
          if (dest) {
            const ref = dest[0];
            pageIndex = await pdf.getPageIndex(ref);
          }
        } catch (e) { /* ignore unresolvable destinations */ }
        entries.push({ title: item.title, level, pageIndex });
        if (item.items && item.items.length) await walk(item.items, level + 1);
      }
    }
    await walk(outline, 1);
    if (!entries.length) return;

    els.outlineList.innerHTML = "";
    entries.forEach((entry) => {
      const a = document.createElement("a");
      a.textContent = entry.title;
      a.className = "level-" + Math.min(entry.level, 3);
      if (entry.pageIndex !== null) {
        a.addEventListener("click", () => {
          const target = state.pageEls[entry.pageIndex];
          if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
      els.outlineList.appendChild(a);
    });
    els.outlineToggle.hidden = false;
  }

  // ---------- DOCX: keep real structure (headings, lists, tables, images) ----------
  async function loadDocx(buf) {
    const options = {
      convertImage: mammoth.images.imgElement(function (image) {
        return image.read("base64").then(function (imageBuffer) {
          return { src: "data:" + image.contentType + ";base64," + imageBuffer };
        });
      }),
    };
    const result = await mammoth.convertToHtml({ arrayBuffer: buf }, options);
    els.content.innerHTML = result.value;
    wrapWordsInPlace(els.content);
    buildHeadingOutline();
  }

  function buildHeadingOutline() {
    const headings = Array.from(els.content.querySelectorAll("h1, h2, h3"));
    if (!headings.length) return;
    els.outlineList.innerHTML = "";
    headings.forEach((h) => {
      const level = Number(h.tagName.substring(1));
      const a = document.createElement("a");
      a.textContent = h.textContent;
      a.className = "level-" + Math.min(level, 3);
      a.addEventListener("click", () => h.scrollIntoView({ behavior: "smooth", block: "start" }));
      els.outlineList.appendChild(a);
    });
    els.outlineToggle.hidden = false;
  }

  // Walk a rendered DOM subtree and wrap each word of every text node in a
  // <span class="word">, leaving all surrounding structure (headings, lists,
  // tables, indentation, images) untouched.
  function wrapWordsInPlace(root) {
    const skipTags = new Set(["SCRIPT", "STYLE", "IMG"]);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement && skipTags.has(node.parentElement.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);

    textNodes.forEach((node) => {
      const frag = document.createDocumentFragment();
      node.nodeValue.split(/(\s+)/).forEach((tok) => {
        if (!tok.length) return;
        if (/^\s+$/.test(tok)) {
          frag.appendChild(document.createTextNode(tok));
        } else {
          const span = document.createElement("span");
          span.className = "word";
          span.textContent = tok;
          frag.appendChild(span);
        }
      });
      node.parentNode.replaceChild(frag, node);
    });
  }

  // ---------- TXT: preserve exact whitespace/indentation ----------
  function loadPlainText(text) {
    const block = document.createElement("div");
    block.className = "plain-text-block";
    text.split(/(\s+)/).forEach((tok) => {
      if (!tok.length) return;
      if (/^\s+$/.test(tok)) {
        block.appendChild(document.createTextNode(tok));
      } else {
        const span = document.createElement("span");
        span.className = "word";
        span.textContent = tok;
        block.appendChild(span);
      }
    });
    els.content.appendChild(block);
  }

  function finalizeWords() {
    state.words = Array.from(els.content.querySelectorAll(".word"));
    state.currentIndex = 0;
    state.playStartIndex = 0;
    state.words.forEach((el, i) => {
      el.dataset.i = i;
      el.addEventListener("click", () => {
        if (state.playing) return; // only allow re-positioning while paused
        setCursor(i);
      });
    });
    if (!state.words.length) {
      setPacerStatus("No readable text found in this file.");
      return;
    }
    setPacerStatus("");
    requestAnimationFrame(() => setCursor(0));
  }

  function setPacerStatus(msg) {
    if (!els.pacerStatus) return;
    els.pacerStatus.textContent = msg || "";
    els.pacerStatus.hidden = !msg;
  }

  // ---------- Pacing engine ----------
  function setCursor(index) {
    state.currentIndex = Math.max(0, Math.min(index, state.words.length - 1));
    positionMarker(els.cursor, state.words[state.currentIndex]);
    positionMarker(els.pointer, state.words[state.currentIndex]);
  }

  function positionMarker(markerEl, wordEl) {
    if (!wordEl) return;
    const stageRect = els.stage.getBoundingClientRect();
    const rect = wordEl.getBoundingClientRect();

    // If bounding box has no height/width yet, don't update to avoid stuck cursor
    if (rect.width === 0 && rect.height === 0) return;

    const top = rect.top - stageRect.top + els.stage.scrollTop;
    const left = rect.left - stageRect.left + els.stage.scrollLeft;
    markerEl.style.top = top - 2 + "px";
    markerEl.style.left = left - 4 + "px";
    markerEl.style.height = (rect.height || 18) + 4 + "px";
  }

  function clearTrail() {
    for (let i = state.playStartIndex; i <= state.currentIndex && i < state.words.length; i++) {
      state.words[i].classList.remove("covered");
    }
  }

  function tick() {
    if (!state.playing) return;
    if (state.currentIndex >= state.words.length) {
      pause();
      return;
    }
    const wordEl = state.words[state.currentIndex];
    wordEl.classList.add("covered");
    positionMarker(els.pointer, wordEl);
    keepInView(wordEl);
    state.currentIndex++;
    if (state.currentIndex >= state.words.length) {
      pause();
    }
  }

  function keepInView(wordEl) {
    const rect = wordEl.getBoundingClientRect();
    const vh = window.innerHeight;
    if (rect.top < vh * 0.25 || rect.bottom > vh * 0.7) {
      wordEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  function play() {
    if (state.playing) return;
    if (!state.words.length) {
      setPacerStatus("No readable text found in this file.");
      return;
    }
    if (state.currentIndex >= state.words.length) {
      state.currentIndex = 0;
    }
    state.playing = true;
    state.playStartIndex = state.currentIndex;
    els.playPause.classList.add("is-playing");
    els.playPause.setAttribute("aria-label", "Pause");
    els.cursor.style.opacity = "0";
    els.pointer.hidden = false;
    setPacerStatus("");
    const delay = Math.max(40, 60000 / state.wpm);
    tick();
    if (state.playing) {
      state.timer = setInterval(tick, delay);
    }
  }

  function pause() {
    if (!state.playing) return;
    state.playing = false;
    clearInterval(state.timer);
    state.timer = null;
    els.playPause.classList.remove("is-playing");
    els.playPause.setAttribute("aria-label", "Play");
    clearTrail(); // the highlight is a transient tracker only — it vanishes on pause
    positionMarker(els.cursor, state.words[state.currentIndex]);
    els.cursor.style.opacity = "1";
  }

  function togglePlay() {
    state.playing ? pause() : play();
  }

  // ---------- Wire up controls ----------
  els.playPause.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    togglePlay();
  });
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" && e.key !== " ") return;
    if (e.repeat) return;
    const tag = (document.activeElement && document.activeElement.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    // preventDefault stops a focused Play button from also synthesizing click
    e.preventDefault();
    togglePlay();
  });

  els.outlineToggle.addEventListener("click", () => {
    const open = els.outlinePanel.hidden;
    els.outlinePanel.hidden = !open;
    document.body.classList.toggle("outline-open", open);
  });

  els.speed.addEventListener("input", () => {
    state.wpm = Number(els.speed.value);
    els.speedVal.textContent = state.wpm + " wpm";
    if (state.playing) {
      clearInterval(state.timer);
      state.timer = setInterval(tick, 60000 / state.wpm);
    }
    saveSettings();
  });

  els.color.addEventListener("input", () => {
    applyHighlightColor();
    saveSettings();
  });
  els.opacity.addEventListener("input", () => {
    applyHighlightColor();
    saveSettings();
  });

  els.filePick.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    pause();
    setLoading(true);
    const ext = file.name.split(".").pop().toLowerCase();
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        els.fileLabel.textContent = file.name;
        await loadFromArrayBuffer(reader.result, ext);
        setLoading(false);
        finalizeWords();
      } catch (err) {
        setLoading(false, "Couldn't load this document: " + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  });

  window.addEventListener("resize", () => {
    positionMarker(els.cursor, state.words[state.currentIndex]);
  });

  loadSettings();
  init();
})();
