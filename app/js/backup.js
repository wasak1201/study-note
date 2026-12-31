import {
  APP_VERSION,
  BACKUP_FORMAT_VERSION,
  CA1_CANONICAL_PARTS,
  CA1_MOCK_EXAM_CONFIG,
  KH_MOCK_EXAM_CONFIG,
  getActivePackIdsForExam,
  getKstIsoNow,
  isValidIsoDateTime,
  isValidYmdDate,
} from "./constants.js";
import {
  getActiveReports,
  isConceptInManualSummary,
  isQuestionBookmarked,
  isQuestionInManualSummary,
  isQuestionInWrongNote,
} from "./engine.js";
import {
  buildMockSummaryFromGraded,
  evaluateCa1Result,
  evaluateKhGrade,
  gradeRealisticMockExam,
  hasCanonicalFiveChoiceOrder,
  isBulkQuizMode,
  isValidAnswerTokenForQuestion,
  isValidFiveChoiceMcq,
  isValidFourChoiceMcq,
  validateCa1SubjectDistribution,
  validateMockPointMap,
  validatePastExamPointMap,
} from "./mock_exam.js";
import { validateOfficialPastSessionQuestions } from "./past_exam.js";

const RE_VALID_CHOICE_TOKEN = /^[A-E]$/;
const VALID_SELF_GRADE_TOKENS = new Set(["correct", "partial", "wrong"]);

function isValidGenericAnswerToken(v) {
  return typeof v === "string" && (RE_VALID_CHOICE_TOKEN.test(v) || VALID_SELF_GRADE_TOKENS.has(v));
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isNonNegInt(v) {
  return Number.isInteger(v) && v >= 0;
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v >= 1;
}

// ---------------------------------------------------------------------------
// Zero-Dependency Pure-JS FIPS 180-4 SHA-256 (Identical across HTTPS/HTTP/Node)
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexSync(bytes) {
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

function legacyFnvHash(bytes) {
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

/**
 * Always produces canonical `sha256:<64-hex>` identically across HTTPS, HTTP, WebView, and Node.
 */
export async function computeIntegrityHash(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
      return (
        "sha256:" +
        Array.from(new Uint8Array(hashBuf))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("")
      );
    } catch {
      // Fallback to identical pure-JS SHA-256
    }
  }
  return "sha256:" + sha256HexSync(bytes);
}

function validateReportRecord(rec, expectedQuestionId, expectedRevKey, loc) {
  if (!isPlainObject(rec)) return `${loc}는 객체여야 합니다.`;
  if (!isNonEmptyString(rec.report_id)) return `${loc}.report_id(신고 ID)가 비어 있습니다.`;
  if (!isNonEmptyString(rec.question_id)) return `${loc}.question_id(문항 ID)가 비어 있습니다.`;
  if (expectedQuestionId && rec.question_id !== expectedQuestionId) {
    return `${loc}.question_id('${rec.question_id}')가 상위 문항 ID('${expectedQuestionId}')와 불일치합니다.`;
  }
  if (!isPositiveInt(rec.revision)) return `${loc}.revision(판번호)은 양의 정수여야 합니다.`;
  if (expectedRevKey !== null && String(rec.revision) !== String(expectedRevKey)) {
    return `${loc}.revision(${rec.revision})이 키('${expectedRevKey}')와 불일치합니다.`;
  }
  if (!isNonEmptyString(rec.reason)) return `${loc}.reason(사유)가 비어 있습니다.`;
  if (!isValidIsoDateTime(rec.reported_at)) return `${loc}.reported_at(시각)이 유효한 ISO-8601 형식이 아닙니다.`;
  if (typeof rec.resolved !== "boolean") return `${loc}.resolved(해결 여부)는 boolean이어야 합니다.`;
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
  if (payload.past_exam_records !== undefined) {
    body.past_exam_records = payload.past_exam_records;
  }
  return JSON.stringify(body);
}

/**
 * Strict validation for active_session inside backups and pre-write restore (Codex §150 #7, §152 #3, §154 #1~#2).
 * Enforces:
 * - Mandatory `exam_id` on mock sessions (prevents bypassing KH 50Q/100pt rules by omitting exam_id)
 * - Valid choice tokens (distinguishing null unanswered vs invalid "Z")
 * - KH 50-question 1/2/3pt (10/30/10 = 100pt) point distribution
 * - Bidirectional `mock_answers` <-> `results` matching (catching one-sided null mismatches)
 * - Mandatory `mock_summary` on submitted mocks matching computed results/points/grade
 * - Full live-question verification (missing IDs, revision mismatch, exam_id, 5-choice MCQ,
 *   and authoritative re-grading against installed question answers when all revisions match).
 */
export function assessActiveSessionRestore(s, context = {}) {
  if (s === null || s === undefined) {
    return { status: "ok", error: null, detachReason: null, missingIds: [], revisionMismatches: [] };
  }
  if (!isPlainObject(s)) {
    return { status: "invalid", error: "active_session은 객체여야 합니다." };
  }
  if (!isNonEmptyString(s.session_id)) {
    return { status: "invalid", error: "active_session.session_id가 비어 있습니다." };
  }
  if (s.session_version !== undefined && s.session_version !== null && !isPositiveInt(s.session_version)) {
    return { status: "invalid", error: "active_session.session_version은 양의 정수여야 합니다." };
  }
  if (!Array.isArray(s.question_ids) || s.question_ids.length === 0) {
    return { status: "invalid", error: "active_session.question_ids는 1건 이상의 배열이어야 합니다." };
  }
  const len = s.question_ids.length;
  if (!isNonNegInt(s.current_index) || s.current_index >= len) {
    return {
      status: "invalid",
      error: `active_session.current_index(${s.current_index})가 문항 범위(0~${len - 1})를 벗어납니다.`,
    };
  }
  if (!isPlainObject(s.question_revisions)) {
    return { status: "invalid", error: "active_session.question_revisions가 누락되었습니다." };
  }

  const idSet = new Set();
  for (let i = 0; i < len; i++) {
    const qid = s.question_ids[i];
    if (!isNonEmptyString(qid)) {
      return { status: "invalid", error: `active_session.question_ids[${i}]가 올바르지 않습니다.` };
    }
    if (idSet.has(qid)) {
      return { status: "invalid", error: `active_session.question_ids에 중복 문항 ID가 있습니다: '${qid}'` };
    }
    idSet.add(qid);
    const rev = s.question_revisions[qid];
    if (!isPositiveInt(rev)) {
      return {
        status: "invalid",
        error: `active_session.question_revisions['${qid}']는 양의 정수 판번호여야 합니다.`,
      };
    }
  }

  const quizMode = s.quiz_mode ?? "instant";
  const isBulkMode = isBulkQuizMode(quizMode);
  if (!["instant", "mock", "past_exam"].includes(quizMode)) {
    return { status: "invalid", error: `active_session.quiz_mode 값이 올바르지 않습니다: ${s.quiz_mode}` };
  }
  if (s.mock_submitted !== undefined && typeof s.mock_submitted !== "boolean") {
    return { status: "invalid", error: "active_session.mock_submitted는 boolean이어야 합니다." };
  }
  if (s.mock_submitted === true && !isBulkMode) {
    return {
      status: "invalid",
      error: "active_session.mock_submitted=true는 일괄 채점 모드(mock/past_exam)에서만 허용됩니다.",
    };
  }
  if (isBulkMode) {
    if (!isNonEmptyString(s.exam_id)) {
      return {
        status: "invalid",
        error: `일괄 채점 세션(quiz_mode='${quizMode}')에는 유효한 active_session.exam_id가 필수입니다.`,
      };
    }
    if (quizMode === "past_exam") {
      if (!isPositiveInt(s.exam_round)) {
        return {
          status: "invalid",
          error: "공식 기출 세션(quiz_mode='past_exam')에는 양의 정수 active_session.exam_round가 필수입니다.",
        };
      }
      if (!isNonEmptyString(s.attempt_id)) {
        return {
          status: "invalid",
          error: "공식 기출 세션(quiz_mode='past_exam')에는 비어 있지 않은 active_session.attempt_id가 필수입니다.",
        };
      }
      // Static ID/round/order check even without live questionsMap (APP-D01)
      if (s.exam_id === "kh-advanced") {
        const rPad = String(s.exam_round).padStart(3, "0");
        for (let i = 0; i < len; i++) {
          const expectedId = `HP-${rPad}${String(i + 1).padStart(3, "0")}`;
          if (s.question_ids[i] !== expectedId) {
            return {
              status: "invalid",
              error: `공식 기출 세션 ${i + 1}번 문항 ID('${s.question_ids[i]}')가 기대 공식 ID('${expectedId}')와 불일치합니다.`,
            };
          }
        }
      }
    }
  } else if (s.exam_id !== undefined && s.exam_id !== null && !isNonEmptyString(s.exam_id)) {
    return { status: "invalid", error: "active_session.exam_id 형식이 올바르지 않습니다." };
  }

  if (s.draft_choice !== undefined && s.draft_choice !== null && !isValidGenericAnswerToken(s.draft_choice)) {
    return {
      status: "invalid",
      error: `active_session.draft_choice 값('${s.draft_choice}')이 허용된 답안 ID가 아닙니다.`,
    };
  }

  const validateIndexMap = (obj, label, valCheck) => {
    if (obj === undefined || obj === null) return null;
    if (!isPlainObject(obj)) return `active_session.${label}은 객체여야 합니다.`;
    for (const [k, v] of Object.entries(obj)) {
      if (!/^\d+$/.test(k)) return `active_session.${label}의 키('${k}')는 정수 인덱스여야 합니다.`;
      const idx = Number(k);
      if (idx < 0 || idx >= len) return `active_session.${label}[${k}] 인덱스가 범위(0~${len - 1})를 벗어납니다.`;
      const err = valCheck(v, idx, `active_session.${label}[${k}]`);
      if (err) return err;
    }
    return null;
  };

  const mockAnsErr = validateIndexMap(s.mock_answers, "mock_answers", (v, _idx, loc) => {
    if (v === null || v === undefined) return null;
    if (!isValidGenericAnswerToken(v)) {
      return `${loc} 답안 ID('${v}')가 유효한 선지(A~E) 또는 자가 채점 값이 아닙니다.`;
    }
    return null;
  });
  if (mockAnsErr) return { status: "invalid", error: mockAnsErr };

  const draftErr = validateIndexMap(s.draft_choices, "draft_choices", (v, _idx, loc) => {
    if (v === null || v === undefined) return null;
    if (!isValidGenericAnswerToken(v)) {
      return `${loc} 임시 답안 ID('${v}')가 유효한 선지(A~E) 또는 자가 채점 값이 아닙니다.`;
    }
    return null;
  });
  if (draftErr) return { status: "invalid", error: draftErr };

  const resultsErr = validateIndexMap(s.results, "results", (v, idx, loc) => {
    if (!isPlainObject(v) || !["correct", "partial", "wrong"].includes(v.result)) {
      return `${loc} 채점 결과 형식이 올바르지 않습니다.`;
    }
    if (v.revision !== undefined && !isPositiveInt(v.revision)) {
      return `${loc}.revision은 양의 정수여야 합니다.`;
    }
    if (v.selectedChoiceId !== null && v.selectedChoiceId !== undefined && !isValidGenericAnswerToken(v.selectedChoiceId)) {
      return `${loc}.selectedChoiceId('${v.selectedChoiceId}')가 유효한 답안 ID가 아닙니다.`;
    }
    if (v.unanswered === true && (v.selectedChoiceId != null || v.result !== "wrong")) {
      return `${loc} 미응답 결과의 정합성이 깨졌습니다.`;
    }
    if (isBulkMode) {
      const rawAns = s.mock_answers ? s.mock_answers[idx] : null;
      const normAns = rawAns === undefined || rawAns === "" ? null : rawAns;
      const normSel = v.selectedChoiceId === undefined || v.selectedChoiceId === "" ? null : v.selectedChoiceId;
      if (normAns === null) {
        if (normSel !== null) {
          return `${loc} 미응답 문항에 선택지('${normSel}')가 기록되어 답안과 불일치합니다.`;
        }
        if (v.result !== "wrong") {
          return `${loc} 미응답 문항은 오답(wrong)이어야 합니다.`;
        }
        if (v.unanswered === false) {
          return `${loc} 미응답 문항의 unanswered 플래그가 false입니다.`;
        }
        if (v.earnedPoints !== undefined && Number(v.earnedPoints) !== 0) {
          return `${loc} 미응답 문항의 획득 점수는 0점이어야 합니다.`;
        }
      } else {
        if (v.unanswered === true) {
          return `${loc} 응답된 문항('${normAns}')이 미응답(unanswered=true)으로 표시되어 불일치합니다.`;
        }
        const isMcqToken = RE_VALID_CHOICE_TOKEN.test(normAns) || v.gradingMode === "auto_mcq";
        if (isMcqToken && normSel !== normAns) {
          return `${loc} 채점 선택지('${normSel}')가 제출 답안('${normAns}')과 불일치합니다.`;
        }
      }
    }
    return null;
  });
  if (resultsErr) return { status: "invalid", error: resultsErr };

  // Point map, distribution & total_points validation (Codex v1.6.2 D06 + R80-D29 past_exam)
  let expectedTotalPoints = null;
  if (quizMode === "past_exam" && s.exam_id === "kh-advanced") {
    if (len !== KH_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        status: "invalid",
        error: `한국사 심화 공식 기출 세션은 정확히 ${KH_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${len}문항).`,
      };
    }
    const ptCheck = validatePastExamPointMap(s.question_ids, s.point_map, "kh-advanced");
    if (!ptCheck.ok) {
      return { status: "invalid", error: `active_session.point_map 오류: ${ptCheck.reason}` };
    }
    expectedTotalPoints = ptCheck.totalPoints;
  } else if (quizMode === "mock" && s.exam_id === "kh-advanced") {
    if (len !== KH_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        status: "invalid",
        error: `한국사 심화 모의고사 세션은 정확히 ${KH_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${len}문항).`,
      };
    }
    const ptCheck = validateMockPointMap(s.question_ids, s.point_map, "kh-advanced");
    if (!ptCheck.ok) {
      return { status: "invalid", error: `active_session.point_map 오류: ${ptCheck.reason}` };
    }
    expectedTotalPoints = ptCheck.totalPoints;
  } else if (quizMode === "mock" && s.exam_id === "ca1-written") {
    if (len !== CA1_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        status: "invalid",
        error: `컴활 1급 필기 모의고사 세션은 정확히 ${CA1_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${len}문항).`,
      };
    }
    const ptCheck = validateMockPointMap(s.question_ids, s.point_map, "ca1-written");
    if (!ptCheck.ok) {
      return { status: "invalid", error: `active_session.point_map 오류: ${ptCheck.reason}` };
    }
    expectedTotalPoints = ptCheck.totalPoints;
  } else if (s.point_map !== undefined && s.point_map !== null) {
    if (!isPlainObject(s.point_map)) {
      return { status: "invalid", error: "active_session.point_map은 객체여야 합니다." };
    }
    if (Object.keys(s.point_map).length > 0) {
      const ptCheck = validateMockPointMap(s.question_ids, s.point_map, s.exam_id || "general");
      if (!ptCheck.ok) {
        return { status: "invalid", error: `active_session.point_map 오류: ${ptCheck.reason}` };
      }
      expectedTotalPoints = ptCheck.totalPoints;
    }
  }

  if (s.total_points !== undefined && s.total_points !== null) {
    if (!isPositiveInt(s.total_points)) {
      return { status: "invalid", error: "active_session.total_points는 양의 정수여야 합니다." };
    }
    if (expectedTotalPoints !== null && s.total_points !== expectedTotalPoints) {
      return {
        status: "invalid",
        error: `active_session.total_points(${s.total_points})가 문항 배점 합계(${expectedTotalPoints})와 불일치합니다.`,
      };
    }
  }

  // Submission state vs results & MANDATORY mock_summary consistency (Codex §154 #1)
  if (isBulkMode) {
    const resObj = isPlainObject(s.results) ? s.results : {};
    const resKeysCount = Object.keys(resObj).length;
    if (s.mock_submitted === true) {
      if (resKeysCount !== len) {
        return {
          status: "invalid",
          error: `제출 완료 모의고사(mock_submitted=true)의 채점 결과가 누락되었습니다 (${resKeysCount}/${len}문항).`,
        };
      }
      let calcCorrect = 0;
      let calcWrong = 0;
      let calcUnanswered = 0;
      let calcScore = 0;
      let calcMaxPoints = 0;

      for (let i = 0; i < len; i++) {
        if (!Object.prototype.hasOwnProperty.call(resObj, String(i))) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사의 ${i + 1}번 문항 채점 결과가 누락되었습니다.`,
          };
        }
        const qid = s.question_ids[i];
        const r = resObj[i];
        const expectedPt =
          s.point_map && Object.prototype.hasOwnProperty.call(s.point_map, qid)
            ? Number(s.point_map[qid])
            : Number(r.points ?? 2);
        if (r.points !== undefined && Number(r.points) !== expectedPt) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사의 ${i + 1}번 문항 배점이 point_map과 불일치합니다.`,
          };
        }
        const expectedEarned = r.result === "correct" ? expectedPt : 0;
        if (r.earnedPoints !== undefined && Number(r.earnedPoints) !== expectedEarned) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사의 ${i + 1}번 문항 획득 점수(${r.earnedPoints})가 채점 결과(${expectedEarned})와 불일치합니다.`,
          };
        }
        calcMaxPoints += expectedPt;
        if (r.result === "correct") {
          calcCorrect++;
          calcScore += expectedPt;
        } else {
          calcWrong++;
          const rawAns = s.mock_answers ? s.mock_answers[i] : null;
          if (r.unanswered === true || rawAns === null || rawAns === undefined || rawAns === "") {
            calcUnanswered++;
          }
        }
      }

      if (!isPlainObject(s.mock_summary)) {
        return {
          status: "invalid",
          error: "제출 완료 모의고사(mock_submitted=true)의 채점 요약(mock_summary)이 누락되었습니다.",
        };
      }
      const ms = s.mock_summary;
      if (
        ms.total !== len ||
        !isNonNegInt(ms.correctCount) ||
        !isNonNegInt(ms.wrongCount) ||
        !isNonNegInt(ms.unansweredCount) ||
        !isNonNegInt(ms.score) ||
        !isPositiveInt(ms.maxPoints) ||
        ms.correctCount !== calcCorrect ||
        ms.wrongCount !== calcWrong ||
        ms.unansweredCount !== calcUnanswered ||
        ms.score !== calcScore ||
        ms.maxPoints !== calcMaxPoints
      ) {
        return {
          status: "invalid",
          error: `active_session.mock_summary 집계(${ms.correctCount}/${ms.total}, ${ms.score}/${ms.maxPoints}점)가 문항별 채점 결과(${calcCorrect}/${len}, ${calcScore}/${calcMaxPoints}점)와 불일치합니다.`,
        };
      }
      // Structural & internal-sum validation of accuracy, partBreakdown FIRST (Codex §156 #1, v1.6.2 D05)
      const calcAccuracy = len > 0 ? Math.round((calcCorrect / len) * 1000) / 10 : 0;
      if (ms.accuracy !== undefined && (typeof ms.accuracy !== "number" || !Number.isFinite(ms.accuracy) || ms.accuracy !== calcAccuracy)) {
        return {
          status: "invalid",
          error: `active_session.mock_summary.accuracy(${ms.accuracy})가 실제 정답률(${calcAccuracy}%)과 불일치합니다.`,
        };
      }
      if (ms.partBreakdown !== undefined) {
        if (!Array.isArray(ms.partBreakdown)) {
          return { status: "invalid", error: "active_session.mock_summary.partBreakdown은 배열이어야 합니다." };
        }
        let pbTotal = 0;
        let pbCorrect = 0;
        let pbWrong = 0;
        let pbUnanswered = 0;
        let pbEarned = 0;
        let pbMax = 0;
        for (let pi = 0; pi < ms.partBreakdown.length; pi++) {
          const row = ms.partBreakdown[pi];
          if (
            !isPlainObject(row) ||
            !isNonEmptyString(row.unit_id) ||
            !isNonEmptyString(row.shortTitle) ||
            !isPositiveInt(row.total) ||
            !isNonNegInt(row.correct) ||
            !isNonNegInt(row.wrong) ||
            !isNonNegInt(row.unanswered) ||
            row.correct + row.wrong !== row.total ||
            row.unanswered > row.wrong ||
            !isNonNegInt(row.earnedPoints) ||
            !isPositiveInt(row.maxPoints) ||
            row.earnedPoints > row.maxPoints ||
            typeof row.accuracy !== "number" ||
            !Number.isFinite(row.accuracy)
          ) {
            return {
              status: "invalid",
              error: `active_session.mock_summary.partBreakdown[${pi}] 형식이 올바르지 않습니다.`,
            };
          }
          const rowAcc = Math.round((row.correct / row.total) * 1000) / 10;
          if (row.accuracy !== rowAcc) {
            return {
              status: "invalid",
              error: `active_session.mock_summary.partBreakdown[${pi}] 정답률(${row.accuracy}%)이 수치(${rowAcc}%)와 불일치합니다.`,
            };
          }
          if (row.subjectFailed !== undefined && typeof row.subjectFailed !== "boolean") {
            return {
              status: "invalid",
              error: `active_session.mock_summary.partBreakdown[${pi}].subjectFailed는 불리언이어야 합니다.`,
            };
          }
          pbTotal += row.total;
          pbCorrect += row.correct;
          pbWrong += row.wrong;
          pbUnanswered += row.unanswered;
          pbEarned += row.earnedPoints;
          pbMax += row.maxPoints;
        }
        if (
          ms.partBreakdown.length > 0 &&
          (pbTotal !== len ||
            pbCorrect !== calcCorrect ||
            pbWrong !== calcWrong ||
            pbUnanswered !== calcUnanswered ||
            pbEarned !== calcScore ||
            pbMax !== calcMaxPoints)
        ) {
          return {
            status: "invalid",
            error: "active_session.mock_summary.partBreakdown 영역별 합계가 모의고사 전체 집계와 불일치합니다.",
          };
        }
      }

      if (s.exam_id === "kh-advanced") {
        if (ms.maxPoints !== KH_MOCK_EXAM_CONFIG.totalPoints) {
          return {
            status: "invalid",
            error: `한국사 심화 모의고사 만점은 ${KH_MOCK_EXAM_CONFIG.totalPoints}점이어야 합니다.`,
          };
        }
        const expectedTier = evaluateKhGrade(calcScore);
        if (ms.grade !== expectedTier.grade || ms.passed !== expectedTier.passed) {
          return {
            status: "invalid",
            error: `active_session.mock_summary 등급('${ms.grade}')이 점수(${calcScore}점, 기대 '${expectedTier.grade}')와 불일치합니다.`,
          };
        }
      } else if (s.exam_id === "ca1-written") {
        if (ms.maxPoints !== CA1_MOCK_EXAM_CONFIG.totalPoints) {
          return {
            status: "invalid",
            error: `컴활 1급 필기 모의고사 총 배점은 ${CA1_MOCK_EXAM_CONFIG.totalPoints}점이어야 합니다.`,
          };
        }
        // Always verify averageScore against calcScore/3 even if partBreakdown is omitted (Codex v1.6.2 D03)
        const calcCa1Avg = Math.round((calcScore / CA1_MOCK_EXAM_CONFIG.subjectCount) * 10) / 10;
        if (
          ms.averageScore !== undefined &&
          ms.averageScore !== null &&
          (typeof ms.averageScore !== "number" || !Number.isFinite(ms.averageScore) || ms.averageScore !== calcCa1Avg)
        ) {
          return {
            status: "invalid",
            error: `active_session.mock_summary.averageScore(${ms.averageScore})가 총점 기준 평균(${calcCa1Avg}점)과 불일치합니다.`,
          };
        }
        if (ms.hasSubjectFail !== undefined && typeof ms.hasSubjectFail !== "boolean") {
          return { status: "invalid", error: "active_session.mock_summary.hasSubjectFail은 불리언이어야 합니다." };
        }
        if (ms.failedSubjects !== undefined && !Array.isArray(ms.failedSubjects)) {
          return { status: "invalid", error: "active_session.mock_summary.failedSubjects는 배열이어야 합니다." };
        }
        if (Array.isArray(ms.partBreakdown)) {
          const validSubjectIds = new Set(CA1_CANONICAL_PARTS.map((p) => p.unit_id));
          const seenSubjectIds = new Set(ms.partBreakdown.map((r) => r.unit_id));
          const isFullThreeSubjects =
            ms.partBreakdown.length === CA1_MOCK_EXAM_CONFIG.subjectCount &&
            CA1_CANONICAL_PARTS.every(
              (p) =>
                seenSubjectIds.has(p.unit_id) &&
                ms.partBreakdown.some(
                  (r) =>
                    r.unit_id === p.unit_id &&
                    r.total === p.mock_quota &&
                    r.maxPoints === CA1_MOCK_EXAM_CONFIG.subjectMaxPoints
                )
            ) &&
            ms.partBreakdown.every((r) => validSubjectIds.has(r.unit_id));
          if (!isFullThreeSubjects) {
            return {
              status: "invalid",
              error: "컴활 1급 필기 모의고사 partBreakdown은 3개 과목 각 20문항·100점 만점이어야 합니다.",
            };
          }
          for (let pi = 0; pi < ms.partBreakdown.length; pi++) {
            const row = ms.partBreakdown[pi];
            const expSubjFail = row.earnedPoints < CA1_MOCK_EXAM_CONFIG.subjectPassMin;
            if (row.subjectFailed !== undefined && row.subjectFailed !== expSubjFail) {
              return {
                status: "invalid",
                error: `active_session.mock_summary.partBreakdown[${pi}].subjectFailed(${row.subjectFailed})가 점수(${row.earnedPoints}점) 기준(${expSubjFail})과 불일치합니다.`,
              };
            }
          }
          const expectedCa1 = evaluateCa1Result(ms.partBreakdown);
          if (
            ms.grade !== expectedCa1.grade ||
            ms.passed !== expectedCa1.passed ||
            (ms.averageScore !== undefined && ms.averageScore !== expectedCa1.averageScore) ||
            (ms.hasSubjectFail !== undefined && ms.hasSubjectFail !== expectedCa1.hasSubjectFail)
          ) {
            return {
              status: "invalid",
              error: `active_session.mock_summary 판정('${ms.grade}', 평균 ${ms.averageScore}, 과락 ${ms.hasSubjectFail})이 과목별 기준(기대 '${expectedCa1.grade}', 평균 ${expectedCa1.averageScore}, 과락 ${expectedCa1.hasSubjectFail})과 불일치합니다.`,
            };
          }
          if (Array.isArray(ms.failedSubjects)) {
            if (ms.failedSubjects.length !== expectedCa1.failedSubjects.length) {
              return {
                status: "invalid",
                error: `active_session.mock_summary.failedSubjects 수(${ms.failedSubjects.length})가 실제 과락 과목 수(${expectedCa1.failedSubjects.length})와 불일치합니다.`,
              };
            }
            for (let fi = 0; fi < expectedCa1.failedSubjects.length; fi++) {
              const gotF = ms.failedSubjects[fi];
              const expF = expectedCa1.failedSubjects[fi];
              if (!isPlainObject(gotF) || gotF.unit_id !== expF.unit_id || Number(gotF.earnedPoints) !== expF.earnedPoints) {
                return {
                  status: "invalid",
                  error: `active_session.mock_summary.failedSubjects[${fi}] 항목이 실제 과락 과목과 불일치합니다.`,
                };
              }
            }
          }
        }
      }
      if (ms.weakParts !== undefined) {
        if (!Array.isArray(ms.weakParts)) {
          return { status: "invalid", error: "active_session.mock_summary.weakParts는 배열이어야 합니다." };
        }
        for (let wi = 0; wi < ms.weakParts.length; wi++) {
          const w = ms.weakParts[wi];
          if (
            !isPlainObject(w) ||
            !isNonEmptyString(w.unit_id) ||
            !isNonEmptyString(w.shortTitle) ||
            !isPositiveInt(w.wrong) ||
            typeof w.accuracy !== "number" ||
            !Number.isFinite(w.accuracy) ||
            w.accuracy >= 70
          ) {
            return {
              status: "invalid",
              error: `active_session.mock_summary.weakParts[${wi}] 형식이 올바르지 않습니다.`,
            };
          }
        }
      }
    } else {
      if (resKeysCount > 0) {
        return {
          status: "invalid",
          error: "미제출 모의고사(mock_submitted=false)에는 채점 결과(results)가 포함될 수 없습니다.",
        };
      }
      if (s.mock_summary !== null && s.mock_summary !== undefined) {
        return {
          status: "invalid",
          error: "미제출 모의고사(mock_submitted=false)에는 채점 요약(mock_summary)이 포함될 수 없습니다.",
        };
      }
    }
  }

  // Live-question verification: installed presence, revision match, exam/5-choice/choice-ID, and authoritative re-grading (Codex §154 #1, #2)
  const qMap = context?.questionsMap;
  if (qMap instanceof Map) {
    const missingIds = [];
    const revisionMismatches = [];
    const installedQuestions = [];

    for (let i = 0; i < len; i++) {
      const qid = s.question_ids[i];
      const q = qMap.get(qid);
      if (!q) {
        missingIds.push(qid);
        continue;
      }
      if (s.exam_id && q.exam_id && q.exam_id !== s.exam_id) {
        return {
          status: "invalid",
          error: `active_session 문항(${qid})의 시험(${q.exam_id})이 세션 시험(${s.exam_id})과 불일치합니다.`,
        };
      }
      const expectedRev = Number(s.question_revisions[qid]);
      const installedRev = Number(q.revision || 1);
      if (installedRev !== expectedRev) {
        revisionMismatches.push({ id: qid, sessionRev: expectedRev, installedRev });
        continue;
      }
      if (quizMode === "past_exam" && s.exam_id === "kh-advanced" && !hasCanonicalFiveChoiceOrder(q)) {
        return {
          status: "invalid",
          error: `active_session 문항(${qid})의 선지 순서가 공식 A~E와 불일치합니다.`,
        };
      }
      if (quizMode === "mock" && q.source_type === "official_past") {
        return {
          status: "invalid",
          error: `자체 제작 모의고사 세션에 공식 기출 문항(${qid})이 포함되어 있습니다.`,
        };
      }
      if (isBulkMode && s.exam_id === "kh-advanced" && !isValidFiveChoiceMcq(q)) {
        return {
          status: "invalid",
          error: `active_session 문항(${qid})이 유효한 5지선다 객관식이 아닙니다.`,
        };
      }
      if (isBulkMode && s.exam_id === "ca1-written" && !isValidFourChoiceMcq(q)) {
        return {
          status: "invalid",
          error: `active_session 문항(${qid})이 유효한 4지선다 객관식이 아닙니다.`,
        };
      }
      if (s.mock_answers && Object.prototype.hasOwnProperty.call(s.mock_answers, String(i))) {
        const chk = isValidAnswerTokenForQuestion(q, s.mock_answers[i]);
        if (!chk.ok) return { status: "invalid", error: `active_session.mock_answers[${i}]: ${chk.reason}` };
      }
      if (s.draft_choices && Object.prototype.hasOwnProperty.call(s.draft_choices, String(i))) {
        const chk = isValidAnswerTokenForQuestion(q, s.draft_choices[i]);
        if (!chk.ok) return { status: "invalid", error: `active_session.draft_choices[${i}]: ${chk.reason}` };
      }
      if (s.results && s.results[i]?.selectedChoiceId != null) {
        const chk = isValidAnswerTokenForQuestion(q, s.results[i].selectedChoiceId);
        if (!chk.ok) return { status: "invalid", error: `active_session.results[${i}]: ${chk.reason}` };
      }
      installedQuestions.push(q);
    }

    if (missingIds.length > 0 || revisionMismatches.length > 0) {
      const parts = [];
      if (missingIds.length > 0) parts.push(`미설치 문항 ${missingIds.length}건(${missingIds.slice(0, 3).join(", ")})`);
      if (revisionMismatches.length > 0) {
        const sample = revisionMismatches[0];
        parts.push(`판번호 불일치 ${revisionMismatches.length}건(${sample.id} 세션 rev.${sample.sessionRev} ≠ 설치 rev.${sample.installedRev})`);
      }
      const reason = `진행 중 세션 문항 불일치(${parts.join(" · ")}): 해당 콘텐츠 팩을 재설치한 뒤 다시 이용해 주세요.`;
      return {
        status: "detach",
        error: reason,
        detachReason: reason,
        missingIds,
        revisionMismatches,
      };
    }

    // Validate official past-exam round, order, official HP pack identity, active scope & per-question official points (APP-D01, D04, D06)
    if (quizMode === "past_exam") {
      const pastCheck = validateOfficialPastSessionQuestions(installedQuestions, {
        examId: s.exam_id,
        examRound: s.exam_round,
        pointMap: s.point_map || {},
        activePackIds: context?.activePackIds || null,
      });
      if (!pastCheck.ok) {
        return { status: "invalid", error: `active_session 공식 기출 정합성 오류: ${pastCheck.reason}` };
      }
    }

    // Validate CA1 3-subject × 20-question distribution for BOTH unsubmitted and submitted sessions (Codex v1.6.2 D04)
    if (quizMode === "mock" && s.exam_id === "ca1-written") {
      const subjCheck = validateCa1SubjectDistribution(installedQuestions);
      if (!subjCheck.ok) {
        return { status: "invalid", error: `active_session 과목 구성 오류: ${subjCheck.reason}` };
      }
    }

    // All questions installed with exact matching revisions -> authoritatively re-grade submitted bulk exam!
    if (isBulkMode && s.mock_submitted === true) {
      let regraded;
      try {
        regraded = gradeRealisticMockExam(installedQuestions, s.point_map || {}, s.mock_answers || {}, s.exam_id, quizMode);
      } catch (err) {
        return { status: "invalid", error: `제출 모의고사 재채점 검증 실패: ${err.message}` };
      }

      for (let i = 0; i < len; i++) {
        const storedR = s.results[i];
        const expectedR = regraded.results[i];
        if (
          storedR.result !== expectedR.result ||
          (storedR.selectedChoiceId ?? null) !== (expectedR.selectedChoiceId ?? null) ||
          Boolean(storedR.unanswered) !== Boolean(expectedR.unanswered) ||
          (storedR.points !== undefined && Number(storedR.points) !== Number(expectedR.points)) ||
          (storedR.earnedPoints !== undefined && Number(storedR.earnedPoints) !== Number(expectedR.earnedPoints))
        ) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사의 ${i + 1}번 문항(${s.question_ids[i]}) 채점 결과가 설치된 문항 정답 기준과 불일치합니다.`,
          };
        }
      }

      const ms = s.mock_summary;
      if (
        ms.correctCount !== regraded.correctCount ||
        ms.wrongCount !== regraded.wrongCount ||
        ms.unansweredCount !== regraded.unansweredCount ||
        ms.score !== regraded.score ||
        ms.maxPoints !== regraded.maxPoints ||
        ms.grade !== regraded.grade ||
        ms.passed !== regraded.passed ||
        (ms.accuracy !== undefined && ms.accuracy !== regraded.accuracy) ||
        (ms.averageScore !== undefined && ms.averageScore !== regraded.averageScore) ||
        (ms.hasSubjectFail !== undefined && ms.hasSubjectFail !== regraded.hasSubjectFail)
      ) {
        return {
          status: "invalid",
          error: `제출 완료 모의고사 요약(${ms.score}/${ms.maxPoints}점, ${ms.grade})이 재채점 결과(${regraded.score}/${regraded.maxPoints}점, ${regraded.grade})와 불일치합니다.`,
        };
      }
      if (Array.isArray(ms.failedSubjects)) {
        if (ms.failedSubjects.length !== regraded.failedSubjects.length) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사 과락 과목 수(${ms.failedSubjects.length})가 재채점 결과(${regraded.failedSubjects.length})와 불일치합니다.`,
          };
        }
        for (let fi = 0; fi < regraded.failedSubjects.length; fi++) {
          const gotF = ms.failedSubjects[fi];
          const expF = regraded.failedSubjects[fi];
          if (!isPlainObject(gotF) || gotF.unit_id !== expF.unit_id || Number(gotF.earnedPoints) !== expF.earnedPoints) {
            return {
              status: "invalid",
              error: `제출 완료 모의고사 과락 과목('${gotF?.unit_id}')이 재채점 결과와 불일치합니다.`,
            };
          }
        }
      }

      // Cross-verify partBreakdown & weakParts against authoritative re-grade row by row (Codex §156 #1, v1.6.2 D03)
      if (Array.isArray(ms.partBreakdown)) {
        if (ms.partBreakdown.length !== regraded.partBreakdown.length) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사 영역별 집계 개수(${ms.partBreakdown.length})가 재채점 결과(${regraded.partBreakdown.length})와 불일치합니다.`,
          };
        }
        for (let pi = 0; pi < regraded.partBreakdown.length; pi++) {
          const got = ms.partBreakdown[pi];
          const exp = regraded.partBreakdown[pi];
          if (
            got.unit_id !== exp.unit_id ||
            got.total !== exp.total ||
            got.correct !== exp.correct ||
            got.wrong !== exp.wrong ||
            got.unanswered !== exp.unanswered ||
            got.earnedPoints !== exp.earnedPoints ||
            got.maxPoints !== exp.maxPoints ||
            got.accuracy !== exp.accuracy ||
            (got.subjectFailed !== undefined && got.subjectFailed !== exp.subjectFailed)
          ) {
            return {
              status: "invalid",
              error: `제출 완료 모의고사 영역별 통계('${got.unit_id}')가 재채점 결과와 불일치합니다.`,
            };
          }
        }
      }
      if (Array.isArray(ms.weakParts)) {
        if (ms.weakParts.length !== regraded.weakParts.length) {
          return {
            status: "invalid",
            error: `제출 완료 모의고사 취약 영역 수(${ms.weakParts.length})가 재채점 결과(${regraded.weakParts.length})와 불일치합니다.`,
          };
        }
        for (let wi = 0; wi < regraded.weakParts.length; wi++) {
          const got = ms.weakParts[wi];
          const exp = regraded.weakParts[wi];
          if (got.unit_id !== exp.unit_id || got.wrong !== exp.wrong || got.accuracy !== exp.accuracy) {
            return {
              status: "invalid",
              error: `제출 완료 모의고사 취약 영역('${got.unit_id}')이 재채점 결과와 불일치합니다.`,
            };
          }
        }
      }

      return {
        status: "ok",
        error: null,
        detachReason: null,
        missingIds: [],
        revisionMismatches: [],
        rebuiltMockSummary: buildMockSummaryFromGraded(regraded),
      };
    }
  }

  return { status: "ok", error: null, detachReason: null, missingIds: [], revisionMismatches: [] };
}

export function validateActiveSessionObject(s, context = {}) {
  const assessment = assessActiveSessionRestore(s, context);
  if (assessment.status === "ok") return null;
  if (assessment.status === "detach" && context?.allowDetachIncompatibleSession === true) {
    return null;
  }
  return assessment.error;
}

/**
 * Pure synchronous structural & type validator usable BOTH in validateBackupPayload and
 * inside restoreBackupAtomic BEFORE clearing existing stores (Codex §150 #7).
 */
export function validateBackupStructureSync(payload) {
  if (!isPlainObject(payload)) return "백업 최상위 구조가 올바르지 않습니다.";
  if (payload.backup_version !== BACKUP_FORMAT_VERSION) {
    return `지원하지 않는 백업 버전입니다 (파일: ${payload.backup_version}, 지원: ${BACKUP_FORMAT_VERSION}).`;
  }
  if (!isValidIsoDateTime(payload.created_at)) return "백업 생성 시각(created_at) 형식이 올바르지 않습니다.";
  if (!isNonNegInt(payload.tombstone_generation)) return "tombstone_generation은 0 이상 정수여야 합니다.";

  if (payload.tombstone_generations_by_exam !== undefined) {
    if (!isPlainObject(payload.tombstone_generations_by_exam)) {
      return "tombstone_generations_by_exam은 객체여야 합니다.";
    }
    for (const [eid, gen] of Object.entries(payload.tombstone_generations_by_exam)) {
      if (!isNonEmptyString(eid) || !isNonNegInt(gen)) {
        return `시험별 중지 목록 세대 값이 올바르지 않습니다: ${eid}=${gen}`;
      }
    }
  }

  if (
    !Array.isArray(payload.study_progress) ||
    !Array.isArray(payload.study_logs) ||
    !Array.isArray(payload.tombstones)
  ) {
    return "필수 백업 배열(study_progress/study_logs/tombstones)이 누락되었습니다.";
  }

  const counts = payload.counts;
  if (
    !isPlainObject(counts) ||
    counts.study_progress !== payload.study_progress.length ||
    counts.study_logs !== payload.study_logs.length ||
    counts.tombstones !== payload.tombstones.length
  ) {
    return "백업 건수 불일치: 파일이 잘렸거나 변조되었습니다.";
  }

  const progIds = new Set();
  for (let i = 0; i < payload.study_progress.length; i++) {
    const p = payload.study_progress[i];
    if (!isPlainObject(p) || !isNonEmptyString(p.question_id)) {
      return `study_progress[${i}]의 question_id 키가 올바르지 않습니다.`;
    }
    if (progIds.has(p.question_id)) {
      return `중복 study_progress question_id: ${p.question_id}`;
    }
    if (!isNonNegInt(p.attempts) || !isNonNegInt(p.correct_count) || !isNonNegInt(p.wrong_count)) {
      return `study_progress[${i}]의 풀이 카운트 타입이 올바르지 않습니다.`;
    }
    if (p.next_review_date !== null && p.next_review_date !== undefined && !isValidYmdDate(p.next_review_date)) {
      return `study_progress[${i}]의 next_review_date 형식이 올바르지 않습니다.`;
    }
    if (p.reports_by_revision !== undefined) {
      if (!isPlainObject(p.reports_by_revision)) {
        return `study_progress[${i}]의 reports_by_revision은 객체여야 합니다.`;
      }
      for (const [revKey, rec] of Object.entries(p.reports_by_revision)) {
        const repErr = validateReportRecord(
          rec,
          p.question_id,
          revKey,
          `study_progress[${i}].reports_by_revision[${revKey}]`
        );
        if (repErr) return repErr;
      }
    }
    progIds.add(p.question_id);
  }

  if (payload.error_reports !== undefined) {
    if (!Array.isArray(payload.error_reports)) return "error_reports는 배열이어야 합니다.";
    if (counts.error_reports !== undefined && counts.error_reports !== payload.error_reports.length) {
      return "error_reports 건수 불일치: 파일이 손상되었습니다.";
    }
    const seenReportIds = new Set();
    for (let i = 0; i < payload.error_reports.length; i++) {
      const rec = payload.error_reports[i];
      const repErr = validateReportRecord(rec, null, null, `error_reports[${i}]`);
      if (repErr) return repErr;
      if (seenReportIds.has(rec.report_id)) return `중복 error_reports report_id: ${rec.report_id}`;
      seenReportIds.add(rec.report_id);
    }
  }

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
      return `study_logs[${i}]의 필수 키 또는 필드 타입이 올바르지 않습니다.`;
    }
    if (l.submit_key !== `${l.session_id}::${l.item_index}`) {
      return `study_logs[${i}]의 submit_key가 (session_id, item_index)와 불일치합니다.`;
    }
    if (logKeys.has(l.submit_key)) return `중복 study_logs submit_key: ${l.submit_key}`;
    logKeys.add(l.submit_key);
  }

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
      return `tombstones[${i}]의 키 또는 필드 타입이 올바르지 않습니다.`;
    }
    const tk = `${t.question_id}::${t.revision}`;
    if (tombKeys.has(tk)) return `중복 tombstone 키: ${tk}`;
    tombKeys.add(tk);
  }

  if (payload.ui_prefs !== null && payload.ui_prefs !== undefined) {
    if (
      !isPlainObject(payload.ui_prefs) ||
      ![1, 2, 3].includes(payload.ui_prefs.fontScale) ||
      !["light", "dark"].includes(payload.ui_prefs.theme)
    ) {
      return "ui_prefs 형식이 올바르지 않습니다.";
    }
  }

  const sessionErr = validateActiveSessionObject(payload.active_session);
  if (sessionErr) return sessionErr;

  if (payload.concept_state !== undefined && payload.concept_state !== null) {
    const cs = payload.concept_state;
    if (!isPlainObject(cs)) return "concept_state는 객체여야 합니다.";
    if (cs.notes !== undefined) {
      if (!isPlainObject(cs.notes)) return "concept_state.notes는 객체여야 합니다.";
      for (const [cid, rec] of Object.entries(cs.notes)) {
        if (!isNonEmptyString(cid) || !isPlainObject(rec)) {
          return `concept_state.notes['${cid}'] 형식이 올바르지 않습니다.`;
        }
        if (rec.memo !== undefined && typeof rec.memo !== "string") {
          return `concept_state.notes['${cid}'].memo는 문자열이어야 합니다.`;
        }
      }
    }
  }

  if (payload.past_exam_records !== undefined && payload.past_exam_records !== null) {
    if (!isPlainObject(payload.past_exam_records)) {
      return "past_exam_records는 객체여야 합니다.";
    }
    for (const [eid, roundsObj] of Object.entries(payload.past_exam_records)) {
      if (!isNonEmptyString(eid) || !isPlainObject(roundsObj)) {
        return `past_exam_records['${eid}'] 형식이 올바르지 않습니다.`;
      }
      for (const [rKey, rec] of Object.entries(roundsObj)) {
        if (!/^\d+$/.test(rKey) || !isPlainObject(rec)) {
          return `past_exam_records['${eid}']['${rKey}'] 형식이 올바르지 않습니다.`;
        }
        if (!isPositiveInt(rec.exam_round) || String(rec.exam_round) !== rKey) {
          return `past_exam_records['${eid}']['${rKey}'].exam_round가 키와 불일치합니다.`;
        }
        if (rec.exam_date !== undefined && rec.exam_date !== null && !isValidYmdDate(rec.exam_date)) {
          return `past_exam_records['${eid}']['${rKey}'].exam_date 형식이 올바르지 않습니다.`;
        }
        if (!isNonNegInt(rec.best_score) || rec.best_score > 100) {
          return `past_exam_records['${eid}']['${rKey}'].best_score는 0~100 정수여야 합니다.`;
        }
        if (!isNonNegInt(rec.latest_score) || rec.latest_score > 100) {
          return `past_exam_records['${eid}']['${rKey}'].latest_score는 0~100 정수여야 합니다.`;
        }
        if (rec.best_score < rec.latest_score) {
          return `past_exam_records['${eid}']['${rKey}'].best_score(${rec.best_score})가 latest_score(${rec.latest_score})보다 작습니다.`;
        }
        if (!isPositiveInt(rec.attempt_count)) {
          return `past_exam_records['${eid}']['${rKey}'].attempt_count는 1 이상 정수여야 합니다.`;
        }
        if (eid === "kh-advanced") {
          const expBestGrade = evaluateKhGrade(rec.best_score).grade;
          const expLatestGrade = evaluateKhGrade(rec.latest_score).grade;
          if (rec.best_grade !== expBestGrade) {
            return `past_exam_records['${eid}']['${rKey}'].best_grade('${rec.best_grade}')가 점수(${rec.best_score}점, 기대 '${expBestGrade}')와 불일치합니다.`;
          }
          if (rec.latest_grade !== expLatestGrade) {
            return `past_exam_records['${eid}']['${rKey}'].latest_grade('${rec.latest_grade}')가 점수(${rec.latest_score}점, 기대 '${expLatestGrade}')와 불일치합니다.`;
          }
        } else {
          if (rec.best_grade !== null && rec.best_grade !== undefined && !isNonEmptyString(rec.best_grade)) {
            return `past_exam_records['${eid}']['${rKey}'].best_grade 형식이 올바르지 않습니다.`;
          }
          if (rec.latest_grade !== null && rec.latest_grade !== undefined && !isNonEmptyString(rec.latest_grade)) {
            return `past_exam_records['${eid}']['${rKey}'].latest_grade 형식이 올바르지 않습니다.`;
          }
        }
        if (
          !Array.isArray(rec.completed_attempt_ids) ||
          rec.completed_attempt_ids.length === 0 ||
          rec.completed_attempt_ids.some((id) => !isNonEmptyString(id))
        ) {
          return `past_exam_records['${eid}']['${rKey}'].completed_attempt_ids는 1건 이상의 문자열 배열이어야 합니다.`;
        }
        const uniqAttemptIds = new Set(rec.completed_attempt_ids);
        if (uniqAttemptIds.size !== rec.completed_attempt_ids.length) {
          return `past_exam_records['${eid}']['${rKey}'].completed_attempt_ids에 중복 ID가 있습니다.`;
        }
        if (rec.completed_attempt_ids.length !== rec.attempt_count) {
          return `past_exam_records['${eid}']['${rKey}'].attempt_count(${rec.attempt_count})가 completed_attempt_ids 수(${rec.completed_attempt_ids.length})와 불일치합니다.`;
        }
        if (!isNonEmptyString(rec.latest_attempt_id) || !uniqAttemptIds.has(rec.latest_attempt_id)) {
          return `past_exam_records['${eid}']['${rKey}'].latest_attempt_id가 completed_attempt_ids에 속하지 않습니다.`;
        }
        if (rec.latest_submitted_at !== undefined && rec.latest_submitted_at !== null && !isValidIsoDateTime(rec.latest_submitted_at)) {
          return `past_exam_records['${eid}']['${rKey}'].latest_submitted_at 형식이 올바르지 않습니다.`;
        }
        if (rec.latest_wrong_question_ids !== undefined) {
          if (
            !Array.isArray(rec.latest_wrong_question_ids) ||
            rec.latest_wrong_question_ids.some((id) => !isNonEmptyString(id))
          ) {
            return `past_exam_records['${eid}']['${rKey}'].latest_wrong_question_ids는 문자열 배열이어야 합니다.`;
          }
          if (new Set(rec.latest_wrong_question_ids).size !== rec.latest_wrong_question_ids.length) {
            return `past_exam_records['${eid}']['${rKey}'].latest_wrong_question_ids에 중복 문항 ID가 있습니다.`;
          }
          if (eid === "kh-advanced") {
            const rPad = String(rec.exam_round).padStart(3, "0");
            const reRoundHp = new RegExp(`^HP-${rPad}(00[1-9]|0[1-4][0-9]|050)$`);
            for (const wqid of rec.latest_wrong_question_ids) {
              if (!reRoundHp.test(wqid)) {
                return `past_exam_records['${eid}']['${rKey}'].latest_wrong_question_ids에 해당 회차 공식 문항이 아닌 ID('${wqid}')가 포함되어 있습니다.`;
              }
            }
          }
        }
      }
    }
  }

  return null;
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
    ...(snapshot.settings?.past_exam_records !== undefined
      ? { past_exam_records: snapshot.settings.past_exam_records }
      : {}),
  };

  const checksum = await computeIntegrityHash(canonicalBackupBody(payload));
  return { ...payload, checksum };
}

export async function validateBackupPayload(rawText, currentSnapshot) {
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return { valid: false, error: "JSON 파싱 실패: 손상된 백업 파일입니다." };
  }

  const structErr = validateBackupStructureSync(payload);
  if (structErr) {
    return { valid: false, error: structErr };
  }

  let activeSessionDetachReason = null;
  if (payload.active_session) {
    const questionsMap = new Map((currentSnapshot?.questions || []).map((q) => [q.id, q]));
    const activePackIds = currentSnapshot
      ? getActivePackIdsForExam(currentSnapshot, payload.active_session.exam_id)
      : null;
    const assessment = assessActiveSessionRestore(payload.active_session, {
      questionsMap,
      activePackIds,
    });
    if (assessment.status === "invalid") {
      return { valid: false, error: assessment.error };
    }
    if (assessment.status === "detach") {
      activeSessionDetachReason = assessment.detachReason;
    }
  }

  if (!isNonEmptyString(payload.checksum)) {
    return { valid: false, error: "무결성 체크섬이 누락된 백업 파일입니다." };
  }
  const bodyStr = canonicalBackupBody(payload);
  let expected;
  if (payload.checksum.startsWith("fnv:")) {
    expected = legacyFnvHash(new TextEncoder().encode(bodyStr));
  } else {
    expected = await computeIntegrityHash(bodyStr);
  }
  if (payload.checksum !== expected) {
    return {
      valid: false,
      error: "무결성 체크섬 불일치: 파일이 손상되었거나 임의 수정되었습니다.",
    };
  }

  const installedPacksMap = new Map((currentSnapshot.packs || []).map((p) => [p.pack_id, p]));
  const missingPacks = (payload.required_packs || []).filter((rp) => !installedPacksMap.has(rp.pack_id));
  const versionMismatches = (payload.required_packs || [])
    .filter((rp) => {
      const inst = installedPacksMap.get(rp.pack_id);
      return inst && inst.pack_version !== rp.pack_version;
    })
    .map((rp) => ({
      pack_id: rp.pack_id,
      title: rp.title,
      backup_version: rp.pack_version,
      installed_version: installedPacksMap.get(rp.pack_id)?.pack_version || "-",
    }));
  const localReportCount = getActiveReports(currentSnapshot.progressList).length;

  const curWrongNotes = (currentSnapshot.progressList || []).filter(isQuestionInWrongNote).length;
  const bakWrongNotes = (payload.study_progress || []).filter(isQuestionInWrongNote).length;
  const curBookmarks = (currentSnapshot.progressList || []).filter(isQuestionBookmarked).length;
  const bakBookmarks = (payload.study_progress || []).filter(isQuestionBookmarked).length;
  const curSummaryQs = (currentSnapshot.progressList || []).filter(isQuestionInManualSummary).length;
  const bakSummaryQs = (payload.study_progress || []).filter(isQuestionInManualSummary).length;
  const curSummaryCs = Object.values(currentSnapshot.settings?.concept_state?.notes || {}).filter(
    isConceptInManualSummary
  ).length;
  const bakSummaryCs = Object.values(payload.concept_state?.notes || {}).filter(
    isConceptInManualSummary
  ).length;

  return {
    valid: true,
    payload,
    diff: {
      created_at: payload.created_at,
      backup_app_version: payload.app_version || "-",
      selected_exam: payload.ui_prefs?.selectedExam || "",
      current_logs: currentSnapshot.logs.length,
      backup_logs: payload.study_logs.length,
      current_progress: (currentSnapshot.progressList || []).length,
      backup_progress: (payload.study_progress || []).length,
      current_unresolved: currentSnapshot.progressList.filter((p) => p.unresolved).length,
      backup_unresolved: payload.study_progress.filter((p) => p.unresolved).length,
      current_wrong_notes: curWrongNotes,
      backup_wrong_notes: bakWrongNotes,
      current_bookmarks: curBookmarks,
      backup_bookmarks: bakBookmarks,
      current_summary: curSummaryCs + curSummaryQs,
      backup_summary: bakSummaryCs + bakSummaryQs,
      has_active_session: Boolean(payload.active_session && payload.active_session.question_ids?.length),
      active_session_detached_reason: activeSessionDetachReason,
      current_tomb_gen: Number(currentSnapshot.tombstoneMeta?.generation || 0),
      backup_tomb_gen: Number(payload.tombstone_generation || 0),
      local_reports_preserved: localReportCount,
      missing_packs: missingPacks,
      version_mismatches: versionMismatches,
    },
  };
}
