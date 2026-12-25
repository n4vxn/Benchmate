import { AudioLines, CircleAlert, LayoutDashboard, Play, Sparkles } from 'lucide-react';
import { formatClock, formatViews, languageTone, type SandboxVideo } from '../videos';

interface TubeLabHomeProps {
  videos: SandboxVideo[];
  loading: boolean;
  error: string | null;
  activeFilter: string;
  query: string;
  onFilterChange: (filter: string) => void;
  onWatch: (videoId: string) => void;
  onOpenDashboard: () => void;
  onRetry?: () => void;
}

export function TubeLabHome({
  videos,
  loading,
  error,
  activeFilter,
  query,
  onFilterChange,
  onWatch,
  onOpenDashboard,
  onRetry,
}: TubeLabHomeProps) {
  const languages: Array<{ code: string; label: string }> = [];
  for (const video of videos) {
    if (!languages.some((item) => item.code === video.language)) {
      languages.push({ code: video.language, label: video.languageLabel });
    }
  }
  const needle = query.trim().toLowerCase();
  const visible = videos.filter((video) => {
    if (activeFilter !== 'all' && video.language !== activeFilter) return false;
    if (!needle) return true;
    return `${video.title} ${video.channel} ${video.description} ${video.languageLabel}`.toLowerCase().includes(needle);
  });

  return (
    <main className="tb-home">
      <section className="tb-hero">
        <div className="tb-hero-copy">
          <p className="tb-eyebrow">
            <Sparkles size={13} aria-hidden="true" /> A dummy video site for a live hackathon sandbox
          </p>
          <h1 className="tb-hero-title">Learn something new in a minute.</h1>
          <p className="tb-hero-sub">
            Pick a short lesson below and press play. Then open the <strong>Ambient Notes</strong> extension
            button in the top-right: the real side panel listens to this tab, records the audio, and turns it
            into notes in your browser — no install needed.
          </p>
          <div className="tb-hero-points">
            <span className="tb-point">Real tab audio capture</span>
            <span className="tb-point">Real Sarvam adapters with your key</span>
            <span className="tb-point">Real IndexedDB &amp; workspace</span>
          </div>
        </div>

        <aside className="tb-how" aria-label="How to try the sandbox">
          <h2 className="tb-how-title">Try it in 3 steps</h2>
          <ol className="tb-how-list">
            <li>
              <span className="tb-how-num">1</span>
              <span>
                <strong>Play a clip</strong> on TubeLab. Sound stays on — the capture is live from this tab.
              </span>
            </li>
            <li>
              <span className="tb-how-num">2</span>
              <span>
                <strong>Open the Ambient Notes extension</strong> (top-right). Paste your Sarvam API key for
                real transcription &amp; notes, or choose <em>Try Demo Session</em> to run the built-in mock
                adapters.
              </span>
            </li>
            <li>
              <span className="tb-how-num">3</span>
              <span>
                <strong>Press Start Listening</strong> in the panel, then <em>Generate Now</em> (or pause for
                30s) and open the <strong>Dashboard</strong> to read the note.
              </span>
            </li>
          </ol>
          <button type="button" className="tb-link-btn" onClick={onOpenDashboard}>
            <LayoutDashboard size={14} aria-hidden="true" /> Already listening? Open the dashboard
          </button>
        </aside>
      </section>

      <section className="tb-feed" aria-label="Videos">
        <div className="tb-feed-head">
          <h2 className="tb-feed-title">Short lessons</h2>
          <div className="tb-filters" role="group" aria-label="Filter by language">
            <button
              type="button"
              className={`tb-chip${activeFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => onFilterChange('all')}
              aria-pressed={activeFilter === 'all'}
            >
              All
            </button>
            {languages.map((language) => (
              <button
                key={language.code}
                type="button"
                className={`tb-chip${activeFilter === language.code ? ' is-active' : ''}`}
                onClick={() => onFilterChange(language.code)}
                aria-pressed={activeFilter === language.code}
              >
                {language.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="tb-grid" aria-busy="true" aria-label="Loading videos">
            {[0, 1, 2].map((index) => (
              <div key={index} className="tb-card tb-card-skeleton">
                <div className="tb-skel tb-skel-thumb" />
                <div className="tb-card-body">
                  <div className="tb-skel tb-skel-line" />
                  <div className="tb-skel tb-skel-line is-short" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="tb-empty" role="alert">
            <CircleAlert size={20} aria-hidden="true" />
            <div>
              <p className="tb-empty-title">The demo videos could not be loaded</p>
              <p className="tb-empty-text">{error}</p>
            </div>
            {onRetry ? (
              <button type="button" className="tb-btn" onClick={onRetry}>
                Try again
              </button>
            ) : null}
          </div>
        ) : visible.length === 0 ? (
          <div className="tb-empty">
            <div>
              <p className="tb-empty-title">{videos.length === 0 ? 'No demo videos yet' : 'No clips match those filters'}</p>
              <p className="tb-empty-text">
                {videos.length === 0
                  ? 'Run scripts/fetch-sandbox-videos.py to download the demo clips into public/sandbox/videos.'
                  : 'Try another language or clear the search box.'}
              </p>
            </div>
            {videos.length > 0 ? (
              <button
                type="button"
                className="tb-btn"
                onClick={() => {
                  onFilterChange('all');
                }}
              >
                Show all clips
              </button>
            ) : null}
          </div>
        ) : (
          <div className="tb-grid">
            {visible.map((video) => (
              <article key={video.id} className="tb-card">
                <button
                  type="button"
                  className="tb-thumb"
                  onClick={() => onWatch(video.id)}
                  aria-label={`Watch ${video.title}`}
                  data-testid={`video-card-${video.id}`}
                >
                  {video.poster ? (
                    <img src={video.poster} alt="" loading="lazy" draggable={false} />
                  ) : (
                    <span className="tb-thumb-fallback" aria-hidden="true">
                      <Play size={26} fill="currentColor" />
                    </span>
                  )}
                  <span className="tb-thumb-play" aria-hidden="true">
                    <Play size={20} fill="currentColor" />
                  </span>
                  <span className="tb-thumb-dur">{formatClock(video.durationSec)}</span>
                  <span className={`tb-lang tb-lang-${languageTone(video.language)}`}>{video.languageLabel}</span>
                </button>
                <div className="tb-card-body">
                  <h3 className="tb-card-title">
                    <button type="button" onClick={() => onWatch(video.id)}>
                      {video.title}
                    </button>
                  </h3>
                  <p className="tb-card-ch">{video.channel}</p>
                  <p className="tb-card-meta">
                    {formatViews(video.id)} · {video.languageLabel} · {formatClock(video.durationSec)}
                  </p>
                  <p className="tb-card-desc">{video.description}</p>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="tb-note-strip" aria-label="About this sandbox">
        <span className="tb-note-icon" aria-hidden="true">
          <AudioLines size={16} />
        </span>
        <p>
          <strong>This page is the “tab” Ambient Notes is watching.</strong> The address bar shows the
          simulated URL the extension sees (<code>tubelab.demo</code>). Everything else is real: the side panel,
          the capture engine, IndexedDB, and — when you save your own Sarvam API key — live Sarvam speech and
          note generation. Without a key, the built-in mock adapters run instead.
        </p>
      </section>
    </main>
  );
}
