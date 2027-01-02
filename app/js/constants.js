export const APP_VERSION = "1.7.5";
export const DB_NAME = "studynote_db_v1";
export const DB_VERSION = 2;
export const BACKUP_FORMAT_VERSION = "1.0.0";

export const DEFAULT_ACCENT_COLOR = "#3B6352";

export const STUDY_TYPE_LABELS = {
  timeline_flow: "연표 · 흐름 · 비교표",
  ox_compare: "규정 · 혼동 O/X 대비",
  formula_spec: "원리 · 공식 · 수치 암기",
};

export const CERT_DEFAULTS = {
  "kh-advanced": {
    cert_id: "kh-advanced",
    name: "한국사능력검정시험 심화",
    short_name: "한국사 심화",
    icon: "landmark",
    accent_color: "#3B6352",
    study_type: "timeline_flow",
  },
  "kbs-korean": {
    cert_id: "kbs-korean",
    name: "KBS한국어능력시험",
    short_name: "KBS한국어",
    icon: "book-open",
    accent_color: "#4A6274",
    study_type: "ox_compare",
  },
  "gas-practical": {
    cert_id: "gas-practical",
    name: "가스기사 실기",
    short_name: "가스기사 실기",
    icon: "gauge",
    accent_color: "#8C5532",
    study_type: "formula_spec",
  },
  "ca1-written": {
    cert_id: "ca1-written",
    name: "컴퓨터활용능력 1급 필기",
    short_name: "컴활 1급 필기",
    icon: "cpu",
    accent_color: "#2D5A7B",
    study_type: "formula_spec",
  },
};

/**
 * Canonical 9-Part classification for Korean History Advanced (kh-advanced).
 * Single source of truth shared by Concept Book, Quiz Hub, Home Stats, and Realistic Mock Exam.
 * Ordering is strictly by `order` (1..9), never by string comparison or load order.
 */
export const KH_CANONICAL_PARTS = [
  {
    unit_id: "kh_prehistory",
    part_code: "P01",
    order: 1,
    title: "Part 01. 선사 시대와 초기 국가",
    short_title: "선사·초기 국가",
    chapter_range: "ch01~ch03",
    expected_questions: 24,
    mock_quota: 3,
    era_group: "premodern",
  },
  {
    unit_id: "kh_ancient",
    part_code: "P02",
    order: 2,
    title: "Part 02. 고대·남북국 시대",
    short_title: "고대·남북국",
    chapter_range: "ch04~ch09",
    expected_questions: 49,
    mock_quota: 8,
    era_group: "premodern",
  },
  {
    unit_id: "kh_goryeo",
    part_code: "P03",
    order: 3,
    title: "Part 03. 고려 시대",
    short_title: "고려 시대",
    chapter_range: "ch10~ch15",
    expected_questions: 48,
    mock_quota: 7,
    era_group: "premodern",
  },
  {
    unit_id: "kh_joseon_early",
    part_code: "P04",
    order: 4,
    title: "Part 04. 조선 전기",
    short_title: "조선 전기",
    chapter_range: "ch16~ch21",
    expected_questions: 48,
    mock_quota: 6,
    era_group: "premodern",
  },
  {
    unit_id: "kh_joseon_late",
    part_code: "P05",
    order: 5,
    title: "Part 05. 조선 후기",
    short_title: "조선 후기",
    chapter_range: "ch22~ch27",
    expected_questions: 48,
    mock_quota: 6,
    era_group: "premodern",
  },
  {
    unit_id: "kh_modern_open",
    part_code: "P06",
    order: 6,
    title: "Part 06. 개항기·대한제국",
    short_title: "개항기·대한제국",
    chapter_range: "ch28~ch33",
    expected_questions: 48,
    mock_quota: 6,
    era_group: "modern",
  },
  {
    unit_id: "kh_colonial",
    part_code: "P07",
    order: 7,
    title: "Part 07. 일제 강점기",
    short_title: "일제 강점기",
    chapter_range: "ch34~ch37",
    expected_questions: 32,
    mock_quota: 6,
    era_group: "modern",
  },
  {
    unit_id: "kh_contemporary",
    part_code: "P08",
    order: 8,
    title: "Part 08. 현대 사회",
    short_title: "현대 사회",
    chapter_range: "ch38~ch40",
    expected_questions: 24,
    mock_quota: 5,
    era_group: "modern",
  },
  {
    unit_id: "kh_special",
    part_code: "P09",
    order: 9,
    title: "Part 09. 주제 특강",
    short_title: "주제 특강",
    chapter_range: "ch41~ch46",
    expected_questions: 40,
    mock_quota: 3,
    era_group: "thematic",
  },
];

export const KH_CANONICAL_PART_MAP = new Map(KH_CANONICAL_PARTS.map((p) => [p.unit_id, p]));

/**
 * Canonical 3-Subject classification for Computer Literacy Level 1 Written (ca1-written).
 * Official KCCI blueprint: 3 subjects × 20 questions = 60 questions, 5 pts each (100 pts/subject).
 */
export const CA1_CANONICAL_PARTS = [
  {
    unit_id: "ca1_computer",
    part_code: "P01",
    order: 1,
    title: "1과목. 컴퓨터 일반",
    short_title: "1과목 · 컴퓨터 일반",
    chapter_range: "ch01~ch09",
    mock_quota: 20,
  },
  {
    unit_id: "ca1_spreadsheet",
    part_code: "P02",
    order: 2,
    title: "2과목. 스프레드시트 일반",
    short_title: "2과목 · 스프레드시트",
    chapter_range: "ch10~ch18",
    mock_quota: 20,
  },
  {
    unit_id: "ca1_database",
    part_code: "P03",
    order: 3,
    title: "3과목. 데이터베이스 일반",
    short_title: "3과목 · 데이터베이스",
    chapter_range: "ch19~ch27",
    mock_quota: 20,
  },
];

export const CA1_CANONICAL_PART_MAP = new Map(CA1_CANONICAL_PARTS.map((p) => [p.unit_id, p]));

/**
 * Resolves canonical part metadata by official unit_id (never relying on arbitrary pack load order).
 */
export function getCanonicalPartMeta(examId, unitId, fallbackTitle = "", fallbackOrder = 99) {
  if (examId === "kh-advanced" && unitId && KH_CANONICAL_PART_MAP.has(unitId)) {
    const p = KH_CANONICAL_PART_MAP.get(unitId);
    return {
      unit_id: p.unit_id,
      partKey: p.unit_id,
      partCode: p.part_code,
      title: p.title,
      shortTitle: p.short_title,
      order: p.order,
    };
  }
  if (examId === "ca1-written" && unitId && CA1_CANONICAL_PART_MAP.has(unitId)) {
    const p = CA1_CANONICAL_PART_MAP.get(unitId);
    return {
      unit_id: p.unit_id,
      partKey: p.unit_id,
      partCode: p.part_code,
      title: p.title,
      shortTitle: p.short_title,
      order: p.order,
    };
  }
  return {
    unit_id: unitId || "general",
    partKey: unitId || fallbackTitle || "general",
    partCode: "",
    title: fallbackTitle || unitId || "기본 파트",
    shortTitle: fallbackTitle || unitId || "기본 파트",
    order: Number.isFinite(Number(fallbackOrder)) ? Number(fallbackOrder) : 99,
  };
}

/**
 * Classifies whether a pack is a legacy sample/pilot/preview/partial test pack.
 */
export function isLegacyOrSamplePack(pack) {
  if (!pack || typeof pack !== "object") return false;
  if (pack.is_sample === true || pack.guard_test_only === true) return true;
  const pid = String(pack.pack_id || "").toLowerCase();
  return (
    pid.includes("pilot") ||
    pid.includes("sample") ||
    pid.includes("preview") ||
    pid.includes("guard-test") ||
    /^kh-part01-(full|questions|textbook)/.test(pid)
  );
}

/**
 * Non-destructive active pack resolver per exam.
 * When a production content pack is installed alongside older pilot/sample/preview packs
 * for the same certification, active study/concepts/quiz/stats scope automatically selects
 * the production pack(s) + user-registered past packs without deleting any stored data.
 */
export function getActivePackIdsForExam(snapshot, examId) {
  const packs = (snapshot?.packs || []).filter((p) => {
    if (!examId) return true;
    if (p.cert_id === examId) return true;
    return Array.isArray(p.exam_ids) && p.exam_ids.includes(examId);
  });
  if (packs.length === 0) return new Set();

  const userPastPacks = packs.filter((p) => p.is_user_past_pack || String(p.pack_id || "").startsWith(USER_PAST_PACK_PREFIX));
  const contentPacks = packs.filter((p) => !userPastPacks.includes(p));
  const prodPacks = contentPacks.filter((p) => !isLegacyOrSamplePack(p));

  const chosen = prodPacks.length > 0 ? [...prodPacks, ...userPastPacks] : [...contentPacks, ...userPastPacks];

  // If multiple production full packs exist for the same exam, prioritize strictly by
  // latest SemVer pack_version -> latest installed_at -> standard_cert_zip tie-breaker
  // (never picking an older pack merely because it had more questions; Codex §150 #6).
  const fullProdPacks = prodPacks.filter((p) => (p.pack_type || "full") === "full");
  if (fullProdPacks.length > 1) {
    fullProdPacks.sort((a, b) => {
      const verCmp = compareSemver(b.pack_version, a.pack_version);
      if (verCmp !== null && verCmp !== 0) return verCmp;
      const instCmp = String(b.installed_at || "").localeCompare(String(a.installed_at || ""));
      if (instCmp !== 0) return instCmp;
      const aStd = a.pack_format === "standard_cert_zip" ? 1 : 0;
      const bStd = b.pack_format === "standard_cert_zip" ? 1 : 0;
      return bStd - aStd;
    });
    const winner = fullProdPacks[0];
    const nonFullProd = prodPacks.filter((p) => (p.pack_type || "full") !== "full");
    return new Set([winner.pack_id, ...nonFullProd.map((p) => p.pack_id), ...userPastPacks.map((p) => p.pack_id)]);
  }

  return new Set(chosen.map((p) => p.pack_id));
}

export const KH_MOCK_EXAM_CONFIG = {
  totalQuestions: 50,
  totalPoints: 100,
  pointDistribution: {
    3: 10, // 10 × 3점 = 30점
    2: 30, // 30 × 2점 = 60점
    1: 10, // 10 × 1점 = 10점
  },
  grades: [
    { minScore: 80, grade: "1급", passed: true, label: "심화 1급 합격" },
    { minScore: 70, grade: "2급", passed: true, label: "심화 2급 합격" },
    { minScore: 60, grade: "3급", passed: true, label: "심화 3급 합격" },
    { minScore: 0, grade: "불합격", passed: false, label: "불합격 (60점 미만)" },
  ],
};

export const CA1_MOCK_EXAM_CONFIG = {
  totalQuestions: 60,
  subjectCount: 3,
  perSubjectCount: 20,
  pointsPerQuestion: 5,
  subjectMaxPoints: 100,
  totalPoints: 300,
  subjectPassMin: 40, // 과목당 40점 미만 과락
  averagePassMin: 60, // 전 과목 평균 60점 이상 합격 (300점 중 180점 이상)
};

export const PACK_TYPE_LABELS = {
  full: "전체 통합본 팩",
  questions: "문제 팩",
  textbook: "기본서 팩",
};

export const MASTERY_LABELS = {
  known: "잘 앎",
  unsure: "애매함",
  unknown: "모름",
};

export const EXAM_ORDER = ["kh-advanced", "ca1-written", "kbs-korean", "gas-practical"];

export const EXAM_LABELS = {
  "kh-advanced": "한국사능력검정시험 심화",
  "ca1-written": "컴퓨터활용능력 1급 필기",
  "kbs-korean": "KBS한국어능력시험",
  "gas-practical": "가스기사 실기",
};

export const EXAM_SHORT_LABELS = {
  "kh-advanced": "한국사 심화",
  "ca1-written": "컴활 1급 필기",
  "kbs-korean": "KBS한국어",
  "gas-practical": "가스기사 실기",
};

export const EXAM_SUBTITLES = {
  "kh-advanced": "5지선다 · 사료·시대·비교",
  "ca1-written": "4지선다 · 컴퓨터·엑셀·액세스",
  "kbs-korean": "5지선다 · 어휘·어법·독해",
  "gas-practical": "복합형 · 단답·서술·계산",
};

export const EXAM_TIMED_DEFAULTS = {
  "kh-advanced": { fullCount: 50, fullMinutes: 80 },
  "ca1-written": { fullCount: 60, fullMinutes: 60 },
  "kbs-korean": { fullCount: 100, fullMinutes: 120 },
  "gas-practical": { fullCount: 15, fullMinutes: 90 },
};

export const USER_PAST_PACK_PREFIX = "user-past-";

export const EXAM_PAST_CONFIG = {
  "kh-advanced": {
    enabled: true,
    idPrefix: "UPH",
    officialIdPrefix: "HP",
    requiredLevel: "심화",
    totalQuestions: 50,
    totalPoints: 100,
    allowedPoints: [1, 2, 3],
    choiceCount: 5,
    defaultStandard: "KH-ADV-2026",
    defaultOrg: "국사편찬위원회",
    defaultSourceHint: "국사편찬위원회 한국사능력검정시험 자료실 (직접 확인)",
    defaultUnitId: "kh_past_general",
    defaultUnitTitle: "공식 기출 (직접 등록)",
    defaultUnits: [
      { unit_id: "kh_past_general", title: "공식 기출 (미분류)", order: 90 },
      ...KH_CANONICAL_PARTS.map((p) => ({ unit_id: p.unit_id, title: p.title, order: p.order })),
    ],
  },
  "kbs-korean": {
    enabled: false,
    idPrefix: "UPK",
    defaultStandard: "KBS-2026",
    defaultOrg: "KBS한국어진흥원",
    reason:
      "KBS한국어능력시험은 공식 기출 전체 공개·이용 조건 확인 전까지 직접 기출 등록을 제한합니다. 저작권이 확인된 변형·이론 문제팩을 이용해 주세요.",
  },
  "gas-practical": {
    enabled: false,
    idPrefix: "UPG",
    defaultStandard: "GAS-2027-2029",
    defaultOrg: "한국산업인력공단(큐넷)",
    reason:
      "가스기사 실기는 공식 원문 기출 공개 범위 및 2027 출제기준 판본 확인 전까지 직접 기출 등록을 제한합니다.",
  },
};

export const QUESTION_TYPE_LABELS = {
  mcq: "객관식",
  short: "단답형",
  essay: "서술형",
  calculation: "계산형",
  composite: "소문항 복합형",
};

export const REPORT_REASON_LABELS = {
  answer_suspect: "정답 의심 / 복수 정답",
  typo_or_unclear: "오타 / 중의적 표현",
  explanation_error: "해설 오류 / 근거 부족",
  law_outdated: "법령·출제기준 개정 필요",
};

const RE_YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_ISO_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const RE_SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function isValidYmdDate(str) {
  if (typeof str !== "string") return false;
  const m = RE_YMD.exec(str);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

export function isValidIsoDateTime(str) {
  if (typeof str !== "string") return false;
  if (!RE_ISO_DT.test(str)) return false;
  const datePart = str.slice(0, 10);
  if (!isValidYmdDate(datePart)) return false;
  return Number.isFinite(Date.parse(str));
}

export function compareSemver(a, b) {
  const ma = RE_SEMVER.exec(String(a ?? ""));
  const mb = RE_SEMVER.exec(String(b ?? ""));
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function isValidSemver(str) {
  return typeof str === "string" && RE_SEMVER.test(str);
}

export function msUntilNextKstMidnight(now = new Date()) {
  const dayMs = 24 * 60 * 60 * 1000;
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const elapsed = ((kstMs % dayMs) + dayMs) % dayMs;
  return dayMs - elapsed;
}

export function getKstDateString(date = new Date()) {
  const kstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const d = new Date(kstMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function getKstIsoNow(date = new Date()) {
  const kstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const d = new Date(kstMs);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`
  );
}

export function addDaysKst(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d + days);
  const next = new Date(utc);
  const ny = next.getUTCFullYear();
  const nm = String(next.getUTCMonth() + 1).padStart(2, "0");
  const nd = String(next.getUTCDate()).padStart(2, "0");
  return `${ny}-${nm}-${nd}`;
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Escapes ALL HTML first and then restores ONLY bare `<u>...</u>` pairs (no attributes)
 * for official past-exam underlined terms while guaranteeing zero XSS risk (R80-D30).
 */
export function renderSafeUnderlineHtml(str) {
  return escapeHtml(str).replace(/&lt;u&gt;([\s\S]*?)&lt;\/u&gt;/g, "<u>$1</u>");
}

export function createSessionId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function makePassageKey(packId, passageId) {
  return `${packId || ""}::${passageId}`;
}

export function makeMediaKey(packId, packVersion, mediaPath) {
  return `${packId || ""}@${packVersion || ""}::${mediaPath}`;
}
