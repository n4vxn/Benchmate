import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChatsCircle,
  Clock,
  Lightbulb,
  ListChecks,
  Sparkle,
  Trash,
  User,
} from '@phosphor-icons/react';
import type { ChatCitation, ChatMessage } from '../../data/types';
import { formatTimestamp } from '../../../shared/format';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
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
import { Skeleton } from '@/components/ui/skeleton';
import {
  AgentAvatar,
  ContextCards,
  PixelLoadingState,
  PromptBar,
  StreamingText,
  ThinkingTrace,
  type ContextCardItem,
  type ThinkingStep,
} from '@/components/beautiful';
import { ActionSwapBlurIcon } from '@/components/beui/action-swap-blur';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { AiStatus, type AiStatusState } from '@/components/rare/ai-status';
import { GlowOrb } from '@/components/rare/glow-orb';
import { VoiceMicButton } from '../session/VoiceMicButton';
import { cn } from '@/lib/utils';

export interface GlobalChatConversationProps {
  messages: ChatMessage[];
  suggestions: readonly string[];
  pending: boolean;
  placeholder: string;
  notice: ReactNode;
  onSend: (question: string) => void;
  onCitationClick: (citation: ChatCitation) => void;
  onDeleteMessage: (id: string) => void;
}

/* White cards with a warm hairline border; the user bubble is a black pill,
 * the assistant bubble a white card with the Beautiful UI agent marble. */
const assistantBubbleClass =
  'max-w-[min(90%,68ch)] [&>[data-slot=bubble-content]]:border-[var(--border-subtle)] [&>[data-slot=bubble-content]]:bg-[var(--surface-card)] [&>[data-slot=bubble-content]]:text-[var(--text-primary)] [&>[data-slot=bubble-content]]:shadow-none';
const assistantBubbleContentClass =
  'rounded-2xl rounded-tl-md border px-3.5 py-2.5 text-[13.5px] leading-[1.65]';
const userBubbleClass = 'max-w-[86%]';
const userBubbleContentClass =
  'rounded-2xl rounded-br-md bg-[var(--action-primary)] px-3.5 py-2 text-[13.5px] leading-[1.6] text-[var(--action-primary-fg)]';

const citationChipClass =
  'h-auto min-h-[26px] max-w-full cursor-pointer justify-start gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11.5px] leading-[1.3] font-medium whitespace-nowrap text-[var(--text-primary)] shadow-none hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:no-underline [&_svg]:size-3 [&_svg]:text-[var(--text-tertiary)]';

const SUGGESTION_STYLES = [
  { Icon: ListChecks, tile: 'bg-[var(--tile-sage)]', hint: 'Get the short version' },
  { Icon: Lightbulb, tile: 'bg-[var(--tile-lavender)]', hint: 'Key ideas worth remembering' },
  { Icon: ChatsCircle, tile: 'bg-[var(--tile-blush)]', hint: 'Grounded in the transcript' },
] as const;

const PROMPT_SOURCE_LABEL = 'Whole library';
const PROMPT_MODEL_LABEL = 'EmbeddingGemma 2';
const PROMPT_HINT = 'Type or tap mic to ask';

function suggestionParts(suggestion: string, index: number): { title: string; hint: string } {
  const style = SUGGESTION_STYLES[index % SUGGESTION_STYLES.length];
  const divider = suggestion.indexOf(' — ');
  if (divider > 0) {
    return { title: suggestion.slice(0, divider).trim(), hint: suggestion.slice(divider + 3).trim() };
  }
  return { title: suggestion.trim(), hint: style.hint };
}

function citationTime(citation: ChatCitation): { time: string | null; labelIsTime: boolean; rawLabel: string } {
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
  return { time, labelIsTime, rawLabel };
}

function CitationChip({
  citation,
  onClick,
}: {
  citation: ChatCitation;
  onClick?: (citation: ChatCitation) => void;
}) {
  const { time, labelIsTime, rawLabel } = citationTime(citation);
  const sessionTitle = (citation.sessionTitle ?? '').trim();
  const title = (labelIsTime ? '' : rawLabel) || sessionTitle || 'Session';
  const heading = time
    ? `Open ${sessionTitle ? `${sessionTitle} ` : 'session '}at ${time}`
    : `Open ${sessionTitle || 'session'}`;

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className={citationChipClass}
      onClick={() => onClick?.(citation)}
      title={heading}
    >
      {time ? <Clock className="shrink-0" weight="bold" aria-hidden="true" /> : null}
      {time ? <span className="shrink-0 font-semibold tabular-nums">{time}</span> : null}
      <span className="min-w-0 truncate">{title}</span>
    </Button>
  );
}

/** Citations rendered as Beautiful UI Context Cards (latest answer only). */
function toContextCards(
  citations: readonly ChatCitation[],
  onCitationClick: (citation: ChatCitation) => void,
): ContextCardItem[] {
  return citations.map((citation, index) => {
    const { time, labelIsTime, rawLabel } = citationTime(citation);
    const sessionTitle = (citation.sessionTitle ?? '').trim() || 'Untitled session';
    return {
      id: `${citation.sessionId}-${citation.startTime ?? 'na'}-${index}`,
      title: sessionTitle,
      snippet: labelIsTime || !rawLabel ? 'Cited passage from this session.' : rawLabel,
      kind: time ?? 'notes',
      meta: time ? `${sessionTitle} · ${time}` : sessionTitle,
      onClick: () => onCitationClick(citation),
    };
  });
}

function UserAvatar() {
  return (
    <MessageAvatar className="mt-0.5 size-7 min-w-0 self-start">
      <Avatar size="sm" className="size-7 after:border-[var(--border-subtle)]">
        <AvatarFallback className="bg-[var(--tile-lavender)] text-[var(--tile-icon)]">
          <User size={13} weight="duotone" aria-hidden="true" />
        </AvatarFallback>
      </Avatar>
    </MessageAvatar>
  );
}

function AssistantAvatar({ thinking = false }: { thinking?: boolean }) {
  return (
    <MessageAvatar className="mt-0.5 size-7 min-w-0 self-start group-has-data-[slot=message-footer]/message:translate-y-0">
      <AgentAvatar name="Benchmate" size={28} thinking={thinking} />
    </MessageAvatar>
  );
}

/**
 * Pending assistant row: a compact collapsible ThinkingTrace (cosmetic timed
 * steps driven by `pending`) + an AiStatus ("Thinking" → "Researching" →
 * "Writing") with a shimmer label. Replaced by the streamed answer when ready.
 */
function PendingAnswer() {
  const startedAtRef = useRef<number>(Date.now());
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const started = startedAtRef.current;
    const id = window.setInterval(() => setElapsed(Date.now() - started), 250);
    return () => window.clearInterval(id);
  }, []);

  const phase: 0 | 1 | 2 = elapsed < 800 ? 0 : elapsed < 1800 ? 1 : 2;
  const steps: ThinkingStep[] = [
    {
      id: 'search',
      label: 'Searching library',
      detail: 'Scanning transcripts, notes and slides',
      state: phase > 0 ? 'done' : 'active',
    },
    {
      id: 'read',
      label: 'Reading top sessions',
      detail: 'Ranking the strongest matches',
      state: phase > 1 ? 'done' : phase === 1 ? 'active' : 'pending',
    },
    {
      id: 'write',
      label: 'Writing answer',
      state: phase === 2 ? 'active' : 'pending',
    },
  ];
  const status: AiStatusState = phase === 0 ? 'thinking' : phase === 1 ? 'researching' : 'writing';

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ThinkingTrace
        steps={steps}
        title="Answering from your library"
        defaultOpen
        className="max-w-[min(90%,68ch)]"
      />
      <Bubble align="start" variant="outline" className={assistantBubbleClass}>
        <BubbleContent className={assistantBubbleContentClass}>
          <div
            className="flex flex-col gap-1"
            role="status"
            aria-label="Searching locally for an answer"
          >
            <AiStatus
              state={status}
              timer={false}
              className="h-5 gap-1.5 text-[12px] text-[var(--text-secondary)]"
            />
            <TextShimmer duration={1.8} className="text-[12.5px]">
              Searching locally…
            </TextShimmer>
          </div>
        </BubbleContent>
      </Bubble>
    </div>
  );
}

/**
 * Library-wide chat surface used by the global Chat view. Self-contained on
 * purpose (does not share the session chat component): it renders persisted
 * messages from storage, shows the centered hero + suggestion cards when the
 * log is empty, and docks a Beautiful UI PromptBar under the message scroller
 * once a question has been asked.
 */
export function GlobalChatConversation({
  messages,
  suggestions,
  pending,
  placeholder,
  notice,
  onSend,
  onCitationClick,
  onDeleteMessage,
}: GlobalChatConversationProps) {
  const [draft, setDraft] = useState('');

  // Track which assistant answers are freshly streamed in (word-by-word reveal
  // only for the newest arrival; persisted history renders fully).
  const seenIdsRef = useRef<Set<string>>(new Set());
  const wasPendingRef = useRef(pending);
  const [freshAnswerId, setFreshAnswerId] = useState<string | null>(null);

  useEffect(() => {
    const wasPending = wasPendingRef.current;
    wasPendingRef.current = pending;
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      if (message.pending) {
        seenIdsRef.current.add(message.id);
        continue;
      }
      if (seenIdsRef.current.has(message.id)) continue;
      seenIdsRef.current.add(message.id);
      if (wasPending) setFreshAnswerId(message.id);
    }
  }, [messages, pending]);

  const submit = (raw: string) => {
    const question = raw.trim();
    if (!question || pending) return;
    setDraft('');
    onSend(question);
  };

  const hasMessages = messages.length > 0;

  if (!hasMessages) {
    return (
      <div className="gchat-conversation">
        <MessageScrollerProvider autoScroll={false} defaultScrollPosition="start">
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport aria-label="Chat about your library">
              <MessageScrollerContent className="min-h-full px-5 py-8 sm:px-8">
                <div className="@container mx-auto my-auto flex w-full max-w-[760px] flex-col items-center gap-0">
                  <div className="flex max-w-[560px] flex-col items-center gap-3 text-center">
                    {/* Rare UI GlowOrb — decorative, never blocks clicks. */}
                    <div
                      className="pointer-events-none -mt-3 -mb-4 flex items-center justify-center"
                      aria-hidden="true"
                    >
                      <GlowOrb
                        state="idle"
                        size={76}
                        colors={['#f2a77f', '#f6d5ba', '#d95f33']}
                        rim="#d95f33"
                        className="pointer-events-none"
                      />
                    </div>
                    <TextReveal
                      as="h2"
                      text="Ask me anything."
                      split="word"
                      stagger={0.07}
                      delay={0.05}
                      yOffset="34%"
                      blur={10}
                      className="font-serif text-[32px] leading-[1.08] font-medium tracking-[-0.02em] text-balance text-[var(--text-primary)] sm:text-[38px]"
                    />
                    <p className="ws-reveal max-w-[440px] text-[14px] leading-[1.6] text-pretty text-[var(--text-secondary)]">
                      Answers come from your library&apos;s transcripts and notes — nothing leaves
                      this device.
                    </p>
                    {notice ? (
                      <span className="ws-reveal mt-0.5 inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1 text-[11.5px] leading-[1.4] font-medium text-[var(--text-secondary)]">
                        <Sparkle size={12} weight="duotone" className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                        <span className="min-w-0">{notice}</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="ws-reveal mt-7 w-full max-w-[660px]" style={{ animationDelay: '90ms' }}>
                    <PromptBar
                      value={draft}
                      onValueChange={setDraft}
                      onSubmit={() => submit(draft)}
                      placeholder={placeholder}
                      busy={pending}
                      disabled={pending}
                      sourceLabel={PROMPT_SOURCE_LABEL}
                      modelLabel={PROMPT_MODEL_LABEL}
                      hint={PROMPT_HINT}
                      autoFocus
                      className="w-full"
                    />
                  </div>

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
                            onClick={() => submit(suggestion)}
                            disabled={pending}
                            title={suggestion}
                            style={{ animationDelay: `${170 + index * 70}ms` }}
                            className="ws-reveal group/suggestion h-auto w-full flex-col items-start justify-start gap-0 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-4 text-left whitespace-normal shadow-none transition-[translate,background-color,border-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:bg-[var(--surface-card)] hover:shadow-[var(--shadow-soft)] active:translate-y-0 @[620px]:p-5"
                          >
                            <span
                              className={cn(
                                'mb-3.5 inline-flex size-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--tile-icon)] transition-transform duration-200 group-hover/suggestion:scale-105',
                                style.tile,
                              )}
                              aria-hidden="true"
                            >
                              <Icon size={17} weight="duotone" />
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
      </div>
    );
  }

  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant' && !message.pending);
  const lastAssistantId = lastAssistant?.id ?? null;

  return (
    <div className="gchat-conversation">
      <MessageScrollerProvider key="global-chat-log" autoScroll defaultScrollPosition="end">
        <MessageScroller className="min-h-0 flex-1">
          <MessageScrollerViewport aria-label="Chat about your library">
            <MessageScrollerContent
              aria-label="Chat about your library"
              className="gap-5 px-4 pt-5 pb-4 sm:px-5"
            >
              {messages.map((message) => {
                const isUser = message.role === 'user';
                const citations = message.citations ?? [];
                const isLatestAssistant = !isUser && !message.pending && message.id === lastAssistantId;
                const isFresh = message.id === freshAnswerId;
                const contextCards = isLatestAssistant ? toContextCards(citations, onCitationClick) : [];
                return (
                  <MessageScrollerItem key={message.id} messageId={message.id}>
                    <Message
                      align={isUser ? 'end' : 'start'}
                      className="animate-in fade-in slide-in-from-bottom-1 gap-2.5 duration-200"
                    >
                      {isUser ? <UserAvatar /> : <AssistantAvatar thinking={message.pending} />}
                      <MessageContent className="min-w-0 gap-1.5">
                        <MessageHeader
                          className={cn(
                            'min-h-5 justify-between px-0.5 text-[11px] font-medium text-[var(--text-tertiary)]',
                            isUser ? 'justify-end' : 'w-full max-w-[min(90%,68ch)]',
                          )}
                        >
                          {isUser ? (
                            <span>You</span>
                          ) : message.pending ? (
                            <span>Assistant</span>
                          ) : isLatestAssistant ? (
                            <AiStatus
                              state="done"
                              timer={false}
                              className="h-5 gap-1 text-[11.5px] text-[var(--text-tertiary)]"
                            />
                          ) : (
                            <span>Assistant</span>
                          )}
                          {!isUser && !message.pending ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => onDeleteMessage(message.id)}
                              aria-label="Delete this answer"
                              title="Delete this answer"
                              className="rounded-full text-[var(--text-tertiary)] opacity-70 hover:opacity-100"
                            >
                              <ActionSwapBlurIcon value="delete">
                                <Trash size={13} weight="duotone" />
                              </ActionSwapBlurIcon>
                            </Button>
                          ) : null}
                        </MessageHeader>
                        {isUser ? (
                          <Bubble align="end" variant="default" className={userBubbleClass}>
                            <BubbleContent className={userBubbleContentClass}>
                              <p className="whitespace-pre-wrap break-words">{message.text}</p>
                            </BubbleContent>
                          </Bubble>
                        ) : message.pending ? (
                          <PendingAnswer />
                        ) : (
                          <>
                            <Bubble align="start" variant="outline" className={assistantBubbleClass}>
                              <BubbleContent className={assistantBubbleContentClass}>
                                {isLatestAssistant ? (
                                  <StreamingText
                                    text={message.text}
                                    active={isFresh}
                                    className="gap-0 [&>p]:text-[13.5px] [&>p]:leading-[1.65]"
                                  />
                                ) : (
                                  <p className="whitespace-pre-wrap break-words">{message.text}</p>
                                )}
                              </BubbleContent>
                            </Bubble>
                            {citations.length > 0 && isLatestAssistant ? (
                              <MessageFooter
                                role="group"
                                aria-label="Sources"
                                className="block max-w-[min(90%,68ch)] px-0"
                              >
                                <ContextCards label="Sources" items={contextCards} />
                              </MessageFooter>
                            ) : citations.length > 0 ? (
                              <MessageFooter
                                role="group"
                                aria-label="Sources"
                                className="flex-wrap gap-1.5 px-0"
                              >
                                {citations.map((citation, index) => (
                                  <CitationChip
                                    key={`${citation.sessionId}-${citation.startTime ?? 'na'}-${index}`}
                                    citation={citation}
                                    onClick={onCitationClick}
                                  />
                                ))}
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
          <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 pt-3 pb-4">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <PromptBar
                  value={draft}
                  onValueChange={setDraft}
                  onSubmit={() => submit(draft)}
                  placeholder={placeholder}
                  busy={pending}
                  disabled={pending}
                  sourceLabel={PROMPT_SOURCE_LABEL}
                  modelLabel={PROMPT_MODEL_LABEL}
                  hint={PROMPT_HINT}
                  className="w-full"
                />
              </div>
              <VoiceMicButton
                disabled={pending}
                onTranscript={(text) => setDraft((prev) => (prev ? `${prev} ${text}` : text))}
                className="mb-1"
              />
            </div>
          </div>
          {notice ? (
            <p className="flex items-center justify-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 pb-2.5 text-center text-[11px] leading-[1.5] text-[var(--text-tertiary)]">
              <Sparkle size={12} weight="duotone" className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span>{notice}</span>
            </p>
          ) : null}
        </div>
      </MessageScrollerProvider>
    </div>
  );
}

/** Skeleton reveal while persisted chat history loads (transitions.dev/skeleton-reveal + Beautiful UI pixel loader). */
export function GlobalChatHistorySkeleton() {
  return (
    <div
      className="t-skel relative flex h-full min-h-[320px] w-full flex-col items-center justify-center gap-3.5 px-6 py-8"
      data-state="loading"
      aria-busy="true"
      aria-label="Loading chat"
    >
      <div className="t-skel-skeleton is-pulsing flex w-full flex-col items-center gap-3.5">
        <Skeleton className="h-8 w-[220px] rounded-full" />
        <Skeleton className="h-3.5 w-[min(320px,80%)] rounded-full" />
        <Skeleton className="mt-3 h-[54px] w-full max-w-[560px] rounded-full" />
      </div>
      <div className="absolute inset-0 z-10 flex items-center justify-center">
        <div className="rounded-full border border-[var(--border-subtle)] bg-card px-4 py-2.5 shadow-[var(--shadow-soft)]">
          <PixelLoadingState label="Loading chat" />
        </div>
      </div>
    </div>
  );
}
