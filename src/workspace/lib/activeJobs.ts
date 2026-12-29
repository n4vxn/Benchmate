import { useSyncExternalStore } from 'react';
import type { PodcastTurn } from '../../adapters/sarvam';

export interface NoteRegenJob {
  sessionId: string;
  startedAt: number;
  noteLanguage: string;
  prevNoteCount: number;
  prevNoteKey: string;
  prevError: string;
  requesting: boolean;
}

export interface AudioTrackItem {
  id: string;
  version: number;
  lang: string;
  url: string;
  dispose: () => void;
  title?: string;
  script?: PodcastTurn[];
}

export interface AudioSessionState {
  loading: 'note' | 'podcast' | null;
  loadingLang: string | null;
  startedAt: number | null;
  noteTracks: AudioTrackItem[];
  podcastTracks: AudioTrackItem[];
  showScriptId: string | null;
}

export interface SimpleJobState {
  startedAt: number;
}

const EMPTY_AUDIO_STATE: AudioSessionState = {
  loading: null,
  loadingLang: null,
  startedAt: null,
  noteTracks: [],
  podcastTracks: [],
  showScriptId: null,
};

const noteRegenJobs = new Map<string, NoteRegenJob>();
const noteLanguageSelections = new Map<string, string>();
const voiceLanguageSelections = new Map<string, string>();
const audioStates = new Map<string, AudioSessionState>();
const quizJobs = new Map<string, SimpleJobState>();
const chatJobs = new Map<string, SimpleJobState>();

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// --- Note regeneration ---

export function startNoteRegenJob(job: NoteRegenJob): void {
  noteRegenJobs.set(job.sessionId, job);
  emit();
}

export function markNoteRegenAwaiting(sessionId: string): void {
  const current = noteRegenJobs.get(sessionId);
  if (!current || !current.requesting) return;
  noteRegenJobs.set(sessionId, { ...current, requesting: false });
  emit();
}

export function clearNoteRegenJob(sessionId: string): void {
  if (!noteRegenJobs.delete(sessionId)) return;
  emit();
}

export function getNoteRegenJob(sessionId: string): NoteRegenJob | null {
  return noteRegenJobs.get(sessionId) ?? null;
}

export function useNoteRegenJob(sessionId: string): NoteRegenJob | null {
  return useSyncExternalStore(
    subscribe,
    () => noteRegenJobs.get(sessionId) ?? null,
    () => null,
  );
}

// --- Persisted language selections ---

export function setSelectedNoteLanguage(sessionId: string, language: string | null): void {
  if (language) {
    noteLanguageSelections.set(sessionId, language);
  } else {
    noteLanguageSelections.delete(sessionId);
  }
}

export function getSelectedNoteLanguage(sessionId: string): string | null {
  return noteLanguageSelections.get(sessionId) ?? null;
}

export function setSelectedVoiceLanguage(sessionId: string, language: string | null): void {
  if (language) {
    voiceLanguageSelections.set(sessionId, language);
  } else {
    voiceLanguageSelections.delete(sessionId);
  }
}

export function getSelectedVoiceLanguage(sessionId: string): string | null {
  return voiceLanguageSelections.get(sessionId) ?? null;
}

// --- Audio & podcast generation + cached tracks ---

function ensureAudioState(sessionId: string): AudioSessionState {
  return audioStates.get(sessionId) ?? EMPTY_AUDIO_STATE;
}

export function setAudioLoading(
  sessionId: string,
  mode: 'note' | 'podcast' | null,
  loadingLang?: string | null,
): void {
  const current = ensureAudioState(sessionId);
  audioStates.set(sessionId, {
    ...current,
    loading: mode,
    loadingLang: mode ? (loadingLang ?? current.loadingLang ?? null) : null,
    startedAt: mode ? Date.now() : null,
  });
  emit();
}

export function addAudioTrack(
  sessionId: string,
  kind: 'note' | 'podcast',
  track: Omit<AudioTrackItem, 'version'>,
): void {
  const current = ensureAudioState(sessionId);
  if (kind === 'note') {
    const nextTrack: AudioTrackItem = { ...track, version: current.noteTracks.length + 1 };
    audioStates.set(sessionId, {
      ...current,
      noteTracks: [nextTrack, ...current.noteTracks],
    });
  } else {
    const nextTrack: AudioTrackItem = { ...track, version: current.podcastTracks.length + 1 };
    audioStates.set(sessionId, {
      ...current,
      podcastTracks: [nextTrack, ...current.podcastTracks],
      showScriptId: nextTrack.id,
    });
  }
  emit();
}

export function removeAudioTrack(
  sessionId: string,
  kind: 'note' | 'podcast',
  id: string,
): void {
  const current = ensureAudioState(sessionId);
  if (kind === 'note') {
    const target = current.noteTracks.find((t) => t.id === id);
    target?.dispose();
    audioStates.set(sessionId, {
      ...current,
      noteTracks: current.noteTracks.filter((t) => t.id !== id),
    });
  } else {
    const target = current.podcastTracks.find((t) => t.id === id);
    target?.dispose();
    audioStates.set(sessionId, {
      ...current,
      podcastTracks: current.podcastTracks.filter((t) => t.id !== id),
      showScriptId: current.showScriptId === id ? null : current.showScriptId,
    });
  }
  emit();
}

export function setAudioShowScriptId(sessionId: string, id: string | null): void {
  const current = ensureAudioState(sessionId);
  if (current.showScriptId === id) return;
  audioStates.set(sessionId, {
    ...current,
    showScriptId: id,
  });
  emit();
}

export function useAudioSessionState(sessionId: string): AudioSessionState {
  return useSyncExternalStore(
    subscribe,
    () => audioStates.get(sessionId) ?? EMPTY_AUDIO_STATE,
    () => EMPTY_AUDIO_STATE,
  );
}

// --- Quiz generation ---

export function setQuizGenerating(sessionId: string, active: boolean): void {
  if (active) {
    quizJobs.set(sessionId, { startedAt: Date.now() });
  } else if (!quizJobs.delete(sessionId)) {
    return;
  }
  emit();
}

export function useQuizGenerating(sessionId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => quizJobs.has(sessionId),
    () => false,
  );
}

// --- Chat pending ---

export function setChatPendingJob(scopeKey: string, active: boolean): void {
  if (active) {
    chatJobs.set(scopeKey, { startedAt: Date.now() });
  } else if (!chatJobs.delete(scopeKey)) {
    return;
  }
  emit();
}

export function useChatPendingJob(scopeKey: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => chatJobs.has(scopeKey),
    () => false,
  );
}

// --- Combined tab indicator hook ---

export function useActiveSessionJobFlags(sessionId: string): {
  notes: boolean;
  quiz: boolean;
  audio: boolean;
  chat: boolean;
} {
  const notes = useSyncExternalStore(
    subscribe,
    () => noteRegenJobs.has(sessionId),
    () => false,
  );
  const quiz = useSyncExternalStore(
    subscribe,
    () => quizJobs.has(sessionId),
    () => false,
  );
  const audio = useSyncExternalStore(
    subscribe,
    () => audioStates.get(sessionId)?.loading != null,
    () => false,
  );
  const chat = useSyncExternalStore(
    subscribe,
    () => chatJobs.has(sessionId),
    () => false,
  );
  return { notes, quiz, audio, chat };
}
