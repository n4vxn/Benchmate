import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  DownloadSimple,
  Headphones,
  MicrophoneStage,
  Pause,
  Play,
  Trash,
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
import type { SessionBundle } from '../../data/types';
import {
  addAudioTrack,
  getSelectedVoiceLanguage,
  removeAudioTrack,
  setAudioLoading,
  setAudioShowScriptId,
  setSelectedVoiceLanguage,
  useAudioSessionState,
} from '../../lib/activeJobs';
import { generateNarrationScript, generatePodcastRecap, generateSpeechTrack } from '../../lib/audio';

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

const AUDIO_NOTE_INTROS: Record<string, () => string> = {
  'en-IN': () => 'In this video, here is a quick recap of what matters most.',
  'hi-IN': () => 'इस वीडियो में आइए मुख्य बातें समझते हैं।',
  'bn-IN': () => 'এই ভিডিওতে চলুন মূল বিষয়গুলো জেনে নিই।',
  'gu-IN': () => 'આ વીડિયોમાં ચાલો મુખ્ય બાબતો સમજીએ.',
  'kn-IN': () => 'ಈ ವೀಡಿಯೊದಲ್ಲಿ ಮುಖ್ಯ ವಿಷಯಗಳನ್ನು ತಿಳಿಯೋಣ.',
  'ml-IN': () => 'ഈ വീഡിയോയിലെ പ്രധാന കാര്യങ്ങൾ നോക്കാം.',
  'mr-IN': () => 'या व्हिडिओमध्ये चला मुख्य मुद्दे समजून घेऊया.',
  'od-IN': () => 'ଏହି ଭିଡିଓରେ ଆସନ୍ତୁ ମୁଖ୍ୟ ବିଷୟଗୁଡ଼ିକ ବୁଝିବା।',
  'pa-IN': () => 'ਇਸ ਵੀਡੀਓ ਵਿੱਚ ਆਓ ਮੁੱਖ ਗੱਲਾਂ ਸਮਝੀਏ।',
  'ta-IN': () => 'இந்த வீடியோவில் முக்கியமான கருத்துகளைப் பார்ப்போம்.',
  'te-IN': () => 'ఈ వీడియోలో ముఖ్యమైన విషయాలు చూద్దాం.',
};

export interface AudioTabProps {
  bundle: SessionBundle;
}

export function AudioTab({ bundle }: AudioTabProps) {
  const sessionId = bundle.session.id;
  const defaultLang = useMemo(() => {
    const raw = bundle.savedNote?.language ?? bundle.session.noteLanguage ?? 'en-IN';
    return VOICE_LANGUAGES.some((l) => l.code === raw) ? raw : 'en-IN';
  }, [bundle.savedNote?.language, bundle.session.noteLanguage]);

  const { loading, loadingLang, noteTracks, podcastTracks, showScriptId } = useAudioSessionState(sessionId);
  const [voiceLang, setVoiceLang] = useState<string>(
    () => loadingLang ?? getSelectedVoiceLanguage(sessionId) ?? defaultLang,
  );
  const justGeneratedIdRef = useRef<string | null>(null);

  const markdown = bundle.note?.markdown ?? '';
  const hasContent = markdown.trim().length > 0;
  const title = bundle.session.title || 'Lecture';
  const effectiveLang = loadingLang ?? voiceLang;
  const langLabel = VOICE_LANGUAGES.find((l) => l.code === effectiveLang)?.label ?? 'English';

  useEffect(() => {
    if (loadingLang) {
      setVoiceLang(loadingLang);
      return;
    }
    setVoiceLang(getSelectedVoiceLanguage(sessionId) ?? defaultLang);
  }, [defaultLang, loadingLang, sessionId]);

  const handleVoiceLangChange = useCallback(
    (value: string) => {
      setVoiceLang(value);
      setSelectedVoiceLanguage(sessionId, value);
    },
    [sessionId],
  );

  const handleGenerateNoteAudio = useCallback(async () => {
    if (!hasContent || loading) return;
    setAudioLoading(sessionId, 'note', voiceLang);
    try {
      const introFn = AUDIO_NOTE_INTROS[voiceLang] ?? AUDIO_NOTE_INTROS['en-IN'];
      const intro = introFn();
      const speechInput = await generateNarrationScript(title, markdown, voiceLang, intro);
      const next = await generateSpeechTrack(speechInput, voiceLang);
      const id = `note-${Date.now()}`;
      justGeneratedIdRef.current = id;
      addAudioTrack(sessionId, 'note', {
        id,
        lang: langLabel,
        url: next.url,
        dispose: next.dispose,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate audiobook.');
    } finally {
      setAudioLoading(sessionId, null);
    }
  }, [hasContent, langLabel, loading, markdown, sessionId, title, voiceLang]);

  const handleGeneratePodcast = useCallback(async () => {
    if (!hasContent || loading) return;
    setAudioLoading(sessionId, 'podcast', voiceLang);
    try {
      const next = await generatePodcastRecap(title, markdown, voiceLang);
      const id = `podcast-${Date.now()}`;
      justGeneratedIdRef.current = id;
      addAudioTrack(sessionId, 'podcast', {
        id,
        lang: langLabel,
        url: next.url,
        dispose: next.dispose,
        title: next.title,
        script: next.script,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate podcast.');
    } finally {
      setAudioLoading(sessionId, null);
    }
  }, [hasContent, langLabel, loading, markdown, sessionId, title, voiceLang]);

  const handleDeleteNoteTrack = useCallback(
    (id: string) => {
      removeAudioTrack(sessionId, 'note', id);
    },
    [sessionId],
  );

  const handleDeletePodcastTrack = useCallback(
    (id: string) => {
      removeAudioTrack(sessionId, 'podcast', id);
    },
    [sessionId],
  );

  const hasAnyTrack = noteTracks.length > 0 || podcastTracks.length > 0;
  const safeSlug = title.slice(0, 40).replace(/[^\w-]+/g, '-');

  return (
    <div className="flex flex-col gap-4 px-5 py-5">
      {/* Minimal header row: title + single language picker */}
      <div className="flex items-center justify-between gap-3">
        <span className="font-serif text-[20px] font-medium tracking-[-0.015em] text-[var(--text-primary)]">
          Audio
        </span>
        <Select value={voiceLang} onValueChange={handleVoiceLangChange}>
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

      {/* Compact generate actions: no empty waveform bars before audio exists */}
      {!hasAnyTrack ? (
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={!hasContent || loading !== null}
            onClick={() => void handleGenerateNoteAudio()}
            className="flex flex-col items-start gap-2 rounded-2xl border border-[var(--border-subtle)] bg-card p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <span className="flex size-9 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--text-primary)]">
              {loading === 'note' ? (
                <Spinner className="size-4" />
              ) : (
                <Headphones size={17} weight="duotone" aria-hidden="true" />
              )}
            </span>
            <div>
              <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                {loading === 'note' ? 'Generating…' : 'Audiobook'}
              </div>
              <div className="text-[12px] text-[var(--text-tertiary)]">
                Spoken narration · {langLabel}
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={!hasContent || loading !== null}
            onClick={() => void handleGeneratePodcast()}
            className="flex flex-col items-start gap-2 rounded-2xl border border-[var(--border-subtle)] bg-card p-4 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            <span className="flex size-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
              {loading === 'podcast' ? (
                <Spinner className="size-4" />
              ) : (
                <MicrophoneStage size={17} weight="duotone" aria-hidden="true" />
              )}
            </span>
            <div>
              <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                {loading === 'podcast' ? 'Creating…' : 'Podcast'}
              </div>
              <div className="text-[12px] text-[var(--text-tertiary)]">
                2-voice recap · {langLabel}
              </div>
            </div>
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!hasContent || loading !== null}
            onClick={() => void handleGenerateNoteAudio()}
            className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
          >
            {loading === 'note' ? (
              <>
                <Spinner className="size-3.5" />
                <span>Generating…</span>
              </>
            ) : (
              <>
                <Headphones size={14} weight="duotone" />
                <span>{noteTracks.length > 0 ? 'New audiobook' : 'Generate audiobook'}</span>
              </>
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!hasContent || loading !== null}
            onClick={() => void handleGeneratePodcast()}
            className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
          >
            {loading === 'podcast' ? (
              <>
                <Spinner className="size-3.5" />
                <span>Creating…</span>
              </>
            ) : (
              <>
                <MicrophoneStage size={14} weight="duotone" />
                <span>{podcastTracks.length > 0 ? 'New podcast' : 'Generate podcast'}</span>
              </>
            )}
          </Button>
        </div>
      )}

      {/* Audiobook versions (only shown after at least one is generated) */}
      {noteTracks.length > 0 ? (
        <Card className="gap-0 rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none">
          <CardContent className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-subtle)] text-[var(--text-primary)]">
                  <Headphones size={16} weight="duotone" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-[14px] font-semibold text-[var(--text-primary)]">Audiobook</div>
                  <div className="text-[11.5px] text-[var(--text-tertiary)]">
                    {noteTracks.length} {noteTracks.length === 1 ? 'version' : 'versions'}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!hasContent || loading !== null}
                onClick={() => void handleGenerateNoteAudio()}
                className="h-7 shrink-0 gap-1 rounded-full px-3 text-[11.5px]"
              >
                {loading === 'note' ? <Spinner className="size-3" /> : <ArrowsClockwise size={12} weight="bold" />}
                <span>v{noteTracks.length + 1}</span>
              </Button>
            </div>

            <div className="flex flex-col gap-3">
              {noteTracks.map((track, idx) => (
                <div
                  key={track.id}
                  className={
                    noteTracks.length > 1
                      ? 'relative border-l border-[var(--border-default)] pl-3.5'
                      : ''
                  }
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-tertiary)]">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono font-medium text-[var(--text-primary)]">
                        v{track.version}
                      </span>
                      <span>{track.lang}</span>
                      {idx === 0 ? (
                        <span className="text-[var(--accent-ink)]">Latest</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteNoteTrack(track.id)}
                      aria-label={`Delete audiobook v${track.version}`}
                      className="inline-flex size-6 items-center justify-center rounded-full text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--danger)]"
                    >
                      <Trash size={13} />
                    </button>
                  </div>
                  <MiniWaveformPlayer
                    url={track.url}
                    downloadName={`${safeSlug}-audiobook-v${track.version}.wav`}
                    autoPlay={idx === 0 && justGeneratedIdRef.current === track.id}
                  />
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Podcast versions (only shown after at least one is generated) */}
      {podcastTracks.length > 0 ? (
        <Card className="gap-0 rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none">
          <CardContent className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-ink)]">
                  <MicrophoneStage size={16} weight="duotone" aria-hidden="true" />
                </span>
                <div>
                  <div className="text-[14px] font-semibold text-[var(--text-primary)]">Podcast</div>
                  <div className="text-[11.5px] text-[var(--text-tertiary)]">
                    {podcastTracks.length} {podcastTracks.length === 1 ? 'version' : 'versions'}
                  </div>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!hasContent || loading !== null}
                onClick={() => void handleGeneratePodcast()}
                className="h-7 shrink-0 gap-1 rounded-full px-3 text-[11.5px]"
              >
                {loading === 'podcast' ? <Spinner className="size-3" /> : <ArrowsClockwise size={12} weight="bold" />}
                <span>v{podcastTracks.length + 1}</span>
              </Button>
            </div>

            <div className="flex flex-col gap-3">
              {podcastTracks.map((track, idx) => (
                <div
                  key={track.id}
                  className={
                    podcastTracks.length > 1
                      ? 'relative border-l border-[var(--border-default)] pl-3.5'
                      : ''
                  }
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px] text-[var(--text-tertiary)]">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono font-medium text-[var(--text-primary)]">
                        v{track.version}
                      </span>
                      <span>{track.lang}</span>
                      {idx === 0 ? (
                        <span className="text-[var(--accent-ink)]">Latest</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeletePodcastTrack(track.id)}
                      aria-label={`Delete podcast v${track.version}`}
                      className="inline-flex size-6 items-center justify-center rounded-full text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--danger)]"
                    >
                      <Trash size={13} />
                    </button>
                  </div>
                  <MiniWaveformPlayer
                    url={track.url}
                    downloadName={`${safeSlug}-podcast-v${track.version}.wav`}
                    autoPlay={idx === 0 && justGeneratedIdRef.current === track.id}
                  />
                  {track.script && track.script.length > 0 ? (
                    <div className="mt-2 border-t border-[var(--border-subtle)] pt-2">
                      <button
                        type="button"
                        onClick={() =>
                          setAudioShowScriptId(sessionId, showScriptId === track.id ? null : track.id)
                        }
                        className="mb-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {showScriptId === track.id ? 'Hide script' : 'Show script'}
                      </button>
                      {showScriptId === track.id ? (
                        <div className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1 text-[12.5px] leading-relaxed">
                          {track.script.map((turn, turnIdx) => (
                            <div key={turnIdx} className="flex gap-2">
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
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
