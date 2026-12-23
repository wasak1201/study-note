import {
  DB_NAME,
  DB_VERSION,
  addDaysKst,
  compareSemver,
  createSessionId,
  getKstDateString,
  getKstIsoNow,
  isValidSemver,
  makeMediaKey,
  makePassageKey,
} from "./constants.js";
import { checkQuestionEligibility } from "./guard.js";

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
  const [packs, questions, progressList, logs, settingsList, tombstones, mediaRows] =
    await Promise.all([
      getAllFromStore("packs"),
      getAllFromStore("questions"),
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

  // Pack-scoped passage map (MVP_CODE_AUDIT Major #6)
  const passageMap = new Map();
  const unitMap = new Map();
  for (const pack of packs) {
    for (const p of pack.passages || []) {
      passageMap.set(makePassageKey(pack.pack_id, p.passage_id), p);
    }
    for (const u of pack.units || []) {
      unitMap.set(u.unit_id, u);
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
    questions,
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

/**
 * Atomically imports a validated .studynote.zip pack.
 * Fixes MVP_CODE_AUDIT Critical #1, #2 & Major #6, #10:
 * - Requires valid tombstones payload (never defaults missing tombstones to empty)
 * - Rejects pack SemVer downgrade and per-question revision downgrade
 * - Rejects cross-pack question ID collision
 * - Clears old media of the same pack_id before inserting version-scoped media keys
 * - Unlocks per-exam pc_confirmed ONLY when incoming generation >= existing required generation for that exam
 * - Explicit tx.abort() on any error
 */
export async function importPackAtomic(parsedPack) {
  const { manifest, units, passages, questions, tombstonesPayload, mediaEntries } = parsedPack;
  if (!tombstonesPayload || !Number.isInteger(tombstonesPayload.tombstone_generation) || !Array.isArray(tombstonesPayload.tombstones)) {
    throw new Error("중지 목록(tombstones.json)이 누락되었거나 형식이 손상되었습니다.");
  }

  const db = await openDB();
  const nowIso = getKstIsoNow();
  const tx = db.transaction(["packs", "questions", "media", "tombstones", "settings"], "readwrite");

  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const mediaStore = tx.objectStore("media");
    const tombStore = tx.objectStore("tombstones");
    const setStore = tx.objectStore("settings");

    // 1. Strict SemVer validation & pack version downgrade guard (Critical #2)
    if (!isValidSemver(manifest.pack_version) || !isValidSemver(manifest.min_app_version)) {
      throw new Error(
        `비정상 SemVer 형식 거부: pack_version='${manifest.pack_version}', min_app_version='${manifest.min_app_version}' (형식: x.y.z)`
      );
    }
    const existingPack = await reqToPromise(packStore.get(manifest.pack_id));
    if (existingPack) {
      const cmp = compareSemver(manifest.pack_version, existingPack.pack_version);
      if (cmp === null || cmp < 0) {
        throw new Error(
          `구버전 또는 비정상 버전 문제팩 거부: 현재 '${existingPack.pack_version}', 가져온 파일 '${manifest.pack_version}'`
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
    const packExams = extractPackExamIds(manifest, questions);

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

    // 5. Replace questions belonging to the same pack_id (tagged with pack_id & pack_version)
    const existingQuestions = await reqToPromise(qStore.index("by_pack").getAll(manifest.pack_id));
    for (const oldQ of existingQuestions) {
      qStore.delete(oldQ.id);
    }
    for (const q of questions) {
      qStore.put({
        ...q,
        _pack_id: manifest.pack_id,
        _pack_version: manifest.pack_version,
      });
    }

    // 6. Clear old media for this pack_id before writing version-scoped media (Major #6)
    const allMedia = await reqToPromise(mediaStore.getAll());
    for (const oldM of allMedia) {
      if (oldM.pack_id === manifest.pack_id) {
        mediaStore.delete(oldM.asset_key);
      }
    }
    for (const m of mediaEntries) {
      mediaStore.put({
        asset_key: makeMediaKey(manifest.pack_id, manifest.pack_version, m.path),
        pack_id: manifest.pack_id,
        pack_version: manifest.pack_version,
        path: m.path,
        mime_type: m.mime_type,
        blob: m.blob,
      });
    }

    // 7. Save pack metadata using ONLY manifest-declared standard_versions_by_exam (no question fallback)
    const stdByExam =
      manifest.standard_versions_by_exam && typeof manifest.standard_versions_by_exam === "object"
        ? { ...manifest.standard_versions_by_exam }
        : {};

    packStore.put({
      ...manifest,
      exam_ids: packExams,
      standard_versions_by_exam: stdByExam,
      units,
      passages,
      installed_at: nowIso,
    });

    await txDone(tx);
    return {
      pack_id: manifest.pack_id,
      pack_version: manifest.pack_version,
      question_count: questions.length,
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
  const tx = db.transaction(["packs", "questions", "media"], "readwrite");
  try {
    const packStore = tx.objectStore("packs");
    const qStore = tx.objectStore("questions");
    const mediaStore = tx.objectStore("media");

    const packQs = await reqToPromise(qStore.index("by_pack").getAll(packId));
    for (const q of packQs) {
      qStore.delete(q.id);
    }
    const allMedia = await reqToPromise(mediaStore.getAll());
    for (const m of allMedia) {
      if (m.pack_id === packId) {
        mediaStore.delete(m.asset_key);
      }
    }
    packStore.delete(packId);
    await txDone(tx);
    return { pack_id: packId, removed_questions: packQs.length };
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
export async function recordSubmissionAtomic({
  sessionId,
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

    // 2. Load live records inside the same transaction
    const [question, existingProgress, allTombs, metaRow, backupRow, allPacks, allMedia, stdRow] =
      await Promise.all([
        reqToPromise(qStore.get(questionId)),
        reqToPromise(progStore.get(questionId)),
        reqToPromise(tombStore.getAll()),
        reqToPromise(setStore.get("tombstone_meta")),
        reqToPromise(setStore.get("backup_meta")),
        reqToPromise(packStore.getAll()),
        reqToPromise(mediaStore.getAll()),
        reqToPromise(setStore.get("target_standards_by_exam")),
      ]);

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

    const guard = checkQuestionEligibility(question, {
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

    if (authoritativeResult === "wrong" || authoritativeResult === "partial") {
      unresolved = true;
      reviewLevel = 0;
      nextReviewDate = addDaysKst(todayKst, 1);
    } else if (authoritativeResult === "correct") {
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
  const db = await openDB();
  const nowIso = getKstIsoNow();

  const tx = db.transaction(
    ["packs", "study_progress", "study_logs", "settings", "tombstones"],
    "readwrite"
  );

  try {
    const packStore = tx.objectStore("packs");
    const progStore = tx.objectStore("study_progress");
    const logStore = tx.objectStore("study_logs");
    const setStore = tx.objectStore("settings");
    const tombStore = tx.objectStore("tombstones");

    const [existingPacks, existingProgs, existingMetaRow] = await Promise.all([
      reqToPromise(packStore.getAll()),
      reqToPromise(progStore.getAll()),
      reqToPromise(setStore.get("tombstone_meta")),
    ]);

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
      setStore.put({ key: "active_session", value: backupPayload.active_session, updated_at: nowIso });
    }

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
    };
  } catch (err) {
    safeAbort(tx);
    throw err;
  }
}
