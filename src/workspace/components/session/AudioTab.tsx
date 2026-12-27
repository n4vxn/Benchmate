import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  DownloadSimple,
  Headphones,
  MicrophoneStage,
  Pause,
  Play,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import type { PodcastTurn } from '../../../adapters/sarvam';
import type { SessionBundle } from '../../data/types';
import { generatePodcastRecap, generateSpeechTrack } from '../../lib/audio';

const VOICE_LANGUAGES = [
  { code: 'en-IN', label: 'English' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'bn-IN', label: 'Bengali' },
  { code: 'gu-IN', label: 'Gujarati' },
  { code: 'kn-IN', label: 'Kannada' },
  { code: 'ml-IN', label: 'Malayalam' },
  { code: 'mr-IN', label: 'Marathi' },
  { code: 'od-IN', label: 'Odia' },
  { code: 'pa-IN', label: 'Punjabi' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
] as const;

const SPEED_OPTIONS = [1, 1.25, 1.5, 2] as const;

// Deterministic minimal waveform bars (calm, symmetric, editorial rhythm)
const WAVE_BARS = Array.from({ length: 44 }, (_, i) => {
  const a = Math.sin(i * 0.42) * 0.45 + 0.55;
  const b = Math.cos(i * 0.19) * 0.3 + 0.7;
  return Math.round(18 + a * b * 82);
});

function formatSec(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0:00';
  const total = Math.floor(value);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface TrackState {
  url: string;
  dispose: () => void;
  title?: string;
  script?: PodcastTurn[];
}

interface MiniWaveformPlayerProps {
  url: string | null;
  downloadName: string;
  autoPlay?: boolean;
}

function MiniWaveformPlayer({ url, downloadName, autoPlay = false }: MiniWaveformPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(0);

  const speed = SPEED_OPTIONS[speedIdx];
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const ready = Boolean(url);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !autoPlay || !url) return;
    void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  }, [autoPlay, url]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !url) return;
    if (el.paused) {
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    } else {
      el.pause();
      setPlaying(false);
    }
  }, [url]);

  const handleSeek = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const el = audioRef.current;
      if (!el || !url || duration <= 0) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      el.currentTime = ratio * duration;
      setCurrentTime(el.currentTime);
    },
    [duration, url],
  );

  return (
    <div className={`flex flex-col gap-2.5 pt-1 ${ready ? '' : 'opacity-45'}`}>
      {url ? (
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
          onEnded={() => setPlaying(false)}
          onPause={() => setPlaying(false)}
          onPlay={() => setPlaying(true)}
        />
      ) : null}

      <div className="flex items-center gap-3">
        <Button
          type="button"
          size="icon"
          disabled={!ready}
          onClick={togglePlay}
          aria-label={playing ? 'Pause' : 'Play'}
          className="size-9 shrink-0 rounded-full bg-[var(--text-primary)] text-white hover:bg-[var(--text-primary)]/90 disabled:opacity-70"
        >
          {playing ? <Pause size={15} weight="fill" /> : <Play size={15} weight="fill" className="translate-x-[1px]" />}
        </Button>

        {/* Interactive minimal bar waveform scrubber */}
        <div
          role="slider"
          aria-label="Audio progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          tabIndex={ready ? 0 : -1}
          onClick={handleSeek}
          className={`flex h-9 flex-1 items-center gap-[3px] select-none ${ready ? 'cursor-pointer' : 'pointer-events-none'}`}
        >
          {WAVE_BARS.map((height, idx) => {
            const active = ready && idx / WAVE_BARS.length <= progress;
            return (
              <span
                key={idx}
                style={{ height: `${height}%` }}
                className={`flex-1 rounded-full transition-colors ${
                  active ? 'bg-[var(--accent)]' : 'bg-[var(--border-default)]'
                }`}
              />
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between text-[11.5px] text-[var(--text-tertiary)] tabular-nums">
        <span>
          {formatSec(currentTime)} / {formatSec(duration)}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!ready}
            onClick={() => setSpeedIdx((i) => (i + 1) % SPEED_OPTIONS.length)}
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:pointer-events-none"
          >
            {speed}×
          </button>
          {url ? (
            <a
              href={url}
              download={downloadName}
              aria-label="Download audio"
              className="inline-flex size-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <DownloadSimple size={12} weight="bold" />
            </a>
          ) : (
            <span
              aria-hidden="true"
              className="inline-flex size-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
            >
              <DownloadSimple size={12} weight="bold" />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

const AUDIO_NOTE_INTROS: Record<string, (title: string) => string> = {
  'en-IN': (t) => `Here is a quick audio summary of ${t}.`,
  'hi-IN': (t) => `इस लेक्चर का त्वरित सारांश: ${t}।`,
  'bn-IN': (t) => `এই লেকচারের সংক্ষিপ্ত সারসংক্ষেপ: ${t}।`,
  'gu-IN': (t) => `આ લેક્ચરનો ટૂંકો સારાંશ: ${t}.`,
  'kn-IN': (t) => `ಈ ಉಪನ್ಯಾಸದ ಸಂಕ್ಷಿಪ್ತ ಸಾರಾಂಶ: ${t}.`,
  'ml-IN': (t) => `ഈ ലെക്ചറിന്റെ ചുരുക്കവിവരം: ${t}.`,
  'mr-IN': (t) => `या लेक्चरचा थोडक्यात सारांश: ${t}.`,
  'od-IN': (t) => `ଏହି ଲେକଚରର ସଂକ୍ଷିପ୍ତ ସାରାଂଶ: ${t}.`,
  'pa-IN': (t) => `ਇਸ ਲੈਕਚਰ ਦਾ ਸੰਖੇਪ ਸਾਰ: ${t}।`,
  'ta-IN': (t) => `இந்த விரிவுரையின் சுருக்கம்: ${t}.`,
  'te-IN': (t) => `ఈ లెక్చర్ సంక్షిప్త సారాంశం: ${t}.`,
};

export interface AudioTabProps {
  bundle: SessionBundle;
}

export function AudioTab({ bundle }: AudioTabProps) {
  const defaultLang = useMemo(() => {
    const raw = bundle.savedNote?.language ?? bundle.session.noteLanguage ?? 'en-IN';
    return VOICE_LANGUAGES.some((l) => l.code === raw) ? raw : 'en-IN';
  }, [bundle.savedNote?.language, bundle.session.noteLanguage]);

  const [voiceLang, setVoiceLang] = useState(defaultLang);
  const [noteTrack, setNoteTrack] = useState<TrackState | null>(null);
  const [podcastTrack, setPodcastTrack] = useState<TrackState | null>(null);
  const [loading, setLoading] = useState<'note' | 'podcast' | null>(null);
  const [showScript, setShowScript] = useState(true);

  const markdown = bundle.note?.markdown ?? '';
  const hasContent = markdown.trim().length > 0;
  const title = bundle.session.title || 'Lecture';

  useEffect(() => {
    setVoiceLang(defaultLang);
  }, [defaultLang]);

  useEffect(() => {
    return () => {
      noteTrack?.dispose();
      podcastTrack?.dispose();
    };
  }, [noteTrack, podcastTrack]);

  const handleGenerateNoteAudio = useCallback(async () => {
    if (!hasContent || loading) return;
    setLoading('note');
    try {
      const introFn = AUDIO_NOTE_INTROS[voiceLang] ?? AUDIO_NOTE_INTROS['en-IN'];
      const intro = introFn(title);
      const speechInput = `${intro}\n\n${markdown.slice(0, 3400)}`;
      const next = await generateSpeechTrack(speechInput, voiceLang);
      noteTrack?.dispose();
      setNoteTrack({ url: next.url, dispose: next.dispose });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate audio note.');
    } finally {
      setLoading(null);
    }
  }, [hasContent, loading, markdown, noteTrack, title, voiceLang]);

  const handleGeneratePodcast = useCallback(async () => {
    if (!hasContent || loading) return;
    setLoading('podcast');
    try {
      const next = await generatePodcastRecap(title, markdown, voiceLang);
      podcastTrack?.dispose();
      setPodcastTrack({
        url: next.url,
        dispose: next.dispose,
        title: next.title,
        script: next.script,
      });
      setShowScript(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate podcast.');
    } finally {
      setLoading(null);
    }
  }, [hasContent, loading, markdown, podcastTrack, title, voiceLang]);

  const langLabel = VOICE_LANGUAGES.find((l) => l.code === voiceLang)?.label ?? 'English';

  return (
    <div className="flex flex-col gap-4 px-5 py-5">
      {/* Minimal header row: title + single language picker */}
      <div className="flex items-center justify-between gap-3">
        <span className="font-serif text-[20px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
          Audio
        </span>
        <Select value={voiceLang} onValueChange={setVoiceLang}>
          <SelectTrigger
            aria-label="Voice language"
            className="h-8! w-[132px] rounded-full border-[var(--border-default)] bg-card px-3 text-[12.5px] text-[var(--text-primary)]"
          >
            <SelectValue placeholder="Language" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            {VOICE_LANGUAGES.map((lang) => (
              <SelectItem key={lang.code} value={lang.code}>
                {lang.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Card 1: Audio Note */}
      <Card className="gap-0 rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none">
        <CardContent className="flex flex-col gap-3.5 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--text-primary)]">
                <Headphones size={17} weight="duotone" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[var(--text-primary)]">Audio note</div>
                <div className="text-[12px] text-[var(--text-tertiary)]">
                  Spoken summary in {langLabel}
                </div>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant={noteTrack ? 'outline' : 'default'}
              disabled={!hasContent || loading !== null}
              onClick={() => void handleGenerateNoteAudio()}
              className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-[12px]"
            >
              {loading === 'note' ? (
                <>
                  <Spinner className="size-3.5" />
                  <span>Generating…</span>
                </>
              ) : noteTrack ? (
                <>
                  <ArrowsClockwise size={13} weight="bold" />
                  <span>New</span>
                </>
              ) : (
                <span>Generate</span>
              )}
            </Button>
          </div>

          <MiniWaveformPlayer
            url={noteTrack?.url ?? null}
            downloadName={`${title.slice(0, 40).replace(/[^\w-]+/g, '-')}-audio-note.wav`}
            autoPlay
          />
        </CardContent>
      </Card>

      {/* Card 2: 2-Voice Podcast Recap */}
      <Card className="gap-0 rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none">
        <CardContent className="flex flex-col gap-3.5 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft,rgba(232,89,12,0.1))] text-[var(--accent)]">
                <MicrophoneStage size={17} weight="duotone" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                  Podcast recap
                </div>
                <div className="text-[12px] text-[var(--text-tertiary)]">
                  Aditya &amp; Ritu · {langLabel}
                </div>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant={podcastTrack ? 'outline' : 'default'}
              disabled={!hasContent || loading !== null}
              onClick={() => void handleGeneratePodcast()}
              className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-[12px]"
            >
              {loading === 'podcast' ? (
                <>
                  <Spinner className="size-3.5" />
                  <span>Creating…</span>
                </>
              ) : podcastTrack ? (
                <>
                  <ArrowsClockwise size={13} weight="bold" />
                  <span>New</span>
                </>
              ) : (
                <span>Generate</span>
              )}
            </Button>
          </div>

          <MiniWaveformPlayer
            url={podcastTrack?.url ?? null}
            downloadName={`${title.slice(0, 40).replace(/[^\w-]+/g, '-')}-podcast.wav`}
            autoPlay
          />
          {podcastTrack?.script && podcastTrack.script.length > 0 ? (
                <div className="border-t border-[var(--border-subtle)] pt-3">
                  <button
                    type="button"
                    onClick={() => setShowScript((v) => !v)}
                    className="mb-2 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    {showScript ? 'Hide script' : 'Show script'}
                  </button>
                  {showScript ? (
                    <div className="flex max-h-56 flex-col gap-2.5 overflow-y-auto pr-1 text-[12.5px] leading-relaxed">
                      {podcastTrack.script.map((turn, idx) => (
                        <div key={idx} className="flex gap-2">
                          <span className="w-12 shrink-0 font-semibold text-[var(--text-primary)]">
                            {turn.speaker}
                          </span>
                          <span className="text-[var(--text-secondary)]">{turn.text}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
