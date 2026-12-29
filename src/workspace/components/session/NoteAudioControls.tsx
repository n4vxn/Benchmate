import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, MicrophoneStage, Stop, X } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import type { PodcastTurn } from '../../../adapters/sarvam';
import { generatePodcastRecap, generateSpeechTrack } from '../../lib/audio';

export interface NoteAudioControlsProps {
  title: string;
  markdown: string;
  languageCode: string;
  disabled?: boolean;
}

/**
 * Wires the Notes tab "Listen" (Audio Note) and "Podcast" (2-voice study
 * dialogue) buttons to Sarvam Bulbul v4 Flash + Sarvam-105B. Failures surface as
 * explicit alerts instead of a synthesized placeholder voice.
 */
export function NoteAudioControls({ title, markdown, languageCode, disabled }: NoteAudioControlsProps) {
  const [loadingMode, setLoadingMode] = useState<'listen' | 'podcast' | null>(null);
  const [activeMode, setActiveMode] = useState<'listen' | 'podcast' | null>(null);
  const [playing, setPlaying] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [providerLabel, setProviderLabel] = useState<string>('');
  const [podcastScript, setPodcastScript] = useState<PodcastTurn[]>([]);
  const [podcastTitle, setPodcastTitle] = useState<string>('');
  const [showScript, setShowScript] = useState(false);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const disposeRef = useRef<(() => void) | null>(null);
  const cancelledRef = useRef(false);

  const cleanup = useCallback(() => {
    cancelledRef.current = true;
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current = null;
    }
    disposeRef.current?.();
    disposeRef.current = null;
    setPlaying(false);
  }, []);

  useEffect(() => () => cleanup(), [cleanup]);

  // Reset audio state whenever the viewed note content or language changes.
  useEffect(() => {
    cleanup();
    setActiveMode(null);
    setAudioUrl(null);
    setPodcastScript([]);
    setPodcastTitle('');
    setShowScript(false);
  }, [cleanup, languageCode, markdown]);

  const handleListen = useCallback(async () => {
    if (disabled || !markdown.trim()) return;
    if (activeMode === 'listen' && playing) {
      cleanup();
      return;
    }
    cleanup();
    cancelledRef.current = false;
    setLoadingMode('listen');
    setPodcastScript([]);
    setShowScript(false);
    try {
      const track = await generateSpeechTrack(markdown.slice(0, 3500), languageCode);
      if (cancelledRef.current) {
        track.dispose();
        return;
      }
      disposeRef.current = track.dispose;
      setActiveMode('listen');
      setAudioUrl(track.url);
      setProviderLabel('Bulbul v4 Flash');
      setPlaying(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate audio note.', {
        duration: 6500,
      });
      setActiveMode(null);
    } finally {
      setLoadingMode(null);
    }
  }, [activeMode, cleanup, disabled, languageCode, markdown, playing]);

  const handlePodcast = useCallback(async () => {
    if (disabled || !markdown.trim()) return;
    if (activeMode === 'podcast' && playing) {
      cleanup();
      return;
    }
    cleanup();
    cancelledRef.current = false;
    setLoadingMode('podcast');
    try {
      const result = await generatePodcastRecap(title || 'Lecture', markdown, languageCode);
      if (cancelledRef.current) {
        result.dispose();
        return;
      }
      disposeRef.current = result.dispose;
      setActiveMode('podcast');
      setAudioUrl(result.url);
      setPodcastTitle(result.title);
      setPodcastScript(result.script);
      setShowScript(true);
      setProviderLabel('Sarvam 105B · Bulbul v4 Flash');
      setPlaying(true);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate podcast recap.', {
        duration: 6500,
      });
      setActiveMode(null);
    } finally {
      setLoadingMode(null);
    }
  }, [activeMode, cleanup, disabled, languageCode, markdown, playing, title]);

  const handleClosePlayer = useCallback(() => {
    cleanup();
    setActiveMode(null);
    setAudioUrl(null);
    setPodcastScript([]);
    setShowScript(false);
  }, [cleanup]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant={activeMode === 'listen' ? 'default' : 'outline'}
          size="sm"
          disabled={disabled || loadingMode != null || !markdown.trim()}
          onClick={() => void handleListen()}
          aria-label="Listen to audio recap of this note"
          title="Play a spoken recap of this note (Sarvam Bulbul v4 Flash)"
          className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-[12px]"
        >
          {loadingMode === 'listen' ? (
            <Spinner className="size-3.5" />
          ) : activeMode === 'listen' && playing ? (
            <Stop size={14} weight="fill" className="size-3.5" aria-hidden="true" />
          ) : (
            <Headphones size={15} weight="duotone" className="size-[15px]" aria-hidden="true" />
          )}
          <span>{loadingMode === 'listen' ? 'Generating…' : activeMode === 'listen' && playing ? 'Stop' : 'Listen'}</span>
        </Button>

        <Button
          type="button"
          variant={activeMode === 'podcast' ? 'default' : 'outline'}
          size="sm"
          disabled={disabled || loadingMode != null || !markdown.trim()}
          onClick={() => void handlePodcast()}
          aria-label="Generate 2-voice podcast recap"
          title="Turn this note into a short 2-voice study dialogue (Aditya & Ritu)"
          className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-[12px]"
        >
          {loadingMode === 'podcast' ? (
            <Spinner className="size-3.5" />
          ) : activeMode === 'podcast' && playing ? (
            <Stop size={14} weight="fill" className="size-3.5" aria-hidden="true" />
          ) : (
            <MicrophoneStage size={15} weight="duotone" className="size-[15px]" aria-hidden="true" />
          )}
          <span>{loadingMode === 'podcast' ? 'Writing…' : 'Podcast'}</span>
        </Button>
      </div>

      {activeMode ? (
        <Card className="rounded-xl border-[var(--border-default)] bg-[var(--surface-inset)] py-0 shadow-none">
          <CardContent className="flex flex-col gap-2 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Badge variant="soft" className="h-5 rounded-full px-2 text-[10.5px] font-semibold">
                  {activeMode === 'podcast' ? '2-Voice Recap' : 'Audio Note'}
                </Badge>
                <span className="truncate text-[11.5px] font-medium text-[var(--text-secondary)]">
                  {activeMode === 'podcast' && podcastTitle ? podcastTitle : providerLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {podcastScript.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setShowScript((prev) => !prev)}
                    className="h-6 rounded-full px-2 text-[11px]"
                  >
                    {showScript ? 'Hide script' : 'Script'}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={handleClosePlayer}
                  aria-label="Close audio player"
                >
                  <X size={14} />
                </Button>
              </div>
            </div>

            {audioUrl ? (
              <audio
                ref={audioElRef}
                src={audioUrl}
                controls
                autoPlay
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                className="h-8 w-full"
              />
            ) : null}

            {showScript && podcastScript.length > 0 ? (
              <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto border-t border-[var(--border-subtle)] pt-2">
                {podcastScript.map((turn, idx) => (
                  <p key={`${turn.speaker}-${idx}`} className="text-[12px] leading-[1.45] text-[var(--text-primary)]">
                    <span className="font-semibold text-[var(--accent)]">{turn.name}: </span>
                    {turn.text}
                  </p>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
