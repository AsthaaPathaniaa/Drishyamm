"""Dynamic camera source — headcount is user-controlled per camera.

Polls ``/api/internal/headcount/cameras`` and keeps the running stream workers
matched to what it returns. That endpoint lists a camera only when ALL THREE
hold: ``settings.headcount.enabled`` is set, the camera's OWN AI switch is on,
and the owner's plan includes AI. Users toggle the feature per camera in the VMS
UI; this loop picks the change up on the next poll and adds/removes workers via
``manager.reconcile``. Stdlib-only (urllib); best-effort — a failed poll is logged
and the current worker set is left untouched.

It used to poll the whole camera registry (``/api/internal/cameras``) and filter
on ``settings.headcount.enabled`` alone, which meant a camera whose AI an
operator had switched off carried on counting, and a lapsed plan carried on
counting indefinitely — the licence is only checked at the moment the feature is
switched on. Eligibility belongs to the product; what remains this service's own
decision is whether a camera can be DIALLED (the offline check) and how many
fit (the stream caps).
"""
from __future__ import annotations

import json
import logging
import os
import threading
import urllib.error
import urllib.request

from .config import StreamConfig

log = logging.getLogger("headcount.source")


# The ONE place this path is written. It used to be spelled out in the poll
# loop and spelled out again in the startup log, and when the service moved
# off the whole camera registry only the first was updated -- so for weeks the
# log greeted every operator with the endpoint it had stopped calling. A
# service that misreports which URL it polls costs an afternoon to anyone
# debugging why a camera is missing.
CAMERAS_PATH = "/api/internal/headcount/cameras"

# The detail levels a camera may be set to — the model input size, which is
# what decides how far the camera can count (640 reaches ~9 m on a standard
# lens, 1280 ~18 m). THE SAME LIST THE BACKEND VALIDATES AGAINST
# (ai.controller.js ALLOWED_DETAIL). Restated here rather than trusted,
# because this service is fed by an HTTP endpoint: a value that never passed
# the backend's check -- an older row, a hand-edited setting, a future level
# this build does not know -- must not reach the model, which raises on an
# input size it cannot accept and would take the camera out of service
# entirely. An unusable value is dropped to the service default instead: a
# camera counting at the wrong range is a bad number, a camera that will not
# start is no number at all.
ALLOWED_IMGSZ = frozenset({416, 512, 640, 800, 960, 1280})


def _detail_level(hc: dict) -> int | None:
    """The camera's detail level, or None to use the service default.

    None is not a failure: it is what a camera that has never been given a
    level should get, and what an unusable one falls back to.
    """
    raw = hc.get("imgsz")
    if raw is None:
        return None
    try:
        # `int(raw)` and not `raw in ALLOWED_IMGSZ` directly: JSON numbers
        # arrive as int, but a value stored as a string ("1280") is still the
        # operator's choice and should be honoured. A bool is not -- in Python
        # True == 1 and would pass an int() check silently.
        if isinstance(raw, bool):
            return None
        size = int(raw)
    except (TypeError, ValueError):
        return None
    return size if size in ALLOWED_IMGSZ else None


def _resolve(cfg) -> tuple[str, str]: 
    backend = (getattr(cfg, "backend_url", "") or os.environ.get("BACKEND_URL", "")).rstrip("/")
    token = getattr(cfg, "service_token", "") or os.environ.get("SERVICE_TOKEN", "")
    return backend, token


def _fetch_cameras(url: str, token: str) -> list[dict]:
    req = urllib.request.Request(url, method="GET")
    req.add_header("X-Service-Token", token)
    with urllib.request.urlopen(req, timeout=8.0) as resp:  # noqa: S310 (trusted internal URL)
        data = json.loads(resp.read().decode("utf-8"))
    return data.get("cameras", []) or []


# Hostnames that are OUR OWN relay, not a camera/NVR. Reading one of these
# costs the recorder nothing: the stream service holds a single upstream pull
# and fans it out to readers, so N head-count workers on a relay path are still
# ONE session at the NVR.
RELAY_HOSTS = {
    h.strip().lower()
    for h in os.environ.get(
        "HEADCOUNT_RELAY_HOSTS",
        "stream-service,drishyam-stream-service,mediamtx,localhost,127.0.0.1",
    ).split(",")
    if h.strip()
}


def _rtsp_host(rtsp: str) -> str:
    try:
        return rtsp.split("://", 1)[1].split("/", 1)[0].split("@")[-1].split(":")[0].lower()
    except Exception:  # noqa: BLE001
        return "unknown"


def _host_of(cam: dict, rtsp: str) -> tuple[str, bool]:
    """Return (host, is_relay) for per-recorder concurrency capping.

    The cap exists to protect a RECORDER from concurrent RTSP sessions, so it
    must key on the device we actually dial. When the backend hands us a relay
    URL — the normal pull deployment — every camera shares one authority, and
    capping on it throttles the whole service while protecting nothing.
    """
    h = cam.get("host") or cam.get("ip")
    if h:
        return str(h).lower(), False
    host = _rtsp_host(rtsp)
    return host, host in RELAY_HOSTS


# A camera the VMS reports as offline is not worth dialling. Beyond the wasted
# work, OpenCV's FFmpeg backend serialises avformat_open_input behind a global
# mutex, so each dead camera burning a 30s open timeout BLOCKS every healthy
# camera's (re)connect — one unreachable NVR could stall the whole service.
SKIP_OFFLINE = os.environ.get("HEADCOUNT_SKIP_OFFLINE", "true").lower() != "false"
_OFFLINE = {"offline", "unreachable", "error", "disabled"}


def _is_offline(cam: dict) -> bool:
    """Only an EXPLICIT offline verdict skips a camera; unknown means try."""
    return SKIP_OFFLINE and str(cam.get("status") or "").lower() in _OFFLINE


# Why a camera the operator asked for is not being counted. These two strings
# are a CONTRACT with the VMS page, which turns each into a sentence an
# operator can act on (frontend counting-status.js). They are reported rather
# than inferred because only one of them is inferable from outside: the page
# can see that `streams_online == max_streams` and guess the service cap, but
# a camera held back by its RECORDER's limit while the service still has room
# is invisible from there -- it looks exactly like a camera that started a
# moment ago, and the page said "the detector has not started it yet" about it
# for ever.
SERVICE_CAP = "service-cap"      # max_streams — our own GPU/CPU budget
RECORDER_CAP = "recorder-cap"    # max_streams_per_host — that NVR's budget


def select_streams(cams: list[dict], prefer_sub: bool,
                   max_streams: int = 8,
                   max_per_host: int = 4) -> tuple[list[StreamConfig], list[dict]]:
    """Enabled cameras → (stream configs, the ones a cap held back).

    The second half of the return is the whole point of this function being
    split out of `_to_streams`. A deferred camera used to exist only inside a
    `log.warning` here: the operator had ticked it, the VMS showed it ticked,
    and the service had quietly decided not to open it. Nothing the operator
    could reach said so, and the page's best guess was "not started yet".

    Each deferred entry is `{monitorId, name, reason, cap, capValue, host}`:
    the camera, which limit stopped it, what that limit is set to, and -- for
    the per-recorder cap -- which recorder is full. Enough for the page to
    name the real limit instead of describing the symptom.

    Two independent caps, because they defend different things:
      • per-host — protects the RECORDER. Skipped for relay sources, which add
        no upstream session (see RELAY_HOSTS).
      • max_streams — protects OUR OWN GPU/CPU. Always applies.

    Cameras the VMS already knows are offline are dropped first — the VMS is the
    authority on liveness, and dialling them starves the live ones (see
    SKIP_OFFLINE).
    """
    out: list[StreamConfig] = []
    per_host: dict[str, int] = {}
    deferred: list[dict] = []
    offline = 0
    for c in cams:
        settings = c.get("settings") or {}
        hc = settings.get("headcount") or {}
        # No `hc["enabled"]` test here any more: the backend endpoint we poll
        # owns eligibility now and returns only cameras that qualify. It checks
        # three things this service cannot see -- the feature flag, the camera's
        # OWN AI switch, and whether the owner's plan includes AI. Filtering on
        # the flag alone, as this loop used to, meant a camera whose AI an
        # operator had deliberately switched off carried on counting.
        #
        # The `hc` block is still read below for the counting zones.
        rtsp = (c.get("rtspSub") if prefer_sub else None) or c.get("rtsp")
        monitor = c.get("monitorId")
        if not rtsp or not monitor:
            continue
        name = c.get("name") or str(monitor)
        if _is_offline(c):
            offline += 1
            continue
        host, is_relay = _host_of(c, rtsp)
        if len(out) >= max_streams:
            deferred.append({
                "monitorId": str(monitor), "name": name,
                "reason": SERVICE_CAP, "cap": "max_streams",
                "capValue": int(max_streams), "host": None,
            })
            continue
        if not is_relay:
            if per_host.get(host, 0) >= max_per_host:
                deferred.append({
                    "monitorId": str(monitor), "name": name,
                    "reason": RECORDER_CAP, "cap": "max_streams_per_host",
                    "capValue": int(max_per_host), "host": host,
                })
                continue
            per_host[host] = per_host.get(host, 0) + 1
        # Counting zones the operator drew in the VMS. Normalised polygons, so
        # they survive any resolution change. Absent/empty = count everyone.
        zones = hc.get("zones") or []
        # The detail level the operator chose for THIS camera. It was read
        # from the registry, saved, and shown on the page as "long range" --
        # and then never put on the stream config, so every camera ran at the
        # detector's global default however deep the room was. The one control
        # offered for "people at the back are being missed" changed nothing.
        out.append(StreamConfig(id=str(monitor), name=name, source=rtsp,
                                zones=zones if isinstance(zones, list) else [],
                                imgsz=_detail_level(hc)))
    if deferred:
        log.warning("head-count: %d camera(s) enabled but NOT started: %s",
                    len(deferred),
                    "; ".join(_describe(d) for d in deferred[:6]))
    if offline:
        log.info("head-count: %d enabled camera(s) skipped — VMS reports them offline",
                 offline)
    return out, deferred


def _describe(d: dict) -> str:
    """One deferred camera, for the log line. The log is no longer the only
    place this fact exists, but it stays readable for whoever is on the box."""
    if d.get("reason") == RECORDER_CAP:
        return f"{d['name']} (recorder {d.get('host')} cap {d['capValue']})"
    return f"{d['name']} (service cap {d['capValue']})"


def _to_streams(cams: list[dict], prefer_sub: bool,
                max_streams: int = 8, max_per_host: int = 4) -> list[StreamConfig]:
    """The streams alone — `select_streams` without the deferred half.

    Kept because the selection rules (the caps, the relay exemption, the
    offline skip) are pinned by tests that care about WHICH cameras start and
    not about the reporting added around them.
    """
    return select_streams(cams, prefer_sub, max_streams, max_per_host)[0]


def _loop(manager, cfg, backend: str, token: str, stop_event: threading.Event) -> None:
    # The cameras the PRODUCT says should be counting, not the whole registry
    # filtered here. See _to_streams for what that endpoint guarantees.
    url = f"{backend}{CAMERAS_PATH}"
    prefer_sub = bool(getattr(cfg, "prefer_sub", True))
    interval = float(cfg.poll_interval_sec)
    last_ids: set[str] = set()
    while not stop_event.is_set():
        try:
            streams, deferred = select_streams(
                _fetch_cameras(url, token), prefer_sub,
                max_streams=int(getattr(cfg, 'max_streams', 8)),
                max_per_host=int(getattr(cfg, 'max_streams_per_host', 4)))
            ids = {s.id for s in streams}
            if ids != last_ids:
                log.info("head-count cameras changed: %s", sorted(ids) or "(none)")
                last_ids = ids
            manager.reconcile(streams)
            # Published AFTER reconcile, so /health can never show a camera as
            # deferred in the same breath as a worker that is already running
            # for it. Only a SUCCESSFUL poll writes this: a failed poll leaves
            # the workers untouched, so it must leave the explanation for them
            # untouched too.
            manager.set_deferred(deferred)
        except urllib.error.HTTPError as e:
            log.warning("camera poll rejected: %s %s", e.code, e.reason)
        except Exception as e:  # noqa: BLE001 — never let the poller die
            log.warning("camera poll failed: %s", e)
        stop_event.wait(interval)


def start_source(manager, cfg, stop_event: threading.Event):
    """Start the dynamic camera poller. Returns the thread, or None if disabled /
    unconfigured (static config.streams is then used as-is)."""
    if not getattr(cfg, "enabled", False):
        log.info("dynamic camera source disabled (source.enabled=false)")
        return None
    backend, token = _resolve(cfg)
    if not backend or not token:
        log.warning("dynamic camera source OFF: BACKEND_URL / SERVICE_TOKEN not set")
        return None
    t = threading.Thread(
        target=_loop, args=(manager, cfg, backend, token, stop_event),
        name="headcount-source", daemon=True,
    )
    t.start()
    log.info("dynamic camera source started → %s%s every %.0fs",
             backend, CAMERAS_PATH, float(cfg.poll_interval_sec))
    return t
