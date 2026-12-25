/**
 * Beautiful-UI-inspired primitives (AI-native building blocks), rebuilt for
 * Ambient Notes with our warm-white tokens, Motion transitions and Phosphor
 * icons. They are presentation-only and composable with the shadcn components.
 *
 * Patterns adapted from https://beautifului.dev (MIT): Loading State (pixel
 * grid), Thinking (expandable trace), Streaming Text, Task Rows, Tool Chips,
 * Context Cards, Prompt Bar, Insight Cards, Agent Avatar, Code Block and
 * Selection Actions.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CaretDown,
  Check,
  CheckCircle,
  Circle,
  CircleNotch,
  Code,
  Copy,
  Lightbulb,
  Microphone,
  Quotes,
  Sparkle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

/* -------------------------------------------------------------------------- */
/* Loading State — pixel-grid loader with shimmer and elapsed time            */
/* -------------------------------------------------------------------------- */

export interface PixelLoadingStateProps {
  label?: string;
  /** Elapsed milliseconds; omit for an internal counter starting on mount. */
  elapsedMs?: number | null;
  className?: string;
}

export function PixelLoadingState({ label = 'Working', elapsedMs = null, className }: PixelLoadingStateProps) {
  const reduce = useReducedMotion();
  const [internalElapsed, setInternalElapsed] = useState(0);
  useEffect(() => {
    if (elapsedMs !== null) return undefined;
    const started = Date.now();
    const id = window.setInterval(() => setInternalElapsed(Date.now() - started), 100);
    return () => window.clearInterval(id);
  }, [elapsedMs]);
  const elapsed = elapsedMs ?? internalElapsed;
  const cells = useMemo(() => Array.from({ length: 25 }, (_, i) => i), []);
  return (
    <div className={cn('flex items-center gap-3', className)} role="status" aria-live="polite">
      <div className="grid shrink-0 grid-cols-5 gap-[3px]" aria-hidden="true">
        {cells.map((i) => (
          <motion.span
            key={i}
            className="size-[5px] rounded-[1.5px] bg-[var(--text-primary)]"
            initial={{ opacity: 0.16 }}
            animate={reduce ? { opacity: 0.4 } : { opacity: [0.16, 0.95, 0.16] }}
            transition={{ duration: 1.15, repeat: Infinity, ease: 'easeInOut', delay: ((i % 5) + Math.floor(i / 5)) * 0.07 }}
          />
        ))}
      </div>
      <span className="text-[12.5px] text-[var(--text-secondary)]">
        {label}
        <span className="ml-1.5 inline-block min-w-[34px] text-right text-[11.5px] tabular-nums text-[var(--text-tertiary)]">
          {(elapsed / 1000).toFixed(1)}s
        </span>
      </span>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Thinking — expandable trace of steps                                       */
/* -------------------------------------------------------------------------- */

export interface ThinkingStep {
  id: string;
  label: string;
  detail?: string;
  state?: 'pending' | 'active' | 'done' | 'failed';
}

export interface ThinkingTraceProps {
  steps: ThinkingStep[];
  title?: string;
  defaultOpen?: boolean;
  className?: string;
}

export function ThinkingTrace({ steps, title = 'Thinking', defaultOpen = true, className }: ThinkingTraceProps) {
  const [open, setOpen] = useState(defaultOpen);
  const active = steps.find((step) => step.state === 'active') ?? steps[steps.length - 1];
  return (
    <div className={cn('w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)]', className)}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-subtle)]/70 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
      >
        <motion.span
          className="inline-flex text-[var(--accent)]"
          animate={{ rotate: active?.state === 'active' ? [0, 14, -8, 0] : 0 }}
          transition={{ duration: 1.8, repeat: active?.state === 'active' ? Infinity : 0, ease: 'easeInOut' }}
        >
          <Sparkle size={15} weight="duotone" />
        </motion.span>
        <span className="font-medium text-[var(--text-primary)]">{title}</span>
        {!open && active ? <span className="truncate text-[var(--text-tertiary)]">· {active.label}</span> : null}
        <motion.span className="ml-auto text-[var(--text-tertiary)]" animate={{ rotate: open ? 180 : 0 }} transition={{ duration: 0.18 }}>
          <CaretDown size={11} weight="bold" aria-hidden="true" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="thinking-body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            <ol className="flex flex-col gap-0 border-t border-[var(--border-subtle)] px-3.5 py-2.5">
              {steps.map((step, index) => {
                const state = step.state ?? 'pending';
                return (
                  <li key={step.id} className="relative flex gap-2.5 pb-2.5 last:pb-0">
                    {index < steps.length - 1 ? (
                      <span className="absolute top-[15px] left-[6px] h-[calc(100%-11px)] w-px bg-[var(--border-default)]" aria-hidden="true" />
                    ) : null}
                    <span className="relative z-[1] mt-[3px] inline-flex size-[13px] shrink-0 items-center justify-center rounded-full bg-[var(--surface-card)] text-[var(--text-tertiary)]">
                      {state === 'done' ? (
                        <Check size={11} weight="bold" className="text-[var(--success)]" />
                      ) : state === 'active' ? (
                        <CircleNotch size={11} weight="bold" className="animate-spin text-[var(--accent)]" />
                      ) : state === 'failed' ? (
                        <WarningCircle size={11} weight="fill" className="text-[var(--danger)]" />
                      ) : (
                        <Circle size={9} weight="regular" />
                      )}
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span
                        className={cn(
                          'text-[12.5px] leading-snug',
                          state === 'active' ? 'font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]',
                        )}
                      >
                        {step.label}
                      </span>
                      {step.detail ? (
                        <span className="text-[11.5px] leading-snug text-[var(--text-tertiary)]">{step.detail}</span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Streaming Text — word-by-word reveal                                       */
/* -------------------------------------------------------------------------- */

export interface StreamingSourceChip {
  id: string;
  label: string;
  title?: string;
}

export interface StreamingTextProps {
  text: string;
  /** When true, reveal the text progressively (e.g. a just-arrived answer). */
  active?: boolean;
  sources?: StreamingSourceChip[];
  actions?: ReactNode;
  followUps?: Array<{ id: string; label: string; onClick: () => void }>;
  onSourceClick?: (id: string) => void;
  className?: string;
}

export function StreamingText({ text, active = false, sources, actions, followUps, onSourceClick, className }: StreamingTextProps) {
  const reduce = useReducedMotion();
  const words = useMemo(() => text.split(/(\s+)/), [text]);
  const [visible, setVisible] = useState(active && !reduce ? 0 : words.length);

  useEffect(() => {
    if (!active || reduce) {
      setVisible(words.length);
      return undefined;
    }
    setVisible(0);
    const step = Math.max(1, Math.ceil(words.length / 90));
    const id = window.setInterval(() => {
      setVisible((count) => {
        if (count + step >= words.length) {
          window.clearInterval(id);
          return words.length;
        }
        return count + step;
      });
    }, 16);
    return () => window.clearInterval(id);
  }, [active, reduce, words]);

  const shown = words.slice(0, visible).join('');
  const streaming = visible < words.length;

  return (
    <div className={cn('flex flex-col gap-2.5', className)}>
      <p className="text-[13px] leading-[1.62] whitespace-pre-wrap text-[var(--text-primary)]">
        {shown}
        {streaming ? <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-[var(--accent)]" aria-hidden="true" /> : null}
      </p>
      {!streaming && sources && sources.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {sources.map((source) => (
            <button
              key={source.id}
              type="button"
              onClick={() => onSourceClick?.(source.id)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
            >
              <Quotes size={10} />
              {source.label}
            </button>
          ))}
        </div>
      ) : null}
      {!streaming && (actions || (followUps && followUps.length > 0)) ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {actions}
          {followUps?.map((followUp) => (
            <Button key={followUp.id} type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[11.5px]" onClick={followUp.onClick}>
              {followUp.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Task Rows — live agent task status                                         */
/* -------------------------------------------------------------------------- */

export interface TaskRowItem {
  id: string;
  label: string;
  detail?: string;
  state: 'todo' | 'running' | 'done' | 'failed';
  progress?: number;
}

export interface TaskRowsProps {
  items: TaskRowItem[];
  className?: string;
}

export function TaskRows({ items, className }: TaskRowsProps) {
  return (
    <ul className={cn('flex flex-col divide-y divide-[var(--border-subtle)]', className)}>
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0">
          <span className="inline-flex size-4 shrink-0 items-center justify-center">
            {item.state === 'done' ? (
              <CheckCircle size={16} weight="fill" className="text-[var(--success)]" />
            ) : item.state === 'running' ? (
              <CircleNotch size={15} weight="bold" className="animate-spin text-[var(--accent)]" />
            ) : item.state === 'failed' ? (
              <WarningCircle size={16} weight="fill" className="text-[var(--danger)]" />
            ) : (
              <Circle size={14} className="text-[var(--text-tertiary)]" />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={cn('truncate text-[12.5px]', item.state === 'todo' ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]')}>
              {item.label}
            </span>
            {item.detail ? <span className="truncate text-[11px] text-[var(--text-tertiary)]">{item.detail}</span> : null}
            {item.state === 'running' && typeof item.progress === 'number' ? (
              <span className="mt-1 block h-[3px] w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                <span
                  className="block h-full rounded-full bg-[var(--accent)] transition-[width] duration-500"
                  style={{ width: `${Math.max(4, Math.min(100, item.progress))}%` }}
                />
              </span>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/* -------------------------------------------------------------------------- */
/* Tool Chips — compact tool call chips                                       */
/* -------------------------------------------------------------------------- */

export interface ToolChipItem {
  id: string;
  label: string;
  icon?: ReactNode;
  state?: 'idle' | 'active' | 'done';
}

export interface ToolChipsProps {
  items: ToolChipItem[];
  summary?: string;
  className?: string;
}

export function ToolChips({ items, summary, className }: ToolChipsProps) {
  if (items.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {summary ? <span className="mr-1 text-[11px] text-[var(--text-tertiary)]">{summary}</span> : null}
      {items.map((item) => (
        <span
          key={item.id}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
            item.state === 'active'
              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
              : 'border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]',
          )}
        >
          <span className="inline-flex text-[var(--text-tertiary)] [&>svg]:size-3">{item.icon ?? <Code size={12} />}</span>
          {item.label}
        </span>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Context Cards — retrieved knowledge chunks with sources                    */
/* -------------------------------------------------------------------------- */

export interface ContextCardItem {
  id: string;
  title: string;
  snippet: string;
  meta?: string;
  kind?: string;
  active?: boolean;
  onClick?: () => void;
}

export interface ContextCardsProps {
  items: ContextCardItem[];
  label?: string;
  className?: string;
}

export function ContextCards({ items, label, className }: ContextCardsProps) {
  if (items.length === 0) return null;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {label ? <span className="text-[10.5px] font-medium tracking-[0.08em] text-[var(--text-tertiary)] uppercase">{label}</span> : null}
      <div className="flex snap-x gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]">
        {items.map((item) => {
          const content = (
            <>
              <div className="flex items-center gap-1.5">
                {item.kind ? (
                  <span className="rounded-[5px] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-[var(--text-secondary)] uppercase">
                    {item.kind}
                  </span>
                ) : null}
                <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">{item.title}</span>
              </div>
              <p className="line-clamp-2 text-[11.5px] leading-[1.5] text-[var(--text-secondary)]">{item.snippet}</p>
              {item.meta ? <span className="text-[10.5px] text-[var(--text-tertiary)]">{item.meta}</span> : null}
            </>
          );
          const shared = cn(
            'flex w-[200px] shrink-0 snap-start flex-col gap-1 rounded-xl border p-2.5 text-left transition-colors',
            item.active
              ? 'border-[var(--accent-border)] bg-[var(--accent-softer)]'
              : 'border-[var(--border-subtle)] bg-[var(--surface-card)] hover:border-[var(--border-default)] hover:bg-[var(--surface-subtle)]/60',
          );
          return item.onClick ? (
            <button key={item.id} type="button" onClick={item.onClick} className={shared} title={item.meta}>
              {content}
            </button>
          ) : (
            <div key={item.id} className={shared} title={item.meta}>
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Prompt Bar — composer with @ sources, / commands, model hint               */
/* -------------------------------------------------------------------------- */

export interface PromptBarProps {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  placeholder?: string;
  busy?: boolean;
  disabled?: boolean;
  /** Source context chip, e.g. "This session" / "Whole library". */
  sourceLabel?: string;
  /** Model / mode hint, e.g. "Local mock AI" or "Sarvam 105B". */
  modelLabel?: string;
  hint?: string;
  autoFocus?: boolean;
  className?: string;
}

export function PromptBar({
  value,
  onValueChange,
  onSubmit,
  placeholder = 'Ask anything…',
  busy = false,
  disabled = false,
  sourceLabel,
  modelLabel,
  hint = '@ sources · / commands',
  autoFocus = false,
  className,
}: PromptBarProps) {
  const canSend = value.trim().length > 0 && !busy && !disabled;
  const submit = () => {
    if (!canSend) return;
    onSubmit();
  };
  return (
    <div
      className={cn(
        'flex w-full flex-col gap-2 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-card)] p-2.5 shadow-[var(--shadow-soft)] transition-[border-color,box-shadow] focus-within:border-[var(--border-strong)] focus-within:shadow-[0_0_0_3px_rgb(28_27_24/0.06)]',
        disabled && 'opacity-60',
        className,
      )}
    >
      <textarea
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        rows={1}
        aria-label={placeholder}
        className="max-h-32 min-h-[24px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-[1.55] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] field-sizing-content"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        {sourceLabel ? (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
            <Lightbulb size={11} weight="duotone" />
            {sourceLabel}
          </span>
        ) : null}
        {modelLabel ? <span className="text-[11px] text-[var(--text-tertiary)]">{modelLabel}</span> : null}
        <span className="hidden text-[11px] text-[var(--text-tertiary)] sm:inline">{hint}</span>
        <span className="ml-auto flex items-center gap-1">
          <span className="hidden items-center gap-1 text-[11px] text-[var(--text-tertiary)] sm:inline-flex">
            <Microphone size={12} />
            Enter to send
          </span>
          <Button
            type="button"
            size="icon"
            className="size-8 rounded-full"
            onClick={submit}
            disabled={!canSend}
            aria-label="Send message"
          >
            {busy ? <CircleNotch size={15} weight="bold" className="animate-spin" /> : <ArrowUp size={15} weight="bold" />}
          </Button>
        </span>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Insight Cards — paged insight cards with mini bar charts                   */
/* -------------------------------------------------------------------------- */

export interface InsightCardItem {
  id: string;
  title: string;
  value: string;
  caption?: string;
  bars?: number[];
  tone?: 'accent' | 'neutral' | 'success';
}

export interface InsightCardsProps {
  items: InsightCardItem[];
  className?: string;
}

export function InsightCards({ items, className }: InsightCardsProps) {
  const reduce = useReducedMotion();
  const [index, setIndex] = useState(0);
  const safeIndex = items.length === 0 ? 0 : Math.min(index, items.length - 1);
  const item = items[safeIndex];
  if (!item) return null;
  const move = (delta: number) => setIndex((current) => (current + delta + items.length) % items.length);
  return (
    <div className={cn('flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5', className)}>
      <div className="flex items-center gap-2">
        <span className="text-[10.5px] font-medium tracking-[0.08em] text-[var(--text-tertiary)] uppercase">Insights</span>
        <span className="rounded-full border border-[var(--border-subtle)] px-1.5 text-[10.5px] text-[var(--text-tertiary)]">{items.length}</span>
        <span className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon-xs" onClick={() => move(-1)} aria-label="Previous insight" disabled={items.length < 2}>
            <ArrowLeft size={13} />
          </Button>
          <Button type="button" variant="ghost" size="icon-xs" onClick={() => move(1)} aria-label="Next insight" disabled={items.length < 2}>
            <ArrowRight size={13} />
          </Button>
        </span>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={item.id}
          initial={{ opacity: 0, x: reduce ? 0 : 10 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: reduce ? 0 : -10 }}
          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          className="flex items-end gap-3"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[12px] text-[var(--text-secondary)]">{item.title}</span>
            <span
              className={cn(
                'font-serif text-[24px] leading-none font-medium tracking-[-0.01em]',
                item.tone === 'accent' ? 'text-[var(--accent)]' : item.tone === 'success' ? 'text-[var(--success)]' : 'text-[var(--text-primary)]',
              )}
            >
              {item.value}
            </span>
            {item.caption ? <span className="text-[11px] text-[var(--text-tertiary)]">{item.caption}</span> : null}
          </div>
          {item.bars && item.bars.length > 0 ? (
            <div className="flex h-11 shrink-0 items-end gap-[3px]" aria-hidden="true">
              {item.bars.map((height, barIndex) => (
                <motion.span
                  key={barIndex}
                  className={cn('w-[5px] rounded-full', item.tone === 'accent' ? 'bg-[var(--accent)]' : item.tone === 'success' ? 'bg-[var(--success)]' : 'bg-[var(--text-primary)]')}
                  initial={{ height: 0, opacity: 0.35 }}
                  animate={{ height: `${Math.max(8, Math.min(100, height))}%`, opacity: 0.45 + (height / 100) * 0.5 }}
                  transition={{ duration: 0.45, delay: barIndex * 0.04, ease: [0.22, 1, 0.36, 1] }}
                />
              ))}
            </div>
          ) : null}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Agent Avatar — a glass marble grown from the agent's name                  */
/* -------------------------------------------------------------------------- */

function hashName(name: string): number {
  let hash = 2166136261;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

export interface AgentAvatarProps {
  name?: string;
  size?: number;
  thinking?: boolean;
  className?: string;
}

export function AgentAvatar({ name = 'Ambient Notes', size = 28, thinking = false, className }: AgentAvatarProps) {
  const reduce = useReducedMotion();
  const hue = hashName(name) % 360;
  const hue2 = (hue + 42) % 360;
  const hue3 = (hue + 318) % 360;
  return (
    <motion.span
      className={cn('relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full', className)}
      style={{
        width: size,
        height: size,
        background: `radial-gradient(circle at 30% 25%, hsl(${hue} 78% 86%) 0%, hsl(${hue2} 62% 70%) 42%, hsl(${hue3} 48% 46%) 100%)`,
        boxShadow: 'inset 0 -3px 6px rgb(28 27 24 / 0.18), inset 0 2px 4px rgb(255 255 255 / 0.5)',
      }}
      animate={thinking && !reduce ? { scale: [1, 1.07, 1] } : { scale: 1 }}
      transition={thinking ? { duration: 1.6, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }}
      aria-hidden="true"
    >
      <span
        className="pointer-events-none absolute rounded-full bg-white/70 blur-[1px]"
        style={{ width: size * 0.3, height: size * 0.22, left: size * 0.16, top: size * 0.14 }}
      />
      <span
        className="pointer-events-none absolute rounded-full bg-white/25 blur-[3px]"
        style={{ width: size * 0.5, height: size * 0.5, right: size * 0.06, bottom: size * 0.04 }}
      />
    </motion.span>
  );
}

/* -------------------------------------------------------------------------- */
/* Code Block — line-numbered listing with copy                               */
/* -------------------------------------------------------------------------- */

export interface CodeBlockProps {
  code: string;
  language?: string;
  className?: string;
}

export function CodeBlock({ code, language, className }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);
  const lines = useMemo(() => code.replace(/\n$/, '').split('\n'), [code]);
  const copy = () => {
    try {
      void navigator.clipboard?.writeText(code);
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard unavailable
    }
  };
  return (
    <div className={cn('overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-inset)]', className)}>
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-tertiary)]">
          <Code size={12} />
          {language || 'code'}
        </span>
        <Button type="button" variant="ghost" size="icon-xs" onClick={copy} aria-label={copied ? 'Copied' : 'Copy code'}>
          {copied ? <Check size={12} weight="bold" /> : <Copy size={12} />}
        </Button>
      </div>
      <pre className="overflow-x-auto px-0 py-2 text-[12px] leading-[1.6]">
        <code className="block font-mono">
          {lines.map((line, index) => (
            <span key={index} className="flex">
              <span className="w-9 shrink-0 select-none pr-2 text-right text-[11px] text-[var(--text-tertiary)] tabular-nums">{index + 1}</span>
              <span className="whitespace-pre pr-4 text-[var(--text-primary)]">{line || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Selection Actions — highlight a passage and hand it to an action           */
/* -------------------------------------------------------------------------- */

export interface SelectionActionItem {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: (selectedText: string) => void;
}

export interface SelectionActionsProps {
  selectedText: string;
  actions: SelectionActionItem[];
  onDismiss?: () => void;
  className?: string;
}

export function SelectionActions({ selectedText, actions, onDismiss, className }: SelectionActionsProps) {
  const text = selectedText.trim();
  return (
    <AnimatePresence>
      {text.length > 0 ? (
        <motion.div
          initial={{ opacity: 0, y: 6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.97 }}
          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            'flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-1.5 py-1 shadow-[var(--shadow-floating)]',
            className,
          )}
          role="toolbar"
          aria-label="Selection actions"
        >
          <span className="max-w-[140px] truncate px-1.5 text-[11px] text-[var(--text-tertiary)]">“{text.slice(0, 48)}”</span>
          {actions.map((action) => (
            <Button
              key={action.id}
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 gap-1 px-2 text-[11.5px]"
              onClick={() => action.onSelect(text)}
            >
              {action.icon}
              {action.label}
            </Button>
          ))}
          {onDismiss ? (
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Dismiss selection actions" onClick={onDismiss}>
              <X size={12} />
            </Button>
          ) : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
