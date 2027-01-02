import {
  APP_VERSION,
  CA1_CANONICAL_PARTS,
  CA1_MOCK_EXAM_CONFIG,
  DEFAULT_ACCENT_COLOR,
  EXAM_LABELS,
  EXAM_PAST_CONFIG,
  EXAM_SHORT_LABELS,
  KH_CANONICAL_PARTS,
  KH_MOCK_EXAM_CONFIG,
  MASTERY_LABELS,
  PACK_TYPE_LABELS,
  QUESTION_TYPE_LABELS,
  REPORT_REASON_LABELS,
  STUDY_TYPE_LABELS,
  createSessionId,
  escapeHtml,
  getActivePackIdsForExam,
  getCanonicalPartMeta,
  getKstDateString,
  getKstIsoNow,
  makeMediaKey,
  makePassageKey,
  msUntilNextKstMidnight,
  renderSafeUnderlineHtml,
} from "./constants.js";
import {
  applyPcTombstonesAtomic,
  clearActiveSessionAtomic,
  deletePackAtomic,
  dismissWrongNoteAtomic,
  getMediaBlob,
  importPackAtomic,
  loadSnapshot,
  recordMockSubmissionBulkAtomic,
  recordSubmissionAtomic,
  reportQuestionAtomic,
  resetLearningDataAtomic,
  restoreBackupAtomic,
  saveActiveSessionAtomic,
  saveUserPastQuestionAtomic,
  setMasteryAtomic,
  setSetting,
  startActiveSessionAtomic,
  toggleQuestionBookmarkAtomic,
  toggleQuestionSummaryPinAtomic,
  validatePackTypeAndContents,
} from "./db.js";
import { evaluateQuestionEligibility } from "./guard.js";
import {
  computeMasterySummary,
  computeStudyStats,
  getActiveReports,
  getBookmarkedQuestions,
  getInstantSessionUngradedInfo,
  getManualSummaryQuestions,
  getMaskedActiveMockQuestionIds,
  getWrongNoteQuestions,
  isConceptInManualSummary,
  isQuestionBookmarked,
  isQuestionInManualSummary,
  isQuestionInWrongNote,
  normalizeQuizSessionDrafts,
  partitionQuestionsByGuard,
} from "./engine.js";
import {
  buildRealisticMockExam,
  buildSpaHistoryEntry,
  createCrossTabSyncTracker,
  createQuizSyncController,
  createSummaryPrintController,
  evaluateCrossTabQuizSync,
  executeRestoreCommitFlow,
  getActiveSessionPrintSignature,
  getOrderedChoicesForQuestion,
  isBulkQuizMode,
  isModalOnlyPopTransition,
  isValidFiveChoiceMcq,
  isValidFourChoiceMcq,
  recoverQuizSaveFromTransientError,
  resolveQuizNextBoundaryAction,
  resolveQuizResumeTarget,
} from "./mock_exam.js";
import { buildBackupJson, validateBackupPayload } from "./backup.js";
import { initOfflineKatex, isKatexLoaded, renderMathBlockHtml } from "./math_renderer.js";
import { readZipFile } from "./zip_reader.js";
import {
  buildOfficialPastRoundCatalog,
  filterSubjectQuizPool,
  groupPastQuestionsByRound,
  splitPastExamMedia,
  validateAndBuildPastQuestion,
} from "./past_exam.js";
import {
  buildVerifiedConceptCatalog,
  renderCa1HeaderMetaHtml,
  renderCa1PracticeToolsHtml,
  renderCa1TrapAndCbtHtml,
  renderConceptDetailHtml,
  renderConceptInlineHtml,
  renderConceptVisualHtml,
  renderHeritageCardsHtml,
  renderResponsiveTableHtml,
} from "./concepts.js";
import {
  assertSafeSvgBytes,
  buildSummaryPrintHtml,
  detectZipPackFormat,
  getInstalledCerts,
  normalizeAccentColor,
  parseStandardCertZipEntries,
  parseStudyNoteZipEntries,
} from "./pack_parser.js";

const SYNC_CHANNEL_NAME = "studynote-db-sync";
const syncChannel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(SYNC_CHANNEL_NAME) : null;

const KNOWN_SVG_ICONS = new Set([
  "home",
  "book-open",
  "clipboard-check",
  "refresh",
  "bar-chart",
  "settings",
  "arrow-left",
  "arrow-right",
  "chevron-right",
  "chevron-down",
  "star",
  "star-filled",
  "flag",
  "check-circle",
  "landmark",
  "gauge",
  "package",
  "monitor-sync",
  "upload",
  "download",
  "file-text",
  "type",
  "moon",
  "sun",
  "cpu",
  "search",
  "pin",
  "pin-filled",
  "printer",
  "plus",
  "layers",
  "clock",
  "shuffle",
]);

function svgIcon(name, cls = "") {
  return `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true"><use href="./icons/sprite.svg#icon-${name}"/></svg>`;
}

function renderCertIconHtml(iconVal, cls = "ico-sm") {
  const raw = String(iconVal || "").trim();
  if (KNOWN_SVG_ICONS.has(raw)) return svgIcon(raw, cls);
  if (raw && raw.length <= 4) return `<span aria-hidden="true">${escapeHtml(raw)}</span>`;
  return svgIcon("book-open", cls);
}

const CHEVRON_RIGHT_SVG = svgIcon("chevron-right");

const MODAL_IDS = [
  "image-modal",
  "session-conflict-modal",
  "quiz-finish-modal",
  "cert-sheet-modal",
  "search-modal",
  "jump-modal",
  "past-exam-modal",
  "report-modal",
  "restore-modal",
];

const state = {
  tab: "home", // "home" | "concepts" | "study" | "summary" | "settings" | "quiz"
  prevTab: "home",
  quizSubView: "hub", // "hub" | "wrong_note" | "bookmarks"
  snapshot: null,
  uiPrefs: { fontScale: 2, theme: "light", selectedExam: "" },
  conceptNav: {
    level: "parts", // "parts" | "chapters" | "detail"
    partKey: null,
    chapterKey: null,
    focusConceptId: null,
    revealedCloze: new Set(),
  },
  conceptState: {
    viewMode: "summary",
    lastConceptId: null,
    lastExamId: null,
    lastScrollY: 0,
    notes: {},
  },
  conceptReturnContext: null, // { fromTab, quizSubView, scrollY }
  quizForm: {
    partKey: "",
    partCount: 10,
    partOrder: "random",
    sourceFilter: "all", // "all" | "self" | "official_past"
    selectedRounds: [], // [] = all rounds
    activePastRound: null, // selected official past exam round in Section 3 picker
  },
  summaryFilter: "all", // "all" | "concepts" | "questions"
  editingPastQuestion: null,
  quiz: null,
  quizSync: createQuizSyncController(),
  crossTabSync: createCrossTabSyncTracker(),
  pendingNewSession: null,
  pendingFinishTarget: null,
  pendingUngradedIndex: -1,
  pendingRestorePayload: null,
  restoreBusy: false,
  snapshotSyncError: null,
  reportTargetQuestion: null,
  objectUrls: [],
  printObjectUrls: [],
  swReady: false,
  storagePersisted: false,
  currentKstDate: getKstDateString(),
  searchQuery: "",
  searchTimer: null,
  zoom: {
    scale: 1,
    x: 0,
    y: 0,
    returnScrollY: 0,
    lastTapAt: 0,
    pointers: new Map(),
    pinchStartDist: 0,
    pinchStartScale: 1,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginX: 0,
    dragOriginY: 0,
    isDragging: false,
  },
  historyDepth: 0,
  historyEntry: null,
  suppressNextPop: false,
};

const els = {
  main: document.getElementById("main-content"),
  btnBack: document.getElementById("btn-back"),
  btnCertSwitcher: document.getElementById("btn-cert-switcher"),
  topCertIcon: document.getElementById("top-cert-icon"),
  topCertName: document.getElementById("top-cert-name"),
  headerTitle: document.getElementById("header-title"),
  btnHeaderJump: document.getElementById("btn-header-jump"),
  headerJumpText: document.getElementById("header-jump-text"),
  globalTopActions: document.getElementById("global-top-actions"),
  btnOpenSearch: document.getElementById("btn-open-search"),
  btnTopTheme: document.getElementById("btn-top-theme"),
  topThemeIco: document.getElementById("top-theme-ico"),
  quizTopActions: document.getElementById("quiz-top-actions"),
  btnMockSubmitTop: document.getElementById("btn-mock-submit-top"),
  btnTopBookmark: document.getElementById("btn-top-bookmark"),
  topBookmarkIco: document.getElementById("top-bookmark-ico"),
  btnTopReport: document.getElementById("btn-top-report"),
  quizProgressTrack: document.getElementById("quiz-progress-track"),
  quizProgressFill: document.getElementById("quiz-progress-fill"),
  quizBottomBar: document.getElementById("quiz-bottom-bar"),
  bottomNav: document.getElementById("bottom-nav"),
  globalZipInput: document.getElementById("global-zip-input"),
  printSheet: document.getElementById("print-sheet"),
  metaThemeColor: document.getElementById("meta-theme-color"),
  certSheetModal: document.getElementById("cert-sheet-modal"),
  certSheetBody: document.getElementById("cert-sheet-body"),
  searchModal: document.getElementById("search-modal"),
  searchModalTitle: document.getElementById("search-modal-title"),
  globalSearchInput: document.getElementById("global-search-input"),
  globalSearchResults: document.getElementById("global-search-results"),
  jumpModal: document.getElementById("jump-modal"),
  jumpModalTitle: document.getElementById("jump-modal-title"),
  jumpModalBody: document.getElementById("jump-modal-body"),
  toast: document.getElementById("toast"),
  imageModal: document.getElementById("image-modal"),
  imageZoomStage: document.getElementById("image-zoom-stage"),
  imageZoomInner: document.getElementById("image-zoom-inner"),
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
  sessionConflictModal: document.getElementById("session-conflict-modal"),
  sessionConflictBody: document.getElementById("session-conflict-body"),
  btnConflictResume: document.getElementById("btn-conflict-resume"),
  btnConflictReplace: document.getElementById("btn-conflict-replace"),
  quizFinishModal: document.getElementById("quiz-finish-modal"),
  quizFinishModalTitle: document.getElementById("quiz-finish-modal-title"),
  quizFinishBody: document.getElementById("quiz-finish-body"),
  btnFinishGotoUngraded: document.getElementById("btn-finish-goto-ungraded"),
  btnFinishForceEnd: document.getElementById("btn-finish-force-end"),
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

function revokePrintObjectUrls() {
  for (const url of state.printObjectUrls) {
    URL.revokeObjectURL(url);
  }
  state.printObjectUrls = [];
}

const summaryPrint = createSummaryPrintController({
  getPrintSheetEl: () => els.printSheet,
  getBodyEl: () => document.body,
  revokeUrls: revokePrintObjectUrls,
});

function clearSummaryPrintSheet(reason = "manual") {
  summaryPrint.clear(reason);
}

// ---------------------------------------------------------------------------
// True User-Gesture SPA History Stack Manager (Android Back / PWA Safe; v1.6.0)
// NEVER calls history.pushState() inside popstate (immune to Chrome History Intervention)
// ---------------------------------------------------------------------------

function isAtAppRoot() {
  const anyModalOpen = MODAL_IDS.some((id) => !document.getElementById(id)?.classList.contains("hidden"));
  if (anyModalOpen) return false;
  return state.tab === "home";
}

function getTopOpenModalId() {
  for (const id of MODAL_IDS) {
    const el = document.getElementById(id);
    if (el && !el.classList.contains("hidden")) return id;
  }
  return null;
}

function captureCurrentHistoryEntry(depth, overrides = {}) {
  return buildSpaHistoryEntry(
    {
      tab: state.tab,
      quizSubView: state.quizSubView,
      conceptLevel: state.conceptNav.level,
      partKey: state.conceptNav.partKey,
      chapterKey: state.conceptNav.chapterKey,
      conceptId: state.conceptNav.focusConceptId,
      modalId: getTopOpenModalId(),
      enteredViaChapters: Boolean(overrides.enteredViaChapters),
      returnContext: state.conceptReturnContext,
      ...overrides,
    },
    depth
  );
}

function initSpaHistoryRoot() {
  const rootEntry = captureCurrentHistoryEntry(0, {
    tab: "home",
    quizSubView: "hub",
    conceptLevel: "parts",
    partKey: null,
    chapterKey: null,
    conceptId: null,
    modalId: null,
    enteredViaChapters: false,
    returnContext: null,
  });
  state.historyDepth = 0;
  state.historyEntry = rootEntry;
  if (typeof window !== "undefined" && window.history?.replaceState) {
    window.history.replaceState(rootEntry, "");
  }
}

function pushSpaHistory(overrides = {}) {
  const nextDepth = state.historyDepth + 1;
  const entry = captureCurrentHistoryEntry(nextDepth, overrides);
  state.historyDepth = nextDepth;
  state.historyEntry = entry;
  if (typeof window !== "undefined" && window.history?.pushState) {
    window.history.pushState(entry, "");
  }
}

function replaceSpaHistory(overrides = {}) {
  const entry = captureCurrentHistoryEntry(state.historyDepth, overrides);
  state.historyEntry = entry;
  if (typeof window !== "undefined" && window.history?.replaceState) {
    window.history.replaceState(entry, "");
  }
}

function rewindSpaHistoryToDepth(targetDepth = 0, overrides = {}) {
  const safeTarget = Math.max(0, Number(targetDepth) || 0);
  const prevDepth = state.historyDepth;
  const targetEntry = captureCurrentHistoryEntry(safeTarget, overrides);
  state.historyDepth = safeTarget;
  state.historyEntry = targetEntry;
  if (typeof window !== "undefined" && window.history) {
    const delta = prevDepth - safeTarget;
    if (delta > 0 && typeof window.history.go === "function") {
      state.suppressNextPop = true;
      state.pendingHistoryReplace = targetEntry;
      window.history.go(-delta);
    } else if (typeof window.history.replaceState === "function") {
      state.pendingHistoryReplace = null;
      window.history.replaceState(targetEntry, "");
    }
  }
}

function rewindSpaHistoryToRoot() {
  rewindSpaHistoryToDepth(0, {
    tab: "home",
    quizSubView: "hub",
    conceptLevel: "parts",
    partKey: null,
    chapterKey: null,
    conceptId: null,
    modalId: null,
    enteredViaChapters: false,
    returnContext: null,
  });
}

function closeAllModalsForPopState(keepModalId = null) {
  for (const id of MODAL_IDS) {
    if (id === keepModalId) continue;
    const el = document.getElementById(id);
    if (el && !el.classList.contains("hidden")) {
      closeModal(id, { fromPopState: true });
    }
  }
}

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const wasHidden = el.classList.contains("hidden");
  el.classList.remove("hidden");
  if (wasHidden) {
    pushSpaHistory({ modalId: id });
  }
}

function closeModal(id, options = {}) {
  const el = document.getElementById(id);
  if (!el || el.classList.contains("hidden")) return;

  // When user taps ✕ / backdrop / Cancel on a modal that sits on top of history, pop it cleanly!
  if (
    options.userBack &&
    !options.fromPopState &&
    state.historyDepth > 0 &&
    state.historyEntry?.modalId === id &&
    typeof window !== "undefined" &&
    window.history?.back
  ) {
    window.history.back();
    return;
  }

  el.classList.add("hidden");
  if (id === "quiz-finish-modal") {
    state.pendingFinishTarget = null;
    state.pendingUngradedIndex = -1;
  }
  if (id === "image-modal") {
    const restoreY = state.zoom.returnScrollY;
    resetZoomTransform();
    requestAnimationFrame(() => window.scrollTo({ top: restoreY, behavior: "instant" }));
  }
  if (!options.fromPopState && state.historyEntry?.modalId === id) {
    const remainingModal = getTopOpenModalId();
    if (!options.skipHistoryRewind && state.historyDepth > 0) {
      rewindSpaHistoryToDepth(state.historyDepth - 1, { modalId: remainingModal });
    } else {
      replaceSpaHistory({ modalId: remainingModal });
    }
  }
}

function restoreReturnScroll(ret) {
  const targetY = Number(ret?.scrollY || 0);
  const anchorQid = ret?.anchorQid || null;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, behavior: "instant" });
      if (anchorQid && targetY === 0) {
        const card =
          document.getElementById(`wrong-note-card-${anchorQid}`) ||
          document.getElementById(`bookmark-card-${anchorQid}`);
        card?.scrollIntoView({ behavior: "instant", block: "center" });
      }
    });
  });
}

function preserveQuizDraftOnLeave() {
  const isSubmittedMock =
    isBulkQuizMode(state.quiz?.session?.quiz_mode) && state.quiz?.session?.mock_submitted === true;
  if (state.quiz && !isSubmittedMock) {
    if (state.quiz.saveError || state.quizSync.hasSaveError()) {
      showToast("미저장 답안을 임시 보관했습니다. 이어서 풀기에서 다시 저장할 수 있습니다.");
    } else if (!state.quizSync.hasPendingTasks()) {
      const storedSnap = state.snapshot?.settings?.active_session || null;
      const localSess = state.quiz.session;
      const alreadySynced =
        storedSnap &&
        storedSnap.session_id === localSess.session_id &&
        Number(storedSnap.current_index || 0) === Number(localSess.current_index || 0) &&
        JSON.stringify(storedSnap.draft_choices || {}) === JSON.stringify(localSess.draft_choices || {}) &&
        JSON.stringify(storedSnap.mock_answers || {}) === JSON.stringify(localSess.mock_answers || {});
      if (!alreadySynced) {
        persistActiveQuizSession().catch(() => {});
      }
    }
  }
}

function applySpaHistoryState(target) {
  if (!target || !target.studynoteNav) {
    handleAndroidBackAction(true);
    return;
  }

  // Never exit a busy grading quiz via popstate
  if (state.tab === "quiz" && state.quiz?.busy && target.tab !== "quiz") {
    showToast("채점 저장 중입니다. 잠시만 기다려 주세요.");
    return;
  }

  const prevReturnCtx = state.conceptReturnContext;
  if (state.tab === "quiz" && target.tab !== "quiz") {
    preserveQuizDraftOnLeave();
  }

  const openModalId = getTopOpenModalId();
  const modalOnlyClose = isModalOnlyPopTransition(
    {
      openModalId,
      tab: state.tab,
      quizSubView: state.quizSubView,
      conceptLevel: state.conceptNav.level,
      partKey: state.conceptNav.partKey,
      chapterKey: state.conceptNav.chapterKey,
      conceptId: state.conceptNav.focusConceptId,
    },
    target
  );

  closeAllModalsForPopState(null);

  state.historyDepth = Number.isInteger(target.depth) && target.depth >= 0 ? target.depth : 0;
  state.historyEntry = target;

  // Fast path: closing image zoom or any modal on the exact same screen preserves sub-concept, filter & scroll!
  if (modalOnlyClose) {
    return;
  }

  state.quizSubView = target.quizSubView || "hub";
  const prevHeritageCats = state.conceptNav?.heritageCategoryByConcept || {};
  state.conceptNav = {
    level: target.conceptLevel || "parts",
    partKey: target.partKey ?? null,
    chapterKey: target.chapterKey ?? null,
    focusConceptId: target.conceptId ?? null,
    revealedCloze: new Set(),
    heritageCategoryByConcept: prevHeritageCats,
  };
  state.conceptReturnContext = target.returnContext ? { ...target.returnContext } : null;

  let nextTab = target.tab || "home";
  if (nextTab === "quiz" && !state.quiz) {
    nextTab = "study";
  }

  const shouldRestoreScroll =
    Boolean(prevReturnCtx) &&
    ((prevReturnCtx.fromTab === "study" && nextTab === "study") ||
      (prevReturnCtx.fromTab === "quiz" && nextTab === "quiz") ||
      (prevReturnCtx.fromTab === "summary" && nextTab === "summary"));

  setTab(nextTab, { skipHistory: true, preserveScroll: shouldRestoreScroll });
  if (shouldRestoreScroll) {
    restoreReturnScroll(prevReturnCtx);
  }
}

function handleAndroidBackAction(fromPopState = false) {
  // 1. Zoom viewer
  if (!els.imageModal?.classList.contains("hidden")) {
    closeModal("image-modal", { fromPopState, userBack: !fromPopState });
    return true;
  }

  // 2. Any other modal/popup/bottom-sheet
  const openMid = getTopOpenModalId();
  if (openMid) {
    closeModal(openMid, { fromPopState, userBack: !fromPopState });
    return true;
  }

  // 3 & 4. Concepts drilldown + Wrong Note / Bookmark / Quiz return
  if (state.tab === "concepts") {
    if (state.conceptNav.level === "detail") {
      if (!fromPopState && state.historyDepth > 0 && (state.conceptReturnContext || state.historyEntry?.enteredViaChapters)) {
        window.history.back();
        return true;
      }
      if (state.conceptReturnContext) {
        const ret = state.conceptReturnContext;
        state.conceptReturnContext = null;
        if (ret.fromTab === "study" && ret.quizSubView) {
          state.quizSubView = ret.quizSubView;
          setTab("study", { preserveScroll: true, skipHistory: fromPopState, historyMode: "replace" });
          restoreReturnScroll(ret);
        } else if (ret.fromTab === "quiz" && state.quiz) {
          setTab("quiz", { preserveScroll: true, skipHistory: fromPopState, historyMode: "replace" });
          restoreReturnScroll(ret);
        } else {
          setTab(ret.fromTab || "home", { preserveScroll: true, skipHistory: fromPopState, historyMode: "replace" });
          restoreReturnScroll(ret);
        }
        return true;
      }
      state.conceptNav.level = "chapters";
      state.conceptNav.focusConceptId = null;
      if (!fromPopState) replaceSpaHistory({ enteredViaChapters: false });
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
      return true;
    }
    if (state.conceptNav.level === "chapters") {
      if (!fromPopState && state.historyDepth > 0 && state.historyEntry?.conceptLevel === "chapters") {
        window.history.back();
        return true;
      }
      state.conceptNav.level = "parts";
      state.conceptNav.partKey = null;
      if (!fromPopState) replaceSpaHistory();
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
      return true;
    }
    if (!fromPopState && state.historyDepth > 0) {
      window.history.back();
      return true;
    }
    setTab("home", { skipHistory: fromPopState });
    return true;
  }

  // 5. Quiz view (preserve progress & unsaved local drafts, NEVER clobber in-flight submission or another tab's session!)
  if (state.tab === "quiz") {
    if (state.quiz?.busy) {
      showToast("채점 저장 중입니다. 잠시만 기다려 주세요.");
      return true;
    }
    preserveQuizDraftOnLeave();
    if (!fromPopState && state.historyDepth > 0 && state.historyEntry?.tab === "quiz") {
      window.history.back();
      return true;
    }
    const target = state.prevTab && state.prevTab !== "quiz" ? state.prevTab : "study";
    setTab(target, { skipHistory: fromPopState });
    return true;
  }

  // 6. Quiz subviews (wrong_note / bookmarks) -> Quiz Hub
  if (state.tab === "study" && state.quizSubView !== "hub") {
    if (!fromPopState && state.historyDepth > 0 && state.historyEntry?.quizSubView !== "hub") {
      window.history.back();
      return true;
    }
    state.quizSubView = "hub";
    if (!fromPopState) replaceSpaHistory();
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
    return true;
  }

  // 6b. Any non-Home top tab -> Home
  if (state.tab !== "home") {
    if (!fromPopState && state.historyDepth > 0) {
      window.history.back();
      return true;
    }
    setTab("home", { skipHistory: fromPopState });
    return true;
  }

  // 7. At top-level Home: let Android exit cleanly
  return false;
}

function notifyDbChanged(reason = "update") {
  const payload = { type: "DB_CHANGED", reason, ts: Date.now(), event_id: createSessionId() };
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

function getActiveCert() {
  const certs = getInstalledCerts(state.snapshot);
  if (certs.length === 0) return null;
  const sel = state.uiPrefs.selectedExam;
  return certs.find((c) => c.cert_id === sel) || certs[0];
}

function mixHexColor(hexA, hexB, weightA = 0.09) {
  const cleanA = String(hexA || "").replace("#", "");
  const cleanB = String(hexB || "").replace("#", "");
  if (cleanA.length !== 6 || cleanB.length !== 6) return hexB;
  const r = Math.round(parseInt(cleanA.slice(0, 2), 16) * weightA + parseInt(cleanB.slice(0, 2), 16) * (1 - weightA));
  const g = Math.round(parseInt(cleanA.slice(2, 4), 16) * weightA + parseInt(cleanB.slice(2, 4), 16) * (1 - weightA));
  const b = Math.round(parseInt(cleanA.slice(4, 6), 16) * weightA + parseInt(cleanB.slice(4, 6), 16) * (1 - weightA));
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
}

function applyUiPrefs() {
  const isDark = state.uiPrefs.theme === "dark";
  const activeCert = getActiveCert();
  const accent = normalizeAccentColor(activeCert?.accent_color, DEFAULT_ACCENT_COLOR);

  document.documentElement.style.setProperty("--cert-accent", accent);
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  document.body.dataset.fontScale = String(state.uiPrefs.fontScale || 2);
  document.body.dataset.theme = isDark ? "dark" : "light";

  if (els.metaThemeColor) {
    const tintedTop = mixHexColor(accent, isDark ? "#161513" : "#F7F5F0", isDark ? 0.11 : 0.09);
    els.metaThemeColor.setAttribute("content", tintedTop);
  }
  if (els.topThemeIco) {
    els.topThemeIco.innerHTML = `<use href="./icons/sprite.svg#icon-${isDark ? "sun" : "moon"}"/>`;
  }
  if (els.topCertIcon && els.topCertName) {
    if (activeCert) {
      els.topCertIcon.innerHTML = renderCertIconHtml(activeCert.icon, "ico-sm");
      els.topCertName.textContent = activeCert.short_name || activeCert.name;
    } else {
      els.topCertIcon.innerHTML = svgIcon("book-open", "ico-sm");
      els.topCertName.textContent = "합격노트";
    }
  }
}

async function refreshSnapshot() {
  const prevPrintSig = state.snapshot
    ? getActiveSessionPrintSignature(state.snapshot, state.uiPrefs?.selectedExam || "")
    : null;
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
  }
  const certs = getInstalledCerts(state.snapshot);
  if (certs.length > 0 && !certs.some((c) => c.cert_id === state.uiPrefs.selectedExam)) {
    state.uiPrefs.selectedExam = certs[0].cert_id;
  }
  const nextPrintSig = getActiveSessionPrintSignature(state.snapshot, state.uiPrefs?.selectedExam || "");
  if (prevPrintSig !== null && prevPrintSig !== nextPrintSig) {
    clearSummaryPrintSheet("snapshot_session_changed");
  }
  applyUiPrefs();
}

async function persistConceptState() {
  await setSetting("concept_state", state.conceptState);
  if (state.snapshot?.settings) {
    state.snapshot.settings.concept_state = structuredClone(state.conceptState);
  }
}

async function switchActiveCert(certId) {
  clearSummaryPrintSheet("cert_switch");
  state.uiPrefs.selectedExam = certId;
  state.conceptNav = {
    level: "parts",
    partKey: null,
    chapterKey: null,
    focusConceptId: null,
    revealedCloze: new Set(),
  };
  state.quizSubView = "hub";
  state.quizForm.partKey = "";
  state.quizForm.selectedRounds = [];
  state.quizForm.activePastRound = null;
  state.conceptReturnContext = null;
  await setSetting("ui_prefs", state.uiPrefs);
  applyUiPrefs();
  closeModal("cert-sheet-modal", { skipHistoryRewind: true });
  if (state.tab === "quiz") {
    state.quiz = null;
    setTab("home");
  } else if (state.tab === "home") {
    rewindSpaHistoryToRoot();
    render();
  } else {
    // Non-home top-level tab resets to its clean root (depth 1: Home -> current tab) without accumulating modal entries
    rewindSpaHistoryToDepth(Math.min(state.historyDepth, 1), {
      tab: state.tab,
      quizSubView: "hub",
      conceptLevel: "parts",
      partKey: null,
      chapterKey: null,
      conceptId: null,
      modalId: null,
      enteredViaChapters: false,
      returnContext: null,
    });
    render();
  }
}

// ---------------------------------------------------------------------------
// KST Midnight Revalidation & Service Worker Registration
// ---------------------------------------------------------------------------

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

function flushDeferredCrossTabSyncIfNeeded() {
  if (state.quiz?.busy) return;
  const pendingReason = state.crossTabSync.getPendingReason();
  if (pendingReason) {
    revalidateActiveView("cross_tab_deferred", pendingReason).catch(() => {});
  }
}

async function revalidateActiveView(reason = "", detailReason = "", eventTs = null, eventId = null) {
  if (!state.snapshot) return;
  const isCrossTab =
    reason === "cross_tab" ||
    reason === "cross_tab_storage" ||
    reason === "cross_tab_deferred" ||
    reason === "cross_tab_retry";

  let effectiveReason = detailReason;
  if (reason === "cross_tab" || reason === "cross_tab_storage") {
    const rec = state.crossTabSync.recordIncoming(detailReason, eventTs, eventId);
    if (!rec.accepted) return;
    effectiveReason = rec.effectiveReason;

    // Immediately invalidate pre-change generation, print sheet & confirmation modals on authoritative remote change
    if (rec.isAuthoritative) {
      clearSummaryPrintSheet("cross_tab_authoritative");
      const g = state.quizSync.getGeneration();
      state.quizSync.markAborted(g, "cross_tab_reset");
      invalidateFinishConfirmModal();
      state.pendingNewSession = null;
      if (els.sessionConflictModal && !els.sessionConflictModal.classList.contains("hidden")) {
        closeModal("session-conflict-modal");
      }
    }
  } else if (isCrossTab) {
    effectiveReason = state.crossTabSync.getPendingReason() || detailReason;
  }

  // Defer reconciliation while quiz is busy; pendingReason stays armed and runs immediately on release (Codex §168 #2)
  if (isCrossTab && state.quiz?.busy) {
    return;
  }

  try {
    await refreshSnapshot();
    state.snapshotSyncError = null;
  } catch {
    if (isCrossTab && state.crossTabSync.hasPendingAuthoritative()) {
      const pending = state.crossTabSync.getPendingReason();
      const label =
        pending === "backup_restore"
          ? "백업 복원"
          : pending === "reset_learning"
          ? "학습 기록 초기화"
          : "콘텐츠 팩 변경";
      state.snapshotSyncError = `다른 탭에서 ${label}이(가) 발생했으나 화면 조회에 실패했습니다. '화면 다시 불러오기'를 눌러 최신 상태를 반영해 주세요.`;
      if (state.snapshot?.settings) {
        state.snapshot.settings.active_session = null;
      }
      showToast(`다른 탭 ${label} 반영 조회에 실패했습니다. '화면 다시 불러오기'를 눌러 주세요.`);
      render();
    }
    return;
  }

  if (reason === "kst_midnight" && state.tab === "quiz") {
    showToast("한국 시간 자정이 경과하여 문항 상태를 다시 확인했습니다.");
  }

  if (isCrossTab) {
    if (!state.quiz?.busy) {
      const resolvedSyncReason = state.crossTabSync.getPendingReason() || effectiveReason;
      state.crossTabSync.clearPending();
      const decision = evaluateCrossTabQuizSync({
        currentTab: state.tab,
        localSession: state.quiz?.session || null,
        storedSession: state.snapshot.settings.active_session || null,
        syncReason: resolvedSyncReason,
      });
      if (decision.invalidateFinishModal) {
        invalidateFinishConfirmModal();
      }
      if (decision.invalidateConflictModal) {
        state.pendingNewSession = null;
        if (els.sessionConflictModal && !els.sessionConflictModal.classList.contains("hidden")) {
          closeModal("session-conflict-modal");
        }
      }
      if (decision.action === "sync_snapshot_only") {
        state.quizSync.bumpGeneration();
        if (decision.clearLocalQuiz) state.quiz = null;
      } else if (decision.action === "exit_to_study") {
        state.quizSync.bumpGeneration();
        state.quiz = null;
        showToast(decision.reason);
        setTab("study", { skipHistory: true });
        return;
      } else if (decision.action === "reload_in_quiz") {
        if (decision.reason) showToast(decision.reason);
        openQuizSession(decision.session, { forceDiscardUnsaved: Boolean(decision.forceReload) });
        return;
      }
    }
  }
  render();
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
    return;
  }
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    if (hadController && !registerServiceWorkerAsync._wiredControllerChange) {
      registerServiceWorkerAsync._wiredControllerChange = true;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        showToast("새 앱 버전이 준비되었습니다. 설정의 '업데이트 확인 · 새로고침'을 눌러 적용하세요.");
      });
    }
    const reg = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
    reg.update().catch(() => {});
    const readyReg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    const activeSw = readyReg?.active || reg.active;
    state.swReady = await verifySwCacheWithTimeout(activeSw, 3000);
  } catch {
    state.swReady = false;
  }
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

// ---------------------------------------------------------------------------
// Tab Navigation & Top Bar Chrome (5-Tab Layout: 홈·개념·퀴즈·암기요약·설정)
// ---------------------------------------------------------------------------

function setTab(tabName, options = {}) {
  revokeObjectUrls();
  if (tabName !== "summary") {
    clearSummaryPrintSheet("tab_leave_summary");
  }
  if (tabName !== "quiz") {
    invalidateFinishConfirmModal();
    if (!options.keepPrevTab) {
      state.prevTab = tabName;
    }
  }
  state.tab = tabName;

  const isQuiz = tabName === "quiz";
  const isSettings = tabName === "settings";

  els.btnBack.classList.toggle("hidden", !isQuiz);
  els.btnCertSwitcher.classList.toggle("hidden", isQuiz || isSettings);
  els.headerTitle.classList.toggle("hidden", !isSettings);
  els.btnHeaderJump.classList.toggle("hidden", !isQuiz);
  els.quizTopActions.classList.toggle("hidden", !isQuiz);
  els.globalTopActions.classList.toggle("hidden", isQuiz);
  els.quizProgressTrack.classList.toggle("hidden", !isQuiz);
  els.quizBottomBar.classList.toggle("hidden", !isQuiz);
  els.bottomNav.classList.remove("hidden");
  els.main.classList.toggle("quiz-mode", isQuiz);

  if (isSettings) {
    els.headerTitle.textContent = "설정";
  }

  const activeNavTab = isQuiz ? "study" : tabName;
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === activeNavTab);
  }

  if (!options.skipHistory) {
    if (tabName === "home" && !getTopOpenModalId()) {
      rewindSpaHistoryToRoot();
    } else if (
      options.historyMode === "replace" ||
      (state.historyDepth === 1 &&
        tabName !== "quiz" &&
        state.historyEntry?.tab !== "quiz" &&
        !state.historyEntry?.modalId &&
        state.historyEntry?.conceptLevel === "parts" &&
        state.historyEntry?.quizSubView === "hub" &&
        state.conceptNav.level === "parts" &&
        state.quizSubView === "hub")
    ) {
      replaceSpaHistory();
    } else {
      pushSpaHistory();
    }
  }

  applyUiPrefs();
  render();

  if (typeof options.scrollY === "number") {
    requestAnimationFrame(() => window.scrollTo({ top: options.scrollY, behavior: "instant" }));
  } else if (!options.preserveScroll) {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

function isExamLocked(examId) {
  const certs = getInstalledCerts(state.snapshot);
  const cert = certs.find((c) => c.cert_id === examId);
  if (cert?.has_standard_zip) return false;
  const meta = state.snapshot?.tombstoneMeta;
  if (!meta) return false;
  if (meta.pc_confirmed === false) return true;
  if (examId && meta.by_exam && Object.prototype.hasOwnProperty.call(meta.by_exam, examId)) {
    return meta.by_exam[examId]?.pc_confirmed !== true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Unified Local ZIP Importer (Standard Multi-Cert ZIP + Legacy .studynote.zip)
// ---------------------------------------------------------------------------

async function handlePackFileSelect(file, expectedPackType = null) {
  if (!file) return;
  try {
    const zip = await readZipFile(file);
    const fmt = detectZipPackFormat(zip.files);

    if (fmt === "standard_cert_zip" && !expectedPackType) {
      const parsed = parseStandardCertZipEntries(zip.files);
      const mediaEntries = parsed.mediaEntriesRaw.map((m) => ({
        path: m.path,
        mime_type: m.mime_type,
        blob: new Blob([m.bytes], { type: m.mime_type }),
      }));

      const summary = await importPackAtomic({
        manifest: parsed.manifest,
        units: parsed.units,
        passages: parsed.passages,
        questions: parsed.questions,
        concepts: parsed.concepts,
        tombstonesPayload: parsed.tombstonesPayload,
        mediaEntries,
        expectedPackType: null,
        detectedFormat: "standard_cert_zip",
      });

      clearSummaryPrintSheet("pack_import");
      state.uiPrefs.selectedExam = parsed.manifest.cert_id;
      await setSetting("ui_prefs", state.uiPrefs);
      notifyDbChanged("pack_import");
      await refreshSnapshot();
      closeModal("cert-sheet-modal");
      showToast(
        `'${parsed.manifest.name}' 팩 불러오기 완료 (개념 ${summary.concept_count} · 문항 ${summary.question_count})`
      );
      if (state.tab === "settings") render();
      else setTab("home");
      return;
    }

    const parsedOfficial = parseStudyNoteZipEntries(zip.files);
    const { manifest, units, passages, questions, concepts, tombstonesPayload, mediaEntriesRaw } =
      parsedOfficial;

    validatePackTypeAndContents({ manifest, questions, concepts, expectedPackType });

    const mediaEntries = mediaEntriesRaw.map((m) => ({
      path: m.path,
      mime_type: m.mime_type,
      blob: new Blob([m.bytes], { type: m.mime_type }),
    }));

    const summary = await importPackAtomic({
      manifest,
      units,
      passages,
      questions,
      concepts,
      tombstonesPayload,
      mediaEntries,
      expectedPackType,
      detectedFormat: "studynote_zip",
    });

    const firstExam = manifest.cert_id || manifest.exam_ids?.[0] || questions[0]?.exam_id || concepts[0]?.exam_id;
    if (firstExam) {
      state.uiPrefs.selectedExam = firstExam;
      await setSetting("ui_prefs", state.uiPrefs);
    }

    notifyDbChanged("pack_import");
    await refreshSnapshot();
    closeModal("cert-sheet-modal");
    showToast(
      `${PACK_TYPE_LABELS[summary.pack_type] || "학습 팩"} 설치 완료 (${summary.pack_id}@${summary.pack_version})`
    );
    render();
  } catch (err) {
    showToast(`ZIP 불러오기 실패: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Empty Shell & Cert Data Selectors (Strict Independence of Wrong/Bookmark/Summary)
// ---------------------------------------------------------------------------

function renderEmptyShellHtml() {
  return `
    <section class="empty-shell-card">
      <div class="empty-shell-icon" aria-hidden="true">${svgIcon("package", "ico-lg")}</div>
      <h2 class="empty-shell-title">불러온 자격증 팩이 없습니다</h2>
      <p class="empty-shell-desc">
        내 기기에서 개인 학습용 <strong>.zip</strong> 파일을 불러오면<br/>
        브라우저 내부(IndexedDB)에만 저장되며 외부 서버로 전송되지 않습니다.
      </p>
      <button id="btn-empty-import-zip" class="btn btn-primary btn-block" type="button">
        ${svgIcon("upload", "ico-sm")}
        <span>내 기기에서 ZIP 불러오기</span>
      </button>
    </section>
  `;
}

function bindEmptyImportTrigger() {
  document.getElementById("btn-empty-import-zip")?.addEventListener("click", () => {
    els.globalZipInput?.click();
  });
}

function getCertStudyData(certId) {
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const examConcepts = catalog.concepts.filter((c) => c.examId === certId);
  const { eligible } = partitionQuestionsByGuard(state.snapshot, certId);
  const notesMap = state.conceptState.notes || {};

  // Strictly manual Memorization Summary items ONLY (REQ §16)
  const pinnedConcepts = examConcepts.filter((c) => isConceptInManualSummary(notesMap[c.conceptId]));
  const pinnedQuestionRows = getManualSummaryQuestions(state.snapshot, certId);
  const pinnedQuestions = pinnedQuestionRows.map((r) => r.question);

  // Independent Wrong Note & Bookmark lists (REQ §14, §15, §18)
  const wrongRows = getWrongNoteQuestions(state.snapshot, certId);
  const bookmarkRows = getBookmarkedQuestions(state.snapshot, certId);

  return {
    catalog,
    examConcepts,
    eligible,
    pinnedConcepts,
    pinnedQuestions,
    manualSummaryCount: pinnedConcepts.length + pinnedQuestions.length,
    wrongRows,
    bookmarkRows,
  };
}

/**
 * Builds canonical Part -> Chapter -> Concepts hierarchy strictly sorted by canonical part order & chapter order.
 */
function buildPartChapterTree(concepts) {
  const partMap = new Map();
  const notesMap = state.conceptState.notes || {};

  for (const c of concepts) {
    const pKey = c.partKey || c.unitId || c.partLabel || "기본 파트";
    if (!partMap.has(pKey)) {
      partMap.set(pKey, {
        partKey: pKey,
        partTitle: c.partLabel || c.unitTitle || pKey,
        order: c.partOrder ?? c.unitOrder ?? 99,
        chapters: new Map(),
        conceptCount: 0,
        doneCount: 0,
      });
    }
    const part = partMap.get(pKey);
    part.conceptCount++;
    if (notesMap[c.conceptId]?.completed) part.doneCount++;

    const chKey = c.chapterCode || c.chapterId || c.chapterTitle || c.conceptId;
    if (!part.chapters.has(chKey)) {
      part.chapters.set(chKey, {
        chapterKey: chKey,
        chapterTitle: c.chapterTitle || c.title,
        chapterOrder: c.chapterOrder ?? c.unitOrder ?? 99,
        concepts: [],
      });
    }
    part.chapters.get(chKey).concepts.push(c);
  }

  const parts = Array.from(partMap.values()).sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.partTitle.localeCompare(b.partTitle, undefined, { numeric: true });
  });
  for (const p of parts) {
    p.chapterList = Array.from(p.chapters.values()).sort((a, b) => {
      if (a.chapterOrder !== b.chapterOrder) return a.chapterOrder - b.chapterOrder;
      return a.chapterTitle.localeCompare(b.chapterTitle, undefined, { numeric: true });
    });
  }
  return parts;
}

function getAllChaptersFlat(parts) {
  const flat = [];
  for (const p of parts) {
    for (const ch of p.chapterList) {
      flat.push({ part: p, chapter: ch });
    }
  }
  return flat;
}

/**
 * Builds a concise resume label without duplicating the active exam name (REQ §10).
 */
function formatConciseSessionLabel(session) {
  if (!session) return "진행 중인 퀴즈";
  const total = session.question_ids?.length || 0;
  const cur = Math.min(total, (session.current_index || 0) + 1);
  if (session.quiz_mode === "past_exam") {
    const answered = Object.values(session.mock_answers || {}).filter(Boolean).length;
    const roundTxt = session.exam_round ? `제${session.exam_round}회 공식 기출` : "공식 기출";
    return `${roundTxt} · ${answered}/${total}문항`;
  }
  if (session.quiz_mode === "mock") {
    return `실전 모의고사 · ${cur}/${total}문항`;
  }
  let base = String(session.short_label || session.mode_label || "퀴즈")
    .replace(/^한국사\s*심화\s*/u, "")
    .replace(/^KBS한국어\s*/u, "")
    .replace(/^가스기사\s*실기\s*/u, "")
    .replace(/\s*\(\d+문항\)\s*$/u, "")
    .trim();
  if (!base) base = "문제풀이";
  return `${base} · ${cur}/${total}문항`;
}

/**
 * Checks whether an active session's questions still exist in the active eligible content pool (REQ §11).
 */
function inspectActiveSessionHealth(session, eligibleQuestions) {
  if (!session || !Array.isArray(session.question_ids) || session.question_ids.length === 0) {
    return { status: "none", missingCount: 0 };
  }
  const eligibleSet = new Set((eligibleQuestions || []).map((q) => q.id));
  const missingCount = session.question_ids.filter((id) => !eligibleSet.has(id)).length;
  if (missingCount === 0) return { status: "ok", missingCount: 0 };
  if (missingCount < session.question_ids.length) return { status: "partial", missingCount };
  return { status: "orphaned", missingCount };
}

// ---------------------------------------------------------------------------
// Cert Switcher Bottom Sheet & Debounced Global Search
// ---------------------------------------------------------------------------

function openCertSwitcherSheet() {
  const certs = getInstalledCerts(state.snapshot);
  const activeCert = getActiveCert();

  const itemsHtml =
    certs.length === 0
      ? `<p class="helper-text" style="text-align:center;margin:12px 0;">아직 불러온 자격증 팩이 없습니다. 아래 버튼으로 로컬 ZIP을 추가해 주세요.</p>`
      : certs
          .map((c) => {
            const isActive = activeCert && activeCert.cert_id === c.cert_id;
            const data = getCertStudyData(c.cert_id);
            return `
              <button class="cert-sheet-item ${isActive ? "active" : ""}" type="button" data-select-cert="${escapeHtml(
                c.cert_id
              )}">
                <span class="cert-dropdown-icon" style="background:color-mix(in srgb, ${escapeHtml(
                  c.accent_color
                )} 15%, var(--surface));color:${escapeHtml(c.accent_color)};">
                  ${renderCertIconHtml(c.icon, "ico-sm")}
                </span>
                <span style="flex:1;min-width:0;">
                  <div style="font-weight:800;font-size:0.94rem;">${escapeHtml(c.name)}</div>
                  <div class="muted" style="font-size:0.77rem;">
                    개념 ${data.examConcepts.length} · 문항 ${data.eligible.length}
                  </div>
                </span>
                <span class="cert-color-dot" style="background:${escapeHtml(c.accent_color)};"></span>
              </button>
            `;
          })
          .join("");

  els.certSheetBody.innerHTML = `
    ${itemsHtml}
    <button id="btn-sheet-import-zip" class="btn btn-primary btn-block" type="button" style="margin-top:8px;">
      ${svgIcon("plus", "ico-sm")}
      <span>새 자격증 ZIP 팩 불러오기</span>
    </button>
  `;

  for (const btn of els.certSheetBody.querySelectorAll("[data-select-cert]")) {
    btn.addEventListener("click", () => switchActiveCert(btn.dataset.selectCert));
  }
  document.getElementById("btn-sheet-import-zip")?.addEventListener("click", () => {
    els.globalZipInput?.click();
  });

  openModal("cert-sheet-modal");
}

function renderGlobalSearchResults(queryText) {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.globalSearchResults.innerHTML = `<p class="helper-text">먼저 자격증 ZIP 팩을 불러와 주세요.</p>`;
    return;
  }
  const qNorm = String(queryText || "").trim().toLowerCase();
  if (!qNorm) {
    els.globalSearchResults.innerHTML = `<p class="helper-text">검색어를 입력하면 현재 자격증의 개념과 문제를 빠르게 찾습니다.</p>`;
    return;
  }

  const data = getCertStudyData(activeCert.cert_id);
  const matchedConcepts = data.examConcepts
    .filter((c) =>
      [c.title, c.chapterTitle, c.partLabel, c.shortSummary, c.detail, c.memoryTip]
        .join(" ")
        .toLowerCase()
        .includes(qNorm)
    )
    .slice(0, 14);

  const matchedQuestions = data.eligible
    .filter((q) =>
      [q.id, q.stem, q.stimulus_box || "", q.explanation?.core || ""].join(" ").toLowerCase().includes(qNorm)
    )
    .slice(0, 14);

  if (matchedConcepts.length === 0 && matchedQuestions.length === 0) {
    els.globalSearchResults.innerHTML = `<p class="helper-text">'${escapeHtml(queryText)}' 검색 결과가 없습니다.</p>`;
    return;
  }

  els.globalSearchResults.innerHTML = `
    ${
      matchedConcepts.length > 0
        ? `<div class="section-heading" style="margin:2px 0 6px;">개념 (${matchedConcepts.length})</div>
          ${matchedConcepts
            .map(
              (c) => `
                <button class="search-result-row" type="button" data-search-cid="${escapeHtml(c.conceptId)}">
                  <div style="font-size:0.74rem;font-weight:700;color:var(--primary);">${escapeHtml(c.partLabel)}</div>
                  <div style="font-weight:800;font-size:0.9rem;">${escapeHtml(c.title)}</div>
                </button>
              `
            )
            .join("")}`
        : ""
    }
    ${
      matchedQuestions.length > 0
        ? `<div class="section-heading" style="margin:10px 0 6px;">문제 (${matchedQuestions.length})</div>
          ${matchedQuestions
            .map(
              (q) => `
                <button class="search-result-row" type="button" data-search-qid="${escapeHtml(q.id)}">
                  <div style="font-size:0.74rem;font-weight:700;color:var(--warning);">${escapeHtml(q.id)}</div>
                  <div style="font-weight:700;font-size:0.88rem;">${escapeHtml(
                    q.stem.length > 68 ? q.stem.slice(0, 66) + "…" : q.stem
                  )}</div>
                </button>
              `
            )
            .join("")}`
        : ""
    }
  `;

  for (const btn of els.globalSearchResults.querySelectorAll("[data-search-cid]")) {
    btn.addEventListener("click", () => {
      closeModal("search-modal");
      openConceptDetailById(btn.dataset.searchCid, null);
    });
  }
  for (const btn of els.globalSearchResults.querySelectorAll("[data-search-qid]")) {
    btn.addEventListener("click", () => {
      closeModal("search-modal");
      startSession([btn.dataset.searchQid], "검색 문제 풀이", {
        examId: activeCert.cert_id,
        quizMode: "instant",
        shortLabel: "검색 문제",
      });
    });
  }
}

function openSearchModal() {
  const activeCert = getActiveCert();
  els.searchModalTitle.textContent = activeCert
    ? `${activeCert.short_name} 통합 검색`
    : "개념 · 문제 빠른 검색";
  els.globalSearchInput.value = state.searchQuery || "";
  renderGlobalSearchResults(state.searchQuery);
  openModal("search-modal");
  requestAnimationFrame(() => els.globalSearchInput?.focus());
}

// ---------------------------------------------------------------------------
// Interactive Fullscreen Zoom Viewer (Pinch / Drag / Double-Tap / Fit / Vector SVG) (REQ §19)
// ---------------------------------------------------------------------------

function clampZoom(scale) {
  return Math.max(1, Math.min(4, scale));
}

function applyZoomTransform(animate = true) {
  if (!els.imageZoomInner) return;
  const z = state.zoom;
  if (z.scale <= 1.01) {
    z.scale = 1;
    z.x = 0;
    z.y = 0;
  } else {
    const stageRect = els.imageZoomStage?.getBoundingClientRect();
    const maxPanX = stageRect ? (stageRect.width * (z.scale - 1)) * 0.6 : 240;
    const maxPanY = stageRect ? (stageRect.height * (z.scale - 1)) * 0.6 : 240;
    z.x = Math.max(-maxPanX, Math.min(maxPanX, z.x));
    z.y = Math.max(-maxPanY, Math.min(maxPanY, z.y));
  }
  els.imageZoomInner.classList.toggle("dragging", !animate);
  els.imageZoomInner.style.transform = `translate3d(${z.x}px, ${z.y}px, 0) scale(${z.scale})`;

  const pct = Math.round(z.scale * 100);
  for (const btn of els.imageModal.querySelectorAll("[data-zoom-scale]")) {
    const target = Number(btn.dataset.zoomScale);
    btn.classList.toggle("active", Math.abs(pct - target) <= 12);
  }
}

function resetZoomTransform() {
  state.zoom.scale = 1;
  state.zoom.x = 0;
  state.zoom.y = 0;
  state.zoom.pointers.clear();
  state.zoom.isDragging = false;
  applyZoomTransform(false);
}

function setZoomScale(scalePct) {
  state.zoom.scale = clampZoom(scalePct / 100);
  if (state.zoom.scale <= 1) {
    state.zoom.x = 0;
    state.zoom.y = 0;
  }
  applyZoomTransform(true);
}

function openImageZoomViewer({ src = null, svgHtml = null, caption = "자료 확대", alt = "" }) {
  state.zoom.returnScrollY = window.scrollY;
  resetZoomTransform();
  els.imageModalCaption.textContent = caption || "자료 확대";
  if (svgHtml) {
    els.imageModalImg.classList.add("hidden");
    els.imageModalSvg.innerHTML = svgHtml;
    els.imageModalSvg.classList.remove("hidden");
  } else {
    els.imageModalSvg.classList.add("hidden");
    els.imageModalSvg.innerHTML = "";
    els.imageModalImg.src = src || "";
    els.imageModalImg.alt = alt || caption || "";
    els.imageModalImg.classList.remove("hidden");
  }
  if (alt && alt !== caption) {
    els.imageModalAlt.textContent = alt;
    els.imageModalAlt.classList.remove("hidden");
  } else {
    els.imageModalAlt.classList.add("hidden");
  }
  openModal("image-modal");
  applyZoomTransform(false);
}

function wireInteractiveZoomGestures() {
  const stage = els.imageZoomStage;
  if (!stage) return;

  const getDistance = (p1, p2) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

  stage.addEventListener("pointerdown", (e) => {
    stage.setPointerCapture?.(e.pointerId);
    state.zoom.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (state.zoom.pointers.size === 2) {
      const [p1, p2] = Array.from(state.zoom.pointers.values());
      state.zoom.pinchStartDist = Math.max(1, getDistance(p1, p2));
      state.zoom.pinchStartScale = state.zoom.scale;
      state.zoom.isDragging = false;
    } else if (state.zoom.pointers.size === 1) {
      // Double-tap detection
      const now = Date.now();
      if (now - state.zoom.lastTapAt < 280) {
        state.zoom.lastTapAt = 0;
        if (state.zoom.scale > 1.15) {
          state.zoom.scale = 1;
          state.zoom.x = 0;
          state.zoom.y = 0;
        } else {
          state.zoom.scale = 2.2;
        }
        applyZoomTransform(true);
        return;
      }
      state.zoom.lastTapAt = now;
      state.zoom.isDragging = true;
      state.zoom.dragStartX = e.clientX;
      state.zoom.dragStartY = e.clientY;
      state.zoom.dragOriginX = state.zoom.x;
      state.zoom.dragOriginY = state.zoom.y;
    }
  });

  stage.addEventListener("pointermove", (e) => {
    if (!state.zoom.pointers.has(e.pointerId)) return;
    state.zoom.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (state.zoom.pointers.size === 2) {
      const [p1, p2] = Array.from(state.zoom.pointers.values());
      const dist = getDistance(p1, p2);
      state.zoom.scale = clampZoom((dist / state.zoom.pinchStartDist) * state.zoom.pinchStartScale);
      applyZoomTransform(false);
    } else if (state.zoom.pointers.size === 1 && state.zoom.isDragging && state.zoom.scale > 1.02) {
      state.zoom.x = state.zoom.dragOriginX + (e.clientX - state.zoom.dragStartX);
      state.zoom.y = state.zoom.dragOriginY + (e.clientY - state.zoom.dragStartY);
      applyZoomTransform(false);
    }
  });

  const endPointer = (e) => {
    state.zoom.pointers.delete(e.pointerId);
    if (state.zoom.pointers.size < 2) {
      state.zoom.pinchStartDist = 0;
    }
    if (state.zoom.pointers.size === 0) {
      state.zoom.isDragging = false;
      applyZoomTransform(true);
    }
  };
  stage.addEventListener("pointerup", endPointer);
  stage.addEventListener("pointercancel", endPointer);
}

// ---------------------------------------------------------------------------
// 1. HOME TAB (Accurate Scoped Stats + Clean Resume + 4 Quick Entries) (REQ §10, §11)
// ---------------------------------------------------------------------------

function renderHomeView() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const stats = computeStudyStats(state.snapshot, certId);
  const data = getCertStudyData(certId);
  const activeSession = state.snapshot.settings.active_session;
  const belongsToCert =
    activeSession && (!activeSession.exam_id || activeSession.exam_id === certId);
  const sessionHealth = belongsToCert
    ? inspectActiveSessionHealth(activeSession, data.eligible)
    : { status: "none", missingCount: 0 };

  const locked = isExamLocked(certId);
  const accuracyText = stats.denom > 0 && stats.accuracy !== null ? `${stats.accuracy}%` : "미집계";

  let resumeHtml = "";
  if (sessionHealth.status === "ok" || sessionHealth.status === "partial") {
    resumeHtml = `
      <div class="resume-card">
        <div class="resume-card-info">
          <div class="resume-card-eyebrow">진행 중인 퀴즈</div>
          <div class="resume-card-title">${escapeHtml(formatConciseSessionLabel(activeSession))}</div>
        </div>
        <button id="btn-home-resume" class="btn btn-primary btn-sm" type="button">계속하기</button>
      </div>
    `;
  } else if (sessionHealth.status === "orphaned") {
    resumeHtml = `
      <div class="banner warn" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <div style="min-width:0;font-size:0.83rem;">
          이전 콘텐츠 팩의 진행 중 퀴즈(${activeSession.question_ids.length}문항)가 남아 있습니다. 기존 풀이 기록은 보존됩니다.
        </div>
        <button id="btn-dismiss-orphan-session" class="btn btn-secondary btn-xs" type="button">정리</button>
      </div>
    `;
  }

  els.main.innerHTML = `
    ${renderSnapshotSyncErrorBannerHtml()}
    ${
      locked
        ? `<div class="banner danger">백업 복원 후 최신 문항 정정·제외 목록 확인이 필요합니다. 하단 <strong>설정</strong>에서 정식 팩 또는 정정 목록을 적용해 주세요.</div>`
        : ""
    }

    <section class="home-status-card">
      <div class="home-cert-head">
        <div style="min-width:0;">
          <div style="font-size:1.05rem;font-weight:800;">${escapeHtml(activeCert.name)}</div>
          <div class="muted" style="font-size:0.78rem;margin-top:2px;">
            개념 ${data.examConcepts.length}개 · 출제 가능 ${data.eligible.length}문항
          </div>
        </div>
        <span class="home-cert-badge">${escapeHtml(STUDY_TYPE_LABELS[activeCert.study_type] || "")}</span>
      </div>

      <div class="home-kpi-grid-4">
        <div class="home-kpi-box">
          <div class="home-kpi-val accent">${stats.solvedEligible}</div>
          <div class="home-kpi-lbl">풀이 완료</div>
        </div>
        <div class="home-kpi-box">
          <div class="home-kpi-val">${accuracyText}</div>
          <div class="home-kpi-lbl">정답률</div>
        </div>
        <div class="home-kpi-box">
          <div class="home-kpi-val ${data.wrongRows.length > 0 ? "danger" : ""}">${data.wrongRows.length}</div>
          <div class="home-kpi-lbl">오답노트</div>
        </div>
        <div class="home-kpi-box">
          <div class="home-kpi-val">${data.manualSummaryCount}</div>
          <div class="home-kpi-lbl">암기요약</div>
        </div>
      </div>

      <div class="hero-progress-meta" style="margin-bottom:5px;">
        <span>전체 학습 진도 (${stats.solvedEligible}/${stats.eligibleCount}문항)</span>
        <strong>${stats.progressPct}%</strong>
      </div>
      <div class="progress-bar" style="margin-bottom:0;">
        <div class="progress-fill" style="width:${stats.progressPct}%;"></div>
      </div>
    </section>

    ${resumeHtml}

    <div class="quick-entry-grid">
      <button id="btn-quick-mock" class="quick-entry-card accent-card" type="button" ${
        locked || data.eligible.length === 0 ? "disabled" : ""
      }>
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("shuffle")}</span>
        <span>
          <div class="quick-entry-title">실전 모의고사</div>
          <div class="quick-entry-sub">${
            certId === "kh-advanced"
              ? "50문항 · 100점 등급 채점"
              : certId === "ca1-written"
              ? "60문항 · 과락 40 · 평균 60"
              : `전 범위 ${data.eligible.length}문항`
          }</div>
        </span>
      </button>

      <button id="btn-quick-part-quiz" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("clipboard-check")}</span>
        <span>
          <div class="quick-entry-title">파트별 문제풀이</div>
          <div class="quick-entry-sub">${
            certId === "ca1-written"
              ? "3개 과목 선택 집중 풀이"
              : certId === "kh-advanced"
              ? "9개 파트 선택 집중 풀이"
              : "과목·파트별 집중 풀이"
          }</div>
        </span>
      </button>

      <button id="btn-quick-wrong" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true" style="background:var(--danger-bg);color:var(--danger);">${svgIcon("refresh")}</span>
        <span>
          <div class="quick-entry-title">오답노트</div>
          <div class="quick-entry-sub">오답 ${data.wrongRows.length}문항 복습</div>
        </span>
      </button>

      <button id="btn-quick-summary" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("pin")}</span>
        <span>
          <div class="quick-entry-title">암기 요약본</div>
          <div class="quick-entry-sub">직접 담은 ${data.manualSummaryCount}건 · PDF</div>
        </span>
      </button>
    </div>
  `;

  bindSnapshotSyncRetryButton();

  document.getElementById("btn-home-resume")?.addEventListener("click", () => {
    resumeActiveQuizFromLatest().catch(() => {});
  });

  document.getElementById("btn-dismiss-orphan-session")?.addEventListener("click", async () => {
    if (!activeSession?.session_id) return;
    const clearRes = await clearActiveSessionAtomic({
      expectedSessionId: activeSession.session_id,
      expectedSessionVersion: activeSession.session_version ?? null,
    });
    if (clearRes.status === "conflict") {
      showToast(clearRes.reason || "다른 탭에서 새 퀴즈가 시작되어 정리를 중단했습니다.");
      await refreshSnapshot();
      render();
      return;
    }
    state.snapshot.settings.active_session = null;
    notifyDbChanged("session_finish");
    showToast("이전 콘텐츠 팩의 진행 중 세션을 정리했습니다. 풀이 기록은 유지됩니다.");
    render();
  });

  document.getElementById("btn-quick-mock")?.addEventListener("click", () => {
    startRealisticMockExam(certId, data.eligible);
  });

  document.getElementById("btn-quick-part-quiz")?.addEventListener("click", () => {
    state.quizSubView = "hub";
    setTab("study");
  });

  document.getElementById("btn-quick-wrong")?.addEventListener("click", () => {
    state.quizSubView = "wrong_note";
    setTab("study");
  });

  document.getElementById("btn-quick-summary")?.addEventListener("click", () => setTab("summary"));
}

// ---------------------------------------------------------------------------
// 2. CONCEPTS TAB (Canonical 9 Parts -> 45 Chapters -> Continuous Single-Scroll Chapter!) (REQ §7, §8)
// ---------------------------------------------------------------------------

function openConceptDetailById(conceptId, returnContext = null) {
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const target = catalog.conceptMap.get(conceptId);
  if (!target) {
    showToast("연결된 개념을 찾을 수 없습니다.");
    return;
  }

  state.conceptReturnContext = returnContext;
  state.conceptNav = {
    level: "detail",
    partKey: target.partKey || target.unitId || target.partLabel || "기본 파트",
    chapterKey: target.chapterCode || target.chapterId || target.chapterTitle || target.conceptId,
    focusConceptId: target.conceptId,
    pendingJumpFocusId: target.conceptId,
    revealedCloze: new Set(),
  };
  state.conceptState.lastConceptId = target.conceptId;
  state.conceptState.lastExamId = target.examId;
  persistConceptState().catch(() => {});

  setTab("concepts", { keepPrevTab: Boolean(returnContext), preserveScroll: true });
}

async function renderMediaListHtml(mediaList, packId, packVersion, options = {}) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return "";
  const neutralLabel = options.neutralLabel || "";
  const useHeritageGrid = Boolean(options.galleryMode === "heritage_cards" && mediaList.length >= 2);
  const parts = [];
  for (let i = 0; i < mediaList.length; i++) {
    const m = mediaList[i];
    const assetKey = makeMediaKey(packId, packVersion, m.path);
    const blob = await getMediaBlob(assetKey);
    if (!blob) {
      parts.push(`<div class="banner warn">시각 자료 누락: ${escapeHtml(neutralLabel || m.alt || m.path)}</div>`);
      continue;
    }
    const isSvg = m.path.toLowerCase().endsWith(".svg") || blob.type.includes("svg");
    const url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    const safeAlt = neutralLabel || m.alt || m.caption || "시각 자료";
    const safeCap = neutralLabel ? "" : m.caption || "";
    const zoomCap = neutralLabel || m.caption || m.alt || "자료 확대";

    if (useHeritageGrid) {
      const rawCap = String(m.caption || m.alt || "문화유산 도판");
      const splitIdx = rawCap.indexOf("(");
      const headTitle = splitIdx > 0 ? rawCap.slice(0, splitIdx).trim() : rawCap;
      const subMeta = splitIdx > 0 ? rawCap.slice(splitIdx).replace(/^\(|\)$/g, "").trim() : "";
      parts.push(`
        <figure class="heritage-media-card">
          <div class="heritage-media-thumb">
            <img src="${url}" alt="${escapeHtml(safeAlt)}" loading="lazy"
              data-zoom-src="${url}"
              data-zoom-asset-key="${isSvg ? escapeHtml(assetKey) : ""}"
              data-zoom-cap="${escapeHtml(zoomCap)}"
              data-zoom-alt="${escapeHtml(safeAlt)}" />
          </div>
          <figcaption class="heritage-media-cap">
            <strong>${escapeHtml(headTitle)}</strong>
            ${subMeta ? `<span>${escapeHtml(subMeta)}</span>` : ""}
          </figcaption>
        </figure>
      `);
    } else {
      parts.push(`
        <figure class="media-figure">
          <img src="${url}" alt="${escapeHtml(safeAlt)}" loading="lazy"
            data-zoom-src="${url}"
            data-zoom-asset-key="${isSvg ? escapeHtml(assetKey) : ""}"
            data-zoom-cap="${escapeHtml(zoomCap)}"
            data-zoom-alt="${escapeHtml(safeAlt)}" />
          ${safeCap ? `<figcaption class="media-caption">${escapeHtml(safeCap)}</figcaption>` : ""}
        </figure>
      `);
    }
  }
  return useHeritageGrid ? `<div class="heritage-media-grid">${parts.join("")}</div>` : parts.join("");
}

async function bindZoomTriggers(container) {
  for (const img of container.querySelectorAll("[data-zoom-src]")) {
    img.addEventListener("click", () => {
      // Strictly render both raster photos AND SVGs via isolated <img> context (zero raw SVG DOM injection; Codex §150 #4)
      openImageZoomViewer({
        src: img.dataset.zoomSrc,
        caption: img.dataset.zoomCap,
        alt: img.dataset.zoomAlt,
      });
    });
  }
}

async function renderConceptsView() {
  revokeObjectUrls();
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const data = getCertStudyData(certId);
  const parts = buildPartChapterTree(data.examConcepts);
  const notesMap = state.conceptState.notes || {};

  if (parts.length === 0) {
    els.main.innerHTML = `
      <div class="card">
        <h2 class="card-title">${escapeHtml(activeCert.short_name)} 개념 자료가 없습니다</h2>
        <p class="helper-text">이 자격증 팩에 기본서 개념이 포함되어 있지 않습니다. 설정 탭에서 통합 ZIP 팩을 불러와 주세요.</p>
        <button id="btn-concepts-add-zip" class="btn btn-primary btn-block" type="button">ZIP 팩 불러오기</button>
      </div>
    `;
    document.getElementById("btn-concepts-add-zip")?.addEventListener("click", () => els.globalZipInput?.click());
    return;
  }

  // LEVEL 1: PART LIST (Strictly 9 Canonical Parts for kh-advanced)
  if (state.conceptNav.level === "parts") {
    els.main.innerHTML = `
      <div class="section-heading" style="margin-top:2px;">${escapeHtml(activeCert.short_name)} · 파트 선택 (${parts.length}개 파트)</div>
      ${parts
        .map((p, idx) => {
          const pct = p.conceptCount > 0 ? Math.round((p.doneCount / p.conceptCount) * 100) : 0;
          return `
            <button class="drill-list-card" type="button" data-open-part="${escapeHtml(p.partKey)}">
              <span class="drill-num-badge">P${String(idx + 1).padStart(2, "0")}</span>
              <span style="flex:1;min-width:0;">
                <div class="drill-list-title">${escapeHtml(p.partTitle)}</div>
                <div class="drill-list-sub">
                  ${p.chapterList.length}개 챕터 · ${p.conceptCount}개 개념 · 완료 ${pct}%
                </div>
              </span>
              <span class="cert-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
            </button>
          `;
        })
        .join("")}
    `;

    for (const btn of els.main.querySelectorAll("[data-open-part]")) {
      btn.addEventListener("click", () => {
        state.conceptNav.level = "chapters";
        state.conceptNav.partKey = btn.dataset.openPart;
        state.conceptNav.chapterKey = null;
        state.conceptNav.focusConceptId = null;
        pushSpaHistory();
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }
    return;
  }

  // LEVEL 2: CHAPTER LIST
  if (state.conceptNav.level === "chapters") {
    const partObj = parts.find((p) => p.partKey === state.conceptNav.partKey) || parts[0];
    els.main.innerHTML = `
      <div class="drill-bar">
        <button id="btn-back-parts" class="drill-back-btn" type="button">
          ${svgIcon("arrow-left", "ico-sm")}
          <span>파트 목록</span>
        </button>
      </div>
      <div class="section-heading" style="margin-top:4px;">${escapeHtml(partObj.partTitle)} (${partObj.chapterList.length}개 챕터)</div>
      ${partObj.chapterList
        .map((ch, idx) => {
          const pinnedCount = ch.concepts.filter((c) => isConceptInManualSummary(notesMap[c.conceptId])).length;
          const doneCount = ch.concepts.filter((c) => notesMap[c.conceptId]?.completed).length;
          return `
            <button class="drill-list-card" type="button" data-open-chapter="${escapeHtml(ch.chapterKey)}">
              <span class="drill-num-badge">${String(idx + 1).padStart(2, "0")}</span>
              <span style="flex:1;min-width:0;">
                <div class="drill-list-title">${escapeHtml(ch.chapterTitle)}</div>
                <div class="drill-list-sub">
                  핵심 개념 ${ch.concepts.length}개${doneCount === ch.concepts.length ? " · 학습 완료" : ""}${
                    pinnedCount > 0 ? ` · 요약 담김 ${pinnedCount}` : ""
                  }
                </div>
              </span>
              <span class="cert-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
            </button>
          `;
        })
        .join("")}
    `;

    document.getElementById("btn-back-parts")?.addEventListener("click", () => {
      handleAndroidBackAction(false);
    });

    for (const btn of els.main.querySelectorAll("[data-open-chapter]")) {
      btn.addEventListener("click", () => {
        const ch = partObj.chapterList.find((item) => item.chapterKey === btn.dataset.openChapter);
        if (!ch || ch.concepts.length === 0) return;
        state.conceptNav.level = "detail";
        state.conceptNav.partKey = partObj.partKey;
        state.conceptNav.chapterKey = ch.chapterKey;
        state.conceptNav.focusConceptId = null;
        state.conceptNav.revealedCloze = new Set();
        pushSpaHistory({ enteredViaChapters: true });
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }
    return;
  }

  // LEVEL 3: CONTINUOUS SINGLE-SCROLL CHAPTER VIEW (NO INTERNAL SUB-TABS! REQ §8)
  const partObj = parts.find((p) => p.partKey === state.conceptNav.partKey) || parts[0];
  const chapterObj =
    partObj.chapterList.find((ch) => ch.chapterKey === state.conceptNav.chapterKey) ||
    partObj.chapterList[0];

  if (!chapterObj || chapterObj.concepts.length === 0) {
    state.conceptNav.level = "parts";
    render();
    return;
  }

  const flatChapters = getAllChaptersFlat(parts);
  const curFlatIdx = flatChapters.findIndex(
    (x) => x.part.partKey === partObj.partKey && x.chapter.chapterKey === chapterObj.chapterKey
  );
  const prevFlat = curFlatIdx > 0 ? flatChapters[curFlatIdx - 1] : null;
  const nextFlat =
    curFlatIdx >= 0 && curFlatIdx + 1 < flatChapters.length ? flatChapters[curFlatIdx + 1] : null;

  const retCtx = state.conceptReturnContext;
  const backLabel = retCtx
    ? retCtx.fromTab === "study" && retCtx.quizSubView === "wrong_note"
      ? "오답노트로 돌아가기"
      : retCtx.fromTab === "study" && retCtx.quizSubView === "bookmarks"
      ? "북마크로 돌아가기"
      : "문제로 돌아가기"
    : "챕터 목록";

  const studyType = activeCert.study_type || "timeline_flow";
  const sectionLabels =
    studyType === "ox_compare"
      ? { s1: "핵심 규정 및 설명", s2: "관련 그림 · 혼동 O/X 대비", s3: "함정 · 암기 팁" }
      : studyType === "formula_spec"
      ? { s1: "핵심 원리 및 설명", s2: "관련 도판 · 공식 · 수치", s3: "단위 · 계산 함정" }
      : { s1: "핵심 흐름 및 설명", s2: "관련 사진 · 도판 · 연표 · 비교표", s3: "함정 및 암기 팁" };

  // Render selected sub-concept card OR all concepts in this chapter (v1.6.3 sub-concept selector)
  const isMultiSub = chapterObj.concepts.length > 1;
  const detailViewMode = isMultiSub ? state.conceptDetailViewMode || "card" : "all";
  let activeSubIdx = state.conceptNav.focusConceptId
    ? chapterObj.concepts.findIndex((c) => c.conceptId === state.conceptNav.focusConceptId)
    : 0;
  if (activeSubIdx < 0) activeSubIdx = 0;
  const activeSubConcept = chapterObj.concepts[activeSubIdx];
  const conceptsToRender = detailViewMode === "card" ? [activeSubConcept] : chapterObj.concepts;

  const parseSubTitleParts = (rawTitle, fallbackIdx) => {
    const clean = String(rawTitle || "").trim();
    const m = clean.match(/^(\d+(?:-\d+)?\.)\s*(.+)$/);
    if (m) return { num: m[1], text: m[2] };
    return { num: `${fallbackIdx + 1}.`, text: clean };
  };

  const subSelectorHtml = isMultiSub
    ? `
      <section class="chapter-sub-selector" aria-label="세부 개념 선택">
        <div class="chapter-sub-mode-row">
          <button class="chapter-sub-mode-btn ${detailViewMode === "card" ? "active" : ""}" type="button" data-sub-view-mode="card" aria-pressed="${detailViewMode === "card" ? "true" : "false"}">카드별 보기</button>
          <button class="chapter-sub-mode-btn ${detailViewMode === "all" ? "active" : ""}" type="button" data-sub-view-mode="all" aria-pressed="${detailViewMode === "all" ? "true" : "false"}">${chapterObj.concepts.length}개 한눈에 보기</button>
        </div>
        <div class="chapter-sub-grid">
          ${chapterObj.concepts
            .map((c, idx) => {
              const partsT = parseSubTitleParts(c.title, idx);
              const isSelected = detailViewMode === "card" && idx === activeSubIdx;
              const isSubPinned = isConceptInManualSummary(notesMap[c.conceptId]);
              return `
                <button class="chapter-sub-card ${isSelected ? "active" : ""}" type="button" data-select-sub="${escapeHtml(c.conceptId)}" aria-pressed="${isSelected ? "true" : "false"}">
                  <div class="chapter-sub-card-top">
                    <span class="chapter-sub-num">${escapeHtml(partsT.num)}</span>
                    ${isSubPinned ? `<span class="chapter-sub-pin-dot" title="요약 담김">★</span>` : ""}
                  </div>
                  <div class="chapter-sub-title">${escapeHtml(partsT.text)}</div>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>
    `
    : "";

  const prevSub = isMultiSub && detailViewMode === "card" && activeSubIdx > 0 ? chapterObj.concepts[activeSubIdx - 1] : null;
  const nextSub = isMultiSub && detailViewMode === "card" && activeSubIdx + 1 < chapterObj.concepts.length ? chapterObj.concepts[activeSubIdx + 1] : null;
  const subPagerHtml =
    isMultiSub && detailViewMode === "card"
      ? `
        <div class="chapter-sub-pager">
          <button id="btn-sub-prev" class="btn btn-secondary btn-xs" type="button" ${!prevSub ? "disabled" : ""}>← 이전 세부 개념</button>
          <span class="muted" style="font-size:0.78rem;font-weight:700;">${activeSubIdx + 1} / ${chapterObj.concepts.length}</span>
          <button id="btn-sub-next" class="btn btn-secondary btn-xs" type="button" ${!nextSub ? "disabled" : ""}>다음 세부 개념 →</button>
        </div>
      `
      : "";

  const conceptBlocksHtml = [];
  for (const concept of conceptsToRender) {
    const note = notesMap[concept.conceptId] || {};
    const isPinned = isConceptInManualSummary(note);
    const hasHeritageCards = Array.isArray(concept.heritageCards) && concept.heritageCards.length > 0;

    let heritageDeckHtml = "";
    let mediaHtml = "";
    let visualHtml = "";
    if (hasHeritageCards) {
      const mediaInfoMap = new Map();
      for (const card of concept.heritageCards) {
        const mPath = card?.media_path;
        if (!mPath || mediaInfoMap.has(mPath)) continue;
        const assetKey = makeMediaKey(concept._pack_id, concept._pack_version, mPath);
        const blob = await getMediaBlob(assetKey);
        if (blob) {
          const isSvg = mPath.toLowerCase().endsWith(".svg") || blob.type.includes("svg");
          const url = URL.createObjectURL(blob);
          state.objectUrls.push(url);
          mediaInfoMap.set(mPath, { url, assetKey, isSvg });
        }
      }
      if (!state.conceptNav.heritageCategoryByConcept) {
        state.conceptNav.heritageCategoryByConcept = {};
      }
      const activeCat = state.conceptNav.heritageCategoryByConcept[concept.conceptId] || "ALL";
      heritageDeckHtml = renderHeritageCardsHtml(concept, mediaInfoMap, activeCat);
    } else {
      mediaHtml = await renderMediaListHtml(
        concept.media,
        concept._pack_id,
        concept._pack_version,
        { galleryMode: "heritage_cards" }
      );
      visualHtml = renderConceptVisualHtml(concept, {
        revealedCloze: state.conceptNav.revealedCloze,
      });
    }

    const photoCredits = (concept.media || []).filter((m) => m && m.author);
    const photoRefHtml = photoCredits
      .map(
        (m) => `
          <p style="margin:6px 0;font-size:0.8rem;">
            <strong>사진 출처</strong> — ${escapeHtml(m.caption || m.alt || m.path)}<br/>
            <span class="muted">${escapeHtml(m.author)}${m.license ? ` · ${escapeHtml(m.license)}` : ""}</span>
          </p>
        `
      )
      .join("");
    const totalRefCount = (concept.references || []).length + photoCredits.length;
    const refHtml =
      (concept.references || [])
        .map(
          (r) => `
            <p style="margin:6px 0;font-size:0.82rem;">
              <strong>${escapeHtml(r.org || "")}</strong> — ${escapeHtml(r.doc_title || "")}
              ${r.section_or_page ? `<br/><span class="muted">${escapeHtml(r.section_or_page)}</span>` : ""}
            </p>
          `
        )
        .join("") + photoRefHtml;

    // Strip redundant leading "38-1. " style prefix if already visually structured cleanly, while keeping official title intact
    const displayTitle = concept.title;
    const ca1HeaderMetaHtml = renderCa1HeaderMetaHtml(concept);
    const ca1PracticeToolsHtml = renderCa1PracticeToolsHtml(concept);
    const ca1TrapAndCbtHtml = renderCa1TrapAndCbtHtml(concept);
    const showDistinctMemoryTip = Boolean(
      concept.memoryTip && concept.memoryTip.trim() !== (concept.exam1LineNote || "").trim()
    );

    if (hasHeritageCards) {
      const tableHtml = concept.comparisonTable
        ? `
          <section class="template-section">
            <div class="template-section-head">${svgIcon("layers", "ico-sm")}<span>한눈에 보는 3초 비교표</span></div>
            ${renderResponsiveTableHtml(concept.comparisonTable)}
          </section>
        `
        : "";

      conceptBlocksHtml.push(`
        <article id="concept-anchor-${escapeHtml(concept.conceptId)}" class="chapter-concept-block heritage-encyclopedia-block" data-concept-block="${escapeHtml(concept.conceptId)}">
          <div class="chapter-section-header">
            <h3 class="chapter-section-title">${escapeHtml(displayTitle)}</h3>
            <button class="pin-toggle-btn ${isPinned ? "active" : ""}" type="button" data-pin-concept="${escapeHtml(
              concept.conceptId
            )}" aria-pressed="${isPinned ? "true" : "false"}">
              ${svgIcon(isPinned ? "pin-filled" : "pin", "ico-sm")}
              <span>${isPinned ? "요약 담김" : "암기 요약 담기"}</span>
            </button>
          </div>

          ${heritageDeckHtml}
          ${tableHtml}

          ${
            refHtml
              ? `
                <details class="accordion">
                  <summary>참고 출처 및 사진 라이선스 (${totalRefCount})</summary>
                  <div class="accordion-body">${refHtml}</div>
                </details>
              `
              : ""
          }
        </article>
      `);
      continue;
    }

    conceptBlocksHtml.push(`
      <article id="concept-anchor-${escapeHtml(concept.conceptId)}" class="chapter-concept-block" data-concept-block="${escapeHtml(concept.conceptId)}">
        <div class="chapter-section-header">
          <h3 class="chapter-section-title">${escapeHtml(displayTitle)}</h3>
          <button class="pin-toggle-btn ${isPinned ? "active" : ""}" type="button" data-pin-concept="${escapeHtml(
            concept.conceptId
          )}" aria-pressed="${isPinned ? "true" : "false"}">
            ${svgIcon(isPinned ? "pin-filled" : "pin", "ico-sm")}
            <span>${isPinned ? "요약 담김" : "암기 요약 담기"}</span>
          </button>
        </div>

        <section class="template-section">
          <div class="template-section-head">${svgIcon("book-open", "ico-sm")}<span>${sectionLabels.s1}</span></div>
          ${ca1HeaderMetaHtml}
          ${
            concept.shortSummary
              ? `<div class="flow-highlight-box" style="margin-bottom:10px;">${escapeHtml(concept.shortSummary)}</div>`
              : ""
          }
          ${
            concept.examPoint && renderConceptInlineHtml(concept.examPoint)
              ? `<p class="theory-para"><strong class="theory-key">출제 포인트:</strong> ${renderConceptInlineHtml(concept.examPoint)}</p>`
              : ""
          }
          ${concept.detail ? `<div class="theory-prose">${renderConceptDetailHtml(concept.detail)}</div>` : ""}
        </section>

        ${
          mediaHtml || visualHtml || ca1PracticeToolsHtml
            ? `
              <section class="template-section">
                <div class="template-section-head">${svgIcon("layers", "ico-sm")}<span>${sectionLabels.s2}</span></div>
                ${mediaHtml ? `<div style="margin-bottom:10px;">${mediaHtml}</div>` : ""}
                ${visualHtml}
                ${ca1PracticeToolsHtml}
              </section>
            `
            : ""
        }

        ${
          concept.pitfalls || showDistinctMemoryTip || ca1TrapAndCbtHtml
            ? `
              <section class="template-section">
                <div class="template-section-head warn">${svgIcon("flag", "ico-sm")}<span>${sectionLabels.s3}</span></div>
                ${
                  concept.pitfalls
                    ? `<div class="pitfall-warm-box"><strong>함정 · 주의</strong><div class="theory-prose" style="margin-top:4px;">${renderConceptDetailHtml(concept.pitfalls)}</div></div>`
                    : ""
                }
                ${ca1TrapAndCbtHtml}
                ${
                  showDistinctMemoryTip
                    ? `<div class="memory-sage-box"><strong>암기 팁</strong><div style="margin-top:4px;">${escapeHtml(concept.memoryTip)}</div></div>`
                    : ""
                }
              </section>
            `
            : ""
        }

        ${
          refHtml
            ? `
              <details class="accordion">
                <summary>참고 출처 및 사진 라이선스 (${totalRefCount})</summary>
                <div class="accordion-body">${refHtml}</div>
              </details>
            `
            : ""
        }
      </article>
    `);
  }

  const allChapterDone = chapterObj.concepts.every((c) => notesMap[c.conceptId]?.completed);

  els.main.innerHTML = `
    <div class="drill-bar">
      <button id="btn-detail-back" class="drill-back-btn ${retCtx ? "quiz-return" : ""}" type="button">
        ${svgIcon("arrow-left", "ico-sm")}
        <span>${backLabel}</span>
      </button>
    </div>

    <div class="chapter-hero-card">
      <div class="chapter-part-eyebrow">${escapeHtml(partObj.partTitle)}</div>
      <h2 class="chapter-hero-title">${escapeHtml(chapterObj.chapterTitle)}</h2>
    </div>

    ${subSelectorHtml}

    ${conceptBlocksHtml.join("")}

    ${subPagerHtml}

    <div class="card" style="padding:10px 12px;margin-top:10px;">
      <div class="textbook-bottom-bar-row">
        <button id="btn-tb-prev" class="btn btn-secondary btn-nav-side" type="button" ${
          !prevFlat ? "disabled" : ""
        }>← 이전 챕터</button>
        <button id="btn-tb-done" class="btn ${allChapterDone ? "btn-primary" : "btn-secondary"} btn-nav-center" type="button">
          ${allChapterDone ? "챕터 완료 ✓" : "학습 완료"}
        </button>
        <button id="btn-tb-next" class="btn btn-primary btn-nav-side" type="button" ${
          !nextFlat ? "disabled" : ""
        }>다음 챕터 →</button>
      </div>
    </div>
  `;

  document.getElementById("btn-detail-back")?.addEventListener("click", () => {
    handleAndroidBackAction();
  });

  // Sub-concept view mode toggle (카드별 보기 / N개 한눈에 보기) & card selector (v1.6.3)
  for (const hbtn of els.main.querySelectorAll("[data-hcard-cat]")) {
    hbtn.addEventListener("click", async () => {
      const cid = hbtn.dataset.hcardConcept;
      const cat = hbtn.dataset.hcardCat || "ALL";
      if (!cid) return;
      if (!state.conceptNav.heritageCategoryByConcept) {
        state.conceptNav.heritageCategoryByConcept = {};
      }
      if ((state.conceptNav.heritageCategoryByConcept[cid] || "ALL") === cat) return;
      state.conceptNav.heritageCategoryByConcept[cid] = cat;
      if (detailViewMode === "card") {
        state.conceptNav.focusConceptId = cid;
      }
      const prevY = window.scrollY;
      await renderConceptsView();
      window.scrollTo({ top: prevY, behavior: "instant" });
    });
  }

  for (const mbtn of els.main.querySelectorAll("[data-sub-view-mode]")) {
    mbtn.addEventListener("click", async () => {
      const nextMode = mbtn.dataset.subViewMode === "all" ? "all" : "card";
      if (state.conceptDetailViewMode === nextMode) return;
      state.conceptDetailViewMode = nextMode;
      if (nextMode === "card" && !state.conceptNav.focusConceptId && activeSubConcept) {
        state.conceptNav.focusConceptId = activeSubConcept.conceptId;
      }
      replaceSpaHistory({ conceptId: state.conceptNav.focusConceptId });
      await renderConceptsView();
    });
  }

  for (const sbtn of els.main.querySelectorAll("[data-select-sub]")) {
    sbtn.addEventListener("click", async () => {
      const cid = sbtn.dataset.selectSub;
      if (!cid) return;
      state.conceptNav.focusConceptId = cid;
      replaceSpaHistory({ conceptId: cid });
      if (detailViewMode === "all") {
        const anchor = document.getElementById(`concept-anchor-${cid}`);
        if (anchor) {
          anchor.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } else {
        await renderConceptsView();
        const anchor = document.getElementById(`concept-anchor-${cid}`);
        if (anchor) {
          anchor.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      }
    });
  }

  document.getElementById("btn-sub-prev")?.addEventListener("click", async () => {
    if (!prevSub) return;
    state.conceptNav.focusConceptId = prevSub.conceptId;
    replaceSpaHistory({ conceptId: prevSub.conceptId });
    await renderConceptsView();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  document.getElementById("btn-sub-next")?.addEventListener("click", async () => {
    if (!nextSub) return;
    state.conceptNav.focusConceptId = nextSub.conceptId;
    replaceSpaHistory({ conceptId: nextSub.conceptId });
    await renderConceptsView();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  // Individual concept manual Memorization Summary toggle (REQ §8, §16)
  for (const pbtn of els.main.querySelectorAll("[data-pin-concept]")) {
    pbtn.addEventListener("click", async () => {
      const cid = pbtn.dataset.pinConcept;
      const prev = state.conceptState.notes[cid] || {};
      const nextPinned = !isConceptInManualSummary(prev);
      state.conceptState.notes[cid] = {
        ...prev,
        pinned: nextPinned,
        favorite: nextPinned,
        updatedAt: getKstIsoNow(),
      };
      await persistConceptState();
      notifyDbChanged("concept_note");
      showToast(nextPinned ? "암기 요약본에 담았습니다." : "암기 요약본에서 제거했습니다.");
      const keepY = window.scrollY;
      await renderConceptsView();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }

  document.getElementById("btn-tb-done")?.addEventListener("click", async () => {
    const nextDone = !allChapterDone;
    for (const c of chapterObj.concepts) {
      const prev = state.conceptState.notes[c.conceptId] || {};
      state.conceptState.notes[c.conceptId] = {
        ...prev,
        completed: nextDone,
        updatedAt: getKstIsoNow(),
      };
    }
    await persistConceptState();
    notifyDbChanged("concept_note");
    showToast(nextDone ? "이 챕터 학습을 완료로 표시했습니다." : "챕터 완료 표시를 해제했습니다.");
    render();
  });

  document.getElementById("btn-tb-prev")?.addEventListener("click", () => {
    if (!prevFlat) return;
    state.conceptNav.partKey = prevFlat.part.partKey;
    state.conceptNav.chapterKey = prevFlat.chapter.chapterKey;
    state.conceptNav.focusConceptId = null;
    replaceSpaHistory({ enteredViaChapters: Boolean(state.historyEntry?.enteredViaChapters) });
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  document.getElementById("btn-tb-next")?.addEventListener("click", () => {
    if (!nextFlat) return;
    state.conceptNav.partKey = nextFlat.part.partKey;
    state.conceptNav.chapterKey = nextFlat.chapter.chapterKey;
    state.conceptNav.focusConceptId = null;
    replaceSpaHistory({ enteredViaChapters: Boolean(state.historyEntry?.enteredViaChapters) });
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  // Formula cloze toggles
  for (const cbtn of els.main.querySelectorAll("[data-cloze-idx]")) {
    cbtn.addEventListener("click", () => {
      const idx = Number(cbtn.dataset.clozeIdx);
      if (state.conceptNav.revealedCloze.has(idx)) state.conceptNav.revealedCloze.delete(idx);
      else state.conceptNav.revealedCloze.add(idx);
      const keepY = window.scrollY;
      renderConceptsView().then(() => window.scrollTo({ top: keepY, behavior: "instant" }));
    });
  }

  await bindZoomTriggers(els.main);

  // Gas inline SVG zoom buttons (rendered strictly via isolated Blob URL <img>; Codex §150 #4)
  for (const btn of els.main.querySelectorAll("[data-zoom-svg-concept]")) {
    btn.addEventListener("click", () => {
      const targetC = chapterObj.concepts.find((c) => c.conceptId === btn.dataset.zoomSvgConcept);
      if (!targetC?.visual?.diagramSvg) return;
      const svgBlob = new Blob([targetC.visual.diagramSvg], { type: "image/svg+xml;charset=utf-8" });
      const svgUrl = URL.createObjectURL(svgBlob);
      state.objectUrls.push(svgUrl);
      openImageZoomViewer({
        src: svgUrl,
        caption: `${targetC.title} — 도판 확대`,
        alt: targetC.visual.diagramAlt || "",
      });
    });
  }

  // Smooth jump directly to exact concept anchor when opened from Wrong Note / Quiz / Search (REQ §8, §14)
  // NOTE: Keep focusConceptId intact so card-mode re-renders (category filter, pin toggle, image zoom back) stay on the active sub-concept!
  if (state.conceptNav.pendingJumpFocusId) {
    const focusId = state.conceptNav.pendingJumpFocusId;
    state.conceptNav.pendingJumpFocusId = null;
    requestAnimationFrame(() => {
      const el = document.getElementById(`concept-anchor-${focusId}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        el.classList.add("jump-highlight");
      }
    });
  }
}

// ---------------------------------------------------------------------------
// 3. QUIZ TAB (5 Core Features: 실전 모의고사 · 파트별 · 기출 · 오답노트 · 북마크) (REQ §12~§15)
// ---------------------------------------------------------------------------

function startRealisticMockExam(certId, eligibleQuestions) {
  const targetCount =
    certId === "kh-advanced"
      ? KH_MOCK_EXAM_CONFIG.totalQuestions
      : certId === "ca1-written"
      ? CA1_MOCK_EXAM_CONFIG.totalQuestions
      : Math.min(50, eligibleQuestions.length);
  const built = buildRealisticMockExam(eligibleQuestions, {
    examId: certId,
    targetCount,
  });
  if (!built.ok || built.questionIds.length === 0) {
    showToast(built.reason || "모의고사를 출제할 수 있는 문항이 부족합니다.");
    return;
  }
  if (built.supplements && built.supplements.length > 0) {
    const supDesc = built.supplements
      .map((s) => `${s.for_title} 부족→${s.from_title} +${s.count}`)
      .join(", ");
    showToast(`일부 영역 부족분 보충(${supDesc})으로 50문항을 출제했습니다.`);
  }
  startSession(built.questionIds, "실전 모의고사", {
    examId: certId,
    quizMode: "mock",
    shortLabel: "실전 모의고사",
    pointMap: built.pointMap,
    totalPoints: built.totalPoints,
    partCounts: built.partCounts,
    shortfalls: built.shortfalls,
    supplements: built.supplements,
  });
}

function renderWrongNoteSubview(activeCert, data) {
  const certId = activeCert.cert_id;
  const rows = data.wrongRows;
  const maskedIds = getMaskedActiveMockQuestionIds(state.snapshot);
  const circled = { A: "①", B: "②", C: "③", D: "④", E: "⑤" };

  els.main.innerHTML = `
    <div class="drill-bar">
      <button id="btn-wn-back" class="drill-back-btn" type="button">
        ${svgIcon("arrow-left", "ico-sm")}
        <span>퀴즈 메뉴</span>
      </button>
      <button id="btn-wn-retry-all" class="btn btn-primary btn-sm" type="button" ${
        rows.length === 0 ? "disabled" : ""
      }>오답 전체 다시 풀기</button>
    </div>

    <div class="section-heading" style="margin-top:4px;">오답노트 (${rows.length}문항)</div>

    ${
      rows.length === 0
        ? `
          <div class="card">
            <h3 class="card-title">등록된 오답이 없습니다</h3>
            <p class="helper-text" style="margin-bottom:0;">
              문제를 풀거나 실전 모의고사를 제출해 오답이 생기면 이곳에 자동으로 정리됩니다.
            </p>
          </div>
        `
        : rows
            .map(({ question: q, progress: p }) => {
              const isMasked = maskedIds.has(q.id);
              const canon = getCanonicalPartMeta(certId, q.unit_id, state.snapshot.unitMap.get(q.unit_id)?.title);
              const myAns = p.last_wrong_choice_id || p.last_selected_choice_id || null;
              const correctId = q.question_type === "mcq" ? q.answer?.correct_choice_id : q.answer?.model_answer;
              const isPinned = isQuestionInManualSummary(p);
              const isBookmarked = isQuestionBookmarked(p);
              const rawCids = [
                ...(Array.isArray(q.concept_ids) ? q.concept_ids : []),
                ...(Array.isArray(q.explanation?.concept_ids) ? q.explanation.concept_ids : []),
              ];
              const linkedCid = rawCids.find((cid) => data.catalog.conceptMap.has(cid)) || null;
              const cnotes = q.explanation?.choice_notes
                ? getOrderedChoicesForQuestion(q)
                    .map((c) => {
                      const nt = q.explanation.choice_notes[c.id];
                      if (!nt) return "";
                      const isAns = c.id === q.answer?.correct_choice_id;
                      return `<p style="margin:4px 0;font-size:0.84rem;"><strong>${escapeHtml(
                        circled[c.id] || c.id
                      )}${isAns ? " (정답)" : ""}:</strong> ${escapeHtml(nt)}</p>`;
                    })
                    .join("")
                : "";

              const isPastQ = q.source_type === "official_past";
              const srcBadge = isPastQ
                ? `<span class="source-pill-past">[공식 기출] 제${escapeHtml(q.past_exam?.exam_round || "-")}회 ${escapeHtml(q.past_exam?.question_number || "-")}번</span>`
                : `<span class="source-pill-self">[자체 제작]</span>`;
              return `
                <article id="wrong-note-card-${escapeHtml(q.id)}" class="wrong-note-card">
                  <div class="wrong-note-meta">
                    <span style="display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center;">
                      ${srcBadge}
                      ${!isMasked ? `<span class="quiz-tag">${escapeHtml(canon.title)}</span>` : ""}
                    </span>
                    <span class="summary-tag wrong">오답 ${Number(p.wrong_count || 1)}회</span>
                  </div>
                  <div style="font-weight:800;font-size:0.93rem;line-height:1.5;">${renderSafeUnderlineHtml(q.stem)}</div>
                  ${
                    isMasked
                      ? `<div class="banner warn" style="margin:8px 0 0;font-size:0.82rem;">진행 중인 실전 모의고사 출제 문항입니다. 모의고사 제출 후 정답과 해설이 공개됩니다.</div>`
                      : `
                        ${
                          q.stimulus_box
                            ? `<div class="stimulus-box" style="margin:8px 0;padding:10px 12px;font-size:0.86rem;">${renderSafeUnderlineHtml(
                                q.stimulus_box
                              )}</div>`
                            : ""
                        }
                        <div class="wrong-answer-compare">
                          <span class="answer-pill mine">내 선택: ${
                            myAns ? escapeHtml(circled[myAns] || myAns) : "미선택"
                          }</span>
                          <span class="answer-pill correct">실제 정답: ${escapeHtml(
                            circled[correctId] || correctId || "-"
                          )}</span>
                        </div>

                        <details class="exp-ladder-accordion" style="margin-top:8px;">
                          <summary>상세 · 선지별 해설 보기</summary>
                          <div class="exp-ladder-body">
                            ${
                              q.explanation?.core
                                ? `<p style="margin:0 0 8px;font-weight:600;">${escapeHtml(q.explanation.core)}</p>`
                                : ""
                            }
                            ${cnotes}
                            ${
                              q.explanation?.pitfalls
                                ? `<div class="pitfall-warm-box" style="margin-top:8px;margin-bottom:6px;"><strong>함정:</strong> ${escapeHtml(
                                    q.explanation.pitfalls
                                  )}</div>`
                                : ""
                            }
                            ${
                              q.explanation?.memory_tip
                                ? `<div class="memory-sage-box" style="margin-top:6px;"><strong>암기 팁:</strong> ${escapeHtml(
                                    q.explanation.memory_tip
                                  )}</div>`
                                : ""
                            }
                          </div>
                        </details>
                      `
                  }

                  <div class="card-action-bar">
                    ${
                      !isMasked
                        ? `<button class="btn btn-primary btn-xs" type="button" data-wn-retry-qid="${escapeHtml(q.id)}">다시 풀기</button>`
                        : ""
                    }
                    ${
                      linkedCid && !isMasked
                        ? `<button class="btn btn-secondary btn-xs" type="button" data-wn-concept="${escapeHtml(
                            linkedCid
                          )}" data-wn-qid="${escapeHtml(q.id)}">관련 개념 보기</button>`
                        : ""
                    }
                    <button class="btn btn-secondary btn-xs" type="button" data-wn-pin="${escapeHtml(q.id)}">
                      ${isPinned ? "요약 담김 ✓" : "암기 요약 담기"}
                    </button>
                    <button class="btn btn-secondary btn-xs" type="button" data-wn-bm="${escapeHtml(q.id)}">
                      ${isBookmarked ? "북마크됨 ★" : "북마크"}
                    </button>
                    <button class="btn btn-secondary btn-xs" type="button" data-wn-dismiss="${escapeHtml(q.id)}">목록 제거</button>
                  </div>
                </article>
              `;
            })
            .join("")
    }
  `;

  document.getElementById("btn-wn-back")?.addEventListener("click", () => {
    handleAndroidBackAction(false);
  });

  document.getElementById("btn-wn-retry-all")?.addEventListener("click", () => {
    startSession(
      rows.map((r) => r.question.id),
      "오답노트 다시 풀기",
      { examId: certId, quizMode: "instant", shortLabel: "오답노트" }
    );
  });

  for (const btn of els.main.querySelectorAll("[data-wn-retry-qid]")) {
    btn.addEventListener("click", () => {
      startSession([btn.dataset.wnRetryQid], "오답 다시 풀기", {
        examId: certId,
        quizMode: "instant",
        shortLabel: "오답 복습",
      });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-wn-concept]")) {
    btn.addEventListener("click", () => {
      openConceptDetailById(btn.dataset.wnConcept, {
        fromTab: "study",
        quizSubView: "wrong_note",
        scrollY: window.scrollY,
        anchorQid: btn.dataset.wnQid || null,
      });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-wn-pin]")) {
    btn.addEventListener("click", async () => {
      const q = rows.find((r) => r.question.id === btn.dataset.wnPin)?.question;
      if (!q) return;
      const next = await toggleQuestionSummaryPinAtomic(q);
      notifyDbChanged("pin_question");
      await refreshSnapshot();
      showToast(next ? "암기 요약본에 담았습니다." : "암기 요약본에서 제거했습니다.");
      const keepY = window.scrollY;
      render();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-wn-bm]")) {
    btn.addEventListener("click", async () => {
      const q = rows.find((r) => r.question.id === btn.dataset.wnBm)?.question;
      if (!q) return;
      const next = await toggleQuestionBookmarkAtomic(q);
      notifyDbChanged("bookmark");
      await refreshSnapshot();
      showToast(next ? "북마크에 저장했습니다." : "북마크를 해제했습니다.");
      const keepY = window.scrollY;
      render();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-wn-dismiss]")) {
    btn.addEventListener("click", async () => {
      const qid = btn.dataset.wnDismiss;
      await dismissWrongNoteAtomic(qid);
      notifyDbChanged("wrong_dismiss");
      await refreshSnapshot();
      showToast("오답노트 목록에서 제거했습니다. (풀이 이력·북마크·암기요약은 보존)");
      const keepY = window.scrollY;
      render();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }
}

function renderBookmarksSubview(activeCert, data) {
  const certId = activeCert.cert_id;
  const rows = data.bookmarkRows;
  const maskedIds = getMaskedActiveMockQuestionIds(state.snapshot);

  els.main.innerHTML = `
    <div class="drill-bar">
      <button id="btn-bm-back" class="drill-back-btn" type="button">
        ${svgIcon("arrow-left", "ico-sm")}
        <span>퀴즈 메뉴</span>
      </button>
      <button id="btn-bm-retry-all" class="btn btn-primary btn-sm" type="button" ${
        rows.length === 0 ? "disabled" : ""
      }>북마크 전체 풀기</button>
    </div>

    <div class="section-heading" style="margin-top:4px;">문제 북마크 (${rows.length}문항)</div>

    ${
      rows.length === 0
        ? `
          <div class="card">
            <h3 class="card-title">북마크한 문제가 없습니다</h3>
            <p class="helper-text" style="margin-bottom:0;">
              정답을 맞혔더라도 헷갈리거나 다시 풀고 싶은 문제는 풀이 화면 상단의 ★ 북마크 버튼으로 저장할 수 있습니다.
            </p>
          </div>
        `
        : rows
            .map(({ question: q, progress: p }) => {
              const isMasked = maskedIds.has(q.id);
              const canon = getCanonicalPartMeta(certId, q.unit_id, state.snapshot.unitMap.get(q.unit_id)?.title);
              const isPinned = isQuestionInManualSummary(p);
              const rawCids = [
                ...(Array.isArray(q.concept_ids) ? q.concept_ids : []),
                ...(Array.isArray(q.explanation?.concept_ids) ? q.explanation.concept_ids : []),
              ];
              const linkedCid = rawCids.find((cid) => data.catalog.conceptMap.has(cid)) || null;
              const isPastQ = q.source_type === "official_past";
              const srcBadge = isPastQ
                ? `<span class="source-pill-past">[공식 기출] 제${escapeHtml(q.past_exam?.exam_round || "-")}회 ${escapeHtml(q.past_exam?.question_number || "-")}번</span>`
                : `<span class="source-pill-self">[자체 제작]</span>`;
              return `
                <article id="bookmark-card-${escapeHtml(q.id)}" class="wrong-note-card">
                  <div class="wrong-note-meta">
                    <span style="display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center;">
                      ${srcBadge}
                      ${!isMasked ? `<span class="quiz-tag">${escapeHtml(canon.title)}</span>` : ""}
                    </span>
                    <span class="summary-tag question">북마크 ★</span>
                  </div>
                  <div style="font-weight:800;font-size:0.93rem;line-height:1.5;">${renderSafeUnderlineHtml(q.stem)}</div>
                  ${
                    isMasked
                      ? `<div class="banner warn" style="margin:8px 0 0;font-size:0.8rem;">진행 중인 실전 시험(모의고사·공식 기출) 출제 문항입니다.</div>`
                      : ""
                  }
                  <div class="card-action-bar">
                    ${
                      !isMasked
                        ? `<button class="btn btn-primary btn-xs" type="button" data-bm-solve-qid="${escapeHtml(q.id)}">다시 풀기</button>`
                        : ""
                    }
                    ${
                      linkedCid && !isMasked
                        ? `<button class="btn btn-secondary btn-xs" type="button" data-bm-concept="${escapeHtml(
                            linkedCid
                          )}" data-bm-qid="${escapeHtml(q.id)}">관련 개념 보기</button>`
                        : ""
                    }
                    <button class="btn btn-secondary btn-xs" type="button" data-bm-pin="${escapeHtml(q.id)}">
                      ${isPinned ? "요약 담김 ✓" : "암기 요약 담기"}
                    </button>
                    <button class="btn btn-secondary btn-xs" type="button" data-bm-remove="${escapeHtml(q.id)}">북마크 해제</button>
                  </div>
                </article>
              `;
            })
            .join("")
    }
  `;

  document.getElementById("btn-bm-back")?.addEventListener("click", () => {
    handleAndroidBackAction(false);
  });

  document.getElementById("btn-bm-retry-all")?.addEventListener("click", () => {
    startSession(
      rows.map((r) => r.question.id),
      "북마크 문제 풀이",
      { examId: certId, quizMode: "instant", shortLabel: "북마크 복습" }
    );
  });

  for (const btn of els.main.querySelectorAll("[data-bm-solve-qid]")) {
    btn.addEventListener("click", () => {
      startSession([btn.dataset.bmSolveQid], "북마크 문제 풀이", {
        examId: certId,
        quizMode: "instant",
        shortLabel: "북마크 복습",
      });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-bm-concept]")) {
    btn.addEventListener("click", () => {
      openConceptDetailById(btn.dataset.bmConcept, {
        fromTab: "study",
        quizSubView: "bookmarks",
        scrollY: window.scrollY,
        anchorQid: btn.dataset.bmQid || null,
      });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-bm-pin]")) {
    btn.addEventListener("click", async () => {
      const q = rows.find((r) => r.question.id === btn.dataset.bmPin)?.question;
      if (!q) return;
      const next = await toggleQuestionSummaryPinAtomic(q);
      notifyDbChanged("pin_question");
      await refreshSnapshot();
      showToast(next ? "암기 요약본에 담았습니다." : "암기 요약본에서 제거했습니다.");
      const keepY = window.scrollY;
      render();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-bm-remove]")) {
    btn.addEventListener("click", async () => {
      const q = rows.find((r) => r.question.id === btn.dataset.bmRemove)?.question;
      if (!q) return;
      await toggleQuestionBookmarkAtomic(q);
      notifyDbChanged("bookmark");
      await refreshSnapshot();
      showToast("북마크를 해제했습니다.");
      const keepY = window.scrollY;
      render();
      window.scrollTo({ top: keepY, behavior: "instant" });
    });
  }
}

function renderQuizHubView() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const locked = isExamLocked(certId);
  const data = getCertStudyData(certId);

  if (state.quizSubView === "wrong_note") {
    renderWrongNoteSubview(activeCert, data);
    return;
  }
  if (state.quizSubView === "bookmarks") {
    renderBookmarksSubview(activeCert, data);
    return;
  }

  const allEligible = data.eligible;
  const activeSession = state.snapshot.settings.active_session;
  const belongsToCert =
    activeSession && (!activeSession.exam_id || activeSession.exam_id === certId);
  const sessionHealth = belongsToCert
    ? inspectActiveSessionHealth(activeSession, allEligible)
    : { status: "none", missingCount: 0 };

  const selfOnlyEligible = allEligible.filter((q) => q.source_type !== "official_past");
  const officialPastCatalog = buildOfficialPastRoundCatalog(state.snapshot, certId);
  const pastRounds = groupPastQuestionsByRound(state.snapshot, certId);
  const pastCfg = EXAM_PAST_CONFIG[certId] || { enabled: false };

  // Dynamic source & round filter state for 과목별 문제풀이 (REQ §9-3)
  const sourceFilter = ["all", "self", "official_past"].includes(state.quizForm.sourceFilter)
    ? state.quizForm.sourceFilter
    : "all";
  const installedRoundNums = officialPastCatalog.map((r) => r.examRound);
  const validSelectedRounds = (Array.isArray(state.quizForm.selectedRounds) ? state.quizForm.selectedRounds : [])
    .map(Number)
    .filter((rn) => installedRoundNums.includes(rn));
  state.quizForm.selectedRounds = validSelectedRounds;

  const sourceScopedPool = filterSubjectQuizPool(allEligible, {
    examId: certId,
    sourceFilter,
    selectedRounds: sourceFilter === "self" ? [] : validSelectedRounds,
    selectedUnitId: "",
  });

  // Build canonical 9-part list sorted strictly by canonical order (REQ §7, §12 — NO chapter selector!)
  const unitMapAgg = new Map();
  const baseParts = certId === "kh-advanced" ? KH_CANONICAL_PARTS : certId === "ca1-written" ? CA1_CANONICAL_PARTS : [];
  for (const p of baseParts) {
    unitMapAgg.set(p.unit_id, {
      unit_id: p.unit_id,
      title: p.title,
      shortTitle: p.short_title,
      order: p.order,
      count: 0,
    });
  }
  for (const q of sourceScopedPool) {
    const uMeta = state.snapshot.unitMap.get(q.unit_id);
    const canon = getCanonicalPartMeta(certId, q.unit_id, uMeta?.title || q.unit_id, uMeta?.order ?? 99);
    if (!unitMapAgg.has(canon.unit_id)) {
      unitMapAgg.set(canon.unit_id, {
        unit_id: canon.unit_id,
        title: canon.title,
        shortTitle: canon.shortTitle,
        order: canon.order,
        count: 0,
      });
    }
    unitMapAgg.get(canon.unit_id).count++;
  }
  const unitList = Array.from(unitMapAgg.values()).sort((a, b) => a.order - b.order);

  const selectedUnitId = unitList.some((u) => u.unit_id === state.quizForm.partKey)
    ? state.quizForm.partKey
    : "";
  const selectedPartObj = unitList.find((u) => u.unit_id === selectedUnitId) || null;
  const finalPartPool = selectedUnitId
    ? sourceScopedPool.filter((q) => q.unit_id === selectedUnitId)
    : sourceScopedPool;

  const allSourceCount = filterSubjectQuizPool(allEligible, { examId: certId, sourceFilter: "all" }).length;
  const selfSourceCount = filterSubjectQuizPool(allEligible, { examId: certId, sourceFilter: "self" }).length;
  const pastSourceCount = filterSubjectQuizPool(allEligible, { examId: certId, sourceFilter: "official_past" }).length;

  const partCounts = [5, 10, 20, 999];
  const actualPartCount = Math.min(finalPartPool.length, state.quizForm.partCount || 10);

  // Existing Realistic Mock Exam strictly excludes official_past (R80-D28 §3-4)
  const validFiveMcqCount =
    certId === "kh-advanced" ? selfOnlyEligible.filter(isValidFiveChoiceMcq).length : selfOnlyEligible.length;
  const ca1SubjectShortages =
    certId === "ca1-written"
      ? CA1_CANONICAL_PARTS.map((p) => {
          const cnt = selfOnlyEligible.filter((q) => q.unit_id === p.unit_id && isValidFourChoiceMcq(q)).length;
          return { ...p, count: cnt, ok: cnt >= p.mock_quota };
        }).filter((s) => !s.ok)
      : [];
  const canStartRealisticMock =
    certId === "kh-advanced"
      ? validFiveMcqCount >= KH_MOCK_EXAM_CONFIG.totalQuestions
      : certId === "ca1-written"
      ? ca1SubjectShortages.length === 0
      : selfOnlyEligible.length > 0;
  const mockTargetCount =
    certId === "kh-advanced"
      ? KH_MOCK_EXAM_CONFIG.totalQuestions
      : certId === "ca1-written"
      ? CA1_MOCK_EXAM_CONFIG.totalQuestions
      : Math.min(50, selfOnlyEligible.length);
  const mockBadgeText =
    certId === "ca1-written"
      ? `${mockTargetCount}문항 · 3과목×20`
      : `${mockTargetCount}문항 · 100점`;
  const mockDescHtml =
    certId === "ca1-written"
      ? `대한상공회의소 공식 시험 기준에 따라 <strong>3개 과목 각 20문항(총 60문항 · 문항당 5점 · 과목당 100점)</strong>을 고정 출제합니다. 최종 제출 시 <strong>과목당 40점 미만 과락</strong>과 <strong>3과목 평균 60점 이상 합격</strong> 여부를 판정합니다.`
      : `자체 제작 문항을 기반으로 한능검 심화 <strong>추정 출제 비중 모델</strong>과 차등 배점(1·2·3점, 총 100점)을 적용해 <strong>50문항</strong>을 출제합니다. 공식 기출은 별도 회차별 풀이에서 응시할 수 있습니다.`;

  const validActivePastRound = officialPastCatalog.some(
    (r) => r.examRound === Number(state.quizForm.activePastRound)
  )
    ? Number(state.quizForm.activePastRound)
    : null;
  state.quizForm.activePastRound = validActivePastRound;

  const isRoundInProgress = (r) =>
    belongsToCert &&
    activeSession?.quiz_mode === "past_exam" &&
    activeSession?.mock_submitted !== true &&
    Number(activeSession?.exam_round) === r.examRound &&
    (sessionHealth.status === "ok" || sessionHealth.status === "partial");

  const renderSelectedPastRoundCardHtml = (selectedRoundNum) => {
    const r = officialPastCatalog.find((item) => item.examRound === selectedRoundNum);
    if (!r) {
      return `<p class="past-round-hint">위에서 풀고 싶은 회차를 누르면 해당 회차의 실전 시험 풀기 버튼이 표시됩니다.</p>`;
    }
    const isActiveRound = isRoundInProgress(r);
    const activeAnswered = isActiveRound
      ? Object.values(activeSession.mock_answers || {}).filter(Boolean).length
      : 0;
    const rec = r.record;
    const roundOfficialIdSet = new Set((r.officialQuestions || []).map((q) => q.id));
    const wrongIds = Array.isArray(rec?.latest_wrong_question_ids)
      ? rec.latest_wrong_question_ids.filter((id) => roundOfficialIdSet.has(id))
      : [];

    return `
      <div class="past-round-card past-round-detail-card ${isActiveRound ? "in-progress" : ""}">
        <div class="past-round-head">
          <div class="past-round-title">제${r.examRound}회 ${escapeHtml(activeCert.name)}</div>
          <span class="mode-badge">${r.canStartOfficialExam ? `${r.requiredCount}문항 · ${r.totalPoints}점` : `${r.officialCount}/${r.requiredCount}문항`}</span>
        </div>
        <div class="past-round-meta">
          ${r.examDate ? `시행일 ${escapeHtml(r.examDate)}` : "시행일 미기재"}${
            r.manualCount > 0 ? ` · 직접 등록 ${r.manualCount}문항 보존` : ""
          }
        </div>
        <div class="past-round-stats">
          ${
            isActiveRound
              ? `<span class="past-stat-pill progress">진행 중 ${activeAnswered} / ${r.requiredCount}</span>`
              : ""
          }
          ${
            rec
              ? `<span class="past-stat-pill grade">최고 ${rec.best_score}점${rec.best_grade ? ` · ${escapeHtml(rec.best_grade)}` : ""}</span>
                 <span class="past-stat-pill">최근 ${rec.latest_score}점 · ${rec.attempt_count}회 응시</span>`
              : `<span class="past-stat-pill">미응시</span>`
          }
        </div>
        ${
          !r.canStartOfficialExam && r.blockReason
            ? `<div class="banner warn" style="margin-bottom:8px;font-size:0.78rem;">${escapeHtml(r.blockReason)}</div>`
            : ""
        }
        <div class="past-round-actions">
          ${
            isActiveRound
              ? `<button class="btn btn-primary btn-sm" type="button" data-resume-past-round="${r.examRound}" ${locked ? "disabled" : ""}>이어서 풀기</button>`
              : ""
          }
          ${
            r.canStartOfficialExam
              ? `<button class="btn ${isActiveRound ? "btn-secondary" : "btn-primary"} btn-sm" type="button" data-start-official-round="${r.examRound}" ${locked ? "disabled" : ""}>${rec ? "다시 풀기" : "실전 시험 풀기"}</button>`
              : r.practiceQuestions.length > 0
              ? `<button class="btn btn-secondary btn-sm" type="button" data-solve-round="${r.examRound}" ${locked ? "disabled" : ""}>개별 연습 (${r.practiceQuestions.length}문항)</button>`
              : ""
          }
          ${
            wrongIds.length > 0
              ? `<button class="btn btn-secondary btn-sm" type="button" data-retry-round-wrong="${r.examRound}" ${locked ? "disabled" : ""}>회차 오답 다시 풀기 (${wrongIds.length})</button>`
              : ""
          }
        </div>
      </div>
    `;
  };

  const pastRoundCardsHtml = officialPastCatalog.length > 0
    ? `
      <div id="past-round-picker" class="past-round-picker" role="group" aria-label="공식 기출 회차 선택">
        ${officialPastCatalog
          .map((r) => {
            const isActiveRound = isRoundInProgress(r);
            const rec = r.record;
            const isSelected = validActivePastRound === r.examRound;
            const statusText = isActiveRound
              ? "진행 중"
              : rec
              ? `${rec.best_score}점`
              : "미응시";
            const statusClass = isActiveRound ? "is-progress" : rec ? "is-done" : "";
            return `
              <button
                class="past-round-pill ${isSelected ? "active" : ""} ${statusClass}"
                type="button"
                data-select-past-round="${r.examRound}"
                aria-pressed="${isSelected ? "true" : "false"}"
              >
                <span class="past-round-pill-num">제${r.examRound}회</span>
                <span class="past-round-pill-sub">${escapeHtml(statusText)}</span>
              </button>
            `;
          })
          .join("")}
      </div>
      <div id="past-round-detail-slot" class="past-round-detail-slot">
        ${renderSelectedPastRoundCardHtml(validActivePastRound)}
      </div>
    `
    : `<p class="helper-text" style="margin:6px 0 10px;">설치된 공식 기출 회차가 아직 없습니다. 설정에서 공식 기출 팩을 불러오거나 아래 버튼으로 직접 등록할 수 있습니다.</p>`;

  els.main.innerHTML = `
    ${renderSnapshotSyncErrorBannerHtml()}
    ${
      sessionHealth.status === "ok" || sessionHealth.status === "partial"
        ? `
          <div class="resume-card">
            <div class="resume-card-info">
              <div class="resume-card-eyebrow">진행 중인 퀴즈</div>
              <div class="resume-card-title">${escapeHtml(formatConciseSessionLabel(activeSession))}</div>
            </div>
            <button id="btn-hub-resume" class="btn btn-primary btn-sm" type="button">계속하기</button>
          </div>
        `
        : ""
    }

    <!-- Quick Subviews: 오답노트 & 문제 북마크 -->
    <div class="quiz-subnav-grid">
      <button id="btn-open-wrong-note" class="quiz-subnav-card" type="button">
        <span class="quiz-subnav-ico wrong" aria-hidden="true">${svgIcon("refresh")}</span>
        <span style="min-width:0;">
          <div style="font-weight:800;font-size:0.9rem;">오답노트</div>
          <div class="muted" style="font-size:0.76rem;">${data.wrongRows.length}문항</div>
        </span>
      </button>
      <button id="btn-open-bookmarks" class="quiz-subnav-card" type="button">
        <span class="quiz-subnav-ico bookmark" aria-hidden="true">${svgIcon("star-filled")}</span>
        <span style="min-width:0;">
          <div style="font-weight:800;font-size:0.9rem;">문제 북마크</div>
          <div class="muted" style="font-size:0.76rem;">${data.bookmarkRows.length}문항</div>
        </span>
      </button>
    </div>

    <!-- ① 과목별(파트별) 문제풀이 (문제 출처 + 기출 회차 + 9개 정식 파트 필터) -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">1. 과목별 문제풀이</h2>
        <span class="mode-badge">출제 가능 ${finalPartPool.length}문항</span>
      </div>
      <p class="helper-text">문제 출처(전체·자체 제작·공식 기출)와 학습 범위를 조합해 1문항씩 즉시 채점합니다.</p>

      <label class="field-label">문제 출처</label>
      <div class="chip-row" style="margin-bottom:8px;">
        <button class="chip ${sourceFilter === "all" ? "active" : ""}" type="button" data-source-filter="all">전체 (${allSourceCount})</button>
        <button class="chip ${sourceFilter === "self" ? "active" : ""}" type="button" data-source-filter="self">자체 제작 (${selfSourceCount})</button>
        <button class="chip ${sourceFilter === "official_past" ? "active" : ""}" type="button" data-source-filter="official_past">공식 기출 (${pastSourceCount})</button>
      </div>

      ${
        sourceFilter !== "self" && installedRoundNums.length > 0
          ? `
            <label class="field-label">기출 회차 필터 ${validSelectedRounds.length > 0 ? `(선택 ${validSelectedRounds.length}회)` : "(전체 회차)"}</label>
            <div class="chip-row" style="margin-bottom:8px;">
              <button class="chip ${validSelectedRounds.length === 0 ? "active" : ""}" type="button" data-round-filter="all">전체 회차</button>
              ${installedRoundNums
                .map(
                  (rn) =>
                    `<button class="chip ${validSelectedRounds.includes(rn) ? "active" : ""}" type="button" data-round-filter="${rn}">제${rn}회</button>`
                )
                .join("")}
            </div>
          `
          : ""
      }

      <label class="field-label" for="hub-part-sel">학습 범위 (파트 선택)</label>
      <select id="hub-part-sel" class="select-input">
        <option value="">전체 파트 (${sourceScopedPool.length}문항)</option>
        ${unitList
          .map(
            (u) =>
              `<option value="${escapeHtml(u.unit_id)}" ${
                selectedUnitId === u.unit_id ? "selected" : ""
              }>${escapeHtml(u.title)} (${u.count}문항)</option>`
          )
          .join("")}
      </select>

      <label class="field-label">문항 수 · 출제 순서</label>
      <div class="chip-row">
        ${partCounts
          .map(
            (n) =>
              `<button class="chip ${
                (state.quizForm.partCount || 10) === n ? "active" : ""
              }" type="button" data-part-cnt="${n}">${n === 999 ? "전체" : `${n}문항`}</button>`
          )
          .join("")}
        <button class="chip ${state.quizForm.partOrder === "random" ? "active" : ""}" type="button" data-part-order="random">랜덤</button>
        <button class="chip ${state.quizForm.partOrder === "sequential" ? "active" : ""}" type="button" data-part-order="sequential">순차</button>
      </div>

      ${
        actualPartCount === 0
          ? `<div class="banner warn" style="margin-bottom:8px;font-size:0.8rem;">선택한 출처·회차·파트 조합에 출제 가능한 문항이 0건입니다. 필터를 조정해 주세요.</div>`
          : ""
      }
      <button id="btn-start-part" class="btn btn-primary btn-block" type="button" ${
        locked || actualPartCount === 0 ? "disabled" : ""
      }>과목별 문제풀이 시작 (${actualPartCount}문항)</button>
    </section>

    <!-- ② 실전 모의고사 (자체 제작 문항 전용 · 타이머 없음) -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">2. 실전 모의고사 (자체 제작)</h2>
        <span class="mode-badge">${mockBadgeText}</span>
      </div>
      <p class="helper-text">${mockDescHtml}</p>
      ${
        !canStartRealisticMock && certId === "kh-advanced"
          ? `<div class="banner warn" style="margin-bottom:10px;font-size:0.82rem;">실전 모의고사는 자체 제작 유효 5지선다 50문항 이상이 필요합니다 (현재 ${validFiveMcqCount}문항).</div>`
          : !canStartRealisticMock && certId === "ca1-written"
          ? `<div class="banner warn" style="margin-bottom:10px;font-size:0.82rem;">컴활 1급 실전 모의고사는 3개 과목 각 20문항 이상이 필요합니다 (부족: ${escapeHtml(
              ca1SubjectShortages.map((s) => `${s.short_title} ${s.count}/20`).join(", ")
            )}).</div>`
          : ""
      }
      <button id="btn-start-mock" class="btn btn-primary btn-block" type="button" ${
        locked || !canStartRealisticMock ? "disabled" : ""
      }>실전 모의고사 시작 (${mockTargetCount}문항)</button>
    </section>

    <!-- ③ 공식 기출문제 (회차별 50문항 100점 실전 풀이) -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">3. 공식 기출문제 (회차별)</h2>
        <span class="mode-badge">${officialPastCatalog.length}개 회차 · ${pastSourceCount}문항</span>
      </div>
      <p class="helper-text">
        원하는 공식 회차를 선택해 실제 문항 번호·선지 순서·공식 배점(100점 만점)으로 일괄 채점합니다.
      </p>
      ${pastRoundCardsHtml}
      ${
        pastCfg.enabled
          ? `<button id="btn-hub-add-past" class="btn btn-secondary btn-block" type="button" style="margin-top:10px;">+ 공식 기출 직접 등록</button>`
          : ""
      }
    </section>
  `;

  bindSnapshotSyncRetryButton();

  document.getElementById("btn-hub-resume")?.addEventListener("click", () => {
    resumeActiveQuizFromLatest().catch(() => {});
  });

  document.getElementById("btn-open-wrong-note")?.addEventListener("click", () => {
    state.quizSubView = "wrong_note";
    pushSpaHistory();
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  document.getElementById("btn-open-bookmarks")?.addEventListener("click", () => {
    state.quizSubView = "bookmarks";
    pushSpaHistory();
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  document.getElementById("btn-start-mock")?.addEventListener("click", () => {
    startRealisticMockExam(certId, selfOnlyEligible);
  });

  document.getElementById("btn-hub-add-past")?.addEventListener("click", () => {
    openPastExamModal(certId, null);
  });

  const bindPastRoundDetailActions = (container) => {
    if (!container) return;
    for (const btn of container.querySelectorAll("[data-resume-past-round]")) {
      btn.addEventListener("click", () => {
        resumeActiveQuizFromLatest().catch(() => {});
      });
    }

    for (const btn of container.querySelectorAll("[data-start-official-round]")) {
      btn.addEventListener("click", () => {
        const rNum = Number(btn.dataset.startOfficialRound);
        const rObj = officialPastCatalog.find((r) => r.examRound === rNum);
        if (!rObj || !rObj.canStartOfficialExam) {
          showToast(rObj?.blockReason || "완전한 공식 기출 회차만 실전 시험으로 시작할 수 있습니다.");
          return;
        }
        startSession(
          rObj.officialQuestions.map((q) => q.id),
          `제${rNum}회 공식 기출`,
          {
            examId: certId,
            quizMode: "past_exam",
            examRound: rNum,
            examDate: rObj.examDate,
            attemptId: createSessionId(),
            pointMap: rObj.pointMap,
            totalPoints: rObj.totalPoints,
            shortLabel: `제${rNum}회 공식 기출`,
          }
        );
      });
    }

    for (const btn of container.querySelectorAll("[data-retry-round-wrong]")) {
      btn.addEventListener("click", () => {
        const rNum = Number(btn.dataset.retryRoundWrong);
        const rObj = officialPastCatalog.find((r) => r.examRound === rNum);
        const roundOfficialIdSet = new Set((rObj?.officialQuestions || []).map((q) => q.id));
        const wrongIds = (rObj?.record?.latest_wrong_question_ids || []).filter((id) =>
          roundOfficialIdSet.has(id)
        );
        if (wrongIds.length === 0) {
          showToast("다시 풀 수 있는 회차 오답 문항이 없습니다.");
          return;
        }
        startSession(wrongIds, `제${rNum}회 오답 다시 풀기`, {
          examId: certId,
          quizMode: "instant",
          shortLabel: `제${rNum}회 오답`,
        });
      });
    }

    for (const btn of container.querySelectorAll("[data-solve-round]")) {
      btn.addEventListener("click", () => {
        const rNum = Number(btn.dataset.solveRound);
        const rObj = officialPastCatalog.find((r) => r.examRound === rNum);
        const fallback = pastRounds.find((r) => r.examRound === rNum);
        const list = rObj?.practiceQuestions?.length ? rObj.practiceQuestions : fallback?.eligible || [];
        if (list.length === 0) return;
        startSession(
          list.map((q) => q.id),
          `제${rNum}회 기출 연습`,
          { examId: certId, quizMode: "instant", shortLabel: `제${rNum}회 기출` }
        );
      });
    }
  };

  bindPastRoundDetailActions(document.getElementById("past-round-detail-slot"));

  for (const btn of els.main.querySelectorAll("[data-select-past-round]")) {
    btn.addEventListener("click", () => {
      // In-place DOM update: select/toggle past round without full render or scroll jump (v1.7.5)
      const rNum = Number(btn.dataset.selectPastRound);
      state.quizForm.activePastRound = state.quizForm.activePastRound === rNum ? null : rNum;
      for (const pbtn of els.main.querySelectorAll("[data-select-past-round]")) {
        const isSel = Number(pbtn.dataset.selectPastRound) === state.quizForm.activePastRound;
        pbtn.classList.toggle("active", isSel);
        pbtn.setAttribute("aria-pressed", isSel ? "true" : "false");
      }
      const slot = document.getElementById("past-round-detail-slot");
      if (slot) {
        slot.innerHTML = renderSelectedPastRoundCardHtml(state.quizForm.activePastRound);
        bindPastRoundDetailActions(slot);
      }
    });
  }

  for (const btn of els.main.querySelectorAll("[data-source-filter]")) {
    btn.addEventListener("click", () => {
      state.quizForm.sourceFilter = btn.dataset.sourceFilter;
      render();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-round-filter]")) {
    btn.addEventListener("click", () => {
      const val = btn.dataset.roundFilter;
      if (val === "all") {
        state.quizForm.selectedRounds = [];
      } else {
        const rn = Number(val);
        const cur = new Set(state.quizForm.selectedRounds || []);
        if (cur.has(rn)) cur.delete(rn);
        else cur.add(rn);
        state.quizForm.selectedRounds = Array.from(cur).sort((a, b) => b - a);
      }
      render();
    });
  }

  document.getElementById("hub-part-sel")?.addEventListener("change", (e) => {
    state.quizForm.partKey = e.target.value;
    render();
  });

  for (const btn of els.main.querySelectorAll("[data-part-cnt]")) {
    btn.addEventListener("click", () => {
      state.quizForm.partCount = Number(btn.dataset.partCnt);
      render();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-part-order]")) {
    btn.addEventListener("click", () => {
      state.quizForm.partOrder = btn.dataset.partOrder;
      render();
    });
  }

  document.getElementById("btn-start-part")?.addEventListener("click", () => {
    let list = [...finalPartPool];
    if (state.quizForm.partOrder === "random") {
      // Shuffles ONLY question order — official past choices remain strictly fixed A~E (R80-D30 §5-2)
      list.sort(() => Math.random() - 0.5);
    }
    const ids = list.slice(0, actualPartCount).map((q) => q.id);
    const srcTag =
      sourceFilter === "official_past" ? "기출 " : sourceFilter === "self" ? "자체 " : "";
    const shortLabel = selectedPartObj ? `${srcTag}${selectedPartObj.shortTitle}` : `${srcTag}전 범위 연습`;
    startSession(ids, shortLabel, {
      examId: certId,
      quizMode: "instant",
      shortLabel,
    });
  });
}

// ---------------------------------------------------------------------------
// 3.5. QUIZ SOLVING ENGINE & VIEW (Zero Spoiler + No Timer + Bookmark + 4-Btn Dock)
// ---------------------------------------------------------------------------

function hasUnfinishedActiveSession() {
  const existing = state.snapshot?.settings?.active_session;
  if (!existing || !Array.isArray(existing.question_ids) || existing.question_ids.length === 0) {
    return false;
  }
  if (isBulkQuizMode(existing.quiz_mode) && existing.mock_submitted === true) {
    return false;
  }
  if (!isBulkQuizMode(existing.quiz_mode)) {
    const gradedCount = Object.keys(existing.results || {}).length;
    if (gradedCount >= existing.question_ids.length) return false;
  }
  return true;
}

function invalidateFinishConfirmModal() {
  state.pendingFinishTarget = null;
  state.pendingUngradedIndex = -1;
  if (els.quizFinishModal && !els.quizFinishModal.classList.contains("hidden")) {
    closeModal("quiz-finish-modal");
  }
}

/**
 * Authoritatively invalidates all pre-restore / pre-reset local quiz handles, pending modals,
 * and stale active_session snapshot cache so restored or reset DB state ALWAYS wins (Codex §166 #1, #2).
 */
function invalidateAllLocalQuizState(clearSnapshotSession = true) {
  clearSummaryPrintSheet("invalidate_quiz_state");
  const curGen = state.quizSync.getGeneration();
  state.quizSync.markAborted(curGen, "reset");
  state.quizSync.bumpGeneration();
  invalidateFinishConfirmModal();
  state.pendingNewSession = null;
  if (els.sessionConflictModal && !els.sessionConflictModal.classList.contains("hidden")) {
    closeModal("session-conflict-modal");
  }
  state.quiz = null;
  if (clearSnapshotSession && state.snapshot?.settings) {
    state.snapshot.settings.active_session = null;
  }
}

function renderSnapshotSyncErrorBannerHtml() {
  if (!state.snapshotSyncError) return "";
  return `
    <div class="banner warn" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
      <div style="min-width:0;flex:1 1 180px;font-size:0.83rem;">
        ${escapeHtml(state.snapshotSyncError)}
      </div>
      <button id="btn-retry-snapshot-refresh" class="btn btn-primary btn-xs" type="button">화면 다시 불러오기</button>
    </div>
  `;
}

function bindSnapshotSyncRetryButton() {
  document.getElementById("btn-retry-snapshot-refresh")?.addEventListener("click", async () => {
    const pendingRemote = state.crossTabSync.getPendingReason();
    if (pendingRemote) {
      await revalidateActiveView("cross_tab_retry", pendingRemote);
      return;
    }
    try {
      await refreshSnapshot();
      state.snapshotSyncError = null;
      showToast("최신 학습 상태를 불러왔습니다.");
      render();
    } catch (err) {
      showToast(`화면 조회에 다시 실패했습니다: ${err?.message || "저장소 오류"}`);
    }
  });
}

function openSessionConflictModalFor(existing, questionIds, modeLabel, options) {
  const savedAnsCount =
    isBulkQuizMode(existing.quiz_mode)
      ? Object.values(existing.mock_answers || {}).filter(Boolean).length
      : Object.keys(existing.results || {}).length +
        Object.values(existing.draft_choices || {}).filter(Boolean).length;
  state.pendingNewSession = {
    questionIds,
    modeLabel,
    options: {
      ...options,
      forceReplace: true,
      expectedExistingSessionId: existing.session_id,
      expectedExistingSessionVersion: existing.session_version ?? null,
    },
  };
  if (els.sessionConflictBody) {
    els.sessionConflictBody.innerHTML = `
      <p class="helper-text" style="margin-bottom:8px;">
        현재 진행 중인 퀴즈가 저장되어 있습니다. 새 퀴즈를 시작하면 기존 진행 상태와 미제출 답안이 교체됩니다.
      </p>
      <div class="banner warn" style="margin-bottom:0;font-size:0.84rem;">
        <strong>기존 진행:</strong> ${escapeHtml(formatConciseSessionLabel(existing))}<br/>
        <strong>기록된 선택/풀이:</strong> ${savedAnsCount}건
      </div>
    `;
  }
  openModal("session-conflict-modal");
}

async function startSession(questionIds, modeLabel = "퀴즈", options = {}) {
  if (!questionIds || questionIds.length === 0) {
    showToast("출제 가능한 문항이 없습니다.");
    return;
  }

  // Protect existing unfinished active_session from silent overwrite (Codex §150 #3, §156 #2)
  if (!options.forceReplace && hasUnfinishedActiveSession()) {
    openSessionConflictModalFor(state.snapshot.settings.active_session, questionIds, modeLabel, options);
    return;
  }

  const qMap = new Map(state.snapshot.questions.map((q) => [q.id, q]));
  const questionRevisions = {};
  const validIds = [];
  for (const qid of questionIds) {
    const q = qMap.get(qid);
    if (!q) continue;
    validIds.push(qid);
    questionRevisions[qid] = q.revision || 1;
  }
  if (validIds.length === 0) {
    showToast("출제 가능한 문항이 없습니다.");
    return;
  }

  const quizMode =
    options.quizMode === "past_exam"
      ? "past_exam"
      : options.quizMode === "mock"
      ? "mock"
      : "instant";
  const session = {
    session_id: createSessionId(),
    session_version: 1,
    mode_label: modeLabel,
    short_label: options.shortLabel || modeLabel,
    quiz_mode: quizMode,
    exam_id: options.examId ?? null,
    ...(quizMode === "past_exam"
      ? {
          exam_round: Number(options.examRound || 0) || null,
          exam_date: options.examDate || null,
          attempt_id: options.attemptId || createSessionId(),
        }
      : {}),
    question_ids: validIds,
    question_revisions: questionRevisions,
    point_map: options.pointMap || {},
    total_points: options.totalPoints || validIds.length * 2,
    part_counts: options.partCounts || {},
    shortfalls: options.shortfalls || [],
    supplements: options.supplements || [],
    current_index: 0,
    started_at: getKstIsoNow(),
    mock_answers: {},
    mock_submitted: false,
    mock_summary: null,
    draft_choice: null,
    draft_choices: {},
    results: {},
  };

  // Atomic start/replace check against live IndexedDB active_session (Codex §156 #2)
  const startRes = await startActiveSessionAtomic({
    nextSession: session,
    expectedExistingSessionId: options.forceReplace ? options.expectedExistingSessionId ?? null : null,
    expectedExistingSessionVersion: options.forceReplace ? options.expectedExistingSessionVersion ?? null : null,
  });

  if (startRes.status === "conflict") {
    await refreshSnapshot();
    showToast(startRes.reason || "다른 탭에서 퀴즈 진행 상태가 변경되어 다시 확인이 필요합니다.");
    const liveExisting = startRes.session || state.snapshot?.settings?.active_session || null;
    if (liveExisting && hasUnfinishedActiveSession()) {
      openSessionConflictModalFor(liveExisting, questionIds, modeLabel, {
        ...options,
        forceReplace: false,
      });
    } else {
      render();
    }
    return;
  }

  clearSummaryPrintSheet("session_start");
  state.snapshot.settings.active_session = structuredClone(startRes.session);
  notifyDbChanged("session_start");
  openQuizSession(startRes.session);
}

async function resumeActiveQuizFromLatest() {
  // Always read click-time live stored session (NEVER stale render-time closure; Codex §164 #1, §166 #2)
  try {
    await refreshSnapshot();
    state.snapshotSyncError = null;
  } catch {
    if (state.snapshotSyncError) {
      showToast("화면 조회에 실패해 최신 세션을 확인할 수 없습니다. '화면 다시 불러오기'를 눌러 주세요.");
      render();
      return;
    }
    // Fall back to latest in-memory snapshot if transient read fails during normal operation
  }
  const latestStored = state.snapshot?.settings?.active_session || null;
  if (!latestStored && !state.quiz?.saveError) {
    showToast("재개할 진행 중 퀴즈가 없습니다.");
    render();
    return;
  }
  openQuizSession(latestStored);
}

function openQuizSession(session, options = {}) {
  clearSummaryPrintSheet("session_open");
  if (!options.forceDiscardUnsaved && state.quiz?.session) {
    const resumeDecision = resolveQuizResumeTarget({
      localQuiz: state.quiz,
      storedSession: session,
      hasPendingSave: state.quizSync.hasPendingTasks(),
    });
    if (resumeDecision.mode === "preserve_unsaved_local") {
      invalidateFinishConfirmModal();
      if (state.quiz?.saveError) {
        showToast("미저장 답안을 유지했습니다. '다시 저장하기'로 저장하거나 '미저장 버리기'를 선택해 주세요.");
      }
      setTab("quiz");
      return;
    }
    if (resumeDecision.mode === "stored_superseded") {
      showToast(resumeDecision.reason);
      if (!resumeDecision.session) {
        state.quizSync.bumpGeneration();
        state.quiz = null;
        setTab("study");
        return;
      }
      session = resumeDecision.session;
    } else if (resumeDecision.mode === "open_stored" && resumeDecision.session) {
      session = resumeDecision.session;
    }
  }
  if (!session) {
    state.quizSync.bumpGeneration();
    state.quiz = null;
    setTab("study");
    return;
  }

  invalidateFinishConfirmModal();
  const pinnedGen = state.quizSync.bumpGeneration();
  const hadLegacyDraft =
    typeof session?.draft_choice === "string" && session.draft_choice.trim().length > 0;
  const normalized = normalizeQuizSessionDrafts(structuredClone(session));
  const idx = normalized.current_index;
  const prevRes = normalized.results?.[idx] || null;
  const mockDraft = isBulkQuizMode(normalized.quiz_mode) ? normalized.mock_answers?.[idx] || null : null;
  const instantDraft = !isBulkQuizMode(normalized.quiz_mode) ? normalized.draft_choices?.[idx] || null : null;

  state.quiz = {
    session: normalized,
    syncGen: pinnedGen,
    selectedChoice: prevRes?.selectedChoiceId || mockDraft || instantDraft || null,
    struckChoices: new Set(),
    revealed: Boolean(prevRes),
    checkedKeywords: new Set(),
    busy: false,
    saveError: null,
  };

  // Persist one-time legacy draft_choice migration through generation-pinned queue (Codex §152 #1, §156 #3, §158 #1, §160 #2)
  if (hadLegacyDraft) {
    const pinnedRef = normalized;
    state.quizSync.enqueue(pinnedGen, async () => {
      if (!state.quiz || state.quiz.session !== pinnedRef || state.quizSync.isAborted(pinnedGen)) {
        return { ok: false, status: "stale" };
      }
      try {
        const res = await saveActiveSessionAtomic({
          expectedSessionId: pinnedRef.session_id,
          expectedSessionVersion: pinnedRef.session_version ?? null,
          nextSession: { ...pinnedRef, draft_choice: null },
        });
        if (res.status === "conflict") {
          state.quizSync.markAborted(pinnedGen, "conflict");
          await handleSessionSyncConflict(res);
          return { ok: false, status: "conflict", res };
        }
        if (
          res.status === "saved" &&
          state.quiz &&
          state.quiz.session === pinnedRef &&
          !state.quizSync.isAborted(pinnedGen)
        ) {
          pinnedRef.session_version = res.session.session_version;
          pinnedRef.draft_choice = null;
          state.quiz.saveError = null;
          state.snapshot.settings.active_session = structuredClone(res.session);
          notifyDbChanged("session_update");
          return { ok: true, status: "saved", session: res.session };
        }
        return { ok: false, status: "stale" };
      } catch (err) {
        handleTransientQuizSaveError(pinnedGen, pinnedRef, err);
        return { ok: false, status: "error", error: err };
      }
    });
  }
  setTab("quiz");
}

function getCurrentQuestionWithGuard() {
  if (!state.quiz) return null;
  const { session } = state.quiz;
  const qid = session.question_ids[session.current_index];
  const pinnedRevision = session.question_revisions?.[qid];
  const question = state.snapshot.questions.find((q) => q.id === qid) || null;
  const progress = question ? state.snapshot.progressMap.get(question.id) || null : null;

  if (!Number.isInteger(pinnedRevision) || pinnedRevision < 1) {
    if (state.snapshot?.settings?.active_session?.session_id === session.session_id) {
      clearActiveSessionAtomic({
        expectedSessionId: session.session_id,
        expectedSessionVersion: session.session_version ?? null,
      })
        .then((res) => {
          if (res.status === "cleared") {
            state.snapshot.settings.active_session = null;
          }
        })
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
        reason: "세션 판번호가 유효하지 않아 안전하게 초기화했습니다.",
      },
    };
  }

  if (question && Number(question.revision || 1) !== Number(pinnedRevision)) {
    return {
      qid,
      question,
      progress,
      pinnedRevision,
      guard: {
        eligible: false,
        code: "REVISION_MISMATCH",
        reason: `문항 판이 변경되었습니다(rev.${pinnedRevision} ≠ rev.${question.revision}).`,
      },
    };
  }

  const pack = question ? state.snapshot.packMap?.get(question._pack_id) : null;
  const guard = !question
    ? { eligible: false, code: "QUESTION_MISSING", reason: "문항을 찾을 수 없습니다." }
    : evaluateQuestionEligibility(question, pack, {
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

async function handleSessionSyncConflict(conflictRes) {
  invalidateFinishConfirmModal();
  state.quizSync.bumpGeneration();
  showToast(conflictRes?.reason || "다른 탭에서 퀴즈 상태가 변경되어 최신 상태로 복귀했습니다.");
  await refreshSnapshot();
  const latest = state.snapshot?.settings?.active_session || null;

  // Never hijack user back to Quiz tab if they already moved to Home/Settings (Codex §158 #2)
  if (state.tab !== "quiz") {
    state.quiz = null;
    render();
    return;
  }

  if (
    latest &&
    state.quiz?.session?.session_id &&
    latest.session_id === state.quiz.session.session_id
  ) {
    openQuizSession(latest);
    return;
  }
  state.quiz = null;
  setTab("study");
}

function handleTransientQuizSaveError(pinnedGen, pinnedRef, err) {
  state.quizSync.markAborted(pinnedGen, "error", err);
  invalidateFinishConfirmModal();
  if (state.quiz && state.quiz.session === pinnedRef) {
    state.quiz.saveError =
      err?.message || "임시 저장 중 오류가 발생했습니다. 선택한 답안이 아직 저장되지 않았습니다.";
    showToast("임시 저장 실패: 상단 '다시 저장하기'로 저장 상태를 복구해 주세요.");
    if (state.tab === "quiz") render();
  }
}

async function handleRetryQuizSave() {
  if (!state.quiz || state.quiz.busy) return;
  const pinnedRef = state.quiz.session;
  state.quiz.busy = true;
  render();
  try {
    const rec = await recoverQuizSaveFromTransientError({
      syncController: state.quizSync,
      localSession: pinnedRef,
      loadStoredSession: async () => {
        await refreshSnapshot();
        return state.snapshot?.settings?.active_session || null;
      },
      saveSession: saveActiveSessionAtomic,
    });
    if (rec.status === "conflict") {
      state.quiz.busy = false;
      await handleSessionSyncConflict(rec);
      return;
    }
    if (rec.status === "load_error") {
      if (state.quiz && state.quiz.session === pinnedRef) {
        state.quiz.saveError =
          rec.error?.message || "저장소 상태 조회에 실패했습니다. 다시 저장하기를 눌러 재시도해 주세요.";
        showToast("저장소 조회에 실패했습니다. 미저장 상태를 유지합니다.");
      }
      return;
    }
    if (rec.status === "saved" && state.quiz && state.quiz.session === pinnedRef) {
      pinnedRef.session_version = rec.session.session_version;
      pinnedRef.draft_choice = null;
      state.quiz.syncGen = rec.freshGen;
      state.quiz.saveError = null;
      state.snapshot.settings.active_session = structuredClone(rec.session);
      notifyDbChanged("session_update");
      showToast("임시 저장이 복구되었습니다. 이어서 풀이하거나 채점할 수 있습니다.");
      return;
    }
    if (state.quiz && state.quiz.session === pinnedRef) {
      state.quiz.saveError =
        rec.error?.message || "저장에 다시 실패했습니다. 저장 공간을 확인한 뒤 다시 시도해 주세요.";
      showToast("재저장에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    }
  } catch (err) {
    if (state.quiz && state.quiz.session === pinnedRef) {
      state.quiz.saveError =
        err?.message || "재저장 처리 중 오류가 발생했습니다. 다시 시도해 주세요.";
      showToast("재저장 중 오류가 발생했습니다. 미저장 상태를 유지합니다.");
    }
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
    }
    flushDeferredCrossTabSyncIfNeeded();
  }
}

async function handleDiscardUnsavedQuiz() {
  if (!state.quiz || state.quiz.busy) return;
  state.quiz.busy = true;
  render();
  try {
    await refreshSnapshot();
    const stored = state.snapshot?.settings?.active_session || null;
    state.quiz.busy = false;
    if (stored) {
      showToast("미저장 변경을 버리고 마지막 저장본을 불러왔습니다.");
      openQuizSession(stored, { forceDiscardUnsaved: true });
    } else {
      state.quizSync.bumpGeneration();
      state.quiz = null;
      showToast("미저장 상태를 정리했습니다.");
      setTab("study");
    }
  } catch (err) {
    if (state.quiz) {
      state.quiz.busy = false;
      showToast(`저장본을 불러오지 못했습니다: ${err?.message || "저장소 오류"}`);
      render();
    }
  } finally {
    flushDeferredCrossTabSyncIfNeeded();
  }
}

async function persistActiveQuizSession() {
  if (!state.quiz) return { ok: true, status: "noop" };
  const pinnedRef = state.quiz.session;
  const pinnedGen = state.quizSync.getGeneration();
  if (state.quiz.saveError || state.quizSync.hasSaveError(pinnedGen)) {
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 저장을 복구해 주세요.");
    return { ok: false, status: "error" };
  }
  return state.quizSync.enqueue(pinnedGen, async () => {
    if (!state.quiz || state.quiz.session !== pinnedRef || state.quizSync.isAborted(pinnedGen)) {
      return { ok: false, status: "stale" };
    }
    try {
      // Always read the LATEST in-memory fields on the same pinned session object
      const res = await saveActiveSessionAtomic({
        expectedSessionId: pinnedRef.session_id,
        expectedSessionVersion: pinnedRef.session_version ?? null,
        nextSession: { ...pinnedRef, draft_choice: null },
      });
      if (res.status === "conflict") {
        state.quizSync.markAborted(pinnedGen, "conflict");
        await handleSessionSyncConflict(res);
        return { ok: false, status: "conflict", res };
      }
      if (
        res.status === "saved" &&
        state.quiz &&
        state.quiz.session === pinnedRef &&
        !state.quizSync.isAborted(pinnedGen)
      ) {
        pinnedRef.session_version = res.session.session_version;
        pinnedRef.draft_choice = null;
        state.quiz.saveError = null;
        state.snapshot.settings.active_session = structuredClone(res.session);
        notifyDbChanged("session_update");
        return { ok: true, status: "saved", session: res.session };
      }
      return { ok: false, status: "stale" };
    } catch (err) {
      handleTransientQuizSaveError(pinnedGen, pinnedRef, err);
      return { ok: false, status: "error", error: err };
    }
  });
}

async function handleSubmitInstantAnswer(result, gradingMode, selectedChoiceId = null) {
  if (!state.quiz || state.quiz.busy) return;
  if (state.quiz.saveError || state.quizSync.hasSaveError()) {
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구한 뒤 채점해 주세요.");
    return;
  }
  // Lock ALL new inputs/navigation/submits IMMEDIATELY BEFORE draining save queue (Codex §160 #1)
  const pinnedRef = state.quiz.session;
  const pinnedGen = state.quizSync.getGeneration();
  const pinnedIdx = pinnedRef.current_index;
  const pinnedQid = pinnedRef.question_ids[pinnedIdx];

  state.quiz.busy = true;
  render();

  try {
    const flush = await state.quizSync.flushFor(pinnedGen);
    if (
      !flush.ok ||
      !state.quiz ||
      state.quiz.session !== pinnedRef ||
      state.quizSync.getGeneration() !== pinnedGen ||
      state.quiz.session.current_index !== pinnedIdx ||
      state.quiz.session.question_ids[pinnedIdx] !== pinnedQid
    ) {
      if (flush.status === "error") {
        showToast("임시 저장 오류가 발생해 채점을 중단했습니다. '다시 저장하기' 후 재시도해 주세요.");
      }
      return;
    }

    if (gradingMode === "auto_mcq" && selectedChoiceId !== state.quiz.selectedChoice) {
      return;
    }

    const ctx = getCurrentQuestionWithGuard();
    if (!ctx || !ctx.question || ctx.question.id !== pinnedQid) return;

    const idx = pinnedIdx;
    const pinnedRevision = pinnedRef.question_revisions?.[ctx.question.id] || 1;
    const nextDrafts = { ...(pinnedRef.draft_choices || {}) };
    delete nextDrafts[idx];
    const candidateSession = {
      ...pinnedRef,
      draft_choice: null,
      draft_choices: nextDrafts,
      results: {
        ...pinnedRef.results,
        [idx]: { result, selectedChoiceId, gradingMode, revision: pinnedRevision },
      },
    };

    const res = await recordSubmissionAtomic({
      sessionId: pinnedRef.session_id,
      expectedSessionVersion: pinnedRef.session_version ?? null,
      itemIndex: idx,
      questionId: ctx.question.id,
      expectedRevision: pinnedRevision,
      result,
      gradingMode,
      selectedChoiceId,
      activeSessionUpdate: candidateSession,
    });

    if (res.status === "conflict") {
      state.quiz.busy = false;
      await handleSessionSyncConflict(res);
      return;
    } else if (res.status === "invalid_session") {
      state.quizSync.bumpGeneration();
      state.quiz = null;
      await refreshSnapshot();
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
    } else if (res.status === "revision_mismatch" || res.status === "blocked") {
      showToast(`제출 차단: ${res.guard.reason}`);
      await refreshSnapshot();
      return;
    } else if (res.status === "saved") {
      state.quiz.session = res.session || candidateSession;
      state.quiz.syncGen = state.quizSync.bumpGeneration();
      state.quiz.saveError = null;
      state.quiz.selectedChoice = res.log.selected_choice_id;
      state.quiz.revealed = true;
      notifyDbChanged("submission");
    }

    await refreshSnapshot();
  } catch (err) {
    showToast(`저장 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
    }
    flushDeferredCrossTabSyncIfNeeded();
  }
}

async function handleBulkMockSubmit() {
  if (!state.quiz || state.quiz.busy) return;
  if (state.quiz.saveError || state.quizSync.hasSaveError()) {
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구한 뒤 제출해 주세요.");
    return;
  }
  // Lock ALL new inputs/navigation IMMEDIATELY BEFORE draining save queue (Codex §160 #1)
  const pinnedRef = state.quiz.session;
  const pinnedGen = state.quizSync.getGeneration();
  if (!isBulkQuizMode(pinnedRef.quiz_mode) || pinnedRef.mock_submitted) return;

  state.quiz.busy = true;
  render();

  try {
    const flush = await state.quizSync.flushFor(pinnedGen);
    if (
      !flush.ok ||
      !state.quiz ||
      state.quiz.session !== pinnedRef ||
      state.quizSync.getGeneration() !== pinnedGen
    ) {
      if (flush.status === "error") {
        showToast("임시 저장 오류가 발생해 일괄 채점을 중단했습니다. '다시 저장하기' 후 재시도해 주세요.");
      }
      return;
    }

    const sess = pinnedRef;
    const total = sess.question_ids.length;
    const answeredCount = Object.values(sess.mock_answers || {}).filter(Boolean).length;
    if (answeredCount < total) {
      const ok = confirm(
        `총 ${total}문항 중 ${answeredCount}문항만 선택했습니다. 미응답 ${total - answeredCount}문항은 오답 처리됩니다. 지금 일괄 채점할까요?`
      );
      if (!ok) return;
      if (!state.quiz || state.quiz.session !== pinnedRef || state.quizSync.getGeneration() !== pinnedGen) {
        return;
      }
    }

    const updatedSession = {
      ...sess,
      draft_choice: null,
      mock_submitted: true,
    };
    const graded = await recordMockSubmissionBulkAtomic({
      sessionId: sess.session_id,
      expectedSessionVersion: sess.session_version ?? null,
      questionIds: sess.question_ids,
      questionRevisions: sess.question_revisions,
      pointMap: sess.point_map || {},
      examId: sess.exam_id || "kh-advanced",
      quizMode: sess.quiz_mode || "mock",
      examRound: sess.exam_round ?? null,
      examDate: sess.exam_date ?? null,
      attemptId: sess.attempt_id ?? null,
      mockAnswers: sess.mock_answers || {},
      activeSessionUpdate: updatedSession,
    });

    if (graded.status === "blocked") {
      showToast(`채점 중단 (${graded.code}): ${graded.reason}`);
      await refreshSnapshot();
      return;
    }

    if (graded.status === "conflict") {
      state.quiz.busy = false;
      await handleSessionSyncConflict(graded);
      return;
    }

    if (graded.status === "duplicate" && graded.hasCompletedSession && graded.session) {
      state.quiz.session = structuredClone(graded.session);
      state.quiz.syncGen = state.quizSync.bumpGeneration();
      state.quiz.saveError = null;
      await refreshSnapshot();
      const curIdx = state.quiz.session.current_index;
      const curRes = state.quiz.session.results?.[curIdx];
      state.quiz.selectedChoice = curRes?.selectedChoiceId || null;
      state.quiz.revealed = true;
      showToast("이미 채점 완료된 모의고사입니다. 기존 채점 결과를 유지했습니다.");
      return;
    }

    // Committed atomically by recordMockSubmissionBulkAtomic — no redundant post-commit write (Codex §152 #4)
    clearSummaryPrintSheet("mock_submit");
    state.quiz.session = structuredClone(graded.session);
    state.quiz.syncGen = state.quizSync.bumpGeneration();
    state.quiz.saveError = null;
    notifyDbChanged("mock_submit");
    await refreshSnapshot();

    const curIdx = state.quiz.session.current_index;
    const curRes = state.quiz.session.results?.[curIdx];
    state.quiz.selectedChoice = curRes?.selectedChoiceId || null;
    state.quiz.revealed = true;
    showToast(
      `채점 완료: ${graded.score}/${graded.maxPoints}점${graded.grade ? ` (${graded.grade})` : ""}`
    );
  } catch (err) {
    showToast(`일괄 채점 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
    flushDeferredCrossTabSyncIfNeeded();
  }
}

async function finishQuizSessionNow(message = "퀴즈를 완료했습니다.", pinnedTarget = null) {
  if (state.quiz?.busy) return;
  const isBlockedAbandon = pinnedTarget?.mode === "blocked_abandon";
  const pinnedRef = pinnedTarget?.sessionRef || state.quiz?.session || null;
  const pinnedGen = pinnedTarget?.syncGen ?? state.quizSync.getGeneration();
  const pinnedId = pinnedTarget?.sessionId || pinnedRef?.session_id || null;

  if (!pinnedRef || !pinnedId) {
    // Never blindly delete active_session when no target session exists; guard refreshSnapshot error too (Codex §156 #2, §164 #2)
    invalidateFinishConfirmModal();
    clearSummaryPrintSheet("session_finish");
    state.quiz = null;
    try {
      await refreshSnapshot();
      showToast(message);
    } catch {
      showToast(`${message} (화면 새로고침 일시 오류 — 다음 화면에서 자동 동기화됩니다.)`);
    }
    setTab("study");
    return;
  }

  if (!isBlockedAbandon && (state.quiz?.saveError || state.quizSync.hasSaveError(pinnedGen))) {
    invalidateFinishConfirmModal();
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구한 뒤 종료해 주세요.");
    return;
  }

  // Lock inputs IMMEDIATELY BEFORE draining save queue (Codex §160 #1)
  if (state.quiz) {
    state.quiz.busy = true;
    render();
  }

  try {
    if (isBlockedAbandon && (state.quiz?.saveError || state.quizSync.hasSaveError(pinnedGen))) {
      state.quizSync.markAborted(pinnedGen, "blocked_abandon");
      await state.quizSync.flushFor(pinnedGen);
    } else {
      const flush = await state.quizSync.flushFor(pinnedGen);
      if (
        !flush.ok ||
        !state.quiz ||
        state.quiz.session !== pinnedRef ||
        state.quiz.session.session_id !== pinnedId ||
        state.quizSync.getGeneration() !== pinnedGen
      ) {
        invalidateFinishConfirmModal();
        if (flush.status === "error") {
          showToast("임시 저장 오류가 발생해 종료를 취소했습니다. '다시 저장하기' 후 재시도해 주세요.");
        }
        return;
      }
    }

    let clearRes;
    try {
      clearRes = await clearActiveSessionAtomic({
        expectedSessionId: pinnedRef.session_id,
        expectedSessionVersion: pinnedRef.session_version ?? null,
      });
    } catch (delErr) {
      invalidateFinishConfirmModal();
      showToast(`퀴즈 종료 저장에 실패했습니다(${delErr?.message || "저장소 오류"}). 다시 시도해 주세요.`);
      return;
    }

    if (clearRes.status === "conflict") {
      if (state.quiz) state.quiz.busy = false;
      await handleSessionSyncConflict(clearRes);
      return;
    }

    // Deletion succeeded -> mark session cleared IMMEDIATELY before post-delete UI refresh (Codex §162 #2)
    state.quizSync.bumpGeneration();
    invalidateFinishConfirmModal();
    clearSummaryPrintSheet("session_finish");
    state.snapshot.settings.active_session = null;
    state.quiz = null;
    notifyDbChanged("session_finish");

    try {
      await refreshSnapshot();
      showToast(message);
    } catch {
      showToast(`${message} (화면 새로고침 일시 오류 — 세션은 정상 종료되었습니다.)`);
    }
    setTab("study");
  } catch (err) {
    invalidateFinishConfirmModal();
    showToast(`퀴즈 종료 중 오류가 발생했습니다: ${err?.message || "저장소 오류"}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
    }
    flushDeferredCrossTabSyncIfNeeded();
  }
}

function exitBlockedQuizPreservingProgress() {
  if (!state.quiz || state.quiz.busy) return;
  invalidateFinishConfirmModal();
  const isSubmittedMock =
    isBulkQuizMode(state.quiz.session?.quiz_mode) && state.quiz.session?.mock_submitted === true;
  if (!isSubmittedMock && !state.quiz.saveError && !state.quizSync.hasSaveError() && !state.quizSync.hasPendingTasks()) {
    const storedSnap = state.snapshot?.settings?.active_session || null;
    const localSess = state.quiz.session;
    const alreadySynced =
      storedSnap &&
      storedSnap.session_id === localSess.session_id &&
      Number(storedSnap.current_index || 0) === Number(localSess.current_index || 0) &&
      JSON.stringify(storedSnap.draft_choices || {}) === JSON.stringify(localSess.draft_choices || {}) &&
      JSON.stringify(storedSnap.mock_answers || {}) === JSON.stringify(localSess.mock_answers || {});
    if (!alreadySynced) {
      persistActiveQuizSession().catch(() => {});
    }
  }
  showToast("진행 상태와 답안을 보존하고 퀴즈 목록으로 돌아왔습니다.");
  setTab("study");
}

function openBlockedQuizExitFlow(guard = null) {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  if (isBulkQuizMode(sess.quiz_mode) && sess.mock_submitted) {
    finishQuizSessionNow("퀴즈를 종료했습니다.");
    return;
  }

  const isPendingMock = isBulkQuizMode(sess.quiz_mode) && !sess.mock_submitted;
  const savedCount = isPendingMock
    ? Object.values(sess.mock_answers || {}).filter(Boolean).length
    : Object.keys(sess.results || {}).length +
      Object.values(sess.draft_choices || {}).filter(Boolean).length;
  const codeText = guard?.code || "BLOCKED";
  const reasonText = guard?.reason || "문항을 불러올 수 없거나 출제 기준이 변경되었습니다.";

  state.pendingUngradedIndex = -1;
  state.pendingFinishTarget = {
    mode: "blocked_abandon",
    sessionRef: sess,
    sessionId: sess.session_id,
    syncGen: state.quizSync.getGeneration(),
    guardCode: codeText,
  };

  if (els.quizFinishModalTitle) {
    els.quizFinishModalTitle.textContent = isPendingMock
      ? "출제 차단 · 모의고사 포기 확인"
      : "출제 차단 · 퀴즈 포기 확인";
  }
  if (els.quizFinishBody) {
    els.quizFinishBody.innerHTML = `
      <p class="helper-text" style="margin-bottom:8px;">
        현재 문항이 <strong>출제 차단 (${escapeHtml(codeText)})</strong> 상태여서 일괄 채점·제출을 진행할 수 없습니다.
      </p>
      <div class="banner warn" style="margin-bottom:0;font-size:0.84rem;">
        <strong>사유:</strong> ${escapeHtml(reasonText)}<br/>
        <strong>현재 저장된 선택/풀이:</strong> ${savedCount}건<br/>
        <strong>포기·종료 시:</strong> 채점·제출 없이 현재 진행 세션만 종료하며 채점 기록이나 오답노트에 추가되지 않습니다.<br/>
        답안을 유지한 채 나중에 이어서 확인하려면 <strong>'진행 상태 보존하고 돌아가기'</strong> 또는 <strong>'취소'</strong>를 선택하세요.
      </div>
    `;
  }
  if (els.btnFinishGotoUngraded) {
    els.btnFinishGotoUngraded.textContent = "진행 상태 보존하고 돌아가기";
  }
  if (els.btnFinishForceEnd) {
    els.btnFinishForceEnd.textContent = isPendingMock
      ? "진행 포기하고 모의고사 종료 (채점 없음)"
      : "진행 포기하고 퀴즈 종료 (채점 없음)";
  }
  openModal("quiz-finish-modal");
}

async function moveQuizIndex(delta) {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  const isSubmittedMock = isBulkQuizMode(sess.quiz_mode) && sess.mock_submitted;
  if (!isSubmittedMock && (state.quiz.saveError || state.quizSync.hasSaveError())) {
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구한 뒤 이동해 주세요.");
    return;
  }
  const nextIdx = sess.current_index + delta;
  if (nextIdx < 0) return;

  if (nextIdx >= sess.question_ids.length) {
    const curCtx = getCurrentQuestionWithGuard();
    const currentBlocked = !curCtx || !curCtx.guard?.eligible || !curCtx.question;
    const boundaryAction = resolveQuizNextBoundaryAction({
      quizMode: sess.quiz_mode,
      mockSubmitted: Boolean(sess.mock_submitted),
      currentBlocked,
    });
    if (boundaryAction === "blocked_exit") {
      openBlockedQuizExitFlow(curCtx?.guard || null);
      return;
    }
    if (boundaryAction === "bulk_mock_submit") {
      await handleBulkMockSubmit();
      return;
    }
    // Guard instant practice completion when ungraded questions remain (Codex §152 #2, §158 #1)
    if (boundaryAction === "instant_finish_check") {
      const info = getInstantSessionUngradedInfo(sess);
      if (info.ungradedCount > 0) {
        state.pendingUngradedIndex = info.firstUngradedIndex;
        state.pendingFinishTarget = {
          mode: "instant_ungraded",
          sessionRef: sess,
          sessionId: sess.session_id,
          syncGen: state.quizSync.getGeneration(),
        };
        const previewNums = info.ungradedIndices
          .slice(0, 8)
          .map((i) => `${i + 1}번`)
          .join(", ");
        const extraNums = info.ungradedIndices.length > 8 ? ` 외 ${info.ungradedIndices.length - 8}건` : "";
        if (els.quizFinishModalTitle) {
          els.quizFinishModalTitle.textContent = "미채점 문항이 남아 있습니다";
        }
        if (els.quizFinishBody) {
          els.quizFinishBody.innerHTML = `
            <p class="helper-text" style="margin-bottom:8px;">
              총 <strong>${info.total}문항</strong> 중 <strong>${info.gradedCount}문항</strong>만 채점되었고,
              <strong>${info.ungradedCount}문항</strong>이 아직 미채점 상태입니다.
            </p>
            <div class="banner warn" style="margin-bottom:0;font-size:0.84rem;">
              <strong>미채점 문항:</strong> ${escapeHtml(previewNums + extraNums)}<br/>
              지금 종료하면 진행 중인 세션과 미채점 임시 선택이 삭제됩니다.
            </div>
          `;
        }
        if (els.btnFinishGotoUngraded) {
          els.btnFinishGotoUngraded.textContent = `미채점 문항으로 이동 (${info.firstUngradedIndex + 1}번)`;
        }
        if (els.btnFinishForceEnd) {
          els.btnFinishForceEnd.textContent = "미채점 남기고 퀴즈 종료";
        }
        openModal("quiz-finish-modal");
        return;
      }
    }
    await finishQuizSessionNow("퀴즈를 완료했습니다.");
    return;
  }

  sess.current_index = nextIdx;
  const prevRes = sess.results?.[nextIdx] || null;
  const mockDraft = isBulkQuizMode(sess.quiz_mode) && !sess.mock_submitted ? sess.mock_answers?.[nextIdx] || null : null;
  const instantDraft = !isBulkQuizMode(sess.quiz_mode) ? sess.draft_choices?.[nextIdx] || null : null;
  state.quiz.selectedChoice = prevRes?.selectedChoiceId || mockDraft || instantDraft || null;
  state.quiz.struckChoices = new Set();
  state.quiz.checkedKeywords = new Set();
  state.quiz.revealed = Boolean(prevRes);

  if (!(isBulkQuizMode(sess.quiz_mode) && sess.mock_submitted)) {
    const saveRes = await persistActiveQuizSession();
    if (saveRes?.ok === false) return;
  }
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

async function jumpToQuizIndex(targetIdx) {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  const isSubmittedMock = isBulkQuizMode(sess.quiz_mode) && sess.mock_submitted;
  if (!isSubmittedMock && (state.quiz.saveError || state.quizSync.hasSaveError())) {
    closeModal("jump-modal");
    showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구한 뒤 이동해 주세요.");
    return;
  }
  if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= sess.question_ids.length) return;
  closeModal("jump-modal");
  sess.current_index = targetIdx;
  const prevRes = sess.results?.[targetIdx] || null;
  const mockDraft = isBulkQuizMode(sess.quiz_mode) && !sess.mock_submitted ? sess.mock_answers?.[targetIdx] || null : null;
  const instantDraft = !isBulkQuizMode(sess.quiz_mode) ? sess.draft_choices?.[targetIdx] || null : null;
  state.quiz.selectedChoice = prevRes?.selectedChoiceId || mockDraft || instantDraft || null;
  state.quiz.struckChoices = new Set();
  state.quiz.checkedKeywords = new Set();
  state.quiz.revealed = Boolean(prevRes);
  if (!(isBulkQuizMode(sess.quiz_mode) && sess.mock_submitted)) {
    const saveRes = await persistActiveQuizSession();
    if (saveRes?.ok === false) return;
  }
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function openQuizJumpModal() {
  if (!state.quiz) return;
  const sess = state.quiz.session;
  const total = sess.question_ids.length;
  const isPendingMock = isBulkQuizMode(sess.quiz_mode) && !sess.mock_submitted;

  els.jumpModalTitle.textContent = `문항 빠른 이동 (${sess.current_index + 1} / ${total})`;
  els.jumpModalBody.innerHTML = `
    <div class="jump-grid">
      ${Array.from({ length: total }, (_, i) => {
        const r = sess.results?.[i];
        const mDraft = isPendingMock ? sess.mock_answers?.[i] : null;
        let cls = "jump-num-btn";
        if (i === sess.current_index) cls += " current";
        else if (r?.result === "correct") cls += " done-correct";
        else if (r) cls += " done-wrong";
        else if (mDraft) cls += " done-correct";
        return `<button class="${cls}" type="button" data-jump-qidx="${i}">${i + 1}</button>`;
      }).join("")}
    </div>
    ${
      isPendingMock
        ? `<button id="btn-jump-mock-submit" class="btn btn-primary btn-block" type="button" style="margin-top:12px;">최종 제출 · 일괄 채점</button>`
        : ""
    }
  `;

  for (const btn of els.jumpModalBody.querySelectorAll("[data-jump-qidx]")) {
    btn.addEventListener("click", () => jumpToQuizIndex(Number(btn.dataset.jumpQidx)));
  }
  document.getElementById("btn-jump-mock-submit")?.addEventListener("click", () => {
    closeModal("jump-modal");
    handleBulkMockSubmit();
  });
  openModal("jump-modal");
}

function renderLadderExplanationHtml(question, submitted, linkedConcept, isBookmarked, isPinnedQ) {
  const exp = question.explanation || {};
  const isCorrect = submitted.result === "correct";
  const bannerLabel = isCorrect
    ? "정답입니다"
    : submitted.unanswered
    ? "미응답 · 오답노트 자동 등록"
    : "오답입니다 · 오답노트 자동 등록";

  const circled = { A: "①", B: "②", C: "③", D: "④", E: "⑤" };
  const ansRaw =
    question.question_type === "mcq"
      ? question.answer?.correct_choice_id || "-"
      : question.answer?.model_answer || "-";
  const ansText = circled[ansRaw] || ansRaw;

  let choiceNotesHtml = "";
  if (question.question_type === "mcq" && exp.choice_notes) {
    choiceNotesHtml = `
      <div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px;">
        <div style="font-size:0.82rem;font-weight:800;color:var(--text-muted);margin-bottom:6px;">선지별 해설</div>
        ${getOrderedChoicesForQuestion(question)
          .map((c) => {
            const isAns = c.id === question.answer?.correct_choice_id;
            const noteText = exp.choice_notes[c.id] || "";
            if (!noteText) return "";
            return `<p style="margin:5px 0;font-size:0.86rem;"><strong>${escapeHtml(
              circled[c.id] || c.id
            )}${isAns ? " (정답)" : ""}:</strong> ${escapeHtml(noteText)}</p>`;
          })
          .join("")}
      </div>
    `;
  }

  const stepsHtml = Array.isArray(exp.steps_latex)
    ? exp.steps_latex.map(renderMathBlockHtml).join("")
    : "";

  const tableHtml = exp.comparison_table ? renderResponsiveTableHtml(exp.comparison_table) : "";

  return `
    <section class="exp-banner-card">
      <div class="exp-banner-head">
        <span class="exp-result-badge ${isCorrect ? "correct" : "wrong"}" style="margin:0;">${bannerLabel} · 정답 ${escapeHtml(ansText)}</span>
        ${
          linkedConcept
            ? `<button class="btn btn-secondary btn-xs" type="button" data-open-linked-concept="${escapeHtml(
                linkedConcept.conceptId
              )}">관련 개념 보기</button>`
            : ""
        }
      </div>

      <div class="card-action-bar" style="margin-top:8px;">
        <button class="btn btn-secondary btn-xs" type="button" data-exp-bookmark="1">
          ${isBookmarked ? "북마크됨 ★" : "북마크"}
        </button>
        <button class="btn btn-secondary btn-xs" type="button" data-exp-pin="1">
          ${isPinnedQ ? "암기 요약 담김 ✓" : "암기 요약에 담기"}
        </button>
      </div>

      <details class="exp-ladder-accordion">
        <summary>해설 펼쳐보기</summary>
        <div class="exp-ladder-body">
          ${exp.core ? `<p style="margin:0 0 8px;font-weight:600;line-height:1.6;">${escapeHtml(exp.core)}</p>` : ""}
          ${stepsHtml}
          ${choiceNotesHtml}
          ${exp.detail ? `<div class="theory-prose" style="margin-top:10px;">${renderConceptDetailHtml(exp.detail)}</div>` : ""}
          ${tableHtml}
          ${
            exp.pitfalls
              ? `<div class="pitfall-warm-box" style="margin-top:10px;margin-bottom:6px;"><strong>함정 · 주의:</strong> ${escapeHtml(exp.pitfalls)}</div>`
              : ""
          }
          ${
            exp.memory_tip
              ? `<div class="memory-sage-box" style="margin-top:6px;"><strong>암기 팁:</strong> ${escapeHtml(exp.memory_tip)}</div>`
              : ""
          }
        </div>
      </details>
    </section>
  `;
}

function renderMockResultReportHtml(ms) {
  if (!ms) return "";
  const safeWeakParts = Array.isArray(ms.weakParts)
    ? ms.weakParts.filter((w) => w && typeof w === "object")
    : [];
  const safePartBreakdown = Array.isArray(ms.partBreakdown)
    ? ms.partBreakdown.filter((r) => r && typeof r === "object")
    : [];
  const isCa1Mode = typeof ms.averageScore === "number" && Number.isFinite(ms.averageScore);
  const weakNames = safeWeakParts.map((w) => `${w.shortTitle}(${w.accuracy}%)`).join(", ");
  const failedSubjectNames = Array.isArray(ms.failedSubjects)
    ? ms.failedSubjects.map((f) => `${f.shortTitle} ${f.earnedPoints}점`).join(", ")
    : "";
  return `
    <section class="mock-result-banner">
      <div style="font-size:0.82rem;font-weight:800;color:var(--primary);">실전 모의고사 채점 결과</div>
      <div class="mock-grade-hero">
        <div>
          ${
            isCa1Mode
              ? `<div class="mock-score-big">평균 ${ms.averageScore}점 <span style="font-size:0.86rem;font-weight:700;color:var(--text-muted);">/ 100점 (총 ${ms.score}/${ms.maxPoints}점)</span></div>`
              : `<div class="mock-score-big">${ms.score}점 <span style="font-size:0.9rem;font-weight:700;color:var(--text-muted);">/ ${ms.maxPoints}점</span></div>`
          }
          <div class="muted" style="font-size:0.8rem;margin-top:2px;">
            정답 ${ms.correctCount} · 오답 ${ms.wrongCount} · 미응답 ${ms.unansweredCount}
          </div>
        </div>
        ${
          ms.grade
            ? `<span class="mock-grade-pill ${ms.passed ? "" : "fail"}">${escapeHtml(ms.grade)}</span>`
            : ""
        }
      </div>

      ${
        isCa1Mode && ms.hasSubjectFail
          ? `<div class="banner danger" style="margin:8px 0;padding:8px 10px;font-size:0.82rem;"><strong>과목 과락 (40점 미만):</strong> ${escapeHtml(failedSubjectNames)} — 전 과목 40점 이상 · 평균 60점 이상이어야 합격입니다.</div>`
          : isCa1Mode && ms.passed === false
          ? `<div class="pitfall-warm-box" style="margin:8px 0;padding:8px 10px;font-size:0.82rem;"><strong>평균 미달:</strong> 전 과목 40점 이상이나 3과목 평균이 60점 미만(${ms.averageScore}점)입니다.</div>`
          : weakNames
          ? `<div class="pitfall-warm-box" style="margin:8px 0;padding:8px 10px;font-size:0.82rem;"><strong>취약 영역:</strong> ${escapeHtml(weakNames)}</div>`
          : `<div class="banner success" style="margin:8px 0;padding:8px 10px;font-size:0.82rem;">${
              isCa1Mode
                ? "전 과목 40점 이상 · 평균 60점 이상으로 합격 기준을 충족했습니다."
                : "전 영역 고르게 안정적인 성적을 기록했습니다."
            }</div>`
      }

      ${
        safePartBreakdown.length > 0
          ? `
            <details class="exp-ladder-accordion" style="margin-top:8px;" ${isCa1Mode ? "open" : ""}>
              <summary>${
                isCa1Mode
                  ? `과목별 성적 · 과락 판정 (${safePartBreakdown.length}과목)`
                  : `시대 · 파트별 정답률 보기 (${safePartBreakdown.length}개 영역)`
              }</summary>
              <div class="exp-ladder-body" style="padding:8px 10px;">
                <div class="mock-part-grid">
                  ${safePartBreakdown
                    .map(
                      (row) => `
                        <div class="mock-part-row ${row.subjectFailed || (row.accuracy < 70 && row.wrong > 0) ? "weak" : ""}">
                          <span style="font-weight:700;">
                            ${escapeHtml(row.shortTitle)}
                            ${row.subjectFailed ? `<span class="ca1-fail-chip">과락</span>` : ""}
                          </span>
                          <span>${row.correct}/${row.total} (${row.accuracy}%) · ${row.earnedPoints}/${row.maxPoints}점</span>
                        </div>
                      `
                    )
                    .join("")}
                </div>
              </div>
            </details>
          `
          : ""
      }

      <div class="card-action-bar" style="margin-top:10px;">
        <button id="btn-mock-goto-wrong" class="btn btn-secondary btn-xs" type="button">오답노트 확인 (${ms.wrongCount})</button>
      </div>
    </section>
  `;
}

async function renderQuizView() {
  revokeObjectUrls();
  const ctx = getCurrentQuestionWithGuard();
  if (!ctx) {
    setTab("study");
    return;
  }

  const { session, busy } = state.quiz;
  const idx = session.current_index;
  const total = session.question_ids.length;
  const isMock = isBulkQuizMode(session.quiz_mode);
  const isPastExamMode = session.quiz_mode === "past_exam";
  const isPendingMock = isMock && !session.mock_submitted;
  const isPendingPastExam = isPastExamMode && !session.mock_submitted;
  const { question, progress, guard } = ctx;

  const pct = Math.round(((idx + 1) / Math.max(1, total)) * 100);
  els.quizProgressFill.style.width = `${pct}%`;
  els.headerJumpText.textContent = `${idx + 1} / ${total}`;
  els.btnMockSubmitTop.classList.toggle("hidden", !isPendingMock);

  if (!guard.eligible || !question) {
    els.btnTopReport.classList.add("hidden");
    els.btnTopBookmark.classList.add("hidden");
    els.btnMockSubmitTop.classList.add("hidden");
    const isLastBlocked = idx + 1 >= total;
    els.main.innerHTML = `
      <div class="card">
        <div class="banner danger"><strong>출제 차단 (${escapeHtml(guard.code)}):</strong> ${escapeHtml(guard.reason)}</div>
        <p class="helper-text" style="margin:8px 0 12px;">
          ${
            isPendingMock
              ? "차단된 문항이 포함된 미제출 모의고사는 일괄 제출·채점을 진행할 수 없습니다. 진행 상태를 보존한 채 돌아가거나 채점 없이 포기·종료할 수 있습니다."
              : "이 문항은 출제가 차단되어 풀이·채점을 진행할 수 없습니다."
          }
        </p>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${
            !isLastBlocked
              ? `<button id="btn-quiz-skip" class="btn btn-primary btn-block" type="button">다음 문제로 이동</button>`
              : ""
          }
          ${
            idx > 0
              ? `<button id="btn-quiz-blocked-prev" class="btn btn-secondary btn-block" type="button">이전 문제로 이동</button>`
              : ""
          }
          <button id="btn-quiz-blocked-preserve-back" class="btn ${isLastBlocked ? "btn-primary" : "btn-secondary"} btn-block" type="button">
            진행 상태 보존하고 돌아가기
          </button>
          <button id="btn-quiz-blocked-abandon" class="btn btn-secondary btn-block" type="button">
            ${isPendingMock ? "채점 없이 모의고사 포기·종료" : "퀴즈 종료 (채점 없음)"}
          </button>
        </div>
      </div>
    `;
    els.quizBottomBar.innerHTML = "";
    document.getElementById("btn-quiz-skip")?.addEventListener("click", () => moveQuizIndex(1));
    document.getElementById("btn-quiz-blocked-prev")?.addEventListener("click", () => moveQuizIndex(-1));
    document.getElementById("btn-quiz-blocked-preserve-back")?.addEventListener("click", () => {
      exitBlockedQuizPreservingProgress();
    });
    document.getElementById("btn-quiz-blocked-abandon")?.addEventListener("click", () => {
      openBlockedQuizExitFlow(guard);
    });
    return;
  }

  const isBookmarked = isQuestionBookmarked(progress);
  const isPinnedQ = isQuestionInManualSummary(progress);

  els.btnTopBookmark.classList.remove("hidden");
  els.btnTopBookmark.classList.toggle("fav-active", isBookmarked);
  els.topBookmarkIco.innerHTML = `<use href="./icons/sprite.svg#icon-${isBookmarked ? "star-filled" : "star"}"/>`;
  els.btnTopBookmark.onclick = async () => {
    if (state.quiz?.busy) return;
    const next = await toggleQuestionBookmarkAtomic(question);
    notifyDbChanged("bookmark");
    await refreshSnapshot();
    showToast(next ? "문제를 북마크했습니다." : "북마크를 해제했습니다.");
    render();
  };

  els.btnTopReport.classList.remove("hidden");
  els.btnTopReport.onclick = () => {
    if (state.quiz?.busy) return;
    state.reportTargetQuestion = question;
    els.reportNote.value = "";
    openModal("report-modal");
  };

  const conceptCatalog = buildVerifiedConceptCatalog(state.snapshot);
  const rawCids = [
    ...(Array.isArray(question.concept_ids) ? question.concept_ids : []),
    ...(Array.isArray(question.explanation?.concept_ids) ? question.explanation.concept_ids : []),
  ];
  const primaryConceptId = rawCids.find((cid) => conceptCatalog.conceptMap.has(cid)) || null;
  const primaryConcept = primaryConceptId ? conceptCatalog.conceptMap.get(primaryConceptId) : null;

  // STRICT ZERO-SPOILER RULE: never read answer or reveal grading while Mock Exam is unsubmitted
  const submitted = isPendingMock ? null : session.results?.[idx] || null;
  const mockSummaryHtml = isMock && session.mock_submitted && session.mock_summary
    ? renderMockResultReportHtml(session.mock_summary)
    : "";

  const isOfficialPastQ = question.source_type === "official_past";
  const pastRoundNum = question.past_exam?.exam_round;
  const pastQNum = question.past_exam?.question_number;
  const neutralStimLabel =
    isPendingPastExam && (pastRoundNum || session.exam_round)
      ? `제${pastRoundNum || session.exam_round}회 ${pastQNum || idx + 1}번 제시 자료 이미지`
      : "";
  const neutralChoiceLabel =
    isPendingPastExam && (pastRoundNum || session.exam_round)
      ? `제${pastRoundNum || session.exam_round}회 ${pastQNum || idx + 1}번 보기 사진`
      : "";
  const neutralPassageLabel =
    isPendingPastExam && (pastRoundNum || session.exam_round)
      ? `제${pastRoundNum || session.exam_round}회 ${pastQNum || idx + 1}번 공통 지문 자료 이미지`
      : "";

  let passageHtml = "";
  if (question.passage_id) {
    const p = state.snapshot.passageMap.get(makePassageKey(question._pack_id, question.passage_id));
    if (p) {
      const pMedia = await renderMediaListHtml(p.media, question._pack_id, question._pack_version, {
        neutralLabel: neutralPassageLabel,
      });
      const passageHeading = isPendingPastExam
        ? `공통 지문 (제${pastRoundNum || session.exam_round || "-"}회 ${pastQNum || idx + 1}번)`
        : `공통 지문 · ${p.title}`;
      passageHtml = `
        <details class="accordion" style="margin-top:0;margin-bottom:10px;" open>
          <summary>${escapeHtml(passageHeading)}</summary>
          <div class="accordion-body">
            <div style="white-space:pre-wrap;margin-top:6px;">${renderSafeUnderlineHtml(p.content)}</div>
            ${pMedia}
          </div>
        </details>
      `;
    }
  }

  let mediaHtml = "";
  let choiceGridMediaHtml = "";
  if (isOfficialPastQ && Array.isArray(question.media) && question.media.length > 0) {
    const { stimulusMedia, choiceGridMedia } = splitPastExamMedia(question.media);
    mediaHtml = await renderMediaListHtml(stimulusMedia, question._pack_id, question._pack_version, {
      neutralLabel: neutralStimLabel,
    });
    choiceGridMediaHtml = await renderMediaListHtml(
      choiceGridMedia,
      question._pack_id,
      question._pack_version,
      { neutralLabel: neutralChoiceLabel }
    );
  } else {
    mediaHtml = await renderMediaListHtml(question.media, question._pack_id, question._pack_version, {
      neutralLabel: neutralStimLabel,
    });
  }
  const mathHtml = (question.math_blocks || []).map(renderMathBlockHtml).join("");

  let interactionHtml = "";
  if (question.question_type === "mcq") {
    const correctId = submitted ? question.answer?.correct_choice_id : null;
    const circled = { A: "①", B: "②", C: "③", D: "④", E: "⑤" };
    const selectedNow = isPendingMock ? session.mock_answers?.[idx] || null : state.quiz.selectedChoice;

    interactionHtml = `
      <div class="choice-list">
        ${getOrderedChoicesForQuestion(question)
          .map((c) => {
            const isSelected = selectedNow === c.id;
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
                ${
                  !submitted
                    ? `<button class="strike-btn ${isStruck ? "active" : ""}" type="button" data-strike-id="${escapeHtml(
                        c.id
                      )}" aria-label="${escapeHtml(c.id)} 소거" ${busy ? "disabled" : ""}>✕</button>`
                    : ""
                }
              </div>
            `;
          })
          .join("")}
      </div>
      ${
        !isMock && !submitted
          ? `
            <button id="btn-confirm-mcq" class="btn btn-primary btn-block" type="button" style="margin-top:12px;" ${
              !selectedNow || busy ? "disabled" : ""
            }>채점하기</button>
          `
          : ""
      }
      ${
        isPendingMock
          ? `
            <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span id="quiz-mock-answered-count" class="muted" style="font-size:0.78rem;">선택 완료 ${
                Object.values(session.mock_answers || {}).filter(Boolean).length
              } / ${total}문항</span>
              <button id="btn-mock-submit-inline" class="btn btn-secondary btn-sm" type="button">일괄 채점하기</button>
            </div>
          `
          : ""
      }
    `;
  } else {
    if (!state.quiz.revealed && !submitted) {
      interactionHtml = `
        <label class="field-label" for="self-note">내 풀이 메모</label>
        <textarea id="self-note" class="text-input" rows="3" placeholder="핵심 키워드나 계산 값을 적은 뒤 모범답안을 확인하세요."></textarea>
        <button id="btn-reveal-model" class="btn btn-primary btn-block" type="button" style="margin-top:10px;">모범답안 확인</button>
      `;
    } else if (!submitted) {
      interactionHtml = `
        <div class="exp-core" style="margin-top:10px;">
          <div><strong>모범답안:</strong> ${escapeHtml(question.answer?.model_answer || "")}</div>
        </div>
        <div class="btn-row" style="margin-top:10px;">
          <button class="btn btn-success" data-self-grade="correct" type="button">정답</button>
          <button class="btn btn-warning" data-self-grade="partial" type="button">부분정답</button>
          <button class="btn btn-danger" data-self-grade="wrong" type="button">오답</button>
        </div>
      `;
    }
  }

  const explanationHtml = submitted
    ? renderLadderExplanationHtml(question, submitted, primaryConcept, isBookmarked, isPinnedQ)
    : "";

  const currentMastery = progress?.mastery || null;
  const masteryStripHtml = submitted
    ? `
      <div class="mastery-action-bar" style="margin-top:10px;" role="group" aria-label="숙지도 체크">
        <button class="mastery-pill known ${currentMastery === "known" ? "selected" : ""}" type="button" data-set-mastery="known">잘 앎</button>
        <button class="mastery-pill unsure ${currentMastery === "unsure" ? "selected" : ""}" type="button" data-set-mastery="unsure">애매함</button>
        <button class="mastery-pill unknown ${currentMastery === "unknown" ? "selected" : ""}" type="button" data-set-mastery="unknown">모름</button>
      </div>
    `
    : "";

  const canonPart = getCanonicalPartMeta(
    question.exam_id,
    question.unit_id,
    state.snapshot.unitMap.get(question.unit_id)?.title || question.unit_id
  );
  const qPointNum =
    (isMock && session.point_map?.[question.id]) ||
    (isOfficialPastQ && question.past_exam?.points) ||
    null;
  const qPoint = qPointNum ? `${qPointNum}점` : null;

  // Source badge & pre-submit spoiler shield (R80-D30 §5-3)
  let topLeftBadgeHtml = "";
  let topRightMetaText = "";
  if (isPendingPastExam) {
    // STRICT ZERO-SPOILER: hide part, era, topic, learning_objective before submit!
    topLeftBadgeHtml = `<span class="source-pill-past">[공식 기출] 제${escapeHtml(
      pastRoundNum || session.exam_round || "-"
    )}회 ${escapeHtml(pastQNum || idx + 1)}번</span>`;
    topRightMetaText = qPoint ? `실전 기출 · ${qPoint}` : "공식 기출";
  } else if (isOfficialPastQ) {
    topLeftBadgeHtml = `
      <span style="display:inline-flex;flex-wrap:wrap;gap:5px;align-items:center;">
        <span class="source-pill-past">[공식 기출] 제${escapeHtml(pastRoundNum || "-")}회 ${escapeHtml(
          pastQNum || "-"
        )}번${qPoint ? ` · ${qPoint}` : ""}</span>
        <span class="quiz-tag">${escapeHtml(canonPart.title)}</span>
      </span>
    `;
    topRightMetaText = isPastExamMode ? "공식 기출 채점" : "공식 기출";
  } else {
    topLeftBadgeHtml = `
      <span style="display:inline-flex;flex-wrap:wrap;gap:5px;align-items:center;">
        <span class="source-pill-self">[자체 제작]</span>
        <span class="quiz-tag">${escapeHtml(canonPart.title)}</span>
      </span>
    `;
    topRightMetaText = qPoint
      ? `모의고사 · ${qPoint}`
      : isMock
      ? "실전 모의고사"
      : QUESTION_TYPE_LABELS[question.question_type] || "퀴즈";
  }

  // Official past exam stimulus_box handling (R80-D30 §5-2):
  // If official past question has visual plate(s), collapse verbatim stimulus_box into accessibility accordion to avoid duplication.
  const hasPastVisual = Boolean(isOfficialPastQ && (mediaHtml || choiceGridMediaHtml));
  const stimulusHtml = question.stimulus_box
    ? hasPastVisual
      ? `
        <details class="accordion" style="margin:8px 0 10px;">
          <summary>원문 텍스트 보기 / 접근성 전사</summary>
          <div class="accordion-body">
            <div class="stimulus-box" style="margin:6px 0 0;">${renderSafeUnderlineHtml(question.stimulus_box)}</div>
          </div>
        </details>
      `
      : `<div class="stimulus-box">${renderSafeUnderlineHtml(question.stimulus_box)}</div>`
    : "";

  const saveErrorHtml = state.quiz.saveError
    ? `
      <div class="banner warn" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
        <div style="min-width:0;flex:1 1 180px;font-size:0.83rem;">
          <strong>미저장 상태:</strong> ${escapeHtml(state.quiz.saveError)}
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          <button id="btn-retry-quiz-save" class="btn btn-primary btn-xs" type="button" ${busy ? "disabled" : ""}>다시 저장하기</button>
          <button id="btn-discard-unsaved-quiz" class="btn btn-secondary btn-xs" type="button" ${busy ? "disabled" : ""}>미저장 버리기</button>
        </div>
      </div>
    `
    : "";

  els.main.innerHTML = `
    ${renderSnapshotSyncErrorBannerHtml()}
    ${saveErrorHtml}
    ${mockSummaryHtml}
    ${passageHtml}
    <article class="card">
      <div class="quiz-tag-row" style="justify-content:space-between;align-items:center;gap:6px;">
        ${topLeftBadgeHtml}
        <span class="muted" style="font-size:0.76rem;font-weight:800;flex-shrink:0;">${escapeHtml(topRightMetaText)}</span>
      </div>
      <div class="question-stem">${renderSafeUnderlineHtml(question.stem)}</div>
      ${mediaHtml}
      ${stimulusHtml}
      ${choiceGridMediaHtml}
      ${mathHtml}
      ${interactionHtml}
    </article>
    ${explanationHtml}
    ${masteryStripHtml}
  `;

  // Fixed Bottom Control Dock: ← 이전 문제 | 개념 | 요약 | 다음 문제 →
  const isLast = idx + 1 >= total;
  const nextLabel = isLast ? (isPendingMock ? "제출하기" : "완료") : "다음 →";

  els.quizBottomBar.innerHTML = `
    <div class="${isPendingPastExam ? "dock-grid-3" : "dock-grid-4"}">
      <button id="dock-prev" class="dock-btn" type="button" ${idx === 0 || busy ? "disabled" : ""}>
        ← 이전
      </button>
      ${
        !isPendingPastExam
          ? `
            <button id="dock-concept" class="dock-btn" type="button" ${!primaryConcept || busy ? "disabled" : ""}>
              ${svgIcon("book-open", "ico-xs")}
              <span>개념</span>
            </button>
          `
          : ""
      }
      <button id="dock-pin" class="dock-btn ${isPinnedQ ? "pinned" : ""}" type="button" ${busy ? "disabled" : ""}>
        ${svgIcon(isPinnedQ ? "pin-filled" : "pin", "ico-xs")}
        <span>요약</span>
      </button>
      <button id="dock-next" class="dock-btn primary" type="button" ${busy ? "disabled" : ""}>
        ${nextLabel}
      </button>
    </div>
  `;

  bindSnapshotSyncRetryButton();

  document.getElementById("btn-retry-quiz-save")?.addEventListener("click", () => {
    handleRetryQuizSave().catch(() => {});
  });
  document.getElementById("btn-discard-unsaved-quiz")?.addEventListener("click", () => {
    handleDiscardUnsavedQuiz().catch(() => {});
  });

  document.getElementById("btn-mock-goto-wrong")?.addEventListener("click", () => {
    state.quizSubView = "wrong_note";
    setTab("study");
  });

  for (const btn of els.main.querySelectorAll("[data-choice-id]")) {
    btn.addEventListener("click", async () => {
      if (state.quiz.busy || submitted) return;
      if (state.quiz.saveError || state.quizSync.hasSaveError()) {
        showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구해 주세요.");
        return;
      }
      const cid = btn.dataset.choiceId;
      state.quiz.selectedChoice = cid;
      if (isPendingMock) {
        session.mock_answers = { ...(session.mock_answers || {}), [idx]: cid };
      } else {
        session.draft_choice = null;
        session.draft_choices = { ...(session.draft_choices || {}), [idx]: cid };
      }
      // In-place DOM update: avoid full render() & image blob teardown/reload layout shift (v1.7.4)
      for (const cb of els.main.querySelectorAll("[data-choice-id]")) {
        cb.classList.toggle("selected", cb.dataset.choiceId === cid);
      }
      const confirmBtn = document.getElementById("btn-confirm-mcq");
      if (confirmBtn && !state.quiz.busy) {
        confirmBtn.disabled = false;
      }
      const answeredCountEl = document.getElementById("quiz-mock-answered-count");
      if (answeredCountEl && isPendingMock) {
        const answeredCnt = Object.values(session.mock_answers || {}).filter(Boolean).length;
        answeredCountEl.textContent = `선택 완료 ${answeredCnt} / ${total}문항`;
      }
      await persistActiveQuizSession();
    });
  }

  for (const sbtn of els.main.querySelectorAll("[data-strike-id]")) {
    sbtn.addEventListener("click", () => {
      if (state.quiz.busy || submitted) return;
      const cid = sbtn.dataset.strikeId;
      const nextStruck = !state.quiz.struckChoices.has(cid);
      if (nextStruck) state.quiz.struckChoices.add(cid);
      else state.quiz.struckChoices.delete(cid);
      // In-place DOM toggle: zero image reload or scroll jump (v1.7.4)
      sbtn.classList.toggle("active", nextStruck);
      for (const cb of els.main.querySelectorAll("[data-choice-id]")) {
        if (cb.dataset.choiceId === cid) {
          cb.classList.toggle("struck", nextStruck);
        }
      }
    });
  }

  document.getElementById("btn-confirm-mcq")?.addEventListener("click", () => {
    if (!state.quiz.selectedChoice || state.quiz.busy) return;
    handleSubmitInstantAnswer("pending", "auto_mcq", state.quiz.selectedChoice);
  });

  document.getElementById("btn-mock-submit-inline")?.addEventListener("click", handleBulkMockSubmit);

  document.getElementById("btn-reveal-model")?.addEventListener("click", () => {
    state.quiz.revealed = true;
    render();
  });

  for (const gbtn of els.main.querySelectorAll("[data-self-grade]")) {
    gbtn.addEventListener("click", () => {
      if (state.quiz.busy || submitted) return;
      if (state.quiz.saveError || state.quizSync.hasSaveError()) {
        showToast("미저장 상태입니다. 상단 '다시 저장하기'를 눌러 복구해 주세요.");
        return;
      }
      const res = gbtn.dataset.selfGrade;
      if (isPendingMock) {
        session.mock_answers = { ...(session.mock_answers || {}), [idx]: res };
        persistActiveQuizSession().then((saveRes) => {
          if (saveRes?.ok !== false) moveQuizIndex(1);
        });
      } else {
        const mode = question.question_type === "composite" ? "composite" : "self_check";
        handleSubmitInstantAnswer(res, mode, null);
      }
    });
  }

  for (const mbtn of els.main.querySelectorAll("[data-set-mastery]")) {
    mbtn.addEventListener("click", async () => {
      const level = mbtn.dataset.setMastery;
      await setMasteryAtomic(question, level);
      notifyDbChanged("mastery");
      await refreshSnapshot();
      showToast(`숙지도를 '${MASTERY_LABELS[level]}'(으)로 저장했습니다.`);
      render();
    });
  }

  const jumpToLinkedConcept = (cid) => {
    if (!cid) return;
    openConceptDetailById(cid, { fromTab: "quiz", scrollY: window.scrollY });
  };
  document.getElementById("dock-concept")?.addEventListener("click", () => {
    jumpToLinkedConcept(primaryConceptId);
  });
  for (const cbtn of els.main.querySelectorAll("[data-open-linked-concept]")) {
    cbtn.addEventListener("click", () => jumpToLinkedConcept(cbtn.dataset.openLinkedConcept));
  }

  const togglePinCurrent = async () => {
    const nextPinned = await toggleQuestionSummaryPinAtomic(question);
    notifyDbChanged("pin_question");
    await refreshSnapshot();
    showToast(nextPinned ? "암기 요약본에 담았습니다." : "암기 요약본에서 제거했습니다.");
    render();
  };
  document.getElementById("dock-pin")?.addEventListener("click", togglePinCurrent);
  els.main.querySelector("[data-exp-pin]")?.addEventListener("click", togglePinCurrent);
  els.main.querySelector("[data-exp-bookmark]")?.addEventListener("click", async () => {
    const next = await toggleQuestionBookmarkAtomic(question);
    notifyDbChanged("bookmark");
    await refreshSnapshot();
    showToast(next ? "문제를 북마크했습니다." : "북마크를 해제했습니다.");
    render();
  });

  document.getElementById("dock-prev")?.addEventListener("click", () => moveQuizIndex(-1));
  document.getElementById("dock-next")?.addEventListener("click", () => moveQuizIndex(1));

  await bindZoomTriggers(els.main);
}

// ---------------------------------------------------------------------------
// 4. MEMORIZATION SUMMARY TAB & RICH OFFLINE A4 PDF EXPORT (STRICTLY MANUAL!) (REQ §16, §17)
// ---------------------------------------------------------------------------

async function handleSummaryPdfExport() {
  // Always clear any previous print DOM & Blob URLs immediately before checking eligibility (Codex §174 #2)
  clearSummaryPrintSheet("export_start");

  const activeCert = getActiveCert();
  if (!activeCert) {
    showToast("불러온 자격증 팩이 없습니다.");
    return;
  }
  const data = getCertStudyData(activeCert.cert_id);
  const maskedIds = getMaskedActiveMockQuestionIds(state.snapshot);
  const visibleQuestions = data.pinnedQuestions.filter((q) => !maskedIds.has(q.id));
  const maskedCount = data.pinnedQuestions.length - visibleQuestions.length;

  if (data.pinnedConcepts.length + visibleQuestions.length === 0) {
    clearSummaryPrintSheet("export_blocked");
    showToast(
      maskedCount > 0
        ? "진행 중인 실전 모의고사 문항은 제출 전까지 PDF 출력이 제한됩니다."
        : "암기 요약본에 직접 담은 자료가 아직 없습니다."
    );
    return;
  }

  const printGen = summaryPrint.beginPrepare();
  const initialSessionSig = getActiveSessionPrintSignature(state.snapshot, activeCert.cert_id);
  const isStillAllowed = () => {
    const curCert = getActiveCert();
    if (!curCert || curCert.cert_id !== activeCert.cert_id) return false;
    if (getActiveSessionPrintSignature(state.snapshot, curCert.cert_id) !== initialSessionSig) {
      return false;
    }
    const freshMasked = getMaskedActiveMockQuestionIds(state.snapshot);
    for (const q of visibleQuestions) {
      if (freshMasked.has(q.id)) return false;
    }
    return true;
  };

  // Render BOTH raster photos and SVGs strictly via isolated <img> Blob URLs (zero raw SVG DOM injection; Codex §150 #4)
  const enrichedConcepts = [];
  for (const c of data.pinnedConcepts) {
    if (!summaryPrint.isCurrent(printGen) || !isStillAllowed()) {
      clearSummaryPrintSheet("session_changed_during_media");
      showToast("진행 중인 퀴즈 상태가 변경되어 PDF 출력을 중단했습니다. 다시 시도해 주세요.");
      return;
    }
    const mediaFigs = [];
    for (const m of c.media || []) {
      const key = makeMediaKey(c._pack_id, c._pack_version, m.path);
      const blob = await getMediaBlob(key);
      if (!summaryPrint.isCurrent(printGen) || !isStillAllowed()) {
        clearSummaryPrintSheet("session_changed_during_media");
        showToast("진행 중인 퀴즈 상태가 변경되어 PDF 출력을 중단했습니다. 다시 시도해 주세요.");
        return;
      }
      if (!blob) continue;
      const isSvg = m.path.toLowerCase().endsWith(".svg") || blob.type.includes("svg");
      const url = URL.createObjectURL(blob);
      state.printObjectUrls.push(url);
      mediaFigs.push(
        `<figure class="ps-media-fig${isSvg ? " svg-fig" : ""}"><img src="${url}" alt="${escapeHtml(
          m.alt || m.caption || ""
        )}" />${
          m.caption ? `<figcaption class="ps-media-cap">${escapeHtml(m.caption)}</figcaption>` : ""
        }</figure>`
      );
    }
    enrichedConcepts.push({
      ...c,
      printBodyHtml: c.detail ? renderConceptDetailHtml(c.detail) : "",
      printMediaHtml: mediaFigs.join(""),
    });
  }

  const printHtml = buildSummaryPrintHtml({
    certName: activeCert.name,
    createdAt: getKstIsoNow(),
    pinnedConcepts: enrichedConcepts,
    pinnedQuestions: data.pinnedQuestions,
    maskedQuestionIds: maskedIds,
  });

  await summaryPrint.activateAndSchedulePrint({
    gen: printGen,
    html: printHtml,
    isStillAllowed,
    waitForMedia: async (sheetEl) => {
      const imgs = Array.from(sheetEl.querySelectorAll("img"));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise((res) => {
                img.onload = res;
                img.onerror = res;
              })
        )
      );
    },
    onReadyBeforeInvoke: () => {
      showToast(
        maskedCount > 0
          ? `진행 중 모의고사 문항 ${maskedCount}건은 스포일러 방지를 위해 제외하고 인쇄합니다.`
          : "인쇄 화면에서 'PDF로 저장'을 선택하세요."
      );
    },
    onAborted: () => {
      showToast("진행 중인 퀴즈 상태가 변경되어 PDF 출력을 중단했습니다. 다시 시도해 주세요.");
    },
    invokePrint: () => window.print(),
    delayMs: 140,
  });
}

function renderSummaryView() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const data = getCertStudyData(certId);
  const maskedIds = getMaskedActiveMockQuestionIds(state.snapshot);
  const filter = state.summaryFilter === "wrong" ? "all" : state.summaryFilter || "all";

  const showConcepts = filter === "all" || filter === "concepts";
  const showQuestions = filter === "all" || filter === "questions";

  const conceptsHtml =
    showConcepts && data.pinnedConcepts.length > 0
      ? `
        <div class="section-heading">직접 담은 개념 (${data.pinnedConcepts.length})</div>
        ${data.pinnedConcepts
          .map(
            (c) => `
              <article class="summary-item-card">
                <div class="summary-item-head">
                  <div style="min-width:0;">
                    <span class="summary-tag concept">${escapeHtml(c.partLabel || "개념")}</span>
                    <div style="font-weight:800;font-size:0.94rem;margin-top:4px;">${escapeHtml(c.title)}</div>
                  </div>
                </div>
                ${c.shortSummary ? `<p style="margin:4px 0 6px;font-size:0.86rem;">${escapeHtml(c.shortSummary)}</p>` : ""}
                ${
                  c.memoryTip
                    ? `<div class="memory-sage-box" style="padding:8px 10px;font-size:0.83rem;">${escapeHtml(c.memoryTip)}</div>`
                    : ""
                }
                <div class="card-action-bar">
                  <button class="btn btn-secondary btn-xs" type="button" data-sum-open-cid="${escapeHtml(
                    c.conceptId
                  )}">개념 보기</button>
                  <button class="btn btn-secondary btn-xs" type="button" data-sum-del-cid="${escapeHtml(
                    c.conceptId
                  )}">요약에서 제거</button>
                </div>
              </article>
            `
          )
          .join("")}
      `
      : "";

  const questionsHtml =
    showQuestions && data.pinnedQuestions.length > 0
      ? `
        <div class="section-heading">직접 담은 문제 (${data.pinnedQuestions.length})</div>
        ${data.pinnedQuestions
          .map((q) => {
            const isMasked = maskedIds.has(q.id);
            const ans =
              q.question_type === "mcq"
                ? q.answer?.correct_choice_id || "-"
                : q.answer?.model_answer || "-";
            return `
              <article class="summary-item-card">
                <div class="summary-item-head">
                  <div style="min-width:0;">
                    <span class="summary-tag question">${
                      isMasked ? "진행 중 모의고사 문항 · 제출 후 공개" : `직접 담은 문제 · 정답 ${escapeHtml(ans)}`
                    }</span>
                    <div style="font-weight:700;font-size:0.9rem;margin-top:4px;">${renderSafeUnderlineHtml(q.stem)}</div>
                  </div>
                </div>
                ${
                  isMasked
                    ? `<div class="banner warn" style="margin:6px 0;font-size:0.82rem;">진행 중인 실전 모의고사 출제 문항입니다. 모의고사 제출 후 정답과 해설이 공개됩니다.</div>`
                    : `
                      ${
                        q.explanation?.core
                          ? `<p style="margin:4px 0 6px;font-size:0.84rem;">${escapeHtml(q.explanation.core)}</p>`
                          : ""
                      }
                      ${
                        q.explanation?.memory_tip
                          ? `<div class="memory-sage-box" style="padding:8px 10px;font-size:0.82rem;">${escapeHtml(
                              q.explanation.memory_tip
                            )}</div>`
                          : ""
                      }
                    `
                }
                <div class="card-action-bar">
                  ${
                    !isMasked
                      ? `<button class="btn btn-secondary btn-xs" type="button" data-sum-solve-qid="${escapeHtml(
                          q.id
                        )}">다시 풀기</button>`
                      : ""
                  }
                  <button class="btn btn-secondary btn-xs" type="button" data-sum-del-qid="${escapeHtml(
                    q.id
                  )}">요약에서 제거</button>
                </div>
              </article>
            `;
          })
          .join("")}
      `
      : "";

  els.main.innerHTML = `
    <section class="card">
      <div style="margin-bottom:10px;">
        <h2 class="card-title" style="margin:0;">${escapeHtml(activeCert.short_name)} 암기 요약본</h2>
        <div class="muted" style="font-size:0.8rem;margin-top:2px;">
          직접 담은 개념 ${data.pinnedConcepts.length}건 · 직접 담은 문제 ${data.pinnedQuestions.length}문항
        </div>
      </div>
      <p class="helper-text" style="margin-bottom:10px;">
        오답노트·북마크와 완전히 분리되어 있으며, 사용자가 직접 <strong>암기 요약 담기</strong>를 선택한 자료만 저장·PDF 출력됩니다.
      </p>
      <button id="btn-summary-pdf" class="btn btn-primary btn-block" type="button" ${
        data.manualSummaryCount === 0 ? "disabled" : ""
      }>
        ${svgIcon("printer", "ico-sm")}
        <span>암기 요약본 PDF 추출 / 인쇄</span>
      </button>
    </section>

    <div class="chip-row">
      <button class="chip ${filter === "all" ? "active" : ""}" type="button" data-sum-filter="all">전체 (${data.manualSummaryCount})</button>
      <button class="chip ${filter === "concepts" ? "active" : ""}" type="button" data-sum-filter="concepts">담은 개념 (${data.pinnedConcepts.length})</button>
      <button class="chip ${filter === "questions" ? "active" : ""}" type="button" data-sum-filter="questions">담은 문제 (${data.pinnedQuestions.length})</button>
    </div>

    ${
      data.manualSummaryCount === 0
        ? `
          <div class="card">
            <h3 class="card-title">직접 담은 암기 자료가 없습니다</h3>
            <p class="helper-text" style="margin-bottom:0;">
              개념서·문제 해설·오답노트·북마크에서 <strong>암기 요약 담기</strong>를 누르면 시험 직전용 개인 요약본으로 모입니다.
            </p>
          </div>
        `
        : `${conceptsHtml}${questionsHtml}`
    }
  `;

  document.getElementById("btn-summary-pdf")?.addEventListener("click", handleSummaryPdfExport);

  for (const btn of els.main.querySelectorAll("[data-sum-filter]")) {
    btn.addEventListener("click", () => {
      state.summaryFilter = btn.dataset.sumFilter;
      render();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-sum-open-cid]")) {
    btn.addEventListener("click", () => openConceptDetailById(btn.dataset.sumOpenCid, { fromTab: "summary", scrollY: window.scrollY }));
  }

  for (const btn of els.main.querySelectorAll("[data-sum-del-cid]")) {
    btn.addEventListener("click", async () => {
      const cid = btn.dataset.sumDelCid;
      const prev = state.conceptState.notes[cid] || {};
      state.conceptState.notes[cid] = { ...prev, pinned: false, favorite: false, updatedAt: getKstIsoNow() };
      await persistConceptState();
      notifyDbChanged("concept_note");
      showToast("개념을 암기 요약본에서 제거했습니다.");
      render();
    });
  }

  for (const btn of els.main.querySelectorAll("[data-sum-solve-qid]")) {
    btn.addEventListener("click", () => {
      startSession([btn.dataset.sumSolveQid], "요약 문제 복습", {
        examId: certId,
        quizMode: "instant",
        shortLabel: "요약 복습",
      });
    });
  }

  for (const btn of els.main.querySelectorAll("[data-sum-del-qid]")) {
    btn.addEventListener("click", async () => {
      const q = data.pinnedQuestions.find((x) => x.id === btn.dataset.sumDelQid);
      if (!q) return;
      await toggleQuestionSummaryPinAtomic(q);
      notifyDbChanged("pin_question");
      await refreshSnapshot();
      showToast("문제를 암기 요약본에서 제거했습니다. (오답노트·북마크 유지)");
      render();
    });
  }
}

// ---------------------------------------------------------------------------
// 5. SETTINGS TAB (콘텐츠 관리 · 학습 데이터 백업/복원 · 화면 설정 · 앱 정보) (REQ §20, §21)
// ---------------------------------------------------------------------------

async function handlePcTombstonesFileSelect(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    const res = await applyPcTombstonesAtomic(payload);
    notifyDbChanged("tombstones_confirm");
    await refreshSnapshot();
    showToast(`문항 정정·제외 목록 반영 완료 (적용 ${state.snapshot?.tombstones?.length ?? 0}건)`);
    render();
  } catch (err) {
    showToast(`문항 정정·제외 목록 반영 실패: ${err.message}`);
  }
}

async function handleBackupExport() {
  try {
    await refreshSnapshot();
    const backupObj = await buildBackupJson(state.snapshot);
    const jsonText = JSON.stringify(backupObj, null, 2) + "\n";
    const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    const filename = `studynote-backup-${nowTag}.json`;
    const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });

    // Try Web Share API with file on Android mobile first for convenient save/share; fallback to download
    let shared = false;
    if (typeof navigator !== "undefined" && navigator.canShare && typeof File !== "undefined") {
      try {
        const fileObj = new File([blob], filename, { type: "application/json" });
        if (navigator.canShare({ files: [fileObj] })) {
          await navigator.share({
            title: "합격노트 학습 기록 백업",
            files: [fileObj],
          });
          shared = true;
        }
      } catch (shareErr) {
        if (shareErr?.name === "AbortError") {
          return;
        }
      }
    }

    if (!shared) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    }

    await setSetting("backup_meta", { last_backup_at: backupObj.created_at, answers_since_backup: 0 });
    showToast(`백업 생성 완료: ${filename}`);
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
      showToast(`복원 거부: ${check.error}`);
      return;
    }
    state.pendingRestorePayload = check.payload;
    const d = check.diff;

    const compatNotes = [];
    if (d.missing_packs?.length > 0) {
      compatNotes.push(
        `미설치 통합팩 ${d.missing_packs.length}개 (${d.missing_packs.map((p) => p.pack_id).join(", ")}) — 복원 후 해당 팩을 설치하면 이력이 자동 연결됩니다.`
      );
    }
    if (d.version_mismatches?.length > 0) {
      compatNotes.push(
        `버전 차이 감지: ${d.version_mismatches
          .map((m) => `${m.pack_id}(백업 v${m.backup_version} ↔ 설치 v${m.installed_version})`)
          .join(", ")} — 문제 ID·개념 ID 기준으로 호환 복원됩니다.`
      );
    }
    if (d.active_session_detached_reason) {
      compatNotes.push(`${d.active_session_detached_reason} (학습 기록은 정상 복원되며 진행 중 세션만 분리됩니다.)`);
    }

    els.restoreModalBody.innerHTML = `
      <div class="banner success">무결성 체크섬(SHA-256) · 구조 · 건수 검증 통과</div>
      ${
        compatNotes.length > 0
          ? `<div class="banner warn" style="font-size:0.82rem;">${compatNotes.map((n) => `<div>• ${escapeHtml(n)}</div>`).join("")}</div>`
          : ""
      }
      <p class="helper-text">
        복원을 실행하면 현재 기기의 학습 기록이 아래 백업 파일 내용으로 교체됩니다. (오류 발생 시 기존 데이터 자동 보존)
      </p>
      <div class="responsive-table-wrap">
        <table class="data-table">
          <thead><tr><th>항목</th><th>현재 기기</th><th>백업 파일</th></tr></thead>
          <tbody>
            <tr><td>백업 일시</td><td>-</td><td>${escapeHtml(d.created_at.slice(0, 19).replace("T", " "))}</td></tr>
            <tr><td>선택 과목</td><td>-</td><td>${escapeHtml(EXAM_SHORT_LABELS[d.selected_exam] || d.selected_exam || "전체")}</td></tr>
            <tr><td>풀이 기록</td><td>${d.current_logs}건</td><td>${d.backup_logs}건</td></tr>
            <tr><td>오답노트</td><td>${d.current_wrong_notes}건</td><td>${d.backup_wrong_notes}건</td></tr>
            <tr><td>문제 북마크</td><td>${d.current_bookmarks}건</td><td>${d.backup_bookmarks}건</td></tr>
            <tr><td>암기 요약본</td><td>${d.current_summary}건</td><td>${d.backup_summary}건</td></tr>
            <tr><td>진행 중 퀴즈</td><td>-</td><td>${d.has_active_session ? "포함됨" : "없음"}</td></tr>
          </tbody>
        </table>
      </div>
    `;
    openModal("restore-modal");
  } catch (err) {
    showToast(`백업 읽기 실패: ${err.message}`);
  }
}

function renderSettingsView() {
  const activeCert = getActiveCert();
  const activePackIds = activeCert ? getActivePackIdsForExam(state.snapshot, activeCert.cert_id) : new Set();
  const data = activeCert ? getCertStudyData(activeCert.cert_id) : null;
  const stats = activeCert ? computeStudyStats(state.snapshot, activeCert.cert_id) : null;
  const reportedList = getActiveReports(state.snapshot.progressList);

  const activePackVersion =
    (state.snapshot.packs || []).find((p) => activePackIds.has(p.pack_id))?.pack_version || "-";

  els.main.innerHTML = `
    ${renderSnapshotSyncErrorBannerHtml()}
    <!-- [콘텐츠 관리] -->
    <div class="settings-group-title">콘텐츠 관리 (통합팩)</div>
    <div class="settings-list-card">
      <button id="btn-settings-import-any" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("upload")}
          <span>
            <div class="settings-row-title">통합팩 가져오기 / 업데이트 (.zip)</div>
            <div class="settings-row-sub">학습 콘텐츠 전용 ZIP 파일 (기기 로컬에만 저장)</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <label class="settings-row" for="input-tombstones-json">
        <span class="settings-row-left">
          ${svgIcon("monitor-sync")}
          <span>
            <div class="settings-row-title">문항 정정·제외 목록 반영</div>
            <div class="settings-row-sub">문항 정정·제외 목록 · 적용 ${state.snapshot.tombstones.length}건</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
    </div>
    <input id="input-tombstones-json" type="file" accept=".json,application/json" class="hidden" />

    <div class="card" style="padding:12px 14px;margin-top:10px;">
      <div style="font-size:0.82rem;font-weight:800;color:var(--text-muted);margin-bottom:6px;">
        설치된 콘텐츠 팩 (${state.snapshot.packs.length}개)
      </div>
      ${
        state.snapshot.packs.length === 0
          ? `<p class="muted" style="margin:4px 0;">설치된 팩이 없습니다. 위 버튼으로 로컬 ZIP 파일을 추가해 주세요.</p>`
          : state.snapshot.packs
              .map((p) => {
                const isActive = activePackIds.has(p.pack_id);
                return `
                  <div class="list-item">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.88rem;">
                        ${escapeHtml(p.name || p.title || p.pack_id)}
                        <span class="pack-status-badge ${isActive ? "active" : "inactive"}">${
                          isActive ? "활성" : "이전 팩"
                        }</span>
                      </div>
                      <div class="muted" style="font-size:0.75rem;">
                        ${escapeHtml(p.pack_id)} · v${escapeHtml(p.pack_version)} · 개념 ${p.concept_count || 0} · 문항 ${p.question_count || 0}
                      </div>
                    </div>
                    <button class="btn btn-secondary btn-xs" data-delete-pack="${escapeHtml(p.pack_id)}" type="button">삭제</button>
                  </div>
                `;
              })
              .join("")
      }
    </div>

    <!-- [학습 데이터 관리] -->
    <div class="settings-group-title">학습 데이터 관리 (백업 · 복원)</div>
    <div class="settings-list-card">
      <button id="btn-export-backup" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("download")}
          <span>
            <div class="settings-row-title">학습 기록 백업 파일 생성</div>
            <div class="settings-row-sub">풀이 이력 · 오답노트 · 북마크 · 암기요약 · 진행 중 퀴즈 저장</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <label class="settings-row" for="input-restore-json">
        <span class="settings-row-left">
          ${svgIcon("upload")}
          <span>
            <div class="settings-row-title">학습 기록 백업 복원</div>
            <div class="settings-row-sub">백업 JSON 무결성·버전 검증 후 안전 복원</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("bar-chart")}
          <span>
            <div class="settings-row-title">현재 학습 데이터 현황</div>
            <div class="settings-row-sub">
              풀이 ${stats?.totalSubmissions || 0}회 · 오답노트 ${data?.wrongRows.length || 0} · 북마크 ${data?.bookmarkRows.length || 0} · 암기요약 ${data?.manualSummaryCount || 0}
            </div>
          </span>
        </span>
      </div>
      <button id="btn-reset-learning-data" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("refresh")}
          <span>
            <div class="settings-row-title" style="color:var(--danger);">학습 기록만 초기화</div>
            <div class="settings-row-sub">설치된 콘텐츠 팩은 유지하고 풀이·오답·북마크·요약만 초기화</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
    </div>
    <input id="input-restore-json" type="file" accept=".json,application/json" class="hidden" />

    <!-- [화면 설정] -->
    <div class="settings-group-title">화면 설정</div>
    <div class="settings-list-card">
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
          ${svgIcon("type")}
          <span class="settings-row-title">글자 크기</span>
        </span>
        <div class="seg-mini" role="group" aria-label="글자 크기 선택">
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 1 ? "active" : ""}" data-font-btn="1" type="button">작게</button>
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 2 ? "active" : ""}" data-font-btn="2" type="button">보통</button>
          <button class="seg-mini-btn ${state.uiPrefs.fontScale === 3 ? "active" : ""}" data-font-btn="3" type="button">크게</button>
        </div>
      </div>
    </div>

    <!-- [앱 정보] -->
    <div class="settings-group-title">앱 정보</div>
    <div class="settings-list-card">
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("cpu")}
          <span>
            <div class="settings-row-title">합격노트 (StudyNote)</div>
            <div class="settings-row-sub">
              앱 v${APP_VERSION} · 콘텐츠 v${escapeHtml(activePackVersion)} · ${state.swReady ? "오프라인 준비 완료" : "로컬 실행"}
            </div>
          </span>
        </span>
        <span class="muted" style="font-size:0.76rem;font-weight:700;">신고 ${reportedList.length}건</span>
      </div>
      <button id="btn-app-check-update" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("refresh")}
          <span>
            <div class="settings-row-title">업데이트 확인 · 새로고침</div>
            <div class="settings-row-sub">최신 앱 버전을 확인하고 즉시 다시 불러옵니다 (학습 기록 유지)</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <div class="settings-row static-row">
        <span class="settings-row-left">
          ${svgIcon("file-text")}
          <span>
            <div class="settings-row-title">저작권 · 출처 및 오픈소스 라이선스</div>
            <div class="settings-row-sub">
              빈 앱 셸(외부 서버 전송 없음) · 사실 출처: 한국학중앙연구원·국사편찬위원회·국가유산청 · 사진: Wikimedia Commons(개별 라이선스 표기) · 아이콘: Lucide(ISC) · 수식: KaTeX(MIT)
            </div>
          </span>
        </span>
      </div>
    </div>
  `;

  bindSnapshotSyncRetryButton();

  document.getElementById("btn-settings-import-any")?.addEventListener("click", () => {
    els.globalZipInput?.click();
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

  document.getElementById("btn-reset-learning-data")?.addEventListener("click", async () => {
    const ok1 = confirm("풀이 이력, 오답노트, 북마크, 암기 요약본을 모두 초기화할까요? (먼저 백업을 권장합니다)");
    if (!ok1) return;
    const ok2 = confirm("정말 초기화하시겠습니까? 이 작업은 백업 파일 없이 되돌릴 수 없습니다.");
    if (!ok2) return;
    const outcome = await executeRestoreCommitFlow({
      abortPreRestoreQueue: async () => {
        const g = state.quizSync.getGeneration();
        state.quizSync.markAborted(g, "reset");
        await state.quizSync.flushFor(g);
      },
      commitRestore: () => resetLearningDataAtomic(),
      invalidateLocalState: () => invalidateAllLocalQuizState(true),
      broadcastRestore: () => notifyDbChanged("reset_learning"),
      refreshAfterCommit: () => refreshSnapshot(),
    });
    if (outcome.status === "restore_failed") {
      showToast(`초기화 실패: ${outcome.error?.message || "저장소 오류"}`);
      return;
    }
    if (outcome.status === "restored_refresh_failed") {
      state.snapshotSyncError =
        "학습 기록 초기화는 완료되었으나 화면 조회에 실패했습니다. '화면 다시 불러오기'를 눌러 주세요.";
      showToast("초기화는 완료되었습니다. 화면 다시 불러오기를 눌러 주세요.");
    } else {
      state.snapshotSyncError = null;
      showToast("학습 기록을 초기화했습니다. 설치된 콘텐츠 팩은 유지되었습니다.");
    }
    render();
  });

  for (const btn of els.main.querySelectorAll("[data-delete-pack]")) {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.deletePack;
      if (!confirm(`콘텐츠 팩 '${pid}'을(를) 삭제할까요? (기존 학습 기록은 보존됩니다)`)) return;
      const outcome = await executeRestoreCommitFlow({
        abortPreRestoreQueue: async () => {
          const g = state.quizSync.getGeneration();
          state.quizSync.markAborted(g, "pack_delete");
          await state.quizSync.flushFor(g);
        },
        commitRestore: () => deletePackAtomic(pid),
        invalidateLocalState: () => {
          invalidateAllLocalQuizState(true);
          // Prune deleted pack from in-memory snapshot immediately so stale pack data cannot be reused if refresh fails (Codex §168 #1)
          if (state.snapshot) {
            state.snapshot.packs = (state.snapshot.packs || []).filter((p) => p.pack_id !== pid);
            state.snapshot.packMap?.delete(pid);
            state.snapshot.questions = (state.snapshot.questions || []).filter((q) => q._pack_id !== pid);
            state.snapshot.concepts = (state.snapshot.concepts || []).filter((c) => c._pack_id !== pid);
            if (state.snapshot.storedConceptMap) {
              for (const [cid, c] of state.snapshot.storedConceptMap.entries()) {
                if (c?._pack_id === pid) state.snapshot.storedConceptMap.delete(cid);
              }
            }
          }
        },
        broadcastRestore: () => notifyDbChanged("pack_delete"),
        refreshAfterCommit: () => refreshSnapshot(),
      });
      if (outcome.status === "restore_failed") {
        showToast(`팩 삭제 실패: ${outcome.error?.message || "저장소 오류"}`);
        return;
      }
      if (outcome.status === "restored_refresh_failed") {
        state.snapshotSyncError =
          "팩 삭제는 완료되었으나 화면 조회에 실패했습니다. '화면 다시 불러오기'를 눌러 주세요.";
        showToast("팩 삭제는 완료되었습니다. 화면 다시 불러오기를 눌러 주세요.");
      } else {
        state.snapshotSyncError = null;
        showToast(`팩 삭제 완료: ${outcome.result.pack_id} (학습 기록 보존됨)`);
      }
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

  document.getElementById("btn-app-check-update")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn?.disabled) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      showToast("오프라인 상태입니다. 인터넷에 연결된 상태에서 다시 눌러 주세요.");
      return;
    }
    if (btn) btn.disabled = true;
    showToast("최신 앱 버전을 확인하고 있습니다...");
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
          const installing = reg.installing || reg.waiting;
          if (installing && installing.state !== "activated") {
            await Promise.race([
              new Promise((resolve) => {
                installing.addEventListener("statechange", () => {
                  if (installing.state === "installed" || installing.state === "activated" || installing.state === "redundant") {
                    resolve();
                  }
                });
              }),
              new Promise((resolve) => setTimeout(resolve, 4000)),
            ]);
          }
        }
      }
    } catch {
      // Proceed with reload even if SW update check throws transiently
    }
    window.location.reload();
  });

  document.getElementById("btn-toggle-dark")?.addEventListener("click", async () => {
    state.uiPrefs.theme = state.uiPrefs.theme === "dark" ? "light" : "dark";
    await setSetting("ui_prefs", state.uiPrefs);
    applyUiPrefs();
    render();
  });
}

// ---------------------------------------------------------------------------
// Official Past Exam Modal Helper (Preserved)
// ---------------------------------------------------------------------------

function openPastExamModal(examId, existingQuestion = null) {
  const cfg = EXAM_PAST_CONFIG[examId];
  if (!cfg || cfg.enabled !== true) {
    showToast(cfg?.reason || "이 자격증은 공식 기출 직접 등록을 지원하지 않습니다.");
    return;
  }
  state.editingPastQuestion = existingQuestion || null;
  els.pastModalTitle.textContent = existingQuestion
    ? `${EXAM_SHORT_LABELS[examId] || examId} 기출 수정`
    : `${EXAM_SHORT_LABELS[examId] || examId} 공식 기출 등록`;

  const unitSel = document.getElementById("past-unit");
  const mergedUnits = new Map();
  for (const du of cfg.defaultUnits || []) mergedUnits.set(du.unit_id, du);
  for (const u of state.snapshot.unitMap.values()) {
    if (u.exam_id === examId) mergedUnits.set(u.unit_id, u);
  }
  unitSel.innerHTML = Array.from(mergedUnits.values())
    .sort((a, b) => (a.order || 99) - (b.order || 99))
    .map((u) => `<option value="${escapeHtml(u.unit_id)}">${escapeHtml(u.title)}</option>`)
    .join("");

  const ref0 = existingQuestion?.references?.[0];
  document.getElementById("past-round").value = existingQuestion?.past_exam?.exam_round || "";
  document.getElementById("past-number").value = existingQuestion?.past_exam?.question_number || "";
  document.getElementById("past-date").value = existingQuestion?.past_exam?.exam_date || "";
  unitSel.value = existingQuestion?.unit_id || cfg.defaultUnitId;
  document.getElementById("past-org").value = ref0?.org || cfg.defaultOrg || "";
  document.getElementById("past-source-ref").value = ref0?.url_or_biblio || cfg.defaultSourceHint || "";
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
  document.getElementById("past-confirm-source").checked = false;
  document.getElementById("past-confirm-rights").checked = false;
  openModal("past-exam-modal");
}

// ---------------------------------------------------------------------------
// Pull-to-Refresh & Pinch-Zoom Guard Outside Zoom Viewer (REQ §2, §3)
// ---------------------------------------------------------------------------

function wireMobileTouchGuards() {
  let startY = 0;
  document.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 1) {
        startY = e.touches[0].clientY;
      }
    },
    { passive: true }
  );

  document.addEventListener(
    "touchmove",
    (e) => {
      // Allow free pinch/drag inside dedicated fullscreen zoom viewer
      if (e.target && e.target.closest && e.target.closest("#image-zoom-stage")) {
        return;
      }
      // Block unintended 2-finger pinch-zoom on normal app screens (REQ §3)
      if (e.touches.length > 1) {
        e.preventDefault();
        return;
      }
      // Block Pull-to-Refresh when already at top and pulling down (REQ §2)
      const deltaY = e.touches[0].clientY - startY;
      const inScrollableModal = e.target && e.target.closest && e.target.closest(".modal-card");
      if (!inScrollableModal && window.scrollY <= 0 && deltaY > 0) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  // Prevent iOS Safari gesturestart pinch-zoom outside viewer
  document.addEventListener(
    "gesturestart",
    (e) => {
      if (!e.target?.closest?.("#image-zoom-stage")) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
}

// ---------------------------------------------------------------------------
// Main Render Dispatcher & Global Event Wiring
// ---------------------------------------------------------------------------

function render() {
  if (!state.snapshot) return;
  if (state.tab === "home") renderHomeView();
  else if (state.tab === "concepts") renderConceptsView();
  else if (state.tab === "study") renderQuizHubView();
  else if (state.tab === "summary") renderSummaryView();
  else if (state.tab === "settings") renderSettingsView();
  else if (state.tab === "quiz") renderQuizView();
}

function wireGlobalEvents() {
  // Bottom 5-tab navigation
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.addEventListener("click", () => {
      const targetTab = btn.dataset.tab;
      if (targetTab !== "concepts") {
        state.conceptReturnContext = null;
      }
      if (targetTab === "concepts" && state.tab === "concepts") {
        state.conceptNav = { level: "parts", partKey: null, chapterKey: null, focusConceptId: null, revealedCloze: new Set() };
      }
      if (targetTab === "study" && state.tab === "study") {
        state.quizSubView = "hub";
      }
      setTab(targetTab);
    });
  }

  els.btnCertSwitcher?.addEventListener("click", openCertSwitcherSheet);
  els.btnOpenSearch?.addEventListener("click", openSearchModal);

  els.btnTopTheme?.addEventListener("click", async () => {
    state.uiPrefs.theme = state.uiPrefs.theme === "dark" ? "light" : "dark";
    await setSetting("ui_prefs", state.uiPrefs);
    applyUiPrefs();
    render();
  });

  els.btnBack?.addEventListener("click", () => {
    handleAndroidBackAction();
  });

  // Android Hardware Back & Gesture Back Listener — TRUE SPA History Pop (ZERO pushState in popstate! v1.6.0)
  window.addEventListener("popstate", (ev) => {
    if (state.suppressNextPop) {
      state.suppressNextPop = false;
      if (state.pendingHistoryReplace && typeof window.history?.replaceState === "function") {
        const entryToSync = state.pendingHistoryReplace;
        state.pendingHistoryReplace = null;
        window.history.replaceState(entryToSync, "");
      }
      return;
    }
    applySpaHistoryState(ev.state);
  });

  // Active Session Conflict Modal Handlers (Codex §150 #3, §156 #2, §164 #1)
  els.btnConflictResume?.addEventListener("click", () => {
    state.pendingNewSession = null;
    closeModal("session-conflict-modal");
    resumeActiveQuizFromLatest().catch(() => {});
  });

  els.btnConflictReplace?.addEventListener("click", async () => {
    const req = state.pendingNewSession;
    state.pendingNewSession = null;
    closeModal("session-conflict-modal");
    if (req) {
      await startSession(req.questionIds, req.modeLabel, req.options);
    }
  });

  // Instant Quiz Ungraded / Blocked Exit Confirm Modal Handlers (Codex §152 #2, §174 #1)
  els.btnFinishGotoUngraded?.addEventListener("click", async () => {
    const mode = state.pendingFinishTarget?.mode || "instant_ungraded";
    const target = state.pendingUngradedIndex;
    invalidateFinishConfirmModal();
    if (mode === "blocked_abandon") {
      exitBlockedQuizPreservingProgress();
      return;
    }
    if (target >= 0) {
      await jumpToQuizIndex(target);
    }
  });

  els.btnFinishForceEnd?.addEventListener("click", async () => {
    const pinnedTarget = state.pendingFinishTarget;
    invalidateFinishConfirmModal();
    if (!pinnedTarget) return;
    const msg =
      pinnedTarget.mode === "blocked_abandon"
        ? "출제 차단으로 채점 없이 퀴즈를 종료했습니다."
        : "미채점 문항을 남기고 퀴즈를 종료했습니다.";
    await finishQuizSessionNow(msg, pinnedTarget);
  });

  els.btnHeaderJump?.addEventListener("click", openQuizJumpModal);
  els.btnMockSubmitTop?.addEventListener("click", handleBulkMockSubmit);

  els.globalZipInput?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0], null);
    e.target.value = "";
  });

  els.globalSearchInput?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      renderGlobalSearchResults(state.searchQuery);
    }, 200);
  });

  for (const zbtn of els.imageModal.querySelectorAll("[data-zoom-scale]")) {
    zbtn.addEventListener("click", () => setZoomScale(Number(zbtn.dataset.zoomScale)));
  }

  for (const closeEl of document.querySelectorAll("[data-close-modal]")) {
    closeEl.addEventListener("click", () =>
      closeModal(closeEl.dataset.closeModal, { userBack: true })
    );
  }

  els.pastExamForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const activeCert = getActiveCert();
    const examId = activeCert?.cert_id || "kh-advanced";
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
      await saveUserPastQuestionAtomic(built.question);
      state.editingPastQuestion = null;
      closeModal("past-exam-modal");
      notifyDbChanged("past_exam_save");
      await refreshSnapshot();
      showToast("공식 기출을 로컬에 저장했습니다.");
      render();
    } catch (err) {
      showToast(`기출 저장 실패: ${err.message}`);
    }
  });

  els.reportForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const target = state.reportTargetQuestion;
    if (!target) return;
    await reportQuestionAtomic(target, els.reportReason.value, els.reportNote.value);
    closeModal("report-modal");
    state.reportTargetQuestion = null;
    notifyDbChanged("report");
    await refreshSnapshot();
    showToast(`${target.id} 오류 신고 완료 · 숨김 처리되었습니다.`);
    render();
  });

  els.btnConfirmRestore?.addEventListener("click", async () => {
    if (state.restoreBusy || !state.pendingRestorePayload) return;
    const payloadToRestore = state.pendingRestorePayload;
    state.restoreBusy = true;
    try {
      const outcome = await executeRestoreCommitFlow({
        abortPreRestoreQueue: async () => {
          const g = state.quizSync.getGeneration();
          state.quizSync.markAborted(g, "restore");
          await state.quizSync.flushFor(g);
        },
        commitRestore: () => restoreBackupAtomic(payloadToRestore),
        invalidateLocalState: () => {
          state.pendingRestorePayload = null;
          closeModal("restore-modal");
          invalidateAllLocalQuizState(true);
        },
        broadcastRestore: () => notifyDbChanged("backup_restore"),
        refreshAfterCommit: () => refreshSnapshot(),
      });

      if (outcome.status === "restore_failed") {
        showToast(`복원 실패: ${outcome.error?.message || "백업 복원 오류"}`);
        return;
      }

      if (outcome.status === "restored_refresh_failed") {
        state.snapshotSyncError =
          "백업 복원은 완료되었으나 화면 조회에 실패했습니다. '화면 다시 불러오기'를 눌러 주세요. (재조회 시 복원은 다시 실행되지 않습니다)";
        showToast("복원은 완료되었습니다. 화면 조회에 실패해 다시 불러오기가 필요합니다.");
        render();
        return;
      }

      state.snapshotSyncError = null;
      const res = outcome.result;
      showToast(
        res.detached_active_session_reason
          ? `복원 완료 (기록 ${res.restored_logs}건 · 미설치/판본 불일치 진행 세션은 안전 분리됨)`
          : `복원 완료 (기록 ${res.restored_logs}건 복원)`
      );
      render();
    } finally {
      state.restoreBusy = false;
    }
  });

  if (syncChannel) {
    syncChannel.onmessage = (ev) => {
      const detailReason = typeof ev?.data?.reason === "string" ? ev.data.reason : "";
      const eventTs = ev?.data?.ts ?? null;
      const eventId = typeof ev?.data?.event_id === "string" ? ev.data.event_id : null;
      revalidateActiveView("cross_tab", detailReason, eventTs, eventId).catch(() => {});
    };
  }
  window.addEventListener("storage", (e) => {
    if (e.key === "studynote_sync_ping") {
      let detailReason = "";
      let eventTs = null;
      let eventId = null;
      try {
        const parsed = JSON.parse(e.newValue || "{}");
        if (typeof parsed?.reason === "string") detailReason = parsed.reason;
        if (parsed?.ts !== undefined) eventTs = parsed.ts;
        if (typeof parsed?.event_id === "string") eventId = parsed.event_id;
      } catch {
        // Ignore malformed storage payload
      }
      revalidateActiveView("cross_tab_storage", detailReason, eventTs, eventId).catch(() => {});
    }
  });
  window.addEventListener("beforeprint", () => {
    if (!summaryPrint.isAuthorizedForPrint()) {
      clearSummaryPrintSheet("unauthorized_beforeprint");
    }
  });
  window.addEventListener("afterprint", () => {
    clearSummaryPrintSheet("afterprint");
  });
  window.addEventListener("pagehide", () => {
    clearSummaryPrintSheet("pagehide");
  });
  window.addEventListener("focus", () => {
    if (summaryPrint.hasPrintBeenInvoked()) {
      clearSummaryPrintSheet("window_focus_after_print");
    }
  });
  if (typeof window.matchMedia === "function") {
    const printMql = window.matchMedia("print");
    const onPrintMediaChange = (ev) => {
      if (!ev.matches && summaryPrint.isAuthorizedForPrint()) {
        clearSummaryPrintSheet("media_print_end");
      }
    };
    if (typeof printMql.addEventListener === "function") {
      printMql.addEventListener("change", onPrintMediaChange);
    } else if (typeof printMql.addListener === "function") {
      printMql.addListener(onPrintMediaChange);
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (summaryPrint.hasPrintBeenInvoked()) {
        clearSummaryPrintSheet("visibility_after_print");
      }
      const nowKst = getKstDateString();
      if (nowKst !== state.currentKstDate) {
        state.currentKstDate = nowKst;
        revalidateActiveView("kst_midnight").catch(() => {});
      }
    }
  });

  wireInteractiveZoomGestures();
  wireMobileTouchGuards();
}

async function boot() {
  wireGlobalEvents();
  await initOfflineKatex();
  await refreshSnapshot();
  scheduleNextKstMidnightCheck();
  registerServiceWorkerAsync().then(() => {
    if (state.tab === "settings") render();
  });
  requestPersistentStorage();
  initSpaHistoryRoot();
  setTab("home", { skipHistory: true });
}

boot().catch((err) => {
  console.error(err);
  if (els.main) {
    els.main.innerHTML = `<div class="banner danger">앱 초기화 오류: ${escapeHtml(err.message)}</div>`;
  }
});
