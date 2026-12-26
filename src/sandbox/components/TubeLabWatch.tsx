import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Maximize,
  Minimize,
  MoreHorizontal,
  MoreVertical,
  Pause,
  Play,
  RectangleHorizontal,
  Settings,
  Share2,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { setActiveVideo } from '../shim/capture-graph';
import { formatClock, formatViews, type SandboxVideo } from '../videos';

const AVATAR_TONES = ['#d95f33', '#2563eb', '#16a34a', '#9333ea', '#0891b2', '#ca8a04'];

function channelTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? '#272727';
}

interface TubeLabWatchProps {
  video: SandboxVideo;
  videos: SandboxVideo[];
  onWatch: (videoId: string) => void;
  onHome: () => void;
  /** Reports play/pause/ended for the active <video> so the fake tab updates. */
  onPlaybackChange: (video: HTMLVideoElement, playing: boolean) => void;
}

function Thumb({ video }: { video: SandboxVideo }) {
  return (
    <span className="tb-rel-thumb">
      {video.poster ? (
        <img src={video.poster} alt="" loading="lazy" draggable={false} />
      ) : (
        <span className="tb-thumb-fallback" aria-hidden="true">
          <Play size={18} fill="currentColor" />
        </span>
      )}
      <span className="tb-thumb-dur">{formatClock(video.durationSec)}</span>
    </span>
  );
}

/**
 * Watch page modeled after YouTube's dark watch layout with custom YouTube-style
 * player controls. The <video> element is mounted only here so the observer
 * cleanly reports VIDEO_UNLOADED when returning Home.
 */
export function TubeLabWatch({ video, videos, onWatch, onPlaybackChange }: TubeLabWatchProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [liked, setLiked] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [relFilter, setRelFilter] = useState<'all' | 'channel' | 'related' | 'foryou'>('all');

  // Custom YouTube-style player state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(video.durationSec || 0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsActive, setControlsActive] = useState(true);

  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setActiveVideo(node);
  }, []);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(video.durationSec || 0);
    setControlsActive(true);
  }, [video.id, video.durationSec]);

  useEffect(
    () => () => {
      if (videoRef.current) {
        setActiveVideo(null);
        videoRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handlePlay = useCallback(() => {
    setIsPlaying(true);
    const element = videoRef.current;
    if (element) onPlaybackChange(element, true);
  }, [onPlaybackChange]);

  const handlePause = useCallback(() => {
    setIsPlaying(false);
    setControlsActive(true);
    const element = videoRef.current;
    if (element) onPlaybackChange(element, false);
  }, [onPlaybackChange]);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play();
    } else {
      el.pause();
    }
  };

  const toggleMute = () => {
    const el = videoRef.current;
    if (!el) return;
    const next = !el.muted;
    el.muted = next;
    setIsMuted(next);
  };

  const handleVolumeChange = (next: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.volume = next;
    el.muted = next === 0;
    setVolume(next);
    setIsMuted(next === 0);
  };

  const handleSeek = (e: MouseEvent<HTMLDivElement>) => {
    const el = videoRef.current;
    if (!el || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    el.currentTime = ratio * duration;
    setCurrentTime(ratio * duration);
  };

  const toggleFullscreen = () => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void wrap.requestFullscreen?.();
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const others = videos.filter((item) => item.id !== video.id);
  const credit = video.uploader ?? video.channel;

  return (
    <main className="tb-watch tb-watch-yt">
      <div className="tb-watch-main">
        <div
          ref={wrapRef}
          className={`tb-player-card tb-yt-player${isPlaying ? ' is-playing' : ''}${controlsActive ? ' show-controls' : ''}`}
          onMouseEnter={() => setControlsActive(true)}
          onMouseLeave={() => {
            if (isPlaying) setControlsActive(false);
          }}
        >
          <div className="tb-player-wrap">
            <video
              key={video.id}
              ref={attachVideo}
              className="tb-player"
              playsInline
              preload="metadata"
              poster={video.poster}
              src={video.file}
              onClick={togglePlay}
              onDoubleClick={toggleFullscreen}
              onPlay={handlePlay}
              onPause={handlePause}
              onEnded={handlePause}
              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                  setDuration(e.currentTarget.duration);
                }
              }}
              data-testid="tubelab-player"
            />

            {/* Custom YouTube-style dark controls bar */}
            <div className="tb-yt-controls" onClick={(e) => e.stopPropagation()}>
              <div
                className="tb-yt-scrub"
                role="slider"
                aria-label="Seek video"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(currentTime)}
                tabIndex={0}
                onClick={handleSeek}
              >
                <div className="tb-yt-scrub-track">
                  <div className="tb-yt-scrub-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <span className="tb-yt-scrub-thumb" style={{ left: `${progressPct}%` }} />
              </div>

              <div className="tb-yt-controls-row">
                <div className="tb-yt-ctrl-left">
                  <button
                    type="button"
                    className="tb-yt-ctrl-btn"
                    onClick={togglePlay}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? (
                      <Pause size={20} fill="currentColor" strokeWidth={0} />
                    ) : (
                      <Play size={20} fill="currentColor" strokeWidth={0} />
                    )}
                  </button>

                  <div className="tb-yt-vol-group">
                    <button
                      type="button"
                      className="tb-yt-ctrl-btn"
                      onClick={toggleMute}
                      aria-label={isMuted ? 'Unmute' : 'Mute'}
                    >
                      {isMuted || volume === 0 ? <VolumeX size={19} /> : <Volume2 size={19} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={isMuted ? 0 : volume}
                      onChange={(e) => handleVolumeChange(Number(e.target.value))}
                      aria-label="Volume"
                      className="tb-yt-vol-slider"
                    />
                  </div>

                  <span className="tb-yt-time">
                    {formatClock(currentTime)} / {formatClock(duration)}
                  </span>
                </div>

                <div className="tb-yt-ctrl-right">
                  <button type="button" className="tb-yt-ctrl-btn" aria-label="Settings">
                    <Settings size={18} />
                  </button>
                  <button type="button" className="tb-yt-ctrl-btn" aria-label="Theater mode">
                    <RectangleHorizontal size={19} />
                  </button>
                  <button
                    type="button"
                    className="tb-yt-ctrl-btn"
                    onClick={toggleFullscreen}
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  >
                    {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <h1 className="tb-watch-title">{video.title}</h1>

        {/* Channel + Actions bar (matches real YouTube Watch page) */}
        <div className="tb-yt-action-bar">
          <div className="tb-yt-channel-group">
            <span
              className="tb-yt-watch-avatar"
              style={{ background: channelTone(video.channel) }}
              aria-hidden="true"
            >
              {video.channel.slice(0, 1).toUpperCase()}
            </span>
            <div className="tb-channel-block">
              <span className="tb-channel-name tb-card-channel">
                <span>{video.channel}</span>
                <CheckCircle2 size={13} className="tb-verified-icon" aria-hidden="true" />
              </span>
              <span className="tb-channel-sub">148K subscribers</span>
            </div>
            <button
              type="button"
              className={`tb-sub-btn${subscribed ? ' is-subscribed' : ''}`}
              onClick={() => setSubscribed((v) => !v)}
            >
              {subscribed ? 'Subscribed' : 'Subscribe'}
            </button>
          </div>

          <div className="tb-yt-actions">
            <div className="tb-like-pill">
              <button
                type="button"
                className={`tb-like-btn${liked ? ' is-active' : ''}`}
                onClick={() => setLiked((v) => !v)}
                aria-label="Like"
              >
                <ThumbsUp size={17} strokeWidth={1.8} />
                <span>{liked ? '4.9K' : '4.8K'}</span>
              </button>
              <span className="tb-like-sep" aria-hidden="true" />
              <button type="button" className="tb-dislike-btn" aria-label="Dislike">
                <ThumbsDown size={17} strokeWidth={1.8} />
              </button>
            </div>

            <button type="button" className="tb-yt-pill-btn">
              <Share2 size={16} strokeWidth={1.8} />
              <span>Share</span>
            </button>

            <button type="button" className="tb-yt-pill-btn tb-yt-pill-hide-sm">
              <Download size={16} strokeWidth={1.8} />
              <span>Download</span>
            </button>

            <button type="button" className="tb-yt-circle-btn" aria-label="More actions">
              <MoreHorizontal size={18} strokeWidth={1.8} />
            </button>
          </div>
        </div>

        {/* Dark rounded YouTube description box */}
        <div className="tb-watch-desc">
          <div className="tb-desc-stats">
            <span>{formatViews(video.id)}</span>
            <span>·</span>
            <span>{video.languageLabel}</span>
            <span>·</span>
            <span>{formatClock(video.durationSec)}</span>
          </div>
          <p className="tb-desc-body">{video.description}</p>
          {video.sourceUrl ? (
            <p className="tb-desc-credit">
              {credit}
              {video.license ? ` · ${video.license}` : ''} ·{' '}
              <a href={video.sourceUrl} target="_blank" rel="noreferrer noopener">
                Original video <ExternalLink size={11} aria-hidden="true" />
              </a>
            </p>
          ) : null}
        </div>
      </div>

      {/* Right Up Next column */}
      <aside className="tb-related" aria-label="Up next">
        <div className="tb-rel-chips">
          {(
            [
              ['all', 'All'],
              ['channel', `From ${video.channel}`],
              ['related', 'Related'],
              ['foryou', 'For you'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`tb-chip${relFilter === id ? ' is-active' : ''}`}
              onClick={() => setRelFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="tb-related-list">
          {others.map((item) => (
            <button key={item.id} type="button" className="tb-rel" onClick={() => onWatch(item.id)}>
              <Thumb video={item} />
              <span className="tb-rel-info">
                <span className="tb-rel-name">{item.title}</span>
                <span className="tb-rel-ch tb-card-channel">
                  <span>{item.channel}</span>
                  <CheckCircle2 size={11} className="tb-verified-icon" aria-hidden="true" />
                </span>
                <span className="tb-rel-meta">
                  {formatViews(item.id)} · {item.languageLabel}
                </span>
              </span>
              <span className="tb-rel-more" aria-hidden="true">
                <MoreVertical size={15} />
              </span>
            </button>
          ))}
          {others.length === 0 ? <p className="tb-related-empty">More clips are on the way.</p> : null}
        </div>
      </aside>
    </main>
  );
}
