import {
  CircleAlert,
  Clock,
  Flame,
  History,
  Home,
  LayoutDashboard,
  ListVideo,
  Play,
  PlaySquare,
} from 'lucide-react';
import { formatClock, formatViews, type SandboxVideo } from '../videos';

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
    return `${video.title} ${video.channel} ${video.description} ${video.languageLabel}`
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="tb-yt-layout">
      {/* Left YouTube-style navigation rail */}
      <aside className="tb-yt-sidebar" aria-label="YouTube navigation">
        <button
          type="button"
          className={`tb-side-item${activeFilter === 'all' ? ' is-active' : ''}`}
          onClick={() => onFilterChange('all')}
        >
          <Home size={18} />
          <span>Home</span>
        </button>
        <button type="button" className="tb-side-item" onClick={() => onFilterChange('all')}>
          <Flame size={18} />
          <span>Shorts</span>
        </button>
        <div className="tb-side-sep" />
        <p className="tb-side-heading">You</p>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <History size={18} />
          <span>History</span>
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <ListVideo size={18} />
          <span>Playlists</span>
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <Clock size={18} />
          <span>Watch Later</span>
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <PlaySquare size={18} />
          <span>Subscriptions</span>
        </button>
        <div className="tb-side-sep" />
        <button type="button" className="tb-side-item tb-side-bm" onClick={onOpenDashboard}>
          <LayoutDashboard size={18} />
          <span>Benchmate Notes</span>
        </button>
      </aside>

      <main className="tb-yt-main">
        {/* Category filter chips */}
        <div className="tb-yt-chips" role="group" aria-label="Filter by language">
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

        {/* Video grid */}
        <section className="tb-feed" aria-label="Videos" data-tour="video-grid">
          {loading ? (
            <div className="tb-grid" aria-busy="true" aria-label="Loading videos">
              {[0, 1, 2, 3].map((index) => (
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
                <p className="tb-empty-title">
                  {videos.length === 0 ? 'No demo videos yet' : 'No clips match those filters'}
                </p>
                <p className="tb-empty-text">
                  {videos.length === 0
                    ? 'Run scripts/fetch-sandbox-videos.py to download the demo clips into public/sandbox/videos.'
                    : 'Try another language or clear the search box.'}
                </p>
              </div>
              {videos.length > 0 ? (
                <button type="button" className="tb-btn" onClick={() => onFilterChange('all')}>
                  Show all clips
                </button>
              ) : null}
            </div>
          ) : (
            <div className="tb-grid">
              {visible.map((video) => (
                <button
                  key={video.id}
                  type="button"
                  className="tb-card"
                  onClick={() => onWatch(video.id)}
                >
                  <div className="tb-thumb-wrap">
                    {video.poster ? (
                      <img src={video.poster} alt="" className="tb-thumb" loading="lazy" />
                    ) : null}
                    <span className="tb-duration">{formatClock(video.durationSec)}</span>
                    <span className="tb-play-hover" aria-hidden="true">
                      <Play size={18} fill="currentColor" strokeWidth={0} />
                    </span>
                  </div>
                  <div className="tb-card-row">
                    <span className="tb-channel-avatar" aria-hidden="true">
                      {video.channel.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="tb-card-body">
                      <h3 className="tb-card-title">{video.title}</h3>
                      <p className="tb-card-meta">{video.channel}</p>
                      <p className="tb-card-meta">
                        {formatViews(video.id)} · {video.languageLabel}
                      </p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
