import {
  APP_VERSION,
  BACKUP_FORMAT_VERSION,
  getKstIsoNow,
  isValidIsoDateTime,
  isValidYmdDate,
} from "./constants.js";
import { getActiveReports } from "./engine.js";

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isNonNegInt(v) {
  return Number.isInteger(v) && v >= 0;
}

export async function computeIntegrityHash(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
    return (
      "sha256:" +
      Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("")
    );
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v >= 1;
}

function validateReportRecord(rec, expectedQuestionId, expectedRevKey, loc) {
  if (!isPlainObject(rec)) {
    return `${loc}는 객체여야 합니다.`;
  }
  if (!isNonEmptyString(rec.report_id)) {
    return `${loc}.report_id(신고 ID)가 비어 있습니다.`;
  }
  if (!isNonEmptyString(rec.question_id)) {
    return `${loc}.question_id(문항 ID)가 비어 있습니다.`;
  }
  if (expectedQuestionId && rec.question_id !== expectedQuestionId) {
    return `${loc}.question_id('${rec.question_id}')가 상위 문항 ID('${expectedQuestionId}')와 불일치합니다.`;
  }
  if (!isPositiveInt(rec.revision)) {
    return `${loc}.revision(판번호)은 양의 정수여야 합니다.`;
  }
  if (expectedRevKey !== null && String(rec.revision) !== String(expectedRevKey)) {
    return `${loc}.revision(${rec.revision})이 키('${expectedRevKey}')와 불일치합니다.`;
  }
  if (!isNonEmptyString(rec.reason)) {
    return `${loc}.reason(사유)가 비어 있습니다.`;
  }
  if (!isValidIsoDateTime(rec.reported_at)) {
    return `${loc}.reported_at(시각)이 유효한 ISO-8601 형식이 아닙니다.`;
  }
  if (typeof rec.resolved !== "boolean") {
    return `${loc}.resolved(해결 여부)는 boolean이어야 합니다.`;
  }
  return null;
}

function collectAllReports(progressList) {
  const list = [];
  for (const p of progressList || []) {
    const byRev = p?.reports_by_revision;
    if (!isPlainObject(byRev)) continue;
    for (const [revKey, rec] of Object.entries(byRev)) {
      if (!isPlainObject(rec)) continue;
      list.push({
        report_id: rec.report_id,
        question_id: rec.question_id || p.question_id,
        revision: Number(rec.revision || revKey),
        reason: rec.reason,
        note: rec.note || "",
        reported_at: rec.reported_at,
        resolved: Boolean(rec.resolved),
      });
    }
  }
  return list;
}

function canonicalBackupBody(payload) {
  const body = {
    backup_version: payload.backup_version,
    app_version: payload.app_version,
    created_at: payload.created_at,
    tombstone_generation: payload.tombstone_generation,
    tombstone_generations_by_exam: payload.tombstone_generations_by_exam,
    tombstones: payload.tombstones,
    required_packs: payload.required_packs,
    counts: payload.counts,
    ui_prefs: payload.ui_prefs,
    active_session: payload.active_session,
    study_progress: payload.study_progress,
    study_logs: payload.study_logs,
    error_reports: payload.error_reports,
  };
  if (payload.concept_state !== undefined) {
    body.concept_state = payload.concept_state;
  }
  return JSON.stringify(body);
}

export async function buildBackupJson(snapshot) {
  const byExamGens = {};
  for (const [eid, info] of Object.entries(snapshot.tombstoneMeta?.by_exam || {})) {
    byExamGens[eid] = Number(info?.generation || 0);
  }

  const errorReports = collectAllReports(snapshot.progressList);

  const payload = {
    backup_version: BACKUP_FORMAT_VERSION,
    app_version: APP_VERSION,
    created_at: getKstIsoNow(),
    tombstone_generation: Number(snapshot.tombstoneMeta?.generation || 0),
    tombstone_generations_by_exam: byExamGens,
    tombstones: snapshot.tombstones || [],
    required_packs: (snapshot.packs || []).map((p) => ({
      pack_id: p.pack_id,
      pack_version: p.pack_version,
      title: p.title,
    })),
    counts: {
      study_progress: snapshot.progressList.length,
      study_logs: snapshot.logs.length,
      tombstones: snapshot.tombstones.length,
      unresolved: snapshot.progressList.filter((p) => p.unresolved).length,
      reports: getActiveReports(snapshot.progressList).length,
      error_reports: errorReports.length,
    },
    ui_prefs: snapshot.settings.ui_prefs || { fontScale: 2, theme: "light", selectedExam: "" },
    active_session: snapshot.settings.active_session || null,
    study_progress: snapshot.progressList,
    study_logs: snapshot.logs,
    error_reports: errorReports,
    ...(snapshot.settings?.concept_state ? { concept_state: snapshot.settings.concept_state } : {}),
  };

  const checksum = await computeIntegrityHash(canonicalBackupBody(payload));
  return { ...payload, checksum };
}

/**
 * Full pre-write structural & key/type validation of backup payloads (MVP_CODE_AUDIT Critical #5).
 */
export async function validateBackupPayload(rawText, currentSnapshot) {
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return { valid: false, error: "JSON 파싱 실패: 손상된 백업 파일입니다." };
  }

  if (!isPlainObject(payload)) {
    return { valid: false, error: "백업 최상위 구조가 올바르지 않습니다." };
  }
  if (payload.backup_version !== BACKUP_FORMAT_VERSION) {
    return {
      valid: false,
      error: `지원하지 않는 백업 버전입니다 (파일: ${payload.backup_version}, 지원: ${BACKUP_FORMAT_VERSION}).`,
    };
  }
  if (!isValidIsoDateTime(payload.created_at)) {
    return { valid: false, error: "백업 생성 시각(created_at) 형식이 올바르지 않습니다." };
  }
  if (!isNonNegInt(payload.tombstone_generation)) {
    return { valid: false, error: "tombstone_generation은 0 이상 정수여야 합니다." };
  }
  if (payload.tombstone_generations_by_exam !== undefined) {
    if (!isPlainObject(payload.tombstone_generations_by_exam)) {
      return { valid: false, error: "tombstone_generations_by_exam은 객체여야 합니다." };
    }
    for (const [eid, gen] of Object.entries(payload.tombstone_generations_by_exam)) {
      if (!isNonEmptyString(eid) || !isNonNegInt(gen)) {
        return { valid: false, error: `시험별 중지 목록 세대 값이 올바르지 않습니다: ${eid}=${gen}` };
      }
    }
  }

  if (
    !Array.isArray(payload.study_progress) ||
    !Array.isArray(payload.study_logs) ||
    !Array.isArray(payload.tombstones)
  ) {
    return { valid: false, error: "필수 백업 배열(study_progress/study_logs/tombstones)이 누락되었습니다." };
  }

  // Count consistency
  const counts = payload.counts;
  if (
    !isPlainObject(counts) ||
    counts.study_progress !== payload.study_progress.length ||
    counts.study_logs !== payload.study_logs.length ||
    counts.tombstones !== payload.tombstones.length
  ) {
    return { valid: false, error: "백업 건수 불일치: 파일이 잘렸거나 변조되었습니다." };
  }

  // Strict key & field type validation on study_progress
  const progIds = new Set();
  for (let i = 0; i < payload.study_progress.length; i++) {
    const p = payload.study_progress[i];
    if (!isPlainObject(p) || !isNonEmptyString(p.question_id)) {
      return { valid: false, error: `study_progress[${i}]의 question_id 키가 올바르지 않습니다.` };
    }
    if (progIds.has(p.question_id)) {
      return { valid: false, error: `중복 study_progress question_id: ${p.question_id}` };
    }
    if (!isNonNegInt(p.attempts) || !isNonNegInt(p.correct_count) || !isNonNegInt(p.wrong_count)) {
      return { valid: false, error: `study_progress[${i}]의 풀이 카운트 타입이 올바르지 않습니다.` };
    }
    if (p.next_review_date !== null && p.next_review_date !== undefined && !isValidYmdDate(p.next_review_date)) {
      return { valid: false, error: `study_progress[${i}]의 next_review_date 형식이 올바르지 않습니다.` };
    }
    if (p.reports_by_revision !== undefined) {
      if (!isPlainObject(p.reports_by_revision)) {
        return { valid: false, error: `study_progress[${i}]의 reports_by_revision은 객체여야 합니다.` };
      }
      for (const [revKey, rec] of Object.entries(p.reports_by_revision)) {
        const repErr = validateReportRecord(
          rec,
          p.question_id,
          revKey,
          `study_progress[${i}].reports_by_revision[${revKey}]`
        );
        if (repErr) return { valid: false, error: repErr };
      }
    }
    progIds.add(p.question_id);
  }

  // Strict validation on top-level error_reports array (Critical #5)
  if (payload.error_reports !== undefined) {
    if (!Array.isArray(payload.error_reports)) {
      return { valid: false, error: "error_reports는 배열이어야 합니다." };
    }
    if (
      counts.error_reports !== undefined &&
      counts.error_reports !== payload.error_reports.length
    ) {
      return { valid: false, error: "error_reports 건수 불일치: 파일이 손상되었습니다." };
    }
    const seenReportIds = new Set();
    for (let i = 0; i < payload.error_reports.length; i++) {
      const rec = payload.error_reports[i];
      const repErr = validateReportRecord(rec, null, null, `error_reports[${i}]`);
      if (repErr) return { valid: false, error: repErr };
      if (seenReportIds.has(rec.report_id)) {
        return { valid: false, error: `중복 error_reports report_id: ${rec.report_id}` };
      }
      seenReportIds.add(rec.report_id);
    }
  }

  // Strict key & field type validation on study_logs
  const logKeys = new Set();
  for (let i = 0; i < payload.study_logs.length; i++) {
    const l = payload.study_logs[i];
    if (
      !isPlainObject(l) ||
      !isNonEmptyString(l.submit_key) ||
      !isNonEmptyString(l.session_id) ||
      !isNonNegInt(l.item_index) ||
      !isNonEmptyString(l.question_id) ||
      !Number.isInteger(l.revision) ||
      l.revision < 1 ||
      !isValidYmdDate(l.date_kst) ||
      !["correct", "partial", "wrong"].includes(l.result)
    ) {
      return { valid: false, error: `study_logs[${i}]의 필수 키 또는 필드 타입이 올바르지 않습니다.` };
    }
    if (l.submit_key !== `${l.session_id}::${l.item_index}`) {
      return { valid: false, error: `study_logs[${i}]의 submit_key가 (session_id, item_index)와 불일치합니다.` };
    }
    if (logKeys.has(l.submit_key)) {
      return { valid: false, error: `중복 study_logs submit_key: ${l.submit_key}` };
    }
    logKeys.add(l.submit_key);
  }

  // Strict key & field type validation on tombstones
  const tombKeys = new Set();
  for (let i = 0; i < payload.tombstones.length; i++) {
    const t = payload.tombstones[i];
    if (
      !isPlainObject(t) ||
      !isNonEmptyString(t.question_id) ||
      !Number.isInteger(t.revision) ||
      t.revision < 1 ||
      typeof t.invalidated_for_stats !== "boolean" ||
      !isNonEmptyString(t.reason) ||
      !isValidIsoDateTime(t.revoked_at)
    ) {
      return { valid: false, error: `tombstones[${i}]의 키 또는 필드 타입이 올바르지 않습니다.` };
    }
    const tk = `${t.question_id}::${t.revision}`;
    if (tombKeys.has(tk)) {
      return { valid: false, error: `중복 tombstone 키: ${tk}` };
    }
    tombKeys.add(tk);
  }

  // Validate optional ui_prefs & active_session
  if (payload.ui_prefs !== null && payload.ui_prefs !== undefined) {
    if (
      !isPlainObject(payload.ui_prefs) ||
      ![1, 2, 3].includes(payload.ui_prefs.fontScale) ||
      !["light", "dark"].includes(payload.ui_prefs.theme)
    ) {
      return { valid: false, error: "ui_prefs 형식이 올바르지 않습니다." };
    }
  }
  if (payload.active_session !== null && payload.active_session !== undefined) {
    const s = payload.active_session;
    if (
      !isPlainObject(s) ||
      !isNonEmptyString(s.session_id) ||
      !Array.isArray(s.question_ids) ||
      !isNonNegInt(s.current_index) ||
      s.current_index > s.question_ids.length
    ) {
      return { valid: false, error: "active_session 구조가 올바르지 않습니다." };
    }
    if (!isPlainObject(s.question_revisions)) {
      return { valid: false, error: "active_session.question_revisions가 누락되었습니다." };
    }
    for (let i = 0; i < s.question_ids.length; i++) {
      const qid = s.question_ids[i];
      if (!isNonEmptyString(qid)) {
        return { valid: false, error: `active_session.question_ids[${i}]가 올바르지 않습니다.` };
      }
      const rev = s.question_revisions[qid];
      if (!isPositiveInt(rev)) {
        return {
          valid: false,
          error: `active_session.question_revisions['${qid}']는 양의 정수 판번호여야 합니다.`,
        };
      }
    }
  }

  // Validate optional concept_state (favorites, completed flags, highlights, memos, last position)
  if (payload.concept_state !== undefined && payload.concept_state !== null) {
    const cs = payload.concept_state;
    if (!isPlainObject(cs)) {
      return { valid: false, error: "concept_state는 객체여야 합니다." };
    }
    if (cs.notes !== undefined) {
      if (!isPlainObject(cs.notes)) {
        return { valid: false, error: "concept_state.notes는 객체여야 합니다." };
      }
      for (const [cid, rec] of Object.entries(cs.notes)) {
        if (!isNonEmptyString(cid) || !isPlainObject(rec)) {
          return { valid: false, error: `concept_state.notes['${cid}'] 형식이 올바르지 않습니다.` };
        }
        if (rec.memo !== undefined && typeof rec.memo !== "string") {
          return { valid: false, error: `concept_state.notes['${cid}'].memo는 문자열이어야 합니다.` };
        }
      }
    }
  }

  // Integrity checksum verification
  if (!isNonEmptyString(payload.checksum)) {
    return { valid: false, error: "무결성 체크섬이 누락된 백업 파일입니다." };
  }
  const expected = await computeIntegrityHash(canonicalBackupBody(payload));
  if (payload.checksum !== expected) {
    return {
      valid: false,
      error: "무결성 체크섬 불일치: 파일이 손상되었거나 임의 수정되었습니다.",
    };
  }

  const installedPackIds = new Set((currentSnapshot.packs || []).map((p) => p.pack_id));
  const missingPacks = (payload.required_packs || []).filter((rp) => !installedPackIds.has(rp.pack_id));
  const localReportCount = getActiveReports(currentSnapshot.progressList).length;

  return {
    valid: true,
    payload,
    diff: {
      created_at: payload.created_at,
      current_logs: currentSnapshot.logs.length,
      backup_logs: payload.study_logs.length,
      current_unresolved: currentSnapshot.progressList.filter((p) => p.unresolved).length,
      backup_unresolved: payload.study_progress.filter((p) => p.unresolved).length,
      current_tomb_gen: Number(currentSnapshot.tombstoneMeta?.generation || 0),
      backup_tomb_gen: Number(payload.tombstone_generation || 0),
      local_reports_preserved: localReportCount,
      missing_packs: missingPacks,
    },
  };
}
