import { useEffect, useLayoutEffect, useState } from 'react';
import { X } from 'lucide-react';

export type SandboxTourStep = 0 | 1 | 2 | 3 | 4 | 5;

interface StepDef {
  selector: string;
  title: string;
  description: string;
  side: 'bottom' | 'left';
  align: 'start' | 'end';
  pad: number;
  anchorMode?: 'center' | 'bottom';
}

const STEPS: StepDef[] = [
  {
    selector: '[data-tour="first-video"]',
    title: 'Pick a video',
    description: 'Click any lesson to open it and get started.',
    side: 'bottom',
    align: 'start',
    pad: 6,
  },
  {
    selector: '[data-testid="extension-button"]',
    title: 'Open Benchmate',
    description: 'Click Benchmate in the toolbar to open the side panel.',
    side: 'bottom',
    align: 'end',
    pad: 6,
  },
  {
    selector: '[data-tour="capture-primary-btn"]',
    title: 'Play & start listening',
    description: 'Press play on the video, then click Start Listening right here.',
    side: 'left',
    align: 'end',
    pad: 6,
    anchorMode: 'center',
  },
  {
    selector: '[data-tour="live-transcript"]',
    title: 'Watch live captions',
    description: 'Your transcript streams in live as the speaker talks. Keep listening briefly so there is enough context for great notes.',
    side: 'left',
    align: 'end',
    pad: 5,
    anchorMode: 'center',
  },
  {
    selector: '[data-tour="capture-primary-btn"]',
    title: 'Stop & Save',
    description: 'You have enough transcript now. Click Stop & Save to generate your notes.',
    side: 'left',
    align: 'end',
    pad: 6,
    anchorMode: 'center',
  },
  {
    selector: '[data-tour="workspace-tab"]',
    title: 'Open your workspace',
    description: 'Switch to the Benchmate Workspace tab to view your notes, quizzes, Anki cards, and audio recap.',
    side: 'bottom',
    align: 'start',
    pad: 4,
  },
];

const CARD_W = 296;
const GAP = 14;
const VIEW_PAD = 12;

interface SandboxTourGuideProps {
  step: SandboxTourStep | null;
  onDismiss: () => void;
}

interface Measured {
  rect: DOMRect;
  cardTop: number;
  cardLeft: number;
  arrowLeft: number;
  arrowTop: number;
  side: 'bottom' | 'left';
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeLayout(step: StepDef, rect: DOMRect): Measured {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const estH = 124;

  if (step.side === 'left') {
    const cardLeft = clamp(rect.left - CARD_W - GAP, VIEW_PAD, vw - CARD_W - VIEW_PAD);
    const targetAnchorY =
      step.anchorMode === 'bottom' ? rect.bottom - 48 : rect.top + rect.height / 2;
    const cardTop = clamp(targetAnchorY - estH / 2, VIEW_PAD, vh - estH - VIEW_PAD);
    const arrowTop = clamp(targetAnchorY - cardTop, 22, estH - 22);
    return { rect, cardTop, cardLeft, arrowLeft: CARD_W, arrowTop, side: 'left' };
  }

  const rawLeft = step.align === 'end' ? rect.right - CARD_W : rect.left;
  const cardLeft = clamp(rawLeft, VIEW_PAD, vw - CARD_W - VIEW_PAD);
  const cardTop = clamp(rect.bottom + GAP, VIEW_PAD, vh - estH - VIEW_PAD);
  const targetCenterX = rect.left + rect.width / 2;
  const arrowLeft = clamp(targetCenterX - cardLeft, 20, CARD_W - 20);
  return { rect, cardTop, cardLeft, arrowLeft, arrowTop: 0, side: 'bottom' };
}

export function SandboxTourGuide({ step, onDismiss }: SandboxTourGuideProps) {
  const [layout, setLayout] = useState<Measured | null>(null);

  useLayoutEffect(() => {
    if (step === null) {
      setLayout(null);
      return;
    }
    const def = STEPS[step];
    if (!def) return;

    const measure = () => {
      const el = document.querySelector(def.selector);
      if (!el) {
        setLayout(null);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        setLayout(null);
        return;
      }
      setLayout(computeLayout(def, rect));
    };

    measure();
    const t1 = window.setTimeout(measure, 180);
    const t2 = window.setTimeout(measure, 420);
    const t3 = window.setTimeout(measure, 750);
    window.addEventListener('scroll', measure, { passive: true, capture: true });
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.removeEventListener('scroll', measure, { capture: true });
      window.removeEventListener('resize', measure);
    };
  }, [step]);

  useEffect(() => {
    if (step === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, onDismiss]);

  if (step === null || !layout) return null;
  const def = STEPS[step];
  if (!def) return null;

  const spotStyle = {
    top: Math.max(0, layout.rect.top - def.pad),
    left: Math.max(0, layout.rect.left - def.pad),
    width: layout.rect.width + def.pad * 2,
    height: layout.rect.height + def.pad * 2,
  };

  return (
    <>
      <div className="bm-tour-spotlight" style={spotStyle} aria-hidden="true" />

      <div
        role="dialog"
        aria-label={`Step ${step + 1} of ${STEPS.length}: ${def.title}`}
        className={`bm-tour-card bm-tour-side-${layout.side}`}
        style={{
          top: layout.cardTop,
          left: layout.cardLeft,
          width: CARD_W,
        }}
      >
        <span
          className="bm-tour-arrow"
          style={
            layout.side === 'left'
              ? { top: layout.arrowTop - 6, right: -6 }
              : { top: -6, left: layout.arrowLeft - 6 }
          }
          aria-hidden="true"
        />

        <div className="bm-tour-head">
          <span className="bm-tour-step-pill">
            {step + 1} / {STEPS.length}
          </span>
          <button
            type="button"
            className="bm-tour-close"
            onClick={onDismiss}
            aria-label="Close guide"
          >
            <X size={14} strokeWidth={2} />
          </button>
        </div>

        <h3 className="bm-tour-title">{def.title}</h3>
        <p className="bm-tour-desc">{def.description}</p>
      </div>
    </>
  );
}
