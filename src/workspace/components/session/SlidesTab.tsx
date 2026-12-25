import { useCallback, useEffect, useState } from 'react';
import { Clock, PresentationChart } from '@phosphor-icons/react';
import { TextReveal } from '@/components/beui/text-reveal';
import type { SessionBundle } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
import { SafeImage } from '../shared/SafeImage';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { SlideLightbox } from './SlideLightbox';
import { triggerLabel } from './utils';

export interface SlidesTabProps {
  bundle: SessionBundle;
}

const overlayBadgeClass =
  'absolute h-auto min-h-[22px] max-w-[calc(100%-16px)] gap-1 truncate rounded-full px-2 py-0.5 text-[10.5px] leading-[1.2] font-semibold backdrop-blur-sm';

/**
 * Ambient captured frames ("snapshots") saved while you watch.
 * Clicking a frame opens an enlarged lightbox.
 */
export function SlidesTab({ bundle }: SlidesTabProps) {
  const slides = bundle.slides;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  // Close the lightbox when the viewed session changes.
  useEffect(() => {
    setActiveIndex(null);
  }, [bundle.session.id]);

  const closeLightbox = useCallback(() => setActiveIndex(null), []);
  const showPrev = useCallback(() => {
    setActiveIndex((current) => (current != null && current > 0 ? current - 1 : current));
  }, []);
  const showNext = useCallback(() => {
    setActiveIndex((current) =>
      current != null && current < slides.length - 1 ? current + 1 : current,
    );
  }, [slides.length]);

  const activeSlide = activeIndex != null ? (slides[activeIndex] ?? null) : null;

  return (
    <div className="flex flex-col gap-3.5">
      <header className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h2 className="font-serif text-[19px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
            <TextReveal as="span" text="Captured snapshots" stagger={0.025} blur={6} />
          </h2>
          <Badge variant="soft" className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium tabular-nums">
            {slides.length} {slides.length === 1 ? 'frame' : 'frames'}
          </Badge>
        </div>
        <p className="text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
          Visual moments saved automatically while you listen along
        </p>
      </header>

      {slides.length === 0 ? (
        <Empty className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-[22px] py-8">
          <EmptyHeader className="gap-1.5">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-11 rounded-[12px] bg-[var(--tile-lavender)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
            >
              <PresentationChart weight="duotone" />
            </EmptyMedia>
            <EmptyTitle className="font-serif text-[19px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
              No slides captured yet
            </EmptyTitle>
            <EmptyDescription className="max-w-[46ch] text-[13px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
              Frames are sampled automatically every ~18s and when slides change while you listen.
              You can also press <strong>Capture Frame Now</strong> in the side panel.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
          {slides.map((slide, index) => {
            const { frame } = slide;
            const time = formatTimestamp(frame.timestamp);
            const trigger = triggerLabel(frame.triggerReason);
            return (
              <Card
                key={frame.id}
                className="session-reveal group/slide gap-0 overflow-hidden rounded-xl border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none transition-colors hover:border-[var(--border-strong)]"
                style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}
              >
                <AspectRatio ratio={16 / 9} className="relative overflow-hidden bg-[var(--surface-inset)]">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setActiveIndex(index)}
                    aria-label={`Enlarge slide captured at ${time} (${trigger})`}
                    aria-haspopup="dialog"
                    className="absolute inset-0 h-full w-full cursor-zoom-in overflow-hidden rounded-none p-0 hover:bg-transparent active:translate-y-0 focus-visible:outline-offset-[-2px]"
                  >
                    <SafeImage
                      src={frame.dataUrl}
                      alt={`Captured video frame at ${time}`}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover/slide:scale-[1.03]"
                      fallback={
                        <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                          <PresentationChart size={22} weight="duotone" className="size-[22px]" aria-hidden="true" />
                          <span>Frame unavailable</span>
                        </span>
                      }
                    />
                    <Badge
                      variant="secondary"
                      className={`${overlayBadgeClass} top-2 left-2 border border-[var(--border-subtle)] bg-[color-mix(in_srgb,var(--surface-card)_90%,transparent)] text-[var(--text-primary)] shadow-none`}
                    >
                      {trigger}
                    </Badge>
                    <Badge
                      variant="secondary"
                      className={`${overlayBadgeClass} bottom-2 left-2 border-0 bg-[color-mix(in_srgb,var(--text-primary)_78%,transparent)] pr-2 pl-1.5 text-white tabular-nums shadow-none backdrop-blur-[4px]`}
                    >
                      <Clock className="size-3 shrink-0" aria-hidden="true" />
                      {time}
                    </Badge>
                  </Button>
                </AspectRatio>
                <CardContent className="flex min-w-0 flex-col gap-1 px-3 pt-2.5 pb-3">
                  <p className="text-[12px] leading-[1.45] text-[var(--text-secondary)]">
                    Saved at <span className="font-medium text-[var(--text-primary)] tabular-nums">{time}</span> · {trigger}
                  </p>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {activeSlide && activeIndex != null ? (
        <SlideLightbox
          slide={activeSlide}
          index={activeIndex}
          total={slides.length}
          onClose={closeLightbox}
          onPrev={slides.length > 1 ? showPrev : undefined}
          onNext={slides.length > 1 ? showNext : undefined}
        />
      ) : null}
    </div>
  );
}
