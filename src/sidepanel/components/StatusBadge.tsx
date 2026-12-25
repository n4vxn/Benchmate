import type { EngineState } from '../../shared/types';
import { Check, Circle, Clock, Pause, Waveform } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { STATE_LABELS } from '../lib';

interface StatusBadgeProps {
  state: EngineState;
  /** True until the first engine snapshot arrives. */
  loading?: boolean;
}

type StatusVariant = 'soft' | 'success' | 'warning' | 'outline';

/**
 * Engine state mapped onto warm Sarvam-style Badge tones:
 * neutral sand for IDLE/GENERATING, sage for ARMED/LISTENING, amber for PAUSED,
 * lavender for AD_PAUSED and a green outline for SAVED.
 */
const STATE_VARIANTS: Record<EngineState, StatusVariant> = {
  IDLE: 'soft',
  ARMED: 'success',
  LISTENING: 'success',
  PAUSED_BUFFERING: 'warning',
  AD_PAUSED: 'soft',
  GENERATING: 'soft',
  SAVED: 'outline',
};

const STATE_TONES: Record<EngineState, string> = {
  IDLE: '',
  ARMED: '',
  LISTENING: 'border-[var(--success-border)] bg-[var(--tile-sage)]',
  PAUSED_BUFFERING: '',
  AD_PAUSED: 'border-[var(--border-default)] bg-[var(--tile-lavender)] text-[var(--text-primary)]',
  GENERATING: '',
  SAVED: 'border-[var(--success-border)] bg-[var(--surface-card)] text-[var(--success)]',
};

function StateIcon({ state }: { state: EngineState }) {
  switch (state) {
    case 'LISTENING':
      return <Waveform weight="bold" className="animate-pulse" aria-hidden="true" />;
    case 'GENERATING':
      return <Spinner className="size-3" aria-hidden="true" />;
    case 'SAVED':
      /* transitions.dev success-check: the check pops in with a tilt + blur settle. */
      return (
        <span className="t-success-check" data-state="in" aria-hidden="true">
          <Check weight="bold" />
        </span>
      );
    case 'ARMED':
      return <Clock weight="duotone" aria-hidden="true" />;
    case 'PAUSED_BUFFERING':
    case 'AD_PAUSED':
      return <Pause weight="fill" aria-hidden="true" />;
    case 'IDLE':
    default:
      return <Circle weight="fill" className="size-2.5" aria-hidden="true" />;
  }
}

/** Engine state badge: warm Badge tone + Phosphor icon + semantic label. */
export function StatusBadge({ state, loading = false }: StatusBadgeProps) {
  if (loading) {
    return (
      <Badge
        variant="soft"
        role="status"
        aria-label="Engine state: loading"
        className="h-6 gap-1.5 px-2.5 text-[10.5px] font-semibold tracking-[0.06em]"
      >
        <Spinner className="size-3" aria-hidden="true" />
        <span>LOADING</span>
      </Badge>
    );
  }

  return (
    <Badge
      variant={STATE_VARIANTS[state]}
      role="status"
      className={cn(
        'h-6 gap-1.5 px-2.5 text-[10.5px] font-semibold tracking-[0.06em]',
        STATE_TONES[state],
      )}
    >
      <StateIcon state={state} />
      <span>{STATE_LABELS[state]}</span>
    </Badge>
  );
}
