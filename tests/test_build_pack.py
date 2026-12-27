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

    def test_build_three_pack_types_full_questions_and_textbook(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tb_file = Path(tmpdir) / "ch05.json"
            tb_file.write_text(
                json.dumps(
                    {
                        "exam_id": "kh-advanced",
                        "chapter": "05",
                        "part_label": "Part 02 · 고대",
                        "units": [
                            {
                                "unit_id": "kh_ancient_ch05",
                                "exam_id": "kh-advanced",
                                "title": "05. 고대 — 백제와 신라의 발전",
                                "order": 5,
                            }
                        ],
                        "concepts": [
                            {
                                "concept_id": "KH-P02-C05-S01",
                                "exam_id": "kh-advanced",
                                "unit_id": "kh_ancient_ch05",
                                "part_label": "Part 02 · 고대",
                                "priority": "core",
                                "title": "05. 고대 — 백제와 신라의 발전",
                                "short_summary": "신라 진흥왕은 한강 유역을 차지하고 4개의 순수비와 단양 적성비를 세웠으며, 대가야를 정복하였다.",
                                "detail": "진흥왕(6세기)은 화랑도를 국가적 조직으로 개편하고 한강 전역을 장악하였다.",
                                "references": [
                                    {
                                        "org": "국사편찬위원회",
                                        "doc_title": "우리역사넷",
                                        "section_or_page": "삼국의 발전",
                                        "checked_at": "2026-12-27",
                                    }
                                ],
                                "status": "verified",
                                "human_checked": True,
                            },
                            {
                                "concept_id": "KH-P02-C05-DRAFT",
                                "exam_id": "kh-advanced",
                                "unit_id": "kh_ancient_ch05",
                                "title": "미승인 초안",
                                "short_summary": "확인 필요",
                                "status": "needs_review",
                                "human_checked": False,
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            # 1) Textbook-only pack (only verified + human_checked concept included)
            tb_zip = Path(tmpdir) / "kh_tb.studynote.zip"
            tb_sum = bp.build_pack(
                None,
                tb_zip,
                check_date=dt.date(2026, 12, 23),
                pack_type="textbook",
                textbook_inputs=[tb_file],
                pack_id_override="kh-textbook-2027",
                pack_version_override="1.0.0",
                title_override="한국사 심화 기본서 팩",
            )
            self.assertEqual(tb_sum["pack_type"], "textbook")
            self.assertEqual(tb_sum["question_count"], 0)
            self.assertEqual(tb_sum["concept_count"], 1)
            with zipfile.ZipFile(tb_zip, "r") as zf:
                mf = json.loads(zf.read("manifest.json").decode("utf-8"))
                cs = json.loads(zf.read("concepts.json").decode("utf-8"))
                self.assertEqual(mf["pack_type"], "textbook")
                self.assertEqual(len(cs), 1)
                self.assertEqual(cs[0]["concept_id"], "KH-P02-C05-S01")

            # 2) Full integrated pack (questions + verified textbook concepts)
            full_zip = Path(tmpdir) / "kh_full.studynote.zip"
            full_sum = bp.build_pack(
                ROOT / "data" / "pilot" / "kh_draft.json",
                full_zip,
                check_date=dt.date(2026, 12, 23),
                pack_type="full",
                textbook_inputs=[tb_file],
            )
            self.assertEqual(full_sum["pack_type"], "full")
            self.assertEqual(full_sum["question_count"], 10)
            self.assertEqual(full_sum["concept_count"], 1)
            with zipfile.ZipFile(full_zip, "r") as zf:
                mf = json.loads(zf.read("manifest.json").decode("utf-8"))
                self.assertEqual(mf["pack_type"], "full")
                self.assertEqual(len(json.loads(zf.read("questions.json").decode("utf-8"))), 10)
                self.assertEqual(len(json.loads(zf.read("concepts.json").decode("utf-8"))), 1)

            # 3) Step 4 regression #2: reject mismatched inputs for single-type packs
            with self.assertRaises(ValueError):
                bp.build_pack(
                    ROOT / "data" / "pilot" / "kh_draft.json",
                    Path(tmpdir) / "bad_q.studynote.zip",
                    check_date=dt.date(2026, 12, 23),
                    pack_type="questions",
                    textbook_inputs=[tb_file],
                )
            with self.assertRaises(ValueError):
                bp.build_pack(
                    ROOT / "data" / "pilot" / "kh_draft.json",
                    Path(tmpdir) / "bad_tb.studynote.zip",
                    check_date=dt.date(2026, 12, 23),
                    pack_type="textbook",
                    textbook_inputs=[tb_file],
                )

            # 4) Step 4 regression #3: guard_test_only MUST be True whenever ANY unverified item is included
            tb_guard_zip = Path(tmpdir) / "tb_guard.studynote.zip"
            tb_guard_sum = bp.build_pack(
                None,
                tb_guard_zip,
                check_date=dt.date(2026, 12, 23),
                pack_type="textbook",
                textbook_inputs=[tb_file],
                include_unverified_guard_test=True,
                pack_id_override="kh-tb-guard",
                pack_version_override="1.0.0",
            )
            self.assertEqual(tb_guard_sum["concept_count"], 2)
            self.assertTrue(tb_guard_sum["guard_test_only"])

            full_guard_zip = Path(tmpdir) / "full_guard.studynote.zip"
            full_guard_sum = bp.build_pack(
                ROOT / "data" / "pilot" / "kh_draft.json",
                full_guard_zip,
                check_date=dt.date(2026, 12, 23),
                pack_type="full",
                textbook_inputs=[tb_file],
                include_unverified_guard_test=True,
            )
            self.assertEqual(full_guard_sum["verified_count"], 10)
            self.assertEqual(full_guard_sum["concept_count"], 2)
            self.assertTrue(full_guard_sum["guard_test_only"])

            # Mixed verified + unverified questions pack with guard test flag -> guard_test_only=True
            mixed_bank = json.loads((ROOT / "samples" / "sample_bank.json").read_text(encoding="utf-8"))
            mixed_bank["questions"][0]["status"] = "needs_review"
            mixed_bank["questions"][0]["verification"]["human_checked"] = False
            mixed_bank["questions"][0]["verification"]["approved_at"] = None
            mixed_src = Path(tmpdir) / "mixed_bank.json"
            mixed_src.write_text(json.dumps(mixed_bank, ensure_ascii=False), encoding="utf-8")
            mixed_zip = Path(tmpdir) / "mixed_q.studynote.zip"
            mixed_sum = bp.build_pack(
                mixed_src,
                mixed_zip,
                check_date=dt.date(2026, 12, 23),
                pack_type="questions",
                include_unverified_guard_test=True,
            )
            self.assertEqual(mixed_sum["verified_count"], 2)
            self.assertEqual(mixed_sum["question_count"], 3)
            self.assertTrue(mixed_sum["guard_test_only"])

    def test_textbook_pack_inherits_tombstone_generation_and_bundles_svg_media(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            assets_dir = tmp / "assets"
            assets_dir.mkdir()
            (assets_dir / "plate.svg").write_text(
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40"><text x="10" y="20">OK</text></svg>',
                encoding="utf-8",
            )
            tb_file = tmp / "ch01.json"
            tb_file.write_text(
                json.dumps(
                    {
                        "exam_id": "kh-advanced",
                        "tombstone_generation": 2,
                        "concepts": [
                            {
                                "concept_id": "KH-T-MEDIA-01",
                                "exam_id": "kh-advanced",
                                "unit_id": "kh_prehistory",
                                "title": "시각 도판 테스트 개념",
                                "short_summary": "도판 포함 개념 요약",
                                "media": [
                                    {
                                        "type": "image",
                                        "path": "assets/plate.svg",
                                        "alt": "테스트 도판",
                                        "rights_status": "own_work",
                                    }
                                ],
                                "status": "verified",
                                "human_checked": True,
                            }
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            out_zip = tmp / "tb_media.studynote.zip"
            summary = bp.build_pack(
                None,
                out_zip,
                check_date=dt.date(2026, 12, 27),
                pack_type="textbook",
                textbook_inputs=[tb_file],
                pack_id_override="kh-tb-media-test",
                pack_version_override="1.0.0",
            )
            self.assertEqual(summary["tombstone_generation"], 2)
            self.assertFalse(summary["guard_test_only"])
            with zipfile.ZipFile(out_zip, "r") as zf:
                self.assertIn("assets/plate.svg", zf.namelist())
                tb_json = json.loads(zf.read("tombstones.json").decode("utf-8"))
                self.assertEqual(tb_json["tombstone_generation"], 2)
                self.assertEqual(tb_json["tombstone_generations_by_exam"]["kh-advanced"], 2)


if __name__ == "__main__":
    unittest.main()
