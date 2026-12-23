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
import { buildTodayTenIds, computeStudyStats, partitionQuestionsByGuard } from "../app/js/engine.js";
import { buildBackupJson, computeIntegrityHash, validateBackupPayload } from "../app/js/backup.js";
import { renderMathBlockHtml } from "../app/js/math_renderer.js";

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
