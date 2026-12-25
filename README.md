# Benchmate

Submission for the **Sarvam Year-End Hackathon 2026** | Track: **Learn a New Skill (Resolution 04)**

**Benchmate** is a Chrome extension that listens along while you watch videos or listen to lectures in your browser. It turns what you hear into live transcripts, structured notes, quizzes, Anki cards, and spoken recaps across English and all 22 scheduled Indian languages.

## Live links

- **Landing page:** [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Live simulation:** [benchmate-egb.pages.dev/sandbox](https://benchmate-egb.pages.dev/sandbox)
- **Workspace:** [benchmate-egb.pages.dev/workspace](https://benchmate-egb.pages.dev/workspace)
- **Download extension (ZIP):** [benchmate-extension.zip](https://benchmate-egb.pages.dev/benchmate-extension.zip)
- **Repository:** [n4vxn/Benchmate](https://github.com/n4vxn/Benchmate)

---

## How it works

1. Open a lecture on YouTube or any web video player and press **Start Listening** in the Benchmate side panel.
2. While the video plays, Benchmate transcribes live in the spoken language, including natural code-mixed speech like Hinglish or Tanglish.
3. Expand the transcript anytime with **Read more**, or capture important frames while watching.
4. When you pause or finish, Benchmate writes structured study notes in your chosen language and builds quizzes, Anki cards, concept links, and semantic embeddings.
5. Open the Workspace to review notes, explore connected lectures in the knowledge graph, ask questions by text or voice, listen to a 2-voice podcast recap, or run hands-free Audio Drill.

---

## Features

- **Minimal single-session side panel:** Shows video time, live transcript with full-height room and expandable **Read more** history, Audio and Notes language selectors, **Capture Frame**, and one-click access to the Workspace.
- **All 22 Indian languages + English:** Supports transcription, note generation, and translation across English and Hindi, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Odia, Assamese, Urdu, Nepali, Sanskrit, Konkani, Kashmiri, Sindhi, Maithili, Manipuri, Bodo, Santali, and Dogri.
- **Structured notes:** Cleans out filler and ads and produces editable notes in your preferred language.
- **Anki cards & quizzes:** Generates active-recall quiz questions and Anki cards automatically from every lecture.
- **Knowledge graph:** Extracts concepts and connects related lectures across your library.
- **Lecture chat:** Ask questions about one lecture or your entire library using **EmbeddingGemma 2** for meaning-based retrieval with timestamp citations.
- **Ask by voice:** Ask chat questions using your microphone in English, Indian languages, or code-mixed speech.
- **Audio notes:** Listen to a spoken recap of any note in 11 languages via **Bulbul v3**.
- **2-voice podcast recap:** Turns a lecture into a short tutor-and-learner dialogue with two distinct voices (Aditya and Ritu).
- **Audio drill:** Hands-free flashcard practice that reads a question aloud, pauses briefly so you can think, and then reads the answer.
- **Timestamped snapshots:** Saves visual frames from the lecture so you can jump back to what was on screen.

---

## Sarvam AI stack

Six Sarvam AI models power the core pipeline:

| Sarvam Model | Role in Benchmate |
| --- | --- |
| **Saaras v4** | Live lecture transcription (including code-mixed speech) and voice questions in chat |
| **Sarvam Prism** | Filters out filler and ads so only useful moments reach the notes |
| **Sarvam 105B** | Writes structured notes, extracts concepts, generates quizzes and Anki cards, answers chat questions, and scripts the 2-voice podcast recap |
| **Mayura / Sarvam Translate** | Translates notes across all 22 Indian languages and English |
| **EmbeddingGemma 2** | Creates multilingual semantic embeddings (100+ languages) for lecture chat and cross-lecture search |
| **Bulbul v3** | Powers Audio Notes, Audio Drill, read-aloud chat answers, and the 2-voice podcast recap (11 languages: English, Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu) |

**Stack:** Chrome Manifest V3, React 19, TypeScript, Tailwind CSS, Vite, shadcn/ui, Cloudflare Pages, Cloudflare Workers, and IndexedDB.

---

## Day 1 progress (Dec 25, 2026)

- **Zero-setup production backend:** Deployed a Cloudflare Worker proxy (`benchmate-api`) holding the Sarvam key securely on the server so the extension, simulation, and workspace all run live out of the box.
- **Six Sarvam models wired live:** Connected Saaras v4, Sarvam Prism, Sarvam 105B, Mayura / Sarvam Translate, EmbeddingGemma 2, and Bulbul v3 with real error reporting and no silent mock fallbacks.
- **Live transcription fixes:** Fixed WebM segment headers and MIME normalization (`audio/webm`) so live Hindi and code-mixed transcription returns cleanly in real time.
- **Note & podcast generation fixes:** Resolved Sarvam 105B reasoning token exhaustion and preserved structured headings in multilingual notes (including Malayalam).
- **Removed OCR / Doc AI path:** Kept captured frames purely as timestamped visual snapshots and removed the obsolete Doc AI call from note synthesis.
- **Minimal side panel redesign:** Removed clutter, moved video time to the top left, gave the live transcript full vertical space with a **Read more** toggle, and added smooth transitions across interactions.
- **Workspace polish:** Removed redundant metadata strips, sparkle icons, and local/prototype labels; refreshed the notification bell, unified typography to `Inter` and `Newsreader`, and normalized all model names.
- **Unified Cloudflare Pages deployment:** Shipped the landing page (`/`), live browser simulation (`/sandbox`), workspace (`/workspace`), and downloadable Chrome extension ZIP (`/benchmate-extension.zip`).

---

## Install the Chrome extension

### Option 1: Download the built ZIP
1. Download [benchmate-extension.zip](https://benchmate-egb.pages.dev/benchmate-extension.zip) and unzip it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.

### Option 2: Build from source
Requirements: Node.js 20+, npm, and Chrome 116+.

```bash
npm install
npm run build
```

Then open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`.

### Live simulation
Try Benchmate directly in the browser with no install required at [benchmate-egb.pages.dev/sandbox](https://benchmate-egb.pages.dev/sandbox).

---

## Hackathon status

- **Track:** Learn a New Skill (Resolution 04)
- **Live site:** [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Simulation:** [benchmate-egb.pages.dev/sandbox](https://benchmate-egb.pages.dev/sandbox)
- **Repository:** [n4vxn/Benchmate](https://github.com/n4vxn/Benchmate)
- **Sarvam models used:** Saaras v4, Sarvam Prism, Sarvam 105B, Mayura / Sarvam Translate, EmbeddingGemma 2, and Bulbul v3
- **Next steps:** End-to-end verification across more Indian languages (Tamil, Malayalam, Kannada, Bengali), demo video recording, product feedback form, and final submission.
