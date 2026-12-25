import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import { toast } from 'sonner';
import {
  ArrowsClockwise,
  ArrowCounterClockwise,
  CaretDown,
  Cards,
  Check,
  ChatCircleDots,
  Copy,
  Eye,
  Funnel,
  NotePencil,
  PencilSimple,
  Sparkle,
  Translate,
  Trash,
  WarningCircle,
  Waveform,
} from '@phosphor-icons/react';
import type { SessionBundle } from '../../data/types';
import { parseNoteSections } from '../../data';
import type { NoteRecord } from '../../../shared/types';
import { sendBackgroundCommand } from '../../../shared/messaging';
import { LANGUAGE_OPTIONS, languageLabel } from '../../../shared/settings';
import type { EngineSnapshot } from '../../../shared/types';
import { deleteNoteVersion, updateNoteContent } from '../../../storage/repository';
import { RenderedMarkdown } from '../shared/RenderedMarkdown';
import { NoteAudioControls } from './NoteAudioControls';
import {
  ToolChips,
  SelectionActions,
  type SelectionActionItem,
  type ToolChipItem,
} from '@/components/beautiful';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { GlowOrb } from '@/components/rare/glow-orb';
import { TaskList } from '@/components/rare/task-list';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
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
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';

export interface NotesTabProps {
  bundle: SessionBundle;
  /** Incremented by "Edit in notes" in the source pane; focuses the personal notes box. */
  focusNotesSignal: number;
  /** Re-reads the active session bundle after the note is regenerated or its language changes. */
  onReloadBundle?: () => void;
  /** Selection action: send a quoted passage to the session chat and switch tabs. */
  onAskInChat?: (selectedText: string) => void;
}

const DEFAULT_OPEN_SECTIONS = 2;
const DEFAULT_NOTE_LANGUAGE = 'en-IN';

const LANGUAGE_CODES: ReadonlySet<string> = new Set(LANGUAGE_OPTIONS.map((option) => option.code));

const REGEN_STEPS = [
  'Transcribe buffered audio',
  'Filter key moments',
  'Read captured frames',
  'Draft the new note',
  'Update the quiz',
] as const;

const ORB_COLORS = ['#f08a55', '#f6c177', '#e58aa4'];

function normalizeNoteLanguage(value: string | null | undefined): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return LANGUAGE_CODES.has(trimmed) ? trimmed : DEFAULT_NOTE_LANGUAGE;
}

function backgroundAvailable(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}

function personalNotesKey(sessionId: string): string {
  return `ambient-notes.workspace.personalNotes.${sessionId}`;
}

function readPersonalNotes(sessionId: string): string {
  try {
    return window.localStorage.getItem(personalNotesKey(sessionId)) ?? '';
  } catch {
    return '';
  }
}

function writePersonalNotes(sessionId: string, value: string): boolean {
  try {
    window.localStorage.setItem(personalNotesKey(sessionId), value);
    return true;
  } catch {
    return false;
  }
}

function defaultOpenSections(sections: readonly { id: string }[]): Set<string> {
  return new Set(sections.slice(0, DEFAULT_OPEN_SECTIONS).map((section) => section.id));
}

/** Effective markdown for a saved version: the user's override, else generated. */
function effectiveRecordMarkdown(record: NoteRecord | null): string {
  if (!record) return '';
  if (typeof record.userEditedMarkdown === 'string') return record.userEditedMarkdown;
  return record.contentMarkdown ?? '';
}

function versionOptionLabel(note: NoteRecord, isLatest: boolean): string {
  const parts = [`v${note.version}`];
  if (isLatest) {
    parts.push('Latest');
  } else {
    parts.push(note.status === 'final' ? 'Final' : 'Draft');
  }
  if (typeof note.userEditedMarkdown === 'string') parts.push('Edited');
  return parts.join(' · ');
}

/**
 * Personal notes (auto-saved to localStorage per session) + the generated note
 * rendered as collapsible section cards. Saved versions can be browsed, edited
 * in place (stored as a user override) and deleted. "Listen" is present but
 * disabled — read-aloud is a placeholder for a later iteration.
 */
export function NotesTab({ bundle, focusNotesSignal, onReloadBundle, onAskInChat }: NotesTabProps) {
  const sessionId = bundle.session.id;
  const baseId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<number | null>(null);
  const reloadTimer = useRef<number | null>(null);

  const [text, setText] = useState<string>(() => readPersonalNotes(sessionId));
  const [saveError, setSaveError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenStep, setRegenStep] = useState(0);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [resettingEdit, setResettingEdit] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [openSections, setOpenSections] = useState<Set<string>>(() => defaultOpenSections(bundle.sections));
  const [selectionText, setSelectionText] = useState('');

  const notes = bundle.notes ?? [];
  const latestRecord = notes[0] ?? bundle.savedNote ?? null;
  const latestRecordId = latestRecord?.id ?? null;
  const selectedRecord =
    selectedNoteId != null ? (notes.find((record) => record.id === selectedNoteId) ?? null) : null;

  // If the selected version disappears (deleted / reloaded away), fall back to latest.
  useEffect(() => {
    if (selectedNoteId != null && !notes.some((record) => record.id === selectedNoteId)) {
      setSelectedNoteId(null);
    }
  }, [notes, selectedNoteId]);

  // Displayed note: a browsed older version, or the bundle's latest note.
  const showingOlder = selectedRecord != null;
  const displayMarkdown = showingOlder
    ? effectiveRecordMarkdown(selectedRecord)
    : (bundle.note?.markdown ?? '');
  const displaySections = useMemo(
    () => (showingOlder ? parseNoteSections(displayMarkdown) : bundle.sections),
    [bundle.sections, displayMarkdown, showingOlder],
  );
  const hasNoteContent = showingOlder
    ? displayMarkdown.trim().length > 0
    : Boolean(bundle.note) || bundle.sections.length > 0;

  // The saved record the Edit / Reset / Delete actions apply to (null for a preview).
  const editableRecord: NoteRecord | null = showingOlder
    ? selectedRecord
    : bundle.isPreviewNote || !bundle.note
      ? null
      : latestRecord;
  const isEdited = editableRecord != null && typeof editableRecord.userEditedMarkdown === 'string';

  const sectionsKey = displaySections.map((section) => section.id).join('\u0001') + `:${displaySections.length}`;
  const noteKey = `${bundle.note?.source ?? 'none'}:${bundle.note?.version ?? 'x'}:${bundle.note?.generatedAt ?? ''}`;
  const editKey = `${editableRecord?.id ?? 'none'}:${editableRecord?.userEditedMarkdown ?? ''}`;

  // Language picker seed: the saved note's language, else the session's note
  // language (previews have no saved note record), else English.
  const noteLanguageTarget = normalizeNoteLanguage(
    bundle.isPreviewNote
      ? bundle.session.noteLanguage
      : (bundle.savedNote?.language ?? bundle.session.noteLanguage),
  );
  const [noteLanguage, setNoteLanguage] = useState<string>(() => noteLanguageTarget);

  // Sync the picker when the session or the latest saved note changes.
  useEffect(() => {
    setNoteLanguage(noteLanguageTarget);
  }, [sessionId, noteKey, noteLanguageTarget]);

  // Load the right personal notes when the session changes; reset version/edit state.
  useEffect(() => {
    setText(readPersonalNotes(sessionId));
    setSaveError(false);
    setSelectedNoteId(null);
    setEditing(false);
    setEditDraft('');
    setSelectionText('');
  }, [sessionId]);

  // Leaving edit mode whenever the targeted version or its override changes.
  useEffect(() => {
    setEditing(false);
    setEditDraft('');
  }, [editKey]);

  // Open the first couple of sections by default; reset when the displayed note changes.
  useEffect(() => {
    setOpenSections(defaultOpenSections(displaySections));
    setSelectionText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on stable identity strings
  }, [sessionId, noteKey, sectionsKey, showingOlder, selectedNoteId]);

  // While a regeneration request is in flight, step through the pipeline once.
  // The steps are only on screen during `regenerating`; nothing advances after.
  useEffect(() => {
    if (!regenerating) {
      setRegenStep(0);
      return undefined;
    }
    setRegenStep(0);
    const id = window.setInterval(() => {
      setRegenStep((step) => Math.min(step + 1, REGEN_STEPS.length));
    }, 720);
    return () => window.clearInterval(id);
  }, [regenerating]);

  // "Edit in notes" from the source pane: focus + reveal the textarea.
  useEffect(() => {
    if (focusNotesSignal <= 0) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const end = textarea.value.length;
    try {
      textarea.setSelectionRange(end, end);
    } catch {
      /* Some browsers disallow selection changes on hidden elements; focus is enough. */
    }
  }, [focusNotesSignal]);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current);
    },
    [],
  );

  const handleRegenerate = useCallback(async () => {
    if (regenerating) return;
    if (!backgroundAvailable()) {
      toast.error('Connect the extension background to change session options.');
      return;
    }
    setRegenerating(true);
    try {
      const result = await sendBackgroundCommand<EngineSnapshot>({
        target: 'background',
        type: 'REGENERATE_NOTE',
        sessionId: bundle.session.id,
        noteLanguage,
      });
      if (!result.ok) {
        toast.error(result.message || 'Could not regenerate the note.');
        return;
      }
      toast.success(`Regenerating note in ${languageLabel(noteLanguage)}…`);
      // A fresh version becomes the latest: leave any browsed/edited older version.
      setSelectedNoteId(null);
      setEditing(false);
      onReloadBundle?.();
      // The engine saves the new version asynchronously and broadcasts
      // LIBRARY_CHANGED; a second reload shortly after catches that save even
      // when the host only reloads on demand.
      if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current);
      reloadTimer.current = window.setTimeout(() => {
        reloadTimer.current = null;
        onReloadBundle?.();
      }, 600);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not regenerate the note.');
    } finally {
      setRegenerating(false);
    }
  }, [bundle.session.id, noteLanguage, onReloadBundle, regenerating]);

  const handleVersionChange = useCallback(
    (value: string) => {
      setEditing(false);
      setEditDraft('');
      setSelectedNoteId(value === latestRecordId ? null : value);
    },
    [latestRecordId],
  );

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLTextAreaElement>) => {
      const value = event.target.value;
      setText(value);
      setSaveError(!writePersonalNotes(sessionId, value));
    },
    [sessionId],
  );

  const handleCopy = useCallback(async () => {
    const markdown = displayMarkdown;
    if (!markdown) return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        setCopied(false);
        copyTimer.current = null;
      }, 1800);
    } catch {
      toast.error("Couldn't copy the generated note — clipboard access is unavailable here.");
    }
  }, [displayMarkdown]);

  const handleStartEdit = useCallback(() => {
    if (!editableRecord) return;
    setSelectionText('');
    setEditDraft(effectiveRecordMarkdown(editableRecord));
    setEditing(true);
  }, [editableRecord]);

  const handleCancelEdit = useCallback(() => {
    setEditing(false);
    setEditDraft('');
  }, []);

  const handleSaveEdit = useCallback(async () => {
    if (!editableRecord || savingEdit) return;
    if (editDraft.trim().length === 0) {
      toast.error('The note cannot be empty — add some markdown or cancel.');
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await updateNoteContent(editableRecord.id, { userEditedMarkdown: editDraft });
      if (!updated) {
        toast.error('Could not save your edits — this version may have been deleted.');
        return;
      }
      setEditing(false);
      toast.success(`Saved your edits to v${updated.version}.`);
      onReloadBundle?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save your edits.');
    } finally {
      setSavingEdit(false);
    }
  }, [editDraft, editableRecord, onReloadBundle, savingEdit]);

  const handleResetEdit = useCallback(async () => {
    if (!editableRecord || resettingEdit) return;
    setResettingEdit(true);
    try {
      const updated = await updateNoteContent(editableRecord.id, { userEditedMarkdown: null });
      if (!updated) {
        toast.error('Could not reset this version — it may have been deleted.');
        return;
      }
      setEditing(false);
      setEditDraft('');
      toast.success(`v${updated.version} restored to the generated note.`);
      onReloadBundle?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not reset this version.');
    } finally {
      setResettingEdit(false);
    }
  }, [editableRecord, onReloadBundle, resettingEdit]);

  const handleDeleteVersion = useCallback(async () => {
    if (!editableRecord || deletingNote) return;
    setDeletingNote(true);
    try {
      const removed = await deleteNoteVersion(editableRecord.id);
      if (!removed) {
        toast.error('Could not delete this version — it may already be gone.');
        return;
      }
      if (showingOlder) setSelectedNoteId(null);
      setEditing(false);
      setEditDraft('');
      toast.success(`Deleted v${editableRecord.version}.`);
      onReloadBundle?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete this version.');
    } finally {
      setDeletingNote(false);
    }
  }, [deletingNote, editableRecord, onReloadBundle, showingOlder]);

  const handleOpenSectionsChange = useCallback((values: string[]) => {
    setOpenSections(new Set(values));
  }, []);

  /* ----------------------- Selection actions (preview) ---------------------- */

  const dismissSelection = useCallback(() => {
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* Selection API unavailable. */
    }
    setSelectionText('');
  }, []);

  const handleSelectionCheck = useCallback(() => {
    const selection = window.getSelection();
    const container = previewRef.current;
    if (!selection || selection.isCollapsed || !container) {
      setSelectionText('');
      return;
    }
    const anchor = selection.anchorNode;
    const anchorElement =
      anchor && anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element | null);
    if (!anchorElement || !container.contains(anchorElement)) {
      setSelectionText('');
      return;
    }
    if (anchorElement.closest('textarea, input')) {
      setSelectionText('');
      return;
    }
    const value = selection.toString().replace(/\s+/g, ' ').trim();
    if (value.length < 3 || value.length > 420) {
      setSelectionText('');
      return;
    }
    setSelectionText(value);
  }, []);

  const selectionActions = useMemo<SelectionActionItem[]>(() => {
    const actions: SelectionActionItem[] = [];
    if (onAskInChat) {
      actions.push({
        id: 'explain',
        label: 'Explain in chat',
        icon: <ChatCircleDots size={12} className="size-3" />,
        onSelect: (selected) => {
          dismissSelection();
          onAskInChat(selected);
        },
      });
    }
    actions.push({
      id: 'copy',
      label: 'Copy',
      icon: <Copy size={12} className="size-3" />,
      onSelect: (selected) => {
        dismissSelection();
        void (async () => {
          try {
            if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
              throw new Error('Clipboard API unavailable');
            }
            await navigator.clipboard.writeText(selected);
            toast.success('Copied the selection.');
          } catch {
            toast.error("Couldn't copy the selection — clipboard access is unavailable here.");
          }
        })();
      },
    });
    return actions;
  }, [dismissSelection, onAskInChat]);

  const note = bundle.note;
  const hasSections = displaySections.length > 0;
  const canRegenerate = bundle.chunkCount > 0;

  // Only translator-backed saved notes carry this indicator; direct drafts in
  // the target language ('sarvam-105b') and mocks are not "translated".
  const translationSource = bundle.savedNote?.translationSource ?? null;
  const isTranslated =
    !bundle.isPreviewNote &&
    Boolean(note) &&
    (translationSource === 'mayura' || translationSource === 'sarvam-translate');
  const translatedIntoTarget = bundle.savedNote?.language
    ? languageLabel(bundle.savedNote.language)
    : '';

  const displayedVersion = showingOlder ? selectedRecord.version : note?.version;
  const displayedStatus = showingOlder
    ? selectedRecord.status
    : (bundle.savedNote?.status ?? 'draft');

  const noteChip =
    !showingOlder && bundle.isPreviewNote
      ? { label: 'Preview · not saved', variant: 'warning' as const }
      : displayedVersion != null
        ? {
            label: `v${displayedVersion} ${displayedStatus}`,
            variant: 'accent' as const,
          }
        : { label: 'Not generated yet', variant: 'soft' as const };

  const versionSelectValue = showingOlder ? selectedRecord.id : (latestRecordId ?? '');
  const newestVersion = latestRecord?.version ?? null;
  const editDisabledReason =
    bundle.isPreviewNote && !showingOlder
      ? 'Save this preview first by regenerating the note, then edit it'
      : 'Generate a note before editing it';

  // Compact pipeline chips from data actually present in this bundle.
  const pipelineChips = useMemo<ToolChipItem[]>(() => {
    const items: ToolChipItem[] = [];
    if (bundle.transcript.length > 0) {
      items.push({
        id: 'transcript',
        label: `Transcript · ${bundle.transcript.length} lines`,
        icon: <Waveform size={12} weight="duotone" />,
      });
    }
    if (bundle.chunkCount > 0) {
      items.push({
        id: 'moments',
        label: `Moments · ${bundle.keptCount} kept`,
        icon: <Funnel size={12} weight="duotone" />,
      });
    }
    if (bundle.slides.length > 0) {
      items.push({
        id: 'frames',
        label: `Frames · ${bundle.slides.length} read`,
        icon: <Eye size={12} weight="duotone" />,
      });
    }
    const providerLabel = note?.provider || bundle.savedNote?.provider || 'Local draft';
    items.push({
      id: 'draft',
      label: providerLabel,
      icon: <NotePencil size={12} weight="duotone" />,
      state: 'active',
    });
    if (bundle.quiz.length > 0) {
      items.push({
        id: 'quiz',
        label: `Quiz · ${bundle.quiz.length} cards`,
        icon: <Cards size={12} weight="duotone" />,
      });
    }
    return items;
  }, [
    bundle.chunkCount,
    bundle.keptCount,
    bundle.quiz.length,
    bundle.savedNote?.provider,
    bundle.slides.length,
    bundle.transcript.length,
    note?.provider,
  ]);

  const regenTasks = useMemo(
    () =>
      REGEN_STEPS.map((label, index) => ({
        id: `regen-${index}`,
        label,
        done: index < regenStep,
      })),
    [regenStep],
  );

  return (
    <div className="relative flex flex-col gap-[18px]">
      <Field className="gap-2" aria-label="Your notes">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <FieldLabel
            htmlFor={`${baseId}-personal`}
            className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase"
          >
            Your notes
          </FieldLabel>
          <div className="ml-auto inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span
              className={`inline-flex items-center gap-1 text-[12px] whitespace-nowrap ${
                saveError ? 'text-[var(--danger)]' : 'text-[var(--text-tertiary)]'
              }`}
              role="status"
              aria-live="polite"
            >
              <ActionSwapBlurIcon
                value={saveError ? 'error' : 'saved'}
                className="size-3 text-[var(--success)]"
              >
                {saveError ? (
                  <WarningCircle size={13} weight="fill" className="size-3 text-[var(--danger)]" aria-hidden="true" />
                ) : (
                  <Check size={13} weight="bold" className="size-3 text-[var(--success)]" aria-hidden="true" />
                )}
              </ActionSwapBlurIcon>
              <ActionSwapBlurText value={saveError ? 'error' : 'saved'}>
                {saveError ? "Couldn't save locally" : 'Saved locally'}
              </ActionSwapBlurText>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void handleCopy()}
              disabled={!hasNoteContent || !displayMarkdown}
              className="h-7 rounded-full px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              title={
                hasNoteContent && displayMarkdown
                  ? showingOlder
                    ? `Copy v${displayedVersion} markdown to your clipboard`
                    : 'Copy the generated note markdown to your clipboard'
                  : 'No generated note to copy yet'
              }
            >
              <ActionSwapBlurIcon value={copied ? 'copied' : 'copy'} className="size-3.5">
                {copied ? (
                  <Check size={14} weight="bold" className="size-3.5" aria-hidden="true" />
                ) : (
                  <Copy size={14} className="size-3.5" aria-hidden="true" />
                )}
              </ActionSwapBlurIcon>
              <ActionSwapBlurText value={copied ? 'copied' : 'copy'}>
                {copied ? 'Copied' : 'Copy generated notes'}
              </ActionSwapBlurText>
            </Button>
          </div>
        </div>
        <Textarea
          id={`${baseId}-personal`}
          ref={textareaRef}
          className="min-h-[132px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 py-3 text-[14px] leading-[1.65] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
          value={text}
          onChange={handleChange}
          placeholder="Capture your own takeaways, questions or reminders…"
          spellCheck
          rows={5}
          aria-invalid={saveError ? true : undefined}
        />
        {saveError ? (
          <FieldError className="text-[12px]">
            Couldn&apos;t save locally — storage may be full or unavailable.
          </FieldError>
        ) : null}
      </Field>

      <Separator className="bg-[var(--border-subtle)]" />

      <section className="flex min-w-0 flex-col gap-2.5" aria-label="Generated note">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[14px] leading-snug font-semibold text-[var(--text-primary)]">
              Generated note
            </h3>
            <Badge variant={noteChip.variant} className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-semibold">
              <ActionSwapBlurText value={noteChip.label}>{noteChip.label}</ActionSwapBlurText>
            </Badge>
            {isEdited ? (
              <Badge
                variant="warning"
                className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-semibold"
                title="This version has a user-edited markdown override"
              >
                Edited
              </Badge>
            ) : null}
            {showingOlder && newestVersion != null ? (
              <Badge
                variant="outline"
                className="h-auto min-h-[22px] border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)]"
                title={`Browsing v${selectedRecord.version}; the latest saved version is v${newestVersion}`}
              >
                Viewing v{selectedRecord.version}
              </Badge>
            ) : null}
          </div>
          <NoteAudioControls
            title={bundle.session.title || 'Lecture'}
            markdown={displayMarkdown}
            languageCode={noteLanguage}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Note options">
          <Select value={noteLanguage} onValueChange={setNoteLanguage}>
            <SelectTrigger
              aria-label="Note language"
              title={`Note language: ${languageLabel(noteLanguage)} — used for regenerated notes`}
              className="h-8 min-w-[132px] gap-1.5 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-[12px] font-medium text-[var(--text-primary)] shadow-none hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
            >
              <Translate
                size={14}
                className="size-3.5 text-[var(--text-secondary)]"
                aria-hidden="true"
              />
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start" className="session-menu max-h-72">
              <SelectGroup>
                {LANGUAGE_OPTIONS.map((option) => (
                  <SelectItem key={option.code} value={option.code} className="text-[13px]">
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleRegenerate()}
            disabled={regenerating || !canRegenerate}
            className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
            title={
              canRegenerate
                ? 'Draft a new note version in the selected language'
                : 'Buffer some audio before regenerating the note'
            }
          >
            <ArrowsClockwise
              size={14}
              className={`size-3.5 ${regenerating ? 'session-spin' : ''}`}
              aria-hidden="true"
            />
            {regenerating ? (
              <TextShimmer
                as="span"
                duration={1.6}
                className="text-[12px] font-medium text-[var(--text-secondary)]"
              >
                Regenerating…
              </TextShimmer>
            ) : (
              <span>Regenerate</span>
            )}
          </Button>

          {isTranslated ? (
            <Badge
              variant="soft"
              className="h-auto min-h-6 gap-1 border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] leading-none font-normal text-[var(--text-secondary)]"
              title={`Translated from the source transcript${
                translatedIntoTarget ? ` into ${translatedIntoTarget}` : ''
              } via ${translationSource}`}
            >
              <Translate size={12} className="size-3" aria-hidden="true" />
              <span>Translated from source</span>
            </Badge>
          ) : null}
        </div>

        {!bundle.isPreviewNote || showingOlder ? (
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Note version and editing"
          >
            {notes.length > 0 && latestRecordId ? (
              <Select value={versionSelectValue} onValueChange={handleVersionChange}>
                <SelectTrigger
                  aria-label="Note version"
                  title="Browse saved note versions"
                  className="h-8 min-w-[150px] gap-1.5 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] px-3 text-[12px] font-medium text-[var(--text-primary)] shadow-none hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
                >
                  <SelectValue placeholder="Latest version" />
                </SelectTrigger>
                <SelectContent position="popper" align="start" className="session-menu max-h-72">
                  <SelectGroup>
                    {notes.map((record, index) => (
                      <SelectItem
                        key={record.id}
                        value={record.id}
                        className="text-[13px]"
                      >
                        {versionOptionLabel(record, index === 0)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            ) : null}

            {editing ? null : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleStartEdit}
                disabled={!editableRecord}
                title={editableRecord ? `Edit v${editableRecord.version} markdown` : editDisabledReason}
                className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
              >
                <PencilSimple size={14} className="size-3.5" aria-hidden="true" />
                <span>Edit note</span>
              </Button>
            )}

            {isEdited && editableRecord && !editing ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleResetEdit()}
                disabled={resettingEdit}
                title="Drop your edits and restore the generated markdown for this version"
                className="h-8 gap-1.5 rounded-full px-3.5 text-[12px]"
              >
                {resettingEdit ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <ArrowCounterClockwise size={14} className="size-3.5" aria-hidden="true" />
                )}
                <span>Reset to generated</span>
              </Button>
            ) : null}

            {editableRecord ? (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={deletingNote}
                    aria-label={`Delete version v${editableRecord.version}`}
                    className="rounded-full text-[var(--text-tertiary)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                  >
                    {deletingNote ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Trash size={14} className="size-3.5" aria-hidden="true" />
                    )}
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="session-dialog">
                  <AlertDialogHeader>
                    <AlertDialogTitle className="font-serif text-[19px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                      Delete version v{editableRecord.version}?
                    </AlertDialogTitle>
                    <AlertDialogDescription className="text-[13px] leading-[1.55] text-[var(--text-secondary)]">
                      This removes the saved note version
                      {isEdited ? ' and its edits' : ''} from your library. Your personal notes
                      and other versions are kept.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="rounded-full">Keep it</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={() => void handleDeleteVersion()}
                      className="rounded-full"
                    >
                      Delete version
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </div>
        ) : null}

        {hasNoteContent ? (
          <ToolChips summary="Pipeline" items={pipelineChips} className="pt-0.5" />
        ) : null}

        {regenerating ? (
          <div
            className="session-reveal flex items-start gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 py-3"
            role="status"
            aria-live="polite"
          >
            <span className="session-thinking-orb inline-flex" aria-hidden="true">
              <GlowOrb size={44} state="thinking" colors={ORB_COLORS} rim="#d95f33" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <TextShimmer
                as="span"
                className="text-[12.5px] font-semibold text-[var(--text-secondary)]"
              >
                Regenerating note in {languageLabel(noteLanguage)}…
              </TextShimmer>
              <TaskList
                className="note-pipeline mt-2 gap-1"
                size="sm"
                accent="var(--accent)"
                tasks={regenTasks}
              />
            </div>
          </div>
        ) : null}

        {bundle.isPreviewNote && !showingOlder ? (
          <Alert
            role="note"
            className="flex items-start gap-2 rounded-xl border-[var(--border-subtle)] bg-[var(--tile-butter)] px-3.5 py-3 text-[12px] leading-normal text-[var(--text-primary)] [&>svg]:size-4 [&>svg]:text-[var(--tile-icon)]"
          >
            <Sparkle size={16} weight="duotone" className="size-4" aria-hidden="true" />
            <AlertTitle className="text-[12px] font-semibold text-[var(--text-primary)]">
              Preview
            </AlertTitle>
            <AlertDescription className="text-[12px] leading-[1.5] text-[var(--text-primary)]">
              Preview generated from buffered audio with local mock adapters — not saved to the
              library yet. Regenerate to save a version you can edit.
            </AlertDescription>
          </Alert>
        ) : null}

        {editing && editableRecord ? (
          <Card className="session-reveal gap-0 rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none">
            <CardContent className="flex flex-col gap-2.5 px-3.5 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <FieldLabel
                  htmlFor={`${baseId}-edit`}
                  className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase"
                >
                  Edit v{editableRecord.version} markdown
                </FieldLabel>
                <span className="text-[11.5px] text-[var(--text-tertiary)]">
                  Saved over the generated note · personal notes stay separate
                </span>
              </div>
              <Textarea
                id={`${baseId}-edit`}
                value={editDraft}
                onChange={(event) => setEditDraft(event.target.value)}
                placeholder="Note markdown…"
                spellCheck
                rows={12}
                disabled={savingEdit}
                className="min-h-[260px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-3 font-mono text-[12.5px] leading-[1.65] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleSaveEdit()}
                  disabled={savingEdit || editDraft.trim().length === 0}
                  className="h-8 gap-1.5 rounded-full px-4 text-[12px]"
                >
                  {savingEdit ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Check size={14} weight="bold" className="size-3.5" aria-hidden="true" />
                  )}
                  <span>Save changes</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCancelEdit}
                  disabled={savingEdit}
                  className="h-8 rounded-full px-3.5 text-[12px]"
                >
                  Cancel
                </Button>
                <span className="text-[11.5px] text-[var(--text-tertiary)]">
                  The generated version is kept — you can reset anytime.
                </span>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div
            ref={previewRef}
            className="flex flex-col gap-2.5"
            onMouseUp={handleSelectionCheck}
            onKeyUp={handleSelectionCheck}
          >
            {hasSections ? (
              <Accordion
                type="multiple"
                value={[...openSections]}
                onValueChange={handleOpenSectionsChange}
                className="flex flex-col gap-2.5"
              >
                {displaySections.map((section) => {
                  const open = openSections.has(section.id);
                  return (
                    <AccordionItem
                      key={section.id}
                      value={section.id}
                      data-open={open ? 'true' : 'false'}
                      className="t-acc note-acc rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 transition-colors not-last:border-b-0 hover:border-[var(--border-default)] data-[state=open]:border-[var(--border-default)]"
                    >
                      <AccordionTrigger className="items-center py-3 text-left text-[13.5px] font-semibold text-[var(--text-primary)] hover:no-underline [&>[data-slot=accordion-trigger-icon]]:hidden">
                        <span className="min-w-0 flex-1 break-words">{section.title}</span>
                        <span
                          className="t-acc-chevron ml-2 shrink-0 text-[var(--text-tertiary)]"
                          aria-hidden="true"
                        >
                          <CaretDown size={14} weight="bold" />
                        </span>
                      </AccordionTrigger>
                      <div
                        className="t-acc-panel"
                        role="region"
                        aria-label={section.title}
                        aria-hidden={!open}
                        inert={!open}
                      >
                        <div className="t-acc-panel-inner">
                          <div className="pb-3.5">
                            <RenderedMarkdown markdown={section.markdown} className="note-markdown" />
                          </div>
                        </div>
                      </div>
                    </AccordionItem>
                  );
                })}
              </Accordion>
            ) : hasNoteContent && displayMarkdown ? (
              <Card className="gap-0 rounded-xl border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none">
                <CardContent className="px-4 py-4">
                  <RenderedMarkdown markdown={displayMarkdown} className="note-markdown" />
                </CardContent>
              </Card>
            ) : hasNoteContent ? (
              <Card className="gap-0 rounded-xl border-[var(--border-subtle)] bg-[var(--surface-card)] py-0 shadow-none">
                <CardContent className="px-4 py-4 text-[13px] text-[var(--text-secondary)]">
                  This version has no content.
                </CardContent>
              </Card>
            ) : (
              <Empty className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-[22px] py-8">
                <EmptyHeader className="gap-1.5">
                  <EmptyMedia
                    variant="icon"
                    className="mb-1 size-11 rounded-[12px] bg-[var(--tile-butter)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
                  >
                    <Sparkle weight="duotone" />
                  </EmptyMedia>
                  <EmptyTitle className="font-serif text-[19px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                    No generated note yet
                  </EmptyTitle>
                  <EmptyDescription className="max-w-[42ch] text-[13px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
                    Play a little audio, then pause for 2.5 seconds or press{' '}
                    <strong>Generate Note Now</strong> from the side panel.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        )}
      </section>

      {selectionText && !editing ? (
        <div className="pointer-events-none sticky bottom-0 z-20 -mt-3 flex justify-center pb-1">
          <div className="pointer-events-auto max-w-full overflow-x-auto rounded-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <SelectionActions
              selectedText={selectionText}
              actions={selectionActions}
              onDismiss={dismissSelection}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
