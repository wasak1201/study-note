import { escapeHtml } from "./constants.js";

let katexLoadAttempted = false;
let katexReady = false;

/**
 * Loads local offline KaTeX ONLY if CSS, core font, AND JS are all available locally.
 * If any piece is missing (e.g., JS present without CSS or fonts), stays in built-in fallback mode
 * so formulas never render broken (MVP_CODE_AUDIT Minor #13).
 */
export async function initOfflineKatex() {
  if (katexLoadAttempted) return katexReady;
  katexLoadAttempted = true;

  if (typeof window === "undefined" || typeof fetch !== "function") {
    katexReady = false;
    return false;
  }

  // 1. Verify CSS & core font exist locally before enabling KaTeX
  try {
    const [cssRes, fontRes] = await Promise.all([
      fetch("./vendor/katex/katex.min.css"),
      fetch("./vendor/katex/fonts/KaTeX_Main-Regular.woff2"),
    ]);
    if (!cssRes.ok || !fontRes.ok) {
      katexReady = false;
      return false;
    }
  } catch {
    katexReady = false;
    return false;
  }

  // 2. Attach stylesheet and wait for load
  const cssLoaded = await new Promise((resolve) => {
    const existing = document.querySelector('link[href="./vendor/katex/katex.min.css"]');
    if (existing) return resolve(true);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "./vendor/katex/katex.min.css";
    link.onload = () => resolve(true);
    link.onerror = () => resolve(false);
    document.head.appendChild(link);
  });
  if (!cssLoaded) {
    katexReady = false;
    return false;
  }

  // 3. Load JS if not already present
  if (window.katex) {
    katexReady = true;
    return true;
  }

  const jsLoaded = await new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "./vendor/katex/katex.min.js";
    script.onload = () => resolve(Boolean(window.katex));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });

  katexReady = cssLoaded && jsLoaded && Boolean(window.katex);
  return katexReady;
}

export function isKatexLoaded() {
  return katexReady && typeof window !== "undefined" && Boolean(window.katex);
}

function renderFallbackFractionHtml(latex, fallbackText) {
  let expr = escapeHtml(latex || fallbackText || "");
  expr = expr
    .replace(/\\times/g, "×")
    .replace(/\\cdot/g, "·")
    .replace(/\\div/g, "÷")
    .replace(/\\text\{([^}]*)\}/g, "$1");

  const fracPattern = /\\frac\{([^{}]+)\}\{([^{}]+)\}/g;
  let prev;
  do {
    prev = expr;
    expr = expr.replace(
      fracPattern,
      '<span class="math-frac"><span class="math-num">$1</span><span class="math-den">$2</span></span>'
    );
  } while (expr !== prev);

  return (
    `<div class="math-fallback-expr">${expr}</div>` +
    (fallbackText
      ? `<div class="muted" style="font-size:0.78rem;margin-top:4px;">괄호식: ${escapeHtml(fallbackText)}</div>`
      : "")
  );
}

export function renderMathBlockHtml(block) {
  if (!block || typeof block !== "object") return "";
  const labelHtml = block.label ? `<div class="math-label">${escapeHtml(block.label)}</div>` : "";
  const latex = block.latex || "";
  const fallback = block.fallback_text || latex;
  const displayMode = block.display_mode !== false;

  if (isKatexLoaded()) {
    try {
      const rendered = window.katex.renderToString(latex, {
        displayMode,
        throwOnError: true,
      });
      return `<div class="math-box">${labelHtml}${rendered}</div>`;
    } catch {
      // Fall back safely to stacked fraction / parenthesized expression
    }
  }

  return `<div class="math-box">${labelHtml}${renderFallbackFractionHtml(latex, fallback)}</div>`;
}
