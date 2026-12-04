import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const MAX_REPO_BINARY_BYTES = 32 * 1024 * 1024;
export const MAX_EXPLICIT_BINARY_BYTES = 768 * 1024 * 1024;
const MAX_GZIP_OUTPUT_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 16 * 1024 * 1024;
const CHUNK_OVERLAP_BYTES = 1024;
const MIN_PRINTABLE_RUN = 5;

export const KNOWN_BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".ico",
  ".woff2",
  ".mp4",
  ".webm",
  ".heic",
  ".gz",
  ".exe",
  ".dll",
  ".node",
]);

const HEIC_BRANDS = new Set(["heic", "heix", "mif1", "msf1"]);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export function isKnownBinaryExtension(pathname) {
  return KNOWN_BINARY_EXTENSIONS.has(path.extname(pathname).toLowerCase());
}

function hasPrefix(buffer, expected) {
  if (buffer.length < expected.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (buffer[index] !== expected[index]) return false;
  }
  return true;
}

export function validateBinaryHeader(ext, header) {
  switch (ext) {
    case ".png":
      return hasPrefix(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case ".jpg":
    case ".jpeg":
      return hasPrefix(header, [0xff, 0xd8, 0xff]);
    case ".ico":
      return hasPrefix(header, [0x00, 0x00, 0x01, 0x00]) || hasPrefix(header, [0x00, 0x00, 0x02, 0x00]);
    case ".woff2":
      return hasPrefix(header, [0x77, 0x4f, 0x46, 0x32]);
    case ".mp4":
      return header.length >= 12 && header.subarray(4, 8).toString("ascii") === "ftyp";
    case ".webm":
      return hasPrefix(header, [0x1a, 0x45, 0xdf, 0xa3]);
    case ".heic": {
      if (header.length < 12 || header.subarray(4, 8).toString("ascii") !== "ftyp") {
        return false;
      }
      const majorBrand = header.subarray(8, 12).toString("ascii");
      if (HEIC_BRANDS.has(majorBrand)) return true;
      const limit = Math.min(header.length - (header.length % 4), 128);
      for (let offset = 16; offset + 4 <= limit; offset += 4) {
        if (HEIC_BRANDS.has(header.subarray(offset, offset + 4).toString("ascii"))) {
          return true;
        }
      }
      return false;
    }
    case ".gz":
      return hasPrefix(header, [0x1f, 0x8b]);
    case ".exe":
    case ".dll":
    case ".node": {
      if (header.length < 64 || header[0] !== 0x4d || header[1] !== 0x5a) {
        return false;
      }
      const peOffset = header.readUInt32LE(0x3c);
      if (peOffset < 0x40 || peOffset + 4 > header.length) {
        return false;
      }
      return (
        header[peOffset] === 0x50 &&
        header[peOffset + 1] === 0x45 &&
        header[peOffset + 2] === 0x00 &&
        header[peOffset + 3] === 0x00
      );
    }
    default:
      return false;
  }
}

export function extractPrintableStrings(bytes) {
  const segments = [];

  let asciiStart = -1;
  for (let index = 0; index <= bytes.length; index += 1) {
    const byte = index < bytes.length ? bytes[index] : -1;
    const printable = byte >= 0x20 && byte <= 0x7e;
    if (printable) {
      if (asciiStart === -1) asciiStart = index;
    } else if (asciiStart !== -1) {
      if (index - asciiStart >= MIN_PRINTABLE_RUN) {
        segments.push(bytes.subarray(asciiStart, index).toString("latin1"));
      }
      asciiStart = -1;
    }
  }

  for (const parity of [0, 1]) {
    let chars = [];
    for (let index = parity; index + 1 < bytes.length; index += 2) {
      const lo = bytes[index];
      const hi = bytes[index + 1];
      if (lo >= 0x20 && lo <= 0x7e && hi === 0x00) {
        chars.push(lo);
      } else {
        if (chars.length >= MIN_PRINTABLE_RUN) {
          segments.push(Buffer.from(chars).toString("ascii"));
        }
        if (chars.length > 0) chars = [];
      }
    }
    if (chars.length >= MIN_PRINTABLE_RUN) {
      segments.push(Buffer.from(chars).toString("ascii"));
    }
  }

  return segments.join("\n");
}

function decodeGzipBuffer(bytes) {
  let decompressed;
  try {
    decompressed = zlib.gunzipSync(bytes, { maxOutputLength: MAX_GZIP_OUTPUT_BYTES });
  } catch {
    return { supported: false, gapCode: "BINARY_INVALID_GZIP", text: "" };
  }
  if (!decompressed.includes(0)) {
    try {
      return { supported: true, gapCode: null, text: strictUtf8.decode(decompressed) };
    } catch {
      // Fallback to printable strings for non-UTF-8 binary archives compressed with gzip.
    }
  }
  return { supported: true, gapCode: null, text: extractPrintableStrings(decompressed) };
}

export function inspectBinaryBuffer(pathname, bytes) {
  const ext = path.extname(pathname).toLowerCase();
  if (!KNOWN_BINARY_EXTENSIONS.has(ext)) {
    return { supported: false, gapCode: "BINARY_SKIPPED", text: "" };
  }
  if (!validateBinaryHeader(ext, bytes)) {
    return { supported: false, gapCode: "BINARY_INVALID_HEADER", text: "" };
  }
  if (ext === ".gz") {
    return decodeGzipBuffer(bytes);
  }
  return { supported: true, gapCode: null, text: extractPrintableStrings(bytes) };
}

export function inspectBinaryFile(absolutePath, pathname, stat, options = {}, onTextChunk) {
  const ext = path.extname(pathname).toLowerCase();
  if (!KNOWN_BINARY_EXTENSIONS.has(ext)) {
    return { handled: false, gapCode: null };
  }
  const maxBytes = options.explicitlyRequested ? MAX_EXPLICIT_BINARY_BYTES : MAX_REPO_BINARY_BYTES;
  if (stat.size > maxBytes) {
    return { handled: true, gapCode: "OVERSIZED_SKIPPED" };
  }

  if (ext === ".gz" || stat.size <= CHUNK_BYTES) {
    const buffer = fs.readFileSync(absolutePath);
    const result = inspectBinaryBuffer(pathname, buffer);
    if (!result.supported) {
      return { handled: true, gapCode: result.gapCode };
    }
    if (result.text) onTextChunk(result.text);
    return { handled: true, gapCode: null };
  }

  const fd = fs.openSync(absolutePath, "r");
  try {
    const headerSize = Math.min(stat.size, 4096);
    const header = Buffer.allocUnsafe(headerSize);
    fs.readSync(fd, header, 0, headerSize, 0);
    let headerValid;
    if (ext === ".exe" || ext === ".dll" || ext === ".node") {
      if (header.length < 64 || header[0] !== 0x4d || header[1] !== 0x5a) {
        headerValid = false;
      } else {
        const peOffset = header.readUInt32LE(0x3c);
        if (peOffset < 0x40 || peOffset + 4 > stat.size) {
          headerValid = false;
        } else if (peOffset + 4 <= headerSize) {
          headerValid = validateBinaryHeader(ext, header);
        } else {
          const peSig = Buffer.allocUnsafe(4);
          const peRead = fs.readSync(fd, peSig, 0, 4, peOffset);
          headerValid =
            peRead === 4 &&
            peSig[0] === 0x50 &&
            peSig[1] === 0x45 &&
            peSig[2] === 0x00 &&
            peSig[3] === 0x00;
        }
      }
    } else {
      headerValid = validateBinaryHeader(ext, header);
    }
    if (!headerValid) {
      return { handled: true, gapCode: "BINARY_INVALID_HEADER" };
    }

    const chunkBuffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let offset = 0;
    while (offset < stat.size) {
      const length = Math.min(CHUNK_BYTES, stat.size - offset);
      const bytesRead = fs.readSync(fd, chunkBuffer, 0, length, offset);
      if (bytesRead <= 0) break;
      const slice = chunkBuffer.subarray(0, bytesRead);
      const text = extractPrintableStrings(slice);
      if (text) onTextChunk(text);
      if (offset + bytesRead >= stat.size) break;
      offset += Math.max(1, bytesRead - CHUNK_OVERLAP_BYTES);
    }
    return { handled: true, gapCode: null };
  } finally {
    fs.closeSync(fd);
  }
}
