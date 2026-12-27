# 합격노트(StudyNote) 디자인 시스템 토큰 명세 (DESIGN_SYSTEM)

> **기준 시안:** `docs/design_refs/01_home.jpg`, `02_quiz.jpg`, `03_textbook.jpg`, `04_settings.jpg`
> **작성자:** Antigravity (Gemini — Claude 한도 초과로 Step 2 직접 수행) · **기준일:** 2026-12-27

---

## 1. CSS 변수 토큰 표 (라이트 / 다크 모드)

| 토큰명 | 라이트 모드 | 다크 모드 | 용도 |
| :--- | :--- | :--- | :--- |
| `--bg` | `#F7F8FA` | `#111418` | 앱 전체 캔버스 배경 |
| `--surface` | `#FFFFFF` | `#1B2027` | 기본 카드·시트·상하단 바 |
| `--surface-subtle` | `#F3F5F8` | `#232933` | 사료 박스·세그먼트 트랙·비교표 헤더 |
| `--surface-accent` | `#F0F5FF` | `#1C2A45` | 개념서 핵심 출제 흐름·강조 행 배경 |
| `--border` | `#E8ECF0` | `#2C3440` | 카드·입력창 `1px solid` 경계선 |
| `--text` | `#191F28` | `#F2F4F7` | 제목·본문 기본 먹색 |
| `--text-muted` | `#6B7684` | `#9CA7B5` | 보조 설명·메타·비활성 탭 |
| `--primary` | `#3157E1` | `#5B82FF` | 주 버튼·진행률·활성 아이콘·링크 |
| `--primary-tint` | `#EBF2FF` | `#1D2C4D` | `필수` 배지·선택 영역 연한 블루 |
| `--primary-fg` | `#FFFFFF` | `#FFFFFF` | 주 버튼 내부 텍스트 |
| `--correct` / `--correct-bg` | `#10B981` / `#ECFDF5` | `#34D399` / `#103227` | 정답 강조 테두리·배지·배경 |
| `--mastery-known-bg` / `-fg` | `#EBF2FF` / `#3157E1` | `#1D2C4D` / `#85A5FF` | 숙지도 ① `잘 앎` |
| `--mastery-unsure-bg` / `-fg` | `#FEF3C7` / `#B45309` | `#3B2E12` / `#FBBF24` | 숙지도 ② `애매함` |
| `--mastery-unknown-bg` / `-fg` | `#FEE2E2` / `#DC2626` | `#3E1A1D` / `#F87171` | 숙지도 ③ `모름` · 오답 경고 |

### 레이아웃 · 타이포그래피 규칙
- **그리드 & 여백:** 8px 단위 (`8 / 12 / 16 / 20 / 24px`), 콘텐츠 좌우 패딩 `16px`, 최대 폭 `640px`.
- **곡률:** 카드 `16px`(`--radius-card`), 내부 박스·버튼 `12px`(`--radius-inner`), 배지·토글 `999px`(`--radius-pill`).
- **터치 안전 영역:** 모든 버튼·탭·선택지 최소 높이 `48px` (객관식 선택지 `52px+`), 하단 탭 겹침 방지 `padding-bottom: calc(80px + env(safe-area-inset-bottom, 0px))`.
- **서체:** `"Pretendard Variable", "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", -apple-system, sans-serif`.
- **글자 크기 3단계 (`data-font-scale`):** `1`(작게 `15px`), `2`(보통 `16.5px`), `3`(크게 `18.5px`), 줄 간격 `1.62`, 제목 `-0.02em`.

---

## 2. `app/icons/sprite.svg` 심볼 명세 (18종, 이모지 금지)

모든 아이콘은 Lucide 스타일(`viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`)로 통일한다.

| 심볼 ID | 용도 | 형태 |
| :--- | :--- | :--- |
| `#icon-home` | 하단 탭 1 (홈) | 지붕 있는 집 |
| `#icon-book-open` | 하단 탭 2 (개념서) · 기본서 팩 · KBS | 펼친 책 |
| `#icon-clipboard-check` | 하단 탭 3 (문제) · 문제 팩 | 체크리스트 클립보드 |
| `#icon-refresh` | 하단 탭 4 (복습) | 순환 화살표 |
| `#icon-bar-chart` | 하단 탭 5 (통계) | 막대 그래프 |
| `#icon-settings` | 상단 우측 설정 버튼 | 톱니바퀴 |
| `#icon-arrow-left` / `#icon-arrow-right` | 뒤로가기 · 이전/다음 이동 | 좌/우 화살표 |
| `#icon-chevron-right` / `#icon-chevron-down` | 리스트 이동 · 단원/문항 점프 ▾ | 우/하 꺾쇠 |
| `#icon-star` / `#icon-star-filled` | 즐겨찾기 (미체크/체크) | 별 (외곽/채움) |
| `#icon-flag` | 문항 오류 신고 | 깃발 |
| `#icon-check-circle` | 정답 확인 · 학습 완료 | 원 안 체크 |
| `#icon-landmark` / `#icon-gauge` | 한국사 심화 · 가스기사 실기 | 기와/기둥 · 압력계 |
| `#icon-package` | 설정: 전체 통합본 팩 불러오기 | 상자(패키지) |
| `#icon-monitor-sync` | 설정: PC 중지목록 대조 | 모니터 + 동기화 |
| `#icon-upload` / `#icon-download` | 백업 내보내기 / 복구하기 | 상향/하향 전송 |
| `#icon-file-text` | 맞춤 암기노트 JSON 내보내기 | 문서 시트 |
| `#icon-type` / `#icon-moon` / `#icon-cpu` | 글자 크기 · 다크 모드 · 저장 현황 | `AT` · 초승달 · 칩 |

---

## 3. 4개 화면 공통 컴포넌트 클래스 규칙

| 화면 | 핵심 클래스 구조 | 시안 매핑 포인트 |
| :--- | :--- | :--- |
| **홈 (`01_home`)** | `.top-bar` (`합격노트` + `#icon-settings`) → `.hero-today-card` (`.progress-bar` + `.btn-primary-pill`) → `.home-mode-switch` (`개념서 \| 문제`) → `.exam-row-card` 3종 (진행률 + `>`) → `.mastery-summary-card` (`.mastery-pill.known/.unsure/.unknown`) | 최상위에서 `개념서`/`문제` 모드 전환 후 시험 카드 클릭 시 해당 영역으로 진입 |
| **문제풀이 (`02_quiz`)** | `.quiz-header` (`←` + 시험명 + `.jump-trigger` `7/10 ▾` + `가+`·`☆`·`⚑`) → `.card-outlined` (`.tag-chip` + `.priority-badge` + `.stimulus-box` + `.choice-item.correct` + `✕` 소거) → `.exp-card` (`.exp-badge` + 아코디언 + `.concept-link-row`) → `.quiz-footer-stack` (`.mastery-bar` 3버튼 + `.nav-action-row` `← 이전 / 다음 문제 →`) | 정답 선택지 `#10B981` 테두리 + `#ECFDF5` 배경 + 우측 `정답` 배지, 숙지도 3버튼 하단 고정 |
| **개념서 (`03_textbook`)** | `.textbook-header` (`←` + 시험명·`05단원 ▾` + `가+`·`☆`) → `.card-outlined` (`Part`·`필수`·`KH-P02-C05` + `.flow-highlight-box` `핵심 출제 흐름`) → `.card-outlined` (번호 절 본문 + `.compare-table` 강조 행 + 출처) → `.textbook-bottom-bar` (`← 이전 단원` / `이 단원 문제 풀기` / `다음 단원 →`) | 360px 폭에서 비교표는 세로 카드 자동 전환, 도식은 확대·대체설명 유지 |
| **설정 (`04_settings`)** | `.settings-header` (`←` + `설정`) → `.settings-group-title` + `.settings-list-card` > `.settings-row` (좌 아이콘 + 제목/부제 + 우 `>` 또는 `.seg-mini` / `.toggle-switch`) | 3그룹: ① 학습 팩 관리(통합본·문제·기본서·중지목록) ② 백업 및 암기노트 ③ 화면 및 앱 정보 |
