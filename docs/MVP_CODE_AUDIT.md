# 합격노트 MVP 코드 감사

| 심각도 | 파일명·함수명 (app/ 기준) | 결함과 수정 방향 |
|---|---|---|
| 치명 | js/app.js:322 `handlePackFileSelect` · js/db.js:165,477 `importPackAtomic`, `restoreBackupAtomic` | 중지 목록 누락을 빈 목록으로 처리하고 구팩만 가져와도 PC 확인 잠금이 풀린다. 목록을 필수화하고 시험별 최신 세대를 PC와 대조한 뒤에만 해제한다. |
| 치명 | js/db.js:198,241 `importPackAtomic`, `recordSubmissionAtomic` · js/app.js:230 `handleSubmitAnswer` | 구팩이 최신 판을 덮거나 구판 화면의 채점 결과가 신판에 저장된다. 판 역행을 거부하고 세션에 판번호를 고정해 제출 트랜잭션에서 대조·채점한다. |
| 치명 | js/guard.js:24 `checkQuestionEligibility` · js/engine.js:7 `partitionQuestionsByGuard` | 공백 승인 시각·비표준 만료일이 통과하고 목표 기준판이 전달되지 않는다. 날짜 형식을 엄격히 검사하고 목록·열람·제출 모두 기준판 일치를 요구한다. |
| 치명 | js/app.js:204,650,1066 `getCurrentQuestionWithGuard`, `renderReviewView`, `renderQuizView` | 다른 탭의 신고·중지 이후에도 이전 화면에서 문항을 볼 수 있고 자정이 지나도 열린 문항이 남는다. 변경 통지·화면 복귀·한국 자정에 최신 상태로 재검사하고 즉시 가린다. |
| 치명 | js/backup.js:77 `validateBackupPayload` · js/db.js:477 `restoreBackupAtomic` | 체크섬이 맞아도 잘못된 키 타입을 허용한다. 기존 기록 삭제 요청 뒤 `put`이 동기 예외를 던지면 일부만 반영될 수 있다. 쓰기 전 전체 키·구조를 검증하고 예외 시 `tx.abort()`를 호출한다. |
| 중요 | js/db.js:107,165 `loadSnapshot`, `importPackAtomic` · js/guard.js:119 `checkQuestionEligibility` | 지문 ID가 팩 간 충돌하고 교체 전 이미지가 남아 누락을 가린다. 지문·이미지를 팩과 판별로 구분하고 공통 지문 첨부물과 권리도 검사한다. |
| 중요 | js/app.js:230,279 `handleSubmitAnswer`, `moveQuizIndex` | 다음 버튼 연타로 두 칸 이동하고 제출 중 이동하면 세션 저장이 엇갈린다. 저장·이동 중 입력을 잠그고 중복 응답에는 기존 로그의 답과 결과를 표시한다. |
| 중요 | js/app.js:224,279,370 `persistDraftChoice`, `moveQuizIndex`, `handleBackupExport` | 보기 선택·이동 후 뒤로 가면 이어 풀기와 백업이 이전 위치를 쓴다. 저장 직후 메모리 상태를 갱신하고 내보내기 직전 DB를 다시 읽는다. |
| 중요 | js/db.js:439,477 `reportQuestionAtomic`, `restoreBackupAtomic` | 문항 ID만으로 신고를 합쳐 서로 다른 판의 신고가 덮이거나 구판 신고가 신판까지 막는다. 신고 당시 판과 신고 ID를 보존하고 판별로 병합한다. |
| 중요 | js/db.js:182,516 `importPackAtomic`, `restoreBackupAtomic` | 동일 중지 키를 덮어써 구자료가 통계 무효화를 되돌린다. 중지 키를 재계산하고 `invalidated_for_stats`는 한 번 참이면 유지한다. |
| 중요 | js/app.js:105,1463 `registerServiceWorker`, `boot` · sw.js:60 `message` | 첫 캐시 설치 실패 시 `ready` 대기로 홈 표시가 멈출 수 있고 캐시 누락도 준비 완료로 표시한다. 홈을 먼저 그리고 제한 시간 내 필수 캐시 확인 후에만 완료로 표시한다. |
| 중요 | sw.js:48 `activate` | 같은 출처의 다른 앱 캐시까지 삭제해 오프라인 실행을 깨뜨린다. 현재 앱의 설치 경로별 접두사를 가진 구버전만 정리한다. |
| 경미 | sw.js:21,27 `install` · js/math_renderer.js:9 `initOfflineKatex` | KaTeX 글꼴이 사전 캐시에서 빠지고 JS만 로드돼도 사용한다. CSS·글꼴까지 함께 저장하고 누락 시 내장 수식 표시로 전환한다. |
