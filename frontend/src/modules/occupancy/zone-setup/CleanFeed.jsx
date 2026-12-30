/**
 * What a zone surface shows for a camera: its saved picture, or live video.
 *
 * `live` is FALSE by default, and that default is the decision. A surface for
 * DRAWING -- the zone boundary, a gate line -- gets the camera's saved picture
 * and makes no stream request at all. The camera is fixed, the operator is
 * placing a shape on a scene that does not move, and live video there cost two
 * recorder sessions and a four-second wait to tell them nothing new. Only the
 * page's Live mode (DetectionOverlay), where somebody has asked to watch
 * detections against a finished zone, passes `live`.
 *
 * Zone Setup used to show the head-count detector's `/video` stream. That
 * stream only exists for cameras already counting, and arrives with the
 * detector's boxes and totals burned in -- so the page could not show a camera
 * before counting was on, and drawing a zone meant drawing over someone
 * else's annotations. The platform's HLS feed has neither problem.
 *
 * Every player control is off: this sits under a drawing surface, and a
 * zoom, a menu or an overlay of its own would fight the pointer. When live
 * does not play, the camera's dated picture stands in (see ZoneFeed), so an
 * offline camera can still have its zones drawn.
 */
import DirectStreamPlayer from '@/core/players/DirectStreamPlayer';
import ZoneFeed from './ZoneFeed';
import ZonePicture from './ZonePicture';

export default function CleanFeed({ monitorId, online, live = false }) {
  if (!live) return <ZonePicture monitorId={monitorId} online={online} />;

  return (
    <ZoneFeed
      monitorId={monitorId}
      online={online}
      renderLive={(onState) => (
        <DirectStreamPlayer
          aiOverlay={false}
          className="h-full w-full"
          controls={false}
          digitalZoom={false}
          // webrtc + high is what the AI Feed area editor has always used, and
          // both halves are load-bearing. `webrtc` takes the live relay, which
          // plays the camera's sub-stream almost at once instead of waiting for
          // two HLS playlists and a three-segment cushion. `high` is what
          // RelayPlayer reads as wantMain, so the session climbs to the full
          // main stream once main's own picture advances -- anything lower
          // would play the sub-stream and never main, and a zone would be
          // watched on a rough picture for ever.
          mode="webrtc"
          monitorId={monitorId}
          onState={onState}
          protocolBadge={false}
          quality="high"
          qualityControl={false}
        />
      )}
    />
  );
}
