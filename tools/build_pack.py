#!/usr/bin/env python3
"""StudyNote (합격노트) Question Pack Builder (.studynote.zip).

Python 3.12 standard library only.
Runs validate_bank.py first and packages ONLY eligible verified questions
(status=='verified', human_checked==True, approved_at present, not tombstoned)
together with referenced units, passages, cumulative tombstones, and local assets.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import sys
import zipfile
from pathlib import Path
from typing import Any

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import validate_bank as vb  # noqa: E402

KST = dt.timezone(dt.timedelta(hours=9))


def _sha256_bytes(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _is_export_eligible(
    q: dict[str, Any],
    tombstone_keys: set[tuple[str, int]],
    today_kst: dt.date,
) -> tuple[bool, str]:
    if q.get("status") != "verified":
        return False, f"status={q.get('status')}"
    ver = q.get("verification") or {}
    if ver.get("human_checked") is not True or not ver.get("approved_at"):
        return False, "missing human_checked/approved_at"
    qid = q.get("id")
    rev = q.get("revision")
    if isinstance(qid, str) and isinstance(rev, int) and (qid, rev) in tombstone_keys:
        return False, "tombstoned"
    val = q.get("validity") or {}
    if val.get("law_expiry_type") == "unconfirmed":
        return False, "unconfirmed law_expiry_type"
    due = vb._parse_date(val.get("review_due_date", ""))
    if due is None or today_kst >= due:
        return False, f"review_due_date expired ({due})"
    if val.get("law_expiry_type") == "fixed_date":
        exp = vb._parse_date(val.get("law_expiry_date", ""))
        if exp is None or today_kst >= exp:
            return False, f"law_expiry_date expired ({exp})"
    return True, "ok"


VALID_PACK_TYPES = {"full", "questions", "textbook"}


def _load_textbook_concepts(
    textbook_inputs: list[Path],
    include_unverified: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], set[str], int, int]:
    """Loads chapter textbook JSON files (textbooks/<exam>/chXX.json) and returns
    (concepts, units, asset_paths, unverified_concept_count, max_tombstone_gen).
    Strictly includes only verified + human_checked concepts unless include_unverified=True.
    """
    concepts: list[dict[str, Any]] = []
    units_by_id: dict[str, dict[str, Any]] = {}
    asset_paths: set[str] = set()
    unverified_concept_count = 0
    max_tombstone_gen = 0
    files: list[Path] = []
    for p in textbook_inputs:
        if p.is_dir():
            files.extend(sorted(p.glob("*.json")))
        elif p.is_file():
            files.append(p)
        else:
            raise FileNotFoundError(f"기본서 경로를 찾을 수 없습니다: {p}")

    seen_cids: set[str] = set()
    for fp in files:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            tb_gen = raw.get("tombstone_generation", 0)
            if isinstance(tb_gen, int) and tb_gen > max_tombstone_gen:
                max_tombstone_gen = tb_gen
        items = raw.get("concepts") if isinstance(raw, dict) and isinstance(raw.get("concepts"), list) else ([raw] if isinstance(raw, dict) else [])
        raw_units = {
            u["unit_id"]: u
            for u in (raw.get("units") or [])
            if isinstance(raw, dict) and isinstance(u, dict) and u.get("unit_id")
        }
        file_title = raw.get("title") if isinstance(raw, dict) else None
        file_chapter = raw.get("chapter") if isinstance(raw, dict) else None
        for c in items:
            if not isinstance(c, dict):
                continue
            c = dict(c)
            ch_num = c.get("chapter") if isinstance(c.get("chapter"), int) else (file_chapter if isinstance(file_chapter, int) else None)
            if not c.get("unit_title") and isinstance(file_title, str) and file_title.strip():
                c["unit_title"] = file_title.strip()
            if ch_num is not None:
                c.setdefault("chapter_code", f"ch{ch_num:02d}")
                c.setdefault("chapter_order", ch_num)
                if not c.get("chapter_title") and c.get("unit_title"):
                    c["chapter_title"] = c["unit_title"]
            cid = c.get("concept_id")
            if not cid or not c.get("exam_id") or not c.get("title"):
                raise ValueError(f"기본서 개념 필수 필드(concept_id/exam_id/title) 누락: {fp}")
            if cid in seen_cids:
                raise ValueError(f"기본서 concept_id 중복: {cid} ({fp})")
            seen_cids.add(cid)

            is_verified = c.get("status") == "verified" and c.get("human_checked") is True
            if not is_verified and not include_unverified:
                continue
            if not is_verified:
                unverified_concept_count += 1
            if is_verified:
                blob = json.dumps(c, ensure_ascii=False)
                for marker in ("확인 필요", "TBD", "TODO"):
                    if marker in blob:
                        raise ValueError(f"승인된 기본서 개념에 금지 표기('{marker}')가 남아 있습니다: {cid}")

            concepts.append(c)
            uid = c.get("unit_id")
            if uid and uid not in units_by_id:
                units_by_id[uid] = raw_units.get(uid) or {
                    "unit_id": uid,
                    "exam_id": c["exam_id"],
                    "title": c.get("unit_title") or uid,
                    "order": int(c.get("unit_order") or 90),
                    "parent_unit_id": None,
                }
            for m in c.get("media") or []:
                if isinstance(m, dict) and isinstance(m.get("path"), str):
                    asset_paths.add(m["path"])

    return concepts, list(units_by_id.values()), asset_paths, unverified_concept_count, max_tombstone_gen


def build_pack(
    input_file: Path | None,
    output_zip: Path,
    check_date: dt.date | None = None,
    include_unverified_guard_test: bool = False,
    tombstones_out: Path | None = None,
    pack_type: str | None = None,
    textbook_inputs: list[Path] | None = None,
    pack_id_override: str | None = None,
    pack_version_override: str | None = None,
    title_override: str | None = None,
    tombstone_gen_override: int | None = None,
) -> dict[str, Any]:
    today_kst = check_date or dt.datetime.now(KST).date()
    tb_paths = list(textbook_inputs or [])
    resolved_pack_type = pack_type or (
        "full" if (input_file and tb_paths) else ("textbook" if tb_paths and not input_file else "questions")
    )
    if resolved_pack_type not in VALID_PACK_TYPES:
        raise ValueError(f"지원하지 않는 pack_type입니다: {resolved_pack_type} (허용: full|questions|textbook)")
    if resolved_pack_type in ("full", "questions") and input_file is None:
        raise ValueError(f"pack_type='{resolved_pack_type}' 빌드는 문제은행 JSON 입력이 필요합니다.")
    if resolved_pack_type in ("full", "textbook") and not tb_paths:
        raise ValueError(f"pack_type='{resolved_pack_type}' 빌드는 --textbook 기본서 파일/폴더가 필요합니다.")
    if resolved_pack_type == "questions" and tb_paths:
        raise ValueError("pack_type='questions' 빌드는 --textbook 기본서 입력을 함께 포함할 수 없습니다.")
    if resolved_pack_type == "textbook" and input_file is not None:
        raise ValueError("pack_type='textbook' 빌드는 문제은행 JSON 입력을 함께 포함할 수 없습니다.")

    selected_concepts: list[dict[str, Any]] = []
    tb_units: list[dict[str, Any]] = []
    tb_assets: set[str] = set()
    unverified_concept_count = 0
    tb_tombstone_gen = 0
    if tb_paths:
        selected_concepts, tb_units, tb_assets, unverified_concept_count, tb_tombstone_gen = _load_textbook_concepts(
            tb_paths,
            include_unverified=include_unverified_guard_test,
        )
        if not selected_concepts:
            raise ValueError("기본서 입력에서 출제 가능한 verified 개념(concepts)을 1건도 찾지 못했습니다.")

    selected_questions: list[dict[str, Any]] = []
    skipped: list[tuple[str, str]] = []
    verified_count = 0
    unverified_question_count = 0
    selected_units: list[dict[str, Any]] = []
    selected_passages: list[dict[str, Any]] = []
    tombstones: list[dict[str, Any]] = []
    tombstone_gen = 0
    asset_paths: set[str] = set(tb_assets)
    src_manifest: dict[str, Any] = {}
    schema_ver = "1.0.0"

    if input_file is not None:
        data = json.loads(input_file.read_text(encoding="utf-8"))
        schema_ver = data.get("schema_version", "1.0.0")
        src_manifest = dict(data.get("manifest") or {})
        issues = vb.validate_bank(data, check_date=today_kst)
        errors = [i for i in issues if i.severity == "ERROR"]
        if errors:
            err_lines = "\n".join(f"  - [{e.code}] {e.location}: {e.message}" for e in errors)
            raise ValueError(f"validate_bank 오류 {len(errors)}건으로 패키징을 중단합니다:\n{err_lines}")

        tombstones = data.get("tombstones", [])
        tombstone_gen = int(data.get("tombstone_generation", 0))
        tombstone_keys = {
            (t["question_id"], t["revision"])
            for t in tombstones
            if isinstance(t, dict) and "question_id" in t and "revision" in t
        }

        for q in data.get("questions", []):
            if not isinstance(q, dict):
                continue
            ok, reason = _is_export_eligible(q, tombstone_keys, today_kst)
            if ok:
                selected_questions.append(q)
                verified_count += 1
            elif include_unverified_guard_test and q.get("status") != "deprecated":
                selected_questions.append(q)
                unverified_question_count += 1
            else:
                skipped.append((str(q.get("id")), reason))

        if resolved_pack_type in ("full", "questions") and not include_unverified_guard_test and verified_count == 0:
            raise ValueError(
                "출제 가능한 verified 문항이 0건입니다. "
                "(하드 가드 차단 테스트 전용 팩을 만들려면 --include-unverified-guard-test 를 명시하세요.)"
            )

        referenced_unit_ids = {q.get("unit_id") for q in selected_questions if q.get("unit_id")}
        referenced_passage_ids = {q.get("passage_id") for q in selected_questions if q.get("passage_id")}
        selected_units = [
            u for u in data.get("units", [])
            if isinstance(u, dict) and u.get("unit_id") in referenced_unit_ids
        ]
        selected_passages = [
            p for p in data.get("passages", [])
            if isinstance(p, dict) and p.get("passage_id") in referenced_passage_ids
        ]
        for obj in selected_questions + selected_passages:
            for m in obj.get("media") or []:
                if isinstance(m, dict) and isinstance(m.get("path"), str):
                    asset_paths.add(m["path"])

    # Merge textbook units without duplicating unit_id
    units_by_id = {u["unit_id"]: u for u in selected_units if u.get("unit_id")}
    for u in tb_units:
        if u.get("unit_id") and u["unit_id"] not in units_by_id:
            units_by_id[u["unit_id"]] = u
    selected_units = list(units_by_id.values())

    base_dirs = []
    if input_file is not None:
        base_dirs.append(input_file.parent)
    for tp in tb_paths:
        base_dirs.append(tp if tp.is_dir() else tp.parent)

    resolved_assets: dict[str, Path] = {}
    missing_assets: list[str] = []
    for ap in sorted(asset_paths):
        found = next((bd / ap for bd in base_dirs if (bd / ap).is_file()), None)
        if found is None:
            missing_assets.append(ap)
        else:
            resolved_assets[ap] = found
    if missing_assets:
        raise FileNotFoundError(f"참조된 로컬 자산 파일이 없습니다: {', '.join(missing_assets)}")

    # Final content vs pack_type strict verification before packaging
    if resolved_pack_type == "full" and (not selected_questions or not selected_concepts):
        raise ValueError(
            f"pack_type='full' 내용 불일치: 문항({len(selected_questions)}건)과 개념({len(selected_concepts)}건)이 모두 1건 이상 필요합니다."
        )
    if resolved_pack_type == "questions" and (not selected_questions or selected_concepts):
        raise ValueError(
            f"pack_type='questions' 내용 불일치: 문항만 1건 이상 포함해야 합니다 (문항 {len(selected_questions)}건, 개념 {len(selected_concepts)}건)."
        )
    if resolved_pack_type == "textbook" and (not selected_concepts or selected_questions):
        raise ValueError(
            f"pack_type='textbook' 내용 불일치: 개념만 1건 이상 포함해야 합니다 (문항 {len(selected_questions)}건, 개념 {len(selected_concepts)}건)."
        )

    unverified_included_count = unverified_question_count + unverified_concept_count
    guard_test_only = bool(include_unverified_guard_test and unverified_included_count > 0)

    exam_ids = sorted(
        {q.get("exam_id") for q in selected_questions if q.get("exam_id")}
        | {c.get("exam_id") for c in selected_concepts if c.get("exam_id")}
    )
    standard_versions_by_exam: dict[str, str] = {}
    for q in selected_questions:
        eid = q.get("exam_id")
        std = (q.get("validity") or {}).get("standard_version")
        if eid and std and eid not in standard_versions_by_exam:
            standard_versions_by_exam[eid] = std
    for c in selected_concepts:
        eid = c.get("exam_id")
        std = c.get("standard_version") or (c.get("validity") or {}).get("standard_version")
        if eid and std and eid not in standard_versions_by_exam:
            standard_versions_by_exam[eid] = std

    tombstone_gen = max(tombstone_gen, tb_tombstone_gen)
    if tombstone_gen_override is not None:
        if tombstone_gen_override < 0:
            raise ValueError("--tombstone-gen 값은 0 이상의 정수여야 합니다.")
        tombstone_gen = max(tombstone_gen, int(tombstone_gen_override))

    tombstone_gens_by_exam = {eid: tombstone_gen for eid in exam_ids}

    questions_bytes = (json.dumps(selected_questions, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    concepts_bytes = (json.dumps(selected_concepts, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    units_bytes = (json.dumps(selected_units, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    passages_bytes = (json.dumps(selected_passages, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    tombstones_payload = {
        "tombstone_generation": tombstone_gen,
        "tombstone_generations_by_exam": tombstone_gens_by_exam,
        "tombstones": tombstones,
    }
    tombstones_bytes = (json.dumps(tombstones_payload, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    pack_id = pack_id_override or src_manifest.get("pack_id") or output_zip.stem.replace(".studynote", "")
    pack_version = pack_version_override or src_manifest.get("pack_version") or "1.0.0"
    pack_title = title_override or src_manifest.get("title") or f"{pack_id} ({resolved_pack_type})"
    min_app_ver = src_manifest.get("min_app_version") or "1.0.0"

    pack_manifest = {
        "schema_version": schema_ver,
        "pack_id": pack_id,
        "pack_version": pack_version,
        "pack_type": resolved_pack_type,
        "title": pack_title,
        "min_app_version": min_app_ver,
        "created_at": dt.datetime.now(KST).isoformat(timespec="seconds"),
        "is_sample": bool(src_manifest.get("is_sample", False)),
        "guard_test_only": guard_test_only,
        "description": src_manifest.get("description", ""),
        "exam_ids": exam_ids,
        "standard_versions_by_exam": standard_versions_by_exam,
        "question_count": len(selected_questions),
        "verified_count": verified_count,
        "concept_count": len(selected_concepts),
        "passage_count": len(selected_passages),
        "tombstone_generation": tombstone_gen,
        "tombstone_generations_by_exam": tombstone_gens_by_exam,
        "tombstone_count": len(tombstones),
        "questions_sha256": _sha256_bytes(questions_bytes),
        "concepts_sha256": _sha256_bytes(concepts_bytes),
    }
    for opt_key in ("name", "short_name", "icon", "accent_color", "study_type"):
        opt_val = src_manifest.get(opt_key)
        if isinstance(opt_val, str) and opt_val.strip():
            pack_manifest[opt_key] = opt_val.strip()
    manifest_bytes = (json.dumps(pack_manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", manifest_bytes)
        zf.writestr("units.json", units_bytes)
        zf.writestr("passages.json", passages_bytes)
        zf.writestr("questions.json", questions_bytes)
        zf.writestr("concepts.json", concepts_bytes)
        zf.writestr("tombstones.json", tombstones_bytes)
        for ap, real_path in sorted(resolved_assets.items()):
            zf.write(real_path, arcname=ap)

    if tombstones_out is not None:
        tombstones_out.parent.mkdir(parents=True, exist_ok=True)
        tombstones_out.write_bytes(tombstones_bytes)

    return {
        "output": str(output_zip),
        "tombstones_out": str(tombstones_out) if tombstones_out is not None else None,
        "pack_id": pack_manifest["pack_id"],
        "pack_version": pack_manifest["pack_version"],
        "pack_type": resolved_pack_type,
        "question_count": len(selected_questions),
        "verified_count": verified_count,
        "concept_count": len(selected_concepts),
        "skipped_count": len(skipped),
        "tombstone_generation": pack_manifest["tombstone_generation"],
        "guard_test_only": pack_manifest["guard_test_only"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="합격노트(StudyNote) 3종 팩(.studynote.zip: full/questions/textbook) 빌더"
    )
    parser.add_argument("input_file", nargs="?", type=Path, default=None, help="문제은행 JSON 경로 (textbook 단독 빌드 시 생략 가능)")
    parser.add_argument("--pack-type", choices=["full", "questions", "textbook"], default=None, help="팩 유형 (full: 통합본 / questions: 문제 / textbook: 기본서)")
    parser.add_argument("--textbook", action="append", type=Path, default=[], help="단원 기본서 JSON 파일 또는 폴더 (반복 지정 가능)")
    parser.add_argument("--pack-id", type=str, default=None, help="textbook 단독 빌드 시 pack_id 지정")
    parser.add_argument("--pack-version", type=str, default=None, help="textbook 단독 빌드 시 pack_version 지정 (SemVer)")
    parser.add_argument("--title", type=str, default=None, help="팩 제목 덮어쓰기")
    parser.add_argument("--tombstone-gen", type=int, default=None, help="중지 목록 세대 하한 지정 (0 이상 정수)")
    parser.add_argument("-o", "--out", type=Path, default=None, help="출력 .studynote.zip 경로")
    parser.add_argument(
        "--tombstones-out",
        type=Path,
        default=None,
        help="PC 최신 중지 목록 단독 JSON(tombstones.json) 출력 경로",
    )
    parser.add_argument("--check-date", type=str, default=None, help="KST 기준일 (YYYY-MM-DD)")
    parser.add_argument(
        "--include-unverified-guard-test",
        action="store_true",
        help="미검증 문항을 원상태 그대로 포함해 앱의 하드 가드 차단 테스트 전용 팩 생성",
    )
    args = parser.parse_args(argv)

    if args.input_file is not None and not args.input_file.is_file():
        print(f"[ERROR] 입력 파일을 찾을 수 없습니다: {args.input_file}", file=sys.stderr)
        return 1

    check_date = None
    if args.check_date:
        check_date = vb._parse_date(args.check_date)
        if check_date is None:
            print(f"[ERROR] 잘못된 --check-date 형식: {args.check_date}", file=sys.stderr)
            return 1

    try:
        manifest: dict[str, Any] = {}
        if args.input_file is not None:
            raw = json.loads(args.input_file.read_text(encoding="utf-8"))
            manifest = raw.get("manifest") or {}
        pack_id = args.pack_id or manifest.get("pack_id") or (args.input_file.stem if args.input_file else "studynote-textbook")
        pack_ver = args.pack_version or manifest.get("pack_version") or "0.1.0"
        default_out = Path("dist/packs") / f"{pack_id}-{pack_ver}.studynote.zip"
        out_path = args.out or default_out
        summary = build_pack(
            args.input_file,
            out_path,
            check_date=check_date,
            include_unverified_guard_test=args.include_unverified_guard_test,
            tombstones_out=args.tombstones_out,
            pack_type=args.pack_type,
            textbook_inputs=args.textbook,
            pack_id_override=args.pack_id,
            pack_version_override=args.pack_version,
            title_override=args.title,
            tombstone_gen_override=args.tombstone_gen,
        )
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"[ERROR] 패키징 실패: {exc}", file=sys.stderr)
        return 1

    mode_tag = " [하드가드 차단 테스트 전용]" if summary["guard_test_only"] else ""
    print(f"[OK] 팩 빌드 완료({summary['pack_type']}){mode_tag}: {summary['output']}")
    if summary.get("tombstones_out"):
        print(f"[OK] PC 최신 중지 목록 출력 완료: {summary['tombstones_out']}")
    print(
        f"     pack={summary['pack_id']}@{summary['pack_version']} | "
        f"문항={summary['question_count']} (verified={summary['verified_count']}, 제외={summary['skipped_count']}) | "
        f"개념={summary['concept_count']} | tombstone_gen={summary['tombstone_generation']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
