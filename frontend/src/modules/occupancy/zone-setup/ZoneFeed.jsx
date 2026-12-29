/**
 * Live video for the one surface that asked for it: the Live mode, where an
 * operator watches detections against a finished zone.
 *
 * WHAT IS DIFFERENT FROM THE SHARED FEED, AND WHY IT IS A SEPARATE FILE
 *
 * `core/players/FallbackFeed` is shared with the AI Feed area editor, so it is
 * left exactly as it is. This page's Live mode needs four things that feed
 * does not do, and each of them was a fault an operator reported:
 *
 *   1. The fast protocol. FallbackFeed's callers here mounted HLSPlayer, which
 *      needs a master playlist, a variant playlist and a cushion of three
 *      segments before its first frame. This mounts DirectStreamPlayer in
 *      webrtc mode, which is what the AI Feed editor has always used: the live
 *      relay plays the camera's sub-stream almost at once and hands over to the
 *      main stream the moment main's own picture advances.
 *   2. A progress watchdog. A warm player handed back by the browser's cache
 *      can be dead and still report itself as playing; nothing noticed, so the
 *      picture was never lifted and "Retry live" never appeared.
 *   3. A stopping rule. A camera that cannot stream was retried every 30 s for
 *      ever, each attempt able to open a recorder pull.
 *   4. Words for what is happening. "Connecting…", "Live · reduced quality",
 *      "Live unavailable" -- because a session sitting on the sub-stream looks
 *      like a broken camera, and a silent failure looks like nothing at all.
 *
 * The chapter planned this as a 140-line copy of FallbackFeed. It is not a
 * copy: the picture half is ZonePicture, the same component the drawing
 * surfaces use, so there is ONE picture rule on this page -- one request, never
 * replaced, dated -- instead of two implementations drifting apart. What is
 * written here is only the live half and the decisions about it, and those
 * decisions live in zone-live.js, pure and tested.
 */
import { Fragment, useContext, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useCameras } from '@/core/hooks/useQueries';
import { MediaChrome } from '@/core/players/MediaChrome';
import { MediaAspectContext, ratioOf } from '@/core/players/media-aspect';
import { chromeHit } from '@/core/players/media-chrome';
import { evictStream } from '@/core/services/streamCache';
import {
  LIVE_RETRY_MS, LIVE_WARM_MS, isReducedQuality, liveChip, liveStatus,
} from './zone-live';
import ZoneChip from './ZoneChip';
import ZonePicture from './ZonePicture';

const chromeButton =
  'pointer-events-auto inline-flex items-center gap-1.5 rounded-md bg-black/70 px-2.5 py-1 text-small font-semibold text-white ring-1 ring-white/15 backdrop-blur-sm transition hover:bg-black/85';

// One mount per camera: switching view starts from a clean slate -- attempts,
// timers, what has been painted -- without resetting each piece by hand.
export default function ZoneFeed(props) {
  return <LiveZoneFeed key={props.monitorId} {...props} />;
}

function LiveZoneFeed({ monitorId, online, renderLive, chromeAt = 'top' }) {
  const { data: cameras } = useCameras();
  const listed = Array.isArray(cameras) ? cameras.find((c) => c.mid === monitorId) : null;
  const isOnline = online ?? (listed ? listed.status === 'online' : undefined);

  // `attempt` keys the player, so bumping it remounts and starts again.
  const [attempt, setAttempt] = useState(0);
  const [attempts, setAttempts] = useState(0);
  const [state, setState] = useState('loading');
  const [frame, setFrame] = useState(null);
  const painted = Boolean(frame);
  const startedAt = useRef(Date.now());
  // Something has to make the component look again when the warm deadline
  // passes: nothing else changes at that moment, by definition -- that is what
  // "nothing has arrived" means.
  const [, setTick] = useState(0);

  const onState = (next, _error, f) => {
    setState(next);
    if (f) setFrame(f);
  };

  const status = liveStatus({
    state, painted, sinceStart: Date.now() - startedAt.current, attempts,
  });
  const showLive = status.show === 'live';

  // A fresh start: throw away whatever the browser cached for this camera --
  // every quality, because the relay and the HLS rung key their entries
  // separately -- and mount the player again.
  const restart = (spend = true) => {
    evictStream(monitorId);
    startedAt.current = Date.now();
    setFrame(null);
    setState('loading');
    if (spend) setAttempts((n) => n + 1);
    setAttempt((n) => n + 1);
  };

  // The watchdog and the stopping rule, both from `status.action`.
  useEffect(() => {
    if (status.action === 'wait') {
      // Look again when the warm deadline passes, and only while nothing has
      // been painted: a playing stream needs no timer at all.
      if (painted || state === 'error') return undefined;
      const left = Math.max(50, LIVE_WARM_MS - (Date.now() - startedAt.current));
      const timer = setTimeout(() => setTick((n) => n + 1), left);
      return () => clearTimeout(timer);
    }
    if (status.action === 'restart') {
      restart();
      return undefined;
    }
    if (status.action === 'retry') {
      const timer = setTimeout(() => restart(), LIVE_RETRY_MS);
      return () => clearTimeout(timer);
    }
    return undefined;   // 'stop': say so, ask for nothing more
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.action, painted, state, attempt]);

  // Re-arm when the camera comes back. A spent counter is about THIS camera's
  // last few minutes, not a verdict on it: an operator who sees it come online
  // should not have to press anything.
  const wasOnline = useRef(isOnline);
  useEffect(() => {
    if (isOnline === true && wasOnline.current === false) {
      setAttempts(0);
      restart(false);
    }
    wasOnline.current = isOnline;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline]);

  // The shape of what is on screen, for the canvas's drawing box. The picture
  // reports its own through the same context when live is not playing.
  const reportAspect = useContext(MediaAspectContext);
  const videoAspect = showLive ? ratioOf(frame?.width, frame?.height) : null;
  useEffect(() => { if (videoAspect) reportAspect?.(videoAspect); }, [videoAspect, reportAspect]);

  const chip = liveChip({
    chip: status.chip,
    reduced: isReducedQuality({ frame, width: listed?.width }),
  });
  const edge = chromeAt === 'bottom' ? 'bottom-2' : 'top-2';
  // Offered once the page has stopped trying, and while it is waiting out the
  // 30 s between tries -- the operator should never have to wait for a clock
  // they cannot see. It always evicts first: the old Retry handed the same dead
  // instance straight back, which is why it looked like it did nothing.
  const canRetry = status.action === 'stop' || status.action === 'retry';

  const retryLive = (e) => {
    e.stopPropagation();
    setAttempts(0);
    restart(false);
  };

  return (
    <div className="relative h-full w-full">
      <Fragment key={`${monitorId}:${attempt}`}>{renderLive(onState)}</Fragment>

      {/* The same picture the drawing surfaces show, on top until live paints a
          frame under it, then faded out and silent. */}
      <ZonePicture chromeAt={chromeAt} faded={showLive} monitorId={monitorId} online={online} />

      <MediaChrome>
        {chip ? (
          <div className={`absolute right-2 ${edge} flex items-center gap-2`}>
            <ZoneChip label={chip.label} title={chip.title} tone={chip.tone} />
            {canRetry ? (
              <button className={chromeButton} onClick={retryLive} type="button" {...chromeHit}>
                <RefreshCw className="h-3.5 w-3.5" /> Retry live
              </button>
            ) : null}
          </div>
        ) : null}
      </MediaChrome>
    </div>
  );
}
