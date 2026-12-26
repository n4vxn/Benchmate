import {
  ArrowLeft,
  ArrowRight,
  Bell,
  ChevronDown,
  Compass,
  LayoutDashboard,
  Lock,
  Menu,
  Mic,
  MoreVertical,
  Play,
  Plus,
  Puzzle,
  RotateCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface SiteHeaderProps {
  /** The simulated tab URL the "extension" is attached to. */
  url: string;
  panelOpen: boolean;
  /** First-visit nudge pointing at the extension button. */
  hintVisible: boolean;
  /** True while the engine holds a capture on this tab (listening / armed). */
  listening: boolean;
  /** Short engine state shown in the badge when listening. */
  liveLabel: string | null;
  hasKey: boolean;
  query: string;
  activeTab?: 'youtube' | 'workspace';
  onQueryChange: (value: string) => void;
  onTogglePanel: () => void;
  onOpenDashboard: () => void;
  onHome: () => void;
  onBack?: () => void;
  onStartTour?: () => void;
}

/**
 * Realistic Chrome browser window shell (tab strip, omnibox, Extensions puzzle
 * dropdown, pinned Benchmate icon, and three-dots menu) above the YouTube-style
 * dark header. Uses shadcn DropdownMenu and Lucide icons.
 */
export function SiteHeader({
  url,
  panelOpen,
  hintVisible,
  listening,
  liveLabel,
  hasKey,
  query,
  activeTab = 'youtube',
  onQueryChange,
  onTogglePanel,
  onOpenDashboard,
  onHome,
  onBack,
  onStartTour,
}: SiteHeaderProps) {
  const rawUrl =
    activeTab === 'workspace'
      ? 'benchmate://workspace'
      : url.replace(/^https?:\/\//, '');
  const slashIdx = rawUrl.indexOf('/');
  const urlHost = slashIdx >= 0 ? rawUrl.slice(0, slashIdx) : rawUrl;
  const urlPath = slashIdx >= 0 ? rawUrl.slice(slashIdx) : '';

  return (
    <header className="tb-top">
      {/* 1. Chrome tab strip */}
      <div className="tb-tabstrip" role="tablist" aria-label="Browser tabs">
        <div className="tb-traffic" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>

        <span className="tb-tab-search-chev" aria-hidden="true">
          <ChevronDown size={14} />
        </span>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'youtube'}
          className={`tb-browser-tab${activeTab === 'youtube' ? ' is-active' : ''}`}
          onClick={onHome}
        >
          <span className="tb-tab-favicon tb-tab-favicon-yt" aria-hidden="true">
            <Play size={9} fill="currentColor" strokeWidth={0} />
          </span>
          <span className="tb-tab-title">YouTube</span>
          <span className="tb-tab-close" aria-hidden="true">
            <X size={11} />
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'workspace'}
          data-tour="workspace-tab"
          className={`tb-browser-tab${activeTab === 'workspace' ? ' is-active' : ''}`}
          onClick={onOpenDashboard}
        >
          <span className="tb-tab-favicon" aria-hidden="true">
            <img src="/icons/icon32.png" alt="" className="size-4 rounded-[3px]" />
          </span>
          <span className="tb-tab-title">Benchmate Workspace</span>
        </button>

        <button
          type="button"
          className="tb-newtab-btn"
          onClick={onHome}
          aria-label="New tab (returns to YouTube home)"
          title="Back to YouTube home"
        >
          <Plus size={14} />
        </button>

        <div className="tb-tabstrip-spacer" />

        {onStartTour ? (
          <button
            type="button"
            className="tb-guide-pill"
            onClick={onStartTour}
            title="Start a quick optional walkthrough"
          >
            <Compass size={12} aria-hidden="true" />
            <span>Guide</span>
          </button>
        ) : null}
      </div>

      {/* 2. Chrome toolbar / omnibox */}
      <div className="tb-browserbar">
        <div className="tb-navbtns" aria-hidden="true">
          <button type="button" className="tb-icon-btn" onClick={onBack ?? onHome} title="Back">
            <ArrowLeft size={15} />
          </button>
          <button type="button" className="tb-icon-btn" disabled title="Forward">
            <ArrowRight size={15} />
          </button>
          <button type="button" className="tb-icon-btn" onClick={onHome} title="Reload">
            <RotateCw size={14} />
          </button>
        </div>

        <div className="tb-address" title="Simulated Chrome address bar">
          <Lock size={12} className="tb-address-lock" aria-hidden="true" />
          <span className="tb-address-url">
            <span className="tb-address-host">{urlHost}</span>
            {urlPath ? <span className="tb-address-path">{urlPath}</span> : null}
          </span>
          <Star size={14} className="tb-address-star" aria-hidden="true" />
        </div>

        {/* Pinned Extensions toolbar */}
        <div className="tb-ext-wrap">
          <button
            type="button"
            className={`tb-ext-btn${panelOpen ? ' is-active' : ''}${hintVisible ? ' is-hinting' : ''}${listening ? ' is-listening' : ''}`}
            onClick={onTogglePanel}
            aria-pressed={panelOpen}
            aria-label={panelOpen ? 'Close Benchmate side panel' : 'Open Benchmate side panel'}
            title="Benchmate extension — open side panel"
            data-testid="extension-button"
          >
            <img src="/icons/icon32.png" alt="" className="size-4 shrink-0 rounded-[4px]" />
            <span className="tb-ext-name">Benchmate</span>
            {listening ? <span className="tb-ext-badge">{liveLabel ?? 'LIVE'}</span> : null}
          </button>

          {hintVisible && false ? (
            <span className="tb-ext-tip" role="status">
              Click to open Benchmate
            </span>
          ) : null}
        </div>

        {/* Extensions puzzle dropdown */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="tb-icon-btn"
              data-tour="extensions-menu"
              aria-label="Extensions menu"
              title="Extensions"
            >
              <Puzzle size={16} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60 rounded-xl border border-zinc-800 bg-[#1f1f1f] text-zinc-100">
            <DropdownMenuLabel className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              Extensions
            </DropdownMenuLabel>
            <DropdownMenuSeparator className="bg-zinc-800" />
            <DropdownMenuItem
              onClick={onTogglePanel}
              className="cursor-pointer gap-2.5 rounded-lg py-2 focus:bg-zinc-800 focus:text-white"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-medium">Benchmate</span>
                <span className="text-[11px] text-zinc-400">
                  {hasKey ? 'Ready to listen' : 'Ready to try'}
                </span>
              </div>
            </DropdownMenuItem>
            <DropdownMenuSeparator className="bg-zinc-800" />
            <DropdownMenuItem
              onClick={onOpenDashboard}
              className="cursor-pointer gap-2 rounded-lg text-[12.5px] focus:bg-zinc-800 focus:text-white"
            >
              <LayoutDashboard size={14} />
              <span>Open Workspace</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <span className="tb-toolbar-divider" aria-hidden="true" />

        <button type="button" className="tb-chrome-avatar" onClick={onOpenDashboard} title="Benchmate Workspace">
          N
        </button>

        {/* Three-dots Chrome menu */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="tb-icon-btn"
              aria-label="More options"
              title="Customize and control"
            >
              <MoreVertical size={16} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 rounded-xl border border-zinc-800 bg-[#1f1f1f] text-zinc-100">
            <DropdownMenuItem
              onClick={onTogglePanel}
              className="cursor-pointer gap-2 rounded-lg text-[12.5px] focus:bg-zinc-800 focus:text-white"
            >
              <Play size={14} />
              <span>{panelOpen ? 'Close Benchmate panel' : 'Open Benchmate panel'}</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={onOpenDashboard}
              className="cursor-pointer gap-2 rounded-lg text-[12.5px] focus:bg-zinc-800 focus:text-white"
            >
              <LayoutDashboard size={14} />
              <span>Open Workspace</span>
            </DropdownMenuItem>
            {onStartTour ? (
              <>
                <DropdownMenuSeparator className="bg-zinc-800" />
                <DropdownMenuItem
                  onClick={onStartTour}
                  className="cursor-pointer gap-2 rounded-lg text-[12.5px] focus:bg-zinc-800 focus:text-white"
                >
                  <Compass size={14} />
                  <span>Start quick guide</span>
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* 3. YouTube-style dark header */}
      {activeTab === 'youtube' ? (
        <div className="tb-sitebar">
          <div className="tb-yt-left">
            <button type="button" className="tb-icon-btn" onClick={onHome} aria-label="Menu">
              <Menu size={19} />
            </button>
            <button type="button" className="tb-brand" onClick={onHome} aria-label="YouTube home">
              <span className="tb-brand-mark" aria-hidden="true">
                <Play size={12} fill="currentColor" strokeWidth={0} />
              </span>
              <span className="tb-brand-name">YouTube</span>
              <span className="tb-brand-region">IN</span>
            </button>
          </div>

          <form
            className="tb-search-wrap"
            onSubmit={(event) => event.preventDefault()}
            role="search"
          >
            <div className="tb-search">
              <input
                type="search"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder="Search"
                aria-label="Search videos"
              />
              <button type="submit" className="tb-search-submit" aria-label="Search">
                <Search size={17} aria-hidden="true" />
              </button>
            </div>
            <button type="button" className="tb-mic-btn" aria-label="Search with your voice" title="Voice search">
              <Mic size={16} />
            </button>
          </form>

          <div className="tb-yt-right">
            <button type="button" className="tb-create-btn" onClick={onOpenDashboard} title="Create or open Benchmate Workspace">
              <Plus size={17} strokeWidth={1.8} />
              <span>Create</span>
            </button>
            <button type="button" className="tb-icon-btn tb-bell-btn" aria-label="Notifications" title="Notifications">
              <Bell size={19} strokeWidth={1.7} />
              <span className="tb-bell-badge" aria-hidden="true">7</span>
            </button>
            <button type="button" className="tb-avatar" onClick={onTogglePanel} title="Open Benchmate">
              N
            </button>
          </div>
        </div>
      ) : null}
    </header>
  );
}
