import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Item, ItemContent, ItemDescription, ItemHeader } from '@/components/ui/item';
import type { TranscriptEntry } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
import { withYouTubeTime } from './utils';

interface TranscriptRowProps {
  entry: TranscriptEntry;
  /** Safe source URL of the session (or null when the URL is unusable). */
  sessionUrl: string | null;
}

const rowClass =
  'flex-nowrap items-start gap-3 rounded-none border-0 px-0 py-0 hover:bg-transparent';
const timeColumnClass = 'w-[50px] shrink-0 basis-auto justify-start';

/**
 * One transcript line. Kept lines are full-strength with a timestamp that
 * deep-links into the source video; skipped filler/ad lines stay readable but
 * sit on a soft warm surface with a "Skipped" chip and the filter's reason.
 */
export function TranscriptRow({ entry, sessionUrl }: TranscriptRowProps) {
  const time = formatTimestamp(entry.startTime);

  if (!entry.kept) {
    const reason = (entry.skipReason ?? '').trim();
    return (
      <Item
        role="listitem"
        data-kept="false"
        size="xs"
        className="flex-nowrap items-start gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2.5 hover:bg-[var(--surface-subtle)]"
      >
        <ItemHeader className={`${timeColumnClass} w-[44px]`}>
          <span
            className="inline-block text-[12px] leading-[1.95] font-medium whitespace-nowrap text-[var(--text-tertiary)] tabular-nums"
            aria-label={`Skipped at ${time}`}
          >
            {time}
          </span>
        </ItemHeader>
        <ItemContent className="min-w-0 items-start gap-1.5">
          <Badge
            variant="outline"
            className="h-auto min-h-5 max-w-full gap-1 border-dashed border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
            title={reason ? `Skipped: ${reason}` : 'Skipped by the moment filter'}
          >
            <span className="font-semibold">Skipped</span>
            {reason ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="max-w-[220px] truncate">{reason}</span>
              </>
            ) : null}
          </Badge>
          <ItemDescription className="line-clamp-none text-[13.5px] leading-[1.6] break-words text-pretty text-[var(--text-secondary)]">
            {entry.text}
          </ItemDescription>
        </ItemContent>
      </Item>
    );
  }

  const href = sessionUrl ? withYouTubeTime(sessionUrl, entry.startTime) : null;

  return (
    <Item role="listitem" data-kept="true" size="xs" className={rowClass}>
      <ItemHeader className={timeColumnClass}>
        {href ? (
          <Button
            asChild
            variant="ghost"
            size="xs"
            className="-ml-1 h-6 justify-start px-1 text-[12px] font-medium text-[var(--text-tertiary)] tabular-nums hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open video at ${time}`}
              aria-label={`Open video at ${time}`}
            >
              {time}
            </a>
          </Button>
        ) : (
          <span className="-ml-1 inline-block rounded-[5px] px-1 text-[12px] leading-[1.95] font-medium whitespace-nowrap text-[var(--text-tertiary)] tabular-nums">
            {time}
          </span>
        )}
      </ItemHeader>
      <ItemContent className="min-w-0">
        <ItemDescription className="line-clamp-none max-w-[68ch] text-[15px] leading-[1.68] break-words text-pretty text-[var(--text-primary)]">
          {entry.text}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}
