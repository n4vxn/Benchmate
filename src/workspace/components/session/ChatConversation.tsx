import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { toast } from 'sonner';
import {
  ChatCircleDots,
  Clock,
  DotsThree,
  Lightbulb,
  ListChecks,
  Sparkle,
  SpeakerHigh,
  Stop,
  Trash,
  User,
} from '@phosphor-icons/react';
import { generateSpeechTrack, speakWithBrowser, stopBrowserSpeech } from '../../lib/audio';
import { VoiceMicButton } from './VoiceMicButton';
import type { ChatCitation, ChatMessage } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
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
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from '@/components/ui/message';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { AiStatus } from '@/components/rare/ai-status';
import { GlowOrb } from '@/components/rare/glow-orb';
import { StreamingResponse } from '@/components/rare/streaming-response';
import {
  AgentAvatar,
  ContextCards,
  PromptBar,
  ThinkingTrace,
  type ContextCardItem,
  type ThinkingStep,
} from '@/components/beautiful';
import { Loader } from '@/components/beui/loader';
import { TextReveal } from '@/components/beui/text-reveal';
import { IconTip } from './IconTip';
import './session.css';

export interface ChatAskResult {
  text: string;
  citations: ChatCitation[];
}

export interface ChatPrefill {
  text: string;
  nonce: number;
}

/**
 * Optional persistence adapter. When supplied, the conversation loads its
 * saved messages on mount / scope change, persists both sides of each exchange
 * and lets the learner delete a message or clear the conversation.
 */
export interface ChatPersistence {
  /** Load saved messages for the current scope, oldest first. */
  load: () => Promise<ChatMessage[]>;
  /** Persist the learner's message and return the stored record (with real id). */
  saveUser: (content: string) => Promise<ChatMessage>;
  /** Persist the assistant's answer and return the stored record. */
  saveAssistant: (content: string, citations: ChatCitation[]) => Promise<ChatMessage>;
  /** Delete one saved message. */
  remove: (id: string) => Promise<void>;
  /** Clear every saved message in the scope. */
  clear: () => Promise<void>;
}

export interface ChatConversationProps {
  /** Changing this resets the conversation to the greeting (session id / "library"). */
  scopeKey: string;
  /** Human label for the scope, used in aria labels ("this session", "your library"). */
  scopeLabel: string;
  /** Initial assistant greeting (plain text). */
  intro: string;
  /** Prompt cards shown until the first user message; clicking one sends it. */
  suggestions: readonly string[];
  /** Local mock answer function (may be sync or async). */
  onAsk: (question: string) => Promise<ChatAskResult>;
  /** When provided, citation chips are buttons that call this instead of links. */
  onCitationClick?: (citation: ChatCitation) => void;
  /** Fallback href builder for citation chips that are not handled by onCitationClick. */
  citationHref?: (citation: ChatCitation) => string | null;
  /** Library-wide chat prefixes each citation with its session title. */
  showSessionInCitation?: boolean;
  placeholder?: string;
  /** Small artificial delay so the thinking state is perceptible. */
  typingDelayMs?: number;
  /** Subtle one-line note about how answers are produced (local mock). */
  notice?: ReactNode;
  /** Optional persistence adapter (session chat persists to IndexedDB). */
  persistence?: ChatPersistence;
  /** Text pushed into the composer from elsewhere (e.g. "Explain in chat" from Notes). */
  prefill?: ChatPrefill | null;
}

const DEFAULT_TYPING_DELAY_MS = 320;

const citationChipClass =
  'h-auto min-h-[26px] max-w-full cursor-pointer justify-start gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] leading-[1.3] font-medium whitespace-nowrap text-[var(--text-primary)] shadow-none hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:no-underline [&_svg]:size-3 [&_svg]:text-[var(--text-tertiary)]';

const staticCitationChipClass =
  'h-auto min-h-[26px] max-w-full justify-start gap-1.5 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] leading-[1.3] font-medium whitespace-nowrap text-[var(--text-primary)] [&_svg]:size-3 [&_svg]:text-[var(--text-tertiary)]';

interface CitationParts {
  rawLabel: string;
  bareLabel: string;
  time: string | null;
  labelIsTime: boolean;
  sessionTitle: string;
  title: string;
  heading: string;
}

function citationParts(citation: ChatCitation, showSession: boolean): CitationParts {
  const rawLabel = (citation.label ?? '').trim();
  const bareLabel = rawLabel.replace(/[[\]()]/g, '').trim();
  const labelIsClock = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(bareLabel);
  const time =
    citation.startTime != null && Number.isFinite(citation.startTime)
      ? formatTimestamp(citation.startTime)
      : labelIsClock
        ? bareLabel
        : null;
  const labelIsTime =
    labelIsClock ||
    (time != null &&
      (bareLabel === time || bareLabel === `at ${time}` || bareLabel === `@${time}` || bareLabel === ''));

  const sessionTitle = (citation.sessionTitle ?? '').trim();
  const title = showSession
    ? sessionTitle || (labelIsTime ? '' : rawLabel) || 'Session'
    : (labelIsTime ? '' : rawLabel) || sessionTitle || 'Session';

  const heading = time
    ? `Open ${showSession && sessionTitle ? `${sessionTitle} ` : 'session '}at ${time}`
    : `Open ${sessionTitle || 'session'}`;

  return { rawLabel, bareLabel, time, labelIsTime, sessionTitle, title, heading };
}

interface CitationChipProps {
  citation: ChatCitation;
  showSession: boolean;
  onClick?: (citation: ChatCitation) => void;
  href: string | null;
}

function CitationChip({ citation, showSession, onClick, href }: CitationChipProps) {
  const { time, title, heading } = citationParts(citation, showSession);

  const inner = (
    <>
      {time ? <Clock size={12} className="size-3 shrink-0" aria-hidden="true" /> : null}
      {time ? <span className="shrink-0 font-semibold tabular-nums">{time}</span> : null}
      <span className="min-w-0 truncate">{title}</span>
    </>
  );

  if (onClick) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className={citationChipClass}
        onClick={() => onClick(citation)}
        title={heading}
      >
        {inner}
      </Button>
    );
  }

  if (href) {
    return (
      <Button asChild variant="ghost" size="xs" className={citationChipClass}>
        <a href={href} target="_blank" rel="noopener noreferrer" title={`${heading} on YouTube`}>
          {inner}
        </a>
      </Button>
    );
  }

  return (
    <Badge variant="outline" className={staticCitationChipClass} title={heading}>
      {inner}
    </Badge>
  );
}

/** Builds the rich source cards shown under the latest assistant answer. */
function citationCards(
  citations: readonly ChatCitation[],
  showSession: boolean,
  onActivate: (citation: ChatCitation) => void,
): ContextCardItem[] {
  return citations.map((citation, index) => {
    const { rawLabel, time, labelIsTime, sessionTitle, heading } = citationParts(citation, showSession);
    const cardTitle = sessionTitle || (showSession ? 'Session' : 'This session');
    return {
      id: `${citation.sessionId}-${citation.startTime ?? 'na'}-${index}`,
      title: cardTitle,
      snippet: labelIsTime
        ? `Cited moment${time ? ` at ${time}` : ''} in the transcript`
        : rawLabel || heading,
      kind: time ? 'timestamp' : 'source',
      meta: time ? `Jump to ${time}` : heading,
      onClick: () => onActivate(citation),
    };
  });
}

/* White cards with a warm hairline border; the user bubble is a black pill,
 * the assistant bubble a white card with a pastel marble avatar. */
const assistantBubbleClass =
  'max-w-[min(90%,68ch)] [&>[data-slot=bubble-content]]:border-[var(--border-subtle)] [&>[data-slot=bubble-content]]:bg-[var(--surface-card)] [&>[data-slot=bubble-content]]:text-[var(--text-primary)] [&>[data-slot=bubble-content]]:shadow-none';
const assistantBubbleContentClass =
  'rounded-2xl rounded-tl-md border px-3.5 py-2.5 text-[13.5px] leading-[1.65]';
const userBubbleClass = 'max-w-[86%]';
const userBubbleContentClass =
  'rounded-2xl rounded-br-md bg-[var(--action-primary)] px-3.5 py-2 text-[13.5px] leading-[1.6] text-[var(--action-primary-fg)]';

const heroTitleClass =
  'font-serif text-[32px] leading-[1.08] font-medium tracking-[-0.02em] text-balance text-[var(--text-primary)] sm:text-[38px]';

const ORB_COLORS = ['#f08a55', '#f6c177', '#e58aa4'];

function AssistantAvatar({ thinking = false }: { thinking?: boolean }) {
  return (
    <MessageAvatar className="mt-0.5 size-7 min-w-0 self-start group-has-data-[slot=message-footer]/message:translate-y-0">
      <AgentAvatar name="Benchmate" size={28} thinking={thinking} className="ring-1 ring-[var(--border-subtle)]" />
    </MessageAvatar>
  );
}

function UserAvatar() {
  return (
    <MessageAvatar className="mt-0.5 size-7 min-w-0 self-start">
      <Avatar size="sm" className="size-7 after:border-[var(--border-subtle)]">
        <AvatarFallback className="bg-[var(--tile-lavender)] text-[var(--tile-icon)]">
          <User size={12} className="size-3" aria-hidden="true" />
        </AvatarFallback>
      </Avatar>
    </MessageAvatar>
  );
}

/* Suggested prompt cards: pastel icon tiles + a short hint line. */
const SUGGESTION_STYLES = [
  { Icon: ListChecks, tile: 'bg-[var(--tile-sage)]', hint: 'Get the short version' },
  { Icon: Lightbulb, tile: 'bg-[var(--tile-lavender)]', hint: 'Key ideas worth remembering' },
  { Icon: ChatCircleDots, tile: 'bg-[var(--tile-blush)]', hint: 'Grounded in the transcript' },
] as const;

function suggestionParts(suggestion: string, index: number): { title: string; hint: string } {
  const style = SUGGESTION_STYLES[index % SUGGESTION_STYLES.length];
  const divider = suggestion.indexOf(' — ');
  if (divider > 0) {
    return { title: suggestion.slice(0, divider).trim(), hint: suggestion.slice(divider + 3).trim() };
  }
  return { title: suggestion.trim(), hint: style.hint };
}

type PendingStage = 'thinking' | 'researching' | 'writing';

/** How long the word-by-word reveal runs, and the matching StreamingResponse speed. */
function streamTiming(text: string): { durationMs: number; speed: number } {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const durationMs = Math.min(2600, Math.max(750, words * 26 + 520));
  const speed = Math.max(24, Math.min(90, Math.round((words / (durationMs / 1000)) * 1.08)));
  return { durationMs, speed };
}

const TRACE_LABELS = [
  'Searching with EmbeddingGemma 2',
  'Reading notes & moments',
  'Writing answer',
] as const;

/**
 * Reusable local-assistant conversation: centered serif hero with the
 * Beautiful-UI PromptBar and suggestion cards until the first question, then a
 * message log (shadcn MessageScroller + Bubble/Message) with an inline Rare UI
 * AiStatus + GlowOrb thinking state, a collapsible ThinkingTrace, streaming
 * answers (Rare StreamingResponse) and source cards (ContextCards) for the
 * latest answer. Used by the session Chat tab (with IndexedDB persistence).
 */
export function ChatConversation({
  scopeKey,
  scopeLabel,
  intro,
  suggestions,
  onAsk,
  onCitationClick,
  citationHref,
  showSessionInCitation = false,
  placeholder = 'Ask a question…',
  typingDelayMs = DEFAULT_TYPING_DELAY_MS,
  notice,
  persistence,
  prefill = null,
}: ChatConversationProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioDisposeRef = useRef<(() => void) | null>(null);

  const stopSpeaking = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    audioDisposeRef.current?.();
    audioDisposeRef.current = null;
    stopBrowserSpeech();
    setSpeakingId(null);
  }, []);

  useEffect(() => () => stopSpeaking(), [stopSpeaking]);

  const handleSpeakMessage = useCallback(
    async (id: string, text: string) => {
      if (speakingId === id) {
        stopSpeaking();
        return;
      }
      stopSpeaking();
      setSpeakingId(id);
      try {
        const track = await generateSpeechTrack(text);
        if (track.url) {
          audioDisposeRef.current = track.dispose;
          const audio = new Audio(track.url);
          audioRef.current = audio;
          audio.onended = () => stopSpeaking();
          audio.onerror = () => stopSpeaking();
          await audio.play();
        } else {
          speakWithBrowser(text, track.languageCode, {
            onEnd: () => setSpeakingId(null),
            onError: () => setSpeakingId(null),
          });
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not read answer aloud.');
        setSpeakingId(null);
      }
    },
    [speakingId, stopSpeaking],
  );
  const [pending, setPending] = useState(false);
  const [pendingStage, setPendingStage] = useState<PendingStage>('thinking');
  const [traceStep, setTraceStep] = useState(0);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [answerState, setAnswerState] = useState<{ id: string; state: 'writing' | 'done' } | null>(null);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(Boolean(persistence));
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const requestRef = useRef(0);
  const idRef = useRef(0);
  const timeoutsRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const id of timeoutsRef.current) window.clearTimeout(id);
    timeoutsRef.current = [];
  }, []);

  const later = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timeoutsRef.current = timeoutsRef.current.filter((timer) => timer !== id);
      fn();
    }, ms);
    timeoutsRef.current.push(id);
  }, []);

  // Load persisted history when the scope changes; invalidate any in-flight answer.
  useEffect(() => {
    requestRef.current += 1;
    const token = requestRef.current;
    clearTimers();
    setMessages([]);
    setDraft('');
    setPending(false);
    setPendingStage('thinking');
    setTraceStep(0);
    setStreamingId(null);
    setAnswerState(null);
    setConfirmClearOpen(false);
    setDeletingId(null);
    if (!persistence) {
      setLoadingHistory(false);
      return;
    }
    setLoadingHistory(true);
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await persistence.load();
        if (cancelled || requestRef.current !== token) return;
        setMessages(loaded);
      } catch (error) {
        if (cancelled || requestRef.current !== token) return;
        toast.error(
          error instanceof Error
            ? `Couldn't load earlier chat: ${error.message}`
            : "Couldn't load earlier chat — starting fresh.",
        );
      } finally {
        if (!cancelled && requestRef.current === token) setLoadingHistory(false);
      }
    })();
    return () => {
      cancelled = true;
      requestRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the scope or adapter changes
  }, [scopeKey, persistence]);

  useEffect(
    () => () => {
      requestRef.current += 1;
      clearTimers();
    },
    [clearTimers],
  );

  // "Explain in chat" from the Notes tab drops a quoted passage into the
  // composer. Declared after the scope reset so a first-mount prefill (when the
  // tab mounts already carrying text) is not wiped by the reset above.
  useEffect(() => {
    if (!prefill?.text) return;
    setDraft(prefill.text);
  }, [prefill]);

  const send = useCallback(
    async (raw: string) => {
      const question = raw.trim();
      if (!question || pending) return;

      requestRef.current += 1;
      const token = requestRef.current;
      idRef.current += 1;
      const localUserId = `local-user-${idRef.current}`;
      const answerId = `local-answer-${idRef.current}`;

      clearTimers();
      setMessages((previous) => [
        ...previous,
        { id: localUserId, role: 'user', text: question },
        { id: answerId, role: 'assistant', text: '', pending: true },
      ]);
      setDraft('');
      setPending(true);
      setPendingStage('thinking');
      setTraceStep(0);
      setStreamingId(null);
      setAnswerState(null);

      // Drive the honest pending cues: thinking → searching the transcript →
      // reading notes & slides → writing. They stop as soon as the answer lands.
      later(() => {
        if (requestRef.current !== token) return;
        setPendingStage('researching');
        setTraceStep(1);
      }, 240);
      later(() => {
        if (requestRef.current !== token) return;
        setPendingStage('writing');
        setTraceStep(2);
      }, Math.max(480, typingDelayMs + 120));

      try {
        if (persistence) {
          try {
            const storedUser = await persistence.saveUser(question);
            if (requestRef.current === token) {
              setMessages((previous) =>
                previous.map((message) =>
                  message.id === localUserId ? { ...storedUser, pending: false } : message,
                ),
              );
            }
          } catch {
            if (requestRef.current === token) {
              toast.error("Couldn't save your message — it will stay on screen for now.");
            }
          }
        }

        const [result] = await Promise.all([
          onAsk(question),
          new Promise<void>((resolve) => {
            window.setTimeout(resolve, typingDelayMs);
          }),
        ]);
        if (requestRef.current !== token) return;
        const answerText =
          (result?.text ?? '').trim() ||
          "I couldn't find anything about that in the local transcript and notes yet. Try rephrasing the question.";
        const citations = result?.citations ?? [];

        let storedAnswer: ChatMessage = {
          id: answerId,
          role: 'assistant',
          text: answerText,
          citations,
        };
        if (persistence) {
          try {
            storedAnswer = await persistence.saveAssistant(answerText, citations);
          } catch {
            if (requestRef.current === token) {
              toast.error("Couldn't save the answer — it will stay on screen for now.");
            }
          }
        }
        if (requestRef.current !== token) return;
        const finalId = storedAnswer.id;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === answerId
              ? { ...storedAnswer, role: 'assistant', pending: false }
              : message,
          ),
        );
        // Reveal the freshly saved answer word by word, then settle it.
        setStreamingId(finalId);
        setAnswerState({ id: finalId, state: 'writing' });
        const { durationMs } = streamTiming(answerText);
        later(() => {
          if (requestRef.current !== token) return;
          setStreamingId((current) => (current === finalId ? null : current));
          setAnswerState((current) =>
            current && current.id === finalId ? { id: finalId, state: 'done' } : current,
          );
        }, durationMs + 320);
      } catch {
        if (requestRef.current !== token) return;
        const fallbackText =
          'Sorry — something went wrong while answering locally. Please try again.';
        let storedAnswer: ChatMessage = { id: answerId, role: 'assistant', text: fallbackText };
        if (persistence) {
          try {
            storedAnswer = await persistence.saveAssistant(fallbackText, []);
          } catch {
            /* Keep the local error bubble if persisting fails. */
          }
        }
        if (requestRef.current !== token) return;
        const finalId = storedAnswer.id;
        setMessages((previous) =>
          previous.map((message) =>
            message.id === answerId ? { ...storedAnswer, pending: false } : message,
          ),
        );
        setStreamingId(finalId);
        setAnswerState({ id: finalId, state: 'writing' });
        later(() => {
          if (requestRef.current !== token) return;
          setStreamingId((current) => (current === finalId ? null : current));
          setAnswerState((current) =>
            current && current.id === finalId ? { id: finalId, state: 'done' } : current,
          );
        }, 900);
      } finally {
        if (requestRef.current === token) setPending(false);
      }
    },
    [clearTimers, later, onAsk, pending, persistence, typingDelayMs],
  );

  const handleDeleteMessage = useCallback(
    async (message: ChatMessage) => {
      if (!persistence || deletingId) return;
      setDeletingId(message.id);
      try {
        await persistence.remove(message.id);
        setMessages((previous) => previous.filter((item) => item.id !== message.id));
        toast.success('Message deleted.');
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not delete that message.');
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId, persistence],
  );

  const handleClearChat = useCallback(async () => {
    if (!persistence || clearing) return;
    setClearing(true);
    try {
      await persistence.clear();
      requestRef.current += 1;
      clearTimers();
      setMessages([]);
      setPending(false);
      setStreamingId(null);
      setAnswerState(null);
      setConfirmClearOpen(false);
      toast.success('Chat cleared.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not clear the chat.');
    } finally {
      setClearing(false);
    }
  }, [clearTimers, clearing, persistence]);

  const activateCitation = useCallback(
    (citation: ChatCitation) => {
      if (onCitationClick) {
        onCitationClick(citation);
        return;
      }
      const href = citationHref ? citationHref(citation) : null;
      if (href && typeof window !== 'undefined') {
        window.open(href, '_blank', 'noopener,noreferrer');
      }
    },
    [citationHref, onCitationClick],
  );

  const hasConversation = messages.length > 0;
  const visibleMessages = messages;

  // The latest assistant answer gets rich source cards; older ones keep chips.
  let latestAssistantId: string | null = null;
  for (let i = visibleMessages.length - 1; i >= 0; i -= 1) {
    const candidate = visibleMessages[i];
    if (candidate && candidate.role === 'assistant' && !candidate.pending) {
      latestAssistantId = candidate.id;
      break;
    }
  }

  const traceSteps: ThinkingStep[] = useMemo(
    () =>
      TRACE_LABELS.map((label, index) => ({
        id: `trace-${index}`,
        label,
        state: index < traceStep ? 'done' : index === traceStep ? 'active' : 'pending',
      })),
    [traceStep],
  );

  const composer = (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <PromptBar
          value={draft}
          onValueChange={setDraft}
          onSubmit={() => void send(draft)}
          placeholder={placeholder}
          busy={pending}
          sourceLabel={scopeLabel === 'your library' ? 'Whole library' : 'This session'}
          modelLabel="EmbeddingGemma 2"
          hint="Type or tap mic to ask"
        />
      </div>
      <VoiceMicButton
        disabled={pending}
        onTranscript={(text) => setDraft((prev) => (prev ? `${prev} ${text}` : text))}
        className="mb-1"
      />
    </div>
  );

  const heroView = (
    <MessageScrollerProvider key={`${scopeKey}-empty`} autoScroll={false} defaultScrollPosition="start">
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport aria-label={`Chat about ${scopeLabel}`}>
          <MessageScrollerContent className="min-h-full px-5 py-8 sm:px-8">
            <div className="@container mx-auto my-auto flex w-full max-w-[760px] flex-col items-center gap-0">
              <p className="sr-only">{intro}</p>
              <div className="flex max-w-[560px] flex-col items-center gap-3 text-center">
                <span className="session-hero-orb -mb-1 inline-flex" aria-hidden="true">
                  <GlowOrb size={76} state="idle" colors={ORB_COLORS} rim="#d95f33" aria-hidden="true" />
                </span>
                <TextReveal
                  as="h2"
                  text="Ask me anything."
                  className={heroTitleClass}
                  stagger={0.05}
                  blur={9}
                />
                <p className="max-w-[440px] text-[14px] leading-[1.6] text-pretty text-[var(--text-secondary)]">
                  {scopeLabel === 'your library'
                    ? "Answers come from your library's transcripts and notes — nothing leaves this device."
                    : "Answers come from this session's transcript and notes — nothing leaves this device."}
                </p>
                {notice ? (
                  <span className="mt-0.5 inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1 text-[11.5px] leading-[1.4] font-medium text-[var(--text-secondary)]">
                    <Sparkle size={12} weight="duotone" className="size-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span className="min-w-0">{notice}</span>
                  </span>
                ) : null}
              </div>

              <div className="mt-7 w-full max-w-[640px]">{composer}</div>

              {suggestions.length > 0 ? (
                <div
                  className="mt-5 grid w-full max-w-[720px] grid-cols-1 gap-3 @[460px]:grid-cols-3"
                  role="group"
                  aria-label="Suggested questions"
                >
                  {suggestions.map((suggestion, index) => {
                    const style = SUGGESTION_STYLES[index % SUGGESTION_STYLES.length];
                    const { Icon } = style;
                    const { title, hint } = suggestionParts(suggestion, index);
                    return (
                      <Button
                        key={suggestion}
                        type="button"
                        variant="ghost"
                        onClick={() => void send(suggestion)}
                        disabled={pending}
                        title={suggestion}
                        className="group/suggestion session-reveal h-auto w-full flex-col items-start justify-start gap-0 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 text-left whitespace-normal shadow-none transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-card)] active:translate-y-0 @[620px]:p-5"
                        style={{ animationDelay: `${120 + index * 70}ms` }}
                      >
                        <span
                          className={`mb-3.5 inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] ${style.tile} text-[var(--tile-icon)]`}
                          aria-hidden="true"
                        >
                          <Icon size={17} weight="duotone" className="size-[17px]" />
                        </span>
                        <span className="line-clamp-3 w-full text-left text-[13.5px] leading-[1.4] font-semibold text-[var(--text-primary)]">
                          {title}
                        </span>
                        <span className="mt-1 line-clamp-2 w-full text-left text-[12px] leading-[1.45] font-normal text-[var(--text-secondary)]">
                          {hint}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>
  );

  const toolbar = persistence ? (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-2.5">
      <span className="text-[11.5px] font-medium text-[var(--text-tertiary)] tabular-nums">
        {messages.length} saved {messages.length === 1 ? 'message' : 'messages'} · this device only
      </span>
      <AlertDialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
        <AlertDialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending || clearing}
            className="h-7 gap-1.5 rounded-full px-3 text-[11.5px]"
            title="Delete every saved message in this chat"
          >
            <Trash size={14} className="size-3.5" aria-hidden="true" />
            <span>Clear chat</span>
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="session-dialog rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-serif text-[19px] font-medium tracking-[-0.01em] text-[var(--text-primary)]">
              Clear this chat?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] leading-[1.55] text-[var(--text-secondary)]">
              Every saved question and answer in this chat will be deleted from this device. Your
              notes and quiz cards are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="rounded-full" disabled={clearing}>
              Keep chat
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={clearing}
              onClick={(event) => {
                event.preventDefault();
                void handleClearChat();
              }}
              className="gap-1.5 rounded-full"
            >
              {clearing ? (
                <Loader variant="dots" size={16} label="Clearing chat" className="text-current" />
              ) : (
                <Trash size={14} className="size-3.5" aria-hidden="true" />
              )}
              <span>Clear chat</span>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  ) : null;

  return (
    <div className="chat-conversation session-chat">
      {loadingHistory && !hasConversation ? (
        <div
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-10 text-[12.5px] text-[var(--text-secondary)]"
          role="status"
          aria-live="polite"
        >
          <Loader variant="dots" size={28} label="Loading saved chat" className="text-[var(--text-secondary)]" />
          <span>Loading saved chat…</span>
        </div>
      ) : !hasConversation ? (
        heroView
      ) : (
        <>
          {toolbar}
          <MessageScrollerProvider key={`${scopeKey}-active`} autoScroll defaultScrollPosition="end">
            <>
              <MessageScroller className="min-h-0 flex-1">
                <MessageScrollerViewport aria-label={`Chat about ${scopeLabel}`}>
                  <MessageScrollerContent
                    aria-label={`Chat about ${scopeLabel}`}
                    className="gap-5 px-4 pt-5 pb-4 sm:px-5"
                  >
                    {visibleMessages.map((message) => {
                      const isUser = message.role === 'user';
                      const citations = message.citations ?? [];
                      const canDelete =
                        Boolean(persistence) &&
                        !message.pending &&
                        !message.id.startsWith('local-');
                      const isStreaming = !isUser && streamingId === message.id;
                      const isLatestAssistant = !isUser && !message.pending && message.id === latestAssistantId;
                      const timing = !isUser ? streamTiming(message.text) : null;
                      const statusForHeader =
                        !isUser && answerState?.id === message.id ? answerState.state : null;
                      return (
                        <MessageScrollerItem key={message.id} messageId={message.id}>
                          <Message
                            align={isUser ? 'end' : 'start'}
                            className="session-reveal gap-2.5"
                          >
                            {isUser ? <UserAvatar /> : <AssistantAvatar thinking={message.pending || isStreaming} />}
                            <MessageContent className="min-w-0 gap-1.5">
                              <MessageHeader
                                className={`min-h-5 gap-1 px-0.5 text-[11px] font-medium text-[var(--text-tertiary)] ${
                                  isUser ? 'justify-end' : ''
                                }`}
                              >
                                {isUser ? (
                                  <span>You</span>
                                ) : statusForHeader ? (
                                  <AiStatus
                                    state={statusForHeader}
                                    timer
                                    className="session-ai-status h-5 w-fit text-[11px]"
                                  />
                                ) : (
                                  <span>Assistant</span>
                                )}
                                {canDelete ? (
                                  <DropdownMenu>
                                    <IconTip label="Message options">
                                      <DropdownMenuTrigger asChild>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon-xs"
                                          aria-label={`Options for ${isUser ? 'your' : 'assistant'} message`}
                                          disabled={deletingId === message.id}
                                          className="size-5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                                        >
                                          {deletingId === message.id ? (
                                            <Loader
                                              variant="dots"
                                              size={14}
                                              label="Deleting message"
                                              className="text-[var(--text-secondary)]"
                                            />
                                          ) : (
                                            <DotsThree size={16} weight="bold" className="size-4" aria-hidden="true" />
                                          )}
                                        </Button>
                                      </DropdownMenuTrigger>
                                    </IconTip>
                                    <DropdownMenuContent
                                      align={isUser ? 'end' : 'start'}
                                      className="session-menu w-[172px] rounded-xl"
                                    >
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onSelect={() => void handleDeleteMessage(message)}
                                        className="gap-2 rounded-lg text-[12.5px]"
                                      >
                                        <Trash size={14} className="size-3.5" aria-hidden="true" />
                                        <span>Delete message</span>
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                ) : null}
                              </MessageHeader>
                              {isUser ? (
                                <Bubble align="end" variant="default" className={userBubbleClass}>
                                  <BubbleContent className={userBubbleContentClass}>
                                    <p className="whitespace-pre-wrap break-words">{message.text}</p>
                                  </BubbleContent>
                                </Bubble>
                              ) : message.pending ? (
                                <Bubble align="start" variant="outline" className={assistantBubbleClass}>
                                  <BubbleContent className={assistantBubbleContentClass}>
                                    <div className="flex flex-col gap-2">
                                      <div
                                        className="flex items-center gap-2.5"
                                        role="status"
                                        aria-live="polite"
                                        aria-label="Searching locally for an answer"
                                      >
                                        <span className="session-thinking-orb inline-flex" aria-hidden="true">
                                          <GlowOrb
                                            size={36}
                                            state={pendingStage === 'thinking' ? 'thinking' : 'speaking'}
                                            colors={ORB_COLORS}
                                            rim="#d95f33"
                                            aria-hidden="true"
                                          />
                                        </span>
                                        <AiStatus
                                          state={pendingStage}
                                          timer={false}
                                          shimmer
                                          className="session-ai-status h-6 w-fit"
                                        />
                                      </div>
                                      <ThinkingTrace
                                        steps={traceSteps}
                                        title="Finding an answer"
                                        defaultOpen
                                        className="bg-[var(--surface-subtle)]/70"
                                      />
                                    </div>
                                  </BubbleContent>
                                </Bubble>
                              ) : (
                                <>
                                  <Bubble
                                    align="start"
                                    variant="outline"
                                    className={assistantBubbleClass}
                                    data-streaming={isStreaming ? 'true' : undefined}
                                  >
                                    <BubbleContent className={assistantBubbleContentClass}>
                                      <StreamingResponse
                                        text={message.text}
                                        status={isStreaming ? 'streaming' : 'done'}
                                        speed={timing?.speed ?? 60}
                                        actions={false}
                                        className="session-stream text-[13.5px] leading-[1.65] text-[var(--text-primary)]"
                                      />
                                      <div className="mt-2 flex items-center justify-end">
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="xs"
                                          onClick={() => void handleSpeakMessage(message.id, message.text)}
                                          className="h-6 gap-1 rounded-full px-2 text-[11px] text-[var(--text-secondary)]"
                                          aria-label={speakingId === message.id ? 'Stop reading answer' : 'Read answer aloud'}
                                          title={speakingId === message.id ? 'Stop' : 'Read aloud (Bulbul TTS)'}
                                        >
                                          {speakingId === message.id ? (
                                            <Stop size={12} weight="fill" className="size-3" aria-hidden="true" />
                                          ) : (
                                            <SpeakerHigh size={12} weight="duotone" className="size-3" aria-hidden="true" />
                                          )}
                                          <span>{speakingId === message.id ? 'Stop' : 'Listen'}</span>
                                        </Button>
                                      </div>
                                    </BubbleContent>
                                  </Bubble>
                                  {citations.length > 0 ? (
                                    <MessageFooter
                                      role="group"
                                      aria-label="Sources"
                                      className="flex max-w-full flex-col items-stretch gap-1.5 px-0"
                                    >
                                      {isLatestAssistant && !isStreaming ? (
                                        <ContextCards
                                          label="Sources"
                                          className="max-w-full"
                                          items={citationCards(
                                            citations,
                                            showSessionInCitation,
                                            activateCitation,
                                          )}
                                        />
                                      ) : (
                                        <div className="flex flex-wrap gap-1.5">
                                          {citations.map((citation, index) => (
                                            <CitationChip
                                              key={`${citation.sessionId}-${citation.startTime ?? 'na'}-${index}`}
                                              citation={citation}
                                              showSession={showSessionInCitation}
                                              onClick={onCitationClick}
                                              href={citationHref ? citationHref(citation) : null}
                                            />
                                          ))}
                                        </div>
                                      )}
                                    </MessageFooter>
                                  ) : null}
                                </>
                              )}
                            </MessageContent>
                          </Message>
                        </MessageScrollerItem>
                      );
                    })}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton direction="end" />
              </MessageScroller>

              <div className="[--chat-composer-bg:var(--surface-panel)]">
                <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--chat-composer-bg,var(--surface-panel))] px-4 pt-3 pb-3">
                  {composer}
                </div>
                {notice ? (
                  <p className="flex items-center justify-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--chat-composer-bg,var(--surface-panel))] px-4 pb-2 text-center text-[11px] leading-[1.5] text-[var(--text-tertiary)]">
                    <Sparkle size={12} weight="duotone" className="size-3 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span>{notice}</span>
                  </p>
                ) : null}
              </div>
            </>
          </MessageScrollerProvider>
        </>
      )}
    </div>
  );
}
