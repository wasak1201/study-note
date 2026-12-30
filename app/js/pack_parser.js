import {
  CERT_DEFAULTS,
  DEFAULT_ACCENT_COLOR,
  EXAM_LABELS,
  EXAM_SHORT_LABELS,
  escapeHtml,
  getCanonicalPartMeta,
  isValidSemver,
} from "./constants.js";
import { isPersonalStandardZipPack } from "./guard.js";

const VALID_STUDY_TYPES = new Set(["timeline_flow", "ox_compare", "formula_spec"]);
const RE_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

// Strict SVG active-content & external-reference blocker (Codex §150 #4)
const UNSAFE_SVG_PATTERNS = [
  /<script\b/i,
  /<foreignObject\b/i,
  /<iframe\b/i,
  /<object\b/i,
  /<embed\b/i,
  /\bon[a-z]+\s*=/i,
  /javascript\s*:/i,
  /vbscript\s*:/i,
  /data\s*:\s*text\/html/i,
  /(?:href|xlink:href|src)\s*=\s*["']\s*(?:https?:|\/\/)/i,
  /url\(\s*["']?\s*(?:https?:|\/\/)/i,
];

/**
 * Validates that an SVG asset contains no active script, event handlers, foreignObject,
 * or external network references (allows safe standard XML namespaces like xmlns="http://www.w3.org/2000/svg").
 */
export function isSafeSvgText(svgText) {
  if (typeof svgText !== "string" || !svgText.trim()) return false;
  return !UNSAFE_SVG_PATTERNS.some((re) => re.test(svgText));
}

export function assertSafeSvgBytes(assetName, u8Bytes) {
  const text = new TextDecoder("utf-8").decode(u8Bytes);
  if (!isSafeSvgText(text)) {
    throw new Error(`안전하지 않은 SVG 자산 차단('${assetName}'): 스크립트·이벤트 핸들러·외부 참조가 감지되었습니다.`);
  }
}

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

/**
 * Locks authoritative pack format & official trust metadata at import/update time (Codex §154 #4).
 * - Rejects any manifest whose declared `pack_format` conflicts with the actual detected ZIP format
 *   (e.g., a `.studynote.zip` attempting to spoof `pack_format: "standard_cert_zip"`).
 * - Locks `pack_format: "studynote_zip"`, `official: true`, `trust_level: "official"` on the StudyNote path.
 * - Blocks downgrading an existing official pack to a personal local ZIP on update.
 */
export function normalizeAndValidateImportManifest(manifest, detectedFormat, existingPack = null) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest.json 형식이 올바르지 않습니다.");
  }
  if (detectedFormat !== "standard_cert_zip" && detectedFormat !== "studynote_zip") {
    throw new Error(`지원하지 않는 팩 판별 형식입니다: ${detectedFormat}`);
  }

  const declaredFmt =
    typeof manifest.pack_format === "string" && manifest.pack_format.trim()
      ? manifest.pack_format.trim()
      : null;

  if (declaredFmt && declaredFmt !== detectedFormat) {
    throw new Error(
      `팩 형식 메타 충돌: 실제 판별 형식('${detectedFormat}')과 manifest.pack_format('${declaredFmt}')이 불일치하여 가져오기를 거부했습니다.`
    );
  }

  const locked =
    detectedFormat === "studynote_zip"
      ? {
          ...manifest,
          pack_format: "studynote_zip",
          official: true,
          trust_level: "official",
        }
      : {
          ...manifest,
          pack_format: "standard_cert_zip",
        };

  if (existingPack && typeof existingPack === "object") {
    const existingIsOfficial = !isPersonalStandardZipPack(existingPack);
    const incomingIsOfficial = !isPersonalStandardZipPack(locked);
    if (existingIsOfficial && !incomingIsOfficial) {
      throw new Error(
        `팩 보안 등급 충돌: 기존 공식 팩('${existingPack.pack_id}')은 개인 로컬 ZIP으로 덮어쓸 수 없습니다.`
      );
    }
    const existingFmt = existingPack.pack_format || "studynote_zip";
    if (existingFmt !== locked.pack_format) {
      throw new Error(
        `팩 형식 충돌: 기존 팩 형식('${existingFmt}')과 가져온 팩 형식('${locked.pack_format}')이 불일치합니다.`
      );
    }
  }

  return locked;
}

/**
 * Parses an official StudyNote ZIP (`.studynote.zip`) with strict format & SVG validation
 * so parse -> storage -> 9-Gate eligibility can be tested end-to-end (Codex §154 #4).
 */
export function parseStudyNoteZipEntries(filesMap) {
  const decoder = new TextDecoder("utf-8");
  const rawManifest = decodeJson(filesMap, "manifest.json", decoder);
  const questions = filesMap.has("questions.json") ? decodeJson(filesMap, "questions.json", decoder) : [];
  const concepts = filesMap.has("concepts.json") ? decodeJson(filesMap, "concepts.json", decoder) : [];
  const tombstonesPayload = decodeJson(filesMap, "tombstones.json", decoder);

  if (!rawManifest || (!filesMap.has("questions.json") && !filesMap.has("concepts.json"))) {
    throw new Error("필수 파일(manifest.json 및 questions.json/concepts.json 또는 raw/)이 누락된 ZIP입니다.");
  }
  if (!tombstonesPayload) {
    throw new Error("필수 파일(tombstones.json)이 누락되었습니다. 표준 자격증 ZIP 또는 최신 StudyNote 팩을 선택해 주세요.");
  }
  if (!rawManifest.pack_id || !rawManifest.pack_version || !Array.isArray(questions) || !Array.isArray(concepts)) {
    throw new Error("학습 팩 형식이 올바르지 않습니다.");
  }

  const manifest = normalizeAndValidateImportManifest(rawManifest, "studynote_zip");
  const units = filesMap.has("units.json") ? decodeJson(filesMap, "units.json", decoder) || [] : [];
  const passages = filesMap.has("passages.json") ? decodeJson(filesMap, "passages.json", decoder) || [] : [];

  const mimeMap = {
    webp: "image/webp",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    svg: "image/svg+xml",
  };
  const mediaEntriesRaw = [];
  for (const [name, bytes] of filesMap.entries()) {
    if (!name.startsWith("assets/")) continue;
    const ext = name.split(".").pop()?.toLowerCase() || "";
    if (ext === "svg") {
      assertSafeSvgBytes(name, bytes);
    }
    mediaEntriesRaw.push({
      path: name,
      mime_type: mimeMap[ext] || "application/octet-stream",
      bytes,
    });
  }

  return {
    manifest,
    units,
    passages,
    questions,
    concepts,
    tombstonesPayload,
    mediaEntriesRaw,
  };
}

function decodeJson(filesMap, entryName, decoder) {
  const u8 = filesMap.get(entryName);
  if (!u8) return null;
  const text = decoder.decode(u8).replace(/^\uFEFF/, "");
  return JSON.parse(text);
}

/**
 * Parses a Standard Multi-Cert ZIP (`manifest.json`, `raw/textbooks/ch*.json`, `raw/questions/ch*.json`, `assets/*`)
 * into a unified payload ready for atomic IndexedDB import, normalizing canonical part IDs & order.
 */
export function parseStandardCertZipEntries(filesMap) {
  const decoder = new TextDecoder("utf-8");
  const rawManifest = decodeJson(filesMap, "manifest.json", decoder);
  if (!rawManifest || typeof rawManifest !== "object") {
    throw new Error("필수 파일(manifest.json)이 누락되었거나 JSON 형식이 올바르지 않습니다.");
  }
  // Reject conflicting declared pack_format on standard_cert_zip path (Codex §154 #4)
  normalizeAndValidateImportManifest(rawManifest, "standard_cert_zip");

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
  const certIcon = String(
    rawManifest.icon || defaults.icon || (studyType === "formula_spec" ? "gauge" : studyType === "ox_compare" ? "book-open" : "landmark")
  ).trim();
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
    if (ext === "svg") {
      assertSafeSvgBytes(name, bytes);
    }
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

  const registerUnit = (u) => {
    if (!u || !u.unit_id) return;
    const canon = getCanonicalPartMeta(certId, u.unit_id, u.title, u.order);
    if (!unitMap.has(canon.unit_id)) {
      unitMap.set(canon.unit_id, {
        ...u,
        unit_id: canon.unit_id,
        exam_id: certId,
        title: canon.title,
        order: canon.order,
      });
    }
  };

  for (let tIdx = 0; tIdx < textbookFiles.length; tIdx++) {
    const fname = textbookFiles[tIdx];
    const doc = decodeJson(filesMap, fname, decoder);
    if (!doc || typeof doc !== "object") continue;

    for (const u of doc.units || []) registerUnit(u);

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
      const rawPartLabel = String(c.part_label || docPartLabel || unitMap.get(unitId)?.title || "기본 파트").trim();
      const canon = getCanonicalPartMeta(certId, unitId, rawPartLabel, unitMap.get(unitId)?.order ?? tIdx + 1);
      registerUnit({ unit_id: canon.unit_id, title: canon.title, order: canon.order, parent_unit_id: null });

      concepts.push({
        ...c,
        concept_id: cid,
        revision: Number.isInteger(c.revision) && c.revision >= 1 ? c.revision : 1,
        exam_id: certId,
        unit_id: canon.unit_id,
        unit_title: String(c.unit_title || chapterTitle).trim(),
        unit_order: Number.isFinite(Number(c.unit_order)) ? Number(c.unit_order) : tIdx + 1,
        part_label: canon.title,
        part_order: canon.order,
        chapter_id: String(c.chapter_id || chapterId).trim(),
        chapter_code: chapterCode,
        chapter_title: String(c.chapter_title || c.unit_title || chapterTitle).trim(),
        chapter_order: tIdx + 1,
        media: normalizeMediaList(c.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  if (concepts.length === 0 && filesMap.has("concepts.json")) {
    const topConcepts = decodeJson(filesMap, "concepts.json", decoder) || [];
    for (let i = 0; i < topConcepts.length; i++) {
      const c = topConcepts[i];
      if (!c || !c.concept_id || seenConceptIds.has(c.concept_id)) continue;
      seenConceptIds.add(c.concept_id);
      const canon = getCanonicalPartMeta(certId, c.unit_id, c.part_label || c.unit_title, c.unit_order);
      concepts.push({
        ...c,
        exam_id: certId,
        part_label: canon.title,
        part_order: canon.order,
        media: normalizeMediaList(c.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

  for (let qfIdx = 0; qfIdx < questionFiles.length; qfIdx++) {
    const fname = questionFiles[qfIdx];
    const doc = decodeJson(filesMap, fname, decoder);
    if (!doc || typeof doc !== "object") continue;

    for (const u of doc.units || []) registerUnit(u);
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
      const canon = getCanonicalPartMeta(certId, unitId, unitMap.get(unitId)?.title || unitId, unitMap.get(unitId)?.order ?? unitMap.size + 1);
      registerUnit({ unit_id: canon.unit_id, title: canon.title, order: canon.order, parent_unit_id: null });

      questions.push({
        ...q,
        id: qid,
        revision: Number.isInteger(q.revision) && q.revision >= 1 ? q.revision : 1,
        exam_id: certId,
        unit_id: canon.unit_id,
        chapter_code: q.chapter_code || chapterCode,
        question_type: q.question_type || "mcq",
        media: normalizeMediaList(q.media, resolveAssetPath),
        _pack_format: "standard_cert_zip",
      });
    }
  }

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
 * Builds clean A4 print-ready HTML STRICTLY for user-manually-saved Memorization Summary items.
 * Never includes Wrong Note or Bookmark lists automatically (REQ §16, §17).
 * Supports embedded photos/SVGs, timelines, comparison tables, pitfalls, and memory tips.
 */
export function formatPrintTimestamp(raw) {
  const s = String(raw || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/.exec(s);
  if (m) return `${m[1]}.${m[2]}.${m[3]} ${m[4]}:${m[5]}`;
  return s;
}

export function buildSummaryPrintHtml({
  certName,
  createdAt,
  pinnedConcepts = [],
  pinnedQuestions = [],
  maskedQuestionIds = new Set(),
}) {
  const formattedCreatedAt = formatPrintTimestamp(createdAt);
  const maskSet = maskedQuestionIds instanceof Set ? maskedQuestionIds : new Set(maskedQuestionIds || []);
  const visibleQuestions = pinnedQuestions.filter((q) => q && !maskSet.has(q.id));
  const hiddenCount = pinnedQuestions.length - visibleQuestions.length;
  const totalCount = pinnedConcepts.length + visibleQuestions.length;

  const renderTablePrint = (tbl) => {
    if (!tbl || !Array.isArray(tbl.headers) || !Array.isArray(tbl.rows) || tbl.rows.length === 0) return "";
    return `
      <table class="ps-table">
        <thead><tr>${tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
        <tbody>${tbl.rows
          .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
          .join("")}</tbody>
      </table>
    `;
  };

  const renderTimelinePrint = (timeline) => {
    if (!Array.isArray(timeline) || timeline.length === 0) return "";
    return `
      <ul class="ps-timeline">
        ${timeline
          .map((ev) => `<li><strong>${escapeHtml(ev.yearLabel || "")}</strong> — ${escapeHtml(ev.summary || "")}</li>`)
          .join("")}
      </ul>
    `;
  };

  const conceptsHtml =
    pinnedConcepts.length > 0
      ? `
        <h2 class="ps-section-title">1. 직접 담은 핵심 개념 (${pinnedConcepts.length}건)</h2>
        ${pinnedConcepts
          .map((c, idx) => {
            const rawTitle = String(c.title || "").trim();
            const hasLeadingNum = /^\d+(?:-\d+)?\.\s/.test(rawTitle);
            const displayTitle = hasLeadingNum ? rawTitle : `${idx + 1}. ${rawTitle}`;
            return `
              <section class="ps-item">
                <div class="ps-item-head">
                  <span>${escapeHtml(displayTitle)}</span>
                  <span class="ps-badge concept">${escapeHtml(c.partLabel || c.unitTitle || "개념")}</span>
                </div>
                ${c.revision2027Tag ? `<p class="ps-exp"><strong>개정 기준:</strong> ${escapeHtml(c.revision2027Tag)}</p>` : ""}
                ${
                  Array.isArray(c.coverageTopics) && c.coverageTopics.length > 0
                    ? `<p class="ps-exp"><strong>출제기준 항목:</strong> ${c.coverageTopics.map((t) => escapeHtml(t)).join(" · ")}</p>`
                    : ""
                }
                ${c.exam1LineNote ? `<p class="ps-exp"><strong>시험장 1줄 요약:</strong> ${escapeHtml(c.exam1LineNote)}</p>` : ""}
                ${c.shortSummary ? `<p class="ps-exp"><strong>핵심 흐름:</strong> ${escapeHtml(c.shortSummary)}</p>` : ""}
                ${c.printBodyHtml ? `<div class="ps-prose">${c.printBodyHtml}</div>` : ""}
                ${c.printMediaHtml ? `<div class="ps-media-grid">${c.printMediaHtml}</div>` : ""}
                ${renderTimelinePrint(c.visual?.timeline)}
                ${renderTablePrint(c.comparisonTable || c.visual?.comparisonTable)}
                ${
                  Array.isArray(c.syntaxAndShortcuts) && c.syntaxAndShortcuts.length > 0
                    ? `<ul class="ps-timeline">${c.syntaxAndShortcuts
                        .map((s) => `<li><strong>${escapeHtml(s.label || "구문")}:</strong> <code>${escapeHtml(s.code || "")}</code></li>`)
                        .join("")}</ul>`
                    : ""
                }
                ${c.practicalUiFlow ? `<p class="ps-exp"><strong>실무 메뉴 흐름:</strong> ${escapeHtml(c.practicalUiFlow)}</p>` : ""}
                ${
                  Array.isArray(c.trapPatterns) && c.trapPatterns.length > 0
                    ? `<ul class="ps-timeline">${c.trapPatterns
                        .map(
                          (tp) =>
                            `<li><strong>정설:</strong> ${escapeHtml(tp.correctRule || "")}${
                              tp.wrongTwist ? ` / <strong>함정:</strong> ${escapeHtml(tp.wrongTwist)}` : ""
                            }</li>`
                        )
                        .join("")}</ul>`
                    : ""
                }
                ${
                  Array.isArray(c.cbtNewTypePoints) && c.cbtNewTypePoints.length > 0
                    ? `<ul class="ps-timeline">${c.cbtNewTypePoints.map((pt) => `<li><strong>CBT 포인트:</strong> ${escapeHtml(pt)}</li>`).join("")}</ul>`
                    : ""
                }
                ${c.pitfalls ? `<div class="ps-pitfall"><strong>함정 · 주의:</strong> ${escapeHtml(c.pitfalls)}</div>` : ""}
                ${c.memoryTip && c.memoryTip !== c.exam1LineNote ? `<div class="ps-tip"><strong>암기 팁:</strong> ${escapeHtml(c.memoryTip)}</div>` : ""}
              </section>
            `;
          })
          .join("")}
      `
      : "";

  const questionsHtml =
    visibleQuestions.length > 0
      ? `
        <h2 class="ps-section-title">${pinnedConcepts.length > 0 ? "2" : "1"}. 직접 담은 핵심 문제 (${visibleQuestions.length}문항)</h2>
        ${visibleQuestions
          .map((q, idx) => {
            const ans =
              q.question_type === "mcq"
                ? q.answer?.correct_choice_id || "-"
                : q.answer?.model_answer || "-";
            const cnotes = q.explanation?.choice_notes
              ? Object.entries(q.explanation.choice_notes)
                  .filter(([, v]) => v)
                  .map(([k, v]) => `<li><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</li>`)
                  .join("")
              : "";
            return `
              <section class="ps-item">
                <div class="ps-item-head">
                  <span>${idx + 1}. ${escapeHtml(q.id)}</span>
                  <span class="ps-badge unsure">직접 담은 문제 · 정답 ${escapeHtml(ans)}</span>
                </div>
                <p class="ps-stem">${escapeHtml(q.stem)}</p>
                ${q.stimulus_box ? `<div class="ps-stimulus">${escapeHtml(q.stimulus_box)}</div>` : ""}
                ${q.explanation?.core ? `<p class="ps-exp"><strong>정답 핵심 근거:</strong> ${escapeHtml(q.explanation.core)}</p>` : ""}
                ${cnotes ? `<ul class="ps-choice-notes">${cnotes}</ul>` : ""}
                ${q.explanation?.pitfalls ? `<div class="ps-pitfall"><strong>함정 · 주의:</strong> ${escapeHtml(q.explanation.pitfalls)}</div>` : ""}
                ${q.explanation?.memory_tip ? `<div class="ps-tip"><strong>암기 팁:</strong> ${escapeHtml(q.explanation.memory_tip)}</div>` : ""}
              </section>
            `;
          })
          .join("")}
      `
      : "";

  return `
    <header class="ps-header">
      <h1 class="ps-title">${escapeHtml(certName)} — 개인 암기 요약본</h1>
      <p class="ps-sub">생성 시각: ${escapeHtml(formattedCreatedAt)} · 직접 담은 자료 총 ${totalCount}건 (개념 ${pinnedConcepts.length} · 문제 ${visibleQuestions.length})${
        hiddenCount > 0 ? ` · 진행 중 모의고사 문항 ${hiddenCount}건 자동 제외` : ""
      }</p>
    </header>
    ${conceptsHtml}
    ${questionsHtml}
  `;
}
