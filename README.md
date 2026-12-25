# Benchmate

Submission for the **Sarvam Year-End Hackathon 2026** | Track: **Learn a New Skill (Resolution 04)**

**Benchmate** sits beside you while you watch lectures on YouTube or any video website and turns passive watching into active learning. It listens along in English and Indian languages (including natural code-mixed speech) and gives you clean notes, quizzes, Anki flashcards, voice Q&A, audio recaps, and hands-free practice.

---

## How it works

1. Open a lecture on YouTube or any web video player and press Start in the Benchmate side panel.
2. While the video plays, Benchmate listens quietly in the background across English and Indian languages, including natural code-mixed speech.
3. When you pause or finish the video, it writes clean, structured study notes in the language you choose.
4. From those notes, it creates active-recall quiz questions, Anki flashcards, concept links across your lectures, and semantic embeddings.
5. Afterward, you can practice with quizzes, revise hands-free with Audio Drill or a 2-voice recap, or ask questions by text or voice.

---

## Features

- **Ambient listening & notes:** Captures lectures on YouTube and other HTML5 video sites and turns pauses into structured, editable Markdown notes.
- **All 22 Indian languages + English:** Supports transcription, note generation, and translation across English and all 22 scheduled Indian languages (Hindi, Bengali, Tamil, Telugu, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Odia, Assamese, Urdu, Nepali, Sanskrit, Konkani, Kashmiri, Sindhi, Maithili, Manipuri, Bodo, Santali, and Dogri), including code-mixed speech.
- **Anki cards & quizzes:** Generates active-recall quiz questions automatically with one-click export to Anki (`.tsv`).
- **Knowledge graph:** Extracts key concepts and connects related lectures across your library.
- **Lecture chat:** Ask questions about a single video or your entire library using `embeddinggemma-2` embeddings for meaning-based retrieval, with timestamp citations.
- **Ask by voice:** Ask questions in chat using your microphone in English, Indian languages, or code-mixed speech.
- **Audio notes:** Listen to a spoken recap of any note directly inside the workspace (11 languages via `bulbul:v3`).
- **2-voice podcast recap:** Turns a lecture into a short tutor-and-learner dialogue with two distinct voices.
- **Audio drill:** Hands-free flashcard mode that reads a question aloud, pauses 3 seconds so you can think, and then reads the answer.
- **Timestamped snapshots:** Saves visual frames from the lecture so you can jump back to what was on screen.

---

## What we used

This project uses six Sarvam AI models for its core pipeline:

| Sarvam Model | What it does in Benchmate |
| --- | --- |
| `saaras:v4` | Live lecture transcription (including code-mixed speech) and voice questions in chat |
| `sarvam-prism` | Filters out filler and ads so only useful moments make it into the notes |
| `sarvam-105b` | Writes structured notes, extracts concepts, generates quizzes, answers chat questions, and scripts the 2-voice podcast recap |
| `mayura` / `sarvam-translate` | Translates notes across all 22 Indian languages and English |
| `embeddinggemma-2` | Creates semantic embeddings (100+ languages) for lecture chat and cross-lecture search |
| `bulbul:v3` | Powers Audio Notes, Audio Drill, read-aloud chat answers, and the 2-voice podcast recap (11 languages: English, Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu) |

**Frontend & storage:** Chrome Manifest V3, React 19, TypeScript, Tailwind CSS, Vite, shadcn/ui, and local IndexedDB storage.

---

## Running locally

Requirements: Node.js 20+, npm, and Chrome 116+.

```bash
npm install
npm test
npm run build
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Open a YouTube video or web lecture and click the **Benchmate** icon in the toolbar.
4. Add your Sarvam API key in onboarding or Settings to run against the live APIs.

### Browser sandbox

To preview the extension UI and runtime in a regular browser tab without installing it:

```bash
npm run build && npm run sandbox:preview
# open http://localhost:4173/sandbox.html
```

---

## Hackathon status

- **Track:** Learn a New Skill (Resolution 04)
- **Repository:** [n4vxn/Benchmate](https://github.com/n4vxn/Benchmate)
- **Progress:** Core Chrome extension, workspace UI, browser sandbox, and 246 unit tests are in place. Live API verification, hosted demo link, and demo video are next.
- **Sarvam products integrated in code:** Saaras (`saaras:v4`), Prism (`sarvam-prism`), Sarvam 105B (`sarvam-105b`), Mayura / Sarvam Translate, EmbeddingGemma 2 (`embeddinggemma-2`), and Bulbul (`bulbul:v3`).
