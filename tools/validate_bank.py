#!/usr/bin/env python3
"""StudyNote (합격노트) Question Bank Validator & Blind Exporter.

Python 3.12 standard library only.
Validates question bank JSON files against schema/question.schema.json rules,
enforces PRD & PRD_AUDIT accuracy/tombstone/expiry/calculation gates,
warns on duplicate text similarity, and exports answer-stripped *_blind.json files.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Ensure UTF-8 stdout/stderr on Windows PowerShell 5.1
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

KST = dt.timezone(dt.timedelta(hours=9))

SCHEMA_VERSION = "1.0.0"
VALID_EXAMS = {"kh-advanced", "kbs-korean", "gas-practical", "ca1-written"}
VALID_QUESTION_TYPES = {"mcq", "short", "essay", "calculation", "composite"}
VALID_SUB_TYPES = {"mcq", "short", "essay", "calculation"}
VALID_SOURCE_TYPES = {"official_past", "derived_variation", "original_theory", "expected"}
VALID_PRIORITIES = {"core", "advanced"}
VALID_STATUSES = {"draft", "needs_review", "verified", "needs_fix", "deprecated"}
VALID_GRADING_MODES = {"auto_mcq", "self_check", "composite"}
VALID_RIGHTS = {"own_work", "verified_license", "restricted", "unverified"}
VALID_FACT_LEVELS = {"confirmed", "search_summary_only", "unverified"}
VALID_EXPIRY_TYPES = {"fixed_date", "no_expiry", "unconfirmed"}
VALID_AI_ACTORS = {"chatgpt", "gemini", "human"}
VALID_CALC_VERIFIERS = {"python_script", "not_applicable", None}
VALID_HISTORY_ACTIONS = {
    "drafted",
    "blind_reviewed",
    "source_checked",
    "calc_verified",
    "approved",
    "flagged",
    "revised",
    "revoked",
}

RE_QUESTION_ID = re.compile(r"^[A-Z]{1,4}-[0-9]{6}$")
RE_PASSAGE_ID = re.compile(r"^P-[A-Z]{1,4}-[0-9]{4,6}$")
RE_UNIT_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{1,63}$")
RE_SUB_ID = re.compile(r"^[a-z0-9_-]{1,16}$")
RE_CHOICE_ID = re.compile(r"^[A-E]$")
RE_PACK_ID = re.compile(r"^[a-z0-9][a-z0-9-]{2,63}$")
RE_SEMVER = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
RE_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
RE_ASSET_PATH = re.compile(r"^assets/[a-zA-Z0-9._/-]+$")

FORBIDDEN_VERIFIED_MARKERS = (
    "확인 필요",
    "미확인",
    "TODO",
    "TBD",
    "FIXME",
)

DANGEROUS_HTML_PATTERNS = (
    re.compile(r"<\s*script\b", re.IGNORECASE),
    re.compile(r"javascript\s*:", re.IGNORECASE),
    re.compile(r"\bon(?:error|load|click|mouseover)\s*=", re.IGNORECASE),
)

BLIND_FORBIDDEN_KEYS = {
    "answer",
    "explanation",
    "verification",
    "references",
    "calculation_spec",
    "correct_choice_id",
    "model_answer",
    "required_keywords",
    "accepted_aliases",
    "numeric_value",
    "author_ai",
    "reviewer_ai",
    "human_checked",
    "approved_at",
    "tombstones",
}


@dataclass
class Issue:
    severity: str  # "ERROR" | "WARNING"
    code: str
    location: str
    message: str


def _is_nonempty_str(val: Any) -> bool:
    return isinstance(val, str) and len(val.strip()) > 0


def _parse_date(date_str: str) -> dt.date | None:
    if not isinstance(date_str, str) or not RE_DATE.match(date_str):
        return None
    try:
        return dt.date.fromisoformat(date_str)
    except ValueError:
        return None


def _parse_datetime(dt_str: str) -> dt.datetime | None:
    if not isinstance(dt_str, str) or not dt_str.strip():
        return None
    try:
        normalized = dt_str.replace("Z", "+00:00")
        return dt.datetime.fromisoformat(normalized)
    except ValueError:
        return None


def _iter_strings(obj: Any, path: str = "") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(obj, str):
        found.append((path, obj))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            sub_path = f"{path}.{k}" if path else str(k)
            found.extend(_iter_strings(v, sub_path))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            found.extend(_iter_strings(item, f"{path}[{idx}]"))
    return found


# ---------------------------------------------------------------------------
# Deterministic Calculation Formula Registry (Gas Practical Verification)
# ---------------------------------------------------------------------------

def _calc_gas_ideal_volume(inputs: dict[str, tuple[float, str]], expected_unit: str) -> float:
    """Ideal gas volume: V = (n * R * T) / P.

    Required input names: n (mol), R (L*atm/(mol*K)), T (K or C), P (atm or kPa).
    Expected unit: L or m3.
    """
    n_val, n_unit = inputs["n"]
    r_val, _ = inputs["R"]
    t_val, t_unit = inputs["T"]
    p_val, p_unit = inputs["P"]

    if n_unit != "mol":
        raise ValueError(f"Unsupported n unit: {n_unit}")

    if t_unit == "K":
        t_kelvin = t_val
    elif t_unit in ("C", "°C"):
        t_kelvin = t_val + 273.15
    else:
        raise ValueError(f"Unsupported T unit: {t_unit}")

    if p_unit == "atm":
        p_atm = p_val
    elif p_unit == "kPa":
        p_atm = p_val / 101.325
    else:
        raise ValueError(f"Unsupported P unit: {p_unit}")

    if p_atm <= 0:
        raise ValueError("Pressure P must be positive")

    vol_liters = (n_val * r_val * t_kelvin) / p_atm
    if expected_unit == "L":
        return vol_liters
    if expected_unit in ("m3", "m³"):
        return vol_liters / 1000.0
    raise ValueError(f"Unsupported expected_unit: {expected_unit}")


def _calc_gas_lechatelier_lel(inputs: dict[str, tuple[float, str]], expected_unit: str) -> float:
    """Le Chatelier lower explosion limit for 2-component gas mixture.

    Inputs: v1 (%), l1 (%), v2 (%), l2 (%). Output: %.
    """
    v1, _ = inputs["v1"]
    l1, _ = inputs["l1"]
    v2, _ = inputs["v2"]
    l2, _ = inputs["l2"]
    if expected_unit != "%":
        raise ValueError(f"Unsupported expected_unit: {expected_unit}")
    if l1 <= 0 or l2 <= 0:
        raise ValueError("LEL values must be positive")
    denom = (v1 / l1) + (v2 / l2)
    if denom <= 0:
        raise ValueError("Denominator must be positive")
    return (v1 + v2) / denom


FORMULA_REGISTRY = {
    "gas_ideal_volume": _calc_gas_ideal_volume,
    "gas_lechatelier_lel": _calc_gas_lechatelier_lel,
}


def verify_calculation(
    calc_spec: dict[str, Any] | None,
    answer: dict[str, Any],
    loc: str,
    is_verified: bool,
    issues: list[Issue],
) -> None:
    if not isinstance(calc_spec, dict):
        sev = "ERROR" if is_verified else "WARNING"
        issues.append(Issue(sev, "CALC_SPEC_MISSING", loc, "계산형 문항에 calculation_spec이 없습니다."))
        return

    formula_id = calc_spec.get("formula_id")
    raw_inputs = calc_spec.get("inputs")
    expected_unit = calc_spec.get("expected_unit")
    tolerance_pct = calc_spec.get("tolerance_pct")

    if not _is_nonempty_str(formula_id) or not isinstance(raw_inputs, list) or not raw_inputs:
        issues.append(Issue("ERROR", "CALC_SPEC_INVALID", loc, "calculation_spec의 formula_id 또는 inputs가 올바르지 않습니다."))
        return
    if not _is_nonempty_str(expected_unit) or not isinstance(tolerance_pct, (int, float)):
        issues.append(Issue("ERROR", "CALC_SPEC_INVALID", loc, "calculation_spec의 expected_unit 또는 tolerance_pct가 누락되었습니다."))
        return

    if formula_id not in FORMULA_REGISTRY:
        sev = "ERROR" if is_verified else "WARNING"
        issues.append(
            Issue(
                sev,
                "CALC_FORMULA_UNREGISTERED",
                loc,
                f"등록되지 않은 자동 검산 공식입니다: '{formula_id}' (검산 불가 문항은 verified 배포 보류).",
            )
        )
        return

    parsed_inputs: dict[str, tuple[float, str]] = {}
    for idx, item in enumerate(raw_inputs):
        if (
            not isinstance(item, dict)
            or not _is_nonempty_str(item.get("name"))
            or not isinstance(item.get("value"), (int, float))
            or not _is_nonempty_str(item.get("unit"))
        ):
            issues.append(Issue("ERROR", "CALC_INPUT_INVALID", f"{loc}.calculation_spec.inputs[{idx}]", "입력값 형식이 올바르지 않습니다."))
            return
        parsed_inputs[item["name"]] = (float(item["value"]), item["unit"])

    num_val = answer.get("numeric_value")
    ans_unit = answer.get("unit")
    if not isinstance(num_val, (int, float)) or not _is_nonempty_str(ans_unit):
        issues.append(Issue("ERROR", "CALC_ANSWER_MISSING", loc, "계산형 answer.numeric_value 또는 answer.unit이 누락되었습니다."))
        return
    if ans_unit != expected_unit:
        issues.append(
            Issue(
                "ERROR",
                "CALC_UNIT_MISMATCH",
                loc,
                f"answer.unit('{ans_unit}')과 calculation_spec.expected_unit('{expected_unit}')이 일치하지 않습니다.",
            )
        )
        return

    try:
        computed = FORMULA_REGISTRY[formula_id](parsed_inputs, expected_unit)
    except (KeyError, ValueError, ZeroDivisionError) as exc:
        issues.append(Issue("ERROR", "CALC_EVAL_ERROR", loc, f"수식 검산 실행 오류: {exc}"))
        return

    if not math.isfinite(computed):
        issues.append(Issue("ERROR", "CALC_EVAL_ERROR", loc, "수식 검산 결과가 유한한 숫자가 아닙니다."))
        return

    denom = abs(computed) if abs(computed) > 1e-12 else 1.0
    diff_pct = abs(float(num_val) - computed) / denom * 100.0
    if diff_pct > float(tolerance_pct):
        issues.append(
            Issue(
                "ERROR",
                "CALC_VALUE_MISMATCH",
                loc,
                f"수식 검산 불일치: 기재값={num_val} {ans_unit}, 검산값={computed:.6g} {expected_unit} (오차 {diff_pct:.3f}% > 허용 {tolerance_pct}%)",
            )
        )


# ---------------------------------------------------------------------------
# Similarity / Duplicate Detection
# ---------------------------------------------------------------------------

def _normalize_text(text: str) -> str:
    cleaned = re.sub(r"[^0-9a-zA-Z가-힣\s]", " ", text.lower())
    return re.sub(r"\s+", " ", cleaned).strip()


def _text_features(text: str) -> set[str]:
    norm = _normalize_text(text)
    if not norm:
        return set()
    compact = norm.replace(" ", "")
    ngrams = {compact[i : i + 2] for i in range(max(0, len(compact) - 1))}
    words = set(norm.split())
    return ngrams | words


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    union = len(a | b)
    return len(a & b) / union if union else 0.0


def _question_text_for_similarity(q: dict[str, Any]) -> str:
    parts = [str(q.get("stem", ""))]
    if q.get("stimulus_box"):
        parts.append(str(q["stimulus_box"]))
    if isinstance(q.get("choices"), list):
        sorted_choices = sorted(str(c.get("text", "")) for c in q["choices"] if isinstance(c, dict))
        parts.extend(sorted_choices)
    if isinstance(q.get("sub_questions"), list):
        for sq in q["sub_questions"]:
            if isinstance(sq, dict):
                parts.append(str(sq.get("stem", "")))
    return " ".join(parts)


# ---------------------------------------------------------------------------
# Core Validation Logic
# ---------------------------------------------------------------------------

def _validate_media_list(media: Any, loc: str, is_verified: bool, issues: list[Issue]) -> None:
    if media is None:
        return
    if not isinstance(media, list):
        issues.append(Issue("ERROR", "TYPE_ERROR", loc, "media는 배열이어야 합니다."))
        return
    for idx, item in enumerate(media):
        mloc = f"{loc}[{idx}]"
        if not isinstance(item, dict):
            issues.append(Issue("ERROR", "TYPE_ERROR", mloc, "media 항목은 객체여야 합니다."))
            continue
        path = item.get("path")
        if not isinstance(path, str) or not RE_ASSET_PATH.match(path) or ".." in path:
            issues.append(
                Issue(
                    "ERROR",
                    "INVALID_ASSET_PATH",
                    mloc,
                    f"로컬 오프라인 상대경로(assets/...)만 허용됩니다: '{path}'",
                )
            )
        if not _is_nonempty_str(item.get("alt")):
            issues.append(Issue("ERROR", "MISSING_FIELD", mloc, "media.alt 대체 설명이 비어 있습니다."))
        rights = item.get("rights_status")
        if rights not in VALID_RIGHTS:
            issues.append(Issue("ERROR", "INVALID_ENUM", mloc, f"유효하지 않은 media.rights_status: {rights}"))
        elif is_verified and rights in ("unverified", "restricted"):
            issues.append(Issue("ERROR", "RIGHTS_BLOCKED", mloc, f"verified 문항에 권리 미확인/제한 자산({rights})을 포함할 수 없습니다."))


def _validate_math_blocks(blocks: Any, loc: str, issues: list[Issue]) -> None:
    if blocks is None:
        return
    if not isinstance(blocks, list):
        issues.append(Issue("ERROR", "TYPE_ERROR", loc, "math_blocks는 배열이어야 합니다."))
        return
    for idx, b in enumerate(blocks):
        bloc = f"{loc}[{idx}]"
        if not isinstance(b, dict):
            issues.append(Issue("ERROR", "TYPE_ERROR", bloc, "math_block은 객체여야 합니다."))
            continue
        if not _is_nonempty_str(b.get("latex")):
            issues.append(Issue("ERROR", "MISSING_FIELD", bloc, "math_block.latex가 비어 있습니다."))
        if not _is_nonempty_str(b.get("fallback_text")):
            issues.append(Issue("ERROR", "MISSING_FIELD", bloc, "math_block.fallback_text(괄호식 대안)가 비어 있습니다."))


def _validate_item_body(
    q_type: str,
    choices: Any,
    answer: Any,
    explanation: Any,
    calc_spec: Any,
    math_blocks: Any,
    loc: str,
    is_verified: bool,
    issues: list[Issue],
) -> None:
    _validate_math_blocks(math_blocks, f"{loc}.math_blocks", issues)

    if not isinstance(answer, dict):
        issues.append(Issue("ERROR", "MISSING_FIELD", f"{loc}.answer", "answer 객체가 필요합니다."))
        return
    if answer.get("grading_mode") not in VALID_GRADING_MODES:
        issues.append(Issue("ERROR", "INVALID_ENUM", f"{loc}.answer.grading_mode", f"잘못된 grading_mode: {answer.get('grading_mode')}"))

    if not isinstance(explanation, dict) or not _is_nonempty_str(explanation.get("core")):
        issues.append(Issue("ERROR", "MISSING_FIELD", f"{loc}.explanation.core", "해설 핵심 근거(explanation.core)가 비어 있습니다."))
    else:
        _validate_math_blocks(explanation.get("steps_latex"), f"{loc}.explanation.steps_latex", issues)

    if q_type == "mcq":
        if not isinstance(choices, list) or len(choices) < 4 or len(choices) > 5:
            issues.append(Issue("ERROR", "MCQ_CHOICES_INVALID", f"{loc}.choices", "객관식 choices는 4~5개여야 합니다."))
        else:
            seen_cids: set[str] = set()
            for idx, c in enumerate(choices):
                cloc = f"{loc}.choices[{idx}]"
                if not isinstance(c, dict):
                    issues.append(Issue("ERROR", "TYPE_ERROR", cloc, "선택지는 객체여야 합니다."))
                    continue
                cid = c.get("id")
                if not isinstance(cid, str) or not RE_CHOICE_ID.match(cid):
                    issues.append(Issue("ERROR", "INVALID_CHOICE_ID", cloc, f"선택지 id는 A~E여야 합니다: {cid}"))
                elif cid in seen_cids:
                    issues.append(Issue("ERROR", "DUPLICATE_CHOICE_ID", cloc, f"선택지 id 중복: {cid}"))
                else:
                    seen_cids.add(cid)
                if not _is_nonempty_str(c.get("text")):
                    issues.append(Issue("ERROR", "MISSING_FIELD", cloc, "선택지 text가 비어 있습니다."))

            correct_cid = answer.get("correct_choice_id")
            if correct_cid not in seen_cids:
                issues.append(
                    Issue(
                        "ERROR",
                        "INVALID_CORRECT_CHOICE",
                        f"{loc}.answer.correct_choice_id",
                        f"정답 ID('{correct_cid}')가 choices 목록에 없습니다.",
                    )
                )
            if is_verified and isinstance(explanation, dict):
                cnotes = explanation.get("choice_notes")
                if not isinstance(cnotes, dict) or not seen_cids.issubset(set(cnotes.keys())):
                    issues.append(
                        Issue(
                            "ERROR",
                            "MISSING_CHOICE_NOTES",
                            f"{loc}.explanation.choice_notes",
                            "verified 객관식 문항은 모든 보기(A~E)의 판정 해설(choice_notes)을 포함해야 합니다.",
                        )
                    )

    elif q_type in ("short", "essay"):
        if not _is_nonempty_str(answer.get("model_answer")):
            issues.append(Issue("ERROR", "MISSING_FIELD", f"{loc}.answer.model_answer", "단답/서술형 model_answer가 비어 있습니다."))
        kws = answer.get("required_keywords")
        if not isinstance(kws, list) or not kws or not all(_is_nonempty_str(k) for k in kws):
            issues.append(Issue("ERROR", "MISSING_FIELD", f"{loc}.answer.required_keywords", "직접 채점용 required_keywords가 1개 이상 필요합니다."))

    elif q_type == "calculation":
        if not _is_nonempty_str(answer.get("model_answer")):
            issues.append(Issue("ERROR", "MISSING_FIELD", f"{loc}.answer.model_answer", "계산형 model_answer가 비어 있습니다."))
        if isinstance(explanation, dict):
            steps = explanation.get("steps_latex")
            if not isinstance(steps, list) or not steps:
                issues.append(Issue("ERROR", "MISSING_STEPS", f"{loc}.explanation.steps_latex", "계산형은 steps_latex 단계별 수식 풀이가 필요합니다."))
        verify_calculation(calc_spec, answer, loc, is_verified, issues)


def validate_bank(
    data: dict[str, Any],
    similarity_threshold: float = 0.70,
    check_date: dt.date | None = None,
) -> list[Issue]:
    issues: list[Issue] = []
    today_kst = check_date or dt.datetime.now(KST).date()

    if not isinstance(data, dict):
        return [Issue("ERROR", "ROOT_TYPE", "$", "최상위 JSON은 객체여야 합니다.")]

    # 1. Top-level required fields
    required_root = (
        "schema_version",
        "manifest",
        "units",
        "passages",
        "questions",
        "tombstone_generation",
        "tombstones",
    )
    for key in required_root:
        if key not in data:
            issues.append(Issue("ERROR", "MISSING_FIELD", f"$.{key}", f"필수 최상위 필드 누락: {key}"))

    if data.get("schema_version") != SCHEMA_VERSION:
        issues.append(
            Issue(
                "ERROR",
                "SCHEMA_VERSION_MISMATCH",
                "$.schema_version",
                f"지원 스키마 버전은 '{SCHEMA_VERSION}'입니다 (현재: {data.get('schema_version')}).",
            )
        )

    # 2. Security check across all strings
    for spath, sval in _iter_strings(data, "$"):
        for pat in DANGEROUS_HTML_PATTERNS:
            if pat.search(sval):
                issues.append(Issue("ERROR", "UNSAFE_CONTENT", spath, f"허용되지 않는 HTML/스크립트 패턴 감지: {pat.pattern}"))

    # 3. Manifest
    manifest = data.get("manifest")
    if isinstance(manifest, dict):
        if not isinstance(manifest.get("pack_id"), str) or not RE_PACK_ID.match(manifest["pack_id"]):
            issues.append(Issue("ERROR", "INVALID_FORMAT", "$.manifest.pack_id", "pack_id 형식이 올바르지 않습니다."))
        if not isinstance(manifest.get("pack_version"), str) or not RE_SEMVER.match(manifest["pack_version"]):
            issues.append(Issue("ERROR", "INVALID_FORMAT", "$.manifest.pack_version", "pack_version은 SemVer(x.y.z)여야 합니다."))
        if not isinstance(manifest.get("min_app_version"), str) or not RE_SEMVER.match(manifest["min_app_version"]):
            issues.append(Issue("ERROR", "INVALID_FORMAT", "$.manifest.min_app_version", "min_app_version은 SemVer(x.y.z)여야 합니다."))
        if not _is_nonempty_str(manifest.get("title")):
            issues.append(Issue("ERROR", "MISSING_FIELD", "$.manifest.title", "manifest.title이 비어 있습니다."))
        if _parse_datetime(manifest.get("created_at", "")) is None:
            issues.append(Issue("ERROR", "INVALID_FORMAT", "$.manifest.created_at", "manifest.created_at은 ISO-8601 date-time이어야 합니다."))
        if not isinstance(manifest.get("is_sample"), bool):
            issues.append(Issue("ERROR", "TYPE_ERROR", "$.manifest.is_sample", "manifest.is_sample은 boolean이어야 합니다."))

    # 4. Units index
    unit_ids: set[str] = set()
    units = data.get("units")
    if isinstance(units, list):
        for idx, u in enumerate(units):
            uloc = f"$.units[{idx}]"
            if not isinstance(u, dict):
                issues.append(Issue("ERROR", "TYPE_ERROR", uloc, "unit은 객체여야 합니다."))
                continue
            uid = u.get("unit_id")
            if not isinstance(uid, str) or not RE_UNIT_ID.match(uid):
                issues.append(Issue("ERROR", "INVALID_FORMAT", uloc, f"유효하지 않은 unit_id: {uid}"))
            elif uid in unit_ids:
                issues.append(Issue("ERROR", "DUPLICATE_ID", uloc, f"unit_id 중복: {uid}"))
            else:
                unit_ids.add(uid)
            if u.get("exam_id") not in VALID_EXAMS:
                issues.append(Issue("ERROR", "INVALID_ENUM", uloc, f"유효하지 않은 exam_id: {u.get('exam_id')}"))
            if not _is_nonempty_str(u.get("title")):
                issues.append(Issue("ERROR", "MISSING_FIELD", uloc, "unit.title이 비어 있습니다."))

    # 5. Passages index
    passages_by_id: dict[str, dict[str, Any]] = {}
    passages = data.get("passages")
    if isinstance(passages, list):
        for idx, p in enumerate(passages):
            ploc = f"$.passages[{idx}]"
            if not isinstance(p, dict):
                issues.append(Issue("ERROR", "TYPE_ERROR", ploc, "passage는 객체여야 합니다."))
                continue
            pid = p.get("passage_id")
            if not isinstance(pid, str) or not RE_PASSAGE_ID.match(pid):
                issues.append(Issue("ERROR", "INVALID_FORMAT", ploc, f"유효하지 않은 passage_id: {pid}"))
            elif pid in passages_by_id:
                issues.append(Issue("ERROR", "DUPLICATE_ID", ploc, f"passage_id 중복: {pid}"))
            else:
                passages_by_id[pid] = p
            if p.get("exam_id") not in VALID_EXAMS:
                issues.append(Issue("ERROR", "INVALID_ENUM", ploc, f"유효하지 않은 passage.exam_id: {p.get('exam_id')}"))
            if not _is_nonempty_str(p.get("content")):
                issues.append(Issue("ERROR", "MISSING_FIELD", ploc, "passage.content가 비어 있습니다."))
            if p.get("rights_status") not in VALID_RIGHTS:
                issues.append(Issue("ERROR", "INVALID_ENUM", ploc, f"유효하지 않은 passage.rights_status: {p.get('rights_status')}"))
            _validate_media_list(p.get("media"), f"{ploc}.media", False, issues)
            _validate_math_blocks(p.get("math_blocks"), f"{ploc}.math_blocks", issues)

    # 6. Tombstones index
    tgen = data.get("tombstone_generation")
    if not isinstance(tgen, int) or isinstance(tgen, bool) or tgen < 0:
        issues.append(Issue("ERROR", "INVALID_TYPE", "$.tombstone_generation", "tombstone_generation은 0 이상 정수여야 합니다."))

    tombstone_keys: set[tuple[str, int]] = set()
    tombstones = data.get("tombstones")
    if isinstance(tombstones, list):
        for idx, t in enumerate(tombstones):
            tloc = f"$.tombstones[{idx}]"
            if not isinstance(t, dict):
                issues.append(Issue("ERROR", "TYPE_ERROR", tloc, "tombstone은 객체여야 합니다."))
                continue
            qid = t.get("question_id")
            rev = t.get("revision")
            if not isinstance(qid, str) or not RE_QUESTION_ID.match(qid):
                issues.append(Issue("ERROR", "INVALID_FORMAT", tloc, f"유효하지 않은 tombstone.question_id: {qid}"))
            if not isinstance(rev, int) or isinstance(rev, bool) or rev < 1:
                issues.append(Issue("ERROR", "INVALID_TYPE", tloc, f"유효하지 않은 tombstone.revision: {rev}"))
            if not _is_nonempty_str(t.get("reason")):
                issues.append(Issue("ERROR", "MISSING_FIELD", tloc, "tombstone.reason이 비어 있습니다."))
            if not isinstance(t.get("invalidated_for_stats"), bool):
                issues.append(Issue("ERROR", "TYPE_ERROR", tloc, "tombstone.invalidated_for_stats는 boolean이어야 합니다."))
            if _parse_datetime(t.get("revoked_at", "")) is None:
                issues.append(Issue("ERROR", "INVALID_FORMAT", tloc, "tombstone.revoked_at은 ISO-8601 date-time이어야 합니다."))
            if isinstance(qid, str) and isinstance(rev, int):
                key = (qid, rev)
                if key in tombstone_keys:
                    issues.append(Issue("ERROR", "DUPLICATE_TOMBSTONE", tloc, f"중지 목록 중복: {qid} rev.{rev}"))
                tombstone_keys.add(key)

    # 7. Questions validation
    questions = data.get("questions")
    if not isinstance(questions, list):
        issues.append(Issue("ERROR", "TYPE_ERROR", "$.questions", "questions는 배열이어야 합니다."))
        return issues

    seen_qids: set[str] = set()
    seen_past_keys: dict[tuple[str, int, int], str] = {}
    sim_groups_verified: dict[str, list[str]] = {}
    q_features: list[tuple[str, set[str]]] = []

    for idx, q in enumerate(questions):
        qloc = f"$.questions[{idx}]"
        if not isinstance(q, dict):
            issues.append(Issue("ERROR", "TYPE_ERROR", qloc, "question은 객체여야 합니다."))
            continue

        qid = q.get("id")
        if not isinstance(qid, str) or not RE_QUESTION_ID.match(qid):
            issues.append(Issue("ERROR", "INVALID_ID", qloc, f"영구 ID 형식 오류(예: H-000001): {qid}"))
            qlabel = f"idx={idx}"
        else:
            qlabel = qid
            if qid in seen_qids:
                issues.append(Issue("ERROR", "DUPLICATE_ID", qloc, f"문항 ID 중복: {qid}"))
            seen_qids.add(qid)

        qloc = f"$.questions[{idx}]({qlabel})"

        rev = q.get("revision")
        if not isinstance(rev, int) or isinstance(rev, bool) or rev < 1:
            issues.append(Issue("ERROR", "INVALID_REVISION", qloc, f"revision은 1 이상 정수여야 합니다: {rev}"))

        status = q.get("status")
        if status not in VALID_STATUSES:
            issues.append(Issue("ERROR", "INVALID_ENUM", qloc, f"유효하지 않은 status: {status}"))
        is_verified = status == "verified"

        # Tombstone resurrection guard
        if isinstance(qid, str) and isinstance(rev, int) and (qid, rev) in tombstone_keys:
            if status != "deprecated":
                issues.append(
                    Issue(
                        "ERROR",
                        "TOMBSTONE_RESURRECTION",
                        qloc,
                        f"중지 목록(tombstones)에 등록된 판({qid} rev.{rev})이 '{status}' 상태로 활성 존재합니다.",
                    )
                )

        if q.get("exam_id") not in VALID_EXAMS:
            issues.append(Issue("ERROR", "INVALID_ENUM", qloc, f"유효하지 않은 exam_id: {q.get('exam_id')}"))

        uid = q.get("unit_id")
        if not _is_nonempty_str(uid):
            issues.append(Issue("ERROR", "MISSING_FIELD", qloc, "unit_id가 비어 있습니다."))
        elif unit_ids and uid not in unit_ids:
            issues.append(Issue("ERROR", "BROKEN_REF", qloc, f"units에 존재하지 않는 unit_id 참조: '{uid}'"))

        if not _is_nonempty_str(q.get("learning_objective")):
            issues.append(Issue("ERROR", "MISSING_FIELD", qloc, "learning_objective가 비어 있습니다."))

        sim_gid = q.get("similarity_group_id")
        if not _is_nonempty_str(sim_gid):
            issues.append(Issue("ERROR", "MISSING_FIELD", qloc, "similarity_group_id가 비어 있습니다."))
        elif is_verified and isinstance(qid, str):
            sim_groups_verified.setdefault(sim_gid, []).append(qid)

        q_type = q.get("question_type")
        if q_type not in VALID_QUESTION_TYPES:
            issues.append(Issue("ERROR", "INVALID_ENUM", qloc, f"유효하지 않은 question_type: {q_type}"))

        diff = q.get("difficulty")
        if not isinstance(diff, int) or isinstance(diff, bool) or diff not in (1, 2, 3):
            issues.append(Issue("ERROR", "INVALID_VALUE", qloc, f"difficulty는 1~3 정수여야 합니다: {diff}"))

        prio = q.get("priority")
        if prio is not None and prio not in VALID_PRIORITIES:
            issues.append(Issue("ERROR", "INVALID_ENUM", f"{qloc}.priority", f"유효하지 않은 priority(core|advanced): {prio}"))

        q_cids = q.get("concept_ids")
        if q_cids is not None:
            if not isinstance(q_cids, list) or not all(_is_nonempty_str(c) for c in q_cids):
                issues.append(Issue("ERROR", "INVALID_TYPE", f"{qloc}.concept_ids", "concept_ids는 비어 있지 않은 문자열 배열이어야 합니다."))

        src_type = q.get("source_type")
        if src_type not in VALID_SOURCE_TYPES:
            issues.append(Issue("ERROR", "INVALID_ENUM", qloc, f"유효하지 않은 source_type: {src_type}"))

        past_meta = q.get("past_exam")
        if src_type == "official_past":
            if not isinstance(past_meta, dict):
                issues.append(
                    Issue(
                        "ERROR",
                        "PAST_EXAM_META_MISSING",
                        f"{qloc}.past_exam",
                        "official_past 문항은 past_exam(exam_round, question_number) 메타데이터가 필요합니다.",
                    )
                )
            else:
                er = past_meta.get("exam_round")
                qn = past_meta.get("question_number")
                ed = past_meta.get("exam_date")
                if not isinstance(er, int) or isinstance(er, bool) or er < 1:
                    issues.append(Issue("ERROR", "INVALID_PAST_ROUND", f"{qloc}.past_exam.exam_round", f"exam_round는 1 이상 정수여야 합니다: {er}"))
                if not isinstance(qn, int) or isinstance(qn, bool) or qn < 1:
                    issues.append(Issue("ERROR", "INVALID_PAST_NUMBER", f"{qloc}.past_exam.question_number", f"question_number는 1 이상 정수여야 합니다: {qn}"))
                if ed is not None and _parse_date(ed) is None:
                    issues.append(Issue("ERROR", "INVALID_DATE", f"{qloc}.past_exam.exam_date", f"exam_date는 YYYY-MM-DD여야 합니다: {ed}"))
                if (
                    isinstance(q.get("exam_id"), str)
                    and isinstance(er, int)
                    and not isinstance(er, bool)
                    and er >= 1
                    and isinstance(qn, int)
                    and not isinstance(qn, bool)
                    and qn >= 1
                ):
                    pkey = (q["exam_id"], er, qn)
                    if pkey in seen_past_keys:
                        issues.append(
                            Issue(
                                "ERROR",
                                "DUPLICATE_PAST_EXAM_NUMBER",
                                f"{qloc}.past_exam",
                                f"같은 회차의 같은 문항 번호 중복: {q['exam_id']} 제{er}회 {qn}번 (기존: {seen_past_keys[pkey]})",
                            )
                        )
                    else:
                        seen_past_keys[pkey] = qlabel
        elif past_meta is not None:
            issues.append(
                Issue(
                    "ERROR",
                    "PAST_EXAM_META_UNEXPECTED",
                    f"{qloc}.past_exam",
                    f"source_type='{src_type}' 문항에는 past_exam 메타데이터를 넣을 수 없습니다 (official_past 전용).",
                )
            )

        if not _is_nonempty_str(q.get("stem")):
            issues.append(Issue("ERROR", "MISSING_FIELD", qloc, "stem(문항 본문)이 비어 있습니다."))

        # Passage cross-reference check (PRD_AUDIT §2)
        pid = q.get("passage_id")
        if pid is not None:
            if pid not in passages_by_id:
                issues.append(Issue("ERROR", "BROKEN_PASSAGE_REF", qloc, f"passages[]에 존재하지 않는 passage_id 참조: '{pid}'"))
            else:
                p_obj = passages_by_id[pid]
                if is_verified and p_obj.get("rights_status") in ("unverified", "restricted"):
                    issues.append(
                        Issue(
                            "ERROR",
                            "PASSAGE_RIGHTS_BLOCKED",
                            qloc,
                            f"verified 문항이 권리 미확인/제한 지문('{pid}', {p_obj.get('rights_status')})을 참조합니다.",
                        )
                    )
                if is_verified:
                    for p_spath, p_sval in _iter_strings(p_obj, f"passage({pid})"):
                        for marker in FORBIDDEN_VERIFIED_MARKERS:
                            if marker in p_sval:
                                issues.append(
                                    Issue(
                                        "ERROR",
                                        "VERIFIED_PLACEHOLDER_REMAINING",
                                        qloc,
                                        f"참조 지문({p_spath})에 금지 문구 '{marker}'가 남아 있습니다.",
                                    )
                                )

        _validate_media_list(q.get("media"), f"{qloc}.media", is_verified, issues)

        # Body & Sub-questions validation
        has_calc_anywhere = q_type == "calculation"
        if q_type == "composite":
            _validate_math_blocks(q.get("math_blocks"), f"{qloc}.math_blocks", issues)
            subs = q.get("sub_questions")
            if not isinstance(subs, list) or not subs:
                issues.append(Issue("ERROR", "MISSING_SUB_QUESTIONS", qloc, "composite 문항은 sub_questions가 1개 이상 필요합니다."))
            else:
                seen_sids: set[str] = set()
                for sidx, sq in enumerate(subs):
                    sloc = f"{qloc}.sub_questions[{sidx}]"
                    if not isinstance(sq, dict):
                        issues.append(Issue("ERROR", "TYPE_ERROR", sloc, "sub_question은 객체여야 합니다."))
                        continue
                    sid = sq.get("sub_id")
                    if not isinstance(sid, str) or not RE_SUB_ID.match(sid):
                        issues.append(Issue("ERROR", "INVALID_SUB_ID", sloc, f"유효하지 않은 sub_id: {sid}"))
                    elif sid in seen_sids:
                        issues.append(Issue("ERROR", "DUPLICATE_SUB_ID", sloc, f"소문항 sub_id 중복: {sid}"))
                    else:
                        seen_sids.add(sid)
                    sq_type = sq.get("question_type")
                    if sq_type not in VALID_SUB_TYPES:
                        issues.append(Issue("ERROR", "INVALID_ENUM", sloc, f"유효하지 않은 sub_question.question_type: {sq_type}"))
                        continue
                    if sq_type == "calculation":
                        has_calc_anywhere = True
                    if not _is_nonempty_str(sq.get("stem")):
                        issues.append(Issue("ERROR", "MISSING_FIELD", sloc, "소문항 stem이 비어 있습니다."))
                    _validate_item_body(
                        sq_type,
                        sq.get("choices"),
                        sq.get("answer"),
                        sq.get("explanation"),
                        sq.get("calculation_spec"),
                        sq.get("math_blocks"),
                        sloc,
                        is_verified,
                        issues,
                    )
            # Parent explanation.core still required for composite summary
            exp = q.get("explanation")
            if not isinstance(exp, dict) or not _is_nonempty_str(exp.get("core")):
                issues.append(Issue("ERROR", "MISSING_FIELD", f"{qloc}.explanation.core", "composite 문항의 종합 해설 핵심(explanation.core)이 필요합니다."))
        elif q_type in VALID_SUB_TYPES:
            _validate_item_body(
                q_type,
                q.get("choices"),
                q.get("answer"),
                q.get("explanation"),
                q.get("calculation_spec"),
                q.get("math_blocks"),
                qloc,
                is_verified,
                issues,
            )

        # References validation
        refs = q.get("references")
        if not isinstance(refs, list):
            issues.append(Issue("ERROR", "TYPE_ERROR", f"{qloc}.references", "references는 배열이어야 합니다."))
        else:
            if is_verified and len(refs) == 0:
                issues.append(Issue("ERROR", "VERIFIED_NO_REFERENCES", qloc, "status가 verified인데 출처(references)가 비어 있습니다."))
            for ridx, ref in enumerate(refs):
                rloc = f"{qloc}.references[{ridx}]"
                if not isinstance(ref, dict):
                    issues.append(Issue("ERROR", "TYPE_ERROR", rloc, "reference는 객체여야 합니다."))
                    continue
                for rk in ("ref_id", "org", "doc_title", "url_or_biblio", "section_or_page"):
                    if not _is_nonempty_str(ref.get(rk)):
                        issues.append(Issue("ERROR", "MISSING_FIELD", rloc, f"reference.{rk}가 비어 있습니다."))
                if _parse_date(ref.get("checked_at", "")) is None:
                    issues.append(Issue("ERROR", "INVALID_DATE", rloc, "reference.checked_at은 YYYY-MM-DD여야 합니다."))
                flevel = ref.get("fact_check_level")
                rstatus = ref.get("rights_status")
                if flevel not in VALID_FACT_LEVELS:
                    issues.append(Issue("ERROR", "INVALID_ENUM", rloc, f"유효하지 않은 fact_check_level: {flevel}"))
                if rstatus not in VALID_RIGHTS:
                    issues.append(Issue("ERROR", "INVALID_ENUM", rloc, f"유효하지 않은 rights_status: {rstatus}"))
                if is_verified:
                    if flevel != "confirmed":
                        issues.append(
                            Issue(
                                "ERROR",
                                "VERIFIED_SOURCE_UNCONFIRMED",
                                rloc,
                                f"verified 문항의 출처 fact_check_level은 'confirmed'여야 합니다 (현재: {flevel}).",
                            )
                        )
                    if rstatus in ("unverified", "restricted"):
                        issues.append(
                            Issue(
                                "ERROR",
                                "VERIFIED_RIGHTS_BLOCKED",
                                rloc,
                                f"verified 문항의 출처 rights_status가 허용 불가 상태입니다: {rstatus}",
                            )
                        )

        # Validity & KST 00:00 expiry boundary check (PRD_AUDIT §1, §2, §3.3)
        val = q.get("validity")
        if not isinstance(val, dict):
            issues.append(Issue("ERROR", "MISSING_FIELD", f"{qloc}.validity", "validity 객체가 필요합니다."))
        else:
            if not _is_nonempty_str(val.get("standard_version")):
                issues.append(Issue("ERROR", "MISSING_FIELD", f"{qloc}.validity.standard_version", "standard_version이 비어 있습니다."))
            exp_type = val.get("law_expiry_type")
            exp_date_raw = val.get("law_expiry_date")
            due_date_raw = val.get("review_due_date")

            if exp_type not in VALID_EXPIRY_TYPES:
                issues.append(Issue("ERROR", "INVALID_ENUM", f"{qloc}.validity.law_expiry_type", f"유효하지 않은 law_expiry_type: {exp_type}"))
            elif exp_type == "unconfirmed" and is_verified:
                issues.append(
                    Issue(
                        "ERROR",
                        "VERIFIED_EXPIRY_UNCONFIRMED",
                        f"{qloc}.validity",
                        "law_expiry_type이 'unconfirmed'인 문항은 verified로 승인할 수 없습니다.",
                    )
                )
            elif exp_type == "fixed_date":
                exp_date = _parse_date(exp_date_raw)
                if exp_date is None:
                    issues.append(Issue("ERROR", "INVALID_DATE", f"{qloc}.validity.law_expiry_date", "fixed_date는 YYYY-MM-DD 형식의 law_expiry_date가 필수입니다."))
                elif is_verified and today_kst >= exp_date:
                    issues.append(
                        Issue(
                            "WARNING",
                            "LAW_EXPIRED_LOCK",
                            f"{qloc}.validity",
                            f"법령 만료일({exp_date}) KST 00:00 경계에 도달하여 출제 잠금 대상입니다 (기준일: {today_kst}).",
                        )
                    )
            elif exp_type in ("no_expiry", "unconfirmed") and exp_date_raw is not None:
                issues.append(Issue("ERROR", "INVALID_VALUE", f"{qloc}.validity.law_expiry_date", f"law_expiry_type이 '{exp_type}'이면 law_expiry_date는 null이어야 합니다."))

            due_date = _parse_date(due_date_raw)
            if due_date is None:
                issues.append(Issue("ERROR", "INVALID_DATE", f"{qloc}.validity.review_due_date", "review_due_date는 YYYY-MM-DD여야 합니다."))
            elif is_verified and today_kst >= due_date:
                issues.append(
                    Issue(
                        "WARNING",
                        "REVIEW_DUE_LOCK",
                        f"{qloc}.validity",
                        f"재검토 기한({due_date}) KST 00:00 경계에 도달하여 출제 잠금 대상입니다 (기준일: {today_kst}).",
                    )
                )

        # Verification gate (PRD_AUDIT §2)
        ver = q.get("verification")
        if not isinstance(ver, dict):
            issues.append(Issue("ERROR", "MISSING_FIELD", f"{qloc}.verification", "verification 객체가 필요합니다."))
        else:
            author = ver.get("author_ai")
            reviewer = ver.get("reviewer_ai")
            if author not in VALID_AI_ACTORS:
                issues.append(Issue("ERROR", "INVALID_ENUM", f"{qloc}.verification.author_ai", f"잘못된 author_ai: {author}"))
            if reviewer is not None and reviewer not in VALID_AI_ACTORS:
                issues.append(Issue("ERROR", "INVALID_ENUM", f"{qloc}.verification.reviewer_ai", f"잘못된 reviewer_ai: {reviewer}"))
            if ver.get("calc_verified_by") not in VALID_CALC_VERIFIERS:
                issues.append(Issue("ERROR", "INVALID_ENUM", f"{qloc}.verification.calc_verified_by", f"잘못된 calc_verified_by: {ver.get('calc_verified_by')}"))
            hist = ver.get("history")
            if not isinstance(hist, list) or not hist:
                issues.append(Issue("ERROR", "MISSING_FIELD", f"{qloc}.verification.history", "verification.history가 1건 이상 필요합니다."))
            else:
                for hidx, hitem in enumerate(hist):
                    hloc = f"{qloc}.verification.history[{hidx}]"
                    if not isinstance(hitem, dict) or hitem.get("action") not in VALID_HISTORY_ACTIONS:
                        issues.append(Issue("ERROR", "INVALID_HISTORY", hloc, "verification.history 항목 형식이 올바르지 않습니다."))

            if is_verified:
                if ver.get("human_checked") is not True:
                    issues.append(Issue("ERROR", "VERIFIED_NO_HUMAN_CHECK", f"{qloc}.verification.human_checked", "verified 문항은 human_checked가 true여야 합니다."))
                if _parse_datetime(ver.get("approved_at") or "") is None:
                    issues.append(Issue("ERROR", "VERIFIED_NO_APPROVED_AT", f"{qloc}.verification.approved_at", "verified 문항은 유효한 ISO-8601 approved_at이 필수입니다."))
                if ver.get("blind_review_done") is not True:
                    issues.append(Issue("ERROR", "VERIFIED_NO_BLIND_REVIEW", f"{qloc}.verification.blind_review_done", "verified 문항은 블라인드 독립 풀이(blind_review_done=true)가 필요합니다."))
                if ver.get("source_verified_by_human") is not True:
                    issues.append(Issue("ERROR", "VERIFIED_NO_SOURCE_CHECK", f"{qloc}.verification.source_verified_by_human", "verified 문항은 사용자 원문 대조(source_verified_by_human=true)가 필요합니다."))
                if reviewer is None or (author == reviewer and author != "human"):
                    issues.append(
                        Issue(
                            "ERROR",
                            "VERIFIED_SAME_AI",
                            f"{qloc}.verification",
                            f"verified 문항은 제작 AI({author})와 검증 AI({reviewer})가 분리되어야 합니다.",
                        )
                    )
                if has_calc_anywhere and ver.get("calc_verified_by") != "python_script":
                    issues.append(
                        Issue(
                            "ERROR",
                            "VERIFIED_CALC_NOT_RECORDED",
                            f"{qloc}.verification.calc_verified_by",
                            "계산형 포함 verified 문항은 calc_verified_by가 'python_script'여야 합니다.",
                        )
                    )

        # Forbidden placeholder scan for verified questions
        if is_verified:
            for spath, sval in _iter_strings(q, qloc):
                for marker in FORBIDDEN_VERIFIED_MARKERS:
                    if marker in sval:
                        issues.append(
                            Issue(
                                "ERROR",
                                "VERIFIED_PLACEHOLDER_REMAINING",
                                spath,
                                f"status가 verified인데 금지 문구 '{marker}'가 남아 있습니다.",
                            )
                        )

        # Collect similarity features
        q_features.append((qlabel, _text_features(_question_text_for_similarity(q))))

    # 8. Similarity group duplicate warning
    for sgid, qids in sim_groups_verified.items():
        if len(qids) > 1:
            issues.append(
                Issue(
                    "WARNING",
                    "DUPLICATE_SIMILARITY_GROUP",
                    "$.questions",
                    f"동일 similarity_group_id('{sgid}')에 verified 문항이 {len(qids)}건 존재합니다: {', '.join(qids)} (목표 수량·단일 세션 중복 집계 주의).",
                )
            )

    # 9. Text similarity duplicate warning
    for i in range(len(q_features)):
        id_a, feat_a = q_features[i]
        for j in range(i + 1, len(q_features)):
            id_b, feat_b = q_features[j]
            sim = _jaccard(feat_a, feat_b)
            if sim >= similarity_threshold:
                issues.append(
                    Issue(
                        "WARNING",
                        "SIMILAR_TEXT_DUPLICATE",
                        "$.questions",
                        f"유사 문항 경고: {id_a} ↔ {id_b} 텍스트 유사도 {sim * 100:.1f}% (임계값 {similarity_threshold * 100:.0f}%).",
                    )
                )

    return issues


# ---------------------------------------------------------------------------
# Blind Verification Exporter (*_blind.json)
# ---------------------------------------------------------------------------

def _assert_no_blind_leak(obj: Any, path: str = "$") -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in BLIND_FORBIDDEN_KEYS:
                raise RuntimeError(f"블라인드 추출 안전 점검 실패: 금지 키 '{k}' 발견 ({path}.{k})")
            _assert_no_blind_leak(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            _assert_no_blind_leak(item, f"{path}[{idx}]")


def build_blind_payload(
    data: dict[str, Any],
    only_ids: set[str] | None = None,
) -> dict[str, Any]:
    passages_by_id = {
        p["passage_id"]: p
        for p in data.get("passages", [])
        if isinstance(p, dict) and "passage_id" in p
    }

    blind_items: list[dict[str, Any]] = []
    seq = 0
    for q in data.get("questions", []):
        if not isinstance(q, dict):
            continue
        if q.get("status") == "deprecated":
            continue
        if only_ids is not None and q.get("id") not in only_ids:
            continue
        seq += 1

        item: dict[str, Any] = {
            "blind_id": f"BLIND-{seq:04d}",
            "revision": q.get("revision"),
            "exam_id": q.get("exam_id"),
            "standard_version": (q.get("validity") or {}).get("standard_version"),
            "reference_due_date": (q.get("validity") or {}).get("review_due_date"),
            "question_type": q.get("question_type"),
            "stem": q.get("stem"),
        }

        if q.get("stimulus_box"):
            item["stimulus_box"] = q["stimulus_box"]

        pid = q.get("passage_id")
        if pid and pid in passages_by_id:
            p = passages_by_id[pid]
            item["passage"] = {
                "title": p.get("title"),
                "content": p.get("content"),
                "media": [
                    {"type": m.get("type"), "path": m.get("path"), "alt": m.get("alt"), "caption": m.get("caption")}
                    for m in (p.get("media") or [])
                    if isinstance(m, dict)
                ],
                "math_blocks": p.get("math_blocks") or [],
            }

        if q.get("choices"):
            item["choices"] = [
                {"id": c.get("id"), "text": c.get("text")}
                for c in q["choices"]
                if isinstance(c, dict)
            ]

        if q.get("media"):
            item["media"] = [
                {"type": m.get("type"), "path": m.get("path"), "alt": m.get("alt"), "caption": m.get("caption")}
                for m in q["media"]
                if isinstance(m, dict)
            ]

        if q.get("math_blocks"):
            item["math_blocks"] = q["math_blocks"]

        if q.get("sub_questions"):
            stripped_subs = []
            for sq in q["sub_questions"]:
                if not isinstance(sq, dict):
                    continue
                s_item: dict[str, Any] = {
                    "sub_id": sq.get("sub_id"),
                    "order": sq.get("order"),
                    "question_type": sq.get("question_type"),
                    "stem": sq.get("stem"),
                }
                if sq.get("choices"):
                    s_item["choices"] = [
                        {"id": c.get("id"), "text": c.get("text")}
                        for c in sq["choices"]
                        if isinstance(c, dict)
                    ]
                if sq.get("math_blocks"):
                    s_item["math_blocks"] = sq["math_blocks"]
                stripped_subs.append(s_item)
            item["sub_questions"] = stripped_subs

        blind_items.append(item)

    payload = {
        "blind_export_version": "1.0.0",
        "exported_at_kst": dt.datetime.now(KST).isoformat(timespec="seconds"),
        "instructions": (
            "정답과 해설이 제거된 블라인드 독립 풀이 파일입니다. "
            "각 문항의 독립 답안, 보기별 판단 요약, 가능한 대안 답, 조건 누락 여부, 확인한 공식 근거 위치를 기록하세요. "
            "확인하지 못한 근거는 반드시 '미확인'으로 남기세요."
        ),
        "item_count": len(blind_items),
        "items": blind_items,
    }
    _assert_no_blind_leak(payload)
    return payload


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="합격노트(StudyNote) 문제은행 JSON 검증 및 블라인드 파일 추출 도구"
    )
    parser.add_argument("input_file", type=Path, help="검증할 문제은행 JSON 파일 경로")
    parser.add_argument(
        "--similarity-threshold",
        type=float,
        default=0.70,
        help="중복 유사도 경고 임계값 (기본값: 0.70)",
    )
    parser.add_argument(
        "--check-date",
        type=str,
        default=None,
        help="만료/재검토 경계 테스트용 KST 기준일 (YYYY-MM-DD)",
    )
    parser.add_argument(
        "--export-blind",
        action="store_true",
        help="입력 파일과 같은 폴더에 <파일명>_blind.json 자동 생성",
    )
    parser.add_argument(
        "--blind-out",
        type=Path,
        default=None,
        help="블라인드 JSON 저장 경로 직접 지정",
    )
    parser.add_argument(
        "--only-ids",
        type=str,
        default=None,
        help="블라인드 추출 시 포함할 문항 ID 목록(쉼표 구분, 예: H-000008)",
    )
    parser.add_argument(
        "--fail-on-expired",
        action="store_true",
        help="재검토일·법령 만료일 KST 00:00 경계 도달(REVIEW_DUE_LOCK/LAW_EXPIRED_LOCK)을 오류로 처리",
    )
    parser.add_argument(
        "--strict-warnings",
        action="store_true",
        help="경고(WARNING) 발생 시에도 종료 코드 1 반환",
    )

    args = parser.parse_args(argv)

    if not args.input_file.is_file():
        print(f"[ERROR] 파일을 찾을 수 없습니다: {args.input_file}", file=sys.stderr)
        return 1

    check_date: dt.date | None = None
    if args.check_date:
        check_date = _parse_date(args.check_date)
        if check_date is None:
            print(f"[ERROR] --check-date 형식이 올바르지 않습니다(YYYY-MM-DD): {args.check_date}", file=sys.stderr)
            return 1

    try:
        raw_text = args.input_file.read_text(encoding="utf-8")
        data = json.loads(raw_text)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[ERROR] JSON 읽기/파싱 실패: {exc}", file=sys.stderr)
        return 1

    issues = validate_bank(
        data,
        similarity_threshold=args.similarity_threshold,
        check_date=check_date,
    )
    if args.fail_on_expired:
        for issue in issues:
            if issue.code in ("REVIEW_DUE_LOCK", "LAW_EXPIRED_LOCK"):
                issue.severity = "ERROR"
    errors = [i for i in issues if i.severity == "ERROR"]
    warnings = [i for i in issues if i.severity == "WARNING"]

    q_list = data.get("questions") if isinstance(data, dict) else []
    q_count = len(q_list) if isinstance(q_list, list) else 0
    verified_count = sum(1 for q in (q_list or []) if isinstance(q, dict) and q.get("status") == "verified")
    tomb_count = len(data.get("tombstones", [])) if isinstance(data, dict) and isinstance(data.get("tombstones"), list) else 0

    print(f"=== StudyNote Validate Report: {args.input_file.name} ===")
    print(f"문항 수: {q_count} (verified: {verified_count}) | 누적 중지 목록: {tomb_count} (세대: {data.get('tombstone_generation')})")
    print(f"결과: ERROR {len(errors)}건 / WARNING {len(warnings)}건")

    for issue in errors + warnings:
        print(f"[{issue.severity}] ({issue.code}) {issue.location}: {issue.message}")

    blind_path: Path | None = None
    if args.blind_out is not None:
        blind_path = args.blind_out
    elif args.export_blind:
        blind_path = args.input_file.with_name(f"{args.input_file.stem}_blind.json")

    if blind_path is not None:
        if errors:
            print("[SKIP] ERROR가 존재하여 블라인드 파일 추출을 중단했습니다.", file=sys.stderr)
        else:
            only_ids: set[str] | None = None
            if args.only_ids:
                only_ids = {s.strip() for s in args.only_ids.split(",") if s.strip()}
                existing_ids = {
                    q.get("id") for q in (q_list or []) if isinstance(q, dict)
                }
                missing_ids = sorted(only_ids - existing_ids)
                if missing_ids:
                    print(f"[ERROR] --only-ids에 존재하지 않는 문항 ID가 있습니다: {', '.join(missing_ids)}", file=sys.stderr)
                    return 1
            blind_payload = build_blind_payload(data, only_ids=only_ids)
            blind_path.parent.mkdir(parents=True, exist_ok=True)
            blind_path.write_text(
                json.dumps(blind_payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            print(f"[OK] 블라인드 검증 파일 생성 완료 (문항 {blind_payload['item_count']}건, 정답·해설 제거 확인): {blind_path}")

    if errors:
        return 1
    if args.strict_warnings and warnings:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
