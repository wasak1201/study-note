# 합격노트 MVP 코드 감사 결함 수정 이력 (MVP_FIX_LOG)

> **수정일:** 2026-12-23 (한국 시간)
> **기준 문서:** `docs/MVP_CODE_AUDIT.md` (치명 5건 · 중요 7건 · 경미 1건, 총 13건) + 하단 4탭 UI 여백 개선
> **앱 버전:** `1.0.2` (Service Worker 캐시 `v1.0.2`)

---

## 1. 감사 결함 13건 + UI 수정 반영 표

| # | 심각도 | 수정 파일 | 대상 함수 / 구역 | 수정 내용 |
| :-: | :---: | :--- | :--- | :--- |
| **1** | **치명** | `app/js/app.js`<br>`app/js/db.js`<br>`tools/build_pack.py` | `handlePackFileSelect`<br>`importPackAtomic`, `restoreBackupAtomic`, `applyPcTombstonesAtomic`<br>`build_pack` | • `tombstones.json` 누락 시 빈 목록으로 대체하지 않고 즉시 Import 거부.<br>• `tombstone_meta.by_exam`으로 **시험별 중지 목록 세대 및 PC 대조 상태**를 분리 관리.<br>• 구세대 팩(`incomingExamGen < requiredGen`)은 잠금을 해제하지 못하며, 최신 세대 팩 또는 `통계·관리` 탭의 `[PC 중지목록 대조]`로 대조 통과한 시험만 해제.<br>• `build_pack.py` 출력(`manifest.json`, `tombstones.json`)에 `exam_ids`, `tombstone_generations_by_exam`, `standard_versions_by_exam` 포함. |
| **2** | **치명** | `app/js/db.js`<br>`app/js/app.js` | `importPackAtomic`, `recordSubmissionAtomic`<br>`startSession`, `getCurrentQuestionWithGuard`, `handleSubmitAnswer` | • 같은 `pack_id` 재가져오기 시 `pack_version` SemVer 역행 및 개별 문항 `revision` 역행을 오류로 거부.<br>• 세션 생성 시 `question_revisions` 맵으로 각 문항의 판번호를 고정.<br>• `recordSubmissionAtomic` 트랜잭션 내부에서 `expectedRevision === question.revision`을 대조하고 불일치 시 `revision_mismatch`로 차단.<br>• 객관식(`auto_mcq`) 채점은 UI가 보낸 결과를 신뢰하지 않고 **트랜잭션 내부에서 DB의 최신 `correct_choice_id`와 대조해 직접 산출**. |
| **3** | **치명** | `app/js/constants.js`<br>`app/js/guard.js`<br>`app/js/engine.js`<br>`app/js/db.js`<br>`app/js/app.js` | `isValidYmdDate`, `isValidIsoDateTime`<br>`checkQuestionEligibility`<br>`partitionQuestionsByGuard`<br>`loadSnapshot`, `recordSubmissionAtomic`<br>`getCurrentQuestionWithGuard` | • 공백 `approved_at` 및 비표준/존재하지 않는 달력 날짜(`2027-02-30` 등)를 엄격한 정규식+달력 역산으로 거부.<br>• `targetStandardsByExam`(시험별 목표 출제기준 판본)을 **목록 생성(`partitionQuestionsByGuard`), 문항 열람(`getCurrentQuestionWithGuard`), 제출 트랜잭션(`recordSubmissionAtomic`) 3곳 모두**에 전달해 기준판 불일치·미설정 문항을 일괄 차단. |
| **4** | **치명** | `app/js/app.js` | `notifyDbChanged`, `revalidateActiveView`, `startKstMidnightWatcher`, `renderReviewView`, `renderQuizView`, `wireGlobalEvents` | • `BroadcastChannel("studynote-db-sync")` + `storage` 이벤트로 타 탭의 신고·중지·팩 변경을 즉시 전파.<br>• `visibilitychange`(복귀), `focus` 및 **한국 시간(KST) 자정 경과 감시 타이머(30초 주기)**에서 최신 DB를 재조회하고 열린 풀이/복습 문항을 즉시 재검사·가림 처리. |
| **5** | **치명** | `app/js/backup.js`<br>`app/js/db.js` | `validateBackupPayload`<br>`restoreBackupAtomic`, `importPackAtomic`, `recordSubmissionAtomic`, `deletePackAtomic`, `reportQuestionAtomic`, `applyPcTombstonesAtomic` | • 백업 복구 쓰기 전 `study_progress`, `study_logs`(`submit_key === session_id::item_index`), `tombstones`, `tombstone_generations_by_exam`, `ui_prefs`, `active_session`의 모든 키·타입·날짜 형식을 전수 검증.<br>• 모든 쓰기 트랜잭션을 `try / catch`로 감싸 동기·비동기 예외 발생 시 **명시적 `tx.abort()`** 호출로 부분 반영을 원천 차단. |
| **6** | **중요** | `app/js/constants.js`<br>`app/js/db.js`<br>`app/js/guard.js`<br>`app/js/app.js` | `makePassageKey`, `makeMediaKey`<br>`loadSnapshot`, `importPackAtomic`<br>`checkQuestionEligibility`<br>`renderQuizView`, `renderMediaListHtml` | • 공통 지문 키를 `${pack_id}::${passage_id}`로 분리해 팩 간 지문 충돌 제거.<br>• `importPackAtomic`에서 동일 `pack_id`의 기존 `media` 레코드를 먼저 전부 삭제하고 `${pack_id}@${pack_version}::${path}`로 저장해 교체 전 옛 이미지 잔존 차단.<br>• `guard.js`에서 문항·공통 지문 모두의 첨부 이미지 존재 여부, `rights_status`, 금지 문구까지 검사. |
| **7** | **중요** | `app/js/app.js` | `handleSubmitAnswer`, `moveQuizIndex`, `renderQuizView` | • `state.quiz.busy` 잠금 플래그로 제출 및 이전/다음 이동 중 모든 입력·버튼 비활성화(연타 2칸 이동 및 제출 중 이동 차단).<br>• 중복 제출(`status === "duplicate"`) 응답 시 기존 `study_logs`의 `result`와 `selected_choice_id`를 화면에 그대로 표시. |
| **8** | **중요** | `app/js/app.js` | `persistDraftChoice`, `moveQuizIndex`, `handleBackupExport`, `handleBackupFileSelect` | • 보기 선택(`persistDraftChoice`) 및 문항 이동(`moveQuizIndex`) 저장 직후 `state.snapshot.settings.active_session` 메모리 상태를 즉시 갱신.<br>• 백업 내보내기(`handleBackupExport`) 및 복구 Diff 직전 `await refreshSnapshot()`으로 IndexedDB 최신 상태를 재조회. |
| **9** | **중요** | `app/js/db.js`<br>`app/js/guard.js`<br>`app/js/engine.js` | `reportQuestionAtomic`, `mergeReportsByRevision`, `restoreBackupAtomic`<br>`isRevisionReported`<br>`getActiveReports` | • 신고를 문항 ID 단일 플래그가 아닌 **`reports_by_revision[revision]`(`report_id`, `revision`, `reason`, `note`, `reported_at`, `resolved`)**로 분리 저장.<br>• 구판(`rev.1`) 신고가 재검증된 신판(`rev.2`) 출제를 막지 않으며, 백업 복구 시 판별로 미해결 신고를 병합 보존. |
| **10** | **중요** | `app/js/db.js` | `mergeTombstonesInTx`, `importPackAtomic`, `restoreBackupAtomic` | • 입력 파일의 `tombstone_key`를 신뢰하지 않고 항상 `${question_id}::${revision}`으로 재계산.<br>• 기존 레코드와 병합 시 `invalidated_for_stats = Boolean(existing?.invalidated_for_stats) \|\| Boolean(incoming.invalidated_for_stats)`로 단조 유지해 구자료가 통계 무효화를 되돌리지 못하게 방지. |
| **11** | **중요** | `app/js/app.js`<br>`app/sw.js` | `boot`, `registerServiceWorkerAsync`, `verifySwCacheWithTimeout`<br>`message` (`CHECK_OFFLINE_READY`) | • `boot()`에서 `setTab("home")`으로 홈 화면을 먼저 렌더링하고, Service Worker 등록·필수 캐시 점검은 백그라운드 비동기 실행.<br>• 3초 제한 시간 내 `CHECK_OFFLINE_READY`가 `CORE_ASSETS` 누락 0건(`ready: true`)을 응답한 경우에만 `"오프라인 준비됨"` 표시. |
| **12** | **중요** | `app/sw.js` | `activate` (`SCOPE_PREFIX`, `CACHE_NAME`) | • 캐시 이름에 `self.registration.scope` 경로 접두사(`studynote-shell:${SCOPE_PATH}:`)를 부여하고, `activate`에서 해당 접두사로 시작하는 구버전 캐시만 삭제해 동일 출처의 다른 앱 캐시를 보호. |
| **13** | **경미** | `app/sw.js`<br>`app/js/math_renderer.js` | `install` (`OPTIONAL_VENDOR_ASSETS`)<br>`initOfflineKatex` | • `sw.js`에 KaTeX CSS·JS와 핵심 `.woff2` 글꼴 6종을 함께 프리캐싱.<br>• `initOfflineKatex`에서 `katex.min.css`, 핵심 글꼴(`KaTeX_Main-Regular.woff2`), `katex.min.js` **3종이 모두 존재·로드된 경우에만** KaTeX를 활성화하고, 하나라도 누락되면 내장 오프라인 세로 분수·괄호식 폴백 유지. |
| **UI** | **UI 개선** | `app/styles/main.css` | `:root`, `.main-content`, `.bottom-nav`, `.nav-btn`, `.nav-label` | • `--nav-height: 70px` 확보, `.bottom-nav`에 `padding: 6px 4px calc(10px + env(safe-area-inset-bottom, 0px))`, `.main-content` 하단 여백 확대, `.nav-btn` 줄간격(`1.25`) 조정으로 글자 크기 3단계·모바일 하단 영역에서 텍스트 잘림 방지. |

---

## 2. 수정 후 검증 결과 (2026-12-23 실행)

* **`validate_bank.py` (`samples/sample_bank.json`, `data/pilot/kh_draft.json`):** ERROR 0건 / WARNING 0건 통과
* **`build_pack.py` (테스트 팩 2종 재빌드):** `exam_ids`·`standard_versions_by_exam`·`tombstone_generations_by_exam` 포함 정상 빌드 확인
* **JS 구문 검사 (`node --check`):** `app/sw.js` 및 `app/js/*.js` 전 파일 통과
* **외부 CDN 참조 검사 (`app/` 런타임 파일):** `http://`/`https://` 참조 **0건** 확인
* **Python 단위 테스트 (`python -m unittest discover -s tests -v`):** **15/15 통과**
* **Node ES 모듈 테스트 (`node --test tests/test_app_logic.mjs`):** **5/5 통과** (공백 `approved_at`·잘못된 달력 날짜·기준판 불일치·시험별 PC 잠금·팩별 지문/이미지 권리·판별 신고·체크섬 통과 후 잘못된 `submit_key` 타입 차단 포함)
* **미실행 검증 (수동 확인 필요):** 실제 브라우저/Android 실기기 클릭 E2E, 다중 탭 BroadcastChannel 실동작, 비행기 모드 재실행.

---

## 3. Codex 재확인 치명 5건 경계 조건 정밀 수정 (`v1.0.3`)
1. **치명 ① (`app/js/db.js` `restoreBackupAtomic`):** 백업 복구 직후 기존 팩과 세대가 같더라도 `tombstone_meta.pc_confirmed=false`·`last_checked_at=null`로 유지해 명시적 PC 중지 목록/최신 팩 대조 전까지 열람만 허용하도록 고정했습니다.
2. **치명 ② (`app/js/constants.js`, `db.js`, `app.js`):** `isValidSemver`(엄격 `^\d+\.\d+\.\d+$`) 미준수 팩을 즉시 거부하고, 세션에 양의 정수 `revision`이 없으면 `recordSubmissionAtomic`·`getCurrentQuestionWithGuard`에서 제출을 차단하고 `active_session`을 안전하게 초기화하도록 수정했습니다.
3. **치명 ③ (`app/js/db.js` `buildTargetStandardsByExam`/`importPackAtomic`, `guard.js`):** 목표 기준판 누락 시 문항 자체 `standard_version`으로 대체하던 폴백을 제거하고 `TARGET_STANDARD_MISSING`으로 즉시 차단하도록 수정했습니다.
4. **치명 ④ (`app/js/constants.js` `msUntilNextKstMidnight`, `app.js` `scheduleNextKstMidnightCheck`):** 30초 `setInterval`을 제거하고 다음 한국 시간 `00:00:00(KST)`까지 정확한 밀리초 `setTimeout` 예약 및 `visibilitychange`/`focus` 복귀 시 즉시 재검사·재예약으로 교체했습니다.
5. **치명 ⑤ (`app/js/backup.js` `validateBackupPayload`):** `error_reports`·`reports_by_revision` 각 항목의 내부 필수 6필드(`report_id`, `question_id`, `revision`, `reason`, `reported_at`, `resolved`)와 `active_session.question_revisions`의 양의 정수 판번호 검증을 추가했습니다.
6. **치명 ② 보완 (`app/js/app.js` `getCurrentQuestionWithGuard`):** 세션 문항에 양의 정수 판번호가 누락된 경우 버튼 입력을 기다리지 않고 즉시 메모리·IndexedDB `active_session`을 `null`로 자동 초기화하도록 수정했습니다.
7. **치명 ④ 보완 (`app/js/constants.js` `msUntilNextKstMidnight`):** 반환값의 `+50ms` 오프셋을 제거해 다음 한국 시간 `00:00:00.000(KST)`까지 정확한 잔여 밀리초(`dayMs - elapsed`)를 반환하도록 수정했습니다.
