# 합격노트(StudyNote) GitHub Pages 배포 가이드 (`app/` 전용)

이 문서는 **저작권이 없는 앱 본체(`app/` 폴더)만** 무료 HTTPS 주소(GitHub Pages)로 배포하고, 개인 문제팩(`.studynote.zip`)·원자료·백업 파일은 절대 공개 저장소에 올리지 않는 안전한 운영 절차를 정리합니다.

---

## 1. 배포 전 필수 안전 점검 (개인 자료 유출 차단)

`.gitignore`에 아래 항목이 이미 차단 등록되어 있습니다.
* 개인·시범 문제은행 원본: `data/`, `packs/`, `*.studynote.zip`, `tombstones.json`
* 저작권 원자료·비공개 자료: `raw-materials/`, `private/`, `personal/`, `.env*`
* 개인 학습 백업·로컬 DB: `studynote-backup-*.json`, `backups/`, `user-data/`, `local-data/`, `*.db`, `*.sqlite*`
* 빌드 산출물: `dist/`

### 커밋·푸시 전 반드시 실행할 확인 명령 (Windows PowerShell 5.1)
```powershell
Set-Location "C:\Users\roske\orca\projects\Home\study-note"
git status
```
* 목록에 **`data/`**, **`dist/`**, **`*.studynote.zip`**, **`studynote-backup-*.json`**, **`raw-materials/`**가 단 1개도 보이지 않는지 확인합니다.
* 이미 추적된 파일 전체 점검:
```powershell
git ls-files
```

> **공개 범위 유의:** GitHub Free의 공개 저장소(Public)를 사용하면 저장소 코드가 공개되며 Pages 방문 시 접속 IP가 기록될 수 있습니다. 공개를 원하지 않는 경우 외부 배포 대신 로컬 PC 서버 또는 별도 로컬 Android 패키징 방식을 검토하세요.

---

## 2. `app/` 폴더만 GitHub Pages로 배포하는 방법 (권장: GitHub Actions)

저장소 루트가 아니라 **`app/` 폴더만** 정적 웹 사이트로 게시하면 `docs/`, `tools/`, `tests/`, `schema/` 등은 웹 URL에 노출되지 않습니다.

### 1단계: GitHub 저장소 생성 및 첫 푸시
1. GitHub에서 새 저장소(예: `study-note`)를 생성합니다.
2. Windows PowerShell에서 초기 커밋 및 원격 연결:
```powershell
Set-Location "C:\Users\roske\orca\projects\Home\study-note"
git init
git status
git add .
git commit -m "feat: 합격노트 MVP 앱 및 검증 도구 초기 커밋"
git branch -M main
git remote add origin https://github.com/<본인아이디>/study-note.git
git push -u origin main
```

### 2단계: `app/` 전용 GitHub Pages 워크플로 추가
저장소 안에 `.github/workflows/deploy-pages.yml` 파일을 아래 내용으로 추가하고 푸시합니다.

```yaml
name: Deploy StudyNote app/ to GitHub Pages

on:
  push:
    branches: ["main"]
    paths:
      - "app/**"
      - ".github/workflows/deploy-pages.yml"
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Setup Pages
        uses: actions/configure-pages@v5
      - name: Upload app/ artifact ONLY
        uses: actions/upload-pages-artifact@v3
        with:
          path: "./app"
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
```

### 3단계: GitHub Pages 설정 켜기
1. GitHub 저장소 상단 **Settings** → 왼쪽 메뉴 **Pages** 이동
2. **Build and deployment → Source**를 **`GitHub Actions`**로 선택
3. Actions 실행이 끝나면 배포된 HTTPS 주소(`https://<본인아이디>.github.io/study-note/`)로 접속 확인

*(선택 사항)* 오프라인 KaTeX·JSZip 정식 번들을 함께 배포하려면 [app/vendor/README.md](../app/vendor/README.md) 안내대로 `app/vendor/`에 파일을 배치한 뒤 커밋·푸시합니다.

---

## 3. Android 스마트폰 설치 및 문제팩 불러오기

1. **PWA 설치:** Android Chrome에서 배포된 HTTPS 주소 접속 → 우측 상단 메뉴(`⋮`) → **홈 화면에 추가** → **설치**
2. **오프라인 준비 확인:** 앱 상단 배지가 **`오프라인 준비됨`**으로 바뀌는지 확인한 뒤, 앱을 완전히 닫고 **비행기 모드**에서 다시 열어 정상 실행되는지 점검합니다.
3. **문제팩 전달 (공개 저장소 경유 금지):**
   * PC의 `dist\packs\kh-advanced-pilot-10-0.1.0.studynote.zip`을 USB 케이블(또는 개인 전용 저장소)로 스마트폰 `Download` 폴더에 복사합니다.
   * 스마트폰 앱 → **통계·관리** → **[문제팩(.zip) 불러오기]**로 설치합니다.
4. **백업 복구 후 PC 중지 목록 대조:**
   * 새 기기에 백업 JSON을 복구하면 안전을 위해 출제가 잠기고 열람만 허용됩니다.
   * PC의 최신 `dist\packs\tombstones.json`(또는 최신 `.studynote.zip` 문제팩)을 스마트폰으로 옮겨 **통계·관리 → [PC 중지목록 대조]**로 확인하면 잠금이 해제됩니다.

---

## 4. 문제팩 갱신 루틴 (PC 작업)

```powershell
Set-Location "C:\Users\roske\orca\projects\Home\study-note"
python tools/validate_bank.py data/pilot/kh_draft.json
python tools/build_pack.py data/pilot/kh_draft.json --tombstones-out dist/packs/tombstones.json
```
* 앱 코드를 수정하지 않아도 새로 빌드된 `.studynote.zip`만 스마트폰에서 다시 불러오면 기존 학습 기록을 유지한 채 문항이 업데이트됩니다.
