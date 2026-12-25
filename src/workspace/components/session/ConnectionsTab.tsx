import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import {
  ArrowsClockwise,
  CaretRight,
  CircleNotch,
  Network,
  Plus,
  Tag,
  X,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import type { SessionBundle } from '../../data/types';
import { loadSessionGraph } from '../../data';
import { addSessionConcept, removeSessionConcept } from '../../../storage/repository';
import type { LibraryGraph } from '../../../shared/graph';
import { ActionSwapBlurIcon } from '@/components/beui/action-swap-blur';
import { TextReveal } from '@/components/beui/text-reveal';
import { Magnetic } from '@/components/beui/magnetic';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { IconTip } from './IconTip';
import './session.css';

export interface ConnectionsTabProps {
  bundle: SessionBundle;
  /** Re-reads the session bundle after concept mutations (graph reloads itself). */
  onReloadBundle?: () => void;
}

interface RelatedSessionRow {
  sessionId: string;
  title: string;
  channel: string;
  playlistTitle: string | null;
  updatedAt: string;
  weight: number;
  sharedConcepts: string[];
}

interface SessionGraphData {
  graph: LibraryGraph;
  ego: LibraryGraph;
  related: RelatedSessionRow[];
}

const GRAPH_HEIGHT = 236;
const MAX_VISIBLE_SHARED = 3;
const MAX_CONCEPT_LENGTH = 48;

interface CanvasTheme {
  surface: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  border: string;
}

interface CanvasLinkPalette {
  surface: string;
  accent: string;
  border: string;
  related: string;
  relatedSoft: string;
  mention: string;
  mentionSoft: string;
}

interface LinkEndNode {
  id?: string | number;
  x?: number;
  y?: number;
  radius?: number;
}

interface LinkEnd {
  source?: unknown;
  target?: unknown;
  type?: string;
  weight?: number;
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function readCanvasTheme(): CanvasTheme {
  return {
    surface: cssVar('--surface-card', '#ffffff'),
    textPrimary: cssVar('--text-primary', '#1c1b18'),
    textSecondary: cssVar('--text-secondary', '#6e6b64'),
    accent: cssVar('--accent', '#d95f33'),
    border: cssVar('--border-default', '#e4e0d8'),
  };
}

function sessionHref(sessionId: string): string {
  return `#/session/${encodeURIComponent(sessionId)}`;
}

function truncateLabel(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/**
 * Resolves a force-graph link endpoint (a mutated node object, or an id before
 * the first simulation tick) into canvas coordinates. Returns null when the
 * endpoint has not been positioned yet so the caller can skip the link safely.
 */
function resolveLinkEnd(end: unknown, nodes: ReadonlyArray<LinkEndNode>): { x: number; y: number } | null {
  let node: LinkEndNode | undefined;
  if (end && typeof end === 'object') {
    node = end as LinkEndNode;
  } else if (typeof end === 'string' || typeof end === 'number') {
    node = nodes.find((candidate) => candidate.id === end);
  }
  if (!node) return null;
  const { x, y } = node;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

/** Measures a container width so the force-graph canvas can size itself. */
function useContainerWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const next = Math.floor(element.clientWidth);
      if (next > 0) setWidth((previous) => (previous === next ? previous : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

function RelatedSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden="true">
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-3"
        >
          <Skeleton className="size-8 shrink-0 rounded-[10px]" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3 w-[62%]" />
            <Skeleton className="h-2.5 w-[38%]" />
          </div>
          <Skeleton className="size-4 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/**
 * Connections tab: editable concept tags for the session, sessions that share
 * those concepts, and a compact local ego-graph centred on this session.
 * Everything is derived locally from persisted sessions (no network).
 */
export function ConnectionsTab({ bundle, onReloadBundle }: ConnectionsTabProps) {
  const sessionId = bundle.session.id;
  const concepts = useMemo(() => bundle.session.concepts ?? [], [bundle.session.concepts]);
  const conceptsKey = concepts.join('\u0001');

  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [shakeTick, setShakeTick] = useState(0);

  const [data, setData] = useState<SessionGraphData | null>(null);
  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const requestRef = useRef(0);
  const graphWrapRef = useRef<HTMLDivElement>(null);
  const graphWidth = useContainerWidth(graphWrapRef);
  const theme = useMemo(() => readCanvasTheme(), []);

  const triggerInputError = useCallback((message: string) => {
    setInputError(message);
    setShakeTick((tick) => tick + 1);
  }, []);

  // The error-state-shake recipe reverts its border + message after 3s; the
  // shake itself is a 280ms one-shot, so drop the class once it has played.
  useEffect(() => {
    if (!shakeTick) return undefined;
    const id = window.setTimeout(() => setShakeTick(0), 320);
    return () => window.clearTimeout(id);
  }, [shakeTick]);

  useEffect(() => {
    if (!inputError) return undefined;
    const id = window.setTimeout(() => setInputError(null), 3000);
    return () => window.clearTimeout(id);
  }, [inputError]);

  // Reset draft + data when switching sessions.
  useEffect(() => {
    setDraft('');
    setAdding(false);
    setRemoving(null);
    setData(null);
    setInputError(null);
    setShakeTick(0);
  }, [sessionId]);

  // Load the related sessions + ego graph; reload whenever concepts change.
  useEffect(() => {
    requestRef.current += 1;
    const token = requestRef.current;
    setGraphLoading(true);
    setGraphError(null);
    void (async () => {
      try {
        const result = await loadSessionGraph(sessionId);
        if (token !== requestRef.current) return;
        setData({
          graph: result.graph,
          ego: result.ego,
          related: result.related ?? [],
        });
      } catch (error) {
        if (token !== requestRef.current) return;
        setGraphError(
          error instanceof Error ? error.message : 'Could not load connections for this session.',
        );
      } finally {
        if (token === requestRef.current) setGraphLoading(false);
      }
    })();
    return () => {
      requestRef.current += 1;
    };
  }, [sessionId, conceptsKey, refreshTick]);

  const refreshConnections = useCallback(() => {
    setRefreshTick((value) => value + 1);
  }, []);

  const handleAddConcept = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const value = draft.trim();
      if (adding) return;
      if (!value) {
        triggerInputError('Type a concept first — e.g. caching.');
        return;
      }
      if (value.length > MAX_CONCEPT_LENGTH) {
        triggerInputError(`Keep concepts under ${MAX_CONCEPT_LENGTH} characters.`);
        toast.error(`Keep concepts under ${MAX_CONCEPT_LENGTH} characters.`);
        return;
      }
      setInputError(null);
      setAdding(true);
      try {
        const updated = await addSessionConcept(sessionId, value);
        if (!updated) {
          toast.error('Could not add that concept — the session may have been removed.');
          return;
        }
        const normalized = value.toLowerCase().replace(/\s+/g, ' ').trim();
        setDraft('');
        if (concepts.includes(normalized)) {
          toast.info('That concept is already on this session.');
        }
        onReloadBundle?.();
        refreshConnections();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not add that concept.');
      } finally {
        setAdding(false);
      }
    },
    [adding, concepts, draft, onReloadBundle, refreshConnections, sessionId, triggerInputError],
  );

  const handleRemoveConcept = useCallback(
    async (concept: string) => {
      if (removing) return;
      setRemoving(concept);
      try {
        const updated = await removeSessionConcept(sessionId, concept);
        if (!updated) {
          toast.error('Could not remove that concept — the session may have been removed.');
          return;
        }
        onReloadBundle?.();
        refreshConnections();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not remove that concept.');
      } finally {
        setRemoving(null);
      }
    },
    [onReloadBundle, refreshConnections, removing, sessionId],
  );

  const ego = data?.ego;
  const related = data?.related ?? [];

  // ForceGraph mutates its node/link objects, so hand it fresh copies.
  const graphData = useMemo(
    () => ({
      nodes: (ego?.nodes ?? []).map((node) => ({ ...node })),
      links: (ego?.links ?? []).map((link) => ({ ...link })),
    }),
    [ego],
  );
  const hasEgoContent = graphData.nodes.length > 0 && graphData.links.length > 0;

  const handleNodeClick = useCallback(
    (node: { type?: string; sessionId?: string }) => {
      if (node?.type !== 'session' || !node.sessionId) return;
      if (node.sessionId === sessionId) return;
      window.location.hash = `#/session/${encodeURIComponent(node.sessionId)}`;
    },
    [sessionId],
  );

  // Keeps the canvas render handlers stable across renders.
  const paintNode = useCallback(
    (
      node: {
        x?: number;
        y?: number;
        label?: string;
        type?: string;
        color?: string;
      },
      ctx: CanvasRenderingContext2D,
      globalScale: number,
    ) => {
      const x = node.x ?? 0;
      const y = node.y ?? 0;
      const isSession = node.type === 'session';
      const scale = Number.isFinite(globalScale) && globalScale > 0 ? globalScale : 1;
      const radius = isSession ? 5.5 : 3.5;
      const fontSize = (isSession ? 10.5 : 9.5) / scale;

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.fillStyle = node.color || theme.textSecondary;
      ctx.fill();
      if (isSession) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = theme.surface;
        ctx.stroke();
      }

      // Show concept labels only once zoomed in enough to read them.
      if (!isSession && scale < 0.95) return;
      const rawLabel = String(node.label ?? '');
      if (!rawLabel) return;
      const label = truncateLabel(rawLabel, isSession ? 18 : 12);
      ctx.font = `${isSession ? 600 : 500} ${fontSize}px Inter, ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const textY = y + radius + 2.5 / scale;
      ctx.lineWidth = 2.5 / scale;
      ctx.strokeStyle = theme.surface;
      ctx.strokeText(label, x, textY);
      ctx.fillStyle = isSession ? theme.textPrimary : theme.textSecondary;
      ctx.fillText(label, x, textY);
    },
    [theme],
  );

  const paintPointerArea = useCallback(
    (
      node: { x?: number; y?: number },
      color: string,
      ctx: CanvasRenderingContext2D,
    ) => {
      ctx.beginPath();
      ctx.arc(node.x ?? 0, node.y ?? 0, 8, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    },
    [],
  );

  const canvasFont = useMemo<CanvasLinkPalette>(
    () => ({
      surface: theme.surface,
      accent: theme.accent,
      border: theme.border,
      related: 'rgba(217, 95, 51, 0.92)',
      relatedSoft: 'rgba(217, 95, 51, 0.16)',
      mention: 'rgba(110, 107, 100, 0.62)',
      mentionSoft: 'rgba(110, 107, 100, 0.10)',
    }),
    [theme],
  );

  const graphNodes = graphData.nodes;

  // Custom link renderer: screen-space stroke widths, a soft underlay for
  // contrast, dashed mention links and a handmade arrowhead on related links.
  // (ForceGraph's default 1px-ish linkWidth / globalScale is nearly invisible.)
  const paintLink = useCallback(
    (link: LinkEnd, ctx: CanvasRenderingContext2D, globalScale: number) => {
      const scale = Number.isFinite(globalScale) && globalScale > 0 ? globalScale : 1;
      try {
        const source = resolveLinkEnd(link.source, graphNodes);
        const target = resolveLinkEnd(link.target, graphNodes);
        if (!source || !target) return;

        const dx = target.x - source.x;
        const dy = target.y - source.y;
        const length = Math.hypot(dx, dy);
        if (!Number.isFinite(length) || length < 0.5) return;
        const ux = dx / length;
        const uy = dy / length;

        const isRelated = link.type === 'related';
        const weight =
          typeof link.weight === 'number' && Number.isFinite(link.weight) ? link.weight : 1;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);

        if (isRelated) {
          const inset = 6 / scale;
          const ex = target.x - ux * inset;
          const ey = target.y - uy * inset;

          // Soft underlay gives the thin accent stroke presence on white.
          ctx.beginPath();
          ctx.moveTo(source.x, source.y);
          ctx.lineTo(ex, ey);
          ctx.strokeStyle = canvasFont.relatedSoft;
          ctx.lineWidth = 6 / scale;
          ctx.stroke();

          // Main stroke: fixed screen-space thickness scaled for zoom.
          ctx.beginPath();
          ctx.moveTo(source.x, source.y);
          ctx.lineTo(ex, ey);
          ctx.strokeStyle = canvasFont.related;
          ctx.lineWidth = Math.min(4, 2.1 + weight * 0.6) / scale;
          ctx.stroke();

          // Arrowhead just before the target node.
          const headLength = 6.5 / scale;
          const headHalf = 3.3 / scale;
          const baseX = ex - ux * headLength;
          const baseY = ey - uy * headLength;
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(baseX - uy * headHalf, baseY + ux * headHalf);
          ctx.lineTo(baseX + uy * headHalf, baseY - ux * headHalf);
          ctx.closePath();
          ctx.fillStyle = canvasFont.related;
          ctx.fill();
        } else {
          // Mentions: a soft halo under a dashed neutral hairline.
          ctx.beginPath();
          ctx.moveTo(source.x, source.y);
          ctx.lineTo(target.x, target.y);
          ctx.strokeStyle = canvasFont.mentionSoft;
          ctx.lineWidth = 4 / scale;
          ctx.stroke();

          ctx.beginPath();
          ctx.setLineDash([3 / scale, 4 / scale]);
          ctx.moveTo(source.x, source.y);
          ctx.lineTo(target.x, target.y);
          ctx.strokeStyle = canvasFont.mention;
          ctx.lineWidth = 1.6 / scale;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } catch {
        // A malformed or not-yet-positioned link should never break the canvas.
      } finally {
        ctx.restore();
      }
    },
    [canvasFont, graphNodes],
  );

  const linkCanvasObjectMode = useCallback(() => 'replace' as const, []);

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h2 className="font-serif text-[19px] leading-snug font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              <TextReveal as="span" text="Connections" stagger={0.025} blur={6} />
            </h2>
            <Badge
              variant="soft"
              className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
            >
              {concepts.length} {concepts.length === 1 ? 'concept' : 'concepts'}
            </Badge>
            {related.length > 0 ? (
              <Badge
                variant="soft"
                className="h-auto min-h-[22px] px-2.5 py-0.5 text-[11px] font-medium tabular-nums"
              >
                {related.length} related
              </Badge>
            ) : null}
          </div>
          <p className="text-[12.5px] leading-[1.5] text-[var(--text-secondary)]">
            Concepts link this session to the rest of your library — edit them to shape the map.
          </p>
        </div>
        <IconTip label="Reload connections">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refreshConnections}
            disabled={graphLoading}
            className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-[12px]"
            aria-label="Refresh connections"
          >
            <ActionSwapBlurIcon value={graphLoading ? 'loading' : 'idle'} className="size-3.5">
              {graphLoading ? (
                <CircleNotch size={14} className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowsClockwise size={14} className="size-3.5" aria-hidden="true" />
              )}
            </ActionSwapBlurIcon>
            <span>{graphLoading ? 'Refreshing' : 'Refresh'}</span>
          </Button>
        </IconTip>
      </header>

      <section aria-label="Concepts" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Concepts
          </h3>
          <span className="text-[11.5px] text-[var(--text-tertiary)]">Auto-extracted · editable</span>
        </div>

        {concepts.length > 0 ? (
          <ul className="flex flex-wrap items-center gap-1.5" aria-label="Session concepts">
            {concepts.map((concept) => {
              const busy = removing === concept;
              return (
                <li key={concept} className="session-reveal">
                  <Badge
                    variant="outline"
                    className="h-auto min-h-7 gap-0.5 rounded-full border-[var(--border-subtle)] bg-[var(--surface-card)] py-0.5 pr-0.5 pl-2.5 text-[12px] font-medium text-[var(--text-primary)] [&>svg]:pointer-events-auto"
                  >
                    <span className="max-w-[200px] truncate" title={concept}>
                      {concept}
                    </span>
                    <IconTip label={`Remove ${concept}`}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Remove concept ${concept}`}
                        disabled={busy}
                        onClick={() => void handleRemoveConcept(concept)}
                        className="size-5 rounded-full text-[var(--text-tertiary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        {busy ? (
                          <Spinner className="size-3" />
                        ) : (
                          <X size={12} className="size-3" aria-hidden="true" />
                        )}
                      </Button>
                    </IconTip>
                  </Badge>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-3.5 py-3 text-[12.5px] leading-[1.55] text-[var(--text-secondary)]">
            No concepts yet — add a few below, or regenerate the note, to connect this session to
            others in your library.
          </p>
        )}

        <form
          onSubmit={(event) => void handleAddConcept(event)}
          className="flex flex-col gap-1.5"
          noValidate
        >
          <div
            className={cn(
              't-input-wrap flex flex-col gap-1.5',
              inputError ? 'is-error' : '',
            )}
          >
            <div className="flex items-center gap-2">
            <InputGroup
              className={cn(
                't-input h-9 min-w-0 flex-1 rounded-full border-[var(--border-default)] bg-[var(--surface-card)] shadow-none has-[[data-slot=input-group-control]:focus-visible]:border-[var(--border-focus)] has-[[data-slot=input-group-control]:focus-visible]:ring-[3px] has-[[data-slot=input-group-control]:focus-visible]:ring-[rgb(28_27_24/0.07)]',
                inputError ? 'is-error border-[var(--danger)]' : '',
                shakeTick ? 'is-shaking' : '',
              )}
            >
              <InputGroupAddon
                align="inline-start"
                className={cn(
                  'pl-3',
                  inputError ? 'text-[var(--danger)]' : 'text-[var(--text-tertiary)]',
                )}
              >
                <Tag size={14} className="size-3.5" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (inputError) setInputError(null);
                }}
                placeholder="Add a concept, e.g. caching"
                aria-label="Add a concept"
                aria-invalid={inputError ? true : undefined}
                aria-describedby={inputError ? 'concept-input-error' : undefined}
                maxLength={MAX_CONCEPT_LENGTH}
                disabled={adding}
                autoComplete="off"
                className="h-8 px-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
              />
            </InputGroup>
            <Magnetic strength={0.2} className="shrink-0">
              <Button
                type="submit"
                size="sm"
                disabled={adding}
                className="h-9 shrink-0 gap-1.5 rounded-full px-4 text-[12.5px]"
              >
                <ActionSwapBlurIcon value={adding ? 'adding' : 'add'} className="size-3.5">
                  {adding ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Plus size={14} className="size-3.5" aria-hidden="true" />
                  )}
                </ActionSwapBlurIcon>
                <span>{adding ? 'Adding…' : 'Add'}</span>
              </Button>
            </Magnetic>
            </div>
            <p
              id="concept-input-error"
              className="t-error-msg pl-3.5 text-[11.5px] font-medium text-[var(--danger)]"
              role={inputError ? 'alert' : undefined}
            >
              {inputError ?? 'Type a concept first — e.g. caching.'}
            </p>
          </div>
        </form>
      </section>

      <section aria-label="Related sessions" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Related sessions
          </h3>
          {related.length > 0 ? (
            <span className="text-[11.5px] text-[var(--text-tertiary)]">Shared concepts</span>
          ) : null}
        </div>

        {graphLoading && related.length === 0 && !data ? (
          <div className="session-reveal">
            <RelatedSkeleton />
          </div>
        ) : graphError && !data ? (
          <Alert className="rounded-xl border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-3 text-[12.5px] text-[var(--text-primary)] [&>svg]:text-[var(--danger)]">
            <Network aria-hidden="true" />
            <AlertTitle className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              Couldn&apos;t load connections
            </AlertTitle>
            <AlertDescription className="text-[12px] leading-[1.5] text-[var(--text-secondary)]">
              {graphError}
            </AlertDescription>
          </Alert>
        ) : related.length === 0 ? (
          <div className="session-reveal">
            <Empty className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-inset)] px-5 py-7">
              <EmptyHeader className="gap-1.5">
                <EmptyMedia
                  variant="icon"
                  className="mb-1 size-11 rounded-[12px] bg-[var(--tile-lavender)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-5"
                >
                  <Network />
                </EmptyMedia>
                <EmptyTitle className="font-serif text-[18px] leading-snug font-medium tracking-[-0.01em] text-[var(--text-primary)]">
                  No related sessions yet
                </EmptyTitle>
                <EmptyDescription className="max-w-[42ch] text-[12.5px] leading-[1.6] text-[var(--text-secondary)]">
                  Add or generate concepts that appear in other sessions — matches will show up here
                  and in the mini map below.
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <ItemGroup role="list" className="gap-2">
            {related.map((item, rowIndex) => {
              const shared = item.sharedConcepts ?? [];
              const visibleShared = shared.slice(0, MAX_VISIBLE_SHARED);
              const hiddenShared = shared.length - visibleShared.length;
              return (
                <Item
                  key={item.sessionId}
                  asChild
                  variant="outline"
                  size="sm"
                  className="session-reveal group/related flex-nowrap gap-3 rounded-xl border-[var(--border-subtle)] bg-[var(--surface-card)] px-3.5 py-3 hover:border-[var(--border-default)] hover:bg-[var(--surface-card)]"
                  style={{ animationDelay: `${Math.min(rowIndex, 6) * 45}ms` }}
                >
                  <a
                    href={sessionHref(item.sessionId)}
                    title={`Open ${item.title}`}
                    aria-label={`Open related session ${item.title}${shared.length > 0 ? `, ${shared.length} shared ${shared.length === 1 ? 'concept' : 'concepts'}` : ''}`}
                  >
                    <ItemMedia
                      variant="icon"
                      className="size-8 shrink-0 self-start rounded-[10px] bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-4"
                    >
                      <Network className="size-4" aria-hidden="true" />
                    </ItemMedia>
                    <ItemContent className="min-w-0 gap-1">
                      <ItemTitle className="w-full min-w-0 truncate text-[13.5px] leading-snug font-semibold text-[var(--text-primary)]">
                        {item.title || 'Untitled session'}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] leading-[1.4] text-[var(--text-secondary)]">
                        <span className="min-w-0 truncate">
                          {[item.channel, item.playlistTitle].filter(Boolean).join(' · ') ||
                            'Playlist not set'}
                        </span>
                        {shared.length > 0 ? (
                          <span className="text-[var(--text-tertiary)]">
                            · {shared.length} shared
                          </span>
                        ) : null}
                      </ItemDescription>
                      {visibleShared.length > 0 ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {visibleShared.map((concept) => (
                            <Badge
                              key={concept}
                              variant="soft"
                              className="h-auto min-h-[20px] max-w-[150px] px-2 py-0.5 text-[10.5px] font-medium"
                              title={`Shared concept: ${concept}`}
                            >
                              <span className="min-w-0 truncate">{concept}</span>
                            </Badge>
                          ))}
                          {hiddenShared > 0 ? (
                            <span className="text-[10.5px] font-medium text-[var(--text-tertiary)]">
                              +{hiddenShared} more
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </ItemContent>
                    <ItemActions className="ml-auto shrink-0 self-center">
                      <CaretRight
                        size={16}
                        className="size-4 text-[var(--text-tertiary)] transition-transform group-hover/related:translate-x-0.5 group-hover/related:text-[var(--text-primary)]"
                        aria-hidden="true"
                      />
                    </ItemActions>
                  </a>
                </Item>
              );
            })}
          </ItemGroup>
        )}
      </section>

      <section aria-label="Connection map" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold tracking-[0.06em] text-[var(--text-secondary)] uppercase">
            Ego graph
          </h3>
          <span className="text-[11.5px] text-[var(--text-tertiary)]">
            Drag to explore · click a session to open
          </span>
        </div>

        <div
          ref={graphWrapRef}
          className="relative w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)]"
          style={{ height: GRAPH_HEIGHT }}
        >
          {graphWidth > 0 && hasEgoContent ? (
            <ForceGraph2D
              graphData={graphData}
              width={graphWidth}
              height={GRAPH_HEIGHT}
              backgroundColor={canvasFont.surface}
              nodeId="id"
              nodeLabel={(node) =>
                node.type === 'session'
                  ? `${node.label ?? 'Session'}${node.sessionId === sessionId ? ' (this session)' : ''}`
                  : `Concept: ${node.label ?? ''}`
              }
              nodeCanvasObject={paintNode}
              nodePointerAreaPaint={paintPointerArea}
              linkCanvasObjectMode={linkCanvasObjectMode}
              linkCanvasObject={paintLink}
              linkColor={(link: { type?: string }) =>
                link.type === 'related' ? canvasFont.related : canvasFont.mention
              }
              onNodeClick={(node) => handleNodeClick(node)}
              onNodeHover={(node) => {
                if (typeof document !== 'undefined') {
                  document.body.style.cursor =
                    node && node.type === 'session' && node.sessionId !== sessionId
                      ? 'pointer'
                      : 'default';
                }
              }}
              cooldownTicks={90}
              warmupTicks={24}
              d3VelocityDecay={0.35}
            />
          ) : null}

          {!hasEgoContent && !graphLoading && !graphError ? (
            <div className="absolute inset-0 flex items-center justify-center px-5">
              <Empty className="max-w-[300px] items-center gap-1 border-0 p-0 text-center">
                <EmptyHeader className="items-center gap-1 text-center">
                  <EmptyTitle className="text-[13px] font-semibold text-[var(--text-primary)]">
                    Nothing to map yet
                  </EmptyTitle>
                  <EmptyDescription className="text-[12px] leading-[1.5] text-[var(--text-secondary)]">
                    Add concepts to this session to see how it connects to the rest of your
                    library.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : null}

          {graphLoading && !hasEgoContent ? (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-[var(--surface-card)] text-[12px] text-[var(--text-secondary)]">
              <Spinner className="size-4" />
              <span>Mapping connections…</span>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
