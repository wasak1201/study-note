/**
 * Offline ZIP reader for .studynote.zip packs.
 * 1) Uses local window.JSZip if placed in app/vendor/jszip.min.js.
 * 2) Otherwise uses built-in zero-dependency ZIP parser supporting STORE(0)
 *    and DEFLATE(8) via standard browser DecompressionStream('deflate-raw').
 */

async function loadOptionalVendorJsZip() {
  if (typeof window !== "undefined" && window.JSZip) {
    return window.JSZip;
  }
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "./vendor/jszip.min.js";
    script.onload = () => resolve(window.JSZip || null);
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
}

async function inflateRawBytes(compressedBytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error(
      "이 브라우저는 DecompressionStream을 지원하지 않습니다. app/vendor/jszip.min.js를 배치해 주세요."
    );
  }
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

function normalizeZipPath(rawName) {
  return String(rawName || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");
}

async function parseZipNative(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minEocd = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("올바른 ZIP 파일이 아닙니다 (EOCD 시그니처 누락).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8");

  const files = new Map();
  let ptr = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error("ZIP 중앙 디렉터리 형식이 손상되었습니다.");
    }
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const rawName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    const name = normalizeZipPath(rawName);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!name || name.endsWith("/")) continue;

    // Read Local File Header
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`ZIP 로컬 헤더 손상: ${name}`);
    }
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let outBytes;
    if (method === 0) {
      outBytes = rawSlice.slice();
    } else if (method === 8) {
      outBytes = await inflateRawBytes(rawSlice);
    } else {
      throw new Error(`지원하지 않는 ZIP 압축 방식(${method}): ${name}`);
    }
    files.set(name, outBytes);
  }

  return files;
}

export async function readZipFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const JSZipLib = await loadOptionalVendorJsZip();
  const decoder = new TextDecoder("utf-8");

  if (JSZipLib) {
    const zip = await JSZipLib.loadAsync(arrayBuffer);
    const files = new Map();
    for (const [rawName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const name = normalizeZipPath(rawName);
      if (!name) continue;
      const u8 = await entry.async("uint8array");
      files.set(name, u8);
    }
    return {
      engine: "JSZip (local vendor)",
      files,
      getText(name) {
        const u8 = files.get(name);
        return u8 ? decoder.decode(u8) : null;
      },
      getBytes(name) {
        return files.get(name) || null;
      },
    };
  }

  const files = await parseZipNative(arrayBuffer);
  return {
    engine: "Native Offline ZIP (DecompressionStream)",
    files,
    getText(name) {
      const u8 = files.get(name);
      return u8 ? decoder.decode(u8) : null;
    },
    getBytes(name) {
      return files.get(name) || null;
    },
  };
}
