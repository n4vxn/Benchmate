import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ArrowsClockwise, NotePencil, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { EngineSnapshot } from '../../shared/types';
import type { SessionBundle } from '../data/types';
import { SourcePane } from '../components/session/SourcePane';
import { StudyPane } from '../components/session/StudyPane';
import type { SessionTab } from '../components/session/types';
import './session.css';

export type { SessionTab };

export interface SessionViewProps {
  bundle: SessionBundle | null;
  loading: boolean;
  error: string | null;
  /** Tab to show when the view opens or when the shell deep-links to a tab. */
  initialTab?: SessionTab;
  layout: 'split' | 'source' | 'study';
  /** Live background engine snapshot so side-panel / regenerate activity stays in sync. */
  engineSnapshot?: EngineSnapshot | null;
  onRetry?: () => void;
  /** Re-reads the active session bundle (e.g. after changing transcript mode or regenerating a note). */
  onReloadBundle?: () => void;
}

const SKELETON_LINE_WIDTHS = [100, 94, 88, 70, 97, 82, 62];
const SKELETON_META_WIDTHS = [64, 92, 58, 112];

function SourceSkeleton() {
  return (
    <Card
      className="session-pane session-source session-skeleton h-full w-full min-w-0 gap-0 rounded-[var(--surface-radius)] border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none"
      aria-hidden="true"
    >
      <div className="session-source__inner">
        <div className="flex items-center gap-2">
          <Skeleton className="size-6 shrink-0 rounded-[7px]" />
          <Skeleton className="h-3 w-[168px]" />
        </div>
        <Skeleton className="mt-3.5 h-[30px] w-[86%] rounded-[var(--radius-md)]" />
        <Skeleton className="mt-2 h-[30px] w-[56%] rounded-[var(--radius-md)]" />
        <div className="mt-3.5 flex flex-wrap gap-1.5">
          <Skeleton className="h-6 w-[136px] rounded-full" />
          <Skeleton className="h-6 w-[112px] rounded-full" />
          <Skeleton className="h-6 w-[76px] rounded-full" />
        </div>
        <div className="mt-6 flex flex-col gap-2 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-4">
          <Skeleton className="h-3.5 w-[150px]" />
          <Skeleton className="h-[11px] w-[96%]" />
          <Skeleton className="h-[11px] w-[90%]" />
          <Skeleton className="h-[11px] w-[72%]" />
        </div>
        <div className="mt-5 flex flex-wrap gap-x-3.5 gap-y-2 border-b border-[var(--border-subtle)] pb-[18px]">
          {SKELETON_META_WIDTHS.map((width, index) => (
            <Skeleton key={index} className="h-2.5" style={{ width }} />
          ))}
        </div>
        <Skeleton className="mt-[18px] h-4 w-[104px]" />
        <div className="mt-[18px] flex flex-col gap-4">
          {SKELETON_LINE_WIDTHS.map((width, index) => (
            <div key={index} className="grid grid-cols-[50px_minmax(0,1fr)] items-center gap-3">
              <Skeleton className="h-2.5 w-[38px]" />
              <Skeleton className="h-3" style={{ width: `${width}%` }} />
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

function StudySkeleton() {
  return (
    <Card
      className="session-pane session-study session-skeleton h-full w-full min-w-0 gap-0 rounded-[var(--surface-radius)] border-[var(--border-subtle)] bg-[var(--surface-panel)] py-0 shadow-none"
      aria-hidden="true"
    >
      <div className="study-tabs-wrap">
        <div className="grid max-w-[420px] grid-cols-5 gap-1.5">
          {[0, 1, 2, 3, 4].map((item) => (
            <Skeleton key={item} className="h-9 rounded-full" />
          ))}
        </div>
      </div>
      <div className="study-body study-body--scroll">
        <div className="flex flex-col gap-3.5">
          <div className="flex items-center justify-between">
            <Skeleton className="h-[11px] w-24" />
            <Skeleton className="h-[11px] w-14" />
          </div>
          <Skeleton className="h-32 w-full rounded-xl" />
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-[46px] rounded-xl" />
            <Skeleton className="h-[46px] rounded-xl" />
            <Skeleton className="h-[46px] rounded-xl" />
          </div>
        </div>
      </div>
    </Card>
  );
}

interface SessionPanelsProps {
  layout: SessionViewProps['layout'];
  source: ReactNode;
  study: ReactNode;
  ariaLabel: string;
  busy?: boolean;
}

/**
 * The resizable two-pane frame shared by the loaded view and its skeleton.
 * Split keeps a generous source reader beside the tinted study pane; source
 * and study layouts render a single full-height panel.
 */
function SessionPanels({ layout, source, study, ariaLabel, busy }: SessionPanelsProps) {
  return (
    <ResizablePanelGroup
      className={cn('session-view', `session-view--${layout}`, layout === 'study' && 'justify-center')}
      aria-label={ariaLabel}
      aria-busy={busy ? 'true' : undefined}
    >
      {layout !== 'study' ? (
        <ResizablePanel
          defaultSize={layout === 'source' ? '100%' : '62%'}
          minSize={layout === 'source' ? undefined : '38%'}
          className="min-h-0 min-w-0"
          style={{ overflow: 'hidden' }}
        >
          {source}
        </ResizablePanel>
      ) : null}

      {layout === 'split' ? (
        <ResizableHandle
          withHandle
          className="session-resize-handle w-[var(--page-gap)] bg-transparent after:left-0 after:w-full after:translate-x-0"
        />
      ) : null}

      {layout !== 'source' ? (
        <ResizablePanel
          defaultSize={layout === 'study' ? '100%' : '38%'}
          minSize={layout === 'study' ? undefined : '30%'}
          maxSize={layout === 'study' ? undefined : '46%'}
          className="min-h-0 min-w-0"
          style={{ overflow: 'hidden' }}
        >
          {study}
        </ResizablePanel>
      ) : null}
    </ResizablePanelGroup>
  );
}

/**
 * Flagship Session View: a calm two-pane layout modelled on Recall's opened-item
 * screen. Left = the source video reader (origin, title, concise summary,
 * metadata, transcript). Right = the tinted study pane (Notes / Slides /
 * Connections / Quiz / Chat). Supports split, source-only and study-only
 * layouts from the shell.
 */
export function SessionView({
  bundle,
  loading,
  error,
  initialTab,
  layout,
  engineSnapshot = null,
  onRetry,
  onReloadBundle,
}: SessionViewProps) {
  const [activeTab, setActiveTab] = useState<SessionTab>(initialTab ?? 'notes');
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [focusNotesSignal, setFocusNotesSignal] = useState(0);

  // The shell can deep-link to a tab (#/session/...?tab=slides).
  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  // Opening a different session starts fresh: collapsed summary, no pending
  // focus request, and the tab from the route (or Notes by default).
  const sessionId = bundle?.session.id ?? null;
  useEffect(() => {
    setSummaryExpanded(false);
    setFocusNotesSignal(0);
    setActiveTab(initialTab ?? 'notes');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only reset when the session itself changes
  }, [sessionId]);

  const handleToggleSummary = useCallback(() => setSummaryExpanded((value) => !value), []);
  const handleEditInNotes = useCallback(() => {
    setActiveTab('notes');
    setFocusNotesSignal((value) => value + 1);
  }, []);

  if (loading && !bundle) {
    return (
      <SessionPanels
        layout={layout}
        ariaLabel="Loading session"
        busy
        source={<SourceSkeleton />}
        study={<StudySkeleton />}
      />
    );
  }

  if (error && !bundle) {
    return (
      <div className="session-view session-view--state">
        <Card
          className="w-[min(460px,100%)] shrink-0 gap-0 rounded-[var(--surface-radius)] border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none"
          role="alert"
        >
          <Empty className="border-0 px-7 py-8">
            <EmptyHeader className="gap-2.5">
              <EmptyMedia
                variant="icon"
                className="mb-1 size-12 rounded-[14px] bg-[var(--tile-blush)] text-[var(--danger)] [&_svg:not([class*='size-'])]:size-[22px]"
              >
                <WarningCircle weight="duotone" />
              </EmptyMedia>
              <EmptyTitle className="font-serif text-[24px] leading-[1.15] font-medium tracking-[-0.02em] text-[var(--text-primary)]">
                We couldn&apos;t open this session
              </EmptyTitle>
              <EmptyDescription className="max-w-[44ch] text-[14px] leading-normal break-words text-[var(--text-secondary)]">
                {error}
              </EmptyDescription>
            </EmptyHeader>
            {onRetry ? (
              <EmptyContent className="w-auto">
                <Button type="button" onClick={onRetry}>
                  <ArrowsClockwise size={16} weight="bold" />
                  <span>Retry</span>
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        </Card>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div className="session-view session-view--state">
        <Card className="w-[min(460px,100%)] shrink-0 gap-0 rounded-[var(--surface-radius)] border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none">
          <Empty className="border-0 px-7 py-8">
            <EmptyHeader className="gap-2.5">
              <EmptyMedia
                variant="icon"
                className="mb-1 size-12 rounded-[14px] bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-[22px]"
              >
                <NotePencil weight="duotone" />
              </EmptyMedia>
              <EmptyTitle className="font-serif text-[24px] leading-[1.15] font-medium tracking-[-0.02em] text-[var(--text-primary)]">
                No session open
              </EmptyTitle>
              <EmptyDescription className="max-w-[44ch] text-[14px] leading-normal break-words text-[var(--text-secondary)]">
                Pick a session from your Library, or start listening to a YouTube video from the side
                panel — its transcript, notes, slides, quiz and chat will appear here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Card>
      </div>
    );
  }

  return (
    <SessionPanels
      layout={layout}
      ariaLabel="Session workspace"
      source={
        <SourcePane
          bundle={bundle}
          summaryExpanded={summaryExpanded}
          onToggleSummary={handleToggleSummary}
          onEditInNotes={handleEditInNotes}
          canEditInNotes={layout !== 'source'}
          onReloadBundle={onReloadBundle}
        />
      }
      study={
        <StudyPane
          bundle={bundle}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          focusNotesSignal={focusNotesSignal}
          engineSnapshot={engineSnapshot}
          onReloadBundle={onReloadBundle}
        />
      }
    />
  );
}
