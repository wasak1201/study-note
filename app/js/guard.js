import {
  getKstDateString,
  isValidIsoDateTime,
  isValidYmdDate,
  makeMediaKey,
  makePassageKey,
} from "./constants.js";

const FORBIDDEN_MARKERS = ["확인 필요", "미확인", "TODO", "TBD", "FIXME"];

function hasForbiddenMarker(value) {
  if (typeof value === "string") {
    return FORBIDDEN_MARKERS.some((m) => value.includes(m));
  }
  if (Array.isArray(value)) {
    return value.some(hasForbiddenMarker);
  }
  if (value && typeof value === "object") {
    return Object.values(value).some(hasForbiddenMarker);
  }
  return false;
}

function isMediaListValid(mediaList, packId, packVersion, mediaKeys) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) {
    return { ok: true };
  }
  for (const m of mediaList) {
    if (!m || typeof m !== "object" || typeof m.path !== "string" || !m.path.startsWith("assets/")) {
      return { ok: false, code: "INVALID_MEDIA", reason: "유효하지 않은 첨부 이미지 경로입니다." };
    }
    if (m.rights_status !== "own_work" && m.rights_status !== "verified_license") {
      return {
        ok: false,
        code: "MEDIA_RIGHTS_BLOCKED",
        reason: `첨부 이미지(${m.path})의 이용 권리가 미확인 상태입니다.`,
      };
    }
    if (mediaKeys) {
      const key = makeMediaKey(packId, packVersion, m.path);
      if (!mediaKeys.has(key)) {
        return {
          ok: false,
          code: "MISSING_MEDIA",
          reason: `필수 첨부 이미지(${m.path})가 누락되었습니다.`,
        };
      }
    }
  }
  return { ok: true };
}

function isExamPcConfirmed(examId, tombstoneMeta) {
  if (!tombstoneMeta) return false;
  if (tombstoneMeta.pc_confirmed === false) return false;
  const byExam = tombstoneMeta.by_exam;
  if (byExam && typeof byExam === "object" && examId && Object.prototype.hasOwnProperty.call(byExam, examId)) {
    return byExam[examId]?.pc_confirmed === true;
  }
  return tombstoneMeta.pc_confirmed === true;
}

export function isRevisionReported(progress, revision) {
  if (!progress || typeof progress !== "object") return false;
  const revKey = String(revision);
  const byRev = progress.reports_by_revision;
  if (byRev && typeof byRev === "object") {
    const rec = byRev[revKey];
    if (rec && rec.resolved !== true) return true;
    return false;
  }
  // Legacy single-report fallback only when revision matches
  if (progress.reported === true) {
    if (progress.reported_revision == null || Number(progress.reported_revision) === Number(revision)) {
      return true;
    }
  }
  return false;
}

/**
 * 9-Gate Hard Guard (PRD §7.1 + MVP_CODE_AUDIT critical/major fixes).
 * Enforced at: (1) list creation, (2) question open, (3) submit transaction, (4) visibility/midnight re-check.
 */
export function checkQuestionEligibility(question, context = {}) {
  const {
    tombstoneKeys = new Set(),
    progress = null,
    passageMap = new Map(),
    mediaKeys = null,
    todayKst = getKstDateString(),
    tombstoneMeta = { pc_confirmed: true, generation: 0, by_exam: {} },
    targetStandardVersion = null,
    targetStandardsByExam = null,
  } = context;

  if (!question || typeof question !== "object") {
    return { eligible: false, code: "INVALID_QUESTION", reason: "문항 데이터가 올바르지 않습니다." };
  }

  if (!isValidYmdDate(todayKst)) {
    return { eligible: false, code: "INVALID_CLOCK", reason: "기준 날짜 형식이 올바르지 않습니다." };
  }

  // Gate 8: Per-exam PC tombstone confirmation lock (MVP_CODE_AUDIT Critical #1)
  if (!isExamPcConfirmed(question.exam_id, tombstoneMeta)) {
    return {
      eligible: false,
      code: "TOMBSTONE_UNCONFIRMED_DEVICE",
      reason: `시험(${question.exam_id})의 PC 최신 중지 목록 대조 전까지 기록 열람만 허용됩니다.`,
    };
  }

  // Gate 1: status === "verified" + human_checked === true + strict ISO approved_at
  if (question.status !== "verified") {
    return {
      eligible: false,
      code: "NOT_VERIFIED",
      reason: `미검증 문항 차단(status=${question.status}).`,
    };
  }
  const ver = question.verification || {};
  if (ver.human_checked !== true || !isValidIsoDateTime(ver.approved_at)) {
    return {
      eligible: false,
      code: "MISSING_HUMAN_APPROVAL",
      reason: "최종 승인(human_checked=true, 유효 ISO-8601 approved_at)이 없는 문항입니다.",
    };
  }

  // Gate 4: References & rights confirmed + no leftover placeholder
  const refs = Array.isArray(question.references) ? question.references : [];
  if (refs.length === 0) {
    return { eligible: false, code: "NO_REFERENCES", reason: "출처가 비어 있는 문항입니다." };
  }
  for (const ref of refs) {
    if (!ref || ref.fact_check_level !== "confirmed") {
      return { eligible: false, code: "UNCONFIRMED_SOURCE", reason: "원문 미확인 출처 문항입니다." };
    }
    if (ref.rights_status !== "own_work" && ref.rights_status !== "verified_license") {
      return { eligible: false, code: "RIGHTS_BLOCKED", reason: "이용 권리가 확인되지 않은 문항입니다." };
    }
  }
  if (hasForbiddenMarker(question)) {
    return { eligible: false, code: "PLACEHOLDER_BLOCKED", reason: "미확인/확인 필요 문구가 남아 있는 문항입니다." };
  }

  // Gate 7: Cumulative Tombstone check
  const tombKey = `${question.id}::${question.revision}`;
  if (tombstoneKeys.has(tombKey)) {
    return { eligible: false, code: "TOMBSTONED", reason: "사용 중지(회수)된 문항 판입니다." };
  }

  // Gate 9: Local unresolved error report check scoped by (question_id, revision)
  if (isRevisionReported(progress, question.revision)) {
    return {
      eligible: false,
      code: "LOCAL_REPORTED",
      reason: `이 판(rev.${question.revision})은 오류 신고되어 현재 기기에서 숨김 처리되었습니다.`,
    };
  }

  // Gate 3: Target standard version match (MVP_CODE_AUDIT Critical #3)
  const val = question.validity || {};
  const qStd = typeof val.standard_version === "string" ? val.standard_version.trim() : "";
  if (!qStd) {
    return { eligible: false, code: "STANDARD_MISSING", reason: "문항의 출제기준 판본이 비어 있습니다." };
  }
  const resolvedTargetStd =
    targetStandardVersion ??
    (targetStandardsByExam instanceof Map
      ? targetStandardsByExam.get(question.exam_id)
      : targetStandardsByExam?.[question.exam_id]);

  if (typeof resolvedTargetStd !== "string" || !resolvedTargetStd.trim()) {
    return {
      eligible: false,
      code: "TARGET_STANDARD_MISSING",
      reason: `시험(${question.exam_id})의 목표 출제기준 판본이 설정되지 않아 출제를 차단합니다.`,
    };
  }
  if (qStd !== resolvedTargetStd.trim()) {
    return {
      eligible: false,
      code: "STANDARD_MISMATCH",
      reason: `목표 출제기준 판본 불일치(문항: ${qStd}, 목표: ${resolvedTargetStd.trim()}).`,
    };
  }

  // Gate 6: Strict YYYY-MM-DD calendar date validation & KST 00:00 lock boundary
  if (!isValidYmdDate(val.review_due_date)) {
    return {
      eligible: false,
      code: "INVALID_REVIEW_DUE_DATE",
      reason: `재검토 기한 형식이 올바르지 않습니다(${val.review_due_date}).`,
    };
  }
  if (todayKst >= val.review_due_date) {
    return {
      eligible: false,
      code: "REVIEW_DUE_LOCKED",
      reason: `재검토 기한(${val.review_due_date}) 한국 시간 00:00 경과로 잠금됨.`,
    };
  }

  if (val.law_expiry_type !== "fixed_date" && val.law_expiry_type !== "no_expiry") {
    return {
      eligible: false,
      code: "LAW_EXPIRY_UNCONFIRMED",
      reason: `법령 만료 구분이 확정되지 않았습니다(${val.law_expiry_type}).`,
    };
  }
  if (val.law_expiry_type === "fixed_date") {
    if (!isValidYmdDate(val.law_expiry_date)) {
      return {
        eligible: false,
        code: "INVALID_LAW_EXPIRY_DATE",
        reason: `법령 만료일 형식이 올바르지 않습니다(${val.law_expiry_date}).`,
      };
    }
    if (todayKst >= val.law_expiry_date) {
      return {
        eligible: false,
        code: "LAW_EXPIRED_LOCKED",
        reason: `법령 만료일(${val.law_expiry_date}) 한국 시간 00:00 경과로 잠금됨.`,
      };
    }
  } else if (val.law_expiry_date !== null && val.law_expiry_date !== undefined) {
    return {
      eligible: false,
      code: "INVALID_LAW_EXPIRY_DATE",
      reason: "no_expiry 문항의 law_expiry_date는 null이어야 합니다.",
    };
  }

  // Gate 5: Pack/version-scoped passage & media existence + rights checks (MVP_CODE_AUDIT Major #6)
  const packId = question._pack_id || "";
  const packVersion = question._pack_version || "";

  if (question.passage_id) {
    const pKey = makePassageKey(packId, question.passage_id);
    const passage = passageMap.get(pKey);
    if (!passage) {
      return {
        eligible: false,
        code: "MISSING_PASSAGE",
        reason: `참조 지문(${question.passage_id})이 현재 팩(${packId || "-"})에 누락되었습니다.`,
      };
    }
    if (passage.rights_status !== "own_work" && passage.rights_status !== "verified_license") {
      return {
        eligible: false,
        code: "PASSAGE_RIGHTS_BLOCKED",
        reason: "참조 지문 권리가 미확인 상태입니다.",
      };
    }
    if (hasForbiddenMarker(passage)) {
      return {
        eligible: false,
        code: "PASSAGE_PLACEHOLDER_BLOCKED",
        reason: "참조 지문에 미확인/확인 필요 문구가 남아 있습니다.",
      };
    }
    const pMediaCheck = isMediaListValid(passage.media, packId, packVersion, mediaKeys);
    if (!pMediaCheck.ok) {
      return { eligible: false, code: pMediaCheck.code, reason: `공통 지문 ${pMediaCheck.reason}` };
    }
  }

  const qMediaCheck = isMediaListValid(question.media, packId, packVersion, mediaKeys);
  if (!qMediaCheck.ok) {
    return { eligible: false, code: qMediaCheck.code, reason: qMediaCheck.reason };
  }

  return { eligible: true, code: "OK", reason: "출제 가능" };
}

/**
 * Authoritative boundary between Official Packs (strict 9-Gate Hard Guard) and
 * Personal Local Standard Multi-Cert ZIPs (`standard_cert_zip` without official flags).
 * - Official packs (`.studynote.zip`, `pack.official === true`, `pack.requires_strict_guard === true`,
 *   `pack.trust_level === "official"`, or missing pack metadata) MUST ALWAYS use full 9-Gate.
 * - Never trusts spoofed question-level `_pack_format` without authoritative pack metadata (Codex §152 #5).
 */
export function isPersonalStandardZipPack(pack) {
  if (!pack || typeof pack !== "object") return false;
  if (
    pack.official === true ||
    pack.requires_strict_guard === true ||
    pack.trust_level === "official"
  ) {
    return false;
  }
  return pack.pack_format === "standard_cert_zip";
}

/**
 * Unified eligibility dispatcher routing Official Packs strictly to 9-Gate `checkQuestionEligibility`
 * and Personal Local Standard ZIP packs to `checkStandardCertZipQuestionEligibility`.
 */
export function evaluateQuestionEligibility(question, pack, context = {}) {
  if (isPersonalStandardZipPack(pack)) {
    return checkStandardCertZipQuestionEligibility(question, context);
  }
  return checkQuestionEligibility(question, context);
}

/**
 * Eligibility guard for personal local Standard Multi-Cert ZIP questions
 * (`pack_format === "standard_cert_zip"` && not marked official/strict).
 * Enforces structural validity, answer integrity, draft/deprecated blocking,
 * restricted-rights & expired-validity blocking when metadata is present,
 * forbidden placeholder blocking, cumulative tombstones, revision-scoped local
 * error reports, and pack/version-scoped passage & media existence/rights checks (Codex §150 #1, §152 #5).
 */
export function checkStandardCertZipQuestionEligibility(question, context = {}) {
  const {
    tombstoneKeys = new Set(),
    progress = null,
    passageMap = new Map(),
    mediaKeys = null,
    todayKst = getKstDateString(),
  } = context;

  if (!question || typeof question !== "object") {
    return { eligible: false, code: "INVALID_QUESTION", reason: "문항 데이터가 올바르지 않습니다." };
  }
  if (!isValidYmdDate(todayKst)) {
    return { eligible: false, code: "INVALID_CLOCK", reason: "기준 날짜 형식이 올바르지 않습니다." };
  }
  if (question.status === "deprecated" || question.status === "draft") {
    return {
      eligible: false,
      code: "DEPRECATED_OR_DRAFT_BLOCKED",
      reason: `비활성 상태 문항 차단(status=${question.status}).`,
    };
  }
  if (typeof question.stem !== "string" || !question.stem.trim()) {
    return { eligible: false, code: "INVALID_STEM", reason: "문항 본문(stem)이 비어 있습니다." };
  }
  if (!question.explanation || typeof question.explanation.core !== "string" || !question.explanation.core.trim()) {
    return { eligible: false, code: "INVALID_EXPLANATION", reason: "핵심 해설(explanation.core)이 비어 있습니다." };
  }

  if (question.question_type === "mcq") {
    const choices = Array.isArray(question.choices) ? question.choices : [];
    const ids = new Set();
    for (const c of choices) {
      if (!c || typeof c.id !== "string" || !c.id.trim() || typeof c.text !== "string" || !c.text.trim()) {
        return { eligible: false, code: "INVALID_CHOICES", reason: "객관식 선지 형식이 올바르지 않습니다." };
      }
      ids.add(c.id);
    }
    if (choices.length < 2 || ids.size !== choices.length || !ids.has(question.answer?.correct_choice_id)) {
      return { eligible: false, code: "INVALID_ANSWER", reason: "객관식 정답 ID가 선지 목록과 일치하지 않습니다." };
    }
  }

  if (Array.isArray(question.references)) {
    for (const ref of question.references) {
      if (ref && ref.rights_status === "restricted") {
        return { eligible: false, code: "RIGHTS_BLOCKED", reason: "이용 제한(restricted) 출처가 포함된 문항입니다." };
      }
    }
  }

  if (question.validity && typeof question.validity === "object") {
    const val = question.validity;
    if (val.review_due_date && isValidYmdDate(val.review_due_date) && todayKst >= val.review_due_date) {
      return {
        eligible: false,
        code: "REVIEW_DUE_LOCKED",
        reason: `재검토 기한(${val.review_due_date}) 한국 시간 00:00 경과로 잠금됨.`,
      };
    }
    if (
      val.law_expiry_type === "fixed_date" &&
      val.law_expiry_date &&
      isValidYmdDate(val.law_expiry_date) &&
      todayKst >= val.law_expiry_date
    ) {
      return {
        eligible: false,
        code: "LAW_EXPIRED_LOCKED",
        reason: `법령 만료일(${val.law_expiry_date}) 한국 시간 00:00 경과로 잠금됨.`,
      };
    }
  }

  if (hasForbiddenMarker(question)) {
    return { eligible: false, code: "PLACEHOLDER_BLOCKED", reason: "미확인/확인 필요 문구가 남아 있는 문항입니다." };
  }

  const rev = Number(question.revision || 1);
  if (!Number.isInteger(rev) || rev < 1) {
    return { eligible: false, code: "INVALID_REVISION", reason: "문항 판번호가 올바르지 않습니다." };
  }
  const tombKey = `${question.id}::${rev}`;
  if (tombstoneKeys.has(tombKey)) {
    return { eligible: false, code: "TOMBSTONED", reason: "사용 중지(회수)된 문항 판입니다." };
  }
  if (isRevisionReported(progress, rev)) {
    return {
      eligible: false,
      code: "LOCAL_REPORTED",
      reason: `이 판(rev.${rev})은 오류 신고되어 현재 기기에서 숨김 처리되었습니다.`,
    };
  }

  const packId = question._pack_id || "";
  const packVersion = question._pack_version || "";
  if (question.passage_id) {
    const pKey = makePassageKey(packId, question.passage_id);
    const passage = passageMap.get(pKey);
    if (!passage) {
      return {
        eligible: false,
        code: "MISSING_PASSAGE",
        reason: `참조 지문(${question.passage_id})이 현재 팩(${packId || "-"})에 누락되었습니다.`,
      };
    }
    if (passage.rights_status && passage.rights_status !== "own_work" && passage.rights_status !== "verified_license") {
      return { eligible: false, code: "PASSAGE_RIGHTS_BLOCKED", reason: "참조 지문 권리가 미확인 상태입니다." };
    }
    if (hasForbiddenMarker(passage)) {
      return { eligible: false, code: "PASSAGE_PLACEHOLDER_BLOCKED", reason: "참조 지문에 미확인 문구가 남아 있습니다." };
    }
    const pMediaCheck = isMediaListValid(passage.media, packId, packVersion, mediaKeys);
    if (!pMediaCheck.ok) {
      return { eligible: false, code: pMediaCheck.code, reason: `공통 지문 ${pMediaCheck.reason}` };
    }
  }

  const qMediaCheck = isMediaListValid(question.media, packId, packVersion, mediaKeys);
  if (!qMediaCheck.ok) {
    return { eligible: false, code: qMediaCheck.code, reason: qMediaCheck.reason };
  }

  return { eligible: true, code: "OK", reason: "개인 ZIP 출제 가능" };
}
