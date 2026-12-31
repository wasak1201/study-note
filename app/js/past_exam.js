import {
  EXAM_LABELS,
  EXAM_PAST_CONFIG,
  USER_PAST_PACK_PREFIX,
  addDaysKst,
  getActivePackIdsForExam,
  getKstDateString,
  getKstIsoNow,
  isValidYmdDate,
} from "./constants.js";
import { evaluateQuestionEligibility } from "./guard.js";
import {
  hasCanonicalFiveChoiceOrder,
  isValidFiveChoiceMcq,
  validatePastExamPointMap,
} from "./mock_exam.js";

const FORBIDDEN_MARKERS = ["확인 필요", "미확인", "TODO", "TBD", "FIXME"];
const CHOICE_IDS = ["A", "B", "C", "D", "E"];

function containsForbiddenMarker(texts) {
  for (const t of texts) {
    if (typeof t !== "string") continue;
    for (const m of FORBIDDEN_MARKERS) {
      if (t.includes(m)) return m;
    }
  }
  return null;
}

export function getUserPastPackId(examId) {
  return `${USER_PAST_PACK_PREFIX}${examId}`;
}

export function makePastExamKey(examId, examRound, questionNumber) {
  return `${examId}::R${Number(examRound)}::Q${Number(questionNumber)}`;
}

/**
 * Checks whether (examId, examRound, questionNumber) already exists among ANY official_past questions
 * (both user-registered local past items and imported packs).
 */
export function findPastExamDuplicate(
  questions,
  examId,
  examRound,
  questionNumber,
  excludeQuestionId = null
) {
  const targetKey = makePastExamKey(examId, examRound, questionNumber);
  for (const q of questions || []) {
    if (!q || q.source_type !== "official_past" || !q.past_exam) continue;
    if (excludeQuestionId && q.id === excludeQuestionId) continue;
    const key = makePastExamKey(q.exam_id, q.past_exam.exam_round, q.past_exam.question_number);
    if (key === targetKey) return q;
  }
  return null;
}

/**
 * Generates a schema-valid permanent ID (^[A-Z]{1,4}-[0-9]{6}$), e.g., UPH-073001.
 */
export function generatePastQuestionId(examId, examRound, questionNumber, existingQuestions = []) {
  const cfg = EXAM_PAST_CONFIG[examId] || { idPrefix: "UPQ" };
  const prefix = cfg.idPrefix || "UPQ";
  const existingIds = new Set((existingQuestions || []).map((q) => q.id));

  const r = Number(examRound);
  const n = Number(questionNumber);
  if (Number.isInteger(r) && r >= 1 && r <= 999 && Number.isInteger(n) && n >= 1 && n <= 999) {
    const candidate = `${prefix}-${String(r).padStart(3, "0")}${String(n).padStart(3, "0")}`;
    if (!existingIds.has(candidate)) return candidate;
  }

  for (let seq = 900001; seq <= 999999; seq++) {
    const candidate = `${prefix}-${String(seq).padStart(6, "0")}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  throw new Error("사용 가능한 기출 문항 ID 범위를 초과했습니다.");
}

/**
 * Validates user input and constructs a schema-compliant official_past Question object.
 * Strictly enforces:
 * - Official past eligibility per exam (EXAM_PAST_CONFIG)
 * - No duplicate (exam_id, exam_round, question_number)
 * - Unapproved by default unless BOTH confirmSource and confirmRights are explicitly checked AND no forbidden marker exists
 */
export function validateAndBuildPastQuestion(input, context = {}) {
  const {
    existingQuestions = [],
    existingQuestion = null,
    targetStandardVersion = null,
    todayKst = getKstDateString(),
    nowIso = getKstIsoNow(),
  } = context;

  const examId = String(input?.examId || "").trim();
  const cfg = EXAM_PAST_CONFIG[examId];
  if (!cfg || cfg.enabled !== true) {
    return {
      ok: false,
      error: cfg?.reason || "이 자격증은 공식 기출 직접 등록을 지원하지 않습니다.",
    };
  }

  const examRound = Number(input?.examRound);
  const questionNumber = Number(input?.questionNumber);
  if (!Number.isInteger(examRound) || examRound < 1 || examRound > 9999) {
    return { ok: false, error: "기출 회차는 1 이상의 정수로 입력해 주세요 (예: 73)." };
  }
  if (!Number.isInteger(questionNumber) || questionNumber < 1 || questionNumber > 999) {
    return { ok: false, error: "원문 문항 번호는 1~999 사이 정수로 입력해 주세요." };
  }

  const examDateRaw = String(input?.examDate || "").trim();
  if (examDateRaw && !isValidYmdDate(examDateRaw)) {
    return { ok: false, error: "시행일은 YYYY-MM-DD 형식으로 입력해 주세요 (예: 2025-02-08)." };
  }
  const examDate = examDateRaw || null;

  const dup = findPastExamDuplicate(
    existingQuestions,
    examId,
    examRound,
    questionNumber,
    existingQuestion?.id || null
  );
  if (dup) {
    return {
      ok: false,
      error: `이미 등록된 기출 문항입니다: ${EXAM_LABELS[examId] || examId} 제${examRound}회 ${questionNumber}번 (${dup.id})`,
    };
  }

  const sourceOrg = String(input?.sourceOrg || cfg.defaultOrg || "").trim();
  const sourceDocTitle = String(
    input?.sourceDocTitle || `${EXAM_LABELS[examId] || examId} 제${examRound}회 공식 기출`
  ).trim();
  const sourceRef = String(input?.sourceRef || "").trim();
  const sourceSection = String(input?.sourceSection || `제${examRound}회 ${questionNumber}번`).trim();

  if (!sourceOrg || !sourceRef) {
    return { ok: false, error: "공식 출처 기관과 출처/원문 위치(자료명 또는 확인 기록)를 입력해 주세요." };
  }

  const stem = String(input?.stem || "").trim();
  if (!stem) {
    return { ok: false, error: "문제 본문(발문)을 입력해 주세요." };
  }
  const stimulusBoxRaw = String(input?.stimulusBox || "").trim();
  const stimulusBox = stimulusBoxRaw || null;

  const rawChoices = input?.choices || {};
  const choices = [];
  for (const cid of CHOICE_IDS) {
    const text = String(rawChoices[cid] || "").trim();
    if (!text) {
      return { ok: false, error: `보기 ${cid}번 내용을 모두 입력해 주세요.` };
    }
    choices.push({ id: cid, text });
  }

  const correctChoiceId = String(input?.correctChoiceId || "").trim().toUpperCase();
  if (!CHOICE_IDS.includes(correctChoiceId)) {
    return { ok: false, error: "정답 보기(A~E)를 선택해 주세요." };
  }

  const explanationCore = String(input?.explanationCore || "").trim();
  if (!explanationCore) {
    return { ok: false, error: "핵심 정답 근거(해설)를 입력해 주세요." };
  }
  const explanationDetail = String(input?.explanationDetail || "").trim();
  const memoryTip = String(input?.memoryTip || "").trim();

  const rawConceptIds = String(input?.conceptIds || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const confirmSource = Boolean(input?.confirmSource);
  const confirmRights = Boolean(input?.confirmRights);
  const wantApproved = confirmSource && confirmRights;

  const allUserTexts = [
    sourceOrg,
    sourceDocTitle,
    sourceRef,
    sourceSection,
    stem,
    stimulusBox || "",
    ...choices.map((c) => c.text),
    explanationCore,
    explanationDetail,
    memoryTip,
  ];
  const badMarker = containsForbiddenMarker(allUserTexts);
  if (wantApproved && badMarker) {
    return {
      ok: false,
      error: `승인 저장 시 '${badMarker}' 문구를 남길 수 없습니다. 내용을 보완하거나 확인 체크를 해제해 미승인(검토 대기)으로 저장해 주세요.`,
    };
  }

  const unitId = String(input?.unitId || cfg.defaultUnitId).trim() || cfg.defaultUnitId;
  const difficulty = [1, 2, 3].includes(Number(input?.difficulty)) ? Number(input.difficulty) : 2;
  const standardVersion =
    (typeof targetStandardVersion === "string" && targetStandardVersion.trim()) ||
    cfg.defaultStandard;

  const qid = existingQuestion
    ? existingQuestion.id
    : generatePastQuestionId(examId, examRound, questionNumber, existingQuestions);

  // Preserve revision monotonicity: bump revision when editing an already-verified item
  const revision = existingQuestion
    ? existingQuestion.status === "verified"
      ? Number(existingQuestion.revision || 1) + 1
      : Number(existingQuestion.revision || 1)
    : 1;

  const choiceNotes = {};
  const rawChoiceNotes = input?.choiceNotes || {};
  for (const cid of CHOICE_IDS) {
    const customNote = String(rawChoiceNotes[cid] || "").trim();
    if (customNote) {
      choiceNotes[cid] = customNote;
    } else if (cid === correctChoiceId) {
      choiceNotes[cid] = `정답. ${explanationCore}`;
    } else {
      choiceNotes[cid] = `오답 선지 (제${examRound}회 ${questionNumber}번 기출 참고)`;
    }
  }

  const prevHistory = Array.isArray(existingQuestion?.verification?.history)
    ? [...existingQuestion.verification.history]
    : [];
  prevHistory.push({
    revision,
    date: todayKst,
    actor: "human",
    action: wantApproved ? "approved" : existingQuestion ? "revised" : "drafted",
    note: wantApproved
      ? `사용자 직접 등록 기출(제${examRound}회 ${questionNumber}번) 원문·권리 대조 확인 승인`
      : `사용자 직접 등록 기출(제${examRound}회 ${questionNumber}번) 미승인 검토 대기 저장`,
  });

  const question = {
    id: qid,
    revision,
    replaces_id: existingQuestion?.replaces_id ?? null,
    exam_id: examId,
    unit_id: unitId,
    learning_objective: `공식 기출 제${examRound}회 ${questionNumber}번 핵심 개념 확인`,
    similarity_group_id: `SIM-PAST-${examId.toUpperCase()}-R${examRound}-Q${questionNumber}`,
    question_type: "mcq",
    difficulty,
    source_type: "official_past",
    past_exam: {
      exam_round: examRound,
      question_number: questionNumber,
      exam_date: examDate,
    },
    status: wantApproved ? "verified" : "needs_review",
    passage_id: null,
    set_order: null,
    stem,
    stimulus_box: stimulusBox,
    choices,
    media: [],
    math_blocks: [],
    calculation_spec: null,
    sub_questions: [],
    answer: {
      grading_mode: "auto_mcq",
      correct_choice_id: correctChoiceId,
      model_answer: null,
      required_keywords: [],
      accepted_aliases: [],
      numeric_value: null,
      unit: null,
    },
    explanation: {
      core: explanationCore,
      choice_notes: choiceNotes,
      steps_latex: [],
      detail: explanationDetail,
      pitfalls: "",
      memory_tip: memoryTip,
      comparison_table: null,
      concept_ids: rawConceptIds,
      related_ids: [],
    },
    references: [
      {
        ref_id: `REF-PAST-${examId.toUpperCase()}-R${examRound}-Q${questionNumber}`,
        org: sourceOrg,
        doc_title: sourceDocTitle,
        url_or_biblio: sourceRef,
        section_or_page: sourceSection,
        effective_date: examDate,
        checked_at: todayKst,
        fact_check_level: confirmSource ? "confirmed" : "unverified",
        rights_status: confirmRights ? "verified_license" : "unverified",
        rights_note: confirmRights
          ? "사용자 개인 학습용 공식 기출 이용 조건 직접 확인"
          : "권리 및 원문 이용 조건 미확인(출제 차단)",
      },
    ],
    validity: {
      standard_version: standardVersion,
      law_expiry_type: "no_expiry",
      law_expiry_date: null,
      review_due_date: addDaysKst(todayKst, 365),
    },
    verification: {
      author_ai: "human",
      reviewer_ai: wantApproved ? "human" : null,
      blind_review_done: wantApproved,
      source_verified_by_human: confirmSource,
      calc_verified_by: "not_applicable",
      human_checked: wantApproved,
      approved_at: wantApproved ? nowIso : null,
      history: prevHistory,
    },
    tags: ["official-past", `round-${examRound}`],
  };

  return { ok: true, question, approved: wantApproved };
}

/**
 * Groups official_past questions for an exam by round (descending), sorting questions inside each round
 * by question_number (ascending), and partitions them through the authoritative 9-gate Hard Guard.
 */
export function groupPastQuestionsByRound(snapshot, examId, todayKst = getKstDateString()) {
  const byRound = new Map();
  const activePackIds = getActivePackIdsForExam(snapshot, examId);
  const packMap = new Map((snapshot?.packs || []).map((p) => [p.pack_id, p]));

  for (const q of snapshot?.questions || []) {
    if (!q || q.exam_id !== examId || q.source_type !== "official_past") continue;
    if (activePackIds.size > 0 && q._pack_id && !activePackIds.has(q._pack_id)) continue;
    const roundNum = Number(q.past_exam?.exam_round || 0);
    if (!Number.isInteger(roundNum) || roundNum < 1) continue;

    if (!byRound.has(roundNum)) {
      byRound.set(roundNum, {
        examRound: roundNum,
        examDate: null,
        officialExamDate: null,
        manualExamDate: null,
        items: [],
        eligible: [],
        blocked: [],
      });
    }
    const bucket = byRound.get(roundNum);
    const progress = snapshot.progressMap?.get(q.id) || null;
    const guard = evaluateQuestionEligibility(q, packMap.get(q._pack_id), {
      tombstoneKeys: snapshot.tombstoneKeys || new Set(),
      progress,
      passageMap: snapshot.passageMap || new Map(),
      mediaKeys: snapshot.mediaKeys || new Set(),
      todayKst,
      tombstoneMeta: snapshot.tombstoneMeta,
      targetStandardsByExam: snapshot.targetStandardsByExam,
    });

    const isOfficial = isOfficialPastPackQuestion(q, examId);
    if (guard.eligible && q.past_exam?.exam_date) {
      if (isOfficial && !bucket.officialExamDate) bucket.officialExamDate = q.past_exam.exam_date;
      if (!isOfficial && !bucket.manualExamDate) bucket.manualExamDate = q.past_exam.exam_date;
    }

    const entry = {
      question: q,
      questionNumber: Number(q.past_exam?.question_number || 0),
      guard,
    };
    bucket.items.push(entry);
    if (guard.eligible) {
      bucket.eligible.push(q);
    } else {
      bucket.blocked.push(entry);
    }
  }

  const rounds = Array.from(byRound.values()).sort((a, b) => b.examRound - a.examRound);
  for (const r of rounds) {
    r.items.sort((a, b) => a.questionNumber - b.questionNumber);
    r.eligible.sort(
      (a, b) => Number(a.past_exam?.question_number || 0) - Number(b.past_exam?.question_number || 0)
    );
    const firstOfficialWithDate = r.eligible.find(
      (q) => isOfficialPastPackQuestion(q, examId) && q.past_exam?.exam_date
    );
    r.examDate = firstOfficialWithDate?.past_exam?.exam_date || r.officialExamDate || r.manualExamDate || null;
    delete r.officialExamDate;
    delete r.manualExamDate;
  }
  return rounds;
}

/**
 * Exports locally registered official_past items for personal PC backup/validation.
 */
export function buildUserPastExportBank(snapshot, examId) {
  const cfg = EXAM_PAST_CONFIG[examId] || {};
  const packId = getUserPastPackId(examId);
  const pastQuestions = (snapshot?.questions || [])
    .filter((q) => q.exam_id === examId && q.source_type === "official_past" && q._pack_id === packId)
    .map((q) => {
      const copy = structuredClone(q);
      delete copy._pack_id;
      delete copy._pack_version;
      return copy;
    })
    .sort((a, b) => {
      const rd = Number(a.past_exam?.exam_round || 0) - Number(b.past_exam?.exam_round || 0);
      if (rd !== 0) return rd;
      return Number(a.past_exam?.question_number || 0) - Number(b.past_exam?.question_number || 0);
    });

  const usedUnitIds = new Set(pastQuestions.map((q) => q.unit_id));
  const units = [];
  for (const uid of usedUnitIds) {
    const known = snapshot.unitMap?.get(uid) || (cfg.defaultUnits || []).find((u) => u.unit_id === uid);
    units.push({
      unit_id: uid,
      exam_id: examId,
      title: known?.title || uid,
      order: known?.order || 90,
      parent_unit_id: null,
    });
  }

  return {
    schema_version: "1.0.0",
    manifest: {
      pack_id: packId,
      pack_version: "1.0.0",
      title: `${EXAM_LABELS[examId] || examId} 개인 등록 기출문제`,
      min_app_version: "1.0.0",
      created_at: getKstIsoNow(),
      is_sample: false,
      description: "개인 기기 로컬 학습용 직접 등록 기출문제 내보내기 파일 (외부 공유·공개 금지).",
    },
    units,
    passages: [],
    questions: pastQuestions,
    tombstone_generation: Number(snapshot?.tombstoneMeta?.generation || 0),
    tombstones: [],
  };
}

/**
 * Checks whether a question is an authoritative official past-exam pack item (`HP-*`, non-user-past pack)
 * matching the certification's required official round/number ID format and exam level (R80-D28 §3-2).
 */
export function isOfficialPastPackQuestion(q, examId = "kh-advanced") {
  if (!q || typeof q !== "object") return false;
  if (q.exam_id !== examId || q.source_type !== "official_past") return false;
  const userPackId = getUserPastPackId(examId);
  if (q._pack_id === userPackId) return false;

  const cfg = EXAM_PAST_CONFIG[examId] || {};
  const officialPrefix = cfg.officialIdPrefix || "HP";
  const roundNum = Number(q.past_exam?.exam_round || 0);
  const qNum = Number(q.past_exam?.question_number || 0);
  if (!Number.isInteger(roundNum) || roundNum < 1 || !Number.isInteger(qNum) || qNum < 1) {
    return false;
  }
  const expectedId = `${officialPrefix}-${String(roundNum).padStart(3, "0")}${String(qNum).padStart(3, "0")}`;
  if (q.id !== expectedId) return false;
  if (cfg.requiredLevel && q.past_exam?.exam_level !== cfg.requiredLevel) {
    return false;
  }
  return true;
}

/**
 * Builds the Official Past Exam Round Catalog for a certification (R80-D28 §3-1, §3-2).
 * - Step 1: Strictly pre-filters ONLY 9-Gate eligible official pack `HP-*` questions (excluding manual `UPH-*`).
 * - Step 2: Validates completeness per round (exact 50 unique Q1..50, valid 5-choice MCQ, integer points in {1,2,3}, sum === 100).
 * - Partial rounds (including 49 HP + 1 UPH) are blocked from full official exam mode with a clear reason.
 * - Full rounds (50 HP + duplicate UPH) run strictly on the 50 official HP questions while preserving UPH records untouched.
 * - Sorts newest round first and enriches with settings.past_exam_records[examId][round].
 */
/**
 * Authoritative shared validator for official past-exam session/submit/restore integrity (APP-D01, APP-D06).
 * Enforces:
 * - Positive integer examRound and exact requiredCount (50 for kh-advanced)
 * - Every question i (0..N-1) is an active official pack HP-* item matching examRound, question_number === i + 1
 * - Per-question pointMap[q.id] strictly matches q.past_exam.points, total === 100
 * - Canonical A..E choice order for kh-advanced (blocks reversed E->A)
 */
export function validateOfficialPastSessionQuestions(
  loadedQuestions,
  { examId = "kh-advanced", examRound, pointMap = {}, activePackIds = null } = {}
) {
  const cfg = EXAM_PAST_CONFIG[examId] || {};
  const requiredCount = Number(cfg.totalQuestions || 50);
  const rNum = Number(examRound);
  if (!Number.isInteger(rNum) || rNum < 1) {
    return { ok: false, code: "INVALID_EXAM_ROUND", reason: "공식 기출 회차 번호(exam_round)가 올바르지 않습니다." };
  }
  if (!Array.isArray(loadedQuestions) || loadedQuestions.length !== requiredCount) {
    return {
      ok: false,
      code: "INVALID_PAST_EXAM_COUNT",
      reason: `공식 기출 실전 풀이는 정확히 ${requiredCount}문항이어야 합니다 (현재 ${loadedQuestions?.length || 0}문항).`,
    };
  }

  const hasActiveFilter = activePackIds instanceof Set && activePackIds.size > 0;
  for (let i = 0; i < loadedQuestions.length; i++) {
    const q = loadedQuestions[i];
    if (!isOfficialPastPackQuestion(q, examId)) {
      return {
        ok: false,
        code: "NON_OFFICIAL_PAST_QUESTION",
        reason: `${i + 1}번 문항(${q?.id || "-"})이 공식 기출 팩(HP) 문항이 아닙니다.`,
      };
    }
    if (hasActiveFilter && q._pack_id && !activePackIds.has(q._pack_id)) {
      return {
        ok: false,
        code: "INACTIVE_PACK_QUESTION",
        reason: `${i + 1}번 문항(${q.id})이 비활성 팩('${q._pack_id}') 소속입니다.`,
      };
    }
    if (Number(q.past_exam?.exam_round) !== rNum) {
      return {
        ok: false,
        code: "PAST_ROUND_MISMATCH",
        reason: `${i + 1}번 문항(${q.id})의 회차(제${q.past_exam?.exam_round}회)가 세션 회차(제${rNum}회)와 불일치합니다.`,
      };
    }
    if (Number(q.past_exam?.question_number) !== i + 1) {
      return {
        ok: false,
        code: "PAST_ORDER_MISMATCH",
        reason: `${i + 1}번 위치에 공식 ${q.past_exam?.question_number}번 문항(${q.id})이 배치되어 공식 순서와 불일치합니다.`,
      };
    }
    if (examId === "kh-advanced" && !hasCanonicalFiveChoiceOrder(q)) {
      return {
        ok: false,
        code: "INVALID_CHOICE_ORDER",
        reason: `${i + 1}번 문항(${q.id})의 선지가 공식 A~E 순서와 일치하지 않습니다.`,
      };
    }
    const officialPt = q.past_exam?.points;
    const sessionPt = pointMap?.[q.id];
    if (!Number.isInteger(officialPt) || sessionPt !== officialPt) {
      return {
        ok: false,
        code: "PAST_POINT_MISMATCH",
        reason: `${i + 1}번 문항(${q.id})의 세션 배점(${sessionPt})이 공식 배점(${officialPt})과 불일치합니다.`,
      };
    }
  }

  const ptCheck = validatePastExamPointMap(
    loadedQuestions.map((q) => q.id),
    pointMap,
    examId
  );
  if (!ptCheck.ok) return ptCheck;
  return { ok: true, totalPoints: ptCheck.totalPoints };
}

export function buildOfficialPastRoundCatalog(snapshot, examId = "kh-advanced", todayKst = getKstDateString()) {
  const cfg = EXAM_PAST_CONFIG[examId] || {};
  const requiredCount = Number(cfg.totalQuestions || 50);
  const recordsByExam = snapshot?.settings?.past_exam_records?.[examId] || {};
  const activePackIds = getActivePackIdsForExam(snapshot, examId);
  const packMap = new Map((snapshot?.packs || []).map((p) => [p.pack_id, p]));

  const roundMap = new Map();
  const ensureBucket = (roundNum) => {
    if (!roundMap.has(roundNum)) {
      roundMap.set(roundNum, {
        examRound: roundNum,
        officialEligible: [],
        officialBlocked: [],
        manualEligible: [],
        manualBlocked: [],
      });
    }
    return roundMap.get(roundNum);
  };

  for (const q of snapshot?.questions || []) {
    if (!q || q.exam_id !== examId || q.source_type !== "official_past") continue;
    // Active pack scope parity with engine.js & db.js (APP-D04)
    if (activePackIds.size > 0 && q._pack_id && !activePackIds.has(q._pack_id)) continue;
    const roundNum = Number(q.past_exam?.exam_round || 0);
    if (!Number.isInteger(roundNum) || roundNum < 1) continue;

    const bucket = ensureBucket(roundNum);
    const progress = snapshot.progressMap?.get(q.id) || null;
    const guard = evaluateQuestionEligibility(q, packMap.get(q._pack_id), {
      tombstoneKeys: snapshot.tombstoneKeys || new Set(),
      progress,
      passageMap: snapshot.passageMap || new Map(),
      mediaKeys: snapshot.mediaKeys || new Set(),
      todayKst,
      tombstoneMeta: snapshot.tombstoneMeta,
      targetStandardsByExam: snapshot.targetStandardsByExam,
    });

    const isOfficial = isOfficialPastPackQuestion(q, examId);
    if (isOfficial) {
      if (guard.eligible) bucket.officialEligible.push(q);
      else bucket.officialBlocked.push({ question: q, guard });
    } else {
      if (guard.eligible) bucket.manualEligible.push(q);
      else bucket.manualBlocked.push({ question: q, guard });
    }
  }

  const catalog = [];
  const sortedRounds = Array.from(roundMap.values()).sort((a, b) => b.examRound - a.examRound);

  for (const b of sortedRounds) {
    // Deduplicate official HP by question_number (defensive) and sort 1..50 ascending
    const byNum = new Map();
    let duplicateNum = false;
    for (const q of b.officialEligible) {
      const qNum = Number(q.past_exam?.question_number || 0);
      if (byNum.has(qNum)) {
        duplicateNum = true;
      } else {
        byNum.set(qNum, q);
      }
    }

    const orderedOfficial = [];
    const missingNumbers = [];
    for (let n = 1; n <= requiredCount; n++) {
      if (byNum.has(n)) orderedOfficial.push(byNum.get(n));
      else missingNumbers.push(n);
    }

    const pointMap = {};
    let invalidChoiceOrder = false;
    for (const q of orderedOfficial) {
      if (examId === "kh-advanced" && !hasCanonicalFiveChoiceOrder(q)) {
        invalidChoiceOrder = true;
      }
      pointMap[q.id] = q.past_exam?.points;
    }

    let canStartOfficialExam = false;
    let blockReason = null;

    if (b.officialEligible.length === 0) {
      blockReason = `공식 기출 팩(HP) 문항이 없습니다 (직접 등록 문항 ${b.manualEligible.length}건은 개별 연습만 가능).`;
    } else if (duplicateNum) {
      blockReason = "동일 문항 번호의 공식 기출 문항이 중복되어 실전 시험을 차단했습니다.";
    } else if (orderedOfficial.length !== requiredCount || missingNumbers.length > 0 || byNum.size !== requiredCount) {
      blockReason = `공식 기출 문항이 ${orderedOfficial.length}/${requiredCount}문항으로 불완전하여 실전 시험을 시작할 수 없습니다 (누락: ${missingNumbers.slice(0, 5).join(", ")}${missingNumbers.length > 5 ? " 등" : ""}).`;
    } else if (invalidChoiceOrder) {
      blockReason = "공식 A~E 5지선다 순서와 일치하지 않는 문항이 포함되어 실전 시험을 차단했습니다.";
    } else {
      const ptCheck = validateOfficialPastSessionQuestions(orderedOfficial, {
        examId,
        examRound: b.examRound,
        pointMap,
        activePackIds,
      });
      if (!ptCheck.ok) {
        blockReason = ptCheck.reason;
      } else {
        canStartOfficialExam = true;
      }
    }

    // Practice pool: official HP prioritized over duplicate manual UPH on same question_number
    const practiceByNum = new Map();
    for (const q of b.officialEligible) {
      practiceByNum.set(Number(q.past_exam?.question_number || 0), q);
    }
    for (const q of b.manualEligible) {
      const qNum = Number(q.past_exam?.question_number || 0);
      if (!practiceByNum.has(qNum)) practiceByNum.set(qNum, q);
    }
    const practiceQuestions = Array.from(practiceByNum.entries())
      .sort((a, b2) => a[0] - b2[0])
      .map((e) => e[1]);

    // Authoritative examDate strictly from sorted eligible official HP items first (APP-D05)
    const sortedOfficialForDate = [...b.officialEligible].sort(
      (a, b2) => Number(a.past_exam?.question_number || 0) - Number(b2.past_exam?.question_number || 0)
    );
    const sortedManualForDate = [...b.manualEligible].sort(
      (a, b2) => Number(a.past_exam?.question_number || 0) - Number(b2.past_exam?.question_number || 0)
    );
    const officialDate =
      sortedOfficialForDate.find((q) => typeof q.past_exam?.exam_date === "string" && q.past_exam.exam_date.trim())?.past_exam?.exam_date || null;
    const manualDate =
      sortedManualForDate.find((q) => typeof q.past_exam?.exam_date === "string" && q.past_exam.exam_date.trim())?.past_exam?.exam_date || null;
    const examDate = b.officialEligible.length > 0 ? officialDate : manualDate;

    const record = recordsByExam[String(b.examRound)] || null;

    catalog.push({
      examRound: b.examRound,
      examDate,
      requiredCount,
      totalPoints: Number(cfg.totalPoints || 100),
      officialQuestions: orderedOfficial,
      officialCount: orderedOfficial.length,
      officialBlockedCount: b.officialBlocked.length,
      manualCount: b.manualEligible.length,
      practiceQuestions,
      pointMap: canStartOfficialExam ? pointMap : {},
      canStartOfficialExam,
      blockReason,
      record,
    });
  }

  return catalog;
}

/**
 * Filters eligible questions for Subject/Part Quiz Pool by source filter, selected rounds, and canonical unit_id.
 * - Deduplicates (exam_round, question_number) prioritizing official HP-* over manual UPH-* (R80-D28 §3-1).
 * - sourceFilter: "all" | "self" | "official_past"
 * - selectedRounds: [] (all rounds) or array of integer round numbers (ignored when sourceFilter === "self").
 * - When sourceFilter === "all" and specific rounds are selected: returns self-made + selected-round past questions.
 */
export function filterSubjectQuizPool(
  eligibleQuestions,
  { examId = "kh-advanced", sourceFilter = "all", selectedRounds = [], selectedUnitId = "" } = {}
) {
  const roundSet = new Set(
    (Array.isArray(selectedRounds) ? selectedRounds : [])
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n >= 1)
  );

  // Deduplicate official_past by (exam_round, question_number) preferring official HP-* over manual UPH-*
  const officialPastKeys = new Set();
  for (const q of eligibleQuestions || []) {
    if (isOfficialPastPackQuestion(q, examId)) {
      officialPastKeys.add(makePastExamKey(q.exam_id, q.past_exam?.exam_round, q.past_exam?.question_number));
    }
  }

  const out = [];
  for (const q of eligibleQuestions || []) {
    if (!q || (examId && q.exam_id !== examId)) continue;
    const isPast = q.source_type === "official_past";

    if (isPast && !isOfficialPastPackQuestion(q, examId)) {
      const key = makePastExamKey(q.exam_id, q.past_exam?.exam_round, q.past_exam?.question_number);
      if (officialPastKeys.has(key)) continue;
    }

    if (sourceFilter === "self" && isPast) continue;
    if (sourceFilter === "official_past" && !isPast) continue;

    if (isPast && roundSet.size > 0) {
      const rNum = Number(q.past_exam?.exam_round || 0);
      if (!roundSet.has(rNum)) continue;
    }

    if (selectedUnitId && q.unit_id !== selectedUnitId) continue;
    out.push(q);
  }
  return out;
}

/**
 * Splits an official past-exam question's media into stimulus plates (shown above) and
 * photo-choice grid images (shown directly above choice buttons ①~⑤, e.g. Q03/Q13; R80-D30 §5-2).
 */
export function splitPastExamMedia(mediaList) {
  const stimulusMedia = [];
  const choiceGridMedia = [];
  for (const m of mediaList || []) {
    if (!m || typeof m !== "object") continue;
    const p = String(m.path || "").toLowerCase();
    // Priority 1: Explicit filename role suffix _01 (stimulus) / _02 (choice grid) (APP-D08)
    if (/_01\.(png|jpg|jpeg|webp)$/i.test(p)) {
      stimulusMedia.push(m);
      continue;
    }
    if (/_02\.(png|jpg|jpeg|webp)$/i.test(p)) {
      choiceGridMedia.push(m);
      continue;
    }
    // Priority 2: Fallback text role ONLY when explicit _01/_02 filename suffix is absent
    const alt = String(m.alt || "");
    const cap = String(m.caption || "");
    const isChoiceGrid =
      /선택지\s*(사진|이미지|도판|모음)|보기\s*(사진|이미지|도판)/.test(alt) ||
      /선택지\s*(사진|이미지|도판|모음)|보기\s*(사진|이미지|도판)/.test(cap);
    if (isChoiceGrid) {
      choiceGridMedia.push(m);
    } else {
      stimulusMedia.push(m);
    }
  }
  return { stimulusMedia, choiceGridMedia };
}
