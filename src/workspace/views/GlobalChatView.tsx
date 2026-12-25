import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatCircleDots, CircleNotch, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { PixelLoadingState } from '@/components/beautiful';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import type {
  ChatCitationRecord,
  ChatMessageRecord,
  LibraryData,
  SessionLibraryItem,
} from '../../shared/types';
import { errorMessage } from '../../shared/ui-utils';
import { answerLibraryQuestionSmart } from '../data';
import type { ChatCitation, ChatMessage } from '../data/types';
import type { SessionTab } from '../lib/router';
import { keywordFromText } from '../components/session/utils';
import {
  GlobalChatConversation,
  GlobalChatHistorySkeleton,
} from '../components/shared/GlobalChatConversation';
import {
  addChatMessage,
  clearChatMessages,
  deleteChatMessage,
  getChatMessages,
} from '../../storage/repository';
import './global-chat.css';

export interface GlobalChatViewProps {
  library: LibraryData | null;
  onOpenSession: (sessionId: string, tab?: SessionTab) => void;
}

const FALLBACK_ANSWER =
  "I couldn't find anything about that in the local transcript and notes yet. Try rephrasing the question.";

function collectSessions(library: LibraryData | null): SessionLibraryItem[] {
  if (!library) return [];
  const grouped = library.playlists.flatMap((group) => group.sessions);
  return [...grouped, ...library.standalone];
}

function buildSuggestions(library: LibraryData | null, sessions: SessionLibraryItem[]): string[] {
  if (!library || sessions.length === 0) return [];
  const suggestions = ['What are my sessions about?'];

  const firstPlaylist = library.playlists.find((group) => group.playlist.title.trim().length > 0);
  if (firstPlaylist) {
    const title = keywordFromText(firstPlaylist.playlist.title, 7, 52);
    if (title) suggestions.push(`Summarize ${title}`);
  }

  const firstSession = sessions.find((session) => session.title.trim().length > 0);
  if (firstSession) {
    const term = keywordFromText(firstSession.title, 5, 40);
    if (term) suggestions.push(`What do my notes say about ${term}?`);
  }

  return suggestions;
}

function toChatCitations(records: readonly ChatCitationRecord[] | undefined): ChatCitation[] {
  return (records ?? []).map((citation) => ({
    sessionId: citation.sessionId,
    sessionTitle: citation.sessionTitle ?? '',
    startTime:
      typeof citation.startTime === 'number' && Number.isFinite(citation.startTime)
        ? citation.startTime
        : null,
    label: citation.label ?? '',
  }));
}

function toUiMessage(record: ChatMessageRecord): ChatMessage {
  return {
    id: record.id,
    role: record.role,
    text: record.content,
    citations: toChatCitations(record.citations),
  };
}

function toCitationRecords(citations: readonly ChatCitation[] | undefined): ChatCitationRecord[] {
  return (citations ?? []).map((citation) => ({
    sessionId: citation.sessionId,
    sessionTitle: citation.sessionTitle ?? '',
    startTime:
      typeof citation.startTime === 'number' && Number.isFinite(citation.startTime)
        ? citation.startTime
        : null,
    label: citation.label ?? '',
  }));
}

const cardClass =
  'flex min-h-0 w-full max-w-[920px] flex-1 flex-col gap-0 self-center overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] py-0 shadow-none [--chat-composer-bg:var(--surface-card)]';

/**
 * Global Chat view: one calm page for asking the local mock assistant across
 * the whole library. Messages persist in local storage so the conversation
 * survives reloads; citations open the cited session in the workspace.
 */
export function GlobalChatView({ library, onOpenSession }: GlobalChatViewProps) {
  const sessions = useMemo(() => collectSessions(library), [library]);
  const suggestions = useMemo(() => buildSuggestions(library, sessions), [library, sessions]);
  const hasSessions = sessions.length > 0;

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const aliveRef = useRef(true);
  const sendingRef = useRef(false);
  const deletingRef = useRef(false);
  const clearingRef = useRef(false);

  /* ------------------------------ Load history ------------------------------ */

  useEffect(() => {
    aliveRef.current = true;
    let cancelled = false;
    setHistoryLoading(true);
    getChatMessages('global')
      .then((records) => {
        if (cancelled) return;
        setMessages(records.map(toUiMessage));
      })
      .catch((loadError) => {
        if (cancelled) return;
        toast.error(`Could not load chat history: ${errorMessage(loadError)}`);
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
      aliveRef.current = false;
    };
  }, []);

  /* --------------------------------- Actions -------------------------------- */

  const handleSend = useCallback(async (raw: string): Promise<void> => {
    const question = raw.trim();
    if (!question || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const userId = `pending-user-${stamp}`;
    const answerId = `pending-answer-${stamp}`;

    setMessages((previous) => [
      ...previous,
      { id: userId, role: 'user', text: question },
      { id: answerId, role: 'assistant', text: '', pending: true },
    ]);

    try {
      const userRecord = await addChatMessage({ scope: 'global', role: 'user', content: question });
      const result = await answerLibraryQuestionSmart(question);
      const answerText = (result.text ?? '').trim() || FALLBACK_ANSWER;
      const citations = toCitationRecords(result.citations);
      const answerRecord = await addChatMessage({
        scope: 'global',
        role: 'assistant',
        content: answerText,
        citations,
      });

      if (!aliveRef.current) return;
      setMessages((previous) =>
        previous.flatMap((message) => {
          if (message.id === userId) return [toUiMessage(userRecord)];
          if (message.id === answerId) return [toUiMessage(answerRecord)];
          return [message];
        }),
      );
    } catch (sendError) {
      if (!aliveRef.current) return;
      setMessages((previous) =>
        previous.filter((message) => message.id !== answerId && message.id !== userId),
      );
      toast.error(`Could not save chat: ${errorMessage(sendError)}`);
      // Reconcile with storage in case only part of the exchange was persisted.
      try {
        const records = await getChatMessages('global');
        if (aliveRef.current) setMessages(records.map(toUiMessage));
      } catch {
        // Keep the optimistic messages removed; the next reload will resync.
      }
    } finally {
      sendingRef.current = false;
      if (aliveRef.current) setSending(false);
    }
  }, []);

  const handleDeleteMessage = useCallback(async (id: string): Promise<void> => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeletingId(id);
    try {
      const removed = await deleteChatMessage(id);
      if (!aliveRef.current) return;
      setMessages((previous) => previous.filter((message) => message.id !== id));
      if (removed) toast.success('Message deleted');
      else toast.info('Message was already removed');
    } catch (deleteError) {
      if (aliveRef.current) {
        toast.error(`Could not delete message: ${errorMessage(deleteError)}`);
      }
    } finally {
      deletingRef.current = false;
      if (aliveRef.current) setDeletingId(null);
    }
  }, []);

  const handleClearChat = useCallback(async (): Promise<void> => {
    if (clearingRef.current) return;
    clearingRef.current = true;
    setClearing(true);
    try {
      await clearChatMessages('global');
      if (!aliveRef.current) return;
      setMessages([]);
      setClearOpen(false);
      toast.success('Chat cleared');
    } catch (clearError) {
      if (aliveRef.current) {
        toast.error(`Could not clear chat: ${errorMessage(clearError)}`);
      }
    } finally {
      clearingRef.current = false;
      if (aliveRef.current) setClearing(false);
    }
  }, []);

  const handleCitationClick = useCallback(
    (citation: ChatCitation) => {
      onOpenSession(citation.sessionId, 'notes');
    },
    [onOpenSession],
  );

  const handleDeleteById = useCallback(
    (id: string) => {
      void handleDeleteMessage(id);
    },
    [handleDeleteMessage],
  );

  /* --------------------------------- Render --------------------------------- */

  const canClear = messages.length > 0 && !historyLoading && !sending && !clearing;
  const notice = `EmbeddingGemma 2 + Sarvam-105B across ${
    sessions.length === 1 ? '1 lecture' : `${sessions.length} lectures`
  } · local fallback offline`;

  let cardBody;
  if (!library) {
    cardBody = (
      <Card
        className={`${cardClass} justify-between max-[820px]:min-h-[540px] max-[820px]:flex-[1_0_540px]`}
        aria-busy="true"
        aria-label="Loading library"
      >
        <div className="flex flex-1 flex-col items-center justify-center gap-3.5 px-6 py-8">
          <div className="rounded-full border border-[var(--border-subtle)] bg-card px-4 py-2 shadow-[var(--shadow-soft)]">
            <PixelLoadingState label="Loading chat" />
          </div>
          <Skeleton className="mt-2 h-9 w-[min(320px,80%)] rounded-full" />
          <Skeleton className="h-3.5 w-[min(380px,90%)] rounded-full" />
          <Skeleton className="mt-2 h-[58px] w-full max-w-[560px] rounded-2xl" />
        </div>
        <div className="grid w-full grid-cols-1 gap-3 px-6 pb-6 sm:grid-cols-3">
          <Skeleton className="h-[128px] rounded-2xl" />
          <Skeleton className="h-[128px] rounded-2xl" />
          <Skeleton className="h-[128px] rounded-2xl" />
        </div>
      </Card>
    );
  } else if (historyLoading) {
    cardBody = (
      <Card
        className={`${cardClass} max-[820px]:min-h-[540px] max-[820px]:flex-[1_0_540px]`}
        aria-label="Loading chat history"
      >
        <GlobalChatHistorySkeleton />
      </Card>
    );
  } else if (hasSessions || messages.length > 0) {
    cardBody = (
      <Card
        className={`${cardClass} max-[820px]:min-h-[540px] max-[820px]:flex-[1_0_540px]`}
        aria-label="Library chat"
        role="region"
      >
        <GlobalChatConversation
          messages={messages}
          suggestions={hasSessions ? suggestions : []}
          pending={sending}
          placeholder="Ask about your library…"
          notice={notice}
          onSend={(question) => void handleSend(question)}
          onCitationClick={handleCitationClick}
          onDeleteMessage={handleDeleteById}
        />
        {deletingId ? (
          <span className="sr-only" role="status">
            Deleting message…
          </span>
        ) : null}
      </Card>
    );
  } else {
    cardBody = (
      <Card
        className={`${cardClass} ws-reveal items-center justify-center px-6 py-12`}
        aria-label="No sessions to chat with yet"
        role="region"
      >
        <Empty className="max-w-[460px] flex-none border-0 p-0">
          <EmptyHeader className="gap-2.5">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-[52px] rounded-[15px] bg-[var(--tile-blush)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-7"
            >
              <ChatCircleDots weight="duotone" aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="font-serif text-[24px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              <TextReveal as="span" text="No sessions to chat with yet" split="word" stagger={0.05} yOffset="30%" blur={8} />
            </EmptyTitle>
            <EmptyDescription className="text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
              Start listening to a YouTube video from the side panel. Once audio, notes or slides
              are buffered for a session, you can ask questions about them here.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="max-w-none">
            <p className="mt-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[12px] leading-[1.45] text-[var(--text-secondary)]">
              Tip: open a single session to chat about just that video from the Study pane.
            </p>
          </EmptyContent>
        </Empty>
      </Card>
    );
  }

  return (
    <div className="global-chat">
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-4 gap-y-2 px-1 pt-1">
        <div className="flex min-w-0 flex-col gap-1.5">
          <TextReveal
            as="h1"
            text="Chat"
            split="word"
            stagger={0.07}
            yOffset="34%"
            blur={10}
            className="font-serif text-[30px] leading-[1.1] font-medium tracking-[-0.02em] text-[var(--text-primary)] max-[520px]:text-[26px]"
          />
          <p className="max-w-[68ch] text-[13.5px] leading-[1.6] text-[var(--text-secondary)]">
            Ask across your library with the local mock assistant. Answers are grounded in buffered
            transcripts and notes, and your conversation stays on this device.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => setClearOpen(true)}
          disabled={!canClear}
          aria-label="Clear chat"
          title={canClear ? 'Clear chat history' : 'No saved messages to clear'}
          className="h-9 shrink-0 border-[var(--border-default)] bg-card px-4"
        >
          <span className="t-icon-swap" data-state={clearing ? 'b' : 'a'} aria-hidden="true">
            <span className="t-icon" data-icon="a">
              <Trash size={14} weight="duotone" />
            </span>
            <span className="t-icon" data-icon="b">
              <CircleNotch size={14} weight="bold" className="animate-spin" />
            </span>
          </span>
          {clearing ? <TextShimmer duration={1.8}>Clearing…</TextShimmer> : 'Clear chat'}
        </Button>
      </header>

      {cardBody}

      <AlertDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!clearing) setClearOpen(open);
        }}
      >
        <AlertDialogContent className="rounded-2xl border border-[var(--border-subtle)] bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-[22px] font-medium tracking-[-0.01em]">
              Clear this chat?
            </AlertDialogTitle>
            <AlertDialogDescription>
              All saved library chat messages, including answers and their sources, will be removed
              from this device. Your sessions, notes and quizzes are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={clearing}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={clearing}
              onClick={(event) => {
                event.preventDefault();
                void handleClearChat();
              }}
            >
              {clearing ? (
                <Spinner className="size-3.5" aria-hidden="true" />
              ) : (
                <Trash weight="duotone" aria-hidden="true" />
              )}
              Clear chat
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
