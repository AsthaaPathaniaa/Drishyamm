/**
 * The camera's saved picture, with nothing else: no player, no stream, no
 * timers.
 *
 * WHY A DRAWING SURFACE SHOWS A PICTURE AND NOT LIVE VIDEO
 *
 * Placing a boundary or an entry line is work on a FIXED scene. The camera
 * does not move, the operator is putting a shape on the view, and the saved
 * main-stream picture is the right thing to put it on. Live video adds nothing
 * to that -- and it is the only thing on the page that costs a recorder
 * session, two of them in fact, because `quality="auto"` starts the main and
 * sub paths so the HLS master playlist has both variants to offer.
 *
 * So a drawing surface now opens with ZERO stream requests where it used to
 * make two, and with one snapshot request instead of two. What the operator
 * sees is one picture, dated, in one round trip -- instead of a four-second
 * spinner, a picture, and then a blurrier picture replacing it.
 *
 * Live is not gone: it lives in the page's Live mode (DetectionOverlay), where
 * somebody has asked to watch detections against a finished zone. That is the
 * one surface that passes `live` to CleanFeed.
 *
 * WHAT THIS COMPONENT DELIBERATELY DOES NOT DO
 *
 * `faded` is for the Live mode (ZoneFeed), which mounts this UNDER its
 * player: the picture stands in until live paints a frame, then fades out
 * over it and stops saying anything, so live's own chip is the only one on
 * screen. Everything else about the picture -- one request, never replaced,
 * dated -- is identical on both surfaces, which is the point of sharing it.
 *
 * It never replaces the picture on screen. The decision -- what to ask for
 * next -- is in zone-picture.js, pure and tested; everything here is rendering.
 * It also asks the server to freshen the saved picture once, AFTER the picture
 * is on screen, for the NEXT opening: that call is `liveOnly` on the server, so
 * it can never touch the recorder, and its result is never swapped in.
 */
import { useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CameraOff } from 'lucide-react';
import { useCameras } from '@/core/hooks/useQueries';
import { freshenSavedPicture, useSnapshot } from '@/core/hooks/useSnapshot';
import { fmtPictureTime } from '@/core/hooks/useUpdateSavedPicture';
import { makeEntitlement } from '@/core/nav/entitlements';
import { useAuthStore } from '@/core/store/authStore';
import { MediaChrome } from '@/core/players/MediaChrome';
import { MediaAspectContext, ratioOf } from '@/core/players/media-aspect';
import { chromeHit } from '@/core/players/media-chrome';
import ZoneChip from './ZoneChip';
import { nextAsk, noPicture, pictureChip } from './zone-picture';

const chromeButton =
  'pointer-events-auto inline-flex items-center gap-1.5 rounded-md bg-black/70 px-2.5 py-1 text-small font-semibold text-white ring-1 ring-white/15 backdrop-blur-sm transition hover:bg-black/85';

// One mount per camera, as the feed it replaces did: switching view starts from
// a clean slate rather than resetting each piece by hand.
export default function ZonePicture(props) {
  return <CameraPicture key={props.monitorId} {...props} />;
}

function CameraPicture({ monitorId, online, chromeAt = 'top', faded = false }) {
  // The shared camera list: the status when the caller has none, and the
  // registered width/height that shape the drawing box before any picture
  // arrives, so the canvas does not jump when one does.
  const { data: cameras } = useCameras();
  const listed = Array.isArray(cameras) ? cameras.find((c) => c.mid === monitorId) : null;
  const isOnline = online ?? (listed ? listed.status === 'online' : undefined);
  const offline = isOnline === false;

  const user = useAuthStore((s) => s.user);
  const canSeeHealth = makeEntitlement(user).has('camera_health');

  // `cached` first; `grab` only when the server turns out to hold nothing, and
  // then at once -- there is no four-second wait any more, because waiting
  // only delays the one picture this surface has to show.
  const [snap, setSnap] = useState(null);
  const ask = nextAsk(snap);
  const answer = useSnapshot(ask ? monitorId : null, Boolean(ask), { cachedOnly: ask === 'cached' });
  if (answer && answer !== snap) setSnap(answer);

  // The picture is on screen: let the server re-save it from the live stream if
  // the saved one is hours old, so the NEXT opening shows today's scene. Never
  // swapped in here -- that would be the second picture all over again.
  const shown = snap?.url ? snap : null;
  useEffect(() => { if (shown) freshenSavedPicture(monitorId); }, [shown, monitorId]);

  // The shape of what is on screen: the picture, else what the camera was
  // registered with. The canvas sizes its box from this.
  const [stillAspect, setStillAspect] = useState(null);
  const reportAspect = useContext(MediaAspectContext);
  // What the camera was registered with is the surface's shape before a picture
  // arrives -- and the only shape there is when none ever arrives.
  const registered = ratioOf(listed?.width, listed?.height);
  const aspect = stillAspect || registered;
  useEffect(() => { if (aspect) reportAspect?.(aspect); }, [aspect, reportAspect]);

  const chip = faded ? null : pictureChip({ snap: shown, offline });
  const none = faded ? null : noPicture(snap);
  // No picture AND no registered size: ZoneCanvas falls back to its 16:9
  // default, so the surface's shape is a GUESS. A boundary is stored as
  // fractions of the surface, so drawing on the wrong shape saves a zone that
  // covers the wrong part of the real view -- and nothing about it looks wrong
  // afterwards. The only honest thing is to say so while the shape is assumed.
  const assumedShape = Boolean(none) && !aspect;
  const edge = chromeAt === 'bottom' ? 'bottom-2' : 'top-2';

  return (
    <div className="relative h-full w-full">
      {shown ? (
        <img
          alt=""
          className={`pointer-events-none absolute inset-0 h-full w-full select-none bg-neutral-950 object-contain transition-opacity duration-500 ease-out ${faded ? 'opacity-0' : 'opacity-100'}`}
          draggable={false}
          onLoad={(e) => setStillAspect(ratioOf(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))}
          src={shown.url}
        />
      ) : null}

      {none ? (
        <div className="absolute inset-0 bg-neutral-950">
          {/* A faint grid, so an empty surface reads as something that can be
              drawn on and gives the eye a reference while a shape is placed.
              Decorative only -- the drawing layer is above this and owns the
              pointer (ZoneCanvas renders all media `pointer-events-none`). */}
          <div
            aria-hidden
            className="absolute inset-0 opacity-[0.07]"
            style={{
              backgroundImage:
                'linear-gradient(to right, white 1px, transparent 1px), linear-gradient(to bottom, white 1px, transparent 1px)',
              backgroundSize: '10% 10%',
            }}
          />
          {/* The message sits at the TOP, not across the middle. The middle is
              where the zone is drawn, and a notice over it reads as a blocked
              page rather than as an empty surface that still works. */}
          <div className="absolute inset-x-0 top-0 flex flex-col items-center gap-1 p-4 text-center">
            <div className="flex items-center gap-2">
              <CameraOff className="h-4 w-4 shrink-0 text-white/40" />
              <p className="text-body font-semibold text-white">{none.title}</p>
            </div>
            <p className="max-w-prose text-small text-white/60">{none.detail}</p>
            {assumedShape ? (
              <p className="max-w-prose text-small text-amber-300/90">
                Its picture size is not known either, so this surface is shown as 16:9. If the camera is
                not 16:9, a zone drawn now will not line up with the real view.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <MediaChrome>
        {chip ? (
          <div className={`absolute left-2 ${edge}`}>
            <ZoneChip
              label={`${chip.label} · ${fmtPictureTime(chip.at)}`}
              title={chip.title}
              tone={chip.stale ? 'wait' : 'ok'}
            />
          </div>
        ) : null}

        {none?.health ? (
          <div className={`absolute inset-x-0 ${chromeAt === 'bottom' ? 'bottom-14' : 'bottom-4'} flex justify-center`}>
            {canSeeHealth ? (
              <Link
                className={chromeButton}
                onClick={(e) => e.stopPropagation()}
                to={`/health?q=${encodeURIComponent(monitorId)}`}
                {...chromeHit}
              >
                Check in Camera health
              </Link>
            ) : (
              <span className="rounded-md bg-black/70 px-2.5 py-1 text-small text-white/70 ring-1 ring-white/15">
                Ask an admin to check this camera
              </span>
            )}
          </div>
        ) : null}
      </MediaChrome>
    </div>
  );
}
