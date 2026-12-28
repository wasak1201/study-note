import { APP_VERSION, addDaysKst, getKstDateString, getKstIsoNow } from "./constants.js";
import { checkQuestionEligibility, isRevisionReported } from "./guard.js";

/**
 * Filters questions using the full 9-gate Hard Guard (including targetStandardsByExam).
 * Personal local Standard Multi-Cert ZIP packs (`pack_format === "standard_cert_zip"`) still enforce
 * tombstone and local-report blocking while allowing personal raw/questions packs without StudyNote-only approval locks.
 */
export function partitionQuestionsByGuard(snapshot, examId = null, unitId = null, todayKstOverride = null) {
  const todayKst = todayKstOverride || getKstDateString();
  const eligible = [];
  const blocked = [];
  const packMap =
    snapshot.packMap || new Map((snapshot.packs || []).map((p) => [p.pack_id, p]));

  for (const q of snapshot.questions) {
    if (examId && q.exam_id !== examId) continue;
    if (unitId && q.unit_id !== unitId) continue;

    const progress = snapshot.progressMap.get(q.id) || null;
    const pack = packMap.get(q._pack_id);
    const isPersonalCertZip =
      pack?.pack_format === "standard_cert_zip" || q._pack_format === "standard_cert_zip";

    let guard;
    if (isPersonalCertZip) {
      const tombKey = `${q.id}::${q.revision || 1}`;
      if (snapshot.tombstoneKeys?.has(tombKey)) {
        guard = { eligible: false, code: "TOMBSTONED", reason: "사용 중지(회수)된 문항 판입니다." };
      } else if (isRevisionReported(progress, q.revision || 1)) {
        guard = {
          eligible: false,
          code: "LOCAL_REPORTED",
          reason: `이 판(rev.${q.revision || 1})은 오류 신고되어 현재 기기에서 숨김 처리되었습니다.`,
        };
      } else {
        guard = { eligible: true, code: "OK", reason: "개인 ZIP 출제 가능" };
      }
    } else {
      guard = checkQuestionEligibility(q, {
        tombstoneKeys: snapshot.tombstoneKeys,
        progress,
        passageMap: snapshot.passageMap,
        mediaKeys: snapshot.mediaKeys,
        todayKst,
        tombstoneMeta: snapshot.tombstoneMeta,
        targetStandardsByExam: snapshot.targetStandardsByExam,
      });
    }

    if (guard.eligible) {
      eligible.push(q);
    } else {
      blocked.push({ question: q, guard });
    }
  }
  return { eligible, blocked };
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
  for (const p of snapshot.progressList) {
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
  for (const p of progressList) {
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

export function computeStudyStats(snapshot, examId = null, todayKstOverride = null) {
  const todayKst = todayKstOverride || getKstDateString();
  const yesterdayKst = addDaysKst(todayKst, -1);

  const invalidatedKeys = new Set(
    snapshot.tombstones
      .filter((t) => t.invalidated_for_stats)
      .map((t) => `${t.question_id}::${t.revision}`)
  );

  const validLogs = snapshot.logs.filter((log) => {
    if (examId && log.exam_id !== examId) return false;
    return !invalidatedKeys.has(`${log.question_id}::${log.revision}`);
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
  const distinctSolved = new Set(validLogs.map((l) => l.question_id)).size;

  const correctCount = validLogs.filter((l) => l.result === "correct").length;
  const denom = validLogs.filter(
    (l) => l.result === "correct" || l.result === "wrong" || l.result === "partial"
  ).length;
  const accuracy = denom > 0 ? Math.round((correctCount / denom) * 1000) / 10 : null;

  const { eligible, blocked } = partitionQuestionsByGuard(snapshot, examId, null, todayKst);
  const eligibleIds = new Set(eligible.map((q) => q.id));
  const solvedEligible = eligible.filter((q) => {
    const p = snapshot.progressMap.get(q.id);
    return p && p.attempts > 0;
  }).length;

  let unresolvedCount = 0;
  let dueReviewCount = 0;
  let favoriteCount = 0;

  for (const p of snapshot.progressList) {
    if (examId && p.exam_id !== examId) continue;
    if (!eligibleIds.has(p.question_id)) continue;
    if (p.unresolved) unresolvedCount++;
    if (p.next_review_date && todayKst >= p.next_review_date) dueReviewCount++;
    if (p.favorite) favoriteCount++;
  }

  const reportedCount = getActiveReports(snapshot.progressList, examId).length;

  const unitStatsMap = new Map();
  for (const q of eligible) {
    if (!unitStatsMap.has(q.unit_id)) {
      const unitObj = snapshot.unitMap.get(q.unit_id);
      unitStatsMap.set(q.unit_id, {
        unit_id: q.unit_id,
        title: unitObj ? unitObj.title : q.unit_id,
        total_eligible: 0,
        first_attempts: 0,
        first_correct: 0,
      });
    }
    unitStatsMap.get(q.unit_id).total_eligible++;
  }

  for (const log of validLogs) {
    if (!log.is_first_attempt || !eligibleIds.has(log.question_id)) continue;
    const row = unitStatsMap.get(log.unit_id);
    if (!row) continue;
    row.first_attempts++;
    if (log.result === "correct") row.first_correct++;
  }

  const unitStats = Array.from(unitStatsMap.values()).map((u) => ({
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
    dueReviewCount,
    favoriteCount,
    reportedCount,
    unitStats,
  };
}

/**
 * Computes 3-level mastery summary ('잘 앎' / '애매함' / '모름') for Home and Stats screens.
 */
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

/**
 * Builds a clean JSON export of '모름(unknown)' and '애매함(unsure)' items for PC Python
 * textbook-linked custom memorization note PDF generation.
 * Enforces full 9-gate checkQuestionEligibility before exporting and excludes blocked or missing-source items
 * without mutating study_progress or study_logs.
 */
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
