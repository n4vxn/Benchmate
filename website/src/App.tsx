import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpenCheck,
  Camera,
  ChevronDown,
  Clock,
  Columns2,
  Columns3,
  Copy,
  Download,
  ExternalLink,
  Headphones,
  House,
  Lightbulb,
  MessageCircle,
  Mic,
  MicVocal,
  PanelLeft,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Send,
  Settings,
  Square,
  Trash2,
  Waypoints,
} from 'lucide-react';

// shadcn/ui primitives
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

// beautifului.dev (5 components)
import {
  ContextCards,
  InsightCards,
  StreamingText,
  ThinkingTrace,
  ToolChips,
} from '@/components/beautiful';

// beui.dev (6 components)
import { ActionSwapBlurIcon, ActionSwapBlurText } from '@/components/beui/action-swap-blur';
import { DigitSwap } from '@/components/beui/digit-swap';
import { Loader } from '@/components/beui/loader';
import { Magnetic } from '@/components/beui/magnetic';
import { TextReveal } from '@/components/beui/text-reveal';
import { TextShimmer } from '@/components/beui/text-shimmer';
import demoTranslationsData from './data/demo-translations.json';
import demoAudioData from './data/demo-audio.json';

// rareui.com components
import { ScrollProgress } from '@/components/rare/scroll-progress';
import { StreamingResponse } from '@/components/rare/streaming-response';
import { TaskList } from '@/components/rare/task-list';

const SANDBOX_URL = 'https://benchmate-egb.pages.dev/sandbox';
const EXTENSION_ZIP_URL = '/benchmate-extension.zip';
const REPO_URL = 'https://github.com/n4vxn/Benchmate';

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'product', label: 'Product' },
  { id: 'how-it-works', label: 'How it works' },
  { id: 'features', label: 'Features' },
  { id: 'languages', label: 'Languages' },
  { id: 'models', label: 'Models' },
  { id: 'faq', label: 'FAQ' },
];

const LANGUAGES: Array<{ name: string; native?: string }> = [
  { name: 'English' },
  { name: 'Hindi', native: 'हिन्दी' },
  { name: 'Bengali', native: 'বাংলা' },
  { name: 'Tamil', native: 'தமிழ்' },
  { name: 'Telugu', native: 'తెలుగు' },
  { name: 'Marathi', native: 'मराठी' },
  { name: 'Gujarati', native: 'ગુજરાતી' },
  { name: 'Kannada', native: 'ಕನ್ನಡ' },
  { name: 'Malayalam', native: 'മലയാളം' },
  { name: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  { name: 'Odia', native: 'ଓଡ଼ିଆ' },
  { name: 'Assamese', native: 'অসমীয়া' },
  { name: 'Urdu', native: 'اردو' },
  { name: 'Nepali', native: 'नेपाली' },
  { name: 'Sanskrit', native: 'संस्कृतम्' },
  { name: 'Konkani', native: 'कोंकणी' },
  { name: 'Kashmiri', native: 'कश्मीरी' },
  { name: 'Sindhi', native: 'सिंधी' },
  { name: 'Maithili', native: 'मैथिली' },
  { name: 'Manipuri', native: 'মৈতৈলোন্' },
  { name: 'Bodo', native: 'बड़ो' },
  { name: 'Santali', native: 'ᱥᱟᱱᱛᱟᱲᱤ' },
  { name: 'Dogri', native: 'डोगरी' },
];

const MODELS = [
  { id: 'Saaras v4', label: 'Speech to text', desc: 'Live transcription and microphone questions in chat.' },
  { id: 'Sarvam Prism', label: 'Filtering & routing', desc: 'Removes ads and filler, then picks the right format for your notes, audiobooks, and podcasts.' },
  { id: 'Sarvam 105B', label: 'Notes & synthesis', desc: 'Structured notes, concepts, quiz cards, chat answers, and recap scripts.' },
  { id: 'Mayura / Translate', label: 'Translation', desc: 'Translates notes across 22 Indian languages and English.' },
  { id: 'EmbeddingGemma 2', label: 'Embeddings', desc: 'Understands meaning across your lectures for fast semantic search.' },
  { id: 'Bulbul v4 Flash', label: 'Voice playback', desc: 'Audio Notes, 2-voice podcast recaps, and hands-free Audio Drill.' },
];

const FAQ_ITEMS = [
  {
    q: 'Do I need to set up an API key?',
    a: 'No. Everything works out of the box with no keys or setup required.',
  },
  {
    q: 'Does it work outside YouTube?',
    a: 'Yes. YouTube attaches automatically; any other video site attaches when you press Start.',
  },
  {
    q: 'How does it handle code-mixed speech?',
    a: 'Live transcription runs in code-mix mode via Saaras v4, keeping mixed Indian languages and English exactly as spoken.',
  },
  {
    q: 'Can I make Anki cards from my lectures?',
    a: 'Yes. Benchmate automatically turns every lecture into Anki cards and active-recall quizzes.',
  },
];

const DEMO_PROXY_URL = 'https://benchmate-api.naveenov23.workers.dev';
const MOCK_TRANSLATED_NOTES = demoTranslationsData as Record<
  string,
  { label: string; heading: string; intro: string; bullets: Array<[string, string]> }
>;
const DEMO_AUDIO_MAP = demoAudioData as Record<
  string,
  { label: string; url: string; script: string }
>;
const NOTE_LANG_ENTRIES = Object.entries(MOCK_TRANSLATED_NOTES);
const AUDIO_LANG_ENTRIES = Object.entries(DEMO_AUDIO_MAP);

const DEMO_TRANSCRIPT_CONTEXT = `Lecture: Virtual Memory & Paging
[04:54] जब process को RAM से ज़्यादा memory चाहिए, तो OS pages को disk पर swap करता है।
[04:59] Page table virtual addresses को physical frames से map करती है।
[05:04] अगर ज़रूरी page RAM में नहीं है, तो page fault trigger होता है।
[05:09] Active working set को RAM में रखने से thrashing कम हो जाती है।`;

type SurfaceId = 'workspace' | 'sidepanel';

export function App() {
  const [installOpen, setInstallOpen] = useState(false);
  const [surface, setSurface] = useState<SurfaceId>('workspace');
  const [paneMode, setPaneMode] = useState<'2' | '3'>('3');
  const [studyTab, setStudyTab] = useState('notes');
  const [summaryOpen, setSummaryOpen] = useState(true);
  const [podcastPlaying, setPodcastPlaying] = useState(false);
  const [listenActive, setListenActive] = useState(false);
  const [showQuizAnswer, setShowQuizAnswer] = useState(true);
  const [spTranscriptExpanded, setSpTranscriptExpanded] = useState(false);
  const [spNoteLang, setSpNoteLang] = useState('English');
  const [codeMixMode, setCodeMixMode] = useState<'auto' | 'codemix' | 'roman'>('codemix');
  const [drillRevealed, setDrillRevealed] = useState(false);
  const [notesView, setNotesView] = useState<'generated' | 'personal'>('generated');
  const [noteLang, setNoteLang] = useState('en-IN');
  const [noteVersion, setNoteVersion] = useState('v2');
  const [audioLang, setAudioLang] = useState('en-IN');
  const demoAudioRef = useRef<HTMLAudioElement | null>(null);
  const [audioProgress, setAudioProgress] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [audioNotes, setAudioNotes] = useState<Array<{ id: string; version: number; lang: string; label: string; url: string }>>([]);
  const [podcasts, setPodcasts] = useState<Array<{ id: string; version: number; lang: string; label: string; url: string; showScript: boolean }>>([]);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [personalNotesList, setPersonalNotesList] = useState<Array<{ id: string; title: string; body: string }>>([
    {
      id: 'n1',
      title: 'Note 1',
      body: 'Revise TLB miss cost vs page fault latency before Sunday GATE mock.',
    },
  ]);
  const [activePersonalId, setActivePersonalId] = useState('n1');
  const [chatInput, setChatInput] = useState('');
  const [chatThinking, setChatThinking] = useState(false);
  const [chatMessages, setChatMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    { role: 'user', text: 'Why does thrashing happen?' },
    {
      role: 'assistant',
      text: 'When active pages exceed physical RAM, the OS swaps constantly to disk instead of running instructions [05:09].',
    },
  ]);
  const [copied, setCopied] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const activeNote = MOCK_TRANSLATED_NOTES[noteLang] ?? MOCK_TRANSLATED_NOTES['en-IN'];
  const activeAudioEntry = DEMO_AUDIO_MAP[audioLang] ?? DEMO_AUDIO_MAP['en-IN'];
  const activePersonalNote =
    personalNotesList.find((n) => n.id === activePersonalId) ?? personalNotesList[0];

  const toggleDemoAudio = useCallback((id: string, url: string) => {
    const el = demoAudioRef.current;
    if (!el) return;
    if (playingAudioId === id) {
      el.pause();
      setPlayingAudioId(null);
      return;
    }
    if (el.getAttribute('src') !== url) {
      el.src = url;
      setAudioProgress(0);
    }
    el.play()
      .then(() => setPlayingAudioId(id))
      .catch(() => setPlayingAudioId(null));
  }, [playingAudioId]);

  const handleSendChat = async () => {
    const q = chatInput.trim();
    if (!q || chatThinking) return;
    const nextHistory = [...chatMessages, { role: 'user' as const, text: q }];
    setChatMessages(nextHistory);
    setChatInput('');
    setChatThinking(true);
    try {
      const res = await fetch(`${DEMO_PROXY_URL}/v2/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'sarvam-105b',
          reasoning_effort: 'low',
          temperature: 0.3,
          max_tokens: 1500,
          messages: [
            {
              role: 'system',
              content:
                'You are Benchmate, a friendly, concise study assistant. Answer naturally using the lecture transcript when relevant (in 1-3 short sentences with [MM:SS] citations). If the user just says hi, greet them briefly and offer to explain the lecture.',
            },
            {
              role: 'system',
              content: DEMO_TRANSCRIPT_CONTEXT,
            },
            ...nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.text })),
          ],
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const answer = data.choices?.[0]?.message?.content?.trim();
      if (!answer) throw new Error('Empty response');
      setChatMessages((prev) => [...prev, { role: 'assistant', text: answer }]);
    } catch {
      setChatMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: 'Could not reach Sarvam 105B right now. Please try again in a moment.',
        },
      ]);
    } finally {
      setChatThinking(false);
    }
  };

  // Measure transitions.dev .t-tabs sliding pill position
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const tabsBarRef = useRef<HTMLDivElement>(null);
  const wsTabRef = useRef<HTMLButtonElement>(null);
  const spTabRef = useRef<HTMLButtonElement>(null);
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number }>({ left: 4, width: 140 });

  const updatePill = useCallback(() => {
    const activeBtn = surface === 'workspace' ? wsTabRef.current : spTabRef.current;
    if (!activeBtn) return;
    setPillStyle({ left: activeBtn.offsetLeft, width: activeBtn.offsetWidth });
  }, [surface]);

  useLayoutEffect(() => {
    updatePill();
  }, [updatePill]);

  useEffect(() => {
    window.addEventListener('resize', updatePill);
    document.fonts?.ready.then(updatePill).catch(() => {});
    const bar = tabsBarRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && bar ? new ResizeObserver(updatePill) : null;
    if (ro && bar) ro.observe(bar);
    return () => {
      window.removeEventListener('resize', updatePill);
      ro?.disconnect();
    };
  }, [updatePill]);

  useEffect(() => {
    const video = heroVideoRef.current;
    if (!video || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.7) {
          video.play().catch(() => {});
        } else {
          video.pause();
        }
      },
      { threshold: [0, 0.7, 1] },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  const handleCopy = () => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="min-h-screen bg-[#faf9f6] text-[#1c1b18]">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-[#e6e3dc] bg-[#faf9f6]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-[1200px] items-center justify-between gap-3 px-4 sm:h-16 sm:gap-4 sm:px-6">
          <a href="#overview" className="flex shrink-0 items-center gap-2">
            <img src="./benchmate-logo.png" alt="" className="size-6 rounded-[6px] sm:size-7 sm:rounded-[7px]" />
            <span className="font-serif text-[19px] font-medium tracking-[-0.02em] sm:text-[21px]">Benchmate</span>
          </a>

          <nav className="hidden items-center gap-7 text-[13.5px] font-medium text-[#57534e] md:flex" aria-label="Sections">
            <a href="#product" className="transition-colors hover:text-[#1c1b18]">Product</a>
            <a href="#features" className="transition-colors hover:text-[#1c1b18]">Features</a>
            <a href="#languages" className="transition-colors hover:text-[#1c1b18]">Languages</a>
            <a href="#models" className="transition-colors hover:text-[#1c1b18]">Models</a>
            <a href="#faq" className="transition-colors hover:text-[#1c1b18]">FAQ</a>
          </nav>

          <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="t-learn bm-learn hidden items-center gap-1 rounded-full px-3 py-1.5 text-[13px] font-medium text-[#57534e] hover:text-[#1c1b18] sm:inline-flex"
            >
              <span>GitHub</span>
              <ArrowUpRight className="t-learn-chevron size-3.5" aria-hidden="true" />
            </a>
            <Button asChild size="sm" className="h-8 rounded-full bg-[#1c1b18] px-3.5 text-[12.5px] font-medium text-[#faf9f6] hover:bg-[#33312b] sm:h-9 sm:px-4 sm:text-[13px]">
              <a href={SANDBOX_URL} target="_blank" rel="noreferrer">Test Here</a>
            </Button>
          </div>
        </div>
      </header>

      <main>
        {/* Clean Editorial Hero */}
        <section id="overview" className="pt-10 pb-7 sm:pt-14 sm:pb-8 lg:pt-20 lg:pb-10">
          <div className="mx-auto max-w-[780px] px-4 text-center sm:px-6">
            <h1 className="font-serif text-[clamp(34px,9.2vw,66px)] leading-[1.06] font-medium tracking-[-0.03em] text-balance text-[#1c1b18]">
              <TextReveal as="span" text="Listen along." stagger={0.045} blur={4} className="block" />
              <span className="mt-1 block font-serif font-normal italic text-[#3d8b63]">
                Learn in your language.
              </span>
            </h1>
            <p className="mx-auto mt-4 max-w-[60ch] text-[15px] leading-[1.6] text-[#57534e] sm:mt-5 sm:text-[16.5px] sm:leading-[1.65]">
              Benchmate is a Chrome extension that listens along while you watch videos or listen
              to lectures in your browser. It turns what you hear into live transcripts, structured
              notes, quizzes, Anki cards, and spoken recaps in your language.
            </p>

            <div className="mt-6 flex flex-col items-stretch justify-center gap-2.5 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              <Magnetic strength={0.14} className="w-full sm:w-auto">
                <Button asChild size="lg" className="h-11 w-full rounded-full bg-[#1c1b18] px-6 text-[14px] font-medium text-[#faf9f6] hover:bg-[#33312b] sm:h-12 sm:w-auto sm:text-[14.5px]">
                  <a href={SANDBOX_URL} target="_blank" rel="noreferrer">
                    <span>Test Here</span>
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </a>
                </Button>
              </Magnetic>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setInstallOpen(true)}
                className="h-11 w-full rounded-full border-[#d6d2c9] bg-white px-6 text-[14px] font-medium text-[#1c1b18] hover:bg-[#f3f1eb] sm:h-12 sm:w-auto sm:text-[14.5px]"
              >
                <Download className="size-4" aria-hidden="true" />
                <span>Download Extension Here</span>
              </Button>
            </div>
          </div>
        </section>

        {/* Silent Autoplay Hero Product Video inside constant MacBook chrome */}
        <section aria-label="Benchmate demo video" className="pb-10 sm:pb-12 lg:pb-14">
          <div className="mx-auto max-w-[1080px] px-3 sm:px-6">
            <div className="overflow-hidden rounded-2xl border border-[#e6e3dc] bg-white shadow-[0_24px_64px_rgba(28,27,24,0.10)]">
              <div className="flex items-center border-b border-[#e6e3dc] bg-[#f5f4ef] px-4 py-2.5">
                <div className="flex gap-2" aria-hidden="true">
                  <span className="size-3 rounded-full bg-[#ff5f57]" />
                  <span className="size-3 rounded-full bg-[#febc2e]" />
                  <span className="size-3 rounded-full bg-[#28c840]" />
                </div>
              </div>
              <video
                ref={heroVideoRef}
                src="./benchmate-landing.mp4"
                loop
                muted
                playsInline
                preload="auto"
                className="block w-full bg-[#0f0f0f] object-cover"
                style={{ aspectRatio: '16 / 9' }}
              />
            </div>
          </div>
        </section>

        {/* 1:1 Interactive Replica of Benchmate (Workspace + Live Side Panel) */}
        <section id="product" className="border-b border-[#e6e3dc] pb-12 sm:pb-14 lg:pb-16">
          <div className="mx-auto max-w-[1200px] px-3 sm:px-6">
            {/* transitions.dev .t-tabs sliding surface switcher */}
            <div className="mb-4 flex max-w-full items-center justify-center overflow-x-auto no-scrollbar sm:mb-5">
              <div ref={tabsBarRef} className="t-tabs bm-surface-tabs shrink-0" role="tablist" aria-label="Product surface">
                <div
                  className="t-tabs-pill"
                  style={{
                    width: pillStyle.width,
                    transform: `translateX(${pillStyle.left}px)`,
                  }}
                />
                <button
                  ref={wsTabRef}
                  type="button"
                  role="tab"
                  aria-selected={surface === 'workspace'}
                  onClick={() => setSurface('workspace')}
                  className="t-tab"
                >
                  Study Workspace
                </button>
                <button
                  ref={spTabRef}
                  type="button"
                  role="tab"
                  aria-selected={surface === 'sidepanel'}
                  onClick={() => setSurface('sidepanel')}
                  className="t-tab inline-flex items-center gap-1.5"
                >
                  <span className="t-badge bm-live-badge" data-open={surface === 'sidepanel' ? 'true' : 'false'}>
                    <span className="t-badge-dot size-1.5 rounded-full bg-[#d95f33]" />
                  </span>
                  <span>Live Side Panel</span>
                </button>
              </div>
            </div>

            {/* Active Surface Container (transitions.dev .t-panel-slide) */}
            <div key={surface} className="t-panel-slide bm-slide-reveal" data-open="true">
              {surface === 'workspace' ? (
                <div className="overflow-hidden rounded-2xl border border-[#e6e3dc] bg-white shadow-[0_24px_64px_rgba(28,27,24,0.08)]">
                  {/* Window Header with colored macOS dots */}
                  <div className="flex items-center border-b border-[#e6e3dc] bg-[#f5f4ef] px-4 py-2.5">
                    <div className="flex gap-2" aria-hidden="true">
                      <span className="size-3 rounded-full bg-[#ff5f57]" />
                      <span className="size-3 rounded-full bg-[#febc2e]" />
                      <span className="size-3 rounded-full bg-[#28c840]" />
                    </div>
                  </div>

                  {/* Real 3-column Workspace Body (matches extension screenshot) */}
                  <div
                    className={`grid grid-cols-1 ${
                      paneMode === '3' ? 'lg:grid-cols-[54px_minmax(0,1fr)]' : ''
                    }`}
                  >
                    {/* 1. Real Workspace Sidebar (icon-only rail) */}
                    {paneMode === '3' ? (
                      <aside className="hidden flex-col items-center justify-between border-r border-[#e5e8e3] bg-[#f5f6f2] py-3.5 lg:flex">
                        <div className="flex w-full flex-col items-center gap-4">
                          <img src="./benchmate-logo.png" alt="Benchmate" className="size-7 shrink-0 rounded-[7px]" />
                          <div className="flex w-full flex-col items-center gap-1.5">
                            <div className="relative flex size-9 items-center justify-center text-[#222522]">
                              <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-[#3d8b63]" />
                              <House className="size-[18px]" />
                            </div>
                            <div className="flex size-9 items-center justify-center text-[#7a827b]">
                              <Waypoints className="size-[18px]" />
                            </div>
                            <div className="flex size-9 items-center justify-center text-[#7a827b]">
                              <MessageCircle className="size-[18px]" />
                            </div>
                            <div className="flex size-9 items-center justify-center text-[#7a827b]">
                              <BookOpenCheck className="size-[18px]" />
                            </div>
                          </div>
                        </div>

                        <div className="flex size-9 items-center justify-center text-[#7a827b]">
                          <Settings className="size-[18px]" />
                        </div>
                      </aside>
                    ) : null}

                    {/* 2 + 3 Container with Real Breadcrumb Header */}
                    <div className="flex min-w-0 flex-col">
                      {/* Real Workspace Top Bar (matches breadcrumb + bell + 2/3-pane + Export) */}
                      <div className="flex items-center justify-between gap-2 border-b border-[#eeece6] bg-[#faf9f6] px-3 py-2 sm:px-4 sm:py-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] text-[#78716c] sm:gap-2 sm:text-[12px]">
                          <button
                            type="button"
                            onClick={() => setPaneMode((m) => (m === '3' ? '2' : '3'))}
                            className="hidden cursor-pointer rounded-md p-1 text-[#78716c] hover:bg-[#eeece6] hover:text-[#1c1b18] lg:inline-flex"
                            aria-label="Toggle sidebar"
                          >
                            <PanelLeft className="size-3.5" />
                          </button>
                          <ArrowLeft className="hidden size-3.5 text-[#b5b0a6] sm:inline" />
                          <ArrowRight className="hidden size-3.5 text-[#b5b0a6] sm:inline" />
                          <span className="truncate">
                            <span className="hidden sm:inline">Home &rsaquo; </span>
                            <strong className="font-medium text-[#1c1b18]">Virtual Memory &amp; Paging</strong>
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                          {/* Crisp notification bell button */}
                          <div className="t-tt-wrap bm-tt bm-tt-right">
                            <button
                              type="button"
                              aria-label="3 study reminders"
                              className="relative inline-flex size-7 cursor-pointer items-center justify-center rounded-full border border-[#e6e3dc] bg-white text-[#57534e] transition-colors hover:bg-[#f3f1eb] hover:text-[#1c1b18] sm:size-8"
                            >
                              <Bell className="size-3.5 sm:size-4" strokeWidth={1.8} />
                              <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#3d8b63] px-1 text-[9px] leading-none font-semibold text-white ring-2 ring-[#faf9f6] tabular-nums sm:h-4 sm:min-w-4 sm:text-[9.5px]">
                                3
                              </span>
                            </button>
                            <span className="t-tt">3 cards due for review</span>
                          </div>

                          {/* Real 2/3-pane layout pill */}
                          <div className="hidden items-center gap-0.5 rounded-full border border-[#e6e3dc] bg-white p-0.5 lg:inline-flex">
                            <button
                              type="button"
                              onClick={() => setPaneMode('3')}
                              className={`cursor-pointer rounded-full p-1 transition-colors ${
                                paneMode === '3' ? 'bg-[#1c1b18] text-[#faf9f6]' : 'text-[#78716c] hover:text-[#1c1b18]'
                              }`}
                              aria-label="Three-pane view"
                            >
                              <Columns3 className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setPaneMode('2')}
                              className={`cursor-pointer rounded-full p-1 transition-colors ${
                                paneMode === '2' ? 'bg-[#1c1b18] text-[#faf9f6]' : 'text-[#78716c] hover:text-[#1c1b18]'
                              }`}
                              aria-label="Two-pane focus view"
                            >
                              <Columns2 className="size-3.5" />
                            </button>
                          </div>

                          {/* Export pill with transitions.dev tooltip */}
                          <div className="t-tt-wrap bm-tt bm-tt-right">
                            <button
                              type="button"
                              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[#e6e3dc] bg-white px-2 text-[11px] font-medium text-[#1c1b18] hover:bg-[#f3f1eb] sm:px-2.5 sm:text-[11.5px]"
                            >
                              <Download className="size-3" />
                              <span className="hidden sm:inline">Export</span>
                              <ChevronDown className="hidden size-3 text-[#78716c] sm:inline" />
                            </button>
                            <span className="t-tt">Save notes as Markdown or JSON</span>
                          </div>
                        </div>
                      </div>

                      {/* Real Source Pane + Study Pane split */}
                      <div className="grid flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
                        {/* Source Pane */}
                        <div className="min-w-0 border-b border-[#eeece6] bg-[#faf9f6] p-3.5 sm:p-5 lg:border-r lg:border-b-0 lg:p-6">
                          {/* Collapsible Concise Summary Card (transitions.dev .t-acc) */}
                          <div
                            className="t-acc bm-summary-acc rounded-2xl border border-[#e6e3dc] bg-white"
                            data-open={summaryOpen ? 'true' : 'false'}
                          >
                            <button
                              type="button"
                              onClick={() => setSummaryOpen((o) => !o)}
                              className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-3 text-left sm:px-5 sm:py-3.5"
                            >
                              <div className="flex items-center gap-2.5">
                                <span className="inline-flex size-6 items-center justify-center rounded-md bg-[#fde8dc] text-[#b84821]">
                                  <Lightbulb className="size-3.5" />
                                </span>
                                <span className="text-[13.5px] font-semibold text-[#1c1b18]">Concise summary</span>
                              </div>
                              <ChevronDown className="t-acc-chevron size-4 text-[#78716c]" aria-hidden="true" />
                            </button>

                            <div className="t-acc-panel">
                              <div className="t-acc-panel-inner">
                                <div className="border-t border-[#f1efe9] px-3.5 pt-2.5 pb-3.5 sm:px-5 sm:pt-3 sm:pb-4">
                                  <p className="mb-1 text-[12px] font-semibold text-[#1c1b18]">Overview</p>
                                  <p className="text-[12.5px] leading-[1.6] text-[#44403c] sm:text-[13px]">
                                    Covers how the operating system splits process memory into fixed-size pages,
                                    maps virtual addresses to physical frames via a page table, and handles page
                                    faults when required pages remain on disk.
                                  </p>
                                  <div className="mt-3 flex items-center justify-between border-t border-[#f1efe9] pt-2.5 text-[11.5px] text-[#78716c]">
                                    <span>4 key concepts</span>
                                    <button
                                      type="button"
                                      onClick={() => setStudyTab('notes')}
                                      className="t-learn bm-learn inline-flex cursor-pointer items-center gap-1 font-medium text-[#1c1b18]"
                                    >
                                      <span>Edit in notes</span>
                                      <ExternalLink className="t-learn-chevron size-3" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Real Transcript Feed */}
                          <div className="mt-4 sm:mt-5">
                            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-1">
                              <div className="flex items-baseline gap-2">
                                <h3 className="text-[14.5px] font-semibold text-[#1c1b18] sm:text-[15px]">Transcript</h3>
                              </div>
                            </div>

                            <div className="space-y-1">
                              {[
                                ['04:54', 'जब process को RAM से ज़्यादा memory चाहिए, तो OS pages को disk पर swap करता है।'],
                                ['04:59', 'Page table virtual addresses को physical frames से map करती है।'],
                                ['05:04', 'अगर ज़रूरी page RAM में नहीं है, तो page fault trigger होता है।'],
                                ['05:09', 'Active working set को RAM में रखने से thrashing कम हो जाती है।'],
                              ].map(([time, text]) => (
                                <div key={time} className="flex gap-2 rounded-lg px-1.5 py-1.5 text-[12.5px] leading-[1.6] transition-colors hover:bg-white sm:gap-3 sm:px-2 sm:py-2 sm:text-[13px] sm:leading-[1.65]">
                                  <span className="shrink-0 pt-0.5 text-[10.5px] font-medium text-[#858077] tabular-nums sm:text-[11px]">{time}</span>
                                  <span className="min-w-0 text-[#1c1b18]">{text}</span>
                                </div>
                              ))}

                              <div className="mt-1 flex items-start gap-2 rounded-xl bg-[#f1efe9] px-2.5 py-2 text-[11px] text-[#78716c] sm:gap-3 sm:px-3 sm:text-[11.5px]">
                                <span className="shrink-0 font-medium tabular-nums">05:14</span>
                                <span className="min-w-0">Skipped &middot; filler cue at start of segment</span>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Right Study Pane (All 6 real tabs: Notes | Slides | Connections | Quiz | Audio | Chat) */}
                        <div className="min-w-0 bg-white p-3.5 sm:p-5">
                          <Tabs value={studyTab} onValueChange={setStudyTab} className="w-full">
                            <TabsList className="mb-4 grid w-full grid-cols-6 rounded-full bg-[#f5f6f2] p-1">
                              <TabsTrigger value="notes" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">Notes</TabsTrigger>
                              <TabsTrigger value="slides" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">Slides</TabsTrigger>
                              <TabsTrigger value="graph" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">
                                <span className="sm:hidden">Links</span>
                                <span className="hidden sm:inline">Links</span>
                              </TabsTrigger>
                              <TabsTrigger value="quiz" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">Quiz</TabsTrigger>
                              <TabsTrigger value="audio" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">Audio</TabsTrigger>
                              <TabsTrigger value="chat" className="min-w-0 rounded-full px-1 text-[10.5px] whitespace-nowrap sm:text-[11px]">Chat</TabsTrigger>
                            </TabsList>

                            {/* Notes: Generated notes | Your notes switcher (matches real NotesTab) */}
                            <TabsContent value="notes" className="m-0 space-y-3.5">
                              <div className="inline-flex rounded-full bg-[#f5f6f2] p-0.5 text-[11.5px]">
                                <button
                                  type="button"
                                  onClick={() => setNotesView('generated')}
                                  className={`cursor-pointer rounded-full px-3 py-1 font-medium transition-colors ${
                                    notesView === 'generated' ? 'bg-white text-[#222522] shadow-xs' : 'text-[#6c756d]'
                                  }`}
                                >
                                  Generated notes
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setNotesView('personal')}
                                  className={`cursor-pointer rounded-full px-3 py-1 font-medium transition-colors ${
                                    notesView === 'personal' ? 'bg-white text-[#222522] shadow-xs' : 'text-[#6c756d]'
                                  }`}
                                >
                                  Your notes ({personalNotesList.length})
                                </button>
                              </div>

                              {notesView === 'generated' ? (
                                <div className="space-y-3">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <select
                                      value={noteLang}
                                      onChange={(e) => setNoteLang(e.target.value)}
                                      aria-label="Translate note language"
                                      className="h-7 cursor-pointer rounded-full border border-[#d6dbd4] bg-white px-2.5 text-[11.5px] text-[#222522] outline-none"
                                    >
                                      {NOTE_LANG_ENTRIES.map(([code, entry]) => (
                                        <option key={code} value={code}>
                                          {entry.label}
                                        </option>
                                      ))}
                                    </select>
                                    <select
                                      value={noteVersion}
                                      onChange={(e) => setNoteVersion(e.target.value)}
                                      aria-label="Note version"
                                      className="h-7 cursor-pointer rounded-full border border-[#d6dbd4] bg-white px-2.5 text-[11.5px] text-[#222522] outline-none"
                                    >
                                      <option value="v2">v2 · Latest</option>
                                      <option value="v1">v1 · Draft</option>
                                    </select>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={handleCopy}
                                      className="ml-auto h-7 gap-1 rounded-full border-[#d6dbd4] px-2.5 text-[11px]"
                                    >
                                      <Copy className="size-3" /> {copied ? 'Copied' : 'Copy'}
                                    </Button>
                                  </div>

                                  <div className="space-y-2.5 rounded-xl border border-[#e5e8e3] bg-[#fafbf9] p-3.5 text-[12px] leading-[1.6] text-[#222522]">
                                    <h4 className="font-serif text-[16px] font-medium text-[#222522]">
                                      {activeNote.heading}
                                    </h4>
                                    <p className="text-[#4a524b]">{activeNote.intro}</p>
                                    <ul className="space-y-1.5 pl-4 text-[#4a524b] list-disc">
                                      {activeNote.bullets.map(([term, desc]) => (
                                        <li key={term}>
                                          <strong className="font-semibold text-[#222522]">{term}:</strong> {desc}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-2.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {personalNotesList.map((entry) => (
                                      <div
                                        key={entry.id}
                                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] ${
                                          entry.id === activePersonalId
                                            ? 'border-[#3d8b63] bg-[#e6f2ea] font-medium text-[#222522]'
                                            : 'border-[#d6dbd4] bg-white text-[#565c56]'
                                        }`}
                                      >
                                        <button
                                          type="button"
                                          onClick={() => setActivePersonalId(entry.id)}
                                          className="cursor-pointer"
                                        >
                                          {entry.title}
                                        </button>
                                        {personalNotesList.length > 1 ? (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const rem = personalNotesList.filter((n) => n.id !== entry.id);
                                              setPersonalNotesList(rem);
                                              if (activePersonalId === entry.id && rem[0]) {
                                                setActivePersonalId(rem[0].id);
                                              }
                                            }}
                                            aria-label={`Delete ${entry.title}`}
                                            className="cursor-pointer text-[#7a827b] hover:text-red-600"
                                          >
                                            <Trash2 className="size-3" />
                                          </button>
                                        ) : null}
                                      </div>
                                    ))}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const id = `n-${Date.now()}`;
                                        setPersonalNotesList((prev) => [
                                          ...prev,
                                          { id, title: `Note ${prev.length + 1}`, body: '' },
                                        ]);
                                        setActivePersonalId(id);
                                      }}
                                      className="cursor-pointer rounded-full border border-dashed border-[#c2c9c0] px-2.5 py-0.5 text-[11.5px] text-[#565c56] hover:bg-[#f5f6f2]"
                                    >
                                      + New
                                    </button>
                                  </div>
                                  <textarea
                                    value={activePersonalNote?.body ?? ''}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setPersonalNotesList((prev) =>
                                        prev.map((n) => (n.id === activePersonalId ? { ...n, body: val } : n)),
                                      );
                                    }}
                                    rows={4}
                                    placeholder="Write your own notes here..."
                                    className="w-full resize-none rounded-xl border border-[#d6dbd4] bg-[#fafbf9] px-3 py-2 text-[12px] text-[#222522] outline-none focus:border-[#3d8b63]"
                                  />
                                </div>
                              )}
                            </TabsContent>

                            {/* Audio: Dedicated tab matching real AudioTab (all 11 real Bulbul v4 Flash WAV clips, instant playback, version tree, CRUD) */}
                            <TabsContent value="audio" className="m-0 space-y-3">
                              <audio
                                ref={demoAudioRef}
                                onTimeUpdate={(e) => {
                                  const el = e.currentTarget;
                                  if (el.duration > 0) {
                                    setAudioProgress(el.currentTime / el.duration);
                                    setAudioDuration(el.duration);
                                  }
                                }}
                                onLoadedMetadata={(e) => {
                                  setAudioDuration(e.currentTarget.duration || 0);
                                }}
                                onEnded={() => {
                                  setPlayingAudioId(null);
                                  setAudioProgress(0);
                                }}
                                className="hidden"
                              />
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-serif text-[17px] font-medium text-[#222522]">Audio</span>
                                <select
                                  value={audioLang}
                                  onChange={(e) => setAudioLang(e.target.value)}
                                  aria-label="Audio voice language"
                                  className="h-7 cursor-pointer rounded-full border border-[#d6dbd4] bg-white px-2.5 text-[11.5px] text-[#222522] outline-none"
                                >
                                  {AUDIO_LANG_ENTRIES.map(([code, entry]) => (
                                    <option key={code} value={code}>
                                      {entry.label}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {audioNotes.length === 0 && podcasts.length === 0 ? (
                                <div className="grid grid-cols-2 gap-2.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const id = `an-${Date.now()}`;
                                      const url = activeAudioEntry?.url ?? './demo-audio/audiobook-en-IN.wav';
                                      setAudioNotes([{ id, version: 1, lang: audioLang, label: activeAudioEntry?.label ?? 'English', url }]);
                                      toggleDemoAudio(id, url);
                                    }}
                                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-[#e5e8e3] bg-[#fafbf9] p-3.5 text-left hover:border-[#c2c9c0]"
                                  >
                                    <span className="flex size-8 items-center justify-center rounded-xl bg-[#e6f2ea] text-[#222522]">
                                      <Headphones className="size-4" />
                                    </span>
                                    <div>
                                      <div className="text-[12.5px] font-semibold text-[#222522]">Audiobook</div>
                                      <div className="text-[11px] text-[#6c756d]">Spoken narration &middot; {activeAudioEntry?.label ?? 'English'}</div>
                                    </div>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const id = `pc-${Date.now()}`;
                                      const url = activeAudioEntry?.url ?? './demo-audio/audiobook-en-IN.wav';
                                      setPodcasts([{ id, version: 1, lang: audioLang, label: activeAudioEntry?.label ?? 'English', url, showScript: true }]);
                                      toggleDemoAudio(id, url);
                                    }}
                                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-[#e5e8e3] bg-[#fafbf9] p-3.5 text-left hover:border-[#c2c9c0]"
                                  >
                                    <span className="flex size-8 items-center justify-center rounded-xl bg-[#e6f2ea] text-[#3d8b63]">
                                      <MicVocal className="size-4" />
                                    </span>
                                    <div>
                                      <div className="text-[12.5px] font-semibold text-[#222522]">Podcast</div>
                                      <div className="text-[11px] text-[#6c756d]">2-voice recap &middot; {activeAudioEntry?.label ?? 'English'}</div>
                                    </div>
                                  </button>
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  <div className="flex flex-wrap gap-1.5">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        const id = `an-${Date.now()}`;
                                        const url = activeAudioEntry?.url ?? './demo-audio/audiobook-en-IN.wav';
                                        setAudioNotes((prev) => [
                                          { id, version: prev.length + 1, lang: audioLang, label: activeAudioEntry?.label ?? 'English', url },
                                          ...prev,
                                        ]);
                                        toggleDemoAudio(id, url);
                                      }}
                                      className="h-7 gap-1 rounded-full border-[#d6dbd4] px-3 text-[11px]"
                                    >
                                      <Headphones className="size-3" /> {audioNotes.length ? 'New audiobook' : 'Generate audiobook'}
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => {
                                        const id = `pc-${Date.now()}`;
                                        const url = activeAudioEntry?.url ?? './demo-audio/audiobook-en-IN.wav';
                                        setPodcasts((prev) => [
                                          { id, version: prev.length + 1, lang: audioLang, label: activeAudioEntry?.label ?? 'English', url, showScript: true },
                                          ...prev,
                                        ]);
                                        toggleDemoAudio(id, url);
                                      }}
                                      className="h-7 gap-1 rounded-full border-[#d6dbd4] px-3 text-[11px]"
                                    >
                                      <MicVocal className="size-3" /> {podcasts.length ? 'New podcast' : 'Generate podcast'}
                                    </Button>
                                  </div>

                                  {audioNotes.map((track) => {
                                    const isPlaying = playingAudioId === track.id;
                                    const filledBars = isPlaying ? Math.round(audioProgress * 28) : 0;
                                    return (
                                      <div key={track.id} className="rounded-xl border border-[#e5e8e3] bg-[#fafbf9] p-3">
                                        <div className="mb-2 flex items-center justify-between text-[11px] text-[#6c756d]">
                                          <span className="inline-flex items-center gap-1.5">
                                            <span className="rounded-full bg-white px-2 py-0.5 font-mono font-medium text-[#222522]">
                                              v{track.version}
                                            </span>
                                            Audiobook &middot; {track.label}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (playingAudioId === track.id) {
                                                demoAudioRef.current?.pause();
                                                setPlayingAudioId(null);
                                              }
                                              setAudioNotes((prev) => prev.filter((t) => t.id !== track.id));
                                            }}
                                            aria-label="Delete audiobook"
                                            className="cursor-pointer text-[#7a827b] hover:text-red-600"
                                          >
                                            <Trash2 className="size-3.5" />
                                          </button>
                                        </div>
                                        <div className="flex items-center gap-2 rounded-full border border-[#e5e8e3] bg-white px-2.5 py-1.5">
                                          <button
                                            type="button"
                                            onClick={() => toggleDemoAudio(track.id, track.url)}
                                            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#222522] text-white"
                                            aria-label={isPlaying ? 'Pause audiobook' : 'Play audiobook'}
                                          >
                                            {isPlaying ? <Pause className="size-3" /> : <Play className="size-3 fill-current" />}
                                          </button>
                                          <div className="flex h-4 flex-1 items-center gap-[2px]">
                                            {Array.from({ length: 28 }).map((_, i) => (
                                              <span
                                                key={i}
                                                className={`w-[2px] rounded-full transition-colors ${
                                                  i < filledBars ? 'bg-[#3d8b63]' : 'bg-[#d6dbd4]'
                                                }`}
                                                style={{ height: `${30 + ((i * 19) % 70)}%` }}
                                              />
                                            ))}
                                          </div>
                                          <span className="text-[10.5px] text-[#6c756d] tabular-nums">
                                            {audioDuration > 0 && isPlaying
                                              ? `${Math.floor(audioProgress * audioDuration)}s`
                                              : 'Play'}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}

                                  {podcasts.map((track) => {
                                    const isPlaying = playingAudioId === track.id;
                                    const filledBars = isPlaying ? Math.round(audioProgress * 28) : 0;
                                    return (
                                      <div key={track.id} className="rounded-xl border border-[#e5e8e3] bg-[#fafbf9] p-3">
                                        <div className="mb-2 flex items-center justify-between text-[11px] text-[#6c756d]">
                                          <span className="inline-flex items-center gap-1.5">
                                            <span className="rounded-full bg-white px-2 py-0.5 font-mono font-medium text-[#222522]">
                                              v{track.version}
                                            </span>
                                            Podcast &middot; {track.label}
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              if (playingAudioId === track.id) {
                                                demoAudioRef.current?.pause();
                                                setPlayingAudioId(null);
                                              }
                                              setPodcasts((prev) => prev.filter((t) => t.id !== track.id));
                                            }}
                                            aria-label="Delete podcast"
                                            className="cursor-pointer text-[#7a827b] hover:text-red-600"
                                          >
                                            <Trash2 className="size-3.5" />
                                          </button>
                                        </div>
                                        <div className="flex items-center gap-2 rounded-full border border-[#e5e8e3] bg-white px-2.5 py-1.5">
                                          <button
                                            type="button"
                                            onClick={() => toggleDemoAudio(track.id, track.url)}
                                            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#222522] text-white"
                                            aria-label={isPlaying ? 'Pause podcast' : 'Play podcast'}
                                          >
                                            {isPlaying ? <Pause className="size-3" /> : <Play className="size-3 fill-current" />}
                                          </button>
                                          <div className="flex h-4 flex-1 items-center gap-[2px]">
                                            {Array.from({ length: 28 }).map((_, i) => (
                                              <span
                                                key={i}
                                                className={`w-[2px] rounded-full transition-colors ${
                                                  i < filledBars ? 'bg-[#3d8b63]' : 'bg-[#d6dbd4]'
                                                }`}
                                                style={{ height: `${25 + ((i * 23) % 75)}%` }}
                                              />
                                            ))}
                                          </div>
                                          <span className="text-[10.5px] text-[#6c756d] tabular-nums">
                                            {audioDuration > 0 && isPlaying
                                              ? `${Math.floor(audioProgress * audioDuration)}s`
                                              : 'Play'}
                                          </span>
                                        </div>
                                        <div className="mt-2 space-y-1 text-[11px] leading-[1.45] text-[#4a524b]">
                                          <p><strong className="text-[#3d8b63]">Learner:</strong> So paging lets a program use more memory than RAM?</p>
                                          <p><strong className="text-[#3d8b63]">Tutor:</strong> Exactly. Active pages stay in RAM, and the page table handles the mapping.</p>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </TabsContent>

                            {/* Slides */}
                            <TabsContent value="slides" className="m-0 space-y-3">
                              <p className="text-[12px] text-[#78716c]">Timestamped visual frames captured while you watch.</p>
                              <div className="grid grid-cols-2 gap-2.5">
                                {[
                                  ['02:14', 'Page table layout'],
                                  ['04:54', 'Swap to disk flow'],
                                  ['07:32', 'TLB hit vs miss'],
                                  ['11:08', 'Thrashing curve'],
                                ].map(([ts, label]) => (
                                  <div key={ts} className="overflow-hidden rounded-xl border border-[#e6e3dc] bg-[#faf9f6]">
                                    <div className="relative flex aspect-video items-center justify-center bg-[#1c1b18] px-2 pb-5 text-center text-[10.5px] font-medium text-[#e7e5e4] sm:text-[11px]">
                                      <span>{label}</span>
                                      <span className="absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 font-medium text-[10px] text-white">
                                        <Clock className="size-2.5" /> {ts}
                                      </span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </TabsContent>

                            {/* Connections / Knowledge Graph */}
                            <TabsContent value="graph" className="m-0 space-y-3">
                              <div className="flex flex-wrap gap-1.5">
                                {['paging', 'virtual memory', 'tlb cache', 'page fault', 'thrashing'].map((tag) => (
                                  <Badge key={tag} variant="outline" className="rounded-full border-[#e6e3dc] bg-[#faf9f6] text-[11px] font-medium text-[#57534e]">
                                    #{tag}
                                  </Badge>
                                ))}
                              </div>
                              <div className="rounded-xl border border-[#e6e3dc] bg-[#faf9f6] p-2.5 sm:p-3">
                                <svg viewBox="0 0 320 185" className="h-auto w-full" aria-label="Knowledge graph">
                                  <line x1="78" y1="66" x2="160" y2="92" stroke="#3d8b63" strokeOpacity="0.5" strokeWidth="2" />
                                  <line x1="160" y1="92" x2="248" y2="54" stroke="#3d8b63" strokeOpacity="0.5" strokeWidth="2" />
                                  <line x1="160" y1="92" x2="238" y2="140" stroke="#c2c9c0" strokeWidth="1.5" strokeDasharray="4 4" />
                                  <line x1="78" y1="66" x2="98" y2="142" stroke="#c2c9c0" strokeWidth="1.5" strokeDasharray="4 4" />
                                  <circle cx="78" cy="66" r="15" fill="#e6f2ea" stroke="#3d8b63" strokeWidth="1.8" />
                                  <circle cx="160" cy="92" r="22" fill="#222522" />
                                  <circle cx="248" cy="54" r="14" fill="#E6EFE8" stroke="#6F9A78" strokeWidth="1.5" />
                                  <circle cx="238" cy="140" r="13" fill="#ECE8F8" stroke="#8574BA" strokeWidth="1.5" />
                                  <circle cx="98" cy="142" r="12" fill="#FDF2D5" stroke="#C99A3B" strokeWidth="1.5" />
                                  <text x="160" y="96" textAnchor="middle" fill="#FAF9F6" fontSize="9.5" fontFamily="Inter">Paging</text>
                                  <text x="78" y="96" textAnchor="middle" fill="#57534E" fontSize="9.5" fontFamily="Inter">OS Lec 04</text>
                                  <text x="248" y="82" textAnchor="middle" fill="#57534E" fontSize="9.5" fontFamily="Inter">RAM</text>
                                  <text x="238" y="167" textAnchor="middle" fill="#57534E" fontSize="9.5" fontFamily="Inter">TLB</text>
                                  <text x="98" y="169" textAnchor="middle" fill="#57534E" fontSize="9.5" fontFamily="Inter">Anki</text>
                                </svg>
                              </div>
                            </TabsContent>

                            {/* Quiz + Audio Drill + Anki */}
                            <TabsContent value="quiz" className="m-0 space-y-3">
                              <div className="flex flex-wrap gap-1.5">
                                <Button type="button" size="sm" variant="outline" className="h-7 gap-1 rounded-full border-[#e6e3dc] px-3 text-[11px]">
                                  <Headphones className="size-3" /> Audio Drill
                                </Button>
                                <Button type="button" size="sm" variant="outline" className="h-7 gap-1 rounded-full border-[#e6e3dc] px-3 text-[11px]">
                                  <BookOpenCheck className="size-3" /> Anki cards
                                </Button>
                              </div>

                              <div className="rounded-xl border border-[#e6e3dc] bg-[#faf9f6] p-3.5 sm:p-4">
                                <div className="font-medium text-[10px] tracking-[0.06em] text-[#858077] uppercase">
                                  Card 1 of 5 &middot; 05:04
                                </div>
                                <p className="mt-2 font-serif text-[16.5px] leading-[1.35] font-medium text-[#1c1b18] sm:text-[18px]">
                                  What triggers a page fault?
                                </p>
                                {showQuizAnswer ? (
                                  <div className="mt-3 rounded-lg border border-[#e6e3dc] bg-white p-3 text-[12px] leading-[1.5] text-[#44403c]">
                                    Accessing a virtual page that is not currently mapped into RAM. The OS fetches it from disk and updates the page table.
                                  </div>
                                ) : null}
                                <div className="mt-3 flex gap-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setShowQuizAnswer((s) => !s)}
                                    className="h-7 rounded-full px-3 text-[11px]"
                                  >
                                    {showQuizAnswer ? 'Hide answer' : 'Show answer'}
                                  </Button>
                                  <Button type="button" size="sm" className="h-7 rounded-full bg-[#1c1b18] px-3 text-[11px] text-[#faf9f6]">
                                    Got it
                                  </Button>
                                </div>
                              </div>
                            </TabsContent>

                            {/* Chat (interactive with live typing, thinking dots & grounded citations) */}
                            <TabsContent value="chat" className="m-0 space-y-3">
                              <div className="max-h-[210px] space-y-2.5 overflow-y-auto pr-0.5">
                                {chatMessages.map((msg, idx) =>
                                  msg.role === 'user' ? (
                                    <div
                                      key={idx}
                                      className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-br-sm bg-[#222522] px-3.5 py-2 text-[12px] text-[#f6f5f0]"
                                    >
                                      {msg.text}
                                    </div>
                                  ) : (
                                    <div
                                      key={idx}
                                      className="rounded-2xl rounded-tl-sm border border-[#e5e8e3] bg-[#fafbf9] p-3 text-[12px] leading-[1.55] text-[#222522]"
                                    >
                                      {msg.text}
                                    </div>
                                  ),
                                )}
                                {chatThinking ? (
                                  <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-[#e5e8e3] bg-[#fafbf9] px-3.5 py-2.5 text-[#3d8b63]">
                                    <Loader variant="dots" size={18} label="Thinking" className="text-[#3d8b63]" />
                                  </div>
                                ) : null}
                              </div>
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleSendChat();
                                }}
                                className="flex items-center gap-2 rounded-full border border-[#d6dbd4] bg-[#fafbf9] py-1 pr-1 pl-3.5"
                              >
                                <input
                                  type="text"
                                  value={chatInput}
                                  onChange={(e) => setChatInput(e.target.value)}
                                  placeholder="Ask about this lecture…"
                                  className="min-w-0 flex-1 bg-transparent text-[12px] text-[#222522] outline-none placeholder:text-[#7a827b]"
                                />
                                <button
                                  type="submit"
                                  aria-label="Send message"
                                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#222522] text-white hover:bg-[#3d8b63]"
                                >
                                  <Send className="size-3" />
                                </button>
                              </form>
                            </TabsContent>
                          </Tabs>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                /* 1:1 Replica of YouTube Lecture + Benchmate Live Side Panel */
                <div className="overflow-hidden rounded-2xl border border-[#e6e3dc] bg-[#0f0f0f] shadow-[0_24px_64px_rgba(28,27,24,0.14)]">
                  <div className="flex items-center justify-between border-b border-white/10 bg-[#181818] px-4 py-2 text-[11px] text-[#a1a1aa]">
                    <div className="flex items-center gap-3">
                      <div className="flex gap-2" aria-hidden="true">
                        <span className="size-3 rounded-full bg-[#ff5f57]" />
                        <span className="size-3 rounded-full bg-[#febc2e]" />
                        <span className="size-3 rounded-full bg-[#28c840]" />
                      </div>
                    </div>
                    <span className="hidden text-[#a1a1aa] sm:inline">Live Side Panel</span>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-[1fr_340px]">
                    {/* Dark YouTube lecture stage */}
                    <div className="flex min-w-0 flex-col p-3 sm:p-5">
                      <div className="relative flex aspect-video w-full flex-col justify-between overflow-hidden rounded-xl border border-white/10 bg-[#18181b] p-3 sm:p-5 lg:p-6">
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded-md bg-black/60 px-2 py-0.5 text-[9.5px] font-medium text-white/80 sm:px-2.5 sm:py-1 sm:text-[10.5px]">
                            CS201 &middot; Lecture 04
                          </span>
                          <span className="rounded-md bg-[#d95f33] px-1.5 py-0.5 text-[9px] font-semibold text-white sm:px-2 sm:text-[10px]">
                            CAPTURING
                          </span>
                        </div>
                        <div className="mx-auto w-full max-w-[420px] rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-center sm:px-5 sm:py-4">
                          <p className="text-[9.5px] font-medium tracking-[0.06em] text-[#ffb56b] uppercase sm:text-[11px]">Virtual Memory</p>
                          <p className="mt-0.5 font-serif text-[15px] leading-snug text-white sm:mt-1 sm:text-[22px] sm:leading-tight lg:text-[26px]">
                            Virtual Address &rarr; Page Table &rarr; Frame
                          </p>
                        </div>
                        <div className="space-y-1 sm:space-y-1.5">
                          <div className="h-1 w-full overflow-hidden rounded-full bg-white/20">
                            <div className="h-full w-[38%] rounded-full bg-[#ff0033]" />
                          </div>
                          <div className="flex justify-between text-[9.5px] font-medium text-white/70 sm:text-[10.5px]">
                            <span>05:09 / 42:18</span>
                            <span>1080p HD</span>
                          </div>
                        </div>
                      </div>
                      <h3 className="mt-3 text-[15px] font-semibold text-white sm:mt-4 sm:text-[17px]">
                        Virtual Memory &amp; Paging Explained &middot; हिन्दी में
                      </h3>
                      <p className="mt-1 text-[12px] text-[#a1a1aa] sm:text-[13px]">Systems Lab India &middot; 148K views &middot; CS201 Operating Systems</p>
                    </div>

                    {/* Minimal Single-Session Side Panel (1:1 with updated extension UI) */}
                    <div className="flex min-w-0 flex-col gap-3.5 border-t border-white/10 bg-[#faf9f6] p-3.5 text-[#1c1b18] sm:gap-4 sm:p-4 lg:border-t-0 lg:border-l">
                      {/* Top row: Video time (top-left) + subtle live dot */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#e6e3dc] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57534e] tabular-nums">
                          <Clock className="size-3 text-[#858077]" />
                          <DigitSwap value="05:09 / 42:18" direction="up" className="leading-none" />
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#d95f33]">
                          <span className="size-1.5 animate-pulse rounded-full bg-[#d95f33]" />
                          <span className="t-shimmer bm-shimmer" data-text="Listening">
                            Listening
                          </span>
                        </span>
                      </div>

                      {/* Clean video title */}
                      <div className="space-y-0.5">
                        <div className="line-clamp-2 font-serif text-[19px] leading-[1.22] font-medium tracking-[-0.02em] text-[#1c1b18]">
                          Virtual Memory &amp; Paging Explained
                        </div>
                        <div className="truncate text-[12px] text-[#78716c]">Systems Lab India</div>
                      </div>

                      {/* Two compact language dropdowns */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex h-7 items-center gap-1 rounded-full border border-[#e6e3dc] bg-white px-2.5 text-[11.5px] font-medium text-[#1c1b18]">
                          Audio: Auto
                          <ChevronDown className="size-3 text-[#78716c]" />
                        </span>
                        <select
                          value={spNoteLang}
                          onChange={(e) => setSpNoteLang(e.target.value)}
                          aria-label="Note language"
                          className="h-7 cursor-pointer rounded-full border border-[#e6e3dc] bg-white px-2.5 text-[11.5px] font-medium text-[#1c1b18] outline-none"
                        >
                          <option value="English">Notes: English</option>
                          <option value="Hindi">Notes: Hindi</option>
                          <option value="Malayalam">Notes: Malayalam</option>
                          <option value="Tamil">Notes: Tamil</option>
                        </select>
                      </div>

                      {/* Minimal transcript card: fills remaining space + smooth Read more (.t-acc) */}
                      <div
                        className="t-acc flex min-h-[160px] flex-1 flex-col rounded-2xl border border-[#e6e3dc] bg-white"
                        data-open={spTranscriptExpanded ? 'true' : 'false'}
                      >
                        <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
                          <span className="text-[11px] font-medium text-[#78716c]">
                            Transcript &middot; हिन्दी
                          </span>
                          <button
                            type="button"
                            onClick={() => setSpTranscriptExpanded((v) => !v)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-[#1c1b18] hover:bg-[#f3f1eb]"
                          >
                            <span>{spTranscriptExpanded ? 'Show less' : 'Read more'}</span>
                            <ChevronDown className="t-acc-chevron size-3" aria-hidden="true" />
                          </button>
                        </div>

                        <div className="t-acc-panel">
                          <div className="t-acc-panel-inner">
                            <div className="space-y-2 px-3.5 pb-2.5 text-[12px] leading-[1.6] text-[#57534e]">
                              <p>
                                <span className="mr-1.5 text-[10.5px] font-medium text-[#858077] tabular-nums">04:59</span>
                                Page table virtual addresses को physical frames से map करती है।
                              </p>
                              <p>
                                <span className="mr-1.5 text-[10.5px] font-medium text-[#858077] tabular-nums">05:04</span>
                                अगर ज़रूरी page RAM में नहीं है, तो page fault trigger होता है।
                              </p>
                            </div>
                          </div>
                        </div>

                        <div
                          className={`px-3.5 ${
                            spTranscriptExpanded ? 'border-t border-[#eeece6] py-2.5' : 'pb-3'
                          } text-[12.5px] leading-[1.6] text-[#1c1b18]`}
                        >
                          <span className="mr-1.5 text-[10.5px] font-medium text-[#858077] tabular-nums">05:09</span>
                          Active working set को RAM में रखने से thrashing कम हो जाती है।
                        </div>
                      </div>

                      {/* Minimal actions */}
                      <div className="mt-auto space-y-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setSurface('workspace')}
                          className="flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-[#1c1b18] text-[12.5px] font-medium text-[#faf9f6] hover:bg-[#33312b]"
                        >
                          <Square className="size-3 fill-current" />
                          <span>Stop &amp; Save</span>
                        </button>
                        <div className="grid grid-cols-2 gap-2">
                          <Button type="button" size="sm" variant="outline" className="h-8 min-w-0 gap-1 rounded-full border-[#e6e3dc] bg-white px-2 text-[11px] whitespace-nowrap sm:px-3 sm:text-[11.5px]">
                            <Camera className="size-3 shrink-0" />
                            <span className="truncate">Capture Frame</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setSurface('workspace')}
                            className="t-learn bm-learn h-8 min-w-0 gap-1 rounded-full border-[#e6e3dc] bg-white px-2 text-[11px] whitespace-nowrap sm:px-3 sm:text-[11.5px]"
                          >
                            <ExternalLink className="size-3 shrink-0" />
                            <span className="truncate">Workspace</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how-it-works" className="border-b border-[#e6e3dc] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
            <div className="mb-8 max-w-[520px] sm:mb-10">
              <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase sm:text-[11.5px]">How it works</p>
              <h2 className="mt-2 font-serif text-[clamp(26px,3.6vw,40px)] leading-[1.1] font-medium tracking-[-0.02em] text-balance">
                From lecture playback to practice
              </h2>
            </div>
            <div className="divide-y divide-[#e6e3dc] border-y border-[#e6e3dc]">
              {[
                ['01', 'Listen live', 'Press Start on YouTube or any video site. Audio transcribes in the spoken language, including natural code-mixed speech.'],
                ['02', 'Notes on pause', 'Pause or finish to generate structured notes in your chosen language, with filler removed and timestamps preserved.'],
                ['03', 'Connect & ask', 'Links concepts into a knowledge graph and indexes every lecture with EmbeddingGemma 2 so you can search by meaning or voice.'],
                ['04', 'Revise by ear', 'Generate Anki cards, run active-recall quizzes, play a 2-voice podcast recap, or step through hands-free Audio Drill.'],
              ].map(([num, title, desc]) => (
                <div key={num} className="grid grid-cols-1 gap-2 py-5 sm:gap-3 sm:py-7 md:grid-cols-[72px_220px_1fr] md:items-baseline md:gap-8">
                  <span className="text-[12px] font-medium text-[#d95f33] tabular-nums">{num}</span>
                  <h3 className="font-serif text-[20px] font-medium sm:text-[22px]">{title}</h3>
                  <p className="max-w-[60ch] text-[14.5px] leading-[1.62] text-[#57534e] sm:text-[15px] sm:leading-[1.65]">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Alternating Feature Showcase Rows */}
        <section id="features" className="border-b border-[#e6e3dc] bg-[#f5f4ef] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[1160px] space-y-14 px-4 sm:space-y-20 sm:px-6 lg:space-y-24">
            {/* Row 1: Code-mixed speech */}
            <div className="grid grid-cols-1 items-center gap-7 sm:gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-16">
              <div>
                <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase sm:text-[11.5px]">
                  Multilingual speech
                </p>
                <h2 className="mt-2 font-serif text-[clamp(26px,3.6vw,42px)] leading-[1.08] font-medium tracking-[-0.025em] text-[#1c1b18]">
                  When teachers switch languages mid-sentence.
                </h2>
                <p className="mt-3 max-w-[46ch] text-[14.5px] leading-[1.65] text-[#57534e] sm:mt-4 sm:text-[15.5px] sm:leading-[1.68]">
                  Most note tools break the moment a lecture jumps between Hindi, Tamil, Malayalam,
                  and English. Benchmate transcribes natural spoken audio with{' '}
                  <strong className="font-semibold text-[#1c1b18]">Saaras v4</strong> so every
                  explanation stays intact.
                </p>
              </div>

              <div className="rounded-2xl border border-[#e6e3dc] bg-white p-4 shadow-[0_12px_36px_rgba(28,27,24,0.05)] sm:rounded-3xl sm:p-8">
                <div className="mb-4 flex flex-wrap gap-2 sm:mb-5">
                  {(
                    [
                      ['auto', 'Auto-detect'],
                      ['codemix', 'Code-mix'],
                      ['roman', 'Roman'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCodeMixMode(id)}
                      className={`cursor-pointer rounded-full border px-3 py-1 text-[11.5px] font-medium transition-colors sm:px-3.5 sm:text-[12px] ${
                        codeMixMode === id
                          ? 'border-[#1c1b18] bg-[#1c1b18] text-[#faf9f6]'
                          : 'border-[#e6e3dc] bg-[#f5f4ef] text-[#57534e] hover:text-[#1c1b18]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <p className="font-serif text-[18px] leading-[1.48] text-[#1c1b18] sm:text-[21px] sm:leading-[1.5]">
                  {codeMixMode === 'roman'
                    ? '“Page table virtual addresses ko physical frames se map karti hai.”'
                    : codeMixMode === 'auto'
                      ? '“जब process को RAM से ज़्यादा memory चाहिए, तो OS pages को disk पर swap करता है।”'
                      : '“Page table virtual addresses को physical frames से map करती है।”'}
                </p>
                <p className="mt-3 text-[12px] text-[#858077] sm:mt-4 sm:text-[12.5px]">
                  Captured directly from a CS201 lecture in real time.
                </p>
              </div>
            </div>

            {/* Row 2: Connected knowledge graph */}
            <div className="grid grid-cols-1 items-center gap-7 sm:gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
              <div className="order-2 rounded-2xl border border-[#e6e3dc] bg-white p-4 shadow-[0_12px_36px_rgba(28,27,24,0.05)] sm:rounded-3xl sm:p-8 lg:order-1">
                <svg viewBox="0 0 420 220" className="h-auto w-full" aria-label="Knowledge graph">
                  <line x1="95" y1="84" x2="210" y2="112" stroke="#D95F33" strokeOpacity="0.45" strokeWidth="2.5" />
                  <line x1="210" y1="112" x2="328" y2="72" stroke="#D95F33" strokeOpacity="0.45" strokeWidth="2.5" />
                  <line x1="210" y1="112" x2="305" y2="168" stroke="#C8C2B7" strokeWidth="2" strokeDasharray="5 5" />
                  <line x1="95" y1="84" x2="128" y2="174" stroke="#C8C2B7" strokeWidth="2" strokeDasharray="5 5" />
                  <circle cx="95" cy="84" r="22" fill="#FDE8DC" stroke="#D95F33" strokeWidth="2" />
                  <circle cx="210" cy="112" r="30" fill="#1C1B18" />
                  <circle cx="328" cy="72" r="20" fill="#E6EFE8" stroke="#6F9A78" strokeWidth="2" />
                  <circle cx="305" cy="168" r="19" fill="#ECE8F8" stroke="#8574BA" strokeWidth="2" />
                  <circle cx="128" cy="174" r="18" fill="#FDF2D5" stroke="#C99A3B" strokeWidth="2" />
                  <text x="210" y="117" textAnchor="middle" fill="#FAF9F6" fontSize="12" fontWeight="500" fontFamily="Inter">
                    Paging
                  </text>
                  <text x="95" y="124" textAnchor="middle" fill="#57534E" fontSize="11.5" fontFamily="Inter">
                    OS Lec 04
                  </text>
                  <text x="328" y="110" textAnchor="middle" fill="#57534E" fontSize="11.5" fontFamily="Inter">
                    Virtual RAM
                  </text>
                  <text x="305" y="204" textAnchor="middle" fill="#57534E" fontSize="11.5" fontFamily="Inter">
                    Page Fault
                  </text>
                  <text x="128" y="209" textAnchor="middle" fill="#57534E" fontSize="11.5" fontFamily="Inter">
                    Anki Cards
                  </text>
                </svg>
              </div>

              <div className="order-1 lg:order-2">
                <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase sm:text-[11.5px]">
                  Connected study
                </p>
                <h2 className="mt-2 font-serif text-[clamp(26px,3.6vw,42px)] leading-[1.08] font-medium tracking-[-0.025em] text-[#1c1b18]">
                  Every lecture links together.
                </h2>
                <p className="mt-3 max-w-[46ch] text-[14.5px] leading-[1.65] text-[#57534e] sm:mt-4 sm:text-[15.5px] sm:leading-[1.68]">
                  Topics extracted from each session map into one interactive graph, so concepts from
                  last week&apos;s playlist connect directly to what you&apos;re watching today.
                </p>
              </div>
            </div>

            {/* Row 3: Audio-first revision */}
            <div className="grid grid-cols-1 items-center gap-7 sm:gap-10 lg:grid-cols-[1fr_1.05fr] lg:gap-16">
              <div>
                <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase sm:text-[11.5px]">
                  Listen &amp; recall
                </p>
                <h2 className="mt-2 font-serif text-[clamp(26px,3.6vw,42px)] leading-[1.08] font-medium tracking-[-0.025em] text-[#1c1b18]">
                  Review without re-reading.
                </h2>
                <p className="mt-3 max-w-[46ch] text-[14.5px] leading-[1.65] text-[#57534e] sm:mt-4 sm:text-[15.5px] sm:leading-[1.68]">
                  Play a spoken <strong className="font-semibold text-[#1c1b18]">Audio Note</strong>,
                  catch up with a short <strong className="font-semibold text-[#1c1b18]">2-voice recap</strong>{' '}
                  , or step through hands-free{' '}
                  <strong className="font-semibold text-[#1c1b18]">Audio Drill</strong> powered by
                  Bulbul v4 Flash.
                </p>
              </div>

              <div className="rounded-2xl border border-[#e6e3dc] bg-white p-4 shadow-[0_12px_36px_rgba(28,27,24,0.05)] sm:rounded-3xl sm:p-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex rounded-full bg-[#fde8dc] px-3 py-1 text-[11px] font-semibold text-[#b84821] sm:text-[11.5px]">
                    Audio Drill &middot; 2 / 5
                  </span>
                  <button
                    type="button"
                    onClick={() => setDrillRevealed((v) => !v)}
                    className="cursor-pointer rounded-full border border-[#e6e3dc] bg-[#faf9f6] px-3 py-1 text-[11px] font-medium whitespace-nowrap text-[#1c1b18] hover:bg-[#f3f1eb] sm:text-[11.5px]"
                  >
                    {drillRevealed ? 'Hide answer' : 'Reveal answer'}
                  </button>
                </div>

                <p className="mt-4 font-serif text-[18px] leading-[1.4] text-[#1c1b18] sm:text-[21px]">
                  Why does thrashing slow down the system?
                </p>

                <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[#f1efe9] sm:mt-5">
                  <div
                    className={`h-full rounded-full bg-[#d95f33] transition-all duration-500 ${
                      drillRevealed ? 'w-full' : 'w-[62%]'
                    }`}
                  />
                </div>

                <p className="mt-3 text-[12px] leading-[1.55] text-[#78716c] sm:text-[12.5px]">
                  {drillRevealed
                    ? 'The OS spends more time swapping pages between RAM and disk than executing instructions.'
                    : 'Short pause before Bulbul v4 Flash reads the answer aloud.'}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Audio & AI Trace band */}
        <section className="border-b border-[#e6e3dc] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto grid max-w-[1200px] grid-cols-1 gap-5 px-4 sm:gap-8 sm:px-6 lg:grid-cols-2 lg:gap-10">
            <Card className="rounded-2xl border-[#e6e3dc] bg-white py-0 shadow-none">
              <CardHeader className="border-b border-[#eeece6] px-4 py-4 sm:px-6 sm:py-5">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase">Audio revision</p>
                    <CardTitle className="mt-1 font-serif text-[21px] font-medium sm:text-[24px]">Spoken notes &amp; drills</CardTitle>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4 px-4 py-4 sm:px-6 sm:py-6">
                <TaskList
                  size="sm"
                  accent="#3d8b63"
                  tasks={[
                    { id: 'a1', label: 'Audiobooks: flowing spoken narration of any note' },
                    { id: 'a2', label: '2-Voice Podcast: natural study dialogue' },
                    { id: 'a3', label: 'Audio Drill: question, pause, answer' },
                  ]}
                />
                <div className="pt-1">
                  <ToolChips
                    summary="Modes"
                    items={[
                      { id: 'm1', label: '11 voice languages', icon: <Headphones className="size-3" />, state: 'active' },
                      { id: 'm2', label: 'Mic Q&A', icon: <Mic className="size-3" /> },
                    ]}
                  />
                </div>
                <TextShimmer as="p" duration={3} className="font-medium text-[11px] tracking-[0.04em] text-[#858077]">
                  Built directly into the Notes, Quiz, and Chat tabs.
                </TextShimmer>
              </CardContent>
            </Card>

            <div className="flex flex-col gap-5 sm:gap-6">
              <Card className="rounded-2xl border-[#e6e3dc] bg-white py-0 shadow-none">
                <CardContent className="p-4 sm:p-6">
                  <ThinkingTrace
                    title="Voice & semantic chat flow"
                    defaultOpen
                    steps={[
                      { id: 'v1', label: 'Transcribe voice question (Saaras v4)', state: 'done' },
                      { id: 'v2', label: 'Search lecture library (EmbeddingGemma 2)', state: 'done' },
                      { id: 'v3', label: 'Write cited answer (Sarvam 105B)', state: 'active' },
                    ]}
                  />
                </CardContent>
              </Card>

              <InsightCards
                items={[
                  { id: 'i1', title: 'Search', value: 'Semantic', caption: 'Find any idea across all your lectures.' },
                  { id: 'i2', title: 'Flashcards', value: 'Anki cards', caption: 'Generated automatically from each lecture.' },
                  { id: 'i3', title: 'Graph', value: 'Linked', caption: 'Connects topics across lectures.' },
                ]}
              />
            </div>
          </div>
        </section>

        {/* Languages — Centered Cloud */}
        <section id="languages" className="border-b border-[#e6e3dc] bg-[#f5f4ef] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[920px] px-4 text-center sm:px-6">
            <h2 className="font-serif text-[clamp(28px,4vw,44px)] leading-[1.1] font-medium tracking-[-0.025em] text-balance text-[#1c1b18]">
              All 22 Indian languages, plus English.
            </h2>
            <p className="mx-auto mt-3 max-w-[54ch] text-[14.5px] leading-[1.65] text-[#57534e] sm:mt-4 sm:text-[15px] sm:leading-[1.68]">
              Transcribe, write notes, and translate across 23 languages &middot; spoken audio in
              11 &middot; semantic search in 100+.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-2 sm:mt-9 sm:gap-2.5">
              {LANGUAGES.map((lang) => (
                <Badge
                  key={lang.name}
                  variant="outline"
                  className="gap-1.5 rounded-full border-[#e2dfd7] bg-white px-3 py-1 text-[12px] font-normal text-[#1c1b18] shadow-[0_1px_2px_rgba(28,27,24,0.03)] sm:px-4 sm:py-1.5 sm:text-[13px]"
                >
                  <span>{lang.name}</span>
                  {lang.native ? <span className="text-[11px] text-[#858077] sm:text-[12px]">{lang.native}</span> : null}
                </Badge>
              ))}
            </div>
          </div>
        </section>

        {/* Models — Centered Heading */}
        {/* Adaptive formats section (brief, non-technical) */}
        <section id="adaptive" className="border-b border-[#e6e3dc] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[1200px] px-4 sm:px-6">
            <div className="max-w-[56ch]">
              <p className="text-[11px] font-medium tracking-[0.08em] text-[#3d8b63] uppercase">
                Adaptive by default
              </p>
              <h2 className="mt-2 font-serif text-[28px] leading-[1.12] font-medium tracking-[-0.02em] text-[#222522] sm:text-[36px]">
                Notes that fit what you&apos;re watching
              </h2>
              <p className="mt-3 text-[15px] leading-[1.65] text-[#565c56]">
                Whether it&apos;s a lecture, a recipe, or a podcast, Benchmate picks the right
                layout for your notes and audio automatically.
              </p>
            </div>

            <div className="mt-7 flex flex-wrap gap-2">
              {[
                'Science & Maths',
                'Coding',
                'Finance & Business',
                'How-To & Recipes',
                'Current Affairs & GK',
                'Talks & Stories',
                'Everything else',
              ].map((label) => (
                <span
                  key={label}
                  className="inline-flex items-center rounded-full border border-[#d6dbd4] bg-white px-3.5 py-1.5 text-[13px] font-medium text-[#222522]"
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
        </section>

        <section id="models" className="border-b border-[#e6e3dc] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[1040px] px-4 sm:px-6">
            <div className="mx-auto mb-8 max-w-[560px] text-center sm:mb-10">
              <h2 className="font-serif text-[clamp(28px,4vw,44px)] leading-[1.1] font-medium tracking-[-0.025em] text-balance text-[#1c1b18]">
                Six Sarvam models working together
              </h2>
            </div>
            <div className="overflow-hidden rounded-2xl border border-[#e6e3dc] bg-white">
              <div className="divide-y divide-[#eeece6]">
                {MODELS.map((m) => (
                  <div key={m.id} className="grid grid-cols-1 gap-1.5 px-4 py-3.5 sm:gap-2 sm:px-6 sm:py-4 md:grid-cols-[200px_190px_1fr] md:items-center md:gap-6">
                    <span className="w-fit rounded-full border border-[#f2d1c1] bg-[#fde8dc] px-3 py-0.5 text-[12px] font-medium text-[#b84821] sm:text-[12.5px]">
                      {m.id}
                    </span>
                    <span className="text-[13.5px] font-semibold text-[#1c1b18]">{m.label}</span>
                    <span className="text-[13.5px] leading-[1.55] text-[#57534e] sm:text-[14px]">{m.desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* FAQ (transitions.dev .t-acc) */}
        <section id="faq" className="border-b border-[#e6e3dc] py-14 sm:py-20 lg:py-24">
          <div className="mx-auto max-w-[760px] px-4 sm:px-6">
            <p className="text-[11px] font-medium tracking-[0.08em] text-[#78716c] uppercase sm:text-[11.5px]">FAQ</p>
            <h2 className="mt-2 mb-6 font-serif text-[28px] leading-[1.1] font-medium tracking-[-0.02em] sm:mb-8 sm:text-[34px]">
              Common questions
            </h2>
            <div className="divide-y divide-[#e6e3dc] border-y border-[#e6e3dc]">
              {FAQ_ITEMS.map((item, idx) => {
                const isOpen = openFaq === idx;
                return (
                  <div key={item.q} className="t-acc bm-faq-item" data-open={isOpen ? 'true' : 'false'}>
                    <button
                      type="button"
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                      aria-expanded={isOpen}
                      className="flex w-full cursor-pointer items-center justify-between gap-4 py-4 text-left text-[14.5px] font-medium text-[#1c1b18] sm:py-5 sm:text-[15.5px]"
                    >
                      <span>{item.q}</span>
                      <ChevronDown className="t-acc-chevron size-4 shrink-0 text-[#78716c]" aria-hidden="true" />
                    </button>
                    <div className="t-acc-panel">
                      <div className="t-acc-panel-inner">
                        <p className="pb-4 text-[14px] leading-[1.62] text-[#57534e] sm:pb-5 sm:text-[14.5px] sm:leading-[1.65]">{item.a}</p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section className="py-14 pb-20 sm:py-20 sm:pb-28">
          <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-6 px-4 sm:gap-8 sm:px-6 md:flex-row md:items-center">
            <div>
              <h2 className="font-serif text-[28px] leading-[1.1] font-medium tracking-[-0.02em] sm:text-[34px]">
                Open a lecture and try it
              </h2>
              <p className="mt-2 text-[14.5px] text-[#57534e] sm:text-[15px]">
                Try it right in your browser or add the Benchmate extension to Chrome.
              </p>
            </div>
            <div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row sm:flex-wrap sm:gap-3">
              <Magnetic strength={0.14} className="w-full sm:w-auto">
                <Button asChild size="lg" className="h-11 w-full rounded-full bg-[#1c1b18] px-6 text-[14px] font-medium text-[#faf9f6] hover:bg-[#33312b] sm:h-12 sm:w-auto">
                  <a href={SANDBOX_URL} target="_blank" rel="noreferrer">
                    <span>Test Here</span>
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </a>
                </Button>
              </Magnetic>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setInstallOpen(true)}
                className="h-11 w-full rounded-full border-[#d6d2c9] bg-white px-6 text-[14px] font-medium text-[#1c1b18] hover:bg-[#f3f1eb] sm:h-12 sm:w-auto"
              >
                <Download className="size-4" aria-hidden="true" />
                <span>Download Extension Here</span>
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#e6e3dc] pt-8 pb-24 sm:pt-9">
        <div className="mx-auto flex max-w-[1200px] flex-col items-start justify-between gap-3 px-4 text-[13px] text-[#78716c] sm:flex-row sm:flex-wrap sm:items-center sm:gap-4 sm:px-6">
          <span className="inline-flex items-center gap-2 font-serif text-[18px] font-medium text-[#1c1b18]">
            <img src="./benchmate-logo.png" alt="" className="size-5 rounded-[5px]" />
            Benchmate
          </span>
          <span>Built for Sarvam Year-End Hackathon 2026</span>
          <div className="flex items-center gap-6">
            <a href={SANDBOX_URL} target="_blank" rel="noreferrer" className="hover:text-[#1c1b18]">Test Here</a>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className="hover:text-[#1c1b18]">GitHub</a>
          </div>
        </div>
      </footer>

      {/* Floating ScrollProgress pill from rareui.com */}
      <ScrollProgress sections={SECTIONS} className="bottom-4 sm:bottom-6" />

      <Dialog open={installOpen} onOpenChange={setInstallOpen}>
        <DialogContent className="w-[calc(100%-2rem)] max-w-[460px] rounded-2xl border-[#e6e3dc] bg-white p-5 sm:p-6">
          <DialogHeader>
            <DialogTitle className="font-serif text-[24px] font-medium">Install Benchmate in Chrome</DialogTitle>
            <DialogDescription className="text-[13.5px] text-[#57534e]">
              Download the extension and add it to Chrome in two quick steps.
            </DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-2.5 pl-5 text-[14px] leading-[1.55] text-[#44403c]">
            <li>Download and unzip <code className="rounded bg-[#f3f1eb] px-1.5 py-0.5 text-[12.5px]">benchmate-extension.zip</code>.</li>
            <li>Open <code className="rounded bg-[#f3f1eb] px-1.5 py-0.5 text-[12.5px]">chrome://extensions</code>, enable <strong>Developer mode</strong>, click <strong>Load unpacked</strong>, and select the unzipped folder.</li>
          </ol>
          <DialogFooter className="mt-2 flex-col gap-2 sm:flex-row sm:justify-start">
            <Button asChild className="w-full rounded-full bg-[#1c1b18] px-5 text-[#faf9f6] hover:bg-[#33312b] sm:w-auto">
              <a href={EXTENSION_ZIP_URL} download="benchmate-extension.zip">
                <Download className="size-4" aria-hidden="true" />
                <span>Download ZIP</span>
              </a>
            </Button>
            <Button asChild variant="outline" className="w-full rounded-full border-[#d6d2c9] px-5 sm:w-auto">
              <a href={SANDBOX_URL} target="_blank" rel="noreferrer">Or Test Online</a>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
