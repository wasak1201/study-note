#!/usr/bin/env python3
"""StudyNote (합격노트) Custom Memorization Notes PDF Exporter (PC Local).

Python 3.12 standard library only.
Converts an exported `studynote-mastery-notes-*.json` (모름·애매함 항목)
into a clean A4 PDF (via local Microsoft Edge / Google Chrome headless print)
or a print-ready single-layer HTML fallback, optionally enriched with verified
concepts from local `textbooks/<exam>/*.json`.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

FORBIDDEN_MARKERS = ("확인 필요", "TBD", "TODO", "임시 메모")

EXAM_TITLES = {
    "kh-advanced": "한국사능력검정시험 심화",
    "kbs-korean": "KBS한국어능력시험",
    "gas-practical": "가스기사 실기",
}

MASTERY_LABELS = {
    "unknown": ("모름", "#DC2626", "#FEE2E2"),
    "unsure": ("애매함", "#B45309", "#FEF3C7"),
}


def _find_headless_browser() -> Path | None:
    """Finds local Microsoft Edge or Google Chrome on Windows/macOS/Linux."""
    candidates: list[Path] = []
    if sys.platform == "win32":
        for env_key in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
            base = os.environ.get(env_key)
            if not base:
                continue
            b = Path(base)
            candidates.extend(
                [
                    b / "Microsoft" / "Edge" / "Application" / "msedge.exe",
                    b / "Google" / "Chrome" / "Application" / "chrome.exe",
                ]
            )
    for exe_name in ("msedge", "chrome", "google-chrome", "chromium", "chromium-browser"):
        found = shutil.which(exe_name)
        if found:
            candidates.append(Path(found))

    for p in candidates:
        if p.is_file():
            return p
    return None


def _load_verified_concepts(textbook_dirs: list[Path]) -> dict[str, dict[str, Any]]:
    """Loads verified + human_checked concepts keyed by concept_id."""
    concept_map: dict[str, dict[str, Any]] = {}
    files: list[Path] = []
    for p in textbook_dirs:
        if p.is_dir():
            files.extend(sorted(p.glob("*.json")))
        elif p.is_file():
            files.append(p)
    for fp in files:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        items = raw.get("concepts") if isinstance(raw, dict) and isinstance(raw.get("concepts"), list) else []
        for c in items:
            if not isinstance(c, dict):
                continue
            if c.get("status") != "verified" or c.get("human_checked") is not True:
                continue
            cid = c.get("concept_id")
            if isinstance(cid, str) and cid:
                concept_map[cid] = c
    return concept_map


def build_mastery_html(
    payload: dict[str, Any],
    concept_map: dict[str, dict[str, Any]] | None = None,
) -> str:
    """Builds a clean, single-text-layer A4 print HTML document."""
    items = payload.get("items") or []
    if not isinstance(items, list):
        raise ValueError("JSON에 유효한 items 배열이 없습니다.")

    cmap = concept_map or {}
    exam_filter = payload.get("exam_filter")
    exam_title = EXAM_TITLES.get(exam_filter, "전체 자격증") if exam_filter else "전체 자격증"
    created_at = str(payload.get("created_at") or "")
    counts = payload.get("counts") or {}
    n_unknown = int(counts.get("unknown", sum(1 for i in items if i.get("mastery") == "unknown")))
    n_unsure = int(counts.get("unsure", sum(1 for i in items if i.get("mastery") == "unsure")))

    cards_html: list[str] = []
    for idx, item in enumerate(items, start=1):
        mastery = str(item.get("mastery") or "unsure")
        m_label, m_fg, m_bg = MASTERY_LABELS.get(mastery, ("복습", "#3157E1", "#EBF2FF"))
        qid = str(item.get("question_id") or "")
        exam_name = EXAM_TITLES.get(str(item.get("exam_id") or ""), str(item.get("exam_id") or ""))
        stem = str(item.get("stem") or "")
        exp_core = str(item.get("explanation_core") or "")
        mem_tip = str(item.get("memory_tip") or "")
        cids = [str(c) for c in (item.get("concept_ids") or []) if isinstance(c, str)]

        linked_blocks: list[str] = []
        for cid in cids:
            c = cmap.get(cid)
            if not c:
                continue
            summary = str(c.get("short_summary") or "")
            c_tips = [str(t) for t in (c.get("memory_tips") or []) if isinstance(t, str)]
            tips_line = f"<div class='c-tip'>암기 팁: {html.escape(' · '.join(c_tips))}</div>" if c_tips else ""
            linked_blocks.append(
                f"<div class='linked-concept'>"
                f"<div class='c-title'>연계 개념 · {html.escape(str(c.get('title') or cid))}</div>"
                f"<div class='c-summary'>{html.escape(summary)}</div>"
                f"{tips_line}"
                f"</div>"
            )

        tip_html = (
            f"<div class='tip-box'><strong>암기 포인트:</strong> {html.escape(mem_tip)}</div>"
            if mem_tip
            else ""
        )
        cards_html.append(
            f"<article class='note-card'>"
            f"<div class='card-top'>"
            f"<span class='badge' style='color:{m_fg};background:{m_bg};'>{html.escape(m_label)}</span>"
            f"<span class='meta'>{idx}. {html.escape(qid)} · {html.escape(exam_name)}</span>"
            f"</div>"
            f"<h2 class='stem'>{html.escape(stem)}</h2>"
            f"<div class='core'><strong>핵심 근거:</strong> {html.escape(exp_core)}</div>"
            f"{tip_html}"
            f"{''.join(linked_blocks)}"
            f"</article>"
        )

    body_content = (
        "\n".join(cards_html)
        if cards_html
        else "<p class='empty'>내보낼 '모름' 또는 '애매함' 항목이 없습니다.</p>"
    )

    doc = f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>합격노트 맞춤 암기노트 — {html.escape(exam_title)}</title>
  <style>
    @page {{ size: A4; margin: 14mm; }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif;
      color: #191F28;
      background: #FFFFFF;
      font-size: 10.5pt;
      line-height: 1.55;
    }}
    .doc-header {{
      border-bottom: 2px solid #191F28;
      padding-bottom: 8px;
      margin-bottom: 14px;
    }}
    .doc-header h1 {{
      margin: 0 0 4px;
      font-size: 16pt;
      letter-spacing: -0.02em;
    }}
    .doc-sub {{
      font-size: 9pt;
      color: #4E5968;
    }}
    .note-card {{
      border: 1px solid #D9DFE7;
      border-radius: 10px;
      padding: 11px 13px;
      margin-bottom: 10px;
      break-inside: avoid;
      page-break-inside: avoid;
    }}
    .card-top {{
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }}
    .badge {{
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 8.5pt;
      font-weight: 700;
    }}
    .meta {{
      font-size: 8.5pt;
      color: #6B7684;
      font-weight: 600;
    }}
    .stem {{
      margin: 0 0 6px;
      font-size: 11pt;
      font-weight: 700;
    }}
    .core {{
      font-size: 9.8pt;
      margin-bottom: 5px;
    }}
    .tip-box {{
      background: #F4F7FF;
      border-left: 3px solid #3157E1;
      padding: 6px 9px;
      border-radius: 6px;
      font-size: 9.4pt;
      margin-top: 6px;
    }}
    .linked-concept {{
      margin-top: 7px;
      padding-top: 6px;
      border-top: 1px dashed #D9DFE7;
      font-size: 9.2pt;
      color: #333D4B;
    }}
    .c-title {{ font-weight: 700; color: #3157E1; margin-bottom: 2px; }}
    .c-tip {{ color: #4E5968; margin-top: 2px; }}
    .empty {{ color: #6B7684; padding: 16px 0; }}
  </style>
</head>
<body>
  <header class="doc-header">
    <h1>합격노트 맞춤 암기노트 ({html.escape(exam_title)})</h1>
    <div class="doc-sub">생성 시각: {html.escape(created_at)} · 모름 {n_unknown}건 · 애매함 {n_unsure}건 · 총 {len(items)}건 (개인 학습 전용)</div>
  </header>
  <main>
    {body_content}
  </main>
</body>
</html>
"""
    for marker in FORBIDDEN_MARKERS:
        if marker in doc:
            raise ValueError(f"PDF 출력 원고에 금지 표기('{marker}')가 포함되어 있어 중단합니다.")
    return doc


def export_mastery_pdf(
    input_json: Path,
    output_path: Path,
    textbook_dirs: list[Path] | None = None,
) -> dict[str, Any]:
    payload = json.loads(input_json.read_text(encoding="utf-8"))
    concept_map = _load_verified_concepts(textbook_dirs or [])
    html_doc = build_mastery_html(payload, concept_map=concept_map)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    if output_path.suffix.lower() == ".html":
        output_path.write_text(html_doc, encoding="utf-8")
        return {"output": str(output_path), "format": "html", "item_count": len(payload.get("items") or [])}

    browser = _find_headless_browser()
    if browser is None:
        fallback_html = output_path.with_suffix(".html")
        fallback_html.write_text(html_doc, encoding="utf-8")
        return {
            "output": str(fallback_html),
            "format": "html_fallback",
            "item_count": len(payload.get("items") or []),
            "note": "로컬 Edge/Chrome을 찾지 못해 인쇄용 HTML로 저장했습니다. 브라우저에서 열어 Ctrl+P → PDF 저장을 이용해 주세요.",
        }

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_html = Path(tmpdir) / "mastery_notes.html"
        tmp_html.write_text(html_doc, encoding="utf-8")
        cmd = [
            str(browser),
            "--headless=new",
            "--disable-gpu",
            "--no-pdf-header-footer",
            f"--print-to-pdf={output_path.resolve()}",
            tmp_html.resolve().as_uri(),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if proc.returncode != 0 or not output_path.is_file() or output_path.stat().st_size == 0:
            # Retry legacy --headless flag for older Chromium builds
            cmd_legacy = [
                str(browser),
                "--headless",
                "--disable-gpu",
                f"--print-to-pdf={output_path.resolve()}",
                tmp_html.resolve().as_uri(),
            ]
            proc2 = subprocess.run(cmd_legacy, capture_output=True, text=True, timeout=60)
            if proc2.returncode != 0 or not output_path.is_file() or output_path.stat().st_size == 0:
                fallback_html = output_path.with_suffix(".html")
                fallback_html.write_text(html_doc, encoding="utf-8")
                return {
                    "output": str(fallback_html),
                    "format": "html_fallback",
                    "item_count": len(payload.get("items") or []),
                    "note": f"헤드리스 PDF 변환 실패로 인쇄용 HTML을 저장했습니다: {(proc2.stderr or proc.stderr).strip()}",
                }

    return {
        "output": str(output_path),
        "format": "pdf",
        "browser": str(browser),
        "item_count": len(payload.get("items") or []),
        "bytes": output_path.stat().st_size,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="합격노트 맞춤 암기노트 JSON(studynote-mastery-notes-*.json)을 A4 PDF로 변환합니다."
    )
    parser.add_argument("input_json", type=Path, help="앱에서 내보낸 studynote-mastery-notes-*.json 파일 경로")
    parser.add_argument(
        "--textbook",
        action="append",
        type=Path,
        default=[],
        help="연계 개념 요약을 함께 실을 기본서 JSON 파일 또는 폴더 (예: textbooks/kh)",
    )
    parser.add_argument("-o", "--out", type=Path, default=None, help="출력 PDF 경로 (기본: 입력 파일명.pdf)")
    args = parser.parse_args(argv)

    if not args.input_json.is_file():
        print(f"[ERROR] 입력 JSON 파일을 찾을 수 없습니다: {args.input_json}", file=sys.stderr)
        return 1

    out_path = args.out or args.input_json.with_suffix(".pdf")
    try:
        res = export_mastery_pdf(args.input_json, out_path, textbook_dirs=args.textbook)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"[ERROR] 암기노트 PDF 생성 실패: {exc}", file=sys.stderr)
        return 1

    if res["format"] == "pdf":
        print(f"[OK] 맞춤 암기노트 PDF 생성 완료: {res['output']} ({res['item_count']}건, {res['bytes']} bytes)")
    else:
        print(f"[OK] 인쇄용 HTML 생성 완료: {res['output']} ({res['item_count']}건)")
        if res.get("note"):
            print(f"     안내: {res['note']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
