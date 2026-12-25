import type { KeyboardEvent } from 'react';
import { CaretLeft, CaretRight, Clock, X } from '@phosphor-icons/react';
import { DigitSwap } from '@/components/beui/digit-swap';
import type { SlideCard } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
import { SafeImage } from '../shared/SafeImage';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { triggerLabel } from './utils';

export interface SlideLightboxProps {
  slide: SlideCard;
  index: number;
  total: number;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
}

/**
 * Enlarged captured lecture snapshot rendered through the shadcn Dialog.
 * Arrow keys step between frames.
 */
export function SlideLightbox({ slide, index, total, onClose, onPrev, onNext }: SlideLightboxProps) {
  const { frame } = slide;
  const time = formatTimestamp(frame.timestamp);
  const trigger = triggerLabel(frame.triggerReason);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // Radix dismisses an auto-opened tooltip on the first Escape when an
      // icon button holds focus; close the lightbox directly so one press works.
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowLeft' && onPrev) {
      event.preventDefault();
      onPrev();
    } else if (event.key === 'ArrowRight' && onNext) {
      event.preventDefault();
      onNext();
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onKeyDown={handleKeyDown}
        className="session-dialog flex max-h-[92vh] w-[min(1040px,92vw)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-0 text-[var(--text-primary)] shadow-[var(--shadow-popover)] sm:max-w-none"
      >
        <DialogHeader className="flex flex-row items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] px-5 py-3">
          <DialogTitle className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] leading-none font-semibold text-[var(--text-primary)]">
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Clock size={14} weight="duotone" className="size-3.5" aria-hidden="true" />
              {time}
            </span>
            <Badge variant="soft" className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium">
              {trigger}
            </Badge>
            <span className="inline-flex items-baseline gap-1 text-[12px] font-normal text-[var(--text-tertiary)] tabular-nums">
              <DigitSwap value={index + 1} direction="up" /> <span>/ {total}</span>
            </span>
          </DialogTitle>
          <div className="inline-flex shrink-0 items-center gap-0.5">
            {onPrev ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={onPrev}
                disabled={index <= 0}
                aria-label="Previous slide"
                title="Previous slide (←)"
              >
                <CaretLeft size={18} className="size-[18px]" aria-hidden="true" />
              </Button>
            ) : null}
            {onNext ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={onNext}
                disabled={index >= total - 1}
                aria-label="Next slide"
                title="Next slide (→)"
              >
                <CaretRight size={18} className="size-[18px]" aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onClose}
              aria-label="Close slide preview"
              title="Close (Esc)"
            >
              <X size={18} className="size-[18px]" aria-hidden="true" />
            </Button>
          </div>
        </DialogHeader>
        <DialogDescription className="sr-only">
          Enlarged captured snapshot at {time}.
        </DialogDescription>

        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[var(--surface-inset)] p-5">
          <SafeImage
            key={frame.id}
            src={frame.dataUrl}
            alt={`Captured video frame at ${time}`}
            className="h-auto max-h-[62vh] w-auto max-w-full rounded-xl object-contain shadow-[var(--shadow-soft)] ring-1 ring-[var(--border-subtle)]"
            fallback={
              <div className="px-6 py-12 text-[13px] text-[var(--text-secondary)]">
                Frame image unavailable.
              </div>
            }
          />
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-5 py-3">
          <p className="text-[12.5px] text-[var(--text-secondary)]">
            Snapshot captured at <span className="font-medium text-[var(--text-primary)] tabular-nums">{time}</span> · {trigger}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
