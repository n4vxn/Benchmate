import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  LayoutDashboard,
  Lock,
  Play,
  RotateCw,
  Search,
} from 'lucide-react';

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
  onQueryChange: (value: string) => void;
  onTogglePanel: () => void;
  onOpenDashboard: () => void;
  onHome: () => void;
}

/**
 * Fake browser chrome (address bar + extension toolbar) above the TubeLab
 * site header. The "Ambient Notes" button top-right is the sandbox's stand-in
 * for the browser toolbar puzzle icon: it opens the real side panel drawer.
 */
export function SiteHeader({
  url,
  panelOpen,
  hintVisible,
  listening,
  liveLabel,
  hasKey,
  query,
  onQueryChange,
  onTogglePanel,
  onOpenDashboard,
  onHome,
}: SiteHeaderProps) {
  const displayUrl = url.replace(/^https?:\/\//, '');
  return (
    <header className="tb-top">
      <div className="tb-browserbar">
        <div className="tb-traffic" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="tb-navbtns" aria-hidden="true">
          <ArrowLeft size={15} />
          <ArrowRight size={15} />
          <RotateCw size={13} />
        </div>
        <div className="tb-address" title="The tab URL Ambient Notes sees (simulated)">
          <Lock size={12} aria-hidden="true" />
          <span className="tb-address-url">{displayUrl}</span>
          <span className="tb-address-tag">simulated tab</span>
        </div>

        <span className={`tb-live-chip${listening ? ' is-live' : ''}`} title="Real engine, real MediaRecorder, real IndexedDB — running in this page">
          <span className="tb-live-dot" aria-hidden="true" />
          Sandbox · live
        </span>

        <button type="button" className="tb-dash-btn" onClick={onOpenDashboard} title="Open the real Ambient Notes workspace">
          <LayoutDashboard size={15} aria-hidden="true" />
          <span>Dashboard</span>
        </button>

        <div className="tb-ext-wrap">
          <button
            type="button"
            className={`tb-ext-btn${panelOpen ? ' is-active' : ''}${hintVisible ? ' is-hinting' : ''}${listening ? ' is-listening' : ''}`}
            onClick={onTogglePanel}
            aria-pressed={panelOpen}
            aria-label={panelOpen ? 'Close the Ambient Notes side panel' : 'Open the Ambient Notes side panel'}
            title="Ambient Notes extension — open the real side panel"
            data-testid="extension-button"
          >
            <span className="tb-ext-icon" aria-hidden="true">
              <AudioLines size={18} />
            </span>
            <span className="tb-ext-text">
              <span className="tb-ext-name">Ambient Notes</span>
              <span className="tb-ext-sub">{panelOpen ? 'Close side panel' : 'Open side panel'}</span>
            </span>
            {listening ? <span className="tb-ext-badge">{liveLabel ?? 'LIVE'}</span> : null}
          </button>
          {hintVisible ? (
            <span className="tb-ext-tip" role="status">
              Extension: open the side panel
            </span>
          ) : null}
        </div>
      </div>

      <div className="tb-sitehead">
        <button type="button" className="tb-brand" onClick={onHome} aria-label="TubeLab home">
          <span className="tb-brand-mark" aria-hidden="true">
            <Play size={15} fill="currentColor" />
          </span>
          <span className="tb-brand-name">TubeLab</span>
        </button>

        <label className="tb-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Search short lessons"
            aria-label="Search TubeLab videos"
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <span className="tb-sitehead-note">
          {hasKey
            ? 'Sarvam API key saved — real transcription & notes enabled'
            : 'No key yet — add one in the panel, or use the built-in mock adapters'}
        </span>
      </div>
    </header>
  );
}
