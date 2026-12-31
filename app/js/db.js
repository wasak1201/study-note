import {
  DB_NAME,
  DB_VERSION,
  EXAM_LABELS,
  EXAM_PAST_CONFIG,
  KH_MOCK_EXAM_CONFIG,
  PACK_TYPE_LABELS,
  addDaysKst,
  compareSemver,
  createSessionId,
  getActivePackIdsForExam,
  getCanonicalPartMeta,
  getKstDateString,
  getKstIsoNow,
  isValidSemver,
  makeMediaKey,
  makePassageKey,
} from "./constants.js";
import { evaluateQuestionEligibility, isPersonalStandardZipPack } from "./guard.js";
import { assessActiveSessionRestore, validateBackupStructureSync } from "./backup.js";
import {
  buildMockSummaryFromGraded,
  evaluateMockSessionTxState,
  evaluateSessionMutationTxState,
  evaluateSessionStartTxState,
  gradeRealisticMockExam,
  isBulkQuizMode,
  isValidAnswerTokenForQuestion,
  isValidFiveChoiceMcq,
  isValidFourChoiceMcq,
  mergePastExamRecord,
  validateCa1SubjectDistribution,
  validateMockPointMap,
  validatePastExamPointMap,
} from "./mock_exam.js";
import { normalizeAndValidateImportManifest } from "./pack_parser.js";
import {
  findPastExamDuplicate,
  getUserPastPackId,
  validateOfficialPastSessionQuestions,
} from "./past_exam.js";

let dbPromise = null;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction error"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

function safeAbort(tx) {
  try {
    tx.abort();
  } catch {
    // Already aborted or inactive
  }
}

function buildTargetStandardsByExam(packs, settings) {
  const map = new Map();
  // Authoritative sources ONLY: pack manifest standard_versions_by_exam and explicit settings override.
  // Never fall back to question.validity.standard_version (Critical #3).
  const sortedPacks = [...packs].sort((a, b) =>
    String(a.installed_at || "").localeCompare(String(b.installed_at || ""))
  );
  for (const pack of sortedPacks) {
    const byExam = pack.standard_versions_by_exam;
    if (byExam && typeof byExam === "object") {
      for (const [eid, std] of Object.entries(byExam)) {
        if (typeof std === "string" && std.trim()) {
          map.set(eid, std.trim());
        }
      }
    }
  }
  const overrides = settings?.target_standards_by_exam;
  if (overrides && typeof overrides === "object") {
    for (const [eid, std] of Object.entries(overrides)) {
      if (typeof std === "string" && std.trim()) {
        map.set(eid, std.trim());
      }
    }
  }
  return map;
}

function extractPackExamIds(manifest, questions) {
  const set = new Set();
  if (Array.isArray(manifest.exam_ids)) {
    for (const e of manifest.exam_ids) {
      if (typeof e === "string" && e.trim()) set.add(e.trim());
    }
  }
  for (const q of questions || []) {
    if (q && typeof q.exam_id === "string" && q.exam_id.trim()) {
      set.add(q.exam_id.trim());
    }
  }
  return Array.from(set);
}

/**
 * Opens IndexedDB with 7 strictly separated stores:
 * packs, questions, media, study_progress, study_logs, settings, tombstones
 */
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("packs")) {
        db.createObjectStore("packs", { keyPath: "pack_id" });
      }
      if (!db.objectStoreNames.contains("questions")) {
        const qs = db.createObjectStore("questions", { keyPath: "id" });
        qs.createIndex("by_exam", "exam_id", { unique: false });
        qs.createIndex("by_unit", "unit_id", { unique: false });
        qs.createIndex("by_pack", "_pack_id", { unique: false });
        qs.createIndex("by_status", "status", { unique: false });
      }
      if (!db.objectStoreNames.contains("concepts")) {
        const cs = db.createObjectStore("concepts", { keyPath: "concept_id" });
        cs.createIndex("by_exam", "exam_id", { unique: false });
        cs.createIndex("by_unit", "unit_id", { unique: false });
        cs.createIndex("by_pack", "_pack_id", { unique: false });
      }
      if (!db.objectStoreNames.contains("media")) {
        db.createObjectStore("media", { keyPath: "asset_key" });
      }
      if (!db.objectStoreNames.contains("study_progress")) {
        const sp = db.createObjectStore("study_progress", { keyPath: "question_id" });
        sp.createIndex("by_exam", "exam_id", { unique: false });
        sp.createIndex("by_next_review", "next_review_date", { unique: false });
        sp.createIndex("by_unresolved", "unresolved", { unique: false });
      }
      if (!db.objectStoreNames.contains("study_logs")) {
        const sl = db.createObjectStore("study_logs", { keyPath: "submit_key" });
        sl.createIndex("by_date", "date_kst", { unique: false });
        sl.createIndex("by_question", "question_id", { unique: false });
        sl.createIndex("by_session", "session_id", { unique: false });
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("tombstones")) {
        db.createObjectStore("tombstones", { keyPath: "tombstone_key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export async function getAllFromStore(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, "readonly");
  return reqToPromise(tx.objectStore(storeName).getAll());
}

export async function getSetting(key, defaultValue = null) {
  const db = await openDB();
  const tx = db.transaction("settings", "readonly");
  const row = await reqToPromise(tx.objectStore("settings").get(key));
  return row ? row.value : defaultValue;
}

export async function setSetting(key, value) {
  const db = await openDB();
  const tx = db.transaction("settings", "readwrite");
  try {
    tx.objectStore("settings").put({ key, value, updated_at: getKstIsoNow() });
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
  await txDone(tx);
}

export async function getMediaBlob(assetKey) {
  const db = await openDB();
  const tx = db.transaction("media", "readonly");
  const row = await reqToPromise(tx.objectStore("media").get(assetKey));
  return row ? row.blob : null;
}

export async function loadSnapshot() {
  const [packs, questions, concepts, progressList, logs, settingsList, tombstones, mediaRows] =
    await Promise.all([
      getAllFromStore("packs"),
      getAllFromStore("questions"),
      getAllFromStore("concepts"),
      getAllFromStore("study_progress"),
      getAllFromStore("study_logs"),
      getAllFromStore("settings"),
      getAllFromStore("tombstones"),
      getAllFromStore("media"),
    ]);

  const settings = {};
  for (const s of settingsList) {
    settings[s.key] = s.value;
  }

  const progressMap = new Map(progressList.map((p) => [p.question_id, p]));
  const tombstoneKeys = new Set(tombstones.map((t) => `${t.question_id}::${t.revision}`));
  const mediaKeys = new Set(mediaRows.map((m) => m.asset_key));

  // Pack-scoped passage map (MVP_CODE_AUDIT Major #6) + canonicalized unit map
  const passageMap = new Map();
  const unitMap = new Map();
  for (const pack of packs) {
    for (const p of pack.passages || []) {
      passageMap.set(makePassageKey(pack.pack_id, p.passage_id), p);
    }
    for (const u of pack.units || []) {
      const canon = getCanonicalPartMeta(u.exam_id || pack.cert_id || pack.exam_ids?.[0], u.unit_id, u.title, u.order);
      unitMap.set(canon.unit_id, {
        ...u,
        unit_id: canon.unit_id,
        title: canon.title,
        order: canon.order,
      });
    }
  }

  const tombstoneMeta = settings.tombstone_meta || {
    generation: 0,
    pc_confirmed: true,
    by_exam: {},
    last_checked_at: null,
  };
  if (!tombstoneMeta.by_exam || typeof tombstoneMeta.by_exam !== "object") {
    tombstoneMeta.by_exam = {};
  }

  const targetStandardsByExam = buildTargetStandardsByExam(packs, settings);

  return {
    packs,
    packMap: new Map(packs.map((p) => [p.pack_id, p])),
    questions,
    concepts,
    storedConceptMap: new Map(concepts.map((c) => [c.concept_id, c])),
    progressList,
    progressMap,
    logs,
    settings,
    tombstones,
    tombstoneKeys,
    tombstoneMeta,
    passageMap,
    unitMap,
    mediaKeys,
    targetStandardsByExam,
  };
}

/**
 * Merges a single tombstone monotonically:
 * - Always recomputes tombstone_key from (question_id, revision)
 * - Once invalidated_for_stats is true, it can NEVER be reverted to false (MVP_CODE_AUDIT Major #10)
 */
async function mergeTombstonesInTx(tombStore, incomingList) {
  for (const t of incomingList || []) {
    if (!t || typeof t.question_id !== "string" || !Number.isInteger(t.revision) || t.revision < 1) {
      throw new Error(`유효하지 않은 중지 목록 항목입니다: ${JSON.stringify(t)}`);
    }
    const tombstone_key = `${t.question_id}::${t.revision}`;
    const existing = await reqToPromise(tombStore.get(tombstone_key));
    const mergedInvalidated = Boolean(existing?.invalidated_for_stats) || Boolean(t.invalidated_for_stats);
    tombStore.put({
      ...(existing || {}),
      ...t,
      tombstone_key,
      invalidated_for_stats: mergedInvalidated,
    });
  }
}

const VALID_PACK_TYPES = new Set(["full", "questions", "textbook"]);

/**
 * Validates pack_type against actual questions/concepts payloads before DB install/replace.
 * - Legacy packs without manifest.pack_type keep content-based inference.
 * - Declared pack_type must strictly match actual payload:
 *   full => questions > 0 && concepts > 0
 *   questions => questions > 0 && concepts === 0
 *   textbook => concepts > 0 && questions === 0
 * - Rejects expectedPackType mismatch and cross-type overwrite on an existing pack_id.
 */
export function validatePackTypeAndContents({
  manifest,
  questions = [],
  concepts = [],
  expectedPackType = null,
  existingPack = null,
}) {
  if (!Array.isArray(questions) || !Array.isArray(concepts)) {
    throw new Error("학습 팩의 questions/concepts 형식이 올바르지 않습니다.");
  }
  const qLen = questions.length;
  const cLen = concepts.length;

  let resolvedPackType;
  if (manifest?.pack_type !== undefined && manifest?.pack_type !== null && manifest?.pack_type !== "") {
    if (!VALID_PACK_TYPES.has(manifest.pack_type)) {
      throw new Error(`지원하지 않는 팩 유형입니다: '${manifest.pack_type}' (허용: full | questions | textbook)`);
    }
    resolvedPackType = manifest.pack_type;
  } else {
    if (qLen > 0 && cLen > 0) resolvedPackType = "full";
    else if (cLen > 0 && qLen === 0) resolvedPackType = "textbook";
    else if (qLen > 0 && cLen === 0) resolvedPackType = "questions";
    else throw new Error("문항과 개념이 모두 비어 있는 학습 팩은 설치할 수 없습니다.");
  }

  if (resolvedPackType === "full" && (qLen === 0 || cLen === 0)) {
    throw new Error(
      `팩 내용 불일치: '전체 통합본 팩(full)'은 문항과 개념이 모두 1건 이상 포함되어야 합니다 (현재 문항 ${qLen}건, 개념 ${cLen}건).`
    );
  }
  if (resolvedPackType === "questions" && (qLen === 0 || cLen > 0)) {
    throw new Error(
      `팩 내용 불일치: '문제 팩(questions)'은 문항만 포함해야 합니다 (현재 문항 ${qLen}건, 개념 ${cLen}건).`
    );
  }
  if (resolvedPackType === "textbook" && (cLen === 0 || qLen > 0)) {
    throw new Error(
      `팩 내용 불일치: '기본서 팩(textbook)'은 개념만 포함해야 합니다 (현재 문항 ${qLen}건, 개념 ${cLen}건).`
    );
  }

  if (expectedPackType && resolvedPackType !== expectedPackType) {
    throw new Error(
      `팩 유형 불일치: '${PACK_TYPE_LABELS[expectedPackType] || expectedPackType}' 불러오기를 선택했으나, 이 파일은 '${
        PACK_TYPE_LABELS[resolvedPackType] || resolvedPackType
      }'입니다.`
    );
  }

  if (existingPack) {
    const existingType =
      existingPack.pack_type ||
      (Number(existingPack.question_count || 0) > 0 && Number(existingPack.concept_count || 0) > 0
        ? "full"
        : Number(existingPack.concept_count || 0) > 0 && Number(existingPack.question_count || 0) === 0
        ? "textbook"
        : "questions");
    if (existingType !== resolvedPackType) {
      throw new Error(
        `동일 pack_id 유형 충돌 거부: 기존 '${PACK_TYPE_LABELS[existingType] || existingType}'을(를) '${
          PACK_TYPE_LABELS[resolvedPackType] || resolvedPackType
        }'으로 덮어쓸 수 없습니다.`
      );
    }
  }

  return resolvedPackType;
}

/**
 * Atomically imports a validated .studynote.zip pack.
 * Fixes MVP_CODE_AUDIT Critical #1, #2 & Major #6, #10:
 * - Requires valid tombstones payload (never defaults missing tombstones to empty)
 * - Rejects pack_type vs payload mismatch and cross-type overwrite before touching stores
 * - Rejects pack SemVer downgrade and per-question revision downgrade
 * - Rejects cross-pack question ID collision
 * - Clears old media of the same pack_id before inserting version-scoped media keys
 * - Unlocks per-exam pc_confirmed ONLY when incoming generation >= existing required generation for that exam
 * - Explicit tx.abort() on any error
 */
export async function importPackAtomic(parsedPack) {
  const {
    manifest,
    units,
    passages,
    questions = [],
    concepts = [],
    tombstonesPayload,
    mediaEntries = [],
    expectedPackType = null,
    detectedFormat = "studynote_zip",
  } = parsedPack;
  if (!tombstonesPayload || !Number.isInteger(tombstonesPayload.tombstone_generation) || !Array.isArray(tombstonesPayload.tombstones)) {
    throw new Error("중지 목록(tombstones.json)이 누락되었거나 형식이 손상되었습니다.");
  }

  // Lock authoritative format & reject conflicting declared pack_format BEFORE touching DB (Codex §154 #4)
  const preLockedManifest = normalizeAndValidateImportManifest(manifest, detectedFormat);

  const resolvedPackType = validatePackTypeAndContents({
    manifest: preLockedManifest,
    questions,
    concepts,
    expectedPackType,
  });

  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction(["packs", "questions", "concepts", "media", "tombstones", "settings"], "readwrite");

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const cStore = tx.objectStore("concepts");
    const mediaStore = tx.objectStore("media");
    const tombStore = tx.objectStore("tombstones");
    const setStore = tx.objectStore("settings");

    // 1. Strict SemVer validation, format/trust downgrade guard & pack version downgrade guard
    if (!isValidSemver(preLockedManifest.pack_version) || !isValidSemver(preLockedManifest.min_app_version)) {
      throw new Error(
        `비정상 SemVer 형식 거부: pack_version='${preLockedManifest.pack_version}', min_app_version='${preLockedManifest.min_app_version}' (형식: x.y.z)`
      );
    }
    const existingPack = await reqToPromise(packStore.get(preLockedManifest.pack_id));
    const lockedManifest = normalizeAndValidateImportManifest(preLockedManifest, detectedFormat, existingPack);

    if (existingPack) {
      if (!isPersonalStandardZipPack(lockedManifest)) {
        validatePackTypeAndContents({
          manifest: lockedManifest,
          questions,
          concepts,
          expectedPackType,
          existingPack,
        });
      }
      const cmp = compareSemver(lockedManifest.pack_version, existingPack.pack_version);
      if (cmp === null || cmp < 0) {
        throw new Error(
          `구버전 또는 비정상 버전 문제팩 거부: 현재 '${existingPack.pack_version}', 가져온 파일 '${lockedManifest.pack_version}'`
        );
      }
    }

    // 2. Cross-pack ID collision & per-question revision downgrade guard (Critical #2)
    for (const q of questions) {
      const existingById = await reqToPromise(qStore.get(q.id));
      if (existingById) {
        if (existingById._pack_id !== manifest.pack_id) {
          throw new Error(
            `문항 ID 충돌: '${q.id}'가 이미 다른 문제팩('${existingById._pack_id}')에 존재합니다.`
          );
        }
        if (Number(q.revision) < Number(existingById.revision)) {
          throw new Error(
            `문항 판번호 역행 거부: '${q.id}' (현재 rev.${existingById.revision} > 가져온 rev.${q.revision})`
          );
        }
      }
    }
    for (const c of concepts) {
      if (!c || typeof c.concept_id !== "string" || !c.concept_id.trim()) {
        throw new Error("기본서 개념(concepts.json)에 유효한 concept_id가 없습니다.");
      }
      const existingC = await reqToPromise(cStore.get(c.concept_id));
      if (existingC && existingC._pack_id !== manifest.pack_id) {
        throw new Error(
          `개념 ID 충돌: '${c.concept_id}'가 이미 다른 팩('${existingC._pack_id}')에 존재합니다.`
        );
      }
    }

    // 3. Monotonic tombstone merge (Major #10)
    await mergeTombstonesInTx(tombStore, tombstonesPayload.tombstones);

    // 4. Per-exam tombstone generation & PC confirmation check (Critical #1)
    const existingMetaRow = await reqToPromise(setStore.get("tombstone_meta"));
    const prevMeta = existingMetaRow?.value || {
      generation: 0,
      pc_confirmed: true,
      by_exam: {},
      last_checked_at: null,
    };
    const byExam = { ...(prevMeta.by_exam || {}) };
    const incomingGlobalGen = Number(tombstonesPayload.tombstone_generation);
    const incomingByExamGen = tombstonesPayload.tombstone_generations_by_exam || {};
    const packExams = Array.from(
      new Set([
        ...extractPackExamIds(manifest, questions),
        ...concepts.map((c) => c.exam_id).filter(Boolean),
      ])
    );

    const lockedExamsAfterImport = [];
    for (const eid of packExams) {
      const prevExam = byExam[eid] || { generation: 0, pc_confirmed: prevMeta.pc_confirmed !== false };
      const incomingExamGen = Number(
        Object.prototype.hasOwnProperty.call(incomingByExamGen, eid)
          ? incomingByExamGen[eid]
          : incomingGlobalGen
      );
      const requiredGen = Math.max(Number(prevExam.generation || 0), Number(prevMeta.generation || 0));

      // Unlock ONLY when incoming pack generation meets/exceeds required generation AND pack is not stale
      if (incomingExamGen >= requiredGen) {
        byExam[eid] = {
          generation: Math.max(requiredGen, incomingExamGen),
          pc_confirmed: true,
          last_checked_at: nowIso,
        };
      } else {
        // Stale pack cannot unlock PC confirmation lock!
        byExam[eid] = {
          generation: requiredGen,
          pc_confirmed: false,
          last_checked_at: prevExam.last_checked_at || null,
        };
        lockedExamsAfterImport.push(eid);
      }
    }

    const nextGlobalGen = Math.max(Number(prevMeta.generation || 0), incomingGlobalGen);
    const allExamsConfirmed = Object.values(byExam).every((e) => e.pc_confirmed === true);

    setStore.put({
      key: "tombstone_meta",
      value: {
        generation: nextGlobalGen,
        pc_confirmed: prevMeta.pc_confirmed === false ? allExamsConfirmed && lockedExamsAfterImport.length === 0 : allExamsConfirmed,
        by_exam: byExam,
        last_checked_at: nowIso,
      },
      updated_at: nowIso,
    });

    // 5. Replace questions & concepts belonging ONLY to this pack_id (NEVER touches study_progress or study_logs)
    const existingQuestions = await reqToPromise(qStore.index("by_pack").getAll(lockedManifest.pack_id));
    for (const oldQ of existingQuestions) {
      qStore.delete(oldQ.id);
    }
    for (const q of questions) {
      qStore.put({
        ...q,
        _pack_id: lockedManifest.pack_id,
        _pack_version: lockedManifest.pack_version,
        _pack_format: lockedManifest.pack_format,
      });
    }

    const existingConcepts = await reqToPromise(cStore.index("by_pack").getAll(lockedManifest.pack_id));
    for (const oldC of existingConcepts) {
      cStore.delete(oldC.concept_id);
    }
    for (const c of concepts) {
      cStore.put({
        ...c,
        _pack_id: lockedManifest.pack_id,
        _pack_version: lockedManifest.pack_version,
        _pack_format: lockedManifest.pack_format,
      });
    }

    // 6. Clear old media for this pack_id before writing version-scoped media (Major #6)
    const allMedia = await reqToPromise(mediaStore.getAll());
    for (const oldM of allMedia) {
      if (oldM.pack_id === lockedManifest.pack_id) {
        mediaStore.delete(oldM.asset_key);
      }
    }
    for (const m of mediaEntries) {
      mediaStore.put({
        asset_key: makeMediaKey(lockedManifest.pack_id, lockedManifest.pack_version, m.path),
        pack_id: lockedManifest.pack_id,
        pack_version: lockedManifest.pack_version,
        path: m.path,
        mime_type: m.mime_type,
        blob: m.blob,
      });
    }

    // 7. Save pack metadata using ONLY authoritative lockedManifest & manifest-declared standards (Codex §154 #4)
    const stdByExam =
      lockedManifest.standard_versions_by_exam && typeof lockedManifest.standard_versions_by_exam === "object"
        ? { ...lockedManifest.standard_versions_by_exam }
        : {};

    packStore.put({
      ...lockedManifest,
      pack_type: resolvedPackType,
      concept_count: concepts.length,
      exam_ids: packExams,
      standard_versions_by_exam: stdByExam,
      units,
      passages,
      installed_at: nowIso,
    });

    await txDone(tx);
    return {
      pack_id: lockedManifest.pack_id,
      pack_version: lockedManifest.pack_version,
      pack_type: resolvedPackType,
      pack_format: lockedManifest.pack_format,
      question_count: questions.length,
      concept_count: concepts.length,
      tombstone_generation: nextGlobalGen,
      locked_exams: lockedExamsAfterImport,
    };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Confirms PC latest tombstones.json directly (for unlocking a newly restored device without re-importing packs).
 */
export async function applyPcTombstonesAtomic(tombstonesPayload) {
  if (
    !tombstonesPayload ||
    !Number.isInteger(tombstonesPayload.tombstone_generation) ||
    tombstonesPayload.tombstone_generation < 0 ||
    !Array.isArray(tombstonesPayload.tombstones)
  ) {
    throw new Error("올바른 PC 중지 목록(tombstones.json) 형식이 아닙니다.");
  }

  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction(["tombstones", "settings"], "readwrite");
  try {
    const tombStore = tx.objectStore("tombstones");
    const setStore = tx.objectStore("settings");

    await mergeTombstonesInTx(tombStore, tombstonesPayload.tombstones);

    const prevRow = await reqToPromise(setStore.get("tombstone_meta"));
    const prevMeta = prevRow?.value || { generation: 0, pc_confirmed: true, by_exam: {} };
    const incomingGen = tombstonesPayload.tombstone_generation;
    const requiredGlobal = Number(prevMeta.generation || 0);

    if (incomingGen < requiredGlobal) {
      throw new Error(
        `구세대 중지 목록 거부: 현재 요구 세대 ${requiredGlobal}, 불러온 파일 세대 ${incomingGen}`
      );
    }

    const nextByExam = {};
    const incomingByExam = tombstonesPayload.tombstone_generations_by_exam || {};
    const allExamKeys = new Set([
      ...Object.keys(prevMeta.by_exam || {}),
      ...Object.keys(incomingByExam),
    ]);
    for (const eid of allExamKeys) {
      const reqE = Number(prevMeta.by_exam?.[eid]?.generation || 0);
      const incE = Number(
        Object.prototype.hasOwnProperty.call(incomingByExam, eid) ? incomingByExam[eid] : incomingGen
      );
      if (incE < reqE) {
        nextByExam[eid] = { generation: reqE, pc_confirmed: false, last_checked_at: prevMeta.by_exam?.[eid]?.last_checked_at || null };
      } else {
        nextByExam[eid] = { generation: incE, pc_confirmed: true, last_checked_at: nowIso };
      }
    }

    const allConfirmed = Object.values(nextByExam).every((e) => e.pc_confirmed === true);
    setStore.put({
      key: "tombstone_meta",
      value: {
        generation: Math.max(requiredGlobal, incomingGen),
        pc_confirmed: allConfirmed,
        by_exam: nextByExam,
        last_checked_at: nowIso,
      },
      updated_at: nowIso,
    });

    await txDone(tx);
    return { generation: Math.max(requiredGlobal, incomingGen), pc_confirmed: allConfirmed };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

export async function deletePackAtomic(packId) {
  const db = await openDB();
  const tx = db.transaction(["packs", "questions", "concepts", "media"], "readwrite");
  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const cStore = tx.objectStore("concepts");
    const mediaStore = tx.objectStore("media");

    const packQs = await reqToPromise(qStore.index("by_pack").getAll(packId));
    for (const q of packQs) {
      qStore.delete(q.id);
    }
    const packCs = await reqToPromise(cStore.index("by_pack").getAll(packId));
    for (const c of packCs) {
      cStore.delete(c.concept_id);
    }
    const allMedia = await reqToPromise(mediaStore.getAll());
    for (const m of allMedia) {
      if (m.pack_id === packId) {
        mediaStore.delete(m.asset_key);
      }
    }
    packStore.delete(packId);
    await txDone(tx);
    return { pack_id: packId, removed_questions: packQs.length, removed_concepts: packCs.length };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Atomically saves a user-registered official_past question into the local personal past-exam container pack.
 * Guarantees:
 * - Works even when 0 packs/questions exist in DB
 * - Rejects duplicate (exam_id, exam_round, question_number) across ALL packs in DB
 * - Preserves all existing study_progress, study_logs, tombstones, and PC lock state untouched
 * - Explicit tx.abort() on any error
 */
export async function saveUserPastQuestionAtomic(question) {
  if (!question || question.source_type !== "official_past" || !question.past_exam) {
    throw new Error("유효한 공식 기출(official_past) 문항 객체가 아닙니다.");
  }
  const examId = question.exam_id;
  const cfg = EXAM_PAST_CONFIG[examId];
  if (!cfg || cfg.enabled !== true) {
    throw new Error(cfg?.reason || "이 자격증은 공식 기출 직접 등록을 지원하지 않습니다.");
  }

  const localPackId = getUserPastPackId(examId);
  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction(["packs", "questions"], "readwrite");

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");

    const allQuestions = await reqToPromise(qStore.getAll());
    const dup = findPastExamDuplicate(
      allQuestions,
      examId,
      question.past_exam.exam_round,
      question.past_exam.question_number,
      question.id
    );
    if (dup) {
      throw new Error(
        `중복 기출 거부: 제${question.past_exam.exam_round}회 ${question.past_exam.question_number}번 문항이 이미 등록되어 있습니다 (${dup.id}).`
      );
    }

    const existingById = await reqToPromise(qStore.get(question.id));
    if (existingById) {
      if (existingById._pack_id !== localPackId) {
        throw new Error(
          `문항 ID 충돌: '${question.id}'는 다른 문제팩('${existingById._pack_id}')에 속합니다.`
        );
      }
      if (Number(question.revision) < Number(existingById.revision)) {
        throw new Error(
          `문항 판번호 역행 거부: 현재 rev.${existingById.revision} > 저장 시도 rev.${question.revision}`
        );
      }
    }

    const existingPack = await reqToPromise(packStore.get(localPackId));
    const existingPackQs = allQuestions.filter((q) => q._pack_id === localPackId && q.id !== question.id);
    const nextCount = existingPackQs.length + 1;
    const nextVerifiedCount =
      existingPackQs.filter((q) => q.status === "verified").length +
      (question.status === "verified" ? 1 : 0);

    const existingUnits = Array.isArray(existingPack?.units) ? [...existingPack.units] : [];
    const unitMap = new Map(existingUnits.map((u) => [u.unit_id, u]));
    for (const du of cfg.defaultUnits || []) {
      if (!unitMap.has(du.unit_id)) {
        unitMap.set(du.unit_id, { ...du, exam_id: examId, parent_unit_id: null });
      }
    }
    if (!unitMap.has(question.unit_id)) {
      unitMap.set(question.unit_id, {
        unit_id: question.unit_id,
        exam_id: examId,
        title: question.unit_id,
        order: 99,
        parent_unit_id: null,
      });
    }

    const stdVersion = question.validity?.standard_version || cfg.defaultStandard;
    packStore.put({
      pack_id: localPackId,
      pack_version: "1.0.0",
      min_app_version: "1.0.0",
      title: `${EXAM_LABELS[examId] || examId} 직접 등록 기출`,
      is_sample: false,
      is_user_past_pack: true,
      exam_ids: [examId],
      standard_versions_by_exam: { [examId]: stdVersion },
      question_count: nextCount,
      verified_count: nextVerifiedCount,
      units: Array.from(unitMap.values()),
      passages: existingPack?.passages || [],
      created_at: existingPack?.created_at || nowIso,
      installed_at: existingPack?.installed_at || nowIso,
      updated_at: nowIso,
    });

    qStore.put({
      ...question,
      _pack_id: localPackId,
      _pack_version: "1.0.0",
    });

    await txDone(tx);
    return {
      pack_id: localPackId,
      question_id: question.id,
      revision: question.revision,
      status: question.status,
    };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Atomic submission transaction (MVP_CODE_AUDIT Critical #2, #3, #5 & Major #7):
 * - Enforces unique (session_id, item_index) submit_key
 * - Compares session's pinned expectedRevision against live DB question.revision
 * - Grades auto_mcq INSIDE the transaction against the live DB answer (never trusts stale UI grade)
 * - Re-runs full 9-gate Hard Guard (including targetStandardVersion) inside the same transaction
 * - Explicit tx.abort() on any error
 */
/**
 * Multi-tab safe atomic active_session creation / confirmed replacement (Codex §156 #2).
 * Verifies inside the SAME readwrite transaction that either no unfinished session was concurrently
 * created (when expectedExistingSessionId is null) OR the session being replaced still has the exact
 * (session_id, normalized session_version) captured when the confirmation modal opened.
 */
export async function startActiveSessionAtomic({
  nextSession,
  expectedExistingSessionId = null,
  expectedExistingSessionVersion = null,
}) {
  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction("settings", "readwrite");
  try {
    const setStore = tx.objectStore("settings");
    const activeRow = await reqToPromise(setStore.get("active_session"));
    const storedSession = activeRow?.value || null;
    const txState = evaluateSessionStartTxState({
      storedSession,
      expectedExistingSessionId,
      expectedExistingSessionVersion,
    });

    if (txState.action === "conflict") {
      safeAbort(tx);
      return {
        status: "conflict",
        code: txState.code,
        reason: txState.reason,
        session: txState.session,
      };
    }

    const committed = {
      ...nextSession,
      session_version: txState.nextVersion,
      draft_choice: null,
    };
    setStore.put({ key: "active_session", value: committed, updated_at: nowIso });
    await txDone(tx);
    return { status: "saved", session: committed };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Multi-tab safe atomic active_session update (Codex §154 #3).
 * Checks stored session_id, mock_submitted, and session_version inside the SAME readwrite transaction
 * BEFORE incrementing session_version, preventing stale tabs from overwriting newer/submitted sessions.
 */
export async function saveActiveSessionAtomic({
  expectedSessionId,
  expectedSessionVersion = null,
  nextSession,
  allowOverwriteSubmitted = false,
}) {
  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction("settings", "readwrite");
  try {
    const setStore = tx.objectStore("settings");
    const activeRow = await reqToPromise(setStore.get("active_session"));
    const storedSession = activeRow?.value || null;
    const txState = evaluateSessionMutationTxState({
      storedSession,
      expectedSessionId,
      expectedSessionVersion,
      allowOverwriteSubmitted,
      mutationType: "update",
    });

    if (txState.action === "conflict") {
      safeAbort(tx);
      return {
        status: "conflict",
        code: txState.code,
        reason: txState.reason,
        session: txState.session,
      };
    }

    const committed = {
      ...nextSession,
      session_id: expectedSessionId,
      session_version: txState.nextVersion,
      draft_choice: null,
    };
    setStore.put({ key: "active_session", value: committed, updated_at: nowIso });
    await txDone(tx);
    return { status: "saved", session: committed };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Multi-tab safe atomic active_session clear (Codex §154 #3).
 * Verifies session_id & session_version inside the SAME transaction before deleting active_session
 * so an older tab can NEVER delete a newer session started in another tab.
 */
export async function clearActiveSessionAtomic({
  expectedSessionId,
  expectedSessionVersion = null,
}) {
  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction("settings", "readwrite");
  try {
    const setStore = tx.objectStore("settings");
    const activeRow = await reqToPromise(setStore.get("active_session"));
    const storedSession = activeRow?.value || null;
    const txState = evaluateSessionMutationTxState({
      storedSession,
      expectedSessionId,
      expectedSessionVersion,
      allowOverwriteSubmitted: true,
      mutationType: "clear",
    });

    if (txState.action === "conflict") {
      safeAbort(tx);
      return {
        status: "conflict",
        code: txState.code,
        reason: txState.reason,
        session: txState.session,
      };
    }

    if (txState.action === "noop") {
      safeAbort(tx);
      return { status: "cleared", session: null };
    }

    setStore.put({ key: "active_session", value: null, updated_at: nowIso });
    await txDone(tx);
    return { status: "cleared", session: null };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

export async function recordSubmissionAtomic({
  sessionId,
  expectedSessionVersion = null,
  itemIndex,
  questionId,
  expectedRevision,
  result, // used for self_check/composite; recomputed from DB for auto_mcq
  gradingMode,
  selectedChoiceId = null,
  activeSessionUpdate = null,
}) {
  const db = await openDB();
  const submitKey = `${sessionId}::${itemIndex}`;
  const todayKst = getKstDateString();
  const nowIso = getKstIsoNow();

  const tx = db.transaction(
    ["packs", "questions", "media", "tombstones", "study_progress", "study_logs", "settings"],
    "readwrite"
  );

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const mediaStore = tx.objectStore("media");
    const tombStore = tx.objectStore("tombstones");
    const progStore = tx.objectStore("study_progress");
    const logStore = tx.objectStore("study_logs");
    const setStore = tx.objectStore("settings");

    // 1. Duplicate double-tap guard via unique submit_key
    const existingLog = await reqToPromise(logStore.get(submitKey));
    if (existingLog) {
      return { status: "duplicate", log: existingLog };
    }

    // 2. Load live records + active_session inside the same transaction
    const [question, existingProgress, allTombs, metaRow, backupRow, allPacks, allMedia, stdRow, activeRow] =
      await Promise.all([
        reqToPromise(qStore.get(questionId)),
        reqToPromise(progStore.get(questionId)),
        reqToPromise(tombStore.getAll()),
        reqToPromise(setStore.get("tombstone_meta")),
        reqToPromise(setStore.get("backup_meta")),
        reqToPromise(packStore.getAll()),
        reqToPromise(mediaStore.getAll()),
        reqToPromise(setStore.get("target_standards_by_exam")),
        reqToPromise(setStore.get("active_session")),
      ]);

    // 2b. Multi-tab session conflict guard BEFORE any writes (Codex §154 #3)
    let nextSessionVersion = null;
    if (activeSessionUpdate) {
      const txState = evaluateSessionMutationTxState({
        storedSession: activeRow?.value || null,
        expectedSessionId: sessionId,
        expectedSessionVersion,
        allowOverwriteSubmitted: false,
        mutationType: "instant_submit",
      });
      if (txState.action === "conflict") {
        safeAbort(tx);
        return {
          status: "conflict",
          code: txState.code,
          reason: txState.reason,
          session: txState.session,
        };
      }
      nextSessionVersion = txState.nextVersion;
    }

    if (!question) {
      return {
        status: "blocked",
        guard: { eligible: false, code: "QUESTION_DELETED", reason: "문항이 삭제되었거나 존재하지 않습니다." },
      };
    }

    // 3. Require positive integer pinned revision; if missing/invalid, reject & safely reset active_session (Critical #2)
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      setStore.put({ key: "active_session", value: null, updated_at: nowIso });
      await txDone(tx);
      return {
        status: "invalid_session",
        guard: {
          eligible: false,
          code: "SESSION_REVISION_MISSING",
          reason: "진행 중 세션에 유효한 양의 정수 판번호가 없어 제출을 거부하고 세션을 안전하게 초기화했습니다.",
        },
      };
    }

    if (Number(question.revision) !== Number(expectedRevision)) {
      return {
        status: "revision_mismatch",
        guard: {
          eligible: false,
          code: "REVISION_MISMATCH",
          reason: `문항 판이 변경되었습니다(화면 rev.${expectedRevision} ≠ 저장소 rev.${question.revision}). 새 판을 다시 열어 풀이해 주세요.`,
        },
      };
    }

    const tombstoneKeys = new Set(allTombs.map((t) => `${t.question_id}::${t.revision}`));
    const tombstoneMeta = metaRow?.value || { generation: 0, pc_confirmed: true, by_exam: {} };
    const passageMap = new Map();
    for (const pack of allPacks) {
      for (const p of pack.passages || []) {
        passageMap.set(makePassageKey(pack.pack_id, p.passage_id), p);
      }
    }
    const mediaKeys = new Set(allMedia.map((m) => m.asset_key));
    const targetStandardsByExam = buildTargetStandardsByExam(allPacks, {
      target_standards_by_exam: stdRow?.value,
    });
    const packObj = allPacks.find((p) => p.pack_id === question._pack_id);
    const guard = evaluateQuestionEligibility(question, packObj, {
      tombstoneKeys,
      progress: existingProgress || null,
      passageMap,
      mediaKeys,
      todayKst,
      tombstoneMeta,
      targetStandardsByExam,
    });

    if (!guard.eligible) {
      return { status: "blocked", guard };
    }

    // 4. Authoritative grading inside transaction for MCQ (Critical #2)
    let authoritativeResult = result;
    let authoritativeMode = gradingMode;
    if (question.question_type === "mcq") {
      authoritativeMode = "auto_mcq";
      authoritativeResult =
        selectedChoiceId && selectedChoiceId === question.answer?.correct_choice_id
          ? "correct"
          : "wrong";
    } else if (!["correct", "partial", "wrong"].includes(authoritativeResult)) {
      throw new Error(`유효하지 않은 채점 결과: ${authoritativeResult}`);
    }

    // 5. Leitner review schedule update
    const prev = existingProgress || {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      favorite: false,
      reports_by_revision: {},
      last_revision: question.revision,
    };

    const isFirstAttempt = prev.attempts === 0;
    let unresolved = prev.unresolved;
    let reviewLevel = prev.review_level || 0;
    let nextReviewDate = prev.next_review_date;
    let wrongNoteActive = Boolean(prev.wrong_note_active || prev.wrong_count > 0 || prev.unresolved);
    let wrongNoteDismissed = Boolean(prev.wrong_note_dismissed);
    let lastWrongChoiceId = prev.last_wrong_choice_id ?? null;
    let lastWrongAt = prev.last_wrong_at ?? null;

    if (authoritativeResult === "wrong" || authoritativeResult === "partial") {
      unresolved = true;
      reviewLevel = 0;
      nextReviewDate = addDaysKst(todayKst, 1);
      wrongNoteActive = true;
      wrongNoteDismissed = false;
      lastWrongChoiceId = selectedChoiceId;
      lastWrongAt = nowIso;
    } else if (authoritativeResult === "correct") {
      // Do NOT auto-graduate or remove existing Wrong Note items when answered right later (REQ §14)
      if (
        prev.next_review_date &&
        todayKst >= prev.next_review_date &&
        prev.last_studied_date !== todayKst
      ) {
        if (reviewLevel === 0) {
          reviewLevel = 1;
          unresolved = true;
          nextReviewDate = addDaysKst(todayKst, 3);
        } else if (reviewLevel === 1) {
          reviewLevel = 2;
          unresolved = false;
          nextReviewDate = addDaysKst(todayKst, 7);
        } else {
          reviewLevel = 3;
          unresolved = false;
          nextReviewDate = null;
        }
      }
    }

    const nextProgress = {
      ...prev,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: prev.attempts + 1,
      correct_count: prev.correct_count + (authoritativeResult === "correct" ? 1 : 0),
      wrong_count: prev.wrong_count + (authoritativeResult === "wrong" ? 1 : 0),
      partial_count: (prev.partial_count || 0) + (authoritativeResult === "partial" ? 1 : 0),
      unresolved,
      wrong_note_active: wrongNoteActive,
      wrong_note_dismissed: wrongNoteDismissed,
      last_selected_choice_id: selectedChoiceId,
      last_wrong_choice_id: lastWrongChoiceId,
      last_wrong_at: lastWrongAt,
      review_level: reviewLevel,
      next_review_date: nextReviewDate,
      last_result: authoritativeResult,
      last_studied_date: todayKst,
      last_studied_at: nowIso,
      last_revision: question.revision,
    };

    const logEntry = {
      submit_key: submitKey,
      session_id: sessionId,
      item_index: itemIndex,
      question_id: question.id,
      revision: question.revision,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      result: authoritativeResult,
      grading_mode: authoritativeMode,
      selected_choice_id: selectedChoiceId,
      is_first_attempt: isFirstAttempt,
      date_kst: todayKst,
      submitted_at: nowIso,
    };

    logStore.put(logEntry);
    progStore.put(nextProgress);

    let savedSession = activeSessionUpdate;
    if (activeSessionUpdate && activeSessionUpdate.results) {
      savedSession = {
        ...activeSessionUpdate,
        session_id: sessionId,
        session_version: nextSessionVersion ?? Number(activeSessionUpdate.session_version || 1) + 1,
        draft_choice: null,
        results: {
          ...activeSessionUpdate.results,
          [itemIndex]: {
            result: authoritativeResult,
            selectedChoiceId,
            gradingMode: authoritativeMode,
            revision: question.revision,
          },
        },
      };
      setStore.put({ key: "active_session", value: savedSession, updated_at: nowIso });
    }

    const prevBackupMeta = backupRow?.value || { last_backup_at: null, answers_since_backup: 0 };
    setStore.put({
      key: "backup_meta",
      value: {
        ...prevBackupMeta,
        answers_since_backup: (prevBackupMeta.answers_since_backup || 0) + 1,
      },
      updated_at: nowIso,
    });

    await txDone(tx);
    return { status: "saved", log: logEntry, progress: nextProgress, session: savedSession };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

export async function toggleFavoriteAtomic(question) {
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(question.id));
    const nextFav = !(prev && prev.favorite);
    const updated = {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      reports_by_revision: {},
      last_revision: question.revision,
      ...(prev || {}),
      favorite: nextFav,
    };
    store.put(updated);
    await txDone(tx);
    return nextFav;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Independent Question Bookmark toggle (never mutates pinned_summary or wrong notes).
 */
export async function toggleQuestionBookmarkAtomic(question) {
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(question.id));
    const currentBookmarked =
      typeof prev?.bookmarked === "boolean"
        ? prev.bookmarked
        : Boolean(prev?.favorite === true && prev?.pinned_summary !== true);
    const nextBookmarked = !currentBookmarked;
    const updated = {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      favorite: false,
      pinned_summary: false,
      reports_by_revision: {},
      last_revision: question.revision || 1,
      ...(prev || {}),
      bookmarked: nextBookmarked,
      bookmarked_at: nextBookmarked ? getKstIsoNow() : prev?.bookmarked_at || null,
    };
    store.put(updated);
    await txDone(tx);
    return nextBookmarked;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Independent Manual Memorization Summary toggle for questions.
 * Never alters bookmarked state or wrong notes (REQ §16, §18).
 */
export async function toggleQuestionSummaryPinAtomic(question) {
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(question.id));
    const nextPinned = !(prev && prev.pinned_summary === true);
    const preservedBookmarked =
      typeof prev?.bookmarked === "boolean"
        ? prev.bookmarked
        : Boolean(prev?.favorite === true && prev?.pinned_summary !== true);
    const updated = {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      reports_by_revision: {},
      last_revision: question.revision || 1,
      ...(prev || {}),
      bookmarked: preservedBookmarked,
      pinned_summary: nextPinned,
      pinned_updated_at: getKstIsoNow(),
    };
    store.put(updated);
    await txDone(tx);
    return nextPinned;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Removes an item from the Wrong Note list at explicit user request
 * while strictly preserving all historical attempts, study_logs, bookmarks, and memorization summary pins.
 */
export async function dismissWrongNoteAtomic(questionId) {
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(questionId));
    if (!prev) {
      await txDone(tx);
      return false;
    }
    store.put({
      ...prev,
      wrong_note_active: false,
      wrong_note_dismissed: true,
      unresolved: false,
      wrong_note_dismissed_at: getKstIsoNow(),
    });
    await txDone(tx);
    return true;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Resets ONLY learning history (study_progress, study_logs, active_session, concept_state)
 * after explicit user confirmation, keeping all installed packs and tombstones intact.
 */
export async function resetLearningDataAtomic() {
  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction(["study_progress", "study_logs", "settings"], "readwrite");
  try {
    tx.objectStore("study_progress").clear();
    tx.objectStore("study_logs").clear();
    const setStore = tx.objectStore("settings");
    setStore.put({ key: "active_session", value: null, updated_at: nowIso });
    setStore.put({ key: "past_exam_records", value: {}, updated_at: nowIso });
    setStore.put({
      key: "concept_state",
      value: { viewMode: "summary", lastConceptId: null, lastExamId: null, lastScrollY: 0, notes: {} },
      updated_at: nowIso,
    });
    await txDone(tx);
    return true;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Atomically validates and grades an entire Mock Exam session in bulk (Codex §150 #1).
 * - NEVER skips or compresses missing questions (preserves exact index alignment with mockAnswers).
 * - Re-verifies EVERY question inside the same transaction BEFORE writing any record:
 *   existence, revision match, active pack scope, full eligibility guard, and valid points (100pt/50Q for KH).
 * - On ANY violation, explicitly aborts transaction so zero partial writes occur and answers remain intact.
 */
export async function recordMockSubmissionBulkAtomic({
  sessionId,
  expectedSessionVersion = null,
  questionIds,
  questionRevisions = {},
  pointMap = {},
  examId = "kh-advanced",
  quizMode = "mock",
  examRound = null,
  examDate = null,
  attemptId = null,
  mockAnswers = {},
  activeSessionUpdate = null,
}) {
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    return { status: "blocked", code: "EMPTY_SESSION", reason: "제출할 문항 목록이 비어 있습니다." };
  }
  if (new Set(questionIds).size !== questionIds.length) {
    return { status: "blocked", code: "DUPLICATE_SESSION_QUESTION", reason: "세션에 중복 문항 ID가 포함되어 채점을 중단했습니다." };
  }
  if (examId === "kh-advanced" && questionIds.length !== KH_MOCK_EXAM_CONFIG.totalQuestions) {
    return {
      status: "blocked",
      code: "INVALID_MOCK_COUNT",
      reason: `${quizMode === "past_exam" ? "공식 기출 실전 풀이" : "실전 모의고사"}는 정확히 ${KH_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 채점할 수 있습니다 (현재 ${questionIds.length}문항).`,
    };
  }
  if (!mockAnswers || typeof mockAnswers !== "object" || Array.isArray(mockAnswers)) {
    return { status: "blocked", code: "INVALID_ANSWERS_MAP", reason: "제출 답안 형식이 올바르지 않습니다." };
  }
  for (const k of Object.keys(mockAnswers)) {
    if (!/^\d+$/.test(k) || Number(k) < 0 || Number(k) >= questionIds.length) {
      return {
        status: "blocked",
        code: "INVALID_ANSWER_INDEX",
        reason: `답안 인덱스('${k}')가 문항 범위를 벗어나 채점을 중단했습니다.`,
      };
    }
  }

  const resolvedQuizMode = isBulkQuizMode(quizMode) ? quizMode : "mock";
  const ptValidation =
    resolvedQuizMode === "past_exam"
      ? validatePastExamPointMap(questionIds, pointMap, examId)
      : validateMockPointMap(questionIds, pointMap, examId);
  if (!ptValidation.ok) {
    return {
      status: "blocked",
      code: ptValidation.code,
      reason: `${ptValidation.reason} 채점을 중단하고 답안을 보존했습니다.`,
    };
  }

  const db = await openDB();
  const todayKst = getKstDateString();
  const nowIso = getKstIsoNow();

  const tx = db.transaction(
    ["packs", "questions", "media", "tombstones", "study_progress", "study_logs", "settings"],
    "readwrite"
  );

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const mediaStore = tx.objectStore("media");
    const tombStore = tx.objectStore("tombstones");
    const progStore = tx.objectStore("study_progress");
    const logStore = tx.objectStore("study_logs");
    const setStore = tx.objectStore("settings");

    const [allPacks, allMedia, allTombs, metaRow, stdRow, backupRow, activeRow, pastRecRow] = await Promise.all([
      reqToPromise(packStore.getAll()),
      reqToPromise(mediaStore.getAll()),
      reqToPromise(tombStore.getAll()),
      reqToPromise(setStore.get("tombstone_meta")),
      reqToPromise(setStore.get("target_standards_by_exam")),
      reqToPromise(setStore.get("backup_meta")),
      reqToPromise(setStore.get("active_session")),
      reqToPromise(setStore.get("past_exam_records")),
    ]);

    // Phase 0: Same-transaction session ID, submission state, version & idempotency check (Codex §152 #4)
    const existingLogRows = await Promise.all(
      questionIds.map((_, idx) => reqToPromise(logStore.get(`${sessionId}::${idx}`)))
    );
    const existingLogs = existingLogRows.filter(Boolean);
    const storedSession = activeRow?.value || null;
    const txState = evaluateMockSessionTxState({
      storedSession,
      incomingSessionId: sessionId,
      incomingSessionVersion: expectedSessionVersion,
      existingLogs,
    });

    if (txState.action === "conflict") {
      safeAbort(tx);
      return {
        status: "conflict",
        code: txState.code,
        reason: txState.reason,
        session: txState.session,
      };
    }

    if (txState.action === "duplicate") {
      safeAbort(tx);
      const preservedSession = txState.session;
      return {
        status: "duplicate",
        code: txState.code,
        hasCompletedSession: true,
        session: preservedSession,
        ...(preservedSession?.mock_summary || {}),
        results: preservedSession?.results || {},
      };
    }

    // Mandatory attempt_id, session identity parity, and pre-write idempotency guard for official past_exam (APP-D02)
    const resolvedRound = Number(examRound ?? activeSessionUpdate?.exam_round ?? storedSession?.exam_round ?? 0);
    const resolvedAttemptId =
      typeof attemptId === "string" && attemptId.trim()
        ? attemptId.trim()
        : typeof activeSessionUpdate?.attempt_id === "string" && activeSessionUpdate.attempt_id.trim()
        ? activeSessionUpdate.attempt_id.trim()
        : typeof storedSession?.attempt_id === "string" && storedSession.attempt_id.trim()
        ? storedSession.attempt_id.trim()
        : "";
    if (resolvedQuizMode === "past_exam") {
      if (!Number.isInteger(resolvedRound) || resolvedRound < 1) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "INVALID_PAST_ROUND",
          reason: "공식 기출 회차 번호(exam_round)가 누락되었거나 올바르지 않습니다.",
        };
      }
      if (!resolvedAttemptId) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "MISSING_ATTEMPT_ID",
          reason: "공식 기출 응시 식별자(attempt_id)가 누락되어 채점을 중단했습니다.",
        };
      }
      if (storedSession) {
        if (
          storedSession.quiz_mode !== "past_exam" ||
          Number(storedSession.exam_round) !== resolvedRound ||
          String(storedSession.attempt_id || "").trim() !== resolvedAttemptId
        ) {
          safeAbort(tx);
          return {
            status: "conflict",
            code: "PAST_SESSION_METADATA_MISMATCH",
            reason: "저장된 공식 기출 세션의 모드·회차·응시 ID가 요청과 불일치하여 채점을 중단했습니다.",
            session: storedSession,
          };
        }
      }
      const existingRoundRec = pastRecRow?.value?.[examId]?.[String(resolvedRound)];
      if (Array.isArray(existingRoundRec?.completed_attempt_ids) && existingRoundRec.completed_attempt_ids.includes(resolvedAttemptId)) {
        safeAbort(tx);
        return {
          status: "duplicate",
          code: "PAST_ATTEMPT_ALREADY_RECORDED",
          hasCompletedSession: Boolean(storedSession?.mock_submitted),
          session: storedSession,
          ...(storedSession?.mock_summary || {}),
          results: storedSession?.results || {},
        };
      }
    } else if (storedSession && storedSession.quiz_mode === "past_exam") {
      safeAbort(tx);
      return {
        status: "conflict",
        code: "SESSION_MODE_MISMATCH",
        reason: "저장된 공식 기출 세션에 일반 모의고사 채점 요청이 들어와 중단했습니다.",
        session: storedSession,
      };
    }

    const tombstoneKeys = new Set(allTombs.map((t) => `${t.question_id}::${t.revision}`));
    const tombstoneMeta = metaRow?.value || { generation: 0, pc_confirmed: true, by_exam: {} };
    const passageMap = new Map();
    for (const pack of allPacks) {
      for (const p of pack.passages || []) {
        passageMap.set(makePassageKey(pack.pack_id, p.passage_id), p);
      }
    }
    const mediaKeys = new Set(allMedia.map((m) => m.asset_key));
    const targetStandardsByExam = buildTargetStandardsByExam(allPacks, {
      target_standards_by_exam: stdRow?.value,
    });
    const activePackIds = getActivePackIdsForExam({ packs: allPacks }, examId);
    const packMap = new Map(allPacks.map((p) => [p.pack_id, p]));

    // Phase 1: Full pre-write verification for EVERY index 0..N-1 (zero writes before all checks pass)
    const loadedQuestions = [];
    const existingProgMap = new Map();

    for (let idx = 0; idx < questionIds.length; idx++) {
      const qid = questionIds[idx];
      const expectedRev = questionRevisions[qid];
      if (!Number.isInteger(expectedRev) || expectedRev < 1) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "SESSION_REVISION_MISSING",
          reason: `${idx + 1}번 문항(${qid})의 고정 판번호가 유효하지 않아 채점을 중단했습니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      const [question, existingProgress] = await Promise.all([
        reqToPromise(qStore.get(qid)),
        reqToPromise(progStore.get(qid)),
      ]);

      if (!question) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "QUESTION_MISSING",
          reason: `${idx + 1}번 문항(${qid})을 저장소에서 찾을 수 없어 일괄 채점을 중단했습니다. 선택한 답안은 보존됩니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      if (examId && question.exam_id !== examId) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "EXAM_MISMATCH",
          reason: `${idx + 1}번 문항(${qid})의 시험(${question.exam_id})이 모의고사 시험(${examId})과 불일치합니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      if (examId === "kh-advanced" && !isValidFiveChoiceMcq(question)) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "INVALID_FIVE_CHOICE_MCQ",
          reason: `${idx + 1}번 문항(${qid})이 유효한 5지선다 객관식이 아니어서 채점을 중단했습니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      if (examId === "ca1-written" && !isValidFourChoiceMcq(question)) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "INVALID_FOUR_CHOICE_MCQ",
          reason: `${idx + 1}번 문항(${qid})이 유효한 4지선다 객관식이 아니어서 채점을 중단했습니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      if (Number(question.revision || 1) !== Number(expectedRev)) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "REVISION_MISMATCH",
          reason: `${idx + 1}번 문항(${qid}) 판번호가 변경되었습니다(세션 rev.${expectedRev} ≠ 저장소 rev.${question.revision}). 답안은 보존됩니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      if (activePackIds.size > 0 && question._pack_id && !activePackIds.has(question._pack_id)) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "INACTIVE_PACK",
          reason: `${idx + 1}번 문항(${qid})이 비활성 콘텐츠 팩에 속해 일괄 채점을 중단했습니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      const packObj = packMap.get(question._pack_id);
      const guard = evaluateQuestionEligibility(question, packObj, {
        tombstoneKeys,
        progress: existingProgress || null,
        passageMap,
        mediaKeys,
        todayKst,
        tombstoneMeta,
        targetStandardsByExam,
      });

      if (!guard.eligible) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: guard.code,
          reason: `${idx + 1}번 문항(${qid}) 출제 차단(${guard.reason}). 선택한 답안은 보존됩니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      const ansCheck = isValidAnswerTokenForQuestion(question, mockAnswers[idx]);
      if (!ansCheck.ok) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: ansCheck.code,
          reason: `${idx + 1}번 문항(${qid}): ${ansCheck.reason} 채점을 중단하고 답안을 보존했습니다.`,
          failedIndex: idx,
          failedQuestionId: qid,
        };
      }

      loadedQuestions.push(question);
      existingProgMap.set(qid, existingProgress || null);
    }

    // Mode-specific authoritative question integrity check BEFORE any writes (APP-D01, APP-D06)
    if (resolvedQuizMode === "past_exam") {
      const pastCheck = validateOfficialPastSessionQuestions(loadedQuestions, {
        examId,
        examRound: resolvedRound,
        pointMap,
        activePackIds,
      });
      if (!pastCheck.ok) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: pastCheck.code,
          reason: `${pastCheck.reason} 채점을 중단하고 답안을 보존했습니다.`,
        };
      }
    } else if (resolvedQuizMode === "mock") {
      const leakedPast = loadedQuestions.find((q) => q.source_type === "official_past");
      if (leakedPast) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: "SELF_MOCK_FORBIDS_OFFICIAL_PAST",
          reason: `자체 제작 실전 모의고사에 공식 기출 문항(${leakedPast.id})이 포함되어 채점을 중단했습니다.`,
        };
      }
    }

    if (examId === "ca1-written") {
      const subjCheck = validateCa1SubjectDistribution(loadedQuestions);
      if (!subjCheck.ok) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: subjCheck.code,
          reason: `${subjCheck.reason} 채점을 중단하고 답안을 보존했습니다.`,
        };
      }
      const ptCheck = validateMockPointMap(questionIds, pointMap, "ca1-written");
      if (!ptCheck.ok) {
        safeAbort(tx);
        return {
          status: "blocked",
          code: ptCheck.code,
          reason: `${ptCheck.reason} 채점을 중단하고 답안을 보존했습니다.`,
        };
      }
    }

    // Phase 2: Index-aligned authoritative grading & atomic writes
    const graded = gradeRealisticMockExam(loadedQuestions, pointMap, mockAnswers, examId, resolvedQuizMode);
    const bulkResults = graded.results;

    // Pre-compute official past-exam record merge BEFORE any store writes so duplicate attempt_id aborts 100% atomically (APP-D02)
    let nextPastRecordsPayload = null;
    if (resolvedQuizMode === "past_exam") {
      const wrongQids = loadedQuestions
        .filter((q, i) => bulkResults[i]?.result !== "correct")
        .map((q) => q.id);
      const authoritativeDate =
        loadedQuestions.find((q) => typeof q.past_exam?.exam_date === "string" && q.past_exam.exam_date.trim())?.past_exam?.exam_date ||
        examDate ||
        activeSessionUpdate?.exam_date ||
        storedSession?.exam_date ||
        null;
      const merged = mergePastExamRecord(pastRecRow?.value || {}, {
        examId,
        examRound: resolvedRound,
        examDate: authoritativeDate,
        attemptId: resolvedAttemptId,
        score: graded.score,
        grade: graded.grade || null,
        submittedAt: nowIso,
        wrongQuestionIds: wrongQids,
      });
      if (merged.duplicate) {
        safeAbort(tx);
        return {
          status: "duplicate",
          code: "PAST_ATTEMPT_ALREADY_RECORDED",
          hasCompletedSession: Boolean(storedSession?.mock_submitted),
          session: storedSession,
          ...(storedSession?.mock_summary || {}),
          results: storedSession?.results || {},
        };
      }
      nextPastRecordsPayload = merged.records;
    }

    let addedLogs = 0;

    for (let idx = 0; idx < loadedQuestions.length; idx++) {
      const question = loadedQuestions[idx];
      const qid = question.id;
      const r = bulkResults[idx];
      const submitKey = `${sessionId}::${idx}`;

      const existingProgress = existingProgMap.get(qid);
      const prev = existingProgress || {
        question_id: question.id,
        exam_id: question.exam_id,
        unit_id: question.unit_id,
        attempts: 0,
        correct_count: 0,
        wrong_count: 0,
        partial_count: 0,
        unresolved: false,
        review_level: 0,
        next_review_date: null,
        last_result: null,
        last_studied_date: null,
        favorite: false,
        bookmarked: false,
        pinned_summary: false,
        reports_by_revision: {},
        last_revision: question.revision || 1,
      };

      const isFirstAttempt = prev.attempts === 0;
      const authoritativeResult = r.result;
      const selectedChoiceId = r.selectedChoiceId;
      let unresolved = prev.unresolved;
      let reviewLevel = prev.review_level || 0;
      let nextReviewDate = prev.next_review_date;
      let wrongNoteActive = Boolean(prev.wrong_note_active || prev.wrong_count > 0 || prev.unresolved);
      let wrongNoteDismissed = Boolean(prev.wrong_note_dismissed);
      let lastWrongChoiceId = prev.last_wrong_choice_id ?? null;
      let lastWrongAt = prev.last_wrong_at ?? null;

      if (authoritativeResult === "wrong" || authoritativeResult === "partial") {
        unresolved = true;
        reviewLevel = 0;
        nextReviewDate = addDaysKst(todayKst, 1);
        wrongNoteActive = true;
        wrongNoteDismissed = false;
        lastWrongChoiceId = selectedChoiceId;
        lastWrongAt = nowIso;
      }

      progStore.put({
        ...prev,
        exam_id: question.exam_id,
        unit_id: question.unit_id,
        attempts: prev.attempts + 1,
        correct_count: prev.correct_count + (authoritativeResult === "correct" ? 1 : 0),
        wrong_count: prev.wrong_count + (authoritativeResult === "wrong" ? 1 : 0),
        partial_count: (prev.partial_count || 0) + (authoritativeResult === "partial" ? 1 : 0),
        unresolved,
        wrong_note_active: wrongNoteActive,
        wrong_note_dismissed: wrongNoteDismissed,
        last_selected_choice_id: selectedChoiceId,
        last_wrong_choice_id: lastWrongChoiceId,
        last_wrong_at: lastWrongAt,
        review_level: reviewLevel,
        next_review_date: nextReviewDate,
        last_result: authoritativeResult,
        last_studied_date: todayKst,
        last_studied_at: nowIso,
        last_revision: question.revision || 1,
      });

      logStore.put({
        submit_key: submitKey,
        session_id: sessionId,
        item_index: idx,
        question_id: question.id,
        revision: Number(question.revision || 1),
        exam_id: question.exam_id,
        unit_id: question.unit_id,
        result: authoritativeResult,
        grading_mode: r.gradingMode,
        selected_choice_id: selectedChoiceId,
        is_first_attempt: isFirstAttempt,
        date_kst: todayKst,
        submitted_at: nowIso,
      });
      addedLogs++;
    }

    const committedSession = {
      ...(activeSessionUpdate || storedSession || {}),
      session_id: sessionId,
      session_version: txState.nextVersion,
      mock_submitted: true,
      results: bulkResults,
      mock_summary: buildMockSummaryFromGraded(graded),
    };

    setStore.put({
      key: "active_session",
      value: committedSession,
      updated_at: nowIso,
    });

    // Atomically record official past-exam round score ONLY for quiz_mode === "past_exam" (R80-D29 §4-1, §4-2, APP-D02)
    if (resolvedQuizMode === "past_exam" && nextPastRecordsPayload) {
      setStore.put({
        key: "past_exam_records",
        value: nextPastRecordsPayload,
        updated_at: nowIso,
      });
    }

    const prevBackupMeta = backupRow?.value || { last_backup_at: null, answers_since_backup: 0 };
    setStore.put({
      key: "backup_meta",
      value: {
        ...prevBackupMeta,
        answers_since_backup: (prevBackupMeta.answers_since_backup || 0) + addedLogs,
      },
      updated_at: nowIso,
    });

    await txDone(tx);
    return { status: "saved", session: committedSession, ...graded };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Records 3-level self-assessed mastery ('known' | 'unsure' | 'unknown') on study_progress
 * while strictly preserving all attempts, counts, Leitner review dates, favorites, and reports.
 */
export async function setMasteryAtomic(question, mastery) {
  if (!["known", "unsure", "unknown"].includes(mastery)) {
    throw new Error(`유효하지 않은 숙지도 값입니다: ${mastery}`);
  }
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(question.id));
    const updated = {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      favorite: false,
      reports_by_revision: {},
      last_revision: question.revision,
      ...(prev || {}),
      mastery,
      mastery_updated_at: getKstIsoNow(),
    };
    store.put(updated);
    await txDone(tx);
    return updated;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

/**
 * Records an error report scoped strictly to (question.id, question.revision) with unique report_id
 * so older revision reports never block newer verified revisions (MVP_CODE_AUDIT Major #9).
 */
export async function reportQuestionAtomic(question, reason, note) {
  const db = await openDB();
  const tx = db.transaction("study_progress", "readwrite");
  try {
    const store = tx.objectStore("study_progress");
    const prev = await reqToPromise(store.get(question.id));
    const prevReports = { ...(prev?.reports_by_revision || {}) };
    const revKey = String(question.revision);
    prevReports[revKey] = {
      report_id: createSessionId(),
      question_id: question.id,
      revision: question.revision,
      reason,
      note: (note || "").trim(),
      reported_at: getKstIsoNow(),
      resolved: false,
    };

    const updated = {
      question_id: question.id,
      exam_id: question.exam_id,
      unit_id: question.unit_id,
      attempts: 0,
      correct_count: 0,
      wrong_count: 0,
      partial_count: 0,
      unresolved: false,
      review_level: 0,
      next_review_date: null,
      last_result: null,
      last_studied_date: null,
      favorite: false,
      last_revision: question.revision,
      ...(prev || {}),
      reports_by_revision: prevReports,
    };
    store.put(updated);
    await txDone(tx);
    return updated;
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}

function mergeReportsByRevision(backupProg, localProg) {
  const merged = {};
  const addFrom = (prog) => {
    if (!prog) return;
    if (prog.reports_by_revision && typeof prog.reports_by_revision === "object") {
      for (const [revKey, rec] of Object.entries(prog.reports_by_revision)) {
        if (!rec) continue;
        // Preserve unresolved reports across merges
        if (!merged[revKey] || (merged[revKey].resolved === true && rec.resolved !== true)) {
          merged[revKey] = { ...rec };
        }
      }
    } else if (prog.reported === true) {
      const rk = String(prog.reported_revision || prog.last_revision || 1);
      merged[rk] = {
        report_id: createSessionId(),
        revision: Number(rk),
        reason: prog.report_reason || "unknown",
        note: prog.report_note || "",
        reported_at: prog.reported_at || getKstIsoNow(),
        resolved: false,
      };
    }
  };
  addFrom(backupProg);
  addFrom(localProg);
  return merged;
}

/**
 * Atomically restores a pre-validated backup payload (MVP_CODE_AUDIT Critical #1, #5 & Major #9, #10):
 * - Explicit tx.abort() on ANY synchronous/asynchronous exception so rollback is 100% guaranteed
 * - Preserves local unresolved error reports scoped by (question_id, revision)
 * - Unions tombstones monotonically (invalidated_for_stats=true never regresses)
 * - Locks per-exam PC confirmation whenever installed pack generation < required generation
 */
export async function restoreBackupAtomic(backupPayload) {
  // Pre-write structural validation BEFORE opening transaction or clearing existing records (Codex §150 #7)
  const structErr = validateBackupStructureSync(backupPayload);
  if (structErr) {
    throw new Error(`복원 사전 검증 실패 (기존 데이터 보존됨): ${structErr}`);
  }

  const db = await openDB();
  const nowIso = getKstIsoNow();

  const tx = db.transaction(
    ["packs", "questions", "study_progress", "study_logs", "settings", "tombstones"],
    "readwrite"
  );

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const progStore = tx.objectStore("study_progress");
    const logStore = tx.objectStore("study_logs");
    const setStore = tx.objectStore("settings");
    const tombStore = tx.objectStore("tombstones");

    const [existingPacks, existingQuestions, existingProgs, existingMetaRow] = await Promise.all([
      reqToPromise(packStore.getAll()),
      reqToPromise(qStore.getAll()),
      reqToPromise(progStore.getAll()),
      reqToPromise(setStore.get("tombstone_meta")),
    ]);

    let restoredActiveSession = backupPayload.active_session;
    let detachedSessionReason = null;
    if (backupPayload.active_session) {
      const questionsMap = new Map(existingQuestions.map((q) => [q.id, q]));
      const activePackIds = getActivePackIdsForExam(
        { packs: existingPacks },
        backupPayload.active_session.exam_id
      );
      const assessment = assessActiveSessionRestore(backupPayload.active_session, {
        questionsMap,
        activePackIds,
      });
      if (assessment.status === "invalid") {
        safeAbort(tx);
        throw new Error(`복원 사전 검증 실패 (기존 데이터 보존됨): ${assessment.error}`);
      }
      if (assessment.status === "detach") {
        restoredActiveSession = null;
        detachedSessionReason = assessment.detachReason;
      } else if (assessment.rebuiltMockSummary && restoredActiveSession) {
        restoredActiveSession = {
          ...restoredActiveSession,
          mock_summary: assessment.rebuiltMockSummary,
        };
      }
    }

    const localProgMap = new Map(existingProgs.map((p) => [p.question_id, p]));

    // 1. Monotonic tombstone merge
    await mergeTombstonesInTx(tombStore, backupPayload.tombstones || []);

    // 2. Per-exam tombstone generation: NEVER auto-unlock after backup restore (Critical #1).
    // Even if installed pack generation matches, keep pc_confirmed=false until user explicitly performs
    // PC tombstone/pack verification recording generation & confirmation timestamp.
    const prevMeta = existingMetaRow?.value || { generation: 0, pc_confirmed: false, by_exam: {} };
    const backupGen = Number(backupPayload.tombstone_generation || 0);
    const nextGlobalGen = Math.max(Number(prevMeta.generation || 0), backupGen);
    const backupByExam = backupPayload.tombstone_generations_by_exam || {};

    const allExamIds = new Set([
      ...Object.keys(prevMeta.by_exam || {}),
      ...Object.keys(backupByExam),
      ...existingPacks.flatMap((p) => p.exam_ids || []),
      ...(backupPayload.study_progress || []).map((p) => p.exam_id).filter(Boolean),
    ]);

    const nextByExam = {};
    for (const eid of allExamIds) {
      const reqGen = Math.max(
        Number(prevMeta.by_exam?.[eid]?.generation || 0),
        Number(backupByExam[eid] ?? backupGen)
      );
      nextByExam[eid] = {
        generation: reqGen,
        pc_confirmed: false,
        last_checked_at: null,
      };
    }

    const pcConfirmed = false;

    // 3. Atomic swap of progress & logs while preserving local unresolved reports by revision
    progStore.clear();
    logStore.clear();

    const writtenIds = new Set();
    let preservedReportCount = 0;

    for (const bp of backupPayload.study_progress || []) {
      const lp = localProgMap.get(bp.question_id);
      const mergedReports = mergeReportsByRevision(bp, lp);
      if (lp && Object.values(lp.reports_by_revision || {}).some((r) => r && r.resolved !== true)) {
        preservedReportCount++;
      }
      const nextRec = { ...bp, reports_by_revision: mergedReports };
      delete nextRec.reported;
      delete nextRec.report_reason;
      delete nextRec.report_note;
      delete nextRec.reported_at;
      progStore.put(nextRec);
      writtenIds.add(bp.question_id);
    }

    // Preserve local unresolved reports for questions absent from the older backup
    for (const [qid, lp] of localProgMap.entries()) {
      if (writtenIds.has(qid)) continue;
      const mergedReports = mergeReportsByRevision(null, lp);
      const hasUnresolved = Object.values(mergedReports).some((r) => r && r.resolved !== true);
      if (hasUnresolved) {
        preservedReportCount++;
        progStore.put({ ...lp, reports_by_revision: mergedReports });
      }
    }

    for (const log of backupPayload.study_logs || []) {
      logStore.put(log);
    }

    if (backupPayload.ui_prefs) {
      setStore.put({ key: "ui_prefs", value: backupPayload.ui_prefs, updated_at: nowIso });
    }
    if (backupPayload.active_session !== undefined) {
      setStore.put({ key: "active_session", value: restoredActiveSession, updated_at: nowIso });
    }
    if (backupPayload.concept_state !== undefined) {
      setStore.put({ key: "concept_state", value: backupPayload.concept_state, updated_at: nowIso });
    }
    setStore.put({
      key: "past_exam_records",
      value:
        backupPayload.past_exam_records && typeof backupPayload.past_exam_records === "object"
          ? backupPayload.past_exam_records
          : {},
      updated_at: nowIso,
    });

    setStore.put({
      key: "tombstone_meta",
      value: {
        generation: nextGlobalGen,
        pc_confirmed: pcConfirmed,
        by_exam: nextByExam,
        last_checked_at: pcConfirmed ? nowIso : null,
      },
      updated_at: nowIso,
    });

    setStore.put({
      key: "backup_meta",
      value: {
        last_backup_at: backupPayload.created_at || nowIso,
        answers_since_backup: 0,
      },
      updated_at: nowIso,
    });

    await txDone(tx);
    return {
      restored_progress: (backupPayload.study_progress || []).length,
      preserved_local_reports: preservedReportCount,
      restored_logs: (backupPayload.study_logs || []).length,
      tombstone_generation: nextGlobalGen,
      pc_confirmed: pcConfirmed,
      detached_active_session_reason: detachedSessionReason,
    };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}
