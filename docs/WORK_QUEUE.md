# 합격노트(StudyNote) 문제은행 자동 구축 작업 큐 (WORK_QUEUE)

> **최종 업데이트:** 2026-12-27 (한국 시간)
> **큐 상태:** **`PAUSED` (일시 중지)** — Track A(2027 한국사 심화 기준·목차·3종 팩·UI 시안 개편) 및 Track B(단원 기본서 + 연계 문제 순환 파이프라인) 전환에 따라 잔여 단독 문제은행 큐(`kh_batch_04`~`kbs_batch_05`)는 `PAUSED` 처리됨. 기존 완료 3배치(`kh_batch_01`~`03`, 30문항)와 시범 10문항(`kh_draft.json`, 총 40문항)은 원형 보존.
> **자동 실행 스케줄:** 기존 6시간/30분 주기 단독 큐 자동 실행은 중지 완료(서버 재시작 시 해제됨, 재등록 금지).
> **가스기사 실기(`gas-practical`):** `AGENTS.md`·`PRD.md` 규칙에 따라 2027 출제기준 원문 확인 전까지 보류

---

## 1. 무인 자동 실행 필수 규칙 (매 실행마다 준수)

1. **작업 범위:** 아래 큐에서 상태가 `[ ] 대기`인 **가장 앞 배치 1개(10문항)**만 처리하고 종료한다. (할당량 보호 및 중복 방지)
2. **중복 금지:** 기존 `data/pilot/kh_draft.json` 및 완료된 `data/batches/*.json`의 문항 ID, `similarity_group_id`, 핵심 소재와 중복되지 않게 작성한다.
3. **정확성·승인 경계 엄수 (`AGENTS.md` §2, `PRD.md` §7.2):**
   - AI가 `status: "verified"`, `human_checked: true`, `source_verified_by_human: true`, `fact_check_level: "confirmed"`를 **절대 임의 설정하지 않는다**.
   - 자동 완료 상태는 **`status: "needs_review"`**까지만 기록한다 (`approved_at: null`, `fact_check_level: "search_summary_only"`, `reviewer_ai: null`, `blind_review_done: false` — 타 모델(Codex) 최종 교차 검증 및 사용자 원문 대조 대기).
   - 원문 페이지가 미확인인 경우 `references[].section_or_page`에 `"원문 대조 확인 필요"`를 명시한다.
4. **표준 4단계 자동 파이프라인:**
   - **① 초안 작성:** `schema/question.schema.json` (v1.0.0) 규격에 맞춰 `data/batches/<batch_id>.json` 작성 (UTF-8).
   - **② 기계 검증 및 블라인드 추출:**
     ```powershell
     python tools/validate_bank.py data/batches/<batch_id>.json --blind-out data/batches/<batch_id>_blind.json --check-date <오늘날짜_YYYY-MM-DD>
     ```
     - `ERROR 0건` 확인 필수 (유사도 경고 발생 시 문항 수정).
   - **③ Codex 새 대화창 독립 블라인드 교차 검증:**
     - `orca agent launch --agent codex --surface chat --prompt "..." --json`으로 **Codex의 새로운 대화창**을 열어 정답·해설이 제거된 `data/batches/<batch_id>_blind.json` 파일 경로만 단독 전달한다(초안/정답 파일 열람 절대 금지).
     - Codex 새 대화창이 독립 풀이·보기별 판정·결함 플래그(`이상없음`/`중의적표현`/`복수정답`/`무정답`/`조건누락`/`사실오류`)를 `data/batches/<batch_id>_blind_result.json`에 저장하고 `orca orchestration send --to orca_session_id:69af8995-8896-4c8c-a882-53fc8b6d24ff --type handoff`로 완료를 통지하면 대조를 진행한다. *(Chat 실행 실패 시 `codex exec -s read-only --ephemeral --no-read-memories` 폴백)*
     - 정답 불일치나 결함이 지적된 문항은 즉시 `revision: 2`로 보정하고 `--only-ids`로 단독 재추출해 **새 Codex 대화창**에서 재블라인드 검증을 마친다. (해결 불가 시 `status: "needs_fix"` 유지)
     - Codex 독립 블라인드 검증 통과 시 `reviewer_ai: "chatgpt"`, `blind_review_done: true`를 기록하되, 사용자 공식 원문 대조 전이므로 `status: "needs_review"`, `human_checked: false`, `source_verified_by_human: false`, `approved_at: null`을 엄수한다.
   - **④ 대조 리포트 및 상태 갱신:**
     - `data/batches/<batch_id>_compare_report.md` 작성 (대조표, 수정 내역, 사용자가 돌아와 확인할 공식 원문 체크리스트 포함).
     - `python tools/validate_bank.py data/batches/<batch_id>.json --check-date <오늘날짜>` 재실행으로 최종 `ERROR 0건 / WARNING 0건` 확인.
     - 이 문서(`docs/WORK_QUEUE.md`)의 해당 배치를 `[x] 완료`로 변경하고 실행 로그와 `docs/PROJECT_STATE.md`의 `needs_review` 누계를 갱신한다.

---

## 2. 배치 작업 큐 (1회 실행당 1배치 = 10문항)

> 참고: 기존 시범 10문항(`data/pilot/kh_draft.json`, `H-000001`~`H-000010`)은 별도 보존됨.

| 순서 | 상태 | 배치 ID | 시험 | 문항 ID 범위 | 구성 및 중점 주제 | 산출물 경로 |
| :---: | :---: | :--- | :--- | :--- | :--- | :--- |
| 1 | [x] 완료 | `kh_batch_01` | 한국사 심화 | `H-000011`~`H-000020` | **고대·남북국 시대 집중** (선사·고조선·여러 나라·삼국·가야·통일신라·발해 / 시대추론 4 · 사료해석 4 · 비교 2) | `data/batches/kh_batch_01.json` |
| 2 | [x] 완료 | `kh_batch_02` | 한국사 심화 | `H-000021`~`H-000030` | **고려 시대 집중** (태조~성종·문벌·무신·대몽항쟁·경제·불교·문화 / 시대추론 4 · 사료해석 4 · 비교 2) | `data/batches/kh_batch_02.json` |
| 3 | [x] 완료 | `kh_batch_03` | 한국사 심화 | `H-000031`~`H-000040` | **조선 전기·후기 집중** (통치체제·사림·양난·탕평·세도·실학·서민문화 / 시대추론 4 · 사료해석 4 · 비교 2) | `data/batches/kh_batch_03.json` |
| 4 | PAUSED | `kh_batch_04` | 한국사 심화 | `H-000041`~`H-000050` | **개항기·일제강점기·현대사** (강화도조약~국권피탈·민족운동·광복~민주화 / 시대추론 4 · 사료해석 4 · 비교 2) — *Track B 단원 연계 체계로 이관 대기* | `data/batches/kh_batch_04.json` |
| 5 | PAUSED | `kbs_batch_01` | KBS한국어 | `K-000001`~`K-000010` | **시범 10문항** (어휘·어문규범 5 · 읽기[공통지문 세트 포함] 3 · 쓰기/말하기 상황 2) | `data/batches/kbs_batch_01.json` |
| 6 | PAUSED | `kbs_batch_02` | KBS한국어 | `K-000011`~`K-000020` | **규범·어법 확장** (한글 맞춤법·표준어·외래어·로마자 5 · 읽기 3 · 쓰기/말하기 2) | `data/batches/kbs_batch_02.json` |
| 7 | PAUSED | `kbs_batch_03` | KBS한국어 | `K-000021`~`K-000030` | **어휘·국어문화 확장** (고유어·속담·한자성어·국어사/창안 5 · 읽기 3 · 쓰기/말하기 2) | `data/batches/kbs_batch_03.json` |
| 8 | PAUSED | `kh_batch_05` | 한국사 심화 | `H-000051`~`H-000060` | **현대사 집중 보강** (광복·정부수립·6·25·4·19~6월민주항쟁·경제개발·통일정책) | `data/batches/kh_batch_05.json` |
| 9 | PAUSED | `kbs_batch_04` | KBS한국어 | `K-000031`~`K-000040` | **어법·문장 다듬기·독해 확장** (문장 호응·피동/사동·비문학 읽기·고쳐쓰기) | `data/batches/kbs_batch_04.json` |
| 10 | PAUSED | `kh_batch_06` | 한국사 심화 | `H-000061`~`H-000070` | **전 시대 문화유산·경제·사회사 통사** (불교·유학·과학기술·조세/토지·신분 변화) | `data/batches/kh_batch_06.json` |
| 11 | PAUSED | `kbs_batch_05` | KBS한국어 | `K-000041`~`K-000050` | **실전 혼합 10문항** (KBS한국어 50문항 후보 달성) | `data/batches/kbs_batch_05.json` |

---

## 3. 자동 실행 로그

| 실행 시각 (KST) | 배치 ID | 문항 수 | `validate_bank.py` | 독립 블라인드 결과 | 수정/보류 건수 | 비고 |
| :--- | :--- | :---: | :--- | :--- | :---: | :--- |
| 2026-12-23 23:02 | `kh_batch_01` | 10 (`H-000011`~`H-000020`) | ERROR 0 / WARNING 0 | 10/10 정답 일치 (`H-000017` rev.2 수정·재검증 통과) | 수정 1 / 보류 0 | `needs_review` 10건 적재 완료 |
| 2026-12-24 00:46 | `kh_batch_02` | 10 (`H-000021`~`H-000030`) | ERROR 0 / WARNING 0 | 10/10 정답 일치 (전 문항 `이상없음`) | 수정 0 / 보류 0 | `needs_review` 10건 적재 완료 (누계 20건) |
| 2026-12-24 16:43 | `kh_batch_03` | 10 (`H-000031`~`H-000040`) | ERROR 0 / WARNING 0 | Codex 새 대화창 10/10 일치 (3건 rev.2 수정·새 Codex 창 재검증 통과) | 수정 3 / 보류 0 | `needs_review` 10건 적재 완료 (누계 30건, Codex 교차 검증 완료) |
