import {
  EXAM_LABELS,
  EXAM_PAST_CONFIG,
  USER_PAST_PACK_PREFIX,
  addDaysKst,
  getKstDateString,
  getKstIsoNow,
  isValidYmdDate,
} from "./constants.js";
import { checkQuestionEligibility } from "./guard.js";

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

  for (const q of snapshot?.questions || []) {
    if (!q || q.exam_id !== examId || q.source_type !== "official_past") continue;
    const roundNum = Number(q.past_exam?.exam_round || 0);
    if (!Number.isInteger(roundNum) || roundNum < 1) continue;

    if (!byRound.has(roundNum)) {
      byRound.set(roundNum, {
        examRound: roundNum,
        examDate: q.past_exam?.exam_date || null,
        items: [],
        eligible: [],
        blocked: [],
      });
    }
    const bucket = byRound.get(roundNum);
    if (!bucket.examDate && q.past_exam?.exam_date) {
      bucket.examDate = q.past_exam.exam_date;
    }

    const progress = snapshot.progressMap?.get(q.id) || null;
    const guard = checkQuestionEligibility(q, {
      tombstoneKeys: snapshot.tombstoneKeys || new Set(),
      progress,
      passageMap: snapshot.passageMap || new Map(),
      mediaKeys: snapshot.mediaKeys || new Set(),
      todayKst,
      tombstoneMeta: snapshot.tombstoneMeta,
      targetStandardsByExam: snapshot.targetStandardsByExam,
    });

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
