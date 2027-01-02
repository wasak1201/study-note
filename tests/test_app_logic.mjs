import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CA1_CANONICAL_PARTS,
  CA1_MOCK_EXAM_CONFIG,
  KH_CANONICAL_PARTS,
  compareSemver,
  getActivePackIdsForExam,
  getCanonicalPartMeta,
  isValidSemver,
  makeMediaKey,
  makePassageKey,
  msUntilNextKstMidnight,
  renderSafeUnderlineHtml,
} from "../app/js/constants.js";
import {
  checkQuestionEligibility,
  checkStandardCertZipQuestionEligibility,
  evaluateQuestionEligibility,
  isPersonalStandardZipPack,
} from "../app/js/guard.js";
import {
  buildMasteryExportJson,
  buildTodayTenIds,
  computeMasterySummary,
  computeStudyStats,
  getInstantSessionUngradedInfo,
  getMaskedActiveMockQuestionIds,
  isConceptInManualSummary,
  isQuestionBookmarked,
  isQuestionInManualSummary,
  isQuestionInWrongNote,
  normalizeQuizSessionDrafts,
  partitionQuestionsByGuard,
} from "../app/js/engine.js";
import {
  buildMockSummaryFromGraded,
  buildRealisticMockExam,
  buildSpaHistoryEntry,
  createCrossTabSyncTracker,
  createQuizSyncController,
  createSummaryPrintController,
  evaluateCa1Result,
  evaluateCrossTabQuizSync,
  evaluateKhGrade,
  evaluateMockSessionTxState,
  evaluateSessionMutationTxState,
  evaluateSessionStartTxState,
  executeRestoreCommitFlow,
  getActiveSessionPrintSignature,
  getOrderedChoicesForQuestion,
  gradeRealisticMockExam,
  hasCanonicalFiveChoiceOrder,
  isBulkQuizMode,
  isModalOnlyPopTransition,
  isValidAnswerTokenForQuestion,
  isValidFiveChoiceMcq,
  isValidFourChoiceMcq,
  mergePastExamRecord,
  normalizeSessionVersion,
  recoverQuizSaveFromTransientError,
  resolveQuizNextBoundaryAction,
  resolveQuizResumeTarget,
  validateCa1SubjectDistribution,
  validateMockPointMap,
  validatePastExamPointMap,
} from "../app/js/mock_exam.js";
import { validatePackTypeAndContents } from "../app/js/db.js";
import {
  assessActiveSessionRestore,
  buildBackupJson,
  computeIntegrityHash,
  sha256HexSync,
  validateActiveSessionObject,
  validateBackupPayload,
} from "../app/js/backup.js";
import { renderMathBlockHtml } from "../app/js/math_renderer.js";
import {
  buildOfficialPastRoundCatalog,
  filterSubjectQuizPool,
  groupPastQuestionsByRound,
  isOfficialPastPackQuestion,
  splitPastExamMedia,
  validateAndBuildPastQuestion,
  validateOfficialPastSessionQuestions,
} from "../app/js/past_exam.js";
import {
  buildVerifiedConceptCatalog,
  filterConcepts,
  getExamConceptCollections,
  isPartExpanded,
  renderCa1HeaderMetaHtml,
  renderCa1PracticeToolsHtml,
  renderCa1TrapAndCbtHtml,
  renderConceptDetailHtml,
  renderConceptInlineHtml,
  renderConceptVisualHtml,
  renderFormulaClozeHtml,
  renderHeritageCardsHtml,
  renderKoreanDiffHtml,
  togglePartExpansion,
} from "../app/js/concepts.js";
import {
  assertSafeSvgBytes,
  buildSummaryPrintHtml,
  detectZipPackFormat,
  formatPrintTimestamp,
  getInstalledCerts,
  gradeMockExamBulk,
  isSafeSvgText,
  normalizeAndValidateImportManifest,
  parseStandardCertZipEntries,
  parseStudyNoteZipEntries,
} from "../app/js/pack_parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const sampleBank = JSON.parse(fs.readFileSync(path.join(ROOT, "samples/sample_bank.json"), "utf8"));
const pilotBank = JSON.parse(fs.readFileSync(path.join(ROOT, "data/pilot/kh_draft.json"), "utf8"));

function makeSnapshot(bank, overrides = {}) {
  const packId = bank.manifest.pack_id;
  const packVer = bank.manifest.pack_version;
  const questions = bank.questions.map((q) => ({ ...q, _pack_id: packId, _pack_version: packVer }));
  const passageMap = new Map(
    (bank.passages || []).map((p) => [makePassageKey(packId, p.passage_id), p])
  );
  const unitMap = new Map((bank.units || []).map((u) => [u.unit_id, u]));
  const tombstones = (bank.tombstones || []).map((t) => ({
    ...t,
    tombstone_key: `${t.question_id}::${t.revision}`,
  }));
  const targetStandardsByExam = new Map();
  for (const q of questions) {
    if (q.exam_id && q.validity?.standard_version && !targetStandardsByExam.has(q.exam_id)) {
      targetStandardsByExam.set(q.exam_id, q.validity.standard_version);
    }
  }
  const byExam = {};
  for (const eid of targetStandardsByExam.keys()) {
    byExam[eid] = { generation: bank.tombstone_generation || 0, pc_confirmed: true };
  }
  return {
    packs: [{ ...bank.manifest, units: bank.units, passages: bank.passages }],
    questions,
    progressList: [],
    progressMap: new Map(),
    logs: [],
    settings: {},
    tombstones,
    tombstoneKeys: new Set(tombstones.map((t) => t.tombstone_key)),
    tombstoneMeta: { generation: bank.tombstone_generation || 0, pc_confirmed: true, by_exam: byExam },
    passageMap,
    unitMap,
    mediaKeys: new Set(),
    targetStandardsByExam,
    ...overrides,
  };
}

test("Hard guard allows all verified sample/pilot questions and blocks unverified questions", () => {
  const sampleSnap = makeSnapshot(sampleBank);
  const samplePart = partitionQuestionsByGuard(sampleSnap);
  assert.equal(samplePart.eligible.length, 3);
  assert.equal(samplePart.blocked.length, 0);

  const pilotSnap = makeSnapshot(pilotBank);
  const pilotPart = partitionQuestionsByGuard(pilotSnap);
  assert.equal(pilotPart.eligible.length, 10);
  assert.equal(pilotPart.blocked.length, 0);

  const unverifiedBank = structuredClone(pilotBank);
  for (const q of unverifiedBank.questions) {
    q.status = "needs_review";
    q.verification.human_checked = false;
    q.verification.approved_at = null;
  }
  const unvPart = partitionQuestionsByGuard(makeSnapshot(unverifiedBank));
  assert.equal(unvPart.eligible.length, 0);
  assert.equal(unvPart.blocked.length, 10);
  assert.ok(unvPart.blocked.every((b) => b.guard.code === "NOT_VERIFIED"));
});

test("Hard guard enforces strict date formats, target standard version, KST 00:00 lock, and per-exam PC confirmation", () => {
  const snap = makeSnapshot(sampleBank);
  const baseQ = structuredClone(snap.questions[0]);
  const baseCtx = {
    todayKst: "2026-12-23",
    passageMap: snap.passageMap,
    tombstoneMeta: snap.tombstoneMeta,
    targetStandardsByExam: snap.targetStandardsByExam,
  };

  // Whitespace approved_at rejected (Audit Critical #3)
  const qSpaceApproved = structuredClone(baseQ);
  qSpaceApproved.verification.approved_at = "   ";
  assert.equal(checkQuestionEligibility(qSpaceApproved, baseCtx).code, "MISSING_HUMAN_APPROVAL");

  // Invalid calendar review_due_date rejected (Audit Critical #3)
  const qBadDate = structuredClone(baseQ);
  qBadDate.validity.review_due_date = "2027-02-30";
  assert.equal(checkQuestionEligibility(qBadDate, baseCtx).code, "INVALID_REVIEW_DUE_DATE");

  // Missing target standard -> TARGET_STANDARD_MISSING; mismatched -> STANDARD_MISMATCH (Critical #3)
  assert.equal(
    checkQuestionEligibility(baseQ, { ...baseCtx, targetStandardsByExam: new Map() }).code,
    "TARGET_STANDARD_MISSING"
  );
  assert.equal(
    checkQuestionEligibility(baseQ, {
      ...baseCtx,
      targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2027"]]),
    }).code,
    "STANDARD_MISMATCH"
  );

  // KST 00:00 boundary lock
  assert.equal(checkQuestionEligibility(baseQ, { ...baseCtx, todayKst: "2027-06-29" }).eligible, true);
  assert.equal(checkQuestionEligibility(baseQ, { ...baseCtx, todayKst: "2027-06-30" }).code, "REVIEW_DUE_LOCKED");

  // Per-exam PC confirmation lock (Audit Critical #1)
  const perExamMeta = {
    generation: 2,
    pc_confirmed: true,
    by_exam: {
      "kh-advanced": { generation: 2, pc_confirmed: false },
      "kbs-korean": { generation: 2, pc_confirmed: true },
    },
  };
  assert.equal(
    checkQuestionEligibility(baseQ, { ...baseCtx, tombstoneMeta: perExamMeta }).code,
    "TOMBSTONE_UNCONFIRMED_DEVICE"
  );
  assert.equal(
    checkQuestionEligibility(snap.questions[1], { ...baseCtx, tombstoneMeta: perExamMeta }).eligible,
    true
  );
});

test("Hard guard enforces pack-scoped passages, passage media rights/existence, and revision-scoped reports", () => {
  const snap = makeSnapshot(sampleBank);
  const kbsQ = structuredClone(snap.questions[1]); // references P-K-0001
  const baseCtx = {
    todayKst: "2026-12-23",
    passageMap: snap.passageMap,
    mediaKeys: new Set(),
    tombstoneMeta: snap.tombstoneMeta,
    targetStandardsByExam: snap.targetStandardsByExam,
  };

  // Different pack_id cannot borrow another pack's passage (Audit Major #6)
  const otherPackQ = structuredClone(kbsQ);
  otherPackQ._pack_id = "other-pack";
  assert.equal(checkQuestionEligibility(otherPackQ, baseCtx).code, "MISSING_PASSAGE");

  // Passage with missing media asset is blocked (Audit Major #6)
  const pKey = makePassageKey(kbsQ._pack_id, kbsQ.passage_id);
  const pWithMedia = structuredClone(snap.passageMap.get(pKey));
  pWithMedia.media = [{ type: "image", path: "assets/p1.webp", alt: "지문 도표", rights_status: "own_work" }];
  const mapWithMedia = new Map([[pKey, pWithMedia]]);
  assert.equal(
    checkQuestionEligibility(kbsQ, { ...baseCtx, passageMap: mapWithMedia, mediaKeys: new Set() }).code,
    "MISSING_MEDIA"
  );
  // Once media exists under pack+version key, eligible again
  const validMediaKeys = new Set([makeMediaKey(kbsQ._pack_id, kbsQ._pack_version, "assets/p1.webp")]);
  assert.equal(
    checkQuestionEligibility(kbsQ, { ...baseCtx, passageMap: mapWithMedia, mediaKeys: validMediaKeys }).eligible,
    true
  );

  // Revision-scoped error report blocks rev.1 but allows rev.2 (Audit Major #9)
  const prog = {
    question_id: kbsQ.id,
    reports_by_revision: {
      "1": { report_id: "r1", revision: 1, reason: "typo_or_unclear", resolved: false },
    },
  };
  assert.equal(checkQuestionEligibility(kbsQ, { ...baseCtx, progress: prog }).code, "LOCAL_REPORTED");
  const kbsRev2 = { ...kbsQ, revision: 2 };
  assert.equal(checkQuestionEligibility(kbsRev2, { ...baseCtx, progress: prog }).eligible, true);
});

test("Backup validator verifies SHA-256 checksum AND rejects bad key/field types even with valid checksum", async () => {
  const snap = makeSnapshot(sampleBank, {
    progressList: [
      {
        question_id: "SH-000001",
        exam_id: "kh-advanced",
        unit_id: "kh_joseon_early",
        attempts: 1,
        correct_count: 1,
        wrong_count: 0,
        unresolved: false,
        reports_by_revision: {
          "1": {
            report_id: "rep-1",
            question_id: "SH-000001",
            revision: 1,
            reason: "typo_or_unclear",
            reported_at: "2026-12-23T22:00:00+09:00",
            resolved: false,
          },
        },
      },
    ],
    logs: [
      {
        submit_key: "sess-1::0",
        session_id: "sess-1",
        item_index: 0,
        question_id: "SH-000001",
        revision: 1,
        exam_id: "kh-advanced",
        unit_id: "kh_joseon_early",
        result: "correct",
        is_first_attempt: true,
        date_kst: "2026-12-23",
      },
    ],
  });

  const backup = await buildBackupJson(snap);
  assert.equal(backup.tombstone_generation, 1);
  assert.ok(backup.checksum.startsWith("sha256:"));

  const okRes = await validateBackupPayload(JSON.stringify(backup), snap);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.diff.local_reports_preserved, 1);

  // Tamper one field -> checksum mismatch rejected
  const tampered = structuredClone(backup);
  tampered.study_logs[0].result = "wrong";
  const badChecksum = await validateBackupPayload(JSON.stringify(tampered), snap);
  assert.equal(badChecksum.valid, false);

  // Invalid submit_key format even if checksum were recomputed -> rejected BEFORE write (Audit Critical #5)
  const badType = structuredClone(backup);
  badType.study_logs[0].submit_key = "wrong-format-key";
  badType.checksum = await computeIntegrityHash(
    JSON.stringify({
      backup_version: badType.backup_version,
      app_version: badType.app_version,
      created_at: badType.created_at,
      tombstone_generation: badType.tombstone_generation,
      tombstone_generations_by_exam: badType.tombstone_generations_by_exam,
      tombstones: badType.tombstones,
      required_packs: badType.required_packs,
      counts: badType.counts,
      ui_prefs: badType.ui_prefs,
      active_session: badType.active_session,
      study_progress: badType.study_progress,
      study_logs: badType.study_logs,
      error_reports: badType.error_reports,
    })
  );
  const badKeyRes = await validateBackupPayload(JSON.stringify(badType), snap);
  assert.equal(badKeyRes.valid, false);
  assert.match(badKeyRes.error, /submit_key/);

  // Missing internal report field rejected (Critical #5)
  const badRep = structuredClone(backup);
  delete badRep.error_reports[0].reported_at;
  const badRepRes = await validateBackupPayload(JSON.stringify(badRep), snap);
  assert.equal(badRepRes.valid, false);
  assert.match(badRepRes.error, /reported_at/);

  // Active session without positive integer revision rejected (Critical #5)
  const badSess = structuredClone(backup);
  badSess.active_session = {
    session_id: "s-1",
    question_ids: ["SH-000001"],
    question_revisions: { "SH-000001": 0 },
    current_index: 0,
  };
  const badSessRes = await validateBackupPayload(JSON.stringify(badSess), snap);
  assert.equal(badSessRes.valid, false);
  assert.match(badSessRes.error, /question_revisions/);
});

test("Strict SemVer validation and exact KST midnight timer calculation work", () => {
  assert.equal(isValidSemver("1.0.3"), true);
  assert.equal(isValidSemver("v1.0.3"), false);
  assert.equal(isValidSemver("1.0"), false);
  assert.equal(compareSemver("v1.0.0", "1.0.0"), null);

  // 2026-12-23T23:59:59+09:00 -> exact 1000ms until next KST midnight
  const oneSecBeforeMidnight = new Date("2026-12-23T23:59:59+09:00");
  assert.equal(msUntilNextKstMidnight(oneSecBeforeMidnight), 1000);
});

test("Today-10 builder, stats streak, and offline math fraction fallback work", () => {
  const snap = makeSnapshot(sampleBank);
  const ids = buildTodayTenIds(snap, null, "2026-12-23");
  assert.equal(ids.length, 3);

  const stats = computeStudyStats(snap, null, "2026-12-23");
  assert.equal(stats.eligibleCount, 3);
  assert.equal(stats.streak, 0);

  const html = renderMathBlockHtml({
    label: "부피 식",
    latex: "V = \\frac{n R T}{P}",
    fallback_text: "V = (n * R * T) / P",
  });
  assert.match(html, /class="math-frac"/);
  assert.match(html, /괄호식: V = \(n \* R \* T\) \/ P/);
});

test("Official past registration works from 0 questions, blocks duplicates & unapproved items, and sorts rounds", () => {
  const baseInput = {
    examId: "kh-advanced",
    examRound: 73,
    questionNumber: 2,
    examDate: "2025-02-08",
    unitId: "kh_goryeo",
    sourceOrg: "국사편찬위원회",
    sourceRef: "제73회 한국사능력검정시험 심화 공식 문제지·최종 정답표",
    stem: "[가상 테스트] 다음 고려 정책을 실시한 국왕으로 옳은 것은?",
    stimulusBox: "노비안검법과 과거제를 시행하여 왕권을 강화하였다.",
    choices: { A: "태조", B: "광종", C: "성종", D: "현종", E: "공민왕" },
    correctChoiceId: "B",
    difficulty: 2,
    explanationCore: "노비안검법과 과거제 시행은 고려 광종의 대표 업적이다.",
    explanationDetail: "광종은 호족 세력을 약화시키고 신진 관료를 등용하였다.",
    memoryTip: "광종 = 노비안검법 + 과거제",
    conceptIds: "KH-CONCEPT-GWANGJONG",
    confirmSource: false,
    confirmRights: false,
  };

  // 1. First registration from 0 questions without confirmations -> needs_review (blocked by Hard Guard)
  const unapprovedRes = validateAndBuildPastQuestion(baseInput, {
    existingQuestions: [],
    todayKst: "2026-12-24",
    nowIso: "2026-12-24T07:00:00+09:00",
  });
  assert.equal(unapprovedRes.ok, true);
  assert.equal(unapprovedRes.approved, false);
  assert.equal(unapprovedRes.question.source_type, "official_past");
  assert.equal(unapprovedRes.question.status, "needs_review");

  const emptyGuardCtx = {
    todayKst: "2026-12-24",
    tombstoneMeta: { generation: 0, pc_confirmed: true, by_exam: {} },
    targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2026"]]),
  };
  assert.equal(checkQuestionEligibility(unapprovedRes.question, emptyGuardCtx).code, "NOT_VERIFIED");

  // 2. Duplicate (exam_id, exam_round, question_number) rejected
  const dupRes = validateAndBuildPastQuestion(baseInput, {
    existingQuestions: [unapprovedRes.question],
    todayKst: "2026-12-24",
  });
  assert.equal(dupRes.ok, false);
  assert.match(dupRes.error, /이미 등록된 기출/);

  // 3. Forbidden marker blocks approval even when checkboxes are checked
  const badMarkerRes = validateAndBuildPastQuestion(
    { ...baseInput, questionNumber: 1, explanationCore: "확인 필요 메모", confirmSource: true, confirmRights: true },
    { existingQuestions: [unapprovedRes.question], todayKst: "2026-12-24" }
  );
  assert.equal(badMarkerRes.ok, false);
  assert.match(badMarkerRes.error, /확인 필요/);

  // 4. Approved registration passes Hard Guard; editing approved item bumps revision to 2
  const approvedQ1 = validateAndBuildPastQuestion(
    { ...baseInput, questionNumber: 1, confirmSource: true, confirmRights: true },
    { existingQuestions: [unapprovedRes.question], todayKst: "2026-12-24", nowIso: "2026-12-24T07:05:00+09:00" }
  );
  assert.equal(approvedQ1.ok, true);
  assert.equal(approvedQ1.approved, true);
  assert.equal(checkQuestionEligibility(approvedQ1.question, emptyGuardCtx).eligible, true);

  const editedQ1 = validateAndBuildPastQuestion(
    { ...baseInput, questionNumber: 1, explanationCore: "보강된 광종 핵심 근거.", confirmSource: true, confirmRights: true },
    { existingQuestions: [unapprovedRes.question, approvedQ1.question], existingQuestion: approvedQ1.question, todayKst: "2026-12-24" }
  );
  assert.equal(editedQ1.ok, true);
  assert.equal(editedQ1.question.id, approvedQ1.question.id);
  assert.equal(editedQ1.question.revision, 2);

  // 5. Restricted exam cannot register official_past directly
  const restrictedRes = validateAndBuildPastQuestion({ ...baseInput, examId: "kbs-korean" }, { existingQuestions: [] });
  assert.equal(restrictedRes.ok, false);

  // 6. Round grouping separates official_past from original_theory and sorts by round desc / number asc
  const snap = makeSnapshot(pilotBank);
  snap.questions.push(
    { ...unapprovedRes.question, _pack_id: "user-past-kh-advanced", _pack_version: "1.0.0" },
    { ...editedQ1.question, _pack_id: "user-past-kh-advanced", _pack_version: "1.0.0" }
  );
  const rounds = groupPastQuestionsByRound(snap, "kh-advanced", "2026-12-24");
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].examRound, 73);
  assert.equal(rounds[0].items.map((i) => i.questionNumber).join(","), "1,2");
  assert.equal(rounds[0].eligible.length, 1);
  assert.equal(rounds[0].blocked.length, 1);
  assert.equal(rounds[0].blocked[0].guard.code, "NOT_VERIFIED");
});

test("Concept book hides tombstoned/reported items, renders exam visuals, searches, and preserves concept_state in backup", async () => {
  const snap = makeSnapshot(sampleBank);
  const catalog = buildVerifiedConceptCatalog(snap, "2026-12-24");
  assert.equal(catalog.concepts.length, 3);

  // Visuals for all 3 exams
  const khConcept = catalog.conceptMap.get("KH-CONCEPT-SEJONG-SAMPLE");
  const kbsConcept = catalog.conceptMap.get("KBS-CONCEPT-ORTHO-SAMPLE");
  const gasConcept = catalog.conceptMap.get("GAS-CONCEPT-IDEAL-GAS-SAMPLE");
  assert.ok(khConcept && kbsConcept && gasConcept);

  const khHtml = renderConceptVisualHtml(khConcept);
  assert.match(khHtml, /v-flow/);
  assert.match(khHtml, /responsive-card-table/);

  const diff = renderKoreanDiffHtml("안 돼요", "안돼요");
  assert.match(diff.wrongHtml, /kdiff-space/);
  assert.match(diff.wrongHtml, /∨/);

  const gasHtml = renderConceptVisualHtml(gasConcept);
  assert.match(gasHtml, /<svg/);
  assert.match(gasHtml, /data-zoom-svg-concept/);
  assert.match(gasHtml, /diagram-alt/);
  assert.match(gasHtml, /math-frac/);
  assert.match(gasHtml, /STEP 1/);

  // Tombstoning or reporting a backing question automatically hides the concept
  const retractedSnap = makeSnapshot(sampleBank, {
    tombstoneKeys: new Set(["SH-000001::1"]),
    progressMap: new Map([
      [
        "SK-000001",
        {
          question_id: "SK-000001",
          reports_by_revision: {
            "1": { report_id: "r1", question_id: "SK-000001", revision: 1, reason: "typo_or_unclear", reported_at: "2026-12-24T07:00:00+09:00", resolved: false },
          },
        },
      ],
    ]),
  });
  const retractedCatalog = buildVerifiedConceptCatalog(retractedSnap, "2026-12-24");
  assert.equal(retractedCatalog.conceptMap.has("KH-CONCEPT-SEJONG-SAMPLE"), false);
  assert.equal(retractedCatalog.conceptMap.has("KBS-CONCEPT-ORTHO-SAMPLE"), false);
  assert.equal(retractedCatalog.conceptMap.has("GAS-CONCEPT-IDEAL-GAS-SAMPLE"), true);

  // Collection & integrated search (including personal memo)
  const notesMap = {
    "GAS-CONCEPT-IDEAL-GAS-SAMPLE": { favorite: true, completed: true, highlighted: true, memo: "절대온도 켈빈 환산 필수" },
  };
  assert.equal(filterConcepts(catalog.concepts, { collection: "formula", notesMap }).length, 1);
  assert.equal(filterConcepts(catalog.concepts, { collection: "favorite", notesMap }).length, 1);
  assert.equal(filterConcepts(catalog.concepts, { query: "켈빈 환산", notesMap }).length, 1);

  // Backup preserves concept_state and validates checksum
  const snapWithConceptState = makeSnapshot(sampleBank, {
    settings: {
      concept_state: {
        viewMode: "summary",
        lastConceptId: "GAS-CONCEPT-IDEAL-GAS-SAMPLE",
        lastExamId: "gas-practical",
        notes: notesMap,
      },
    },
  });
  const backup = await buildBackupJson(snapWithConceptState);
  assert.equal(backup.concept_state.lastConceptId, "GAS-CONCEPT-IDEAL-GAS-SAMPLE");
  const validBackup = await validateBackupPayload(JSON.stringify(backup), snapWithConceptState);
  assert.equal(validBackup.valid, true);
});

test("3-level mastery summary, custom mastery notes JSON export, and stored textbook concepts work", async () => {
  const storedConcept = {
    concept_id: "KH-P02-C05-S01",
    exam_id: "kh-advanced",
    unit_id: "kh_joseon_early",
    part_label: "Part 02 · 고대",
    priority: "core",
    title: "05. 고대 — 백제와 신라의 발전",
    short_summary: "진흥왕은 한강 유역을 차지하고 순수비를 세웠으며 대가야를 정복하였다.",
    detail: "화랑도 국가 조직 개편 및 영토 확장.",
    references: [{ org: "국사편찬위원회", doc_title: "우리역사넷", section_or_page: "삼국의 발전", checked_at: "2026-12-27" }],
    status: "verified",
    human_checked: true,
  };
  const unverifiedConcept = {
    concept_id: "KH-P02-C05-UNV",
    exam_id: "kh-advanced",
    unit_id: "kh_joseon_early",
    title: "미검증 초안",
    short_summary: "노출 금지",
    status: "needs_review",
    human_checked: false,
  };

  const bankCopy = structuredClone(sampleBank);
  bankCopy.questions[0].concept_ids = ["KH-P02-C05-S01"];
  bankCopy.questions[0].priority = "core";

  const progList = [
    {
      question_id: "SH-000001",
      exam_id: "kh-advanced",
      unit_id: "kh_joseon_early",
      attempts: 1,
      correct_count: 0,
      wrong_count: 1,
      unresolved: true,
      mastery: "unknown",
      mastery_updated_at: "2026-12-27T14:30:00+09:00",
    },
    {
      question_id: "SK-000001",
      exam_id: "kbs-korean",
      unit_id: "kbs_orthography",
      attempts: 1,
      correct_count: 1,
      wrong_count: 0,
      unresolved: false,
      mastery: "unsure",
      mastery_updated_at: "2026-12-27T14:31:00+09:00",
    },
    {
      question_id: "SG-000001",
      exam_id: "gas-practical",
      unit_id: "gas_calc",
      attempts: 2,
      correct_count: 2,
      wrong_count: 0,
      unresolved: false,
      mastery: "known",
      mastery_updated_at: "2026-12-27T14:32:00+09:00",
    },
  ];

  const snap = makeSnapshot(bankCopy, {
    concepts: [storedConcept, unverifiedConcept],
    storedConceptMap: new Map([
      [storedConcept.concept_id, storedConcept],
      [unverifiedConcept.concept_id, unverifiedConcept],
    ]),
    progressList: progList,
    progressMap: new Map(progList.map((p) => [p.question_id, p])),
  });

  // Stored verified concept appears & links to top-level q.concept_ids; unverified concept is hidden
  const catalog = buildVerifiedConceptCatalog(snap, "2026-12-23");
  assert.equal(catalog.conceptMap.has("KH-P02-C05-S01"), true);
  assert.equal(catalog.conceptMap.has("KH-P02-C05-UNV"), false);
  assert.ok(catalog.conceptMap.get("KH-P02-C05-S01").linkedQuestionIds.includes("SH-000001"));

  // Mastery summary counts
  const summary = computeMasterySummary(snap, null);
  assert.deepEqual(summary, { known: 1, unsure: 1, unknown: 1, total: 3 });

  // Custom mastery notes JSON export contains only unknown + unsure (unknown sorted first)
  const exported = buildMasteryExportJson(snap, null, "2026-12-23");
  assert.equal(exported.counts.unknown, 1);
  assert.equal(exported.counts.unsure, 1);
  assert.equal(exported.counts.total, 2);
  assert.equal(exported.counts.excluded_blocked, 0);
  assert.equal(exported.items[0].question_id, "SH-000001");
  assert.equal(exported.items[0].mastery, "unknown");
  assert.ok(exported.items[0].concept_ids.includes("KH-P02-C05-S01"));

  // Backup round-trip preserves mastery fields without validation errors
  const backup = await buildBackupJson(snap);
  const valid = await validateBackupPayload(JSON.stringify(backup), snap);
  assert.equal(valid.valid, true);
  assert.equal(backup.study_progress[0].mastery, "unknown");
});

test("Step 4 regression #1: buildMasteryExportJson enforces checkQuestionEligibility and preserves learning records", () => {
  const bankCopy = structuredClone(sampleBank);
  const progList = [
    {
      question_id: "SH-000001", // will be tombstoned
      exam_id: "kh-advanced",
      unit_id: "kh_joseon_early",
      attempts: 2,
      correct_count: 0,
      wrong_count: 2,
      unresolved: true,
      mastery: "unknown",
    },
    {
      question_id: "SK-000001", // will be locally reported
      exam_id: "kbs-korean",
      unit_id: "kbs_orthography",
      attempts: 1,
      correct_count: 0,
      wrong_count: 1,
      unresolved: true,
      mastery: "unsure",
      reports_by_revision: {
        "1": {
          report_id: "rep-k1",
          question_id: "SK-000001",
          revision: 1,
          reason: "answer_suspect",
          reported_at: "2026-12-27T10:00:00+09:00",
          resolved: false,
        },
      },
    },
    {
      question_id: "SG-000001", // eligible!
      exam_id: "gas-practical",
      unit_id: "gas_calc",
      attempts: 1,
      correct_count: 0,
      wrong_count: 1,
      unresolved: true,
      mastery: "unknown",
    },
    {
      question_id: "MISSING-Q-999", // source question absent from snapshot
      exam_id: "kh-advanced",
      unit_id: "kh_joseon_early",
      attempts: 1,
      correct_count: 0,
      wrong_count: 1,
      unresolved: true,
      mastery: "unknown",
    },
  ];
  const snap = makeSnapshot(bankCopy, {
    tombstoneKeys: new Set(["SH-000001::1"]),
    progressList: progList,
    progressMap: new Map(progList.map((p) => [p.question_id, p])),
  });

  const exported = buildMasteryExportJson(snap, null, "2026-12-23");
  assert.equal(exported.counts.total, 1);
  assert.equal(exported.counts.excluded_blocked, 3);
  assert.deepEqual(exported.items.map((i) => i.question_id), ["SG-000001"]);
  // Learning progress list remains completely intact
  assert.equal(snap.progressList.length, 4);

  // Past KST review_due_date also blocks SG-000001 from export
  const expiredExport = buildMasteryExportJson(snap, null, "2027-07-01");
  assert.equal(expiredExport.counts.total, 0);
  assert.equal(expiredExport.counts.excluded_blocked, 4);
});

test("Step 4 regression #2: validatePackTypeAndContents enforces 3-pack content match, legacy inference, and blocks cross-type overwrite", () => {
  const q1 = [{ id: "Q-1" }];
  const c1 = [{ concept_id: "C-1" }];

  // Valid declared types
  assert.equal(validatePackTypeAndContents({ manifest: { pack_type: "full" }, questions: q1, concepts: c1, expectedPackType: "full" }), "full");
  assert.equal(validatePackTypeAndContents({ manifest: { pack_type: "questions" }, questions: q1, concepts: [], expectedPackType: "questions" }), "questions");
  assert.equal(validatePackTypeAndContents({ manifest: { pack_type: "textbook" }, questions: [], concepts: c1, expectedPackType: "textbook" }), "textbook");

  // Legacy pack without pack_type keeps content-based inference
  assert.equal(validatePackTypeAndContents({ manifest: {}, questions: q1, concepts: [] }), "questions");
  assert.equal(validatePackTypeAndContents({ manifest: {}, questions: [], concepts: c1 }), "textbook");
  assert.equal(validatePackTypeAndContents({ manifest: {}, questions: q1, concepts: c1 }), "full");
  assert.throws(() => validatePackTypeAndContents({ manifest: {}, questions: [], concepts: [] }), /비어 있는/);

  // Declared pack_type vs actual payload mismatches MUST throw before DB write
  assert.throws(() => validatePackTypeAndContents({ manifest: { pack_type: "full" }, questions: q1, concepts: [] }), /전체 통합본 팩/);
  assert.throws(() => validatePackTypeAndContents({ manifest: { pack_type: "full" }, questions: [], concepts: c1 }), /전체 통합본 팩/);
  assert.throws(() => validatePackTypeAndContents({ manifest: { pack_type: "questions" }, questions: q1, concepts: c1 }), /문제 팩/);
  assert.throws(() => validatePackTypeAndContents({ manifest: { pack_type: "textbook" }, questions: q1, concepts: c1 }), /기본서 팩/);

  // Same pack_id cross-type overwrite MUST throw (prevents wiping concepts on full -> questions update)
  assert.throws(
    () =>
      validatePackTypeAndContents({
        manifest: { pack_type: "questions" },
        questions: q1,
        concepts: [],
        existingPack: { pack_id: "kh-pack", pack_type: "full", question_count: 10, concept_count: 5 },
      }),
    /유형 충돌/
  );
});

test("Exam-tailored concept collections exclude irrelevant categories per certification", () => {
  const khKeys = getExamConceptCollections("kh-advanced").map(([k]) => k);
  assert.ok(khKeys.includes("timeline"));
  assert.ok(khKeys.includes("table"));
  assert.ok(!khKeys.includes("formula"));

  const kbsKeys = getExamConceptCollections("kbs-korean").map(([k]) => k);
  assert.ok(kbsKeys.includes("korean_diff"));
  assert.ok(!kbsKeys.includes("formula"));
  assert.ok(!kbsKeys.includes("timeline"));

  const gasKeys = getExamConceptCollections("gas-practical").map(([k]) => k);
  assert.ok(gasKeys.includes("formula"));
  assert.ok(gasKeys.includes("diagram"));
  assert.ok(!gasKeys.includes("timeline"));

  const kbsPairConcept = {
    concept_id: "KBS-P01-DIFF-01",
    exam_id: "kbs-korean",
    unit_id: "kbs_orthography",
    title: "안 돼요 vs 안돼요 띄어쓰기",
    short_summary: "'안'은 부사이므로 뒤의 용언과 띄어 쓴다.",
    korean_pairs: [{ wrong: "안돼요", right: "안 돼요" }],
    status: "verified",
    human_checked: true,
    verification: {
      human_checked: true,
      approved_at: "2026-12-24T10:00:00+09:00",
    },
  };
  const snap = makeSnapshot(sampleBank, {
    concepts: [kbsPairConcept],
    storedConceptMap: new Map([[kbsPairConcept.concept_id, kbsPairConcept]]),
  });
  const catalog = buildVerifiedConceptCatalog(snap, "2026-12-24");
  assert.equal(filterConcepts(catalog.concepts, { collection: "table" }).length, 1);
  assert.equal(filterConcepts(catalog.concepts, { collection: "korean_diff" }).length, 1);
  assert.equal(filterConcepts(catalog.concepts, { collection: "diagram" }).length, 1);
});

test("renderConceptDetailHtml and renderConceptInlineHtml strip closing hashes, multiline bold, internal markers, and escape XSS", () => {
  const raw = [
    "<!-- concept:KH-P01-C01-S01 -->",
    "### 1. 구석기 시대의 도구 발달 ###",
    "돌을 깨뜨려 만든 **뗀석기**를 사용하였다.",
    "**신라 진흥왕은",
    "한강 유역을 차지하였다.**",
    "- **전기 구석기:** 주먹도끼 사용",
    "- **후기 구석기:** 슴베찌르개 확산",
    "1) 구석기는 동굴·막집 이동 생활이다.",
    "<script>alert('xss')</script>",
  ].join("\n");

  const html = renderConceptDetailHtml(raw);
  assert.ok(!html.includes("<!--"));
  assert.ok(!html.includes("KH-P01-C01-S01"));
  assert.ok(!html.includes("###"));
  assert.ok(!html.includes("**"));
  assert.ok(!html.includes("<script>"));
  assert.match(html, /<h4 class="theory-subheading">1\. 구석기 시대의 도구 발달<\/h4>/);
  assert.match(html, /<strong class="theory-key">뗀석기<\/strong>/);
  assert.match(html, /<strong class="theory-key">신라 진흥왕은<\/strong>/);
  assert.match(html, /<strong class="theory-key">한강 유역을 차지하였다\.<\/strong>/);
  assert.match(html, /<ul class="theory-list">/);
  assert.match(html, /<span class="theory-num-badge">1\)<\/span>/);
  assert.match(html, /&lt;script&gt;alert/);

  // examPoint inline formatter strips comments, handles bold, and escapes XSS
  const epHtml = renderConceptInlineHtml("<!-- concept:KH-P01-C01-S01 --> **핵심 출제** <img onerror=alert(1)>");
  assert.ok(!epHtml.includes("<!--"));
  assert.ok(!epHtml.includes("**"));
  assert.ok(!epHtml.includes("<img"));
  assert.match(epHtml, /<strong class="theory-key">핵심 출제<\/strong>/);
  assert.match(epHtml, /&lt;img onerror=alert\(1\)&gt;/);

  // Adjacent lines with independent bold spans MUST preserve open/close order (Codex recheck regression)
  const adjacentRaw = "**부여**의 제천 행사는\n영고이고 **고구려**는 동맹이다.";
  const adjacentHtml = renderConceptDetailHtml(adjacentRaw);
  assert.ok(!adjacentHtml.includes("**"));
  assert.match(adjacentHtml, /<strong class="theory-key">부여<\/strong>의 제천 행사는/);
  assert.match(adjacentHtml, /영고이고 <strong class="theory-key">고구려<\/strong>는 동맹이다\./);
  assert.ok(!adjacentHtml.includes('<strong class="theory-key">영고이고'));

  // Mixed single-line + multi-line + single-line bold in the same paragraph
  const mixedRaw = "**고구려**는 **태조왕 때\n옥저를 복속**하고 **고국천왕** 때 진대법을 실시했다.";
  const mixedHtml = renderConceptDetailHtml(mixedRaw);
  assert.ok(!mixedHtml.includes("**"));
  assert.match(mixedHtml, /<strong class="theory-key">고구려<\/strong>는 <strong class="theory-key">태조왕 때<\/strong>/);
  assert.match(mixedHtml, /<strong class="theory-key">옥저를 복속<\/strong>하고 <strong class="theory-key">고국천왕<\/strong>/);
});

test("Part accordion toggling during search/filter preserves original expandedParts after filter clear", () => {
  const expandedParts = new Set(["part-2"]);
  const filterCollapsedParts = new Set();

  // Baseline: part-1 collapsed, part-2 expanded
  assert.equal(isPartExpanded("part-1", { expandedParts, filterCollapsedParts, autoExpand: false }), false);
  assert.equal(isPartExpanded("part-2", { expandedParts, filterCollapsedParts, autoExpand: false }), true);

  // Active search/filter: auto-expanded -> clicking part-1 collapses ONLY in temporary filter set
  assert.equal(isPartExpanded("part-1", { expandedParts, filterCollapsedParts, autoExpand: true }), true);
  togglePartExpansion("part-1", { expandedParts, filterCollapsedParts, autoExpand: true });
  assert.equal(isPartExpanded("part-1", { expandedParts, filterCollapsedParts, autoExpand: true }), false);
  assert.equal(expandedParts.has("part-1"), false); // original Set untouched!

  // Clicking part-1 again while filtered re-expands it without mutating expandedParts
  togglePartExpansion("part-1", { expandedParts, filterCollapsedParts, autoExpand: true });
  assert.equal(isPartExpanded("part-1", { expandedParts, filterCollapsedParts, autoExpand: true }), true);
  assert.equal(expandedParts.has("part-1"), false);

  // Clearing search/filter restores exact original expandedParts state
  filterCollapsedParts.clear();
  assert.equal(isPartExpanded("part-1", { expandedParts, filterCollapsedParts, autoExpand: false }), false);
  assert.equal(isPartExpanded("part-2", { expandedParts, filterCollapsedParts, autoExpand: false }), true);
});

test("v1.4.0 Standard Multi-Cert ZIP parser auto-registers new certs, resolves assets, and allows personal raw packs", () => {
  const enc = new TextEncoder();
  const files = new Map([
    [
      "manifest.json",
      enc.encode(
        JSON.stringify({
          cert_id: "custom-elec",
          name: "전기기사 필기",
          icon: "⚡",
          accent_color: "#2C5E4F",
          study_type: "formula_spec",
        })
      ),
    ],
    [
      "raw/textbooks/ch01.json",
      enc.encode(
        JSON.stringify({
          chapter: "ch01",
          chapter_id: "EL-P01-C01",
          part_label: "Part 01 · 회로이론",
          title: "01. 옴의 법칙과 전력",
          concepts: [
            {
              concept_id: "EL-P01-C01-S01",
              title: "01-1. 기본 전력 공식",
              core_flow: "전력 P는 전압 V와 전류 I의 곱이다.",
              spec_blanks: [{ label: "유효전력 단위", answer: "W (와트)" }],
              media: [{ path: "photos/circuit.png", caption: "직렬 회로" }],
            },
          ],
        })
      ),
    ],
    [
      "raw/questions/ch01_batch01.json",
      enc.encode(
        JSON.stringify({
          chapter: "ch01",
          questions: [
            {
              id: "EL-0001",
              revision: 1,
              unit_id: "el_part1",
              concept_ids: ["EL-P01-C01-S01"],
              stem: "저항 R에 전류 I가 흐를 때 소비전력 공식은?",
              choices: [
                { id: "A", text: "I²R" },
                { id: "B", text: "I/R" },
              ],
              answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
              explanation: { core: "줄의 법칙에 의해 P = I²R 이다." },
              status: "needs_review",
            },
          ],
        })
      ),
    ],
    ["assets/photos/circuit.png", new Uint8Array([137, 80, 78, 71])],
  ]);

  assert.equal(detectZipPackFormat(files), "standard_cert_zip");
  const parsed = parseStandardCertZipEntries(files);
  assert.equal(parsed.manifest.cert_id, "custom-elec");
  assert.equal(parsed.manifest.study_type, "formula_spec");
  assert.equal(parsed.manifest.accent_color, "#2C5E4F");
  assert.equal(parsed.concepts.length, 1);
  assert.equal(parsed.concepts[0].media[0].path, "assets/photos/circuit.png");
  assert.equal(parsed.questions.length, 1);

  const snap = {
    packs: [parsed.manifest],
    packMap: new Map([[parsed.manifest.pack_id, parsed.manifest]]),
    questions: parsed.questions.map((q) => ({ ...q, _pack_id: parsed.manifest.pack_id, _pack_version: "1.0.0" })),
    concepts: parsed.concepts.map((c) => ({ ...c, _pack_id: parsed.manifest.pack_id, _pack_version: "1.0.0" })),
    storedConceptMap: new Map(
      parsed.concepts.map((c) => [c.concept_id, { ...c, _pack_id: parsed.manifest.pack_id, _pack_version: "1.0.0" }])
    ),
    progressList: [],
    progressMap: new Map(),
    logs: [],
    tombstones: [],
    tombstoneKeys: new Set(),
    tombstoneMeta: { generation: 0, pc_confirmed: true, by_exam: {} },
    passageMap: new Map(),
    unitMap: new Map(parsed.units.map((u) => [u.unit_id, u])),
    mediaKeys: new Set(),
    targetStandardsByExam: new Map(),
  };

  // Auto-registered without code edits
  const certs = getInstalledCerts(snap);
  assert.equal(certs.length, 1);
  assert.equal(certs[0].cert_id, "custom-elec");
  assert.equal(certs[0].study_type, "formula_spec");

  // Personal standard ZIP questions & concepts load cleanly without false hard-guard block
  const part = partitionQuestionsByGuard(snap, "custom-elec");
  assert.equal(part.eligible.length, 1);
  const catalog = buildVerifiedConceptCatalog(snap);
  assert.equal(catalog.concepts.length, 1);
  assert.equal(catalog.concepts[0].studyType, "formula_spec");

  // Formula spec blank cloze card renders masked by default and reveals on toggle
  const clozeClosed = renderFormulaClozeHtml(catalog.concepts[0].visual.specBlanks, new Set());
  assert.match(clozeClosed, /탭하여 수치 확인/);
  assert.ok(!clozeClosed.includes("W (와트)"));
  const clozeOpen = renderFormulaClozeHtml(catalog.concepts[0].visual.specBlanks, new Set([0]));
  assert.match(clozeOpen, /W \(와트\)/);
});

test("v1.5.0 Mock exam bulk grader and strict manual-only A4 Summary PDF builder", () => {
  const qs = [
    { id: "Q1", revision: 1, question_type: "mcq", stem: "문항 1", answer: { correct_choice_id: "B" }, explanation: { core: "해설 1", memory_tip: "팁 1" } },
    { id: "Q2", revision: 1, question_type: "mcq", stem: "문항 2", answer: { correct_choice_id: "C" }, explanation: { core: "해설 2", pitfalls: "함정 2" } },
    { id: "Q3", revision: 1, question_type: "mcq", stem: "문항 3", answer: { correct_choice_id: "A" }, explanation: { core: "해설 3" } },
  ];
  const graded = gradeMockExamBulk(qs, { 0: "B", 1: "D" });
  assert.equal(graded.total, 3);
  assert.equal(graded.correctCount, 1);
  assert.equal(graded.wrongCount, 2);
  assert.equal(graded.unansweredCount, 1);
  assert.equal(graded.results[0].result, "correct");
  assert.equal(graded.results[1].result, "wrong");
  assert.equal(graded.results[2].unanswered, true);

  const printHtml = buildSummaryPrintHtml({
    certName: "한국사 심화 <테스트>",
    createdAt: "2026-12-29T09:00:00+09:00",
    pinnedConcepts: [{ title: "선사 시대", partLabel: "Part 01. 선사 시대와 초기 국가", shortSummary: "뗀석기", pitfalls: "움집 주의", memoryTip: "구석기=막집" }],
    pinnedQuestions: [qs[0]],
    wrongQuestions: [qs[1]],
  });
  assert.match(printHtml, /한국사 심화 &lt;테스트&gt; — 개인 암기 요약본/);
  assert.match(printHtml, /선사 시대/);
  assert.match(printHtml, /정답 핵심 근거:/);
  assert.match(printHtml, /구석기=막집/);
  assert.ok(!printHtml.includes("함정 2"), "Wrong-note-only item must NOT be included in Memorization Summary PDF");
});

test("v1.5.0 Canonical 9-Part ordering, active pack filtering, and scoped statistics prevent 15-part & ghost-accuracy bugs", () => {
  const pilotPack = {
    pack_id: "kh-advanced-pilot-10",
    pack_version: "0.1.0",
    pack_type: "questions",
    is_sample: false,
    exam_ids: ["kh-advanced"],
    question_count: 10,
    concept_count: 0,
    units: [{ unit_id: "kh_ancient", exam_id: "kh-advanced", title: "고대·남북국 시대", order: 2 }],
  };
  const finalPack = {
    pack_id: "cert-kh-advanced-final",
    pack_version: "1.0.0",
    pack_type: "full",
    pack_format: "standard_cert_zip",
    cert_id: "kh-advanced",
    exam_ids: ["kh-advanced"],
    question_count: 361,
    concept_count: 87,
    units: KH_CANONICAL_PARTS.map((p) => ({ unit_id: p.unit_id, exam_id: "kh-advanced", title: p.title, order: p.order })),
  };

  const pilotQ = {
    id: "H-PILOT-1",
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_ancient",
    question_type: "mcq",
    status: "verified",
    _pack_id: "kh-advanced-pilot-10",
    _pack_version: "0.1.0",
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: { core: "파일럿" },
    references: [{ fact_check_level: "confirmed", rights_status: "own_work" }],
    validity: { standard_version: "KH-ADV-2026", law_expiry_type: "no_expiry", law_expiry_date: null, review_due_date: "2027-06-30" },
    verification: { human_checked: true, approved_at: "2026-12-29T02:10:00+09:00" },
  };
  const finalQs = KH_CANONICAL_PARTS.map((p, idx) => ({
    id: `H-FINAL-${idx + 1}`,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: p.unit_id,
    question_type: "mcq",
    status: "verified",
    stem: `최종 문항 ${idx + 1}`,
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    _pack_id: "cert-kh-advanced-final",
    _pack_version: "1.0.0",
    _pack_format: "standard_cert_zip",
    answer: { grading_mode: "auto_mcq", correct_choice_id: "B" },
    explanation: { core: "최종본" },
  }));

  const snap = {
    packs: [finalPack, pilotPack],
    packMap: new Map([[finalPack.pack_id, finalPack], [pilotPack.pack_id, pilotPack]]),
    questions: [pilotQ, ...finalQs],
    concepts: [],
    storedConceptMap: new Map(),
    progressList: [{ question_id: "H-PILOT-1", exam_id: "kh-advanced", unit_id: "kh_ancient", attempts: 8, correct_count: 1, wrong_count: 7 }],
    progressMap: new Map([["H-PILOT-1", { question_id: "H-PILOT-1", exam_id: "kh-advanced", unit_id: "kh_ancient", attempts: 8, correct_count: 1, wrong_count: 7 }]]),
    logs: [
      { submit_key: "s1::0", session_id: "s1", item_index: 0, question_id: "H-PILOT-1", revision: 1, exam_id: "kh-advanced", unit_id: "kh_ancient", result: "correct", date_kst: "2026-12-28", is_first_attempt: true },
      ...Array.from({ length: 7 }, (_, i) => ({
        submit_key: `s1::${i + 1}`, session_id: "s1", item_index: i + 1, question_id: "H-PILOT-1", revision: 1, exam_id: "kh-advanced", unit_id: "kh_ancient", result: "wrong", date_kst: "2026-12-28", is_first_attempt: false,
      })),
    ],
    tombstones: [],
    tombstoneKeys: new Set(),
    tombstoneMeta: { generation: 1, pc_confirmed: true, by_exam: { "kh-advanced": { generation: 1, pc_confirmed: true } } },
    passageMap: new Map(),
    unitMap: new Map(KH_CANONICAL_PARTS.map((p) => [p.unit_id, { unit_id: p.unit_id, title: p.title, order: p.order }])),
    mediaKeys: new Set(),
    targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2026"]]),
  };

  const activeIds = getActivePackIdsForExam(snap, "kh-advanced");
  assert.equal(activeIds.has("cert-kh-advanced-final"), true);
  assert.equal(activeIds.has("kh-advanced-pilot-10"), false);

  const part = partitionQuestionsByGuard(snap, "kh-advanced", null, "2026-12-29");
  assert.equal(part.eligible.length, 9);

  const stats = computeStudyStats(snap, "kh-advanced", "2026-12-29");
  assert.equal(stats.solvedEligible, 0);
  assert.equal(stats.accuracy, null);
  assert.equal(stats.unitStats.length, 9);
  assert.equal(stats.unitStats[0].title, "Part 01. 선사 시대와 초기 국가");
  assert.equal(stats.unitStats[8].title, "Part 09. 주제 특강");
});

test("v1.5.0 Realistic 50-question KH-Advanced Mock Exam blueprint, 100-point scoring, grades, and fallback", () => {
  const bank = [];
  let seq = 1;
  for (const p of KH_CANONICAL_PARTS) {
    for (let i = 0; i < p.expected_questions; i++) {
      bank.push({
        id: `H-${String(seq).padStart(6, "0")}`,
        revision: 1,
        exam_id: "kh-advanced",
        unit_id: p.unit_id,
        similarity_group_id: `sg_${seq}`,
        question_type: "mcq",
        difficulty: i % 5 === 0 ? 3 : i % 2 === 0 ? 2 : 1,
        priority: i % 4 === 0 ? "advanced" : "core",
        choices: [
          { id: "A", text: "선지1" },
          { id: "B", text: "선지2" },
          { id: "C", text: "선지3" },
          { id: "D", text: "선지4" },
          { id: "E", text: "선지5" },
        ],
        answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
      });
      seq++;
    }
  }
  assert.equal(bank.length, 361);

  const built = buildRealisticMockExam(bank, { examId: "kh-advanced" });
  assert.equal(built.ok, true);
  assert.equal(built.questions.length, 50);
  assert.equal(new Set(built.questionIds).size, 50);
  assert.equal(built.totalPoints, 100);
  assert.equal(built.shortfalls.length, 0);

  const ptSum = built.questionIds.reduce((acc, id) => acc + built.pointMap[id], 0);
  assert.equal(ptSum, 100);
  assert.equal(built.pointBreakdown[1], 10);
  assert.equal(built.pointBreakdown[2], 30);
  assert.equal(built.pointBreakdown[3], 10);

  for (const p of KH_CANONICAL_PARTS) {
    assert.equal(built.partCounts[p.unit_id], p.mock_quota);
  }

  let lastOrder = 0;
  for (const q of built.questions) {
    const ord = getCanonicalPartMeta("kh-advanced", q.unit_id).order;
    assert.ok(ord >= lastOrder);
    lastOrder = ord;
  }

  assert.equal(evaluateKhGrade(100).grade, "1급");
  assert.equal(evaluateKhGrade(80).grade, "1급");
  assert.equal(evaluateKhGrade(79).grade, "2급");
  assert.equal(evaluateKhGrade(70).grade, "2급");
  assert.equal(evaluateKhGrade(69).grade, "3급");
  assert.equal(evaluateKhGrade(60).grade, "3급");
  assert.equal(evaluateKhGrade(59).grade, "불합격");

  const allCorrect = {};
  built.questions.forEach((_, idx) => { allCorrect[idx] = "A"; });
  const resFull = gradeRealisticMockExam(built.questions, built.pointMap, allCorrect, "kh-advanced");
  assert.equal(resFull.score, 100);
  assert.equal(resFull.grade, "1급");
  assert.equal(resFull.wrongCount, 0);
  assert.equal(resFull.unansweredCount, 0);
  assert.equal(resFull.partBreakdown.length, 9);

  const shortBank = bank.filter((q) => !(q.unit_id === "kh_prehistory" && Number(q.id.slice(2)) > 1));
  const builtShort = buildRealisticMockExam(shortBank, { examId: "kh-advanced" });
  assert.equal(builtShort.questions.length, 50);
  assert.equal(new Set(builtShort.questionIds).size, 50);
  assert.equal(builtShort.shortfalls.length, 1);
  assert.equal(builtShort.shortfalls[0].unit_id, "kh_prehistory");
  assert.equal(builtShort.shortfalls[0].missing, 2);
});

test("v1.5.0 Complete 3-way independence: Wrong Note, Bookmark, and Manual Memorization Summary + Backup diff", async () => {
  const wrongOnly = { question_id: "H-1", exam_id: "kh-advanced", attempts: 2, correct_count: 0, wrong_count: 2, wrong_note_active: true, wrong_note_dismissed: false };
  assert.equal(isQuestionInWrongNote(wrongOnly), true);
  assert.equal(isQuestionBookmarked(wrongOnly), false);
  assert.equal(isQuestionInManualSummary(wrongOnly), false);

  const wrongThenRight = { question_id: "H-2", exam_id: "kh-advanced", attempts: 4, correct_count: 3, wrong_count: 1, unresolved: false, wrong_note_active: true, wrong_note_dismissed: false };
  assert.equal(isQuestionInWrongNote(wrongThenRight), true);

  const bmOnly = { question_id: "H-3", exam_id: "kh-advanced", attempts: 1, correct_count: 1, wrong_count: 0, bookmarked: true };
  assert.equal(isQuestionBookmarked(bmOnly), true);
  assert.equal(isQuestionInWrongNote(bmOnly), false);
  assert.equal(isQuestionInManualSummary(bmOnly), false);

  const removedSummary = { question_id: "H-4", exam_id: "kh-advanced", attempts: 2, correct_count: 1, wrong_count: 1, wrong_note_active: true, bookmarked: true, pinned_summary: false };
  assert.equal(isQuestionInManualSummary(removedSummary), false);
  assert.equal(isQuestionInWrongNote(removedSummary), true);
  assert.equal(isQuestionBookmarked(removedSummary), true);

  assert.equal(isConceptInManualSummary({ completed: true }), false);
  assert.equal(isConceptInManualSummary({ pinned: true }), true);

  // Backup roundtrip & version mismatch detection
  const snap = {
    packs: [{ pack_id: "cert-kh-advanced-final", pack_version: "1.0.0", title: "한국사 심화" }],
    progressList: [wrongOnly, bmOnly, { ...removedSummary, pinned_summary: true }],
    logs: [],
    tombstones: [],
    tombstoneMeta: { generation: 1, by_exam: { "kh-advanced": { generation: 1 } } },
    settings: {
      ui_prefs: { fontScale: 2, theme: "light", selectedExam: "kh-advanced" },
      active_session: null,
      concept_state: { notes: { "KH-P01-C01-S01": { pinned: true } } },
    },
  };
  const bak = await buildBackupJson(snap);
  const checkSame = await validateBackupPayload(JSON.stringify(bak), snap);
  assert.equal(checkSame.valid, true);
  assert.equal(checkSame.diff.backup_wrong_notes, 2);
  assert.equal(checkSame.diff.backup_bookmarks, 2);
  assert.equal(checkSame.diff.backup_summary, 2); // 1 concept + 1 question

  const newerSnap = { ...snap, packs: [{ pack_id: "cert-kh-advanced-final", pack_version: "1.1.0", title: "한국사 심화" }] };
  const checkDiffVer = await validateBackupPayload(JSON.stringify(bak), newerSnap);
  assert.equal(checkDiffVer.valid, true);
  assert.equal(checkDiffVer.diff.version_mismatches.length, 1);

  const corrupted = JSON.stringify({ ...bak, study_progress: [] });
  const checkBad = await validateBackupPayload(corrupted, snap);
  assert.equal(checkBad.valid, false);
});

test("v1.5.0 Codex §150 Regressions: Guard parity, Spoiler Masking, SVG Safety, Strict 50-Q Mock, Stats Zero-Eligible, Latest-SemVer Pack, SHA-256 & Session Validation", async () => {
  // 1. Standard ZIP equivalent guard parity (§150 #1)
  const goodZipQ = {
    id: "Z-1",
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_prehistory",
    question_type: "mcq",
    stem: "구석기 시대 유물은?",
    choices: [
      { id: "A", text: "주먹도끼" },
      { id: "B", text: "빗살무늬 토기" },
      { id: "C", text: "비파형 동검" },
      { id: "D", text: "세형 동검" },
      { id: "E", text: "철제 농기구" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: { core: "구석기 대표 유물은 주먹도끼다." },
    media: [{ path: "assets/img1.png", rights_status: "own_work" }],
    _pack_id: "p1",
    _pack_version: "1.0.0",
  };
  const mKeys = new Set([makeMediaKey("p1", "1.0.0", "assets/img1.png")]);
  assert.equal(checkStandardCertZipQuestionEligibility(goodZipQ, { mediaKeys: mKeys, todayKst: "2026-12-29" }).eligible, true);
  assert.equal(checkStandardCertZipQuestionEligibility(goodZipQ, { mediaKeys: new Set(), todayKst: "2026-12-29" }).code, "MISSING_MEDIA");
  assert.equal(
    checkStandardCertZipQuestionEligibility({ ...goodZipQ, stem: "확인 필요 문항" }, { mediaKeys: mKeys, todayKst: "2026-12-29" }).code,
    "PLACEHOLDER_BLOCKED"
  );
  assert.equal(
    checkStandardCertZipQuestionEligibility({ ...goodZipQ, answer: { correct_choice_id: "Z" } }, { mediaKeys: mKeys, todayKst: "2026-12-29" }).code,
    "INVALID_ANSWER"
  );

  // 2. Unsubmitted Mock Exam spoiler masking across Summary & PDF (§150 #2)
  const mockSnap = {
    settings: {
      active_session: {
        quiz_mode: "mock",
        mock_submitted: false,
        question_ids: ["Z-1", "Z-2"],
      },
    },
  };
  const masked = getMaskedActiveMockQuestionIds(mockSnap);
  assert.equal(masked.has("Z-1"), true);
  const printMasked = buildSummaryPrintHtml({
    certName: "한국사 심화",
    createdAt: "2026-12-29T10:00:00+09:00",
    pinnedConcepts: [],
    pinnedQuestions: [goodZipQ],
    maskedQuestionIds: masked,
  });
  assert.ok(!printMasked.includes("주먹도끼다"), "Unsubmitted mock explanation must NOT leak into PDF");
  assert.match(printMasked, /진행 중 모의고사 문항 1건 자동 제외/);

  const submittedMockSnap = {
    settings: { active_session: { quiz_mode: "mock", mock_submitted: true, question_ids: ["Z-1"] } },
  };
  assert.equal(getMaskedActiveMockQuestionIds(submittedMockSnap).size, 0);

  // 3. SVG active-content & external-reference blocking (§150 #4)
  assert.equal(isSafeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'), true);
  assert.equal(isSafeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), false);
  assert.equal(isSafeSvgText('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'), false);
  assert.equal(isSafeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject/></svg>'), false);
  assert.equal(isSafeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>'), false);
  assert.throws(
    () => assertSafeSvgBytes("assets/bad.svg", new TextEncoder().encode('<svg onload="x()"></svg>')),
    /안전하지 않은 SVG/
  );

  // 4. Strict 50-Q KH-Advanced Mock Exam blocks 49 questions & refuses grading <50Q (§150 #5)
  const makeFiveMcq = (id, unitId) => ({
    id,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: unitId,
    question_type: "mcq",
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
  });
  const bank49 = Array.from({ length: 49 }, (_, i) => makeFiveMcq(`M-${i + 1}`, "kh_ancient"));
  const res49 = buildRealisticMockExam(bank49, { examId: "kh-advanced" });
  assert.equal(res49.ok, false);
  assert.equal(res49.code, "INSUFFICIENT_QUESTIONS");
  assert.equal(res49.questions.length, 0);

  const graded49 = gradeRealisticMockExam(bank49, {}, Object.fromEntries(bank49.map((_, i) => [i, "A"])), "kh-advanced");
  assert.equal(graded49.grade, null);
  assert.match(graded49.gradeLabel, /등급 산출 불가/);

  // 4b. True adjacent-era fallback: Part 01 short by 2 -> borrows from Part 02 (distance 1) first!
  const bankAdj = [
    makeFiveMcq("P1-1", "kh_prehistory"),
    ...Array.from({ length: 15 }, (_, i) => makeFiveMcq(`P2-${i + 1}`, "kh_ancient")),
    ...Array.from({ length: 7 }, (_, i) => makeFiveMcq(`P3-${i + 1}`, "kh_goryeo")),
    ...Array.from({ length: 6 }, (_, i) => makeFiveMcq(`P4-${i + 1}`, "kh_joseon_early")),
    ...Array.from({ length: 6 }, (_, i) => makeFiveMcq(`P5-${i + 1}`, "kh_joseon_late")),
    ...Array.from({ length: 6 }, (_, i) => makeFiveMcq(`P6-${i + 1}`, "kh_modern_open")),
    ...Array.from({ length: 6 }, (_, i) => makeFiveMcq(`P7-${i + 1}`, "kh_colonial")),
    ...Array.from({ length: 5 }, (_, i) => makeFiveMcq(`P8-${i + 1}`, "kh_contemporary")),
    ...Array.from({ length: 3 }, (_, i) => makeFiveMcq(`P9-${i + 1}`, "kh_special")),
  ];
  const adjBuilt = buildRealisticMockExam(bankAdj, { examId: "kh-advanced" });
  assert.equal(adjBuilt.ok, true);
  assert.equal(adjBuilt.questions.length, 50);
  assert.equal(adjBuilt.supplements.length, 1);
  assert.equal(adjBuilt.supplements[0].for_unit_id, "kh_prehistory");
  assert.equal(adjBuilt.supplements[0].from_unit_id, "kh_ancient");
  assert.equal(adjBuilt.supplements[0].count, 2);
  assert.equal(isValidFiveChoiceMcq({ ...makeFiveMcq("X", "kh_ancient"), choices: [{ id: "A", text: "1" }] }), false);

  // 5. Stats zero-eligible must NOT bleed old logs, and active pack prefers newer SemVer over older larger pack (§150 #6)
  const zeroEligibleSnap = {
    packs: [],
    packMap: new Map(),
    questions: [],
    progressList: [{ question_id: "OLD-1", exam_id: "kh-advanced", attempts: 8, correct_count: 1, wrong_count: 7 }],
    progressMap: new Map([["OLD-1", { question_id: "OLD-1", exam_id: "kh-advanced", attempts: 8, correct_count: 1, wrong_count: 7 }]]),
    logs: [{ submit_key: "s::0", session_id: "s", item_index: 0, question_id: "OLD-1", revision: 1, exam_id: "kh-advanced", unit_id: "kh_ancient", result: "correct", date_kst: "2026-12-28" }],
    tombstones: [],
    tombstoneKeys: new Set(),
    tombstoneMeta: { generation: 1, pc_confirmed: true, by_exam: {} },
    passageMap: new Map(),
    unitMap: new Map(),
    mediaKeys: new Set(),
    targetStandardsByExam: new Map(),
  };
  const zeroStats = computeStudyStats(zeroEligibleSnap, "kh-advanced", "2026-12-29");
  assert.equal(zeroStats.solvedEligible, 0);
  assert.equal(zeroStats.accuracy, null);

  const verPacksSnap = {
    packs: [
      { pack_id: "p-old", pack_version: "1.0.0", pack_type: "full", pack_format: "standard_cert_zip", cert_id: "kh-advanced", exam_ids: ["kh-advanced"], question_count: 361, concept_count: 87, installed_at: "2026-12-28T00:00:00+09:00" },
      { pack_id: "p-new", pack_version: "1.1.0", pack_type: "full", pack_format: "standard_cert_zip", cert_id: "kh-advanced", exam_ids: ["kh-advanced"], question_count: 359, concept_count: 87, installed_at: "2026-12-29T00:00:00+09:00" },
    ],
  };
  const activeVerIds = getActivePackIdsForExam(verPacksSnap, "kh-advanced");
  assert.equal(activeVerIds.has("p-new"), true);
  assert.equal(activeVerIds.has("p-old"), false);

  // 6. Pure-JS SHA-256 matches WebCrypto SHA-256 & strict active_session backup validation (§150 #7)
  const sampleText = "합격노트-SHA256-일치성-검증-2026";
  const webHash = await computeIntegrityHash(sampleText);
  const pureHash = "sha256:" + sha256HexSync(new TextEncoder().encode(sampleText));
  assert.equal(webHash, pureHash);

  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: [], current_index: 0, question_revisions: {} }), null);
  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: ["Q1"], current_index: 1, question_revisions: { Q1: 1 } }), null);
  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: ["Q1", "Q1"], current_index: 0, question_revisions: { Q1: 1 } }), null);
  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: ["Q1"], current_index: 0, question_revisions: { Q1: 1 }, mock_answers: { 5: "A" } }), null);
  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: ["Q1"], current_index: 0, question_revisions: { Q1: 1 }, point_map: { Q1: 0 } }), null);
  assert.notEqual(validateActiveSessionObject({ session_id: "s1", question_ids: ["Q1"], current_index: 0, question_revisions: { Q1: 1 }, quiz_mode: "mock", mock_submitted: false, mock_answers: { 0: "A" }, point_map: { Q1: 2 } }), null);
  assert.equal(validateActiveSessionObject({ session_id: "s1", exam_id: "kbs-korean", question_ids: ["Q1"], current_index: 0, question_revisions: { Q1: 1 }, quiz_mode: "mock", mock_submitted: false, mock_answers: { 0: "A" }, point_map: { Q1: 2 } }), null);
});

test("v1.5.1 Codex §152 Regressions: Legacy draft isolation, Ungraded instant guard, Strict session/points/choice validation, Resubmit/Multi-tab conflict, Official vs Personal ZIP 9-Gate contrast", () => {
  // 1. Legacy draft_choice migrates ONCE and NEVER bleeds onto Q2 after moving ungraded (§152 #1)
  const legacySess = {
    session_id: "inst-legacy",
    quiz_mode: "instant",
    question_ids: ["Q1", "Q2", "Q3"],
    question_revisions: { Q1: 1, Q2: 1, Q3: 1 },
    current_index: 0,
    draft_choice: "B",
    results: {},
  };
  const migrated = normalizeQuizSessionDrafts(legacySess);
  assert.equal(migrated.draft_choice, null);
  assert.equal(migrated.draft_choices[0], "B");
  assert.equal(migrated.draft_choices[1], undefined);

  // Move to Q2 (index 1) ungraded & reopen: Q2 must stay blank (null), Q1 retains "B"
  const movedToQ2 = normalizeQuizSessionDrafts({ ...migrated, current_index: 1 });
  assert.equal(movedToQ2.draft_choice, null);
  assert.equal(movedToQ2.draft_choices[1], undefined);
  assert.equal(movedToQ2.draft_choices[0], "B");

  // Even if an older record somehow carries both per-index draft_choices[0]="B" and stale draft_choice="B" at index 1,
  // per-index drafts win and index 1 MUST NOT inherit stale draft_choice
  const staleBleedSess = {
    session_id: "inst-bleed",
    quiz_mode: "instant",
    question_ids: ["Q1", "Q2"],
    question_revisions: { Q1: 1, Q2: 1 },
    current_index: 1,
    draft_choice: "B",
    draft_choices: { 0: "B" },
    results: {},
  };
  const fixedBleed = normalizeQuizSessionDrafts(staleBleedSess);
  assert.equal(fixedBleed.draft_choice, null);
  assert.equal(fixedBleed.draft_choices[0], "B");
  assert.equal(fixedBleed.draft_choices[1], undefined);

  // 2. Instant quiz ungraded completion guard (§152 #2)
  const partialInstant = {
    question_ids: ["Q1", "Q2", "Q3"],
    results: { 1: { result: "correct", selectedChoiceId: "A", revision: 1 } },
  };
  const ungradedInfo = getInstantSessionUngradedInfo(partialInstant);
  assert.equal(ungradedInfo.total, 3);
  assert.equal(ungradedInfo.gradedCount, 1);
  assert.equal(ungradedInfo.ungradedCount, 2);
  assert.deepEqual(ungradedInfo.ungradedIndices, [0, 2]);
  assert.equal(ungradedInfo.firstUngradedIndex, 0);

  const completeInstant = {
    question_ids: ["Q1", "Q2"],
    results: { 0: { result: "correct" }, 1: { result: "wrong" } },
  };
  assert.equal(getInstantSessionUngradedInfo(completeInstant).ungradedCount, 0);

  // 3. Strict session, point distribution, choice token & submitted consistency validation (§152 #3)
  const qIds50 = Array.from({ length: 50 }, (_, i) => `KH-${i + 1}`);
  const qRevs50 = Object.fromEntries(qIds50.map((id) => [id, 1]));
  const validPointMap50 = {};
  qIds50.forEach((id, i) => {
    validPointMap50[id] = i < 10 ? 3 : i < 40 ? 2 : 1;
  });
  assert.equal(validateMockPointMap(qIds50, validPointMap50, "kh-advanced").ok, true);

  // Synthetic 51pt × 1 + 1pt × 49 = 100pt MUST be rejected!
  const bogusPointMap50 = {};
  qIds50.forEach((id, i) => {
    bogusPointMap50[id] = i === 0 ? 51 : 1;
  });
  const bogusPtCheck = validateMockPointMap(qIds50, bogusPointMap50, "kh-advanced");
  assert.equal(bogusPtCheck.ok, false);
  assert.equal(bogusPtCheck.code, "INVALID_POINTS");

  // 2pt × 50 = 100pt (wrong distribution, not 10/30/10) MUST be rejected!
  const flatPointMap50 = Object.fromEntries(qIds50.map((id) => [id, 2]));
  assert.equal(validateMockPointMap(qIds50, flatPointMap50, "kh-advanced").code, "INVALID_POINT_DISTRIBUTION");

  // Distinguish unanswered (null) vs invalid choice ID ("Z")
  const sampleFiveMcq = {
    id: "KH-1",
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_prehistory",
    question_type: "mcq",
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
  };
  assert.deepEqual(isValidAnswerTokenForQuestion(sampleFiveMcq, null), { ok: true, unanswered: true, normalized: null });
  assert.deepEqual(isValidAnswerTokenForQuestion(sampleFiveMcq, "C"), { ok: true, unanswered: false, normalized: "C" });
  assert.equal(isValidAnswerTokenForQuestion(sampleFiveMcq, "Z").ok, false);
  assert.equal(isValidAnswerTokenForQuestion(sampleFiveMcq, "Z").code, "INVALID_ANSWER_CHOICE");

  // Synthetic submitted session with empty results, answer "Z", and 51+49x1 points MUST FAIL validateActiveSessionObject!
  const bogusSession = {
    session_id: "bogus-mock",
    exam_id: "kh-advanced",
    quiz_mode: "mock",
    mock_submitted: true,
    question_ids: qIds50,
    question_revisions: qRevs50,
    current_index: 0,
    point_map: bogusPointMap50,
    mock_answers: { 0: "Z" },
    results: {},
  };
  assert.notEqual(validateActiveSessionObject(bogusSession), null);

  // Even with valid point_map and valid answers, mock_submitted=true with empty results MUST FAIL
  const submittedEmptyResults = {
    ...bogusSession,
    point_map: validPointMap50,
    mock_answers: { 0: "A" },
    results: {},
  };
  assert.match(validateActiveSessionObject(submittedEmptyResults), /누락/);

  // Answer "Z" alone on unsubmitted mock MUST FAIL
  const invalidAnswerMock = {
    ...bogusSession,
    mock_submitted: false,
    point_map: validPointMap50,
    mock_answers: { 0: "Z" },
    results: {},
  };
  assert.match(validateActiveSessionObject(invalidAnswerMock), /유효한 선지/);

  // Unsubmitted mock with null (unanswered) + valid choice "A" + valid 10/30/10 points PASSES
  const validUnsubmittedMock = {
    ...bogusSession,
    mock_submitted: false,
    point_map: validPointMap50,
    mock_answers: { 0: "A", 1: null },
    results: {},
  };
  assert.equal(validateActiveSessionObject(validUnsubmittedMock), null);

  // Cross-check against live installed questions rejects exam mismatch & non-5-choice MCQ
  const wrongExamMap = new Map([["KH-1", { ...sampleFiveMcq, exam_id: "kbs-korean" }]]);
  assert.match(validateActiveSessionObject(validUnsubmittedMock, { questionsMap: wrongExamMap }), /불일치/);
  const fourChoiceMap = new Map([["KH-1", { ...sampleFiveMcq, choices: sampleFiveMcq.choices.slice(0, 4) }]]);
  assert.match(validateActiveSessionObject(validUnsubmittedMock, { questionsMap: fourChoiceMap }), /5지선다/);

  // gradeRealisticMockExam throws on invalid answer "Z" and on 51+49x1 points
  const qs50 = qIds50.map((id) => ({ ...sampleFiveMcq, id }));
  assert.throws(() => gradeRealisticMockExam(qs50, validPointMap50, { 0: "Z" }, "kh-advanced"), /존재하지 않는 선지/);
  assert.throws(() => gradeRealisticMockExam(qs50, bogusPointMap50, { 0: "A" }, "kh-advanced"), /허용 범위/);

  // 4. Same-transaction mock resubmit idempotency & cross-tab session protection (§152 #4)
  const submittedStored = { session_id: "mock-A", session_version: 5, mock_submitted: true, results: { 0: { result: "correct" } } };
  const dupCheck = evaluateMockSessionTxState({
    storedSession: submittedStored,
    incomingSessionId: "mock-A",
    incomingSessionVersion: 4,
    existingLogs: [],
  });
  assert.equal(dupCheck.action, "duplicate");
  assert.equal(dupCheck.session, submittedStored);

  const otherTabSession = { session_id: "mock-B", session_version: 2, mock_submitted: false };
  const conflictOtherTab = evaluateMockSessionTxState({
    storedSession: otherTabSession,
    incomingSessionId: "mock-A",
    incomingSessionVersion: 4,
    existingLogs: [],
  });
  assert.equal(conflictOtherTab.action, "conflict");
  assert.equal(conflictOtherTab.code, "SESSION_CONFLICT");

  const staleVersionCheck = evaluateMockSessionTxState({
    storedSession: { session_id: "mock-A", session_version: 6, mock_submitted: false },
    incomingSessionId: "mock-A",
    incomingSessionVersion: 4,
    existingLogs: [],
  });
  assert.equal(staleVersionCheck.action, "conflict");
  assert.equal(staleVersionCheck.code, "SESSION_VERSION_CONFLICT");

  const normalCommitCheck = evaluateMockSessionTxState({
    storedSession: { session_id: "mock-A", session_version: 4, mock_submitted: false },
    incomingSessionId: "mock-A",
    incomingSessionVersion: 4,
    existingLogs: [],
  });
  assert.equal(normalCommitCheck.action, "commit");
  assert.equal(normalCommitCheck.nextVersion, 5);

  // 5. Official Pack (9-Gate) vs Personal Local ZIP path contrast on IDENTICAL needs_review question (§152 #5)
  const unapprovedNeedsReviewQ = {
    id: "CONTRAST-1",
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_prehistory",
    question_type: "mcq",
    status: "needs_review",
    stem: "구석기 시대 대표 석기는?",
    choices: [
      { id: "A", text: "주먹도끼" },
      { id: "B", text: "반달 돌칼" },
      { id: "C", text: "비파형 동검" },
      { id: "D", text: "세형 동검" },
      { id: "E", text: "철제 쟁기" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: { core: "주먹도끼는 구석기 시대의 대표 뗀석기다." },
    // Even if question tries to spoof _pack_format = "standard_cert_zip", official pack MUST NOT bypass 9-Gate!
    _pack_format: "standard_cert_zip",
    _pack_id: "pack-contrast",
    _pack_version: "1.0.0",
  };

  const officialStudynotePack = { pack_id: "pack-contrast", pack_format: "studynote_zip", pack_type: "full" };
  const officialFlaggedStandardPack = { pack_id: "pack-contrast", pack_format: "standard_cert_zip", official: true };
  const personalLocalZipPack = { pack_id: "pack-contrast", pack_format: "standard_cert_zip" };

  assert.equal(isPersonalStandardZipPack(officialStudynotePack), false);
  assert.equal(isPersonalStandardZipPack(officialFlaggedStandardPack), false);
  assert.equal(isPersonalStandardZipPack(null), false);
  assert.equal(isPersonalStandardZipPack(personalLocalZipPack), true);

  const ctxContrast = {
    todayKst: "2026-12-29",
    tombstoneMeta: { generation: 1, pc_confirmed: true, by_exam: { "kh-advanced": { generation: 1, pc_confirmed: true } } },
    targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2026"]]),
  };

  // Official .studynote.zip -> BLOCKED by 9-Gate (NOT_VERIFIED) despite spoofed q._pack_format!
  const resOfficial = evaluateQuestionEligibility(unapprovedNeedsReviewQ, officialStudynotePack, ctxContrast);
  assert.equal(resOfficial.eligible, false);
  assert.equal(resOfficial.code, "NOT_VERIFIED");

  // Official-flagged standard_cert_zip -> ALSO BLOCKED by 9-Gate!
  const resOfficialStd = evaluateQuestionEligibility(unapprovedNeedsReviewQ, officialFlaggedStandardPack, ctxContrast);
  assert.equal(resOfficialStd.eligible, false);
  assert.equal(resOfficialStd.code, "NOT_VERIFIED");

  // Missing pack metadata -> defaults safely to strict 9-Gate (BLOCKED)!
  const resNoPack = evaluateQuestionEligibility(unapprovedNeedsReviewQ, null, ctxContrast);
  assert.equal(resNoPack.eligible, false);
  assert.equal(resNoPack.code, "NOT_VERIFIED");

  // Personal local standard_cert_zip -> allowed ONLY when structurally valid, non-draft/deprecated, non-expired, non-restricted
  const resPersonal = evaluateQuestionEligibility(unapprovedNeedsReviewQ, personalLocalZipPack, ctxContrast);
  assert.equal(resPersonal.eligible, true);

  // Personal local ZIP still blocks draft/deprecated, restricted rights, and expired validity dates
  assert.equal(
    evaluateQuestionEligibility({ ...unapprovedNeedsReviewQ, status: "deprecated" }, personalLocalZipPack, ctxContrast).code,
    "DEPRECATED_OR_DRAFT_BLOCKED"
  );
  assert.equal(
    evaluateQuestionEligibility(
      { ...unapprovedNeedsReviewQ, references: [{ rights_status: "restricted" }] },
      personalLocalZipPack,
      ctxContrast
    ).code,
    "RIGHTS_BLOCKED"
  );
  assert.equal(
    evaluateQuestionEligibility(
      { ...unapprovedNeedsReviewQ, validity: { review_due_date: "2026-12-29" } },
      personalLocalZipPack,
      ctxContrast
    ).code,
    "REVIEW_DUE_LOCKED"
  );
});

test("v1.5.1 Codex §154 Regressions: Submitted mock re-grade & summary integrity, Exam/installed/revision checks, All-path multi-tab guards, Parse->Store->9-Gate lock", async () => {
  const qIds50 = Array.from({ length: 50 }, (_, i) => `KH50-${i + 1}`);
  const qRevs50 = Object.fromEntries(qIds50.map((id) => [id, 1]));
  const pointMap50 = {};
  qIds50.forEach((id, i) => {
    pointMap50[id] = i < 10 ? 3 : i < 40 ? 2 : 1;
  });
  const qs50 = qIds50.map((id) => ({
    id,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_prehistory",
    question_type: "mcq",
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
  }));
  const qMap50 = new Map(qs50.map((q) => [q.id, q]));

  // 1. §154 #1: All-unanswered wrong results with forged 50-correct / 100-pt summary MUST FAIL!
  const allUnansweredResults = {};
  for (let i = 0; i < 50; i++) {
    allUnansweredResults[i] = {
      result: "wrong",
      selectedChoiceId: null,
      gradingMode: "auto_mcq",
      revision: 1,
      unanswered: true,
      points: pointMap50[qIds50[i]],
      earnedPoints: 0,
    };
  }
  const forgedSummarySession = {
    session_id: "mock-forged-sum",
    exam_id: "kh-advanced",
    quiz_mode: "mock",
    mock_submitted: true,
    question_ids: qIds50,
    question_revisions: qRevs50,
    current_index: 0,
    point_map: pointMap50,
    mock_answers: {},
    results: allUnansweredResults,
    mock_summary: {
      total: 50,
      correctCount: 50,
      wrongCount: 0,
      unansweredCount: 0,
      score: 100,
      maxPoints: 100,
      grade: "1급",
      passed: true,
    },
  };
  assert.match(validateActiveSessionObject(forgedSummarySession, { questionsMap: qMap50 }), /불일치/);
  assert.match(validateActiveSessionObject(forgedSummarySession), /불일치/);

  // Missing/deleted mock_summary on submitted mock MUST FAIL!
  const deletedSummarySession = { ...forgedSummarySession, mock_summary: null };
  assert.match(validateActiveSessionObject(deletedSummarySession, { questionsMap: qMap50 }), /요약.*누락/);

  // One-sided null mismatch (answer="A" but result.selectedChoiceId=null, or answer=null but result.selectedChoiceId="A") MUST FAIL!
  const genuineAnswers = Object.fromEntries(qIds50.map((_, i) => [i, i === 0 ? "A" : "B"]));
  const genuineGraded = gradeRealisticMockExam(qs50, pointMap50, genuineAnswers, "kh-advanced");
  const validSubmittedSession = {
    session_id: "mock-valid-50",
    exam_id: "kh-advanced",
    quiz_mode: "mock",
    mock_submitted: true,
    question_ids: qIds50,
    question_revisions: qRevs50,
    current_index: 0,
    point_map: pointMap50,
    mock_answers: genuineAnswers,
    results: genuineGraded.results,
    mock_summary: {
      total: genuineGraded.total,
      correctCount: genuineGraded.correctCount,
      wrongCount: genuineGraded.wrongCount,
      unansweredCount: genuineGraded.unansweredCount,
      score: genuineGraded.score,
      maxPoints: genuineGraded.maxPoints,
      grade: genuineGraded.grade,
      passed: genuineGraded.passed,
    },
  };
  assert.equal(validateActiveSessionObject(validSubmittedSession, { questionsMap: qMap50 }), null);

  const oneSidedNullA = structuredClone(validSubmittedSession);
  oneSidedNullA.results[0].selectedChoiceId = null;
  assert.notEqual(validateActiveSessionObject(oneSidedNullA, { questionsMap: qMap50 }), null);

  const oneSidedNullB = structuredClone(validSubmittedSession);
  oneSidedNullB.mock_answers[0] = null;
  assert.notEqual(validateActiveSessionObject(oneSidedNullB, { questionsMap: qMap50 }), null);

  // Forged grade against installed answer key (user answered "B" on index 1 where answer is "A", forged as "correct") MUST FAIL re-grade!
  const forgedResultGrade = structuredClone(validSubmittedSession);
  forgedResultGrade.results[1] = { ...forgedResultGrade.results[1], result: "correct", earnedPoints: pointMap50[qIds50[1]] };
  forgedResultGrade.mock_summary.correctCount += 1;
  forgedResultGrade.mock_summary.wrongCount -= 1;
  forgedResultGrade.mock_summary.score += pointMap50[qIds50[1]];
  assert.match(validateActiveSessionObject(forgedResultGrade, { questionsMap: qMap50 }), /정답 기준과 불일치/);

  // 2. §154 #2: Mock session omitting exam_id MUST FAIL; missing ID & revision mismatch MUST NOT be silently skipped!
  const omittedExamMock = {
    session_id: "mock-no-exam",
    quiz_mode: "mock",
    mock_submitted: false,
    question_ids: ["KH50-1"],
    question_revisions: { "KH50-1": 1 },
    current_index: 0,
    point_map: { "KH50-1": 2 },
    mock_answers: { 0: "A" },
    results: {},
  };
  assert.match(validateActiveSessionObject(omittedExamMock, { questionsMap: qMap50 }), /exam_id/);

  const missingQMap = new Map(qMap50);
  missingQMap.delete("KH50-50");
  const missingAssess = assessActiveSessionRestore(validSubmittedSession, { questionsMap: missingQMap });
  assert.equal(missingAssess.status, "detach");
  assert.deepEqual(missingAssess.missingIds, ["KH50-50"]);
  assert.notEqual(validateActiveSessionObject(validSubmittedSession, { questionsMap: missingQMap }), null);

  const upgradedRevMap = new Map(qMap50);
  upgradedRevMap.set("KH50-1", { ...qs50[0], revision: 2 });
  const revAssess = assessActiveSessionRestore(validSubmittedSession, { questionsMap: upgradedRevMap });
  assert.equal(revAssess.status, "detach");
  assert.equal(revAssess.revisionMismatches.length, 1);
  assert.notEqual(validateActiveSessionObject(validSubmittedSession, { questionsMap: upgradedRevMap }), null);

  // Backup preview surfaces detach notice for missing/upgraded-rev active session without blocking valid study history
  const bakSnap = {
    packs: [{ pack_id: "p1", pack_version: "1.0.0", title: "한국사" }],
    questions: qs50,
    progressList: [],
    logs: [],
    tombstones: [],
    tombstoneMeta: { generation: 1, by_exam: { "kh-advanced": { generation: 1 } } },
    settings: { ui_prefs: { fontScale: 2, theme: "light", selectedExam: "kh-advanced" }, active_session: validSubmittedSession },
  };
  const bakObj = await buildBackupJson(bakSnap);
  const previewOnUpgraded = await validateBackupPayload(JSON.stringify(bakObj), {
    ...bakSnap,
    questions: Array.from(upgradedRevMap.values()),
  });
  assert.equal(previewOnUpgraded.valid, true);
  assert.match(previewOnUpgraded.diff.active_session_detached_reason, /판번호 불일치/);

  // 3. §154 #3: Multi-tab guards across ALL non-submit paths (draft update, back, instant submit, clear) + logs-only separation
  const storedV3 = { session_id: "S-A", session_version: 3, quiz_mode: "instant", mock_submitted: false };
  // Tab A holding stale version 2 cannot overwrite Tab B's version 3 (even if both started at version 2!)
  assert.equal(
    evaluateSessionMutationTxState({ storedSession: storedV3, expectedSessionId: "S-A", expectedSessionVersion: 2, mutationType: "update" }).code,
    "SESSION_VERSION_CONFLICT"
  );
  // Tab A cannot overwrite or delete Tab B's new session S-B
  const storedOther = { session_id: "S-B", session_version: 1, quiz_mode: "instant", mock_submitted: false };
  assert.equal(
    evaluateSessionMutationTxState({ storedSession: storedOther, expectedSessionId: "S-A", expectedSessionVersion: 2, mutationType: "clear" }).code,
    "SESSION_CONFLICT"
  );
  // Tab A cannot overwrite an already-submitted mock session via draft save or back navigation
  const storedSubmitted = { session_id: "S-M", session_version: 5, quiz_mode: "mock", mock_submitted: true };
  assert.equal(
    evaluateSessionMutationTxState({ storedSession: storedSubmitted, expectedSessionId: "S-M", expectedSessionVersion: 5, allowOverwriteSubmitted: false, mutationType: "update" }).code,
    "SESSION_ALREADY_SUBMITTED"
  );
  // Logs-only without a completed active_session MUST return conflict (NOT completed duplicate!)
  const logsOnlyState = evaluateMockSessionTxState({
    storedSession: null,
    incomingSessionId: "S-M",
    incomingSessionVersion: 4,
    existingLogs: [{ submit_key: "S-M::0", item_index: 0, result: "correct" }],
  });
  assert.equal(logsOnlyState.action, "conflict");
  assert.equal(logsOnlyState.code, "ALREADY_LOGGED_SESSION_MISSING");
  assert.equal(logsOnlyState.hasCompletedSession, false);

  // 4. §154 #4: End-to-end Parse -> Authoritative Format Lock -> Eligibility Check (no manual pack mocking)
  const enc = new TextEncoder();
  const spoofedOfficialZipFiles = new Map([
    [
      "manifest.json",
      enc.encode(
        JSON.stringify({
          pack_id: "official-kh-spoof",
          pack_version: "1.0.0",
          min_app_version: "1.0.0",
          pack_type: "questions",
          pack_format: "standard_cert_zip", // Attempted spoof inside .studynote.zip!
          exam_ids: ["kh-advanced"],
          standard_versions_by_exam: { "kh-advanced": "KH-ADV-2026" },
        })
      ),
    ],
    [
      "questions.json",
      enc.encode(
        JSON.stringify([
          {
            id: "OFF-SPOOF-1",
            revision: 1,
            exam_id: "kh-advanced",
            unit_id: "kh_prehistory",
            question_type: "mcq",
            status: "needs_review",
            stem: "미승인 문항",
            choices: [
              { id: "A", text: "1" },
              { id: "B", text: "2" },
            ],
            answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
            explanation: { core: "해설" },
            _pack_format: "standard_cert_zip",
          },
        ])
      ),
    ],
    ["tombstones.json", enc.encode(JSON.stringify({ tombstone_generation: 1, tombstones: [] }))],
  ]);

  assert.equal(detectZipPackFormat(spoofedOfficialZipFiles), "studynote_zip");
  // Spoofing pack_format="standard_cert_zip" inside a .studynote.zip MUST throw at parse time!
  assert.throws(() => parseStudyNoteZipEntries(spoofedOfficialZipFiles), /팩 형식 메타 충돌/);

  // Valid .studynote.zip without spoofed pack_format -> locked to studynote_zip/official=true -> needs_review BLOCKED by 9-Gate!
  const cleanOfficialZipFiles = new Map(spoofedOfficialZipFiles);
  cleanOfficialZipFiles.set(
    "manifest.json",
    enc.encode(
      JSON.stringify({
        pack_id: "official-kh-clean",
        pack_version: "1.0.0",
        min_app_version: "1.0.0",
        pack_type: "questions",
        exam_ids: ["kh-advanced"],
        standard_versions_by_exam: { "kh-advanced": "KH-ADV-2026" },
      })
    )
  );
  const parsedOfficial = parseStudyNoteZipEntries(cleanOfficialZipFiles);
  assert.equal(parsedOfficial.manifest.pack_format, "studynote_zip");
  assert.equal(parsedOfficial.manifest.official, true);

  const officialSnap = {
    packs: [parsedOfficial.manifest],
    packMap: new Map([[parsedOfficial.manifest.pack_id, parsedOfficial.manifest]]),
    questions: parsedOfficial.questions.map((q) => ({
      ...q,
      _pack_id: parsedOfficial.manifest.pack_id,
      _pack_version: parsedOfficial.manifest.pack_version,
    })),
    progressMap: new Map(),
    tombstoneKeys: new Set(),
    tombstoneMeta: { generation: 1, pc_confirmed: true, by_exam: { "kh-advanced": { generation: 1, pc_confirmed: true } } },
    passageMap: new Map(),
    mediaKeys: new Set(),
    targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2026"]]),
  };
  const officialPart = partitionQuestionsByGuard(officialSnap, "kh-advanced", null, "2026-12-29");
  assert.equal(officialPart.eligible.length, 0);
  assert.equal(officialPart.blocked[0].guard.code, "NOT_VERIFIED");

  // Downgrading an existing official pack via personal standard_cert_zip with same pack_id MUST throw!
  assert.throws(
    () =>
      normalizeAndValidateImportManifest(
        { pack_id: "official-kh-clean", pack_version: "1.1.0", pack_format: "standard_cert_zip" },
        "standard_cert_zip",
        parsedOfficial.manifest
      ),
    /팩 보안 등급 충돌/
  );
});

test("v1.5.1 Codex §156 Regressions: partBreakdown/weakParts restore validation, Atomic start/replace guards, Strict legacy version=0 conflict", () => {
  // 1. §156 #1: partBreakdown / weakParts tampering MUST fail assessActiveSessionRestore!
  const qIds50 = Array.from({ length: 50 }, (_, i) => `KH156-${i + 1}`);
  const qRevs50 = Object.fromEntries(qIds50.map((id) => [id, 1]));
  const pointMap50 = {};
  qIds50.forEach((id, i) => {
    pointMap50[id] = i < 10 ? 3 : i < 40 ? 2 : 1;
  });
  const qs50 = qIds50.map((id) => ({
    id,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_prehistory",
    question_type: "mcq",
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
  }));
  const qMap50 = new Map(qs50.map((q) => [q.id, q]));

  const gradedEmpty = gradeRealisticMockExam(qs50, pointMap50, {}, "kh-advanced");
  const baseSession = {
    session_id: "mock-156",
    exam_id: "kh-advanced",
    quiz_mode: "mock",
    mock_submitted: true,
    question_ids: qIds50,
    question_revisions: qRevs50,
    current_index: 0,
    point_map: pointMap50,
    mock_answers: {},
    results: gradedEmpty.results,
    mock_summary: {
      total: gradedEmpty.total,
      correctCount: gradedEmpty.correctCount,
      wrongCount: gradedEmpty.wrongCount,
      unansweredCount: gradedEmpty.unansweredCount,
      accuracy: gradedEmpty.accuracy,
      score: gradedEmpty.score,
      maxPoints: gradedEmpty.maxPoints,
      grade: gradedEmpty.grade,
      passed: gradedEmpty.passed,
      partBreakdown: gradedEmpty.partBreakdown,
      weakParts: gradedEmpty.weakParts,
    },
  };

  // Valid baseline passes and returns canonical rebuiltMockSummary
  const okRes = assessActiveSessionRestore(baseSession, { questionsMap: qMap50 });
  assert.equal(okRes.status, "ok");
  assert.ok(Array.isArray(okRes.rebuiltMockSummary.partBreakdown));
  assert.equal(okRes.rebuiltMockSummary.partBreakdown[0].total, 50);

  // weakParts tampered to plain object {} -> MUST FAIL!
  const badWeakObj = structuredClone(baseSession);
  badWeakObj.mock_summary.weakParts = {};
  assert.equal(assessActiveSessionRestore(badWeakObj, { questionsMap: qMap50 }).status, "invalid");

  // partBreakdown tampered to [null] -> MUST FAIL!
  const badPartNull = structuredClone(baseSession);
  badPartNull.mock_summary.partBreakdown = [null];
  assert.equal(assessActiveSessionRestore(badPartNull, { questionsMap: qMap50 }).status, "invalid");

  // partBreakdown tampered to 50/50 · 100% while top-level summary says 0/50 -> MUST FAIL!
  const badPartStats = structuredClone(baseSession);
  badPartStats.mock_summary.partBreakdown[0] = {
    ...badPartStats.mock_summary.partBreakdown[0],
    correct: 50,
    wrong: 0,
    unanswered: 0,
    earnedPoints: 100,
    accuracy: 100,
  };
  assert.equal(assessActiveSessionRestore(badPartStats, { questionsMap: qMap50 }).status, "invalid");

  // 2. §156 #2: Atomic session start & confirmed replacement conflict checks
  const unfinishedB = {
    session_id: "sess-B",
    session_version: 1,
    quiz_mode: "instant",
    question_ids: ["Q1", "Q2"],
    results: {},
  };
  // Concurrent empty-state start: Tab B already started unfinished sess-B -> Tab A blocked!
  assert.equal(
    evaluateSessionStartTxState({ storedSession: unfinishedB, expectedExistingSessionId: null }).code,
    "CONCURRENT_SESSION_EXISTS"
  );
  // Stale replace modal: Tab A opened modal for sess-A (v1), Tab B already replaced with sess-B -> blocked!
  assert.equal(
    evaluateSessionStartTxState({
      storedSession: unfinishedB,
      expectedExistingSessionId: "sess-A",
      expectedExistingSessionVersion: 1,
    }).code,
    "REPLACE_TARGET_CHANGED"
  );
  // Stale replace version: Tab A opened modal for sess-B (v1), Tab B mutated sess-B to v2 -> blocked!
  assert.equal(
    evaluateSessionStartTxState({
      storedSession: { ...unfinishedB, session_version: 2 },
      expectedExistingSessionId: "sess-B",
      expectedExistingSessionVersion: 1,
    }).code,
    "REPLACE_TARGET_UPDATED"
  );
  // Exact match (sess-B, v2) -> commits!
  assert.equal(
    evaluateSessionStartTxState({
      storedSession: { ...unfinishedB, session_version: 2 },
      expectedExistingSessionId: "sess-B",
      expectedExistingSessionVersion: 2,
    }).action,
    "commit"
  );

  // 3. §156 #3: Strict legacy version=0 comparison (null expectedVersion NEVER overwrites versioned session!)
  assert.equal(normalizeSessionVersion(undefined), 0);
  assert.equal(normalizeSessionVersion(null), 0);
  assert.equal(normalizeSessionVersion(3), 3);

  const migratedV3 = { session_id: "S-LEG", session_version: 3, quiz_mode: "instant", mock_submitted: false };
  assert.equal(
    evaluateSessionMutationTxState({
      storedSession: migratedV3,
      expectedSessionId: "S-LEG",
      expectedSessionVersion: null,
      mutationType: "update",
    }).code,
    "SESSION_VERSION_CONFLICT"
  );
  assert.equal(
    evaluateMockSessionTxState({
      storedSession: { ...migratedV3, quiz_mode: "mock" },
      incomingSessionId: "S-LEG",
      incomingSessionVersion: null,
      existingLogs: [],
    }).code,
    "SESSION_VERSION_CONFLICT"
  );

  // First legacy tab migrates unversioned -> v1; second legacy tab sending null against v1 gets conflict!
  const unversionedStored = { session_id: "S-LEG", quiz_mode: "instant", mock_submitted: false };
  const firstLegacyMig = evaluateSessionMutationTxState({
    storedSession: unversionedStored,
    expectedSessionId: "S-LEG",
    expectedSessionVersion: null,
    mutationType: "update",
  });
  assert.equal(firstLegacyMig.action, "commit");
  assert.equal(firstLegacyMig.nextVersion, 1);

  const secondLegacyRace = evaluateSessionMutationTxState({
    storedSession: { ...unversionedStored, session_version: 1 },
    expectedSessionId: "S-LEG",
    expectedSessionVersion: null,
    mutationType: "update",
  });
  assert.equal(secondLegacyRace.action, "conflict");
  assert.equal(secondLegacyRace.code, "SESSION_VERSION_CONFLICT");
});

test("v1.5.1 Codex §158 Regressions: Queued save conflict/rejection cancels pending finish & submit (0 DB calls), Normal sequential select->submit, Cross-tab 0->1 sync & no forced quiz jump outside quiz tab", async () => {
  // 1a. §158 #1: Version 1 -> 2 conflict during queued save MUST cancel pending finish & submit with 0 delete/grade calls!
  const sync1 = createQuizSyncController();
  const gen1 = sync1.bumpGeneration();
  const sessionV1 = { session_id: "S-RACE", session_version: 1, current_index: 0, question_ids: ["Q1", "Q2"], draft_choices: { 0: "A" } };
  let liveSession = sessionV1;
  let clearCalls = 0;
  let gradeCalls = 0;

  let releaseConflictSave;
  const conflictGate = new Promise((r) => { releaseConflictSave = r; });
  const saveTask = sync1.enqueue(gen1, async () => {
    await conflictGate;
    // Simulated conflict: DB moved to version 2 -> reconcile bumps generation & swaps liveSession!
    sync1.markAborted(gen1);
    sync1.bumpGeneration();
    liveSession = { ...sessionV1, session_version: 2, current_index: 1 };
    return { ok: false, status: "conflict" };
  });

  // Start finish & submit while saveTask (v1) is still in flight
  const finishPromise = (async () => {
    const pinnedRef = sessionV1;
    const pinnedGen = gen1;
    const flush = await sync1.flushFor(pinnedGen);
    if (!flush.ok || liveSession !== pinnedRef || sync1.getGeneration() !== pinnedGen) return "cancelled";
    clearCalls++;
    return "cleared";
  })();

  const submitPromise = (async () => {
    const pinnedRef = sessionV1;
    const pinnedGen = gen1;
    const pinnedIdx = 0;
    const flush = await sync1.flushFor(pinnedGen);
    if (!flush.ok || liveSession !== pinnedRef || sync1.getGeneration() !== pinnedGen || liveSession.current_index !== pinnedIdx) {
      return "cancelled";
    }
    gradeCalls++;
    return "graded";
  })();

  releaseConflictSave();
  const [saveRes, finishRes, submitRes] = await Promise.all([saveTask, finishPromise, submitPromise]);
  assert.equal(saveRes.ok, false);
  assert.equal(finishRes, "cancelled");
  assert.equal(submitRes, "cancelled");
  assert.equal(clearCalls, 0);
  assert.equal(gradeCalls, 0);

  // 1b. §158 #1: Save DB rejection aborts follow-up queued save AND cancels pending finish/submit (0 calls)!
  const sync2 = createQuizSyncController();
  const gen2 = sync2.bumpGeneration();
  let followUpRan = false;
  const failSave = sync2.enqueue(gen2, async () => {
    throw new Error("IndexedDB QuotaExceededError");
  });
  const followUpSave = sync2.enqueue(gen2, async () => {
    followUpRan = true;
    return { ok: true, status: "saved" };
  });
  const flushAfterErr = await sync2.flushFor(gen2);
  const [failRes, followRes] = await Promise.all([failSave, followUpSave]);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.status, "error");
  assert.equal(followUpRan, false);
  assert.equal(followRes.status, "stale");
  assert.equal(flushAfterErr.ok, false);
  assert.equal(flushAfterErr.status, "error");

  // 1c. §158 #1: Normal rapid sequential choices A -> B -> C followed by submit commits latest choice "C" with latest version!
  const sync3 = createQuizSyncController();
  const gen3 = sync3.bumpGeneration();
  const sess3 = { session_id: "S-OK", session_version: 1, current_index: 0, question_ids: ["Q1"], draft_choices: {} };
  let dbVersion = 1;
  const submittedPayloads = [];

  for (const choice of ["A", "B", "C"]) {
    sess3.draft_choices[0] = choice;
    sync3.enqueue(gen3, async () => {
      dbVersion += 1;
      sess3.session_version = dbVersion;
      return { ok: true, status: "saved", version: dbVersion };
    });
  }
  const flushOk = await sync3.flushFor(gen3);
  assert.equal(flushOk.ok, true);
  assert.equal(sync3.getGeneration(), gen3);
  submittedPayloads.push({ choice: sess3.draft_choices[0], version: sess3.session_version });
  assert.deepEqual(submittedPayloads, [{ choice: "C", version: 4 }]);

  // 2. §158 #2: Cross-tab sync detects legacy 0 -> 1 AND never forces jump to quiz tab when user is on Home/Settings!
  const legacyLocal = { session_id: "S-CT" }; // missing session_version -> normalized 0
  const migratedStored = { session_id: "S-CT", session_version: 1 };

  // Inside quiz tab: 0 -> 1 MUST trigger reload_in_quiz & invalidate finish confirm modal!
  const decQuiz = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: legacyLocal,
    storedSession: migratedStored,
  });
  assert.equal(decQuiz.action, "reload_in_quiz");
  assert.equal(decQuiz.invalidateFinishModal, true);

  // Outside quiz tab (Home / Settings): MUST only sync snapshot without forcing navigation to quiz!
  for (const tab of ["home", "settings", "concepts", "study", "summary"]) {
    const decOutside = evaluateCrossTabQuizSync({
      currentTab: tab,
      localSession: legacyLocal,
      storedSession: migratedStored,
    });
    assert.equal(decOutside.action, "sync_snapshot_only");
    assert.equal(decOutside.clearLocalQuiz, true);
    assert.equal(decOutside.invalidateFinishModal, true);
  }

  // Different session_id while inside quiz tab -> exit_to_study & invalidate finish modal
  const decReplaced = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: { session_id: "S-OLD", session_version: 2 },
    storedSession: { session_id: "S-NEW", session_version: 1 },
  });
  assert.equal(decReplaced.action, "exit_to_study");
  assert.equal(decReplaced.invalidateFinishModal, true);

  // Identical session_id & identical normalized version (both v2) -> noop
  const decSame = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: { session_id: "S-SAME", session_version: 2 },
    storedSession: { session_id: "S-SAME", session_version: 2 },
  });
  assert.equal(decSame.action, "noop");
  assert.equal(decSame.invalidateFinishModal, false);
});

test("v1.5.1 Codex §160 Regressions: Input lock during submit flush (0 mismatched grades / 0 outrun saves), Full queue drain, Transient DB error explicit recovery & conflict protection", async () => {
  // 1a. §160 #1: Delayed Save A -> Submit A locks busy BEFORE flush -> Attempted click B blocked -> Record submits A matching screen (0 mismatch, 0 outrun saves)
  const syncA = createQuizSyncController();
  const genA = syncA.bumpGeneration();
  const uiState = {
    busy: false,
    selectedChoice: "A",
    session: { session_id: "S-LOCK", session_version: 1, current_index: 0, question_ids: ["Q1"], draft_choices: { 0: "A" } },
  };
  let releaseSaveA;
  const gateA = new Promise((r) => { releaseSaveA = r; });
  const events = [];

  const saveAPromise = syncA.enqueue(genA, async () => {
    events.push("saveA:start");
    await gateA;
    uiState.session.session_version = 2;
    events.push("saveA:done");
    return { ok: true, status: "saved" };
  });

  // User clicks Submit A while Save A is still delayed -> busy locks IMMEDIATELY
  const submitAPromise = (async () => {
    if (uiState.busy) return "blocked";
    const pinnedChoice = uiState.selectedChoice;
    uiState.busy = true;
    try {
      const flush = await syncA.flushFor(genA);
      assert.equal(flush.ok, true);
      assert.equal(pinnedChoice, uiState.selectedChoice);
      events.push(`submit:${pinnedChoice}:v${uiState.session.session_version}`);
      return { choice: pinnedChoice, version: uiState.session.session_version };
    } finally {
      uiState.busy = false;
    }
  })();

  // While Save A is still in-flight, user tries clicking B -> MUST be blocked by busy=true!
  let clickBBlocked = false;
  if (uiState.busy) {
    clickBBlocked = true;
  } else {
    uiState.selectedChoice = "B";
    syncA.enqueue(genA, async () => {
      events.push("saveB:done");
      return { ok: true, status: "saved" };
    });
  }
  assert.equal(clickBBlocked, true);
  assert.equal(uiState.selectedChoice, "A");

  releaseSaveA();
  const [, subRes] = await Promise.all([saveAPromise, submitAPromise]);
  assert.deepEqual(subRes, { choice: "A", version: 2 });
  assert.deepEqual(events, ["saveA:start", "saveA:done", "submit:A:v2"]);
  assert.equal(uiState.busy, false);

  // 1b. §160 #1: flushFor loops until ENTIRE queue drains even if task B is appended while task A is awaiting!
  const syncDrain = createQuizSyncController();
  const genD = syncDrain.bumpGeneration();
  let release1;
  const gate1 = new Promise((r) => { release1 = r; });
  const drainOrder = [];
  syncDrain.enqueue(genD, async () => {
    await gate1;
    drainOrder.push("save1");
    return { ok: true, status: "saved" };
  });
  const flushP = syncDrain.flushFor(genD).then((r) => {
    drainOrder.push("flush_done");
    return r;
  });
  // Append save2 AFTER flushFor was called while save1 is still pending
  syncDrain.enqueue(genD, async () => {
    drainOrder.push("save2");
    return { ok: true, status: "saved" };
  });
  release1();
  const drainRes = await flushP;
  assert.equal(drainRes.ok, true);
  assert.deepEqual(drainOrder, ["save1", "save2", "flush_done"]);

  // 2a. §160 #2: First DB save throws transient error -> cancels pending finish (0 deletes), then explicit recovery checks DB & succeeds in fresh generation!
  const syncRec = createQuizSyncController();
  const gen1 = syncRec.bumpGeneration();
  const localSess = { session_id: "S-REC", session_version: 1, current_index: 0, question_ids: ["Q1"], draft_choices: { 0: "C" } };
  let dbStored = { session_id: "S-REC", session_version: 1, current_index: 0, question_ids: ["Q1"], draft_choices: {} };
  let saveAttempts = 0;
  let clearAttempts = 0;

  const firstFail = syncRec.enqueue(gen1, async () => {
    saveAttempts++;
    throw new Error("Transient IndexedDB Write Failure");
  });
  // Pending finish pinned to gen1 MUST cancel with 0 delete attempts
  const pendingFinish = (async () => {
    const fl = await syncRec.flushFor(gen1);
    if (!fl.ok) return "cancelled";
    clearAttempts++;
    return "cleared";
  })();

  const [failOutcome, finishOutcome] = await Promise.all([firstFail, pendingFinish]);
  assert.equal(failOutcome.status, "error");
  assert.equal(finishOutcome, "cancelled");
  assert.equal(saveAttempts, 1);
  assert.equal(clearAttempts, 0);
  assert.equal(syncRec.hasSaveError(gen1), true);

  // Explicit recovery: DB is now healthy and stored (id, version=1) matches -> recovers in fresh gen2!
  const recOk = await recoverQuizSaveFromTransientError({
    syncController: syncRec,
    localSession: localSess,
    loadStoredSession: async () => structuredClone(dbStored),
    saveSession: async ({ expectedSessionId, expectedSessionVersion, nextSession }) => {
      saveAttempts++;
      assert.equal(expectedSessionId, "S-REC");
      assert.equal(expectedSessionVersion, 1);
      dbStored = { ...nextSession, session_version: 2 };
      return { status: "saved", session: structuredClone(dbStored) };
    },
  });
  assert.equal(recOk.ok, true);
  assert.equal(recOk.status, "saved");
  assert.ok(recOk.freshGen > gen1);
  assert.equal(saveAttempts, 2);
  assert.equal(clearAttempts, 0); // Old cancelled finish NEVER auto-replayed!
  assert.equal(syncRec.hasSaveError(), false);
  localSess.session_version = recOk.session.session_version;

  // Follow-up save on fresh gen2 works normally!
  const followSave = await syncRec.enqueue(recOk.freshGen, async () => {
    saveAttempts++;
    dbStored = { ...localSess, session_version: 3 };
    return { ok: true, status: "saved", session: structuredClone(dbStored) };
  });
  assert.equal(followSave.ok, true);
  assert.equal(saveAttempts, 3);

  // 2b. §160 #2: Explicit recovery when another tab ALREADY advanced DB version -> returns conflict & preserves newer DB version (0 overwrites)!
  const syncConf = createQuizSyncController();
  const genC = syncConf.bumpGeneration();
  await syncConf.enqueue(genC, async () => {
    throw new Error("Transient Error");
  });
  let overwriteCalls = 0;
  const newerOtherTab = { session_id: "S-REC", session_version: 9, draft_choices: { 0: "E" } };
  const recConflict = await recoverQuizSaveFromTransientError({
    syncController: syncConf,
    localSession: { session_id: "S-REC", session_version: 2, draft_choices: { 0: "A" } },
    loadStoredSession: async () => structuredClone(newerOtherTab),
    saveSession: async () => {
      overwriteCalls++;
      return { status: "saved" };
    },
  });
  assert.equal(recConflict.ok, false);
  assert.equal(recConflict.status, "conflict");
  assert.equal(recConflict.code, "SESSION_VERSION_CONFLICT");
  assert.equal(recConflict.session.session_version, 9);
  assert.equal(overwriteCalls, 0);
});

test("v1.5.1 Codex §162 Regressions: Unsaved back/resume preservation (failed & in-flight), Cross-tab supersede protection, Recovery read-error handling & Delete vs Refresh error separation (0 unhandled rejections)", async () => {
  // 1a. §162 #1: Local unsaved choice B (with saveError) MUST be preserved when resuming against same stored (id, version)
  const storedA = { session_id: "S-162", session_version: 2, draft_choices: { 0: "A" } };
  const localUnsavedB = {
    session: { session_id: "S-162", session_version: 2, draft_choices: { 0: "B" } },
    selectedChoice: "B",
    saveError: "QuotaExceededError",
  };
  const decPreserve = resolveQuizResumeTarget({ localQuiz: localUnsavedB, storedSession: storedA });
  assert.equal(decPreserve.mode, "preserve_unsaved_local");
  assert.equal(decPreserve.quiz.selectedChoice, "B");
  assert.equal(decPreserve.quiz.saveError, "QuotaExceededError");

  // 1b. Delayed save still in-flight after back (saveError=null, hasPendingSave=true) ALSO preserves local choice B!
  const localInFlightB = {
    session: { session_id: "S-162", session_version: 2, draft_choices: { 0: "B" } },
    selectedChoice: "B",
    saveError: null,
  };
  const decPending = resolveQuizResumeTarget({
    localQuiz: localInFlightB,
    storedSession: storedA,
    hasPendingSave: true,
  });
  assert.equal(decPending.mode, "preserve_unsaved_local");

  // 1c. Another tab updated stored session (v2 -> v3) or submitted mock -> MUST yield to newer stored session!
  const storedNewer = { session_id: "S-162", session_version: 3, draft_choices: { 0: "E" } };
  const decSuperseded = resolveQuizResumeTarget({ localQuiz: localUnsavedB, storedSession: storedNewer });
  assert.equal(decSuperseded.mode, "stored_superseded");
  assert.equal(decSuperseded.session.session_version, 3);

  const storedSubmitted = { session_id: "S-162", session_version: 2, quiz_mode: "mock", mock_submitted: true };
  assert.equal(
    resolveQuizResumeTarget({ localQuiz: localUnsavedB, storedSession: storedSubmitted }).mode,
    "stored_superseded"
  );

  // 2a. §162 #2: Recovery loadStoredSession() throws DB read error -> caught cleanly (0 unhandled rejections), keeps error state, subsequent retry succeeds!
  const syncRead = createQuizSyncController();
  const gen1 = syncRead.bumpGeneration();
  await syncRead.enqueue(gen1, async () => {
    throw new Error("Initial Write Failure");
  });
  assert.equal(syncRead.hasSaveError(gen1), true);
  assert.equal(syncRead.hasPendingTasks(), false);

  let readCalls = 0;
  let writeCalls = 0;
  const loadErrRes = await recoverQuizSaveFromTransientError({
    syncController: syncRead,
    localSession: { session_id: "S-READ", session_version: 1, draft_choices: { 0: "B" } },
    loadStoredSession: async () => {
      readCalls++;
      throw new Error("IndexedDB Read Failure");
    },
    saveSession: async () => {
      writeCalls++;
      return { status: "saved" };
    },
  });
  assert.equal(loadErrRes.ok, false);
  assert.equal(loadErrRes.status, "load_error");
  assert.match(loadErrRes.error.message, /IndexedDB Read Failure/);
  assert.equal(readCalls, 1);
  assert.equal(writeCalls, 0);
  // Error state MUST remain active so user can still click Retry!
  assert.equal(syncRead.hasSaveError(gen1), true);

  // Retry again once DB read & write are healthy -> succeeds in fresh generation!
  const retrySuccess = await recoverQuizSaveFromTransientError({
    syncController: syncRead,
    localSession: { session_id: "S-READ", session_version: 1, draft_choices: { 0: "B" } },
    loadStoredSession: async () => {
      readCalls++;
      return { session_id: "S-READ", session_version: 1, draft_choices: { 0: "A" } };
    },
    saveSession: async ({ nextSession }) => {
      writeCalls++;
      return { status: "saved", session: { ...nextSession, session_version: 2 } };
    },
  });
  assert.equal(retrySuccess.ok, true);
  assert.equal(retrySuccess.status, "saved");
  assert.equal(retrySuccess.session.session_version, 2);
  assert.equal(readCalls, 2);
  assert.equal(writeCalls, 1);
});

test("v1.5.1 Codex §164 Regressions: Latest-snapshot resume across pre-save / post-save-success / delayed-fail, First save after resume succeeds (no v1->v2 conflict), No-target finish read-error guard", () => {
  const v1A = { session_id: "S-164", session_version: 1, draft_choices: { 0: "A" } };
  const v2B = { session_id: "S-164", session_version: 2, draft_choices: { 0: "B" } };

  // 1a. Pre-save resume (save still pending in flight after Back): keeps local B, does NOT downgrade to v1 A
  const preSaveDec = resolveQuizResumeTarget({
    localQuiz: { session: { ...v1A, draft_choices: { 0: "B" } }, selectedChoice: "B", saveError: null },
    storedSession: v1A,
    hasPendingSave: true,
  });
  assert.equal(preSaveDec.mode, "preserve_unsaved_local");
  assert.equal(preSaveDec.quiz.selectedChoice, "B");

  // 1b. Post-save-success resume: even if a stale render-time v1A object were passed while local/DB is already v2B,
  // resolveQuizResumeTarget refuses downgrade and returns v2B so the first save after resume succeeds (v2 -> v3)!
  const postSaveStaleArg = resolveQuizResumeTarget({
    localQuiz: { session: v2B, selectedChoice: "B", saveError: null },
    storedSession: v1A,
    hasPendingSave: false,
  });
  assert.equal(postSaveStaleArg.mode, "open_stored");
  assert.equal(postSaveStaleArg.session.session_version, 2);
  assert.equal(postSaveStaleArg.session.draft_choices[0], "B");

  // First save after resuming v2B against DB v2B commits cleanly to v3 (0 version conflict!)
  const firstSaveAfterResume = evaluateSessionMutationTxState({
    storedSession: v2B,
    expectedSessionId: "S-164",
    expectedSessionVersion: postSaveStaleArg.session.session_version,
    mutationType: "update",
  });
  assert.equal(firstSaveAfterResume.action, "commit");
  assert.equal(firstSaveAfterResume.nextVersion, 3);

  // 1c. Click-time latest DB v2B passed directly -> opens v2B cleanly
  const postSaveFreshArg = resolveQuizResumeTarget({
    localQuiz: { session: v2B, selectedChoice: "B", saveError: null },
    storedSession: v2B,
    hasPendingSave: false,
  });
  assert.equal(postSaveFreshArg.mode, "open_stored");
  assert.equal(postSaveFreshArg.session.session_version, 2);

  // 1d. Delayed failure after Back -> preserves local unsaved B & saveError
  const delayedFailDec = resolveQuizResumeTarget({
    localQuiz: { session: { ...v1A, draft_choices: { 0: "B" } }, selectedChoice: "B", saveError: "QuotaExceededError" },
    storedSession: v1A,
    hasPendingSave: false,
  });
  assert.equal(delayedFailDec.mode, "preserve_unsaved_local");
  assert.equal(delayedFailDec.quiz.saveError, "QuotaExceededError");
});

test("v1.5.1 Codex §166 Regressions: Backup restore invalidates pre-restore local state (lower/same version, null, submit toggle), First save after restore succeeds, Commit vs Refresh error separation (0 double-restore)", async () => {
  // 1a. Same-ID lower-version restore (v3 C -> restore v1 A): local state invalidated on commit -> resume opens v1 A -> first save commits v2!
  const sync = createQuizSyncController();
  const genPre = sync.bumpGeneration();
  const v3C = { session_id: "S-166", session_version: 3, draft_choices: { 0: "C" } };
  const v1A = { session_id: "S-166", session_version: 1, draft_choices: { 0: "A" } };
  let localQuiz = { session: v3C, selectedChoice: "C", saveError: null };
  let pendingRestore = { active_session: v1A };
  let dbSession = v3C;
  let snapSession = v3C;
  let broadcastReason = null;

  const resOk = await executeRestoreCommitFlow({
    abortPreRestoreQueue: async () => {
      sync.markAborted(genPre, "restore");
      await sync.flushFor(genPre);
    },
    commitRestore: async () => {
      dbSession = structuredClone(pendingRestore.active_session);
      return { restored_logs: 5 };
    },
    invalidateLocalState: () => {
      pendingRestore = null;
      sync.bumpGeneration();
      localQuiz = null;
      snapSession = null;
    },
    broadcastRestore: () => {
      broadcastReason = "backup_restore";
    },
    refreshAfterCommit: async () => {
      snapSession = structuredClone(dbSession);
    },
  });

  assert.equal(resOk.status, "restored");
  assert.equal(resOk.committed, true);
  assert.equal(pendingRestore, null);
  assert.equal(broadcastReason, "backup_restore");
  assert.equal(localQuiz, null);
  assert.equal(snapSession.session_version, 1);
  assert.equal(snapSession.draft_choices[0], "A");

  // Resume now opens restored v1 A (NOT stale v3 C), and first save commits cleanly v1 -> v2!
  const resumedAfterRestore = resolveQuizResumeTarget({ localQuiz, storedSession: snapSession });
  assert.equal(resumedAfterRestore.mode, "open_stored");
  assert.equal(resumedAfterRestore.session.session_version, 1);
  assert.equal(resumedAfterRestore.session.draft_choices[0], "A");
  const firstSavePostRestore = evaluateSessionMutationTxState({
    storedSession: dbSession,
    expectedSessionId: "S-166",
    expectedSessionVersion: resumedAfterRestore.session.session_version,
    mutationType: "update",
  });
  assert.equal(firstSavePostRestore.action, "commit");
  assert.equal(firstSavePostRestore.nextVersion, 2);

  // 1b. Cross-tab backup_restore authoritative overrides:
  //     - Same ID + same version (v1 C vs v1 A) -> MUST reload_in_quiz (forceReload=true)!
  const ctSameVerDiffAns = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: { session_id: "S-166", session_version: 1, draft_choices: { 0: "C" } },
    storedSession: { session_id: "S-166", session_version: 1, draft_choices: { 0: "A" } },
    syncReason: "backup_restore",
  });
  assert.equal(ctSameVerDiffAns.action, "reload_in_quiz");
  assert.equal(ctSameVerDiffAns.forceReload, true);
  assert.equal(ctSameVerDiffAns.session.draft_choices[0], "A");

  //     - Restored active_session=null -> MUST exit_to_study & clearLocalQuiz!
  const ctNullRestored = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: v3C,
    storedSession: null,
    syncReason: "backup_restore",
  });
  assert.equal(ctNullRestored.action, "exit_to_study");
  assert.equal(ctNullRestored.clearLocalQuiz, true);

  //     - Unsubmitted -> Submitted (or vice versa) toggle via backup_restore -> MUST reload_in_quiz!
  const ctSubmitToggle = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: { session_id: "S-166", session_version: 2, quiz_mode: "mock", mock_submitted: true },
    storedSession: { session_id: "S-166", session_version: 2, quiz_mode: "mock", mock_submitted: false },
    syncReason: "backup_restore",
  });
  assert.equal(ctSubmitToggle.action, "reload_in_quiz");
  assert.equal(ctSubmitToggle.forceReload, true);
  assert.equal(ctSubmitToggle.session.mock_submitted, false);

  //     - Outside quiz tab on backup_restore -> sync_snapshot_only + clearLocalQuiz + invalidate modals (no forced jump)
  const ctOutsideRestore = evaluateCrossTabQuizSync({
    currentTab: "home",
    localSession: v3C,
    storedSession: v1A,
    syncReason: "backup_restore",
  });
  assert.equal(ctOutsideRestore.action, "sync_snapshot_only");
  assert.equal(ctOutsideRestore.clearLocalQuiz, true);
  assert.equal(ctOutsideRestore.invalidateConflictModal, true);

  // 2a. Restore commit OK + post-commit refreshSnapshot fails -> status="restored_refresh_failed",
  //     stale session & pendingRestore ALREADY cleared, and retry refresh does NOT re-run commitRestore!
  let commitCalls = 0;
  let refreshCalls = 0;
  let pending2 = { active_session: v1A };
  let localQuiz2 = { session: v3C };
  let snapSess2 = v3C;

  const resRefreshFail = await executeRestoreCommitFlow({
    commitRestore: async () => {
      commitCalls++;
      return { restored_logs: 10 };
    },
    invalidateLocalState: () => {
      pending2 = null;
      localQuiz2 = null;
      snapSess2 = null;
    },
    refreshAfterCommit: async () => {
      refreshCalls++;
      throw new Error("Transient Post-Commit Read Failure");
    },
  });
  assert.equal(resRefreshFail.status, "restored_refresh_failed");
  assert.equal(resRefreshFail.committed, true);
  assert.equal(commitCalls, 1);
  assert.equal(refreshCalls, 1);
  assert.equal(pending2, null);
  assert.equal(localQuiz2, null);
  assert.equal(snapSess2, null);

  // Simulating user clicking "화면 다시 불러오기" only refreshes snapshot (commitCalls remains strictly 1!)
  refreshCalls++;
  snapSess2 = structuredClone(v1A);
  assert.equal(commitCalls, 1);
  assert.equal(snapSess2.session_version, 1);

  // 2b. Restore commit itself fails -> status="restore_failed", invalidateLocalState NOT called!
  let invalidatedOnFail = false;
  const resCommitFail = await executeRestoreCommitFlow({
    commitRestore: async () => {
      throw new Error("Validation Failed");
    },
    invalidateLocalState: () => {
      invalidatedOnFail = true;
    },
    refreshAfterCommit: async () => {},
  });
  assert.equal(resCommitFail.status, "restore_failed");
  assert.equal(resCommitFail.committed, false);
  assert.equal(invalidatedOnFail, false);
});

test("v1.5.1 Codex §168 Regressions: Pack-delete pre-commit queue drain & stale pruning, Lossless cross-tab sync across busy/read-error/dual-channel dedup", async () => {
  // 1. §168 #1: Pack delete MUST abort & drain pending saves BEFORE deletePackAtomic runs, and prune stale pack/session on refresh failure
  const syncDel = createQuizSyncController();
  const genDel = syncDel.bumpGeneration();
  let releaseDelayedSave;
  const delayedGate = new Promise((r) => { releaseDelayedSave = r; });

  const delayedSaveP = syncDel.enqueue(genDel, async () => {
    await delayedGate;
    return { ok: true, status: "saved" };
  });
  assert.equal(syncDel.hasPendingTasks(), true);

  let hadPendingAtDelete = null;
  let packs = [{ pack_id: "pack-del" }, { pack_id: "pack-keep" }];
  let logs = [{ submit_key: "keep::0", question_id: "Q-KEEP" }];
  let snapActiveSess = { session_id: "S-DEL", session_version: 2 };

  const deleteFlowP = executeRestoreCommitFlow({
    abortPreRestoreQueue: async () => {
      syncDel.markAborted(genDel, "pack_delete");
      await syncDel.flushFor(genDel);
    },
    commitRestore: async () => {
      hadPendingAtDelete = syncDel.hasPendingTasks();
      return { pack_id: "pack-del" };
    },
    invalidateLocalState: () => {
      syncDel.bumpGeneration();
      snapActiveSess = null;
      packs = packs.filter((p) => p.pack_id !== "pack-del");
    },
    refreshAfterCommit: async () => {
      throw new Error("Post-Delete Read Failure");
    },
  });

  releaseDelayedSave();
  const [, delOutcome] = await Promise.all([delayedSaveP, deleteFlowP]);
  assert.equal(hadPendingAtDelete, false);
  assert.equal(delOutcome.status, "restored_refresh_failed");
  assert.equal(snapActiveSess, null);
  assert.deepEqual(packs.map((p) => p.pack_id), ["pack-keep"]);
  assert.equal(logs.length, 1); // Permanent learning logs preserved!

  // 2a. §168 #2: Cross-tab dual-channel deduplication + priority retention across busy & read failure
  const tracker = createCrossTabSyncTracker();
  const firstPing = tracker.recordIncoming("backup_restore", 1798512345678);
  assert.equal(firstPing.accepted, true);
  assert.equal(firstPing.isAuthoritative, true);
  assert.equal(firstPing.effectiveReason, "backup_restore");

  // Duplicate storage event with identical (reason, ts) is deduplicated
  const dupPing = tracker.recordIncoming("backup_restore", 1798512345678);
  assert.equal(dupPing.accepted, false);
  assert.equal(tracker.getPendingReason(), "backup_restore");

  // Lower-priority follow-up ping does NOT overwrite pending authoritative backup_restore!
  const lowPing = tracker.recordIncoming("session_update", 1798512345999);
  assert.equal(lowPing.accepted, true);
  assert.equal(tracker.getPendingReason(), "backup_restore");

  // Pending reason survives busy=true deferral and failed refreshSnapshot() until retry succeeds!
  const v1A = { session_id: "S-168", session_version: 1, draft_choices: { 0: "A" } };
  const v1B = { session_id: "S-168", session_version: 1, draft_choices: { 0: "B" } };
  const decAfterRetry = evaluateCrossTabQuizSync({
    currentTab: "quiz",
    localSession: v1A,
    storedSession: v1B,
    syncReason: tracker.getPendingReason(),
  });
  assert.equal(decAfterRetry.action, "reload_in_quiz");
  assert.equal(decAfterRetry.forceReload, true);
  assert.equal(decAfterRetry.session.draft_choices[0], "B");

  // Non-quiz tab stays on current tab without hijacking navigation
  const decHome = evaluateCrossTabQuizSync({
    currentTab: "home",
    localSession: v1A,
    storedSession: v1B,
    syncReason: tracker.getPendingReason(),
  });
  assert.equal(decHome.action, "sync_snapshot_only");
  assert.equal(decHome.clearLocalQuiz, true);

  tracker.clearPending();
  assert.equal(tracker.hasPendingAuthoritative(), false);

  // 3. §170: Out-of-order A -> B -> A dual-channel delivery (both BC->storage & storage->BC) processes A ONCE!
  const trackerABA = createCrossTabSyncTracker();
  const syncABA = createQuizSyncController();
  const initialGen = syncABA.bumpGeneration();
  let forceReloadCount = 0;
  let abortCount = 0;

  const simulateIncoming = (reason, ts, eventId = null) => {
    const r = trackerABA.recordIncoming(reason, ts, eventId);
    if (!r.accepted) return r;
    if (r.isAuthoritative) {
      syncABA.markAborted(syncABA.getGeneration(), "cross_tab_reset");
      abortCount++;
      syncABA.bumpGeneration();
      forceReloadCount++;
    }
    return r;
  };

  // Direction 1: BroadcastChannel A(restore,1) -> BroadcastChannel B(update,2) -> storage A(restore,1)
  assert.equal(simulateIncoming("backup_restore", 1).accepted, true);
  trackerABA.clearPending();
  assert.equal(simulateIncoming("session_update", 2).accepted, true);
  assert.equal(simulateIncoming("backup_restore", 1).accepted, false); // Duplicate A rejected even after intervening B!
  assert.equal(forceReloadCount, 1);
  assert.equal(abortCount, 1);

  // Direction 2: storage B(update,2) duplicate also rejected; NEW restore at ts=3 accepted normally!
  assert.equal(simulateIncoming("session_update", 2).accepted, false);
  assert.equal(simulateIncoming("backup_restore", 3).accepted, true);
  assert.equal(forceReloadCount, 2);
  assert.equal(abortCount, 2);

  // Read-failure followed by explicit retry (without calling recordIncoming again) still sees pending backup_restore!
  assert.equal(trackerABA.getPendingReason(), "backup_restore");
  trackerABA.clearPending();
  assert.equal(trackerABA.getPendingReason(), "");
  assert.ok(syncABA.getGeneration() > initialGen);
});

test("30. §174 Regression: Blocked last mock question separates exit from submit & PDF print sheet clears on block/cancel/session-change", async () => {
  // 1. §174 #1: Boundary action NEVER routes blocked last mock question into bulk submit
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "mock", mockSubmitted: false, currentBlocked: true }),
    "blocked_exit"
  );
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "mock", mockSubmitted: true, currentBlocked: true }),
    "blocked_exit"
  );
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "instant", mockSubmitted: false, currentBlocked: true }),
    "blocked_exit"
  );
  // Normal (non-blocked) 50th mock question still routes to bulk submit
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "mock", mockSubmitted: false, currentBlocked: false }),
    "bulk_mock_submit"
  );
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "instant", mockSubmitted: false, currentBlocked: false }),
    "instant_finish_check"
  );
  assert.equal(
    resolveQuizNextBoundaryAction({ quizMode: "mock", mockSubmitted: true, currentBlocked: false }),
    "finish_session"
  );

  // Verify app.js wires blocked screen exit controls separately from handleBulkMockSubmit
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  assert.match(appSrc, /resolveQuizNextBoundaryAction\(/);
  assert.match(appSrc, /openBlockedQuizExitFlow\(/);
  assert.match(appSrc, /exitBlockedQuizPreservingProgress\(/);
  assert.match(appSrc, /btn-quiz-blocked-preserve-back/);
  assert.match(appSrc, /btn-quiz-blocked-abandon/);

  // 2. §174 #2: CSS print gate requires body.print-sheet-active AND .print-sheet.is-printing
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/styles/main.css"), "utf-8");
  assert.match(cssSrc, /\.print-sheet\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(cssSrc, /body\.print-sheet-active\s+\.print-sheet\.is-printing\s*\{[\s\S]*?display:\s*block\s*!important;/);

  // 3. §174 #2: createSummaryPrintController full lifecycle with DOM mock
  const makeFakeEl = () => {
    const classes = new Set();
    const attrs = new Map();
    return {
      innerHTML: "",
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    };
  };

  const fakeSheet = makeFakeEl();
  const fakeBody = makeFakeEl();
  let revokedCount = 0;
  let printCount = 0;
  let abortCount = 0;

  const ctrl = createSummaryPrintController({
    getPrintSheetEl: () => fakeSheet,
    getBodyEl: () => fakeBody,
    revokeUrls: () => {
      revokedCount++;
    },
    scheduleTimer: (fn) => {
      fn();
      return 1;
    },
    cancelTimer: () => {},
  });

  const pinnedQ = {
    id: "Q-PIN-1",
    question_type: "mcq",
    stem: "고려 성종 대 최승로의 건의는?",
    answer: { correct_choice_id: "B" },
    explanation: { core: "SECRET_EXPLANATION_TOKEN_174" },
  };

  // 3a. Normal manual PDF export (no active mock) -> renders, authorizes print, then afterprint clears DOM & URLs
  const snapNoMock = { settings: { active_session: null } };
  const sig0 = getActiveSessionPrintSignature(snapNoMock, "kh-advanced");
  const gen1 = ctrl.beginPrepare();
  const html1 = buildSummaryPrintHtml({
    certName: "한국사 심화",
    createdAt: "2026-12-29T11:40:00+09:00",
    pinnedConcepts: [],
    pinnedQuestions: [pinnedQ],
    maskedQuestionIds: new Set(),
  });
  assert.ok(html1.includes("SECRET_EXPLANATION_TOKEN_174"));
  const res1 = await ctrl.activateAndSchedulePrint({
    gen: gen1,
    html: html1,
    isStillAllowed: () => getActiveSessionPrintSignature(snapNoMock, "kh-advanced") === sig0,
    invokePrint: () => {
      printCount++;
      assert.equal(fakeBody.classList.contains("print-sheet-active"), true);
      assert.equal(fakeSheet.classList.contains("is-printing"), true);
      assert.ok(fakeSheet.innerHTML.includes("SECRET_EXPLANATION_TOKEN_174"));
    },
  });
  assert.equal(res1.status, "printed");
  assert.equal(printCount, 1);

  // Print ends / cancels -> afterprint clears DOM, classes & Blob URLs
  ctrl.clear("afterprint");
  assert.equal(fakeSheet.innerHTML, "");
  assert.equal(fakeSheet.classList.contains("is-printing"), false);
  assert.equal(fakeBody.classList.contains("print-sheet-active"), false);
  assert.equal(ctrl.isAuthorizedForPrint(), false);
  assert.ok(revokedCount >= 2);

  // 3b. Even if print sheet had residual HTML and a blocked export or unauthorized beforeprint occurs -> cleared immediately!
  fakeSheet.innerHTML = "<p>STALE_EXPLANATION_LEAK</p>";
  ctrl.clear("export_blocked");
  assert.equal(fakeSheet.innerHTML, "");
  assert.equal(fakeSheet.classList.contains("is-printing"), false);
  assert.equal(fakeBody.classList.contains("print-sheet-active"), false);

  // 3c. Mid-flight session change while waiting for images MUST abort BEFORE window.print() and clear DOM!
  const snapMutable = { settings: { active_session: null } };
  const sigBeforeMedia = getActiveSessionPrintSignature(snapMutable, "kh-advanced");
  const gen2 = ctrl.beginPrepare();
  const res2 = await ctrl.activateAndSchedulePrint({
    gen: gen2,
    html: html1,
    waitForMedia: async () => {
      // Unsubmitted mock exam starts containing Q-PIN-1 while images are decoding!
      snapMutable.settings.active_session = {
        session_id: "MOCK-LIVE-1",
        session_version: 1,
        quiz_mode: "mock",
        mock_submitted: false,
        question_ids: ["Q-PIN-1"],
      };
    },
    isStillAllowed: () =>
      getActiveSessionPrintSignature(snapMutable, "kh-advanced") === sigBeforeMedia,
    invokePrint: () => {
      printCount++;
    },
    onAborted: () => {
      abortCount++;
    },
  });
  assert.equal(res2.status, "aborted");
  assert.equal(res2.stage, "after_media");
  assert.equal(printCount, 1); // window.print NOT called!
  assert.equal(abortCount, 1);
  assert.equal(fakeSheet.innerHTML, "");
  assert.equal(fakeSheet.classList.contains("is-printing"), false);
  assert.equal(fakeBody.classList.contains("print-sheet-active"), false);

  // 3d. Unsubmitted mock retry with 1 pinned concept + 1 masked pinned question prints ONLY concept (0 masked answer/exp)
  const htmlMasked = buildSummaryPrintHtml({
    certName: "한국사 심화",
    createdAt: "2026-12-29T11:42:00+09:00",
    pinnedConcepts: [{ title: "고려 통치 체제", shortSummary: "2성 6부" }],
    pinnedQuestions: [pinnedQ],
    maskedQuestionIds: new Set(["Q-PIN-1"]),
  });
  assert.ok(htmlMasked.includes("고려 통치 체제"));
  assert.ok(!htmlMasked.includes("SECRET_EXPLANATION_TOKEN_174"));
  assert.ok(htmlMasked.includes("진행 중 모의고사 문항 1건 자동 제외"));
});

test("31. v1.6.0 Regressions: SPA History Stack, Part 06 Chapter Split, PDF Print Dedup/Layout/Typography & Settings Labels", () => {
  // 1. SPA History Stack entry structure + zero pushState inside popstate
  const root = buildSpaHistoryEntry({ tab: "home" }, 0);
  const detail = buildSpaHistoryEntry(
    { tab: "concepts", conceptLevel: "detail", partKey: "kh_modern_open", chapterKey: "ch28", enteredViaChapters: true },
    3
  );
  assert.equal(root.studynoteNav, true);
  assert.equal(root.depth, 0);
  assert.equal(detail.depth, 3);
  assert.equal(detail.enteredViaChapters, true);

  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  const popMatch = appSrc.match(/window\.addEventListener\("popstate"[\s\S]*?\}\);/);
  assert.ok(popMatch, "popstate listener must exist");
  assert.ok(!popMatch[0].includes("pushState"), "popstate MUST NOT call pushState (Android Chrome History Intervention)");
  assert.ok(!popMatch[0].includes("syncHistoryGuard"), "legacy syncHistoryGuard must be removed from popstate");
  assert.match(appSrc, /initSpaHistoryRoot\(/);
  assert.match(appSrc, /pushSpaHistory\(/);
  assert.match(appSrc, /applySpaHistoryState\(/);

  // 2. Part 06 sc.chapter fallback splits ch28..ch33 into 6 distinct chapters even without unit_title
  const p06StoredMap = new Map();
  for (let ch = 28; ch <= 33; ch++) {
    for (let s = 1; s <= 2; s++) {
      const cid = `KH-P06-C${ch}-S0${s}`;
      p06StoredMap.set(cid, {
        concept_id: cid,
        exam_id: "kh-advanced",
        unit_id: "kh_modern_open",
        chapter: ch,
        title: `테스트 개념 ${ch}-${s}`,
        status: "verified",
        human_checked: true,
        approved_at: "2026-12-29T11:56:00+09:00",
        body: `기본서 본문 ${ch}-${s}`,
        pitfalls: `기본서 함정 ${ch}-${s}`,
        memory_tip: `기본서 암기팁 ${ch}-${s}`,
      });
    }
  }
  const linkedQ = {
    id: "H-000901",
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: "kh_modern_open",
    question_type: "mcq",
    status: "verified",
    stem: "테스트 문항",
    choices: [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: {
      core: "문항 핵심 해설",
      detail: "문항 중복 본문 — 기본서에 있으면 병합 금지",
      pitfalls: "문항 중복 함정 — 기본서에 있으면 병합 금지",
      memory_tip: "문항 중복 암기팁 — 기본서에 있으면 병합 금지",
      concept_ids: ["KH-P06-C28-S01"],
    },
    verification: { human_checked: true, approved_at: "2026-12-29T11:56:00+09:00" },
    validity: { standard_version: "KH-ADV-2026", law_expiry_type: "no_expiry", review_due_date: "2099-12-31" },
    references: [{ org: "국사편찬위원회", doc_title: "테스트", section_or_page: "1", fact_check_level: "confirmed", rights_status: "own_work" }],
  };
  const catP06 = buildVerifiedConceptCatalog({
    packs: [],
    questions: [linkedQ],
    storedConceptMap: p06StoredMap,
    progressMap: new Map(),
    tombstoneKeys: new Set(),
    tombstoneMeta: { generation: 1, pc_confirmed: true, by_exam: { "kh-advanced": { generation: 1, pc_confirmed: true } } },
    passageMap: new Map(),
    mediaKeys: new Set(),
    targetStandardsByExam: new Map([["kh-advanced", "KH-ADV-2026"]]),
    unitMap: new Map(),
  });
  const chKeys = new Set(catP06.concepts.map((c) => c.chapterCode || c.chapterId));
  assert.equal(chKeys.size, 6, "Part 06 must split into 6 distinct chapters via sc.chapter fallback");

  // 3. No duplication when textbook concept already defines body/pitfalls/memory_tip
  const c28 = catP06.conceptMap.get("KH-P06-C28-S01");
  assert.equal(c28.detail, "기본서 본문 28-1");
  assert.equal(c28.pitfalls, "기본서 함정 28-1");
  assert.equal(c28.memoryTip, "기본서 암기팁 28-1");

  // 4. PDF typography: formatted timestamp, no double numbering, zero space after bold particle, print CSS rules
  assert.equal(formatPrintTimestamp("2026-12-29T13:10:31+09:00"), "2026.12.29 13:10");
  const pdfHtml = buildSummaryPrintHtml({
    certName: "한국사 심화",
    createdAt: "2026-12-29T13:10:31+09:00",
    pinnedConcepts: [
      { title: "22-1. 비변사의 기능 확대", partLabel: "Part 05", printBodyHtml: renderConceptDetailHtml("**비변사**는 **임진왜란**을 거치며 확대") },
      { title: "무번호 개념 제목", partLabel: "Part 01" },
    ],
    pinnedQuestions: [],
  });
  assert.ok(pdfHtml.includes("2026.12.29 13:10"));
  assert.ok(!pdfHtml.includes("2026-12-29T13:10:31+09:00"));
  assert.ok(pdfHtml.includes("<span>22-1. 비변사의 기능 확대</span>"));
  assert.ok(!pdfHtml.includes("1. 22-1."));
  assert.ok(pdfHtml.includes("<span>2. 무번호 개념 제목</span>"));
  assert.ok(pdfHtml.includes('<strong class="theory-key">비변사</strong>는 <strong class="theory-key">임진왜란</strong>을'));

  const cssSrc = fs.readFileSync(path.join(ROOT, "app/styles/main.css"), "utf-8");
  assert.match(cssSrc, /\.ps-item\s*\{[\s\S]*?break-inside:\s*auto;/);
  assert.match(cssSrc, /\.ps-item-head\s*\{[\s\S]*?break-after:\s*avoid;/);
  assert.match(cssSrc, /\.ps-pitfall\s*\{[\s\S]*?break-inside:\s*avoid;/);
  assert.match(cssSrc, /\.ps-tip\s*\{[\s\S]*?break-inside:\s*avoid;/);
  assert.match(cssSrc, /\.print-sheet\s+\.theory-key[\s\S]*?padding:\s*0\s*!important;/);

  // 5. Settings UI developer labels polished & manual PWA update/reload button wired (v1.6.1)
  assert.ok(!appSrc.includes("PC 중지목록 대조"));
  assert.ok(!appSrc.includes("tombstones.json · 누적"));
  assert.match(appSrc, /문항 정정·제외 목록 · 적용/);
  assert.match(appSrc, /id="btn-app-check-update"/);
  assert.match(appSrc, /업데이트 확인 · 새로고침/);
  assert.match(appSrc, /window\.location\.reload\(\)/);
});

test("32. v1.6.2 Regressions: CA1 Enriched 7-Field Rendering, XSS Safety, 60-Question Mock Exam Subject-Fail & Backup Integrity", () => {
  // 1. CA1 canonical parts & collection chips
  assert.equal(CA1_CANONICAL_PARTS.length, 3);
  assert.equal(CA1_MOCK_EXAM_CONFIG.totalQuestions, 60);
  const ca1Cols = getExamConceptCollections("ca1-written").map(([k]) => k);
  assert.deepEqual(ca1Cols, ["all", "syntax", "table", "trap", "memory", "favorite"]);

  // 2. All 7 CA1 enriched fields render cleanly & escape XSS, while KH concepts return empty strings
  const ca1Concept = {
    conceptId: "CA1-P02-C12-S01",
    examId: "ca1-written",
    revision2027Tag: "2027 개정 <script>alert(1)</script>",
    exam1LineNote: "참조 연산자 **공백=교집합**, 쉼표=합집합",
    coverageTopics: ["참조 연산자", "연산자 우선순위"],
    syntaxAndShortcuts: [{ label: "절대 참조 토글", code: "F4 (`$A$1`) <img onerror=1>" }],
    practicalUiFlow: "[수식] → [수식 분석] → [수식 계산]",
    trapPatterns: [{ correctRule: "단항 음수가 거듭제곱보다 우선", wrongTwist: "오답: -3^2 = -9" }],
    cbtNewTypePoints: ["=-2^2 vs =0-2^2 비교 계산"],
  };
  const hMeta = renderCa1HeaderMetaHtml(ca1Concept);
  const hTools = renderCa1PracticeToolsHtml(ca1Concept);
  const hTrap = renderCa1TrapAndCbtHtml(ca1Concept);
  assert.ok(hMeta.includes("ca1-rev-badge") && hMeta.includes("ca1-topic-chip") && hMeta.includes("시험장 1줄 요약"));
  assert.ok(!hMeta.includes("<script>"));
  assert.ok(hTools.includes("절대 참조 토글") && hTools.includes("실무 메뉴 · UI 조작 흐름"));
  assert.ok(!hTools.includes("<img"));
  assert.ok(hTrap.includes("오답 함정 대비 패턴") && hTrap.includes("상설 CBT 실전 출제 포인트"));

  // Non-CA1 concepts without enriched fields produce empty HTML (zero impact on KH-Advanced)
  assert.equal(renderCa1HeaderMetaHtml({ conceptId: "KH-P01-C01-S01" }), "");
  assert.equal(renderCa1PracticeToolsHtml({ conceptId: "KH-P01-C01-S01" }), "");
  assert.equal(renderCa1TrapAndCbtHtml({ conceptId: "KH-P01-C01-S01" }), "");

  // 3. CA1 60-question mock exam builder: blocks when any subject < 20 valid 4-choice MCQs
  const makeCa1Q = (idx, unitId) => ({
    id: `CA-${String(idx).padStart(6, "0")}`,
    revision: 1,
    exam_id: "ca1-written",
    unit_id: unitId,
    question_type: "mcq",
    status: "verified",
    stem: `문항 ${idx}`,
    choices: [
      { id: "A", text: "선지 A" },
      { id: "B", text: "선지 B" },
      { id: "C", text: "선지 C" },
      { id: "D", text: "선지 D" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
  });

  assert.equal(isValidFourChoiceMcq(makeCa1Q(1, "ca1_computer")), true);
  assert.equal(isValidFiveChoiceMcq(makeCa1Q(1, "ca1_computer")), false);

  const shortPool = [];
  for (let i = 1; i <= 25; i++) shortPool.push(makeCa1Q(i, "ca1_computer"));
  for (let i = 26; i <= 50; i++) shortPool.push(makeCa1Q(i, "ca1_spreadsheet"));
  for (let i = 51; i <= 69; i++) shortPool.push(makeCa1Q(i, "ca1_database")); // only 19!
  const blockedBuild = buildRealisticMockExam(shortPool, { examId: "ca1-written", targetCount: 60 });
  assert.equal(blockedBuild.ok, false);
  assert.equal(blockedBuild.code, "INSUFFICIENT_SUBJECT_QUESTIONS");

  // Full pool (25 per subject = 75): builds exact 60Q (20 per subject, 5 pts each = 300 pts)
  const fullPool = [...shortPool, makeCa1Q(70, "ca1_database"), makeCa1Q(71, "ca1_database")];
  const built = buildRealisticMockExam(fullPool, { examId: "ca1-written", targetCount: 60, rng: () => 0.42 });
  assert.equal(built.ok, true);
  assert.equal(built.isFullCa1Sixty, true);
  assert.equal(built.questions.length, 60);
  assert.equal(built.totalPoints, 300);
  assert.equal(built.partCounts.ca1_computer, 20);
  assert.equal(built.partCounts.ca1_spreadsheet, 20);
  assert.equal(built.partCounts.ca1_database, 20);
  assert.equal(validateMockPointMap(built.questionIds, built.pointMap, "ca1-written").ok, true);

  // Tampered point map rejected for CA1
  const badPts = { ...built.pointMap, [built.questionIds[0]]: 10 };
  assert.equal(validateMockPointMap(built.questionIds, badPts, "ca1-written").ok, false);

  // 4. CA1 grading rules: PASS (avg >= 60 & all >= 40), SUBJECT FAIL (avg >= 60 but one < 40), AVG FAIL (all >= 40 but avg < 60)
  // Case A: 12/20 (60), 12/20 (60), 12/20 (60) => avg 60, PASS
  const ansPass = {};
  for (let i = 0; i < 60; i++) ansPass[i] = (i % 20) < 12 ? "A" : "B";
  const gPass = gradeRealisticMockExam(built.questions, built.pointMap, ansPass, "ca1-written");
  assert.equal(gPass.passed, true);
  assert.equal(gPass.grade, "합격");
  assert.equal(gPass.averageScore, 60);
  assert.equal(gPass.hasSubjectFail, false);

  // Case B: 20/20 (100), 20/20 (100), 7/20 (35) => total 235, avg 78.3, SUBJECT FAIL (과락!)
  const ansFailSubj = {};
  for (let i = 0; i < 60; i++) {
    if (i < 40) ansFailSubj[i] = "A";
    else ansFailSubj[i] = (i - 40) < 7 ? "A" : "B";
  }
  const gFailSubj = gradeRealisticMockExam(built.questions, built.pointMap, ansFailSubj, "ca1-written");
  assert.equal(gFailSubj.passed, false);
  assert.equal(gFailSubj.grade, "불합격 (과락)");
  assert.equal(gFailSubj.averageScore, 78.3);
  assert.equal(gFailSubj.hasSubjectFail, true);
  assert.equal(gFailSubj.failedSubjects.length, 1);
  assert.equal(gFailSubj.failedSubjects[0].unit_id, "ca1_database");
  assert.equal(gFailSubj.partBreakdown[2].subjectFailed, true);

  // Case C: 11/20 (55), 11/20 (55), 12/20 (60) => total 170, avg 56.7, all >= 40, AVG FAIL
  const ansFailAvg = {};
  for (let i = 0; i < 60; i++) {
    const pos = i % 20;
    const lim = i >= 40 ? 12 : 11;
    ansFailAvg[i] = pos < lim ? "A" : "B";
  }
  const gFailAvg = gradeRealisticMockExam(built.questions, built.pointMap, ansFailAvg, "ca1-written");
  assert.equal(gFailAvg.passed, false);
  assert.equal(gFailAvg.grade, "불합격");
  assert.equal(gFailAvg.hasSubjectFail, false);
  assert.equal(gFailAvg.averageScore, 56.7);

  // 5. Backup active_session validation for submitted & unsubmitted CA1 mock exam (Codex v1.6.2 D01~D07)
  const qRevs = Object.fromEntries(built.questions.map((q) => [q.id, q.revision]));
  const builtSummary = buildMockSummaryFromGraded(gFailSubj);
  assert.equal(builtSummary.averageScore, 78.3);
  assert.equal(builtSummary.hasSubjectFail, true);
  assert.equal(builtSummary.failedSubjects.length, 1);

  const validCa1Sess = {
    session_id: "sess-ca1-1",
    version: 1,
    exam_id: "ca1-written",
    quiz_mode: "mock",
    title: "실전 모의고사",
    short_label: "실전 모의고사",
    question_ids: built.questionIds,
    question_revisions: qRevs,
    point_map: built.pointMap,
    total_points: 300,
    current_index: 59,
    mock_answers: ansFailSubj,
    results: gFailSubj.results,
    mock_submitted: true,
    mock_summary: builtSummary,
    started_at: "2026-12-30T18:20:00+09:00",
    updated_at: "2026-12-30T18:25:00+09:00",
  };
  const qMap = new Map(built.questions.map((q) => [q.id, q]));
  const okAssess = assessActiveSessionRestore(validCa1Sess, { questionsMap: qMap });
  assert.equal(okAssess.status, "ok");
  // D01/D02: rebuiltMockSummary preserves averageScore, hasSubjectFail, failedSubjects
  assert.equal(okAssess.rebuiltMockSummary.averageScore, 78.3);
  assert.equal(okAssess.rebuiltMockSummary.hasSubjectFail, true);
  assert.equal(okAssess.rebuiltMockSummary.failedSubjects.length, 1);
  assert.equal(okAssess.rebuiltMockSummary.failedSubjects[0].unit_id, "ca1_database");

  // D03: Forging 과락 -> 합격, hasSubjectFail=false, failedSubjects=[], subjectFailed=false, or dropping partBreakdown + forging averageScore=100 MUST all be rejected!
  assert.equal(
    assessActiveSessionRestore(
      { ...validCa1Sess, mock_summary: { ...builtSummary, grade: "합격", passed: true } },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );
  assert.equal(
    assessActiveSessionRestore(
      { ...validCa1Sess, mock_summary: { ...builtSummary, hasSubjectFail: false } },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );
  assert.equal(
    assessActiveSessionRestore(
      { ...validCa1Sess, mock_summary: { ...builtSummary, failedSubjects: [] } },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );
  assert.equal(
    assessActiveSessionRestore(
      {
        ...validCa1Sess,
        mock_summary: {
          ...builtSummary,
          partBreakdown: builtSummary.partBreakdown.map((r) => ({ ...r, subjectFailed: false })),
        },
      },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );
  const { partBreakdown: _omitPb, ...summaryNoPb } = builtSummary;
  assert.equal(
    assessActiveSessionRestore(
      { ...validCa1Sess, mock_summary: { ...summaryNoPb, averageScore: 100 } },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );

  // D04: Unsubmitted & submitted CA1 mock with imbalanced subject distribution (19/20/21) rejected both on restore and grading
  const imbalancedQs = [...built.questions];
  imbalancedQs[0] = { ...imbalancedQs[0], unit_id: "ca1_database" }; // 19 computer, 20 spreadsheet, 21 database
  assert.equal(validateCa1SubjectDistribution(imbalancedQs).ok, false);
  assert.throws(
    () => gradeRealisticMockExam(imbalancedQs, built.pointMap, ansFailSubj, "ca1-written"),
    /INVALID_SUBJECT_DISTRIBUTION|3개 과목 각 20문항/
  );
  const imbMap = new Map(imbalancedQs.map((q) => [q.id, q]));
  const unsubImbSess = {
    session_id: "sess-ca1-unsub",
    version: 1,
    exam_id: "ca1-written",
    quiz_mode: "mock",
    title: "실전 모의고사",
    short_label: "실전 모의고사",
    question_ids: built.questionIds,
    question_revisions: qRevs,
    point_map: built.pointMap,
    total_points: 300,
    current_index: 0,
    mock_answers: {},
    results: {},
    mock_submitted: false,
    started_at: "2026-12-30T18:20:00+09:00",
    updated_at: "2026-12-30T18:21:00+09:00",
  };
  assert.equal(assessActiveSessionRestore(unsubImbSess, { questionsMap: imbMap }).status, "invalid");
  assert.equal(assessActiveSessionRestore(unsubImbSess, { questionsMap: qMap }).status, "ok");

  // D05: partBreakdown containing null returns clean status="invalid" (never throws TypeError)
  const nullPbAssess = assessActiveSessionRestore(
    { ...validCa1Sess, mock_summary: { ...builtSummary, partBreakdown: [null, builtSummary.partBreakdown[1], builtSummary.partBreakdown[2]] } },
    { questionsMap: qMap }
  );
  assert.equal(nullPbAssess.status, "invalid");

  // D06: Tampered total_points (300 -> 999) rejected
  assert.equal(
    assessActiveSessionRestore({ ...validCa1Sess, total_points: 999 }, { questionsMap: qMap }).status,
    "invalid"
  );

  // 6. Manual summary PDF outputs ALL 7 CA1 enriched fields with XSS escaping
  const ca1PdfHtml = buildSummaryPrintHtml({
    certName: "컴활 1급 필기",
    createdAt: "2026-12-30T18:25:00+09:00",
    pinnedConcepts: [{ ...ca1Concept, title: "12-1. 참조 연산자", partLabel: "2과목" }],
    pinnedQuestions: [],
  });
  assert.ok(ca1PdfHtml.includes("개정 기준"));
  assert.ok(ca1PdfHtml.includes("출제기준 항목") && ca1PdfHtml.includes("참조 연산자"));
  assert.ok(ca1PdfHtml.includes("시험장 1줄 요약"));
  assert.ok(ca1PdfHtml.includes("절대 참조 토글"));
  assert.ok(ca1PdfHtml.includes("실무 메뉴 흐름"));
  assert.ok(ca1PdfHtml.includes("정설:") && ca1PdfHtml.includes("함정:"));
  assert.ok(ca1PdfHtml.includes("CBT 포인트:"));
  assert.ok(!ca1PdfHtml.includes("<script>") && !ca1PdfHtml.includes("<img"));
});

test("33. v1.6.3 Regressions: Cert Switch History Rewind, Tier-1 Dynamic Cert Background & Chapter Sub-Concept Selector", () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/styles/main.css"), "utf-8");
  const swSrc = fs.readFileSync(path.join(ROOT, "app/sw.js"), "utf-8");

  // 1. Cert switch & modal close cleanly rewind SPA history depth (no back-button accumulation)
  assert.match(appSrc, /function rewindSpaHistoryToDepth\(/);
  assert.match(appSrc, /closeModal\("cert-sheet-modal",\s*\{\s*skipHistoryRewind:\s*true\s*\}\)/);
  assert.match(appSrc, /rewindSpaHistoryToRoot\(\)/);
  assert.match(appSrc, /state\.pendingHistoryReplace/);

  // 2. Tier-1 (6% light / 9% dark) cert-scoped global background color & dynamic meta theme-color
  assert.match(cssSrc, /--bg:\s*color-mix\(in srgb,\s*var\(--cert-accent\)\s*6%,\s*#F7F5F0\)/);
  assert.match(cssSrc, /--bg:\s*color-mix\(in srgb,\s*var\(--cert-accent\)\s*9%,\s*#161513\)/);
  assert.match(appSrc, /function mixHexColor\(/);

  // 3. Chapter sub-concept selector (카드별 보기 / N개 한눈에 보기) & card grid
  assert.match(appSrc, /data-sub-view-mode="card"/);
  assert.match(appSrc, /data-sub-view-mode="all"/);
  assert.match(appSrc, /data-select-sub=/);
  assert.match(appSrc, /id="btn-sub-prev"/);
  assert.match(appSrc, /id="btn-sub-next"/);
  assert.match(cssSrc, /\.chapter-sub-grid\s*\{/);

  // 4. Service Worker cache version bumped (v1.6.3 -> v1.7.x+)
  assert.match(swSrc, /v1\.(6\.3|7\.\d+)-/);
});

test("34. v1.7.0 Phase 2 Regressions: Official Past Round Exam, HP vs UPH Policy, Subject Filter, Attempt Idempotency, Spoiler Shield & Backup Compatibility", async () => {
  const makeOfficialPastQ = (round, num, pt, unitId = "kh_goryeo", packId = `kh-past-r${String(round).padStart(3, "0")}`) => ({
    id: `HP-${String(round).padStart(3, "0")}${String(num).padStart(3, "0")}`,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: unitId,
    question_type: "mcq",
    source_type: "official_past",
    status: "verified",
    _pack_id: packId,
    _pack_version: "1.0.0",
    past_exam: {
      exam_round: round,
      question_number: num,
      exam_level: "심화",
      exam_date: round === 80 ? "2026-10-17" : "2026-11-28",
      points: pt,
    },
    stem: `제${round}회 ${num}번 밑줄 그은 <u>이 왕</u>의 업적은?`,
    stimulus_box: "<u>왕</u>이 노비안검법을 시행하였다.",
    choices: [
      { id: "A", text: "선지 1" },
      { id: "B", text: "선지 2" },
      { id: "C", text: "선지 3" },
      { id: "D", text: "선지 4" },
      { id: "E", text: "선지 5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: { core: "광종의 업적", concept_ids: ["KH-P03-C10-S02"] },
    references: [{ ref_id: "R1", org: "국사편찬위원회", doc_title: "기출", rights_status: "verified_license", fact_check_level: "confirmed" }],
    validity: { standard_version: "KH-ADV-2026", law_expiry_type: "no_expiry", review_due_date: "2027-12-31" },
    verification: { human_checked: true, approved_at: "2026-12-31T00:00:00+09:00" },
  });

  const makeManualUphQ = (round, num, unitId = "kh_goryeo") => ({
    ...makeOfficialPastQ(round, num, 2, unitId, "user-past-kh-advanced"),
    id: `UPH-${String(round).padStart(3, "0")}${String(num).padStart(3, "0")}`,
  });

  // 1. Official Round 80 complete (50 HP, non-10/30/10 real KCCI points summing to 100: 1×1pt + 48×2pt + 1×3pt = 100)
  //    + duplicate UPH on Q01 -> MUST run strictly on 50 HP while preserving UPH
  const r80Questions = [];
  for (let n = 1; n <= 50; n++) {
    const pt = n === 1 ? 1 : n === 50 ? 3 : 2;
    const uid = KH_CANONICAL_PARTS[(n - 1) % 9].unit_id;
    r80Questions.push(makeOfficialPastQ(80, n, pt, uid));
  }
  const r80DupUph = makeManualUphQ(80, 1, "kh_prehistory");

  // 2. Partial Round 81: 49 HP (missing Q50) + 1 manual UPH on Q50 -> MUST BLOCK full official exam!
  const r81Questions = [];
  for (let n = 1; n <= 49; n++) {
    r81Questions.push(makeOfficialPastQ(81, n, 2, "kh_ancient"));
  }
  const r81ManualFill = makeManualUphQ(81, 50, "kh_ancient");

  const snap = {
    questions: [...r80Questions, r80DupUph, ...r81Questions, r81ManualFill],
    progressMap: new Map(),
    tombstoneKeys: new Set(),
    passageMap: new Map(),
    mediaKeys: new Set(),
    tombstoneMeta: { generation: 0, pc_confirmed: true, by_exam: {} },
    targetStandardsByExam: { "kh-advanced": "KH-ADV-2026" },
    settings: { past_exam_records: {} },
  };

  assert.equal(isOfficialPastPackQuestion(r80Questions[0], "kh-advanced"), true);
  assert.equal(isOfficialPastPackQuestion(r80DupUph, "kh-advanced"), false);

  const catalog = buildOfficialPastRoundCatalog(snap, "kh-advanced", "2026-12-31");
  assert.equal(catalog.length, 2);
  // Newest round first (81 -> 80)
  assert.equal(catalog[0].examRound, 81);
  assert.equal(catalog[1].examRound, 80);

  // R81 (49 HP + 1 UPH) MUST BE BLOCKED from full official exam
  assert.equal(catalog[0].canStartOfficialExam, false);
  assert.match(catalog[0].blockReason, /49\/50/);
  assert.equal(catalog[0].manualCount, 1);

  // R80 (50 HP + duplicate UPH) MUST SUCCEED on strictly 50 HP
  assert.equal(catalog[1].canStartOfficialExam, true);
  assert.equal(catalog[1].officialQuestions.length, 50);
  assert.equal(catalog[1].officialQuestions[0].id, "HP-080001");
  assert.equal(catalog[1].officialQuestions[49].id, "HP-080050");
  assert.equal(catalog[1].manualCount, 1);

  // 3. validatePastExamPointMap accepts real KCCI 1/2/3 distribution summing to 100 and rejects != 100
  const r80Ids = r80Questions.map((q) => q.id);
  const r80PtMap = Object.fromEntries(r80Questions.map((q) => [q.id, q.past_exam.points]));
  assert.equal(validatePastExamPointMap(r80Ids, r80PtMap, "kh-advanced").ok, true);
  assert.equal(validatePastExamPointMap(r80Ids, { ...r80PtMap, "HP-080001": 2 }, "kh-advanced").ok, false);
  assert.equal(validatePastExamPointMap(r80Ids, { ...r80PtMap, "HP-080001": 4 }, "kh-advanced").ok, false);

  // 4. Subject Quiz Pool filters: all / self / official_past + multi-round + HP/UPH dedup + 0-question case
  const selfQs = [
    { ...makeOfficialPastQ(80, 1, 2, "kh_goryeo", "kh-advanced-final"), id: "H-000001", source_type: "original_theory", past_exam: null },
    { ...makeOfficialPastQ(80, 2, 2, "kh_joseon_late", "kh-advanced-final"), id: "H-000002", source_type: "original_theory", past_exam: null },
  ];
  const combinedEligible = [...selfQs, ...r80Questions, r80DupUph, ...r81Questions, r81ManualFill];
  // Duplicate UPH on R80 Q01 is deduped out, while non-duplicate UPH on R81 Q50 remains in practice pool
  assert.equal(filterSubjectQuizPool(combinedEligible, { examId: "kh-advanced", sourceFilter: "self" }).length, 2);
  assert.equal(filterSubjectQuizPool(combinedEligible, { examId: "kh-advanced", sourceFilter: "official_past" }).length, 100);
  assert.equal(
    filterSubjectQuizPool(combinedEligible, { examId: "kh-advanced", sourceFilter: "official_past", selectedRounds: [80] }).length,
    50
  );
  assert.equal(
    filterSubjectQuizPool(combinedEligible, { examId: "kh-advanced", sourceFilter: "all", selectedRounds: [80] }).length,
    52
  );
  assert.equal(
    filterSubjectQuizPool(combinedEligible, { examId: "kh-advanced", sourceFilter: "official_past", selectedRounds: [81], selectedUnitId: "kh_modern_open" }).length,
    0
  );

  // 5. Existing Realistic Mock Exam strictly excludes official_past questions (R80-D28 §3-4)
  const mockAttemptOnPastOnly = buildRealisticMockExam(r80Questions, { examId: "kh-advanced" });
  assert.equal(mockAttemptOnPastOnly.ok, false);
  assert.equal(mockAttemptOnPastOnly.available, 0);

  // 6. Grade cutoffs: 59 / 60 / 69 / 70 / 79 / 80 / 100
  assert.equal(evaluateKhGrade(59).grade, "불합격");
  assert.equal(evaluateKhGrade(60).grade, "3급");
  assert.equal(evaluateKhGrade(69).grade, "3급");
  assert.equal(evaluateKhGrade(70).grade, "2급");
  assert.equal(evaluateKhGrade(79).grade, "2급");
  assert.equal(evaluateKhGrade(80).grade, "1급");
  assert.equal(evaluateKhGrade(100).grade, "1급");

  // 7. mergePastExamRecord tracks best/latest/attempts AND blocks duplicate attempt_id
  const m1 = mergePastExamRecord({}, {
    examId: "kh-advanced",
    examRound: 80,
    examDate: "2026-10-17",
    attemptId: "att-1",
    score: 74,
    grade: "2급",
    submittedAt: "2026-12-31T08:00:00+09:00",
    wrongQuestionIds: ["HP-080016"],
  });
  assert.equal(m1.duplicate, false);
  assert.equal(m1.record.best_score, 74);
  assert.equal(m1.record.attempt_count, 1);

  const mDup = mergePastExamRecord(m1.records, {
    examId: "kh-advanced",
    examRound: 80,
    attemptId: "att-1",
    score: 90,
    grade: "1급",
    submittedAt: "2026-12-31T08:01:00+09:00",
  });
  assert.equal(mDup.duplicate, true);
  assert.equal(mDup.record.attempt_count, 1);

  const m2 = mergePastExamRecord(m1.records, {
    examId: "kh-advanced",
    examRound: 80,
    attemptId: "att-2",
    score: 86,
    grade: "1급",
    submittedAt: "2026-12-31T08:10:00+09:00",
    wrongQuestionIds: [],
  });
  assert.equal(m2.duplicate, false);
  assert.equal(m2.record.best_score, 86);
  assert.equal(m2.record.best_grade, "1급");
  assert.equal(m2.record.attempt_count, 2);

  // 8. Spoiler masking for unsubmitted past_exam + Safe <u> XSS guard + Photo-choice media split
  assert.equal(isBulkQuizMode("past_exam"), true);
  const maskedOpen = getMaskedActiveMockQuestionIds({
    settings: { active_session: { quiz_mode: "past_exam", mock_submitted: false, question_ids: ["HP-080001"] } },
  });
  assert.equal(maskedOpen.has("HP-080001"), true);
  const maskedDone = getMaskedActiveMockQuestionIds({
    settings: { active_session: { quiz_mode: "past_exam", mock_submitted: true, question_ids: ["HP-080001"] } },
  });
  assert.equal(maskedDone.size, 0);

  const safeU = renderSafeUnderlineHtml(`<u>왕</u> <u onclick="alert(1)">bad</u> <script>x()</script>`);
  assert.ok(safeU.includes("<u>왕</u>"));
  assert.ok(!safeU.includes("<script>"));
  assert.ok(!safeU.includes("<u onclick"));

  const splitRes = splitPastExamMedia([
    { path: "assets/kh_past_080_q03_01.png", alt: "제80회 3번 제시 자료" },
    { path: "assets/kh_past_080_q03_02.png", alt: "제80회 3번 선택지 사진" },
  ]);
  assert.equal(splitRes.stimulusMedia.length, 1);
  assert.equal(splitRes.choiceGridMedia.length, 1);

  // 9. Backup compatibility: v1.7.0 backup with past_exam_records + submitted past_exam active_session validates cleanly,
  //    AND tampered past_exam_records is rejected!
  const ansAllA = Object.fromEntries(r80Questions.map((_, i) => [i, "A"]));
  const gradedR80 = gradeRealisticMockExam(r80Questions, r80PtMap, ansAllA, "kh-advanced", "past_exam");
  const pastSess = {
    session_id: "PAST-SESS-80",
    session_version: 2,
    quiz_mode: "past_exam",
    exam_id: "kh-advanced",
    exam_round: 80,
    attempt_id: "att-2",
    question_ids: r80Ids,
    question_revisions: Object.fromEntries(r80Ids.map((id) => [id, 1])),
    point_map: r80PtMap,
    total_points: 100,
    current_index: 0,
    mock_answers: ansAllA,
    mock_submitted: true,
    results: gradedR80.results,
    mock_summary: buildMockSummaryFromGraded(gradedR80),
  };
  const qMapR80 = new Map(r80Questions.map((q) => [q.id, q]));
  assert.equal(assessActiveSessionRestore(pastSess, { questionsMap: qMapR80 }).status, "ok");

  const snapForBackup = {
    packs: [{ pack_id: "kh-past-r080", pack_version: "1.0.0", title: "제80회 공식 기출" }],
    questions: r80Questions,
    tombstones: [],
    tombstoneMeta: { generation: 0, by_exam: {} },
    progressList: [],
    logs: [],
    settings: {
      ui_prefs: { fontScale: 2, theme: "light", selectedExam: "kh-advanced" },
      active_session: pastSess,
      past_exam_records: m2.records,
    },
  };
  const backupObj = await buildBackupJson(snapForBackup);
  const vRes = await validateBackupPayload(JSON.stringify(backupObj), snapForBackup);
  assert.equal(vRes.valid, true, vRes.error || "");

  // Tampered past_exam_records score (>100) MUST fail validation
  const badBackup = structuredClone(backupObj);
  badBackup.past_exam_records["kh-advanced"]["80"].best_score = 105;
  const badRes = await validateBackupPayload(JSON.stringify(badBackup), snapForBackup);
  assert.equal(badRes.valid, false);

  // 10. Heritage 2-column card grid CSS & v1.7.x SW version check
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/styles/main.css"), "utf-8");
  const swSrc = fs.readFileSync(path.join(ROOT, "app/sw.js"), "utf-8");
  assert.match(cssSrc, /\.heritage-media-grid\s*\{/);
  assert.match(cssSrc, /\.past-round-card\s*\{/);
  assert.match(swSrc, /v1\.7\.\d+-/);
});

test("35. v1.7.0 Codex APP-D01~D10 Regressions: Past Session Integrity, Attempt ID, Records Validation, Active Pack Parity, Choice Order & Spoiler Shields", async () => {
  const makeHpQ = (round, num, pt, opts = {}) => ({
    id: `HP-${String(round).padStart(3, "0")}${String(num).padStart(3, "0")}`,
    revision: 1,
    exam_id: "kh-advanced",
    unit_id: KH_CANONICAL_PARTS[(num - 1) % 9].unit_id,
    question_type: "mcq",
    source_type: "official_past",
    status: "verified",
    _pack_id: opts.packId || `kh-past-r${String(round).padStart(3, "0")}`,
    _pack_version: "1.0.0",
    past_exam: {
      exam_round: round,
      question_number: num,
      exam_level: "심화",
      exam_date: opts.examDate || "2026-10-17",
      points: pt,
    },
    stem: `제${round}회 ${num}번 <u>밑줄</u> 발문`,
    stimulus_box: "<u>사료</u> 본문",
    choices: opts.choices || [
      { id: "A", text: "1" },
      { id: "B", text: "2" },
      { id: "C", text: "3" },
      { id: "D", text: "4" },
      { id: "E", text: "5" },
    ],
    answer: { grading_mode: "auto_mcq", correct_choice_id: "A" },
    explanation: { core: "해설", concept_ids: ["KH-P03-C10-S02"] },
    references: [{ ref_id: "R1", org: "국사편찬위원회", doc_title: "기출", rights_status: "verified_license", fact_check_level: "confirmed" }],
    validity: { standard_version: "KH-ADV-2026", law_expiry_type: "no_expiry", review_due_date: "2027-12-31" },
    verification: { human_checked: true, approved_at: "2026-12-31T00:00:00+09:00" },
  });

  const r80 = Array.from({ length: 50 }, (_, i) => makeHpQ(80, i + 1, i === 0 ? 1 : i === 49 ? 3 : 2));
  const r80Ids = r80.map((q) => q.id);
  const r80Revs = Object.fromEntries(r80Ids.map((id) => [id, 1]));
  const r80Pts = Object.fromEntries(r80.map((q) => [q.id, q.past_exam.points]));
  const qMap = new Map(r80.map((q) => [q.id, q]));
  const activeSet = new Set(["kh-past-r080"]);

  const baseUnsubmittedPast = {
    session_id: "S-R80",
    session_version: 1,
    quiz_mode: "past_exam",
    exam_id: "kh-advanced",
    exam_round: 80,
    attempt_id: "att-r80-1",
    question_ids: r80Ids,
    question_revisions: r80Revs,
    point_map: r80Pts,
    total_points: 100,
    current_index: 0,
    mock_answers: {},
    mock_submitted: false,
    results: {},
    mock_summary: null,
  };

  // Positive control passes
  assert.equal(
    assessActiveSessionRestore(baseUnsubmittedPast, { questionsMap: qMap, activePackIds: activeSet }).status,
    "ok"
  );
  assert.equal(
    validateOfficialPastSessionQuestions(r80, { examId: "kh-advanced", examRound: 80, pointMap: r80Pts, activePackIds: activeSet }).ok,
    true
  );

  // APP-D01 (1): Round tampered 80 -> 81 MUST be rejected
  assert.equal(
    assessActiveSessionRestore({ ...baseUnsubmittedPast, exam_round: 81 }, { questionsMap: qMap, activePackIds: activeSet }).status,
    "invalid"
  );

  // APP-D01 (2): Reversed question order Q50..Q01 MUST be rejected
  assert.equal(
    assessActiveSessionRestore(
      { ...baseUnsubmittedPast, question_ids: [...r80Ids].reverse() },
      { questionsMap: qMap, activePackIds: activeSet }
    ).status,
    "invalid"
  );

  // APP-D01 (3): Swapped points (Q01: 1->3, Q50: 3->1, sum still 100) MUST be rejected
  const swappedPts = { ...r80Pts, "HP-080001": 3, "HP-080050": 1 };
  assert.equal(
    assessActiveSessionRestore(
      { ...baseUnsubmittedPast, point_map: swappedPts },
      { questionsMap: qMap, activePackIds: activeSet }
    ).status,
    "invalid"
  );
  assert.equal(
    validateOfficialPastSessionQuestions(r80, { examId: "kh-advanced", examRound: 80, pointMap: swappedPts }).code,
    "PAST_POINT_MISMATCH"
  );

  // APP-D01 (4): Replacing Q01 with UPH-080001 or H-000001 MUST be rejected
  const uphQ1 = { ...r80[0], id: "UPH-080001", _pack_id: "user-past-kh-advanced" };
  const selfQ1 = { ...r80[0], id: "H-000001", source_type: "original_theory", past_exam: null, _pack_id: "kh-advanced-final" };
  for (const badQ of [uphQ1, selfQ1]) {
    const modIds = [badQ.id, ...r80Ids.slice(1)];
    const modRevs = { ...r80Revs, [badQ.id]: 1 };
    delete modRevs["HP-080001"];
    const modPts = { ...r80Pts, [badQ.id]: 1 };
    delete modPts["HP-080001"];
    const modMap = new Map(qMap);
    modMap.set(badQ.id, badQ);
    assert.equal(
      assessActiveSessionRestore(
        { ...baseUnsubmittedPast, question_ids: modIds, question_revisions: modRevs, point_map: modPts },
        { questionsMap: modMap }
      ).status,
      "invalid"
    );
  }

  // APP-D01 (5): Custom self-made mock (quiz_mode: "mock") containing official_past MUST be rejected
  const mockPts10_30_10 = Object.fromEntries(
    r80Ids.map((id, i) => [id, i < 10 ? 1 : i < 40 ? 2 : 3])
  );
  assert.equal(
    assessActiveSessionRestore(
      {
        session_id: "M-BAD",
        session_version: 1,
        quiz_mode: "mock",
        exam_id: "kh-advanced",
        question_ids: r80Ids,
        question_revisions: r80Revs,
        point_map: mockPts10_30_10,
        total_points: 100,
        current_index: 0,
        mock_answers: {},
        mock_submitted: false,
        results: {},
        mock_summary: null,
      },
      { questionsMap: qMap }
    ).status,
    "invalid"
  );

  // APP-D02: Omitting attempt_id on past_exam session MUST be rejected
  const noAttemptSess = { ...baseUnsubmittedPast };
  delete noAttemptSess.attempt_id;
  assert.equal(
    assessActiveSessionRestore(noAttemptSess, { questionsMap: qMap, activePackIds: activeSet }).status,
    "invalid"
  );

  // APP-D03: Strict past_exam_records validation (6 tampered cases rejected, valid uninstalled round preserved)
  const validRec = {
    exam_round: 77,
    exam_date: "2026-02-07",
    best_score: 84,
    best_grade: "1급",
    latest_score: 76,
    latest_grade: "2급",
    latest_attempt_id: "att-77-2",
    latest_submitted_at: "2026-12-31T09:00:00+09:00",
    attempt_count: 2,
    completed_attempt_ids: ["att-77-1", "att-77-2"],
    latest_wrong_question_ids: ["HP-077005", "HP-077049"],
  };
  const baseSnapForRec = {
    packs: [{ pack_id: "kh-past-r080", pack_version: "1.0.0", pack_type: "questions", cert_id: "kh-advanced", title: "R80" }],
    questions: r80,
    tombstones: [],
    tombstoneMeta: { generation: 0, by_exam: {} },
    progressList: [],
    logs: [],
    settings: {
      ui_prefs: { fontScale: 2, theme: "light", selectedExam: "kh-advanced" },
      active_session: null,
      past_exam_records: { "kh-advanced": { "77": validRec } },
    },
  };
  const validBackup = await buildBackupJson(baseSnapForRec);
  assert.equal((await validateBackupPayload(JSON.stringify(validBackup), baseSnapForRec)).valid, true);

  const badRecordMutations = [
    { ...validRec, best_score: 0, best_grade: "불합격", latest_score: 99, latest_grade: "1급" },
    { ...validRec, best_grade: "bad" },
    { ...validRec, attempt_count: 50, completed_attempt_ids: [] },
    { ...validRec, completed_attempt_ids: ["att-77-1", "att-77-1"] },
    { ...validRec, latest_attempt_id: "att-other" },
    { ...validRec, latest_wrong_question_ids: ["H-000001"] },
    { ...validRec, latest_wrong_question_ids: ["HP-080001"] },
  ];
  for (const badRec of badRecordMutations) {
    const snapBad = structuredClone(baseSnapForRec);
    snapBad.settings.past_exam_records["kh-advanced"]["77"] = badRec;
    const b = await buildBackupJson(snapBad);
    const v = await validateBackupPayload(JSON.stringify(b), baseSnapForRec);
    assert.equal(v.valid, false, `Expected invalid for ${JSON.stringify(badRec)}`);
  }

  // APP-D04: Active pack parity — superseded older full pack excluded, while questions pack coexists cleanly
  const snapTwoFull = {
    packs: [
      { pack_id: "kh-past-r080", pack_version: "1.0.0", pack_type: "full", cert_id: "kh-advanced", installed_at: "2026-12-01T00:00:00+09:00" },
      { pack_id: "kh-advanced-final", pack_version: "2.0.0", pack_type: "full", cert_id: "kh-advanced", installed_at: "2026-12-30T00:00:00+09:00" },
    ],
    questions: r80,
    progressMap: new Map(),
    tombstoneKeys: new Set(),
    passageMap: new Map(),
    mediaKeys: new Set(),
    tombstoneMeta: { generation: 0, pc_confirmed: true, by_exam: {} },
    targetStandardsByExam: { "kh-advanced": "KH-ADV-2026" },
    settings: { past_exam_records: {} },
  };
  assert.equal(buildOfficialPastRoundCatalog(snapTwoFull, "kh-advanced", "2026-12-31").length, 0);

  const snapCoexistQuestions = {
    ...snapTwoFull,
    packs: [
      { pack_id: "kh-past-r080", pack_version: "1.0.0", pack_type: "questions", cert_id: "kh-advanced" },
      { pack_id: "kh-advanced-final", pack_version: "2.0.0", pack_type: "full", cert_id: "kh-advanced" },
    ],
  };
  const catCoexist = buildOfficialPastRoundCatalog(snapCoexistQuestions, "kh-advanced", "2026-12-31");
  assert.equal(catCoexist.length, 1);
  assert.equal(catCoexist[0].canStartOfficialExam, true);

  // APP-D05: Official examDate unaffected when UPH with 2000-01-01 precedes HP 50 questions
  const oldUph = {
    ...makeHpQ(80, 1, 2, { packId: "user-past-kh-advanced", examDate: "2000-01-01" }),
    id: "UPH-080001",
  };
  const catUphFirst = buildOfficialPastRoundCatalog(
    { ...snapCoexistQuestions, questions: [oldUph, ...r80] },
    "kh-advanced",
    "2026-12-31"
  );
  const catHpFirst = buildOfficialPastRoundCatalog(
    { ...snapCoexistQuestions, questions: [...r80, oldUph] },
    "kh-advanced",
    "2026-12-31"
  );
  assert.equal(catUphFirst[0].examDate, "2026-10-17");
  assert.equal(catHpFirst[0].examDate, "2026-10-17");

  // APP-D06: Reversed E->A choice order blocked in catalog & restore, normalized by getOrderedChoicesForQuestion
  const reversedChoices = [
    { id: "E", text: "5" },
    { id: "D", text: "4" },
    { id: "C", text: "3" },
    { id: "B", text: "2" },
    { id: "A", text: "1" },
  ];
  const r80RevChoice = r80.map((q, i) => (i === 0 ? { ...q, choices: reversedChoices } : q));
  assert.equal(hasCanonicalFiveChoiceOrder(r80RevChoice[0]), false);
  assert.deepEqual(
    getOrderedChoicesForQuestion(r80RevChoice[0]).map((c) => c.id),
    ["A", "B", "C", "D", "E"]
  );
  const catRevChoice = buildOfficialPastRoundCatalog(
    { ...snapCoexistQuestions, questions: r80RevChoice },
    "kh-advanced",
    "2026-12-31"
  );
  assert.equal(catRevChoice[0].canStartOfficialExam, false);

  // APP-D08: Explicit _01/_02 filename role overrides alt wording containing "선택지"
  const splitPriority = splitPastExamMedia([
    { path: "assets/kh_past_080_q03_01.png", alt: "선택지와 비교할 제시 자료" },
    { path: "assets/kh_past_080_q03_02.png", alt: "보기 사진" },
  ]);
  assert.equal(splitPriority.stimulusMedia.length, 1);
  assert.equal(splitPriority.stimulusMedia[0].path, "assets/kh_past_080_q03_01.png");
  assert.equal(splitPriority.choiceGridMedia.length, 1);
  assert.equal(splitPriority.choiceGridMedia[0].path, "assets/kh_past_080_q03_02.png");

  // APP-D07, D09, D10, D02(db) static integrity checks
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  const dbSrc = fs.readFileSync(path.join(ROOT, "app/js/db.js"), "utf-8");
  assert.match(appSrc, /neutralPassageLabel/);
  assert.match(appSrc, /isPendingPastExam \? "dock-grid-3" : "dock-grid-4"/);
  assert.match(appSrc, /roundOfficialIdSet\.has\(id\)/);
  assert.match(appSrc, /getOrderedChoicesForQuestion\(question\)/);
  assert.match(appSrc, /renderSafeUnderlineHtml\(\s*q\.stimulus_box\s*\)/);
  assert.match(dbSrc, /MISSING_ATTEMPT_ID/);
  assert.match(dbSrc, /PAST_SESSION_METADATA_MISMATCH/);
  assert.match(dbSrc, /SELF_MOCK_FORBIDS_OFFICIAL_PAST/);
});

test("36. v1.7.1 Dedicated Heritage Encyclopedia Cards: Filtering, UNESCO Chip, Fallback & XSS Escaping", () => {
  const sampleConcept = {
    conceptId: "KH-P09-C46-S01",
    heritageCards: [
      {
        card_id: "HC-1",
        name: "울주 대곡리 반구대 암각화",
        era: "신석기설 유력",
        region: "울산 울주",
        category: "암각화",
        unesco: "유네스코 2025",
        media_path: "assets/photos/khs_bangudae.jpg",
        visual_clue: "고래 사냥 그림",
        description: "반구천의 암각화 핵심 유산",
        compare_vs: "고령 양전동 <script>alert(1)</script>",
      },
      {
        card_id: "HC-2",
        name: "빗살무늬 토기",
        era: "신석기",
        region: "서울 암사동",
        category: "토기",
        unesco: "",
        media_path: "assets/photos/p01_c01_comb_pottery.jpg",
        visual_clue: "밑이 뾰족한 빗살무늬",
        description: "강가 저장용 토기",
        compare_vs: "민무늬 토기",
      },
    ],
  };

  const urlMap = new Map([
    ["assets/photos/khs_bangudae.jpg", { url: "blob:bangudae", assetKey: "k1", isSvg: false }],
    ["assets/photos/p01_c01_comb_pottery.jpg", { url: "blob:comb", assetKey: "k2", isSvg: false }],
  ]);

  const htmlAll = renderHeritageCardsHtml(sampleConcept, urlMap, "ALL");
  assert.match(htmlAll, /전체 2/);
  assert.match(htmlAll, /암각화 1/);
  assert.match(htmlAll, /토기 1/);
  assert.match(htmlAll, /유네스코 1/);
  assert.match(htmlAll, /울주 대곡리 반구대 암각화/);
  assert.match(htmlAll, /빗살무늬 토기/);
  assert.match(htmlAll, /사진 어디를 볼까\?/);
  assert.match(htmlAll, /닮은꼴 VS 비교/);
  assert.doesNotMatch(htmlAll, /<script>alert/);
  assert.match(htmlAll, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const htmlUnesco = renderHeritageCardsHtml(sampleConcept, urlMap, "UNESCO");
  assert.match(htmlUnesco, /울주 대곡리 반구대 암각화/);
  assert.doesNotMatch(htmlUnesco, /data-hcard-id="HC-2"/);

  const htmlCat = renderHeritageCardsHtml(sampleConcept, urlMap, "토기");
  assert.match(htmlCat, /data-hcard-id="HC-2"/);
  assert.doesNotMatch(htmlCat, /data-hcard-id="HC-1"/);

  // Unknown category safely falls back to ALL
  const htmlFallback = renderHeritageCardsHtml(sampleConcept, urlMap, "존재하지않는분류");
  assert.match(htmlFallback, /data-hcard-id="HC-1"/);
  assert.match(htmlFallback, /data-hcard-id="HC-2"/);

  // Normal concept without heritageCards returns empty string
  assert.equal(renderHeritageCardsHtml({ conceptId: "KH-P01-C01-S01", heritageCards: [] }, urlMap, "ALL"), "");
});

test("37. v1.7.2 Image Zoom Back Regression: Modal-only pop preserves active sub-concept, filter & scroll", () => {
  const targetSameSub = buildSpaHistoryEntry(
    {
      tab: "concepts",
      conceptLevel: "detail",
      partKey: "KH-P09",
      chapterKey: "ch46",
      conceptId: "KH-P09-C46-S04",
      modalId: null,
    },
    3
  );
  // Closing image-modal on the exact same sub-concept -> modal-only fast path (no re-render / no jump to S01)
  assert.equal(
    isModalOnlyPopTransition(
      {
        openModalId: "image-modal",
        tab: "concepts",
        quizSubView: "hub",
        conceptLevel: "detail",
        partKey: "KH-P09",
        chapterKey: "ch46",
        conceptId: "KH-P09-C46-S04",
      },
      targetSameSub
    ),
    true
  );

  // If sub-concept actually changed or no modal was open -> must perform normal view transition
  assert.equal(
    isModalOnlyPopTransition(
      {
        openModalId: "image-modal",
        tab: "concepts",
        quizSubView: "hub",
        conceptLevel: "detail",
        partKey: "KH-P09",
        chapterKey: "ch46",
        conceptId: "KH-P09-C46-S05",
      },
      targetSameSub
    ),
    false
  );
  assert.equal(
    isModalOnlyPopTransition(
      {
        openModalId: null,
        tab: "concepts",
        quizSubView: "hub",
        conceptLevel: "detail",
        partKey: "KH-P09",
        chapterKey: "ch46",
        conceptId: "KH-P09-C46-S04",
      },
      targetSameSub
    ),
    false
  );

  // Verify app.js syncs replaceSpaHistory on sub-concept switch, uses modal-only fast path,
  // and NEVER clears focusConceptId during renderConceptsView (uses pendingJumpFocusId for one-shot jump)
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  assert.match(appSrc, /isModalOnlyPopTransition\(/);
  assert.match(appSrc, /replaceSpaHistory\(\{\s*conceptId:\s*cid\s*\}\)/);
  assert.match(appSrc, /state\.conceptNav\.pendingJumpFocusId/);
  assert.doesNotMatch(
    appSrc,
    /if\s*\(state\.conceptNav\.focusConceptId\)\s*\{\s*const focusId = state\.conceptNav\.focusConceptId;\s*state\.conceptNav\.focusConceptId = null;/
  );
});

test("38. v1.7.4 Quiz Choice & Strike In-Place DOM Update (Zero Image Reload / Zero Scroll Jump)", () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  const choiceBlockMatch = appSrc.match(
    /for\s*\(const btn of els\.main\.querySelectorAll\("\[data-choice-id\]"\)\)[\s\S]*?for\s*\(const sbtn of els\.main\.querySelectorAll\("\[data-strike-id\]"\)\)[\s\S]*?document\.getElementById\("btn-confirm-mcq"\)/
  );
  assert.ok(choiceBlockMatch, "Quiz choice & strike handler block must exist");
  const block = choiceBlockMatch[0];
  // Must update DOM classes & counters in-place instead of calling full render()
  assert.match(block, /cb\.classList\.toggle\("selected"/);
  assert.match(block, /quiz-mock-answered-count/);
  assert.match(block, /cb\.classList\.toggle\("struck"/);
  assert.doesNotMatch(block, /\brender\(\)\s*;/);
});

test("39. v1.7.5 Compact Official Past Round Picker & In-Place Detail Panel (No Long Vertical Stack)", () => {
  const appSrc = fs.readFileSync(path.join(ROOT, "app/js/app.js"), "utf-8");
  const cssSrc = fs.readFileSync(path.join(ROOT, "app/styles/main.css"), "utf-8");

  // State tracks selected round & resets on cert switch
  assert.match(appSrc, /activePastRound:\s*null/);
  assert.match(appSrc, /state\.quizForm\.activePastRound\s*=\s*null;/);

  // Renders compact picker grid + single detail slot instead of stacked past-round-list
  assert.match(appSrc, /id="past-round-picker"/);
  assert.match(appSrc, /id="past-round-detail-slot"/);
  assert.match(appSrc, /data-select-past-round=/);
  assert.match(appSrc, /renderSelectedPastRoundCardHtml/);
  assert.match(appSrc, /bindPastRoundDetailActions/);

  // Clicking a round pill updates DOM in-place without calling full render()
  const pickerHandler = appSrc.match(
    /for\s*\(const btn of els\.main\.querySelectorAll\("\[data-select-past-round\]"\)\)[\s\S]*?bindPastRoundDetailActions\(slot\);[\s\S]*?\}\);/
  );
  assert.ok(pickerHandler, "past round picker click handler must exist");
  assert.match(pickerHandler[0], /pbtn\.classList\.toggle\("active"/);
  assert.match(pickerHandler[0], /aria-pressed/);
  assert.doesNotMatch(pickerHandler[0], /\brender\(\)\s*;/);

  // All action buttons (resume / start official / retry wrong / individual practice) remain wired inside detail slot
  assert.match(appSrc, /data-resume-past-round/);
  assert.match(appSrc, /data-start-official-round/);
  assert.match(appSrc, /data-retry-round-wrong/);
  assert.match(appSrc, /data-solve-round/);

  // CSS defines responsive grid picker & detail styles
  assert.match(cssSrc, /\.past-round-picker\s*\{/);
  assert.match(cssSrc, /\.past-round-pill\.active\s*\{/);
  assert.match(cssSrc, /\.past-round-detail-slot\s*\{/);
});
