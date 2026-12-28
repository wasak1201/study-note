import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  compareSemver,
  isValidSemver,
  makeMediaKey,
  makePassageKey,
  msUntilNextKstMidnight,
} from "../app/js/constants.js";
import { checkQuestionEligibility } from "../app/js/guard.js";
import {
  buildMasteryExportJson,
  buildTodayTenIds,
  computeMasterySummary,
  computeStudyStats,
  partitionQuestionsByGuard,
} from "../app/js/engine.js";
import { validatePackTypeAndContents } from "../app/js/db.js";
import { buildBackupJson, computeIntegrityHash, validateBackupPayload } from "../app/js/backup.js";
import { renderMathBlockHtml } from "../app/js/math_renderer.js";
import {
  groupPastQuestionsByRound,
  validateAndBuildPastQuestion,
} from "../app/js/past_exam.js";
import {
  buildVerifiedConceptCatalog,
  filterConcepts,
  getExamConceptCollections,
  isPartExpanded,
  renderConceptDetailHtml,
  renderConceptInlineHtml,
  renderConceptVisualHtml,
  renderFormulaClozeHtml,
  renderKoreanDiffHtml,
  togglePartExpansion,
} from "../app/js/concepts.js";
import {
  buildSummaryPrintHtml,
  detectZipPackFormat,
  getInstalledCerts,
  gradeMockExamBulk,
  parseStandardCertZipEntries,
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

test("v1.4.0 Mock exam bulk grader and A4 Summary print builder work accurately", () => {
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
    createdAt: "2026-12-28T20:00:00+09:00",
    pinnedConcepts: [{ title: "선사 시대", partLabel: "Part 01", shortSummary: "뗀석기", pitfalls: "움집 주의", memoryTip: "구석기=막집" }],
    pinnedQuestions: [qs[0]],
    wrongQuestions: [qs[1]],
  });
  assert.match(printHtml, /한국사 심화 &lt;테스트&gt; — 암기 요약본/);
  assert.match(printHtml, /선사 시대/);
  assert.match(printHtml, /정답 핵심 근거:/);
  assert.match(printHtml, /함정 2/);
  assert.match(printHtml, /구석기=막집/);
});
