# 오프라인 로컬 라이브러리 배치 안내 (`app/vendor/`)

합격노트(StudyNote)는 **외부 CDN을 전혀 사용하지 않습니다.**
기본 상태에서도 내장 오프라인 폴백(표준 ZIP 해제기 + 세로 분수 HTML 수식 렌더러)으로 동작하며, 아래 공식 오프라인 번들을 `app/vendor/`에 배치하면 자동으로 **KaTeX 정식 수식 렌더링**과 **JSZip**이 활성화됩니다.

---

## 1. KaTeX (오프라인 수식 렌더링 — 권장)

* **공식 배포 페이지:** https://github.com/KaTeX/KaTeX/releases (최신 릴리스 `katex.zip` 또는 `katex.tar.gz`)
* **배치 위치:** 압축 해제 후 아래 파일들을 `app/vendor/katex/` 폴더에 배치

```text
app/vendor/katex/
├── katex.min.css
├── katex.min.js
└── fonts/
    ├── KaTeX_Main-Regular.woff2
    ├── KaTeX_Math-Italic.woff2
    └── (기타 *.woff2 파일 전체)
```

* 배치 후 `app/index.html`에서 자동으로 로컬 `vendor/katex/katex.min.css`와 `vendor/katex/katex.min.js`를 감지해 사용합니다. (`app/sw.js`의 캐시 목록에도 필요 시 `woff2` 폰트 파일을 추가하거나, 첫 온라인 접속 시 자동 캐싱됩니다.)

---

## 2. JSZip (선택 — 내장 오프라인 ZIP 해제기 우선 동작)

* **공식 배포 페이지:** https://github.com/Stuk/jszip/releases (`dist/jszip.min.js`)
* **배치 위치:**

```text
app/vendor/jszip.min.js
```

* `jszip.min.js`가 없어도 Chrome / Edge / Android Chrome의 브라우저 표준 `DecompressionStream('deflate-raw')`를 활용한 내장 ZIP 파서(`app/js/zip_reader.js`)가 `.studynote.zip`을 오프라인으로 즉시 해제합니다.
