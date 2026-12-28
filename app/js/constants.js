export const APP_VERSION = "1.4.1";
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

export const EXAM_ORDER = ["kh-advanced", "kbs-korean", "gas-practical"];

export const EXAM_LABELS = {
  "kh-advanced": "한국사능력검정시험 심화",
  "kbs-korean": "KBS한국어능력시험",
  "gas-practical": "가스기사 실기",
};

export const EXAM_SHORT_LABELS = {
  "kh-advanced": "한국사 심화",
  "kbs-korean": "KBS한국어",
  "gas-practical": "가스기사 실기",
};

export const EXAM_SUBTITLES = {
  "kh-advanced": "5지선다 · 사료·시대·비교",
  "kbs-korean": "5지선다 · 어휘·어법·독해",
  "gas-practical": "복합형 · 단답·서술·계산",
};

/**
 * Reference exam format for Timed Practice / Mock Exam mode.
 * When eligible verified questions < fullCount, UI labels it strictly as "시간 제한 연습 (가능 N문항)".
 */
export const EXAM_TIMED_DEFAULTS = {
  "kh-advanced": { fullCount: 50, fullMinutes: 80 },
  "kbs-korean": { fullCount: 100, fullMinutes: 120 },
  "gas-practical": { fullCount: 15, fullMinutes: 90 },
};

export const USER_PAST_PACK_PREFIX = "user-past-";

/**
 * Official past exam registration policy per certification.
 * Zero external scraping/bundling: users register only their personally verified official past items locally.
 */
export const EXAM_PAST_CONFIG = {
  "kh-advanced": {
    enabled: true,
    idPrefix: "UPH",
    defaultStandard: "KH-ADV-2026",
    defaultOrg: "국사편찬위원회",
    defaultSourceHint: "국사편찬위원회 한국사능력검정시험 자료실 (직접 확인)",
    defaultUnitId: "kh_past_general",
    defaultUnitTitle: "공식 기출 (직접 등록)",
    defaultUnits: [
      { unit_id: "kh_past_general", title: "공식 기출 (미분류)", order: 90 },
      { unit_id: "kh_prehistory", title: "선사 시대와 국가의 형성", order: 1 },
      { unit_id: "kh_ancient", title: "고대·남북국 시대", order: 2 },
      { unit_id: "kh_goryeo", title: "고려 시대", order: 3 },
      { unit_id: "kh_joseon_early", title: "조선 전기", order: 4 },
      { unit_id: "kh_joseon_late", title: "조선 후기", order: 5 },
      { unit_id: "kh_modern_open", title: "개항기 (근대 태동기)", order: 6 },
      { unit_id: "kh_colonial", title: "일제 강점기", order: 7 },
      { unit_id: "kh_contemporary", title: "현대 사회", order: 8 },
      { unit_id: "kh_special", title: "주제 특강 5종", order: 9 },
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

/**
 * Strict YYYY-MM-DD calendar date validation (rejects whitespace, 2026-02-30, etc.).
 */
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

/**
 * Strict ISO-8601 date-time validation (rejects empty/whitespace/malformed dates).
 */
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

/**
 * Exact milliseconds remaining until next KST 00:00:00.000.
 */
export function msUntilNextKstMidnight(now = new Date()) {
  const dayMs = 24 * 60 * 60 * 1000;
  const kstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const elapsed = ((kstMs % dayMs) + dayMs) % dayMs;
  return dayMs - elapsed;
}

/**
 * Returns current date in KST (UTC+9) as "YYYY-MM-DD".
 */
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
