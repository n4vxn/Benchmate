import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import type { ForceGraphMethods, LinkObject, NodeObject } from 'react-force-graph-2d';
import {
  ArrowsClockwise,
  ArrowSquareOut,
  CircleNotch,
  MagnifyingGlass,
  Play,
  Playlist as PlaylistIcon,
  ShareNetwork,
  Sparkle,
  Warning,
  X,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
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
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import { DigitSwap } from '@/components/beui/digit-swap';
import { Magnetic } from '@/components/beui/magnetic';
import { AnimatedCounter } from '@/components/rare/animated-counter';
import { InsightCards, PixelLoadingState, type InsightCardItem } from '@/components/beautiful';
import { cn } from '@/lib/utils';
import {
  relatedSessions,
  type GraphLink,
  type GraphNode,
  type LibraryGraph,
} from '../../shared/graph';
import type { LibraryData, SessionLibraryItem } from '../../shared/types';
import { errorMessage, formatRelativeTime } from '../../shared/ui-utils';
import { loadLibraryGraph } from '../data';
import { navigate, sessionHash, type SessionTab } from '../lib/router';
import './graph.css';

export interface GraphViewProps {
  library: LibraryData | null;
  onOpenSession: (sessionId: string, tab?: SessionTab) => void;
}

type TypeFilter = 'all' | 'session' | 'concept';

type FGNode = NodeObject<GraphNode>;
type FGLink = LinkObject<GraphNode, GraphLink>;
type FGMethods = ForceGraphMethods<FGNode, FGLink>;

const TYPE_OPTIONS: ReadonlyArray<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'session', label: 'Sessions' },
  { value: 'concept', label: 'Concepts' },
];

const MAX_SESSION_LABEL = 26;
const PANEL_CLOSE_CLEANUP_MS = 380;

/* Canvas colours (Canvas 2D can't resolve CSS custom properties). */
const MENTIONS_RGB = '110,107,100';
const RELATED_RGB = '217,95,51';
const RELATED_COLOR = '#d95f33';
/** Strong link colours for force-graph's own painters (arrows / particles). */
const LINK_MENTIONS = `rgba(${MENTIONS_RGB},0.74)`;
const LINK_RELATED = `rgba(${RELATED_RGB},0.88)`;
const RING_SELECTED = 'rgba(217,95,51,0.95)';
const HALO_COLOR = 'rgba(252,251,248,0.92)';
const LABEL_SESSION = 'rgba(28,27,24,0.86)';
const LABEL_CONCEPT = 'rgba(96,93,86,0.95)';
const RING_NODE = 'rgba(255,255,255,0.9)';

const EMPTY_GRAPH: LibraryGraph = { nodes: [], links: [] };

function nodeRadius(node: Pick<GraphNode, 'type' | 'weight'>): number {
  if (node.type === 'concept') return 3.4 + Math.min(4, Math.max(0, node.weight)) * 0.9;
  return 6 + Math.min(6, Math.max(0, node.weight)) * 0.85;
}

function nodeLabelText(node: GraphNode): string {
  if (node.type === 'concept') {
    return `#${node.label} — mentioned in ${node.weight} ${
      node.weight === 1 ? 'session' : 'sessions'
    }`;
  }
  return `${node.label}${node.subtitle ? ` · ${node.subtitle}` : ''}`;
}

function displayLabel(node: GraphNode): string {
  if (node.type === 'concept') return `#${node.label}`;
  return node.label.length > MAX_SESSION_LABEL
    ? `${node.label.slice(0, MAX_SESSION_LABEL - 1)}…`
    : node.label;
}

/* -------------------------------------------------------------------------- */
/* Link renderer (custom — force-graph's default lines divide by globalScale  */
/* and vanish at low alpha / sub-pixel widths on the warm-white canvas)       */
/* -------------------------------------------------------------------------- */

interface LinkEndpointObject {
  id?: string | number;
  x?: number;
  y?: number;
  type?: string;
  weight?: number;
}

type LinkEndpoint = string | number | LinkEndpointObject | null | undefined;
type DrawableLink = Omit<GraphLink, 'source' | 'target'> & {
  source: LinkEndpoint;
  target: LinkEndpoint;
};

function endpointId(end: LinkEndpoint): string {
  if (typeof end === 'string') return end;
  if (typeof end === 'number') return String(end);
  if (end && typeof end === 'object' && end.id !== undefined && end.id !== null) return String(end.id);
  return '';
}

function endpointPoint(end: LinkEndpoint): { x: number; y: number } | null {
  if (!end || typeof end !== 'object') return null;
  const { x, y } = end;
  if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
    return { x, y };
  }
  return null;
}

/**
 * Draws one graph link in force-graph's graph coordinate space. Pixel widths /
 * dashes are divided by globalScale so they stay constant on screen at any zoom.
 *  - mentions (session → concept): warm-gray dashed hairline + soft underlay.
 *  - related (session ↔ session): terracotta solid stroke scaled by weight, soft
 *    terracotta underlay and an arrowhead near the target.
 * Selecting a node dims unrelated links and brightens the ones touching it.
 */
function drawLink(
  link: DrawableLink,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  selectedId: string | null,
): void {
  const source = endpointPoint(link.source);
  const target = endpointPoint(link.target);
  if (!source || !target) return;

  const scale = Math.max(0.05, Number.isFinite(globalScale) ? globalScale : 1);
  const px = 1 / scale;
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 0.75) return;

  const selected = selectedId !== null;
  const incident =
    selected && (endpointId(link.source) === selectedId || endpointId(link.target) === selectedId);
  const dim = selected && !incident;
  const related = link.type === 'related';

  try {
    ctx.save();
    ctx.lineCap = 'round';

    if (related) {
      const weight = Number.isFinite(link.weight) ? Math.max(0, link.weight) : 1;
      const screenWidth = Math.min(4.5, 2.2 + weight * 0.7);
      const width = screenWidth * px;

      // Soft terracotta underlay keeps the connection perceptible on white.
      ctx.setLineDash([]);
      ctx.globalAlpha = dim ? 0.45 : 1;
      ctx.strokeStyle = `rgba(${RELATED_RGB},0.16)`;
      ctx.lineWidth = 6 * px;
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();

      // Main solid stroke: full opacity when incident / nothing selected, 0.3 dimmed.
      ctx.globalAlpha = dim ? 0.3 : 1;
      ctx.strokeStyle = LINK_RELATED;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();

      // Arrowhead near the target node.
      const targetObject =
        link.target && typeof link.target === 'object' ? (link.target as LinkEndpointObject) : null;
      const targetRadius =
        targetObject && typeof targetObject.type === 'string' && typeof targetObject.weight === 'number'
          ? nodeRadius({ type: targetObject.type, weight: targetObject.weight } as GraphNode)
          : 5;
      const arrowLength = 8 * px;
      const arrowHalf = 3.4 * px;
      const tipT = Math.max(0.5, Math.min(0.92, 1 - (targetRadius + 3 * px) / length));
      const tipX = source.x + dx * tipT;
      const tipY = source.y + dy * tipT;
      const angle = Math.atan2(dy, dx);
      const baseX = tipX - Math.cos(angle) * arrowLength;
      const baseY = tipY - Math.sin(angle) * arrowLength;
      const perpX = Math.cos(angle + Math.PI / 2);
      const perpY = Math.sin(angle + Math.PI / 2);

      ctx.fillStyle = RELATED_COLOR;
      ctx.beginPath();
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(baseX + perpX * arrowHalf, baseY + perpY * arrowHalf);
      ctx.lineTo(baseX - perpX * arrowHalf, baseY - perpY * arrowHalf);
      ctx.closePath();
      ctx.fill();
    } else {
      // Mentions: dashed warm-gray line + wide soft underlay.
      ctx.setLineDash([3 * px, 4 * px]);
      ctx.globalAlpha = dim ? 0.55 : 1;
      ctx.strokeStyle = `rgba(${MENTIONS_RGB},0.13)`;
      ctx.lineWidth = 4.6 * px;
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();

      ctx.globalAlpha = 1;
      ctx.strokeStyle = dim
        ? `rgba(${MENTIONS_RGB},0.35)`
        : incident
          ? `rgba(${MENTIONS_RGB},0.9)`
          : LINK_MENTIONS;
      ctx.lineWidth = 1.85 * px;
      ctx.beginPath();
      ctx.moveTo(source.x, source.y);
      ctx.lineTo(target.x, target.y);
      ctx.stroke();
    }
  } catch {
    // Canvas context unavailable mid-frame — skip this link.
  } finally {
    try {
      ctx.restore();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    } catch {
      // Ignore restore errors on a torn-down canvas.
    }
  }
}

function drawNode(
  node: FGNode,
  ctx: CanvasRenderingContext2D,
  globalScale: number,
  selectedId: string | null,
): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const r = nodeRadius(node);
  const scale = Math.max(globalScale, 0.05);
  const px = 1 / scale;
  const selected = node.id === selectedId;

  ctx.save();

  if (selected) {
    ctx.beginPath();
    ctx.arc(x, y, r + 3.2 * px, 0, 2 * Math.PI);
    ctx.lineWidth = 1.6 * px;
    ctx.strokeStyle = RING_SELECTED;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fillStyle = node.color;
  ctx.fill();

  if (node.type === 'session') {
    ctx.lineWidth = 1.2 * px;
    ctx.strokeStyle = RING_NODE;
    ctx.stroke();
  }

  const fontSize = Math.min(22, Math.max(5.5, 11.5 * px));
  ctx.font = `${node.type === 'session' ? 500 : 400} ${fontSize}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  const textY = y + r + 3 * px;
  const label = displayLabel(node);

  ctx.lineWidth = 3 * px;
  ctx.strokeStyle = HALO_COLOR;
  ctx.strokeText(label, x, textY);
  ctx.fillStyle = node.type === 'concept' ? LABEL_CONCEPT : LABEL_SESSION;
  ctx.fillText(label, x, textY);

  ctx.restore();
}

function paintPointerArea(node: FGNode, color: string, ctx: CanvasRenderingContext2D): void {
  const x = node.x ?? 0;
  const y = node.y ?? 0;
  const r = nodeRadius(node) + 4;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, 2 * Math.PI);
  ctx.fill();
}

/* -------------------------------------------------------------------------- */
/* Preview panel                                                              */
/* -------------------------------------------------------------------------- */

interface PreviewProps {
  node: GraphNode;
  graph: LibraryGraph;
  sessionById: Map<string, SessionLibraryItem>;
  onSelectNode: (nodeId: string) => void;
  onOpenSession: (sessionId: string) => void;
  onClose: () => void;
}

function SessionPreview({
  node,
  graph,
  sessionById,
  onSelectNode,
  onOpenSession,
  onClose,
}: PreviewProps) {
  const sessionId = node.sessionId ?? node.id;
  const record = sessionById.get(sessionId);
  const title = node.label.trim() || 'Untitled video';
  const concepts = useMemo(
    () =>
      graph.links
        .filter((link) => link.type === 'mentions' && link.source === node.id)
        .map((link) => graph.nodes.find((candidate) => candidate.id === link.target))
        .filter((candidate): candidate is GraphNode => Boolean(candidate)),
    [graph, node.id],
  );
  const related = useMemo(() => {
    const entries = relatedSessions(graph, sessionId);
    const items: Array<{ weight: number; session: GraphNode }> = [];
    for (const entry of entries) {
      const session = graph.nodes.find((candidate) => candidate.id === entry.sessionId);
      if (session) items.push({ weight: entry.weight, session });
    }
    return items;
  }, [graph, sessionId]);

  const hasNote = (record?.latestNoteVersion ?? null) !== null;
  const noteLabel = hasNote ? `v${record?.latestNoteVersion} draft` : 'No note yet';
  const updated = record?.updatedAt ? formatRelativeTime(record.updatedAt) : null;

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex items-start gap-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--tile-lavender)] text-[var(--tile-icon)]"
          aria-hidden="true"
        >
          <Play size={17} weight="fill" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="font-serif text-[19px] leading-tight font-medium tracking-[-0.01em] break-words text-[var(--text-primary)]">
            {title}
          </h2>
          <p className="truncate text-[12.5px] text-[var(--text-secondary)]">
            {node.subtitle || 'Unknown channel'}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close preview"
          title="Close preview"
          className="-mt-1 -mr-1 shrink-0 rounded-full text-[var(--text-secondary)]"
        >
          <X size={14} weight="bold" aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="soft" className="h-6 gap-1.5 px-2.5">
          <PlaylistIcon size={13} weight="duotone" aria-hidden="true" />
          {node.playlistTitle?.trim() || 'Standalone'}
        </Badge>
        <Badge
          variant={hasNote ? 'secondary' : 'outline'}
          className={cn('h-6 px-2.5 tabular-nums', !hasNote && 'text-[var(--text-secondary)]')}
        >
          {noteLabel}
        </Badge>
        {updated ? (
          <span className="text-[11.5px] text-[var(--text-tertiary)]">Updated {updated}</span>
        ) : null}
      </div>

      <Button asChild variant="default" className="w-full">
        <a
          href={sessionHash(sessionId, 'notes')}
          onClick={(event) => {
            event.preventDefault();
            onOpenSession(sessionId);
          }}
        >
          <ArrowSquareOut size={15} weight="bold" aria-hidden="true" />
          Open session
        </a>
      </Button>

      <Separator className="bg-[var(--border-subtle)]" />

      <div className="flex flex-col gap-2">
        <h3 className="text-[11.5px] font-medium tracking-[0.02em] text-[var(--text-tertiary)] uppercase">
          Concepts
        </h3>
        {concepts.length === 0 ? (
          <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
            No concepts extracted for this session yet.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {concepts.map((concept) => (
              <Button
                key={concept.id}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onSelectNode(concept.id)}
                className="h-6 max-w-full rounded-full px-2.5 text-[11.5px] font-medium"
                title={`#${concept.label}`}
              >
                <span className="truncate">#{concept.label}</span>
              </Button>
            ))}
          </div>
        )}
      </div>

      <Separator className="bg-[var(--border-subtle)]" />

      <div className="flex flex-col gap-2">
        <h3 className="text-[11.5px] font-medium tracking-[0.02em] text-[var(--text-tertiary)] uppercase">
          Related sessions
        </h3>
        {related.length === 0 ? (
          <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
            No related sessions yet — concepts shared with other videos will link them here.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {related.slice(0, 5).map(({ weight, session }) => {
              const relatedId = session.sessionId ?? session.id;
              return (
                <li key={relatedId}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpenSession(relatedId)}
                    className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left whitespace-normal"
                    title={`Open ${session.label}`}
                  >
                    <span
                      className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--tile-sage)] text-[var(--tile-icon)]"
                      aria-hidden="true"
                    >
                      <Play size={10} weight="fill" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {session.label}
                      </span>
                      <span className="text-[11px] text-[var(--text-tertiary)] tabular-nums">
                        {weight} shared {weight === 1 ? 'concept' : 'concepts'}
                      </span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function ConceptPreview({
  node,
  graph,
  onOpenSession,
  onClose,
}: {
  node: GraphNode;
  graph: LibraryGraph;
  onOpenSession: (sessionId: string) => void;
  onClose: () => void;
}) {
  const sessions = useMemo(
    () =>
      graph.links
        .filter((link) => link.type === 'mentions' && link.target === node.id)
        .map((link) => graph.nodes.find((candidate) => candidate.id === link.source))
        .filter((candidate): candidate is GraphNode => Boolean(candidate)),
    [graph, node.id],
  );

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex items-start gap-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--tile-cream)] text-[var(--tile-icon)]"
          aria-hidden="true"
        >
          <ShareNetwork size={17} weight="duotone" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="font-serif text-[19px] leading-tight font-medium tracking-[-0.01em] break-words text-[var(--text-primary)]">
            #{node.label}
          </h2>
          <p className="text-[12.5px] text-[var(--text-secondary)] tabular-nums">
            Mentioned in {node.weight} {node.weight === 1 ? 'session' : 'sessions'}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label="Close preview"
          title="Close preview"
          className="-mt-1 -mr-1 shrink-0 rounded-full text-[var(--text-secondary)]"
        >
          <X size={14} weight="bold" aria-hidden="true" />
        </Button>
      </div>

      <Separator className="bg-[var(--border-subtle)]" />

      {sessions.length === 0 ? (
        <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          No sessions mention this concept yet.
        </p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-1">
          {sessions.map((session) => {
            const sessionId = session.sessionId ?? session.id;
            return (
              <li key={session.id}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onOpenSession(sessionId)}
                  className="h-auto w-full justify-start gap-2.5 rounded-lg px-2 py-2 text-left whitespace-normal"
                  title={`Open ${session.label}`}
                >
                  <span
                    className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--tile-lavender)] text-[var(--tile-icon)]"
                    aria-hidden="true"
                  >
                    <Play size={10} weight="fill" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                      {session.label}
                    </span>
                    <span className="truncate text-[11px] text-[var(--text-tertiary)]">
                      {session.playlistTitle?.trim() || 'Standalone'}
                    </span>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Insight helpers                                                            */
/* -------------------------------------------------------------------------- */

function normalizeBars(values: number[]): number[] {
  const sorted = values.slice().sort((a, b) => b - a).slice(0, 8);
  const max = Math.max(1, ...sorted);
  while (sorted.length < 8) sorted.push(0);
  return sorted.map((value) => (value <= 0 ? 6 : Math.max(12, Math.round((value / max) * 100))));
}

function buildInsights(graph: LibraryGraph | null): InsightCardItem[] {
  if (!graph) return [];
  const sessions = graph.nodes.filter((node) => node.type === 'session');
  const concepts = graph.nodes.filter((node) => node.type === 'concept');
  const relatedLinks = graph.links.filter((link) => link.type === 'related');
  const mentionLinks = graph.links.filter((link) => link.type === 'mentions');

  const degree = new Map<string, number>();
  for (const link of graph.links) {
    degree.set(link.source, (degree.get(link.source) ?? 0) + 1);
    degree.set(link.target, (degree.get(link.target) ?? 0) + 1);
  }

  const topConcept = concepts.slice().sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label))[0];
  const avgMentions =
    concepts.length > 0 ? concepts.reduce((sum, node) => sum + node.weight, 0) / concepts.length : 0;
  const topLabel = topConcept
    ? topConcept.label.length > 15
      ? `${topConcept.label.slice(0, 14)}…`
      : topConcept.label
    : '—';

  return [
    {
      id: 'sessions',
      title: 'Sessions mapped',
      value: String(sessions.length),
      caption: `${relatedLinks.length} related ${relatedLinks.length === 1 ? 'pair' : 'pairs'} across them`,
      bars: normalizeBars(sessions.map((node) => degree.get(node.id) ?? 0)),
      tone: 'neutral',
    },
    {
      id: 'concepts',
      title: 'Concepts extracted',
      value: String(concepts.length),
      caption: concepts.length > 0 ? `${avgMentions.toFixed(1)} sessions per concept` : 'No concepts yet',
      bars: normalizeBars(concepts.map((node) => node.weight)),
      tone: 'success',
    },
    {
      id: 'links',
      title: 'Connections',
      value: String(graph.links.length),
      caption: `${mentionLinks.length} mentions · ${relatedLinks.length} related`,
      bars: normalizeBars(relatedLinks.map((link) => link.weight)),
      tone: 'accent',
    },
    {
      id: 'top-concept',
      title: 'Most connected concept',
      value: topLabel === '—' ? '—' : `#${topLabel}`,
      caption: topConcept
        ? `Mentioned in ${topConcept.weight} ${topConcept.weight === 1 ? 'session' : 'sessions'}`
        : 'Add notes to extract concepts',
      bars: normalizeBars(concepts.map((node) => node.weight)),
      tone: 'accent',
    },
  ];
}

/* -------------------------------------------------------------------------- */
/* Graph view                                                                 */
/* -------------------------------------------------------------------------- */

export function GraphView({ library, onOpenSession }: GraphViewProps) {
  const [graph, setGraph] = useState<LibraryGraph | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [playlistFilter, setPlaylistFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [layoutKey, setLayoutKey] = useState(0);

  // Panel reveal state: keep the last node around while the closing slide plays.
  const [panelNode, setPanelNode] = useState<GraphNode | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelTimerRef = useRef<number | null>(null);
  const panelScrollTimerRef = useRef<number | null>(null);
  const panelOpenRef = useRef(false);
  const panelWrapRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageWidthRef = useRef(0);

  // Sliding tabs pill.
  const tabRefs = useRef<Record<TypeFilter, HTMLButtonElement | null>>({
    all: null,
    session: null,
    concept: null,
  });
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const typeFilterRef = useRef<TypeFilter>(typeFilter);
  typeFilterRef.current = typeFilter;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<FGMethods | undefined>(undefined);
  const ticketRef = useRef(0);
  const fittedKeyRef = useRef(-1);
  const [dims, setDims] = useState({ width: 800, height: 520 });

  const loadGraph = useCallback(async (options: { notify?: boolean; resetView?: boolean } = {}) => {
    const ticket = (ticketRef.current += 1);
    setLoading(true);
    try {
      const next = await loadLibraryGraph();
      if (ticket !== ticketRef.current) return;
      setGraph(next);
      setError(null);
      if (options.resetView) {
        setSelectedId(null);
        setLayoutKey((current) => current + 1);
      }
      if (options.notify) toast.success('Graph refreshed');
    } catch (loadError) {
      if (ticket !== ticketRef.current) return;
      const message = errorMessage(loadError);
      setError(message);
      if (options.notify) toast.error(`Could not refresh graph: ${message}`);
    } finally {
      if (ticket === ticketRef.current) setLoading(false);
    }
  }, []);

  // Load once, then reload quietly whenever the library changes (CRUD, sync).
  const librarySignature = useMemo(() => {
    if (!library) return 'none';
    const ids = [
      ...library.playlists.flatMap((group) => [group.playlist.id, group.playlist.title, ...group.sessions.map((session) => session.id)]),
      ...library.standalone.map((session) => session.id),
    ];
    return `${library.generatedAt}:${ids.length}:${ids.join('|')}`;
  }, [library]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph, librarySignature]);

  useEffect(
    () => () => {
      ticketRef.current += 1;
      if (panelTimerRef.current !== null) window.clearTimeout(panelTimerRef.current);
      if (panelScrollTimerRef.current !== null) window.clearTimeout(panelScrollTimerRef.current);
    },
    [],
  );

  // Track the graph stage width so we know when the preview stacks below the canvas.
  useEffect(() => {
    const element = stageRef.current;
    if (!element) return;
    const measure = () => {
      stageWidthRef.current = element.clientWidth;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const sessionById = useMemo(() => {
    const map = new Map<string, SessionLibraryItem>();
    if (!library) return map;
    for (const group of library.playlists) {
      for (const session of group.sessions) map.set(session.id, session);
    }
    for (const session of library.standalone) map.set(session.id, session);
    return map;
  }, [library]);

  const playlistOptions = useMemo(() => {
    const options: Array<{ value: string; label: string; count: number }> = [];
    if (!library) return options;
    for (const group of library.playlists) {
      options.push({
        value: group.playlist.id,
        label: group.playlist.title.trim() || 'Untitled playlist',
        count: group.sessions.length,
      });
    }
    if (library.standalone.length > 0) {
      options.push({ value: 'standalone', label: 'Standalone', count: library.standalone.length });
    }
    return options;
  }, [library]);

  // Reset a stale playlist filter after playlists are renamed/removed.
  useEffect(() => {
    if (playlistFilter === 'all') return;
    if (!playlistOptions.some((option) => option.value === playlistFilter)) {
      setPlaylistFilter('all');
    }
  }, [playlistFilter, playlistOptions]);

  const filtered = useMemo<LibraryGraph>(() => {
    if (!graph) return EMPTY_GRAPH;
    const allNodes = graph.nodes;
    const allLinks = graph.links;
    const query = search.trim().toLowerCase();

    const passesType = (node: GraphNode): boolean => {
      if (typeFilter === 'all') return true;
      return node.type === typeFilter;
    };

    // Playlist scope: matching sessions plus every concept (so links survive).
    let scoped: GraphNode[];
    if (playlistFilter === 'all') {
      scoped = allNodes.filter(passesType);
    } else if (playlistFilter === 'standalone') {
      scoped = allNodes.filter((node) =>
        node.type === 'session' ? (passesType(node) && node.playlistId == null) : passesType(node),
      );
    } else {
      const playlistSessionIds = new Set(
        allNodes
          .filter(
            (node) =>
              node.type === 'session' &&
              node.playlistId === playlistFilter &&
              (typeFilter === 'all' || typeFilter === 'session'),
          )
          .map((node) => node.id),
      );
      const relatedConceptIds = new Set(
        allLinks
          .filter((link) => link.type === 'mentions' && playlistSessionIds.has(link.source))
          .map((link) => link.target),
      );
      scoped = allNodes.filter((node) => {
        if (!passesType(node)) return false;
        if (node.type === 'session') return playlistSessionIds.has(node.id);
        return relatedConceptIds.has(node.id);
      });
    }

    let kept: GraphNode[];
    if (!query) {
      kept = scoped;
    } else {
      const scopedIds = new Set(scoped.map((node) => node.id));
      const matches = new Set(
        scoped.filter((node) => node.label.toLowerCase().includes(query)).map((node) => node.id),
      );
      const withNeighbors = new Set(matches);
      for (const link of allLinks) {
        if (!scopedIds.has(link.source) || !scopedIds.has(link.target)) continue;
        if (matches.has(link.source)) withNeighbors.add(link.target);
        if (matches.has(link.target)) withNeighbors.add(link.source);
      }
      kept = scoped.filter((node) => withNeighbors.has(node.id));
    }

    const keptIds = new Set(kept.map((node) => node.id));
    return {
      nodes: kept.map((node) => ({ ...node })),
      links: allLinks
        .filter((link) => keptIds.has(link.source) && keptIds.has(link.target))
        .map((link) => ({ ...link })),
    };
  }, [graph, search, playlistFilter, typeFilter]);

  // Deselect when the selected node is filtered out.
  useEffect(() => {
    if (!selectedId) return;
    if (!filtered.nodes.some((node) => node.id === selectedId)) setSelectedId(null);
  }, [filtered, selectedId]);

  const selectedNode = useMemo(
    () => (selectedId ? (graph?.nodes.find((node) => node.id === selectedId) ?? null) : null),
    [graph, selectedId],
  );

  // Keep the preview drawer mounted while its closing slide plays.
  useEffect(() => {
    if (selectedNode) {
      const wasOpen = panelOpenRef.current;
      panelOpenRef.current = true;
      if (panelTimerRef.current !== null) {
        window.clearTimeout(panelTimerRef.current);
        panelTimerRef.current = null;
      }
      setPanelNode(selectedNode);
      setPanelOpen(true);
      if (!wasOpen && panelScrollTimerRef.current === null) {
        // Stacked layout (< 980px stage): bring the revealed preview into view.
        panelScrollTimerRef.current = window.setTimeout(() => {
          panelScrollTimerRef.current = null;
          if (stageWidthRef.current > 0 && stageWidthRef.current < 980) {
            const reduce =
              typeof window.matchMedia === 'function' &&
              window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            panelWrapRef.current?.scrollIntoView({
              behavior: reduce ? 'auto' : 'smooth',
              block: 'end',
            });
          }
        }, 120);
      }
      return;
    }
    panelOpenRef.current = false;
    setPanelOpen(false);
    if (panelTimerRef.current !== null) window.clearTimeout(panelTimerRef.current);
    panelTimerRef.current = window.setTimeout(() => {
      panelTimerRef.current = null;
      setPanelNode(null);
    }, PANEL_CLOSE_CLEANUP_MS);
  }, [selectedNode]);

  const hasGraphNodes = (graph?.nodes.length ?? 0) > 0;
  const hasVisibleNodes = filtered.nodes.length > 0;

  const insights = useMemo(() => buildInsights(graph), [graph]);
  const sessionCount = useMemo(
    () => (graph?.nodes ?? []).filter((node) => node.type === 'session').length,
    [graph],
  );
  const conceptCount = useMemo(
    () => (graph?.nodes ?? []).filter((node) => node.type === 'concept').length,
    [graph],
  );
  const linkCount = graph?.links.length ?? 0;

  /* ----------------------------- Sliding tabs ------------------------------ */

  const placePill = useCallback((animate: boolean) => {
    const active = tabRefs.current[typeFilterRef.current];
    const pill = pillRef.current;
    if (!active || !pill) return;
    if (!animate) pill.style.transition = 'none';
    pill.style.width = `${active.offsetWidth}px`;
    pill.style.transform = `translateX(${active.offsetLeft}px)`;
    if (!animate) {
      // Force a reflow so restoring the transition does not animate this snap.
      void pill.offsetWidth;
      pill.style.transition = '';
    }
  }, []);

  useEffect(() => {
    placePill(false);
    const onResize = () => placePill(false);
    window.addEventListener('resize', onResize);
    const raf = window.requestAnimationFrame(() => placePill(false));
    const timer = window.setTimeout(() => placePill(false), 80);
    return () => {
      window.removeEventListener('resize', onResize);
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [placePill]);

  useEffect(() => {
    placePill(true);
  }, [typeFilter, placePill]);

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = TYPE_OPTIONS.findIndex((option) => option.value === typeFilter);
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = TYPE_OPTIONS[(index + delta + TYPE_OPTIONS.length) % TYPE_OPTIONS.length]?.value;
    if (!next) return;
    setTypeFilter(next);
    tabRefs.current[next]?.focus();
  };

  /* ------------------------------ Canvas sizing ----------------------------- */

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(240, Math.round(rect.width));
      const height = Math.max(300, Math.round(rect.height));
      setDims((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasGraphNodes, hasVisibleNodes, loading]);

  // Spread the force layout so links and labels stay readable, then let the
  // simulation cool down on its own (onEngineStop fits the camera once).
  useEffect(() => {
    if (!hasVisibleNodes) return;
    const fg = fgRef.current;
    if (!fg) return;
    try {
      const charge = fg.d3Force('charge') as
        | { strength?: (value: number) => unknown; distanceMax?: (value: number) => unknown }
        | undefined;
      charge?.strength?.(-230);
      charge?.distanceMax?.(580);
      const link = fg.d3Force('link') as { distance?: (value: unknown) => unknown } | undefined;
      link?.distance?.((candidate: { type?: string }) => (candidate?.type === 'related' ? 72 : 90));
      fg.d3ReheatSimulation?.();
    } catch {
      // Force engine not ready: the default layout still renders.
    }
  }, [layoutKey, hasVisibleNodes]);

  // Re-frame the graph whenever the canvas resizes (viewport, sidebar toggle or
  // preview drawer opening) so nodes never sit outside the visible area.
  useEffect(() => {
    if (!hasVisibleNodes) return;
    const timer = window.setTimeout(() => {
      try {
        fgRef.current?.zoomToFit(250, 52);
      } catch {
        // Engine not ready yet; onEngineStop will fit once the layout settles.
      }
    }, 160);
    return () => window.clearTimeout(timer);
  }, [dims.width, dims.height, hasVisibleNodes]);

  // Re-frame after the filter graph data changes.
  useEffect(() => {
    if (!hasVisibleNodes) return;
    const timer = window.setTimeout(() => {
      try {
        fgRef.current?.zoomToFit(320, 52);
      } catch {
        // Engine not ready yet.
      }
    }, 520);
    return () => window.clearTimeout(timer);
  }, [filtered, hasVisibleNodes]);

  const handleEngineStop = useCallback(() => {
    if (fittedKeyRef.current === layoutKey) return;
    fittedKeyRef.current = layoutKey;
    try {
      fgRef.current?.zoomToFit(350, 52);
    } catch {
      // Canvas not measurable yet; the default camera still frames the graph.
    }
  }, [layoutKey]);

  const handleRefresh = useCallback(() => {
    void loadGraph({ notify: true, resetView: true });
  }, [loadGraph]);

  const clearFilters = () => {
    setSearch('');
    setPlaylistFilter('all');
    setTypeFilter('all');
  };

  const showEmpty = graph !== null && !hasGraphNodes;

  /* --------------------------------- Render --------------------------------- */

  let canvasArea;
  if (!graph && loading) {
    canvasArea = (
      <div
        className="t-skel relative flex h-full min-h-[420px] w-full flex-col gap-4 p-5"
        data-state="loading"
        aria-busy="true"
      >
        <div className="t-skel-skeleton is-pulsing flex h-full w-full flex-col gap-4">
          <Skeleton className="h-8 w-44 rounded-full bg-[var(--surface-subtle)]" />
          <Skeleton className="min-h-[320px] flex-1 rounded-2xl bg-[var(--surface-subtle)]" />
        </div>
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <div className="rounded-full border border-[var(--border-subtle)] bg-card px-4 py-2.5 shadow-[var(--shadow-soft)]">
            <PixelLoadingState label="Loading graph" />
          </div>
        </div>
      </div>
    );
  } else if (!graph && error) {
    canvasArea = (
      <div className="flex h-full min-h-[420px] w-full items-center justify-center p-6">
        <Alert variant="destructive" className="ws-shake max-w-md rounded-2xl bg-card">
          <Warning weight="duotone" aria-hidden="true" />
          <AlertTitle>Couldn&apos;t build the graph</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          <AlertAction>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void loadGraph({ notify: false })}
              className="rounded-full"
            >
              Retry
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  } else if (showEmpty) {
    canvasArea = (
      <div className="ws-reveal flex h-full min-h-[420px] w-full items-center justify-center p-6">
        <Empty className="max-w-md border-0 p-0">
          <EmptyHeader className="gap-2.5">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-14 rounded-2xl bg-[var(--tile-cream)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-6"
            >
              <ShareNetwork weight="duotone" aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="font-serif text-[24px] leading-tight font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              <TextReveal as="span" text="Nothing to map yet" split="word" stagger={0.05} yOffset="30%" blur={8} />
            </EmptyTitle>
            <EmptyDescription className="max-w-sm text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              The graph links your sessions through the concepts extracted into their notes. Load
              the sample library from Home to see connections appear.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline" className="bg-card">
              <a
                href="#/library"
                onClick={(event) => {
                  event.preventDefault();
                  navigate('#/library');
                }}
              >
                Go to Home
              </a>
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  } else if (graph && !hasVisibleNodes) {
    canvasArea = (
      <div className="ws-reveal flex h-full min-h-[420px] w-full items-center justify-center p-6">
        <Empty className="max-w-md border-0 p-0">
          <EmptyHeader className="gap-2.5">
            <EmptyMedia
              variant="icon"
              className="mb-1 size-12 rounded-2xl bg-[var(--tile-lavender)] text-[var(--tile-icon)] [&_svg:not([class*='size-'])]:size-[22px]"
            >
              <MagnifyingGlass weight="duotone" aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle className="font-serif text-[22px] leading-tight font-medium tracking-[-0.015em] text-[var(--text-primary)]">
              No matching nodes
            </EmptyTitle>
            <EmptyDescription className="text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              Try another search, playlist or node type to see the connections.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={clearFilters} className="bg-card">
              Clear filters
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    );
  } else {
    canvasArea = (
      <div ref={containerRef} className="graph-canvas relative h-full min-h-[420px] w-full">
        {hasVisibleNodes ? (
          <ForceGraph2D
            key={layoutKey}
            ref={fgRef as never}
            graphData={filtered}
            width={dims.width}
            height={dims.height}
            backgroundColor="rgba(252,251,248,0)"
            nodeRelSize={5}
            nodeLabel={(node) => nodeLabelText(node as GraphNode)}
            nodeCanvasObject={(node, ctx, globalScale) =>
              drawNode(node as FGNode, ctx, globalScale, selectedId)
            }
            nodePointerAreaPaint={(node, color, ctx) =>
              paintPointerArea(node as FGNode, color, ctx)
            }
            /* Replace force-graph's default link painter (which divides width by
               globalScale and disappears on white) with our own screen-constant
               renderer. New callback identity on selection change repaints. */
            linkCanvasObjectMode={() => 'replace'}
            linkCanvasObject={(link, ctx, globalScale) =>
              drawLink(link as unknown as DrawableLink, ctx, globalScale, selectedId)
            }
            linkColor={(link) => {
              const candidate = link as unknown as GraphLink;
              return candidate.type === 'related' ? LINK_RELATED : LINK_MENTIONS;
            }}
            linkWidth={(link) => {
              const candidate = link as unknown as GraphLink;
              if (candidate.type !== 'related') return 1.85;
              return Math.min(4.5, 2.2 + Math.max(0, candidate.weight) * 0.7);
            }}
            linkDirectionalArrowLength={0}
            onNodeClick={(node) => {
              const candidate = node as GraphNode;
              setSelectedId(candidate.id);
            }}
            onBackgroundClick={() => setSelectedId(null)}
            onEngineStop={handleEngineStop}
            cooldownTicks={200}
            warmupTicks={32}
            d3VelocityDecay={0.36}
          />
        ) : null}
        {loading ? (
          <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-card/95 px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)] shadow-[var(--shadow-soft)]">
            <CircleNotch size={13} weight="bold" className="animate-spin" aria-hidden="true" />
            <TextShimmer duration={1.8}>Updating layout…</TextShimmer>
          </div>
        ) : null}
      </div>
    );
  }

  const panelInGrid = panelNode !== null;

  return (
    <div className="graph-view flex h-full min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
      <div className="mx-auto flex min-h-0 w-full max-w-[1320px] flex-1 flex-col gap-4 px-0.5 pt-1 pb-1 sm:px-1">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <TextReveal
              as="h1"
              text="Graph"
              split="word"
              stagger={0.07}
              yOffset="34%"
              blur={10}
              className="font-serif text-[32px] leading-[1.1] font-medium tracking-[-0.02em] text-[var(--text-primary)] sm:text-[38px]"
            />
            <p className="max-w-[68ch] text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
              Connections across your sessions, extracted concepts and related videos — computed
              locally.
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)]">
              <span className="inline-flex items-baseline gap-1">
                <AnimatedCounter
                  value={sessionCount}
                  className="text-[13px] font-semibold text-[var(--text-primary)]"
                />
                <span>{sessionCount === 1 ? 'session' : 'sessions'}</span>
              </span>
              <span className="inline-flex items-baseline gap-1">
                <AnimatedCounter
                  value={conceptCount}
                  className="text-[13px] font-semibold text-[var(--text-primary)]"
                />
                <span>{conceptCount === 1 ? 'concept' : 'concepts'}</span>
              </span>
              <span className="inline-flex items-baseline gap-1">
                <AnimatedCounter
                  value={linkCount}
                  className="text-[13px] font-semibold text-[var(--text-primary)]"
                />
                <span>{linkCount === 1 ? 'link' : 'links'}</span>
              </span>
            </div>
          </div>
          {insights.length > 0 ? (
            <InsightCards
              items={insights}
              className="w-full max-w-[280px] shrink-0 sm:w-[252px]"
            />
          ) : null}
        </header>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-9 w-full min-w-[180px] rounded-full border border-[var(--border-default)] bg-card px-1 sm:w-[240px]">
            <InputGroupAddon align="inline-start" className="pl-2 text-[var(--text-tertiary)]">
              <MagnifyingGlass size={16} weight="bold" aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search nodes…"
              aria-label="Search graph nodes"
              className="h-8 text-[13px] text-[var(--text-primary)]"
            />
          </InputGroup>

          <Select value={playlistFilter} onValueChange={setPlaylistFilter}>
            <SelectTrigger
              aria-label="Filter by playlist"
              className="h-9! w-[184px] rounded-full border-[var(--border-default)] bg-card px-3.5 text-[13px] text-[var(--text-primary)]"
            >
              <SelectValue placeholder="All playlists" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="all">All playlists</SelectItem>
              {playlistOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label} ({option.count})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Sliding-pill segmented control (transitions.dev/tabs-sliding). */}
          <div
            className="ws-tabs t-tabs"
            role="tablist"
            aria-label="Node type"
            onKeyDown={handleTabKeyDown}
          >
            <span ref={pillRef} className="t-tabs-pill" aria-hidden="true" />
            {TYPE_OPTIONS.map((option) => {
              const selected = typeFilter === option.value;
              return (
                <Button
                  key={option.value}
                  ref={(node) => {
                    tabRefs.current[option.value] = node;
                  }}
                  type="button"
                  variant="ghost"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  aria-label={`Show ${option.label.toLowerCase()}`}
                  onClick={() => setTypeFilter(option.value)}
                  className="t-tab h-auto min-w-0 rounded-full px-3 hover:bg-transparent"
                >
                  {option.label}
                </Button>
              );
            })}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-2 text-[11.5px] text-[var(--text-tertiary)]">
            <span className="hidden items-center gap-3 md:flex">
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block size-2 rounded-full bg-[var(--accent)]"
                  aria-hidden="true"
                />
                Related
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-0 w-4 border-t border-dashed border-[var(--text-tertiary)]"
                  aria-hidden="true"
                />
                Mentions
              </span>
            </span>
            <span className="inline-flex items-center gap-1 tabular-nums">
              <DigitSwap value={filtered.nodes.length} />
              <span>of</span>
              <DigitSwap value={graph?.nodes.length ?? 0} />
              <span>nodes</span>
            </span>

            <Magnetic strength={0.2} className="inline-flex">
              <Button
                type="button"
                variant="outline"
                onClick={handleRefresh}
                disabled={loading}
                aria-label="Refresh layout"
                title="Reload the graph and re-run the layout"
                className="h-9 shrink-0 border-[var(--border-default)] bg-card px-4"
              >
                <span className="t-icon-swap" data-state={loading ? 'b' : 'a'} aria-hidden="true">
                  <span className="t-icon" data-icon="a">
                    <ArrowsClockwise size={14} weight="bold" />
                  </span>
                  <span className="t-icon" data-icon="b">
                    <CircleNotch size={14} weight="bold" className="animate-spin" />
                  </span>
                </span>
                {loading ? <TextShimmer duration={1.8}>Refreshing…</TextShimmer> : 'Refresh layout'}
              </Button>
            </Magnetic>
          </div>
        </div>

        <div ref={stageRef} className="@container/graph-stage flex min-h-0 flex-1 flex-col">
          <div
            className={cn(
              'grid min-h-0 flex-1 gap-4',
              panelInGrid
                ? 'grid-cols-1 grid-rows-[minmax(420px,1fr)_auto] @[980px]/graph-stage:grid-cols-[minmax(0,1fr)_310px] @[980px]/graph-stage:grid-rows-[minmax(0,1fr)]'
                : 'grid-cols-1 grid-rows-[minmax(420px,1fr)]',
            )}
          >
            <Card className="gap-0 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none">
              {canvasArea}
            </Card>

            {panelNode ? (
              <div
                ref={panelWrapRef}
                className="t-panel-slide graph-preview-wrap min-h-[min(420px,60vh)] min-w-0 [--panel-close-dur:240ms] [--panel-open-dur:340ms] [--panel-translate-y:26px] @[980px]/graph-stage:min-h-0"
                data-open={panelOpen}
                aria-hidden={!panelOpen}
              >
                <Card className="graph-preview h-[min(420px,60vh)] min-h-0 gap-0 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-card py-0 shadow-none @[980px]/graph-stage:h-full">
                  <ScrollArea className="h-full max-h-[min(72vh,640px)] [&_[data-slot=scroll-area-viewport]>div]:block! [&_[data-slot=scroll-area-viewport]>div]:w-full! [&_[data-slot=scroll-area-viewport]>div]:min-w-0!">
                    <div key={panelNode.id} className="ws-reveal p-4">
                      {panelNode.type === 'concept' ? (
                        <ConceptPreview
                          node={panelNode}
                          graph={graph ?? EMPTY_GRAPH}
                          onOpenSession={(sessionId) => onOpenSession(sessionId, 'notes')}
                          onClose={() => setSelectedId(null)}
                        />
                      ) : (
                        <SessionPreview
                          node={panelNode}
                          graph={graph ?? EMPTY_GRAPH}
                          sessionById={sessionById}
                          onSelectNode={(nodeId) => setSelectedId(nodeId)}
                          onOpenSession={(sessionId) => onOpenSession(sessionId, 'notes')}
                          onClose={() => setSelectedId(null)}
                        />
                      )}
                    </div>
                  </ScrollArea>
                </Card>
              </div>
            ) : null}
          </div>
        </div>

        {error && graph ? (
          <Alert variant="destructive" className="ws-shake rounded-2xl bg-card">
            <Warning weight="duotone" aria-hidden="true" />
            <AlertTitle>Couldn&apos;t refresh the graph</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void loadGraph({ notify: false })}
                className="rounded-full"
              >
                Retry
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {!library && !hasGraphNodes ? (
          <p className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)]">
            <Sparkle size={14} weight="duotone" className="text-[var(--accent)]" aria-hidden="true" />
            Waiting for your library to load — the graph updates as soon as sessions arrive.
          </p>
        ) : null}
      </div>
    </div>
  );
}
