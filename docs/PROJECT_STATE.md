# 합격노트(StudyNote) v1.0 — 프로젝트 진행 상태 (PROJECT_STATE)

> **최종 업데이트:** 2026-12-23 (한국 시간)
> **현재 단계:** Phase 5 진입 준비 완료 — MVP PWA `v1.0.3` · 한국사 시범 10문항 최종 승인(`verified: 10`) 및 문제팩·`tombstones.json` 빌드 완료 · 배포 가이드(`docs/DEPLOY.md`) 작성 완료
> **구현 상태:** 무빌드 정적 PWA(`app/` v1.0.3), 문제팩 빌더(`tools/build_pack.py`), 한국사 시범 승인 10문항 팩 빌드 완료 · Git 저장소 미초기화(배포 전 최종 커밋 대기)

---

## 1. 현재 단계 및 산출물 현황

| 파일 경로 | 상태 | 역할 | 비고 |
| :--- | :---: | :--- | :--- |
| `AGENTS.md` | 완료 (초안) | AI 작업 규칙 | `docs/PRD.md` 최종 승인 후 기술 스택·폴더 구조 섹션 업데이트 예정 |
| `.gitignore` | **보강 완료** | 민감 파일·원자료·개인 팩·백업 Git 제외 규칙 | `data/`, `packs/`, `*.studynote.zip`, `studynote-backup-*.json`, `tombstones.json` 차단 추가 |
| `docs/DEPLOY.md` | **완료 (신규)** | `app/` 전용 GitHub Pages 배포 및 Android 설치 가이드 | Actions `path: ./app` 배포 및 푸시 전 보안 점검 절차 정리 |
| `docs/MVP_FIX_LOG.md` | 완료 | MVP 코드 감사 13건 + 재확인 5건 수정 이력 | `v1.0.3` 최종 반영 완료 |
| `PLAN_antigravity.md` | 완료 (보존) | Gemini(Antigravity) Phase 1 독립 기획안 | 비교 기록용 원본 유지 |
| `PLAN_codex.md` | 완료 (보존) | Codex(ChatGPT) Phase 1 독립 기획안 | 비교 기록용 원본 유지 |
| `docs/PRD.md` | **갱신 완료** | 최종 통합 기획서 (단일 기준 문서) | `PRD_AUDIT.md` 1·2절 결함 및 3절 사용자 확정 3건 반영 완료 |
| `docs/PRD_AUDIT.md` | 완료 (반영됨) | PRD 최종 감사 결과 | 지적 사항 전 항목 문서·스키마·검증기에 반영 완료 |
| `docs/PROJECT_STATE.md` | **갱신 완료** | 진행 상태·결정 사항·검증 실측 추적 문서 | 시범 대조·감사 반영·검증기 재실행 결과 기록 |
| `schema/question.schema.json` | **갱신 완료** | 문제은행 통합 JSON Schema (Draft 2020-12) | `allOf` 조건부 규칙으로 `verified` 승인·만료일·출처 제약 스키마 수준 강제 |
| `tools/validate_bank.py` | **갱신 완료** | Python 3.12 표준 라이브러리 검증·블라인드 추출기 | `--only-ids` 단독 재추출 및 `--fail-on-expired`(KST 00:00 잠금) 추가 |
| `samples/sample_bank.json` | 완료 | 가상 테스트 샘플 3문항 (한능검·KBS·가스 각 1) | `is_sample: true` 테스트 더미 전용(실제 학습 문항 수 미산입) |
| `samples/sample_bank_blind.json` | 완료 | `validate_bank.py --export-blind` 자동 추출 결과 | 정답·해설·출처·검증 이력 완전 제거 확인 |
| `tests/test_validate_bank.py` | **갱신 완료** | `validate_bank.py` 단위 테스트 12건 | 12/12 통과 (미확인 만료·미등록 공식·`--only-ids` 추가) |
| `data/pilot/kh_draft.json` | **승인 완료** | 한국사 심화 시범 10문항 (`verified` 10건) | 사용자 최종 확인 완료(`approved_at: 2026-12-23T23:06:00+09:00`), `tombstone_generation: 1` |
| `data/pilot/kh_blind.json` | 완료 | 1차 블라인드 독립 풀이용 JSON (10문항) | Codex 독립 풀이 입력용 |
| `data/pilot/kh_blind_result.json` | 완료 | Codex 블라인드 독립 풀이 결과 (10문항) | 정답 10/10 일치, `BLIND-0008` 중의적표현 1건 지적 |
| `data/pilot/kh_compare_report.md` | **완료 (신규)** | 초안 ↔ 블라인드 결과 대조 리포트 | 10문항 대조표 및 `H-000008` 수정 내역 기록 |
| `data/pilot/kh_recheck_blind.json` | 완료 | `H-000008` rev.2 단독 재블라인드 검증 파일 | `--only-ids H-000008` 추출, 정답·해설 누출 0건 |
| `tools/build_pack.py` | **완료 (신규)** | 검증 통과 문항 전용 `.studynote.zip` 문제팩 빌더 | `validate_bank` 선실행, 미검증 차단(`--include-unverified-guard-test` 테스트 전용 분리) |
| `app/index.html` | **완료 (신규)** | 무빌드 정적 PWA 앱 셸 (360px 기준, 하단 4탭) | 홈·학습·복습·통계/관리 + 이미지 확대·오류 신고·백업 복구 모달 |
| `app/manifest.webmanifest` | **완료 (신규)** | PWA 설치 매니페스트 | Android Chrome 홈 화면 standalone 설치용 |
| `app/sw.js` | **완료 (신규)** | 오프라인 우선 Service Worker | 앱 셸 + 로컬 `vendor/` 프리캐싱, 외부 도메인 요청 차단 |
| `app/styles/main.css` | **완료 (신규)** | 모바일 전자 문제집 스타일시트 | 글자 크기 3단계, 다크 모드, 선택지 소거, 2단 아코디언, 세로 분수 폴백 |
| `app/icons/icon-192.svg`, `icon-512.svg` | **완료 (신규)** | 로컬 SVG 앱 아이콘 | 외부 리소스 0건 |
| `app/vendor/README.md` | **완료 (신규)** | 오프라인 KaTeX·JSZip 로컬 배치 안내 | 공식 릴리스 URL 및 `app/vendor/` 정확한 배치 경로 문서화 |
| `app/js/constants.js` | **완료 (신규)** | 앱 상수·KST 날짜·HTML 이스케이프 유틸 | KST 달력·세션 ID 생성 |
| `app/js/guard.js` | **완료 (신규)** | 9대 출제 하드 가드 모듈 | `verified`+`human_checked`+`approved_at`+미중지+미신고+KST 00:00 만료+새 기기 잠금 |
| `app/js/zip_reader.js` | **완료 (신규)** | 오프라인 `.zip` 해제기 | 로컬 `vendor/jszip.min.js` 우선 + 브라우저 표준 `DecompressionStream` 내장 폴백 |
| `app/js/math_renderer.js` | **완료 (신규)** | 오프라인 수식 렌더러 | 로컬 `vendor/katex/` 우선 + 내장 세로 분수 HTML·괄호식 폴백 |
| `app/js/db.js` | **완료 (신규)** | IndexedDB 7스토어 및 원자적 트랜잭션 | `packs/questions/media/study_progress/study_logs/settings/tombstones`, `(session_id, item_index)` 중복 차단, 신고 보존 복구 |
| `app/js/engine.js` | **완료 (신규)** | 학습 세션·오늘의 10문제·통계 계산 엔진 | Leitner 복습, 연속 학습일(게임 요소 0건), 단원 표본 10 미만 보류 |
| `app/js/backup.js` | **완료 (신규)** | 백업 JSON 생성 및 복구 전 무결성 검사 | SHA-256 체크섬, 누적 `tombstones`+세대 번호, 변경 전후 Diff 생성 |
| `app/js/app.js` | **완료 (신규)** | 메인 모바일 UI 컨트롤러 | 4탭, 선택지 소거(길게누르기/✕), 자가채점 3버튼, 2단 해설, 신고 즉시 숨김 |
| `tests/test_build_pack.py` | **완료 (신규)** | `build_pack.py` 단위 테스트 3건 | 정식 팩 빌드·미검증 차단·가드 테스트 팩 검증 |
| `tests/test_app_logic.mjs` | **완료 (신규)** | Node ES 모듈 앱 로직 테스트 4건 | 하드 가드, KST 00:00 잠금, 백업 체크섬·위변조 차단, 오늘의 10문제·수식 폴백 |
| `dist/packs/sample-validation-pack-0.1.0.studynote.zip` | **빌드 완료 (로컬)** | 가상 샘플 3문항 정식 테스트 팩 (`.gitignore` 제외) | 한능검·KBS공통지문·가스계산/단답 3문항 즉시 풀이·복습·백업 테스트용 |
| `dist/packs/kh-advanced-pilot-10-0.1.0.studynote.zip` | **빌드 완료 (로컬)** | 한국사 시범 10문항 승인 완료 문제팩 (`.gitignore` 제외) | `verified: 10`, `tombstone_generation: 1`, 스마트폰·로컬 서버 즉시 학습 가능 |
| `dist/packs/tombstones.json` | **빌드 완료 (로컬)** | PC 최신 중지 목록 단독 파일 (`.gitignore` 제외) | 새 기기 복구 후 `[PC 중지목록 대조]`용 (`tombstone_generation: 1`) |
| `docs/WORK_QUEUE.md` | **완료 (신규)** | 문제은행 6시간 주기 자동 구축 작업 큐 (한국사+KBS 11배치) | 배치 1(`kh_batch_01`) 완료, 잔여 10배치(100문항) 대기 |
| `data/batches/kh_batch_01.json` | **완료 (신규)** | 한국사 심화 배치 1 (`H-000011`~`H-000020`, `needs_review` 10건) | 독립 블라인드 10/10 일치, `H-000017` rev.2 수정·재검증 통과, `validate_bank.py` 0오류 |

---

## 2. 통합 채택 확정 사항

### 2.1 전략 · MVP · 검증 원칙 (`PLAN_codex.md` 기준)
- [x] **3×10 시범 검토 선행:** 3개 시험 각 10문항을 먼저 시범 검토해 채택률과 채택 1문항당 순작업 시간을 실측한 뒤 확장 일정 산정
- [x] **단일 과목 MVP 우선:** 첫 실사용판(v1.0)은 **한국사능력검정시험 심화 30~50문항**(3개 시대 각 10문항 이상)으로 먼저 완성하고 이후 순차 확장
- [x] **사실 확인 3단계 구분 유지:** 공식 URL과 `확인 / 검색 요약만 확인 / 미확인` 구분 엄수, 원문 미확인 시 출제 차단
- [x] **가스기사 2027 판본 충돌 명시:** 큐넷 목록(`2024~2026` vs `2027~2029`)과 2023 자료실 글(`2024~2027`) 충돌 관리, 원문 확인 전 구판 자동 승계 금지
- [x] **중지 목록(Tombstone) 누적 관리:** 회수 문항·판번호를 영구 누적해 구 문제팩·백업으로 재출현 차단
- [x] **백업 무결성 검증 규칙:** 복구 전 임시 영역 선검사(버전·형식·건수·중복 ID·체크섬) → 기존 자동 백업·차이 표시 → 명시 승인 시 교체, 자동 병합 금지

### 2.2 기술 스택 · UX · PC 도구 (`PLAN_antigravity.md` 기준)
- [x] **무빌드 정적 PWA:** HTML5 + CSS3 + Vanilla JS (ES Modules) + Service Worker + IndexedDB
- [x] **오프라인 KaTeX 우선:** MathML 대신 로컬 `vendor/` 번들 KaTeX 우선 사용(외부 CDN 금지, 괄호식 텍스트 fallback 병기)
- [x] **로컬 `.zip` 문제팩 Import:** 오프라인 로컬 번들 JSZip으로 문제 JSON + WebP 이미지 패키지 가져오기
- [x] **PC 검증 도구:** Python 3.12 표준 라이브러리 기반 `tools/validate_bank.py`(스키마·중복·원문 근거·금지 문구·중지 목록·가스 계산 수식 검산 및 `.zip` 패키징)
- [x] **모바일 UX:** 선택지 소거(취소선), 2단 아코디언 해설, 하단 3~4탭(초기 빈 탭 금지 — 독립 이론노트 탭은 v2.0으로 연기)

### 2.3 사용자 확정 사항 (`docs/PRD_AUDIT.md` 3절 결정 완료)
- [x] **착수 범위:** PRD **Phase 3** 단계명 유지, **KBS·가스 보류 시에도 한국사 심화 단독 진행(통과) 허용**
- [x] **검산 범위:** `calculation_spec`(공식 ID·입력값·단위·허용오차)을 갖춘 계산형만 자동 검산, **검산 불가 문항은 배포 보류(오류 차단)**
- [x] **오프라인 차단:** 재검토일·법령 만료일 **한국 시간(KST) 00:00 도달 즉시 잠금**, 새 기기는 PC의 최신 중지 목록(`tombstone_generation`) 확인 전까지 **기록 열람만 허용**

---

## 3. 사용자 결정 및 원문 확인 필요 항목 (`[미확인]` 체크리스트)

Phase 3(시범 검토 및 스키마 구축)과 Phase 4(PWA 기술 스파이크) 착수 전에 아래 항목을 확정해야 한다.

### 3.1 프로젝트 운영 결정
- [ ] **목표 응시 시험 및 회차 확정:** 가장 먼저 응시할 시험·회차와 주당 문제 검토 가능 시간 결정
- [ ] **앱 본체 HTTPS 공개 범위 결정:** 저작권 없는 앱 본체만 GitHub Pages 공개 저장소(접속 IP 기록 포함)로 배포할지, 아니면 외부 공개 없이 로컬 Android 방식으로 갈지 결정
- [ ] **하단 탭 확정:** MVP를 **4탭(`홈 / 학습 / 복습 / 통계·관리`)**으로 갈지, 파일럿 **3탭(`홈 / 학습 / 복습` + 상단 관리)**으로 갈지 확정

### 3.2 공식 원문 직접 확인 (`[미확인]` 해소 전 출제 금지)
- [ ] **한국사 심화:** [시험 자료실](https://www.historyexam.go.kr/pst/list.do?bbs=dat) 최신 공개 회차·최종 정답표(이의신청 반영) 및 [저작권 정책](https://www.history.go.kr/contents/contentsPage.do?groupId=000000000571&menuId=000000000572&pageId=000000000213) 원문 확인
- [ ] **KBS한국어:** [저작권 보호 안내](https://www.kbskorean.org/terms/copyright-policy) 원문, 최신 응시 회차 공지 및 [국립국어원 어문 규범](https://www.korean.go.kr/kornorms/regltn/regltnView.do) 최신 개정 사항 확인
- [ ] **가스기사 실기:** [큐넷 종목별 출제기준 목록](https://www.q-net.or.kr/crf005.do?id=crf00503s02&jmCd=1471)에서 **목표 회차 판본(`2024~2026` vs `2027~2029`) 세부 출제기준 PDF 원문** 및 변경 대조표, 회차별 시험시간·배점·법령 적용 기준일 확인

---

## 4. 검증기 재실행 및 감사 반영 결과 (2026-12-23 재실행)

> **주의:** 가상 샘플 3문항(`samples/sample_bank.json`, `is_sample: true`)은 검증기 동작 확인용 더미이며, 실제 학습용 문제은행 확보 수량(6절)에는 포함하지 않는다.

### 4.1 `validate_bank.py` 재실행 결과
- **실행 환경:** Windows PowerShell 5.1 / Python 3.12.10 (표준 라이브러리 전용)
- **스키마 JSON 문법 검사:** `schema/question.schema.json` 파싱 성공 (`[OK]`, `allOf` 조건부 규칙 포함)
- **가상 샘플 검증 (`python tools/validate_bank.py samples/sample_bank.json --check-date 2026-12-23`):**
  - 결과: **통과 (`문항 수: 3, verified: 3, ERROR 0건 / WARNING 0건`)**
- **한국사 시범 10문항 검증 및 수정본 재블라인드 추출 (`python tools/validate_bank.py data/pilot/kh_draft.json --only-ids H-000008 --blind-out data/pilot/kh_recheck_blind.json --check-date 2026-12-23`):**
  - 결과: **통과 (`문항 수: 10, verified: 0, ERROR 0건 / WARNING 0건`)**
  - 출력: `data/pilot/kh_recheck_blind.json` 생성 완료 (`H-000008` rev.2 단독 1문항, 정답·해설 누출 0건 확인)
- **단위 테스트 (`python -m unittest discover -s tests -v`):** **15/15 통과 (0.091s)** (`test_validate_bank.py` 12건 + `test_build_pack.py` 3건)
- **PWA 정적·로직 검증 (`app/`):**
  - `app/manifest.webmanifest` JSON 파싱 성공, `app/` 런타임 파일 외부 `http://`/`https://` CDN 참조 **0건** 확인
  - `node --check` (Node v26.15.1): `app/sw.js` 및 `app/js/*.js` 전 파일 구문 검사 통과
  - `node --test tests/test_app_logic.mjs`: **4/4 통과 (79.6ms)** — 샘플 3문항 통과/파일럿 10문항 미검증 차단, KST 00:00 만료 잠금·Tombstone·로컬 신고·새 기기 잠금, 백업 SHA-256 체크섬 및 위변조 거부, 오늘의 10문제·세로 분수 폴백 검증
- **미실행 검증 (후속 수동 확인 필요):** 실제 브라우저/Android 실기기 클릭 E2E, 비행기 모드 완전 종료 후 재실행, IndexedDB 실기기 백업·복구 테스트.

### 4.2 PC 로컬 서버 실행 및 테스트 방법 (Windows PowerShell 5.1)
1. **로컬 정적 서버 실행 (localhost는 PWA·Service Worker·Web Crypto 지원):**
   ```powershell
   Set-Location "C:\Users\roske\orca\projects\Home\study-note\app"
   python -m http.server 8080
   ```
2. **브라우저 접속 및 모바일(360px) 테스트:**
   - Chrome/Edge에서 `http://localhost:8080` 접속 → `F12` → 기기 툴바(`Ctrl+Shift+M`)에서 폭 `360px` 설정
3. **문제팩 불러오기 테스트 (2종):**
   - `통계·관리` 탭 → `[문제팩(.zip) 불러오기]`
   - ① `dist\packs\sample-validation-pack-0.1.0.studynote.zip` 선택 → **출제 가능 3문항**(한능검 객관식 + 선택지 소거, KBS 공통지문 세트, 가스기사 소문항 복합형·세로 분수·자가채점 3버튼) 즉시 풀이·오답노트·오류 신고·백업/복구 테스트
   - ② `dist\packs\kh-advanced-pilot-10-guard-test.studynote.zip` 선택 → `kh_draft.json` 10문항(`needs_review`)이 거짓 승인 없이 **하드 가드에 의해 10건 전량 출제 차단**됨을 확인 *(추후 원문 대조·`verified` 승인 완료 후 `python tools/build_pack.py data/pilot/kh_draft.json`으로 정식 팩 빌드)*
4. **오프라인 KaTeX·JSZip 정식 번들 추가(선택):**
   - 내장 오프라인 폴백으로 즉시 동작하며, 정식 KaTeX/JSZip 적용 시 [app/vendor/README.md](../app/vendor/README.md)의 공식 릴리스 URL 및 배치 경로 참고.
5. **자동 테스트 재실행:**
   ```powershell
   Set-Location "C:\Users\roske\orca\projects\Home\study-note"
   python -m unittest discover -s tests -v
   node --test tests/test_app_logic.mjs
   ```

### 4.3 `docs/PRD_AUDIT.md` 1·2·3절 반영 완료 현황
- **문서(`docs/PRD.md`):** Phase 3 한국사 단독 통과 허용, 검증 순서 통일(`초안 → 블라인드 → 원문 대조 → Python 검산 → 최종 승인`), 재검토일·만료일 KST 00:00 잠금 경계 통일, MVP 포함 범위에 `즐겨찾기` 명시, `passages[]`·`law_expiry_type`/`law_expiry_date`·`human_checked`+`approved_at` 거부 규칙 명시, IndexedDB `session_id + item_index` 고유 키 및 제출 트랜잭션 내 재확인 명시, 백업 `tombstones`+`tombstone_generation` 포함 및 새 기기 확인 전 열람 전용·복구 시 기존 미해결 신고 보존·원자적 전환 명시.
- **스키마(`schema/question.schema.json`) & 검증기(`tools/validate_bank.py`):** `allOf` 조건부 검증 규칙 추가, `--only-ids`·`--fail-on-expired` 옵션 추가, 모든 차단 게이트 단위 테스트 통과.

---

## 5. Phase 3 시범 검토 실측 기록표 (진행 중)

> 한국사 시범 10문항은 1차 블라인드 대조(정답 10/10 일치, `H-000008` 중의적표현 1건 수정)를 완료했으며, `H-000008` rev.2 재블라인드 검증 및 사용자 원문 대조 완료 후 최종 채택 수와 소요 시간을 기입한다.

| 시험 | 시범 후보 구성 (총 10문항) | 상태 | 채택 수 | 채택률 | 총 투입 시간(분) | 채택 1문항당 순시간(분) | 주요 보류·탈락 사유 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| 한국사 심화 | 시대추론 4 · 사료해석 4 · 비교 2 | **승인 완료** | **10** | 100% | - | - | `H-000008` rev.2 수정 후 10문항 전원 사용자 최종 확인 승인 |
| KBS한국어 | 어휘·규범 5 · 읽기 3 · 쓰기/말하기 2 | 대기 | 0 | - | - | - | - |
| 가스기사 실기 | 단답·서술 4 · 계산 3 · 도면 2 · 법규 1 | 대기 | 0 | - | - | - | *(2027 판본 원문 확인 후 착수)* |

---

## 6. 문제은행 확보 현황 (실제 학습용 `verified` 10건)

| 시험 | MVP 목표 | 1차 목표 | 장기 목표 | 작성 중(`draft`) | 검토 필요(`needs_review`) | 검증 완료(`verified`) | 수정 필요(`needs_fix`) | 사용 중지(`deprecated`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 한국사 심화 | 30~50 | 500 | 2,000 | 0 | **10** *(배치1 10)* | **10** *(시범 10)* | 0 | 0 |
| KBS한국어 | 0 *(시범 10)* | 500 | 2,000 | 0 | 0 | 0 | 0 | 0 |
| 가스기사 실기 | 0 *(시범 10)* | 500 | 1,500 | 0 | 0 | 0 | 0 | 0 |

---

## 7. MVP(v1.0) 인수 조건 추적 (모두 미실행)

- [ ] **출제 차단 2중 검사:** 부적격 4상태·신고·기한 만료·자료 누락 문항 출제 0건
- [ ] **오프라인 완주:** Android 비행기 모드 완전 종료 후 재실행, 10문항·2단 해설·오답 재열람 완료, 외부 요청/AI 호출 0건
- [ ] **모바일 가독성·조작:** `360px` 폭·글자 확대·KaTeX 세로 분수·표·이미지 정상 표시, 선택지 소거, 중단 재개 중복 기록 0건
- [ ] **예외·복습 규칙:** 0건/부족 수량/현재 문항 신고/자정 경과 처리, 복습일 전 조기 해결 차단
- [ ] **업데이트·백업 복구:** 앱·문제팩 개별 갱신 시 기록 유지, 정상 복원 및 손상·중복·미지원·취소·용량 부족 시 기존 기록 보존

---

## 8. 다음 진행 절차 (권장 순서)

1. **읽기 전용 교차 검토:** 다른 AI(Codex/ChatGPT)에게 `docs/PRD.md`와 `docs/PROJECT_STATE.md`의 누락·모순 여부를 읽기 전용으로 검토받는다.
2. **`AGENTS.md` 확정 반영:** 사용자 최종 승인 후 `AGENTS.md` 7절(기술 스택·폴더 구조)과 `PRD.md` 링크(`docs/PRD.md`)를 확정 내용으로 업데이트한다.
3. **Git 첫 세이브 포인트 생성:** PowerShell에서 `study-note` 폴더로 이동해 `git init` → `git status`로 민감 파일 제외 확인 → `git add .` → `git commit -m "docs: 초기 기획(PRD) 및 작업 규칙"` 실행.
4. **Phase 3 착수:** 문제팩 JSON 스키마 및 `tools/validate_bank.py` 작성 + 3개 시험 각 10문항 시범 검토 개시.
