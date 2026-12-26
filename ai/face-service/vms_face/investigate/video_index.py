"""Decode video and hand sampled frames to the indexers.

Shared by file import (I-7: one uploaded file) and recording backfill (I-1:
the recording segments this server keeps for a camera). Both run on the
offline GPU queue in `file_import`, never next to each other.

A `Piece` is one file and the slice of it to read: from `seek_s` for `take_s`
seconds (to the end when `take_s` is None), with the wall-clock time of the
`seek_s` point so frames are dated by when they were recorded.
"""
from __future__ import annotations

import contextlib
import threading
from dataclasses import dataclass
from typing import Callable

import numpy as np


@dataclass(slots=True)
class Piece:
    path: str
    seek_s: float = 0.0
    take_s: float | None = None
    start_ts: float = 0.0          # epoch seconds at `seek_s`


class Cancelled(RuntimeError):
    pass


def decode_piece(
    piece: Piece,
    *,
    sample_fps: float,
    on_frame: Callable[[np.ndarray, float, float], None],
    cancel: threading.Event,
    on_open: Callable[[float | None, bool], None] | None = None,
) -> int:
    """Decode `piece`, calling ``on_frame(bgr, wall_ts, file_s)`` every
    1/sample_fps seconds of video. ``on_open(duration_s, hw_decode)`` runs once
    the file is open. Returns the number of frames handed over. Raises
    `Cancelled` when `cancel` is set."""
    import av

    from vms_face.config import settings
    from vms_face.infra.cuda_gate import cuda_init_gate

    hw = None
    if (settings.rtsp_hwaccel or "").strip().lower() == "cuda":
        from av.codec.hwaccel import HWAccel
        hw = HWAccel(device_type="cuda", allow_software_fallback=True)
    with (cuda_init_gate("index nvdec open") if hw is not None else contextlib.nullcontext()):
        container = av.open(piece.path, hwaccel=hw)
    frames = 0
    try:
        stream = next(s for s in container.streams if s.type == "video")
        stream.thread_type = "AUTO"
        dur = float(stream.duration * stream.time_base) if stream.duration else (
            container.duration / 1e6 if container.duration else None)
        if on_open is not None:
            on_open(dur, hw is not None)     # NVDEC requested (falls back to CPU if the codec isn't supported)
        # Recording segments can carry timestamps that don't start at 0.
        base = float(stream.start_time * stream.time_base) if stream.start_time is not None else 0.0
        step = 1.0 / max(0.5, sample_fps)
        next_t = max(0.0, piece.seek_s)
        end = piece.seek_s + piece.take_s if piece.take_s is not None else None
        for frame in container.decode(stream):
            if cancel.is_set():
                raise Cancelled("cancelled")
            if frame.pts is None:
                continue
            t = float(frame.pts * stream.time_base) - base
            if end is not None and t > end:
                break
            if t + 1e-6 < next_t:
                continue
            next_t = t + step
            on_frame(frame.to_ndarray(format="bgr24"), piece.start_ts + (t - piece.seek_s), t)
            frames += 1
    finally:
        with (cuda_init_gate("index nvdec close") if hw is not None else contextlib.nullcontext()):
            container.close()
    return frames
