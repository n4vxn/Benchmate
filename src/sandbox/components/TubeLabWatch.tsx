import { useCallback, useEffect, useRef } from 'react';
import { AudioLines, ChevronLeft, CirclePlay, ExternalLink, Play, ShieldCheck } from 'lucide-react';
import { setActiveVideo } from '../shim/capture-graph';
import { formatClock, formatViews, languageTone, type SandboxVideo } from '../videos';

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
 * Watch page. The <video> element is the single large player on the page and is
 * mounted only here — on Home there are no <video> elements at all, so the real
 * GenericObserver cleanly reports VIDEO_UNLOADED when the judge navigates back.
 */
export function TubeLabWatch({ video, videos, onWatch, onHome, onPlaybackChange }: TubeLabWatchProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Ref callback: registering the element with the sandbox capture graph also
  // lets the shim rebuild the Web Audio capture source for the new element.
  const attachVideo = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    setActiveVideo(node);
  }, []);

  // Safety net: make sure the capture graph forgets the element if this view
  // unmounts without React calling the ref with null first.
  useEffect(
    () => () => {
      if (videoRef.current) {
        setActiveVideo(null);
        videoRef.current = null;
      }
    },
    [],
  );

  const handlePlay = useCallback(() => {
    const element = videoRef.current;
    if (element) onPlaybackChange(element, true);
  }, [onPlaybackChange]);

  const handlePause = useCallback(() => {
    const element = videoRef.current;
    if (element) onPlaybackChange(element, false);
  }, [onPlaybackChange]);

  const others = videos.filter((item) => item.id !== video.id);
  const tone = languageTone(video.language);
  const credit = video.uploader ?? video.channel;

  return (
    <main className="tb-watch">
      <div className="tb-watch-main">
        <button type="button" className="tb-back-link" onClick={onHome}>
          <ChevronLeft size={15} aria-hidden="true" /> All clips
        </button>

        <div className="tb-player-card">
          <div className="tb-player-wrap">
            <video
              key={video.id}
              ref={attachVideo}
              className="tb-player"
              controls
              playsInline
              preload="metadata"
              poster={video.poster}
              src={video.file}
              onPlay={handlePlay}
              onPause={handlePause}
              onEnded={handlePause}
              data-testid="tubelab-player"
            />
          </div>
          <div className="tb-player-caption">
            <span className="tb-player-live-dot" aria-hidden="true" />
            Now playing on TubeLab — press play, then open the Ambient Notes extension in the top-right.
          </div>
        </div>

        <h1 className="tb-watch-title">{video.title}</h1>

        <div className="tb-watch-meta">
          <span className="tb-channel-avatar" aria-hidden="true">
            {video.channel.slice(0, 1).toUpperCase()}
          </span>
          <span className="tb-channel-block">
            <span className="tb-channel-name">{video.channel}</span>
            <span className="tb-channel-sub">Demo channel · {formatViews(video.id)}</span>
          </span>
          <span className={`tb-lang tb-lang-${tone}`}>{video.languageLabel}</span>
          <span className="tb-meta-dot" aria-hidden="true">
            ·
          </span>
          <span className="tb-meta-text">{formatClock(video.durationSec)} clip</span>
        </div>

        <p className="tb-watch-desc">{video.description}</p>

        <section className="tb-steps-card" aria-label="Try Ambient Notes live">
          <h2 className="tb-steps-title">
            <AudioLines size={17} aria-hidden="true" /> Try Ambient Notes on this clip — live
          </h2>
          <ol className="tb-steps-list">
            <li>
              <span className="tb-how-num">1</span>
              <span>
                <strong>Keep the clip playing.</strong> The “extension” captures this tab’s audio straight from
                this player with Web Audio + MediaRecorder. You still hear it.
              </span>
            </li>
            <li>
              <span className="tb-how-num">2</span>
              <span>
                <strong>Click the Ambient Notes button (top-right).</strong> Paste your own Sarvam API key and
                hit <em>Save &amp; Ready</em> for real transcription, notes and quizzes — or pick{' '}
                <em>Try Demo Session</em> to use the built-in mock adapters. (After Try Demo Session, the
                workspace opens; come back with “Back to TubeLab”.)
              </span>
            </li>
            <li>
              <span className="tb-how-num">3</span>
              <span>
                <strong>Press Start Listening.</strong> Audio chunks land every ~15 seconds. Hit{' '}
                <em>Generate Now</em> (or pause for 30s) to draft a note, then open <strong>Dashboard</strong>{' '}
                to read it in the real workspace.
              </span>
            </li>
          </ol>
          <p className="tb-fine">
            <ShieldCheck size={13} aria-hidden="true" /> Everything runs on this device. With no API key, the
            mock adapters handle transcription and notes. Leaving this video page flushes the current capture —
            the same thing happens on any generic site.
          </p>
        </section>

        <p className="tb-credit">
          <CirclePlay size={13} aria-hidden="true" />
          <span>
            Clip: “{video.sourceTitle ?? video.title}” by {credit}
            {video.license ? ` · ${video.license}` : ''}
            {video.sourceUrl ? (
              <>
                {' · '}
                <a href={video.sourceUrl} target="_blank" rel="noreferrer noopener">
                  original video <ExternalLink size={11} aria-hidden="true" />
                </a>
              </>
            ) : null}
          </span>
        </p>
      </div>

      <aside className="tb-related" aria-label="More short lessons">
        <h2 className="tb-related-title">Up next on TubeLab</h2>
        <div className="tb-related-list">
          {others.map((item) => (
            <button key={item.id} type="button" className="tb-rel" onClick={() => onWatch(item.id)}>
              <Thumb video={item} />
              <span className="tb-rel-info">
                <span className="tb-rel-name">{item.title}</span>
                <span className="tb-rel-ch">{item.channel}</span>
                <span className="tb-rel-meta">
                  {item.languageLabel} · {formatClock(item.durationSec)}
                </span>
              </span>
            </button>
          ))}
          {others.length === 0 ? <p className="tb-related-empty">More clips are on the way.</p> : null}
        </div>
        <div className="tb-related-tip">
          <strong>Switching videos?</strong> Navigating to another clip flushes the current capture, just like
          leaving a video on any site. Start Listening again on the new clip.
        </div>
      </aside>
    </main>
  );
}
