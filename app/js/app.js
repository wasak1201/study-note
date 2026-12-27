import {
  APP_VERSION,
  EXAM_LABELS,
  EXAM_ORDER,
  EXAM_PAST_CONFIG,
  EXAM_SHORT_LABELS,
  EXAM_SUBTITLES,
  EXAM_TIMED_DEFAULTS,
  MASTERY_LABELS,
  PACK_TYPE_LABELS,
  QUESTION_TYPE_LABELS,
  REPORT_REASON_LABELS,
  createSessionId,
  escapeHtml,
  getKstDateString,
  getKstIsoNow,
  makeMediaKey,
  makePassageKey,
  msUntilNextKstMidnight,
} from "./constants.js";
import {
  applyPcTombstonesAtomic,
  deletePackAtomic,
  getMediaBlob,
  importPackAtomic,
  loadSnapshot,
  recordSubmissionAtomic,
  reportQuestionAtomic,
  restoreBackupAtomic,
  saveUserPastQuestionAtomic,
  setMasteryAtomic,
  setSetting,
  toggleFavoriteAtomic,
  validatePackTypeAndContents,
} from "./db.js";
import { checkQuestionEligibility } from "./guard.js";
import {
  buildMasteryExportJson,
  buildTodayTenIds,
  computeMasterySummary,
  computeStudyStats,
  getActiveReports,
  partitionQuestionsByGuard,
} from "./engine.js";
import { buildBackupJson, validateBackupPayload } from "./backup.js";
import { initOfflineKatex, isKatexLoaded, renderMathBlockHtml } from "./math_renderer.js";
import { readZipFile } from "./zip_reader.js";
import {
  buildUserPastExportBank,
  getUserPastPackId,
  groupPastQuestionsByRound,
  validateAndBuildPastQuestion,
} from "./past_exam.js";
import {
  buildVerifiedConceptCatalog,
  filterConcepts,
  getExamConceptCollections,
  isPartExpanded,
  renderConceptDetailHtml,
  renderConceptInlineHtml,
  renderConceptVisualHtml,
  renderResponsiveTableHtml,
  togglePartExpansion,
} from "./concepts.js";

const SYNC_CHANNEL_NAME = "studynote-db-sync";
const syncChannel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(SYNC_CHANNEL_NAME) : null;

function svgIcon(name, cls = "") {
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="./icons/sprite.svg#icon-${name}"/></svg>`;
}

const CERT_SVG_ICONS = {
  "kh-advanced": svgIcon("landmark", "ico-lg"),
  "kbs-korean": svgIcon("book-open", "ico-lg"),
  "gas-practical": svgIcon("gauge", "ico-lg"),
};

const STAR_OUTLINE_SVG = svgIcon("star");
const STAR_FILLED_SVG = svgIcon("star-filled");
const CHEVRON_RIGHT_SVG = svgIcon("chevron-right");

const state = {
  tab: "home", // "home" | "concepts" | "study" | "review" | "stats" | "settings" | "quiz"
  prevTab: "home",
  homeMode: "concepts", // "concepts" | "study" (01_home segmented toggle)
  snapshot: null,
  uiPrefs: { fontScale: 2, theme: "light", selectedExam: "kh-advanced" },
  studyForm: {
    examId: "kh-advanced",
    section: "subject", // "subject" | "past" | "mock"
    unitId: "",
    unitCount: 10,
    unitOrder: "random",
    difficulty: 0, // 0=전체, 1=기초, 2=적용, 3=복합
    randomCount: 10,
    mockCount: 0, // 0=가능 전체(또는 공식 회차)
    expandedPastRound: null,
  },
  conceptForm: {
    examId: "kh-advanced",
    unitId: "",
    collection: "all", // exam-tailored collections
    query: "",
    viewMode: "summary", // "summary" | "full"
    focusedConceptId: null,
    openConceptId: null, // null = Part accordion TOC view; string = focused detail view
    expandedParts: new Set(),
    filterCollapsedParts: new Set(), // temporary collapse overrides while search/filter auto-expands
  },
  conceptState: {
    viewMode: "summary",
    lastConceptId: null,
    lastExamId: null,
    lastScrollY: 0,
    notes: {},
  },
  conceptReturnContext: null,
  quizReturnContext: null,
  editingPastQuestion: null,
  reviewForm: {
    examId: "kh-advanced",
    listFilter: "unresolved", // "unresolved" | "due" | "favorite"
  },
  quiz: null,
  pendingRestorePayload: null,
  reportTargetQuestion: null,
  objectUrls: [],
  swReady: false,
  storagePersisted: false,
  currentKstDate: getKstDateString(),
};

const els = {
  main: document.getElementById("main-content"),
  headerTitle: document.getElementById("header-title"),
  btnBack: document.getElementById("btn-back"),
  btnHeaderJump: document.getElementById("btn-header-jump"),
  headerJumpText: document.getElementById("header-jump-text"),
  btnOpenSettings: document.getElementById("btn-open-settings"),
  printSheet: document.getElementById("print-sheet"),
  streakPill: document.getElementById("streak-pill"),
  offlineBadge: document.getElementById("offline-badge"),
  offlineBadgeText: document.getElementById("offline-badge-text"),
  quizTopActions: document.getElementById("quiz-top-actions"),
  quizTimerPill: document.getElementById("quiz-timer-pill"),
  quizCounterPill: document.getElementById("quiz-counter-pill"),
  btnTopFav: document.getElementById("btn-top-fav"),
  btnTopReport: document.getElementById("btn-top-report"),
  quizProgressTrack: document.getElementById("quiz-progress-track"),
  quizProgressFill: document.getElementById("quiz-progress-fill"),
  quizBottomBar: document.getElementById("quiz-bottom-bar"),
  bottomNav: document.getElementById("bottom-nav"),
  metaThemeColor: document.getElementById("meta-theme-color"),
  jumpModal: document.getElementById("jump-modal"),
  jumpModalTitle: document.getElementById("jump-modal-title"),
  jumpModalBody: document.getElementById("jump-modal-body"),
  toast: document.getElementById("toast"),
  imageModal: document.getElementById("image-modal"),
  imageModalImg: document.getElementById("image-modal-img"),
  imageModalSvg: document.getElementById("image-modal-svg"),
  imageModalAlt: document.getElementById("image-modal-alt"),
  imageModalCaption: document.getElementById("image-modal-caption"),
  pastExamModal: document.getElementById("past-exam-modal"),
  pastModalTitle: document.getElementById("past-modal-title"),
  pastModalExamNote: document.getElementById("past-modal-exam-note"),
  pastExamForm: document.getElementById("past-exam-form"),
  reportModal: document.getElementById("report-modal"),
  reportForm: document.getElementById("report-form"),
  reportReason: document.getElementById("report-reason"),
  reportNote: document.getElementById("report-note"),
  restoreModal: document.getElementById("restore-modal"),
  restoreModalBody: document.getElementById("restore-modal-body"),
  btnConfirmRestore: document.getElementById("btn-confirm-restore"),
};

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3000);
}

function revokeObjectUrls() {
  for (const url of state.objectUrls) {
    URL.revokeObjectURL(url);
  }
  state.objectUrls = [];
}

function applyUiPrefs() {
  const isDark = state.uiPrefs.theme === "dark";
  document.body.dataset.fontScale = String(state.uiPrefs.fontScale || 2);
  document.body.dataset.theme = isDark ? "dark" : "light";
  if (els.metaThemeColor) {
    els.metaThemeColor.setAttribute("content", isDark ? "#111418" : "#F7F8FA");
  }
}

function openModal(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

function closeModal(id) {
  document.getElementById(id)?.classList.add("hidden");
}

function notifyDbChanged(reason = "update") {
  const payload = { type: "DB_CHANGED", reason, ts: Date.now() };
  try {
    syncChannel?.postMessage(payload);
  } catch {
    // Ignore channel errors
  }
  try {
    localStorage.setItem("studynote_sync_ping", JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

async function refreshSnapshot() {
  state.snapshot = await loadSnapshot();
  if (state.snapshot.settings.ui_prefs) {
    state.uiPrefs = { ...state.uiPrefs, ...state.snapshot.settings.ui_prefs };
  }
  if (state.snapshot.settings.concept_state) {
    state.conceptState = {
      viewMode: "summary",
      lastConceptId: null,
      lastExamId: null,
      lastScrollY: 0,
      notes: {},
      ...state.snapshot.settings.concept_state,
      notes: { ...(state.snapshot.settings.concept_state.notes || {}) },
    };
    state.conceptForm.viewMode = state.conceptState.viewMode || "summary";
  }
  if (!state.studyForm.examId) {
    state.studyForm.examId = state.uiPrefs.selectedExam || "kh-advanced";
  }
  if (!state.conceptForm.examId) {
    state.conceptForm.examId = state.uiPrefs.selectedExam || "kh-advanced";
  }
  if (!state.reviewForm.examId) {
    state.reviewForm.examId = state.uiPrefs.selectedExam || "kh-advanced";
  }
  applyUiPrefs();
}

async function persistConceptState() {
  await setSetting("concept_state", state.conceptState);
  if (state.snapshot?.settings) {
    state.snapshot.settings.concept_state = structuredClone(state.conceptState);
  }
}

async function revalidateActiveView(reason = "") {
  if (!state.snapshot) return;
  await refreshSnapshot();
  if (reason === "kst_midnight" && state.tab === "quiz") {
    showToast("한국 시간 자정이 경과하여 문항 유효 기간을 다시 확인했습니다.");
  }
  render();
}

let midnightTimer = null;
function scheduleNextKstMidnightCheck() {
  clearTimeout(midnightTimer);
  const delayMs = msUntilNextKstMidnight();
  midnightTimer = setTimeout(() => {
    const nowKst = getKstDateString();
    if (nowKst !== state.currentKstDate) {
      state.currentKstDate = nowKst;
      revalidateActiveView("kst_midnight").catch(() => {});
    }
    scheduleNextKstMidnightCheck();
  }, delayMs);
}

let quizCountdownTimer = null;
function clearQuizCountdown() {
  if (quizCountdownTimer) {
    clearInterval(quizCountdownTimer);
    quizCountdownTimer = null;
  }
}

function formatMmSs(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function startQuizCountdownIfNeeded() {
  clearQuizCountdown();
  const sess = state.quiz?.session;
  if (!sess || !sess.timer_end_ms) {
    els.quizTimerPill.classList.add("hidden");
    return;
  }
  const tick = () => {
    if (!state.quiz || state.tab !== "quiz") {
      clearQuizCountdown();
      return;
    }
    const remSec = Math.ceil((sess.timer_end_ms - Date.now()) / 1000);
    els.quizTimerPill.classList.remove("hidden");
    if (remSec <= 0) {
      els.quizTimerPill.textContent = "시간 종료";
      els.quizTimerPill.classList.add("urgent");
      clearQuizCountdown();
      if (!state.quiz.timeExpiredNotified) {
        state.quiz.timeExpiredNotified = true;
        showToast("제한 시간이 종료되었습니다. 남은 문항을 검토하거나 제출할 수 있습니다.");
      }
    } else {
      els.quizTimerPill.textContent = formatMmSs(remSec);
      els.quizTimerPill.classList.toggle("urgent", remSec <= 60);
    }
  };
  tick();
  quizCountdownTimer = setInterval(tick, 1000);
}

function updateOfflineBadge(detail = null) {
  const online = navigator.onLine;
  if (state.swReady) {
    els.offlineBadgeText.textContent = online ? "오프라인 준비" : "오프라인";
    els.offlineBadge.className = "status-pill ready";
  } else {
    els.offlineBadgeText.textContent = detail || (online ? "준비 중" : "오프라인");
    els.offlineBadge.className = "status-pill warn";
  }
}

function verifySwCacheWithTimeout(sw, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!sw) return resolve(false);
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), timeoutMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(Boolean(event.data && event.data.ready === true));
    };
    try {
      sw.postMessage({ type: "CHECK_OFFLINE_READY" }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

async function registerServiceWorkerAsync() {
  if (!("serviceWorker" in navigator)) {
    state.swReady = false;
    updateOfflineBadge("SW 미지원");
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    const activeSw = readyReg?.active || reg.active;
    state.swReady = await verifySwCacheWithTimeout(activeSw, 3000);
  } catch {
    state.swReady = false;
  }
  updateOfflineBadge();
}

async function requestPersistentStorage() {
  if (navigator.storage && navigator.storage.persist) {
    try {
      state.storagePersisted = await navigator.storage.persist();
    } catch {
      state.storagePersisted = false;
    }
  }
}

function setTab(tabName, options = {}) {
  revokeObjectUrls();
  if (tabName !== "quiz") {
    clearQuizCountdown();
    if (!options.keepPrevTab && tabName !== "settings") {
      state.prevTab = tabName;
    }
  }
  state.tab = tabName;
  const isQuiz = tabName === "quiz";
  const isSettings = tabName === "settings";
  const isConcepts = tabName === "concepts";
  const isHome = tabName === "home";

  els.btnBack.classList.toggle("hidden", !isQuiz && !isSettings && !(isConcepts && state.conceptForm.openConceptId));
  els.bottomNav.classList.toggle("hidden", isQuiz || isSettings);
  els.quizBottomBar.classList.toggle("hidden", !isQuiz);
  els.quizTopActions.classList.toggle("hidden", !isQuiz);
  els.quizProgressTrack.classList.toggle("hidden", !isQuiz);
  els.btnHeaderJump.classList.toggle("hidden", !isQuiz && !(isConcepts && state.conceptForm.openConceptId));
  els.btnOpenSettings.classList.toggle("hidden", isQuiz || isSettings);
  els.offlineBadge.classList.toggle("hidden", isQuiz || isSettings || isConcepts || isHome);
  els.streakPill.classList.add("hidden");
  els.main.classList.toggle("quiz-mode", isQuiz);
  els.main.classList.toggle("textbook-mode", isConcepts);

  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  }

  const titles = {
    home: "합격노트",
    concepts: "개념서",
    study: "문제 학습",
    review: "오답 · 복습",
    stats: "학습 통계",
    settings: "설정",
    quiz: "",
  };
  els.headerTitle.textContent = titles[tabName] ?? "합격노트";
  render();
  if (typeof options.scrollY === "number") {
    requestAnimationFrame(() => window.scrollTo({ top: options.scrollY, behavior: "instant" }));
  } else if (!options.preserveScroll) {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

function isExamLocked(examId) {
  const meta = state.snapshot?.tombstoneMeta;
  if (!meta) return false;
  if (meta.pc_confirmed === false) return true;
  if (examId && meta.by_exam && Object.prototype.hasOwnProperty.call(meta.by_exam, examId)) {
    return meta.by_exam[examId]?.pc_confirmed !== true;
  }
  if (!examId && meta.by_exam) {
    const vals = Object.values(meta.by_exam);
    return vals.length > 0 && vals.every((v) => v.pc_confirmed !== true);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Quiz Session Lifecycle (All Codex-Audited Guards Preserved 100%)
// ---------------------------------------------------------------------------

async function startSession(questionIds, modeLabel = "일반 학습", options = {}) {
  if (!questionIds || questionIds.length === 0) {
    showToast("출제 가능한 검증 완료 문항이 없습니다.");
    return;
  }

  const qMap = new Map(state.snapshot.questions.map((q) => [q.id, q]));
  const questionRevisions = {};
  const validIds = [];
  for (const qid of questionIds) {
    const q = qMap.get(qid);
    if (!q) continue;
    validIds.push(qid);
    questionRevisions[qid] = q.revision;
  }
  if (validIds.length === 0) {
    showToast("출제 가능한 검증 완료 문항이 없습니다.");
    return;
  }

  const timerMinutes = Number(options.timerMinutes || 0);
  const session = {
    session_id: createSessionId(),
    mode_label: modeLabel,
    exam_id: options.examId ?? null,
    question_ids: validIds,
    question_revisions: questionRevisions,
    current_index: 0,
    started_at: getKstIsoNow(),
    timer_minutes: timerMinutes > 0 ? timerMinutes : null,
    timer_end_ms: timerMinutes > 0 ? Date.now() + timerMinutes * 60 * 1000 : null,
    draft_choice: null,
    results: {},
  };

  await setSetting("active_session", session);
  state.snapshot.settings.active_session = structuredClone(session);
  notifyDbChanged("session_start");
  openQuizSession(session);
}

function openQuizSession(session) {
  const prevRes = session.results?.[session.current_index] || null;
  state.quiz = {
    session: structuredClone({ ...session, results: { ...(session.results || {}) } }),
    selectedChoice: prevRes?.selectedChoiceId || session.draft_choice || null,
    struckChoices: new Set(),
    revealed: Boolean(prevRes),
    checkedKeywords: new Set(),
    busy: false,
    passageCollapsed: false,
    timeExpiredNotified: false,
  };
  setTab("quiz");
  startQuizCountdownIfNeeded();
}

function getCurrentQuestionWithGuard() {
  if (!state.quiz) return null;
  const { session } = state.quiz;
  const qid = session.question_ids[session.current_index];
  const pinnedRevision = session.question_revisions?.[qid];
  const question = state.snapshot.questions.find((q) => q.id === qid) || null;
  const progress = question ? state.snapshot.progressMap.get(question.id) || null : null;

  // Codex-audited auto-reset on missing/invalid pinned revision
  if (!Number.isInteger(pinnedRevision) || pinnedRevision < 1) {
    if (state.snapshot?.settings?.active_session !== null) {
      state.snapshot.settings.active_session = null;
      setSetting("active_session", null)
        .then(() => notifyDbChanged("session_reset"))
        .catch(() => {});
    }
    return {
      qid,
      question,
      progress,
      pinnedRevision: null,
      guard: {
        eligible: false,
        code: "SESSION_REVISION_MISSING",
        reason: "세션에 문항 판번호가 고정되어 있지 않아 세션을 자동으로 안전 초기화했습니다. 홈에서 다시 시작해 주세요.",
      },
    };
  }

  if (question && Number(question.revision) !== Number(pinnedRevision)) {
    return {
      qid,
      question,
      progress,
      pinnedRevision,
      guard: {
        eligible: false,
        code: "REVISION_MISMATCH",
        reason: `문항 판이 변경되었습니다(세션 rev.${pinnedRevision} ≠ 현재 rev.${question.revision}). 새 세션으로 다시 시작해 주세요.`,
      },
    };
  }

  const guard = checkQuestionEligibility(question, {
    tombstoneKeys: state.snapshot.tombstoneKeys,
    progress,
    passageMap: state.snapshot.passageMap,
    mediaKeys: state.snapshot.mediaKeys,
    todayKst: getKstDateString(),
    tombstoneMeta: state.snapshot.tombstoneMeta,
    targetStandardsByExam: state.snapshot.targetStandardsByExam,
  });

  return { qid, question, progress, pinnedRevision, guard };
}

async function persistDraftChoice(choiceId) {
  if (!state.quiz || state.quiz.busy) return;
  state.quiz.session.draft_choice = choiceId;
  await setSetting("active_session", state.quiz.session);
  state.snapshot.settings.active_session = structuredClone(state.quiz.session);
}

async function handleSubmitAnswer(result, gradingMode, selectedChoiceId = null) {
  if (!state.quiz || state.quiz.busy) return;
  const ctx = getCurrentQuestionWithGuard();
  if (!ctx || !ctx.question) return;

  state.quiz.busy = true;
  render();

  try {
    const idx = state.quiz.session.current_index;
    const pinnedRevision = state.quiz.session.question_revisions?.[ctx.question.id];

    const candidateSession = {
      ...state.quiz.session,
      draft_choice: null,
      results: {
        ...state.quiz.session.results,
        [idx]: { result, selectedChoiceId, gradingMode, revision: pinnedRevision },
      },
    };

    const res = await recordSubmissionAtomic({
      sessionId: state.quiz.session.session_id,
      itemIndex: idx,
      questionId: ctx.question.id,
      expectedRevision: pinnedRevision,
      result,
      gradingMode,
      selectedChoiceId,
      activeSessionUpdate: candidateSession,
    });

    if (res.status === "invalid_session") {
      state.quiz = null;
      await refreshSnapshot();
      notifyDbChanged("session_reset");
      showToast(res.guard.reason);
      setTab("home");
      return;
    } else if (res.status === "duplicate" && res.log) {
      state.quiz.session.results[idx] = {
        result: res.log.result,
        selectedChoiceId: res.log.selected_choice_id,
        gradingMode: res.log.grading_mode,
        revision: res.log.revision,
      };
      state.quiz.selectedChoice = res.log.selected_choice_id;
      state.quiz.revealed = true;
      showToast("이미 제출된 문항입니다 (기존 저장 결과를 표시합니다).");
    } else if (res.status === "revision_mismatch" || res.status === "blocked") {
      showToast(`제출 차단: ${res.guard.reason}`);
      await refreshSnapshot();
      return;
    } else if (res.status === "saved") {
      state.quiz.session = res.session || candidateSession;
      state.quiz.selectedChoice = res.log.selected_choice_id;
      state.quiz.revealed = true;
      notifyDbChanged("submission");
    }

    await refreshSnapshot();
  } catch (err) {
    showToast(`저장 실패 (입력 보존됨): ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
    }
  }
}

async function moveQuizIndex(delta) {
  if (!state.quiz || state.quiz.busy) return;
  const nextIdx = state.quiz.session.current_index + delta;
  if (nextIdx < 0) return;

  state.quiz.busy = true;
  render();

  try {
    if (nextIdx >= state.quiz.session.question_ids.length) {
      await setSetting("active_session", null);
      state.snapshot.settings.active_session = null;
      state.quiz = null;
      notifyDbChanged("session_finish");
      await refreshSnapshot();
      showToast("학습 세션을 완료했습니다.");
      exitQuizToReturnTarget();
      return;
    }

    state.quiz.session.current_index = nextIdx;
    state.quiz.session.draft_choice = null;
    const prevRes = state.quiz.session.results?.[nextIdx] || null;
    state.quiz.selectedChoice = prevRes?.selectedChoiceId || null;
    state.quiz.struckChoices = new Set();
    state.quiz.checkedKeywords = new Set();
    state.quiz.revealed = Boolean(prevRes);

    await setSetting("active_session", state.quiz.session);
    state.snapshot.settings.active_session = structuredClone(state.quiz.session);
  } catch (err) {
    showToast(`이동 저장 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }
}

async function jumpToQuizIndex(targetIdx) {
  if (!state.quiz || state.quiz.busy) return;
  const total = state.quiz.session.question_ids.length;
  if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= total) return;

  state.quiz.busy = true;
  closeModal("jump-modal");
  render();

  try {
    state.quiz.session.current_index = targetIdx;
    state.quiz.session.draft_choice = null;
    const prevRes = state.quiz.session.results?.[targetIdx] || null;
    state.quiz.selectedChoice = prevRes?.selectedChoiceId || null;
    state.quiz.struckChoices = new Set();
    state.quiz.checkedKeywords = new Set();
    state.quiz.revealed = Boolean(prevRes);

    await setSetting("active_session", state.quiz.session);
    state.snapshot.settings.active_session = structuredClone(state.quiz.session);
  } catch (err) {
    showToast(`문항 이동 저장 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }
}

function openHeaderJumpModal() {
  if (state.tab === "quiz" && state.quiz) {
    const { session } = state.quiz;
    const total = session.question_ids.length;
    els.jumpModalTitle.textContent = `문항 빠른 이동 (${session.current_index + 1} / ${total})`;
    els.jumpModalBody.innerHTML = `
      <div class="jump-grid">
        ${Array.from({ length: total }, (_, i) => {
          const r = session.results?.[i];
          let cls = "jump-num-btn";
          if (i === session.current_index) cls += " current";
          else if (r?.result === "correct") cls += " done-correct";
          else if (r) cls += " done-wrong";
          return `<button class="${cls}" type="button" data-jump-qidx="${i}">${i + 1}</button>`;
        }).join("")}
      </div>
    `;
    for (const btn of els.jumpModalBody.querySelectorAll("[data-jump-qidx]")) {
      btn.addEventListener("click", () => jumpToQuizIndex(Number(btn.dataset.jumpQidx)));
    }
    openModal("jump-modal");
    return;
  }

  if (state.tab === "concepts") {
    const examId = state.conceptForm.examId || state.uiPrefs.selectedExam || "kh-advanced";
    const catalog = buildVerifiedConceptCatalog(state.snapshot);
    const examConcepts = catalog.concepts.filter((c) => c.examId === examId);
    els.jumpModalTitle.textContent = `${EXAM_SHORT_LABELS[examId] || "개념서"} 개념 빠른 이동`;
    els.jumpModalBody.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button class="btn ${!state.conceptForm.openConceptId ? "btn-primary" : "btn-secondary"} btn-block" type="button" data-jump-cid="">
          목차로 돌아가기 (총 ${examConcepts.length}개념)
        </button>
        ${examConcepts
          .map(
            (c) => `
              <button class="btn ${
                state.conceptForm.openConceptId === c.conceptId ? "btn-primary" : "btn-secondary"
              } btn-block" type="button" data-jump-cid="${escapeHtml(c.conceptId)}">
                ${escapeHtml(c.title)}
              </button>
            `
          )
          .join("")}
      </div>
    `;
    for (const btn of els.jumpModalBody.querySelectorAll("[data-jump-cid]")) {
      btn.addEventListener("click", () => {
        const cid = btn.dataset.jumpCid || null;
        state.conceptForm.openConceptId = cid;
        state.conceptForm.focusedConceptId = cid;
        closeModal("jump-modal");
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }
    openModal("jump-modal");
  }
}

// ---------------------------------------------------------------------------
// Pack Import, PC Tombstones Confirmation, Backup Export/Restore
// ---------------------------------------------------------------------------

async function handlePackFileSelect(file, expectedPackType = null) {
  if (!file) return;
  try {
    const zip = await readZipFile(file);
    const manifestText = zip.getText("manifest.json");
    const questionsText = zip.getText("questions.json");
    const conceptsText = zip.getText("concepts.json");
    const tombstonesText = zip.getText("tombstones.json");

    if (!manifestText || (!questionsText && !conceptsText)) {
      throw new Error("필수 파일(manifest.json 및 questions.json/concepts.json)이 누락된 팩입니다.");
    }
    if (!tombstonesText) {
      throw new Error("필수 파일(tombstones.json)이 누락되었습니다. 최신 PC 빌더로 생성한 팩만 불러올 수 있습니다.");
    }

    const manifest = JSON.parse(manifestText);
    const questions = questionsText ? JSON.parse(questionsText) : [];
    const concepts = conceptsText ? JSON.parse(conceptsText) : [];
    const units = JSON.parse(zip.getText("units.json") || "[]");
    const passages = JSON.parse(zip.getText("passages.json") || "[]");
    const tombstonesPayload = JSON.parse(tombstonesText);

    if (!manifest.pack_id || !manifest.pack_version || !Array.isArray(questions) || !Array.isArray(concepts)) {
      throw new Error("학습 팩 형식이 올바르지 않습니다.");
    }

    // Pre-validate pack_type vs actual questions/concepts contents before media allocation or DB write
    validatePackTypeAndContents({ manifest, questions, concepts, expectedPackType });

    const mediaEntries = [];
    for (const [name, bytes] of zip.files.entries()) {
      if (!name.startsWith("assets/")) continue;
      const ext = name.split(".").pop()?.toLowerCase() || "";
      const mimeMap = {
        webp: "image/webp",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        svg: "image/svg+xml",
      };
      const mime_type = mimeMap[ext] || "application/octet-stream";
      mediaEntries.push({
        path: name,
        mime_type,
        blob: new Blob([bytes], { type: mime_type }),
      });
    }

    const summary = await importPackAtomic({
      manifest,
      units,
      passages,
      questions,
      concepts,
      tombstonesPayload,
      mediaEntries,
      expectedPackType,
    });
    notifyDbChanged("pack_import");
    await refreshSnapshot();

    const { eligible, blocked } = partitionQuestionsByGuard(state.snapshot);
    const lockNote =
      summary.locked_exams.length > 0
        ? ` · 구세대 잠금 유지(${summary.locked_exams.join(",")})`
        : "";
    showToast(
      `${PACK_TYPE_LABELS[summary.pack_type] || "학습 팩"} 설치 완료 (${summary.pack_id}@${summary.pack_version}, 문항 ${summary.question_count} / 개념 ${summary.concept_count}, 출제 가능 ${eligible.length}${lockNote})`
    );
    render();
  } catch (err) {
    showToast(`팩 불러오기 실패: ${err.message}`);
  }
}

async function handleMasteryNotesExport() {
  try {
    await refreshSnapshot();
    const payload = buildMasteryExportJson(state.snapshot, null);
    if (payload.counts.total === 0) {
      showToast(
        payload.counts.excluded_blocked > 0
          ? `내보낼 수 있는 출제 가능 '모름·애매함' 항목이 없습니다 (차단·원문 누락 ${payload.counts.excluded_blocked}건 제외).`
          : "내보낼 '모름' 또는 '애매함' 항목이 아직 없습니다."
      );
      return;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], {
      type: "application/json;charset=utf-8",
    });
    const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    const filename = `studynote-mastery-notes-${nowTag}.json`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    showToast(`맞춤 암기노트 JSON 저장 완료 (모름 ${payload.counts.unknown} · 애매함 ${payload.counts.unsure})`);
  } catch (err) {
    showToast(`암기노트 내보내기 실패: ${err.message}`);
  }
}

async function handleMasteryNotesPdf() {
  try {
    await refreshSnapshot();
    const payload = buildMasteryExportJson(state.snapshot, null);
    if (payload.counts.total === 0) {
      showToast(
        payload.counts.excluded_blocked > 0
          ? `PDF로 출력할 출제 가능 '모름·애매함' 항목이 없습니다 (차단·원문 누락 ${payload.counts.excluded_blocked}건 제외).`
          : "PDF로 저장할 '모름' 또는 '애매함' 항목이 아직 없습니다."
      );
      return;
    }
    const catalog = buildVerifiedConceptCatalog(state.snapshot);
    const itemsHtml = payload.items
      .map((item, idx) => {
        const badgeCls = item.mastery === "unknown" ? "unknown" : "unsure";
        const badgeTxt = item.mastery === "unknown" ? "모름" : "애매함";
        const linkedSummary = (item.concept_ids || [])
          .map((cid) => catalog.conceptMap.get(cid))
          .filter(Boolean)
          .map((c) => `<div><strong>[${escapeHtml(c.title)}]</strong> ${escapeHtml(c.shortSummary)}</div>`)
          .join("");
        return `
          <section class="ps-item">
            <div class="ps-item-head">
              <span>${idx + 1}. ${escapeHtml(EXAM_SHORT_LABELS[item.exam_id] || item.exam_id || "")} · ${escapeHtml(item.question_id)}</span>
              <span class="ps-badge ${badgeCls}">${badgeTxt} (오답 ${item.wrong_count} / 풀이 ${item.attempts})</span>
            </div>
            <p class="ps-stem">${escapeHtml(item.stem)}</p>
            <p class="ps-exp"><strong>핵심 해설:</strong> ${escapeHtml(item.core_explanation)}</p>
            ${item.memory_tip ? `<div class="ps-tip"><strong>암기 포인트:</strong> ${escapeHtml(item.memory_tip)}</div>` : ""}
            ${linkedSummary ? `<div class="ps-tip" style="border-left-color:#10B981;">${linkedSummary}</div>` : ""}
          </section>
        `;
      })
      .join("");

    els.printSheet.innerHTML = `
      <header class="ps-header">
        <h1 class="ps-title">합격노트 맞춤 암기노트 (모름 · 애매함 정리)</h1>
        <p class="ps-sub">생성 시각: ${escapeHtml(payload.created_at)} · 총 ${payload.counts.total}문항 (모름 ${payload.counts.unknown} / 애매함 ${payload.counts.unsure})</p>
      </header>
      ${itemsHtml}
    `;
    showToast("인쇄 창에서 대상 프린터를 'PDF로 저장'으로 선택해 저장하세요.");
    setTimeout(() => window.print(), 120);
  } catch (err) {
    showToast(`암기노트 PDF 준비 실패: ${err.message}`);
  }
}

async function handlePcTombstonesFileSelect(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    const res = await applyPcTombstonesAtomic(payload);
    notifyDbChanged("tombstones_confirm");
    await refreshSnapshot();
    showToast(
      `PC 중지 목록 대조 완료 (세대 ${res.generation} · ${
        res.pc_confirmed ? "출제 잠금 해제됨" : "일부 시험 추가 대조 필요"
      })`
    );
    render();
  } catch (err) {
    showToast(`PC 중지 목록 대조 실패: ${err.message}`);
  }
}

async function handleBackupExport() {
  try {
    await refreshSnapshot();
    const backupObj = await buildBackupJson(state.snapshot);
    const jsonText = JSON.stringify(backupObj, null, 2) + "\n";
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
    const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    const filename = `studynote-backup-${nowTag}.json`;

    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);

    await setSetting("backup_meta", {
      last_backup_at: backupObj.created_at,
      answers_since_backup: 0,
    });
    await refreshSnapshot();
    showToast(`백업 파일 저장 완료: ${filename}`);
    render();
  } catch (err) {
    showToast(`백업 내보내기 실패: ${err.message}`);
  }
}

async function handleBackupFileSelect(file) {
  if (!file) return;
  try {
    await refreshSnapshot();
    const text = await file.text();
    const check = await validateBackupPayload(text, state.snapshot);
    if (!check.valid) {
      showToast(`복구 거부: ${check.error}`);
      return;
    }

    state.pendingRestorePayload = check.payload;
    const d = check.diff;
    const missingHtml =
      d.missing_packs.length > 0
        ? `<div class="banner warn">미설치 문제팩 ${d.missing_packs.length}건(${d.missing_packs
            .map((p) => escapeHtml(p.pack_id))
            .join(", ")})의 기록은 삭제되지 않고 '자료 필요' 상태로 보존됩니다.</div>`
        : "";

    els.restoreModalBody.innerHTML = `
      <div class="banner success">무결성 체크섬 · 전체 키/타입 · 건수 · 중복 ID 검사 통과</div>
      ${missingHtml}
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>항목</th><th>현재 기기</th><th>백업 파일</th></tr></thead>
          <tbody>
            <tr><td>백업 시각</td><td>-</td><td>${escapeHtml(d.created_at)}</td></tr>
            <tr><td>풀이 기록 수</td><td>${d.current_logs}건</td><td>${d.backup_logs}건</td></tr>
            <tr><td>미해결 오답</td><td>${d.current_unresolved}건</td><td>${d.backup_unresolved}건</td></tr>
            <tr><td>중지 목록 세대</td><td>gen ${d.current_tomb_gen}</td><td>gen ${d.backup_tomb_gen}</td></tr>
          </tbody>
        </table>
      </div>
      <p class="helper-text" style="margin-top:10px;">
        • 현재 기기의 판별 미해결 오류 신고 <strong>${d.local_reports_preserved}건</strong>은 복구 후에도 판별로 병합 보존됩니다.<br/>
        • 복구 직후에는 PC 최신 중지 목록 또는 최신 문제팩을 명시적으로 대조하기 전까지 기록 열람만 허용됩니다.
      </p>
    `;
    openModal("restore-modal");
  } catch (err) {
    showToast(`백업 파일 읽기 실패: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Shared Per-Exam Helpers
// ---------------------------------------------------------------------------

function getExamReviewBuckets(examId, todayKst = getKstDateString()) {
  const part = partitionQuestionsByGuard(state.snapshot, examId, null, todayKst);
  const eligibleMap = new Map(part.eligible.map((q) => [q.id, q]));
  const dueIds = [];
  const unresolvedIds = [];
  const favoriteIds = [];

  for (const p of state.snapshot.progressList) {
    if (!eligibleMap.has(p.question_id)) continue;
    if (p.next_review_date && todayKst >= p.next_review_date) dueIds.push(p.question_id);
    if (p.unresolved) unresolvedIds.push(p.question_id);
    if (p.favorite) favoriteIds.push(p.question_id);
  }

  return {
    eligible: part.eligible,
    blocked: part.blocked,
    eligibleMap,
    dueIds,
    unresolvedIds,
    favoriteIds,
  };
}

function sessionBelongsToExam(session, examId) {
  if (!session || !session.question_ids?.length) return false;
  if (session.exam_id) return session.exam_id === examId;
  const firstQ = state.snapshot.questions.find((q) => q.id === session.question_ids[0]);
  return Boolean(firstQ && firstQ.exam_id === examId);
}

function exitQuizToReturnTarget() {
  const ret = state.quizReturnContext;
  state.quizReturnContext = null;
  if (ret && ret.tab === "concepts") {
    state.conceptForm.examId = ret.examId || state.conceptForm.examId;
    state.conceptForm.focusedConceptId = ret.conceptId || null;
    setTab("concepts", { scrollY: typeof ret.scrollY === "number" ? ret.scrollY : 0 });
    return;
  }
  setTab(state.prevTab || "home");
}

function openConceptFromLink(conceptId, fromTab) {
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const target = catalog.conceptMap.get(conceptId);
  if (!target) {
    showToast("연결된 검증 개념을 찾을 수 없습니다 (회수·미승인 시 가려집니다).");
    return;
  }

  state.conceptReturnContext = {
    fromTab,
    scrollY: window.scrollY,
  };
  state.conceptForm.examId = target.examId;
  state.conceptForm.unitId = "";
  state.conceptForm.collection = "all";
  state.conceptForm.query = "";
  state.conceptForm.focusedConceptId = target.conceptId;
  state.conceptForm.openConceptId = target.conceptId;

  state.conceptState.lastConceptId = target.conceptId;
  state.conceptState.lastExamId = target.examId;
  persistConceptState().catch(() => {});

  setTab("concepts", { keepPrevTab: fromTab === "quiz", preserveScroll: true });
  requestAnimationFrame(() => {
    const cardEl = document.getElementById(`concept-card-${target.conceptId}`);
    if (cardEl) {
      cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  });
}

function openPastExamModal(examId, existingQuestion = null) {
  const cfg = EXAM_PAST_CONFIG[examId];
  if (!cfg || cfg.enabled !== true) {
    showToast(cfg?.reason || "이 자격증은 공식 기출 직접 등록을 지원하지 않습니다.");
    return;
  }

  state.editingPastQuestion = existingQuestion || null;
  els.pastModalTitle.textContent = existingQuestion
    ? `${EXAM_SHORT_LABELS[examId]} 기출 수정 · 승인 (${existingQuestion.id})`
    : `${EXAM_SHORT_LABELS[examId]} 공식 기출 등록`;
  els.pastModalExamNote.innerHTML = existingQuestion
    ? `<strong>${escapeHtml(EXAM_LABELS[examId])}</strong> 제${existingQuestion.past_exam?.exam_round}회 ${existingQuestion.past_exam?.question_number}번 문항을 수정하거나 원문·권리 확인 후 승인합니다.`
    : `<strong>${escapeHtml(EXAM_LABELS[examId])}</strong> 개인 학습용 공식 기출(<code>official_past</code>)을 기기 로컬에 등록합니다. 같은 회차·같은 번호는 중복 등록할 수 없습니다.`;

  // Populate unit select from installed units + default exam units
  const unitSel = document.getElementById("past-unit");
  const mergedUnits = new Map();
  for (const du of cfg.defaultUnits || []) {
    mergedUnits.set(du.unit_id, du);
  }
  for (const u of state.snapshot.unitMap.values()) {
    if (u.exam_id === examId) mergedUnits.set(u.unit_id, u);
  }
  const unitList = Array.from(mergedUnits.values()).sort((a, b) => (a.order || 99) - (b.order || 99));
  unitSel.innerHTML = unitList
    .map((u) => `<option value="${escapeHtml(u.unit_id)}">${escapeHtml(u.title)}</option>`)
    .join("");

  const ref0 = existingQuestion?.references?.[0];
  document.getElementById("past-round").value = existingQuestion?.past_exam?.exam_round || "";
  document.getElementById("past-number").value = existingQuestion?.past_exam?.question_number || "";
  document.getElementById("past-date").value = existingQuestion?.past_exam?.exam_date || "";
  unitSel.value = existingQuestion?.unit_id || cfg.defaultUnitId;
  document.getElementById("past-org").value = ref0?.org || cfg.defaultOrg || "";
  document.getElementById("past-source-ref").value =
    ref0?.url_or_biblio || cfg.defaultSourceHint || "";
  document.getElementById("past-stem").value = existingQuestion?.stem || "";
  document.getElementById("past-stimulus").value = existingQuestion?.stimulus_box || "";

  const choiceMap = new Map((existingQuestion?.choices || []).map((c) => [c.id, c.text]));
  for (const cid of ["A", "B", "C", "D", "E"]) {
    document.getElementById(`past-choice-${cid}`).value = choiceMap.get(cid) || "";
  }
  document.getElementById("past-correct").value = existingQuestion?.answer?.correct_choice_id || "A";
  document.getElementById("past-difficulty").value = String(existingQuestion?.difficulty || 2);
  document.getElementById("past-exp-core").value = existingQuestion?.explanation?.core || "";
  document.getElementById("past-exp-detail").value = existingQuestion?.explanation?.detail || "";
  document.getElementById("past-memory-tip").value = existingQuestion?.explanation?.memory_tip || "";
  document.getElementById("past-concept-ids").value = (existingQuestion?.explanation?.concept_ids || []).join(", ");

  // Explicit confirmation checkboxes: always unchecked on new registration!
  document.getElementById("past-confirm-source").checked = Boolean(
    existingQuestion?.verification?.source_verified_by_human && ref0?.fact_check_level === "confirmed"
  );
  document.getElementById("past-confirm-rights").checked = Boolean(
    existingQuestion && ref0?.rights_status === "verified_license"
  );

  openModal("past-exam-modal");
}

function handleUserPastExport(examId) {
  const bank = buildUserPastExportBank(state.snapshot, examId);
  if (!bank.questions.length) {
    showToast("내보낼 직접 등록 기출문제가 없습니다.");
    return;
  }
  const blob = new Blob([JSON.stringify(bank, null, 2) + "\n"], {
    type: "application/json;charset=utf-8",
  });
  const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
  const filename = `studynote-past-${examId}-${nowTag}.json`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast(`개인 기출 JSON 저장 완료 (${bank.questions.length}문항): ${filename}`);
}

// ---------------------------------------------------------------------------
// 1. HOME VIEW (Clean Mode Switch + Exam Rows + Mastery Summary; No Today-10 Hero)
// ---------------------------------------------------------------------------

function renderHomeView() {
  const stats = computeStudyStats(state.snapshot, null);
  const mastery = computeMasterySummary(state.snapshot, null);
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const activeExamId = state.uiPrefs.selectedExam || "kh-advanced";

  if (stats.streak > 0) {
    els.streakPill.textContent = `연속 ${stats.streak}일`;
    els.streakPill.classList.remove("hidden");
  }

  const backupMeta = state.snapshot.settings.backup_meta || {
    last_backup_at: null,
    answers_since_backup: 0,
  };
  const needsBackup = (backupMeta.answers_since_backup || 0) >= 50;
  const lockedAny = isExamLocked(null);

  const notesMap = state.conceptState.notes || {};
  const mode = state.homeMode === "study" ? "study" : "concepts";

  let html = "";

  if (lockedAny) {
    html += `
      <div class="banner danger">
        <strong>PC 중지 목록 대조 전 출제 잠금:</strong> 우측 상단 <strong>설정</strong>에서 최신 학습 팩 또는 PC <code>tombstones.json</code>(세대 ${state.snapshot.tombstoneMeta.generation} 이상)을 대조해 주세요.
      </div>
    `;
  }

  if (needsBackup) {
    html += `
      <div class="banner warn">
        마지막 백업 이후 ${backupMeta.answers_since_backup}문항을 풀었습니다. <strong>설정</strong>에서 백업 JSON 저장을 권장합니다.
      </div>
    `;
  }

  if (state.snapshot.packs.length === 0) {
    html += `
      <div class="card">
        <h2 class="card-title">학습 팩을 불러와 시작하세요</h2>
        <p class="helper-text">
          우측 상단 <strong>설정(⚙)</strong>에서 <code>.studynote.zip</code> 통합본·문제·기본서 팩을 불러오면 오프라인에서도 바로 학습할 수 있습니다.
        </p>
        <button id="btn-home-goto-import" class="btn btn-primary btn-block" type="button">설정에서 학습 팩 불러오기</button>
      </div>
    `;
  }

  html += `
    <div class="home-mode-switch" role="tablist" aria-label="영역 선택">
      <button class="home-mode-btn ${mode === "concepts" ? "active" : ""}" type="button" data-home-mode="concepts">개념서</button>
      <button class="home-mode-btn ${mode === "study" ? "active" : ""}" type="button" data-home-mode="study">문제</button>
    </div>

    <div class="cert-list">
  `;

  for (const examId of EXAM_ORDER) {
    const isPrimary = examId === activeExamId;
    let metaLine = "";
    if (mode === "concepts") {
      const examConcepts = catalog.concepts.filter((c) => c.examId === examId);
      const doneConcepts = examConcepts.filter((c) => notesMap[c.conceptId]?.completed).length;
      const pct = examConcepts.length > 0 ? Math.round((doneConcepts / examConcepts.length) * 100) : 0;
      metaLine =
        examConcepts.length > 0
          ? `진행률 ${pct}% · ${doneConcepts} / ${examConcepts.length}개`
          : "검증 개념 미설치";
    } else {
      const part = partitionQuestionsByGuard(state.snapshot, examId);
      const eligCount = part.eligible.length;
      const solvedCount = part.eligible.filter(
        (q) => (state.snapshot.progressMap.get(q.id)?.attempts || 0) > 0
      ).length;
      const pct = eligCount > 0 ? Math.round((solvedCount / eligCount) * 100) : 0;
      metaLine =
        eligCount > 0
          ? `진행률 ${pct}% · ${solvedCount} / ${eligCount}문항`
          : part.blocked.length > 0
          ? `출제 차단 ${part.blocked.length}문항 (설정에서 팩·중지목록 확인)`
          : "문제팩 미설치";
    }

    html += `
      <button class="exam-row-card ${isPrimary ? "primary-exam" : ""}" type="button" data-open-exam="${escapeHtml(examId)}">
        <span class="exam-row-icon" aria-hidden="true">${CERT_SVG_ICONS[examId] || ""}</span>
        <span class="cert-info">
          <div class="cert-name">${escapeHtml(EXAM_SHORT_LABELS[examId])}</div>
          <div class="cert-meta">${escapeHtml(metaLine)}</div>
        </span>
        <span class="cert-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
      </button>
    `;
  }

  html += `
    </div>

    <section class="mastery-summary-card" aria-label="숙지도 요약">
      <div class="cert-name">숙지도 요약</div>
      <div class="mastery-pill-grid">
        <button class="mastery-pill known" type="button" data-home-mastery="known">잘 앎 ${mastery.known}</button>
        <button class="mastery-pill unsure" type="button" data-home-mastery="unsure">애매함 ${mastery.unsure}</button>
        <button class="mastery-pill unknown" type="button" data-home-mastery="unknown">모름 ${mastery.unknown}</button>
      </div>
    </section>
  `;

  els.main.innerHTML = html;

  document.getElementById("btn-home-goto-import")?.addEventListener("click", () => setTab("settings"));

  for (const btn of els.main.querySelectorAll("[data-home-mode]")) {
    btn.addEventListener("click", () => {
      state.homeMode = btn.dataset.homeMode;
      renderHomeView();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-open-exam]")) {
    btn.addEventListener("click", async () => {
      const eid = btn.dataset.openExam;
      state.studyForm.examId = eid;
      state.studyForm.unitId = "";
      state.conceptForm.examId = eid;
      state.conceptForm.unitId = "";
      state.conceptForm.focusedConceptId = null;
      state.conceptForm.openConceptId = null;
      state.reviewForm.examId = eid;
      state.uiPrefs.selectedExam = eid;
      await setSetting("ui_prefs", state.uiPrefs);
      setTab(state.homeMode === "concepts" ? "concepts" : "study");
    });
  }

  for (const btn of els.main.querySelectorAll("[data-home-mastery]")) {
    btn.addEventListener("click", () => {
      const level = btn.dataset.homeMastery;
      if (level === "known") setTab("stats");
      else setTab("review");
    });
  }
}

// ---------------------------------------------------------------------------
// 2. STUDY MODE SELECTION VIEW (Per-Exam Review Summary + Resume + 5 Modes)
// ---------------------------------------------------------------------------

function filterByDifficulty(questions, difficulty) {
  if (!difficulty || difficulty === 0) return questions;
  return questions.filter((q) => Number(q.difficulty) === Number(difficulty));
}

function renderStudyView() {
  const examId = state.studyForm.examId || state.uiPrefs.selectedExam || "kh-advanced";
  const locked = isExamLocked(examId);
  const buckets = getExamReviewBuckets(examId);
  const allEligible = buckets.eligible;
  const units = Array.from(state.snapshot.unitMap.values()).filter((u) => u.exam_id === examId);
  const activeSession = state.snapshot.settings.active_session;
  const examResumeSession = sessionBelongsToExam(activeSession, examId) ? activeSession : null;

  // Separate official_past from variation/theory/expected questions cleanly
  const subjectEligible = allEligible.filter((q) => q.source_type !== "official_past");
  const pastRounds = groupPastQuestionsByRound(state.snapshot, examId);
  const pastTotalCount = pastRounds.reduce((acc, r) => acc + r.items.length, 0);
  const pastEligibleCount = pastRounds.reduce((acc, r) => acc + r.eligible.length, 0);
  const pastCfg = EXAM_PAST_CONFIG[examId] || { enabled: false };
  const userPastPackId = getUserPastPackId(examId);
  const userPastCount = state.snapshot.questions.filter(
    (q) => q.exam_id === examId && q.source_type === "official_past" && q._pack_id === userPastPackId
  ).length;

  // Filtered list for Mode 1 (단원 + 난이도, non-official_past)
  const unitPoolRaw = state.studyForm.unitId
    ? subjectEligible.filter((q) => q.unit_id === state.studyForm.unitId)
    : subjectEligible;
  const unitPool = filterByDifficulty(unitPoolRaw, state.studyForm.difficulty);

  // Today 10 for this exam (non-official_past preferred; fallback to allEligible if only past exist)
  const examTodayIds = buildTodayTenIds(state.snapshot, examId);

  // Timed Mock / Time-Limited Practice calculation (honest labeling per PRD §10.2)
  const timedSpec = EXAM_TIMED_DEFAULTS[examId] || { fullCount: 50, fullMinutes: 80 };
  const isFullMockReady = allEligible.length >= timedSpec.fullCount;
  const maxPlayableMock = isFullMockReady ? timedSpec.fullCount : allEligible.length;
  const rawMockCount = Number(state.studyForm.mockCount || 0);
  const selectedMockCount =
    rawMockCount > 0 && rawMockCount <= maxPlayableMock ? rawMockCount : maxPlayableMock;
  const isSelectedFullMock = isFullMockReady && selectedMockCount === timedSpec.fullCount;
  const selectedMockMinutes = isSelectedFullMock
    ? timedSpec.fullMinutes
    : Math.max(
        5,
        Math.round((timedSpec.fullMinutes * Math.max(1, selectedMockCount)) / timedSpec.fullCount)
      );
  const timedLabel = isSelectedFullMock
    ? `실전 모의고사 (${selectedMockCount}문항 · ${selectedMockMinutes}분)`
    : `시간 제한 연습 (가능 ${selectedMockCount}문항 · ${selectedMockMinutes}분)`;
  const activeSection = ["subject", "past", "mock"].includes(state.studyForm.section)
    ? state.studyForm.section
    : "subject";

  // Mode 5: Wrong + Favorites for this exam
  const focusIds = Array.from(new Set([...buckets.unresolvedIds, ...buckets.favoriteIds]));

  const countOptions = [
    [5, "5문항"],
    [10, "10문항"],
    [20, "20문항"],
    [30, "30문항"],
    [999, "전체"],
  ];

  const diffOptions = [
    [0, "전체"],
    [1, "기초"],
    [2, "적용"],
    [3, "복합"],
  ];

  const mockPresets = [
    { val: 0, label: isFullMockReady ? `공식 ${timedSpec.fullCount}문항` : `가능 전체 (${maxPlayableMock}문항)`, disabled: maxPlayableMock === 0 },
    ...[5, 10, 20, 30]
      .filter((n) => n < timedSpec.fullCount)
      .map((n) => ({ val: n, label: `${n}문항`, disabled: allEligible.length < n })),
  ];

  const subjectSectionHtml = `
    <!-- 1. 과목·단원별 풀이 (변형·이론·예상 문제) -->
    <div class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">과목 · 단원별 풀이</h2>
        <span class="mode-badge">변형·예상 ${unitPool.length}문항</span>
      </div>
      <p class="helper-text">공식 기출과 분리된 변형·이론·예상 문제를 단원·난이도·순서별로 집중 학습합니다.</p>

      <label class="field-label" for="study-unit-sel">단원 선택</label>
      <select id="study-unit-sel" class="select-input">
        <option value="" ${state.studyForm.unitId === "" ? "selected" : ""}>전체 단원 (${subjectEligible.length}문항)</option>
        ${units
          .map((u) => {
            const cnt = subjectEligible.filter((q) => q.unit_id === u.unit_id).length;
            return `<option value="${escapeHtml(u.unit_id)}" ${
              state.studyForm.unitId === u.unit_id ? "selected" : ""
            }>${escapeHtml(u.title)} (${cnt}문항)</option>`;
          })
          .join("")}
      </select>

      <label class="field-label">난이도</label>
      <div class="chip-row">
        ${diffOptions
          .map(
            ([val, lbl]) => `
              <button class="chip ${state.studyForm.difficulty === val ? "active" : ""}" type="button" data-diff="${val}">${lbl}</button>
            `
          )
          .join("")}
      </div>

      <label class="field-label">출제 순서</label>
      <div class="chip-row">
        <button class="chip ${state.studyForm.unitOrder === "random" ? "active" : ""}" type="button" data-order="random">랜덤</button>
        <button class="chip ${state.studyForm.unitOrder === "sequential" ? "active" : ""}" type="button" data-order="sequential">순차</button>
      </div>

      <label class="field-label">문항 수</label>
      <div class="chip-row">
        ${countOptions
          .map(
            ([val, lbl]) => `
              <button class="chip ${state.studyForm.unitCount === val ? "active" : ""}" type="button" data-unit-count="${val}">${lbl}</button>
            `
          )
          .join("")}
      </div>

      <button id="btn-mode-unit" class="btn btn-primary btn-block" type="button" ${
        locked || unitPool.length === 0 ? "disabled" : ""
      }>단원 풀이 시작 (${Math.min(unitPool.length, state.studyForm.unitCount)}문항)</button>
    </div>

    <!-- 2. 랜덤 문제풀이 -->
    <div class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">랜덤 문제풀이</h2>
        <span class="mode-badge">전체 ${subjectEligible.length}문항</span>
      </div>
      <p class="helper-text">변형·이론·예상 문제 전체 단원에서 무작위로 섞어 출제합니다.</p>
      <div class="chip-row">
        ${countOptions
          .map(
            ([val, lbl]) => `
              <button class="chip ${state.studyForm.randomCount === val ? "active" : ""}" type="button" data-random-count="${val}">${lbl}</button>
            `
          )
          .join("")}
      </div>
      <button id="btn-mode-random" class="btn btn-secondary btn-block" type="button" ${
        locked || subjectEligible.length === 0 ? "disabled" : ""
      }>랜덤 풀이 시작 (${Math.min(subjectEligible.length, state.studyForm.randomCount)}문항)</button>
    </div>

    <!-- 3. 오답 · 즐겨찾기 집중 풀이 -->
    <div class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">오답 · 즐겨찾기 집중 풀이</h2>
        <span class="mode-badge">가능 ${focusIds.length}문항</span>
      </div>
      <p class="helper-text">이 자격증의 미해결 오답과 즐겨찾기 문항만 모아 다시 풉니다.</p>
      <button id="btn-mode-focus" class="btn btn-secondary btn-block" type="button" ${
        locked || focusIds.length === 0 ? "disabled" : ""
      }>집중 풀이 시작 (${focusIds.length}문항)</button>
    </div>
  `;

  const pastSectionHtml = `
    <div class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">공식 기출문제 (회차별)</h2>
        <span class="mode-badge">출제 가능 ${pastEligibleCount} / 등록 ${pastTotalCount}</span>
      </div>
      <p class="helper-text">
        <code>official_past</code>로 분리 관리됩니다. 기출 원문을 자동 수집·공개하지 않으며, 본인이 공식 원문·정답표와 이용 권리를 직접 확인해 로컬에 등록한 문항만 회차별로 풀이합니다.
      </p>
      ${
        pastCfg.enabled
          ? `
            <div class="btn-row">
              <button id="btn-open-past-modal" class="btn btn-primary" type="button">+ 기출문제 등록</button>
              <button id="btn-export-past-json" class="btn btn-secondary" type="button" ${
                userPastCount === 0 ? "disabled" : ""
              }>기출 JSON 내보내기 (${userPastCount})</button>
            </div>
          `
          : `<div class="banner warn" style="margin-bottom:0;">${escapeHtml(pastCfg.reason || "직접 등록이 제한된 시험입니다.")}</div>`
      }
    </div>

    ${
      pastRounds.length === 0
        ? `
          <div class="card">
            <h3 class="card-title">등록된 공식 기출이 아직 없습니다</h3>
            <p class="helper-text" style="margin-bottom:0;">
              ${
                pastCfg.enabled
                  ? "상단의 <strong>[+ 기출문제 등록]</strong> 버튼을 눌러 첫 기출문제(회차 · 원문 문항 번호 · 출처 · 문제 · 보기 · 정답 · 해설)를 바로 등록할 수 있습니다."
                  : "공식 기출 원문과 권리가 확인된 문제팩이 설치되면 이곳에 회차별로 표시됩니다."
              }
            </p>
          </div>
        `
        : pastRounds
            .map((r) => {
              const isExpanded = state.studyForm.expandedPastRound === r.examRound;
              return `
                <div class="round-card">
                  <div class="round-header">
                    <div>
                      <div style="font-size:1.02rem;font-weight:800;">제${r.examRound}회 공식 기출</div>
                      <div class="muted" style="font-size:0.78rem;">
                        ${r.examDate ? `시행일 ${escapeHtml(r.examDate)} · ` : ""}등록 ${r.items.length}문항 ·
                        <strong class="accent-text">출제 가능 ${r.eligible.length}</strong>
                        ${
                          r.blocked.length > 0
                            ? ` · <strong class="terra-text">미승인·차단 ${r.blocked.length}</strong>`
                            : ""
                        }
                      </div>
                    </div>
                    <button class="btn btn-secondary btn-sm" type="button" data-toggle-round="${r.examRound}">
                      ${isExpanded ? "목록 접기" : "문항 보기"}
                    </button>
                  </div>
                  <button class="btn btn-primary btn-block" type="button" data-solve-round="${r.examRound}" ${
                    locked || r.eligible.length === 0 ? "disabled" : ""
                  }>${
                    r.eligible.length > 0
                      ? `제${r.examRound}회 기출 풀기 (${r.eligible.length}문항 · 번호순)`
                      : "출제 가능한 승인 문항 없음 (미승인·차단)"
                  }</button>
                  ${
                    isExpanded
                      ? `
                        <div style="margin-top:12px;">
                          ${r.items
                            .map((entry) => {
                              const q = entry.question;
                              const isLocalEditable = q._pack_id === userPastPackId;
                              return `
                                <div class="list-item">
                                  <div style="min-width:0;flex:1;">
                                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                      <strong>${entry.questionNumber}번</strong>
                                      <span class="past-status-pill ${entry.guard.eligible ? "ok" : "blocked"}">
                                        ${entry.guard.eligible ? "승인 · 출제 가능" : `차단 · ${escapeHtml(entry.guard.code)}`}
                                      </span>
                                    </div>
                                    <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">${escapeHtml(q.stem)}</div>
                                    ${
                                      !entry.guard.eligible
                                        ? `<div class="muted" style="font-size:0.74rem;color:var(--danger);margin-top:2px;">${escapeHtml(entry.guard.reason)}</div>`
                                        : ""
                                    }
                                  </div>
                                  <div style="display:flex;gap:6px;flex-shrink:0;">
                                    ${
                                      isLocalEditable
                                        ? `<button class="btn btn-secondary btn-sm" type="button" data-edit-past="${escapeHtml(q.id)}">수정</button>`
                                        : ""
                                    }
                                    <button class="btn btn-secondary btn-sm" type="button" data-solve-past-single="${escapeHtml(q.id)}" ${
                                      locked || !entry.guard.eligible ? "disabled" : ""
                                    }>풀기</button>
                                  </div>
                                </div>
                              `;
                            })
                            .join("")}
                        </div>
                      `
                      : ""
                  }
                </div>
              `;
            })
            .join("")
    }
  `;

  const mockSectionHtml = `
    <div class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">실전 모의고사</h2>
        <span class="mode-badge ${isSelectedFullMock ? "" : "warn"}">${
          isSelectedFullMock
            ? `공식 기준 ${timedSpec.fullCount}문항 · ${timedSpec.fullMinutes}분`
            : `시간 제한 연습 · 가능 ${selectedMockCount}문항`
        }</span>
      </div>
      <p class="helper-text">
        ${
          isFullMockReady
            ? `${escapeHtml(EXAM_SHORT_LABELS[examId])} 공식 시험 기준(${timedSpec.fullCount}문항 · ${timedSpec.fullMinutes}분)에 맞춰 카운트다운 타이머로 실전 연습을 진행합니다.`
            : `${escapeHtml(EXAM_SHORT_LABELS[examId])} 공식 회차는 <strong>${timedSpec.fullCount}문항 · ${timedSpec.fullMinutes}분</strong>입니다. 현재 검증 완료 문항이 ${allEligible.length}문항이므로 <strong>시간 제한 연습 (가능 ${selectedMockCount}문항 · ${selectedMockMinutes}분)</strong>으로 실행됩니다.`
        }
      </p>

      <div class="summary-grid" style="margin-bottom:14px;">
        <div style="background:var(--surface-subtle);border-radius:14px;padding:12px 14px;">
          <div class="summary-label">응시 문항 수</div>
          <div class="summary-num accent" style="font-size:1.25rem;">${selectedMockCount}문항</div>
          <div class="summary-sub">공식 기준 ${timedSpec.fullCount}문항</div>
        </div>
        <div style="background:var(--surface-subtle);border-radius:14px;padding:12px 14px;">
          <div class="summary-label">제한 시간</div>
          <div class="summary-num" style="font-size:1.25rem;">${selectedMockMinutes}분</div>
          <div class="summary-sub">공식 기준 ${timedSpec.fullMinutes}분</div>
        </div>
      </div>

      <label class="field-label">모의고사 문항 구성</label>
      <div class="chip-row">
        ${mockPresets
          .map(
            (p) => `
              <button class="chip ${
                (p.val === 0 && (rawMockCount === 0 || rawMockCount > maxPlayableMock)) ||
                (p.val > 0 && rawMockCount === p.val && rawMockCount <= maxPlayableMock)
                  ? "active"
                  : ""
              }" type="button" data-mock-count="${p.val}" ${p.disabled ? "disabled" : ""}>${escapeHtml(
              p.label
            )}</button>
            `
          )
          .join("")}
      </div>

      <button id="btn-mode-timed" class="btn btn-primary btn-block" type="button" ${
        locked || selectedMockCount === 0 ? "disabled" : ""
      }>${escapeHtml(timedLabel)} 시작</button>
    </div>
  `;

  els.main.innerHTML = `
    <div class="chip-row" style="margin-top:2px;">
      ${EXAM_ORDER.map(
        (eid) => `
          <button class="chip ${eid === examId ? "active" : ""}" type="button" data-switch-exam="${escapeHtml(eid)}">
            ${escapeHtml(EXAM_SHORT_LABELS[eid])}
          </button>
        `
      ).join("")}
    </div>

    <div class="card" style="padding:16px 18px;">
      <div style="display:flex;align-items:center;gap:12px;">
        <span class="cert-icon-wrap" aria-hidden="true">${CERT_SVG_ICONS[examId] || ""}</span>
        <div>
          <div class="cert-name">${escapeHtml(EXAM_LABELS[examId])}</div>
          <div class="cert-meta">
            검증 완료 출제 가능 <strong>${allEligible.length}문항</strong>
            ${buckets.blocked.length > 0 ? ` · 차단 ${buckets.blocked.length}문항` : ""}
          </div>
        </div>
      </div>
    </div>

    ${
      examResumeSession
        ? `
          <div class="resume-card">
            <div>
              <div style="font-size:0.76rem;font-weight:700;color:var(--primary);">이어서 풀기</div>
              <div style="font-size:0.95rem;font-weight:700;margin-top:2px;">
                ${escapeHtml(examResumeSession.mode_label)} (${examResumeSession.current_index + 1} / ${examResumeSession.question_ids.length})
              </div>
            </div>
            <button id="btn-study-resume" class="btn btn-primary btn-sm" type="button" ${
              locked ? "disabled" : ""
            }>계속하기</button>
          </div>
        `
        : ""
    }

    <!-- Selected Certification Review & Wrong-Note Summary -->
    <div class="summary-grid">
      <button class="summary-card" id="btn-study-due" type="button">
        <div class="summary-label">오늘 복습 예정</div>
        <div class="summary-num accent">${buckets.dueIds.length}문항</div>
        <div class="summary-sub">탭하여 복습 보기</div>
      </button>
      <button class="summary-card" id="btn-study-wrong" type="button">
        <div class="summary-label">미해결 오답노트</div>
        <div class="summary-num ${buckets.unresolvedIds.length > 0 ? "terra" : ""}">${buckets.unresolvedIds.length}문항</div>
        <div class="summary-sub">즐겨찾기 ${buckets.favoriteIds.length}문항</div>
      </button>
    </div>

    ${
      allEligible.length === 0 && activeSection !== "past"
        ? `<div class="banner warn">이 자격증의 출제 가능한 검증 문항이 아직 없습니다. <strong>관리</strong> 탭에서 문제팩(.zip)을 불러오거나 <strong>기출문제</strong> 탭에서 직접 등록해 주세요.</div>`
        : ""
    }

    <!-- Primary 3-Way Switcher: 과목별 문제 | 기출문제 | 모의고사 -->
    <div class="segmented-tabs cols-3" role="tablist" aria-label="학습 유형">
      <button class="seg-tab ${activeSection === "subject" ? "active" : ""}" type="button" role="tab" aria-selected="${
        activeSection === "subject"
      }" data-study-section="subject">과목별 문제</button>
      <button class="seg-tab ${activeSection === "past" ? "active" : ""}" type="button" role="tab" aria-selected="${
        activeSection === "past"
      }" data-study-section="past">기출문제</button>
      <button class="seg-tab ${activeSection === "mock" ? "active" : ""}" type="button" role="tab" aria-selected="${
        activeSection === "mock"
      }" data-study-section="mock">모의고사</button>
    </div>

    ${activeSection === "mock" ? mockSectionHtml : activeSection === "past" ? pastSectionHtml : subjectSectionHtml}
  `;

  for (const btn of els.main.querySelectorAll("[data-switch-exam]")) {
    btn.addEventListener("click", async () => {
      const eid = btn.dataset.switchExam;
      state.studyForm.examId = eid;
      state.studyForm.unitId = "";
      state.studyForm.mockCount = 0;
      state.studyForm.expandedPastRound = null;
      state.conceptForm.examId = eid;
      state.reviewForm.examId = eid;
      state.uiPrefs.selectedExam = eid;
      await setSetting("ui_prefs", state.uiPrefs);
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-study-section]")) {
    btn.addEventListener("click", () => {
      state.studyForm.section = btn.dataset.studySection;
      render();
    });
  }
  document.getElementById("btn-open-past-modal")?.addEventListener("click", () => {
    openPastExamModal(examId, null);
  });
  document.getElementById("btn-export-past-json")?.addEventListener("click", () => {
    handleUserPastExport(examId);
  });
  for (const btn of els.main.querySelectorAll("[data-toggle-round]")) {
    btn.addEventListener("click", () => {
      const rNum = Number(btn.dataset.toggleRound);
      state.studyForm.expandedPastRound = state.studyForm.expandedPastRound === rNum ? null : rNum;
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-solve-round]")) {
    btn.addEventListener("click", () => {
      const rNum = Number(btn.dataset.solveRound);
      const roundObj = pastRounds.find((r) => r.examRound === rNum);
      if (!roundObj || roundObj.eligible.length === 0) return;
      const ids = roundObj.eligible.map((q) => q.id);
      startSession(ids, `${EXAM_SHORT_LABELS[examId]} 제${rNum}회 기출`, { examId });
    });
  }
  for (const btn of els.main.querySelectorAll("[data-edit-past]")) {
    btn.addEventListener("click", () => {
      const q = state.snapshot.questions.find((item) => item.id === btn.dataset.editPast);
      if (q) openPastExamModal(examId, q);
    });
  }
  for (const btn of els.main.querySelectorAll("[data-solve-past-single]")) {
    btn.addEventListener("click", () => {
      const q = state.snapshot.questions.find((item) => item.id === btn.dataset.solvePastSingle);
      if (!q) return;
      const label = `${EXAM_SHORT_LABELS[examId]} 제${q.past_exam?.exam_round}회 ${q.past_exam?.question_number}번`;
      startSession([q.id], label, { examId });
    });
  }
  for (const btn of els.main.querySelectorAll("[data-mock-count]")) {
    btn.addEventListener("click", () => {
      state.studyForm.mockCount = Number(btn.dataset.mockCount);
      render();
    });
  }
  document.getElementById("btn-study-resume")?.addEventListener("click", () => {
    if (examResumeSession) openQuizSession(examResumeSession);
  });
  document.getElementById("btn-study-due")?.addEventListener("click", () => {
    state.reviewForm.examId = examId;
    state.reviewForm.listFilter = "due";
    setTab("review");
  });
  document.getElementById("btn-study-wrong")?.addEventListener("click", () => {
    state.reviewForm.examId = examId;
    state.reviewForm.listFilter = "unresolved";
    setTab("review");
  });
  document.getElementById("study-unit-sel")?.addEventListener("change", (e) => {
    state.studyForm.unitId = e.target.value;
    render();
  });
  for (const btn of els.main.querySelectorAll("[data-diff]")) {
    btn.addEventListener("click", () => {
      state.studyForm.difficulty = Number(btn.dataset.diff);
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-order]")) {
    btn.addEventListener("click", () => {
      state.studyForm.unitOrder = btn.dataset.order;
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-unit-count]")) {
    btn.addEventListener("click", () => {
      state.studyForm.unitCount = Number(btn.dataset.unitCount);
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-random-count]")) {
    btn.addEventListener("click", () => {
      state.studyForm.randomCount = Number(btn.dataset.randomCount);
      render();
    });
  }

  document.getElementById("btn-mode-unit")?.addEventListener("click", () => {
    let list = [...unitPool];
    if (state.studyForm.unitOrder === "random") list.sort(() => Math.random() - 0.5);
    const ids = list.slice(0, state.studyForm.unitCount).map((q) => q.id);
    startSession(ids, `${EXAM_SHORT_LABELS[examId]} 단원 풀이`, { examId });
  });

  document.getElementById("btn-mode-random")?.addEventListener("click", () => {
    const list = [...subjectEligible].sort(() => Math.random() - 0.5);
    const ids = list.slice(0, state.studyForm.randomCount).map((q) => q.id);
    startSession(ids, `${EXAM_SHORT_LABELS[examId]} 랜덤 풀이`, { examId });
  });

  document.getElementById("btn-mode-today10")?.addEventListener("click", () => {
    startSession(examTodayIds, `${EXAM_SHORT_LABELS[examId]} 오늘의 ${examTodayIds.length}문제`, { examId });
  });

  document.getElementById("btn-mode-timed")?.addEventListener("click", () => {
    const list = [...allEligible].sort(() => Math.random() - 0.5).slice(0, selectedMockCount);
    const ids = list.map((q) => q.id);
    startSession(ids, timedLabel, { examId, timerMinutes: selectedMockMinutes });
  });

  document.getElementById("btn-mode-focus")?.addEventListener("click", () => {
    startSession(focusIds, `${EXAM_SHORT_LABELS[examId]} 오답·즐겨찾기`, { examId });
  });
}

// ---------------------------------------------------------------------------
// 2.5. INDEPENDENT CONCEPT BOOK VIEW (Visual Memorization + Bidirectional Links)
// ---------------------------------------------------------------------------

async function renderConceptsView() {
  revokeObjectUrls();
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const examId = state.conceptForm.examId || state.uiPrefs.selectedExam || "kh-advanced";
  const viewMode = state.conceptForm.viewMode === "full" ? "full" : "summary";
  const collections = getExamConceptCollections(examId);
  const validColKeys = new Set(collections.map(([k]) => k));
  const collection = validColKeys.has(state.conceptForm.collection) ? state.conceptForm.collection : "all";
  state.conceptForm.collection = collection;
  const query = state.conceptForm.query || "";
  const notesMap = state.conceptState.notes || {};

  const countByExam = {};
  for (const eid of EXAM_ORDER) {
    countByExam[eid] = catalog.concepts.filter((c) => c.examId === eid).length;
  }

  const examConcepts = catalog.concepts.filter((c) => c.examId === examId);
  const visibleConcepts = filterConcepts(catalog.concepts, {
    examId,
    unitId: state.conceptForm.unitId,
    collection,
    query,
    notesMap,
  });

  const completedInExam = examConcepts.filter((c) => notesMap[c.conceptId]?.completed).length;
  const hiddenCount = catalog.hiddenByExam[examId] || 0;
  const lastConcept =
    state.conceptState.lastConceptId &&
    state.conceptState.lastExamId === examId &&
    catalog.conceptMap.get(state.conceptState.lastConceptId);

  const openConcept =
    state.conceptForm.openConceptId && catalog.conceptMap.get(state.conceptForm.openConceptId)
      ? catalog.conceptMap.get(state.conceptForm.openConceptId)
      : null;

  // Toggle header back button & jump button depending on List vs Detail view
  els.btnBack.classList.toggle("hidden", !openConcept);
  els.btnHeaderJump.classList.toggle("hidden", !openConcept);
  els.headerTitle.textContent = EXAM_SHORT_LABELS[examId] || "개념서";

  const returnBarHtml = state.conceptReturnContext
    ? `
      <div class="concept-return-bar">
        <span style="font-size:0.86rem;font-weight:700;">
          ${state.conceptReturnContext.fromTab === "quiz" ? "문제 풀이에서 이동했습니다" : "오답 · 복습에서 이동했습니다"}
        </span>
        <button id="btn-concept-return" type="button">
          ← ${state.conceptReturnContext.fromTab === "quiz" ? "풀던 문제로 돌아가기" : "복습으로 돌아가기"}
        </button>
      </div>
    `
    : "";

  // LEVEL 2: FOCUSED CONCEPT DETAIL VIEW (Zero endless scrolling!)
  if (openConcept) {
    const idxInExam = examConcepts.findIndex((c) => c.conceptId === openConcept.conceptId);
    const prevConcept = idxInExam > 0 ? examConcepts[idxInExam - 1] : null;
    const nextConcept = idxInExam >= 0 && idxInExam + 1 < examConcepts.length ? examConcepts[idxInExam + 1] : null;
    els.headerJumpText.textContent = `${idxInExam + 1} / ${examConcepts.length}`;

    const note = notesMap[openConcept.conceptId] || {};
    const openAttr = viewMode === "full" ? "open" : "";
    const visualHtml = renderConceptVisualHtml(openConcept);
    const mediaHtml = await renderMediaListHtml(
      openConcept.media,
      openConcept._pack_id,
      openConcept._pack_version
    );
    const priorityBadgeHtml =
      openConcept.priority === "advanced"
        ? `<span class="priority-badge advanced">심화</span>`
        : `<span class="priority-badge">필수</span>`;
    const refHtml = openConcept.references
      .map(
        (r) => `
          <p style="margin:6px 0;">
            <strong>${escapeHtml(r.org)}</strong> — ${escapeHtml(r.doc_title)}<br/>
            <span class="muted">${escapeHtml(r.section_or_page)} (확인일: ${escapeHtml(r.checked_at)})</span>
          </p>
        `
      )
      .join("");
    const shortSourceLine =
      openConcept.references.length > 0
        ? `${openConcept.references[0].org} · ${openConcept.references[0].doc_title}`
        : "";

    els.main.innerHTML = `
      ${returnBarHtml}

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
        <button id="btn-concept-back-list" class="btn btn-secondary btn-sm" type="button">← 파트·단원 목차</button>
        <div class="segmented-tabs" style="margin:0;width:170px;" role="tablist" aria-label="개념서 보기 방식">
          <button class="seg-tab ${viewMode === "summary" ? "active" : ""}" type="button" data-concept-mode="summary">핵심</button>
          <button class="seg-tab ${viewMode === "full" ? "active" : ""}" type="button" data-concept-mode="full">전체</button>
        </div>
      </div>

      <article id="concept-card-${escapeHtml(openConcept.conceptId)}" class="concept-card ${
        note.completed ? "completed" : ""
      }">
        <div class="concept-head">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
              <span class="concept-unit-tag" style="margin-bottom:0;">${escapeHtml(openConcept.partLabel || openConcept.unitTitle)}</span>
              ${priorityBadgeHtml}
            </div>
            <h3 class="concept-title">${escapeHtml(openConcept.title)}</h3>
          </div>
          <div class="concept-tools">
            <button class="tool-pill-btn ${note.favorite ? "active" : ""}" type="button" data-c-fav="${escapeHtml(
              openConcept.conceptId
            )}" title="즐겨찾기" aria-label="개념 즐겨찾기">${note.favorite ? "★" : "☆"}</button>
            <button class="tool-pill-btn ${note.completed ? "active" : ""}" type="button" data-c-done="${escapeHtml(
              openConcept.conceptId
            )}" title="학습 완료 표시" aria-label="학습 완료 표시">✓</button>
            <button class="tool-pill-btn ${note.highlighted ? "hl-active" : ""}" type="button" data-c-hl="${escapeHtml(
              openConcept.conceptId
            )}" title="형광펜 강조" aria-label="형광펜 강조">형광</button>
          </div>
        </div>

        <div class="flow-highlight-box ${note.highlighted ? "highlighted" : ""}">
          <div class="flow-highlight-title">핵심 출제 흐름</div>
          <div style="font-size:0.93rem;line-height:1.65;">${escapeHtml(openConcept.shortSummary)}</div>
        </div>

        ${
          mediaHtml
            ? `<div class="visual-panel"><div class="visual-panel-title">시각 도판 · 참고 이미지 (탭하여 확대)</div>${mediaHtml}</div>`
            : ""
        }

        ${visualHtml}

        ${
          openConcept.detail || openConcept.examPoint
            ? `
              <details class="accordion" ${openAttr}>
                <summary>상세 이론 · 출제 포인트</summary>
                <div class="accordion-body">
                  ${
                    openConcept.examPoint && renderConceptInlineHtml(openConcept.examPoint)
                      ? `<p class="theory-para" style="margin-top:8px;"><strong class="theory-key">출제 포인트:</strong> ${renderConceptInlineHtml(openConcept.examPoint)}</p>`
                      : ""
                  }
                  ${openConcept.detail ? `<div class="theory-prose">${renderConceptDetailHtml(openConcept.detail)}</div>` : ""}
                </div>
              </details>
            `
            : ""
        }

        ${
          openConcept.pitfalls
            ? `
              <details class="accordion" ${openAttr}>
                <summary>혼동 개념 · 주의사항</summary>
                <div class="accordion-body">
                  <div class="theory-prose">${renderConceptDetailHtml(openConcept.pitfalls)}</div>
                </div>
              </details>
            `
            : ""
        }

        ${
          openConcept.memoryTip
            ? `
              <details class="accordion" ${openAttr}>
                <summary>암기 팁</summary>
                <div class="accordion-body">
                  <div class="memory-tip-box ${note.highlighted ? "highlighted" : ""}" style="margin-top:8px;">
                    ${escapeHtml(openConcept.memoryTip)}
                  </div>
                </div>
              </details>
            `
            : ""
        }

        ${
          refHtml
            ? `
              <details class="accordion">
                <summary>검증 근거 · 공식 출처</summary>
                <div class="accordion-body">${refHtml}</div>
              </details>
            `
            : ""
        }

        <details class="accordion" ${note.memo ? "open" : ""}>
          <summary>개인 메모 ${note.memo ? "(작성됨)" : ""}</summary>
          <div class="accordion-body">
            <div class="concept-memo-row">
              <textarea class="text-input" rows="2" data-memo-input="${escapeHtml(
                openConcept.conceptId
              )}" placeholder="이 개념의 암기 메모나 혼동 포인트를 적어두세요 (오프라인 저장)">${escapeHtml(
                note.memo || ""
              )}</textarea>
              <button class="btn btn-secondary btn-sm" type="button" data-save-memo="${escapeHtml(
                openConcept.conceptId
              )}">저장</button>
            </div>
          </div>
        </details>

        ${
          shortSourceLine
            ? `<div class="muted" style="font-size:0.75rem;margin-top:10px;">출처: ${escapeHtml(shortSourceLine)}</div>`
            : ""
        }
      </article>

      <div class="card" style="padding:12px 14px;">
        <div class="textbook-bottom-bar-row">
          <button id="btn-tb-prev-concept" class="btn btn-secondary btn-nav-side" type="button" ${
            !prevConcept ? "disabled" : ""
          }>← 이전 개념</button>
          <button id="btn-tb-toc" class="btn btn-secondary btn-nav-center" type="button">목차</button>
          <button id="btn-tb-next-concept" class="btn btn-primary btn-nav-side" type="button" ${
            !nextConcept ? "disabled" : ""
          }>다음 개념 →</button>
        </div>
      </div>
    `;

    document.getElementById("btn-concept-return")?.addEventListener("click", () => {
      const ret = state.conceptReturnContext;
      state.conceptReturnContext = null;
      if (ret?.fromTab === "quiz" && state.quiz) {
        setTab("quiz", { scrollY: ret.scrollY });
        startQuizCountdownIfNeeded();
        return;
      }
      setTab(ret?.fromTab || "review", { scrollY: ret?.scrollY || 0 });
    });

    const backToList = () => {
      state.conceptForm.openConceptId = null;
      state.conceptForm.focusedConceptId = null;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    document.getElementById("btn-concept-back-list")?.addEventListener("click", backToList);
    document.getElementById("btn-tb-toc")?.addEventListener("click", backToList);
    document.getElementById("btn-tb-prev-concept")?.addEventListener("click", () => {
      if (!prevConcept) return;
      state.conceptForm.openConceptId = prevConcept.conceptId;
      state.conceptState.lastConceptId = prevConcept.conceptId;
      state.conceptState.lastExamId = examId;
      persistConceptState().catch(() => {});
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    document.getElementById("btn-tb-next-concept")?.addEventListener("click", () => {
      if (!nextConcept) return;
      state.conceptForm.openConceptId = nextConcept.conceptId;
      state.conceptState.lastConceptId = nextConcept.conceptId;
      state.conceptState.lastExamId = examId;
      persistConceptState().catch(() => {});
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    });

    for (const btn of els.main.querySelectorAll("[data-concept-mode]")) {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.conceptMode;
        state.conceptForm.viewMode = mode;
        state.conceptState.viewMode = mode;
        await persistConceptState();
        render();
      });
    }

    const updateConceptNote = async (cid, patch) => {
      const prev = state.conceptState.notes[cid] || {};
      state.conceptState.notes[cid] = { ...prev, ...patch, updatedAt: getKstIsoNow() };
      state.conceptState.lastConceptId = cid;
      state.conceptState.lastExamId = examId;
      await persistConceptState();
      notifyDbChanged("concept_note");
    };
    for (const btn of els.main.querySelectorAll("[data-c-fav]")) {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.cFav;
        await updateConceptNote(cid, { favorite: !state.conceptState.notes[cid]?.favorite });
        render();
      });
    }
    for (const btn of els.main.querySelectorAll("[data-c-done]")) {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.cDone;
        const next = !state.conceptState.notes[cid]?.completed;
        await updateConceptNote(cid, { completed: next });
        showToast(next ? "개념 학습 완료로 표시했습니다." : "학습 완료 표시를 해제했습니다.");
        render();
      });
    }
    for (const btn of els.main.querySelectorAll("[data-c-hl]")) {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.cHl;
        await updateConceptNote(cid, { highlighted: !state.conceptState.notes[cid]?.highlighted });
        render();
      });
    }
    for (const btn of els.main.querySelectorAll("[data-save-memo]")) {
      btn.addEventListener("click", async () => {
        const cid = btn.dataset.saveMemo;
        const ta = els.main.querySelector(`[data-memo-input="${CSS.escape(cid)}"]`);
        await updateConceptNote(cid, { memo: ta ? ta.value.trim() : "" });
        showToast("개념 개인 메모를 저장했습니다.");
        render();
      });
    }
    for (const img of els.main.querySelectorAll("[data-zoom-src]")) {
      img.addEventListener("click", () => {
        els.imageModalSvg.classList.add("hidden");
        els.imageModalSvg.innerHTML = "";
        els.imageModalAlt.classList.add("hidden");
        els.imageModalImg.classList.remove("hidden");
        els.imageModalImg.src = img.dataset.zoomSrc;
        els.imageModalImg.alt = img.dataset.zoomCap || "";
        els.imageModalCaption.textContent = img.dataset.zoomCap || "자료 확대";
        openModal("image-modal");
      });
    }
    for (const btn of els.main.querySelectorAll("[data-zoom-svg-concept]")) {
      btn.addEventListener("click", () => {
        const c = catalog.conceptMap.get(btn.dataset.zoomSvgConcept);
        if (!c?.visual?.diagramSvg) return;
        els.imageModalImg.classList.add("hidden");
        els.imageModalSvg.innerHTML = c.visual.diagramSvg;
        els.imageModalSvg.classList.remove("hidden");
        els.imageModalAlt.textContent = c.visual.diagramAlt || "";
        els.imageModalAlt.classList.remove("hidden");
        els.imageModalCaption.textContent = `${c.title} — 도식 확대`;
        openModal("image-modal");
      });
    }
    return;
  }

  // LEVEL 1: PART / CHAPTER HIERARCHY TOC VIEW (Compact clickable rows)
  const resumeConceptHtml =
    lastConcept && !state.conceptReturnContext
      ? `
        <div class="resume-card">
          <div style="min-width:0;">
            <div style="font-size:0.75rem;font-weight:700;color:var(--primary);">마지막으로 읽은 개념</div>
            <div style="font-size:0.9rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${escapeHtml(lastConcept.title)}
            </div>
          </div>
          <button id="btn-concept-resume" class="btn btn-primary btn-sm" type="button">이어서 읽기</button>
        </div>
      `
      : "";

  // Group visible concepts by Part -> Chapter (Accordion by Part)
  const partMap = new Map();
  for (const c of visibleConcepts) {
    const pKey = c.unitId || c.partLabel || "기본";
    const pTitle = state.snapshot.unitMap.get(c.unitId)?.title || c.partLabel || "기본 파트";
    if (!partMap.has(pKey)) {
      partMap.set(pKey, { partKey: pKey, partTitle: pTitle, chapters: new Map(), totalCount: 0, doneCount: 0 });
    }
    const chKey = c.chapterTitle || c.unitTitle || "단원";
    const partObj = partMap.get(pKey);
    partObj.totalCount += 1;
    if (notesMap[c.conceptId]?.completed) partObj.doneCount += 1;
    if (!partObj.chapters.has(chKey)) {
      partObj.chapters.set(chKey, []);
    }
    partObj.chapters.get(chKey).push(c);
  }

  const autoExpandParts = Boolean(query.trim()) || collection !== "all";
  if (!autoExpandParts && state.conceptForm.filterCollapsedParts.size > 0) {
    state.conceptForm.filterCollapsedParts.clear();
  }
  const tocHtml = Array.from(partMap.values())
    .map((part) => {
      const isExpanded = isPartExpanded(part.partKey, {
        expandedParts: state.conceptForm.expandedParts,
        filterCollapsedParts: state.conceptForm.filterCollapsedParts,
        autoExpand: autoExpandParts,
      });
      const chapterCount = part.chapters.size;
      return `
        <section class="part-accordion-card ${isExpanded ? "open" : ""}">
          <button
            class="part-accordion-trigger"
            type="button"
            data-toggle-part="${escapeHtml(part.partKey)}"
            aria-expanded="${isExpanded ? "true" : "false"}"
          >
            <span class="part-accordion-icon" aria-hidden="true">${svgIcon("book-open")}</span>
            <span style="min-width:0;flex:1;">
              <div class="part-accordion-title">${escapeHtml(part.partTitle)}</div>
              <div class="part-accordion-sub">${chapterCount}개 단원 · ${part.totalCount}개 개념 · 완료 ${part.doneCount}/${part.totalCount}</div>
            </span>
            <span class="part-accordion-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
          </button>
          ${
            isExpanded
              ? `
                <div class="part-accordion-body">
                  ${Array.from(part.chapters.entries())
                    .map(
                      ([chTitle, items]) => `
                        <div class="part-chapter-block">
                          <div class="concept-chapter-header">${escapeHtml(chTitle)}</div>
                          ${items
                            .map((c) => {
                              const note = notesMap[c.conceptId] || {};
                              const isDone = Boolean(note.completed);
                              const hasImg = Array.isArray(c.media) && c.media.length > 0;
                              const priBadge =
                                c.priority === "advanced"
                                  ? `<span class="priority-badge advanced">심화</span>`
                                  : `<span class="priority-badge">필수</span>`;
                              return `
                                <button class="concept-row-btn ${isDone ? "done" : ""}" type="button" data-open-concept-detail="${escapeHtml(
                                  c.conceptId
                                )}">
                                  <span class="concept-row-icon" aria-hidden="true">
                                    ${isDone ? svgIcon("check-circle") : svgIcon("book-open")}
                                  </span>
                                  <span style="min-width:0;flex:1;">
                                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                      <span style="font-weight:700;font-size:0.92rem;">${escapeHtml(c.title)}</span>
                                      ${priBadge}
                                      ${hasImg ? `<span class="quiz-tag" style="padding:2px 6px;font-size:0.7rem;">도판</span>` : ""}
                                      ${note.favorite ? `<span style="color:var(--primary);font-size:0.82rem;">★</span>` : ""}
                                    </div>
                                    <div class="concept-row-meta">${escapeHtml(c.shortSummary)}</div>
                                  </span>
                                  <span class="cert-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
                                </button>
                              `;
                            })
                            .join("")}
                        </div>
                      `
                    )
                    .join("")}
                </div>
              `
              : ""
          }
        </section>
      `;
    })
    .join("");

  els.main.innerHTML = `
    ${returnBarHtml}

    <div class="chip-row" style="margin-top:2px;">
      ${EXAM_ORDER.map(
        (eid) => `
          <button class="chip ${eid === examId ? "active" : ""}" type="button" data-concept-exam="${escapeHtml(eid)}">
            ${escapeHtml(EXAM_SHORT_LABELS[eid])} (${countByExam[eid] || 0})
          </button>
        `
      ).join("")}
    </div>

    ${resumeConceptHtml}

    <div class="card" style="padding:14px 16px;">
      <div style="margin-bottom:10px;">
        <div class="cert-name">${escapeHtml(EXAM_LABELS[examId])} 개념서</div>
        <div class="cert-meta">
          검증 개념 <strong>${examConcepts.length}개</strong> · 학습 완료 <strong>${completedInExam}개</strong>
          ${hiddenCount > 0 ? ` · 미승인/회수 가림 ${hiddenCount}건` : ""}
        </div>
      </div>

      <div class="search-input-wrap" style="margin-bottom:10px;">
        <input id="concept-search-input" class="text-input" type="search" value="${escapeHtml(
          query
        )}" placeholder="개념명, 키워드, 개인 메모 검색" aria-label="개념서 검색" />
      </div>

      <div class="chip-row" style="margin-bottom:0;">
        ${collections
          .map(
            ([key, label]) => `
              <button class="chip ${collection === key ? "active" : ""}" type="button" data-concept-col="${key}">${label}</button>
            `
          )
          .join("")}
      </div>
    </div>

    ${
      visibleConcepts.length === 0
        ? `
          <div class="card">
            <h3 class="card-title">${
              examConcepts.length === 0 ? "검증된 개념 자료가 아직 없습니다" : "조건에 맞는 개념이 없습니다"
            }</h3>
            <p class="helper-text" style="margin-bottom:10px;">
              ${
                examConcepts.length === 0
                  ? "우측 상단 설정(⚙)에서 기본서 팩 또는 전체 통합본 팩을 불러와 주세요."
                  : "검색어 또는 필터를 초기화하면 전체 개념 목차를 볼 수 있습니다."
              }
            </p>
            ${
              examConcepts.length === 0
                ? `<button id="btn-concept-goto-manage" class="btn btn-primary btn-block" type="button">설정에서 학습 팩 불러오기</button>`
                : `<button id="btn-concept-clear-filter" class="btn btn-secondary btn-block" type="button">필터 초기화</button>`
            }
          </div>
        `
        : tocHtml
    }
  `;

  document.getElementById("btn-concept-return")?.addEventListener("click", () => {
    const ret = state.conceptReturnContext;
    state.conceptReturnContext = null;
    if (ret?.fromTab === "quiz" && state.quiz) {
      setTab("quiz", { scrollY: ret.scrollY });
      startQuizCountdownIfNeeded();
      return;
    }
    setTab(ret?.fromTab || "review", { scrollY: ret?.scrollY || 0 });
  });

  const openDetail = (cid) => {
    state.conceptForm.openConceptId = cid;
    state.conceptForm.focusedConceptId = cid;
    state.conceptState.lastConceptId = cid;
    state.conceptState.lastExamId = examId;
    persistConceptState().catch(() => {});
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  document.getElementById("btn-concept-resume")?.addEventListener("click", () => {
    if (lastConcept) openDetail(lastConcept.conceptId);
  });
  for (const btn of els.main.querySelectorAll("[data-toggle-part]")) {
    btn.addEventListener("click", () => {
      const pKey = btn.dataset.togglePart;
      togglePartExpansion(pKey, {
        expandedParts: state.conceptForm.expandedParts,
        filterCollapsedParts: state.conceptForm.filterCollapsedParts,
        autoExpand: autoExpandParts,
      });
      Promise.resolve(render()).then(() => {
        const nextBtn = els.main.querySelector(`[data-toggle-part="${CSS.escape(pKey)}"]`);
        nextBtn?.focus();
      });
    });
  }
  for (const btn of els.main.querySelectorAll("[data-open-concept-detail]")) {
    btn.addEventListener("click", () => openDetail(btn.dataset.openConceptDetail));
  }
  document.getElementById("btn-concept-goto-manage")?.addEventListener("click", () => setTab("settings"));
  document.getElementById("btn-concept-clear-filter")?.addEventListener("click", () => {
    state.conceptForm.unitId = "";
    state.conceptForm.collection = "all";
    state.conceptForm.query = "";
    state.conceptForm.filterCollapsedParts.clear();
    render();
  });

  for (const btn of els.main.querySelectorAll("[data-concept-exam]")) {
    btn.addEventListener("click", async () => {
      const eid = btn.dataset.conceptExam;
      state.conceptForm.examId = eid;
      state.conceptForm.unitId = "";
      state.conceptForm.collection = "all";
      state.conceptForm.filterCollapsedParts.clear();
      state.conceptForm.focusedConceptId = null;
      state.conceptForm.openConceptId = null;
      state.studyForm.examId = eid;
      state.reviewForm.examId = eid;
      state.uiPrefs.selectedExam = eid;
      await setSetting("ui_prefs", state.uiPrefs);
      render();
    });
  }

  const searchInput = document.getElementById("concept-search-input");
  searchInput?.addEventListener("input", (e) => {
    const pos = e.target.selectionStart;
    state.conceptForm.query = e.target.value;
    if (!state.conceptForm.query.trim() && state.conceptForm.collection === "all") {
      state.conceptForm.filterCollapsedParts.clear();
    }
    render();
    const nextInput = document.getElementById("concept-search-input");
    if (nextInput) {
      nextInput.focus();
      if (typeof pos === "number") nextInput.setSelectionRange(pos, pos);
    }
  });

  for (const btn of els.main.querySelectorAll("[data-concept-col]")) {
    btn.addEventListener("click", () => {
      state.conceptForm.collection = btn.dataset.conceptCol;
      if (state.conceptForm.collection === "all" && !state.conceptForm.query.trim()) {
        state.conceptForm.filterCollapsedParts.clear();
      }
      render();
    });
  }
}

// ---------------------------------------------------------------------------
// 3. REVIEW VIEW (Per-Certification Breakdown + Filtered Review & Wrong Notes)
// ---------------------------------------------------------------------------

function renderReviewView() {
  const todayKst = getKstDateString();
  const conceptCatalog = buildVerifiedConceptCatalog(state.snapshot, todayKst);
  const selectedExamId = state.reviewForm.examId || state.uiPrefs.selectedExam || "kh-advanced";
  const listFilter = state.reviewForm.listFilter || "unresolved";

  const bucketsByExam = {};
  for (const eid of EXAM_ORDER) {
    bucketsByExam[eid] = getExamReviewBuckets(eid, todayKst);
  }

  const activeBucket = bucketsByExam[selectedExamId] || getExamReviewBuckets(selectedExamId, todayKst);
  const { eligibleMap, dueIds, unresolvedIds, favoriteIds } = activeBucket;
  const locked = isExamLocked(selectedExamId);

  const filterMeta = {
    unresolved: { title: "미해결 오답노트", ids: unresolvedIds, empty: "이 자격증에 출제 가능한 미해결 오답이 없습니다." },
    due: { title: "오늘 복습 예정", ids: dueIds, empty: "이 자격증에 오늘 예정된 복습 문항이 없습니다." },
    favorite: { title: "즐겨찾기 문항", ids: favoriteIds, empty: "이 자격증에 즐겨찾기한 문항이 없습니다." },
  };
  const currentList = filterMeta[listFilter] || filterMeta.unresolved;

  els.main.innerHTML = `
    <div class="section-heading" style="margin-top:4px;">자격증별 복습 현황</div>
    <div class="cert-list">
      ${EXAM_ORDER.map((eid) => {
        const b = bucketsByExam[eid];
        const isActive = eid === selectedExamId;
        return `
          <button class="cert-card cert-card-review ${isActive ? "active" : ""}" type="button" data-review-exam="${escapeHtml(eid)}">
            <span class="cert-icon-wrap" aria-hidden="true">${CERT_SVG_ICONS[eid] || ""}</span>
            <span class="cert-info">
              <div class="cert-name">${escapeHtml(EXAM_LABELS[eid])}</div>
              <div class="cert-meta">
                복습 예정 <strong class="${b.dueIds.length > 0 ? "accent-text" : ""}">${b.dueIds.length}</strong>
                · 오답 <strong class="${b.unresolvedIds.length > 0 ? "terra-text" : ""}">${b.unresolvedIds.length}</strong>
                · 즐겨찾기 <strong>${b.favoriteIds.length}</strong>
              </div>
            </span>
          </button>
        `;
      }).join("")}
    </div>

    <div class="card">
      <div class="mode-card-header">
        <h2 class="card-title">${escapeHtml(EXAM_SHORT_LABELS[selectedExamId])} 간격 반복 복습</h2>
        <span class="mode-badge">출제 가능 ${activeBucket.eligible.length}문항</span>
      </div>
      <p class="helper-text">오답·부분정답은 다음 날 복습으로 등록되며, 예정일 이후 1차(+3일) → 2차(+7일) 성공 시 해결 처리됩니다.</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <button id="btn-rev-due" class="btn btn-primary btn-block" type="button" ${
          locked || dueIds.length === 0 ? "disabled" : ""
        }>오늘 복습 예정 풀기 (${dueIds.length}문항)</button>
        <div class="btn-row">
          <button id="btn-rev-unresolved" class="btn btn-secondary" type="button" ${
            locked || unresolvedIds.length === 0 ? "disabled" : ""
          }>미해결 오답 (${unresolvedIds.length})</button>
          <button id="btn-rev-fav" class="btn btn-secondary" type="button" ${
            locked || favoriteIds.length === 0 ? "disabled" : ""
          }>즐겨찾기 (${favoriteIds.length})</button>
        </div>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">${escapeHtml(EXAM_SHORT_LABELS[selectedExamId])} ${currentList.title} (${currentList.ids.length}문항)</h2>
      <div class="chip-row" style="margin-top:10px;">
        <button class="chip ${listFilter === "unresolved" ? "active" : ""}" type="button" data-review-filter="unresolved">미해결 오답 (${unresolvedIds.length})</button>
        <button class="chip ${listFilter === "due" ? "active" : ""}" type="button" data-review-filter="due">오늘 복습 (${dueIds.length})</button>
        <button class="chip ${listFilter === "favorite" ? "active" : ""}" type="button" data-review-filter="favorite">즐겨찾기 (${favoriteIds.length})</button>
      </div>
      ${
        currentList.ids.length === 0
          ? `<p class="muted" style="margin:6px 0 0;">${currentList.empty}</p>`
          : currentList.ids
              .map((qid) => {
                const q = eligibleMap.get(qid);
                const p = state.snapshot.progressMap.get(qid);
                const unitTitle = state.snapshot.unitMap.get(q.unit_id)?.title || q.unit_id;
                const linkedConceptId = (q.explanation?.concept_ids || []).find((cid) =>
                  conceptCatalog.conceptMap.has(cid)
                );
                return `
                  <div class="list-item">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.9rem;">${escapeHtml(q.id)} <span class="muted">· ${escapeHtml(unitTitle)}</span></div>
                      <div class="muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(q.stem)}</div>
                      <div class="muted" style="font-size:0.76rem;margin-top:2px;">다음 복습: ${escapeHtml(p?.next_review_date || "-")} · 단계 ${p?.review_level || 0}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-shrink:0;">
                      ${
                        linkedConceptId
                          ? `<button class="btn btn-secondary btn-sm" data-review-concept="${escapeHtml(linkedConceptId)}" type="button">개념</button>`
                          : ""
                      }
                      <button class="btn btn-secondary btn-sm" data-solve-single="${escapeHtml(q.id)}" type="button" ${
                        locked ? "disabled" : ""
                      }>풀기</button>
                    </div>
                  </div>
                `;
              })
              .join("")
      }
    </div>
  `;

  for (const btn of els.main.querySelectorAll("[data-review-exam]")) {
    btn.addEventListener("click", async () => {
      const eid = btn.dataset.reviewExam;
      state.reviewForm.examId = eid;
      state.studyForm.examId = eid;
      state.uiPrefs.selectedExam = eid;
      await setSetting("ui_prefs", state.uiPrefs);
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-review-filter]")) {
    btn.addEventListener("click", () => {
      state.reviewForm.listFilter = btn.dataset.reviewFilter;
      render();
    });
  }
  document.getElementById("btn-rev-due")?.addEventListener("click", () =>
    startSession(dueIds, `${EXAM_SHORT_LABELS[selectedExamId]} 오늘 복습`, { examId: selectedExamId })
  );
  document.getElementById("btn-rev-unresolved")?.addEventListener("click", () =>
    startSession(unresolvedIds, `${EXAM_SHORT_LABELS[selectedExamId]} 오답노트`, { examId: selectedExamId })
  );
  document.getElementById("btn-rev-fav")?.addEventListener("click", () =>
    startSession(favoriteIds, `${EXAM_SHORT_LABELS[selectedExamId]} 즐겨찾기`, { examId: selectedExamId })
  );
  for (const btn of els.main.querySelectorAll("[data-solve-single]")) {
    btn.addEventListener("click", () =>
      startSession([btn.dataset.solveSingle], `${EXAM_SHORT_LABELS[selectedExamId]} 단일 복습`, { examId: selectedExamId })
    );
  }
  for (const btn of els.main.querySelectorAll("[data-review-concept]")) {
    btn.addEventListener("click", () => openConceptFromLink(btn.dataset.reviewConcept, "review"));
  }
}

// ---------------------------------------------------------------------------
// 4. STATS VIEW (Dedicated Learning Analytics & Weak Units Only)
// ---------------------------------------------------------------------------

function renderStatsView() {
  const stats = computeStudyStats(state.snapshot, null);
  const mastery = computeMasterySummary(state.snapshot, null);
  const { blocked } = partitionQuestionsByGuard(state.snapshot, null);
  const reportedList = getActiveReports(state.snapshot.progressList);

  const blockReasonCounts = {};
  for (const b of blocked) {
    blockReasonCounts[b.guard.code] = (blockReasonCounts[b.guard.code] || 0) + 1;
  }

  els.main.innerHTML = `
    <div class="card">
      <h2 class="card-title">학습 통계 요약</h2>
      <div class="summary-grid" style="margin-top:12px;">
        <div style="background:var(--surface-subtle);border-radius:14px;padding:13px;">
          <div class="summary-label">연속 / 누적 학습일</div>
          <div class="summary-num accent" style="font-size:1.3rem;">${stats.streak} / ${stats.cumulativeDays}일</div>
        </div>
        <div style="background:var(--surface-subtle);border-radius:14px;padding:13px;">
          <div class="summary-label">전체 정답률</div>
          <div class="summary-num" style="font-size:1.3rem;">${stats.accuracy !== null ? `${stats.accuracy}%` : "-"}</div>
          <div class="muted" style="font-size:0.75rem;">${stats.correctCount} / ${stats.denom}</div>
        </div>
        <div style="background:var(--surface-subtle);border-radius:14px;padding:13px;">
          <div class="summary-label">누적 풀이 (고유)</div>
          <div class="summary-num" style="font-size:1.3rem;">${stats.totalSubmissions} (${stats.distinctSolved})</div>
        </div>
        <div style="background:var(--surface-subtle);border-radius:14px;padding:13px;">
          <div class="summary-label">학습 진도율</div>
          <div class="summary-num" style="font-size:1.3rem;">${stats.progressPct}%</div>
          <div class="muted" style="font-size:0.75rem;">${stats.solvedEligible} / ${stats.eligibleCount}</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <h2 class="card-title" style="margin:0;">숙지도 3단계 분포</h2>
        <div style="display:flex;gap:6px;">
          <button id="btn-stats-export-pdf" class="btn btn-primary btn-sm" type="button" ${
            mastery.unknown + mastery.unsure === 0 ? "disabled" : ""
          }>PDF 저장</button>
          <button id="btn-stats-export-mastery" class="btn btn-secondary btn-sm" type="button" ${
            mastery.unknown + mastery.unsure === 0 ? "disabled" : ""
          }>JSON</button>
        </div>
      </div>
      <div class="mastery-pill-grid">
        <div class="mastery-pill known">잘 앎 ${mastery.known}</div>
        <div class="mastery-pill unsure">애매함 ${mastery.unsure}</div>
        <div class="mastery-pill unknown">모름 ${mastery.unknown}</div>
      </div>
      <p class="helper-text" style="margin:10px 0 0;">
        풀이 화면 하단에서 체크한 <strong>모름·애매함</strong> 문항을 <strong>PDF로 바로 저장</strong>하거나 JSON으로 내보낼 수 있습니다.
      </p>
    </div>

    ${
      stats.unitStats.length > 0
        ? `
          <div class="card">
            <h2 class="card-title">단원별 첫 풀이 정답률 (10문항 미만 판단 보류)</h2>
            ${stats.unitStats
              .map(
                (u) => `
                  <div class="list-item" style="flex-direction:column;align-items:stretch;gap:6px;">
                    <div style="display:flex;justify-content:space-between;font-size:0.88rem;">
                      <span style="font-weight:600;">${escapeHtml(u.title)}</span>
                      <span>${
                        u.accuracy !== null ? `${u.accuracy}% (${u.first_correct}/${u.first_attempts})` : "기록 없음"
                      } ${!u.weak_judgable ? '<span class="muted">(표본&lt;10)</span>' : ""}</span>
                    </div>
                    <div class="progress-bar" style="margin:0;"><div class="progress-fill" style="width:${u.accuracy || 0}%;"></div></div>
                  </div>
                `
              )
              .join("")}
          </div>
        `
        : ""
    }

    ${
      blocked.length > 0
        ? `
          <div class="banner warn">
            <strong>출제 제외(하드 가드 차단) ${blocked.length}건:</strong>
            ${Object.entries(blockReasonCounts)
              .map(([code, cnt]) => {
                const friendly = {
                  TOMBSTONE_UNCONFIRMED_DEVICE: "PC 중지목록 대조 필요",
                  STANDARD_MISMATCH: "구 샘플팩/다른 기준판 문항",
                  NOT_VERIFIED: "미승인(검토 대기) 문항",
                  LOCAL_REPORTED: "오류 신고 숨김 문항",
                  TOMBSTONED: "사용 중지(회수) 문항",
                }[code];
                return `${escapeHtml(friendly || code)} ${cnt}건`;
              })
              .join(", ")}
            <div style="margin-top:8px;">
              <button id="btn-stats-fix-packs" class="btn btn-secondary btn-sm" type="button">설정에서 팩 정리 · 중지목록 대조</button>
            </div>
          </div>
        `
        : ""
    }

    <div class="card">
      <h2 class="card-title">판별 오류 신고 목록 (${reportedList.length}건)</h2>
      ${
        reportedList.length === 0
          ? '<p class="muted" style="margin:6px 0 0;">신고된 문항이 없습니다.</p>'
          : reportedList
              .map(
                (r) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(r.question_id)}</strong> (rev.${r.revision} · ${escapeHtml(
                  REPORT_REASON_LABELS[r.reason] || r.reason
                )})
                      <div class="muted">${escapeHtml(r.note || "메모 없음")} · ${escapeHtml(r.reported_at || "")}</div>
                    </div>
                  </div>
                `
              )
              .join("")
      }
    </div>

    <div class="card" style="padding:14px 16px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div class="muted" style="font-size:0.84rem;">학습 팩 불러오기 · 백업 · 화면 설정</div>
        <button id="btn-stats-open-settings" class="btn btn-secondary btn-sm" type="button">설정 열기</button>
      </div>
    </div>
  `;

  document.getElementById("btn-stats-export-pdf")?.addEventListener("click", handleMasteryNotesPdf);
  document.getElementById("btn-stats-export-mastery")?.addEventListener("click", handleMasteryNotesExport);
  document.getElementById("btn-stats-fix-packs")?.addEventListener("click", () => setTab("settings"));
  document.getElementById("btn-stats-open-settings")?.addEventListener("click", () => setTab("settings"));
}

// ---------------------------------------------------------------------------
// 4.5. SETTINGS VIEW (04_settings.jpg: 3 Pack Types, Tombstones, Backup, Display)
// ---------------------------------------------------------------------------

function renderSettingsView() {
  const mastery = computeMasterySummary(state.snapshot, null);
  const examLockSummary = Object.entries(state.snapshot.tombstoneMeta?.by_exam || {})
    .map(
      ([eid, info]) =>
        `${escapeHtml(EXAM_SHORT_LABELS[eid] || eid)} 세대 ${info.generation}(${info.pc_confirmed ? "확인됨" : "대조 필요"})`
    )
    .join(" · ");

  els.main.innerHTML = `
    <div class="settings-group-title">학습 팩 관리</div>
    <div class="settings-list-card">
      <label class="settings-row" for="input-pack-full">
        <span class="settings-row-left">
          ${svgIcon("package")}
          <span>
            <div class="settings-row-title">전체 통합본 팩 불러오기</div>
            <div class="settings-row-sub">개념서 + 문제 일괄 .studynote.zip</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <label class="settings-row" for="input-pack-questions">
        <span class="settings-row-left">
          ${svgIcon("clipboard-check")}
          <span>
            <div class="settings-row-title">문제 팩 불러오기</div>
            <div class="settings-row-sub">문제·이미지 단독 추가 (학습 기록 보존)</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <label class="settings-row" for="input-pack-textbook">
        <span class="settings-row-left">
          ${svgIcon("book-open")}
          <span>
            <div class="settings-row-title">기본서 팩 불러오기</div>
            <div class="settings-row-sub">개념서 단원 단독 추가</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <label class="settings-row" for="input-tombstones-json">
        <span class="settings-row-left">
          ${svgIcon("monitor-sync")}
          <span>
            <div class="settings-row-title">PC 중지목록 대조</div>
            <div class="settings-row-sub">tombstones.json 최신화 · 누적 ${state.snapshot.tombstones.length}건 (세대 ${state.snapshot.tombstoneMeta.generation})</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
    </div>

    <input id="input-pack-full" type="file" accept=".zip,.studynote.zip" class="hidden" />
    <input id="input-pack-questions" type="file" accept=".zip,.studynote.zip" class="hidden" />
    <input id="input-pack-textbook" type="file" accept=".zip,.studynote.zip" class="hidden" />
    <input id="input-tombstones-json" type="file" accept=".json,application/json" class="hidden" />

    ${
      state.snapshot.packs.length > 0
        ? `
          <div class="settings-group-title">설치된 학습 팩 (${state.snapshot.packs.length}개)</div>
          <div class="card" style="padding:12px 16px;">
            ${
              examLockSummary
                ? `<div class="muted" style="font-size:0.78rem;margin-bottom:8px;">${examLockSummary}</div>`
                : ""
            }
            ${state.snapshot.packs
              .map(
                (p) => `
                  <div class="list-item">
                    <div style="min-width:0;">
                      <div style="font-weight:700;font-size:0.9rem;">
                        ${escapeHtml(p.title)}
                        <span class="priority-badge" style="margin-left:6px;">${escapeHtml(
                          PACK_TYPE_LABELS[p.pack_type] || "문제 팩"
                        )}</span>
                      </div>
                      <div class="muted" style="font-size:0.78rem;">
                        ${escapeHtml(p.pack_id)} v${escapeHtml(p.pack_version)} · 문항 ${p.question_count || 0} / 개념 ${p.concept_count || 0}
                      </div>
                    </div>
                    <button class="btn btn-secondary btn-sm" data-delete-pack="${escapeHtml(p.pack_id)}" type="button">제거</button>
                  </div>
                `
              )
              .join("")}
          </div>
        `
        : ""
    }

    <div class="settings-group-title">백업 및 암기노트</div>
    <div class="settings-list-card">
      <button id="btn-export-backup" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("upload")}
          <span>
            <div class="settings-row-title">학습 기록 백업 내보내기</div>
            <div class="settings-row-sub">JSON 파일 저장 (체크섬·판별 신고·중지목록 포함)</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <label class="settings-row" for="input-restore-json">
        <span class="settings-row-left">
          ${svgIcon("download")}
          <span>
            <div class="settings-row-title">백업 파일로 복구하기</div>
            <div class="settings-row-sub">기존 기록 안전 검증 후 복원</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <button id="btn-export-mastery-pdf" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("file-text")}
          <span>
            <div class="settings-row-title">맞춤 암기노트 PDF 저장</div>
            <div class="settings-row-sub">모름 ${mastery.unknown} · 애매함 ${mastery.unsure} 항목 바로 인쇄 / PDF 저장</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <button id="btn-export-mastery" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("file-text")}
          <span>
            <div class="settings-row-title">맞춤 암기노트 JSON 내보내기</div>
            <div class="settings-row-sub">PC 변환용 원본 JSON 저장</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
    </div>
    <input id="input-restore-json" type="file" accept=".json,application/json" class="hidden" />

    <div class="settings-group-title">화면 및 앱 정보</div>
    <div class="settings-list-card">
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("type")}
          <span class="settings-row-title">글자 크기</span>
        </span>
        <div class="seg-mini" role="group" aria-label="글자 크기 선택">
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 1 ? "active" : ""}" data-font-btn="1" type="button">작게</button>
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 2 ? "active" : ""}" data-font-btn="2" type="button">보통</button>
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 3 ? "active" : ""}" data-font-btn="3" type="button">크게</button>
        </div>
      </div>
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("moon")}
          <span class="settings-row-title">다크 모드</span>
        </span>
        <button id="btn-toggle-dark" class="toggle-switch ${
          state.uiPrefs.theme === "dark" ? "on" : ""
        }" type="button" role="switch" aria-checked="${
    state.uiPrefs.theme === "dark" ? "true" : "false"
  }" aria-label="다크 모드 전환"></button>
      </div>
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("cpu")}
          <span>
            <div class="settings-row-title">오프라인 저장 현황 · 버전</div>
            <div class="settings-row-sub">
              수식: ${isKatexLoaded() ? "KaTeX 로컬" : "내장 폴백"} · 영구 저장: ${state.storagePersisted ? "승인" : "기본"}
            </div>
          </span>
        </span>
        <span class="muted" style="font-size:0.8rem;font-weight:600;white-space:nowrap;">
          v${APP_VERSION} · ${state.swReady ? "오프라인 준비" : "확인 중"}
        </span>
      </div>
    </div>
  `;

  document.getElementById("input-pack-full")?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0], "full");
    e.target.value = "";
  });
  document.getElementById("input-pack-questions")?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0], "questions");
    e.target.value = "";
  });
  document.getElementById("input-pack-textbook")?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0], "textbook");
    e.target.value = "";
  });
  document.getElementById("input-tombstones-json")?.addEventListener("change", (e) => {
    handlePcTombstonesFileSelect(e.target.files?.[0]);
    e.target.value = "";
  });
  document.getElementById("btn-export-backup")?.addEventListener("click", handleBackupExport);
  document.getElementById("input-restore-json")?.addEventListener("change", (e) => {
    handleBackupFileSelect(e.target.files?.[0]);
    e.target.value = "";
  });
  document.getElementById("btn-export-mastery-pdf")?.addEventListener("click", handleMasteryNotesPdf);
  document.getElementById("btn-export-mastery")?.addEventListener("click", handleMasteryNotesExport);

  for (const btn of els.main.querySelectorAll("[data-delete-pack]")) {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.deletePack;
      if (!confirm(`학습 팩 '${pid}'을(를) 제거하시겠습니까? (개인 학습 기록은 보존됩니다)`)) return;
      const res = await deletePackAtomic(pid);
      notifyDbChanged("pack_delete");
      await refreshSnapshot();
      showToast(`팩 제거 완료: ${res.pack_id} (문항 ${res.removed_questions} · 개념 ${res.removed_concepts} 제거, 기록 보존)`);
      render();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-font-btn]")) {
    btn.addEventListener("click", async () => {
      state.uiPrefs.fontScale = Number(btn.dataset.fontBtn);
      await setSetting("ui_prefs", state.uiPrefs);
      applyUiPrefs();
      render();
    });
  }

  document.getElementById("btn-toggle-dark")?.addEventListener("click", async () => {
    state.uiPrefs.theme = state.uiPrefs.theme === "dark" ? "light" : "dark";
    await setSetting("ui_prefs", state.uiPrefs);
    applyUiPrefs();
    render();
  });
}

// ---------------------------------------------------------------------------
// 5. QUIZ VIEW (Thin Forest Progress Bar + Paper Workbook + Fixed Thumb Bar)
// ---------------------------------------------------------------------------

async function renderMediaListHtml(mediaList, packId, packVersion) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return "";
  const parts = [];
  for (const m of mediaList) {
    const assetKey = makeMediaKey(packId, packVersion, m.path);
    const blob = await getMediaBlob(assetKey);
    if (!blob) {
      parts.push(`<div class="banner warn">이미지 누락: ${escapeHtml(m.alt || m.path)}</div>`);
      continue;
    }
    const url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    parts.push(`
      <figure class="media-figure">
        <img src="${url}" alt="${escapeHtml(m.alt)}" data-zoom-src="${url}" data-zoom-cap="${escapeHtml(
      m.caption || m.alt
    )}" />
        ${m.caption ? `<figcaption class="media-caption">${escapeHtml(m.caption)}</figcaption>` : ""}
      </figure>
    `);
  }
  return parts.join("");
}

function renderExplanationBlockHtml(question, submittedResult, selectedChoiceId) {
  const exp = question.explanation || {};
  const badgeMap = {
    correct: ["correct", "정답입니다"],
    partial: ["partial", "부분정답 · 복습 등록"],
    wrong: ["wrong", "오답 · 복습 등록"],
  };
  const [badgeClass, badgeText] = badgeMap[submittedResult] || ["", "해설"];

  let selectedWrongHtml = "";
  if (
    question.question_type === "mcq" &&
    selectedChoiceId &&
    selectedChoiceId !== question.answer?.correct_choice_id &&
    exp.choice_notes?.[selectedChoiceId]
  ) {
    selectedWrongHtml = `
      <div class="banner danger" style="margin-top:12px;margin-bottom:0;">
        <strong>내가 고른 보기 (${escapeHtml(selectedChoiceId)}):</strong> ${escapeHtml(
      exp.choice_notes[selectedChoiceId]
    )}
      </div>
    `;
  }

  let stepsHtml = "";
  if (Array.isArray(exp.steps_latex) && exp.steps_latex.length > 0) {
    stepsHtml = exp.steps_latex.map(renderMathBlockHtml).join("");
  }

  const accordions = [];

  if (question.question_type === "mcq" && exp.choice_notes) {
    const rows = (question.choices || [])
      .map((c) => {
        const isCorrect = c.id === question.answer?.correct_choice_id;
        return `<p style="margin:8px 0;"><strong>${escapeHtml(c.id)} ${isCorrect ? "(정답)" : ""}:</strong> ${escapeHtml(
          exp.choice_notes[c.id] || ""
        )}</p>`;
      })
      .join("");
    accordions.push(`
      <details class="accordion">
        <summary>전체 선택지별 해설</summary>
        <div class="accordion-body">${rows}</div>
      </details>
    `);
  }

  if (question.question_type === "composite" && Array.isArray(question.sub_questions)) {
    const subRows = question.sub_questions
      .map((sq) => {
        const subSteps = (sq.explanation?.steps_latex || []).map(renderMathBlockHtml).join("");
        return `
          <div class="subq-card">
            <strong>${escapeHtml(sq.stem)}</strong>
            <div style="margin-top:6px;"><strong>모범답안:</strong> ${escapeHtml(sq.answer?.model_answer || "")}</div>
            <p style="margin:6px 0;">${escapeHtml(sq.explanation?.core || "")}</p>
            ${subSteps}
            ${sq.explanation?.pitfalls ? `<p class="muted">주의: ${escapeHtml(sq.explanation.pitfalls)}</p>` : ""}
          </div>
        `;
      })
      .join("");
    accordions.push(`
      <details class="accordion" open>
        <summary>소문항별 모범답안 및 단계 풀이</summary>
        <div class="accordion-body">${subRows}</div>
      </details>
    `);
  }

  if (exp.detail || exp.comparison_table) {
    const tableHtml = exp.comparison_table ? renderResponsiveTableHtml(exp.comparison_table) : "";
    accordions.push(`
      <details class="accordion">
        <summary>상세 이론 · 비교 정리</summary>
        <div class="accordion-body">
          ${exp.detail ? `<p style="margin-top:8px;">${escapeHtml(exp.detail)}</p>` : ""}
          ${tableHtml}
        </div>
      </details>
    `);
  }

  if (exp.pitfalls || exp.memory_tip) {
    accordions.push(`
      <details class="accordion">
        <summary>헷갈리기 쉬운 점 · 암기 포인트</summary>
        <div class="accordion-body">
          ${exp.pitfalls ? `<p style="margin-top:8px;"><strong>주의:</strong> ${escapeHtml(exp.pitfalls)}</p>` : ""}
          ${exp.memory_tip ? `<p style="margin-bottom:0;"><strong>암기:</strong> ${escapeHtml(exp.memory_tip)}</p>` : ""}
        </div>
      </details>
    `);
  }

  if (Array.isArray(question.references) && question.references.length > 0) {
    const refHtml = question.references
      .map(
        (r) => `
          <p style="margin:8px 0;">
            <strong>${escapeHtml(r.org)}</strong> — ${escapeHtml(r.doc_title)}<br/>
            <span class="muted">${escapeHtml(r.section_or_page)} (확인일: ${escapeHtml(r.checked_at)})</span>
          </p>
        `
      )
      .join("");
    accordions.push(`
      <details class="accordion">
        <summary>공식 출처 · 기준판 (${escapeHtml(question.validity?.standard_version || "")})</summary>
        <div class="accordion-body">${refHtml}</div>
      </details>
    `);
  }

  const conceptCatalog = buildVerifiedConceptCatalog(state.snapshot);
  const rawConceptIds = [
    ...(Array.isArray(question.concept_ids) ? question.concept_ids : []),
    ...(Array.isArray(exp.concept_ids) ? exp.concept_ids : []),
  ];
  const linkedConceptIds = Array.from(new Set(rawConceptIds)).filter((cid) =>
    conceptCatalog.conceptMap.has(cid)
  );
  const conceptJumpHtml =
    linkedConceptIds.length > 0
      ? linkedConceptIds
          .map((cid) => {
            const c = conceptCatalog.conceptMap.get(cid);
            return `
              <button class="concept-link-row" type="button" data-open-concept="${escapeHtml(cid)}">
                <span style="display:inline-flex;align-items:center;gap:8px;min-width:0;">
                  ${svgIcon("book-open", "ico-sm")}
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">관련 개념서 · ${escapeHtml(c.title)}</span>
                </span>
                ${svgIcon("arrow-right", "ico-sm")}
              </button>
            `;
          })
          .join("")
      : "";

  return `
    <div class="exp-core">
      <span class="exp-result-badge ${badgeClass}">${badgeText}</span>
      <div style="font-weight:700;margin-bottom:6px;">정답: ${escapeHtml(
        question.question_type === "mcq"
          ? question.answer?.correct_choice_id
          : question.answer?.model_answer || ""
      )}</div>
      <p style="margin:0;">${escapeHtml(exp.core || "")}</p>
      ${selectedWrongHtml}
      ${stepsHtml}
      ${conceptJumpHtml}
    </div>
    ${accordions.join("")}
  `;
}

async function renderQuizView() {
  revokeObjectUrls();
  const ctx = getCurrentQuestionWithGuard();
  if (!ctx) {
    setTab("home");
    return;
  }

  const { session, busy } = state.quiz;
  const idx = session.current_index;
  const total = session.question_ids.length;
  const { question, progress, guard } = ctx;

  // Update top bar progress bar & jump trigger (02_quiz.jpg)
  const pct = Math.round(((idx + 1) / Math.max(1, total)) * 100);
  els.quizProgressFill.style.width = `${pct}%`;
  els.quizCounterPill.textContent = `${idx + 1} / ${total}`;
  els.headerJumpText.textContent = `${idx + 1} / ${total}`;
  els.headerTitle.textContent =
    (question && EXAM_SHORT_LABELS[question.exam_id]) || session.mode_label || "문제 풀이";

  if (!guard.eligible) {
    els.btnTopFav.classList.add("hidden");
    els.btnTopReport.classList.add("hidden");
    const isInvalidSession = guard.code === "SESSION_REVISION_MISSING";
    els.main.innerHTML = `
      <div class="card">
        <div class="quiz-tag-row">
          <span class="quiz-tag">${escapeHtml(ctx.qid || "-")}</span>
        </div>
        <div class="banner danger">
          <strong>출제 차단 (${escapeHtml(guard.code)}):</strong> ${escapeHtml(guard.reason)}
        </div>
        <p class="helper-text">정확성 보호 규칙에 따라 이 문항은 즉시 가려집니다. 이전 기록은 보존됩니다.</p>
      </div>
    `;
    els.quizBottomBar.innerHTML = `
      <div class="nav-action-row">
        ${
          isInvalidSession
            ? `<button id="btn-quiz-reset-session" class="btn btn-primary btn-main" type="button">홈으로 돌아가기</button>`
            : `<button id="btn-quiz-next" class="btn btn-primary btn-main" type="button" ${busy ? "disabled" : ""}>${
                idx + 1 < total ? "다음 문제로 건너뛰기" : "세션 종료"
              }</button>`
        }
      </div>
    `;

    document.getElementById("btn-quiz-reset-session")?.addEventListener("click", async () => {
      state.quiz = null;
      setTab("home");
    });
    document.getElementById("btn-quiz-next")?.addEventListener("click", () => moveQuizIndex(1));
    return;
  }

  // Update top bar fav & report icons
  const isFav = Boolean(progress && progress.favorite);
  els.btnTopFav.classList.remove("hidden");
  els.btnTopReport.classList.remove("hidden");
  els.btnTopFav.innerHTML = isFav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG;
  els.btnTopFav.classList.toggle("fav-active", isFav);
  els.btnTopFav.disabled = busy;
  els.btnTopReport.disabled = busy;

  els.btnTopFav.onclick = async () => {
    if (state.quiz?.busy) return;
    const next = await toggleFavoriteAtomic(question);
    notifyDbChanged("favorite");
    await refreshSnapshot();
    showToast(next ? "즐겨찾기에 추가했습니다." : "즐겨찾기를 해제했습니다.");
    render();
  };
  els.btnTopReport.onclick = () => {
    if (state.quiz?.busy) return;
    state.reportTargetQuestion = question;
    els.reportNote.value = "";
    openModal("report-modal");
  };

  const submitted = session.results?.[idx] || null;
  const revealed = Boolean(submitted) || state.quiz.revealed;

  let passageHtml = "";
  if (question.passage_id) {
    const p = state.snapshot.passageMap.get(makePassageKey(question._pack_id, question.passage_id));
    if (p) {
      const pMedia = await renderMediaListHtml(p.media, question._pack_id, question._pack_version);
      const pMath = (p.math_blocks || []).map(renderMathBlockHtml).join("");
      passageHtml = `
        <details class="accordion" style="margin-top:0;margin-bottom:14px;" ${
          state.quiz.passageCollapsed ? "" : "open"
        }>
          <summary>공통 지문 · ${escapeHtml(p.title)}</summary>
          <div class="accordion-body">
            <div style="white-space:pre-wrap;margin-top:8px;">${escapeHtml(p.content)}</div>
            ${pMedia}
            ${pMath}
          </div>
        </details>
      `;
    }
  }

  const mediaHtml = await renderMediaListHtml(question.media, question._pack_id, question._pack_version);
  const mathHtml = (question.math_blocks || []).map(renderMathBlockHtml).join("");

  let interactionHtml = "";

  if (question.question_type === "mcq") {
    const correctId = question.answer?.correct_choice_id;
    const circled = { A: "①", B: "②", C: "③", D: "④", E: "⑤" };
    interactionHtml = `
      <div class="choice-list">
        ${(question.choices || [])
          .map((c) => {
            const isSelected = state.quiz.selectedChoice === c.id;
            const isStruck = state.quiz.struckChoices.has(c.id);
            const isCorrectRow = Boolean(submitted && c.id === correctId);
            let cls = "choice-btn";
            if (submitted) {
              if (c.id === correctId) cls += " correct";
              else if (c.id === submitted.selectedChoiceId) cls += " wrong";
            } else if (isSelected) {
              cls += " selected";
            }
            if (isStruck && !submitted) cls += " struck";

            return `
              <div class="choice-row">
                <button class="${cls}" type="button" data-choice-id="${escapeHtml(c.id)}" ${
              submitted || busy ? "disabled" : ""
            }>
                  <span class="choice-badge">${
                    isCorrectRow ? svgIcon("check-circle", "ico-sm") : escapeHtml(circled[c.id] || c.id)
                  }</span>
                  <span>${escapeHtml(c.text)}</span>
                  ${isCorrectRow ? `<span class="choice-correct-pill">정답</span>` : ""}
                </button>
                <button class="strike-btn ${isStruck ? "active" : ""}" type="button" data-strike-id="${escapeHtml(
              c.id
            )}" aria-label="${escapeHtml(c.id)} 소거" ${submitted || busy ? "disabled" : ""}>✕</button>
              </div>
            `;
          })
          .join("")}
      </div>
      <p class="helper-text" style="margin-top:8px;margin-bottom:0;">길게 누르거나 오른쪽 ✕ 버튼으로 오답 선지를 소거할 수 있습니다.</p>
    `;
  } else {
    const subQuestionsHtml =
      question.question_type === "composite" && Array.isArray(question.sub_questions)
        ? question.sub_questions
            .map(
              (sq) => `
                <div class="subq-card">
                  <div><strong>${escapeHtml(sq.stem)}</strong></div>
                  ${(sq.math_blocks || []).map(renderMathBlockHtml).join("")}
                </div>
              `
            )
            .join("")
        : "";

    const allKeywords = [];
    if (question.question_type === "composite" && Array.isArray(question.sub_questions)) {
      for (const sq of question.sub_questions) {
        for (const kw of sq.answer?.required_keywords || []) {
          allKeywords.push(`[${sq.sub_id}] ${kw}`);
        }
      }
    } else {
      for (const kw of question.answer?.required_keywords || []) {
        allKeywords.push(kw);
      }
    }

    if (!revealed) {
      interactionHtml = `
        ${subQuestionsHtml}
        <label class="field-label" for="self-note">내 풀이 메모 (선택)</label>
        <textarea id="self-note" class="text-input" rows="3" placeholder="핵심 키워드나 계산 값을 메모한 뒤 아래 버튼으로 모범답안을 확인하세요." ${
          busy ? "disabled" : ""
        }></textarea>
      `;
    } else if (!submitted) {
      const subModelHtml =
        question.question_type === "composite" && Array.isArray(question.sub_questions)
          ? question.sub_questions
              .map(
                (sq) => `
                  <div class="subq-card">
                    <div><strong>${escapeHtml(sq.stem)}</strong></div>
                    <div style="margin-top:6px;"><strong>모범답안:</strong> ${escapeHtml(sq.answer?.model_answer || "")}</div>
                    ${(sq.explanation?.steps_latex || []).map(renderMathBlockHtml).join("")}
                  </div>
                `
              )
              .join("")
          : `
            <div class="exp-core" style="margin-top:12px;">
              <div><strong>모범답안:</strong> ${escapeHtml(question.answer?.model_answer || "")}</div>
              ${(question.explanation?.steps_latex || []).map(renderMathBlockHtml).join("")}
            </div>
          `;

      interactionHtml = `
        ${subModelHtml}
        <div class="card" style="margin-top:12px;">
          <h3 class="card-title">핵심 키워드 직접 체크</h3>
          <div class="keyword-list">
            ${allKeywords
              .map(
                (kw, kIdx) => `
                  <label class="keyword-item">
                    <input type="checkbox" data-kw-idx="${kIdx}" ${
                  state.quiz.checkedKeywords.has(kIdx) ? "checked" : ""
                } ${busy ? "disabled" : ""} />
                    <span>${escapeHtml(kw)}</span>
                  </label>
                `
              )
              .join("")}
          </div>
          <p class="helper-text">키워드 충족 여부를 확인하고 직접 채점하세요.</p>
          <div class="btn-row">
            <button class="btn btn-success" data-self-grade="correct" type="button" ${busy ? "disabled" : ""}>정답</button>
            <button class="btn btn-warning" data-self-grade="partial" type="button" ${busy ? "disabled" : ""}>부분정답</button>
            <button class="btn btn-danger" data-self-grade="wrong" type="button" ${busy ? "disabled" : ""}>오답</button>
          </div>
        </div>
      `;
    } else {
      interactionHtml = subQuestionsHtml;
    }
  }

  const explanationHtml = submitted
    ? renderExplanationBlockHtml(question, submitted.result, submitted.selectedChoiceId)
    : "";

  const unitTitle = state.snapshot.unitMap.get(question.unit_id)?.title || question.unit_id;
  const sourceLabelMap = {
    official_past: "공식 기출",
    past_variation: "사료 해석 · 기출 기반",
    theory_original: "이론 핵심",
    expected: "예상 문제",
  };
  const sourceLabel = sourceLabelMap[question.source_type] || QUESTION_TYPE_LABELS[question.question_type] || "";
  const priorityBadge =
    question.priority === "advanced"
      ? `<span class="priority-badge advanced">심화</span>`
      : `<span class="priority-badge">필수</span>`;

  els.main.innerHTML = `
    ${passageHtml}
    <div class="card">
      <div class="quiz-tag-row" style="justify-content:space-between;align-items:center;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="quiz-tag">${escapeHtml(unitTitle)}</span>
          ${priorityBadge}
        </div>
        <span class="muted" style="font-size:0.76rem;font-weight:600;">${escapeHtml(sourceLabel)}</span>
      </div>
      <div class="question-stem">${escapeHtml(question.stem)}</div>
      ${question.stimulus_box ? `<div class="stimulus-box">${escapeHtml(question.stimulus_box)}</div>` : ""}
      ${mediaHtml}
      ${mathHtml}
      ${interactionHtml}
    </div>
    ${explanationHtml}
  `;

  // Fixed Bottom Thumb Action Bar (02_quiz.jpg: 3-level Mastery + Prev/Next)
  const currentMastery = progress?.mastery || null;
  if (question.question_type === "mcq" && !submitted) {
    els.quizBottomBar.innerHTML = `
      <div class="nav-action-row">
        <button id="btn-quiz-prev" class="btn btn-secondary btn-prev" type="button" ${idx === 0 || busy ? "disabled" : ""}>← 이전</button>
        <button id="btn-quiz-submit-mcq" class="btn btn-primary btn-main" type="button" ${
          !state.quiz.selectedChoice || busy ? "disabled" : ""
        }>정답 확인</button>
      </div>
    `;
  } else if (question.question_type !== "mcq" && !revealed) {
    els.quizBottomBar.innerHTML = `
      <div class="nav-action-row">
        <button id="btn-quiz-prev" class="btn btn-secondary btn-prev" type="button" ${idx === 0 || busy ? "disabled" : ""}>← 이전</button>
        <button id="btn-reveal-model" class="btn btn-primary btn-main" type="button" ${busy ? "disabled" : ""}>모범답안 확인</button>
      </div>
    `;
  } else if (submitted) {
    els.quizBottomBar.innerHTML = `
      <div class="mastery-action-bar" role="group" aria-label="숙지도 체크">
        <button class="mastery-pill known ${currentMastery === "known" ? "selected" : ""}" type="button" data-set-mastery="known" ${busy ? "disabled" : ""}>잘 앎</button>
        <button class="mastery-pill unsure ${currentMastery === "unsure" ? "selected" : ""}" type="button" data-set-mastery="unsure" ${busy ? "disabled" : ""}>애매함</button>
        <button class="mastery-pill unknown ${currentMastery === "unknown" ? "selected" : ""}" type="button" data-set-mastery="unknown" ${busy ? "disabled" : ""}>모름</button>
      </div>
      <div class="nav-action-row">
        <button id="btn-quiz-prev" class="btn btn-secondary btn-prev" type="button" ${idx === 0 || busy ? "disabled" : ""}>← 이전</button>
        <button id="btn-quiz-next" class="btn btn-primary btn-main" type="button" ${busy ? "disabled" : ""}>${
          idx + 1 < total ? "다음 문제 →" : "학습 완료"
        }</button>
      </div>
    `;
  } else {
    els.quizBottomBar.innerHTML = `
      <div class="nav-action-row">
        <button id="btn-quiz-prev" class="btn btn-secondary btn-prev" type="button" ${idx === 0 || busy ? "disabled" : ""}>← 이전</button>
        <button class="btn btn-secondary btn-main" type="button" disabled>위에서 직접 채점해 주세요</button>
      </div>
    `;
  }

  // Bind image zoom
  for (const img of els.main.querySelectorAll("[data-zoom-src]")) {
    img.addEventListener("click", () => {
      els.imageModalSvg.classList.add("hidden");
      els.imageModalSvg.innerHTML = "";
      els.imageModalAlt.classList.add("hidden");
      els.imageModalImg.classList.remove("hidden");
      els.imageModalImg.src = img.dataset.zoomSrc;
      els.imageModalImg.alt = img.dataset.zoomCap || "";
      els.imageModalCaption.textContent = img.dataset.zoomCap || "자료 확대";
      openModal("image-modal");
    });
  }

  // Bidirectional jump: Quiz Explanation -> Concept Book (preserves active quiz state!)
  for (const cbtn of els.main.querySelectorAll("[data-open-concept]")) {
    cbtn.addEventListener("click", () => openConceptFromLink(cbtn.dataset.openConcept, "quiz"));
  }

  // MCQ choice select + long-press strikeout + X strikeout button
  for (const btn of els.main.querySelectorAll("[data-choice-id]")) {
    const cid = btn.dataset.choiceId;
    let pressTimer = null;
    let longPressed = false;

    btn.addEventListener("pointerdown", () => {
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        if (state.quiz.struckChoices.has(cid)) state.quiz.struckChoices.delete(cid);
        else state.quiz.struckChoices.add(cid);
        render();
      }, 480);
    });
    const cancelPress = () => clearTimeout(pressTimer);
    btn.addEventListener("pointerup", cancelPress);
    btn.addEventListener("pointerleave", cancelPress);
    btn.addEventListener("pointercancel", cancelPress);

    btn.addEventListener("click", async () => {
      if (longPressed || state.quiz.busy) return;
      state.quiz.selectedChoice = cid;
      await persistDraftChoice(cid);
      render();
    });
  }

  for (const sbtn of els.main.querySelectorAll("[data-strike-id]")) {
    sbtn.addEventListener("click", () => {
      if (state.quiz.busy) return;
      const cid = sbtn.dataset.strikeId;
      if (state.quiz.struckChoices.has(cid)) state.quiz.struckChoices.delete(cid);
      else state.quiz.struckChoices.add(cid);
      render();
    });
  }

  document.getElementById("btn-quiz-submit-mcq")?.addEventListener("click", () => {
    const chosen = state.quiz.selectedChoice;
    if (!chosen || state.quiz.busy) return;
    handleSubmitAnswer("pending", "auto_mcq", chosen);
  });

  document.getElementById("btn-reveal-model")?.addEventListener("click", () => {
    state.quiz.revealed = true;
    render();
  });

  for (const chk of els.main.querySelectorAll("[data-kw-idx]")) {
    chk.addEventListener("change", () => {
      const kIdx = Number(chk.dataset.kwIdx);
      if (chk.checked) state.quiz.checkedKeywords.add(kIdx);
      else state.quiz.checkedKeywords.delete(kIdx);
    });
  }

  for (const gbtn of els.main.querySelectorAll("[data-self-grade]")) {
    gbtn.addEventListener("click", () => {
      if (state.quiz.busy) return;
      const res = gbtn.dataset.selfGrade;
      const mode = question.question_type === "composite" ? "composite" : "self_check";
      handleSubmitAnswer(res, mode, null);
    });
  }

  document.getElementById("btn-quiz-prev")?.addEventListener("click", () => moveQuizIndex(-1));
  document.getElementById("btn-quiz-next")?.addEventListener("click", () => moveQuizIndex(1));

  for (const mbtn of els.quizBottomBar.querySelectorAll("[data-set-mastery]")) {
    mbtn.addEventListener("click", async () => {
      if (state.quiz?.busy) return;
      const level = mbtn.dataset.setMastery;
      await setMasteryAtomic(question, level);
      notifyDbChanged("mastery");
      await refreshSnapshot();
      showToast(`숙지도를 '${MASTERY_LABELS[level] || level}'(으)로 저장했습니다.`);
      render();
    });
  }
}

function render() {
  if (!state.snapshot) return;
  if (state.tab === "home") renderHomeView();
  else if (state.tab === "concepts") renderConceptsView();
  else if (state.tab === "study") renderStudyView();
  else if (state.tab === "review") renderReviewView();
  else if (state.tab === "stats") renderStatsView();
  else if (state.tab === "settings") renderSettingsView();
  else if (state.tab === "quiz") renderQuizView();
}

// ---------------------------------------------------------------------------
// Global Event Wiring & Non-Blocking Bootstrap
// ---------------------------------------------------------------------------

function wireGlobalEvents() {
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.addEventListener("click", () => {
      if (btn.dataset.tab !== "concepts") {
        state.conceptReturnContext = null;
      }
      setTab(btn.dataset.tab);
    });
  }

  els.btnBack.addEventListener("click", () => {
    if (state.tab === "settings") {
      setTab(state.prevTab || "home");
      return;
    }
    if (state.tab === "concepts" && state.conceptForm.openConceptId) {
      state.conceptForm.openConceptId = null;
      state.conceptForm.focusedConceptId = null;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    state.quiz = null;
    exitQuizToReturnTarget();
  });

  els.btnOpenSettings?.addEventListener("click", () => {
    setTab("settings");
  });

  els.btnHeaderJump?.addEventListener("click", () => {
    openHeaderJumpModal();
  });

  els.pastExamForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const examId = state.studyForm.examId || state.uiPrefs.selectedExam || "kh-advanced";
    const built = validateAndBuildPastQuestion(
      {
        examId,
        examRound: document.getElementById("past-round").value,
        questionNumber: document.getElementById("past-number").value,
        examDate: document.getElementById("past-date").value,
        unitId: document.getElementById("past-unit").value,
        sourceOrg: document.getElementById("past-org").value,
        sourceRef: document.getElementById("past-source-ref").value,
        stem: document.getElementById("past-stem").value,
        stimulusBox: document.getElementById("past-stimulus").value,
        choices: {
          A: document.getElementById("past-choice-A").value,
          B: document.getElementById("past-choice-B").value,
          C: document.getElementById("past-choice-C").value,
          D: document.getElementById("past-choice-D").value,
          E: document.getElementById("past-choice-E").value,
        },
        correctChoiceId: document.getElementById("past-correct").value,
        difficulty: document.getElementById("past-difficulty").value,
        explanationCore: document.getElementById("past-exp-core").value,
        explanationDetail: document.getElementById("past-exp-detail").value,
        memoryTip: document.getElementById("past-memory-tip").value,
        conceptIds: document.getElementById("past-concept-ids").value,
        confirmSource: document.getElementById("past-confirm-source").checked,
        confirmRights: document.getElementById("past-confirm-rights").checked,
      },
      {
        existingQuestions: state.snapshot.questions,
        existingQuestion: state.editingPastQuestion,
        targetStandardVersion: state.snapshot.targetStandardsByExam.get(examId) || null,
      }
    );

    if (!built.ok) {
      showToast(built.error);
      return;
    }

    try {
      const saved = await saveUserPastQuestionAtomic(built.question);
      state.editingPastQuestion = null;
      state.studyForm.expandedPastRound = built.question.past_exam.exam_round;
      closeModal("past-exam-modal");
      notifyDbChanged("past_exam_save");
      await refreshSnapshot();
      showToast(
        built.approved
          ? `제${built.question.past_exam.exam_round}회 ${built.question.past_exam.question_number}번 기출 승인 등록 완료 (${saved.question_id})`
          : `제${built.question.past_exam.exam_round}회 ${built.question.past_exam.question_number}번 미승인(검토 대기) 저장 · 출제 차단됨`
      );
      render();
    } catch (err) {
      showToast(`기출 저장 실패: ${err.message}`);
    }
  });

  for (const closeEl of document.querySelectorAll("[data-close-modal]")) {
    closeEl.addEventListener("click", () => closeModal(closeEl.dataset.closeModal));
  }

  els.reportForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const target = state.reportTargetQuestion;
    if (!target) return;
    await reportQuestionAtomic(target, els.reportReason.value, els.reportNote.value);
    closeModal("report-modal");
    state.reportTargetQuestion = null;
    notifyDbChanged("report");
    await refreshSnapshot();
    showToast(`${target.id} (rev.${target.revision}) 오류 신고 완료 · 이 판은 즉시 숨김 처리되었습니다.`);
    render();
  });

  els.btnConfirmRestore.addEventListener("click", async () => {
    if (!state.pendingRestorePayload) return;
    try {
      const res = await restoreBackupAtomic(state.pendingRestorePayload);
      state.pendingRestorePayload = null;
      closeModal("restore-modal");
      notifyDbChanged("backup_restore");
      await refreshSnapshot();
      showToast(
        `복구 완료 (기록 ${res.restored_logs}건, 판별 신고 ${res.preserved_local_reports}건 보존 · PC 중지목록 대조 전 열람 전용)`
      );
      render();
    } catch (err) {
      showToast(`복구 실패 (기존 기록 보존됨): ${err.message}`);
    }
  });

  if (syncChannel) {
    syncChannel.onmessage = () => {
      revalidateActiveView("cross_tab").catch(() => {});
    };
  }
  window.addEventListener("storage", (e) => {
    if (e.key === "studynote_sync_ping") {
      revalidateActiveView("cross_tab_storage").catch(() => {});
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      const nowKst = getKstDateString();
      const crossed = nowKst !== state.currentKstDate;
      state.currentKstDate = nowKst;
      scheduleNextKstMidnightCheck();
      revalidateActiveView(crossed ? "kst_midnight" : "visibility").catch(() => {});
    }
  });
  window.addEventListener("focus", () => {
    const nowKst = getKstDateString();
    const crossed = nowKst !== state.currentKstDate;
    state.currentKstDate = nowKst;
    scheduleNextKstMidnightCheck();
    revalidateActiveView(crossed ? "kst_midnight" : "focus").catch(() => {});
  });

  window.addEventListener("online", () => updateOfflineBadge());
  window.addEventListener("offline", () => updateOfflineBadge());
}

async function boot() {
  wireGlobalEvents();
  await refreshSnapshot();
  setTab("home");
  scheduleNextKstMidnightCheck();

  requestPersistentStorage();
  registerServiceWorkerAsync();
  initOfflineKatex().then((loaded) => {
    if (loaded) render();
  });
}

boot().catch((err) => {
  els.main.innerHTML = `<div class="banner danger">앱 초기화 오류: ${escapeHtml(err.message)}</div>`;
});
