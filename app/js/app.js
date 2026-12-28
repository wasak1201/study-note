import {
  APP_VERSION,
  DEFAULT_ACCENT_COLOR,
  EXAM_LABELS,
  EXAM_PAST_CONFIG,
  EXAM_SHORT_LABELS,
  MASTERY_LABELS,
  PACK_TYPE_LABELS,
  QUESTION_TYPE_LABELS,
  REPORT_REASON_LABELS,
  STUDY_TYPE_LABELS,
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
  recordMockSubmissionBulkAtomic,
  recordSubmissionAtomic,
  reportQuestionAtomic,
  restoreBackupAtomic,
  saveUserPastQuestionAtomic,
  setMasteryAtomic,
  setSetting,
  toggleQuestionSummaryPinAtomic,
  validatePackTypeAndContents,
} from "./db.js";
import { checkQuestionEligibility, isRevisionReported } from "./guard.js";
import {
  buildMasteryExportJson,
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
  renderConceptDetailHtml,
  renderConceptInlineHtml,
  renderConceptVisualHtml,
  renderResponsiveTableHtml,
} from "./concepts.js";
import {
  buildSummaryPrintHtml,
  detectZipPackFormat,
  getInstalledCerts,
  normalizeAccentColor,
  parseStandardCertZipEntries,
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
  if (KNOWN_SVG_ICONS.has(raw)) {
    return svgIcon(raw, cls);
  }
  if (raw && raw.length <= 4) {
    return `<span aria-hidden="true">${escapeHtml(raw)}</span>`;
  }
  return svgIcon("book-open", cls);
}

const CHEVRON_RIGHT_SVG = svgIcon("chevron-right");

const state = {
  tab: "home", // "home" | "concepts" | "study" | "summary" | "settings" | "quiz"
  prevTab: "home",
  snapshot: null,
  uiPrefs: { fontScale: 2, theme: "light", selectedExam: "" },
  conceptNav: {
    level: "parts", // "parts" | "chapters" | "detail"
    partKey: null,
    chapterKey: null,
    conceptId: null,
    revealedCloze: new Set(),
  },
  conceptState: {
    viewMode: "summary",
    lastConceptId: null,
    lastExamId: null,
    lastScrollY: 0,
    notes: {},
  },
  conceptReturnContext: null,
  quizForm: {
    mockCount: 20,
    partKey: "",
    chapterKey: "",
    partCount: 10,
    partOrder: "random",
    expandedPastRound: null,
  },
  summaryFilter: "all", // "all" | "concepts" | "questions" | "wrong"
  editingPastQuestion: null,
  quiz: null,
  pendingRestorePayload: null,
  reportTargetQuestion: null,
  objectUrls: [],
  swReady: false,
  storagePersisted: false,
  currentKstDate: getKstDateString(),
  searchQuery: "",
  searchTimer: null,
  zoomScale: 100,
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
  btnOpenSettings: document.getElementById("btn-open-settings"),
  btnOpenSearch: document.getElementById("btn-open-search"),
  btnTopTheme: document.getElementById("btn-top-theme"),
  topThemeIco: document.getElementById("top-theme-ico"),
  quizTopActions: document.getElementById("quiz-top-actions"),
  quizTimerPill: document.getElementById("quiz-timer-pill"),
  btnMockSubmitTop: document.getElementById("btn-mock-submit-top"),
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

function getActiveCert() {
  const certs = getInstalledCerts(state.snapshot);
  if (certs.length === 0) return null;
  const sel = state.uiPrefs.selectedExam;
  return certs.find((c) => c.cert_id === sel) || certs[0];
}

function applyUiPrefs() {
  const isDark = state.uiPrefs.theme === "dark";
  const activeCert = getActiveCert();
  const accent = normalizeAccentColor(activeCert?.accent_color, DEFAULT_ACCENT_COLOR);

  document.documentElement.style.setProperty("--cert-accent", accent);
  document.body.dataset.fontScale = String(state.uiPrefs.fontScale || 2);
  document.body.dataset.theme = isDark ? "dark" : "light";

  if (els.metaThemeColor) {
    els.metaThemeColor.setAttribute("content", isDark ? "#161513" : "#F7F5F0");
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
  applyUiPrefs();
}

async function persistConceptState() {
  await setSetting("concept_state", state.conceptState);
  if (state.snapshot?.settings) {
    state.snapshot.settings.concept_state = structuredClone(state.conceptState);
  }
}

async function switchActiveCert(certId) {
  state.uiPrefs.selectedExam = certId;
  state.conceptNav = {
    level: "parts",
    partKey: null,
    chapterKey: null,
    conceptId: null,
    revealedCloze: new Set(),
  };
  state.quizForm.partKey = "";
  state.quizForm.chapterKey = "";
  state.quizForm.expandedPastRound = null;
  state.conceptReturnContext = null;
  await setSetting("ui_prefs", state.uiPrefs);
  applyUiPrefs();
  closeModal("cert-sheet-modal");
  if (state.tab === "quiz") {
    state.quiz = null;
    setTab("home");
  } else {
    render();
  }
}

// ---------------------------------------------------------------------------
// Timers (Elapsed Timer for Mock Exam + KST Midnight Revalidation)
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

let quizElapsedTimer = null;
function clearQuizTimer() {
  if (quizElapsedTimer) {
    clearInterval(quizElapsedTimer);
    quizElapsedTimer = null;
  }
}

function formatMmSs(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function startQuizTimerIfNeeded() {
  clearQuizTimer();
  const sess = state.quiz?.session;
  if (!sess || sess.quiz_mode !== "mock") {
    els.quizTimerPill.classList.add("hidden");
    return;
  }
  const renderTick = () => {
    if (!state.quiz || state.tab !== "quiz") {
      clearQuizTimer();
      return;
    }
    const endMs = sess.mock_submitted && sess.mock_finished_ms ? sess.mock_finished_ms : Date.now();
    const startMs = sess.started_ms || Date.now();
    const elapsedSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
    els.quizTimerPill.classList.remove("hidden");
    els.quizTimerPill.textContent = formatMmSs(elapsedSec);
    if (sess.mock_submitted) {
      clearQuizTimer();
    }
  };
  renderTick();
  if (!sess.mock_submitted) {
    quizElapsedTimer = setInterval(renderTick, 1000);
  }
}

async function revalidateActiveView(reason = "") {
  if (!state.snapshot) return;
  await refreshSnapshot();
  if (reason === "kst_midnight" && state.tab === "quiz") {
    showToast("한국 시간 자정이 경과하여 문항 상태를 다시 확인했습니다.");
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
// Tab Navigation & Top Bar Chrome
// ---------------------------------------------------------------------------

function setTab(tabName, options = {}) {
  revokeObjectUrls();
  if (tabName !== "quiz") {
    clearQuizTimer();
    if (!options.keepPrevTab && tabName !== "settings") {
      state.prevTab = tabName;
    }
  }
  state.tab = tabName;

  const isQuiz = tabName === "quiz";
  const isSettings = tabName === "settings";

  els.btnBack.classList.toggle("hidden", !isQuiz && !isSettings);
  els.btnCertSwitcher.classList.toggle("hidden", isQuiz || isSettings);
  els.headerTitle.classList.toggle("hidden", !isSettings);
  els.btnHeaderJump.classList.toggle("hidden", !isQuiz);
  els.quizTopActions.classList.toggle("hidden", !isQuiz);
  els.globalTopActions.classList.toggle("hidden", isQuiz || isSettings);
  els.quizProgressTrack.classList.toggle("hidden", !isQuiz);
  els.quizBottomBar.classList.toggle("hidden", !isQuiz);
  els.bottomNav.classList.toggle("hidden", isSettings);
  els.main.classList.toggle("quiz-mode", isQuiz);

  if (isSettings) {
    els.headerTitle.textContent = "팩 관리 · 설정";
  }

  const activeNavTab = isQuiz ? "study" : tabName;
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === activeNavTab);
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
      });

      state.uiPrefs.selectedExam = parsed.manifest.cert_id;
      await setSetting("ui_prefs", state.uiPrefs);
      notifyDbChanged("pack_import");
      await refreshSnapshot();
      closeModal("cert-sheet-modal");
      showToast(
        `'${parsed.manifest.name}' 팩 불러오기 완료 (개념 ${summary.concept_count} · 문항 ${summary.question_count} · 자료 ${mediaEntries.length})`
      );
      if (state.tab === "settings") render();
      else setTab("home");
      return;
    }

    // Legacy StudyNote .studynote.zip path (100% preserved)
    const manifestText = zip.getText("manifest.json");
    const questionsText = zip.getText("questions.json");
    const conceptsText = zip.getText("concepts.json");
    const tombstonesText = zip.getText("tombstones.json");

    if (!manifestText || (!questionsText && !conceptsText)) {
      throw new Error("필수 파일(manifest.json 및 questions.json/concepts.json 또는 raw/)이 누락된 ZIP입니다.");
    }
    if (!tombstonesText) {
      throw new Error("필수 파일(tombstones.json)이 누락되었습니다. 표준 자격증 ZIP 또는 최신 StudyNote 팩을 선택해 주세요.");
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

    const firstExam = manifest.cert_id || manifest.exam_ids?.[0] || questions[0]?.exam_id || concepts[0]?.exam_id;
    if (firstExam) {
      state.uiPrefs.selectedExam = firstExam;
      await setSetting("ui_prefs", state.uiPrefs);
    }

    notifyDbChanged("pack_import");
    await refreshSnapshot();
    closeModal("cert-sheet-modal");
    showToast(
      `${PACK_TYPE_LABELS[summary.pack_type] || "학습 팩"} 설치 완료 (${summary.pack_id}@${summary.pack_version}, 개념 ${summary.concept_count} · 문항 ${summary.question_count})`
    );
    render();
  } catch (err) {
    showToast(`ZIP 불러오기 실패: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Empty Shell Prompt (Shown When 0 Packs Loaded)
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

// ---------------------------------------------------------------------------
// Active Cert Summary & Concept Hierarchy Helpers
// ---------------------------------------------------------------------------

function getCertPinnedAndWrongData(certId) {
  const catalog = buildVerifiedConceptCatalog(state.snapshot);
  const examConcepts = catalog.concepts.filter((c) => c.examId === certId);
  const notesMap = state.conceptState.notes || {};
  const pinnedConcepts = examConcepts.filter(
    (c) => notesMap[c.conceptId]?.pinned || notesMap[c.conceptId]?.favorite
  );

  const { eligible } = partitionQuestionsByGuard(state.snapshot, certId);
  const eligibleMap = new Map(eligible.map((q) => [q.id, q]));

  const pinnedQuestions = [];
  const wrongQuestions = [];

  for (const q of eligible) {
    const p = state.snapshot.progressMap.get(q.id);
    if (!p) continue;
    if (p.pinned_summary || p.favorite) {
      pinnedQuestions.push(q);
    }
    if (p.unresolved) {
      wrongQuestions.push(q);
    }
  }

  return {
    catalog,
    examConcepts,
    eligible,
    eligibleMap,
    pinnedConcepts,
    pinnedQuestions,
    wrongQuestions,
    totalSummaryCount: pinnedConcepts.length + pinnedQuestions.length + wrongQuestions.length,
  };
}

function buildPartChapterTree(concepts) {
  const partMap = new Map();
  const notesMap = state.conceptState.notes || {};

  for (const c of concepts) {
    const pKey = c.partLabel || c.unitTitle || c.unitId || "기본 파트";
    if (!partMap.has(pKey)) {
      partMap.set(pKey, {
        partKey: pKey,
        partTitle: pKey,
        order: c.unitOrder ?? 99,
        chapters: new Map(),
        conceptCount: 0,
        doneCount: 0,
      });
    }
    const part = partMap.get(pKey);
    part.conceptCount++;
    if (notesMap[c.conceptId]?.completed) part.doneCount++;

    const chKey = c.chapterId || c.chapterTitle || c.conceptId;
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

// ---------------------------------------------------------------------------
// Cert Switcher Bottom Sheet & Global 200ms Debounced Search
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
            const data = getCertPinnedAndWrongData(c.cert_id);
            return `
              <button class="cert-sheet-item ${isActive ? "active" : ""}" type="button" data-select-cert="${escapeHtml(
              c.cert_id
            )}">
                <span class="cert-dropdown-icon" style="background:color-mix(in srgb, ${escapeHtml(
                  c.accent_color
                )} 14%, #fff);color:${escapeHtml(c.accent_color)};">
                  ${renderCertIconHtml(c.icon, "ico-sm")}
                </span>
                <span style="flex:1;min-width:0;">
                  <div style="font-weight:800;font-size:0.95rem;">${escapeHtml(c.name)}</div>
                  <div class="muted" style="font-size:0.78rem;">
                    개념 ${data.examConcepts.length} · 문항 ${data.eligible.length} · ${escapeHtml(
              STUDY_TYPE_LABELS[c.study_type] || c.study_type
            )}
                  </div>
                </span>
                <span class="cert-color-dot" style="background:${escapeHtml(c.accent_color)};"></span>
              </button>
            `;
          })
          .join("");

  els.certSheetBody.innerHTML = `
    ${itemsHtml}
    <button id="btn-sheet-add-zip" class="btn btn-primary btn-block" type="button" style="margin-top:8px;">
      ${svgIcon("plus", "ico-sm")}
      <span>내 기기에서 새 자격증 ZIP 추가</span>
    </button>
  `;

  for (const btn of els.certSheetBody.querySelectorAll("[data-select-cert]")) {
    btn.addEventListener("click", () => switchActiveCert(btn.dataset.selectCert));
  }
  document.getElementById("btn-sheet-add-zip")?.addEventListener("click", () => {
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
    els.globalSearchResults.innerHTML = `<p class="helper-text">검색어를 입력하면 <strong>${escapeHtml(
      activeCert.short_name
    )}</strong>의 개념과 문제를 빠르게 찾습니다.</p>`;
    return;
  }

  const data = getCertPinnedAndWrongData(activeCert.cert_id);
  const notesMap = state.conceptState.notes || {};

  const matchedConcepts = data.examConcepts
    .filter((c) => {
      const hay = [
        c.title,
        c.partLabel,
        c.chapterTitle,
        c.shortSummary,
        c.detail,
        c.pitfalls,
        c.memoryTip,
        notesMap[c.conceptId]?.memo || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(qNorm);
    })
    .slice(0, 18);

  const matchedQuestions = data.eligible
    .filter((q) => {
      const hay = [
        q.id,
        q.stem,
        q.stimulus_box || "",
        ...(q.choices || []).map((ch) => ch.text),
        q.explanation?.core || "",
        q.explanation?.memory_tip || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(qNorm);
    })
    .slice(0, 15);

  if (matchedConcepts.length === 0 && matchedQuestions.length === 0) {
    els.globalSearchResults.innerHTML = `<p class="helper-text">'${escapeHtml(
      queryText
    )}'에 일치하는 개념이나 문제가 없습니다.</p>`;
    return;
  }

  let html = "";
  if (matchedConcepts.length > 0) {
    html += `<div class="section-heading" style="margin-top:4px;">개념 (${matchedConcepts.length})</div>`;
    html += matchedConcepts
      .map(
        (c) => `
          <button class="search-result-row" type="button" data-search-cid="${escapeHtml(c.conceptId)}">
            <div style="font-weight:800;font-size:0.9rem;">${escapeHtml(c.title)}</div>
            <div class="muted" style="font-size:0.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${escapeHtml(c.partLabel)} · ${escapeHtml(c.shortSummary)}
            </div>
          </button>
        `
      )
      .join("");
  }

  if (matchedQuestions.length > 0) {
    html += `<div class="section-heading">문제 (${matchedQuestions.length})</div>`;
    html += matchedQuestions
      .map(
        (q) => `
          <button class="search-result-row" type="button" data-search-qid="${escapeHtml(q.id)}">
            <div style="font-weight:700;font-size:0.88rem;">${escapeHtml(q.id)}</div>
            <div class="muted" style="font-size:0.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${escapeHtml(q.stem)}
            </div>
          </button>
        `
      )
      .join("");
  }

  els.globalSearchResults.innerHTML = html;

  for (const btn of els.globalSearchResults.querySelectorAll("[data-search-cid]")) {
    btn.addEventListener("click", () => {
      closeModal("search-modal");
      openConceptDetailById(btn.dataset.searchCid, null);
    });
  }
  for (const btn of els.globalSearchResults.querySelectorAll("[data-search-qid]")) {
    btn.addEventListener("click", () => {
      closeModal("search-modal");
      startSession([btn.dataset.searchQid], `${activeCert.short_name} 검색 문제`, {
        examId: activeCert.cert_id,
        quizMode: "instant",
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
// Fullscreen Zoom Viewer (100% / 150% / 200% + Scroll)
// ---------------------------------------------------------------------------

function setZoomScale(scale) {
  state.zoomScale = scale;
  if (els.imageZoomInner) {
    els.imageZoomInner.style.width = `${scale}%`;
  }
  for (const btn of els.imageModal.querySelectorAll("[data-zoom-scale]")) {
    btn.classList.toggle("active", Number(btn.dataset.zoomScale) === scale);
  }
}

function openImageZoomViewer({ src = null, svgHtml = null, caption = "자료 확대", alt = "" }) {
  setZoomScale(100);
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
  if (alt) {
    els.imageModalAlt.textContent = alt;
    els.imageModalAlt.classList.remove("hidden");
  } else {
    els.imageModalAlt.classList.add("hidden");
  }
  openModal("image-modal");
  if (els.imageZoomStage) {
    els.imageZoomStage.scrollTo({ top: 0, left: 0 });
  }
}

// ---------------------------------------------------------------------------
// 1. HOME TAB (Active Cert Stats + 4 Quick Entry Cards)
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
  const data = getCertPinnedAndWrongData(certId);
  const activeSession = state.snapshot.settings.active_session;
  const hasResume =
    activeSession &&
    activeSession.question_ids?.length > 0 &&
    (!activeSession.exam_id || activeSession.exam_id === certId);

  const locked = isExamLocked(certId);

  els.main.innerHTML = `
    ${
      locked
        ? `<div class="banner danger">PC 중지 목록 대조 전까지 출제가 잠금되어 있습니다. 우측 상단 <strong>팩 관리</strong>에서 확인해 주세요.</div>`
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

      <div class="home-kpi-row">
        <div class="home-kpi-box">
          <div class="home-kpi-val accent">${stats.solvedEligible}</div>
          <div class="home-kpi-lbl">풀이 완료</div>
        </div>
        <div class="home-kpi-box">
          <div class="home-kpi-val">${stats.accuracy !== null ? `${stats.accuracy}%` : "-"}</div>
          <div class="home-kpi-lbl">정답률</div>
        </div>
        <div class="home-kpi-box">
          <div class="home-kpi-val">${data.totalSummaryCount}</div>
          <div class="home-kpi-lbl">암기 요약</div>
        </div>
      </div>

      <div class="hero-progress-meta" style="margin-bottom:5px;">
        <span>전체 학습 진도</span>
        <strong>${stats.progressPct}%</strong>
      </div>
      <div class="progress-bar" style="margin-bottom:0;">
        <div class="progress-fill" style="width:${stats.progressPct}%;"></div>
      </div>
    </section>

    ${
      hasResume
        ? `
          <div class="resume-card">
            <div style="min-width:0;">
              <div style="font-size:0.75rem;font-weight:800;color:var(--primary);">진행 중인 퀴즈</div>
              <div style="font-size:0.9rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${escapeHtml(activeSession.mode_label)} (${activeSession.current_index + 1} / ${activeSession.question_ids.length})
              </div>
            </div>
            <button id="btn-home-resume" class="btn btn-primary btn-sm" type="button">이어서 풀기</button>
          </div>
        `
        : ""
    }

    <div class="quick-entry-grid">
      <button id="btn-quick-mock" class="quick-entry-card accent-card" type="button" ${
        locked || data.eligible.length === 0 ? "disabled" : ""
      }>
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("shuffle")}</span>
        <span>
          <div class="quick-entry-title">랜덤 모의고사</div>
          <div class="quick-entry-sub">전 범위 일괄 채점</div>
        </span>
      </button>

      <button id="btn-quick-concepts" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("book-open")}</span>
        <span>
          <div class="quick-entry-title">개념 파트 보기</div>
          <div class="quick-entry-sub">${data.examConcepts.length}개 핵심 개념</div>
        </span>
      </button>

      <button id="btn-quick-quiz-hub" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("clipboard-check")}</span>
        <span>
          <div class="quick-entry-title">퀴즈 모드 선택</div>
          <div class="quick-entry-sub">모의 · 기출 · 파트별</div>
        </span>
      </button>

      <button id="btn-quick-summary" class="quick-entry-card" type="button">
        <span class="quick-entry-ico" aria-hidden="true">${svgIcon("pin")}</span>
        <span>
          <div class="quick-entry-title">내 암기 요약본</div>
          <div class="quick-entry-sub">요약 ${data.totalSummaryCount}건 · PDF</div>
        </span>
      </button>
    </div>
  `;

  document.getElementById("btn-home-resume")?.addEventListener("click", () => {
    openQuizSession(activeSession);
  });

  document.getElementById("btn-quick-mock")?.addEventListener("click", () => {
    const count = Math.min(data.eligible.length, state.quizForm.mockCount || 20);
    const ids = [...data.eligible]
      .sort(() => Math.random() - 0.5)
      .slice(0, count)
      .map((q) => q.id);
    startSession(ids, `${activeCert.short_name} 랜덤 모의고사 (${ids.length}문항)`, {
      examId: certId,
      quizMode: "mock",
    });
  });

  document.getElementById("btn-quick-concepts")?.addEventListener("click", () => {
    state.conceptNav = { level: "parts", partKey: null, chapterKey: null, conceptId: null, revealedCloze: new Set() };
    state.conceptReturnContext = null;
    setTab("concepts");
  });

  document.getElementById("btn-quick-quiz-hub")?.addEventListener("click", () => setTab("study"));
  document.getElementById("btn-quick-summary")?.addEventListener("click", () => setTab("summary"));
}

// ---------------------------------------------------------------------------
// 2. CONCEPTS TAB (3-Level Drilldown + Lazy Render + Cert-Specific Templates)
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
    partKey: target.partLabel || target.unitTitle || target.unitId || "기본 파트",
    chapterKey: target.chapterId || target.chapterTitle || target.conceptId,
    conceptId: target.conceptId,
    revealedCloze: new Set(),
  };
  state.conceptState.lastConceptId = target.conceptId;
  state.conceptState.lastExamId = target.examId;
  persistConceptState().catch(() => {});

  setTab("concepts", { keepPrevTab: returnContext?.fromTab === "quiz" });
}

async function renderMediaListHtml(mediaList, packId, packVersion) {
  if (!Array.isArray(mediaList) || mediaList.length === 0) return "";
  const parts = [];
  for (const m of mediaList) {
    const assetKey = makeMediaKey(packId, packVersion, m.path);
    const blob = await getMediaBlob(assetKey);
    if (!blob) {
      parts.push(`<div class="banner warn">시각 자료 누락: ${escapeHtml(m.alt || m.path)}</div>`);
      continue;
    }
    const url = URL.createObjectURL(blob);
    state.objectUrls.push(url);
    parts.push(`
      <figure class="media-figure">
        <img src="${url}" alt="${escapeHtml(m.alt || m.caption || "시각 자료")}" loading="lazy"
          data-zoom-src="${url}"
          data-zoom-cap="${escapeHtml(m.caption || m.alt || "자료 확대")}"
          data-zoom-alt="${escapeHtml(m.alt || "")}" />
        ${m.caption ? `<figcaption class="media-caption">${escapeHtml(m.caption)}</figcaption>` : ""}
      </figure>
    `);
  }
  return parts.join("");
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
  const data = getCertPinnedAndWrongData(certId);
  const parts = buildPartChapterTree(data.examConcepts);
  const notesMap = state.conceptState.notes || {};

  if (parts.length === 0) {
    els.main.innerHTML = `
      <div class="card">
        <h2 class="card-title">${escapeHtml(activeCert.short_name)} 개념 자료가 없습니다</h2>
        <p class="helper-text">이 자격증 팩에 기본서 개념(<code>raw/textbooks/*.json</code> 또는 <code>concepts.json</code>)이 포함되어 있지 않습니다.</p>
        <button id="btn-concepts-add-zip" class="btn btn-primary btn-block" type="button">ZIP 팩 불러오기</button>
      </div>
    `;
    document.getElementById("btn-concepts-add-zip")?.addEventListener("click", () => els.globalZipInput?.click());
    return;
  }

  // LEVEL 1: PART LIST
  if (state.conceptNav.level === "parts") {
    els.main.innerHTML = `
      <div class="section-heading" style="margin-top:2px;">${escapeHtml(activeCert.short_name)} · 파트 선택 (${parts.length})</div>
      ${parts
        .map((p, idx) => {
          const pct = p.conceptCount > 0 ? Math.round((p.doneCount / p.conceptCount) * 100) : 0;
          return `
            <button class="drill-list-card" type="button" data-open-part="${escapeHtml(p.partKey)}">
              <span class="drill-num-badge">P${idx + 1}</span>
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
        state.conceptNav.conceptId = null;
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
          const pinnedCount = ch.concepts.filter(
            (c) => notesMap[c.conceptId]?.pinned || notesMap[c.conceptId]?.favorite
          ).length;
          return `
            <button class="drill-list-card" type="button" data-open-chapter="${escapeHtml(ch.chapterKey)}">
              <span class="drill-num-badge">${String(idx + 1).padStart(2, "0")}</span>
              <span style="flex:1;min-width:0;">
                <div class="drill-list-title">${escapeHtml(ch.chapterTitle)}</div>
                <div class="drill-list-sub">
                  핵심 개념 ${ch.concepts.length}개${pinnedCount > 0 ? ` · 요약 담김 ${pinnedCount}` : ""}
                </div>
              </span>
              <span class="cert-chevron" aria-hidden="true">${CHEVRON_RIGHT_SVG}</span>
            </button>
          `;
        })
        .join("")}
    `;

    document.getElementById("btn-back-parts")?.addEventListener("click", () => {
      state.conceptNav.level = "parts";
      state.conceptNav.partKey = null;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    });

    for (const btn of els.main.querySelectorAll("[data-open-chapter]")) {
      btn.addEventListener("click", () => {
        const ch = partObj.chapterList.find((item) => item.chapterKey === btn.dataset.openChapter);
        if (!ch || ch.concepts.length === 0) return;
        state.conceptNav.level = "detail";
        state.conceptNav.partKey = partObj.partKey;
        state.conceptNav.chapterKey = ch.chapterKey;
        state.conceptNav.conceptId = ch.concepts[0].conceptId;
        state.conceptNav.revealedCloze = new Set();
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }
    return;
  }

  // LEVEL 3: CONCEPT DETAIL (Lazy-renders single active concept + study_type template)
  const concept =
    data.catalog.conceptMap.get(state.conceptNav.conceptId) || data.examConcepts[0];
  if (!concept) {
    state.conceptNav.level = "parts";
    render();
    return;
  }

  const partObj =
    parts.find((p) => p.partKey === (state.conceptNav.partKey || concept.partLabel)) ||
    parts.find((p) => p.chapterList.some((ch) => ch.concepts.some((c) => c.conceptId === concept.conceptId))) ||
    parts[0];
  const chapterObj =
    partObj.chapterList.find((ch) => ch.concepts.some((c) => c.conceptId === concept.conceptId)) ||
    partObj.chapterList[0];

  const note = notesMap[concept.conceptId] || {};
  const isPinned = Boolean(note.pinned || note.favorite);
  const fromQuiz = state.conceptReturnContext?.fromTab === "quiz" && Boolean(state.quiz);

  const studyType = activeCert.study_type || concept.studyType || "timeline_flow";
  const sectionLabels =
    studyType === "ox_compare"
      ? { s1: "핵심 규정", s2: "그림 · 혼동 O/X 대비 카드", s3: "함정 · 두문자" }
      : studyType === "formula_spec"
      ? { s1: "핵심 원리", s2: "도판 · 공식 카드 · 수치 빈칸 가리기", s3: "단위 · 계산 함정" }
      : { s1: "핵심 흐름", s2: "사진 · 도판 · 비교표", s3: "함정 · 암기 팁" };

  // Lazy load media blobs ONLY for this active concept
  const mediaHtml = await renderMediaListHtml(
    concept.media,
    concept._pack_id,
    concept._pack_version
  );
  const visualHtml = renderConceptVisualHtml(concept, {
    revealedCloze: state.conceptNav.revealedCloze,
  });

  const sectionPillsHtml =
    chapterObj.concepts.length > 1
      ? `
        <div class="section-pill-row" role="tablist" aria-label="챕터 세부 개념">
          ${chapterObj.concepts
            .map(
              (sc, i) => `
                <button class="section-pill-btn ${
                  sc.conceptId === concept.conceptId ? "active" : ""
                }" type="button" data-switch-section="${escapeHtml(sc.conceptId)}">
                  ${i + 1}. ${escapeHtml(sc.title.length > 20 ? sc.title.slice(0, 20) + "…" : sc.title)}
                </button>
              `
            )
            .join("")}
        </div>
      `
      : "";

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

  const idxInExam = data.examConcepts.findIndex((c) => c.conceptId === concept.conceptId);
  const prevConcept = idxInExam > 0 ? data.examConcepts[idxInExam - 1] : null;
  const nextConcept =
    idxInExam >= 0 && idxInExam + 1 < data.examConcepts.length ? data.examConcepts[idxInExam + 1] : null;

  els.main.innerHTML = `
    <div class="drill-bar">
      <button id="btn-detail-back" class="drill-back-btn ${fromQuiz ? "quiz-return" : ""}" type="button">
        ${svgIcon("arrow-left", "ico-sm")}
        <span>${fromQuiz ? "문제로 돌아가기" : "챕터 목록"}</span>
      </button>
      <button id="btn-concept-pin" class="pin-toggle-btn ${isPinned ? "active" : ""}" type="button" aria-pressed="${
    isPinned ? "true" : "false"
  }">
        ${svgIcon(isPinned ? "pin-filled" : "pin", "ico-sm")}
        <span>${isPinned ? "요약 담김" : "암기요약 담기"}</span>
      </button>
    </div>

    ${sectionPillsHtml}

    <div style="margin:0 2px 10px;">
      <div class="muted" style="font-size:0.76rem;font-weight:700;">${escapeHtml(partObj.partTitle)}</div>
      <h2 style="margin:2px 0 0;font-size:1.12rem;font-weight:800;line-height:1.38;">${escapeHtml(concept.title)}</h2>
    </div>

    <!-- Template Block 1: 핵심 흐름 / 핵심 규정 / 핵심 원리 -->
    <section class="template-section">
      <div class="template-section-head">${svgIcon("book-open", "ico-sm")}<span>${sectionLabels.s1}</span></div>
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

    <!-- Template Block 2: 사진·도판·비교표 / 그림·혼동 O/X / 도판·공식·수치 빈칸 -->
    ${
      mediaHtml || visualHtml
        ? `
          <section class="template-section">
            <div class="template-section-head">${svgIcon("layers", "ico-sm")}<span>${sectionLabels.s2}</span></div>
            ${mediaHtml ? `<div style="margin-bottom:10px;">${mediaHtml}</div>` : ""}
            ${visualHtml}
          </section>
        `
        : ""
    }

    <!-- Template Block 3: 함정·암기 팁 / 함정·두문자 / 단위·계산 함정 -->
    ${
      concept.pitfalls || concept.memoryTip
        ? `
          <section class="template-section">
            <div class="template-section-head warn">${svgIcon("flag", "ico-sm")}<span>${sectionLabels.s3}</span></div>
            ${
              concept.pitfalls
                ? `<div class="pitfall-warm-box"><strong>함정 · 주의</strong><div class="theory-prose" style="margin-top:4px;">${renderConceptDetailHtml(concept.pitfalls)}</div></div>`
                : ""
            }
            ${
              concept.memoryTip
                ? `<div class="memory-sage-box"><strong>암기 팁</strong><div style="margin-top:4px;">${escapeHtml(concept.memoryTip)}</div></div>`
                : ""
            }
          </section>
        `
        : ""
    }

    <!-- Personal Memo & References -->
    <details class="accordion" ${note.memo ? "open" : ""}>
      <summary>개인 암기 메모 ${note.memo ? "(작성됨)" : ""}</summary>
      <div class="accordion-body">
        <div class="concept-memo-row">
          <textarea id="concept-memo-input" class="text-input" rows="2" placeholder="나만의 암기 메모를 남겨보세요 (로컬 저장)">${escapeHtml(
            note.memo || ""
          )}</textarea>
          <button id="btn-save-concept-memo" class="btn btn-secondary btn-sm" type="button">저장</button>
        </div>
      </div>
    </details>

    ${
      refHtml
        ? `
          <details class="accordion">
            <summary>참고 출처 (${totalRefCount})</summary>
            <div class="accordion-body">${refHtml}</div>
          </details>
        `
        : ""
    }

    <div class="card" style="padding:10px 12px;margin-top:10px;">
      <div class="textbook-bottom-bar-row">
        <button id="btn-tb-prev" class="btn btn-secondary btn-nav-side" type="button" ${
          !prevConcept ? "disabled" : ""
        }>← 이전</button>
        <button id="btn-tb-done" class="btn ${note.completed ? "btn-primary" : "btn-secondary"} btn-nav-center" type="button">
          ${note.completed ? "완료됨 ✓" : "학습 완료"}
        </button>
        <button id="btn-tb-next" class="btn btn-primary btn-nav-side" type="button" ${
          !nextConcept ? "disabled" : ""
        }>다음 →</button>
      </div>
    </div>
  `;

  document.getElementById("btn-detail-back")?.addEventListener("click", () => {
    if (fromQuiz) {
      const ret = state.conceptReturnContext;
      state.conceptReturnContext = null;
      setTab("quiz", { scrollY: ret?.scrollY || 0 });
      startQuizTimerIfNeeded();
      return;
    }
    state.conceptNav.level = "chapters";
    state.conceptNav.partKey = partObj.partKey;
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  });

  const updateConceptNote = async (patch) => {
    const prev = state.conceptState.notes[concept.conceptId] || {};
    state.conceptState.notes[concept.conceptId] = {
      ...prev,
      ...patch,
      updatedAt: getKstIsoNow(),
    };
    state.conceptState.lastConceptId = concept.conceptId;
    state.conceptState.lastExamId = certId;
    await persistConceptState();
    notifyDbChanged("concept_note");
  };

  document.getElementById("btn-concept-pin")?.addEventListener("click", async () => {
    const nextPinned = !isPinned;
    await updateConceptNote({ pinned: nextPinned, favorite: nextPinned });
    showToast(nextPinned ? "암기요약에 담았습니다." : "암기요약에서 제거했습니다.");
    render();
  });

  document.getElementById("btn-tb-done")?.addEventListener("click", async () => {
    const nextDone = !note.completed;
    await updateConceptNote({ completed: nextDone });
    showToast(nextDone ? "개념 학습 완료로 표시했습니다." : "완료 표시를 해제했습니다.");
    render();
  });

  document.getElementById("btn-save-concept-memo")?.addEventListener("click", async () => {
    const val = document.getElementById("concept-memo-input")?.value.trim() || "";
    await updateConceptNote({ memo: val });
    showToast("개인 메모를 저장했습니다.");
    render();
  });

  for (const btn of els.main.querySelectorAll("[data-switch-section]")) {
    btn.addEventListener("click", () => {
      state.conceptNav.conceptId = btn.dataset.switchSection;
      state.conceptNav.revealedCloze = new Set();
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
  }

  document.getElementById("btn-tb-prev")?.addEventListener("click", () => {
    if (!prevConcept) return;
    openConceptDetailById(prevConcept.conceptId, state.conceptReturnContext);
  });
  document.getElementById("btn-tb-next")?.addEventListener("click", () => {
    if (!nextConcept) return;
    openConceptDetailById(nextConcept.conceptId, state.conceptReturnContext);
  });

  // Formula spec blank cloze reveal toggles
  for (const cbtn of els.main.querySelectorAll("[data-cloze-idx]")) {
    cbtn.addEventListener("click", () => {
      const idx = Number(cbtn.dataset.clozeIdx);
      if (state.conceptNav.revealedCloze.has(idx)) state.conceptNav.revealedCloze.delete(idx);
      else state.conceptNav.revealedCloze.add(idx);
      render();
    });
  }
  els.main.querySelector("[data-cloze-toggle-all]")?.addEventListener("click", () => {
    const totalBlanks = concept.visual?.specBlanks?.length || 0;
    if (state.conceptNav.revealedCloze.size >= totalBlanks) {
      state.conceptNav.revealedCloze.clear();
    } else {
      for (let i = 0; i < totalBlanks; i++) state.conceptNav.revealedCloze.add(i);
    }
    render();
  });

  // Fullscreen zoom viewer bindings for both images and SVG diagrams
  for (const img of els.main.querySelectorAll("[data-zoom-src]")) {
    img.addEventListener("click", () => {
      openImageZoomViewer({
        src: img.dataset.zoomSrc,
        caption: img.dataset.zoomCap,
        alt: img.dataset.zoomAlt,
      });
    });
  }
  for (const btn of els.main.querySelectorAll("[data-zoom-svg-concept]")) {
    btn.addEventListener("click", () => {
      if (!concept.visual?.diagramSvg) return;
      openImageZoomViewer({
        svgHtml: concept.visual.diagramSvg,
        caption: `${concept.title} — 도판 확대`,
        alt: concept.visual.diagramAlt || "",
      });
    });
  }
}

// ---------------------------------------------------------------------------
// 3. QUIZ MODE HUB TAB (Mock Exam / Official Past / Part & Chapter Quiz)
// ---------------------------------------------------------------------------

function renderQuizHubView() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const locked = isExamLocked(certId);
  const data = getCertPinnedAndWrongData(certId);
  const allEligible = data.eligible;
  const activeSession = state.snapshot.settings.active_session;
  const hasResume =
    activeSession &&
    activeSession.question_ids?.length > 0 &&
    (!activeSession.exam_id || activeSession.exam_id === certId);

  // Official past questions
  const pastQuestions = allEligible.filter((q) => q.source_type === "official_past");
  const pastRounds = groupPastQuestionsByRound(state.snapshot, certId);
  const pastCfg = EXAM_PAST_CONFIG[certId] || { enabled: false };

  // Build Part / Chapter options for Part Quiz
  const unitList = [];
  const seenUnits = new Set();
  for (const q of allEligible) {
    if (seenUnits.has(q.unit_id)) continue;
    seenUnits.add(q.unit_id);
    const uMeta = state.snapshot.unitMap.get(q.unit_id);
    unitList.push({
      unit_id: q.unit_id,
      title: uMeta?.title || q.unit_id,
      order: uMeta?.order ?? 99,
      count: allEligible.filter((x) => x.unit_id === q.unit_id).length,
    });
  }
  unitList.sort((a, b) => a.order - b.order);

  const selectedUnitId = state.quizForm.partKey || "";
  const unitPool = selectedUnitId
    ? allEligible.filter((q) => q.unit_id === selectedUnitId)
    : allEligible;

  // Chapter filter within selected unit (if chapter_code exists)
  const chapterTitleMap = new Map();
  for (const c of data.examConcepts || []) {
    const code = c.chapterCode || c.chapter_code || "";
    if (code && !chapterTitleMap.has(code) && c.chapterTitle) {
      chapterTitleMap.set(code, c.chapterTitle);
    }
  }
  const chapterCodes = Array.from(
    new Set(unitPool.map((q) => q.chapter_code).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const selectedChapter =
    state.quizForm.chapterKey && chapterCodes.includes(state.quizForm.chapterKey)
      ? state.quizForm.chapterKey
      : "";
  const finalPartPool = selectedChapter
    ? unitPool.filter((q) => q.chapter_code === selectedChapter)
    : unitPool;

  const mockPresets = [10, 20, 50, 999];
  const partCounts = [5, 10, 20, 999];

  const actualMockCount = Math.min(allEligible.length, state.quizForm.mockCount || 20);
  const actualPartCount = Math.min(finalPartPool.length, state.quizForm.partCount || 10);

  els.main.innerHTML = `
    ${
      hasResume
        ? `
          <div class="resume-card">
            <div style="min-width:0;">
              <div style="font-size:0.75rem;font-weight:800;color:var(--primary);">진행 중인 퀴즈</div>
              <div style="font-size:0.9rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                ${escapeHtml(activeSession.mode_label)} (${activeSession.current_index + 1} / ${activeSession.question_ids.length})
              </div>
            </div>
            <button id="btn-hub-resume" class="btn btn-primary btn-sm" type="button">계속하기</button>
          </div>
        `
        : ""
    }

    <!-- Mode 1: 실전 랜덤 모의고사 -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">1. 실전 랜덤 모의고사</h2>
        <span class="mode-badge">전 범위 ${allEligible.length}문항</span>
      </div>
      <p class="helper-text">
        전 범위 무작위 셔플 · 상단 경과 타이머 · 실제 시험처럼 선택만 진행한 뒤 마지막에 <strong>일괄 제출·채점</strong>합니다.
      </p>
      <div class="chip-row">
        ${mockPresets
          .map((n) => {
            const label = n === 999 ? `전체 (${allEligible.length})` : `${n}문항`;
            return `<button class="chip ${
              (state.quizForm.mockCount || 20) === n ? "active" : ""
            }" type="button" data-mock-cnt="${n}">${label}</button>`;
          })
          .join("")}
      </div>
      <button id="btn-start-mock" class="btn btn-primary btn-block" type="button" ${
        locked || actualMockCount === 0 ? "disabled" : ""
      }>실전 모의고사 시작 (${actualMockCount}문항)</button>
    </section>

    <!-- Mode 2: 기출문제 집중 풀이 -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">2. 기출문제 집중 풀이</h2>
        <span class="mode-badge">기출 ${pastQuestions.length}문항</span>
      </div>
      <p class="helper-text">
        공식 기출(<code>official_past</code>) 문항만 필터링하여 1문항씩 즉시 채점·해설 확인합니다.
      </p>
      <div style="display:flex;flex-direction:column;gap:8px;">
        <button id="btn-start-past" class="btn btn-primary btn-block" type="button" ${
          locked || pastQuestions.length === 0 ? "disabled" : ""
        }>기출문제 집중 풀이 (${pastQuestions.length}문항)</button>
        ${
          pastCfg.enabled
            ? `<button id="btn-hub-add-past" class="btn btn-secondary btn-block" type="button">+ 공식 기출 직접 등록</button>`
            : ""
        }
      </div>
      ${
        pastRounds.length > 0
          ? `
            <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;">
              ${pastRounds
                .map(
                  (r) =>
                    `<button class="chip" type="button" data-solve-round="${r.examRound}">제${r.examRound}회 (${r.eligible.length})</button>`
                )
                .join("")}
            </div>
          `
          : ""
      }
    </section>

    <!-- Mode 3: 과목·파트별 퀴즈 -->
    <section class="mode-card">
      <div class="mode-card-header">
        <h2 class="card-title">3. 과목 · 파트별 퀴즈</h2>
        <span class="mode-badge">선택 범위 ${finalPartPool.length}문항</span>
      </div>
      <p class="helper-text">원하는 파트나 챕터만 골라 1문항씩 즉시 채점하며 집중 풀이합니다.</p>

      <label class="field-label" for="hub-part-sel">파트 선택</label>
      <select id="hub-part-sel" class="select-input">
        <option value="">전체 파트 (${allEligible.length}문항)</option>
        ${unitList
          .map(
            (u) =>
              `<option value="${escapeHtml(u.unit_id)}" ${
                selectedUnitId === u.unit_id ? "selected" : ""
              }>${escapeHtml(u.title)} (${u.count}문항)</option>`
          )
          .join("")}
      </select>

      ${
        chapterCodes.length > 1
          ? `
            <label class="field-label" for="hub-chapter-sel">챕터 세부 선택</label>
            <select id="hub-chapter-sel" class="select-input">
              <option value="">선택 파트 전체 (${unitPool.length}문항)</option>
              ${chapterCodes
                .map((code) => {
                  const cnt = unitPool.filter((q) => q.chapter_code === code).length;
                  const chLabel = chapterTitleMap.get(code) || code.toUpperCase();
                  return `<option value="${escapeHtml(code)}" ${
                    selectedChapter === code ? "selected" : ""
                  }>${escapeHtml(chLabel)} (${cnt}문항)</option>`;
                })
                .join("")}
            </select>
          `
          : ""
      }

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

      <button id="btn-start-part" class="btn btn-primary btn-block" type="button" ${
        locked || actualPartCount === 0 ? "disabled" : ""
      }>파트별 퀴즈 시작 (${actualPartCount}문항)</button>
    </section>
  `;

  document.getElementById("btn-hub-resume")?.addEventListener("click", () => {
    openQuizSession(activeSession);
  });

  for (const btn of els.main.querySelectorAll("[data-mock-cnt]")) {
    btn.addEventListener("click", () => {
      state.quizForm.mockCount = Number(btn.dataset.mockCnt);
      render();
    });
  }

  document.getElementById("btn-start-mock")?.addEventListener("click", () => {
    const ids = [...allEligible]
      .sort(() => Math.random() - 0.5)
      .slice(0, actualMockCount)
      .map((q) => q.id);
    startSession(ids, `${activeCert.short_name} 랜덤 모의고사 (${ids.length}문항)`, {
      examId: certId,
      quizMode: "mock",
    });
  });

  document.getElementById("btn-start-past")?.addEventListener("click", () => {
    const ids = pastQuestions.map((q) => q.id);
    startSession(ids, `${activeCert.short_name} 기출문제 집중 풀이`, {
      examId: certId,
      quizMode: "instant",
    });
  });

  document.getElementById("btn-hub-add-past")?.addEventListener("click", () => {
    openPastExamModal(certId, null);
  });

  for (const btn of els.main.querySelectorAll("[data-solve-round]")) {
    btn.addEventListener("click", () => {
      const rNum = Number(btn.dataset.solveRound);
      const rObj = pastRounds.find((r) => r.examRound === rNum);
      if (!rObj || rObj.eligible.length === 0) return;
      startSession(
        rObj.eligible.map((q) => q.id),
        `${activeCert.short_name} 제${rNum}회 기출`,
        { examId: certId, quizMode: "instant" }
      );
    });
  }

  document.getElementById("hub-part-sel")?.addEventListener("change", (e) => {
    state.quizForm.partKey = e.target.value;
    state.quizForm.chapterKey = "";
    render();
  });

  document.getElementById("hub-chapter-sel")?.addEventListener("change", (e) => {
    state.quizForm.chapterKey = e.target.value;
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
      list.sort(() => Math.random() - 0.5);
    }
    const ids = list.slice(0, actualPartCount).map((q) => q.id);
    startSession(ids, `${activeCert.short_name} 파트별 퀴즈`, {
      examId: certId,
      quizMode: "instant",
    });
  });
}

// ---------------------------------------------------------------------------
// 3.5. QUIZ SOLVING ENGINE & VIEW (Zero Spoiler + Accordion + Fixed 4-Btn Dock)
// ---------------------------------------------------------------------------

async function startSession(questionIds, modeLabel = "퀴즈", options = {}) {
  if (!questionIds || questionIds.length === 0) {
    showToast("출제 가능한 문항이 없습니다.");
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

  const quizMode = options.quizMode === "mock" ? "mock" : "instant";
  const session = {
    session_id: createSessionId(),
    mode_label: modeLabel,
    quiz_mode: quizMode,
    exam_id: options.examId ?? null,
    question_ids: validIds,
    question_revisions: questionRevisions,
    current_index: 0,
    started_at: getKstIsoNow(),
    started_ms: Date.now(),
    mock_answers: {},
    mock_submitted: false,
    mock_finished_ms: null,
    mock_summary: null,
    draft_choice: null,
    results: {},
  };

  await setSetting("active_session", session);
  state.snapshot.settings.active_session = structuredClone(session);
  notifyDbChanged("session_start");
  openQuizSession(session);
}

function openQuizSession(session) {
  const idx = session.current_index || 0;
  const prevRes = session.results?.[idx] || null;
  const mockDraft = session.quiz_mode === "mock" ? session.mock_answers?.[idx] || null : null;

  state.quiz = {
    session: structuredClone({
      quiz_mode: "instant",
      mock_answers: {},
      mock_submitted: false,
      results: {},
      ...session,
    }),
    selectedChoice: prevRes?.selectedChoiceId || mockDraft || session.draft_choice || null,
    struckChoices: new Set(),
    revealed: Boolean(prevRes),
    checkedKeywords: new Set(),
    busy: false,
  };
  setTab("quiz");
  startQuizTimerIfNeeded();
}

function getCurrentQuestionWithGuard() {
  if (!state.quiz) return null;
  const { session } = state.quiz;
  const qid = session.question_ids[session.current_index];
  const pinnedRevision = session.question_revisions?.[qid];
  const question = state.snapshot.questions.find((q) => q.id === qid) || null;
  const progress = question ? state.snapshot.progressMap.get(question.id) || null : null;

  if (!Number.isInteger(pinnedRevision) || pinnedRevision < 1) {
    if (state.snapshot?.settings?.active_session !== null) {
      state.snapshot.settings.active_session = null;
      setSetting("active_session", null).catch(() => {});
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
  const isPersonalCertZip =
    pack?.pack_format === "standard_cert_zip" || question?._pack_format === "standard_cert_zip";

  let guard;
  if (!question) {
    guard = { eligible: false, code: "QUESTION_MISSING", reason: "문항을 찾을 수 없습니다." };
  } else if (isPersonalCertZip) {
    const tombKey = `${question.id}::${question.revision || 1}`;
    if (state.snapshot.tombstoneKeys?.has(tombKey)) {
      guard = { eligible: false, code: "TOMBSTONED", reason: "사용 중지된 문항입니다." };
    } else if (isRevisionReported(progress, question.revision || 1)) {
      guard = { eligible: false, code: "LOCAL_REPORTED", reason: "오류 신고되어 숨김 처리된 문항입니다." };
    } else {
      guard = { eligible: true, code: "OK", reason: "출제 가능" };
    }
  } else {
    guard = checkQuestionEligibility(question, {
      tombstoneKeys: state.snapshot.tombstoneKeys,
      progress,
      passageMap: state.snapshot.passageMap,
      mediaKeys: state.snapshot.mediaKeys,
      todayKst: getKstDateString(),
      tombstoneMeta: state.snapshot.tombstoneMeta,
      targetStandardsByExam: state.snapshot.targetStandardsByExam,
    });
  }

  return { qid, question, progress, pinnedRevision, guard };
}

async function persistActiveQuizSession() {
  if (!state.quiz) return;
  await setSetting("active_session", state.quiz.session);
  state.snapshot.settings.active_session = structuredClone(state.quiz.session);
}

async function handleSubmitInstantAnswer(result, gradingMode, selectedChoiceId = null) {
  if (!state.quiz || state.quiz.busy) return;
  const ctx = getCurrentQuestionWithGuard();
  if (!ctx || !ctx.question) return;

  state.quiz.busy = true;
  render();

  try {
    const idx = state.quiz.session.current_index;
    const pinnedRevision = state.quiz.session.question_revisions?.[ctx.question.id] || 1;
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
  }
}

async function handleBulkMockSubmit() {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  if (sess.quiz_mode !== "mock" || sess.mock_submitted) return;

  const total = sess.question_ids.length;
  const answeredCount = Object.values(sess.mock_answers || {}).filter(Boolean).length;
  if (answeredCount < total) {
    const ok = confirm(
      `총 ${total}문항 중 ${answeredCount}문항만 선택했습니다. 미선택 ${total - answeredCount}문항은 오답 처리됩니다. 지금 일괄 채점할까요?`
    );
    if (!ok) return;
  }

  state.quiz.busy = true;
  render();

  try {
    const finishedMs = Date.now();
    const updatedSession = {
      ...sess,
      mock_finished_ms: finishedMs,
      mock_submitted: true,
    };
    const bulkRes = await recordMockSubmissionBulkAtomic({
      sessionId: sess.session_id,
      questionIds: sess.question_ids,
      questionRevisions: sess.question_revisions,
      mockAnswers: sess.mock_answers || {},
      activeSessionUpdate: updatedSession,
    });

    state.quiz.session = {
      ...updatedSession,
      results: bulkRes.results,
      mock_summary: {
        total: bulkRes.total,
        correctCount: bulkRes.correctCount,
        wrongCount: bulkRes.wrongCount,
        unansweredCount: bulkRes.unansweredCount,
        accuracy: bulkRes.accuracy,
        elapsedSec: Math.max(0, Math.floor((finishedMs - (sess.started_ms || finishedMs)) / 1000)),
      },
    };
    await persistActiveQuizSession();
    notifyDbChanged("mock_submit");
    await refreshSnapshot();

    const curIdx = state.quiz.session.current_index;
    const curRes = state.quiz.session.results?.[curIdx];
    state.quiz.selectedChoice = curRes?.selectedChoiceId || null;
    state.quiz.revealed = true;
    clearQuizTimer();
    showToast(
      `모의고사 채점 완료: ${bulkRes.correctCount} / ${bulkRes.total} (${bulkRes.accuracy}%)`
    );
  } catch (err) {
    showToast(`일괄 채점 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }
}

async function moveQuizIndex(delta) {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  const nextIdx = sess.current_index + delta;
  if (nextIdx < 0) return;

  if (nextIdx >= sess.question_ids.length) {
    if (sess.quiz_mode === "mock" && !sess.mock_submitted) {
      await handleBulkMockSubmit();
      return;
    }
    await setSetting("active_session", null);
    state.snapshot.settings.active_session = null;
    state.quiz = null;
    clearQuizTimer();
    notifyDbChanged("session_finish");
    await refreshSnapshot();
    showToast("퀴즈를 완료했습니다.");
    setTab("study");
    return;
  }

  sess.current_index = nextIdx;
  sess.draft_choice = null;
  const prevRes = sess.results?.[nextIdx] || null;
  const mockDraft = sess.quiz_mode === "mock" && !sess.mock_submitted ? sess.mock_answers?.[nextIdx] || null : null;
  state.quiz.selectedChoice = prevRes?.selectedChoiceId || mockDraft || null;
  state.quiz.struckChoices = new Set();
  state.quiz.checkedKeywords = new Set();
  state.quiz.revealed = Boolean(prevRes);

  await persistActiveQuizSession();
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

async function jumpToQuizIndex(targetIdx) {
  if (!state.quiz || state.quiz.busy) return;
  const sess = state.quiz.session;
  if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= sess.question_ids.length) return;
  closeModal("jump-modal");
  sess.current_index = targetIdx;
  sess.draft_choice = null;
  const prevRes = sess.results?.[targetIdx] || null;
  const mockDraft = sess.quiz_mode === "mock" && !sess.mock_submitted ? sess.mock_answers?.[targetIdx] || null : null;
  state.quiz.selectedChoice = prevRes?.selectedChoiceId || mockDraft || null;
  state.quiz.struckChoices = new Set();
  state.quiz.checkedKeywords = new Set();
  state.quiz.revealed = Boolean(prevRes);
  await persistActiveQuizSession();
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function openQuizJumpModal() {
  if (!state.quiz) return;
  const sess = state.quiz.session;
  const total = sess.question_ids.length;
  const isPendingMock = sess.quiz_mode === "mock" && !sess.mock_submitted;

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

function renderLadderExplanationHtml(question, submitted, linkedConcept) {
  const exp = question.explanation || {};
  const isCorrect = submitted.result === "correct";
  const bannerLabel = isCorrect
    ? "정답입니다"
    : submitted.unanswered
    ? "미선택 · 오답 처리 (오답노트 저장)"
    : "오답입니다 · 오답노트에 자동 저장";

  const ansText =
    question.question_type === "mcq"
      ? question.answer?.correct_choice_id || "-"
      : question.answer?.model_answer || "-";

  let choiceNotesHtml = "";
  if (question.question_type === "mcq" && exp.choice_notes) {
    choiceNotesHtml = `
      <div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px;">
        <div style="font-size:0.82rem;font-weight:800;color:var(--text-muted);margin-bottom:6px;">선지별 해설</div>
        ${(question.choices || [])
          .map((c) => {
            const isAns = c.id === question.answer?.correct_choice_id;
            const noteText = exp.choice_notes[c.id] || "";
            if (!noteText) return "";
            return `<p style="margin:5px 0;font-size:0.86rem;"><strong>${escapeHtml(c.id)}${
              isAns ? " (정답)" : ""
            }:</strong> ${escapeHtml(noteText)}</p>`;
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

      <!-- Ladder-style collapsed accordion (expanded ONLY when user taps) -->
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
  const isMock = session.quiz_mode === "mock";
  const isPendingMock = isMock && !session.mock_submitted;
  const { question, progress, guard } = ctx;

  // Update top bar progress & jump pill
  const pct = Math.round(((idx + 1) / Math.max(1, total)) * 100);
  els.quizProgressFill.style.width = `${pct}%`;
  els.headerJumpText.textContent = `${idx + 1} / ${total}`;
  els.btnMockSubmitTop.classList.toggle("hidden", !isPendingMock);

  if (!guard.eligible || !question) {
    els.btnTopReport.classList.add("hidden");
    els.main.innerHTML = `
      <div class="card">
        <div class="banner danger"><strong>출제 차단 (${escapeHtml(guard.code)}):</strong> ${escapeHtml(guard.reason)}</div>
        <button id="btn-quiz-skip" class="btn btn-primary btn-block" type="button">
          ${idx + 1 < total ? "다음 문항으로 이동" : "퀴즈 종료"}
        </button>
      </div>
    `;
    els.quizBottomBar.innerHTML = "";
    document.getElementById("btn-quiz-skip")?.addEventListener("click", () => moveQuizIndex(1));
    return;
  }

  els.btnTopReport.classList.remove("hidden");
  els.btnTopReport.onclick = () => {
    if (state.quiz?.busy) return;
    state.reportTargetQuestion = question;
    els.reportNote.value = "";
    openModal("report-modal");
  };

  // Resolve primary linked concept for bidirectional link (dock 📖 개념 + banner)
  const conceptCatalog = buildVerifiedConceptCatalog(state.snapshot);
  const rawCids = [
    ...(Array.isArray(question.concept_ids) ? question.concept_ids : []),
    ...(Array.isArray(question.explanation?.concept_ids) ? question.explanation.concept_ids : []),
  ];
  const primaryConceptId = rawCids.find((cid) => conceptCatalog.conceptMap.has(cid)) || null;
  const primaryConcept = primaryConceptId ? conceptCatalog.conceptMap.get(primaryConceptId) : null;

  // STRICT ZERO-SPOILER RULE: never treat question as graded while Mock Exam is unsubmitted
  const submitted = isPendingMock ? null : session.results?.[idx] || null;
  const isPinnedQ = Boolean(progress && (progress.pinned_summary || progress.favorite));

  // Optional Mock Exam Result Summary Banner (shown after bulk grading)
  let mockSummaryHtml = "";
  if (isMock && session.mock_submitted && session.mock_summary) {
    const ms = session.mock_summary;
    mockSummaryHtml = `
      <div class="mock-result-banner">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="color:var(--primary);font-size:0.95rem;">모의고사 채점 결과</strong>
          <span class="muted" style="font-size:0.8rem;">소요 ${formatMmSs(ms.elapsedSec)}</span>
        </div>
        <div style="font-size:1.25rem;font-weight:800;margin:4px 0;">
          ${ms.correctCount} / ${ms.total} 정답 (${ms.accuracy}%)
        </div>
        <div class="muted" style="font-size:0.8rem;">
          오답 ${ms.wrongCount}문항은 암기요약 오답노트에 자동 저장되었습니다. 아래에서 문항별 해설을 확인하세요.
        </div>
      </div>
    `;
  }

  let passageHtml = "";
  if (question.passage_id) {
    const p = state.snapshot.passageMap.get(makePassageKey(question._pack_id, question.passage_id));
    if (p) {
      const pMedia = await renderMediaListHtml(p.media, question._pack_id, question._pack_version);
      passageHtml = `
        <details class="accordion" style="margin-top:0;margin-bottom:10px;" open>
          <summary>공통 지문 · ${escapeHtml(p.title)}</summary>
          <div class="accordion-body">
            <div style="white-space:pre-wrap;margin-top:6px;">${escapeHtml(p.content)}</div>
            ${pMedia}
          </div>
        </details>
      `;
    }
  }

  const mediaHtml = await renderMediaListHtml(question.media, question._pack_id, question._pack_version);
  const mathHtml = (question.math_blocks || []).map(renderMathBlockHtml).join("");

  let interactionHtml = "";
  if (question.question_type === "mcq") {
    const correctId = submitted ? question.answer?.correct_choice_id : null; // NEVER read before grading!
    const circled = { A: "①", B: "②", C: "③", D: "④", E: "⑤" };
    const selectedNow = isPendingMock ? session.mock_answers?.[idx] || null : state.quiz.selectedChoice;

    interactionHtml = `
      <div class="choice-list">
        ${(question.choices || [])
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
            }>정답 확인</button>
          `
          : ""
      }
      ${
        isPendingMock
          ? `
            <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span class="muted" style="font-size:0.78rem;">선택 완료 ${
                Object.values(session.mock_answers || {}).filter(Boolean).length
              } / ${total}문항</span>
              <button id="btn-mock-submit-inline" class="btn btn-secondary btn-sm" type="button">일괄 제출 · 채점</button>
            </div>
          `
          : ""
      }
    `;
  } else {
    // Non-MCQ (short / essay / calculation / composite)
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
    ? renderLadderExplanationHtml(question, submitted, primaryConcept)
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

  const unitTitle = state.snapshot.unitMap.get(question.unit_id)?.title || question.unit_id;

  els.main.innerHTML = `
    ${mockSummaryHtml}
    ${passageHtml}
    <article class="card">
      <div class="quiz-tag-row" style="justify-content:space-between;align-items:center;">
        <span class="quiz-tag">${escapeHtml(unitTitle)}</span>
        <span class="muted" style="font-size:0.75rem;font-weight:700;">${escapeHtml(
          isMock ? "모의고사" : QUESTION_TYPE_LABELS[question.question_type] || "퀴즈"
        )}</span>
      </div>
      <div class="question-stem">${escapeHtml(question.stem)}</div>
      ${question.stimulus_box ? `<div class="stimulus-box">${escapeHtml(question.stimulus_box)}</div>` : ""}
      ${mediaHtml}
      ${mathHtml}
      ${interactionHtml}
    </article>
    ${explanationHtml}
    ${masteryStripHtml}
  `;

  // Fixed Bottom Control Dock: ← 이전 | 📖 개념 | 📌 요약 | 다음 →
  const isLast = idx + 1 >= total;
  const nextLabel = isLast ? (isPendingMock ? "제출하기" : "완료") : "다음 →";

  els.quizBottomBar.innerHTML = `
    <div class="dock-grid-4">
      <button id="dock-prev" class="dock-btn" type="button" ${idx === 0 || busy ? "disabled" : ""}>
        ← 이전
      </button>
      <button id="dock-concept" class="dock-btn" type="button" ${!primaryConcept || busy ? "disabled" : ""}>
        ${svgIcon("book-open", "ico-xs")}
        <span>개념</span>
      </button>
      <button id="dock-pin" class="dock-btn ${isPinnedQ ? "pinned" : ""}" type="button" ${busy ? "disabled" : ""}>
        ${svgIcon(isPinnedQ ? "pin-filled" : "pin", "ico-xs")}
        <span>요약</span>
      </button>
      <button id="dock-next" class="dock-btn primary" type="button" ${busy ? "disabled" : ""}>
        ${nextLabel}
      </button>
    </div>
  `;

  // Bind choices
  for (const btn of els.main.querySelectorAll("[data-choice-id]")) {
    btn.addEventListener("click", async () => {
      if (state.quiz.busy || submitted) return;
      const cid = btn.dataset.choiceId;
      state.quiz.selectedChoice = cid;
      if (isPendingMock) {
        session.mock_answers = { ...(session.mock_answers || {}), [idx]: cid };
      } else {
        session.draft_choice = cid;
      }
      await persistActiveQuizSession();
      render();
    });
  }

  for (const sbtn of els.main.querySelectorAll("[data-strike-id]")) {
    sbtn.addEventListener("click", () => {
      const cid = sbtn.dataset.strikeId;
      if (state.quiz.struckChoices.has(cid)) state.quiz.struckChoices.delete(cid);
      else state.quiz.struckChoices.add(cid);
      render();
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
      const res = gbtn.dataset.selfGrade;
      if (isPendingMock) {
        session.mock_answers = { ...(session.mock_answers || {}), [idx]: res };
        persistActiveQuizSession().then(() => moveQuizIndex(1));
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

  // Bidirectional Concept Link (from both Dock 📖 개념 & Banner 관련 개념 보기)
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

  document.getElementById("dock-pin")?.addEventListener("click", async () => {
    const nextPinned = await toggleQuestionSummaryPinAtomic(question);
    notifyDbChanged("pin_question");
    await refreshSnapshot();
    showToast(nextPinned ? "문제를 암기요약에 담았습니다." : "암기요약에서 제거했습니다.");
    render();
  });

  document.getElementById("dock-prev")?.addEventListener("click", () => moveQuizIndex(-1));
  document.getElementById("dock-next")?.addEventListener("click", () => moveQuizIndex(1));

  // Image zoom binding inside quiz
  for (const img of els.main.querySelectorAll("[data-zoom-src]")) {
    img.addEventListener("click", () => {
      openImageZoomViewer({
        src: img.dataset.zoomSrc,
        caption: img.dataset.zoomCap,
        alt: img.dataset.zoomAlt,
      });
    });
  }
}

// ---------------------------------------------------------------------------
// 4. MEMORIZATION SUMMARY TAB & A4 PDF EXPORT (암기요약)
// ---------------------------------------------------------------------------

function handleSummaryPdfExport() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    showToast("불러온 자격증 팩이 없습니다.");
    return;
  }
  const data = getCertPinnedAndWrongData(activeCert.cert_id);
  if (data.totalSummaryCount === 0) {
    showToast("PDF로 출력할 담은 요약이나 오답노트 항목이 아직 없습니다.");
    return;
  }

  els.printSheet.innerHTML = buildSummaryPrintHtml({
    certName: activeCert.name,
    createdAt: getKstIsoNow(),
    pinnedConcepts: data.pinnedConcepts,
    pinnedQuestions: data.pinnedQuestions,
    wrongQuestions: data.wrongQuestions,
  });

  showToast("인쇄 창에서 'PDF로 저장'을 선택하세요.");
  setTimeout(() => window.print(), 120);
}

function renderSummaryView() {
  const activeCert = getActiveCert();
  if (!activeCert) {
    els.main.innerHTML = renderEmptyShellHtml();
    bindEmptyImportTrigger();
    return;
  }

  const certId = activeCert.cert_id;
  const data = getCertPinnedAndWrongData(certId);
  const filter = state.summaryFilter || "all";

  const showConcepts = filter === "all" || filter === "concepts";
  const showQuestions = filter === "all" || filter === "questions";
  const showWrong = filter === "all" || filter === "wrong";

  const conceptsHtml =
    showConcepts && data.pinnedConcepts.length > 0
      ? `
        <div class="section-heading">담은 개념 요약 (${data.pinnedConcepts.length})</div>
        ${data.pinnedConcepts
          .map(
            (c) => `
              <article class="summary-item-card">
                <div class="summary-item-head">
                  <div>
                    <span class="summary-tag concept">개념 요약</span>
                    <div style="font-weight:800;font-size:0.95rem;margin-top:4px;">${escapeHtml(c.title)}</div>
                  </div>
                  <button class="btn btn-secondary btn-xs" type="button" data-sum-open-cid="${escapeHtml(
                    c.conceptId
                  )}">보기</button>
                </div>
                ${c.shortSummary ? `<p style="margin:4px 0 6px;font-size:0.86rem;">${escapeHtml(c.shortSummary)}</p>` : ""}
                ${
                  c.memoryTip
                    ? `<div class="memory-sage-box" style="padding:8px 10px;font-size:0.83rem;">${escapeHtml(c.memoryTip)}</div>`
                    : ""
                }
              </article>
            `
          )
          .join("")}
      `
      : "";

  const renderQCards = (list, heading, tagText, tagCls) => {
    if (list.length === 0) return "";
    return `
      <div class="section-heading">${heading} (${list.length})</div>
      ${list
        .map((q) => {
          const ans =
            q.question_type === "mcq"
              ? q.answer?.correct_choice_id || "-"
              : q.answer?.model_answer || "-";
          return `
            <article class="summary-item-card">
              <div class="summary-item-head">
                <div>
                  <span class="summary-tag ${tagCls}">${tagText} · 정답 ${escapeHtml(ans)}</span>
                  <div style="font-weight:700;font-size:0.9rem;margin-top:4px;">${escapeHtml(q.stem)}</div>
                </div>
                <button class="btn btn-secondary btn-xs" type="button" data-sum-solve-qid="${escapeHtml(
                  q.id
                )}">풀기</button>
              </div>
              ${
                q.explanation?.core
                  ? `<p class="muted" style="margin:4px 0 6px;font-size:0.84rem;color:var(--text);">${escapeHtml(
                      q.explanation.core
                    )}</p>`
                  : ""
              }
              ${
                q.explanation?.memory_tip
                  ? `<div class="memory-sage-box" style="padding:8px 10px;font-size:0.82rem;">${escapeHtml(
                      q.explanation.memory_tip
                    )}</div>`
                  : ""
              }
            </article>
          `;
        })
        .join("")}
    `;
  };

  els.main.innerHTML = `
    <section class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;">
        <div>
          <h2 class="card-title" style="margin:0;">${escapeHtml(activeCert.short_name)} 암기요약</h2>
          <div class="muted" style="font-size:0.8rem;">
            개념 ${data.pinnedConcepts.length} · 담은 문제 ${data.pinnedQuestions.length} · 오답노트 ${data.wrongQuestions.length}
          </div>
        </div>
      </div>
      <div class="btn-row">
        <button id="btn-summary-pdf" class="btn btn-primary" type="button" ${
          data.totalSummaryCount === 0 ? "disabled" : ""
        }>
          ${svgIcon("printer", "ico-sm")}
          <span>PDF 추출 / 인쇄</span>
        </button>
        <button id="btn-summary-retry-wrong" class="btn btn-secondary" type="button" ${
          data.wrongQuestions.length === 0 ? "disabled" : ""
        }>오답 풀기 (${data.wrongQuestions.length})</button>
      </div>
    </section>

    <div class="chip-row">
      <button class="chip ${filter === "all" ? "active" : ""}" type="button" data-sum-filter="all">전체 (${data.totalSummaryCount})</button>
      <button class="chip ${filter === "concepts" ? "active" : ""}" type="button" data-sum-filter="concepts">담은 개념 (${data.pinnedConcepts.length})</button>
      <button class="chip ${filter === "questions" ? "active" : ""}" type="button" data-sum-filter="questions">담은 문제 (${data.pinnedQuestions.length})</button>
      <button class="chip ${filter === "wrong" ? "active" : ""}" type="button" data-sum-filter="wrong">오답 노트 (${data.wrongQuestions.length})</button>
    </div>

    ${
      data.totalSummaryCount === 0
        ? `
          <div class="card">
            <h3 class="card-title">아직 담은 암기 요약이 없습니다</h3>
            <p class="helper-text" style="margin-bottom:0;">
              개념 상세 상단의 <strong>암기요약 담기</strong> 또는 퀴즈 하단의 <strong>요약</strong> 버튼을 누르거나, 틀린 문제가 생기면 이곳에 자동으로 모입니다.
            </p>
          </div>
        `
        : `
          ${conceptsHtml}
          ${showQuestions ? renderQCards(data.pinnedQuestions, "담은 핵심 문제", "요약 담기", "question") : ""}
          ${showWrong ? renderQCards(data.wrongQuestions, "자동 수집 오답 노트", "오답 노트", "wrong") : ""}
        `
    }
  `;

  document.getElementById("btn-summary-pdf")?.addEventListener("click", handleSummaryPdfExport);
  document.getElementById("btn-summary-retry-wrong")?.addEventListener("click", () => {
    startSession(
      data.wrongQuestions.map((q) => q.id),
      `${activeCert.short_name} 오답 노트 복습`,
      { examId: certId, quizMode: "instant" }
    );
  });

  for (const btn of els.main.querySelectorAll("[data-sum-filter]")) {
    btn.addEventListener("click", () => {
      state.summaryFilter = btn.dataset.sumFilter;
      render();
    });
  }
  for (const btn of els.main.querySelectorAll("[data-sum-open-cid]")) {
    btn.addEventListener("click", () => openConceptDetailById(btn.dataset.sumOpenCid, null));
  }
  for (const btn of els.main.querySelectorAll("[data-sum-solve-qid]")) {
    btn.addEventListener("click", () => {
      startSession([btn.dataset.sumSolveQid], `${activeCert.short_name} 요약 문제 복습`, {
        examId: certId,
        quizMode: "instant",
      });
    });
  }
}

// ---------------------------------------------------------------------------
// 5. PACK MANAGER & SETTINGS VIEW (Top-Right 📦 Icon)
// ---------------------------------------------------------------------------

async function handlePcTombstonesFileSelect(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    const res = await applyPcTombstonesAtomic(payload);
    notifyDbChanged("tombstones_confirm");
    await refreshSnapshot();
    showToast(`PC 중지 목록 대조 완료 (세대 ${res.generation})`);
    render();
  } catch (err) {
    showToast(`중지 목록 대조 실패: ${err.message}`);
  }
}

async function handleBackupExport() {
  try {
    await refreshSnapshot();
    const backupObj = await buildBackupJson(state.snapshot);
    const blob = new Blob([JSON.stringify(backupObj, null, 2) + "\n"], {
      type: "application/json;charset=utf-8",
    });
    const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    const filename = `studynote-backup-${nowTag}.json`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    await setSetting("backup_meta", { last_backup_at: backupObj.created_at, answers_since_backup: 0 });
    showToast(`백업 저장 완료: ${filename}`);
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
    els.restoreModalBody.innerHTML = `
      <div class="banner success">무결성 체크섬 · 키/타입 · 건수 검사 통과</div>
      <div class="responsive-table-wrap">
        <table class="data-table">
          <thead><tr><th>항목</th><th>현재 기기</th><th>백업 파일</th></tr></thead>
          <tbody>
            <tr><td>백업 시각</td><td>-</td><td>${escapeHtml(d.created_at)}</td></tr>
            <tr><td>풀이 기록</td><td>${d.current_logs}건</td><td>${d.backup_logs}건</td></tr>
            <tr><td>미해결 오답</td><td>${d.current_unresolved}건</td><td>${d.backup_unresolved}건</td></tr>
          </tbody>
        </table>
      </div>
    `;
    openModal("restore-modal");
  } catch (err) {
    showToast(`백업 읽기 실패: ${err.message}`);
  }
}

async function handleMasteryNotesExport() {
  try {
    await refreshSnapshot();
    const payload = buildMasteryExportJson(state.snapshot, null);
    if (payload.counts.total === 0) {
      showToast("내보낼 '모름' 또는 '애매함' 항목이 없습니다.");
      return;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], {
      type: "application/json;charset=utf-8",
    });
    const nowTag = getKstIsoNow().replace(/[-:]/g, "").slice(0, 13).replace("T", "-");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `studynote-mastery-notes-${nowTag}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    showToast(`맞춤 암기노트 JSON 저장 완료 (${payload.counts.total}건)`);
  } catch (err) {
    showToast(`내보내기 실패: ${err.message}`);
  }
}

function renderSettingsView() {
  const mastery = computeMasterySummary(state.snapshot, null);
  const reportedList = getActiveReports(state.snapshot.progressList);

  els.main.innerHTML = `
    <div class="settings-group-title">로컬 ZIP 자격증 팩 불러오기</div>
    <div class="settings-list-card">
      <button id="btn-settings-import-any" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("upload")}
          <span>
            <div class="settings-row-title">자격증 ZIP 팩 불러오기 (자동 인식)</div>
            <div class="settings-row-sub">표준 자격증 .zip 및 .studynote.zip (100% 기기 로컬 처리)</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <label class="settings-row" for="input-tombstones-json">
        <span class="settings-row-left">
          ${svgIcon("monitor-sync")}
          <span>
            <div class="settings-row-title">PC 중지목록 대조</div>
            <div class="settings-row-sub">tombstones.json · 누적 ${state.snapshot.tombstones.length}건 (세대 ${state.snapshot.tombstoneMeta.generation})</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
    </div>
    <input id="input-tombstones-json" type="file" accept=".json,application/json" class="hidden" />

    <div class="settings-group-title">설치된 자격증 팩 (${state.snapshot.packs.length}개)</div>
    <div class="card" style="padding:12px 14px;">
      ${
        state.snapshot.packs.length === 0
          ? `<p class="muted" style="margin:4px 0;">설치된 팩이 없습니다. 위 버튼으로 로컬 ZIP 파일을 추가해 주세요.</p>`
          : state.snapshot.packs
              .map(
                (p) => `
                  <div class="list-item">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.9rem;">${escapeHtml(p.name || p.title || p.pack_id)}</div>
                      <div class="muted" style="font-size:0.76rem;">
                        ${escapeHtml(p.pack_id)} v${escapeHtml(p.pack_version)} · 개념 ${p.concept_count || 0} · 문항 ${p.question_count || 0}
                      </div>
                    </div>
                    <button class="btn btn-secondary btn-xs" data-delete-pack="${escapeHtml(p.pack_id)}" type="button">제거</button>
                  </div>
                `
              )
              .join("")
      }
    </div>

    <div class="settings-group-title">백업 · 복구 및 내보내기</div>
    <div class="settings-list-card">
      <button id="btn-export-backup" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("upload")}
          <span>
            <div class="settings-row-title">학습 기록 백업 내보내기</div>
            <div class="settings-row-sub">풀이 기록 · 오답 · 암기요약 핀 JSON 저장</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
      <label class="settings-row" for="input-restore-json">
        <span class="settings-row-left">
          ${svgIcon("download")}
          <span>
            <div class="settings-row-title">백업 파일 복구하기</div>
            <div class="settings-row-sub">SHA-256 무결성 검증 후 안전 복원</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </label>
      <button id="btn-export-mastery" class="settings-row" type="button">
        <span class="settings-row-left">
          ${svgIcon("file-text")}
          <span>
            <div class="settings-row-title">숙지도 암기노트 JSON 내보내기</div>
            <div class="settings-row-sub">모름 ${mastery.unknown} · 애매함 ${mastery.unsure} 항목</div>
          </span>
        </span>
        <span class="cert-chevron">${CHEVRON_RIGHT_SVG}</span>
      </button>
    </div>
    <input id="input-restore-json" type="file" accept=".json,application/json" class="hidden" />

    <div class="settings-group-title">화면 및 오프라인 정보</div>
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
            <div class="settings-row-title">앱 버전 · 오프라인 상태</div>
            <div class="settings-row-sub">
              수식: ${isKatexLoaded() ? "KaTeX 로컬" : "내장 폴백"} · 신고: ${reportedList.length}건 · 영구 저장: ${state.storagePersisted ? "승인" : "기본"}
            </div>
          </span>
        </span>
        <span class="muted" style="font-size:0.78rem;font-weight:700;">v${APP_VERSION} · ${
    state.swReady ? "오프라인 준비" : "로컬"
  }</span>
      </div>
    </div>
  `;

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
  document.getElementById("btn-export-mastery")?.addEventListener("click", handleMasteryNotesExport);

  for (const btn of els.main.querySelectorAll("[data-delete-pack]")) {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.deletePack;
      if (!confirm(`학습 팩 '${pid}'을(를) 제거할까요? (풀이 기록과 암기요약 핀은 보존됩니다)`)) return;
      const res = await deletePackAtomic(pid);
      notifyDbChanged("pack_delete");
      await refreshSnapshot();
      showToast(`팩 제거 완료: ${res.pack_id} (학습 기록 보존됨)`);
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
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.addEventListener("click", () => {
      const targetTab = btn.dataset.tab;
      if (targetTab !== "concepts") {
        state.conceptReturnContext = null;
      }
      if (targetTab === "concepts" && state.tab === "concepts") {
        state.conceptNav = { level: "parts", partKey: null, chapterKey: null, conceptId: null, revealedCloze: new Set() };
      }
      setTab(targetTab);
    });
  }

  els.btnCertSwitcher?.addEventListener("click", openCertSwitcherSheet);
  els.btnOpenSettings?.addEventListener("click", () => setTab("settings"));
  els.btnOpenSearch?.addEventListener("click", openSearchModal);

  els.btnTopTheme?.addEventListener("click", async () => {
    state.uiPrefs.theme = state.uiPrefs.theme === "dark" ? "light" : "dark";
    await setSetting("ui_prefs", state.uiPrefs);
    applyUiPrefs();
    render();
  });

  els.btnBack?.addEventListener("click", () => {
    if (state.tab === "settings") {
      setTab(state.prevTab || "home");
      return;
    }
    if (state.tab === "quiz") {
      clearQuizTimer();
      setTab(state.prevTab === "quiz" ? "study" : state.prevTab || "study");
    }
  });

  els.btnHeaderJump?.addEventListener("click", openQuizJumpModal);
  els.btnMockSubmitTop?.addEventListener("click", handleBulkMockSubmit);

  els.globalZipInput?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0], null);
    e.target.value = "";
  });

  // 200ms Debounced Global Search Input
  els.globalSearchInput?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      renderGlobalSearchResults(state.searchQuery);
    }, 200);
  });

  // Zoom Controls (100% / 150% / 200%)
  for (const zbtn of els.imageModal.querySelectorAll("[data-zoom-scale]")) {
    zbtn.addEventListener("click", () => setZoomScale(Number(zbtn.dataset.zoomScale)));
  }

  for (const closeEl of document.querySelectorAll("[data-close-modal]")) {
    closeEl.addEventListener("click", () => closeModal(closeEl.dataset.closeModal));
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
    if (!state.pendingRestorePayload) return;
    try {
      const res = await restoreBackupAtomic(state.pendingRestorePayload);
      state.pendingRestorePayload = null;
      closeModal("restore-modal");
      notifyDbChanged("backup_restore");
      await refreshSnapshot();
      showToast(`복구 완료 (기록 ${res.restored_logs}건 복원)`);
      render();
    } catch (err) {
      showToast(`복구 실패: ${err.message}`);
    }
  });

  if (syncChannel) {
    syncChannel.onmessage = () => revalidateActiveView("cross_tab").catch(() => {});
  }
  window.addEventListener("storage", (e) => {
    if (e.key === "studynote_sync_ping") revalidateActiveView("cross_tab_storage").catch(() => {});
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
