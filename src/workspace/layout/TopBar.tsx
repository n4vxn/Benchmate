import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  BracketsCurly,
  CaretDown,
  CircleNotch,
  Clock,
  Columns,
  DotsThree,
  DownloadSimple,
  FileText,
  PencilSimple,
  Sidebar,
  SidebarSimple,
  Trash,
  X,
} from '@phosphor-icons/react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { DynamicIsland, DynamicIslandView } from '@/components/beui/dynamic-island';
import { TextReveal } from '@/components/beui/text-reveal';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatTimestamp } from '../../shared/format';
import type { EngineSnapshot, EngineState, ExportFormat } from '../../shared/types';
import { formatRelativeTime } from '../../shared/ui-utils';
import type { SessionBundle } from '../data/types';
import { sessionHash, type WorkspaceRoute } from '../lib/router';

export type SessionLayout = 'split' | 'source' | 'study';

export interface RecentUpdateEntry {
  id: string;
  title: string;
  updatedAt: string;
}

export interface TopBarProps {
  route: WorkspaceRoute;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  onNavigate: (hash: string) => void;
  bundle: SessionBundle | null;
  bundleLoading: boolean;
  bundleError: string | null;
  onExportSession: (format: ExportFormat) => Promise<void>;
  onRenameSession: (title: string) => Promise<boolean>;
  onDeleteSession: () => Promise<boolean>;
  sessionLayout: SessionLayout;
  onChangeLayout: (layout: SessionLayout) => void;
  engineSnapshot: EngineSnapshot | null;
  onStopCapture?: () => Promise<void> | void;
  recentUpdates?: readonly RecentUpdateEntry[];
}

interface Crumb {
  label: string;
  title?: string;
  onClick?: () => void;
  current?: boolean;
}

const LAYOUT_OPTIONS: ReadonlyArray<{ value: SessionLayout; label: string; Icon: PhosphorIcon }> = [
  { value: 'split', label: 'Split view', Icon: Columns },
  { value: 'source', label: 'Source only', Icon: SidebarSimple },
  { value: 'study', label: 'Study only', Icon: Sidebar },
];

const LIVE_LABELS: Partial<Record<EngineState, string>> = {
  LISTENING: 'Listening',
  PAUSED_BUFFERING: 'Paused',
  AD_PAUSED: 'Ad paused',
  GENERATING: 'Generating note',
  SAVED: 'Saved',
};

const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

const ICON_BUTTON_CLASS =
  'rounded-full text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]';

export function TopBar({
  route,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onNavigate,
  bundle,
  bundleLoading,
  bundleError,
  onExportSession,
  onRenameSession,
  onDeleteSession,
  sessionLayout,
  onChangeLayout,
  engineSnapshot,
  onStopCapture,
  recentUpdates = [],
}: TopBarProps) {
  const [exporting, setExporting] = useState(false);
  const [stoppingLive, setStoppingLive] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [islandOpen, setIslandOpen] = useState(false);
  const islandRef = useRef<HTMLDivElement | null>(null);

  const isSession = route.path === 'session';
  const canExport = isSession && bundle !== null;
  const sessionTitle = bundle ? bundle.session.title.trim() || 'Untitled video' : '';

  const crumbs = useMemo<Crumb[]>(() => {
    const home: Crumb =
      route.path === 'library'
        ? { label: 'Home', current: true }
        : { label: 'Home', title: 'Back to Home', onClick: () => onNavigate('#/library') };

    switch (route.path) {
      case 'library':
        return [home];
      case 'graph':
        return [home, { label: 'Graph', current: true }];
      case 'chat':
        return [home, { label: 'Chat', current: true }];
      case 'review':
        return [home, { label: 'Review', current: true }];
      case 'settings':
        return [home, { label: 'Settings', current: true }];
      case 'session': {
        const title = bundle
          ? sessionTitle
          : bundleLoading
            ? 'Loading session…'
            : bundleError
              ? 'Session unavailable'
              : 'Session';
        if (bundle?.playlist) {
          const playlistLabel = bundle.playlist.title.trim() || 'Playlist';
          return [
            home,
            { label: playlistLabel, title: playlistLabel },
            { label: title, title, current: true },
          ];
        }
        return [home, { label: title, title, current: true }];
      }
    }
  }, [route, bundle, bundleLoading, bundleError, onNavigate, sessionTitle]);

  const handleExport = async (format: ExportFormat) => {
    if (!canExport || exporting) return;
    setExporting(true);
    try {
      await onExportSession(format);
    } catch {
      // The workspace handler surfaces failures through a toast.
    } finally {
      setExporting(false);
    }
  };

  const openRename = () => {
    setRenameValue(sessionTitle);
    setRenameOpen(true);
  };

  const handleRenameSubmit = async () => {
    const next = renameValue.trim();
    if (!next || renaming) return;
    setRenaming(true);
    try {
      const ok = await onRenameSession(next);
      if (ok) setRenameOpen(false);
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const ok = await onDeleteSession();
      if (ok) setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const runtime = engineSnapshot?.runtime ?? null;
  const liveLabel =
    runtime && (runtime.captureAttached || runtime.state === 'GENERATING')
      ? LIVE_LABELS[runtime.state]
      : undefined;
  const canStopLive =
    Boolean(onStopCapture) &&
    runtime !== null &&
    runtime.captureAttached &&
    runtime.activeTabId !== null &&
    runtime.state !== 'GENERATING';
  const liveTitle =
    runtime && liveLabel
      ? `Live session — ${liveLabel}${runtime.sessionId ? ` · ${runtime.sessionId}` : ''}${
          runtime.bufferedSeconds > 0 ? ` · ${formatTimestamp(runtime.bufferedSeconds)} buffered` : ''
        }`
      : undefined;

  // Collapse the live pill when the runtime stops or on outside click / Escape.
  useEffect(() => {
    if (!islandOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!islandRef.current?.contains(event.target as Node)) setIslandOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIslandOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [islandOpen]);

  useEffect(() => {
    if (!liveLabel) setIslandOpen(false);
  }, [liveLabel]);

  // Notification bell: sessions touched in the last 24 hours (falls back to the
  // freshest entries so the list is still useful on older libraries).
  const recentCount = useMemo(() => {
    const now = Date.now();
    return recentUpdates.filter((entry) => {
      const stamp = Date.parse(entry.updatedAt);
      return Number.isFinite(stamp) && now - stamp <= RECENT_WINDOW_MS;
    }).length;
  }, [recentUpdates]);

  const liveSessionTitle = runtime?.video?.title?.trim() || 'Live session';

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center gap-1.5 px-3 sm:gap-2 sm:px-5 lg:px-7">
      <Tooltip>
        <TooltipTrigger asChild>
          <SidebarTrigger
            className={cn(ICON_BUTTON_CLASS, '-ml-1 size-8')}
            aria-label="Toggle navigation sidebar"
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">Toggle sidebar (⌘B)</TooltipContent>
      </Tooltip>

      <Separator orientation="vertical" className="mx-1 h-4! bg-[var(--border-subtle)]" />

      <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="History">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onBack}
              disabled={!canGoBack}
              aria-label="Back"
              className={ICON_BUTTON_CLASS}
            >
              <ArrowLeft weight="bold" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Back</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={onForward}
              disabled={!canGoForward}
              aria-label="Forward"
              className={ICON_BUTTON_CLASS}
            >
              <ArrowRight weight="bold" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Forward</TooltipContent>
        </Tooltip>
      </div>

      <Breadcrumb className="ml-1 min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap gap-1.5 overflow-hidden text-[13.5px] font-medium sm:gap-2">
          {crumbs.map((crumb, index) => (
            <Fragment key={`${crumb.label}-${index}`}>
              {index > 0 ? (
                <BreadcrumbSeparator className="shrink-0 text-[var(--text-tertiary)]" />
              ) : null}
              <BreadcrumbItem className="min-w-0">
                {crumb.onClick ? (
                  <BreadcrumbLink
                    href="#/library"
                    className="truncate text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                    title={crumb.title ?? crumb.label}
                    onClick={(event) => {
                      event.preventDefault();
                      crumb.onClick?.();
                    }}
                  >
                    {crumb.label}
                  </BreadcrumbLink>
                ) : crumb.current ? (
                  <BreadcrumbPage
                    className="max-w-[200px] truncate font-medium text-[var(--text-primary)] sm:max-w-[280px]"
                    title={crumb.title ?? crumb.label}
                  >
                    {crumb.label}
                  </BreadcrumbPage>
                ) : (
                  <span
                    className="max-w-[130px] truncate font-normal text-[var(--text-secondary)] sm:max-w-[180px]"
                    title={crumb.title ?? crumb.label}
                  >
                    {crumb.label}
                  </span>
                )}
              </BreadcrumbItem>
            </Fragment>
          ))}
        </BreadcrumbList>
      </Breadcrumb>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {runtime && liveLabel ? (
          <>
            {/* Compact fallback for narrow viewports where the island has no room. */}
            <Badge
              variant="outline"
              className="h-8 gap-1.5 rounded-full border-[var(--border-subtle)] bg-card px-2.5 text-xs font-medium text-[var(--text-secondary)] min-[560px]:hidden"
              data-state={runtime.state}
              title={liveTitle}
              aria-label={liveTitle}
              role="status"
            >
              <span className="ws-live-dot" data-state={runtime.state} aria-hidden="true" />
            </Badge>

            {/* Live runtime status as a beUI Dynamic Island pill: collapsed shows
                the state dot + label, clicking unfurls session details + actions. */}
            <div
              ref={islandRef}
              className="relative hidden h-[37px] w-[126px] shrink-0 min-[560px]:block"
              data-live-island
            >
              <div className="absolute top-0 right-0">
                <DynamicIsland
                  view={islandOpen ? 'live' : null}
                  className="bg-[var(--action-primary)] text-[var(--action-primary-fg)] shadow-[var(--shadow-popover)] ring-1 ring-black/5"
                  compact={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setIslandOpen(true)}
                      aria-label={`${liveTitle ?? liveLabel}. Show live session details`}
                      aria-expanded={false}
                      data-state={runtime.state}
                      className="h-auto w-full gap-2 rounded-full px-0 py-0 text-xs font-medium leading-none text-[var(--action-primary-fg)] hover:bg-white/10 hover:text-[var(--action-primary-fg)]"
                    >
                      <span className="ws-live-dot" data-state={runtime.state} aria-hidden="true" />
                      <span className="whitespace-nowrap">{liveLabel}</span>
                    </Button>
                  }
                >
                  <DynamicIslandView id="live" className="w-[300px] flex-col items-stretch gap-3 px-4 py-3.5">
                    <div className="flex items-center gap-2">
                      <span className="ws-live-dot" data-state={runtime.state} aria-hidden="true" />
                      <span className="text-[12px] font-semibold tracking-[-0.005em]">{liveLabel}</span>
                      <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10.5px] font-medium text-white/75">
                        <CircleNotch
                          size={10}
                          weight="bold"
                          className={cn('animate-spin', runtime.state !== 'LISTENING' && runtime.state !== 'GENERATING' && 'hidden')}
                          aria-hidden="true"
                        />
                        Live session
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setIslandOpen(false)}
                        aria-label="Collapse live session details"
                        className="rounded-full text-white/70 hover:bg-white/10 hover:text-white"
                      >
                        <X size={11} weight="bold" aria-hidden="true" />
                      </Button>
                    </div>

                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate font-serif text-[17px] leading-tight font-medium tracking-[-0.01em]">
                        {liveSessionTitle}
                      </span>
                      <span className="truncate text-[11px] text-white/55">
                        {runtime.sessionId ? `Session ${runtime.sessionId}` : 'Waiting for a session id'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        { label: 'Recorded', value: formatTimestamp(runtime.bufferedSeconds) },
                        { label: 'Clips', value: String(runtime.chunkCount) },
                        { label: 'Notes', value: String(runtime.noteCount) },
                      ].map((stat) => (
                        <div
                          key={stat.label}
                          className="flex flex-col gap-0.5 rounded-xl bg-white/[0.07] px-2.5 py-2"
                        >
                          <span className="text-[10px] tracking-[0.04em] text-white/50 uppercase">
                            {stat.label}
                          </span>
                          <span className="text-[13px] font-semibold tabular-nums">{stat.value}</span>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {canStopLive && onStopCapture ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={stoppingLive}
                          onClick={async () => {
                            setStoppingLive(true);
                            try {
                              await onStopCapture();
                            } finally {
                              setStoppingLive(false);
                            }
                          }}
                          className="h-8 flex-1 rounded-full bg-[#d95f33] px-3 text-[12px] font-medium text-white hover:bg-[#c25027] disabled:opacity-60"
                        >
                          {stoppingLive ? 'Stopping…' : 'Stop & Save'}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          setIslandOpen(false);
                          onNavigate(runtime.sessionId ? sessionHash(runtime.sessionId) : '#/library');
                        }}
                        className={cn(
                          'h-8 rounded-full px-3 text-[12px] font-medium',
                          canStopLive
                            ? 'bg-white/15 text-white hover:bg-white/25'
                            : 'flex-1 bg-white text-[var(--action-primary)] hover:bg-white/90',
                        )}
                      >
                        {runtime.sessionId ? 'Open session' : 'Go to Home'}
                      </Button>
                    </div>
                  </DynamicIslandView>
                </DynamicIsland>
              </div>
            </div>
          </>
        ) : null}

        {/* Recently updated sessions — crisp Bell icon + clean orange badge. */}
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Recently updated sessions"
                  className="relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-card text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                >
                  <Bell size={16} weight="regular" aria-hidden="true" />
                  {recentCount > 0 ? (
                    <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10px] leading-none font-semibold text-white ring-2 ring-background tabular-nums">
                      {recentCount > 9 ? '9+' : recentCount}
                    </span>
                  ) : null}
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {recentCount > 0
                ? `${recentCount} ${recentCount === 1 ? 'session' : 'sessions'} updated in the last 24h`
                : 'Recently updated sessions'}
            </TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-72 p-1.5">
            <DropdownMenuLabel className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11.5px] font-medium text-[var(--text-tertiary)]">
              <span>Recently updated</span>
              <span className="rounded-full border border-[var(--border-subtle)] px-1.5 py-0.5 text-[10.5px] tabular-nums">
                {recentUpdates.length}
              </span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {recentUpdates.length === 0 ? (
              <p className="px-2 py-4 text-center text-[12px] text-[var(--text-tertiary)]">
                No sessions yet. Watch a lecture with Benchmate to get started.
              </p>
            ) : (
              recentUpdates.map((entry) => (
                <DropdownMenuItem
                  key={entry.id}
                  onSelect={() => onNavigate(sessionHash(entry.id))}
                  className="items-start gap-2.5 rounded-lg px-2 py-2"
                >
                  <span
                    className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-[var(--tile-lavender)] text-[var(--tile-icon)]"
                    aria-hidden="true"
                  >
                    <Clock size={13} weight="duotone" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                      {entry.title}
                    </span>
                    <span className="text-[11px] text-[var(--text-tertiary)]">
                      Updated {formatRelativeTime(entry.updatedAt)}
                    </span>
                  </span>
                </DropdownMenuItem>
              ))
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => onNavigate('#/library')}
              className="rounded-lg px-2 py-1.5 text-[12.5px] font-medium"
            >
              <ArrowRight size={13} weight="bold" aria-hidden="true" />
              All sessions
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {isSession ? (
          <>
            <div className="hidden sm:block">
              <div className="ws-tabs t-tabs" role="group" aria-label="Session layout">
                {LAYOUT_OPTIONS.map(({ value, label, Icon }) => {
                  const selected = sessionLayout === value;
                  return (
                    <Tooltip key={value}>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          role="radio"
                          aria-checked={selected}
                          aria-label={label}
                          onClick={() => onChangeLayout(value)}
                          className={cn(
                            'size-[30px] min-w-[30px] rounded-full px-0 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                            selected &&
                              'bg-[var(--action-primary)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary)] hover:text-[var(--action-primary-fg)]',
                          )}
                        >
                          <Icon size={15} weight="duotone" aria-hidden="true" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom">{label}</TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canExport || exporting}
                  title={canExport ? 'Export this session' : 'Open a session to export'}
                  aria-label="Export session"
                  className="h-9 border-[var(--border-default)] bg-card px-3.5 text-[13px]"
                >
                  <DownloadSimple size={15} weight="duotone" aria-hidden="true" />
                  <span className="max-[520px]:hidden">Export</span>
                  <CaretDown size={11} weight="bold" className="text-[var(--text-tertiary)]" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel>Export session</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleExport('markdown')}>
                  <FileText weight="duotone" aria-hidden="true" />
                  Export as Markdown
                  <DropdownMenuShortcut>.md</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void handleExport('json')}>
                  <BracketsCurly weight="duotone" aria-hidden="true" />
                  Export as JSON
                  <DropdownMenuShortcut>.json</DropdownMenuShortcut>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!bundle}
                  aria-label="Session actions"
                  title="Session actions"
                  className={cn(ICON_BUTTON_CLASS, 'size-9')}
                >
                  <DotsThree size={20} weight="bold" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>Session</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={openRename}>
                  <PencilSimple weight="duotone" aria-hidden="true" />
                  Rename video…
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
                  <Trash weight="duotone" aria-hidden="true" />
                  Delete session…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
      </div>

      <Dialog
        open={renameOpen}
        onOpenChange={(open) => {
          if (!renaming) setRenameOpen(open);
        }}
      >
        <DialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
          <DialogHeader>
            <DialogTitle className="font-serif text-[22px] font-medium tracking-[-0.01em]">
              <TextReveal as="span" text="Rename video" split="word" stagger={0.05} yOffset="30%" blur={8} />
            </DialogTitle>
            <DialogDescription>
              Give this session a title that is easier to find in your library.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleRenameSubmit();
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor="topbar-session-title">Title</Label>
              <Input
                id="topbar-session-title"
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
                placeholder="Video title"
                autoFocus
                maxLength={200}
                disabled={renaming}
                className="h-10 rounded-xl bg-card px-3 text-[14px]"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameOpen(false)}
                disabled={renaming}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={renaming || renameValue.trim().length === 0}>
                {renaming ? <Spinner className="size-3.5" aria-hidden="true" /> : null}
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!deleting) setDeleteOpen(open);
        }}
      >
        <AlertDialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-[22px] font-medium tracking-[-0.01em]">
              Delete this session?
            </AlertDialogTitle>
            <AlertDialogDescription>
              “{sessionTitle || 'Untitled video'}” and its notes, quizzes, transcripts and chat will
              be permanently deleted from this device. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void handleDeleteConfirm();
              }}
            >
              {deleting ? (
                <Spinner className="size-3.5" aria-hidden="true" />
              ) : (
                <Trash weight="duotone" aria-hidden="true" />
              )}
              Delete session
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </header>
  );
}
