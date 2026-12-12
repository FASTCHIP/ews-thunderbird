"""Release baseline gates: file presence, hash, archive manifest, add-on id and version."""
import hashlib
import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path
from unittest import TestCase

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from release_registry import BaselineError, sha256_file, verify  # noqa: E402

DIST = ROOT / "dist"
TAG = "0.6.7"
SHA = "65f1df7031e4399d88d179f1eaf8b6f0751c093e9acdc60465abb8b88f3d1236"
AID = "ews-calendar@client.local"
VER = "0.6.7"


def _bl(tag=TAG, file="dist/ews-calendar-0.6.7.xpi", sha=SHA, ver=VER):
    return {"schema": 1, "addonId": AID, "releases": {tag: {
        "file": file, "version": ver, "sha256": sha,
        "capabilities": [], "successors": []}}}


def _mkzip(tmp, aid=AID, ver=VER):
    p = Path(tmp) / "t.xpi"
    manifest = {"manifest_version": 2, "name": "x", "version": ver,
                "applications": {"gecko": {"id": aid,
                    "strict_min_version": "140.15.0", "strict_max_version": "163.*"}}}
    with zipfile.ZipFile(str(p), "w") as archive:
        archive.writestr("manifest.json", json.dumps(manifest))
        archive.writestr("blob", os.urandom(1500))
    return str(p), hashlib.sha256(p.read_bytes()).hexdigest()


class TestReleaseGates(TestCase):
    def test_real_067_passes(self):
        result = verify(TAG, baselines=_bl(), check_hash=True)
        self.assertEqual(result["sha256"], SHA)
        self.assertEqual(result["id"], AID)
        self.assertEqual(result["version"], VER)
        self.assertEqual(result["min"], "140.15.0")
        self.assertEqual(result["max"], "163.*")

    def test_sha256_matches_measurement(self):
        self.assertEqual(sha256_file(DIST / "ews-calendar-0.6.7.xpi"), SHA)

    def test_file_missing(self):
        with self.assertRaises(BaselineError) as ctx:
            verify("9.9.9", baselines=_bl(tag="9.9.9", file="dist/nope.xpi"), check_hash=False)
        self.assertTrue(str(ctx.exception).startswith("baseline file missing: "))

    def test_too_small(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR") or os.environ.get("TEMP")) as tmp:
            p = Path(tmp) / "s.xpi"
            p.write_bytes(b"\x00" * 12)
            with self.assertRaises(BaselineError) as ctx:
                verify(TAG, baselines=_bl(file=str(p)), check_hash=False)
            self.assertTrue(str(ctx.exception).startswith("baseline archive too small: "))

    def test_hash_mismatch_and_skip(self):
        bl = _bl(file="dist/ews-calendar-0.6.6.xpi", ver="0.6.6", sha="0" * 64)
        with self.assertRaises(BaselineError) as ctx:
            verify(TAG, baselines=bl, check_hash=True)
        self.assertTrue(str(ctx.exception).startswith("baseline hash mismatch: "))
        result = verify(TAG, baselines=bl, check_hash=False)
        self.assertEqual(result["version"], "0.6.6")

    def test_manifest_invalid(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR") or os.environ.get("TEMP")) as tmp:
            p = Path(tmp) / "r.xpi"
            p.write_bytes(os.urandom(1500))
            with self.assertRaises(BaselineError) as ctx:
                verify(TAG, baselines=_bl(file=str(p)), check_hash=False)
            self.assertTrue(str(ctx.exception).startswith("baseline manifest invalid: "))

    def test_addon_id_mismatch(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR") or os.environ.get("TEMP")) as tmp:
            path, sha = _mkzip(tmp, aid="other@x.io")
            with self.assertRaises(BaselineError) as ctx:
                verify(TAG, baselines=_bl(file=path, sha=sha), check_hash=True)
            self.assertTrue(str(ctx.exception).startswith("baseline addon id mismatch: "))

    def test_version_mismatch(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("TMPDIR") or os.environ.get("TEMP")) as tmp:
            path, sha = _mkzip(tmp, ver="0.6.6")
            with self.assertRaises(BaselineError) as ctx:
                verify(TAG, baselines=_bl(file=path, sha=sha), check_hash=True)
            message = str(ctx.exception)
            self.assertTrue(message.startswith("baseline version mismatch: "))
            self.assertIn("0.6.6", message)

    def test_expect_tb(self):
        verify(TAG, baselines=_bl(), expect_tb="140.15.0")
        for tb in ("139.0.0", "164.0.0"):
            with self.assertRaises(BaselineError) as ctx:
                verify(TAG, baselines=_bl(), expect_tb=tb)
            self.assertTrue(str(ctx.exception).startswith("baseline incompatible with Thunderbird " + tb + ": "))
        verify(TAG, baselines=_bl(), expect_tb=None)

    def test_unknown_tag(self):
        with self.assertRaises(BaselineError) as ctx:
            verify("9.9.9", baselines=_bl())
        self.assertTrue(str(ctx.exception).startswith("unknown baseline: "))

    def test_no_disk_write(self):
        before = {f.name: f.stat().st_mtime for f in DIST.iterdir()}
        verify(TAG, baselines=_bl(), check_hash=False)
        after = {f.name: f.stat().st_mtime for f in DIST.iterdir()}
        self.assertEqual(set(before), set(after))
        self.assertEqual(before, after)


if __name__ == "__main__":
    import unittest
    unittest.main()