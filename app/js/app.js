import {
  APP_VERSION,
  EXAM_LABELS,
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
  setSetting,
  toggleFavoriteAtomic,
} from "./db.js";
import { checkQuestionEligibility } from "./guard.js";
import {
  buildTodayTenIds,
  computeStudyStats,
  getActiveReports,
  partitionQuestionsByGuard,
} from "./engine.js";
import { buildBackupJson, validateBackupPayload } from "./backup.js";
import { initOfflineKatex, isKatexLoaded, renderMathBlockHtml } from "./math_renderer.js";
import { readZipFile } from "./zip_reader.js";

const SYNC_CHANNEL_NAME = "studynote-db-sync";
const syncChannel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(SYNC_CHANNEL_NAME) : null;

const state = {
  tab: "home", // "home" | "study" | "review" | "stats" | "quiz"
  snapshot: null,
  uiPrefs: { fontScale: 2, theme: "light", selectedExam: "" },
  quiz: null, // active quiz UI state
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
  offlineBadge: document.getElementById("offline-badge"),
  bottomNav: document.getElementById("bottom-nav"),
  toast: document.getElementById("toast"),
  imageModal: document.getElementById("image-modal"),
  imageModalImg: document.getElementById("image-modal-img"),
  imageModalCaption: document.getElementById("image-modal-caption"),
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
  document.body.dataset.fontScale = String(state.uiPrefs.fontScale || 2);
  document.body.dataset.theme = state.uiPrefs.theme === "dark" ? "dark" : "light";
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
  applyUiPrefs();
}

/**
 * Re-reads live DB and immediately re-renders current screen (including open quiz/review items)
 * when another tab mutates state, tab regains visibility/focus, or KST midnight passes (Critical #4).
 */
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

function updateOfflineBadge(detail = null) {
  const online = navigator.onLine;
  if (state.swReady) {
    els.offlineBadge.textContent = online ? "오프라인 준비됨" : "오프라인 모드";
    els.offlineBadge.className = "status-pill ready";
  } else {
    els.offlineBadge.textContent = detail || (online ? "오프라인 미준비" : "오프라인(캐시 미확인)");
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

/**
 * Non-blocking SW registration with bounded cache verification (MVP_CODE_AUDIT Major #11).
 */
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
    const allCached = await verifySwCacheWithTimeout(activeSw, 3000);
    state.swReady = allCached;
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

function setTab(tabName) {
  revokeObjectUrls();
  state.tab = tabName;
  const isQuiz = tabName === "quiz";
  els.btnBack.classList.toggle("hidden", !isQuiz);
  els.bottomNav.classList.toggle("hidden", isQuiz);

  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  }

  const titles = {
    home: "합격노트",
    study: "문제풀이",
    review: "오답 · 복습",
    stats: "통계 · 자료 관리",
    quiz: "문제 풀이",
  };
  els.headerTitle.textContent = titles[tabName] || "합격노트";
  render();
}

function getExamFilter() {
  return state.uiPrefs.selectedExam || null;
}

function getAvailableExams() {
  const set = new Set(state.snapshot.questions.map((q) => q.exam_id));
  return Array.from(set);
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
// Quiz Session Lifecycle (Pinned Revisions + Busy Lock + Immediate Sync)
// ---------------------------------------------------------------------------

async function startSession(questionIds, modeLabel = "일반 학습") {
  if (!questionIds || questionIds.length === 0) {
    showToast("출제 가능한 검증 완료 문항이 없습니다.");
    return;
  }

  // Pin exact revision of each question in session (MVP_CODE_AUDIT Critical #2)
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

  const session = {
    session_id: createSessionId(),
    mode_label: modeLabel,
    exam_id: getExamFilter(),
    question_ids: validIds,
    question_revisions: questionRevisions,
    current_index: 0,
    started_at: getKstIsoNow(),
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
  };
  setTab("quiz");
}

function getCurrentQuestionWithGuard() {
  if (!state.quiz) return null;
  const { session } = state.quiz;
  const qid = session.question_ids[session.current_index];
  const pinnedRevision = session.question_revisions?.[qid];
  const question = state.snapshot.questions.find((q) => q.id === qid) || null;
  const progress = question ? state.snapshot.progressMap.get(question.id) || null : null;

  // Critical #2: Reject session item lacking a valid positive integer pinned revision and auto-reset session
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
  // Immediately sync in-memory snapshot (MVP_CODE_AUDIT Major #8)
  state.snapshot.settings.active_session = structuredClone(state.quiz.session);
}

async function handleSubmitAnswer(result, gradingMode, selectedChoiceId = null) {
  if (!state.quiz || state.quiz.busy) return;
  const ctx = getCurrentQuestionWithGuard();
  if (!ctx || !ctx.question) return;

  state.quiz.busy = true;
  render(); // Lock inputs while transaction executes (Major #7)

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
      // Display existing log's authoritative answer & result (MVP_CODE_AUDIT Major #7)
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
  render(); // Lock navigation buttons against rapid double-tap (Major #7)

  try {
    if (nextIdx >= state.quiz.session.question_ids.length) {
      await setSetting("active_session", null);
      state.snapshot.settings.active_session = null;
      state.quiz = null;
      notifyDbChanged("session_finish");
      await refreshSnapshot();
      showToast("학습 세션을 완료했습니다.");
      setTab("home");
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
    // Sync memory snapshot immediately so Back/Export sees latest position (Major #8)
    state.snapshot.settings.active_session = structuredClone(state.quiz.session);
  } catch (err) {
    showToast(`이동 저장 실패: ${err.message}`);
  } finally {
    if (state.quiz) {
      state.quiz.busy = false;
      render();
    }
  }
}

// ---------------------------------------------------------------------------
// Pack Import (.studynote.zip), PC Tombstones Confirmation, Backup Export/Restore
// ---------------------------------------------------------------------------

async function handlePackFileSelect(file) {
  if (!file) return;
  try {
    const zip = await readZipFile(file);
    const manifestText = zip.getText("manifest.json");
    const questionsText = zip.getText("questions.json");
    const tombstonesText = zip.getText("tombstones.json");

    if (!manifestText || !questionsText) {
      throw new Error("필수 파일(manifest.json / questions.json)이 누락된 문제팩입니다.");
    }
    // Critical #1: tombstones.json is MANDATORY (never default to empty)
    if (!tombstonesText) {
      throw new Error("필수 파일(tombstones.json)이 누락되었습니다. 최신 PC 빌더로 생성한 팩만 불러올 수 있습니다.");
    }

    const manifest = JSON.parse(manifestText);
    const questions = JSON.parse(questionsText);
    const units = JSON.parse(zip.getText("units.json") || "[]");
    const passages = JSON.parse(zip.getText("passages.json") || "[]");
    const tombstonesPayload = JSON.parse(tombstonesText);

    if (!manifest.pack_id || !manifest.pack_version || !Array.isArray(questions)) {
      throw new Error("문제팩 형식이 올바르지 않습니다.");
    }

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
      tombstonesPayload,
      mediaEntries,
    });
    notifyDbChanged("pack_import");
    await refreshSnapshot();

    const { eligible, blocked } = partitionQuestionsByGuard(state.snapshot);
    const lockNote =
      summary.locked_exams.length > 0
        ? ` · 구세대 잠금 유지(${summary.locked_exams.join(",")})`
        : "";
    showToast(
      `문제팩 설치 완료 (${summary.pack_id}@${summary.pack_version}, 출제 가능 ${eligible.length} / 차단 ${blocked.length}${lockNote})`
    );
    render();
  } catch (err) {
    showToast(`문제팩 불러오기 실패: ${err.message}`);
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
    // Always re-read live IndexedDB before exporting (MVP_CODE_AUDIT Major #8)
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
        • 새 기기이거나 시험별 문제팩 세대가 낮으면 PC 최신 문제팩 또는 중지 목록 대조 전까지 기록 열람만 허용됩니다.
      </p>
    `;
    openModal("restore-modal");
  } catch (err) {
    showToast(`백업 파일 읽기 실패: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Views Rendering
// ---------------------------------------------------------------------------

function renderExamSelectorHtml() {
  const exams = getAvailableExams();
  if (exams.length === 0) return "";
  const cur = state.uiPrefs.selectedExam || "";
  const options = [
    `<option value="" ${cur === "" ? "selected" : ""}>전체 설치 자격증</option>`,
    ...exams.map(
      (id) =>
        `<option value="${escapeHtml(id)}" ${cur === id ? "selected" : ""}>${escapeHtml(
          EXAM_LABELS[id] || id
        )}</option>`
    ),
  ].join("");
  return `
    <label class="field-label" for="exam-select">학습 자격증</label>
    <select id="exam-select" class="select-input">${options}</select>
  `;
}

function renderHomeView() {
  const examId = getExamFilter();
  const stats = computeStudyStats(state.snapshot, examId);
  const activeSession = state.snapshot.settings.active_session;
  const backupMeta = state.snapshot.settings.backup_meta || {
    last_backup_at: null,
    answers_since_backup: 0,
  };
  const needsBackup = (backupMeta.answers_since_backup || 0) >= 50;
  const lockedDevice = isExamLocked(examId);
  const todayIds = buildTodayTenIds(state.snapshot, examId);

  let html = "";

  if (lockedDevice) {
    html += `
      <div class="banner danger">
        <strong>PC 중지 목록 확인 전 출제 잠금:</strong> 통계·관리 탭에서 최신 문제팩 또는 PC <code>tombstones.json</code>(세대 ${state.snapshot.tombstoneMeta.generation} 이상)을 대조하기 전까지 기록 열람만 허용됩니다.
      </div>
    `;
  }

  if (needsBackup) {
    html += `
      <div class="banner warn">
        마지막 백업 이후 ${backupMeta.answers_since_backup}문항을 풀었습니다. <strong>통계·관리</strong>에서 백업 JSON 저장을 권장합니다.
      </div>
    `;
  }

  if (state.snapshot.packs.length === 0) {
    html += `
      <div class="card">
        <h2 class="card-title">문제팩을 먼저 불러오세요</h2>
        <p class="helper-text">
          PC에서 <code>tools/build_pack.py</code>로 생성한 <code>.studynote.zip</code> 문제팩을 불러오면 오프라인 학습을 바로 시작할 수 있습니다.
        </p>
        <button class="btn btn-primary btn-block" id="btn-home-goto-import" type="button">문제팩(.zip) 불러오기</button>
      </div>
    `;
  }

  html += `
    <div class="card">
      ${renderExamSelectorHtml()}
      <div style="margin-top:10px;" class="muted">
        출제 가능 검증 문항 <strong>${stats.eligibleCount}</strong>건
        ${stats.blockedCount > 0 ? ` · 하드 가드 차단 <strong>${stats.blockedCount}</strong>건` : ""}
      </div>
    </div>

    <div class="metrics-grid">
      <div class="metric-box">
        <div class="metric-label">연속 학습일</div>
        <div class="metric-value">${stats.streak}일</div>
      </div>
      <div class="metric-box">
        <div class="metric-label">오늘 풀이</div>
        <div class="metric-value">${stats.todayCount}문항</div>
      </div>
      <div class="metric-box">
        <div class="metric-label">복습 예정</div>
        <div class="metric-value">${stats.dueReviewCount}문항</div>
      </div>
      <div class="metric-box">
        <div class="metric-label">미해결 오답</div>
        <div class="metric-value">${stats.unresolvedCount}문항</div>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">빠른 학습 시작</h2>
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${
          activeSession && activeSession.question_ids?.length > 0
            ? `<button class="btn btn-primary btn-block" id="btn-resume-session" type="button" ${
                lockedDevice ? "disabled" : ""
              }>이어서 풀기 (${activeSession.current_index + 1} / ${activeSession.question_ids.length} · ${escapeHtml(
                activeSession.mode_label
              )})</button>`
            : ""
        }
        <button class="btn ${activeSession ? "btn-secondary" : "btn-primary"} btn-block" id="btn-start-today10" type="button" ${
          lockedDevice || todayIds.length === 0 ? "disabled" : ""
        }>
          오늘의 ${todayIds.length > 0 ? Math.min(10, todayIds.length) : 10}문제 시작
        </button>
      </div>
      ${
        stats.eligibleCount === 0 && stats.blockedCount > 0
          ? `<p class="helper-text" style="margin-top:10px;">설치된 ${stats.blockedCount}문항이 미검증·만료·신고 또는 중지 상태로 하드 가드에 의해 차단되었습니다. 통계·관리 탭에서 상세 사유를 확인하세요.</p>`
          : ""
      }
    </div>
  `;

  els.main.innerHTML = html;

  document.getElementById("btn-home-goto-import")?.addEventListener("click", () => setTab("stats"));
  document.getElementById("exam-select")?.addEventListener("change", async (e) => {
    state.uiPrefs.selectedExam = e.target.value;
    await setSetting("ui_prefs", state.uiPrefs);
    render();
  });
  document.getElementById("btn-resume-session")?.addEventListener("click", () => {
    if (activeSession) openQuizSession(activeSession);
  });
  document.getElementById("btn-start-today10")?.addEventListener("click", () => {
    startSession(todayIds, `오늘의 ${todayIds.length}문제`);
  });
}

function renderStudyView() {
  const examId = getExamFilter();
  const { eligible, blocked } = partitionQuestionsByGuard(state.snapshot, examId);
  const units = Array.from(state.snapshot.unitMap.values()).filter((u) => !examId || u.exam_id === examId);
  const lockedDevice = isExamLocked(examId);

  els.main.innerHTML = `
    <div class="card">
      <h2 class="card-title">학습 조건 선택</h2>
      ${renderExamSelectorHtml()}

      <label class="field-label" for="unit-select">단원</label>
      <select id="unit-select" class="select-input">
        <option value="">전체 단원</option>
        ${units.map((u) => `<option value="${escapeHtml(u.unit_id)}">${escapeHtml(u.title)}</option>`).join("")}
      </select>

      <label class="field-label" for="order-select">출제 순서</label>
      <select id="order-select" class="select-input">
        <option value="sequential">순차 풀이</option>
        <option value="random">랜덤 풀이</option>
      </select>

      <label class="field-label" for="count-select">문항 수</label>
      <select id="count-select" class="select-input">
        <option value="5">5문항</option>
        <option value="10" selected>10문항</option>
        <option value="20">20문항</option>
        <option value="999">가능한 전체</option>
      </select>

      <p id="study-avail-text" class="helper-text" style="margin-top:10px;">
        현재 조건 출제 가능: <strong>${eligible.length}</strong>문항 (차단 ${blocked.length}문항)
      </p>

      <button id="btn-start-custom" class="btn btn-primary btn-block" type="button" ${
        lockedDevice || eligible.length === 0 ? "disabled" : ""
      }>풀이 시작</button>
    </div>
  `;

  const unitSel = document.getElementById("unit-select");
  const orderSel = document.getElementById("order-select");
  const countSel = document.getElementById("count-select");
  const availText = document.getElementById("study-avail-text");
  const startBtn = document.getElementById("btn-start-custom");

  function computeFiltered() {
    const uid = unitSel.value || null;
    const part = partitionQuestionsByGuard(state.snapshot, getExamFilter(), uid);
    availText.innerHTML = `현재 조건 출제 가능: <strong>${part.eligible.length}</strong>문항 (차단 ${part.blocked.length}문항)`;
    startBtn.disabled = lockedDevice || part.eligible.length === 0;
    return part.eligible;
  }

  document.getElementById("exam-select")?.addEventListener("change", async (e) => {
    state.uiPrefs.selectedExam = e.target.value;
    await setSetting("ui_prefs", state.uiPrefs);
    render();
  });
  unitSel.addEventListener("change", computeFiltered);

  startBtn.addEventListener("click", () => {
    let list = computeFiltered();
    if (orderSel.value === "random") {
      list = [...list].sort(() => Math.random() - 0.5);
    }
    const maxN = Number(countSel.value);
    const ids = list.slice(0, maxN).map((q) => q.id);
    startSession(ids, orderSel.value === "random" ? "랜덤 학습" : "단원 학습");
  });
}

function renderReviewView() {
  const examId = getExamFilter();
  const todayKst = getKstDateString();
  // Always re-filter by live Hard Guard so reported/tombstoned/expired items vanish immediately (Critical #4)
  const { eligible } = partitionQuestionsByGuard(state.snapshot, examId, null, todayKst);
  const eligibleMap = new Map(eligible.map((q) => [q.id, q]));
  const lockedDevice = isExamLocked(examId);

  const dueIds = [];
  const unresolvedIds = [];
  const favoriteIds = [];

  for (const p of state.snapshot.progressList) {
    if (!eligibleMap.has(p.question_id)) continue;
    if (p.next_review_date && todayKst >= p.next_review_date) dueIds.push(p.question_id);
    if (p.unresolved) unresolvedIds.push(p.question_id);
    if (p.favorite) favoriteIds.push(p.question_id);
  }

  els.main.innerHTML = `
    <div class="card">
      <h2 class="card-title">간격 반복 복습 (Leitner)</h2>
      <p class="helper-text">오답·부분정답은 다음 날 복습으로 등록되며, 예정일 이후 1차(+3일) → 2차(+7일) 성공 시 해결 처리됩니다. 같은 날 반복 정답은 단계를 올리지 않습니다.</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <button id="btn-rev-due" class="btn btn-primary btn-block" type="button" ${
          lockedDevice || dueIds.length === 0 ? "disabled" : ""
        }>오늘 복습 예정 풀기 (${dueIds.length}문항)</button>
        <button id="btn-rev-unresolved" class="btn btn-secondary btn-block" type="button" ${
          lockedDevice || unresolvedIds.length === 0 ? "disabled" : ""
        }>미해결 오답노트 전체 (${unresolvedIds.length}문항)</button>
        <button id="btn-rev-fav" class="btn btn-secondary btn-block" type="button" ${
          lockedDevice || favoriteIds.length === 0 ? "disabled" : ""
        }>즐겨찾기 모아 풀기 (${favoriteIds.length}문항)</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">미해결 오답 목록</h2>
      ${
        unresolvedIds.length === 0
          ? '<p class="muted">현재 출제 가능한 미해결 오답이 없습니다.</p>'
          : unresolvedIds
              .map((qid) => {
                const q = eligibleMap.get(qid);
                const p = state.snapshot.progressMap.get(qid);
                return `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(q.id)}</strong> <span class="muted">rev.${q.revision}</span>
                      <div class="muted">${escapeHtml(q.stem.slice(0, 48))}...</div>
                      <div class="muted" style="font-size:0.78rem;">다음 복습일: ${escapeHtml(p?.next_review_date || "-")} · 단계 ${p?.review_level || 0}</div>
                    </div>
                    <button class="btn btn-secondary" data-solve-single="${escapeHtml(q.id)}" type="button" ${
                      lockedDevice ? "disabled" : ""
                    }>풀기</button>
                  </div>
                `;
              })
              .join("")
      }
    </div>
  `;

  document.getElementById("btn-rev-due")?.addEventListener("click", () => startSession(dueIds, "오늘 복습"));
  document.getElementById("btn-rev-unresolved")?.addEventListener("click", () => startSession(unresolvedIds, "오답노트"));
  document.getElementById("btn-rev-fav")?.addEventListener("click", () => startSession(favoriteIds, "즐겨찾기"));
  for (const btn of els.main.querySelectorAll("[data-solve-single]")) {
    btn.addEventListener("click", () => startSession([btn.dataset.solveSingle], "단일 복습"));
  }
}

function renderStatsView() {
  const examId = getExamFilter();
  const stats = computeStudyStats(state.snapshot, examId);
  const { blocked } = partitionQuestionsByGuard(state.snapshot, examId);
  const reportedList = getActiveReports(state.snapshot.progressList);

  const blockReasonCounts = {};
  for (const b of blocked) {
    blockReasonCounts[b.guard.code] = (blockReasonCounts[b.guard.code] || 0) + 1;
  }

  const examLockSummary = Object.entries(state.snapshot.tombstoneMeta?.by_exam || {})
    .map(
      ([eid, info]) =>
        `${escapeHtml(eid)}: gen ${info.generation} (${info.pc_confirmed ? "PC 확인됨" : "대조 필요"})`
    )
    .join(" · ");

  els.main.innerHTML = `
    <div class="card">
      <h2 class="card-title">학습 통계 요약</h2>
      <div class="metrics-grid">
        <div class="metric-box">
          <div class="metric-label">연속 / 누적 학습일</div>
          <div class="metric-value">${stats.streak} / ${stats.cumulativeDays}일</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">전체 정답률</div>
          <div class="metric-value">${stats.accuracy !== null ? `${stats.accuracy}%` : "기록 없음"}</div>
          <div class="muted" style="font-size:0.76rem;">${stats.correctCount} / ${stats.denom}</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">누적 풀이 (고유)</div>
          <div class="metric-value">${stats.totalSubmissions} (${stats.distinctSolved})</div>
        </div>
        <div class="metric-box">
          <div class="metric-label">학습 진도율</div>
          <div class="metric-value">${stats.progressPct}%</div>
          <div class="muted" style="font-size:0.76rem;">${stats.solvedEligible} / ${stats.eligibleCount}</div>
        </div>
      </div>
      ${
        stats.unitStats.length > 0
          ? `
            <h3 style="font-size:0.92rem;margin:10px 0 6px;">단원별 첫 풀이 정답률 (10문항 미만 판단 보류)</h3>
            ${stats.unitStats
              .map(
                (u) => `
                  <div class="list-item" style="flex-direction:column;align-items:stretch;">
                    <div style="display:flex;justify-content:space-between;">
                      <span>${escapeHtml(u.title)}</span>
                      <span>${
                        u.accuracy !== null ? `${u.accuracy}% (${u.first_correct}/${u.first_attempts})` : "기록 없음"
                      } ${!u.weak_judgable ? '<span class="muted">(표본&lt;10 보류)</span>' : ""}</span>
                    </div>
                    <div class="progress-bar"><div class="progress-fill" style="width:${u.accuracy || 0}%;"></div></div>
                  </div>
                `
              )
              .join("")}
          `
          : ""
      }
    </div>

    <div class="card">
      <h2 class="card-title">문제팩 및 중지 목록 관리</h2>
      <p class="helper-text">
        설치된 문제팩: <strong>${state.snapshot.packs.length}</strong>개 · 누적 중지 목록: <strong>${
          state.snapshot.tombstones.length
        }</strong>건 (전역 세대 ${state.snapshot.tombstoneMeta.generation})<br/>
        ${examLockSummary ? `시험별 세대: ${examLockSummary}<br/>` : ""}
        수식 엔진: <strong>${isKatexLoaded() ? "KaTeX 로컬 번들" : "내장 오프라인 세로분수 폴백"}</strong> · 영구 저장 권한: <strong>${
          state.storagePersisted ? "승인됨" : "기본"
        }</strong>
      </p>
      <div class="btn-row">
        <label class="btn btn-primary" for="input-pack-zip">문제팩(.zip) 불러오기</label>
        <label class="btn btn-secondary" for="input-tombstones-json">PC 중지목록 대조</label>
      </div>
      <input id="input-pack-zip" type="file" accept=".zip,.studynote.zip" class="hidden" />
      <input id="input-tombstones-json" type="file" accept=".json,application/json" class="hidden" />

      ${
        state.snapshot.packs.length > 0
          ? `<div style="margin-top:12px;">${state.snapshot.packs
              .map(
                (p) => `
                  <div class="list-item">
                    <div>
                      <strong>${escapeHtml(p.title)}</strong>
                      <div class="muted" style="font-size:0.8rem;">${escapeHtml(p.pack_id)} v${escapeHtml(
                  p.pack_version
                )} · 수록 ${p.question_count}건 (verified ${p.verified_count})</div>
                    </div>
                    <button class="btn btn-secondary" data-delete-pack="${escapeHtml(p.pack_id)}" type="button" style="min-height:40px;padding:6px 10px;font-size:0.82rem;">제거</button>
                  </div>
                `
              )
              .join("")}</div>`
          : ""
      }
      ${
        blocked.length > 0
          ? `<div class="banner warn" style="margin-top:10px;">
              <strong>하드 가드 차단 현황 (${blocked.length}건):</strong>
              ${Object.entries(blockReasonCounts)
                .map(([code, cnt]) => `${escapeHtml(code)} ${cnt}건`)
                .join(", ")}
            </div>`
          : ""
      }
    </div>

    <div class="card">
      <h2 class="card-title">학습 데이터 백업 및 복구</h2>
      <p class="helper-text">백업 JSON에는 학습 기록·복습·즐겨찾기·판별 오류 신고·누적 중지 목록·체크섬이 포함됩니다. 복구 전 전체 키·무결성을 검증하며 기존 판별 신고는 보존됩니다.</p>
      <div class="btn-row">
        <button id="btn-export-backup" class="btn btn-primary" type="button">백업 내보내기</button>
        <label class="btn btn-secondary" for="input-restore-json">백업 복구</label>
        <input id="input-restore-json" type="file" accept=".json,application/json" class="hidden" />
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">화면 설정 (앱 v${APP_VERSION})</h2>
      <label class="field-label">글자 크기</label>
      <div class="btn-row">
        <button class="btn ${state.uiPrefs.fontScale === 1 ? "btn-primary" : "btn-secondary"}" data-font-btn="1" type="button">작게</button>
        <button class="btn ${state.uiPrefs.fontScale === 2 ? "btn-primary" : "btn-secondary"}" data-font-btn="2" type="button">보통</button>
        <button class="btn ${state.uiPrefs.fontScale === 3 ? "btn-primary" : "btn-secondary"}" data-font-btn="3" type="button">크게</button>
      </div>
      <label class="field-label" style="margin-top:12px;">테마</label>
      <div class="btn-row">
        <button class="btn ${state.uiPrefs.theme !== "dark" ? "btn-primary" : "btn-secondary"}" data-theme-btn="light" type="button">라이트 모드</button>
        <button class="btn ${state.uiPrefs.theme === "dark" ? "btn-primary" : "btn-secondary"}" data-theme-btn="dark" type="button">다크 모드</button>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title">판별 오류 신고 목록 (${reportedList.length}건 · 해당 판 즉시 숨김)</h2>
      ${
        reportedList.length === 0
          ? '<p class="muted">신고된 문항이 없습니다.</p>'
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
  `;

  document.getElementById("input-pack-zip")?.addEventListener("change", (e) => {
    handlePackFileSelect(e.target.files?.[0]);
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

  for (const btn of els.main.querySelectorAll("[data-delete-pack]")) {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.deletePack;
      if (!confirm(`문제팩 '${pid}'을(를) 제거하시겠습니까? (개인 학습 기록은 보존됩니다)`)) return;
      const res = await deletePackAtomic(pid);
      notifyDbChanged("pack_delete");
      await refreshSnapshot();
      showToast(`문제팩 제거 완료: ${res.pack_id} (문항 ${res.removed_questions}건 제거, 기록 보존)`);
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
  for (const btn of els.main.querySelectorAll("[data-theme-btn]")) {
    btn.addEventListener("click", async () => {
      state.uiPrefs.theme = btn.dataset.themeBtn;
      await setSetting("ui_prefs", state.uiPrefs);
      applyUiPrefs();
      render();
    });
  }
}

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
    correct: ["correct", "정답"],
    partial: ["partial", "부분정답 (복습 등록)"],
    wrong: ["wrong", "오답 (복습 등록)"],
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
      <div class="banner danger" style="margin-top:8px;">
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
        return `<p style="margin:6px 0;"><strong>${escapeHtml(c.id)} ${isCorrect ? "(정답)" : ""}:</strong> ${escapeHtml(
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
    let tableHtml = "";
    if (exp.comparison_table?.headers && exp.comparison_table?.rows) {
      tableHtml = `
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr>${exp.comparison_table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
            <tbody>${exp.comparison_table.rows
              .map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
              .join("")}</tbody>
          </table>
        </div>
      `;
    }
    accordions.push(`
      <details class="accordion">
        <summary>상세 이론 · 비교 정리</summary>
        <div class="accordion-body">
          ${exp.detail ? `<p style="margin-top:0;">${escapeHtml(exp.detail)}</p>` : ""}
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
          ${exp.pitfalls ? `<p style="margin-top:0;"><strong>주의:</strong> ${escapeHtml(exp.pitfalls)}</p>` : ""}
          ${exp.memory_tip ? `<p style="margin-bottom:0;"><strong>암기:</strong> ${escapeHtml(exp.memory_tip)}</p>` : ""}
        </div>
      </details>
    `);
  }

  if (Array.isArray(question.references) && question.references.length > 0) {
    const refHtml = question.references
      .map(
        (r) => `
          <p style="margin:6px 0;">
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

  return `
    <div class="exp-core">
      <span class="exp-result-badge ${badgeClass}">${badgeText}</span>
      <div><strong>정답:</strong> ${escapeHtml(
        question.question_type === "mcq"
          ? question.answer?.correct_choice_id
          : question.answer?.model_answer || ""
      )}</div>
      <p style="margin:8px 0 0;">${escapeHtml(exp.core || "")}</p>
      ${selectedWrongHtml}
      ${stepsHtml}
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

  if (!guard.eligible) {
    const isInvalidSession = guard.code === "SESSION_REVISION_MISSING";
    els.main.innerHTML = `
      <div class="card">
        <div class="quiz-meta-bar">
          <span class="quiz-progress-text">${idx + 1} / ${total}</span>
          <span class="quiz-id-tag">${escapeHtml(ctx.qid || "-")}</span>
        </div>
        <div class="banner danger">
          <strong>출제 차단 (${escapeHtml(guard.code)}):</strong> ${escapeHtml(guard.reason)}
        </div>
        <p class="helper-text">정확성 보호 규칙에 따라 이 문항은 즉시 가려집니다. 이전 기록은 보존됩니다.</p>
        <div class="quiz-action-bar">
          ${
            isInvalidSession
              ? `<button id="btn-quiz-reset-session" class="btn btn-primary" type="button">세션 초기화 후 홈으로</button>`
              : `<button id="btn-quiz-next" class="btn btn-primary" type="button" ${busy ? "disabled" : ""}>${
                  idx + 1 < total ? "다음 문제로 건너뛰기" : "세션 종료"
                }</button>`
          }
        </div>
      </div>
    `;
    document.getElementById("btn-quiz-reset-session")?.addEventListener("click", async () => {
      await setSetting("active_session", null);
      state.snapshot.settings.active_session = null;
      state.quiz = null;
      notifyDbChanged("session_reset");
      setTab("home");
    });
    document.getElementById("btn-quiz-next")?.addEventListener("click", () => moveQuizIndex(1));
    return;
  }

  const isFav = Boolean(progress && progress.favorite);
  const submitted = session.results?.[idx] || null;
  const revealed = Boolean(submitted) || state.quiz.revealed;

  // Pack-scoped passage lookup (Major #6)
  let passageHtml = "";
  if (question.passage_id) {
    const p = state.snapshot.passageMap.get(makePassageKey(question._pack_id, question.passage_id));
    if (p) {
      const pMedia = await renderMediaListHtml(p.media, question._pack_id, question._pack_version);
      const pMath = (p.math_blocks || []).map(renderMathBlockHtml).join("");
      passageHtml = `
        <details class="accordion" ${state.quiz.passageCollapsed ? "" : "open"}>
          <summary>공통 지문: ${escapeHtml(p.title)}</summary>
          <div class="accordion-body">
            <div style="white-space:pre-wrap;">${escapeHtml(p.content)}</div>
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
    interactionHtml = `
      <p class="helper-text">보기 길게 누르기 또는 오른쪽 ✕ 버튼으로 선택지를 소거할 수 있습니다.</p>
      <div class="choice-list">
        ${(question.choices || [])
          .map((c) => {
            const isSelected = state.quiz.selectedChoice === c.id;
            const isStruck = state.quiz.struckChoices.has(c.id);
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
                  <span class="choice-badge">${escapeHtml(c.id)}</span>
                  <span>${escapeHtml(c.text)}</span>
                </button>
                <button class="strike-btn ${isStruck ? "active" : ""}" type="button" data-strike-id="${escapeHtml(
              c.id
            )}" aria-label="${escapeHtml(c.id)} 소거" ${submitted || busy ? "disabled" : ""}>✕</button>
              </div>
            `;
          })
          .join("")}
      </div>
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
        <label class="field-label" for="self-note">내 풀이 메모 (선택 · 기기 내 임시 입력)</label>
        <textarea id="self-note" class="text-input" rows="3" placeholder="핵심 키워드나 계산 값을 메모한 뒤 모범답안을 확인하세요." ${
          busy ? "disabled" : ""
        }></textarea>
        <button id="btn-reveal-model" class="btn btn-primary btn-block" style="margin-top:10px;" type="button" ${
          busy ? "disabled" : ""
        }>모범답안 · 키워드 확인</button>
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
            <div class="exp-core">
              <div><strong>모범답안:</strong> ${escapeHtml(question.answer?.model_answer || "")}</div>
              ${(question.explanation?.steps_latex || []).map(renderMathBlockHtml).join("")}
            </div>
          `;

      interactionHtml = `
        ${subModelHtml}
        <div class="card" style="margin-top:10px;">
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

  const actionBarHtml =
    question.question_type === "mcq" && !submitted
      ? `
        <div class="quiz-action-bar">
          <button id="btn-quiz-prev" class="btn btn-secondary" type="button" ${idx === 0 || busy ? "disabled" : ""}>이전</button>
          <button id="btn-quiz-submit-mcq" class="btn btn-primary" type="button" ${
            !state.quiz.selectedChoice || busy ? "disabled" : ""
          }>정답 확인</button>
        </div>
      `
      : submitted
      ? `
        <div class="quiz-action-bar">
          <button id="btn-quiz-prev" class="btn btn-secondary" type="button" ${idx === 0 || busy ? "disabled" : ""}>이전</button>
          <button id="btn-quiz-next" class="btn btn-primary" type="button" ${busy ? "disabled" : ""}>${
            idx + 1 < total ? "다음 문제" : "학습 완료"
          }</button>
        </div>
      `
      : `
        <div class="quiz-action-bar">
          <button id="btn-quiz-prev" class="btn btn-secondary" type="button" ${idx === 0 || busy ? "disabled" : ""}>이전</button>
        </div>
      `;

  els.main.innerHTML = `
    <div class="card">
      <div class="quiz-meta-bar">
        <div>
          <span class="quiz-progress-text">${idx + 1} / ${total}</span>
          <span class="quiz-id-tag">${escapeHtml(question.id)} · rev.${question.revision}</span>
          <span class="quiz-id-tag">${escapeHtml(QUESTION_TYPE_LABELS[question.question_type] || question.question_type)}</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button id="btn-fav-toggle" class="icon-btn" type="button" aria-label="즐겨찾기" ${busy ? "disabled" : ""}>${isFav ? "★" : "☆"}</button>
          <button id="btn-report-open" class="icon-btn" type="button" aria-label="오류 신고" ${busy ? "disabled" : ""}>⚑</button>
        </div>
      </div>

      ${passageHtml}
      <div class="question-stem">${escapeHtml(question.stem)}</div>
      ${question.stimulus_box ? `<div class="stimulus-box">${escapeHtml(question.stimulus_box)}</div>` : ""}
      ${mediaHtml}
      ${mathHtml}
      ${interactionHtml}
      ${explanationHtml}
      ${actionBarHtml}
    </div>
  `;

  for (const img of els.main.querySelectorAll("[data-zoom-src]")) {
    img.addEventListener("click", () => {
      els.imageModalImg.src = img.dataset.zoomSrc;
      els.imageModalImg.alt = img.dataset.zoomCap || "";
      els.imageModalCaption.textContent = img.dataset.zoomCap || "자료 확대";
      openModal("image-modal");
    });
  }

  document.getElementById("btn-fav-toggle")?.addEventListener("click", async () => {
    const next = await toggleFavoriteAtomic(question);
    notifyDbChanged("favorite");
    await refreshSnapshot();
    showToast(next ? "즐겨찾기에 추가했습니다." : "즐겨찾기를 해제했습니다.");
    render();
  });

  document.getElementById("btn-report-open")?.addEventListener("click", () => {
    state.reportTargetQuestion = question;
    els.reportNote.value = "";
    openModal("report-modal");
  });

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
    // Authoritative grade is computed inside recordSubmissionAtomic from live DB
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
}

function render() {
  if (!state.snapshot) return;
  if (state.tab === "home") renderHomeView();
  else if (state.tab === "study") renderStudyView();
  else if (state.tab === "review") renderReviewView();
  else if (state.tab === "stats") renderStatsView();
  else if (state.tab === "quiz") renderQuizView();
}

// ---------------------------------------------------------------------------
// Global Event Wiring & Non-Blocking Bootstrap (Major #11 + Critical #4)
// ---------------------------------------------------------------------------

function wireGlobalEvents() {
  for (const btn of els.bottomNav.querySelectorAll(".nav-btn")) {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  }

  els.btnBack.addEventListener("click", () => {
    state.quiz = null;
    setTab("home");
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
        `복구 완료 (기록 ${res.restored_logs}건, 판별 신고 ${res.preserved_local_reports}건 보존${
          res.pc_confirmed ? "" : ", PC 중지목록 대조 전 열람 전용"
        })`
      );
      render();
    } catch (err) {
      showToast(`복구 실패 (기존 기록 보존됨): ${err.message}`);
    }
  });

  // Cross-tab & visibility/focus live re-check (Critical #4)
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
  // Render Home immediately without blocking on SW/KaTeX (MVP_CODE_AUDIT Major #11)
  setTab("home");
  scheduleNextKstMidnightCheck();

  // Background non-blocking initialization
  requestPersistentStorage();
  registerServiceWorkerAsync();
  initOfflineKatex().then((loaded) => {
    if (loaded) render();
  });
}

boot().catch((err) => {
  els.main.innerHTML = `<div class="banner danger">앱 초기화 오류: ${escapeHtml(err.message)}</div>`;
});
