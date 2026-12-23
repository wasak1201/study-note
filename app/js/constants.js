export const APP_VERSION = "1.0.3";
export const DB_NAME = "studynote_db_v1";
export const DB_VERSION = 1;
export const BACKUP_FORMAT_VERSION = "1.0.0";

export const EXAM_LABELS = {
  "kh-advanced": "한국사능력검정시험 심화",
  "kbs-korean": "KBS한국어능력시험",
  "gas-practical": "가스기사 실기",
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
