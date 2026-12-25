#!/usr/bin/env python3
"""
Fetch, transcode and catalogue the demo clips for the Ambient Notes live sandbox.

    python3 scripts/fetch-sandbox-videos.py            # skip clips that already exist
    python3 scripts/fetch-sandbox-videos.py --force    # re-download + re-transcode everything
    python3 scripts/fetch-sandbox-videos.py --only science-in-hindi

Requires: yt-dlp, ffmpeg and ffprobe on PATH (Homebrew: /opt/homebrew/bin).
Outputs:
    public/sandbox/videos/<id>.mp4      web-playable H.264/AAC, 480p, faststart
    public/sandbox/posters/<id>.jpg     poster frame
    public/sandbox/videos.json          manifest consumed by the TubeLab sandbox

The clips are third-party educational videos used only for the hackathon demo.
Each manifest entry keeps the original title, uploader and source URL so the
sandbox (and docs/sandbox.md) can credit them. Downloading from YouTube may
require a recent yt-dlp; if a clip is unavailable (removed/region-locked),
pick another source URL and update SPECS below.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_DIR = ROOT / "public" / "sandbox"
VIDEOS_DIR = PUBLIC_DIR / "videos"
POSTERS_DIR = PUBLIC_DIR / "posters"
MANIFEST_PATH = PUBLIC_DIR / "videos.json"

# Keep the total of public/sandbox under ~20 MB. `crf` / `fps` / `audio_kbps`
# are tuned per clip so animated or noisy footage stays small.
SPECS = [
    {
        "id": "science-in-hindi",
        "sourceId": "sCQoJB06GUw",
        "title": "What Is Science? — A One-Minute Hindi Explainer",
        "channel": "Koko Junior Kids",
        "description": (
            "A bright, animated Hindi lesson that introduces what science is and how it helps us "
            "ask questions about the world. Spoken in Hindi — a good test for Sarvam's Indic speech "
            "models, or for the built-in mock adapters."
        ),
        "language": "hi",
        "languageLabel": "Hindi",
        "sourceTitle": "What is Science? 🔬 | What is Science for Kids in Hindi | Fun Learning Video for Children",
        "uploader": "Koko Junior Kids",
        "license": "Standard YouTube license (demo clip, attributed)",
        "clipSec": 80,
        "fps": 24,
        "crf": 30,
        "audioKbps": 80,
        "posterAt": 22,
    },
    {
        "id": "game-theory-in-one-minute",
        "sourceId": "YueJukoFBMU",
        "title": "Game Theory, Explained in One Minute",
        "channel": "One Minute Economics",
        "description": (
            "A fast English explainer on game theory: players, strategies, payoffs and why rational "
            "choices can still lead to a prisoner's dilemma. One of the clearest one-minute "
            "technical clips on YouTube."
        ),
        "language": "en",
        "languageLabel": "English",
        "sourceTitle": "Game Theory Explained in One Minute",
        "uploader": "One Minute Economics",
        "license": "Standard YouTube license (demo clip, attributed)",
        "clipSec": 80,
        "fps": 30,
        "crf": 28,
        "audioKbps": 96,
        "posterAt": 20,
    },
    {
        "id": "how-wifi-works",
        "sourceId": "ggRMv8feuiw",
        "title": "How Wi-Fi Works — The Science Behind Wireless Internet",
        "channel": "TeraTech",
        "description": (
            "An animated English walkthrough of how Wi-Fi turns data into radio waves and back again, "
            "covering routers, antennas and frequencies. Plenty of visual changes — good for testing "
            "frame capture alongside the audio."
        ),
        "language": "en",
        "languageLabel": "English",
        "sourceTitle": "How Wi-Fi Works? 📶 Explained in 3D Animation | The Science Behind Wireless Internet",
        "uploader": "TeraTech",
        "license": "Standard YouTube license (demo clip, attributed)",
        "clipSec": 80,
        "fps": 24,
        "crf": 34,
        "audioKbps": 80,
        "posterAt": 22,
    },
    {
        "id": "learn-tamil-numbers",
        "sourceId": "U20ZskOF6AM",
        "title": "Learn Tamil Numbers 1–10 (Spoken Tamil Lesson)",
        "channel": "The Tamil Channel",
        "description": (
            "A calm, whiteboard-style lesson that teaches the Tamil words for the numbers one to ten, "
            "with an English-medium explanation. Useful for testing code-mixed Tamil + English speech."
        ),
        "language": "ta",
        "languageLabel": "Tamil",
        "sourceTitle": "Learn Tamil through English - Number 1 - 10 | Spoken Tamil",
        "uploader": "The Tamil Channel",
        "license": "Standard YouTube license (demo clip, attributed)",
        "clipSec": 80,
        "fps": 30,
        "crf": 28,
        "audioKbps": 96,
        "posterAt": 20,
    },
]

# Tried in order until one yields a complete file. YouTube's format landscape
# shifts per video and per session: H.264 (avc1) is the most reliable, some
# clips only expose HTTP DASH for certain qualities, and m3u8-only variants
# expire with HTTP 403 while downloading.
FORMAT_SELECTORS = [
    "bv*[height<=480][vcodec^=avc1]+ba[ext=m4a]/b[height<=480][vcodec^=avc1]",
    "bv*[protocol^=http][height<=480][ext=mp4]+ba[ext=m4a]/b[protocol^=http][height<=480]/b",
    "bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
]
DOWNLOAD_SUFFIXES = {".mp4", ".mkv", ".webm", ".mov", ".m4v"}


def run(cmd: list[str], *, cwd: Path | None = None, quiet: bool = True) -> subprocess.CompletedProcess[str]:
    printable = " ".join(cmd)
    if not quiet:
        print(f"  $ {printable}")
    result = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if result.returncode != 0:
        if quiet:
            print(f"  $ {printable}")
        tail = "\n".join((result.stderr or result.stdout or "").strip().splitlines()[-12:])
        raise RuntimeError(f"Command failed ({result.returncode}): {printable}\n{tail}")
    return result


def require_tools() -> None:
    missing = [tool for tool in ("yt-dlp", "ffmpeg", "ffprobe") if not shutil.which(tool)]
    if missing:
        sys.exit(
            "Missing required tools: "
            + ", ".join(missing)
            + "\nInstall with: brew install yt-dlp ffmpeg"
        )


def probe(path: Path) -> dict:
    result = run(
        [
            "ffprobe",
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ]
    )
    return json.loads(result.stdout)


def stream_types(info: dict) -> set[str]:
    return {stream.get("codec_type", "") for stream in info.get("streams", [])}


def duration_of(info: dict) -> float:
    try:
        return float(info.get("format", {}).get("duration", 0.0))
    except (TypeError, ValueError):
        return 0.0


def is_playable_mp4(path: Path) -> bool:
    if not path.exists() or path.stat().st_size < 10_000:
        return False
    try:
        info = probe(path)
    except RuntimeError:
        return False
    return {"video", "audio"}.issubset(stream_types(info)) and duration_of(info) > 5.0


def clean_outputs(workdir: Path, source_id: str) -> None:
    for leftover in workdir.glob(f"{source_id}.*"):
        leftover.unlink(missing_ok=True)


DOWNLOAD_ATTEMPTS = 2
RETRY_DELAY_SECONDS = 4


def download(spec: dict, workdir: Path) -> Path:
    source_id = spec["sourceId"]
    failures: list[str] = []
    for selector in FORMAT_SELECTORS:
        for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
            clean_outputs(workdir, source_id)
            try:
                run(
                    [
                        "yt-dlp",
                        "--no-playlist",
                        "--no-progress",
                        "--no-warnings",
                        "-f",
                        selector,
                        "--download-sections",
                        f"*0-{spec['clipSec']}",
                        "--force-keyframes-at-cuts",
                        "--merge-output-format",
                        "mp4",
                        "-o",
                        str(workdir / f"{source_id}.%(ext)s"),
                        f"https://www.youtube.com/watch?v={source_id}",
                    ]
                )
            except RuntimeError as error:
                # YouTube intermittently answers googlevideo URLs with 403 while
                # a session is being challenged; a short pause + retry usually fixes it.
                last_line = next((line for line in reversed(str(error).splitlines()) if line.strip()), "yt-dlp failed")
                failures.append(f"  - {selector} (attempt {attempt})\n      {last_line[:200]}")
                print(f"  yt-dlp attempt {attempt} failed ({last_line[:80]}); retrying…")
                time.sleep(RETRY_DELAY_SECONDS)
                continue
            candidates = sorted(
                path
                for path in workdir.glob(f"{source_id}.*")
                if path.suffix.lower() in DOWNLOAD_SUFFIXES and path.stat().st_size > 10_000
            )
            if candidates:
                return candidates[0]
            failures.append(f"  - {selector} (attempt {attempt})\n      yt-dlp produced no playable file")
    clean_outputs(workdir, source_id)
    raise RuntimeError(
        f"Could not download {source_id} with any format selector:\n" + "\n".join(failures)
    )


def transcode(spec: dict, raw: Path) -> Path:
    target = VIDEOS_DIR / f"{spec['id']}.mp4"
    partial = VIDEOS_DIR / f"{spec['id']}.partial.mp4"
    run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(raw),
            "-t",
            str(spec["clipSec"]),
            "-vf",
            f"scale=-2:480,fps={spec['fps']}",
            "-c:v",
            "libx264",
            "-preset",
            "slow",
            "-crf",
            str(spec["crf"]),
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            f"{spec['audioKbps']}k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            "-map_metadata",
            "-1",
            str(partial),
        ]
    )
    partial.replace(target)
    return target


def make_poster(spec: dict, video: Path) -> Path:
    target = POSTERS_DIR / f"{spec['id']}.jpg"
    run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-ss",
            str(spec["posterAt"]),
            "-i",
            str(video),
            "-frames:v",
            "1",
            "-vf",
            "scale=640:-2",
            "-q:v",
            "4",
            str(target),
        ]
    )
    return target


def manifest_entry(spec: dict, info: dict) -> dict:
    return {
        "id": spec["id"],
        "title": spec["title"],
        "channel": spec["channel"],
        "description": spec["description"],
        "language": spec["language"],
        "languageLabel": spec["languageLabel"],
        "durationSec": int(round(duration_of(info))),
        "file": f"/sandbox/videos/{spec['id']}.mp4",
        "poster": f"/sandbox/posters/{spec['id']}.jpg",
        "sourceUrl": f"https://www.youtube.com/watch?v={spec['sourceId']}",
        "sourceTitle": spec["sourceTitle"],
        "uploader": spec["uploader"],
        "license": spec["license"],
        "clipRangeSec": [0, spec["clipSec"]],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--force", action="store_true", help="re-download and re-transcode every clip")
    parser.add_argument("--only", action="append", default=[], help="limit to specific clip id(s)")
    args = parser.parse_args()

    require_tools()
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    POSTERS_DIR.mkdir(parents=True, exist_ok=True)

    selected = [spec for spec in SPECS if not args.only or spec["id"] in args.only]
    unknown = set(args.only) - {spec["id"] for spec in SPECS}
    if unknown:
        sys.exit(f"Unknown clip id(s): {', '.join(sorted(unknown))}")

    entries: list[dict] = []
    total_bytes = 0

    with tempfile.TemporaryDirectory(prefix="ambient-sandbox-") as tmp:
        workdir = Path(tmp)
        for spec in selected:
            video_path = VIDEOS_DIR / f"{spec['id']}.mp4"
            poster_path = POSTERS_DIR / f"{spec['id']}.jpg"
            needs_build = args.force or not is_playable_mp4(video_path) or not poster_path.exists()

            if needs_build:
                action = "Refreshing" if args.force else "Fetching"
                print(f"[sandbox] {action} {spec['id']} ({spec['sourceId']})…")
                raw = download(spec, workdir)
                video_path = transcode(spec, raw)
                poster_path = make_poster(spec, video_path)
                clean_outputs(workdir, spec["sourceId"])
            else:
                print(f"[sandbox] {spec['id']} already present — skipping (use --force to refresh)")

            info = probe(video_path)
            kinds = stream_types(info)
            if not {"video", "audio"}.issubset(kinds):
                raise RuntimeError(f"{video_path} is missing an audio or video stream: {sorted(kinds)}")
            if not poster_path.exists():
                poster_path = make_poster(spec, video_path)

            size = video_path.stat().st_size
            total_bytes += size
            print(
                f"          {spec['title']}\n"
                f"          {duration_of(info):.1f}s · {size / 1_048_576:.2f} MB · 480p H.264/AAC · {spec['language']}"
            )
            entries.append(manifest_entry(spec, info))

    # Rebuild the manifest for every clip in SPECS (keeps --only from dropping entries).
    existing: dict[str, dict] = {}
    if MANIFEST_PATH.exists():
        try:
            for entry in json.loads(MANIFEST_PATH.read_text(encoding="utf-8")):
                if isinstance(entry, dict) and isinstance(entry.get("id"), str):
                    existing[entry["id"]] = entry
        except (json.JSONDecodeError, OSError):
            existing = {}

    new_entries = {entry["id"]: entry for entry in entries}
    manifest: list[dict] = []
    for spec in SPECS:
        clip_id = spec["id"]
        if clip_id in new_entries:
            manifest.append(new_entries[clip_id])
        elif clip_id in existing and (VIDEOS_DIR / f"{clip_id}.mp4").exists():
            manifest.append(existing[clip_id])
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    all_videos = sum(path.stat().st_size for path in VIDEOS_DIR.glob("*.mp4"))
    all_posters = sum(path.stat().st_size for path in POSTERS_DIR.glob("*.jpg"))
    print(
        f"[sandbox] Manifest written: {MANIFEST_PATH.relative_to(ROOT)} ({len(manifest)} clips)\n"
        f"[sandbox] public/sandbox size: videos {all_videos / 1_048_576:.2f} MB + posters {all_posters / 1_048_576:.2f} MB"
    )
    if all_videos + all_posters > 20 * 1_048_576:
        print("[sandbox] WARNING: public/sandbox is above 20 MB — raise CRF or shorten clips.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except RuntimeError as error:
        print(f"[sandbox] ERROR: {error}", file=sys.stderr)
        sys.exit(1)
