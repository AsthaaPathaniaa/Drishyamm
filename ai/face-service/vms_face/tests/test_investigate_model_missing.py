"""Without the SigLIP files, search answers 503 "model not installed", not 500."""
import asyncio
import unittest
from unittest import mock

from fastapi import HTTPException


class ModelMissingTest(unittest.TestCase):
    def test_missing_files_are_a_503(self):
        from vms_face.api.routes import investigate as r
        from vms_face.investigate.embedder import SiglipEmbedder

        async def go():
            with mock.patch.object(SiglipEmbedder, "shared", side_effect=FileNotFoundError("SigLIP model files missing")):
                await r._search_model(asyncio.get_running_loop())

        with self.assertRaises(HTTPException) as cm:
            asyncio.run(go())
        self.assertEqual(cm.exception.status_code, 503)
        self.assertEqual(cm.exception.detail, r.MODEL_MISSING)


if __name__ == "__main__":
    unittest.main()
