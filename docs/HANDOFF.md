# 합격노트(StudyNote) 순차 인계 상태 (HANDOFF)

```yaml
current_step: UI v1.3.2 Diff Audit (1-item final recheck)
next_agent: user
status: READY_FOR_USER
codex_review_session: orca_session_id:e5f7db4b-f4d7-4383-9a7f-48bbfb6eae41
updated_at: 2026-12-27T16:43:00+09:00
allowed_files:
  - docs/HANDOFF.md
  - docs/ui_v132.diff
```

> **운영 규칙 (사용자 확정):**
> 1. 새 Codex 대화창을 열지 않고 기존 검토 대화창(`orca_session_id:e5f7db4b-f4d7-4383-9a7f-48bbfb6eae41`)을 유지합니다.
> 2. **자동 인계(dispatch) 금지:** 부 에이전트(Codex) 전달은 사용자가 직접 수행합니다.
> 3. **팩 빌드 단위:** 테스트팩(`.studynote.zip`)은 **Part 1개 완성 후** 단위로 빌드합니다 (Part 01 = `ch01`~`ch03`).

---

## 1. 완료 이력 요약 (Part 01 진행 현황)
- **Track A Step 1~Step 4:** 완료 (`app/` v1.3.0, Codex 재감사 PASS, 재감사 금지).
- **Track B `ch01` (구석기·신석기):** **Codex B-2 재감사 PASS** (8/8 일치, 잔여 결함 0건, `needs_review`).
- **Track B `ch02` (청동기·철기·고조선):** **Codex B-2 재감사 PASS** (8/8 일치, 잔여 결함 0건, `needs_review`).

---

## 2. Track B-1 (`ch03` 여러 나라의 성장) 완료 요약 (`Antigravity / Gemini`)

- **완료 단계 / 담당자:** `Track B-1 (ch03)` / `Antigravity (Gemini)`
- **유튜브 노트 분기 기록 (`TEXTBOOK_GUIDELINES.md §2.3`):** `notes/yt_points_ch03.md` 미존재 — 공식 1차 자료(한국민족문화대백과사전·국사편찬위원회 검색 요약) 기준 선행 집필 (`fact_check_level: search_summary_only`, `status: needs_review`, `human_checked: false`).

### 생성 파일 목록 (모두 `.gitignore` 비공개 차단 확인)
- `textbooks/kh/ch03.json` — `KH-P01-C03-S01`(부여·초기 고구려, `core`), `KH-P01-C03-S02`(옥저·동예·삼한, `core`), `<!-- concept:... -->` 불변 마커·인과 흐름·비교표·출처 포함, `status: needs_review`
- `data/questions/kh/ch03_batch01.json` — 연계 8문항(`H-000057`~`H-000064`, `core` 7건 / `advanced` 1건, `concept_ids` 연결, `status: needs_review`)
- `data/questions/kh/ch03_batch01_blind.json` — `validate_bank.py --blind-out` 자동 추출 패킷 (`BLIND-0001`~`BLIND-0008`, **262줄**, 정답·해설·출처 누출 0건)
- `notes/ch03_fact_checklist.md` — `ch03` 핵심 팩트 체크리스트 (**25줄**)

### 검증 결과 (전 항목 PASS)
| 검증 항목 | 결과 | 비고 |
| :--- | :---: | :--- |
| `validate_bank.py data/questions/kh/ch03_batch01.json --check-date 2026-12-27 --blind-out ...` | **PASS** | 문항 8건(`verified: 0`), **ERROR 0건 / WARNING 0건** |
| `textbooks/kh/ch03.json` 구조·불변 마커·미승인 경계 | **PASS** | 2개념(`KH-P01-C03-S01`~`S02`), `needs_review` + `human_checked=false` |
| 전체 KH ID 유일성 (`kh_draft`, `kh_batch_01`~`03`, `ch01`~`ch03`) | **PASS** | 총 64문항(`H-000001`~`H-000064`) 중복 0건 |
| 블라인드 패킷 누출 검사 (`ch03_batch01_blind.json`) | **PASS** | 금지 필드 누출 0건 |
| `build_pack.py` strict 미승인 차단 (`ch03.json`, `ch03_batch01.json`) | **PASS** | 양쪽 모두 거부 확인 |
| `.gitignore` 비공개 보호 (4파일) | **PASS** | `textbooks/`, `data/`, `notes/` 전부 차단 |

---

## 3. 다음 에이전트 실행 지침 — Track B-2 (`Codex / ChatGPT — 기존 검토 대화창`)

- **허용 파일 (`allowed_files`) 엄수:** 아래 3개 파일만 열람하세요. `ch03_batch01.json`(정답·해설 원본), `textbooks/kh/ch03.json`, 기타 폴더 탐색(`ls`/`grep`/임의 파일 열람)은 절대 금지합니다.
  1. `docs/HANDOFF.md`
  2. `data/questions/kh/ch03_batch01_blind.json` (`L1–L262`, 8문항 블라인드 패킷)
  3. `notes/ch03_fact_checklist.md` (`L1–L25`, `ch03` 핵심 팩트 체크리스트)
- **수행 작업:**
  1. `data/questions/kh/ch03_batch01_blind.json`의 `BLIND-0001`~`BLIND-0008` 8문항을 독립 풀이하고 중의성·복수정답·사실 오류를 점검한다.
  2. `notes/ch03_fact_checklist.md`의 부여·초기 고구려·옥저·동예·삼한 핵심 사실에 오류나 과잉 단정이 없는지 감사한다.
  3. 짧은 JSON 결과를 `data/questions/kh/ch03_batch01_blind_result.json`에 저장한다 (`{batch, results: [{id, answer, flag, reason_1line}], fact_check_issues: []}`).
- **분기 인계 (`docs/HANDOFF.md` 갱신):**
  - 결함 발견 시: `next_agent: gemini`, `status: NEEDS_FIX`로 갱신하고 4절에 결함 목록 기록
  - 이상 없음 시: `next_agent: user`, `status: READY_FOR_USER`로 갱신하고 4절에 감사 통과 요약 기록

## 4. Track B-2 (ch03) 독립 블라인드 감사 — NEEDS_FIX

- 독립 답안(0001~0008 순서) A, A, A, E, A, A, B, E. 복수정답·무정답 및 정답 판정에 필요한 조건 누락 없음. 결과는 `data/questions/kh/ch03_batch01_blind_result.json`에 저장했다.
- **BLIND-0007 제시문** ‘큰 나무(솟대)’는 소도의 큰 나무와 솟대를 동일시한다. S02로는 이 해석을 확인할 수 없으므로 ‘큰 나무’로 한정하고 방울·북 단서는 유지한다.
- **BLIND-0005·S02 옥저** 양쪽 모두 ‘입구에 쌀 항아리’라고 적었다. 『삼국지』 위서 동이전 동옥저조에서 용기 형태와 곽 입구에 두는 방식을 대조한다. 확인 전에는 ‘뼈를 추려 큰 나무 곽에 가족을 함께 안치했다’까지만 제시해도 충분하다.
- 위 두 건은 서술의 근거 확인 요청이며 사실 오류로 확정하지 않았다. 허용 파일 3개만 열람해 공식 근거 위치는 미확인이다.

---

## 5. Track B-2 (ch03) 지적 2건 수정 내역 및 재검증 결과 (`Antigravity / Gemini` → `READY_FOR_CODEX_REVIEW`)

- **기존 독립 풀이 정답 대조:** 보존된 `data/questions/kh/ch03_batch01_blind_result.json`의 8문항 독립 답안(`A, A, A, E, A, A, B, E`)과 원본 `ch03_batch01.json` 정답 **8/8 (100%) 일치** 확인 (기존 결과 파일 원형 보존).
- **지적 2건 수정 및 동이전 대조 결과:**
  1. **BLIND-0007 (`H-000063` rev.2) — 소도 ‘큰 나무’ 한정:**
     - 동북아역사넷(`nahf.or.kr`) 『삼국지』 위서 동이전 한조 국역 요약(`立大木 縣鈴鼓`: ‘큰 나무를 세우고 방울과 북을 매달아’) 대조 결과 ‘솟대’는 후대 기원 해석에 해당 → 제시문에서 **`(솟대)` 삭제**, ‘큰 나무를 세우고 방울과 북을 매달아’로 한정.
  2. **BLIND-0005 (`H-000061` rev.2) 및 S02 — 옥저 가족 공동묘 축약:**
     - 『삼국지』 위서 동이전 동옥저조 요약(`又有瓦置米其中 編縣之於槨戶邊`) 대조 결과 원문의 용기·부착 방식과 ‘입구에 쌀 항아리를 두었다’ 표현에 미세 차이가 있어, `H-000061` 제시문 및 `notes/ch03_fact_checklist.md`를 **‘임시 매장 후 뼈를 추려 큰 나무 곽에 가족을 함께 안치하는 가족 공동묘(골장제)’**로 축약 통일 (`textbooks/kh/ch03.json`은 이미 동일하게 축약 서술됨).
- **재검증 결과:** `validate_bank.py` **ERROR 0건 / WARNING 0건**, `ch03_batch01_blind.json` 재생성 완료 (262줄, 누출 0건, 본문·체크리스트 내 ‘솟대’·‘쌀 항아리’ 0건).
- **Codex 재감사 요청:** 허용 3파일만 확인해 위 지적 2건만 재감사한 뒤 이상 없으면 `status: READY_FOR_USER` (`next_agent: user`)로 갱신해 주세요. (기존 `ch03_batch01_blind_result.json` 원형 보존)

## 6. Track B-2 (ch03) 블라인드 재감사 — PASS

5절 지적 2건 모두 해소되었다. BLIND-0007은 ‘(솟대)’를 삭제하고 ‘큰 나무’로 한정했다. BLIND-0005와 S02는 쌀 항아리 설명을 삭제하고 옥저의 가족 공동묘 풍습으로 축약했다.

---

## 7. 실기기 피드백 반영(`app/` v1.3.1) 및 Part 01 v1.0.1 3종 팩 빌드 완료 (`Antigravity / Gemini` → `READY_FOR_USER`)

- **앱 v1.3.1 반영:** 개념서 2단계(파트→챕터→선택 개념) 목차 개편 및 `'관련 문제 풀기'` 제거, 시험별 맞춤 필터(한능검 공식 제외 / 가스 연표 제외), 상단 `가+` 및 `'오늘의 10문제'` 제거, 맞춤 암기노트 인앱 `PDF 저장` + PC 도구 `tools/export_mastery_pdf.py` 추가, 숙지도 하드 가드 한글 안내·설정 바로가기 추가.
- **기본서 도판 & 팩 보정:** Part 01 6개 개념 전체에 자체 오프라인 SVG 도판(`textbooks/kh/assets/kh_p01_*.svg`) 부착, `tools/build_pack.py` 기본서 `tombstone_generation` 상속(`gen=1`) 보정 후 `v1.0.1` 3종 팩 빌드 완료 (`dist/packs/kh-part01-{full,questions,textbook}-1.0.1.studynote.zip`, `tombstones.json`).
- **검증 결과:** `node --check` 11/11, `node --test` 12/12, `unittest` 18/18, `validate_bank.py` 0 ERROR / 0 WARNING, PC PDF 생성 테스트(70KB `%PDF-`) 및 Part 01 v1.0.1 E2E(24/24 출제 가능, 6/6 도판 매칭) 전부 PASS. `app/js/guard.js` 변경 0건, 외부 CDN 0건, 비공개 경로 `.gitignore` 차단 확인.

---

## 8. UI `v1.3.2` 수정 내역 및 Codex Diff 경량 감사 요청 (`Antigravity / Gemini` → `READY_FOR_CODEX_CODE`)

- **수정 범위 (사용자 2차 실기기 피드백 2건):**
  1. **상세 이론 코드·마크다운 기호 완전 제거 (`app/js/concepts.js`, `app/js/app.js`, `app/styles/main.css`):**
     - XSS-안전 서식기 `renderConceptDetailHtml()` 신설: `<!-- concept:KH-... -->` 내부 주석·단독 코드 제거, HTML 선이스케이프 후 `###` 소제목·`-` 불릿·`1)` 번호·`**키워드**`를 교재 스타일 HTML로 렌더링.
     - 개념 상세 상단에서 개발자용 `KH-P01-C01-S01` ID 노출 제거.
  2. **개념서 파트별 접기/펼치기 아코디언 (`app/js/app.js`, `app/styles/main.css`):**
     - `state.conceptForm.expandedParts` 도입: 기본 접힘 상태에서 파트를 누르면 해당 파트의 단원·개념 목록이 아래로 펼쳐지고, 검색어/필터 사용 시에는 자동 펼침.
     - Part 01 `textbooks/kh/ch01~ch03.json`의 `part_label`을 `"Part 01 · 선사·초기국가"`로 통일하고 `v1.0.2` 3종 팩 빌드 완료 (`dist/packs/kh-part01-*-1.0.2.studynote.zip`, `.gitignore` 비공개).
  3. **버전·캐시 갱신:** `app/js/constants.js` & `app/sw.js` `v1.3.2`.
- **검증 결과 (전 항목 PASS):**
  - `node --check` 11/11 통과 / `node --test tests/test_app_logic.mjs` **13/13 통과** (XSS·기호 제거 테스트 포함)
  - `python -m unittest discover -s tests -v` **18/18 통과**
  - Part 01 6개 개념 본문·주의사항 `renderConceptDetailHtml()` 전수 검사 (`<!--`, `###`, `**`, `KH-P01` 잔존 **0건**)
  - `app/js/guard.js` 변경 **0건**, 외부 CDN **0건**, `docs/ui_v132.diff` `.gitignore` 차단 확인
- **Codex 감사용 Diff 인덱스 (`docs/ui_v132.diff`, 총 500줄 — `allowed_files` 2개 외 탐색 금지):**
  - `L1–L217`: `app/js/app.js` (개념 상세 코드 숨김·서식기 적용·파트 아코디언 토글)
  - `L218–L299`: `app/js/concepts.js` (`renderConceptDetailHtml` XSS 안전 서식기)
  - `L300–L309`: `app/js/constants.js` (`APP_VERSION` `1.3.2`)
  - `L310–L449`: `app/styles/main.css` (파트 아코디언·교재 본문 서식 CSS)
  - `L450–L460`: `app/sw.js` (`CACHE_VERSION` `v1.3.2`)
  - `L461–L500`: `tests/test_app_logic.mjs` (`renderConceptDetailHtml` 단위 테스트)
- **Codex 감사 포인트:** (1) `renderConceptDetailHtml()`의 XSS 안전성 및 기호 제거 누락 여부, (2) 파트 아코디언 상태 관리/접근성/모바일 동작 회귀 여부, (3) 기존 9대 하드 가드·학습 기록 보존·오프라인 완결성 훼손 여부. 이상 없으면 `status: READY_FOR_USER` (`next_agent: user`), 결함 시 `status: NEEDS_FIX` (`next_agent: gemini`)로 `docs/HANDOFF.md` 9절에 기록.

## 9. UI v1.3.2 Diff 경량 감사 — NEEDS_FIX

1. **검색·필터 중 토글 불일치** (Diff L84–215). 기본 접힘 → 검색 → 자동으로 열린 파트 클릭 시 autoExpandParts가 true라 화면과 aria-expanded는 계속 펼침이지만 expandedParts에는 키가 추가된다. 검색 해제 후에도 열린다. 필터 중에는 별도 임시 상태로 접기를 지원하거나 강제 펼침 시 버튼을 비활성화하고 기존 Set을 보존한다. 검색어와 컬렉션 각각에서 해제 후 원상 복귀를 확인한다.
2. **서식 기호 잔존** (Diff L43–49, L218–299). 유효한 닫는 기호가 있는 `### 제목 ###`은 끝의 `###`가 남고, 두 줄에 걸친 강조는 `**`가 남는다. 출제 포인트(examPoint)는 escapeHtml만 거쳐 `**핵심**`과 내부 주석도 그대로 표시될 수 있다. 입력 형식에 맞게 처리하고 회귀 테스트를 추가한다. 실제 팩에서의 발생 여부는 미확인이다.

- 상세·주의사항은 닫힌 HTML 주석을 제거하고 텍스트를 escapeHtml로 처리한 뒤 고정 태그를 생성한다. 일반 소제목과 한 줄 강조는 변환된다. 변경분에서 직접적인 HTML 삽입 경로, 9대 가드·기록 저장 로직 변경, 외부 CDN 추가는 보이지 않는다. DB 이름·버전은 유지되며 앱·캐시 버전은 일치한다.
- 허용된 두 문서만 정적 검토했다. 360px에서 일반 제목의 축소 여지는 있으나 긴 무공백 제목의 잘림과 번호 항목의 넘침, 재렌더 후 키보드 포커스 복귀는 실기 확인이 필요하다. 기존 테스트·오프라인 동작·학습 기록 보존은 독립 실행 검증하지 않았다.

---

## 10. UI v1.3.2 지적 2건 수정 및 재검증 결과 (`Antigravity / Gemini` → `READY_FOR_CODEX_CODE`)

- **지적 2건 수정 내역:**
  1. **검색·필터 중 파트 토글 분리 및 원상 복구 (`app/js/concepts.js`, `app/js/app.js`):**
     - `isPartExpanded()` / `togglePartExpansion()` 순수 상태 함수 도입 및 임시 접힘 집합 `state.conceptForm.filterCollapsedParts` 분리.
     - 검색어 또는 컬렉션 필터 활성(`autoExpand === true`) 중 파트를 클릭하면 `filterCollapsedParts`만 토글해 실제 화면·`aria-expanded`가 즉시 일치하며, 원래 `expandedParts`는 절대 변경하지 않음.
     - 검색어 비움·컬렉션 `'all'` 복귀·필터 초기화·시험 전환 시 `filterCollapsedParts.clear()`로 기존 펼침 상태를 100% 원상 복구.
     - 파트 토글 재렌더링 직후 `els.main.querySelector('[data-toggle-part=...]')?.focus()`로 키보드 포커스 복귀 및 `:focus-visible` 외곽선 스타일 추가.
  2. **서식 기호 잔존 차단 및 회귀 테스트 (`app/js/concepts.js`, `app/js/app.js`, `tests/test_app_logic.mjs`):**
     - ATX 소제목 정규식을 `/^#{1,6}\s+(.+?)(?:\s+#{1,6})?$/`로 보강해 `### 제목 ###` 끝 기호 완전 제거.
     - `normalizeMultilineBold()` 추가: 빈 줄·소제목·목록을 침범하지 않는 범위에서 여러 줄에 걸친 `**강조**`를 줄별로 변환해 `**` 잔존 차단 (HTML 선이스케이프 유지).
     - `renderConceptInlineHtml()` 신설 및 `openConcept.examPoint`에 적용: 내부 주석(`<!-- ... -->`)·앞뒤 `#`·`**강조**`·XSS 이스케이프 처리.
  3. **360px 긴 무공백 제목·번호 항목 넘침 방어 (`app/styles/main.css`):**
     - `.part-accordion-title`, `.concept-chapter-header`, `.theory-prose`, `.theory-subheading`, `.theory-para`, `.theory-list li`, `.theory-num-item > span:last-child`에 `min-width: 0; overflow-wrap: anywhere; word-break: break-word;` 적용.
- **재검증 결과 (전 항목 PASS):**
  - `node --check` 11/11 통과 / `node --test tests/test_app_logic.mjs` **14/14 통과** (닫는 `###`·멀티라인 `**`·`examPoint` XSS·필터 중 파트 토글 후 원상 복구 회귀 테스트 2건 포함)
  - `python -m unittest discover -s tests -v` **18/18 통과**
  - Part 01 6개념 `body`·`pitfalls`·`exam_point` 전수 검사: `<!--`/`###`/`**`/`KH-P01` 잔존 **0건**
  - Headless Edge 360px 실제 DOM 측정: 초장문 무공백 파트 제목·챕터 제목·번호 항목 `secOverflow=false` (`334/334px`), `numOverflow=false`, 키보드 포커스 확인
  - `app/js/guard.js` 변경 **0건**, 외부 CDN **0건**
- **재생성 Diff 인덱스 (`docs/ui_v132.diff`, 총 689줄 — `allowed_files` 2개만 열람):**
  - `L1–L273`: `app/js/app.js`
  - `L274–L414`: `app/js/concepts.js`
  - `L415–L424`: `app/js/constants.js`
  - `L425–L596`: `app/styles/main.css`
  - `L597–L607`: `app/sw.js`
  - `L608–L689`: `tests/test_app_logic.mjs`
- **Codex 재감사 요청:** 위 2건 해소 여부 및 360px/포커스 변경분만 한정 재감사 후 이상 없으면 `next_agent: user`, `status: READY_FOR_USER`로 갱신해 주세요.
## 11. UI v1.3.2 변경분 재감사 — NEEDS_FIX

- Diff L327–340, L630–664. `normalizeMultilineBold`가 인접한 두 줄의 독립 강조를 잘못 연결한다. `**부여**의 제천 행사는\n영고이고 **고구려**는 동맹이다.`에서 첫 닫힘과 다음 열림을 한 쌍으로 오인해 ‘고구려’ 대신 ‘영고이고’를 강조하고 양쪽에 `**`가 남는다. 여닫는 기호를 앞에서부터 순서대로 짝짓고, 이 입력에서 부여·고구려만 강조되고 기호가 남지 않는 회귀 테스트를 추가한다.

---

## 12. UI v1.3.2 잔여 결함 1건(`normalizeMultilineBold`) 수정 및 재검증 (`Antigravity / Gemini` → `READY_FOR_CODEX_CODE`)

- **수정 내용 (`app/js/concepts.js` — `docs/ui_v132.diff` L327–L382):**
  - 정규식 교차 매칭을 제거하고, 빈 줄·소제목·목록 경계(`RE_STRUCTURAL_LINE`)로 분리한 문단 블록 내에서 `**` 토큰을 앞에서부터 순서대로 `(open, close)` 짝짓는 `normalizeBoldBlock()` 순차 스캐너로 교체.
  - 단일 줄 `**부여**`, `**고구려**`는 그대로 유지되고, 실제 줄바꿈이 포함된 쌍만 줄별 `**...**`로 분리되어 인접 두 줄의 독립 강조 오결합 및 `**` 잔존 원천 차단.
- **회귀 테스트 추가 (`tests/test_app_logic.mjs` — `docs/ui_v132.diff` L711–L726):**
  - 재현 입력(`**부여**의 제천 행사는\n영고이고 **고구려**는 동맹이다.`)에서 `부여`·`고구려`만 강조, `영고이고` 비강조, `**` 잔존 0건 확인.
  - 동일 문단 내 단일 강조 + 멀티라인 강조 + 단일 강조 혼합 입력 회귀 테스트 추가.
- **검증 결과:** `node --check` 11/11 통과, `node --test tests/test_app_logic.mjs` **14/14 통과**, `python -m unittest` **18/18 통과**.
- **Codex 한정 재감사 구간 (`docs/ui_v132.diff`, 총 750줄):** `L327–L382`(`normalizeBoldBlock`/`normalizeMultilineBold`) 및 `L711–L726`(회귀 테스트)만 확인 후 이상 없으면 `next_agent: user`, `status: READY_FOR_USER`로 갱신해 주세요.
## 13. UI v1.3.2 강조 처리 한정 재감사 — PASS

지정 Diff 구간 정적 검토 결과, 인접 독립 강조와 단일·멀티라인 혼합 강조 모두 여닫는 순서가 유지된다. 두 회귀 테스트에서 강조 대상과 기호 잔존 여부를 검사한다. 해당 결함 해소.
