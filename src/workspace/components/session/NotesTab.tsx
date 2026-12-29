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
  Check,
  ChatCircleDots,
  Copy,
  Eye,
  PencilSimple,
  Translate,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import type { SessionBundle } from '../../data/types';
import { parseNoteSections } from '../../data';
import type { NoteRecord } from '../../../shared/types';
import { sendBackgroundCommand } from '../../../shared/messaging';
import { LANGUAGE_OPTIONS, languageLabel } from '../../../shared/settings';
import type { EngineSnapshot } from '../../../shared/types';
import { unwrapRawNoteJson } from '../../../adapters/sarvam/sarvam-note-synthesizer';
import { deleteNoteVersion, updateNoteContent } from '../../../storage/repository';
import {
  clearNoteRegenJob,
  getSelectedNoteLanguage,
  markNoteRegenAwaiting,
  setSelectedNoteLanguage,
  startNoteRegenJob,
  useNoteRegenJob,
} from '../../lib/activeJobs';
import { RenderedMarkdown } from '../shared/RenderedMarkdown';
import {
  SelectionActions,
  type SelectionActionItem,
} from '@/components/beautiful';
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { Loader } from '@/components/beui/loader';
import { TextShimmer } from '@/components/beui/text-shimmer';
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
import { Spinner } from '@/components/ui/spinner';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface NotesTabProps {
  bundle: SessionBundle;
  /** Incremented by "Edit in notes" in the source pane; focuses the personal notes box. */
  focusNotesSignal: number;
  /** Live engine snapshot so side-panel generation & workspace regeneration stay synced. */
  engineSnapshot?: EngineSnapshot | null;
  /** Re-reads the active session bundle after the note is regenerated or its language changes. */
  onReloadBundle?: () => void;
  /** Selection action: send a quoted passage to the session chat and switch tabs. */
  onAskInChat?: (selectedText: string) => void;
}

const DEFAULT_NOTE_LANGUAGE = 'en-IN';

const LANGUAGE_CODES: ReadonlySet<string> = new Set(LANGUAGE_OPTIONS.map((option) => option.code));

const REGEN_STEPS = [
  'Reading saved transcript',
  'Picking the best layout',
  'Writing notes',
  'Saving note version',
] as const;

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

interface PersonalNoteEntry {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
}

function personalNotesListKey(sessionId: string): string {
  return `ambient-notes.workspace.personalNotesList.${sessionId}`;
}

function readPersonalNotesList(sessionId: string): PersonalNoteEntry[] {
  try {
    const raw = window.localStorage.getItem(personalNotesListKey(sessionId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter(
          (item): item is PersonalNoteEntry =>
            item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.body === 'string',
        );
      }
    }
  } catch {
    // ignore corrupted storage
  }
  const legacy = readPersonalNotes(sessionId);
  return [{ id: 'default', title: 'Note 1', body: legacy, updatedAt: Date.now() }];
}

function writePersonalNotesList(sessionId: string, entries: PersonalNoteEntry[]): boolean {
  try {
    window.localStorage.setItem(personalNotesListKey(sessionId), JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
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
export function NotesTab({
  bundle,
  focusNotesSignal,
  engineSnapshot = null,
  onReloadBundle,
  onAskInChat,
}: NotesTabProps) {
  const sessionId = bundle.session.id;
  const baseId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<number | null>(null);
  const reloadTimer = useRef<number | null>(null);

  const [notesView, setNotesView] = useState<'generated' | 'personal'>('generated');
  const [text, setText] = useState<string>(() => readPersonalNotes(sessionId));
  const [saveError, setSaveError] = useState(false);
  const [copied, setCopied] = useState(false);
  const activeRegenJob = useNoteRegenJob(sessionId);
  const [regenStep, setRegenStep] = useState(0);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [resettingEdit, setResettingEdit] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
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
  // Unwrap any previously saved raw-JSON note so it always renders cleanly.
  const showingOlder = selectedRecord != null;
  const rawDisplayMarkdown = showingOlder
    ? effectiveRecordMarkdown(selectedRecord)
    : (bundle.note?.markdown ?? '');
  const displayMarkdown = useMemo(() => unwrapRawNoteJson(rawDisplayMarkdown), [rawDisplayMarkdown]);
  const wasUnwrapped = displayMarkdown !== rawDisplayMarkdown;
  const displaySections = useMemo(
    () => (showingOlder || wasUnwrapped ? parseNoteSections(displayMarkdown) : bundle.sections),
    [bundle.sections, displayMarkdown, showingOlder, wasUnwrapped],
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

  // Language picker seed: an active regeneration's language wins first, then
  // any user-selected language draft for this session, then the saved note's
  // language, else the session's note language, else English.
  const noteLanguageTarget = normalizeNoteLanguage(
    bundle.isPreviewNote
      ? bundle.session.noteLanguage
      : (bundle.savedNote?.language ?? bundle.session.noteLanguage),
  );
  const [noteLanguage, setNoteLanguage] = useState<string>(
    () => activeRegenJob?.noteLanguage ?? getSelectedNoteLanguage(sessionId) ?? noteLanguageTarget,
  );

  // Sync the picker when the session or the latest saved note changes, without
  // clobbering an in-flight regeneration language or an unsaved dropdown choice.
  useEffect(() => {
    if (activeRegenJob?.noteLanguage) {
      setNoteLanguage(activeRegenJob.noteLanguage);
      return;
    }
    const drafted = getSelectedNoteLanguage(sessionId);
    setNoteLanguage(drafted ?? noteLanguageTarget);
  }, [activeRegenJob?.noteLanguage, sessionId, noteKey, noteLanguageTarget]);

  const handleNoteLanguageChange = useCallback(
    (value: string) => {
      setNoteLanguage(value);
      setSelectedNoteLanguage(sessionId, value);
    },
    [sessionId],
  );

  // Derived live regeneration state: persists in activeJobs across tab/session
  // switches and also reflects notes started from the extension side panel.
  const runtime = engineSnapshot?.runtime ?? null;
  const runtimeForSession = runtime !== null && runtime.sessionId === sessionId;
  const runtimeGenerating = runtimeForSession && runtime.state === 'GENERATING';
  const runtimeError = runtimeForSession && typeof runtime.lastError === 'string' ? runtime.lastError.trim() : '';
  const requestingRegen = Boolean(activeRegenJob?.requesting);
  const awaitingRegen = activeRegenJob && !activeRegenJob.requesting ? activeRegenJob : null;
  const waitingForThisSession = awaitingRegen !== null;
  const regenerating = requestingRegen || waitingForThisSession || runtimeGenerating;

  // Clear activeRegenJob once a fresh note arrives, a real error surfaces, or 60s elapses.
  useEffect(() => {
    if (!awaitingRegen || awaitingRegen.sessionId !== sessionId) return undefined;
    const noteArrived =
      notes.length > awaitingRegen.prevNoteCount ||
      (noteKey !== awaitingRegen.prevNoteKey && Boolean(bundle.note));
    if (noteArrived) {
      clearNoteRegenJob(sessionId);
      setSelectedNoteLanguage(sessionId, null);
      setSelectedNoteId(null);
      const latestVer = notes[0]?.version ?? bundle.note?.version;
      toast.success(
        latestVer != null ? `Note updated (v${latestVer}).` : 'Note updated.',
      );
      return undefined;
    }
    if (
      runtimeForSession &&
      runtime.state !== 'GENERATING' &&
      runtimeError &&
      runtimeError !== awaitingRegen.prevError
    ) {
      clearNoteRegenJob(sessionId);
      toast.error(runtimeError);
      return undefined;
    }
    const elapsed = Date.now() - awaitingRegen.startedAt;
    if (elapsed >= 60_000) {
      clearNoteRegenJob(sessionId);
      toast.error('Note generation is taking longer than expected. Check the transcript and try again.');
      return undefined;
    }
    const timeoutId = window.setTimeout(() => {
      clearNoteRegenJob(sessionId);
    }, 60_000 - elapsed);
    return () => window.clearTimeout(timeoutId);
  }, [awaitingRegen, bundle.note, noteKey, notes, runtime, runtimeError, runtimeForSession, sessionId]);

  // Poll gently while generating so notes sync reliably even if a broadcast message is missed.
  useEffect(() => {
    if (!regenerating || !onReloadBundle) return undefined;
    const id = window.setInterval(() => {
      onReloadBundle();
    }, 1200);
    return () => window.clearInterval(id);
  }, [onReloadBundle, regenerating]);

  const [personalNotesList, setPersonalNotesList] = useState<PersonalNoteEntry[]>(() =>
    readPersonalNotesList(sessionId),
  );
  const [activePersonalId, setActivePersonalId] = useState<string>(
    () => readPersonalNotesList(sessionId)[0]?.id ?? 'default',
  );
  const [renamingPersonalId, setRenamingPersonalId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Load the right personal notes when the session changes; reset version/edit state.
  useEffect(() => {
    const loaded = readPersonalNotesList(sessionId);
    setNotesView('generated');
    setPersonalNotesList(loaded);
    setActivePersonalId(loaded[0]?.id ?? 'default');
    setText(loaded[0]?.body ?? readPersonalNotes(sessionId));
    setRenamingPersonalId(null);
    setRenameDraft('');
    setSaveError(false);
    setSelectedNoteId(null);
    setEditing(false);
    setEditDraft('');
    setSelectionText('');
  }, [sessionId]);

  const handleSelectPersonalNote = useCallback(
    (entry: PersonalNoteEntry) => {
      setActivePersonalId(entry.id);
      setText(entry.body);
      setRenamingPersonalId(null);
    },
    [],
  );

  const handleAddPersonalNote = useCallback(() => {
    const nextNum = personalNotesList.length + 1;
    const entry: PersonalNoteEntry = {
      id: `note-${Date.now()}`,
      title: `Note ${nextNum}`,
      body: '',
      updatedAt: Date.now(),
    };
    const nextList = [...personalNotesList, entry];
    setPersonalNotesList(nextList);
    setActivePersonalId(entry.id);
    setText('');
    setSaveError(!writePersonalNotesList(sessionId, nextList));
    textareaRef.current?.focus();
  }, [personalNotesList, sessionId]);

  const handleDeletePersonalNote = useCallback(
    (id: string) => {
      const remaining = personalNotesList.filter((n) => n.id !== id);
      const nextList =
        remaining.length > 0
          ? remaining
          : [{ id: `note-${Date.now()}`, title: 'Note 1', body: '', updatedAt: Date.now() }];
      setPersonalNotesList(nextList);
      const nextActive = nextList[0];
      setActivePersonalId(nextActive.id);
      setText(nextActive.body);
      writePersonalNotes(sessionId, nextActive.body);
      setSaveError(!writePersonalNotesList(sessionId, nextList));
    },
    [personalNotesList, sessionId],
  );

  const handleCommitRename = useCallback(
    (id: string) => {
      const cleaned = renameDraft.trim();
      setRenamingPersonalId(null);
      if (!cleaned) return;
      const nextList = personalNotesList.map((n) =>
        n.id === id ? { ...n, title: cleaned, updatedAt: Date.now() } : n,
      );
      setPersonalNotesList(nextList);
      setSaveError(!writePersonalNotesList(sessionId, nextList));
    },
    [personalNotesList, renameDraft, sessionId],
  );

  // Leaving edit mode whenever the targeted version or its override changes.
  useEffect(() => {
    setEditing(false);
    setEditDraft('');
  }, [editKey]);

  // Reset selection when the displayed note changes.
  useEffect(() => {
    setSelectionText('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on stable identity strings
  }, [sessionId, noteKey, sectionsKey, showingOlder, selectedNoteId]);

  // While a regeneration request is in flight, step through the pipeline based
  // on elapsed time so switching tabs and returning keeps the right progress step.
  useEffect(() => {
    if (!regenerating) {
      setRegenStep(0);
      return undefined;
    }
    const computeStep = () => {
      if (!activeRegenJob) return null;
      const elapsed = Math.max(0, Date.now() - activeRegenJob.startedAt);
      return Math.min(Math.floor(elapsed / 720), REGEN_STEPS.length);
    };
    const initial = computeStep();
    setRegenStep(initial ?? 0);
    const id = window.setInterval(() => {
      const fromJob = computeStep();
      if (fromJob !== null) {
        setRegenStep(fromJob);
      } else {
        setRegenStep((step) => Math.min(step + 1, REGEN_STEPS.length));
      }
    }, 720);
    return () => window.clearInterval(id);
  }, [activeRegenJob, regenerating]);

  // "Edit in notes" from the source pane: switch to Your notes and focus the textarea.
  useEffect(() => {
    if (focusNotesSignal <= 0) return;
    setNotesView('personal');
    const id = window.setTimeout(() => {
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
    }, 40);
    return () => window.clearTimeout(id);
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
      toast.error('Connect the extension background to regenerate notes.');
      return;
    }
    const targetSessionId = bundle.session.id;
    setNotesView('generated');
    startNoteRegenJob({
      sessionId: targetSessionId,
      startedAt: Date.now(),
      noteLanguage,
      prevNoteCount: notes.length,
      prevNoteKey: noteKey,
      prevError: runtimeError,
      requesting: true,
    });
    try {
      const result = await sendBackgroundCommand<EngineSnapshot>({
        target: 'background',
        type: 'REGENERATE_NOTE',
        sessionId: targetSessionId,
        noteLanguage,
      });
      if (!result.ok) {
        clearNoteRegenJob(targetSessionId);
        toast.error(result.message || 'Could not regenerate the note.');
        return;
      }
      // Keep loading card & spinner visible until the saved note actually lands.
      markNoteRegenAwaiting(targetSessionId);
      setSelectedNoteId(null);
      setEditing(false);
      onReloadBundle?.();
    } catch (error) {
      clearNoteRegenJob(targetSessionId);
      toast.error(error instanceof Error ? error.message : 'Could not regenerate the note.');
    }
  }, [bundle.session.id, noteKey, noteLanguage, notes.length, onReloadBundle, regenerating, runtimeError]);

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
      const nextList = personalNotesList.map((n) =>
        n.id === activePersonalId ? { ...n, body: value, updatedAt: Date.now() } : n,
      );
      setPersonalNotesList(nextList);
      const ok1 = writePersonalNotesList(sessionId, nextList);
      const ok2 = activePersonalId === nextList[0]?.id ? writePersonalNotes(sessionId, value) : true;
      setSaveError(!(ok1 && ok2));
    },
    [activePersonalId, personalNotesList, sessionId],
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
      toast.error("Couldn't copy the generated note. Clipboard access is unavailable here.");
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
      toast.error('The note cannot be empty. Add some markdown or cancel.');
      return;
    }
    setSavingEdit(true);
    try {
      const updated = await updateNoteContent(editableRecord.id, { userEditedMarkdown: editDraft });
      if (!updated) {
        toast.error('Could not save your edits. This version may have been deleted.');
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
        toast.error('Could not reset this version. It may have been deleted.');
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
        toast.error('Could not delete this version. It may already be gone.');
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
            toast.error("Couldn't copy the selection. Clipboard access is unavailable here.");
          }
        })();
      },
    });
    return actions;
  }, [dismissSelection, onAskInChat]);

  const note = bundle.note;
  const hasSections = displaySections.length > 0;
  const canRegenerate = bundle.chunkCount > 0 || bundle.transcript.length > 0;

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

  const versionSelectValue = showingOlder ? selectedRecord.id : (latestRecordId ?? '');
  const newestVersion = latestRecord?.version ?? null;
  const editDisabledReason =
    bundle.isPreviewNote && !showingOlder
      ? 'Save this preview first by regenerating the note, then edit it'
      : 'Generate a note before editing it';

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
    <div className="relative flex flex-col gap-4">
      {/* Clean sub-section switcher: Generated notes | Your notes */}
      <div
        className="inline-flex w-fit items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-1"
        role="tablist"
        aria-label="Notes view"
      >
        <button
          type="button"
          role="tab"
          aria-selected={notesView === 'generated'}
          onClick={() => setNotesView('generated')}
          className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors ${
            notesView === 'generated'
              ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(28,27,24,0.08)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span>Generated notes</span>
          {notes.length > 0 ? (
            <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] leading-none font-semibold text-[var(--text-secondary)] tabular-nums">
              {notes.length}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={notesView === 'personal'}
          onClick={() => setNotesView('personal')}
          className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-colors ${
            notesView === 'personal'
              ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[0_1px_2px_rgba(28,27,24,0.08)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span>Your notes</span>
          {text.trim().length > 0 ? (
            <span className="size-1.5 rounded-full bg-[var(--success)]" aria-hidden="true" />
          ) : null}
        </button>
      </div>

      {notesView === 'personal' ? (
        <Field className="gap-2.5" aria-label="Your notes">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <FieldLabel
              htmlFor={`${baseId}-personal`}
              className="text-[11.5px] font-semibold tracking-[0.04em] text-[var(--text-secondary)] uppercase"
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
                  {saveError ? "Couldn't save" : 'Saved'}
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
                    ? 'Copy the generated note markdown to your clipboard'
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
                  {copied ? 'Copied' : 'Copy generated'}
                </ActionSwapBlurText>
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pb-1">
            {personalNotesList.map((entry) => {
              const isActive = entry.id === activePersonalId;
              return (
                <div
                  key={entry.id}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
                    isActive
                      ? 'border-[var(--border-strong)] bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-card text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  {renamingPersonalId === entry.id ? (
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => handleCommitRename(entry.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleCommitRename(entry.id);
                        if (e.key === 'Escape') setRenamingPersonalId(null);
                      }}
                      className="w-24 bg-transparent text-[12px] text-[var(--text-primary)] outline-none"
                      aria-label="Rename note"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleSelectPersonalNote(entry)}
                      onDoubleClick={() => {
                        setRenamingPersonalId(entry.id);
                        setRenameDraft(entry.title);
                      }}
                      className="max-w-[120px] truncate"
                    >
                      {entry.title}
                    </button>
                  )}
                  {isActive && renamingPersonalId !== entry.id ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingPersonalId(entry.id);
                        setRenameDraft(entry.title);
                      }}
                      aria-label={`Rename ${entry.title}`}
                      className="text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
                    >
                      <PencilSimple size={11} />
                    </button>
                  ) : null}
                  {personalNotesList.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => handleDeletePersonalNote(entry.id)}
                      aria-label={`Delete ${entry.title}`}
                      className="text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                    >
                      <Trash size={11} />
                    </button>
                  ) : null}
                </div>
              );
            })}
            <button
              type="button"
              onClick={handleAddPersonalNote}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-[var(--border-default)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <span>+ New</span>
            </button>
          </div>
          <Textarea
            id={`${baseId}-personal`}
            ref={textareaRef}
            className="min-h-[320px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 py-3 text-[14px] leading-[1.65] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
            value={text}
            onChange={handleChange}
            placeholder="Capture your own takeaways, questions or reminders…"
            spellCheck
            rows={12}
            aria-invalid={saveError ? true : undefined}
          />
          {saveError ? (
            <FieldError className="text-[12px]">
              Couldn&apos;t save. Storage may be full or unavailable.
            </FieldError>
          ) : null}
        </Field>
      ) : (
      <section className="flex min-w-0 flex-col gap-3" aria-label="Generated note">
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-[14px] leading-snug font-semibold text-[var(--text-primary)]">
              Generated note
            </h3>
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
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Note options">
          <Select value={noteLanguage} onValueChange={handleNoteLanguageChange}>
            <SelectTrigger
              aria-label="Note language"
              title={`Note language: ${languageLabel(noteLanguage)} (used for regenerated notes)`}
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

        {regenerating ? (
          <div
            className="session-reveal flex items-start gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-card)] px-4 py-3.5"
            role="status"
            aria-live="polite"
          >
            <Loader variant="dot-matrix" size={16} label="Generating note" className="mt-0.5 shrink-0 text-[var(--accent)]" />
            <div className="min-w-0 flex-1">
              <TextShimmer
                as="span"
                className="text-[13px] font-semibold text-[var(--text-primary)]"
              >
                Generating note in {languageLabel(activeRegenJob?.noteLanguage ?? noteLanguage)}…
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
            <Eye size={16} weight="duotone" className="size-4" aria-hidden="true" />
            <AlertTitle className="text-[12px] font-semibold text-[var(--text-primary)]">
              Preview
            </AlertTitle>
            <AlertDescription className="text-[12px] leading-[1.5] text-[var(--text-primary)]">
              Draft preview. Press Regenerate to save a version you can edit.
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
                className="min-h-[260px] resize-y rounded-xl border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-3 text-[12.5px] leading-[1.65] text-[var(--text-primary)] shadow-none placeholder:text-[var(--text-tertiary)] focus-visible:border-[var(--border-focus)] focus-visible:ring-[3px] focus-visible:ring-[rgb(28_27_24/0.07)]"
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
                  The generated version is kept. You can reset anytime.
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
              <article className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-6 py-6">
                {displaySections.map((section, idx) => (
                  <section
                    key={section.id}
                    aria-label={section.title}
                    className={idx > 0 ? 'mt-6 border-t border-[var(--border-subtle)] pt-6' : undefined}
                  >
                    <h4 className="mb-3 font-serif text-[18px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                      {section.title}
                    </h4>
                    <RenderedMarkdown markdown={section.markdown} className="note-markdown" />
                  </section>
                ))}
              </article>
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
                    <Copy weight="duotone" />
                  </EmptyMedia>
                  <EmptyTitle className="font-serif text-[19px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                    No generated note yet
                  </EmptyTitle>
                  <EmptyDescription className="max-w-[42ch] text-[13px] leading-[1.6] text-[var(--text-secondary)] [&_strong]:font-semibold [&_strong]:text-[var(--text-primary)]">
                    Play the lecture and pause, or press <strong>Generate Note Now</strong> from
                    the side panel.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        )}
      </section>
      )}

      {notesView === 'generated' && selectionText && !editing ? (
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
