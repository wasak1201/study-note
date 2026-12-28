import {
  CERT_DEFAULTS,
  DEFAULT_ACCENT_COLOR,
  EXAM_LABELS,
  EXAM_SHORT_LABELS,
  escapeHtml,
  isValidSemver,
} from "./constants.js";

const VALID_STUDY_TYPES = new Set(["timeline_flow", "ox_compare", "formula_spec"]);
const RE_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function normalizeAccentColor(color, fallback = DEFAULT_ACCENT_COLOR) {
  const raw = String(color || "").trim();
  if (RE_HEX_COLOR.test(raw)) return raw;
  return RE_HEX_COLOR.test(fallback) ? fallback : DEFAULT_ACCENT_COLOR;
}

export function inferStudyType(certId, explicitStudyType = null) {
  const clean = String(explicitStudyType || "").trim();
  if (VALID_STUDY_TYPES.has(clean)) return clean;
  if (certId && CERT_DEFAULTS[certId]?.study_type) {
    return CERT_DEFAULTS[certId].study_type;
  }
  const lower = String(certId || "").toLowerCase();
  if (lower.includes("korean") || lower.includes("kbs") || lower.includes("lang")) {
    return "ox_compare";
  }
  if (lower.includes("gas") || lower.includes("elec") || lower.includes("eng") || lower.includes("mech")) {
    return "formula_spec";
  }
  return "timeline_flow";
}

function normalizeZipAssetPath(pathStr) {
  const clean = String(pathStr || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");
  if (!clean) return "";
  if (clean.startsWith("assets/")) return clean;
  return `assets/${clean}`;
}

function buildAssetPathResolver(assetPaths) {
  const exact = new Set(assetPaths);
  const byBase = new Map();
  for (const p of assetPaths) {
    const base = p.split("/").pop();
    if (base && !byBase.has(base)) {
      byBase.set(base, p);
    }
  }
  return (rawPath) => {
    if (!rawPath) return "";
    const norm = normalizeZipAssetPath(rawPath);
    if (exact.has(norm)) return norm;
    const stripped = String(rawPath).replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "");
    if (exact.has(stripped)) return stripped;
    if (exact.has(`assets/${stripped}`)) return `assets/${stripped}`;
    const base = stripped.split("/").pop();
    if (base && byBase.has(base)) return byBase.get(base);
    return norm;
  };
}

function normalizeMediaList(mediaList, resolveAssetPath) {
  if (!Array.isArray(mediaList)) return [];
  return mediaList
    .filter((m) => m && typeof m === "object" && typeof m.path === "string" && m.path.trim())
    .map((m) => ({
      ...m,
      type: m.type || "image",
      path: resolveAssetPath(m.path),
      alt: m.alt || m.caption || "참고 시각 자료",
      caption: m.caption || "",
      rights_status: m.rights_status || "own_work",
    }));
}

function naturalPathCompare(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Detects whether a ZIP archive follows the Standard Multi-Cert ZIP layout
 * (`manifest.json` with `cert_id` and/or `raw/textbooks/*.json`, `raw/questions/*.json`)
 * or the legacy StudyNote `.studynote.zip` layout (`questions.json` / `concepts.json`).
 */
export function detectZipPackFormat(filesMap) {
  const keys = Array.from(filesMap.keys());
  const hasRawTextbooks = keys.some((k) => /^raw\/textbooks\/[^/]+\.json$/i.test(k));
  const hasRawQuestions = keys.some((k) => /^raw\/questions\/[^/]+\.json$/i.test(k));
  if (hasRawTextbooks || hasRawQuestions) {
    return "standard_cert_zip";
  }
  const decoder = new TextDecoder("utf-8");
  const manifestBytes = filesMap.get("manifest.json");
  if (manifestBytes) {
    try {
      const m = JSON.parse(decoder.decode(manifestBytes));
      if (m && typeof m.cert_id === "string" && m.cert_id.trim() && !m.pack_type) {
        return "standard_cert_zip";
      }
    } catch {
      // Fall through to legacy validation error handling
    }
  }
  return "studynote_zip";
}

function decodeJson(filesMap, entryName, decoder) {
  const u8 = filesMap.get(entryName);
  if (!u8) return null;
  const text = decoder.decode(u8).replace(/^\uFEFF/, "");
  return JSON.parse(text);
}

/**
 * Parses a Standard Multi-Cert ZIP (`manifest.json`, `raw/textbooks/ch*.json`, `raw/questions/ch*.json`, `assets/*`)
 * into a unified payload ready for atomic IndexedDB import.
 */
export function parseStandardCertZipEntries(filesMap) {
  const decoder = new TextDecoder("utf-8");
  const rawManifest = decodeJson(filesMap, "manifest.json", decoder);
  if (!rawManifest || typeof rawManifest !== "object") {
    throw new Error("필수 파일(manifest.json)이 누락되었거나 JSON 형식이 올바르지 않습니다.");
  }

  const certId = String(rawManifest.cert_id || rawManifest.exam_id || "").trim();
  if (!certId) {
    throw new Error("manifest.json에 'cert_id'가 누락되었습니다.");
  }

  const defaults = CERT_DEFAULTS[certId] || {};
  const studyType = inferStudyType(certId, rawManifest.study_type);
  const certName = String(rawManifest.name || rawManifest.title || defaults.name || certId).trim();
  const shortName = String(
    rawManifest.short_name || defaults.short_name || (certName.length > 14 ? certName.slice(0, 14) : certName)
  ).trim();
  const certIcon = String(rawManifest.icon || defaults.icon || (studyType === "formula_spec" ? "gauge" : studyType === "ox_compare" ? "book-open" : "landmark")).trim();
  const accentColor = normalizeAccentColor(rawManifest.accent_color, defaults.accent_color || DEFAULT_ACCENT_COLOR);

  const packId = String(rawManifest.pack_id || `cert-${certId}`).trim();
  const packVersion = isValidSemver(rawManifest.pack_version) ? rawManifest.pack_version : "1.0.0";
  const minAppVersion = isValidSemver(rawManifest.min_app_version) ? rawManifest.min_app_version : "1.0.0";

  const keys = Array.from(filesMap.keys());
  const textbookFiles = keys
    .filter((k) => /^raw\/textbooks\/[^/]+\.json$/i.test(k))
    .sort(naturalPathCompare);
  const questionFiles = keys
    .filter((k) => /^raw\/questions\/[^/]+\.json$/i.test(k))
    .sort(naturalPathCompare);

  const assetEntriesRaw = [];
  const assetPaths = [];
  const mimeMap = {
    webp: "image/webp",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    svg: "image/svg+xml",
  };
  for (const [name, bytes] of filesMap.entries()) {
    if (!name.startsWith("assets/")) continue;
    const ext = name.split(".").pop()?.toLowerCase() || "";
    const mime_type = mimeMap[ext] || "application/octet-stream";
    assetPaths.push(name);
    assetEntriesRaw.push({ path: name, mime_type, bytes });
  }
  const resolveAssetPath = buildAssetPathResolver(assetPaths);

  const unitMap = new Map();
  const passageMap = new Map();
  const concepts = [];
  const questions = [];
  const seenConceptIds = new Set();
  const seenQuestionIds = new Set();

  // Parse raw/textbooks/*.json
  for (let tIdx = 0; tIdx < textbookFiles.length; tIdx++) {
    const fname = textbookFiles[tIdx];
    const doc = decodeJson(filesMap, fname, decoder);
    if (!doc || typeof doc !== "object") continue;

    for (const u of doc.units || []) {
      if (u && u.unit_id && !unitMap.has(u.unit_id)) {
        unitMap.set(u.unit_id, {
          ...u,
          exam_id: certId,
          order: Number.isFinite(Number(u.order)) ? Number(u.order) : unitMap.size + 1,
        });
      }
    }

    const chapterCode = String(doc.chapter || fname.split("/").pop().replace(/\.json$/i, "")).trim();
    const chapterId = String(doc.chapter_id || `${certId.toUpperCase()}-${chapterCode.toUpperCase()}`).trim();
    const chapterTitle = String(doc.title || chapterCode).trim();
    const docPartLabel = String(doc.part_label || "").trim();

    const docConcepts = Array.isArray(doc.concepts) ? doc.concepts : Array.isArray(doc) ? doc : [];
    for (let cIdx = 0; cIdx < docConcepts.length; cIdx++) {
      const c = docConcepts[cIdx];
      if (!c || typeof c !== "object") continue;
      const cid = String(c.concept_id || `${chapterId}-S${String(cIdx + 1).padStart(2, "0")}`).trim();
      if (seenConceptIds.has(cid)) continue;
      seenConceptIds.add(cid);

      const unitId = String(c.unit_id || doc.units?.[0]?.unit_id || `${certId}_part_${tIdx + 1}`).trim();
      const partLabel = String(c.part_label || docPartLabel || unitMap.get(unitId)?.title || "기본 파트").trim();
      if (!unitMap.has(unitId)) {
        unitMap.set(unitId, {
          unit_id: unitId,
          exam_id: certId,
          title: partLabel,
          order: unitMap.size + 1,
          parent_unit_id: null,
        });
      }

      concepts.push({
        ...c,
        concept_id: cid,
        revision: Number.isInteger(c.revision) && c.revision >= 1 ? c.revision : 1,
        exam_id: certId,
        unit_id: unitId,
        unit_title: String(c.unit_title || chapterTitle).trim(),
        unit_order: Number.isFinite(Number(c.unit_order)) ? Number(c.unit_order) : tIdx + 1,
        part_label: partLabel,
        chapter_id: String(c.chapter_id || chapterId).trim(),
        chapter_code: chapterCode,
        chapter_title: String(c.chapter_title || c.unit_title || chapterTitle).trim(),
        chapter_order: tIdx + 1,
        media: normalizeMediaList(c.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  // Also support top-level concepts.json inside standard_cert_zip if raw/textbooks wasn't used
  if (concepts.length === 0 && filesMap.has("concepts.json")) {
    const topConcepts = decodeJson(filesMap, "concepts.json", decoder) || [];
    for (let i = 0; i < topConcepts.length; i++) {
      const c = topConcepts[i];
      if (!c || !c.concept_id || seenConceptIds.has(c.concept_id)) continue;
      seenConceptIds.add(c.concept_id);
      concepts.push({
        ...c,
        exam_id: certId,
        media: normalizeMediaList(c.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  // Parse raw/questions/*.json
  for (let qfIdx = 0; qfIdx < questionFiles.length; qfIdx++) {
    const fname = questionFiles[qfIdx];
    const doc = decodeJson(filesMap, fname, decoder);
    if (!doc || typeof doc !== "object") continue;

    for (const u of doc.units || []) {
      if (u && u.unit_id && !unitMap.has(u.unit_id)) {
        unitMap.set(u.unit_id, {
          ...u,
          exam_id: certId,
          order: Number.isFinite(Number(u.order)) ? Number(u.order) : unitMap.size + 1,
        });
      }
    }
    for (const p of doc.passages || []) {
      if (p && p.passage_id && !passageMap.has(p.passage_id)) {
        passageMap.set(p.passage_id, {
          ...p,
          media: normalizeMediaList(p.media, resolveAssetPath),
        });
      }
    }

    const chapterCode = String(
      doc.chapter || fname.split("/").pop().replace(/_batch\d+/i, "").replace(/\.json$/i, "")
    ).trim();
    const docQuestions = Array.isArray(doc.questions) ? doc.questions : Array.isArray(doc) ? doc : [];
    for (let i = 0; i < docQuestions.length; i++) {
      const q = docQuestions[i];
      if (!q || typeof q !== "object") continue;
      const qid = String(q.id || `${certId.toUpperCase()}-Q-${qfIdx + 1}-${i + 1}`).trim();
      if (seenQuestionIds.has(qid)) continue;
      seenQuestionIds.add(qid);

      const unitId = String(q.unit_id || doc.units?.[0]?.unit_id || `${certId}_general`).trim();
      if (!unitMap.has(unitId)) {
        unitMap.set(unitId, {
          unit_id: unitId,
          exam_id: certId,
          title: unitId,
          order: unitMap.size + 1,
          parent_unit_id: null,
        });
      }

      questions.push({
        ...q,
        id: qid,
        revision: Number.isInteger(q.revision) && q.revision >= 1 ? q.revision : 1,
        exam_id: certId,
        unit_id: unitId,
        chapter_code: q.chapter_code || chapterCode,
        question_type: q.question_type || "mcq",
        media: normalizeMediaList(q.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  // Also support top-level questions.json inside standard_cert_zip if raw/questions wasn't used
  if (questions.length === 0 && filesMap.has("questions.json")) {
    const topQs = decodeJson(filesMap, "questions.json", decoder) || [];
    for (let i = 0; i < topQs.length; i++) {
      const q = topQs[i];
      if (!q || !q.id || seenQuestionIds.has(q.id)) continue;
      seenQuestionIds.add(q.id);
      questions.push({
        ...q,
        exam_id: certId,
        question_type: q.question_type || "mcq",
        media: normalizeMediaList(q.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  if (questions.length === 0 && concepts.length === 0) {
    throw new Error("ZIP 내부에 raw/textbooks/*.json 또는 raw/questions/*.json 학습 데이터가 없습니다.");
  }

  const inferredPackType =
    questions.length > 0 && concepts.length > 0
      ? "full"
      : concepts.length > 0
      ? "textbook"
      : "questions";

  let tombstonesPayload = { tombstone_generation: 0, tombstones: [] };
  if (filesMap.has("tombstones.json")) {
    const rawTomb = decodeJson(filesMap, "tombstones.json", decoder);
    if (
      rawTomb &&
      Number.isInteger(rawTomb.tombstone_generation) &&
      Array.isArray(rawTomb.tombstones)
    ) {
      tombstonesPayload = rawTomb;
    }
  }

  const stdVersions = {};
  if (rawManifest.standard_versions_by_exam && typeof rawManifest.standard_versions_by_exam === "object") {
    Object.assign(stdVersions, rawManifest.standard_versions_by_exam);
  }
  if (!stdVersions[certId]) {
    const firstStd = questions.find((q) => q.validity?.standard_version)?.validity?.standard_version;
    stdVersions[certId] = firstStd || `${certId.toUpperCase()}-LOCAL`;
  }

  const manifest = {
    ...rawManifest,
    pack_id: packId,
    pack_version: packVersion,
    min_app_version: minAppVersion,
    pack_type: inferredPackType,
    pack_format: "standard_cert_zip",
    title: certName,
    cert_id: certId,
    name: certName,
    short_name: shortName,
    icon: certIcon,
    accent_color: accentColor,
    study_type: studyType,
    exam_ids: [certId],
    standard_versions_by_exam: stdVersions,
    question_count: questions.length,
    concept_count: concepts.length,
  };

  return {
    manifest,
    units: Array.from(unitMap.values()).sort((a, b) => (a.order || 99) - (b.order || 99)),
    passages: Array.from(passageMap.values()),
    questions,
    concepts,
    tombstonesPayload,
    mediaEntriesRaw: assetEntriesRaw,
  };
}

/**
 * Dynamically builds the registered certification list from installed packs without hardcoding.
 * Preserves legacy StudyNote packs and automatically registers any new cert_id from manifest.json.
 */
export function getInstalledCerts(snapshot) {
  const certMap = new Map();
  const packs = snapshot?.packs || [];

  for (const pack of packs) {
    const ids = pack.cert_id
      ? [pack.cert_id]
      : Array.isArray(pack.exam_ids) && pack.exam_ids.length > 0
      ? pack.exam_ids
      : [];

    for (const cid of ids) {
      if (!cid) continue;
      const defaults = CERT_DEFAULTS[cid] || {};
      const existing = certMap.get(cid);
      const studyType = inferStudyType(cid, pack.study_type || existing?.study_type);
      const name = String(
        pack.name || (pack.cert_id ? pack.title : "") || existing?.name || defaults.name || EXAM_LABELS[cid] || cid
      ).trim();
      const shortName = String(
        pack.short_name ||
          (pack.name ? (pack.name.length > 14 ? pack.name.slice(0, 14) : pack.name) : "") ||
          existing?.short_name ||
          defaults.short_name ||
          EXAM_SHORT_LABELS[cid] ||
          name
      ).trim();
      const icon = String(pack.icon || existing?.icon || defaults.icon || "book-open").trim();
      const accentColor = normalizeAccentColor(
        pack.accent_color || existing?.accent_color,
        defaults.accent_color || DEFAULT_ACCENT_COLOR
      );

      certMap.set(cid, {
        cert_id: cid,
        name,
        short_name: shortName,
        icon,
        accent_color: accentColor,
        study_type: studyType,
        pack_ids: [...(existing?.pack_ids || []), pack.pack_id],
        has_standard_zip: Boolean(existing?.has_standard_zip || pack.pack_format === "standard_cert_zip"),
      });
    }
  }

  return Array.from(certMap.values());
}

/**
 * Pure deferred bulk grader for Random Mock Exam mode.
 * Never reveals answers before bulk submission; returns score summary and per-index results.
 */
export function gradeMockExamBulk(questions, mockAnswers = {}) {
  const results = {};
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const selectedChoiceId = mockAnswers[i] || null;
    if (!selectedChoiceId) {
      unansweredCount++;
      results[i] = {
        result: "wrong",
        selectedChoiceId: null,
        gradingMode: q.question_type === "mcq" ? "auto_mcq" : "self_check",
        revision: q.revision,
        unanswered: true,
      };
      wrongCount++;
      continue;
    }

    if (q.question_type === "mcq") {
      const isCorrect = selectedChoiceId === q.answer?.correct_choice_id;
      if (isCorrect) correctCount++;
      else wrongCount++;
      results[i] = {
        result: isCorrect ? "correct" : "wrong",
        selectedChoiceId,
        gradingMode: "auto_mcq",
        revision: q.revision,
        unanswered: false,
      };
    } else {
      const isCorrect = selectedChoiceId === "correct";
      const isPartial = selectedChoiceId === "partial";
      if (isCorrect) correctCount++;
      else wrongCount++;
      results[i] = {
        result: isCorrect ? "correct" : isPartial ? "partial" : "wrong",
        selectedChoiceId: null,
        gradingMode: q.question_type === "composite" ? "composite" : "self_check",
        revision: q.revision,
        unanswered: false,
      };
    }
  }

  const total = questions.length;
  const accuracy = total > 0 ? Math.round((correctCount / total) * 1000) / 10 : 0;

  return {
    total,
    correctCount,
    wrongCount,
    unansweredCount,
    accuracy,
    results,
  };
}

/**
 * Builds clean A4 print-ready HTML for the Memorization Summary PDF export.
 */
export function buildSummaryPrintHtml({
  certName,
  createdAt,
  pinnedConcepts = [],
  pinnedQuestions = [],
  wrongQuestions = [],
}) {
  const totalCount = pinnedConcepts.length + pinnedQuestions.length + wrongQuestions.length;

  const conceptsHtml =
    pinnedConcepts.length > 0
      ? `
        <h2 class="ps-section-title">1. 담은 핵심 개념 요약 (${pinnedConcepts.length}건)</h2>
        ${pinnedConcepts
          .map(
            (c, idx) => `
              <section class="ps-item">
                <div class="ps-item-head">
                  <span>${idx + 1}. ${escapeHtml(c.title)}</span>
                  <span class="ps-badge concept">${escapeHtml(c.partLabel || c.unitTitle || "개념")}</span>
                </div>
                ${c.shortSummary ? `<p class="ps-exp"><strong>핵심 요약:</strong> ${escapeHtml(c.shortSummary)}</p>` : ""}
                ${c.pitfalls ? `<div class="ps-pitfall"><strong>함정 · 주의:</strong> ${escapeHtml(c.pitfalls)}</div>` : ""}
                ${c.memoryTip ? `<div class="ps-tip"><strong>암기 팁:</strong> ${escapeHtml(c.memoryTip)}</div>` : ""}
              </section>
            `
          )
          .join("")}
      `
      : "";

  const renderQuestionList = (list, startHeading, badgeLabel, badgeClass) => {
    if (list.length === 0) return "";
    return `
      <h2 class="ps-section-title">${startHeading} (${list.length}문항)</h2>
      ${list
        .map((q, idx) => {
          const ans =
            q.question_type === "mcq"
              ? q.answer?.correct_choice_id || "-"
              : q.answer?.model_answer || "-";
          return `
            <section class="ps-item">
              <div class="ps-item-head">
                <span>${idx + 1}. ${escapeHtml(q.id)}</span>
                <span class="ps-badge ${badgeClass}">${escapeHtml(badgeLabel)} · 정답 ${escapeHtml(ans)}</span>
              </div>
              <p class="ps-stem">${escapeHtml(q.stem)}</p>
              ${q.explanation?.core ? `<p class="ps-exp"><strong>정답 핵심 근거:</strong> ${escapeHtml(q.explanation.core)}</p>` : ""}
              ${q.explanation?.pitfalls ? `<div class="ps-pitfall"><strong>함정 · 주의:</strong> ${escapeHtml(q.explanation.pitfalls)}</div>` : ""}
              ${q.explanation?.memory_tip ? `<div class="ps-tip"><strong>암기 팁:</strong> ${escapeHtml(q.explanation.memory_tip)}</div>` : ""}
            </section>
          `;
        })
        .join("")}
    `;
  };

  return `
    <header class="ps-header">
      <h1 class="ps-title">${escapeHtml(certName)} — 암기 요약본</h1>
      <p class="ps-sub">생성 시각: ${escapeHtml(createdAt)} · 총 ${totalCount}항목 (개념 ${pinnedConcepts.length} · 담은 문제 ${pinnedQuestions.length} · 오답노트 ${wrongQuestions.length})</p>
    </header>
    ${conceptsHtml}
    ${renderQuestionList(pinnedQuestions, "2. 담은 핵심 문제 요약", "요약 담기", "unsure")}
    ${renderQuestionList(wrongQuestions, "3. 자동 수집 오답 노트", "오답 노트", "unknown")}
  `;
}
