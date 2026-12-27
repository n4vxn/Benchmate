# Ambient Notes live sandbox (TubeLab)

A single static page that lets judges try the **real Ambient Notes app live** — no
extension install, no pre-recorded data, no mocked screens. It shows a dummy
video site ("TubeLab") with real, short educational clips. Playing a clip and
opening the "extension" button in the top-right drives the actual side panel,
the actual capture engine and the actual workspace, all running inside that one
page.

- Page: [`sandbox.html`](../sandbox.html) → `/sandbox.html` (dev) or
  `/sandbox.html` from `dist/` (build).
- Code: [`src/sandbox/`](../src/sandbox), [`public/sandbox/`](../public/sandbox),
  [`scripts/fetch-sandbox-videos.py`](../scripts/fetch-sandbox-videos.py),
  [`scripts/sandbox-server.mjs`](../scripts/sandbox-server.mjs).

---

## 1. Run it locally

```bash
# from the repo root
npx vite --host 127.0.0.1 --port 5173        # or: npm run dev (watch build, then open dist/)
open http://127.0.0.1:5173/sandbox.html
```

`npm run dev` is the extension's Vite *watch build* (it writes to `dist/`), so
for live editing use `npx vite` directly. The page is also available from the
production build:

```bash
npm run build                 # typecheck + extension bundle + sandbox.html + public/sandbox/**
npm run sandbox:preview       # node scripts/sandbox-server.mjs → http://127.0.0.1:4173/sandbox.html
```

`npm run sandbox:preview` serves `dist/` (static files, Range requests for video
seeking). `PORT=8080 npm run sandbox:preview` changes the port.

## 2. Publish a shareable link

`dist/` is a completely static site, so any static host works:

| Host | Setup |
| --- | --- |
| Netlify / Cloudflare Pages / Vercel | Build command `npm run build`, publish directory `dist` |
| GitHub Pages | Publish the contents of `dist/` (user/org site or custom domain at the domain root) |
| S3 / GCS / any web server | Upload `dist/` and open `/sandbox.html` |

Notes:

- **No proxy is needed.** `https://api.sarvam.ai` sends
  `Access-Control-Allow-Origin: *` and allows the `api-subscription-key` and
  `content-type` headers, so the page calls the real Sarvam APIs directly from
  the browser. The judge's API key is stored only in that browser's
  `localStorage` (under the same key the extension uses in
  `chrome.storage.local`: `ambient-notes.settings.v1`) and is only ever sent to
  Sarvam.
- **Assets use absolute paths** (`/sandbox/...`, `/assets/...`), which matches
  Vite's default `base: '/'`. Deploy `dist/` at a domain root (Netlify, Vercel,
  Cloudflare Pages, a GitHub *user* Pages site). A project Pages site served
  from `/<repo>/` would need a `base` change in `vite.config.ts` — the extension
  bundle expects root-relative paths too.
- The dummy site's pages are plain query strings (`?watch=<slug>`); workspace
  routes are hashes (`#/library`, `#/session/<id>`, `#/graph`, …). No SPA
  rewrites are required.
- Share `https://<your-host>/sandbox.html` (or `…/sandbox.html?watch=science-in-hindi`
  to deep-link a clip). Use HTTPS so the browser exposes media APIs.
- Remote video hosts are not involved at runtime: the clips live in
  `public/sandbox/videos/` → `dist/sandbox/videos/` (about 13 MB total).

---

## 3. What the judge sees (flow)

1. **TubeLab home** – fake browser chrome (address bar shows the simulated tab
   URL `tubelab.demo/…`), a TubeLab header with search and language filters, and
   four clips.
2. **Click a clip** → watch page with the real `<video>` player, title, channel,
   language badge, description, "up next" list and a 3-step help card. The fake
   tab URL becomes `https://tubelab.demo/watch?v=<slug>` and `document.title`
   becomes the clip title.
3. **Press play** (a real click — needed for audio) and then click the
   **Ambient Notes extension button** in the top-right browser bar (the pulsing
   orange tile with a badge while listening). The real side panel slides in as a
   Chrome-style drawer on the right.
4. In the side panel:
   - **Real Sarvam models:** paste your own Sarvam API key → *Save & Ready*.
     Real `speech-to-text`, chat/draft, quiz and vision calls are made from the
     browser with that key.
   - **No key?** Choose **Try Demo Session**. It seeds the sample library and
     opens the workspace; go back with **← Back to TubeLab**. The live capture
     bar is now available and the engine uses its real **mock adapters**.
5. With the clip playing, press **Start Listening** in the panel. The panel shows
   `LISTENING`, the extension button gets a `LIVE` badge, audio chunks arrive
   about every 15 seconds, and `Chunks` / `Buffered` / `Video time` update.
6. **Generate Now** (or **Generate Note**, or just pause for 30 seconds) drafts
   a note. **Capture Frame** stores a real frame.
7. Open **Dashboard** (top-right, or *Open workspace* in the panel) → the real
   workspace (`WorkspaceApp`) opens full-screen on `#/library` / `#/session/<id>`
   with Home, Graph, Chat, Review and Settings. The freshly captured session is
   listed under **Videos**; open it to read the transcript, generated notes, quiz
   and captured slide frames. **← Back to TubeLab** returns to the dummy site and
   unmounts the workspace.
8. Switching to another clip keeps the same capture stream alive and flushes the
   previous session into a draft, exactly like switching videos on YouTube; the
   new clip's session is armed and starts recording when you press play. Going
   back to Home ends the capture and flushes the session.

The panel footer and the TubeLab header tell you which adapter mode is active
("Local mock AI" vs "Sarvam AI · key and notes stay on this device").

---

## 4. How it works (no fake data, no copied UI)

| Real piece | Where it comes from | How the sandbox uses it |
| --- | --- | --- |
| Side panel UI | `src/sidepanel/App.tsx` (`App`) + `useSidepanel` | Mounted unchanged inside the drawer; styles from `src/index.css` + `sidepanel.css` |
| Workspace UI | `src/workspace/WorkspaceApp.tsx` (`WorkspaceApp`) | Mounted lazily in a fixed overlay; its own hash router drives `#/library`, `#/session/<id>`, `#/graph`, `#/chat`, `#/review`, `#/settings` |
| Capture engine | `src/offscreen/index.ts` + `src/offscreen/audio-recorder.ts` (`AudioCaptureController`) | Imported for its side effect: registers its real `chrome.runtime.onMessage` listener and records with real `MediaRecorder` |
| Background engine | `src/background/engine.ts` (`new Engine(); await engine.init()`) | Wired through the shared `src/background/wiring.ts` used by both `src/background/index.ts` and `src/sandbox/runtime.ts` (the service worker entry is *not* imported — it would create a second engine) |
| Content observer | `src/content/observers/generic.ts` (`GenericObserver`) + `src/content/frame.ts` (`captureVideoFrame`) | Runs against the dummy page's real DOM `<video>`; `location.href` is faked to the `tubelab.demo` URL |
| Storage | `src/storage/*` (IndexedDB `ambient-notes-db`), `src/shared/settings.ts` | Untouched — notes, sessions, chunks, frames, settings and chat are real IndexedDB / `chrome.storage.local` data |
| Adapters | `src/adapters/*` | Untouched — mock adapters when no key, real Sarvam HTTP calls when a key is saved |

Everything else is a thin browser-API shim in `src/sandbox/shim/`:

- **`shim/install.ts`** installs a `chrome` object on `globalThis` **before any
  app module is imported** (`src/sandbox/main.tsx` installs it, then dynamically
  imports `boot.tsx`). It implements:
  - `chrome.runtime` – `id`, `getURL` (maps `workspace.html#/…` to
    `sandbox.html#/…`), a real in-page `onMessage`/`sendMessage` event bus that
    supports async `sendResponse`, and `getContexts` for the offscreen document.
  - `chrome.storage.local` (backed by `localStorage`, prefix
    `ambient-sandbox.storage.local.`) and `chrome.storage.session` (in memory),
    with `onChanged` events. Settings saved in the panel are immediately visible
    to the workspace and the engine, and survive reloads.
  - `chrome.offscreen` + `chrome.runtime.getContexts` – `createDocument` /
    `closeDocument` just flip an "offscreen exists" flag, because the real
    offscreen module is already loaded in the page.
  - `chrome.tabCapture.getMediaStreamId` – returns the token
    `sandbox-tab-stream` in both callback and promise forms.
  - `chrome.scripting.executeScript` – resolves `[]` (the observer is already
    attached).
  - `chrome.tabs` – `get`/`query` describe one fake tab (`id: 1`, URL/title of
    the dummy page, `audible` = playing); URL-pattern queries (YouTube-only
    arbitration) return `[]`; `create({ url })` with a workspace URL opens the
    workspace overlay; `sendMessage` forwards to the real observer; `onUpdated` /
    `onActivated` / `onRemoved` fire from the host; `captureVisibleTab` draws the
    active `<video>` to a JPEG canvas (the engine's frame fallback).
  - `chrome.windows`, `chrome.sidePanel` – minimal no-ops.
- **`shim/capture-graph.ts`** provides the "tab audio" for real. When the real
  `AudioCaptureController` asks
  `navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', … } } })`
  (patched in `install.ts`), it receives a `MediaStream` produced by Web Audio:

  ```
  <video> ─▶ MediaElementAudioSourceNode ─┬─▶ AudioContext.destination   (stays audible)
                                          └─▶ MediaStreamAudioDestinationNode ─▶ MediaStream
  ```

  The recorder records whatever is actually playing in the dummy player.
  Switching clips keeps the destination stream alive and only swaps the audio
  source node to the new `<video>`, matching Chrome's `tabCapture` behavior on
  YouTube. Going back to Home or stopping capture tears the graph down; the next
  *Start Listening* builds a fresh destination.
- **`shim/bridge.ts`** holds the fake tab state (URL, title, playing, current
  video) shared between the host and the shim.
- **`content-bridge.ts`** instantiates the real `GenericObserver` with
  `{ document, window, location: { get href() { return fakeTabUrl; } } }`. Its
  events go to `chrome.runtime.sendMessage({ target: 'background', source:
  'youtube', event })` (the shim attaches `sender.tab.id = 1`). Engine commands
  from `chrome.tabs.sendMessage` are answered for real: `PING_CONTENT`,
  `GET_CONTENT_STATE`, `SET_OBSERVING` (starts/stops the observer) and
  `CAPTURE_FRAME_REQUEST` (real `captureVideoFrame`).
- **`runtime.ts`** is the bootstrap: imports the real offscreen entry, creates
  and initialises the real `Engine`, and attaches the shared
  `src/background/wiring.ts` (the same message, settings and tab listeners as
  the extension service worker). TubeLab watch URLs are treated like YouTube
  video pages so the content bridge owns video switches.
- **`SandboxRoot.tsx` + `components/*`** are the dummy TubeLab host: fake
  browser bar, home, watch page, drawer (real `<App />`), workspace overlay
  (real `<WorkspaceApp />`, lazy-loaded so its hash router is only created when
  the dashboard opens). Dummy-site navigation uses query strings and
  `history.pushState`, never `location.hash`, so it cannot collide with the
  workspace hash router.

### Why `#/library` works and `?watch=…` does not collide

The workspace router (`src/workspace/lib/router.ts`) treats any hash that is not
one of its routes as `#/library` and canonicalises it. The dummy site therefore
keeps its route in the query string (`?watch=<slug>`). Opening the dashboard
assigns `window.location.hash` and mounts the workspace; leaving replaces the
URL with `history.replaceState` (which does not fire `hashchange`) and unmounts
it. Reloading `sandbox.html#/graph` (or `#/session/<id>`, `#/settings`, …)
re-opens the dashboard directly, and `?watch=<slug>` deep-links a clip.

### Things the sandbox deliberately does not change

`src/workspace/**`, `src/sidepanel/**`, `src/content/**`, `src/background/**`,
`src/storage/**`, `src/shared/**`, `src/adapters/**`, `src/components/**` and
`src/styles/**` are used exactly as shipped. Only `sandbox.html`,
`src/sandbox/**`, `src/background/wiring.ts` (shared with the service worker),
`public/sandbox/**`, `scripts/fetch-sandbox-videos.py`,
`scripts/sandbox-server.mjs`, `docs/sandbox.md`, one input entry in
`vite.config.ts` and two scripts in `package.json` were added.

---

## 5. Demo clips (manifest)

`public/sandbox/videos.json` is generated by the fetch script and copied to
`dist/sandbox/videos.json`. Each entry:

```json
{
  "id": "science-in-hindi",
  "title": "What Is Science? — A One-Minute Hindi Explainer",
  "channel": "Koko Junior Kids",
  "description": "…",
  "language": "hi",
  "languageLabel": "Hindi",
  "durationSec": 80,
  "file": "/sandbox/videos/science-in-hindi.mp4",
  "poster": "/sandbox/posters/science-in-hindi.jpg",
  "sourceUrl": "https://www.youtube.com/watch?v=sCQoJB06GUw",
  "sourceTitle": "What is Science? 🔬 | What is Science for Kids in Hindi | …",
  "uploader": "Koko Junior Kids",
  "license": "Standard YouTube license (demo clip, attributed)",
  "clipRangeSec": [0, 80]
}
```

`title` is the clean "TubeLab" title shown on the dummy site (and used as the
tab/document title, so it also becomes the session title). `sourceTitle`,
`uploader`, `sourceUrl` and `license` keep the original attribution, which the
watch page shows in its credit line.

| # | TubeLab title | Language | Source (YouTube) | Uploader | Length / size |
| --- | --- | --- | --- | --- | --- |
| 1 | What Is Science? — A One-Minute Hindi Explainer | Hindi (`hi`) | [sCQoJB06GUw](https://www.youtube.com/watch?v=sCQoJB06GUw) — "What is Science? 🔬 \| What is Science for Kids in Hindi \| Fun Learning Video for Children" | Koko Junior Kids | 80 s of 99 s · ~3.9 MB |
| 2 | Game Theory, Explained in One Minute | English (`en`) | [YueJukoFBMU](https://www.youtube.com/watch?v=YueJukoFBMU) — "Game Theory Explained in One Minute" | One Minute Economics | 80 s of 87 s · ~1.7 MB |
| 3 | How Wi-Fi Works — The Science Behind Wireless Internet | English (`en`) | [ggRMv8feuiw](https://www.youtube.com/watch?v=ggRMv8feuiw) — "How Wi-Fi Works? 📶 Explained in 3D Animation \| The Science Behind Wireless Internet" | TeraTech | 80 s of 100 s · ~5.1 MB |
| 4 | Learn Tamil Numbers 1–10 (Spoken Tamil Lesson) | Tamil (`ta`) | [U20ZskOF6AM](https://www.youtube.com/watch?v=U20ZskOF6AM) — "Learn Tamil through English - Number 1 - 10 \| Spoken Tamil" | The Tamil Channel | 80 s of 108 s · ~2.5 MB |

All four clips are **third-party educational videos used only for this
hackathon demo**; they are not covered by this repository's license. The source
videos are public on YouTube under the standard YouTube license and are
attributed here, in `videos.json`, and on every watch page. They were chosen for
having real spoken audio (Hindi, English and Tamil/English code-mixed) and
visible slide/animation changes. Total size of `public/sandbox/`: **~13.2 MB**
(well under the 20 MB budget).

All clips are transcoded to 480p (height 480, width 854), H.264 `yuv420p` /
AAC 2-channel 80–96 kbps, `+faststart`, 24–30 fps, clipped to 80 seconds, with
trimmed metadata. Each file was verified with `ffprobe` to contain both a video
and an audio stream and with `ffmpeg volumedetect` to contain real (non-silent)
audio.

### Refresh the clips

```bash
# skip clips that already exist and are playable (regenerates videos.json)
python3 scripts/fetch-sandbox-videos.py

# force re-download + re-transcode + regenerate posters + manifest
python3 scripts/fetch-sandbox-videos.py --force
python3 scripts/fetch-sandbox-videos.py --force --only science-in-hindi

# convenience wrapper
npm run sandbox:fetch
```

Requirements: `yt-dlp`, `ffmpeg`, `ffprobe` on `PATH` (`brew install yt-dlp ffmpeg`).
The script keeps a `SPECS` table with the source id, attribution, clip length,
and per-clip encoder settings (`fps`, `crf`, `audioKbps`, `posterAt`). It:

1. skips a clip when `public/sandbox/videos/<id>.mp4` already has an audio +
   video stream and its poster exists (unless `--force` / `--only`);
2. downloads the first 80 s with `yt-dlp --download-sections "*0-<sec>"
   --force-keyframes-at-cuts`, trying several format selectors (H.264 ≤ 480p
   first) with one retry each;
3. transcodes with `ffmpeg` (`libx264`, `-pix_fmt yuv420p`, `aac`, `-movflags
   +faststart`, `scale=-2:480`) into a `.partial.mp4` and only then replaces the
   existing clip — a failed download never corrupts the working set;
4. extracts a 640 px JPEG poster from `posterAt` seconds;
5. verifies streams with `ffprobe` and rewrites `public/sandbox/videos.json`.

A failed refresh leaves the existing files untouched. YouTube occasionally
answers `googlevideo` URLs with `HTTP 403` when several downloads run back to
back; the script retries, and running it again a little later works. If a source
video is removed or region-locked, pick another clip, update its `SPECS` entry
(source id, titles, attribution, language) and run with `--force --only <id>`.
Keep an eye on the printed total size (the script warns above 20 MB).

---

## 6. Caveats

- **Real Sarvam calls need a valid judge-owned key** (with quota/billing). With
  a missing or invalid key the engine surfaces Sarvam's error (e.g. HTTP
  400/403) in the panel; that is the real adapter failing, not the sandbox. For
  a guaranteed demo without any key, use *Try Demo Session* → real **mock**
  adapters. The mock adapters are only used while the stored API key is empty.
- **Audio capture needs a user gesture + playback.** Chrome starts Web Audio in
  a suspended state until a click; the sandbox resumes the `AudioContext` on
  play and on *Start Listening*. Use **Desktop Chrome** (or another
  Chromium-based browser) on HTTPS or `localhost`. Firefox and Safari may differ
  in `MediaRecorder` codec support and autoplay rules.
- **MediaRecorder chunks are real-time**: the first chunk arrives after ~15 s of
  playing. Leave the clip playing while listening; if it ends, press play again
  or use *Generate Now* with what has been buffered.
- **Chunks are recorded from the live player only.** If no clip is playing (or
  on the Home page, which has no `<video>`), the engine falls back to its real
  "audio-only" generic mode and records silence from the Web Audio destination.
- **Navigating the dummy site flushes the current capture** (the engine treats
  a URL change on a non-YouTube page as leaving the video). *Back to TubeLab*
  from the dashboard does not navigate the dummy tab, so a capture keeps
  running while the workspace is open; the dummy clip keeps playing underneath
  and its sound stays audible.
- **Storage is per browser profile/origin.** `localStorage` holds
  `chrome.storage.local` (settings, including the API key, prefix
  `ambient-sandbox.storage.local.`), `chrome.storage.session` is in-memory per
  load, and IndexedDB `ambient-notes-db` holds sessions, chunks, frames, notes,
  quiz cards and chat. Clearing site data resets the sandbox.
- **The tab is simulated.** `tubelab.demo` never resolves; the address bar and
  the `chrome.tabs` answers describe the fake tab the observer and engine act
  on. The real video files come from `/sandbox/videos/`.
- **Clips are capped and demo-only**: 480p, 80 s, hard-burned attribution stays
  with the original creators (see the table above).
- **Dashboard history**: use the **← Back to TubeLab** pill to leave the
  workspace. Browser Back inside the workspace moves between workspace routes;
  the workspace router canonicalises the hash to `#/library` if you back out
  past the first workspace entry, so reload while the overlay is closed always
  shows TubeLab Home.

---

## 7. Verification performed

Automated Playwright (headless Chromium) runs against both the Vite dev server
and the built `dist/` served by `scripts/sandbox-server.mjs` covered 35 checks,
all passing, including:

- 4 manifest clips rendered; no `<video>` on Home; watch page has exactly one
  large `<video>` that plays real frames + audio (`854×480`, 80 s).
- Extension button opens the drawer with the **real** side-panel onboarding
  (`API key` field).
- *Try Demo Session* seeds IndexedDB and opens the real workspace
  (`#/session/…`); *Back to TubeLab* closes it, clears the hash and keeps the
  drawer alive.
- With the built-in mock adapters: *Start Listening* → `LISTENING` → first
  `MediaRecorder` chunk after ~15 s (`chunkCount=1`, 15.07 s buffered, stored in
  IndexedDB `audioChunks`); *Capture Frame* stores a real frame; *Generate Note*
  creates a note + quiz cards and the session (title "What Is Science? …",
  channel "TubeLab", URL `https://tubelab.demo/watch?v=science-in-hindi`) shows
  up in the real workspace Home and opens with transcript and notes.
- With a dummy API key saved in the real onboarding: onboarding hides, the key
  is stored under `ambient-notes.settings.v1`, and *Generate Note* makes real
  browser calls to `POST https://api.sarvam.ai/speech-to-text` and
  `POST https://api.sarvam.ai/v2/chat/completions` (rejected with 400/403 as
  expected for an invalid key, with the error surfaced as "Note generation
  failed: Sarvam 105B chat failed with HTTP 403").
- *Stop & Save* → `SAVED`; navigating Home while listening flushes the capture;
  Home supports the engine's real audio-only mode; closing/re-opening the drawer
  works; reload on `?watch=…` restores the clip; reload on `#/graph` opens the
  workspace directly.
- No page errors and no unexpected console errors in either mode.
