import {
  CA1_CANONICAL_PARTS,
  CA1_MOCK_EXAM_CONFIG,
  KH_CANONICAL_PARTS,
  KH_MOCK_EXAM_CONFIG,
  getCanonicalPartMeta,
} from "./constants.js";

function shuffle(arr, rng = Math.random) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Validates that a question is a genuine 5-choice MCQ with 5 distinct non-empty choices
 * and a valid correct_choice_id matching one of the choices (Codex §150 #5).
 */
export function isValidFiveChoiceMcq(q) {
  if (!q || typeof q !== "object" || !q.id) return false;
  if (q.question_type !== "mcq") return false;
  const choices = Array.isArray(q.choices) ? q.choices : [];
  if (choices.length !== 5) return false;
  const ids = new Set();
  for (const c of choices) {
    if (!c || typeof c.id !== "string" || !c.id.trim() || typeof c.text !== "string" || !c.text.trim()) {
      return false;
    }
    ids.add(c.id);
  }
  if (ids.size !== 5) return false;
  return ids.has(q.answer?.correct_choice_id);
}

const CANONICAL_FIVE_CHOICE_IDS = ["A", "B", "C", "D", "E"];

/**
 * Checks that a 5-choice MCQ has exact canonical choice IDs A, B, C, D, E in ascending order (APP-D06).
 */
export function hasCanonicalFiveChoiceOrder(q) {
  if (!isValidFiveChoiceMcq(q)) return false;
  const choices = q.choices;
  for (let i = 0; i < CANONICAL_FIVE_CHOICE_IDS.length; i++) {
    if (choices[i]?.id !== CANONICAL_FIVE_CHOICE_IDS[i]) return false;
  }
  return true;
}

/**
 * Returns choices in canonical A..E ID order for official_past questions on ALL paths (APP-D06),
 * while preserving original array order for non-official questions.
 */
export function getOrderedChoicesForQuestion(q) {
  const choices = Array.isArray(q?.choices) ? [...q.choices] : [];
  if (q?.source_type !== "official_past") return choices;
  return choices.sort((a, b) => {
    const ia = CANONICAL_FIVE_CHOICE_IDS.indexOf(a?.id);
    const ib = CANONICAL_FIVE_CHOICE_IDS.indexOf(b?.id);
    const ra = ia === -1 ? 99 : ia;
    const rb = ib === -1 ? 99 : ib;
    return ra - rb;
  });
}

/**
 * Validates that a question is a genuine 4-choice MCQ with 4 distinct non-empty choices
 * and a valid correct_choice_id matching one of the choices (for CA1 Written 60Q Mock Exam).
 */
export function isValidFourChoiceMcq(q) {
  if (!q || typeof q !== "object" || !q.id) return false;
  if (q.question_type !== "mcq") return false;
  const choices = Array.isArray(q.choices) ? q.choices : [];
  if (choices.length !== 4) return false;
  const ids = new Set();
  for (const c of choices) {
    if (!c || typeof c.id !== "string" || !c.id.trim() || typeof c.text !== "string" || !c.text.trim()) {
      return false;
    }
    ids.add(c.id);
  }
  if (ids.size !== 4) return false;
  return ids.has(q.answer?.correct_choice_id);
}

/**
 * Validates mock exam per-question point map and distribution (Codex §152 #3).
 * - For KH-Advanced (50Q): every question must have an integer point in {1, 2, 3},
 *   no extraneous keys, exact count distribution (1pt:10, 2pt:30, 3pt:10), and total === 100.
 *   Blocks manipulated maps such as { 1 question: 51pt, 49 questions: 1pt }.
 * - For non-KH exams: integer points in 1..10, no extraneous keys.
 */
export function validateMockPointMap(questionIds, pointMap, examId = "kh-advanced") {
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    return { ok: false, code: "EMPTY_SESSION", reason: "문항 목록이 비어 있습니다." };
  }
  if (!pointMap || typeof pointMap !== "object" || Array.isArray(pointMap)) {
    return { ok: false, code: "INVALID_POINTS", reason: "배점 맵(point_map)은 객체여야 합니다." };
  }
  const idSet = new Set(questionIds);
  for (const qid of Object.keys(pointMap)) {
    if (!idSet.has(qid)) {
      return { ok: false, code: "INVALID_POINTS", reason: `세션 외 문항 ID('${qid}')가 배점 맵에 포함되어 있습니다.` };
    }
  }

  if (examId === "kh-advanced") {
    if (questionIds.length !== KH_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        ok: false,
        code: "INVALID_MOCK_COUNT",
        reason: `한국사 심화 모의고사는 정확히 ${KH_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${questionIds.length}문항).`,
      };
    }
    const breakdown = { 1: 0, 2: 0, 3: 0 };
    let totalPoints = 0;
    for (const qid of questionIds) {
      const pt = pointMap[qid];
      if (!Number.isInteger(pt) || (pt !== 1 && pt !== 2 && pt !== 3)) {
        return {
          ok: false,
          code: "INVALID_POINTS",
          reason: `문항(${qid})의 배점(${pt})이 허용 범위(1·2·3점)를 벗어납니다.`,
        };
      }
      breakdown[pt]++;
      totalPoints += pt;
    }
    const reqDist = KH_MOCK_EXAM_CONFIG.pointDistribution;
    if (
      totalPoints !== KH_MOCK_EXAM_CONFIG.totalPoints ||
      breakdown[1] !== reqDist[1] ||
      breakdown[2] !== reqDist[2] ||
      breakdown[3] !== reqDist[3]
    ) {
      return {
        ok: false,
        code: "INVALID_POINT_DISTRIBUTION",
        reason: `배점 분포가 기준(1점×${reqDist[1]}, 2점×${reqDist[2]}, 3점×${reqDist[3]} = ${KH_MOCK_EXAM_CONFIG.totalPoints}점)과 불일치합니다 (현재 1점×${breakdown[1]}, 2점×${breakdown[2]}, 3점×${breakdown[3]} = ${totalPoints}점).`,
      };
    }
    return { ok: true, totalPoints, breakdown };
  }

  if (examId === "ca1-written") {
    if (questionIds.length !== CA1_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        ok: false,
        code: "INVALID_MOCK_COUNT",
        reason: `컴활 1급 필기 모의고사는 정확히 ${CA1_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${questionIds.length}문항).`,
      };
    }
    let totalPoints = 0;
    const reqPt = CA1_MOCK_EXAM_CONFIG.pointsPerQuestion;
    for (const qid of questionIds) {
      const pt = pointMap[qid];
      if (!Number.isInteger(pt) || pt !== reqPt) {
        return {
          ok: false,
          code: "INVALID_POINTS",
          reason: `컴활 1급 필기 문항(${qid})의 배점(${pt})은 ${reqPt}점이어야 합니다.`,
        };
      }
      totalPoints += pt;
    }
    if (totalPoints !== CA1_MOCK_EXAM_CONFIG.totalPoints) {
      return {
        ok: false,
        code: "INVALID_POINT_DISTRIBUTION",
        reason: `컴활 1급 필기 총 배점은 ${CA1_MOCK_EXAM_CONFIG.totalPoints}점(60문항×${reqPt}점)이어야 합니다 (현재 ${totalPoints}점).`,
      };
    }
    return { ok: true, totalPoints, breakdown: { [reqPt]: questionIds.length } };
  }

  let totalPoints = 0;
  for (const qid of questionIds) {
    if (Object.prototype.hasOwnProperty.call(pointMap, qid)) {
      const pt = pointMap[qid];
      if (!Number.isInteger(pt) || pt < 1 || pt > 10) {
        return {
          ok: false,
          code: "INVALID_POINTS",
          reason: `문항(${qid})의 배점(${pt})이 허용 범위(1~10점)를 벗어납니다.`,
        };
      }
      totalPoints += pt;
    } else {
      totalPoints += 2;
    }
  }
  return { ok: true, totalPoints, breakdown: null };
}

/**
 * Distinguishes genuine unanswered (`null` / `undefined` / `""`) from invalid non-existent choice IDs
 * such as `"Z"` on an A~E MCQ (Codex §152 #3).
 */
export function isValidAnswerTokenForQuestion(question, answerValue) {
  if (answerValue === null || answerValue === undefined || answerValue === "") {
    return { ok: true, unanswered: true, normalized: null };
  }
  if (typeof answerValue !== "string") {
    return {
      ok: false,
      code: "INVALID_ANSWER_CHOICE",
      reason: `문항(${question?.id || "-"}) 답안 형식이 문자열이 아닙니다.`,
    };
  }
  if (question?.question_type === "mcq") {
    const validIds = new Set((question.choices || []).map((c) => c?.id).filter(Boolean));
    if (!validIds.has(answerValue)) {
      return {
        ok: false,
        code: "INVALID_ANSWER_CHOICE",
        reason: `문항(${question.id})에 존재하지 않는 선지 ID('${answerValue}')가 선택되었습니다.`,
      };
    }
    return { ok: true, unanswered: false, normalized: answerValue };
  }
  if (!["correct", "partial", "wrong"].includes(answerValue)) {
    return {
      ok: false,
      code: "INVALID_ANSWER_CHOICE",
      reason: `문항(${question?.id || "-"})의 자가 채점 값('${answerValue}')이 올바르지 않습니다.`,
    };
  }
  return { ok: true, unanswered: false, normalized: answerValue };
}

/**
 * Normalizes session_version for strict optimistic concurrency comparison (Codex §156 #3).
 * Legacy unversioned sessions (`null` / `undefined`) normalize to `0` so they match ONLY
 * another unversioned legacy session (`0 === 0`) and NEVER overwrite a migrated versioned session (`1, 2, 3...`).
 */
export function normalizeSessionVersion(v) {
  return Number.isInteger(v) && v >= 1 ? v : 0;
}

/**
 * Returns true for bulk-graded exam modes ("mock" custom mock exam OR "past_exam" official round exam).
 */
export function isBulkQuizMode(quizMode) {
  return quizMode === "mock" || quizMode === "past_exam";
}

/**
 * Validates official past-exam per-question point map (R80-D28, D29).
 * Unlike custom mock exams (fixed 10/30/10 distribution), official KH-Advanced rounds
 * use actual KCCI per-question points (each integer in {1, 2, 3}, exact 50Q, exact sum 100pt).
 */
export function validatePastExamPointMap(questionIds, pointMap, examId = "kh-advanced") {
  if (!Array.isArray(questionIds) || questionIds.length === 0) {
    return { ok: false, code: "EMPTY_SESSION", reason: "문항 목록이 비어 있습니다." };
  }
  if (!pointMap || typeof pointMap !== "object" || Array.isArray(pointMap)) {
    return { ok: false, code: "INVALID_POINTS", reason: "공식 기출 배점 맵(point_map)은 객체여야 합니다." };
  }
  const idSet = new Set(questionIds);
  for (const qid of Object.keys(pointMap)) {
    if (!idSet.has(qid)) {
      return { ok: false, code: "INVALID_POINTS", reason: `세션 외 문항 ID('${qid}')가 배점 맵에 포함되어 있습니다.` };
    }
  }
  if (examId === "kh-advanced") {
    if (questionIds.length !== KH_MOCK_EXAM_CONFIG.totalQuestions) {
      return {
        ok: false,
        code: "INVALID_PAST_EXAM_COUNT",
        reason: `한능검 심화 공식 기출 실전 풀이는 정확히 ${KH_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${questionIds.length}문항).`,
      };
    }
    const breakdown = { 1: 0, 2: 0, 3: 0 };
    let totalPoints = 0;
    for (const qid of questionIds) {
      const pt = pointMap[qid];
      if (!Number.isInteger(pt) || (pt !== 1 && pt !== 2 && pt !== 3)) {
        return {
          ok: false,
          code: "INVALID_POINTS",
          reason: `공식 기출 문항(${qid})의 배점(${pt})이 허용 범위(1·2·3점)를 벗어납니다.`,
        };
      }
      breakdown[pt]++;
      totalPoints += pt;
    }
    if (totalPoints !== KH_MOCK_EXAM_CONFIG.totalPoints) {
      return {
        ok: false,
        code: "INVALID_POINT_SUM",
        reason: `공식 기출 50문항 배점 합계는 정확히 ${KH_MOCK_EXAM_CONFIG.totalPoints}점이어야 합니다 (현재 ${totalPoints}점).`,
      };
    }
    return { ok: true, totalPoints, breakdown };
  }
  return validateMockPointMap(questionIds, pointMap, examId);
}

/**
 * Pure immutable reducer updating settings.past_exam_records upon official past-exam bulk submit (R80-D29).
 * Enforces attempt_id idempotency: if attemptId is already in completed_attempt_ids, returns { duplicate: true }.
 */
export function mergePastExamRecord(existingRecords, {
  examId,
  examRound,
  examDate = null,
  attemptId,
  score,
  grade,
  submittedAt,
  wrongQuestionIds = [],
}) {
  const base = existingRecords && typeof existingRecords === "object" && !Array.isArray(existingRecords)
    ? structuredClone(existingRecords)
    : {};
  const eid = String(examId || "kh-advanced");
  const rKey = String(Number(examRound));
  if (!base[eid] || typeof base[eid] !== "object" || Array.isArray(base[eid])) {
    base[eid] = {};
  }
  const prev = base[eid][rKey] && typeof base[eid][rKey] === "object" ? base[eid][rKey] : null;
  const prevIds = Array.isArray(prev?.completed_attempt_ids) ? [...prev.completed_attempt_ids] : [];
  if (attemptId && prevIds.includes(attemptId)) {
    return { duplicate: true, records: base, record: prev };
  }
  if (attemptId) prevIds.push(attemptId);

  const numScore = Number(score || 0);
  const prevBest = prev && Number.isFinite(Number(prev.best_score)) ? Number(prev.best_score) : -1;
  const isNewBest = numScore >= prevBest;
  const nextRecord = {
    exam_round: Number(examRound),
    exam_date: examDate || prev?.exam_date || null,
    best_score: isNewBest ? numScore : prevBest,
    best_grade: isNewBest ? (grade || null) : (prev?.best_grade || null),
    latest_score: numScore,
    latest_grade: grade || null,
    latest_attempt_id: attemptId || null,
    latest_submitted_at: submittedAt || null,
    attempt_count: Number(prev?.attempt_count || 0) + 1,
    completed_attempt_ids: prevIds,
    latest_wrong_question_ids: Array.isArray(wrongQuestionIds) ? [...wrongQuestionIds] : [],
  };
  base[eid][rKey] = nextRecord;
  return { duplicate: false, records: base, record: nextRecord };
}

/**
 * Pure helper to determine whether a stored session is still unfinished (active work in progress).
 */
export function isStoredSessionUnfinished(session) {
  if (!session || typeof session !== "object") return false;
  if (!Array.isArray(session.question_ids) || session.question_ids.length === 0) return false;
  if (isBulkQuizMode(session.quiz_mode)) {
    return session.mock_submitted !== true;
  }
  const gradedCount = Object.keys(session.results || {}).length;
  return gradedCount < session.question_ids.length;
}

/**
 * Pure transactional guard for starting or replacing active_session (Codex §156 #2, #3).
 * - If expecting empty/finished storage (`expectedExistingSessionId === null`), rejects if another tab
 *   concurrently started an unfinished session.
 * - If replacing after user confirmation (`expectedExistingSessionId !== null`), requires the stored
 *   session to still match the exact (session_id, normalized session_version) shown in the modal.
 */
export function evaluateSessionStartTxState({
  storedSession,
  expectedExistingSessionId = null,
  expectedExistingSessionVersion = null,
}) {
  if (!expectedExistingSessionId) {
    if (isStoredSessionUnfinished(storedSession)) {
      return {
        action: "conflict",
        code: "CONCURRENT_SESSION_EXISTS",
        reason: "다른 탭에서 이미 새 퀴즈 세션이 시작되었습니다. 기존 진행 상태를 확인해 주세요.",
        session: storedSession,
      };
    }
    return { action: "commit", nextVersion: 1 };
  }

  if (!storedSession || storedSession.session_id !== expectedExistingSessionId) {
    return {
      action: "conflict",
      code: "REPLACE_TARGET_CHANGED",
      reason: "교체 확인 중 다른 탭에서 퀴즈 진행 상태가 변경되었습니다. 최신 세션을 다시 확인해 주세요.",
      session: storedSession || null,
    };
  }

  const storedVer = normalizeSessionVersion(storedSession.session_version);
  const expectedVer = normalizeSessionVersion(expectedExistingSessionVersion);
  if (storedVer !== expectedVer) {
    return {
      action: "conflict",
      code: "REPLACE_TARGET_UPDATED",
      reason: "교체 확인 중 다른 탭에서 기존 퀴즈가 수정·제출되었습니다. 최신 상태를 다시 확인해 주세요.",
      session: storedSession,
    };
  }

  return { action: "commit", nextVersion: 1 };
}

/**
 * Pure transactional state check for idempotent mock submission & multi-tab session protection (Codex §152 #4, §154 #3, §156 #3).
 * Evaluated inside the same IndexedDB readwrite transaction BEFORE any writes occur.
 * Separates completed-session duplicate (`hasCompletedSession: true`) from logs-only-without-completed-session
 * (`conflict / ALREADY_LOGGED_SESSION_MISSING`) and enforces strict normalized version comparison (0 for legacy).
 */
export function evaluateMockSessionTxState({
  storedSession,
  incomingSessionId,
  incomingSessionVersion = null,
  existingLogs = [],
}) {
  if (storedSession && storedSession.session_id && storedSession.session_id !== incomingSessionId) {
    return {
      action: "conflict",
      code: "SESSION_CONFLICT",
      reason: "다른 탭에서 새 퀴즈 세션이 시작되어 현재 제출을 중단했습니다. 다른 탭의 진행 상태는 보호됩니다.",
      hasCompletedSession: false,
      session: storedSession,
    };
  }
  if (storedSession && storedSession.session_id === incomingSessionId && storedSession.mock_submitted === true) {
    return {
      action: "duplicate",
      code: "ALREADY_SUBMITTED",
      hasCompletedSession: true,
      session: storedSession,
    };
  }
  if (Array.isArray(existingLogs) && existingLogs.length > 0) {
    return {
      action: "conflict",
      code: "ALREADY_LOGGED_SESSION_MISSING",
      reason: "이 세션의 채점 로그가 이미 저장되어 있으나 완료된 세션 상태가 없어 덮어쓰기를 중단했습니다. 최신 학습 기록으로 복귀합니다.",
      hasCompletedSession: false,
      session: storedSession || null,
    };
  }
  if (!storedSession) {
    return {
      action: "conflict",
      code: "SESSION_CLEARED",
      reason: "다른 탭에서 진행 중인 퀴즈 세션이 종료되어 채점을 중단했습니다.",
      hasCompletedSession: false,
      session: null,
    };
  }
  const storedVer = normalizeSessionVersion(storedSession.session_version);
  const incomingVer = normalizeSessionVersion(incomingSessionVersion);
  if (storedVer !== incomingVer) {
    return {
      action: "conflict",
      code: "SESSION_VERSION_CONFLICT",
      reason: "다른 탭에서 같은 퀴즈의 답안이 변경되었습니다. 최신 상태를 다시 확인한 뒤 제출해 주세요.",
      hasCompletedSession: false,
      session: storedSession,
    };
  }
  return {
    action: "commit",
    nextVersion: storedVer + 1,
  };
}

/**
 * Pure transactional guard for ALL non-mock-submit active_session mutations
 * (choice draft save, navigation save, instant submit, explicit session clear) (Codex §154 #3, §156 #3).
 * Version (including legacy 0) is strictly compared BEFORE increment inside the same IndexedDB transaction.
 */
export function evaluateSessionMutationTxState({
  storedSession,
  expectedSessionId,
  expectedSessionVersion = null,
  allowOverwriteSubmitted = false,
  mutationType = "update",
}) {
  if (!storedSession) {
    if (mutationType === "clear") {
      return { action: "noop", code: "ALREADY_CLEARED", session: null };
    }
    return {
      action: "conflict",
      code: "SESSION_CLEARED",
      reason: "다른 탭에서 진행 중인 퀴즈 세션이 종료되었습니다. 최신 상태로 복귀합니다.",
      session: null,
    };
  }
  if (!expectedSessionId || storedSession.session_id !== expectedSessionId) {
    return {
      action: "conflict",
      code: "SESSION_CONFLICT",
      reason: "다른 탭에서 새 퀴즈 세션이 시작되어 현재 변경을 중단했습니다. 다른 탭의 진행 상태는 보호됩니다.",
      session: storedSession,
    };
  }
  if (!allowOverwriteSubmitted && isBulkQuizMode(storedSession.quiz_mode) && storedSession.mock_submitted === true) {
    return {
      action: "conflict",
      code: "SESSION_ALREADY_SUBMITTED",
      reason: "다른 탭에서 이미 일괄 채점이 완료되었습니다. 최신 결과를 불러옵니다.",
      session: storedSession,
    };
  }
  const storedVer = normalizeSessionVersion(storedSession.session_version);
  const expectedVer = normalizeSessionVersion(expectedSessionVersion);
  if (storedVer !== expectedVer) {
    return {
      action: "conflict",
      code: "SESSION_VERSION_CONFLICT",
      reason: "다른 탭에서 같은 퀴즈가 수정되었습니다. 최신 상태로 동기화합니다.",
      session: storedSession,
    };
  }
  return {
    action: "commit",
    nextVersion: storedVer + 1,
  };
}

/**
 * Pure cross-tab sync decision helper (Codex §158 #2, §166 #1).
 * - Uses `normalizeSessionVersion` so legacy `0 -> 1` transitions are never missed.
 * - Treats `backup_restore` / `reset_learning` as authoritative overrides (even for same ID + lower/same version).
 * - Never forces tab navigation into `"quiz"` when the user is on Home/Concepts/Study/Summary/Settings.
 */
export function evaluateCrossTabQuizSync({ currentTab, localSession, storedSession, syncReason = "" }) {
  const isAuthoritativeReset =
    syncReason === "backup_restore" ||
    syncReason === "reset_learning" ||
    syncReason === "pack_delete";

  if (!localSession) {
    return {
      action: "noop",
      clearLocalQuiz: false,
      invalidateFinishModal: isAuthoritativeReset,
      invalidateConflictModal: isAuthoritativeReset,
    };
  }

  const sameId = Boolean(storedSession && storedSession.session_id === localSession.session_id);
  const sameVer =
    sameId &&
    normalizeSessionVersion(storedSession.session_version) ===
      normalizeSessionVersion(localSession.session_version);

  if (!isAuthoritativeReset && sameId && sameVer) {
    return {
      action: "noop",
      clearLocalQuiz: false,
      invalidateFinishModal: false,
      invalidateConflictModal: false,
    };
  }

  // Outside quiz tab: update snapshot & discard stale local quiz handle without hijacking navigation
  if (currentTab !== "quiz") {
    return {
      action: "sync_snapshot_only",
      clearLocalQuiz: true,
      invalidateFinishModal: true,
      invalidateConflictModal: isAuthoritativeReset,
      session: storedSession || null,
    };
  }

  if (!storedSession || (!isAuthoritativeReset && !sameId)) {
    return {
      action: "exit_to_study",
      clearLocalQuiz: true,
      invalidateFinishModal: true,
      invalidateConflictModal: isAuthoritativeReset,
      reason:
        syncReason === "backup_restore"
          ? "다른 탭에서 백업이 복원되어 진행 중 퀴즈가 정리되었습니다."
          : syncReason === "reset_learning"
          ? "다른 탭에서 학습 기록이 초기화되었습니다."
          : syncReason === "pack_delete"
          ? "다른 탭에서 콘텐츠 팩이 삭제되어 진행 중 퀴즈를 정리했습니다."
          : "다른 탭에서 퀴즈 진행 상태가 변경되어 최신 화면으로 복귀했습니다.",
      session: storedSession || null,
    };
  }

  return {
    action: "reload_in_quiz",
    clearLocalQuiz: false,
    invalidateFinishModal: true,
    invalidateConflictModal: isAuthoritativeReset,
    forceReload: isAuthoritativeReset,
    reason:
      syncReason === "backup_restore"
        ? "다른 탭에서 백업이 복원되어 복원된 퀴즈 상태를 불러옵니다."
        : syncReason === "pack_delete"
        ? "다른 탭에서 콘텐츠 팩이 변경되어 최신 상태를 불러옵니다."
        : null,
    session: storedSession,
  };
}

/**
 * Pure lossless cross-tab global-event tracker (Codex §168 #2, §170).
 * - Maintains a bounded FIFO Set (`maxRemembered`, default 64) of recently accepted event signatures
 *   so out-of-order dual-channel deliveries (A -> B -> A across BroadcastChannel & storage in either
 *   direction) are always processed at most once, while newer events at distinct timestamps/IDs pass.
 * - Retains authoritative reasons (`backup_restore`, `reset_learning`, `pack_delete`) across
 *   `busy=true` deferrals and transient `refreshSnapshot()` failures until reconciliation succeeds.
 */
export function createCrossTabSyncTracker(maxRemembered = 64) {
  const PRIORITY = { backup_restore: 3, reset_learning: 3, pack_delete: 2 };
  const limit = Number.isInteger(maxRemembered) && maxRemembered >= 1 ? maxRemembered : 64;
  let pendingReason = "";
  const seenSigs = new Set();

  return {
    recordIncoming(reason = "", ts = null, eventId = null) {
      const normReason = typeof reason === "string" ? reason.trim() : "";
      const normEventId = typeof eventId === "string" && eventId.trim() ? eventId.trim() : "";
      const sig =
        ts !== null && ts !== undefined
          ? `${normReason}:${ts}${normEventId ? `:${normEventId}` : ""}`
          : normEventId
          ? `${normReason}::${normEventId}`
          : "";
      if (sig && seenSigs.has(sig)) {
        return { accepted: false, isAuthoritative: false, effectiveReason: pendingReason || normReason };
      }
      if (sig) {
        seenSigs.add(sig);
        if (seenSigs.size > limit) {
          const oldest = seenSigs.values().next().value;
          seenSigs.delete(oldest);
        }
      }
      const incomingPrio = PRIORITY[normReason] || 0;
      const currentPrio = PRIORITY[pendingReason] || 0;
      if (incomingPrio > 0 && incomingPrio >= currentPrio) {
        pendingReason = normReason;
      }
      return {
        accepted: true,
        isAuthoritative: incomingPrio > 0,
        effectiveReason: pendingReason || normReason,
      };
    },
    getPendingReason() {
      return pendingReason;
    },
    hasPendingAuthoritative() {
      return Boolean(pendingReason);
    },
    clearPending() {
      pendingReason = "";
    },
  };
}

/**
 * Generation-pinned serialized quiz save & action gate controller (Codex §158 #1, §160 #1~#2).
 * - Tracks a monotonic `syncGen` bumped on every session open, reload, conflict, clear, or explicit recovery.
 * - Serializes same-tab saves without swallowing conflicts or DB rejections: if ANY queued save
 *   fails or conflicts for `syncGen`, all pending follow-up saves/submits/finishes pinned to that
 *   `syncGen` are cancelled immediately with ZERO DB writes/deletes.
 * - `flushFor(pinnedGen)` drains the ENTIRE queue loop until no newer tasks were appended while awaiting.
 * - `recoverToNewGeneration()` cleanly opens a fresh generation after a transient DB error while keeping
 *   the old failed generation permanently aborted (so cancelled tasks NEVER auto-replay).
 */
export function createQuizSyncController() {
  let syncGen = 0;
  let abortedGen = -1;
  let abortedReason = null;
  let abortedError = null;
  let pendingCount = 0;
  let queue = Promise.resolve({ ok: true, status: "idle" });

  return {
    getGeneration() {
      return syncGen;
    },
    hasPendingTasks() {
      return pendingCount > 0;
    },
    isAborted(gen) {
      return abortedGen === gen || gen !== syncGen;
    },
    hasSaveError(gen = syncGen) {
      return abortedGen === gen && abortedReason === "error";
    },
    getAbortedState() {
      return { abortedGen, abortedReason, abortedError };
    },
    bumpGeneration() {
      syncGen += 1;
      abortedReason = null;
      abortedError = null;
      return syncGen;
    },
    recoverToNewGeneration() {
      // Old abortedGen remains behind the new syncGen so old tasks stay stale/cancelled forever
      syncGen += 1;
      abortedReason = null;
      abortedError = null;
      return syncGen;
    },
    markAborted(gen, reason = "conflict", error = null) {
      if (abortedGen !== gen) {
        abortedGen = gen;
        abortedReason = reason;
        abortedError = error;
      }
    },
    enqueue(pinnedGen, taskFn) {
      pendingCount += 1;
      const run = queue.then(async () => {
        try {
          if (abortedGen === pinnedGen || pinnedGen !== syncGen) {
            return { ok: false, status: "stale" };
          }
          try {
            const res = await taskFn();
            if (!res || res.ok === false) {
              if (abortedGen !== pinnedGen) {
                abortedGen = pinnedGen;
                abortedReason = res?.status || "failed";
                abortedError = res?.error || null;
              }
              return res || { ok: false, status: "failed" };
            }
            return res;
          } catch (err) {
            if (abortedGen !== pinnedGen) {
              abortedGen = pinnedGen;
              abortedReason = "error";
              abortedError = err;
            }
            return { ok: false, status: "error", error: err };
          }
        } finally {
          pendingCount = Math.max(0, pendingCount - 1);
        }
      });
      queue = run.catch(() => ({ ok: false, status: "error" }));
      return run;
    },
    async flushFor(pinnedGen) {
      let last = { ok: true, status: "idle" };
      // Loop until the queue tail is stable so no newly appended save can ever be outrun (Codex §160 #1)
      while (true) {
        const tail = queue;
        last = await tail;
        if (tail === queue) break;
      }
      if (abortedGen === pinnedGen || pinnedGen !== syncGen) {
        const status =
          abortedGen === pinnedGen && abortedReason === "error"
            ? "error"
            : last?.status === "error"
            ? "error"
            : "aborted";
        return { ok: false, status, error: abortedError || last?.error || null };
      }
      return { ok: true, status: "ok" };
    },
  };
}

/**
 * Pure resume decision helper preserving unsaved/in-flight local quiz drafts AND preventing
 * stale render-time closures from downgrading a newer committed session (Codex §162 #1, §164 #1).
 * - If localQuiz has an active unsaved `saveError` or pending save AND storedSession still matches
 *   the exact (session_id, normalized session_version) without being submitted elsewhere -> preserves localQuiz.
 * - If another tab modified/replaced/submitted storedSession -> yields to newer storedSession.
 * - If no saveError/pendingSave and a stale older session object was passed while localQuiz already holds
 *   a strictly newer normalized version of the same session -> returns the newer localQuiz.session.
 */
export function resolveQuizResumeTarget({ localQuiz, storedSession, hasPendingSave = false }) {
  if (!localQuiz || !localQuiz.session) {
    return { mode: "open_stored", session: storedSession || null };
  }
  const localSess = localQuiz.session;
  const sameId = Boolean(storedSession && storedSession.session_id === localSess.session_id);
  const localVer = normalizeSessionVersion(localSess.session_version);
  const storedVer = storedSession ? normalizeSessionVersion(storedSession.session_version) : 0;

  if (!localQuiz.saveError && !hasPendingSave) {
    if (sameId && localVer > storedVer) {
      return { mode: "open_stored", session: localSess };
    }
    return { mode: "open_stored", session: storedSession || null };
  }

  const sameVer = sameId && storedVer === localVer;
  const submittedElsewhere = Boolean(
    storedSession && isBulkQuizMode(storedSession.quiz_mode) && storedSession.mock_submitted === true
  );

  if (sameId && sameVer && !submittedElsewhere) {
    return { mode: "preserve_unsaved_local", quiz: localQuiz };
  }

  return {
    mode: "stored_superseded",
    session: storedSession || null,
    reason: "다른 탭에서 퀴즈가 갱신되어 최신 저장본을 불러옵니다.",
  };
}

/**
 * Pure restore commit vs post-commit refresh state machine (Codex §166 #1, #2).
 * Strictly separates DB restore commit failure from post-commit UI refresh failure,
 * invalidating pre-restore local quiz state IMMEDIATELY upon commit so stale local
 * sessions can never override restored backups and refresh retries never re-run restore.
 */
export async function executeRestoreCommitFlow({
  abortPreRestoreQueue,
  commitRestore,
  invalidateLocalState,
  broadcastRestore,
  refreshAfterCommit,
}) {
  if (abortPreRestoreQueue) {
    await abortPreRestoreQueue();
  }

  let commitResult;
  try {
    commitResult = await commitRestore();
  } catch (restoreErr) {
    return {
      status: "restore_failed",
      committed: false,
      error: restoreErr,
    };
  }

  // Commit succeeded -> immediately clear pre-restore local state, pending payload & stale snapshot session
  invalidateLocalState();
  if (broadcastRestore) {
    broadcastRestore();
  }

  try {
    await refreshAfterCommit();
    return {
      status: "restored",
      committed: true,
      result: commitResult,
    };
  } catch (refreshErr) {
    return {
      status: "restored_refresh_failed",
      committed: true,
      result: commitResult,
      error: refreshErr,
    };
  }
}

/**
 * Pure explicit recovery flow after a transient storage save error (Codex §160 #2, §162 #2).
 * 1. Drains current queue without auto-replaying cancelled work.
 * 2. Inspects the live stored session's ID, submitted flag, and normalized version (catching read errors cleanly).
 * 3. On read error -> returns `{ ok: false, status: "load_error", error }` preserving unsaved state & retry button.
 * 4. On conflict -> returns `{ ok: false, status: "conflict", ... }` (keeps latest stored version).
 * 5. On match -> allocates a fresh sync generation and executes ONE atomic save of the current local session.
 */
export async function recoverQuizSaveFromTransientError({
  syncController,
  localSession,
  loadStoredSession,
  saveSession,
}) {
  if (!localSession || !localSession.session_id) {
    return { ok: false, status: "noop" };
  }
  const failedGen = syncController.getGeneration();
  await syncController.flushFor(failedGen);

  let stored;
  try {
    stored = await loadStoredSession();
  } catch (loadErr) {
    syncController.markAborted(failedGen, "error", loadErr);
    return { ok: false, status: "load_error", error: loadErr };
  }

  const txCheck = evaluateSessionMutationTxState({
    storedSession: stored,
    expectedSessionId: localSession.session_id,
    expectedSessionVersion: localSession.session_version ?? null,
    allowOverwriteSubmitted: false,
    mutationType: "update",
  });
  if (txCheck.action === "conflict") {
    return {
      ok: false,
      status: "conflict",
      code: txCheck.code,
      reason: txCheck.reason,
      session: txCheck.session,
    };
  }

  const freshGen = syncController.recoverToNewGeneration();
  try {
    const res = await saveSession({
      expectedSessionId: localSession.session_id,
      expectedSessionVersion: localSession.session_version ?? null,
      nextSession: { ...localSession, draft_choice: null },
    });
    if (res.status === "conflict") {
      syncController.markAborted(freshGen, "conflict");
      return { ok: false, status: "conflict", code: res.code, reason: res.reason, session: res.session };
    }
    if (res.status === "saved") {
      return { ok: true, status: "saved", freshGen, session: res.session };
    }
    syncController.markAborted(freshGen, "failed");
    return { ok: false, status: "failed" };
  } catch (err) {
    syncController.markAborted(freshGen, "error", err);
    return { ok: false, status: "error", error: err };
  }
}

/**
 * Evaluates KH-Advanced official grade tier from 100-point score.
 * Official thresholds (국사편찬위원회): 1급 >= 80, 2급 >= 70, 3급 >= 60, 불합격 < 60.
 */
export function evaluateKhGrade(score) {
  const num = Number(score || 0);
  for (const tier of KH_MOCK_EXAM_CONFIG.grades) {
    if (num >= tier.minScore) return tier;
  }
  return KH_MOCK_EXAM_CONFIG.grades[KH_MOCK_EXAM_CONFIG.grades.length - 1];
}

/**
 * Evaluates CA1 Written (컴퓨터활용능력 1급 필기) official pass/fail rule (대한상공회의소):
 * - 3 subjects × 20 questions × 5 pts = 100 pts per subject (300 pts total)
 * - Subject fail (과락): any subject < 40 pts
 * - Overall pass: ALL 3 subjects >= 40 pts AND 3-subject average >= 60 pts (total >= 180 pts)
 */
export function evaluateCa1Result(subjectRows = []) {
  const byUnit = new Map(
    (subjectRows || [])
      .filter((r) => r && typeof r === "object" && typeof r.unit_id === "string")
      .map((r) => [r.unit_id, r])
  );
  const failedSubjects = [];
  let totalEarned = 0;

  for (const part of CA1_CANONICAL_PARTS) {
    const row = byUnit.get(part.unit_id);
    const pts = Number(row?.earnedPoints ?? 0);
    totalEarned += pts;
    if (pts < CA1_MOCK_EXAM_CONFIG.subjectPassMin) {
      failedSubjects.push({
        unit_id: part.unit_id,
        title: part.title,
        shortTitle: part.short_title,
        earnedPoints: pts,
      });
    }
  }

  const averageScore = Math.round((totalEarned / CA1_MOCK_EXAM_CONFIG.subjectCount) * 10) / 10;
  const minTotalForPass = CA1_MOCK_EXAM_CONFIG.averagePassMin * CA1_MOCK_EXAM_CONFIG.subjectCount; // 180
  const hasSubjectFail = failedSubjects.length > 0;
  const passed = !hasSubjectFail && totalEarned >= minTotalForPass;

  if (passed) {
    return {
      passed: true,
      hasSubjectFail: false,
      failedSubjects: [],
      averageScore,
      totalEarned,
      grade: "합격",
      label: `합격 (평균 ${averageScore}점 · 전 과목 40점 이상)`,
    };
  }
  if (hasSubjectFail) {
    const names = failedSubjects.map((f) => `${f.shortTitle} ${f.earnedPoints}점`).join(", ");
    return {
      passed: false,
      hasSubjectFail: true,
      failedSubjects,
      averageScore,
      totalEarned,
      grade: "불합격 (과락)",
      label: `불합격 — 과목 과락 (40점 미만: ${names})`,
    };
  }
  return {
    passed: false,
    hasSubjectFail: false,
    failedSubjects: [],
    averageScore,
    totalEarned,
    grade: "불합격",
    label: `불합격 — 평균 60점 미만 (평균 ${averageScore}점)`,
  };
}

/**
 * Validates that a CA1 Written 60-question mock exam has strictly 20 questions
 * in each of the 3 canonical subjects (ca1_computer, ca1_spreadsheet, ca1_database)
 * with no extraneous subjects (Codex v1.6.2 D04).
 */
export function validateCa1SubjectDistribution(questions) {
  if (!Array.isArray(questions) || questions.length !== CA1_MOCK_EXAM_CONFIG.totalQuestions) {
    return {
      ok: false,
      code: "INVALID_MOCK_COUNT",
      reason: `컴활 1급 필기 모의고사는 정확히 ${CA1_MOCK_EXAM_CONFIG.totalQuestions}문항이어야 합니다 (현재 ${Array.isArray(questions) ? questions.length : 0}문항).`,
    };
  }
  const allowedIds = new Set(CA1_CANONICAL_PARTS.map((p) => p.unit_id));
  const counts = Object.fromEntries(CA1_CANONICAL_PARTS.map((p) => [p.unit_id, 0]));
  for (const q of questions) {
    const uid = q?.unit_id;
    if (!allowedIds.has(uid)) {
      return {
        ok: false,
        code: "INVALID_SUBJECT_DISTRIBUTION",
        reason: `컴활 1급 필기 모의고사에 허용되지 않은 과목(${uid || "미지정"}) 문항이 포함되어 있습니다.`,
      };
    }
    counts[uid]++;
  }
  const mismatches = CA1_CANONICAL_PARTS.filter((p) => counts[p.unit_id] !== p.mock_quota).map(
    (p) => `${p.short_title} ${counts[p.unit_id]}/${p.mock_quota}`
  );
  if (mismatches.length > 0) {
    return {
      ok: false,
      code: "INVALID_SUBJECT_DISTRIBUTION",
      reason: `컴활 1급 필기 모의고사는 3개 과목 각 ${CA1_MOCK_EXAM_CONFIG.perSubjectCount}문항이어야 합니다 (불일치: ${mismatches.join(", ")}).`,
    };
  }
  return { ok: true, counts };
}

/**
 * Shared authoritative mock_summary builder used by BOTH submission persistence (`db.js`)
 * and backup restore re-grading (`backup.js`) so CA1 average/subject-fail fields can never drift (Codex v1.6.2 D01/D02).
 */
export function buildMockSummaryFromGraded(graded) {
  return {
    total: graded.total,
    correctCount: graded.correctCount,
    wrongCount: graded.wrongCount,
    unansweredCount: graded.unansweredCount,
    accuracy: graded.accuracy,
    score: graded.score,
    maxPoints: graded.maxPoints,
    averageScore: graded.averageScore ?? null,
    hasSubjectFail: Boolean(graded.hasSubjectFail),
    failedSubjects: Array.isArray(graded.failedSubjects) ? graded.failedSubjects : [],
    normalizedScore: graded.normalizedScore,
    grade: graded.grade,
    gradeLabel: graded.gradeLabel,
    passed: graded.passed,
    partBreakdown: graded.partBreakdown,
    weakParts: graded.weakParts,
  };
}

/**
 * Assigns 1 / 2 / 3 points to 50 drawn questions so the sum is ALWAYS exactly 100 points:
 * - Standard 50-question set (estimated model): 3점 × 10 (30점) + 2점 × 30 (60점) + 1점 × 10 (10점) = 100점.
 *   (Mathematical invariant for 50 questions summing to 100 pts with 1/2/3 pts: count(3pt) === count(1pt).)
 * - CA1 Written 60-question set: uniform 5 pts/question × 60 = 300 pts (100 pts per subject).
 */
export function assignMockQuestionPoints(questions, rng = Math.random, examId = "kh-advanced") {
  const total = questions.length;
  const pointMap = {};
  if (total === 0) return { pointMap, totalPoints: 0, breakdown: { 1: 0, 2: 0, 3: 0 } };

  if (examId === "ca1-written" && total === CA1_MOCK_EXAM_CONFIG.totalQuestions) {
    const pt = CA1_MOCK_EXAM_CONFIG.pointsPerQuestion;
    for (const q of questions) {
      pointMap[q.id] = pt;
    }
    return {
      pointMap,
      totalPoints: CA1_MOCK_EXAM_CONFIG.totalPoints,
      breakdown: { [pt]: total },
    };
  }

  if (total === KH_MOCK_EXAM_CONFIG.totalQuestions) {
    const ranked = questions.map((q) => ({
      id: q.id,
      weight:
        Number(q.difficulty || 2) * 10 +
        (q.priority === "advanced" ? 3 : 0) +
        rng() * 0.9,
    }));
    ranked.sort((a, b) => b.weight - a.weight);

    const threeCount = KH_MOCK_EXAM_CONFIG.pointDistribution[3]; // 10
    const oneCount = KH_MOCK_EXAM_CONFIG.pointDistribution[1]; // 10

    for (let i = 0; i < ranked.length; i++) {
      if (i < threeCount) {
        pointMap[ranked[i].id] = 3;
      } else if (i >= ranked.length - oneCount) {
        pointMap[ranked[i].id] = 1;
      } else {
        pointMap[ranked[i].id] = 2;
      }
    }

    return {
      pointMap,
      totalPoints: 100,
      breakdown: { 1: oneCount, 2: total - threeCount - oneCount, 3: threeCount },
    };
  }

  for (const q of questions) {
    pointMap[q.id] = 2;
  }
  return {
    pointMap,
    totalPoints: total * 2,
    breakdown: { 1: 0, 2: total, 3: 0 },
  };
}

/**
 * Builds a realistic 50-question KH-Advanced Mock Exam (or full available pool for other certs).
 * - Strictly requires >= 50 unique valid 5-choice MCQs for kh-advanced; if < 50, blocks start (ok: false).
 * - Follows estimated KH-Advanced era + thematic quotas (see docs/MOCK_EXAM_DISTRIBUTION.md):
 *   Part 01(3), Part 02(8), Part 03(7), Part 04(6), Part 05(6),
 *   Part 06(6), Part 07(6), Part 08(5), Part 09(3) => Total 50문항.
 * - True adjacent-era fallback: when a part is short, borrows from nearest chronological parts
 *   (|other.order - target.order| ascending) and reports exact `supplements[]` transparency metadata.
 * - Zero duplicate question IDs guaranteed.
 */
export function buildRealisticMockExam(eligibleQuestions, options = {}) {
  const {
    examId = "kh-advanced",
    targetCount = examId === "ca1-written"
      ? CA1_MOCK_EXAM_CONFIG.totalQuestions
      : KH_MOCK_EXAM_CONFIG.totalQuestions,
    rng = Math.random,
  } = options;

  const isKhStrict = examId === "kh-advanced" && targetCount === KH_MOCK_EXAM_CONFIG.totalQuestions;
  const isCa1Strict = examId === "ca1-written" && targetCount === CA1_MOCK_EXAM_CONFIG.totalQuestions;

  // Deduplicate input pool by question ID, enforce valid MCQ choice count,
  // and strictly exclude official_past from self-made custom mock exams (R80-D28 §3-4).
  const excludeOfficialPast = options.excludeOfficialPast !== false;
  const seenPoolIds = new Set();
  const pool = [];
  for (const q of eligibleQuestions || []) {
    if (!q || !q.id || seenPoolIds.has(q.id)) continue;
    if (examId && q.exam_id !== examId) continue;
    if (excludeOfficialPast && q.source_type === "official_past") continue;
    if (isKhStrict && !isValidFiveChoiceMcq(q)) continue;
    if (isCa1Strict && !isValidFourChoiceMcq(q)) continue;
    seenPoolIds.add(q.id);
    pool.push(q);
  }

  if (pool.length === 0) {
    return {
      ok: false,
      code: "NO_QUESTIONS",
      reason: "출제 가능한 문항이 없습니다.",
      required: targetCount,
      available: 0,
      questions: [],
      questionIds: [],
      pointMap: {},
      totalPoints: 0,
      pointBreakdown: { 1: 0, 2: 0, 3: 0 },
      partCounts: {},
      shortfalls: [],
      supplements: [],
      isFullFifty: false,
    };
  }

  // Strict 50-question requirement for KH-Advanced Realistic Mock Exam (Codex §150 #5)
  if (isKhStrict && pool.length < KH_MOCK_EXAM_CONFIG.totalQuestions) {
    return {
      ok: false,
      code: "INSUFFICIENT_QUESTIONS",
      reason: `실전 모의고사는 유효한 고유 5지선다 문항이 최소 50문항 필요합니다 (현재 ${pool.length}문항).`,
      required: KH_MOCK_EXAM_CONFIG.totalQuestions,
      available: pool.length,
      questions: [],
      questionIds: [],
      pointMap: {},
      totalPoints: 0,
      pointBreakdown: { 1: 0, 2: 0, 3: 0 },
      partCounts: {},
      shortfalls: [],
      supplements: [],
      isFullFifty: false,
    };
  }

  const picked = [];
  const pickedIds = new Set();
  const pickedSimGroups = new Set();
  const shortfalls = [];
  const supplements = [];
  const partCounts = {};

  const pickFromBucket = (bucket, quota) => {
    const shuffled = shuffle(bucket, rng);
    const takenItems = [];
    // Pass 1: respect similarity_group_id uniqueness
    for (const q of shuffled) {
      if (takenItems.length >= quota) break;
      if (pickedIds.has(q.id)) continue;
      if (q.similarity_group_id && pickedSimGroups.has(q.similarity_group_id)) continue;
      picked.push(q);
      pickedIds.add(q.id);
      if (q.similarity_group_id) pickedSimGroups.add(q.similarity_group_id);
      takenItems.push(q);
    }
    // Pass 2: if still short inside bucket, relax similarity_group_id but NEVER duplicate question ID
    if (takenItems.length < quota) {
      for (const q of shuffled) {
        if (takenItems.length >= quota) break;
        if (pickedIds.has(q.id)) continue;
        picked.push(q);
        pickedIds.add(q.id);
        takenItems.push(q);
      }
    }
    return takenItems;
  };

  if (isKhStrict) {
    const byUnit = new Map();
    for (const q of pool) {
      if (!byUnit.has(q.unit_id)) byUnit.set(q.unit_id, []);
      byUnit.get(q.unit_id).push(q);
    }

    for (const part of KH_CANONICAL_PARTS) {
      const bucket = byUnit.get(part.unit_id) || [];
      const takenItems = pickFromBucket(bucket, part.mock_quota);
      partCounts[part.unit_id] = takenItems.length;
      if (takenItems.length < part.mock_quota) {
        shortfalls.push({
          unit_id: part.unit_id,
          title: part.title,
          shortTitle: part.short_title,
          order: part.order,
          target: part.mock_quota,
          actual: takenItems.length,
          missing: part.mock_quota - takenItems.length,
        });
      }
    }

    // True adjacent-era fallback: fill each shortfall from nearest chronological parts first
    for (const sf of shortfalls) {
      let need = sf.missing;
      const donorParts = KH_CANONICAL_PARTS.filter((p) => p.unit_id !== sf.unit_id).sort((a, b) => {
        const distA = Math.abs(a.order - sf.order);
        const distB = Math.abs(b.order - sf.order);
        if (distA !== distB) return distA - distB;
        return a.order - b.order;
      });

      for (const donor of donorParts) {
        if (need <= 0) break;
        const donorBucket = byUnit.get(donor.unit_id) || [];
        const borrowed = pickFromBucket(donorBucket, need);
        if (borrowed.length > 0) {
          partCounts[donor.unit_id] = (partCounts[donor.unit_id] || 0) + borrowed.length;
          supplements.push({
            for_unit_id: sf.unit_id,
            for_title: sf.shortTitle,
            from_unit_id: donor.unit_id,
            from_title: donor.short_title,
            count: borrowed.length,
          });
          need -= borrowed.length;
        }
      }
    }

    // Final safety fill if non-canonical units exist in pool (e.g. kh_past_general)
    if (picked.length < targetCount) {
      const remaining = pool.filter((q) => !pickedIds.has(q.id));
      const borrowed = pickFromBucket(remaining, targetCount - picked.length);
      for (const q of borrowed) {
        partCounts[q.unit_id] = (partCounts[q.unit_id] || 0) + 1;
        supplements.push({
          for_unit_id: "general",
          for_title: "부족분",
          from_unit_id: q.unit_id,
          from_title: getCanonicalPartMeta(examId, q.unit_id).shortTitle,
          count: 1,
        });
      }
    }

    // Order chronologically (Part 01 -> Part 08 -> Part 09 thematic), shuffled within each part
    const groupedFinal = new Map();
    for (const q of picked) {
      const meta = getCanonicalPartMeta(examId, q.unit_id);
      const ord = meta.order;
      if (!groupedFinal.has(ord)) groupedFinal.set(ord, []);
      groupedFinal.get(ord).push(q);
    }
    const ordered = [];
    for (const ord of Array.from(groupedFinal.keys()).sort((a, b) => a - b)) {
      ordered.push(...shuffle(groupedFinal.get(ord), rng));
    }
    picked.length = 0;
    picked.push(...ordered);
  } else if (isCa1Strict) {
    // Strict 3-subject × 20-question CA1 Written blueprint (no cross-subject borrowing so 과락 rule stays exact)
    const byUnit = new Map();
    for (const q of pool) {
      if (!byUnit.has(q.unit_id)) byUnit.set(q.unit_id, []);
      byUnit.get(q.unit_id).push(q);
    }

    const missingSubjects = [];
    for (const part of CA1_CANONICAL_PARTS) {
      const cnt = (byUnit.get(part.unit_id) || []).length;
      if (cnt < part.mock_quota) {
        missingSubjects.push(`${part.short_title} ${cnt}/${part.mock_quota}문항`);
      }
    }
    if (missingSubjects.length > 0) {
      return {
        ok: false,
        code: "INSUFFICIENT_SUBJECT_QUESTIONS",
        reason: `컴활 1급 필기 실전 모의고사는 3개 과목 각 20문항(유효 4지선다) 이상이 필요합니다 (부족: ${missingSubjects.join(", ")}).`,
        required: CA1_MOCK_EXAM_CONFIG.totalQuestions,
        available: pool.length,
        questions: [],
        questionIds: [],
        pointMap: {},
        totalPoints: 0,
        pointBreakdown: { 5: 0 },
        partCounts: {},
        shortfalls: [],
        supplements: [],
        isFullFifty: false,
        isFullCa1Sixty: false,
      };
    }

    for (const part of CA1_CANONICAL_PARTS) {
      const bucket = byUnit.get(part.unit_id) || [];
      const takenItems = pickFromBucket(bucket, part.mock_quota);
      partCounts[part.unit_id] = takenItems.length;
    }
  } else {
    pickFromBucket(pool, Math.min(targetCount, pool.length));
    for (const q of picked) {
      partCounts[q.unit_id] = (partCounts[q.unit_id] || 0) + 1;
    }
  }

  const { pointMap, totalPoints, breakdown } = assignMockQuestionPoints(picked, rng, examId);

  return {
    ok: true,
    code: "OK",
    reason: "출제 준비 완료",
    required: targetCount,
    available: pool.length,
    questions: picked,
    questionIds: picked.map((q) => q.id),
    pointMap,
    totalPoints,
    pointBreakdown: breakdown,
    partCounts,
    shortfalls,
    supplements,
    isFullFifty: examId === "kh-advanced" && picked.length === KH_MOCK_EXAM_CONFIG.totalQuestions && totalPoints === 100,
    isFullCa1Sixty:
      examId === "ca1-written" &&
      picked.length === CA1_MOCK_EXAM_CONFIG.totalQuestions &&
      totalPoints === CA1_MOCK_EXAM_CONFIG.totalPoints,
  };
}

/**
 * Pure bulk grader for Realistic Mock Exam (no timing/timer fields).
 * Strictly requires 50 questions, valid point distribution (1/2/3pt × 10/30/10 = 100pt),
 * and valid existing choice IDs (rejecting invalid tokens like "Z" while allowing null unanswered) (Codex §150 #5, §152 #3).
 */
export function gradeRealisticMockExam(
  questions,
  pointMap = {},
  mockAnswers = {},
  examId = "kh-advanced",
  quizMode = "mock"
) {
  const results = {};
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let earnedPoints = 0;
  let maxPoints = 0;

  const hasExplicitPoints = pointMap && typeof pointMap === "object" && Object.keys(pointMap).length > 0;
  if (
    ((examId === "kh-advanced" && questions.length === KH_MOCK_EXAM_CONFIG.totalQuestions) ||
      (examId === "ca1-written" && questions.length === CA1_MOCK_EXAM_CONFIG.totalQuestions)) &&
    hasExplicitPoints
  ) {
    const ptCheck =
      quizMode === "past_exam"
        ? validatePastExamPointMap(
            questions.map((q) => q.id),
            pointMap,
            examId
          )
        : validateMockPointMap(
            questions.map((q) => q.id),
            pointMap,
            examId
          );
    if (!ptCheck.ok) {
      throw Object.assign(new Error(ptCheck.reason), { code: ptCheck.code });
    }
  }
  if (examId === "ca1-written" && questions.length === CA1_MOCK_EXAM_CONFIG.totalQuestions) {
    const subjCheck = validateCa1SubjectDistribution(questions);
    if (!subjCheck.ok) {
      throw Object.assign(new Error(subjCheck.reason), { code: subjCheck.code });
    }
  }

  const partBreakdownMap = new Map();

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const hasCustomPt = hasExplicitPoints && Object.prototype.hasOwnProperty.call(pointMap, q.id);
    const pts = hasCustomPt ? pointMap[q.id] : 2;
    const maxPtAllowed = examId === "kh-advanced" ? 3 : 10;
    if (!Number.isInteger(pts) || pts < 1 || pts > maxPtAllowed) {
      throw Object.assign(
        new Error(`문항(${q.id})의 배점(${pts})이 허용 범위(1~${maxPtAllowed}점)를 벗어납니다.`),
        { code: "INVALID_POINTS" }
      );
    }
    maxPoints += pts;

    const ansCheck = isValidAnswerTokenForQuestion(q, mockAnswers[i]);
    if (!ansCheck.ok) {
      throw Object.assign(new Error(ansCheck.reason), { code: ansCheck.code });
    }

    const pMeta = getCanonicalPartMeta(examId, q.unit_id);
    if (!partBreakdownMap.has(pMeta.unit_id)) {
      partBreakdownMap.set(pMeta.unit_id, {
        unit_id: pMeta.unit_id,
        title: pMeta.title,
        shortTitle: pMeta.shortTitle,
        order: pMeta.order,
        total: 0,
        correct: 0,
        wrong: 0,
        unanswered: 0,
        earnedPoints: 0,
        maxPoints: 0,
      });
    }
    const pRow = partBreakdownMap.get(pMeta.unit_id);
    pRow.total++;
    pRow.maxPoints += pts;

    const selectedChoiceId = ansCheck.normalized;
    if (ansCheck.unanswered) {
      unansweredCount++;
      wrongCount++;
      pRow.unanswered++;
      pRow.wrong++;
      results[i] = {
        result: "wrong",
        selectedChoiceId: null,
        gradingMode: q.question_type === "mcq" ? "auto_mcq" : "self_check",
        revision: q.revision || 1,
        unanswered: true,
        points: pts,
        earnedPoints: 0,
      };
      continue;
    }

    let isCorrect = false;
    let resCode = "wrong";
    if (q.question_type === "mcq") {
      isCorrect = selectedChoiceId === q.answer?.correct_choice_id;
      resCode = isCorrect ? "correct" : "wrong";
    } else {
      isCorrect = selectedChoiceId === "correct";
      resCode = isCorrect ? "correct" : selectedChoiceId === "partial" ? "partial" : "wrong";
    }

    if (isCorrect) {
      correctCount++;
      earnedPoints += pts;
      pRow.correct++;
      pRow.earnedPoints += pts;
    } else {
      wrongCount++;
      pRow.wrong++;
    }

    results[i] = {
      result: resCode,
      selectedChoiceId: q.question_type === "mcq" ? selectedChoiceId : null,
      gradingMode: q.question_type === "mcq" ? "auto_mcq" : q.question_type === "composite" ? "composite" : "self_check",
      revision: q.revision || 1,
      unanswered: false,
      points: pts,
      earnedPoints: isCorrect ? pts : 0,
    };
  }

  const total = questions.length;
  const accuracy = total > 0 ? Math.round((correctCount / total) * 1000) / 10 : 0;
  const isOfficialKhFifty =
    examId === "kh-advanced" && total === KH_MOCK_EXAM_CONFIG.totalQuestions && maxPoints === 100;
  const gradeInfo = isOfficialKhFifty ? evaluateKhGrade(earnedPoints) : null;

  const rawPartBreakdown = Array.from(partBreakdownMap.values())
    .sort((a, b) => a.order - b.order)
    .map((row) => ({
      ...row,
      accuracy: row.total > 0 ? Math.round((row.correct / row.total) * 1000) / 10 : 0,
    }));

  const isOfficialCa1Sixty =
    examId === "ca1-written" &&
    total === CA1_MOCK_EXAM_CONFIG.totalQuestions &&
    maxPoints === CA1_MOCK_EXAM_CONFIG.totalPoints &&
    CA1_CANONICAL_PARTS.every((p) => {
      const r = partBreakdownMap.get(p.unit_id);
      return r && r.total === p.mock_quota && r.maxPoints === CA1_MOCK_EXAM_CONFIG.subjectMaxPoints;
    });
  const ca1Info = isOfficialCa1Sixty ? evaluateCa1Result(rawPartBreakdown) : null;

  const partBreakdown = rawPartBreakdown.map((row) => ({
    ...row,
    ...(isOfficialCa1Sixty
      ? { subjectFailed: row.earnedPoints < CA1_MOCK_EXAM_CONFIG.subjectPassMin }
      : {}),
  }));

  const weakParts = partBreakdown
    .filter((row) => (isOfficialCa1Sixty && row.subjectFailed) || (row.accuracy < 70 && row.wrong > 0))
    .sort((a, b) => a.accuracy - b.accuracy || b.wrong - a.wrong);

  return {
    total,
    correctCount,
    wrongCount,
    unansweredCount,
    accuracy,
    score: earnedPoints,
    maxPoints,
    averageScore: ca1Info ? ca1Info.averageScore : null,
    hasSubjectFail: ca1Info ? ca1Info.hasSubjectFail : false,
    failedSubjects: ca1Info ? ca1Info.failedSubjects : [],
    normalizedScore: isOfficialKhFifty ? earnedPoints : ca1Info ? ca1Info.averageScore : null,
    grade: gradeInfo?.grade || ca1Info?.grade || null,
    gradeLabel: isOfficialKhFifty
      ? gradeInfo.label
      : isOfficialCa1Sixty
      ? ca1Info.label
      : examId === "kh-advanced"
      ? "등급 산출 불가 (50문항·100점 미충족)"
      : examId === "ca1-written"
      ? "합격 판정 불가 (3과목×20문항·300점 미충족)"
      : null,
    passed: gradeInfo?.passed ?? ca1Info?.passed ?? null,
    partBreakdown,
    weakParts,
    results,
  };
}

/**
 * Determines boundary navigation action when advancing past the last question (Codex §174 #1).
 * A blocked current question (deleted, revision mismatch, or 9-Gate blocked) MUST NEVER
 * route an unsubmitted mock exam into bulk submission/grading.
 */
export function resolveQuizNextBoundaryAction({
  quizMode = "instant",
  mockSubmitted = false,
  currentBlocked = false,
} = {}) {
  if (currentBlocked) {
    return "blocked_exit";
  }
  if (isBulkQuizMode(quizMode) && !mockSubmitted) {
    return "bulk_mock_submit";
  }
  if (!isBulkQuizMode(quizMode)) {
    return "instant_finish_check";
  }
  return "finish_session";
}

/**
 * Deterministic signature of the active session & cert for PDF print anti-spoiler re-validation (Codex §174 #2).
 */
export function getActiveSessionPrintSignature(snapshot, certId = "") {
  const active = snapshot?.settings?.active_session || null;
  const normalizedCert = certId ? String(certId) : "";
  if (!active || typeof active !== "object") {
    return `none|${normalizedCert}`;
  }
  const qIds = Array.isArray(active.question_ids) ? active.question_ids.join(",") : "";
  return [
    active.session_id || "",
    String(active.session_version ?? ""),
    active.quiz_mode || "",
    active.mock_submitted === true ? "sub" : "open",
    qIds,
    normalizedCert,
  ].join("|");
}

/**
 * Lifecycle controller for the offline A4 `#print-sheet` & temporary Blob URLs (Codex §174 #2).
 * Guarantees `#print-sheet` is only displayed during an authorized print session and is cleared
 * on blocked exports, print completion/cancellation, session changes, resets, or async aborts.
 */
export function createSummaryPrintController({
  getPrintSheetEl,
  getBodyEl,
  revokeUrls,
  scheduleTimer = (fn, ms) => setTimeout(fn, ms),
  cancelTimer = (id) => clearTimeout(id),
} = {}) {
  let generation = 0;
  let activePrintGen = null;
  let printInvoked = false;
  let pendingTimerId = null;
  let pendingResolve = null;

  function applyDomInactive() {
    const sheetEl = getPrintSheetEl?.();
    if (sheetEl) {
      sheetEl.innerHTML = "";
      sheetEl.classList?.remove("is-printing");
      sheetEl.removeAttribute?.("data-print-active");
      sheetEl.setAttribute?.("aria-hidden", "true");
    }
    const bodyEl = getBodyEl?.();
    if (bodyEl) {
      bodyEl.classList?.remove("print-sheet-active");
    }
  }

  function applyDomActive() {
    const sheetEl = getPrintSheetEl?.();
    if (sheetEl) {
      sheetEl.classList?.add("is-printing");
      sheetEl.setAttribute?.("data-print-active", "true");
      sheetEl.setAttribute?.("aria-hidden", "false");
    }
    const bodyEl = getBodyEl?.();
    if (bodyEl) {
      bodyEl.classList?.add("print-sheet-active");
    }
  }

  function clear(reason = "manual") {
    if (pendingTimerId !== null) {
      cancelTimer(pendingTimerId);
      pendingTimerId = null;
    }
    generation += 1;
    activePrintGen = null;
    printInvoked = false;
    applyDomInactive();
    if (typeof revokeUrls === "function") {
      revokeUrls();
    }
    if (pendingResolve) {
      const resolvePending = pendingResolve;
      pendingResolve = null;
      resolvePending({ status: "aborted", stage: "cancelled", reason });
    }
    return { cleared: true, reason, generation };
  }

  function beginPrepare() {
    clear("begin_prepare");
    return generation;
  }

  function isCurrent(gen) {
    return gen === generation;
  }

  function isAuthorizedForPrint() {
    return activePrintGen !== null && activePrintGen === generation;
  }

  function hasPrintBeenInvoked() {
    return printInvoked && isAuthorizedForPrint();
  }

  async function activateAndSchedulePrint({
    gen,
    html,
    waitForMedia = async () => {},
    isStillAllowed = () => true,
    invokePrint = () => {},
    onAborted = () => {},
    onReadyBeforeInvoke = () => {},
    delayMs = 140,
  }) {
    if (!isCurrent(gen) || !isStillAllowed()) {
      clear("aborted_before_render");
      onAborted("session_changed");
      return { status: "aborted", stage: "before_render" };
    }

    const sheetEl = getPrintSheetEl?.();
    if (!sheetEl) {
      clear("missing_sheet");
      return { status: "aborted", stage: "missing_sheet" };
    }

    // Keep print CSS disabled while decoding images so browser Ctrl+P cannot leak in-flight DOM
    sheetEl.innerHTML = html;

    try {
      await waitForMedia(sheetEl);
    } catch {
      // Continue to authoritative re-validation below
    }

    if (!isCurrent(gen) || !isStillAllowed()) {
      clear("aborted_after_media");
      onAborted("session_changed");
      return { status: "aborted", stage: "after_media" };
    }

    activePrintGen = gen;
    applyDomActive();
    onReadyBeforeInvoke();

    return await new Promise((resolve) => {
      pendingResolve = resolve;
      pendingTimerId = scheduleTimer(() => {
        pendingTimerId = null;
        const done = pendingResolve;
        pendingResolve = null;
        if (!isAuthorizedForPrint() || gen !== generation || !isStillAllowed()) {
          clear("aborted_before_print");
          onAborted("session_changed");
          done?.({ status: "aborted", stage: "before_print" });
          return;
        }
        printInvoked = true;
        try {
          invokePrint();
          done?.({ status: "printed", generation: gen });
        } catch (err) {
          clear("print_error");
          done?.({ status: "error", error: err });
        }
      }, delayMs);
    });
  }

  return {
    clear,
    beginPrepare,
    isCurrent,
    isAuthorizedForPrint,
    hasPrintBeenInvoked,
    activateAndSchedulePrint,
    getGeneration: () => generation,
  };
}

/**
 * Builds a normalized SPA browser history entry pushed strictly on real user gestures (v1.6.0).
 * Never requires calling `history.pushState()` inside `popstate`, preventing Android Chrome's
 * History Manipulation Intervention from terminating the PWA on Back navigation.
 */
export function buildSpaHistoryEntry(view = {}, depth = 0) {
  return {
    studynoteNav: true,
    depth: Number.isInteger(depth) && depth >= 0 ? depth : 0,
    tab: view.tab || "home",
    quizSubView: view.quizSubView || "hub",
    conceptLevel: view.conceptLevel || "parts",
    partKey: view.partKey ?? null,
    chapterKey: view.chapterKey ?? null,
    conceptId: view.conceptId ?? null,
    modalId: view.modalId ?? null,
    enteredViaChapters: Boolean(view.enteredViaChapters),
    returnContext: view.returnContext ? { ...view.returnContext } : null,
  };
}

/**
 * Detects whether a popstate transition ONLY closes an open modal overlay on the exact same
 * underlying screen (tab, quizSubView, concept drilldown & active sub-concept).
 * When true, the caller closes modals and restores scroll position WITHOUT re-rendering the view.
 */
export function isModalOnlyPopTransition(currentView = {}, targetEntry = null) {
  if (!targetEntry || !targetEntry.studynoteNav) return false;
  if (!currentView.openModalId) return false;
  if (targetEntry.modalId) return false;
  if ((currentView.tab || "home") !== (targetEntry.tab || "home")) return false;
  if ((currentView.quizSubView || "hub") !== (targetEntry.quizSubView || "hub")) return false;
  if ((currentView.tab || "home") === "concepts") {
    if ((currentView.conceptLevel || "parts") !== (targetEntry.conceptLevel || "parts")) return false;
    if ((currentView.partKey ?? null) !== (targetEntry.partKey ?? null)) return false;
    if ((currentView.chapterKey ?? null) !== (targetEntry.chapterKey ?? null)) return false;
    if ((currentView.conceptId ?? null) !== (targetEntry.conceptId ?? null)) return false;
  }
  return true;
}
