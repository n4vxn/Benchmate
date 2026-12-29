import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import {
  Cards,
  ChatCircleDots,
  Headphones,
  NotePencil,
  PresentationChart,
  ShareNetwork,
} from '@phosphor-icons/react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { EngineSnapshot } from '../../../shared/types';
import type { SessionBundle } from '../../data/types';
import { useActiveSessionJobFlags } from '../../lib/activeJobs';
import type { SessionTab } from './types';
import { NotesTab } from './NotesTab';
import { SlidesTab } from './SlidesTab';
import { ConnectionsTab } from './ConnectionsTab';
import { QuizTab } from './QuizTab';
import { AudioTab } from './AudioTab';
import { ChatTab, type ChatPrefill } from './ChatTab';
import './session.css';

export interface StudyPaneProps {
  bundle: SessionBundle;
  activeTab: SessionTab;
  onTabChange: (tab: SessionTab) => void;
  /** Incremented by "Edit in notes"; forwarded to NotesTab to focus its textarea. */
  focusNotesSignal: number;
  /** Live engine snapshot for real-time regeneration & side-panel sync. */
  engineSnapshot?: EngineSnapshot | null;
  /** Re-reads the active session bundle after a note mutation. */
  onReloadBundle?: () => void;
}

interface TabMeta {
  id: SessionTab;
  label: string;
  Icon: ComponentType<{ size?: number | string; className?: string; weight?: 'regular' | 'bold' | 'duotone' | 'fill' | 'light' | 'thin' }>;
}

const STUDY_TABS: readonly TabMeta[] = [
  { id: 'notes', label: 'Notes', Icon: NotePencil },
  { id: 'slides', label: 'Slides', Icon: PresentationChart },
  { id: 'connections', label: 'Connections', Icon: ShareNetwork },
  { id: 'quiz', label: 'Quiz', Icon: Cards },
  { id: 'audio', label: 'Audio', Icon: Headphones },
  { id: 'chat', label: 'Chat', Icon: ChatCircleDots },
];

const TAB_IDS: readonly SessionTab[] = STUDY_TABS.map((tab) => tab.id);

function isSessionTab(value: string): value is SessionTab {
  return (TAB_IDS as readonly string[]).includes(value);
}

/**
 * Right pane of the Session View: a tinted study surface with a segmented pill
 * tab bar (Notes / Slides / Connections / Quiz / Chat). Each tab owns its
 * scroll; Chat keeps the composer pinned while only the message list scrolls.
 *
 * The tab bar is the transitions.dev `tabs-sliding` recipe on top of Radix
 * Tabs: the active pill is one absolutely-positioned element whose transform
 * and width are measured from the selected tab, so it glides between options
 * while Radix keeps roving focus + Arrow/Home/End keyboard navigation.
 */
export function StudyPane({
  bundle,
  activeTab,
  onTabChange,
  focusNotesSignal,
  engineSnapshot = null,
  onReloadBundle,
}: StudyPaneProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const snappedRef = useRef(false);
  const [chatPrefill, setChatPrefill] = useState<ChatPrefill | null>(null);
  const jobFlags = useActiveSessionJobFlags(bundle.session.id);
  const runtimeGenerating =
    engineSnapshot?.runtime.sessionId === bundle.session.id &&
    engineSnapshot.runtime.state === 'GENERATING';
  const tabBusy: Partial<Record<SessionTab, boolean>> = {
    notes: jobFlags.notes || runtimeGenerating,
    quiz: jobFlags.quiz,
    audio: jobFlags.audio,
    chat: jobFlags.chat,
  };

  const positionPill = useCallback((animate: boolean) => {
    const list = listRef.current;
    const pill = pillRef.current;
    // offsetParent is null while the pill is display:none in the wrap fallback;
    // skip measuring until the single-row bar (and its sliding pill) is back.
    if (!list || !pill || pill.offsetParent === null) return;
    const active = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!active) return;
    if (!animate) {
      const previousTransition = pill.style.transition;
      pill.style.transition = 'none';
      pill.style.transform = `translateX(${active.offsetLeft}px)`;
      pill.style.width = `${active.offsetWidth}px`;
      // Force a reflow so the next state change animates from this position.
      void pill.offsetWidth;
      pill.style.transition = previousTransition;
    } else {
      pill.style.transform = `translateX(${active.offsetLeft}px)`;
      pill.style.width = `${active.offsetWidth}px`;
    }
  }, []);

  // Slide the pill on selection changes; the very first paint snaps silently.
  useEffect(() => {
    positionPill(snappedRef.current);
    snappedRef.current = true;
  }, [activeTab, positionPill]);

  // Snap on resize, container changes and once the web fonts finish loading.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const snap = () => positionPill(false);
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(snap);
      observer.observe(list);
    }
    window.addEventListener('resize', snap);
    let cancelled = false;
    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(() => {
        if (!cancelled) snap();
      });
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
      window.removeEventListener('resize', snap);
    };
  }, [positionPill]);

  // Session switches keep the same tab order; re-snap so the pill lines up
  // with the freshly laid-out bar before the next animated move.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => positionPill(false));
    return () => window.cancelAnimationFrame(frame);
  }, [bundle.session.id, positionPill]);

  const handleExplainSelection = useCallback(
    (selectedText: string) => {
      setChatPrefill({
        text: `Explain this passage from my notes: “${selectedText}”`,
        nonce: Date.now(),
      });
      onTabChange('chat');
    },
    [onTabChange],
  );

  return (
    <section className="session-pane session-study" aria-label="Study panel">
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (isSessionTab(value)) onTabChange(value);
        }}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="study-tabs-wrap">
          <TabsList
            ref={listRef}
            aria-label="Study tools"
            className="t-tabs study-tabs"
          >
            <span ref={pillRef} className="t-tabs-pill study-tabs-pill" aria-hidden="true" />
            {STUDY_TABS.map(({ id, label, Icon }) => {
              const busy = Boolean(tabBusy[id]);
              return (
                <TabsTrigger key={id} value={id} className="t-tab study-tab">
                  <Icon
                    size={14}
                    weight="duotone"
                    className="study-tab__icon size-[14px] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 whitespace-nowrap">{label}</span>
                  {busy ? (
                    <span
                      className="size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--accent)]"
                      aria-label={`${label} working in background`}
                      title={`${label} is working in the background`}
                    />
                  ) : null}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>

        <TabsContent value="notes" className="study-body study-body--scroll">
          <NotesTab
            bundle={bundle}
            focusNotesSignal={focusNotesSignal}
            engineSnapshot={engineSnapshot}
            onReloadBundle={onReloadBundle}
            onAskInChat={handleExplainSelection}
          />
        </TabsContent>
        <TabsContent value="slides" className="study-body study-body--scroll">
          <SlidesTab bundle={bundle} />
        </TabsContent>
        <TabsContent value="connections" className="study-body study-body--scroll">
          <ConnectionsTab bundle={bundle} onReloadBundle={onReloadBundle} />
        </TabsContent>
        <TabsContent value="quiz" className="study-body study-body--scroll">
          <QuizTab bundle={bundle} onGoToNotes={() => onTabChange('notes')} onReloadBundle={onReloadBundle} />
        </TabsContent>
        <TabsContent value="audio" className="study-body study-body--scroll">
          <AudioTab bundle={bundle} />
        </TabsContent>
        <TabsContent
          value="chat"
          forceMount
          className="study-body study-body--chat data-[state=inactive]:hidden"
        >
          <ChatTab bundle={bundle} prefill={chatPrefill} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
