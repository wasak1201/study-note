"""Unit tests for tools/build_pack.py."""

from __future__ import annotations

import copy
import datetime as dt
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_pack as bp  # noqa: E402


class BuildPackTests(unittest.TestCase):
    def test_build_verified_sample_pack_and_tombstones_out(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_zip = Path(tmpdir) / "sample.studynote.zip"
            tomb_out = Path(tmpdir) / "tombstones.json"
            summary = bp.build_pack(
                ROOT / "samples" / "sample_bank.json",
                out_zip,
                check_date=dt.date(2026, 12, 23),
                tombstones_out=tomb_out,
            )
            self.assertEqual(summary["verified_count"], 3)
            self.assertFalse(summary["guard_test_only"])
            self.assertTrue(tomb_out.is_file())
            tomb_data = json.loads(tomb_out.read_text(encoding="utf-8"))
            self.assertEqual(tomb_data["tombstone_generation"], 1)
            with zipfile.ZipFile(out_zip, "r") as zf:
                names = set(zf.namelist())
                self.assertTrue(
                    {"manifest.json", "units.json", "passages.json", "questions.json", "tombstones.json"}.issubset(names)
                )
                qs = json.loads(zf.read("questions.json").decode("utf-8"))
                self.assertEqual(len(qs), 3)

    def test_build_verified_kh_pilot_pack(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            out_zip = Path(tmpdir) / "kh_pilot.studynote.zip"
            summary = bp.build_pack(
                ROOT / "data" / "pilot" / "kh_draft.json",
                out_zip,
                check_date=dt.date(2026, 12, 23),
            )
            self.assertEqual(summary["verified_count"], 10)
            self.assertFalse(summary["guard_test_only"])

    def test_strict_build_rejects_unverified_and_guard_test_flag_preserves_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            base = json.loads((ROOT / "samples" / "sample_bank.json").read_text(encoding="utf-8"))
            unverified = copy.deepcopy(base)
            for q in unverified["questions"]:
                q["status"] = "needs_review"
                q["verification"]["human_checked"] = False
                q["verification"]["approved_at"] = None
            src = Path(tmpdir) / "unverified.json"
            src.write_text(json.dumps(unverified, ensure_ascii=False), encoding="utf-8")

            out_strict = Path(tmpdir) / "strict.studynote.zip"
            with self.assertRaises(ValueError):
                bp.build_pack(src, out_strict, check_date=dt.date(2026, 12, 23))

            out_guard = Path(tmpdir) / "guard.studynote.zip"
            summary = bp.build_pack(
                src,
                out_guard,
                check_date=dt.date(2026, 12, 23),
                include_unverified_guard_test=True,
            )
            self.assertEqual(summary["question_count"], 3)
            self.assertEqual(summary["verified_count"], 0)
            self.assertTrue(summary["guard_test_only"])
            with zipfile.ZipFile(out_guard, "r") as zf:
                qs = json.loads(zf.read("questions.json").decode("utf-8"))
                self.assertTrue(all(q["status"] == "needs_review" for q in qs))


if __name__ == "__main__":
    unittest.main()
