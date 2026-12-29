<p align="center">
  <img src="public/icons/benchmate-logo.png" alt="Benchmate logo" width="88" height="88" />
</p>

<h1 align="center">Benchmate</h1>

<p align="center">Listen along. Learn in your language.</p>

<p align="center">
  <a href="https://github.com/n4vxn/Benchmate/actions/workflows/deploy.yml"><img src="https://github.com/n4vxn/Benchmate/actions/workflows/deploy.yml/badge.svg?style=flat-square" alt="Deploy status" /></a>
  <img src="https://img.shields.io/badge/Indian%20languages-22-16A34A?style=flat-square" alt="22 Indian languages" />
</p>

Benchmate is a Chrome extension that listens along while you watch videos or listen to lectures in your browser. It turns what you hear into live transcripts, structured notes, quizzes, Anki cards, and spoken recaps across English and all 22 scheduled Indian languages.

Try it at [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/).

## Demo

Watch the [Benchmate demo video](https://drive.google.com/file/d/121LHjAjr_xd20ZvVBO0TG5ETQOfNY38x/view?usp=sharing).

## Problem

Students and self-learners who watch lectures in Indian languages constantly have to pause every few seconds to take notes. Most existing note tools break the moment a speaker switches between an Indian language and English mid-sentence, or dump the same rigid summary format on every video whether it is a physics derivation, a coding walkthrough, a finance lesson, or a casual tutorial.

## What makes Benchmate different

Benchmate is built specifically for how people actually learn from video:

- **Works while you watch:** Listens directly from the browser tab in real time, so you do not have to copy links, download videos, or keep pausing to write notes.
- **Built for multilingual and code-mixed speech:** Transcribes spoken audio across English and all 22 scheduled Indian languages even when the speaker switches languages mid-sentence, and lets you generate notes in any language you prefer.
- **Adapts to the type of video:** Instead of forcing one rigid template on everything, Benchmate understands what kind of video you are watching and picks the right note, audiobook, and podcast layout automatically.
- **Turns passive watching into active learning:** Every session becomes editable notes with timestamp references, slide and whiteboard text extracted from video frames, quizzes, Anki flashcards, spoken audio recaps, and a searchable knowledge graph linked to your other lectures.

## Highlights

- **22 Indian languages plus English:** Transcribes live in the spoken language, including natural code-mixed speech like Hinglish and Tanglish, with notes translated into your preferred language.
- **Structured notes:** Filters out filler and ads to turn lectures into clean, editable Markdown notes with timestamped takeaways.
- **Quizzes & Anki cards:** Generates active-recall questions and Anki cards automatically from every session.
- **Audio-first revision:** Play spoken Audio Notes, a 2-voice podcast recap, or hands-free Audio Drill across 10 Indian languages and English.
- **Knowledge graph:** Links concepts and related lectures together across your study library.
- **Text & voice chat:** Ask questions across one lecture or your entire library with timestamp citations, by typing or speaking.
- **Visual snapshots:** Save key video frames with timestamps while you watch so you can jump straight back to what was on screen.

## How it works

1. Open a lecture on YouTube or any web video player and press **Start Listening** in the side panel.
2. Benchmate transcribes live in the spoken language in a fixed, scrollable feed with the latest line at the bottom.
3. Capture key frames as you watch if something important appears on screen.
4. Click **Stop & Save** when you finish. Benchmate writes structured notes in your chosen language and generates quizzes, Anki cards, concept links, and search embeddings.
5. Open the Workspace to review notes, explore connected lectures, ask questions by text or voice, play a 2-voice podcast recap, or run hands-free Audio Drill.

## Sarvam AI stack

Seven Sarvam AI models power the core pipeline:

| Sarvam Model | Role in Benchmate |
| --- | --- |
| **Saaras v4** | Live lecture transcription (including code-mixed speech) and voice questions in chat |
| **Sarvam Prism** | Filters out filler and ads, then understands what kind of video you are watching and selects the best preset from a curated set of prompts (such as STEM/exam, coding/tech, finance, how-to, current affairs, talks, or general) so the generated notes, audiobook, and podcast match the content naturally |
| **Document AI** | Extracts slide and whiteboard text from captured video frames into your notes |
| **Sarvam 105B** | Writes structured notes, extracts concepts, generates quizzes and Anki cards, answers chat questions, and scripts the 2-voice podcast recap |
| **Mayura / Sarvam Translate** | Translates notes across all 22 Indian languages and English |
| **EmbeddingGemma 2** | Creates multilingual semantic embeddings (100+ languages) for lecture chat and cross-lecture search |
| **Bulbul v4 Flash** | Powers Audio Notes, Audio Drill, read-aloud chat answers, and the 2-voice podcast recap with native voices (11 languages: English, Hindi, Bengali, Gujarati, Kannada, Malayalam, Marathi, Odia, Punjabi, Tamil, Telugu) |

**Stack:** Chrome Manifest V3, React 19, TypeScript, Tailwind CSS, Vite, shadcn/ui, Cloudflare Pages, Cloudflare Workers, and IndexedDB.

## Getting started

You can try Benchmate right in your browser without installing anything at [benchmate-egb.pages.dev/sandbox](https://benchmate-egb.pages.dev/sandbox).

### Install the Chrome extension

Benchmate is **not uploaded to the Chrome Web Store yet**, so you need to load it manually in Chrome (Chrome 116+):

1. Download the latest extension ZIP: [benchmate-extension.zip](https://benchmate-egb.pages.dev/benchmate-extension.zip)
2. Unzip the downloaded file to a folder on your computer.
3. Open `chrome://extensions` in Chrome.
4. Turn on **Developer mode** using the toggle in the top-right corner.
5. Click **Load unpacked** and select the unzipped folder.

### Build from source

Requires Node.js 20+, npm, and Chrome 116+:

```bash
npm install
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `dist/`.

## Hackathon status

- **Track:** Learn a New Skill (Resolution 04)
- **Live:** [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Sarvam models used:** Saaras v4, Sarvam Prism, Document AI, Sarvam 105B, Mayura / Sarvam Translate, EmbeddingGemma 2, and Bulbul v4 Flash
- **Day 1 (Dec 25, 2026):**
  - Connected all 6 Sarvam models live with real error handling
  - Fixed live Hindi and code-mixed transcription, structured Markdown notes, and 2-voice podcast generation
  - Redesigned the side panel and polished the workspace UI
  - Set up automatic CI/CD deployment to [benchmate-egb.pages.dev](https://benchmate-egb.pages.dev/)
- **Day 2 (Dec 26, 2026):**
  - Enabled Document AI slide and whiteboard OCR through the Worker proxy and engine
  - Built concurrent per-session note generation so switching videos never blocks saving
  - Added transcript resume hydration and a flowing live feed in the side panel
  - Removed the minimum recording threshold so short sessions generate notes immediately
  - Refined the browser simulation (`/sandbox`) with YouTube typography and custom player controls
- **Day 3 (Dec 27, 2026):**
  - Fixed video-switching races and shared background wiring between the extension and sandbox
  - Shipped the new Benchmate logo and matching charcoal palette across all surfaces
  - Added a dedicated Audio tab with waveform players and intro lines for Audio Notes and podcasts
  - Rebuilt the session view with a wider unified Notes sheet, a Resume button, locked icon sidebar, and minimal Graph view
  - Replaced the chat loading orb with a dot-matrix loader and decluttered the chat and source header
  - Added the 57s narrated demo video and a fast silent hero video on the landing page (plays when 70%+ visible)
- **Day 4 (Dec 28-29, 2026):**
  - Switched the workspace and side panel to a calm Sage & Oat theme with transparent Benchmate icons
  - Added Prompt System v2 using Sarvam Prism to pick the best note, audiobook, and podcast layout per video type
  - Replaced sandbox demo clips with real 60s Hindi and Malayalam lectures
  - Updated the landing page with interactive previews across 23 note languages, 11 voice languages, and live chat
  - Persisted background generation jobs and selected languages across workspace tab switches
  - Locked the side panel transcript box height with internal scrolling and centered saving progress
  - Updated the narrated demo video and landing page hero video with the latest UI
