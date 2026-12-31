import {
  EXAM_SHORT_LABELS,
  escapeHtml,
  getActivePackIdsForExam,
  getCanonicalPartMeta,
  getKstDateString,
} from "./constants.js";
import { partitionQuestionsByGuard } from "./engine.js";
import { renderMathBlockHtml } from "./math_renderer.js";
import { isPersonalStandardZipPack } from "./guard.js";
import { inferStudyType } from "./pack_parser.js";

/**
 * Normalizes a concept_id into a readable Korean title when no explicit title is present.
 */
function deriveConceptTitle(conceptId, backingQuestions) {
  const first = backingQuestions[0];
  if (first?.learning_objective) {
    const cleaned = first.learning_objective
      .replace(/(을|를)?\s*(파악한다|구분한다|이해한다|비교한다|정리한다|확인한다|적용한다)\.?$/u, "")
      .trim();
    if (cleaned.length >= 4 && cleaned.length <= 52) {
      return cleaned;
    }
    if (cleaned.length > 52) {
      return cleaned.slice(0, 50) + "…";
    }
  }
  return conceptId;
}

/**
 * Extracts chronological year events from verified Korean History texts (core/detail/table).
 * Strictly derived from verified backing texts; never invents unverified dates.
 */
function extractHistoryTimeline(questions) {
  const events = [];
  const seen = new Set();
  const sentenceSplit = /[.。!?]\s+|\n+/;
  const yearPattern = /(\d{3,4})\s*년/g;

  for (const q of questions) {
    const texts = [q.explanation?.core || "", q.explanation?.detail || ""];
    for (const txt of texts) {
      const sentences = txt.split(sentenceSplit);
      for (const s of sentences) {
        const clean = s.trim();
        if (!clean || clean.length < 8) continue;
        const matches = [...clean.matchAll(yearPattern)];
        if (matches.length === 0) continue;
        const yearNum = Number(matches[0][1]);
        if (yearNum < 100 || yearNum > 2100) continue;
        const key = `${yearNum}::${clean.slice(0, 24)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        events.push({
          year: yearNum,
          yearLabel: `${yearNum}년`,
          summary: clean.length > 78 ? clean.slice(0, 76) + "…" : clean,
        });
      }
    }

    // Also inspect comparison_table rows for year markers (e.g., "1884년", "956년")
    const tbl = q.explanation?.comparison_table;
    if (tbl && Array.isArray(tbl.rows)) {
      for (const row of tbl.rows) {
        const joined = row.join(" · ");
        const m = /(\d{3,4})\s*년?/.exec(joined);
        if (!m) continue;
        const yearNum = Number(m[1]);
        if (yearNum < 300 || yearNum > 2050) continue;
        const summary = joined.length > 78 ? joined.slice(0, 76) + "…" : joined;
        const key = `${yearNum}::${summary.slice(0, 20)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        events.push({ year: yearNum, yearLabel: `${yearNum}년`, summary });
      }
    }
  }

  events.sort((a, b) => a.year - b.year);
  return events.slice(0, 6);
}

/**
 * Extracts structured Cause -> Event -> Result flow from verified Korean History texts.
 */
function extractHistoryFlow(q) {
  const core = String(q.explanation?.core || "").trim();
  const detail = String(q.explanation?.detail || "").trim();
  const tip = String(q.explanation?.memory_tip || "").trim();

  // Split core/detail into readable clauses
  const parts = core
    .split(/(?:이며,\s*|하고,\s*|하며,\s*|하여\s+|으로써\s+|결과\s+)/u)
    .map((p) => p.trim())
    .filter((p) => p.length >= 6);

  const detailSentences = detail
    .split(/[.。]\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);

  const cause =
    detailSentences[0] ||
    (parts[0] ? parts[0] : q.learning_objective || "핵심 역사적 배경");
  const event =
    parts[0] && parts[0] !== cause
      ? parts[0]
      : tip || (core.length > 72 ? core.slice(0, 70) + "…" : core);
  const result =
    parts[1] ||
    detailSentences[1] ||
    (tip && tip !== event ? tip : "주요 역사적 의의·결과 확인");

  return {
    cause: cause.length > 86 ? cause.slice(0, 84) + "…" : cause,
    event: event.length > 86 ? event.slice(0, 84) + "…" : event,
    result: result.length > 86 ? result.slice(0, 84) + "…" : result,
  };
}

/**
 * Extracts wrong (X) vs right (O) Korean expression pairs from verified KBS explanation fields.
 */
function extractKoreanPairs(questions) {
  const pairs = [];
  const seen = new Set();

  const pushPair = (wrong, right, note = "") => {
    const w = String(wrong || "").trim();
    const r = String(right || "").trim();
    if (!w || !r || w === r) return;
    const key = `${w}=>${r}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push({ wrong: w, right: r, note: String(note || "").trim() });
  };

  for (const q of questions) {
    // 1. From comparison_table if headers indicate wrong/right or expression comparison
    const tbl = q.explanation?.comparison_table;
    if (tbl && Array.isArray(tbl.headers) && Array.isArray(tbl.rows)) {
      const hJoined = tbl.headers.join(" ");
      if (/(오답|잘못|틀린|×|✕)/u.test(hJoined) && /(정답|올바|맞는|○)/u.test(hJoined)) {
        const wIdx = tbl.headers.findIndex((h) => /(오답|잘못|틀린|×|✕)/u.test(h));
        const rIdx = tbl.headers.findIndex((h) => /(정답|올바|맞는|○)/u.test(h));
        for (const row of tbl.rows) {
          if (wIdx >= 0 && rIdx >= 0) {
            pushPair(row[wIdx], row[rIdx], row.find((_, i) => i !== wIdx && i !== rIdx) || "");
          }
        }
      }
    }

    // 2. Pattern extraction: '표현1'(X) vs '표현2'(O) or '표현1' → '표현2'
    const textSources = [
      q.explanation?.core || "",
      q.explanation?.memory_tip || "",
      q.explanation?.pitfalls || "",
      ...Object.values(q.explanation?.choice_notes || {}),
    ];
    for (const txt of textSources) {
      // Pattern A: 'wrong'(X) / 'right'(O) or wrong(×) -> right(○)
      const p1 = /['‘"「]([^'’"」]{1,28})['’"」]\s*\([×xX✕]\)\s*[/→▶,·\s]+\s*['‘"「]([^'’"」]{1,28})['’"」]\s*\([○oO◯]\)/gu;
      for (const m of txt.matchAll(p1)) {
        pushPair(m[1], m[2]);
      }
      // Pattern B: 'wrong' -> 'right' (or →)
      const p2 = /['‘"「]([^'’"」]{1,28})['’"」]\s*(?:→|->|가 아니라|이 아니라|대신)\s*['‘"「]([^'’"」]{1,28})['’"」]/gu;
      for (const m of txt.matchAll(p2)) {
        pushPair(m[1], m[2]);
      }
      // Pattern C: "A(○), B(×)" or "A(×) / B(○)" without quotes
      const p3 = /([가-힣\s]{2,18})\([×✕xX]\)\s*[/,·→]\s*([가-힣\s]{2,18})\([○◯oO]\)/gu;
      for (const m of txt.matchAll(p3)) {
        pushPair(m[1], m[2]);
      }
      const p4 = /([가-힣\s]{2,18})\([○◯oO]\)\s*[/,·]\s*([가-힣\s]{2,18})\([×✕xX]\)/gu;
      for (const m of txt.matchAll(p4)) {
        pushPair(m[2], m[1]);
      }
    }
  }

  return pairs.slice(0, 5);
}

/**
 * Highlights character-level differences AND explicit whitespace markers (∨) between wrong & right expressions.
 * Does NOT rely on color alone: uses bold + boxed underline + explicit ∨ spacing symbol + ✕/○ badges.
 */
export function renderKoreanDiffHtml(wrongText, rightText) {
  const a = Array.from(String(wrongText || ""));
  const b = Array.from(String(rightText || ""));

  // Find longest common prefix and suffix to spotlight exact differing core
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const formatChars = (chars, isDiffSegment, isRight) =>
    chars
      .map((ch) => {
        if (ch === " ") {
          return `<span class="kdiff-space ${isDiffSegment ? "diff" : ""}" title="띄어쓰기">∨</span>`;
        }
        const safe = escapeHtml(ch);
        if (isDiffSegment) {
          return `<mark class="kdiff-mark ${isRight ? "ok" : "bad"}">${safe}</mark>`;
        }
        return safe;
      })
      .join("");

  const renderSide = (arr, isRight) => {
    const head = arr.slice(0, prefix);
    const mid = arr.slice(prefix, arr.length - suffix);
    const tail = arr.slice(arr.length - suffix);
    return (
      formatChars(head, false, isRight) +
      formatChars(mid, true, isRight) +
      formatChars(tail, false, isRight)
    );
  };

  return {
    wrongHtml: renderSide(a, false),
    rightHtml: renderSide(b, true),
  };
}

/**
 * Builds an offline numbered schematic SVG for Gas Practical calculation/process concepts
 * strictly from verified calculation_spec inputs & expected_unit (no unverified equipment claims).
 */
function buildGasDiagramSpec(questions) {
  let calcSpec = null;
  let mathBlocks = [];
  let stepsLatex = [];

  for (const q of questions) {
    if (q.calculation_spec && !calcSpec) calcSpec = q.calculation_spec;
    if (Array.isArray(q.math_blocks)) mathBlocks.push(...q.math_blocks);
    if (Array.isArray(q.explanation?.steps_latex)) stepsLatex.push(...q.explanation.steps_latex);
    for (const sq of q.sub_questions || []) {
      if (sq.calculation_spec && !calcSpec) calcSpec = sq.calculation_spec;
      if (Array.isArray(sq.math_blocks)) mathBlocks.push(...sq.math_blocks);
      if (Array.isArray(sq.explanation?.steps_latex)) stepsLatex.push(...sq.explanation.steps_latex);
    }
  }

  const symbolRows = [];
  const callouts = [];

  if (calcSpec && Array.isArray(calcSpec.inputs)) {
    const circled = ["①", "②", "③", "④", "⑤", "⑥"];
    calcSpec.inputs.forEach((inp, idx) => {
      const numBadge = circled[idx] || `(${idx + 1})`;
      symbolRows.push({
        badge: numBadge,
        symbol: inp.name,
        unit: inp.unit,
        sample: `${inp.value} ${inp.unit}`,
      });
      callouts.push({ badge: numBadge, label: `${inp.name} (${inp.unit})` });
    });
    const outBadge = circled[calcSpec.inputs.length] || `(${calcSpec.inputs.length + 1})`;
    symbolRows.push({
      badge: outBadge,
      symbol: "산출 결과",
      unit: calcSpec.expected_unit,
      sample: `허용오차 ±${calcSpec.tolerance_pct}%`,
    });
    callouts.push({ badge: outBadge, label: `출력 (${calcSpec.expected_unit})` });
  }

  let diagramSvg = null;
  let diagramAlt = "";
  if (callouts.length > 0) {
    const inputCalls = callouts.slice(0, Math.min(4, callouts.length - 1));
    const outputCall = callouts[callouts.length - 1];
    const inNodes = inputCalls
      .map((c, i) => {
        const y = 26 + i * 36;
        return `
          <rect x="14" y="${y}" width="118" height="28" rx="8" fill="#EDF3EF" stroke="#2D5A43" stroke-width="1.5"/>
          <text x="24" y="${y + 18}" font-size="11.5" font-weight="700" fill="#1F1F1D">${escapeHtml(c.badge)} ${escapeHtml(c.label)}</text>
          <line x1="132" y1="${y + 14}" x2="174" y2="86" stroke="#2D5A43" stroke-width="1.5" stroke-dasharray="3 2"/>
        `;
      })
      .join("");

    diagramSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 176" role="img" aria-label="가스 계산 변수 및 공정 도식">
        <rect x="0" y="0" width="360" height="176" rx="14" fill="#FAF8F3"/>
        ${inNodes}
        <rect x="174" y="48" width="84" height="76" rx="14" fill="#FFFFFF" stroke="#2D5A43" stroke-width="2"/>
        <text x="216" y="79" text-anchor="middle" font-size="11.5" font-weight="800" fill="#2D5A43">압력·상태</text>
        <text x="216" y="96" text-anchor="middle" font-size="11" font-weight="700" fill="#1F1F1D">변환 용기</text>
        <text x="216" y="112" text-anchor="middle" font-size="9.5" fill="#6B6862">${escapeHtml(calcSpec.formula_id)}</text>
        <line x1="258" y1="86" x2="278" y2="86" stroke="#B85336" stroke-width="2"/>
        <polygon points="278,81 286,86 278,91" fill="#B85336"/>
        <rect x="286" y="64" width="62" height="44" rx="10" fill="#FDF2EE" stroke="#B85336" stroke-width="1.8"/>
        <text x="317" y="83" text-anchor="middle" font-size="11" font-weight="800" fill="#B85336">${escapeHtml(outputCall.badge)}</text>
        <text x="317" y="99" text-anchor="middle" font-size="10.5" font-weight="700" fill="#1F1F1D">${escapeHtml(calcSpec.expected_unit)}</text>
      </svg>
    `.trim();
    diagramAlt = `번호가 달린 가스 계산 계통도: 입력 변수 ${inputCalls
      .map((c) => `${c.badge} ${c.label}`)
      .join(", ")}가 변환 공식(${calcSpec.formula_id})을 거쳐 ${outputCall.badge} ${outputCall.label}로 산출되는 흐름`;
  }

  return {
    symbolRows,
    diagramSvg,
    diagramAlt,
    mathBlocks,
    stepsLatex,
  };
}

/**
 * Builds the verified concept catalog STRICTLY from questions that currently pass the 9-gate Hard Guard.
 * If a backing question is tombstoned, reported, expired, unverified, or has unverified rights,
 * it is excluded here — automatically hiding retracted/unverified concepts from the Concept Book.
 */
export function buildVerifiedConceptCatalog(snapshot, todayKst = getKstDateString()) {
  const { eligible, blocked } = partitionQuestionsByGuard(snapshot, null, null, todayKst);
  const grouped = new Map();

  for (const q of eligible) {
    const mergedCids = Array.from(
      new Set([
        ...(Array.isArray(q.concept_ids) ? q.concept_ids : []),
        ...(Array.isArray(q.explanation?.concept_ids) ? q.explanation.concept_ids : []),
      ])
    );
    const cids = mergedCids.length > 0 ? mergedCids : [`CONCEPT-${q.id}`];

    for (const cid of cids) {
      if (!grouped.has(cid)) {
        grouped.set(cid, []);
      }
      grouped.get(cid).push(q);
    }
  }

  // Also accept verified concepts loaded from standalone textbook/full packs (concepts store)
  // and personal Standard Multi-Cert ZIP concepts (unless tombstoned or in an inactive legacy pack)
  const storedMap = snapshot.storedConceptMap || new Map();
  const packMap = snapshot.packMap || new Map((snapshot.packs || []).map((p) => [p.pack_id, p]));
  const activePackCache = new Map();
  const isStoredPackActive = (sc) => {
    if (!sc?._pack_id || !(snapshot.packs?.length > 0)) return true;
    const key = sc.exam_id || "__all__";
    if (!activePackCache.has(key)) {
      activePackCache.set(key, getActivePackIdsForExam(snapshot, sc.exam_id));
    }
    const set = activePackCache.get(key);
    return set.size === 0 || set.has(sc._pack_id);
  };

  const conceptIdsAll = new Set([...grouped.keys()]);
  for (const [cid, sc] of storedMap.entries()) {
    if (!sc) continue;
    if (!isStoredPackActive(sc)) continue;
    if (snapshot.tombstoneKeys?.has(`${cid}::${sc.revision || 1}`)) continue;
    const scPack = packMap.get(sc._pack_id);
    const isPersonalCertZip = isPersonalStandardZipPack(scPack);
    const isVerifiedStored =
      sc.status === "verified" &&
      (sc.verification?.human_checked === true || sc.human_checked === true) &&
      (sc.verification?.approved_at || sc.approved_at);
    if (isPersonalCertZip || isVerifiedStored) {
      conceptIdsAll.add(cid);
    }
  }

  const concepts = [];
  for (const conceptId of conceptIdsAll) {
    const qs = grouped.get(conceptId) || [];
    const sc = storedMap.get(conceptId) || null;
    const primary = qs[0] || null;
    if (!primary && !sc) continue;

    const examId = sc?.exam_id || primary.exam_id;
    const packObj = packMap.get(sc?._pack_id || primary?._pack_id || "");
    const studyType = inferStudyType(examId, packObj?.study_type);
    const unitId = sc?.unit_id || primary.unit_id;
    const unitMeta = snapshot.unitMap?.get(unitId);
    const canonPart = getCanonicalPartMeta(
      examId,
      unitId,
      sc?.part_label || unitMeta?.title || sc?.unit_title || unitId,
      sc?.part_order ?? unitMeta?.order ?? 99
    );
    const unitTitle = sc?.unit_title || canonPart.title;
    const unitOrder = sc?.unit_order ?? canonPart.order ?? 99;
    const partKey = canonPart.partKey;
    const partLabel = canonPart.title;
    const partOrder = canonPart.order;
    const rawChapterNum =
      Number.isInteger(sc?.chapter) && sc.chapter > 0
        ? sc.chapter
        : typeof sc?.chapter === "string" && /^\d+$/.test(sc.chapter.trim()) && Number(sc.chapter.trim()) > 0
        ? Number(sc.chapter.trim())
        : null;
    const derivedChapterCode = rawChapterNum !== null ? `ch${String(rawChapterNum).padStart(2, "0")}` : "";
    const chapterId =
      sc?.chapter_id || sc?.chapter_code || derivedChapterCode || sc?.unit_title || unitTitle || conceptId;
    const chapterTitle =
      sc?.chapter_title ||
      sc?.unit_title ||
      (rawChapterNum !== null ? `${rawChapterNum}. ${sc?.title || unitTitle}` : unitTitle);
    const chapterOrder = sc?.chapter_order ?? (rawChapterNum !== null ? rawChapterNum : unitOrder);
    const priority = sc?.priority || primary?.priority || "core";

    const title = sc?.title || deriveConceptTitle(conceptId, qs);
    const shortSummary = sc?.core_flow || sc?.summary || sc?.short_summary || primary?.explanation?.core || "";
    const dedupeTextList = (arr) => {
      const seen = new Set();
      const out = [];
      for (const item of arr) {
        const t = String(item || "").trim();
        if (!t || seen.has(t)) continue;
        seen.add(t);
        out.push(t);
      }
      return out;
    };
    const scBodyText = String(sc?.body || sc?.detail || "").trim();
    const details = scBodyText ? [scBodyText] : dedupeTextList(qs.map((q) => q.explanation?.detail));
    const scPitfallsText = String(sc?.pitfalls || "").trim();
    const pitfalls = scPitfallsText ? [scPitfallsText] : dedupeTextList(qs.map((q) => q.explanation?.pitfalls));
    const scMemoryTipText = String(sc?.memory_tip || "").trim();
    const memoryTips = scMemoryTipText ? [scMemoryTipText] : dedupeTextList(qs.map((q) => q.explanation?.memory_tip));
    const comparisonTable =
      sc?.comparison_table ||
      qs.find((q) => q.explanation?.comparison_table)?.explanation?.comparison_table ||
      null;

    // Deduplicate verified references
    const refMap = new Map();
    for (const r of sc?.references || []) {
      const key = `${r.org}::${r.doc_title}::${r.section_or_page}`;
      if (!refMap.has(key)) refMap.set(key, r);
    }
    for (const q of qs) {
      for (const r of q.references || []) {
        const key = `${r.org}::${r.doc_title}::${r.section_or_page}`;
        if (!refMap.has(key)) refMap.set(key, r);
      }
    }

    const pastQuestionIds = qs.filter((q) => q.source_type === "official_past").map((q) => q.id);
    const practiceQuestionIds = qs.filter((q) => q.source_type !== "official_past").map((q) => q.id);

    let visual = { kind: "summary" };
    if (studyType === "timeline_flow") {
      visual = {
        kind: "history",
        timeline: sc?.timeline || (qs.length > 0 ? extractHistoryTimeline(qs) : []),
        flow: sc?.flow || (primary ? extractHistoryFlow(primary) : null),
        comparisonTable,
      };
    } else if (studyType === "ox_compare") {
      visual = {
        kind: "korean",
        pairs: sc?.korean_pairs || sc?.ox_pairs || (qs.length > 0 ? extractKoreanPairs(qs) : []),
        comparisonTable,
      };
    } else if (studyType === "formula_spec") {
      const gasSpec =
        qs.length > 0
          ? buildGasDiagramSpec(qs)
          : { symbolRows: [], diagramSvg: null, diagramAlt: "", mathBlocks: sc?.math_blocks || [], stepsLatex: [] };
      const specBlanks = Array.isArray(sc?.spec_blanks)
        ? sc.spec_blanks
        : buildSpecBlanksFromConcept(sc, gasSpec);
      visual = {
        kind: "gas",
        ...gasSpec,
        specBlanks,
        comparisonTable,
      };
    }

    const hasTimelineOrFlow =
      visual.kind === "history" && (visual.timeline.length > 0 || Boolean(visual.flow));
    const hasFormulaOrUnit =
      visual.kind === "gas" &&
      (visual.symbolRows.length > 0 ||
        visual.mathBlocks.length > 0 ||
        visual.stepsLatex.length > 0 ||
        (visual.specBlanks && visual.specBlanks.length > 0));
    const hasTable = Boolean(comparisonTable && Array.isArray(comparisonTable.rows) && comparisonTable.rows.length > 0);
    const hasKoreanDiff =
      visual.kind === "korean" &&
      ((Array.isArray(visual.pairs) && visual.pairs.length > 0) || hasTable);
    const mediaList = Array.isArray(sc?.media) ? sc.media : [];
    const hasDiagram =
      (visual.kind === "gas" && Boolean(visual.diagramSvg)) || mediaList.length > 0;
    const hasMemoryTip = memoryTips.length > 0;

    // CA1 / enriched textbook fields (v1.6.2)
    const revision2027Tag = String(sc?.revision_2027_tag || "").trim();
    const exam1LineNote = String(sc?.exam_1line_note || "").trim();
    const coverageTopics = Array.isArray(sc?.coverage_topics)
      ? sc.coverage_topics.map((t) => String(t || "").trim()).filter(Boolean)
      : [];
    const syntaxAndShortcuts = Array.isArray(sc?.syntax_and_shortcuts)
      ? sc.syntax_and_shortcuts
          .filter((x) => x && typeof x === "object" && (x.label || x.code))
          .map((x) => ({
            label: String(x.label || "").trim(),
            code: String(x.code || "").trim(),
          }))
      : [];
    const practicalUiFlow = String(sc?.practical_ui_flow || "").trim();
    const trapPatterns = Array.isArray(sc?.trap_patterns)
      ? sc.trap_patterns
          .filter((x) => x && typeof x === "object" && (x.correct_rule || x.wrong_twist))
          .map((x) => ({
            correctRule: String(x.correct_rule || "").trim(),
            wrongTwist: String(x.wrong_twist || "").trim(),
          }))
      : [];
    const cbtNewTypePoints = Array.isArray(sc?.cbt_new_type_points)
      ? sc.cbt_new_type_points.map((t) => String(t || "").trim()).filter(Boolean)
      : [];
    const hasSyntaxOrUi = syntaxAndShortcuts.length > 0 || Boolean(practicalUiFlow);
    const hasTrapOrCbt = trapPatterns.length > 0 || cbtNewTypePoints.length > 0;

    concepts.push({
      conceptId,
      examId,
      studyType,
      unitId,
      unitTitle,
      unitOrder,
      partKey,
      partLabel,
      partOrder,
      chapterId,
      chapterCode: sc?.chapter_code || derivedChapterCode || "",
      chapterTitle,
      chapterOrder,
      priority,
      title,
      shortSummary,
      detail: details.join("\n\n"),
      examPoint: sc?.exam_point || primary?.learning_objective || "",
      pitfalls: pitfalls.join("\n"),
      memoryTip: memoryTips.join(" / "),
      revision2027Tag,
      exam1LineNote,
      coverageTopics,
      syntaxAndShortcuts,
      practicalUiFlow,
      trapPatterns,
      cbtNewTypePoints,
      comparisonTable,
      media: mediaList,
      heritageCards: Array.isArray(sc?.heritage_cards) ? sc.heritage_cards : [],
      _pack_id: sc?._pack_id || primary?._pack_id || "",
      _pack_version: sc?._pack_version || primary?._pack_version || "",
      references: Array.from(refMap.values()),
      linkedQuestionIds: qs.map((q) => q.id),
      pastQuestionIds,
      practiceQuestionIds,
      visual,
      hasTimelineOrFlow,
      hasFormulaOrUnit,
      hasTable,
      hasKoreanDiff,
      hasDiagram,
      hasMemoryTip,
      hasSyntaxOrUi,
      hasTrapOrCbt,
    });
  }

  concepts.sort((a, b) => {
    if (a.examId !== b.examId) return a.examId.localeCompare(b.examId);
    if ((a.partOrder ?? 99) !== (b.partOrder ?? 99)) return (a.partOrder ?? 99) - (b.partOrder ?? 99);
    if ((a.chapterOrder ?? 99) !== (b.chapterOrder ?? 99)) return (a.chapterOrder ?? 99) - (b.chapterOrder ?? 99);
    return a.conceptId.localeCompare(b.conceptId);
  });

  // Count blocked questions per exam for honest transparency
  const hiddenByExam = {};
  for (const b of blocked) {
    const eid = b.question?.exam_id || "unknown";
    hiddenByExam[eid] = (hiddenByExam[eid] || 0) + 1;
  }

  return {
    concepts,
    conceptMap: new Map(concepts.map((c) => [c.conceptId, c])),
    hiddenByExam,
  };
}

/**
 * Returns exam-tailored Concept Book category chips so each certification shows only relevant study tools.
 * (e.g. Korean History: timeline/table, NOT formulas; Gas Practical: formula/diagram, NOT timeline.)
 */
export function getExamConceptCollections(examId) {
  if (examId === "kh-advanced") {
    return [
      ["all", "전체"],
      ["timeline", "연표 · 흐름"],
      ["table", "비교표"],
      ["memory", "암기 팁"],
      ["favorite", "즐겨찾기"],
    ];
  }
  if (examId === "kbs-korean") {
    return [
      ["all", "전체"],
      ["korean_diff", "어문 · 비교"],
      ["memory", "암기 팁"],
      ["favorite", "즐겨찾기"],
    ];
  }
  if (examId === "gas-practical") {
    return [
      ["all", "전체"],
      ["formula", "공식 · 단위"],
      ["diagram", "장치 도식"],
      ["memory", "암기 팁"],
      ["favorite", "즐겨찾기"],
    ];
  }
  if (examId === "ca1-written") {
    return [
      ["all", "전체"],
      ["syntax", "단축키 · 구문"],
      ["table", "비교표"],
      ["trap", "함정 · CBT"],
      ["memory", "암기 팁"],
      ["favorite", "즐겨찾기"],
    ];
  }
  return [
    ["all", "전체"],
    ["memory", "암기 팁"],
    ["favorite", "즐겨찾기"],
  ];
}

/**
 * Filters concepts by exam, unit, exam-tailored collection view,
 * and full-text integrated search (including personal memos).
 */
export function filterConcepts(concepts, options = {}) {
  const {
    examId = null,
    unitId = "",
    collection = "all",
    query = "",
    notesMap = {},
  } = options;
  const qNorm = String(query || "").trim().toLowerCase();

  return (concepts || []).filter((c) => {
    if (examId && c.examId !== examId) return false;
    if (unitId && c.unitId !== unitId) return false;

    const note = notesMap[c.conceptId] || {};
    if (collection === "timeline" && !c.hasTimelineOrFlow) return false;
    if (collection === "table" && !c.hasTable) return false;
    if (collection === "korean_diff" && !c.hasKoreanDiff) return false;
    if (collection === "formula" && !c.hasFormulaOrUnit) return false;
    if (collection === "diagram" && !c.hasDiagram) return false;
    if (collection === "syntax" && !c.hasSyntaxOrUi) return false;
    if (collection === "trap" && !c.hasTrapOrCbt) return false;
    if (collection === "memory" && !c.hasMemoryTip) return false;
    if (collection === "favorite" && !note.favorite) return false;

    if (qNorm) {
      const syntaxText = (c.syntaxAndShortcuts || []).map((s) => `${s.label} ${s.code}`).join(" ");
      const trapText = (c.trapPatterns || []).map((t) => `${t.correctRule} ${t.wrongTwist}`).join(" ");
      const haystack = [
        c.conceptId,
        c.title,
        c.unitTitle,
        c.shortSummary,
        c.detail,
        c.pitfalls,
        c.memoryTip,
        c.revision2027Tag,
        c.exam1LineNote,
        (c.coverageTopics || []).join(" "),
        syntaxText,
        c.practicalUiFlow,
        trapText,
        (c.cbtNewTypePoints || []).join(" "),
        EXAM_SHORT_LABELS[c.examId] || "",
        note.memo || "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(qNorm)) return false;
    }
    return true;
  });
}

/**
 * Part accordion state helpers (pure functions for deterministic filter/search restore).
 * During active search/filter (`autoExpand === true`), part toggles write ONLY to
 * `filterCollapsedParts` so the user's original `expandedParts` state is preserved
 * intact once search/filter is cleared.
 */
export function isPartExpanded(partKey, { expandedParts, filterCollapsedParts, autoExpand }) {
  if (autoExpand) {
    return !(filterCollapsedParts && filterCollapsedParts.has(partKey));
  }
  return Boolean(expandedParts && expandedParts.has(partKey));
}

export function togglePartExpansion(partKey, { expandedParts, filterCollapsedParts, autoExpand }) {
  if (autoExpand) {
    if (!filterCollapsedParts) return;
    if (filterCollapsedParts.has(partKey)) {
      filterCollapsedParts.delete(partKey);
    } else {
      filterCollapsedParts.add(partKey);
    }
    return;
  }
  if (!expandedParts) return;
  if (expandedParts.has(partKey)) {
    expandedParts.delete(partKey);
  } else {
    expandedParts.add(partKey);
  }
}

/**
 * Formats textbook theory prose cleanly for mobile reading & memorization:
 * - Strips internal HTML comment markers (e.g. <!-- concept:KH-P01-C01-S01 -->)
 * - Escapes HTML first (XSS-safe), then converts markdown headings (### / ### ... ###),
 *   bullets (-), numbered items (1)), and single/multi-line bold keywords (**...**)
 *   into clean semantic HTML.
 */
function stripInternalMarkers(rawText) {
  return String(rawText || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\s*(?:concept\s*:\s*)?[A-Z]{2,4}-P\d{2}-C\d{2}-S\d{2}\s*$/gm, "")
    .trim();
}

const RE_STRUCTURAL_LINE = /^\s*(?:$|#{1,6}\s|[-*•]\s|\d+[.)]\s)/;

function normalizeBoldBlock(block) {
  let out = "";
  let idx = 0;
  while (idx < block.length) {
    const open = block.indexOf("**", idx);
    if (open === -1) {
      out += block.slice(idx);
      break;
    }
    const close = block.indexOf("**", open + 2);
    if (close === -1) {
      out += block.slice(idx);
      break;
    }
    out += block.slice(idx, open);
    const inner = block.slice(open + 2, close);
    if (!inner.trim()) {
      out += `**${inner}**`;
    } else if (/[\r\n]/.test(inner)) {
      out += inner
        .split(/\r?\n/)
        .map((seg) => (seg.trim() ? `**${seg.trim()}**` : ""))
        .join("\n");
    } else {
      out += `**${inner}**`;
    }
    idx = close + 2;
  }
  return out;
}

function normalizeMultilineBold(text) {
  const lines = text.split(/\r?\n/);
  const result = [];
  let paraBuf = [];

  const flushPara = () => {
    if (paraBuf.length > 0) {
      result.push(normalizeBoldBlock(paraBuf.join("\n")));
      paraBuf = [];
    }
  };

  for (const line of lines) {
    if (RE_STRUCTURAL_LINE.test(line)) {
      flushPara();
      result.push(line);
    } else {
      paraBuf.push(line);
    }
  }
  flushPara();
  return result.join("\n");
}

function formatTheoryInlineHtml(str) {
  let safe = escapeHtml(str);
  safe = safe.replace(/\*\*([^*\n]+)\*\*/g, (_, inner) => `<strong class="theory-key">${inner.trim()}</strong>`);
  safe = safe.replace(/`([^`\n]+)`/g, "$1");
  return safe;
}

export function renderConceptInlineHtml(rawText) {
  const cleaned = stripInternalMarkers(rawText);
  if (!cleaned) return "";
  const singleLine = cleaned
    .replace(/\s*\r?\n\s*/g, " ")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\s+#{1,6}$/, "")
    .trim();
  return formatTheoryInlineHtml(singleLine);
}

export function renderConceptDetailHtml(rawText) {
  if (!rawText) return "";
  const cleaned = stripInternalMarkers(rawText);
  if (!cleaned) return "";

  const normalized = normalizeMultilineBold(cleaned);
  const lines = normalized.split(/\r?\n/);
  const out = [];
  let listItems = [];

  const flushList = () => {
    if (listItems.length > 0) {
      out.push(`<ul class="theory-list">${listItems.join("")}</ul>`);
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }

    const headMatch = /^#{1,6}\s+(.+?)(?:\s+#{1,6})?$/.exec(line);
    if (headMatch) {
      flushList();
      out.push(`<h4 class="theory-subheading">${formatTheoryInlineHtml(headMatch[1].trim())}</h4>`);
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      listItems.push(`<li>${formatTheoryInlineHtml(bulletMatch[1].trim())}</li>`);
      continue;
    }

    const numMatch = /^(\d+[.)])\s+(.+)$/.exec(line);
    if (numMatch) {
      flushList();
      out.push(
        `<p class="theory-num-item"><span class="theory-num-badge">${escapeHtml(
          numMatch[1]
        )}</span><span>${formatTheoryInlineHtml(numMatch[2].trim())}</span></p>`
      );
      continue;
    }

    flushList();
    out.push(`<p class="theory-para">${formatTheoryInlineHtml(line)}</p>`);
  }

  flushList();
  return out.join("");
}

/**
 * Renders comparison tables that stay tabular on wide screens and auto-stack into vertical cards on 360px mobile.
 */
export function renderResponsiveTableHtml(table) {
  if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows) || table.rows.length === 0) {
    return "";
  }
  const headers = table.headers;
  return `
    <div class="responsive-table-wrap">
      <table class="data-table responsive-card-table">
        <thead>
          <tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${table.rows
            .map(
              (row) =>
                `<tr>${row
                  .map(
                    (cell, idx) =>
                      `<td data-label="${escapeHtml(headers[idx] || `항목 ${idx + 1}`)}">${escapeHtml(cell)}</td>`
                  )
                  .join("")}</tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildSpecBlanksFromConcept(sc, gasSpec) {
  const blanks = [];
  if (gasSpec?.symbolRows?.length > 0) {
    for (const row of gasSpec.symbolRows) {
      blanks.push({
        label: `${row.symbol} 단위 · 기준`,
        answer: `${row.unit} (${row.sample})`,
      });
    }
  }
  const tbl = sc?.comparison_table;
  if (tbl && Array.isArray(tbl.rows)) {
    for (const row of tbl.rows.slice(0, 6)) {
      if (row.length >= 2 && /\d/.test(row.slice(1).join(" "))) {
        blanks.push({
          label: String(row[0] || "기준 항목"),
          answer: row.slice(1).join(" · "),
        });
      }
    }
  }
  return blanks.slice(0, 8);
}

/**
 * Renders interactive tap-to-reveal numeric/spec blank cloze cards for `formula_spec` certifications.
 */
export function renderFormulaClozeHtml(specBlanks = [], revealedSet = new Set()) {
  if (!Array.isArray(specBlanks) || specBlanks.length === 0) return "";
  return `
    <div class="visual-panel">
      <div class="visual-panel-title-row">
        <div class="visual-panel-title" style="margin-bottom:0;">수치 · 기준 빈칸 가리기 (탭하여 확인)</div>
        <button class="btn btn-secondary btn-xs" type="button" data-cloze-toggle-all="1">
          ${revealedSet.size >= specBlanks.length ? "전체 가리기" : "전체 확인"}
        </button>
      </div>
      <div class="cloze-grid">
        ${specBlanks
          .map((item, idx) => {
            const isOpen = revealedSet.has(idx);
            return `
              <button class="cloze-card ${isOpen ? "revealed" : ""}" type="button" data-cloze-idx="${idx}" aria-expanded="${isOpen ? "true" : "false"}">
                <span class="cloze-label">${escapeHtml(item.label || `항목 ${idx + 1}`)}</span>
                <span class="cloze-value">${isOpen ? escapeHtml(item.answer || "") : "탭하여 수치 확인"}</span>
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

/**
 * Renders the primary visual memorization block shown immediately at the top of each Concept Card.
 */
export function renderConceptVisualHtml(concept, options = {}) {
  const v = concept.visual;
  if (!v) return "";
  const revealedCloze = options.revealedCloze || new Set();

  if (v.kind === "history") {
    const timelineHtml =
      v.timeline && v.timeline.length > 0
        ? `
          <div class="visual-panel">
            <div class="visual-panel-title">▸ 시대 흐름 세로 연표</div>
            <ol class="v-timeline">
              ${v.timeline
                .map(
                  (ev) => `
                    <li class="v-timeline-item">
                      <span class="v-timeline-year">${escapeHtml(ev.yearLabel)}</span>
                      <span class="v-timeline-body">${escapeHtml(ev.summary)}</span>
                    </li>
                  `
                )
                .join("")}
            </ol>
          </div>
        `
        : "";

    const flowHtml = v.flow
      ? `
        <div class="visual-panel">
          <div class="visual-panel-title">▸ 원인 → 사건 → 결과 흐름도</div>
          <div class="v-flow">
            <div class="v-flow-step">
              <span class="v-flow-badge">① 배경·원인</span>
              <p>${escapeHtml(v.flow.cause)}</p>
            </div>
            <div class="v-flow-arrow" aria-hidden="true">↓</div>
            <div class="v-flow-step accent">
              <span class="v-flow-badge">② 핵심 사건·정책</span>
              <p>${escapeHtml(v.flow.event)}</p>
            </div>
            <div class="v-flow-arrow" aria-hidden="true">↓</div>
            <div class="v-flow-step">
              <span class="v-flow-badge">③ 결과·역사적 의의</span>
              <p>${escapeHtml(v.flow.result)}</p>
            </div>
          </div>
        </div>
      `
      : "";

    const tableHtml = v.comparisonTable
      ? `
        <div class="visual-panel">
          <div class="visual-panel-title">▸ 핵심 업적·제도 비교</div>
          ${renderResponsiveTableHtml(v.comparisonTable)}
        </div>
      `
      : "";

    return `${timelineHtml}${flowHtml}${tableHtml}`;
  }

  if (v.kind === "korean") {
    const pairsHtml =
      v.pairs && v.pairs.length > 0
        ? `
          <div class="visual-panel">
            <div class="visual-panel-title">▸ 오답(✕) vs 정답(○) 글자·띄어쓰기(∨) 비교</div>
            <div class="kdiff-list">
              ${v.pairs
                .map((pair) => {
                  const diff = renderKoreanDiffHtml(pair.wrong, pair.right);
                  return `
                    <div class="kdiff-pair">
                      <div class="kdiff-box bad">
                        <span class="kdiff-tag">✕ 오답</span>
                        <div class="kdiff-text">${diff.wrongHtml}</div>
                      </div>
                      <div class="kdiff-box ok">
                        <span class="kdiff-tag">○ 정답</span>
                        <div class="kdiff-text">${diff.rightHtml}</div>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>
            <div class="kdiff-legend">※ 차이 글자는 굵은 테두리 강조, 띄어쓰기는 <strong>∨</strong> 기호로 표시됩니다.</div>
          </div>
        `
        : "";
    const tableHtml = v.comparisonTable
      ? `<div class="visual-panel"><div class="visual-panel-title">▸ 어문 규범·표현 비교</div>${renderResponsiveTableHtml(
          v.comparisonTable
        )}</div>`
      : "";
    return `${pairsHtml}${tableHtml}`;
  }

  if (v.kind === "gas") {
    const diagramHtml = v.diagramSvg
      ? `
        <div class="visual-panel">
          <div class="visual-panel-title">▸ 번호 장치·변수 도식 (탭하여 확대)</div>
          <figure class="diagram-figure">
            <button type="button" class="diagram-zoom-btn" data-zoom-svg-concept="${escapeHtml(
              concept.conceptId
            )}" aria-label="도식 확대 보기">
              ${v.diagramSvg}
            </button>
            <figcaption class="diagram-alt">${escapeHtml(v.diagramAlt)}</figcaption>
          </figure>
        </div>
      `
      : "";

    const symbolTableHtml =
      v.symbolRows && v.symbolRows.length > 0
        ? `
          <div class="visual-panel">
            <div class="visual-panel-title">▸ 기호 · 단위 정리표</div>
            ${renderResponsiveTableHtml({
              headers: ["번호", "기호", "단위", "기준·비고"],
              rows: v.symbolRows.map((r) => [r.badge, r.symbol, r.unit, r.sample]),
            })}
          </div>
        `
        : "";

    const mathHtml =
      (v.mathBlocks && v.mathBlocks.length > 0) || (v.stepsLatex && v.stepsLatex.length > 0)
        ? `
          <div class="visual-panel">
            <div class="visual-panel-title">▸ 세로 분수 공식 · 단계별 계산 흐름</div>
            ${(v.mathBlocks || []).map((mb) => renderMathBlockHtml(mb)).join("")}
            ${
              v.stepsLatex && v.stepsLatex.length > 0
                ? `<div class="calc-flow">${v.stepsLatex
                    .map(
                      (st, idx) => `
                        <div class="calc-flow-step">
                          <span class="calc-step-num">STEP ${idx + 1}</span>
                          ${renderMathBlockHtml(st)}
                        </div>
                      `
                    )
                    .join("")}</div>`
                : ""
            }
          </div>
        `
        : "";

    const clozeHtml = renderFormulaClozeHtml(v.specBlanks || [], revealedCloze);
    const tableHtml = v.comparisonTable
      ? `<div class="visual-panel"><div class="visual-panel-title">기준 · 제원 비교표</div>${renderResponsiveTableHtml(v.comparisonTable)}</div>`
      : "";

    return `${diagramHtml}${mathHtml}${clozeHtml}${symbolTableHtml}${tableHtml}`;
  }

  return "";
}

/**
 * Renders enriched CA1 / certification-specific metadata & study cards (v1.6.2):
 * 1) Header meta: `revision_2027_tag` badge, `coverage_topics` chips, `exam_1line_note` summary
 * 2) Practice tools: `syntax_and_shortcuts` key-code cards, `practical_ui_flow` menu workflow
 * 3) Exam traps & CBT: `trap_patterns` contrast cards, `cbt_new_type_points` checklist
 * Returns empty string for certs that do not populate these fields (zero impact on KH-Advanced).
 */
export function renderCa1HeaderMetaHtml(concept) {
  if (!concept || typeof concept !== "object") return "";
  const revTag = String(concept.revision2027Tag || "").trim();
  const topics = Array.isArray(concept.coverageTopics) ? concept.coverageTopics : [];
  const oneLine = String(concept.exam1LineNote || "").trim();

  if (!revTag && topics.length === 0 && !oneLine) return "";

  const revBadgeHtml = revTag
    ? `<span class="ca1-rev-badge">${escapeHtml(revTag)}</span>`
    : "";
  const topicsHtml =
    topics.length > 0
      ? `<div class="ca1-topic-chips">${topics
          .map((t) => `<span class="ca1-topic-chip">${escapeHtml(t)}</span>`)
          .join("")}</div>`
      : "";
  const oneLineHtml = oneLine
    ? `<div class="ca1-oneline-box"><strong>시험장 1줄 요약</strong><span>${renderConceptInlineHtml(oneLine)}</span></div>`
    : "";

  return `
    <div class="ca1-meta-wrap">
      ${revBadgeHtml || topicsHtml ? `<div class="ca1-meta-top">${revBadgeHtml}${topicsHtml}</div>` : ""}
      ${oneLineHtml}
    </div>
  `;
}

export function renderCa1PracticeToolsHtml(concept) {
  if (!concept || typeof concept !== "object") return "";
  const syntaxList = Array.isArray(concept.syntaxAndShortcuts) ? concept.syntaxAndShortcuts : [];
  const uiFlow = String(concept.practicalUiFlow || "").trim();
  if (syntaxList.length === 0 && !uiFlow) return "";

  const syntaxHtml =
    syntaxList.length > 0
      ? `
        <div class="visual-panel ca1-syntax-panel">
          <div class="visual-panel-title">▸ 핵심 단축키 · 구문 · 함수</div>
          <div class="ca1-syntax-list">
            ${syntaxList
              .map(
                (item) => `
                  <div class="ca1-syntax-item">
                    ${item.label ? `<div class="ca1-syntax-label">${escapeHtml(item.label)}</div>` : ""}
                    ${item.code ? `<code class="ca1-syntax-code">${escapeHtml(item.code)}</code>` : ""}
                  </div>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

  const uiFlowHtml = uiFlow
    ? `
      <div class="visual-panel ca1-uiflow-panel">
        <div class="visual-panel-title">▸ 실무 메뉴 · UI 조작 흐름</div>
        <div class="ca1-uiflow-body">${renderConceptInlineHtml(uiFlow)}</div>
      </div>
    `
    : "";

  return `${syntaxHtml}${uiFlowHtml}`;
}

export function renderCa1TrapAndCbtHtml(concept) {
  if (!concept || typeof concept !== "object") return "";
  const traps = Array.isArray(concept.trapPatterns) ? concept.trapPatterns : [];
  const cbtPoints = Array.isArray(concept.cbtNewTypePoints) ? concept.cbtNewTypePoints : [];
  if (traps.length === 0 && cbtPoints.length === 0) return "";

  const trapsHtml =
    traps.length > 0
      ? `
        <div class="ca1-trap-box">
          <div class="ca1-subhead">오답 함정 대비 패턴 (${traps.length})</div>
          <div class="ca1-trap-list">
            ${traps
              .map(
                (t) => `
                  <div class="ca1-trap-card">
                    ${
                      t.correctRule
                        ? `<div class="ca1-trap-row ok"><span class="ca1-trap-pill ok">정설</span><span>${renderConceptInlineHtml(t.correctRule)}</span></div>`
                        : ""
                    }
                    ${
                      t.wrongTwist
                        ? `<div class="ca1-trap-row ng"><span class="ca1-trap-pill ng">함정</span><span>${renderConceptInlineHtml(t.wrongTwist)}</span></div>`
                        : ""
                    }
                  </div>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

  const cbtHtml =
    cbtPoints.length > 0
      ? `
        <div class="ca1-cbt-box">
          <div class="ca1-subhead">상설 CBT 실전 출제 포인트</div>
          <ul class="ca1-cbt-list">
            ${cbtPoints.map((pt) => `<li>${renderConceptInlineHtml(pt)}</li>`).join("")}
          </ul>
        </div>
      `
      : "";

  return `${trapsHtml}${cbtHtml}`;
}

/**
 * Renders dedicated visual encyclopedia cards for Cultural Heritage concepts (`heritage_cards[]`).
 * Each card unites: era/region/category/UNESCO badges + zoomable real photo +
 * visual clue ("사진 어디를 볼까?") + core exam description + lookalike VS warning.
 */
export function renderHeritageCardsHtml(concept, mediaInfoMap = new Map(), activeCategory = "ALL") {
  const cards = Array.isArray(concept?.heritageCards) ? concept.heritageCards : [];
  if (cards.length === 0) return "";

  const cid = String(concept.conceptId || "");
  const catCounts = new Map();
  let unescoCount = 0;
  for (const card of cards) {
    const cat = String(card?.category || "기타").trim() || "기타";
    catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
    if (card?.unesco && String(card.unesco).trim()) unescoCount++;
  }

  const validCats = new Set(["ALL", ...catCounts.keys()]);
  if (unescoCount > 0) validCats.add("UNESCO");
  const resolvedCat = validCats.has(activeCategory) ? activeCategory : "ALL";

  const filtered = cards.filter((card) => {
    if (resolvedCat === "ALL") return true;
    if (resolvedCat === "UNESCO") return Boolean(card?.unesco && String(card.unesco).trim());
    return (String(card?.category || "기타").trim() || "기타") === resolvedCat;
  });

  const filterChips = [
    `<button class="hcard-chip ${resolvedCat === "ALL" ? "active" : ""}" type="button" data-hcard-concept="${escapeHtml(cid)}" data-hcard-cat="ALL" aria-pressed="${resolvedCat === "ALL" ? "true" : "false"}">전체 ${cards.length}</button>`,
    ...Array.from(catCounts.entries()).map(
      ([cat, cnt]) =>
        `<button class="hcard-chip ${resolvedCat === cat ? "active" : ""}" type="button" data-hcard-concept="${escapeHtml(cid)}" data-hcard-cat="${escapeHtml(cat)}" aria-pressed="${resolvedCat === cat ? "true" : "false"}">${escapeHtml(cat)} ${cnt}</button>`
    ),
  ];
  if (unescoCount > 0) {
    filterChips.push(
      `<button class="hcard-chip unesco ${resolvedCat === "UNESCO" ? "active" : ""}" type="button" data-hcard-concept="${escapeHtml(cid)}" data-hcard-cat="UNESCO" aria-pressed="${resolvedCat === "UNESCO" ? "true" : "false"}">유네스코 ${unescoCount}</button>`
    );
  }

  const cardsHtml = filtered
    .map((card) => {
      const mInfo = mediaInfoMap instanceof Map ? mediaInfoMap.get(card.media_path) : null;
      const safeName = String(card.name || "문화유산");
      const safeEra = String(card.era || "").trim();
      const safeRegion = String(card.region || "").trim();
      const safeCat = String(card.category || "").trim();
      const safeUnesco = String(card.unesco || "").trim();
      const zoomCap = [safeName, safeEra, safeRegion].filter(Boolean).join(" · ");

      const photoHtml = mInfo?.url
        ? `
          <div class="hcard-photo-wrap">
            <img src="${mInfo.url}" alt="${escapeHtml(zoomCap || safeName)}" loading="lazy"
              data-zoom-src="${mInfo.url}"
              data-zoom-asset-key="${mInfo.isSvg ? escapeHtml(mInfo.assetKey || "") : ""}"
              data-zoom-cap="${escapeHtml(zoomCap || safeName)}"
              data-zoom-alt="${escapeHtml(safeName)}" />
            <span class="hcard-zoom-hint" aria-hidden="true">탭하여 확대</span>
          </div>
        `
        : `<div class="hcard-photo-missing">사진을 불러오지 못했습니다 (${escapeHtml(card.media_path || "")})</div>`;

      return `
        <article class="hcard-item" data-hcard-id="${escapeHtml(card.card_id || safeName)}">
          <div class="hcard-head">
            <div class="hcard-badges">
              ${safeEra ? `<span class="hcard-badge era">${escapeHtml(safeEra)}</span>` : ""}
              ${safeRegion ? `<span class="hcard-badge region">${escapeHtml(safeRegion)}</span>` : ""}
              ${safeCat ? `<span class="hcard-badge cat">${escapeHtml(safeCat)}</span>` : ""}
              ${safeUnesco ? `<span class="hcard-badge unesco">${escapeHtml(safeUnesco)}</span>` : ""}
            </div>
            <h4 class="hcard-name">${escapeHtml(safeName)}</h4>
          </div>
          ${photoHtml}
          <div class="hcard-body">
            ${
              card.visual_clue
                ? `
                  <div class="hcard-block clue">
                    <div class="hcard-block-label">사진 어디를 볼까? (3초 판별)</div>
                    <p>${renderConceptInlineHtml(card.visual_clue)}</p>
                  </div>
                `
                : ""
            }
            ${
              card.description
                ? `
                  <div class="hcard-block desc">
                    <div class="hcard-block-label">핵심 설명 · 출제 포인트</div>
                    <p>${renderConceptInlineHtml(card.description)}</p>
                  </div>
                `
                : ""
            }
            ${
              card.compare_vs
                ? `
                  <div class="hcard-block warn">
                    <div class="hcard-block-label">닮은꼴 VS 비교 (혼동 주의)</div>
                    <p>${renderConceptInlineHtml(card.compare_vs)}</p>
                  </div>
                `
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("");

  return `
    <div class="hcard-toolbar" role="region" aria-label="문화재 유형 필터">
      <div class="hcard-filter-row">${filterChips.join("")}</div>
    </div>
    <div class="hcard-deck">${cardsHtml}</div>
  `;
}
