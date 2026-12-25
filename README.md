# Benchmate

Submission for the **Sarvam Year-End Hackathon 2026** | Track: **Learn a New Skill (Resolution 04)** | [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)

**Benchmate** is a Chrome extension that listens along while you watch videos or listen to lectures in your browser. It turns what you hear into live transcripts, structured notes, quizzes, Anki cards, and spoken recaps across English and all 22 scheduled Indian languages.

---

## How it works

1. Open a lecture on YouTube or any web video player and press **Start Listening** in the side panel.
2. Benchmate transcribes live in the spoken language, including natural code-mixed speech like Hinglish or Tanglish.
3. Expand earlier transcript lines anytime with **Read more**, or capture key frames as you watch.
4. When you pause or finish, Benchmate writes structured notes in your chosen language and generates quizzes, Anki cards, concept links, and semantic search embeddings.
5. Open the Workspace to review notes, explore connected lectures, ask questions by text or voice, play a 2-voice podcast recap, or run hands-free Audio Drill.

---

## Features

- **Live transcription:** Follows spoken lectures in real time across English, 22 Indian languages, and code-mixed speech.
- **Structured notes:** Removes ads and filler to write clean, editable notes in your preferred language.
- **Quizzes & Anki cards:** Turns every lecture into active-recall questions and Anki cards automatically.
- **Knowledge graph:** Links concepts and related lectures across your library.
- **Text & voice chat:** Ask questions across one lecture or your whole library with timestamp citations, by typing or speaking.
- **Audio Notes:** Plays a spoken recap of any note in 11 languages.
- **2-voice podcast recap:** Converts a lecture into a short tutor-and-learner dialogue (Aditya and Ritu).
- **Audio Drill:** Hands-free flashcard practice that reads a question, pauses, and reveals the answer.
- **Visual snapshots:** Saves key video frames with timestamps to jump back to what was on screen.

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

## Getting started

Try Benchmate directly in your browser or grab the extension from [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/).

To build from source (Node.js 20+, npm, Chrome 116+):

```bash
npm install
npm run build
```

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `dist/`.

---

## Hackathon status

- **Track:** Learn a New Skill (Resolution 04)
- **Live:** [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Sarvam models used:** Saaras v4, Sarvam Prism, Sarvam 105B, Mayura / Sarvam Translate, EmbeddingGemma 2, and Bulbul v3
- **Day 1 (Dec 25, 2026):**
  - Connected all 6 Sarvam models live with real error handling
  - Fixed live Hindi and code-mixed transcription, structured notes, and 2-voice podcast generation
  - Redesigned the side panel and polished the workspace UI
  - Deployed at [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Next steps:** End-to-end verification across more Indian languages (Tamil, Malayalam, Kannada, Bengali), demo video recording, product feedback form, and final submission.
