# Pacer Reader — project overview

Pacer Reader is a **Chrome Manifest V3 extension** that opens PDF, DOCX, and TXT files in a custom reader. A highlight moves through the text at a chosen words-per-minute (WPM) rate so you can follow along without scrolling by hand.

There is no backend, build step, or package manager. The extension is a small set of HTML, CSS, and JavaScript files plus two vendored libraries (`pdf.js` and `mammoth`).

---

## What it does for the user

1. Open a supported file from the toolbar popup, or click **Open in Pacer Reader** when the current page is already a `.pdf` / `.txt` / `.docx` URL.
2. The document is rendered in `viewer.html` (canvas pages for PDFs, HTML for DOCX, preserved whitespace for TXT).
3. Every word is wrapped in a `<span class="word">`. Play starts a timer that highlights words in order and auto-scrolls.
4. Pause clears the highlight trail and leaves a blinking cursor. While paused, clicking a word jumps the cursor there.
5. Speed (80–700 WPM), highlight color, and opacity are saved in `chrome.storage.sync`.

**Not supported:** legacy `.doc` files (Word 97–2003). The viewer asks you to resave as `.docx`.

---

## Architecture

```
Popup / content script / webNavigation
              │
              │  OPEN_VIEWER_FOR_URL  or  storage.local pendingFile
              ▼
        background.js  →  new tab: viewer.html
              │
              ▼
        viewer.js  loads bytes → pdf.js / mammoth / TextDecoder
              │
              ▼
        word spans + play/pause dock
```

| File | Role |
|------|------|
| `manifest.json` | MV3 config: permissions, popup, content script, web-accessible viewer + libs |
| `background.js` | Service worker: open viewer tabs; badge `"Rd"` on direct file URLs |
| `content.js` | On file URLs, inject a floating **Open in Pacer Reader** button |
| `popup.html` / `popup.js` | Toolbar UI: open current tab, or pick a local file |
| `viewer.html` / `viewer.js` / `viewer.css` | The actual reader UI and pacing engine |
| `lib/pdf.min.js`, `lib/pdf.worker.min.js` | PDF.js for page render + text layer |
| `lib/mammoth.browser.min.js` | DOCX → HTML |

Chrome’s built-in PDF viewer does not run content scripts, so `webNavigation.onCompleted` in the background worker is what still marks those tabs (badge) even when the overlay button cannot appear.

---

## How a file gets into the viewer

**From a URL (current tab or overlay button)**  
`background.js` opens:

`chrome-extension://…/viewer.html?src=<encoded-url>&name=<title>`

The viewer `fetch`es that URL and inspects the file extension.

**From a local file (popup picker)**  
The popup reads the file as a data URL, stores `{ name, ext, dataUrl }` in `chrome.storage.local` under `pendingFile`, then opens `viewer.html?src=pending`. The viewer reads and deletes that payload so it is not reused.

**From the viewer itself**  
“Open another file” uses `FileReader.readAsArrayBuffer` and reloads in place (no extra tab).

---

## Document rendering

### PDF

Each page is drawn to a canvas at a width capped at 800px (scaled for device pixel ratio). The page is appended to the document **before** the text layer is rendered so PDF.js can measure layout. The text layer sets CSS `--scale-factor` to `viewport.scale` (required by PDF.js 3.x). PDF.js then paints a **text layer** on top. `textDivs` from `renderTextLayer` are split into per-word spans; if none appear, `wrapWordsInPlace()` walks the layer. PDF outlines (bookmarks) become a left **Bookmarks** panel when present.

### DOCX

Mammoth converts the document to HTML (including images as data URLs). Headings, lists, and tables stay intact. A tree walker wraps only text nodes into word spans. `h1`–`h3` become the outline.

### TXT

Decoded as UTF-8. Whitespace is kept (`pre-wrap`) so indentation is visible. Tokens that are not whitespace become word spans.

After load, `finalizeWords()` builds a flat `state.words` array in reading order.

---

## Pacing engine (the core idea)

- **Play:** the play/pause control is `#playPause`. Playing is shown with the CSS class `is-playing` (pause icon via CSS, not the HTML `hidden` property). The first word is highlighted immediately; further words use interval = `max(40, 60000 / wpm)` milliseconds. Each tick marks the current word `.covered`, moves a gold `#pointer` bar, and scrolls if the word is outside the middle of the viewport.
- **Pause:** interval stops, `.covered` is removed (highlight is only a live tracker), teal `#cursorMarker` reappears.
- **Space** toggles play/pause unless focus is in an input. `preventDefault` is used so a focused Play button does not also fire a synthetic click (which would play then immediately pause).
- **Empty document:** if `finalizeWords()` finds no `.word` spans, the dock shows **No readable text found in this file.** instead of ignoring Play.
- After load, content is un-hidden **before** `finalizeWords()`, then the cursor is positioned on the next animation frame so markers are not measured while the article is `display: none`.

Settings persist: `{ wpm, color, opacity }` in `chrome.storage.sync`.

### Play/pause bugs that were fixed

The Play button could look completely dead even when the click registered. Two issues stacked:

1. **Icons never changed.** The code set `.hidden` on the play/pause **SVG** nodes. That IDL property is for HTML elements, so the triangle stayed on screen and it felt like the button did nothing. Icons now swap with `#playPause.is-playing` in `viewer.css`. SVGs inside the button use `pointer-events: none`.
2. **Play bailed out with no feedback** when there were no `.word` spans. PDF text layers were also built while `#reading-content` was `display: none` (`hidden`), so PDF.js could not measure `--scale-factor` / layout correctly and the pacer had nothing to run. The article is kept in layout during PDF render, `--scale-factor` is set on the text layer, the layer is attached to the DOM before `renderTextLayer`, and there is a fallback `wrapWordsInPlace()` if no word spans appear. The dock `#pacerStatus` reports a missing-text error instead of a silent no-op.

After pulling these changes, reload the unpacked extension on `chrome://extensions` (refresh icon on Pacer Reader) so `viewer.js` / `viewer.css` / `viewer.html` pick up.

---

## Permissions (why they exist)

| Permission | Used for |
|------------|----------|
| `activeTab`, `scripting` | Popup / injection on the current page |
| `storage` | Settings + local-file handoff |
| `webNavigation` | Detect tabs that *are* a raw file URL |
| `unlimitedStorage` | Large documents in storage |
| `downloads` | Declared but unused in the current JS |
| `<all_urls>` | Fetch documents from any host; content script on every page (exits immediately if the URL is not a file) |

---

## How to load it in Chrome

1. Open `chrome://extensions` and enable **Developer mode**.
2. **Load unpacked** and select this folder.
3. Click the puzzle-piece icon → Pacer Reader.

`manifest.json` references `icons/icon16.png`, `icon48.png`, and `icon128.png`. If that folder is missing, Chrome may warn about icons but the rest of the extension can still load.

---

## Notes / incomplete pieces

- `#settingsToggle` (“⋯”) is in the dock HTML but has **no click handler** and no extra settings panel.
- Popup comment mentions `chrome.storage.session`; the implementation uses `chrome.storage.local`.
- `.doc` is accepted in file pickers but rejected at load time.
- There are no tests, README (this file is the first project write-up), or build pipeline.
- Loading overlay (`#loading`) is positioned over the stage so PDF pages can layout underneath while a spinner is shown.
