"""Shared decode loop (file import + recording backfill): the slice and the dates.

    cd /srv/app/face_detection && python -m unittest vms_face.tests.test_investigate_video_index -v
"""
from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path

import numpy as np

from vms_face.investigate.video_index import Cancelled, Piece, decode_piece


def make_video(path: Path, seconds: int = 4, fps: int = 10) -> None:
    import av

    with av.open(str(path), "w") as out:
        st = out.add_stream("mpeg4", rate=fps)
        st.width, st.height = 64, 48
        for i in range(seconds * fps):
            frame = av.VideoFrame.from_ndarray(np.full((48, 64, 3), i % 255, dtype=np.uint8), format="rgb24")
            for pkt in st.encode(frame):
                out.mux(pkt)
        for pkt in st.encode():
            out.mux(pkt)


class DecodePieceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        cls.path = Path(cls.dir.name, "clip.mp4")
        make_video(cls.path)

    @classmethod
    def tearDownClass(cls):
        cls.dir.cleanup()

    def decode(self, piece, fps=2.0, cancel=None):
        got = []
        opened = []
        n = decode_piece(piece, sample_fps=fps, on_frame=lambda img, ts, t: got.append((round(ts, 2), round(t, 2), img.shape)),
                         cancel=cancel or threading.Event(), on_open=lambda d, hw: opened.append((d, hw)))
        return n, got, opened

    def test_whole_file_sampled_and_dated_from_start(self):
        n, got, opened = self.decode(Piece(str(self.path), 0.0, None, 1000.0))
        self.assertEqual(n, 8)                                   # 4 s at 2 per second
        self.assertEqual([g[1] for g in got], [0.0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5])
        self.assertEqual(got[0][0], 1000.0)
        self.assertEqual(got[0][2], (48, 64, 3))
        self.assertAlmostEqual(opened[0][0], 4.0, places=1)

    def test_a_slice_is_dated_at_its_seek_point(self):
        n, got, _ = self.decode(Piece(str(self.path), 1.0, 1.0, 5000.0))
        self.assertEqual([g[1] for g in got], [1.0, 1.5, 2.0])
        self.assertEqual([g[0] for g in got], [5000.0, 5000.5, 5001.0])

    def test_cancel(self):
        stop = threading.Event()
        stop.set()
        with self.assertRaises(Cancelled):
            self.decode(Piece(str(self.path)), cancel=stop)


if __name__ == "__main__":
    unittest.main()
