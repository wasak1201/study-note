"""Unit tests for tools/validate_bank.py (StudyNote Phase 2 data foundation)."""

from __future__ import annotations

import copy
import datetime as dt
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import validate_bank as vb  # noqa: E402


class ValidateBankTests(unittest.TestCase):
    def setUp(self) -> None:
        sample_path = ROOT / "samples" / "sample_bank.json"
        self.base_data = json.loads(sample_path.read_text(encoding="utf-8"))

    def test_sample_bank_passes_zero_errors_and_warnings(self) -> None:
        issues = vb.validate_bank(self.base_data, check_date=dt.date(2026, 12, 23))
        self.assertEqual(issues, [], f"Unexpected issues: {issues}")

    def test_verified_without_references_fails(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][0]["references"] = []
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("VERIFIED_NO_REFERENCES", codes)

    def test_verified_with_placeholder_text_fails(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][0]["explanation"]["detail"] = "이 부분은 확인 필요 상태입니다."
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("VERIFIED_PLACEHOLDER_REMAINING", codes)

    def test_verified_without_human_checked_or_approved_at_fails(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][0]["verification"]["human_checked"] = False
        data["questions"][0]["verification"]["approved_at"] = None
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("VERIFIED_NO_HUMAN_CHECK", codes)
        self.assertIn("VERIFIED_NO_APPROVED_AT", codes)

    def test_tombstone_resurrection_blocked(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["tombstones"].append(
            {
                "question_id": "SH-000001",
                "revision": 1,
                "reason": "테스트 회수",
                "invalidated_for_stats": True,
                "replaced_by_id": None,
                "revoked_at": "2026-12-23T21:30:00+09:00",
            }
        )
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("TOMBSTONE_RESURRECTION", codes)

    def test_broken_passage_reference_fails(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][1]["passage_id"] = "P-K-9999"
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("BROKEN_PASSAGE_REF", codes)

    def test_calculation_mismatch_fails(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][2]["sub_questions"][0]["answer"]["numeric_value"] = 55.0
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("CALC_VALUE_MISMATCH", codes)

    def test_kst_midnight_review_due_boundary_warns(self) -> None:
        # review_due_date is 2027-06-30; on 2027-06-30 KST 00:00 it must trigger REVIEW_DUE_LOCK
        issues = vb.validate_bank(self.base_data, check_date=dt.date(2027, 6, 30))
        codes = {i.code for i in issues if i.severity == "WARNING"}
        self.assertIn("REVIEW_DUE_LOCK", codes)

    def test_text_similarity_duplicate_warning(self) -> None:
        data = copy.deepcopy(self.base_data)
        dup = copy.deepcopy(data["questions"][0])
        dup["id"] = "SH-000002"
        dup["similarity_group_id"] = "SIM-KH-SAMPLE-002"
        data["questions"].append(dup)
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "WARNING"}
        self.assertIn("SIMILAR_TEXT_DUPLICATE", codes)

    def test_blind_export_strips_all_answers_and_explanations(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            src = Path(tmpdir) / "bank.json"
            src.write_text(json.dumps(self.base_data, ensure_ascii=False), encoding="utf-8")
            rc = vb.main([str(src), "--export-blind", "--check-date", "2026-12-23"])
            self.assertEqual(rc, 0)

            blind_path = Path(tmpdir) / "bank_blind.json"
            self.assertTrue(blind_path.is_file())
            blind_data = json.loads(blind_path.read_text(encoding="utf-8"))
            self.assertEqual(blind_data["item_count"], 3)
            # Ensure no forbidden answer/explanation keys leaked anywhere
            vb._assert_no_blind_leak(blind_data)
            # Ensure common passage was resolved into item 2
            self.assertIn("passage", blind_data["items"][1])
            # Ensure composite sub_questions preserved without answers
            self.assertEqual(len(blind_data["items"][2]["sub_questions"]), 2)

    def test_verified_unconfirmed_law_expiry_and_unregistered_formula_fail(self) -> None:
        data = copy.deepcopy(self.base_data)
        data["questions"][0]["validity"]["law_expiry_type"] = "unconfirmed"
        data["questions"][2]["sub_questions"][0]["calculation_spec"]["formula_id"] = "unknown_formula"
        issues = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        codes = {i.code for i in issues if i.severity == "ERROR"}
        self.assertIn("VERIFIED_EXPIRY_UNCONFIRMED", codes)
        self.assertIn("CALC_FORMULA_UNREGISTERED", codes)

    def test_blind_export_only_ids_filters_single_item(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            src = Path(tmpdir) / "bank.json"
            out = Path(tmpdir) / "recheck_blind.json"
            src.write_text(json.dumps(self.base_data, ensure_ascii=False), encoding="utf-8")
            rc = vb.main([str(src), "--only-ids", "SG-000001", "--blind-out", str(out), "--check-date", "2026-12-23"])
            self.assertEqual(rc, 0)
            blind_data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(blind_data["item_count"], 1)
            self.assertEqual(blind_data["items"][0]["exam_id"], "gas-practical")
            vb._assert_no_blind_leak(blind_data)

    def test_official_past_metadata_and_duplicate_round_number_blocked(self) -> None:
        data = copy.deepcopy(self.base_data)
        q1 = data["questions"][0]
        q1["source_type"] = "official_past"
        q1["past_exam"] = {"exam_round": 73, "question_number": 1, "exam_date": "2025-02-08"}
        issues_ok = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        self.assertEqual([i for i in issues_ok if i.severity == "ERROR"], [])

        # Duplicate (exam_id, exam_round, question_number) must fail with DUPLICATE_PAST_EXAM_NUMBER
        q_dup = copy.deepcopy(q1)
        q_dup["id"] = "SH-000002"
        q_dup["similarity_group_id"] = "SIM-OTHER"
        q_dup["stem"] = "전혀 다른 발문의 동일 회차·동일 번호 중복 테스트"
        data["questions"].append(q_dup)
        issues_dup = vb.validate_bank(data, check_date=dt.date(2026, 12, 23))
        err_codes = {i.code for i in issues_dup if i.severity == "ERROR"}
        self.assertIn("DUPLICATE_PAST_EXAM_NUMBER", err_codes)


if __name__ == "__main__":
    unittest.main()
