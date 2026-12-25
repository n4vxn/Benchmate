import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  Check,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  ListChecks,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import type { VariantProps } from 'class-variance-authority';
import { Badge, badgeVariants } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from '@/components/ui/item';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  DEFAULT_SETTINGS,
  LANGUAGE_OPTIONS,
  PAUSE_THRESHOLD_OPTIONS,
  TRANSCRIPT_MODE_OPTIONS,
  loadSettings,
  saveSettings,
  type AppSettings,
  type PauseThresholdSetting,
} from '../../shared/settings';
import type { DebugLevel, EngineSnapshot, LibraryData, TranscriptMode } from '../../shared/types';
import { sendBackgroundCommand } from '../../shared/messaging';
import { errorMessage, formatDateTime, formatLogClock } from '../../shared/ui-utils';

export interface SettingsViewProps {
  library: LibraryData | null;
  engineSnapshot: EngineSnapshot | null;
  onRefreshEngine: () => void | Promise<void>;
  onClearData: () => void | Promise<void>;
  /** Called with the fresh snapshot returned by the background after settings apply. */
  onEngineSnapshot?: (snapshot: EngineSnapshot) => void;
  /** Closes the hosting dialog (e.g. "Done" button / navigation back to the library). */
  onClose?: () => void;
}

type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>['variant']>;

const STATE_LABELS: Record<string, string> = {
  IDLE: 'IDLE',
  ARMED: 'ARMED',
  LISTENING: 'LISTENING',
  PAUSED_BUFFERING: 'PAUSED',
  AD_PAUSED: 'AD PAUSED',
  GENERATING: 'GENERATING',
  SAVED: 'SAVED',
  UNKNOWN: 'UNKNOWN',
};

const MAX_LOG_ROWS = 60;
const TRANSCRIPT_MODE_VALUES: ReadonlySet<string> = new Set(
  TRANSCRIPT_MODE_OPTIONS.map((option) => option.value),
);

const CARD_CLASS =
  'gap-4 rounded-2xl border border-[var(--border-subtle)] bg-card py-5 shadow-none [--card-spacing:--spacing(5)]';
const CARD_TITLE_CLASS = 'flex items-center gap-2.5 text-[14.5px] font-semibold text-[var(--text-primary)]';
const CARD_ICON_TILE_CLASS =
  'flex size-8 shrink-0 items-center justify-center rounded-xl text-[var(--tile-icon)]';

function stateBadgeVariant(state: string): BadgeVariant {
  switch (state) {
    case 'LISTENING':
    case 'SAVED':
      return 'success';
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
      return 'warning';
    case 'GENERATING':
      return 'accent';
    default:
      return 'soft';
  }
}

function levelBadgeVariant(level: DebugLevel): BadgeVariant {
  if (level === 'error') return 'destructive';
  if (level === 'warn') return 'warning';
  return 'soft';
}

function parsePauseThreshold(value: string): PauseThresholdSetting {
  if (value === '30') return 30;
  if (value === '60') return 60;
  return 'manual';
}

function parseTranscriptMode(value: string): TranscriptMode {
  return TRANSCRIPT_MODE_VALUES.has(value) ? (value as TranscriptMode) : DEFAULT_SETTINGS.defaultTranscriptMode;
}

export function SettingsView({
  library,
  engineSnapshot,
  onRefreshEngine,
  onClearData,
  onEngineSnapshot,
  onClose,
}: SettingsViewProps) {
  const [saved, setSaved] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings>({ ...DEFAULT_SETTINGS });
  const [loaded, setLoaded] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Load persisted settings whenever the dialog mounts/opens.
  useEffect(() => {
    let cancelled = false;
    void loadSettings()
      .then((settings) => {
        if (cancelled) return;
        setSaved(settings);
        setDraft(settings);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        toast.error(`Could not load settings: ${errorMessage(error)}`);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (
    patch: Partial<AppSettings>,
    options: { replaceDraft?: boolean; successMessage?: string } = {},
  ): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    try {
      const next = await saveSettings(patch);
      setSaved(next);
      if (options.replaceDraft === false) {
        setDraft((current) => ({ ...current, apiKey: next.apiKey }));
      } else {
        setDraft(next);
      }

      let synced = false;
      try {
        const result = await sendBackgroundCommand<EngineSnapshot>({
          target: 'background',
          type: 'SETTINGS_UPDATED',
          settings: next,
        });
        if (result.ok) {
          synced = true;
          onEngineSnapshot?.(result.data);
          try {
            await onRefreshEngine?.();
          } catch {
            // Snapshot refresh is best-effort; the save already succeeded.
          }
        }
      } catch {
        // Background worker unavailable (e.g. localhost preview): local save still counts.
        synced = false;
      }

      const message = options.successMessage ?? 'Settings saved';
      if (synced) {
        toast.success(message);
      } else {
        toast.success(options.successMessage ?? 'Settings saved locally', {
          description:
            'The background worker is not responding yet; changes apply once it reconnects.',
        });
      }
      return true;
    } catch (error) {
      toast.error(`Could not save settings: ${errorMessage(error)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    const patch: Partial<AppSettings> = { ...draft, apiKey: draft.apiKey.trim() };
    await persist(patch);
  };

  const handleRemoveKey = async () => {
    await persist(
      { apiKey: '' },
      { replaceDraft: false, successMessage: 'API key removed' },
    );
  };

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await onClearData();
    } catch {
      // The workspace handler reports failures with a toast.
    } finally {
      setClearing(false);
      setConfirmOpen(false);
    }
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshEngine();
    } catch {
      // A missing service worker is already reflected by the UNKNOWN badge.
    } finally {
      setRefreshing(false);
    }
  };

  const hasStoredKey = (saved?.apiKey ?? '').length > 0;
  const busy = saving || !loaded;

  const allSessions = useMemo(
    () =>
      library
        ? [...library.playlists.flatMap((group) => group.sessions), ...library.standalone]
        : [],
    [library],
  );
  const playlistCount = library ? library.playlists.length : null;
  const sessionCount = library ? allSessions.length : null;
  const noteCount = library
    ? allSessions.reduce(
        (sum, session) => sum + (Number.isFinite(session.noteCount) ? session.noteCount : 0),
        0,
      )
    : null;

  const runtimeState = engineSnapshot?.runtime.state ?? 'UNKNOWN';
  const stateLabel = STATE_LABELS[runtimeState] ?? runtimeState;
  const runtime = engineSnapshot?.runtime ?? null;
  const logEntries = engineSnapshot?.debugLog ? engineSnapshot.debugLog.slice(-MAX_LOG_ROWS) : [];

  const transcriptOption =
    TRANSCRIPT_MODE_OPTIONS.find((option) => option.value === draft.defaultTranscriptMode) ??
    TRANSCRIPT_MODE_OPTIONS[0];

  const formatStat = (value: number | null): string => (value === null ? '—' : value.toLocaleString());

  return (
    <>
      <DialogHeader className="flex-row items-start gap-4 border-b border-[var(--border-subtle)] bg-card px-6 py-5 pr-14 sm:px-7">
        <div className="flex min-w-0 flex-col gap-1.5">
          <DialogTitle className="font-serif text-[28px] leading-none font-medium tracking-[-0.01em] text-[var(--text-primary)]">
            Settings
          </DialogTitle>
          <DialogDescription className="max-w-[58ch] text-[13px] leading-relaxed text-[var(--text-secondary)]">
            Local-first defaults for transcription, notes and the Sarvam API key. Stored in this
            browser only.
          </DialogDescription>
        </div>
      </DialogHeader>

      <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--surface-panel)] px-6 py-5 sm:px-7">
        <div className="grid items-start gap-4 @2xl:grid-cols-2">
          {/* ------------------------------ Left column ---------------------------- */}
          <div className="flex min-w-0 flex-col gap-4">
            <Card role="region" aria-labelledby="settings-ai-title" className={CARD_CLASS}>
              <CardHeader>
                <CardTitle className={CARD_TITLE_CLASS} id="settings-ai-title">
                  <span className={cn(CARD_ICON_TILE_CLASS, 'bg-[var(--tile-butter)]')} aria-hidden="true">
                    <Sparkles className="size-4" strokeWidth={1.75} />
                  </span>
                  <span>AI provider</span>
                </CardTitle>
                <CardAction>
                  {hasStoredKey ? (
                    <Badge variant="success" className="h-6 px-2.5">
                      <KeyRound aria-hidden="true" />
                      Key saved
                    </Badge>
                  ) : (
                    <Badge variant="soft" className="h-6 px-2.5">
                      No key
                    </Badge>
                  )}
                </CardAction>
              </CardHeader>

              <CardContent>
                <FieldGroup className="gap-4">
                  <Field data-disabled={!loaded || undefined}>
                    <FieldLabel htmlFor="settings-sarvam-key">Sarvam API key</FieldLabel>
                    <InputGroup className="bg-card">
                      <InputGroupInput
                        id="settings-sarvam-key"
                        className="h-10 font-mono text-xs"
                        type={showApiKey ? 'text' : 'password'}
                        value={draft.apiKey}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, apiKey: event.target.value }))
                        }
                        placeholder="sk_… / your Sarvam API key"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={!loaded}
                        aria-describedby="settings-sarvam-key-note"
                      />
                      <InputGroupAddon align="inline-end">
                        <InputGroupButton
                          size="icon-sm"
                          onClick={() => setShowApiKey((current) => !current)}
                          aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                          aria-pressed={showApiKey}
                          title={showApiKey ? 'Hide API key' : 'Show API key'}
                          className="rounded-full"
                        >
                          {showApiKey ? (
                            <EyeOff aria-hidden="true" />
                          ) : (
                            <Eye aria-hidden="true" />
                          )}
                        </InputGroupButton>
                      </InputGroupAddon>
                    </InputGroup>
                    <FieldDescription className="text-xs leading-relaxed" id="settings-sarvam-key-note">
                      Stored only in this browser via chrome.storage.local and sent only to
                      api.sarvam.ai by the background adapters.
                    </FieldDescription>
                    {hasStoredKey ? (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void handleRemoveKey()}
                          disabled={busy}
                          className="border-[var(--border-default)] bg-card"
                        >
                          <Trash2 aria-hidden="true" />
                          <span>Remove key</span>
                        </Button>
                      </div>
                    ) : null}
                  </Field>
                </FieldGroup>
              </CardContent>
            </Card>

            <Card role="region" aria-labelledby="settings-defaults-title" className={CARD_CLASS}>
              <CardHeader>
                <CardTitle className={CARD_TITLE_CLASS} id="settings-defaults-title">
                  <span className={cn(CARD_ICON_TILE_CLASS, 'bg-[var(--tile-lavender)]')} aria-hidden="true">
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                  </span>
                  <span>Note defaults</span>
                </CardTitle>
              </CardHeader>

              <CardContent>
                <FieldGroup className="gap-4">
                  <Field data-disabled={!loaded || undefined}>
                    <FieldLabel htmlFor="settings-note-language">Default note language</FieldLabel>
                    <Select
                      value={draft.defaultNoteLanguage}
                      onValueChange={(value) =>
                        setDraft((current) => ({ ...current, defaultNoteLanguage: value }))
                      }
                      disabled={!loaded}
                    >
                      <SelectTrigger id="settings-note-language" className="h-10 w-full bg-card">
                        <SelectValue placeholder="Choose a language" />
                      </SelectTrigger>
                      <SelectContent position="popper" className="max-h-72">
                        {LANGUAGE_OPTIONS.map((option) => (
                          <SelectItem key={option.code} value={option.code}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription className="text-xs">
                      Language used for newly generated notes.
                    </FieldDescription>
                  </Field>

                  <Field data-disabled={!loaded || undefined}>
                    <FieldLabel htmlFor="settings-transcript-mode">
                      Default transcript mode
                    </FieldLabel>
                    <Select
                      value={draft.defaultTranscriptMode}
                      onValueChange={(value) =>
                        setDraft((current) => ({
                          ...current,
                          defaultTranscriptMode: parseTranscriptMode(value),
                        }))
                      }
                      disabled={!loaded}
                    >
                      <SelectTrigger id="settings-transcript-mode" className="h-10 w-full bg-card">
                        <SelectValue placeholder="Choose a transcript mode" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {TRANSCRIPT_MODE_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription className="text-xs leading-relaxed">
                      {transcriptOption.description}
                    </FieldDescription>
                  </Field>

                  <Field data-disabled={!loaded || undefined}>
                    <FieldLabel htmlFor="settings-pause-threshold">Pause threshold</FieldLabel>
                    <Select
                      value={String(draft.pauseThreshold)}
                      onValueChange={(value) =>
                        setDraft((current) => ({
                          ...current,
                          pauseThreshold: parsePauseThreshold(value),
                        }))
                      }
                      disabled={!loaded}
                    >
                      <SelectTrigger id="settings-pause-threshold" className="h-10 w-full bg-card">
                        <SelectValue placeholder="Choose a pause threshold" />
                      </SelectTrigger>
                      <SelectContent position="popper">
                        {PAUSE_THRESHOLD_OPTIONS.map((option) => (
                          <SelectItem key={String(option.value)} value={String(option.value)}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription className="text-xs leading-relaxed">
                      How long a pause waits before auto-drafting a note. Manual disables automatic
                      pause drafts — use Generate Note Now or stop/end instead.
                    </FieldDescription>
                  </Field>

                  <Field
                    orientation="horizontal"
                    className="items-start gap-3 rounded-xl bg-[var(--surface-inset)] px-3 py-3"
                    data-disabled={!loaded || undefined}
                  >
                    <FieldContent>
                      <FieldLabel htmlFor="settings-live-append">Rolling transcription</FieldLabel>
                      <FieldDescription className="text-xs leading-relaxed" id="settings-live-append-note">
                        Transcribe each ~15s audio chunk as it completes (failed chunks stay pending
                        in IndexedDB and retry later).
                      </FieldDescription>
                    </FieldContent>
                    <Switch
                      id="settings-live-append"
                      className="mt-0.5"
                      checked={draft.liveAppend}
                      onCheckedChange={(checked) =>
                        setDraft((current) => ({ ...current, liveAppend: checked }))
                      }
                      disabled={!loaded}
                      aria-describedby="settings-live-append-note"
                    />
                  </Field>
                </FieldGroup>
              </CardContent>
            </Card>
          </div>

          {/* ------------------------------ Right column --------------------------- */}
          <div className="flex min-w-0 flex-col gap-4">
            <Card role="region" aria-labelledby="settings-data-title" className={CARD_CLASS}>
              <CardHeader>
                <CardTitle className={CARD_TITLE_CLASS} id="settings-data-title">
                  <span className={cn(CARD_ICON_TILE_CLASS, 'bg-[var(--tile-sage)]')} aria-hidden="true">
                    <Database className="size-4" strokeWidth={1.75} />
                  </span>
                  <span>Local data</span>
                </CardTitle>
              </CardHeader>

              <CardContent>
                <FieldGroup className="gap-4">
                  <FieldDescription className="text-xs leading-relaxed">
                    Audio, frames and notes stay in this browser&apos;s IndexedDB. Nothing is
                    uploaded from the workspace.
                  </FieldDescription>

                  <ItemGroup
                    className="grid grid-cols-3 gap-2"
                    role="group"
                    aria-label="Stored local data"
                  >
                    <Item
                      size="xs"
                      variant="muted"
                      className="flex-col items-start gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5"
                    >
                      <ItemContent className="gap-1">
                        <ItemTitle className="font-serif text-[22px] leading-none font-medium tabular-nums text-[var(--text-primary)]">
                          {formatStat(playlistCount)}
                        </ItemTitle>
                        <ItemDescription className="text-[11.5px] text-[var(--text-secondary)]">
                          Playlists
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                    <Item
                      size="xs"
                      variant="muted"
                      className="flex-col items-start gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5"
                    >
                      <ItemContent className="gap-1">
                        <ItemTitle className="font-serif text-[22px] leading-none font-medium tabular-nums text-[var(--text-primary)]">
                          {formatStat(sessionCount)}
                        </ItemTitle>
                        <ItemDescription className="text-[11.5px] text-[var(--text-secondary)]">
                          Sessions
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                    <Item
                      size="xs"
                      variant="muted"
                      className="flex-col items-start gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)] px-3 py-2.5"
                      title="Saved note versions across all sessions"
                    >
                      <ItemContent className="gap-1">
                        <ItemTitle className="font-serif text-[22px] leading-none font-medium tabular-nums text-[var(--text-primary)]">
                          {formatStat(noteCount)}
                        </ItemTitle>
                        <ItemDescription className="text-[11.5px] text-[var(--text-secondary)]">
                          Notes
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                  </ItemGroup>

                  <div className="flex flex-col items-start gap-2">
                    <AlertDialog
                      open={confirmOpen}
                      onOpenChange={(open) => {
                        if (!clearing) setConfirmOpen(open);
                      }}
                    >
                      <AlertDialogTrigger asChild>
                        <Button type="button" variant="destructive" size="sm" className="h-9 px-4">
                          <Trash2 aria-hidden="true" />
                          <span>Clear local data</span>
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
                        <AlertDialogHeader>
                          <AlertDialogMedia className="bg-[var(--danger-bg)] text-[var(--danger)]">
                            <Trash2 aria-hidden="true" />
                          </AlertDialogMedia>
                          <AlertDialogTitle className="font-serif text-[22px] font-medium">
                            Clear all local data?
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            Delete all playlists, sessions, buffered audio, frames and notes from this
                            browser?
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel disabled={clearing}>Cancel</AlertDialogCancel>
                          <AlertDialogAction
                            variant="destructive"
                            disabled={clearing}
                            onClick={(event) => {
                              event.preventDefault();
                              void handleClear();
                            }}
                          >
                            {clearing ? <Spinner className="size-4" /> : null}
                            {clearing ? 'Clearing…' : 'Clear local data'}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      Deletes playlists, sessions, buffered audio, frames and notes from this browser.
                      Your API key and settings are kept.
                    </p>
                  </div>
                </FieldGroup>
              </CardContent>
            </Card>

            {/* ------------------------------- Debug log ------------------------------ */}
            <Card role="region" aria-labelledby="settings-debug-title" className={CARD_CLASS}>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className={CARD_TITLE_CLASS} id="settings-debug-title">
                  <span className={cn(CARD_ICON_TILE_CLASS, 'bg-[var(--tile-cream)]')} aria-hidden="true">
                    <ListChecks className="size-4" strokeWidth={1.75} />
                  </span>
                  <span>Debug log</span>
                </CardTitle>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge
                    variant={stateBadgeVariant(runtimeState)}
                    className="h-6 px-2.5"
                    data-state={runtimeState}
                    title={
                      runtime
                        ? `Engine state: ${stateLabel} · updated ${formatDateTime(engineSnapshot?.serverTime ?? Date.now())}`
                        : 'Background worker has not answered yet'
                    }
                  >
                    {stateLabel}
                  </Badge>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void handleRefresh()}
                    disabled={refreshing}
                    title="Refresh engine state"
                    aria-label="Refresh engine state"
                    className="rounded-full text-[var(--text-secondary)]"
                  >
                    {refreshing ? (
                      <Spinner className="size-4" />
                    ) : (
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                    )}
                  </Button>
                </div>
              </CardHeader>

              <CardContent>
                <ScrollArea
                  className="h-[200px] w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]"
                  role="log"
                  aria-label="Recent engine debug log"
                  tabIndex={0}
                >
                  {logEntries.length === 0 ? (
                    <Empty className="h-full min-h-[180px] p-4">
                      <EmptyHeader className="gap-1.5">
                        <EmptyMedia
                          variant="icon"
                          className="rounded-xl bg-[var(--tile-cream)] text-[var(--tile-icon)]"
                        >
                          <ListChecks aria-hidden="true" />
                        </EmptyMedia>
                        <EmptyTitle className="text-[13px] font-medium">
                          {engineSnapshot
                            ? 'No recent engine activity'
                            : 'Background worker is not responding yet'}
                        </EmptyTitle>
                        <EmptyDescription className="text-xs leading-relaxed">
                          {engineSnapshot
                            ? 'New engine events will appear here as you listen and generate notes.'
                            : 'Open the extension from a YouTube tab so the background worker can respond.'}
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <div className="flex flex-col gap-0.5 p-2 font-mono text-[11.5px] leading-relaxed">
                      {logEntries.map((entry, index) => (
                        <div
                          key={`${entry.id || 'log'}-${index}`}
                          className={cn(
                            'flex items-start gap-2 rounded-md px-1.5 py-0.5',
                            entry.level === 'warn' && 'bg-[var(--warning-bg)]',
                            entry.level === 'error' && 'bg-[var(--danger-bg)]',
                          )}
                        >
                          <span className="w-14 shrink-0 pt-px text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {formatLogClock(entry.at)}
                          </span>
                          <Badge
                            variant="soft"
                            className="h-[18px] shrink-0 rounded-sm px-1.5 font-mono text-[10px] font-semibold tracking-wide uppercase"
                          >
                            {entry.source}
                          </Badge>
                          <Badge
                            variant={levelBadgeVariant(entry.level)}
                            className="h-[18px] shrink-0 rounded-sm px-1.5 font-mono text-[10px] font-semibold tracking-wide uppercase"
                          >
                            {entry.level}
                          </Badge>
                          <span className="min-w-0 flex-1 text-foreground wrap-anywhere">
                            {entry.message}
                            {entry.detail ? (
                              <span className="text-[var(--text-secondary)]"> — {entry.detail}</span>
                            ) : null}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </ScrollArea>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-card px-6 py-4 sm:px-7">
        <p className="min-w-0 flex-1 basis-44 text-xs leading-relaxed text-[var(--text-secondary)]">
          {saved?.apiKey ? 'API key stored locally.' : 'No API key saved — mock adapters are used.'}
        </p>
        <div className="ml-auto flex items-center gap-2">
          {onClose ? (
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
              className="h-10 border-[var(--border-default)] bg-card px-5"
            >
              Done
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={() => void handleSave()}
            disabled={busy}
            className="h-10 px-5"
          >
            {saving ? (
              <Spinner className="size-4" />
            ) : loaded ? (
              <Save className="size-4" aria-hidden="true" />
            ) : (
              <Check className="size-4" aria-hidden="true" />
            )}
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </footer>
    </>
  );
}
