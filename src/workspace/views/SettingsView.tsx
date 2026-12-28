import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Check,
  Database,
  Save,
  SlidersHorizontal,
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
import { Button } from '@/components/ui/button';
import {
  Card,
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
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field';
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
import type { EngineSnapshot, LibraryData, TranscriptMode } from '../../shared/types';
import { sendBackgroundCommand } from '../../shared/messaging';
import { errorMessage } from '../../shared/ui-utils';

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

const TRANSCRIPT_MODE_VALUES: ReadonlySet<string> = new Set(
  TRANSCRIPT_MODE_OPTIONS.map((option) => option.value),
);

const CARD_CLASS =
  'gap-4 rounded-2xl border border-[var(--border-subtle)] bg-card py-5 shadow-none [--card-spacing:--spacing(5)]';
const CARD_TITLE_CLASS = 'flex items-center gap-2.5 text-[14.5px] font-semibold text-[var(--text-primary)]';
const CARD_ICON_TILE_CLASS =
  'flex size-8 shrink-0 items-center justify-center rounded-xl text-[var(--tile-icon)]';

function parsePauseThreshold(value: string): PauseThresholdSetting {
  if (value === '30') return 30;
  if (value === '60') return 60;
  return 'manual';
}

function parseTranscriptMode(value: string): TranscriptMode {
  return TRANSCRIPT_MODE_VALUES.has(value) ? (value as TranscriptMode) : DEFAULT_SETTINGS.defaultTranscriptMode;
}

export function SettingsView({
  onClearData,
  onEngineSnapshot,
  onRefreshEngine,
  onClose,
}: SettingsViewProps) {
  const [, setSaved] = useState<AppSettings | null>(null);
  const [draft, setDraft] = useState<AppSettings>({ ...DEFAULT_SETTINGS });
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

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

  const busy = saving || !loaded;

  const transcriptOption =
    TRANSCRIPT_MODE_OPTIONS.find((option) => option.value === draft.defaultTranscriptMode) ??
    TRANSCRIPT_MODE_OPTIONS[0];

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
                    </p>
                  </div>
                </FieldGroup>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-card px-6 py-4 sm:px-7">
        <p className="min-w-0 flex-1 basis-44 text-xs leading-relaxed text-[var(--text-secondary)]">
          Settings are saved locally in this browser.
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
