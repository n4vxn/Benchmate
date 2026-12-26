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
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="93"
                height="20"
                viewBox="0 0 93 20"
                focusable="false"
                aria-hidden="true"
                className="block h-[20px] w-[93px] fill-current text-white"
              >
                <g>
                  <path
                    d="M14.4848 20C14.4848 20 23.5695 20 25.8229 19.4C27.0917 19.06 28.0459 18.08 28.3808 16.87C29 14.65 29 9.98 29 9.98C29 9.98 29 5.34 28.3808 3.14C28.0459 1.9 27.0917 0.94 25.8229 0.61C23.5695 0 14.4848 0 14.4848 0C14.4848 0 5.42037 0 3.17711 0.61C1.9286 0.94 0.954148 1.9 0.59888 3.14C0 5.34 0 9.98 0 9.98C0 9.98 0 14.65 0.59888 16.87C0.954148 18.08 1.9286 19.06 3.17711 19.4C5.42037 20 14.4848 20 14.4848 20Z"
                    fill="#FF0033"
                  />
                  <path d="M19 10L11.5 5.75V14.25L19 10Z" fill="white" />
                </g>
                <g>
                  <path d="M37.1384 18.8999V13.4399L40.6084 2.09994H38.0184L36.6984 7.24994C36.3984 8.42994 36.1284 9.65994 35.9284 10.7999H35.7684C35.6584 9.79994 35.3384 8.48994 35.0184 7.22994L33.7384 2.09994H31.1484L34.5684 13.4399V18.8999H37.1384Z" />
                  <path d="M44.1003 6.29994C41.0703 6.29994 40.0303 8.04994 40.0303 11.8199V13.6099C40.0303 16.9899 40.6803 19.1099 44.0403 19.1099C47.3503 19.1099 48.0603 17.0899 48.0603 13.6099V11.8199C48.0603 8.44994 47.3803 6.29994 44.1003 6.29994ZM45.3903 14.7199C45.3903 16.3599 45.1003 17.3899 44.0503 17.3899C43.0203 17.3899 42.7303 16.3499 42.7303 14.7199V10.6799C42.7303 9.27994 42.9303 8.02994 44.0503 8.02994C45.2303 8.02994 45.3903 9.34994 45.3903 10.6799V14.7199Z" />
                  <path d="M52.2713 19.0899C53.7313 19.0899 54.6413 18.4799 55.3913 17.3799H55.5013L55.6113 18.8999H57.6012V6.53994H54.9613V16.4699C54.6812 16.9599 54.0312 17.3199 53.4212 17.3199C52.6512 17.3199 52.4113 16.7099 52.4113 15.6899V6.53994H49.7812V15.8099C49.7812 17.8199 50.3613 19.0899 52.2713 19.0899Z" />
                  <path d="M62.8261 18.8999V4.14994H65.8661V2.09994H57.1761V4.14994H60.2161V18.8999H62.8261Z" />
                  <path d="M67.8728 19.0899C69.3328 19.0899 70.2428 18.4799 70.9928 17.3799H71.1028L71.2128 18.8999H73.2028V6.53994H70.5628V16.4699C70.2828 16.9599 69.6328 17.3199 69.0228 17.3199C68.2528 17.3199 68.0128 16.7099 68.0128 15.6899V6.53994H65.3828V15.8099C65.3828 17.8199 65.9628 19.0899 67.8728 19.0899Z" />
                  <path d="M80.6744 6.26994C79.3944 6.26994 78.4744 6.82994 77.8644 7.73994H77.7344C77.8144 6.53994 77.8744 5.51994 77.8744 4.70994V1.43994H75.3244L75.3144 12.1799L75.3244 18.8999H77.5444L77.7344 17.6999H77.8044C78.3944 18.5099 79.3044 19.0199 80.5144 19.0199C82.5244 19.0199 83.3844 17.2899 83.3844 13.6099V11.6999C83.3844 8.25994 82.9944 6.26994 80.6744 6.26994ZM80.7644 13.6099C80.7644 15.9099 80.4244 17.2799 79.3544 17.2799C78.8544 17.2799 78.1644 17.0399 77.8544 16.5899V9.23994C78.1244 8.53994 78.7244 8.02994 79.3944 8.02994C80.4744 8.02994 80.7644 9.33994 80.7644 11.7299V13.6099Z" />
                  <path d="M92.6517 11.4999C92.6517 8.51994 92.3517 6.30994 88.9217 6.30994C85.6917 6.30994 84.9717 8.45994 84.9717 11.6199V13.7899C84.9717 16.8699 85.6317 19.1099 88.8417 19.1099C91.3817 19.1099 92.6917 17.8399 92.5417 15.3799L90.2917 15.2599C90.2617 16.7799 89.9117 17.3999 88.9017 17.3999C87.6317 17.3999 87.5717 16.1899 87.5717 14.3899V13.5499H92.6517V11.4999ZM88.8617 7.96994C90.0817 7.96994 90.1717 9.11994 90.1717 11.0699V12.0799H87.5717V11.0699C87.5717 9.13994 87.6517 7.96994 88.8617 7.96994Z" />
                </g>
              </svg>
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
