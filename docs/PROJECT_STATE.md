# 합격노트(StudyNote) v1.0 — 프로젝트 진행 상태 (PROJECT_STATE)

> **최종 업데이트:** 2026-12-28 (한국 시간)
> **현재 단계:** **멀티 자격증 모바일 학습·퀴즈 앱(PWA `v1.4.0`) 구현 완료** · 콘텐츠 Track B Part 01~06(`ch01`~`ch33`: 67개념·265문항) 원본 일괄 통검수 PASS 상태 (`verified` 승격·팩 빌드 사용자 재승인 대기, Part 07 보류)
> **구현 상태:** 무빌드 정적 Empty-Shell PWA(`app/` **v1.4.0**, 100% 로컬 ZIP 파싱·IndexedDB 저장, 외부 CDN 0건, 표준 멀티 자격증 ZIP `manifest.json + raw/textbooks + raw/questions + assets` 및 기존 `.studynote.zip` 양방향 지원, Warm Paper `#F7F5F0` / Soft Sage `#3B6352` + 다크 모드, 4탭·3단계 개념 드릴다운·자격증별 3종 템플릿·전체화면 확대 뷰어·모의고사 일괄 채점·하단 4버튼 도크·암기요약 A4 PDF 출력). 자동 검증: Node `16/16 PASS`, Python `18/18 PASS`, 실제 Part 01~06 가상 ZIP 파싱(67개념·265문항·133개 미디어 0누락) 통과.

---

## 1. 현재 단계 및 산출물 현황

| 파일 경로 | 상태 | 역할 | 비고 |
| :--- | :---: | :--- | :--- |
| `AGENTS.md` | **갱신 완료** | AI 작업 규칙 및 3자 역할 분담·토큰 절약 원칙 | 단원별 분리·3종 팩·비공개 `.gitignore`·Allowlist/Diff/Fresh Session 규칙 반영 |
| `.gitignore` | **보강 완료** | 민감 파일·원자료·개인 학습 자료 Git 제외 규칙 | `notes/`, `textbooks/`, `data/`, `packs/`, `docs/*.diff`, `*.studynote.zip`, `tombstones.json` 차단 |
| `docs/HANDOFF.md` | **Part 01 완료** | 다중 AI 순차 인계 상태 파일 | Part 01 승인·3종 팩 빌드 완료, 다음 단원 `ch04` 대기 |
| `textbooks/kh/ch01.json`~`ch03.json` | **승인 완료 (`verified`)** | Track B Part 01 기본서 6개념 (`.gitignore` 제외) | `KH-P01-C01-S01`~`C03-S02`, `approved_at: 2026-12-27T15:45:00+09:00` |
| `data/questions/kh/ch01_batch01.json`~`ch03_batch01.json` | **승인 완료 (`verified`)** | Track B Part 01 연계 문제 24문항 (`.gitignore` 제외) | `H-000041`~`H-000064`, `validate_bank.py` ERROR 0 / WARNING 0, `part01_merged.json` 통합 |
| `dist/packs/kh-part01-full-1.0.0.studynote.zip` | **빌드 완료 (로컬)** | Part 01 전체 통합본 팩 (`full`, 32.7KB, `.gitignore` 제외) | 24문항 + 6개념, `guard_test_only: false`, 앱 9대 하드 가드 24/24 + 6/6 통과 확인 |
| `dist/packs/kh-part01-questions-1.0.0.studynote.zip` | **빌드 완료 (로컬)** | Part 01 문제 팩 (`questions`, 21.3KB, `.gitignore` 제외) | 24문항 단독 (`guard_test_only: false`) |
| `dist/packs/kh-part01-textbook-1.0.0.studynote.zip` | **빌드 완료 (로컬)** | Part 01 기본서 팩 (`textbook`, 12.7KB, `.gitignore` 제외) | 6개념 단독 (`guard_test_only: false`) |
| `data/questions/kh/ch03_batch01_blind.json` | **추출 완료 (로컬)** | Codex B-2 독립 블라인드 패킷 (`.gitignore` 제외) | `BLIND-0001`~`BLIND-0008` (262줄, 정답·해설·출처 누출 0건) |
| `notes/ch03_fact_checklist.md` | **작성 완료 (로컬)** | Codex B-2용 ch03 핵심 팩트 체크리스트 (`.gitignore` 제외) | 25줄 압축 팩트 체크리스트 |
| `data/questions/kh/ch02_batch01_blind.json` | **추출 완료 (로컬)** | Codex B-2 독립 블라인드 패킷 (`.gitignore` 제외) | `BLIND-0001`~`BLIND-0008` (262줄, 정답·해설·출처 누출 0건) |
| `notes/ch02_fact_checklist.md` | **작성 완료 (로컬)** | Codex B-2용 ch02 핵심 팩트 체크리스트 (`.gitignore` 제외) | 24줄 압축 팩트 체크리스트 |
| `docs/DESIGN_SYSTEM.md` | **완료 (신규)** | 4장 시안 기반 디자인 토큰·컴포넌트 명세 (79줄) | `#F7F8FA`/`#FFFFFF`/`#E8ECF0`/`#3157E1`/`#10B981`, 숙지도 3색, Lucide 1.75px 스프라이트 심볼 및 4화면 규칙 (Claude 한도 초과로 Gemini 대행) |
| `docs/step3.diff` | **생성 완료 (로컬)** | Codex Step 4 토큰 절약용 Diff 패킷 (`.gitignore` 제외) | `app/`, `tools/`, `schema/`, `.gitignore` 전체 diff + 신규 `app/icons/sprite.svg` 포함 (7,717줄, UTF-8) |
| `docs/TEXTBOOK_GUIDELINES.md` | **완료 (신규)** | 교재 제작 공통 지침 (1인 소장 비공개 기준) | 7단계 우선순위, 2027 유튜브 참고 분기, 공식 1차 교차 확정, 5대 역할 분리, `concept_id` 마커, PDF QA 4종 |
| `docs/KH_OUTLINE.md` | **완료 (신규)** | 2027 한국사 심화 전체 목차 (Part 01~09, 45단원) | 최태성 40강+주제 특강 5종 뼈대, 불변 `concept_id`·`priority`(`core`/`advanced`) 및 기존 40문항 매핑 |
| `docs/design_refs/` | **완료 (4/4장)** | UI 개편 참조 시안 이미지 4종 | `01_home.jpg`, `02_quiz.jpg`, `03_textbook.jpg`, `04_settings.jpg` 전체 배치 완료 |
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
| `tools/build_pack.py` | **개편 완료 (v1.3.0)** | 3종 `.studynote.zip` 팩 빌더 (`full` / `questions` / `textbook`) | `validate_bank` 선실행, `--pack-type`·`--textbook` 지원, 기본서도 `verified`+`human_checked`만 허용·금지 표기 차단 |
| `app/index.html` | **개편 완료 (v1.3.0)** | 무빌드 정적 PWA 앱 셸 (하단 5탭 + 설정 분리) | `<use href="./icons/sprite.svg#..."/>` 일괄 교체, `#btn-header-jump`/`#btn-font-quick`/`#btn-open-settings`/`#jump-modal`, 하단 5탭(`홈/개념서/문제/복습/통계`) |
| `app/manifest.webmanifest` | **완료 (유지)** | PWA / WebAPK 설치 매니페스트 | `icon-192.png`·`icon-512.png`(`purpose: "any maskable"`) 등록 |
| `app/sw.js` | **개편 완료 (v1.3.0)** | 오프라인 우선 Service Worker (`v1.3.0`) | `./icons/sprite.svg` 프리캐시 추가, 경로 접두사 기반 구캐시 정리·오프라인 준비 확인·외부 요청 차단 유지 |
| `app/styles/main.css` | **개편 완료 (v1.3.0)** | 4장 시안 디자인 시스템 스타일시트 (`DESIGN_SYSTEM.md`) | 라이트(`#F7F8FA`/`#FFFFFF`/`#E8ECF0`/`#3157E1`)·다크(`#111418`/`#1A1E24`/`#5B82F6`), 숙지도 3색, 4화면 컴포넌트, `padding-bottom: calc(80px + env(safe-area-inset-bottom))` |
| `app/icons/sprite.svg` | **완료 (신규, v1.3.0)** | Lucide 1.75px 단일 선 굵기 24×24 SVG 스프라이트 | 24개 심볼 내장(통합본=상자/문제팩=체크리스트/기본서=책 등), 외부 리소스·이모지 0건 |
| `app/icons/icon-192.png`, `icon-512.png` | **완료 (유지)** | 갤럭시 WebAPK 정식 설치용 PNG 아이콘 | 로컬 번들 유지 |
| `app/icons/icon-192.svg`, `icon-512.svg` | **완료 (유지)** | 로컬 SVG 앱 아이콘 (파비콘·보조) | 외부 리소스 0건 |
| `app/vendor/README.md` | **완료 (유지)** | 오프라인 KaTeX·JSZip 로컬 배치 안내 | 공식 릴리스 URL 및 `app/vendor/` 정확한 배치 경로 문서화 |
| `app/js/constants.js` | **개편 완료 (v1.3.0)** | 앱 상수·KST 날짜·HTML 이스케이프 유틸 | `APP_VERSION: 1.3.0`, `DB_VERSION: 2`, `PACK_TYPE_LABELS`, `MASTERY_LABELS` 추가 (SemVer·KST 자정 타이머 무손상 유지) |
| `app/js/guard.js` | **완료 (무수정 유지)** | 9대 출제 하드 가드 모듈 (Codex PASS) | `v1.3.0` 개편 시 무수정 유지 |
| `app/js/zip_reader.js` | **완료 (유지)** | 오프라인 `.zip` 해제기 | 로컬 `vendor/jszip.min.js` 우선 + 브라우저 표준 `DecompressionStream` 내장 폴백 |
| `app/js/math_renderer.js` | **완료 (유지)** | 오프라인 수식 렌더러 | 로컬 `vendor/katex/` 우선 + 내장 세로 분수 HTML·괄호식 폴백 |
| `app/js/db.js` | **개편 완료 (v1.3.0)** | IndexedDB 8스토어(`concepts` 추가) 및 원자적 트랜잭션 | 3종 팩(`full`/`questions`/`textbook`) 설치·제거 시 `study_progress`/`study_logs` 영구 보존, `setMasteryAtomic` 추가 |
| `app/js/engine.js` | **개편 완료 (v1.3.0)** | 학습 세션·오늘의 10문제·통계·숙지도 집계 엔진 | `computeMasterySummary` 및 `buildMasteryExportJson`(모름·애매함 맞춤 암기노트 JSON) 추가 |
| `app/js/backup.js` | **완료 (유지)** | 백업 JSON 생성 및 복구 전 무결성 검사 (Codex PASS) | `mastery`·`concept_state` 포함 무손상 왕복 확인 |
| `app/js/past_exam.js` | **완료 (유지)** | 공식 기출(`official_past`) 등록·중복 차단·회차별 정렬 모듈 | 0문항 첫 등록, 동일 회차·번호 중복 차단, 미승인·금지문구 출제 차단, 개인 기출 JSON 내보내기 |
| `app/js/concepts.js` | **개편 완료 (v1.3.0)** | 독립 개념서 및 시각적 암기 렌더러 | `concepts` 스토어 검증 기본서 + 문제 `concept_ids`/`priority` 통합 병합, 미승인·회수·신고 자동 가림 유지 |
| `app/js/app.js` | **개편 완료 (v1.3.0)** | 메인 모바일 UI 컨트롤러 (4장 시안 + 설정 분리) | 홈(오늘의 학습+개념서/문제 전환+시험별 카드+숙지도 3색) / 개념서(단원 점프+핵심 출제 흐름+단원 하단 바) / 문제풀이(`7/10 ▾` 점프+`가+`+숙지도 3버튼+관련 개념서 링크) / 통계(전용) / 설정(3종 팩·중지목록·백업·암기노트·화면) |
| `tests/test_build_pack.py` | **보강 완료 (4건)** | `build_pack.py` 단위 테스트 4건 | 정식 팩, 미검증 차단, 가드 테스트 팩, **3종 팩(`textbook`/`full`/`questions`) + 미승인 기본서 차단** 검증 |
| `tests/test_app_logic.mjs` | **보강 완료 (9건)** | Node ES 모듈 앱 로직 테스트 9건 | 하드 가드, 백업, SemVer/자정, 기출, 개념서, **숙지도 3단계 집계·암기노트 JSON·저장 기본서 병합·백업 왕복** 검증 |
| `dist/packs/sample-validation-pack-0.1.0.studynote.zip` | **빌드 완료 (로컬)** | 가상 샘플 3문항 정식 테스트 팩 (`.gitignore` 제외) | 한능검·KBS공통지문·가스계산/단답 3문항 즉시 풀이·복습·백업 테스트용 |
| `dist/packs/kh-advanced-pilot-10-0.1.0.studynote.zip` | **빌드 완료 (로컬)** | 한국사 시범 10문항 승인 완료 문제팩 (`.gitignore` 제외) | `verified: 10`, `tombstone_generation: 1`, 스마트폰·로컬 서버 즉시 학습 가능 |
| `dist/packs/tombstones.json` | **빌드 완료 (로컬)** | PC 최신 중지 목록 단독 파일 (`.gitignore` 제외) | 새 기기 복구 후 `[PC 중지목록 대조]`용 (`tombstone_generation: 1`) |
| `docs/WORK_QUEUE.md` | **PAUSED 전환** | 기존 단독 문제은행 큐 (배치 1~3 완료, 4~11 `PAUSED`) | 기존 40문항(시범 10 + 배치 1~3 30) 보존, Track B 단원 기본서+연계 문제 체계로 전환 |
| `data/batches/kh_batch_01.json` | **완료 (신규)** | 한국사 심화 배치 1 (`H-000011`~`H-000020`, `needs_review` 10건) | 독립 블라인드 10/10 일치, `H-000017` rev.2 수정·재검증 통과, `validate_bank.py` 0오류 |
| `data/batches/kh_batch_02.json` | **완료 (신규)** | 한국사 심화 배치 2 (`H-000021`~`H-000030`, `needs_review` 10건) | 고려 시대 집중, 독립 블라인드 10/10 일치·결함 0건, `validate_bank.py` 0오류 |
| `data/batches/kh_batch_03.json` | **완료 (신규)** | 한국사 심화 배치 3 (`H-000031`~`H-000040`, `needs_review` 10건) | 조선 전기·후기 집중, Codex 새 대화창 10/10 일치(3건 rev.2 재검증 통과), `validate_bank.py` 0오류 |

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

### 4.4 `v1.2.0` UI 개편 · 기출문제 등록/회차풀이 · 독립 개념서 검증 (2026-12-24 실행)
- **핵심 안전 가드 보존 확인:** `app/js/guard.js` 변경 **0건** (9대 출제 하드 가드 무수정 유지), `db.js` 기존 감사 통과 함수 무손상 유지(`saveUserPastQuestionAtomic` 및 `concept_state` 백업 복원만 추가)
- **기출문제 기능 (`v1.2.0`):** `schema/question.schema.json`과 `tools/validate_bank.py`에 `past_exam`(회차·문항 번호·시행일) 및 동일 회차·동일 번호 중복 오류(`DUPLICATE_PAST_EXAM_NUMBER`) 추가. 문제 탭 3단 전환(`과목별 문제 | 기출문제 | 모의고사`), `official_past` 분리, 0문항 상태 첫 등록, 원문·권리 2중 체크 미완료 시 `needs_review` 출제 차단 확인
- **독립 개념서 및 시각적 암기 (`v1.2.0`):** 하단 5탭(`홈 / 개념서 / 문제 / 복습 / 관리`) 확장, 9대 하드 가드 통과 자료만 표시(회수·신고·미승인 시 자동 가림), 한능검(세로 연표·원인→사건→결과 흐름·360px 세로카드 비교표)·KBS(✕/○ 글자 및 띄어쓰기 `∨` 강조)·가스(번호 SVG 도식 확대·대체설명·세로분수·기호/단위표·단계 흐름), `concept_ids` 양방향 이동 및 위치 유지, 핵심요약/전체이론 전환·검색·즐겨찾기·완료·형광펜·메모·모아보기 및 `concept_state` 백업 체크섬 검증 통과
- **WebAPK 매니페스트·아이콘 및 외부 CDN 검사:** `app/manifest.webmanifest`·`schema/question.schema.json` JSON 파싱 통과, `app/icons/icon-192.png`·`icon-512.png` 및 `sw.js` `v1.2.0` 프리캐시 등록, `app/` 런타임 외부 `http://`/`https://` 요청 **0건**
- **구문 및 자동 테스트:**
  - `node --check` (`app/sw.js`, `app/js/*.js`): **11/11 파일 통과**
  - `node --test tests/test_app_logic.mjs`: **8/8 통과 (91.3ms)**
  - `python -m unittest discover -s tests -v`: **16/16 통과 (0.094s)**
- **미실행 검증 (사용자 실기기 수동 점검 필요):** PC 브라우저 `360px` 화면 육안 점검(글자 크게·다크 모드·모바일 세로카드 표·도식 확대), GitHub Pages 푸시 후 갤럭시 Chrome WebAPK 설치 및 비행기 모드 완전 종료 후 재실행, 실제 브라우저 IndexedDB 기출 등록→풀이→개념서 왕복→백업/복구 E2E.

### 4.5 `v1.3.1` 실기기 피드백 반영 · 개념서 2단계 목차·도판 SVG·PDF 내보내기·Part 01 v1.0.1 팩 (2026-12-27 실행)
- **핵심 안전 가드 보존 확인:** `app/js/guard.js` 변경 **0건**, 외부 CDN 요청 **0건**, 학습 기록(`study_progress`/`study_logs`) 영구 보존 유지
- **사용자 피드백 8건 전면 반영 (`app/` v1.3.1, `sw.js` `v1.3.1`):**
  1. **개념서 2단계 파트·챕터 목차 개편 (`app/js/concepts.js`, `app/js/app.js`, `app/styles/main.css`):** 개념 전체를 한 화면에 길게 나열하지 않고 1단계(파트 → 챕터별 아이콘 행) → 2단계(선택 개념 상세 이론)로 분리하고, 개념서 하단 `'관련 문제 풀기'` 버튼 제거
  2. **시험별 맞춤형 개념 필터 (`getExamConceptCollections`):** 한국사 심화(`연표·흐름 / 비교표 / 암기 팁 / 즐겨찾기`, 공식·단위 제외), KBS한국어(`어문·비교 / 암기 팁 / 즐겨찾기`), 가스기사 실기(`공식·단위 / 장치 도식 / 암기 팁 / 즐겨찾기`, 연표 제외)
  3. **상단 `가+` 및 `'오늘의 10문제'` 제거:** 글자 크기 조절은 설정(⚙) 화면으로 일원화, 홈·문제 탭의 `'오늘의 10문제'` 카드 제거
  4. **개념서 시각 도판 렌더링 + Part 01 6종 SVG 도판 제작 (`textbooks/kh/assets/kh_p01_*.svg`):** 구석기~삼한 6개 개념 전체에 자체 오프라인 SVG 도판 부착, 탭 시 전체 확대 모달 지원 (`textbooks/` `.gitignore` 비공개 보호)
  5. **숙지도 하드 가드 차단 원인 해소 및 안내 개선:** `tools/build_pack.py`가 기본서 단독 팩에도 `tombstone_generation`을 상속(`gen=1`)하도록 보정해 `textbook` 팩 설치 시 `TOMBSTONE_UNCONFIRMED_DEVICE` 잠금이 걸리지 않게 수정, 통계 화면에 한글 사유 설명 + 설정 이동 버튼 추가
  6. **맞춤 암기노트 PDF 다운로드 (인앱 + PC 도구):** 앱 내 `PDF 저장` 버튼(`#print-sheet` A4 인쇄 시트, 9대 하드 가드 적용)과 PC Python 도구 `tools/export_mastery_pdf.py`(Microsoft Edge/Chrome 헤드리스 PDF 출력 + HTML 폴백) 구축 및 실제 A4 PDF 생성 검증 완료(70KB `%PDF-`)
- **Part 01 v1.0.1 3종 팩 빌드 (`dist/packs/`, `.gitignore` 비공개):**
  - `kh-part01-full-1.0.1.studynote.zip` (`full`, 24문항 + 6개념 + SVG 도판 6종, `tombstone_gen=1`)
  - `kh-part01-questions-1.0.1.studynote.zip` (`questions`, 24문항, `tombstone_gen=1`)
  - `kh-part01-textbook-1.0.1.studynote.zip` (`textbook`, 6개념 + SVG 도판 6종, `tombstone_gen=1`)
  - `tombstones.json` (`tombstone_gen=1`)
- **자동 테스트 결과:**
  - `node --check` (`app/sw.js` + `app/js/*.js`): **11/11 통과**
  - `node --test tests/test_app_logic.mjs`: **12/12 통과**
  - `python -m unittest discover -s tests -v`: **18/18 통과**
  - `validate_bank.py data/questions/kh/part01_merged.json`: **24/24 verified, ERROR 0 / WARNING 0**
  - Part 01 v1.0.1 E2E 시뮬레이션: **출제 가능 24/24 (차단 0), 검증 개념 6/6, 도판 매칭 6/6**

### 4.6 `v1.3.2` 상세 이론 서식기 · 개념서 파트 아코디언 · Part 01 `v1.0.2` (2026-12-27 실행, Codex 최종 재감사 PASS)
- **상세 이론 가독성 개선 (`app/js/concepts.js`, `app/js/app.js`, `app/styles/main.css`):** `renderConceptDetailHtml()` 및 `renderConceptInlineHtml()` 신설로 `<!-- concept:KH-... -->` 주석·`### 제목 ###`·멀티라인 `**` 순차 짝짓기(`normalizeBoldBlock`)·XSS 선이스케이프 완성, 개념 카드 상단 `KH-P01-...` 코드 노출 제거.
- **개념서 파트별 아코디언:** 기본 접힘 상태에서 파트를 누르면 세부 단원·개념이 펼쳐지며, 검색/필터 중 임시 접힘(`filterCollapsedParts`) 분리로 필터 해제 시 기존 `expandedParts` 원상 복구 및 키보드 포커스 복귀, 360px 무공백 장문·번호 항목 넘침 방어(`secOverflow=false`) 확인. Part 01 `part_label` 통일 및 `v1.0.2` 3종 팩 빌드 완료.
- **자동 검증 및 감사:** `node --check` 11/11, `node --test` **14/14**, `unittest` **18/18**, Part 01 6개념 기호 누출 **0건**, **Codex 최종 재감사 PASS (잔여 결함 0건)**.

### 4.7 Track B 한국사 심화 Part 01~04 원본 통검수 PASS & Part 05 초안 일괄 제작 (2026-12-28 실행)
- **Part 01~04 (`ch01`~`ch21`) 완료 현황:** 총 **43개념 · 도판 43종 · 문화재 실물 사진 46장 · 169문항(`H-000041`~`H-000209`)** Codex 원본 일괄 통검수 전원 **PASS** (`HANDOFF.md` §56, §62, §74). 사용자 피드백 반영으로 전체 도판 CSS 격리·넘침 0건 수정·웜 페이퍼/세이지 톤 통일·본문 인라인 사진 배치·접이식 문제 UI 미리보기(`notes/part01_04_review.html`) 구축 완료. (팩 빌드는 사용자 지시에 따라 전체 완료 후 일괄 진행 보류, 전원 `needs_review` 유지.)
- **Part 05 (`ch22`~`ch27`, 조선 후기) 일괄 제작 완료 (`HANDOFF.md` §75):**
  - 기본서 6파일(**12개념** `KH-P05-C22-S01`~`KH-P05-C27-S02`), 웜 페이퍼/세이지 스코프 SVG **12종**(넘침 0건), 실물 사진 **10장**, 연계 문항 **48건**(`H-000210`~`H-000257`, 전역 고유 ID **257건**), 블라인드 패킷 6파일(누출 0건) 및 팩트 체크리스트 6파일 생성.
  - `validate_bank.py` (`ch22`~`ch27` 6/6) **ERROR 0 / WARNING 0**, `node --test` **14/14 PASS**, `python -m unittest` **18/18 PASS**, 기존 `*_blind_result.json` 21파일 원형 보존 → **Codex 48문항 전체 독립 블라인드 감사 대기 (`READY_FOR_CODEX_REVIEW`)**.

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
| 한국사 심화 | 30~50 | 500 | 2,000 | 0 | **30** *(배치1~3 30)* | **34** *(시범 10 + Part 01 24)* | 0 | 0 |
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
