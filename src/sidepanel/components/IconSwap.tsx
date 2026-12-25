import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type IconSwapState = 'a' | 'b' | 'c';

interface IconSwapProps {
  /** `a` / `b` are the recipe's two icons; `c` is the busy spinner slot. */
  state: IconSwapState;
  a: ReactNode;
  b: ReactNode;
  c?: ReactNode;
  className?: string;
}

/**
 * transitions.dev icon-swap: stacked icons cross-fade with blur + scale.
 * The third slot (`c`) is an extension defined in sidepanel.css.
 */
export function IconSwap({ state, a, b, c, className }: IconSwapProps) {
  return (
    <span className={cn('t-icon-swap sp-icon-swap', className)} data-state={state} aria-hidden="true">
      <span className="t-icon" data-icon="a">
        {a}
      </span>
      <span className="t-icon" data-icon="b">
        {b}
      </span>
      {c ? (
        <span className="t-icon" data-icon="c">
          {c}
        </span>
      ) : null}
    </span>
  );
}
