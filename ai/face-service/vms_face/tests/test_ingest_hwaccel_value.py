"""RTSP_HWACCEL values that mean "no GPU" must decode in software, not be
handed to FFmpeg as a device name ("Unknown hardware device type: none")."""
import unittest

from vms_face.pipeline.ingest import hwaccel_device


class HwaccelValueTest(unittest.TestCase):
    def test_software_spellings(self):
        for v in (None, "", " ", "none", "NONE", "off", "cpu", "false", "0", "software"):
            self.assertEqual(hwaccel_device(v), "", v)

    def test_device_names_pass_through(self):
        self.assertEqual(hwaccel_device("cuda"), "cuda")
        self.assertEqual(hwaccel_device(" CUDA "), "cuda")


if __name__ == "__main__":
    unittest.main()
