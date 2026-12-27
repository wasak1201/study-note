# 합격노트(StudyNote) 순차 인계 상태 (HANDOFF)

```yaml
current_step: Track B-3 (Part 01 v1.0.1 + App v1.3.1 Ready)
next_agent: user
status: READY_FOR_USER
codex_review_session: orca_session_id:e5f7db4b-f4d7-4383-9a7f-48bbfb6eae41
updated_at: 2026-12-27T16:18:00+09:00
allowed_files:
  - docs/HANDOFF.md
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
