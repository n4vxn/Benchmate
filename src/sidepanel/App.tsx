import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Waveform } from '@phosphor-icons/react';
import { PixelLoadingState } from '@/components/beautiful';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { CaptureCard } from './components/CaptureCard';
import { LiveControls } from './components/LiveControls';
import { OnboardingCard } from './components/OnboardingCard';
import { RecentSessions } from './components/RecentSessions';
import { useSidepanel } from './useSidepanel';

/** Shown until stored settings resolve, so onboarding and capture never flash. */
function PanelSkeleton() {
  return (
    <Card
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="min-w-0 gap-4 rounded-2xl border-[var(--border-default)] shadow-none"
    >
      <span className="sr-only">Loading settings…</span>
      <CardHeader className="gap-2 px-5" aria-hidden="true">
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-2xl bg-[var(--tile-cream)]" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-2/3 rounded-full" />
            <Skeleton className="h-3 w-1/2 rounded-full" />
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2.5 px-5" aria-hidden="true">
        {/* Beautiful UI PixelLoadingState accompanies the skeleton bars while settings resolve. */}
        <div className="pb-1">
          <PixelLoadingState label="Loading settings" />
        </div>
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-11 w-full rounded-xl" />
        <Skeleton className="h-11 w-full rounded-xl" />
      </CardContent>
    </Card>
  );
}

const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

/** How long the onboarding card lingers on its success check before swapping to live capture. */
const SAVED_HOLD_MS = 900;

/** transitions.dev panel-reveal (Motion equivalent): rise + fade + blur settle. */
const PANEL_VARIANTS = {
  enter: { opacity: 0, y: 26, filter: 'blur(2px)' },
  center: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: { opacity: 0, y: 18, filter: 'blur(2px)' },
};
const PANEL_REDUCED_VARIANTS = {
  enter: { opacity: 0 },
  center: { opacity: 1 },
  exit: { opacity: 0 },
};

/** Compact side panel: app bar, onboarding or live capture, recent sessions, footer. */
export function App() {
  const panel = useSidepanel();
  const reduce = useReducedMotion() ?? false;

  const showOnboarding = panel.settingsLoaded && panel.onboardingVisible && panel.settings !== null;
  const showLive = panel.settingsLoaded && !showOnboarding;

  /*
   * When onboarding finishes, keep the card mounted for a beat so the Save &
   * Ready button can play its success check, then let the panel swap to live.
   * Adjusted during render so the live card never flashes in between.
   */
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
  const panelTransition = { duration: reduce ? 0.16 : 0.32, ease: PANEL_EASE };

  return (
    <div className="sp-panel flex min-h-screen min-w-0 flex-col overflow-x-hidden bg-background text-foreground">
      <header className="flex items-center gap-3 px-5 py-4">
        <div
          className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--action-primary)] text-white"
          aria-hidden="true"
        >
          <Waveform weight="duotone" className="size-5" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="truncate font-serif text-[22px] leading-none font-medium tracking-[-0.01em] text-foreground">
            Benchmate
          </h1>
          <p className="flex min-w-0 items-center gap-1.5 text-[12px] leading-none text-muted-foreground">
            <span className="truncate">Study workspace</span>
            <span aria-hidden="true" className="text-[var(--border-strong)]">
              ·
            </span>
            <Badge
              variant="outline"
              className="h-[18px] shrink-0 border-[var(--border-default)] px-1.5 text-[10px] font-medium tracking-[0.04em] text-muted-foreground"
            >
              Any video
            </Badge>
          </p>
        </div>
      </header>
      <Separator className="bg-[var(--border-subtle)]" />

      <main className="flex min-w-0 flex-1 flex-col gap-5 px-5 py-5">
        <AnimatePresence mode="wait" initial={false}>
          {panelKey === 'loading' ? (
            /* transitions.dev skeleton-reveal: the skeleton fades/blurs out as content fades in. */
            <motion.div
              key="loading"
              variants={variants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={panelTransition}
              className="min-w-0"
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
                demoBusy={panel.demoBusy}
                justSaved={holdSaved && !showOnboarding}
                onSave={panel.updateSettings}
                onTryDemo={panel.onTryDemo}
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
              className="flex min-w-0 flex-col gap-5"
            >
              <CaptureCard
                tab={panel.tab}
                snapshot={panel.snapshot}
                clockOffset={panel.clockOffset}
                primaryBusy={panel.primaryBusy}
                frameBusy={panel.frameBusy}
                generateBusy={panel.generateBusy}
                cancelBusy={panel.cancelBusy}
                onPrimary={panel.onPrimary}
                onCaptureFrame={panel.onCaptureFrame}
                onGenerateNow={panel.onGenerateNow}
                onCancelPendingFlush={panel.onCancelPendingFlush}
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

              <RecentSessions
                library={panel.library}
                loading={panel.libraryLoading}
                error={panel.libraryError}
                onRetry={panel.onRefreshLibrary}
              />
            </motion.div>
          ) : null}
        </AnimatePresence>
      </main>

      <footer className="mt-auto px-5 pb-5">
        <Separator className="mb-3 bg-[var(--border-subtle)]" />
        <p className="text-center text-[11px] leading-snug text-muted-foreground">
          {panel.settings?.apiKey.trim()
            ? 'Sarvam AI · key and notes stay on this device'
            : 'Local mock AI · data stays on this device'}
        </p>
      </footer>
    </div>
  );
}
