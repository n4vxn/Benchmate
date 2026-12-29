import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { PixelLoadingState } from '@/components/beautiful';
import { Skeleton } from '@/components/ui/skeleton';
import { CaptureCard } from './components/CaptureCard';
import { LiveControls } from './components/LiveControls';
import { OnboardingCard } from './components/OnboardingCard';
import { useSidepanel } from './useSidepanel';

/** Minimal loading state shown until settings resolve. */
function PanelSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex min-w-0 flex-1 flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-card p-5"
    >
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-4 w-24 rounded-full" />
      <Skeleton className="h-6 w-4/5 rounded-lg" />
      <div className="flex gap-2 pt-1">
        <Skeleton className="h-8 w-32 rounded-full" />
        <Skeleton className="h-8 w-28 rounded-full" />
      </div>
      <div className="pt-2">
        <PixelLoadingState label="Ready" />
      </div>
      <Skeleton className="mt-auto h-11 w-full rounded-full" />
    </div>
  );
}

const PANEL_EASE = [0.22, 1, 0.36, 1] as const;
const SAVED_HOLD_MS = 900;

const PANEL_VARIANTS = {
  enter: { opacity: 0, y: 14, filter: 'blur(2px)' },
  center: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: { opacity: 0, y: -10, filter: 'blur(2px)' },
};
const PANEL_REDUCED_VARIANTS = {
  enter: { opacity: 0 },
  center: { opacity: 1 },
  exit: { opacity: 0 },
};

/** Minimal single-session side panel. */
export function App() {
  const panel = useSidepanel();
  const reduce = useReducedMotion() ?? false;

  const showOnboarding = false;
  const showLive = panel.settingsLoaded && !showOnboarding;

  const [prevOnboarding, setPrevOnboarding] = useState(showOnboarding);
  const [holdSaved, setHoldSaved] = useState(false);
  if (prevOnboarding !== showOnboarding) {
    setPrevOnboarding(showOnboarding);
    if (prevOnboarding && !showOnboarding && panel.settingsLoaded && (panel.settings?.apiKey.trim() ?? '') !== '') {
      setHoldSaved(true);
    }
  }
  useEffect(() => {
    if (!holdSaved) return undefined;
    const timer = window.setTimeout(() => setHoldSaved(false), SAVED_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [holdSaved]);

  const onboardingActive = showOnboarding || (holdSaved && panel.settings !== null);
  const panelKey = !panel.settingsLoaded ? 'loading' : onboardingActive ? 'onboarding' : 'live';
  const variants = reduce ? PANEL_REDUCED_VARIANTS : PANEL_VARIANTS;
  const panelTransition = { duration: reduce ? 0.14 : 0.28, ease: PANEL_EASE };

  return (
    <div className="sp-panel flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-4">
        <AnimatePresence mode="wait" initial={false}>
          {panelKey === 'loading' ? (
            <motion.div
              key="loading"
              variants={variants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={panelTransition}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <PanelSkeleton />
            </motion.div>
          ) : panelKey === 'onboarding' && panel.settings !== null ? (
            <motion.div
              key="onboarding"
              variants={variants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={panelTransition}
              className="min-w-0"
            >
              <OnboardingCard
                settings={panel.settings}
                saving={false}
                justSaved={holdSaved && !showOnboarding}
                onSave={panel.updateSettings}
              />
            </motion.div>
          ) : showLive ? (
            <motion.div
              key="live"
              variants={variants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={panelTransition}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            >
              <CaptureCard
                tab={panel.tab}
                snapshot={panel.snapshot}
                primaryBusy={panel.primaryBusy}
                frameBusy={panel.frameBusy}
                onPrimary={panel.onPrimary}
                onCaptureFrame={panel.onCaptureFrame}
                controls={
                  panel.settings !== null ? (
                    <LiveControls
                      settings={panel.settings}
                      onAudioMode={panel.onSetAudioMode}
                      onNoteLanguage={panel.onSetNoteLanguage}
                    />
                  ) : undefined
                }
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </main>
    </div>
  );
}
