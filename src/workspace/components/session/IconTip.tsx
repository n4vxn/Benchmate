import type { ReactElement } from 'react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

export interface IconTipProps {
  /** Short label shown in the tooltip (also the accessible hint). */
  label: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** A single interactive element (usually a shadcn Button) that accepts a ref. */
  children: ReactElement;
}

/**
 * Wraps an icon-only button with a Radix tooltip styled by the transitions.dev
 * tooltip recipe (delayed soft-in, instant-out). The library only delays the
 * provider's open; the reduced-motion guard lives in session.css.
 */
export function IconTip({ label, side = 'bottom', children }: IconTipProps) {
  return (
    <TooltipProvider delayDuration={80}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent
          side={side}
          sideOffset={6}
          className="session-tooltip border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] [&>svg]:bg-[var(--surface-card)] [&>svg]:fill-[var(--surface-card)]"
        >
          {label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
