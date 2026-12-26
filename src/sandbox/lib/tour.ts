import { driver, type Driver } from 'driver.js';
import 'driver.js/dist/driver.css';

export type SandboxTourStep = 0 | 1 | 2 | 3;

interface StepConfig {
  element: string;
  title: string;
  description: string;
  side: 'top' | 'bottom' | 'left' | 'right';
  align: 'start' | 'center' | 'end';
}

const TOUR_STEPS: StepConfig[] = [
  {
    element: '[data-tour="video-grid"]',
    title: 'Step 1 of 4 · Pick a video',
    description: 'Click any video below to open it and get started.',
    side: 'top',
    align: 'center',
  },
  {
    element: '[data-testid="extension-button"]',
    title: 'Step 2 of 4 · Open Benchmate',
    description: 'Click Benchmate in the toolbar to open the side panel next to the video.',
    side: 'bottom',
    align: 'end',
  },
  {
    element: '[data-testid="side-panel-drawer"]',
    title: 'Step 3 of 4 · Play & transcribe live',
    description: 'Press play on the video, then click Start Listening inside the side panel to transcribe in real time.',
    side: 'left',
    align: 'center',
  },
  {
    element: '[data-tour="workspace-tab"]',
    title: 'Step 4 of 4 · Open Benchmate tab',
    description: 'Switch to the Benchmate Workspace tab to view your structured notes, quizzes, Anki cards, and audio recap.',
    side: 'bottom',
    align: 'start',
  },
];

let activeDriver: Driver | null = null;
let programmaticClose = false;

export function destroySandboxTour(): void {
  if (!activeDriver) return;
  programmaticClose = true;
  try {
    activeDriver.destroy();
  } finally {
    activeDriver = null;
    programmaticClose = false;
  }
}

/**
 * Highlights one step of the interactive walkthrough. Users can click the
 * highlighted element directly and advance automatically as they go.
 */
export function showSandboxTourStep(
  stepIndex: SandboxTourStep,
  onDismiss?: () => void,
): void {
  const step = TOUR_STEPS[stepIndex];
  if (!step) return;

  const target = document.querySelector(step.element);
  if (!target) return;

  destroySandboxTour();

  const instance = driver({
    animate: true,
    allowClose: true,
    disableActiveInteraction: false,
    overlayOpacity: 0.3,
    showButtons: ['close'],
    stagePadding: 6,
    stageRadius: 10,
    onDestroyed: () => {
      if (!programmaticClose) {
        activeDriver = null;
        onDismiss?.();
      }
    },
  });

  activeDriver = instance;
  instance.highlight({
    element: target,
    popover: {
      title: step.title,
      description: step.description,
      side: step.side,
      align: step.align,
    },
  });
}

/** Manual replay helper (e.g. from the Guide button or menu). */
export function startSandboxTour(stepIndex: SandboxTourStep = 0, onDismiss?: () => void): void {
  showSandboxTourStep(stepIndex, onDismiss);
}
