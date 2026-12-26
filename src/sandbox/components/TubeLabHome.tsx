import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Clock,
  History,
  Home,
  ListVideo,
  MoreVertical,
  Play,
  Plus,
  Tv,
  Zap,
} from 'lucide-react';
import { formatClock, formatViews, type SandboxVideo } from '../videos';

const AVATAR_TONES = ['#d95f33', '#2563eb', '#16a34a', '#9333ea', '#0891b2', '#ca8a04'];

function channelTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? '#272727';
}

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
  const channels: Array<{ name: string; initial: string; tone: string }> = [];
  for (const video of videos) {
    if (!languages.some((item) => item.code === video.language)) {
      languages.push({ code: video.language, label: video.languageLabel });
    }
    if (!channels.some((item) => item.name === video.channel)) {
      channels.push({
        name: video.channel,
        initial: video.channel.slice(0, 1).toUpperCase(),
        tone: channelTone(video.channel),
      });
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
      {/* Left YouTube-style dark navigation rail (matches latest YouTube UI) */}
      <aside className="tb-yt-sidebar" aria-label="YouTube navigation">
        <button
          type="button"
          className={`tb-side-item${activeFilter === 'all' ? ' is-active' : ''}`}
          onClick={() => onFilterChange('all')}
        >
          <Home size={20} strokeWidth={activeFilter === 'all' ? 2.2 : 1.7} />
          <span>Home</span>
        </button>
        <button type="button" className="tb-side-item" onClick={() => onFilterChange('all')}>
          <Zap size={20} strokeWidth={1.7} />
          <span>Shorts</span>
        </button>

        <div className="tb-side-sep" />

        <button type="button" className="tb-side-item tb-side-section" onClick={onOpenDashboard}>
          <span>You</span>
          <ChevronUp size={16} className="tb-side-chevron" aria-hidden="true" />
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <History size={20} strokeWidth={1.7} />
          <span>History</span>
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <ListVideo size={20} strokeWidth={1.7} />
          <span>Playlists</span>
        </button>
        <button type="button" className="tb-side-item" onClick={onOpenDashboard}>
          <Clock size={20} strokeWidth={1.7} />
          <span>Watch Later</span>
        </button>

        <div className="tb-side-sep" />

        <button type="button" className="tb-side-item tb-side-section" onClick={() => onFilterChange('all')}>
          <Tv size={18} strokeWidth={1.7} />
          <span>Subscriptions</span>
          <ChevronUp size={16} className="tb-side-chevron" aria-hidden="true" />
        </button>
        {channels.slice(0, 6).map((ch) => (
          <button
            key={ch.name}
            type="button"
            className="tb-side-item tb-side-sub"
            onClick={() => onFilterChange('all')}
            title={ch.name}
          >
            <span className="tb-side-avatar" style={{ background: ch.tone }} aria-hidden="true">
              {ch.initial}
            </span>
            <span className="tb-side-sub-name">{ch.name}</span>
          </button>
        ))}
        <button type="button" className="tb-side-item" onClick={() => onFilterChange('all')}>
          <ChevronDown size={18} strokeWidth={1.7} />
          <span>Show more</span>
        </button>
      </aside>

      <main className="tb-yt-main">
        {/* Category filter chips (matching latest YouTube bar) */}
        <div className="tb-yt-chips-wrap">
          <div className="tb-yt-chips" role="group" aria-label="Filter by language">
            <button
              type="button"
              className="tb-chip tb-chip-create"
              onClick={onOpenDashboard}
            >
              <Plus size={14} strokeWidth={2} aria-hidden="true" />
              <span>Custom feed</span>
            </button>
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
          <span className="tb-chips-next" aria-hidden="true">
            <ChevronRight size={16} />
          </span>
        </div>

        {/* 3-column YouTube video grid */}
        <section className="tb-feed" aria-label="Videos" data-tour="video-grid">
          {loading ? (
            <div className="tb-grid" aria-busy="true" aria-label="Loading videos">
              {[0, 1, 2, 3, 4, 5].map((index) => (
                <div key={index} className="tb-card tb-card-skeleton">
                  <div className="tb-skel tb-skel-thumb" />
                  <div className="tb-card-row">
                    <div className="tb-skel tb-skel-avatar" />
                    <div className="tb-card-body">
                      <div className="tb-skel tb-skel-line" />
                      <div className="tb-skel tb-skel-line is-short" />
                    </div>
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
              {visible.map((video, index) => (
                <button
                  key={video.id}
                  type="button"
                  className="tb-card"
                  data-tour={index === 0 ? 'first-video' : undefined}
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
                    <span
                      className="tb-channel-avatar"
                      style={{ background: channelTone(video.channel) }}
                      aria-hidden="true"
                    >
                      {video.channel.slice(0, 1).toUpperCase()}
                    </span>
                    <div className="tb-card-body">
                      <h3 className="tb-card-title">{video.title}</h3>
                      <p className="tb-card-meta tb-card-channel">
                        <span>{video.channel}</span>
                        <CheckCircle2 size={12} className="tb-verified-icon" aria-hidden="true" />
                      </p>
                      <p className="tb-card-meta">
                        {formatViews(video.id)} · {video.languageLabel}
                      </p>
                    </div>
                    <span className="tb-card-more" aria-hidden="true">
                      <MoreVertical size={16} />
                    </span>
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
