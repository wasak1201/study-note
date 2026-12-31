import {
  APP_VERSION,
  addDaysKst,
  getActivePackIdsForExam,
  getCanonicalPartMeta,
  getKstDateString,
  getKstIsoNow,
} from "./constants.js";
import {
  checkQuestionEligibility,
  evaluateQuestionEligibility,
} from "./guard.js";

/**
 * Migrates legacy single `draft_choice` ONCE into `draft_choices[current_index]`,
 * then clears `draft_choice: null` permanently so moving to another ungraded index
 * NEVER bleeds a previous question's choice onto a blank question (Codex §152 #1).
 */
export function normalizeQuizSessionDrafts(session) {
  if (!session || typeof session !== "object") return session;
  const len = Array.isArray(session.question_ids) ? session.question_ids.length : 0;
  const idx = Math.min(Math.max(0, Number(session.current_index || 0)), Math.max(0, len - 1));
  const draftChoices = { ...(session.draft_choices || {}) };
  const hasLegacyDraft = typeof session.draft_choice === "string" && session.draft_choice.trim().length > 0;
  const hasPerIndexDrafts = Object.keys(draftChoices).length > 0;

  const isBulk = session.quiz_mode === "mock" || session.quiz_mode === "past_exam";
  if (hasLegacyDraft && !hasPerIndexDrafts && !isBulk && !session.results?.[idx]) {
    draftChoices[idx] = session.draft_choice;
  }

  return {
    quiz_mode: "instant",
    point_map: {},
    mock_answers: {},
    mock_submitted: false,
    results: {},
    ...session,
    current_index: idx,
    draft_choice: null,
    draft_choices: draftChoices,
  };
}

/**
 * Computes exact ungraded count and 0-based indices for an instant practice session
 * so the final button NEVER silently deletes an unfinished session (Codex §152 #2).
 */
export function getInstantSessionUngradedInfo(session) {
  const ids = Array.isArray(session?.question_ids) ? session.question_ids : [];
  const results = session?.results || {};
  const ungradedIndices = [];
  for (let i = 0; i < ids.length; i++) {
    if (!results[i]) ungradedIndices.push(i);
  }
  return {
    total: ids.length,
    gradedCount: ids.length - ungradedIndices.length,
    ungradedCount: ungradedIndices.length,
    ungradedIndices,
    firstUngradedIndex: ungradedIndices.length > 0 ? ungradedIndices[0] : -1,
  };
}

/**
 * Returns the set of question IDs currently belonging to an UNSUBMITTED mock exam session.
 * Used across Memorization Summary, PDF export, Wrong Note, and Bookmarks to strictly block
 * any answer or explanation spoiler before final mock exam submission (Codex §150 #2).
 */
export function getMaskedActiveMockQuestionIds(snapshot) {
  const sess = snapshot?.settings?.active_session;
  const isBulk = sess?.quiz_mode === "mock" || sess?.quiz_mode === "past_exam";
  if (!sess || !isBulk || sess.mock_submitted === true) {
    return new Set();
  }
  return new Set(Array.isArray(sess.question_ids) ? sess.question_ids : []);
}

/**
 * Determines whether a question is currently listed in the Wrong Note.
 * - Auto-entered on any graded wrong answer (wrong_count > 0 or wrong_note_active).
 * - Never auto-removed just because the user answered correctly later (no auto-graduation).
 * - Removed from the list only when the user explicitly dismisses it (wrong_note_dismissed === true).
 */
export function isQuestionInWrongNote(progress) {
  if (!progress || typeof progress !== "object") return false;
  if (progress.wrong_note_dismissed === true) return false;
  return (
    progress.wrong_note_active === true ||
    Number(progress.wrong_count || 0) > 0 ||
    progress.unresolved === true
  );
}

/**
 * Independent Question Bookmark predicate.
 * Migrates legacy `favorite === true` records safely ONLY when they were not coupled to `pinned_summary`.
 */
export function isQuestionBookmarked(progress) {
  if (!progress || typeof progress !== "object") return false;
  if (typeof progress.bookmarked === "boolean") return progress.bookmarked;
  return progress.favorite === true && progress.pinned_summary !== true;
}

/**
 * Strict Manual Memorization Summary predicate for questions.
 * ONLY true when the user explicitly pinned the question to Memorization Summary.
 * Wrong answers and bookmarks NEVER auto-enter Memorization Summary.
 */
export function isQuestionInManualSummary(progress) {
  if (!progress || typeof progress !== "object") return false;
  return progress.pinned_summary === true;
}

/**
 * Strict Manual Memorization Summary predicate for concepts.
 * ONLY true when the user explicitly tapped "암기 요약에 담기" (pinned === true).
 */
export function isConceptInManualSummary(note) {
  if (!note || typeof note !== "object") return false;
  if (typeof note.pinned === "boolean") return note.pinned;
  return note.favorite === true;
}

/**
 * Filters questions using the active pack scope + full 9-gate Hard Guard.
 * Personal local Standard Multi-Cert ZIP packs (`pack_format === "standard_cert_zip"`) enforce
 * tombstone and local-report blocking while allowing personal raw/questions packs without StudyNote-only locks.
 */
export function partitionQuestionsByGuard(
  snapshot,
  examId = null,
  unitId = null,
  todayKstOverride = null,
  options = {}
) {
  const todayKst = todayKstOverride || getKstDateString();
  const eligible = [];
  const blocked = [];
  const packMap =
    snapshot.packMap || new Map((snapshot.packs || []).map((p) => [p.pack_id, p]));

  const respectActiveScope = options.includeInactivePacks !== true;
  const activePackCache = new Map();
  const isPackActiveFor = (qExamId, qPackId) => {
    if (!respectActiveScope || !qPackId || !(snapshot.packs?.length > 0)) return true;
    const key = qExamId || "__all__";
    if (!activePackCache.has(key)) {
      activePackCache.set(key, getActivePackIdsForExam(snapshot, qExamId));
    }
    const activeSet = activePackCache.get(key);
    return activeSet.size === 0 || activeSet.has(qPackId);
  };

  for (const q of snapshot.questions || []) {
    if (examId && q.exam_id !== examId) continue;
    if (unitId && q.unit_id !== unitId) continue;
    if (!isPackActiveFor(q.exam_id, q._pack_id)) continue;

    const progress = snapshot.progressMap?.get(q.id) || null;
    const pack = packMap.get(q._pack_id);
    const guard = evaluateQuestionEligibility(q, pack, {
      tombstoneKeys: snapshot.tombstoneKeys,
      progress,
      passageMap: snapshot.passageMap,
      mediaKeys: snapshot.mediaKeys,
      todayKst,
      tombstoneMeta: snapshot.tombstoneMeta,
      targetStandardsByExam: snapshot.targetStandardsByExam,
    });

    if (guard.eligible) {
      eligible.push(q);
    } else {
      blocked.push({ question: q, guard });
    }
  }
  return { eligible, blocked };
}

/**
 * Returns active eligible wrong-note questions sorted by most recently missed (or highest wrong_count).
 */
export function getWrongNoteQuestions(snapshot, examId = null, todayKstOverride = null) {
  const { eligible } = partitionQuestionsByGuard(snapshot, examId, null, todayKstOverride);
  const rows = [];
  for (const q of eligible) {
    const p = snapshot.progressMap?.get(q.id);
    if (isQuestionInWrongNote(p)) {
      rows.push({ question: q, progress: p });
    }
  }
  rows.sort((a, b) => {
    const aTime = String(a.progress?.last_wrong_at || a.progress?.last_studied_at || "");
    const bTime = String(b.progress?.last_wrong_at || b.progress?.last_studied_at || "");
    if (aTime !== bTime) return bTime.localeCompare(aTime);
    return Number(b.progress?.wrong_count || 0) - Number(a.progress?.wrong_count || 0);
  });
  return rows;
}

/**
 * Returns active eligible bookmarked questions (independent of wrong notes & memorization summary).
 */
export function getBookmarkedQuestions(snapshot, examId = null, todayKstOverride = null) {
  const { eligible } = partitionQuestionsByGuard(snapshot, examId, null, todayKstOverride);
  const rows = [];
  for (const q of eligible) {
    const p = snapshot.progressMap?.get(q.id);
    if (isQuestionBookmarked(p)) {
      rows.push({ question: q, progress: p });
    }
  }
  rows.sort((a, b) => {
    const aTime = String(a.progress?.bookmarked_at || a.progress?.last_studied_at || "");
    const bTime = String(b.progress?.bookmarked_at || b.progress?.last_studied_at || "");
    return bTime.localeCompare(aTime);
  });
  return rows;
}

/**
 * Returns ONLY user-manually-pinned questions for Memorization Summary.
 */
export function getManualSummaryQuestions(snapshot, examId = null, todayKstOverride = null) {
  const { eligible } = partitionQuestionsByGuard(snapshot, examId, null, todayKstOverride);
  const rows = [];
  for (const q of eligible) {
    const p = snapshot.progressMap?.get(q.id);
    if (isQuestionInManualSummary(p)) {
      rows.push({ question: q, progress: p });
    }
  }
  rows.sort((a, b) => {
    const aTime = String(a.progress?.pinned_updated_at || "");
    const bTime = String(b.progress?.pinned_updated_at || "");
    return bTime.localeCompare(aTime);
  });
  return rows;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function buildTodayTenIds(snapshot, examId = null, todayKstOverride = null) {
  const todayKst = todayKstOverride || getKstDateString();
  const { eligible } = partitionQuestionsByGuard(snapshot, examId, null, todayKst);

  const due = [];
  const unattempted = [];
  const weakConceptPool = [];
  const olderAttempted = [];

  const missedUnits = new Set();
  for (const p of snapshot.progressList || []) {
    if (p.wrong_count > 0 || (p.partial_count || 0) > 0) {
      missedUnits.add(p.unit_id);
    }
  }

  for (const q of eligible) {
    const p = snapshot.progressMap.get(q.id);
    if (p && p.next_review_date && todayKst >= p.next_review_date) {
      due.push(q);
    } else if (!p || p.attempts === 0) {
      unattempted.push(q);
    } else if (missedUnits.has(q.unit_id)) {
      weakConceptPool.push(q);
    } else {
      olderAttempted.push(q);
    }
  }

  const picked = [];
  const pickedIds = new Set();
  const pickedSimGroups = new Set();

  function takeFrom(pool, maxCount) {
    let added = 0;
    for (const q of shuffleArray(pool)) {
      if (added >= maxCount || picked.length >= 10) break;
      if (pickedIds.has(q.id)) continue;
      if (q.similarity_group_id && pickedSimGroups.has(q.similarity_group_id)) continue;
      picked.push(q.id);
      pickedIds.add(q.id);
      if (q.similarity_group_id) pickedSimGroups.add(q.similarity_group_id);
      added++;
    }
  }

  takeFrom(due, 4);
  takeFrom(unattempted, 4);
  takeFrom(weakConceptPool, 2);
  takeFrom(due, 10);
  takeFrom(unattempted, 10);
  takeFrom(weakConceptPool, 10);
  takeFrom(olderAttempted, 10);

  return picked;
}

export function getActiveReports(progressList, examId = null) {
  const rows = [];
  for (const p of progressList || []) {
    if (examId && p.exam_id !== examId) continue;
    const byRev = p.reports_by_revision;
    if (byRev && typeof byRev === "object") {
      for (const [revKey, rec] of Object.entries(byRev)) {
        if (rec && rec.resolved !== true) {
          rows.push({
            question_id: p.question_id,
            revision: Number(rec.revision || revKey),
            report_id: rec.report_id || "",
            reason: rec.reason,
            note: rec.note || "",
            reported_at: rec.reported_at || "",
          });
        }
      }
    } else if (p.reported === true) {
      rows.push({
        question_id: p.question_id,
        revision: Number(p.reported_revision || p.last_revision || 1),
        report_id: "",
        reason: p.report_reason || "unknown",
        note: p.report_note || "",
        reported_at: p.reported_at || "",
      });
    }
  }
  return rows;
}

/**
 * Computes consistent study statistics strictly scoped to the currently active eligible content
 * for `examId` (eliminates cross-pack ghost accuracy like "0 solved / 12.5% accuracy" while
 * preserving all historical logs intact in IndexedDB).
 */
export function computeStudyStats(snapshot, examId = null, todayKstOverride = null) {
  const todayKst = todayKstOverride || getKstDateString();
  const yesterdayKst = addDaysKst(todayKst, -1);

  const invalidatedKeys = new Set(
    (snapshot.tombstones || [])
      .filter((t) => t.invalidated_for_stats)
      .map((t) => `${t.question_id}::${t.revision}`)
  );

  const { eligible, blocked } = partitionQuestionsByGuard(snapshot, examId, null, todayKst);
  const eligibleIds = new Set(eligible.map((q) => q.id));

  // ALWAYS scope logs strictly to currently eligible active questions (even when eligibleIds.size === 0!)
  // so old/inactive/locked pack logs NEVER leak into accuracy or progress (Codex §150 #6).
  const validLogs = (snapshot.logs || []).filter((log) => {
    if (examId && log.exam_id !== examId) return false;
    if (invalidatedKeys.has(`${log.question_id}::${log.revision}`)) return false;
    if (!eligibleIds.has(log.question_id)) return false;
    return true;
  });

  const dateSet = new Set(validLogs.map((l) => l.date_kst));
  const cumulativeDays = dateSet.size;

  let streak = 0;
  let cursor = dateSet.has(todayKst) ? todayKst : yesterdayKst;
  while (dateSet.has(cursor)) {
    streak++;
    cursor = addDaysKst(cursor, -1);
  }

  const todayCount = validLogs.filter((l) => l.date_kst === todayKst).length;
  const totalSubmissions = validLogs.length;
  const validSolvedIdSet = new Set(validLogs.map((l) => l.question_id));
  const distinctSolved = validSolvedIdSet.size;

  const correctCount = validLogs.filter((l) => l.result === "correct").length;
  const denom = validLogs.filter(
    (l) => l.result === "correct" || l.result === "wrong" || l.result === "partial"
  ).length;
  const accuracy = denom > 0 ? Math.round((correctCount / denom) * 1000) / 10 : null;

  // Consistent progress scope: count solved eligible questions using non-invalidated records
  const hasAnyLogsForQuestion = new Set((snapshot.logs || []).map((l) => l.question_id));
  const solvedEligible = eligible.filter((q) => {
    if (validSolvedIdSet.has(q.id)) return true;
    // Fallback for progress-only fixtures without logs (only if not invalidated-only)
    if (!hasAnyLogsForQuestion.has(q.id)) {
      const p = snapshot.progressMap?.get(q.id);
      return Boolean(p && Number(p.attempts || 0) > 0);
    }
    return false;
  }).length;

  let unresolvedCount = 0;
  let wrongNoteCount = 0;
  let bookmarkCount = 0;
  let manualSummaryQuestionCount = 0;
  let dueReviewCount = 0;
  let favoriteCount = 0;

  for (const q of eligible) {
    const p = snapshot.progressMap?.get(q.id);
    if (!p) continue;
    if (p.unresolved) unresolvedCount++;
    if (isQuestionInWrongNote(p)) wrongNoteCount++;
    if (isQuestionBookmarked(p)) bookmarkCount++;
    if (isQuestionInManualSummary(p)) manualSummaryQuestionCount++;
    if (p.next_review_date && todayKst >= p.next_review_date) dueReviewCount++;
    if (p.favorite) favoriteCount++;
  }

  const reportedCount = getActiveReports(snapshot.progressList, examId).length;

  const unitStatsMap = new Map();
  for (const q of eligible) {
    const uMeta = snapshot.unitMap?.get(q.unit_id);
    const canon = getCanonicalPartMeta(q.exam_id, q.unit_id, uMeta?.title || q.unit_id, uMeta?.order ?? 99);
    if (!unitStatsMap.has(canon.unit_id)) {
      unitStatsMap.set(canon.unit_id, {
        unit_id: canon.unit_id,
        title: canon.title,
        order: canon.order,
        total_eligible: 0,
        first_attempts: 0,
        first_correct: 0,
      });
    }
    unitStatsMap.get(canon.unit_id).total_eligible++;
  }

  for (const log of validLogs) {
    if (!log.is_first_attempt || !eligibleIds.has(log.question_id)) continue;
    const row = unitStatsMap.get(log.unit_id);
    if (!row) continue;
    row.first_attempts++;
    if (log.result === "correct") row.first_correct++;
  }

  const unitStats = Array.from(unitStatsMap.values())
    .sort((a, b) => a.order - b.order)
    .map((u) => ({
      ...u,
      accuracy: u.first_attempts > 0 ? Math.round((u.first_correct / u.first_attempts) * 1000) / 10 : null,
      weak_judgable: u.first_attempts >= 10,
    }));

  return {
    streak,
    cumulativeDays,
    todayCount,
    totalSubmissions,
    distinctSolved,
    correctCount,
    denom,
    accuracy,
    eligibleCount: eligible.length,
    blockedCount: blocked.length,
    solvedEligible,
    progressPct: eligible.length > 0 ? Math.round((solvedEligible / eligible.length) * 1000) / 10 : 0,
    unresolvedCount,
    wrongNoteCount,
    bookmarkCount,
    manualSummaryQuestionCount,
    dueReviewCount,
    favoriteCount,
    reportedCount,
    unitStats,
  };
}

export function computeMasterySummary(snapshot, examId = null) {
  let known = 0;
  let unsure = 0;
  let unknown = 0;

  for (const p of snapshot.progressList || []) {
    if (examId && p.exam_id !== examId) continue;
    if (p.mastery === "known") {
      known++;
    } else if (p.mastery === "unsure") {
      unsure++;
    } else if (p.mastery === "unknown") {
      unknown++;
    } else if (p.attempts > 0) {
      if (p.unresolved || p.last_result === "wrong") unknown++;
      else if (p.last_result === "partial") unsure++;
      else if (p.last_result === "correct") known++;
    }
  }
  return { known, unsure, unknown, total: known + unsure + unknown };
}

export function buildMasteryExportJson(snapshot, examId = null, todayKstOverride = null) {
  const todayKst = todayKstOverride || getKstDateString();
  const qMap = new Map((snapshot.questions || []).map((q) => [q.id, q]));
  const items = [];
  let excludedBlocked = 0;

  for (const p of snapshot.progressList || []) {
    if (examId && p.exam_id !== examId) continue;
    const effectiveMastery =
      p.mastery ||
      (p.unresolved || p.last_result === "wrong"
        ? "unknown"
        : p.last_result === "partial"
        ? "unsure"
        : null);
    if (effectiveMastery !== "unknown" && effectiveMastery !== "unsure") continue;

    const q = qMap.get(p.question_id);
    if (!q) {
      excludedBlocked++;
      continue;
    }

    const guard = checkQuestionEligibility(q, {
      tombstoneKeys: snapshot.tombstoneKeys,
      progress: p,
      passageMap: snapshot.passageMap,
      mediaKeys: snapshot.mediaKeys,
      todayKst,
      tombstoneMeta: snapshot.tombstoneMeta,
      targetStandardsByExam: snapshot.targetStandardsByExam,
    });
    if (!guard.eligible) {
      excludedBlocked++;
      continue;
    }

    const conceptIds = Array.from(
      new Set([
        ...(Array.isArray(q.concept_ids) ? q.concept_ids : []),
        ...(Array.isArray(q.explanation?.concept_ids) ? q.explanation.concept_ids : []),
      ])
    );

    items.push({
      question_id: p.question_id,
      exam_id: p.exam_id || q.exam_id || null,
      unit_id: p.unit_id || q.unit_id || null,
      mastery: effectiveMastery,
      priority: q.priority || null,
      concept_ids: conceptIds,
      stem: q.stem || "",
      core_explanation: q.explanation?.core || "",
      memory_tip: q.explanation?.memory_tip || "",
      attempts: p.attempts || 0,
      wrong_count: p.wrong_count || 0,
      next_review_date: p.next_review_date || null,
    });
  }

  return {
    export_type: "studynote_mastery_notes",
    export_version: "1.0.0",
    app_version: APP_VERSION,
    created_at: getKstIsoNow(),
    exam_filter: examId,
    counts: {
      total: items.length,
      unknown: items.filter((i) => i.mastery === "unknown").length,
      unsure: items.filter((i) => i.mastery === "unsure").length,
      excluded_blocked: excludedBlocked,
    },
    items,
  };
}
