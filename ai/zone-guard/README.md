# zone-guard — restricted-zone person detection

`zone_sim.py` runs YOLOv8 person detection on the cameras **the product
selects** (see below) and posts **body** boxes to the backend's live overlay
channel (`POST /api/internal/ai/overlay`). The backend's zone engine
(`backend/src/services/zoneIntrusion.service.js`) listens on that channel and
fires the alert, so a zone triggers on anyone — whether or not a face is
visible.

There is no separate image: compose runs this script inside the head-count
image, which already has Ultralytics + OpenCV.

| Setting (root `.env`) | Default | Meaning |
|---|---|---|
| `ZONE_GUARD_MONITORS` | `none` | Development **narrowing** filter over the product's list: `all`/empty for the whole list, or a comma list of monitorIds to take a subset of it. It can never add a camera the product did not list. |
| `ZONE_GUARD_SOURCES` | empty | `monitorId=rtsp://…` overrides, e.g. to read the demo publisher: `<id>=rtsp://stream-service:8554/demo_src` |

Fixed in `docker-compose.yml`: model `models/person/yolov8n.pt`, 4 fps,
confidence 0.35.

## Which cameras it watches

The **product** decides, not this service and not the environment. Cameras come
from `GET /api/internal/zone-guard/cameras`, which lists a camera only when all
four of these hold:

1. the camera's own AI switch is on (`settings.ai.enabled`, mode not `off`) —
   the switch the operator is actually shown;
2. it carries at least one restricted zone that is **armed right now** —
   enabled, and inside its own arm window;
3. the owner's plan includes AI;
4. `settings.ai.zoneBodyDetection` is on for that camera — the per-camera
   opt-in for this detector, **off by default**.

The rule lives in `backend/src/services/aiFeatureCameras.service.js`, one place
for zone-guard, head count and activity alike. The list is re-read every
`ZONE_SIM_REGISTRY_REFRESH` seconds (60) and workers are started **and
stopped** to match, so drawing a zone starts coverage and deleting it — or
switching that camera's AI off, or 17:00 arriving on a 09:00–17:00 window —
releases the stream, with no restart either way.

Before this, selection was `ZONE_GUARD_MONITORS` alone, read once at import and
checked against nothing: set to `all` it opened every camera in the deployment
on the main stream and held each session permanently, including cameras with no
zone and cameras whose AI an operator had deliberately switched off.

Zone logic (in the backend, per zone): foot-point inside the polygon → dwell
5 s (min 0.8 s) before firing → re-alert after 5 min → clear after 8 s empty.
Design and test results: [MODEL.md](MODEL.md),
[../../docs/RESTRICTED_ZONE_DETECTION.md](../../docs/RESTRICTED_ZONE_DETECTION.md).

Known limits: recall drops sharply for overlapping people (21 % in the test
harness vs 90 % isolated), and when the scene is empty the script posts
nothing, so the zone clears on the backend's timeout rather than on an
explicit "empty" frame.
