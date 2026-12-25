import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, SkipForward, Stop } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { generateSpeechTrack, speakWithBrowser, stopBrowserSpeech } from '../../lib/audio';
import type { QuizItem } from './QuizRunner';

export interface AudioDrillControlProps {
  items: readonly QuizItem[];
  languageCode?: string;
}

type DrillPhase = 'question' | 'thinking' | 'answer';

/**
 * Hands-free Audio Flashcard Drill:
 * Reads question → 3-second thinking pause → reads answer → next card.
 * Uses Sarvam Bulbul v3 when an API key is saved, or browser SpeechSynthesis offline.
 */
export function AudioDrillControl({ items, languageCode = 'en-IN' }: AudioDrillControlProps) {
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<DrillPhase>('question');
  const [countdown, setCountdown] = useState(3);

  const cancelledRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const disposeRef = useRef<(() => void) | null>(null);

  const stopPlayback = useCallback(() => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    disposeRef.current?.();
    disposeRef.current = null;
    stopBrowserSpeech();
  }, []);

  const stopDrill = useCallback(() => {
    cancelledRef.current = true;
    stopPlayback();
    setActive(false);
    setIndex(0);
    setPhase('question');
    setCountdown(3);
  }, [stopPlayback]);

  useEffect(() => () => {
    cancelledRef.current = true;
    stopPlayback();
  }, [stopPlayback]);

  const speakSegment = useCallback(
    async (text: string): Promise<void> => {
      if (cancelledRef.current) return;
      try {
        const track = await generateSpeechTrack(text, languageCode);
        if (cancelledRef.current) {
          track.dispose();
          return;
        }
        if (track.url) {
          disposeRef.current = track.dispose;
          await new Promise<void>((resolve) => {
            const audio = new Audio(track.url!);
            audioRef.current = audio;
            const finish = () => {
              audioRef.current = null;
              track.dispose();
              disposeRef.current = null;
              resolve();
            };
            audio.onended = finish;
            audio.onerror = finish;
            void audio.play().catch(finish);
          });
          return;
        }
      } catch {
        // Fallback to browser voice if Bulbul request fails.
      }
      if (cancelledRef.current) return;
      await new Promise<void>((resolve) => {
        speakWithBrowser(text, languageCode, {
          onEnd: resolve,
          onError: resolve,
        });
      });
    },
    [languageCode],
  );

  const runCard = useCallback(
    async (cardIndex: number) => {
      if (cancelledRef.current) return;
      if (cardIndex >= items.length) {
        stopDrill();
        return;
      }
      const card = items[cardIndex]!;
      setIndex(cardIndex);
      setPhase('question');
      await speakSegment(`Question ${cardIndex + 1}. ${card.question}`);
      if (cancelledRef.current) return;

      setPhase('thinking');
      for (let sec = 3; sec >= 1; sec -= 1) {
        if (cancelledRef.current) return;
        setCountdown(sec);
        await new Promise<void>((resolve) => {
          timerRef.current = window.setTimeout(resolve, 1000);
        });
      }
      if (cancelledRef.current) return;

      setPhase('answer');
      await speakSegment(`Answer: ${card.answer}`);
      if (cancelledRef.current) return;

      await new Promise<void>((resolve) => {
        timerRef.current = window.setTimeout(resolve, 600);
      });
      void runCard(cardIndex + 1);
    },
    [items, speakSegment, stopDrill],
  );

  const handleStart = useCallback(() => {
    if (items.length === 0) return;
    stopPlayback();
    cancelledRef.current = false;
    setActive(true);
    void runCard(0);
  }, [items.length, runCard, stopPlayback]);

  const handleSkip = useCallback(() => {
    stopPlayback();
    cancelledRef.current = false;
    const next = index + 1;
    if (next >= items.length) {
      stopDrill();
    } else {
      void runCard(next);
    }
  }, [index, items.length, runCard, stopDrill, stopPlayback]);

  if (!active) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={items.length === 0}
        onClick={handleStart}
        className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
        title="Hands-free audio drill: reads question, pauses 3s, reads answer"
      >
        <Headphones size={14} weight="duotone" className="size-3.5" aria-hidden="true" />
        <span>Audio Drill</span>
      </Button>
    );
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-inset)] py-0.5 pr-1 pl-2.5">
      <Badge variant="soft" className="h-5 rounded-full px-2 text-[10.5px] font-semibold tabular-nums">
        {index + 1}/{items.length}
      </Badge>
      <span className="text-[11.5px] font-medium text-[var(--text-primary)]">
        {phase === 'question' ? 'Reading question…' : phase === 'thinking' ? `Think… ${countdown}s` : 'Reading answer…'}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={handleSkip}
        aria-label="Skip to next flashcard"
        title="Next card"
        className="size-6 rounded-full"
      >
        <SkipForward size={13} weight="fill" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={stopDrill}
        aria-label="Stop audio drill"
        title="Stop"
        className="size-6 rounded-full"
      >
        <Stop size={13} weight="fill" />
      </Button>
    </div>
  );
}
