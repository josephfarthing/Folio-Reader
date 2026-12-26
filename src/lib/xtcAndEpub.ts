import JSZip from 'jszip';
import { deflate, inflate } from 'pako';
import type { BookImage, Chapter, Footnote, ParsedBook } from '../types';
import { parseMetadataOpfXml } from './calibreMetadata';
import { extractOpfCoverHref } from './folioV11';

export const XTC_SCREEN_W = 400;
export const XTC_PAGE_H = 224;
export const XTC_ROW_BYTES = 50;
export const XTC_PAGE_BYTES = XTC_ROW_BYTES * XTC_PAGE_H; // 11,200 bytes
export const EPUB_PDB_VERSION = 5;

export const MAX_BOOK_IMAGES = 64;
export const MAX_IMAGE_OUT_W = 348;
export const MAX_IMAGE_OUT_H = 184;
export const MAX_IMAGE_ARENA_BYTES = 384 * 1024;
export const COVER_OUT_W = 80;
export const COVER_OUT_H = 114;

const INLINE_ITALIC_ON = '\u0002';
const INLINE_ITALIC_OFF = '\u0003';
const INLINE_BOLD_ON = '\u0004';
const INLINE_BOLD_OFF = '\u0005';
const INLINE_IMAGE_PREFIX = '\u0006IMG:';

export interface XtcFrameMetrics {
  rawBytes: number;
  compressedBytes: number;
  compressionRatioPct: number;
  estimatedPages: number;
  estimatedXtc2TotalKB: number;
  estimatedXtc1TotalKB: number;
}

/**
 * Packs a 400x224 RGBA ImageData buffer into Playdate 1-bit MSB-first format
 * (1 = white, 0 = black, 50 bytes/row * 224 rows = 11,200 bytes) and thresholds
 * the preview ImageData in-place for pixel-exact 1-bit display.
 */
export function packRgbaTo1Bit(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
  mutateForPreview = true
): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(rowBytes * height);

  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const lum = rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114;
      const isWhite = lum > threshold;
      if (isWhite) {
        out[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
      }
      if (mutateForPreview) {
        const v = isWhite ? 255 : 0;
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = v;
        rgba[idx + 3] = 255;
      }
    }
  }
  return out;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const v = (b0 << 16) | ((has1 ? bytes[i + 1] : 0) << 8) | (has2 ? bytes[i + 2] : 0);
    out +=
      B64_CHARS[(v >> 18) & 63] +
      B64_CHARS[(v >> 12) & 63] +
      (has1 ? B64_CHARS[(v >> 6) & 63] : '=') +
      (has2 ? B64_CHARS[v & 63] : '=');
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '=') break;
    const val = B64_CHARS.indexOf(ch);
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function compositeGaOverWhite(gray: number, alpha: number): number {
  if (alpha >= 255) return gray;
  if (alpha <= 0) return 255;
  return Math.floor((gray * alpha + 255 * (255 - alpha) + 127) / 255);
}

/**
 * Converts 2-channel Gray+Alpha pixels to a Playdate-ready PDB v5 1-bit MSB image:
 * composites alpha over white, auto-trims pure-white margins, downscales to fit 348x184
 * with ink-preserving box averaging, chooses crisp thresholding for line art/handwriting
 * or Atkinson dithering for shaded artwork, and zlib+base64 encodes the packed rows.
 */
export function encodeGrayAlphaTo1BitBase64(
  gaPixels: Uint8Array,
  srcW: number,
  srcH: number
): BookImage | null {
  if (srcW <= 0 || srcH <= 0 || gaPixels.length < srcW * srcH * 2) return null;

  let minX = srcW;
  let minY = srcH;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < srcH; y++) {
    const rowOff = y * srcW * 2;
    for (let x = 0; x < srcW; x++) {
      const g = compositeGaOverWhite(gaPixels[rowOff + x * 2], gaPixels[rowOff + x * 2 + 1]);
      if (g < 248) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const cropX0 = Math.max(0, minX - 2);
  const cropY0 = Math.max(0, minY - 2);
  const cropX1 = Math.min(srcW - 1, maxX + 2);
  const cropY1 = Math.min(srcH - 1, maxY + 2);
  const cropW = cropX1 - cropX0 + 1;
  const cropH = cropY1 - cropY0 + 1;

  let dstW = cropW;
  let dstH = cropH;
  if (dstW > MAX_IMAGE_OUT_W || dstH > MAX_IMAGE_OUT_H) {
    if (cropW * MAX_IMAGE_OUT_H >= cropH * MAX_IMAGE_OUT_W) {
      dstW = MAX_IMAGE_OUT_W;
      dstH = Math.max(1, Math.round((cropH * MAX_IMAGE_OUT_W) / cropW));
    } else {
      dstH = MAX_IMAGE_OUT_H;
      dstW = Math.max(1, Math.round((cropW * MAX_IMAGE_OUT_H) / cropH));
    }
  }
  dstW = Math.max(1, Math.min(MAX_IMAGE_OUT_W, dstW));
  dstH = Math.max(1, Math.min(MAX_IMAGE_OUT_H, dstH));

  const totalPx = dstW * dstH;
  const scaled = new Uint8Array(totalPx);
  let extremeCount = 0;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = cropY0 + Math.floor((dy * cropH) / dstH);
    const sy1 = Math.min(cropY0 + cropH, Math.max(sy0 + 1, cropY0 + Math.floor(((dy + 1) * cropH) / dstH)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = cropX0 + Math.floor((dx * cropW) / dstW);
      const sx1 = Math.min(cropX0 + cropW, Math.max(sx0 + 1, cropX0 + Math.floor(((dx + 1) * cropW) / dstW)));

      let sum = 0;
      let cnt = 0;
      let minV = 255;
      for (let sy = sy0; sy < sy1; sy++) {
        const srow = sy * srcW * 2;
        for (let sx = sx0; sx < sx1; sx++) {
          const g = compositeGaOverWhite(gaPixels[srow + sx * 2], gaPixels[srow + sx * 2 + 1]);
          sum += g;
          cnt++;
          if (g < minV) minV = g;
        }
      }
      const avg = cnt > 0 ? Math.floor(sum / cnt) : 255;
      const v = cnt > 1 && minV < 96 ? Math.floor((avg * 7 + minV * 3) / 10) : avg;
      scaled[dy * dstW + dx] = v;
      if (v <= 48 || v >= 208) extremeCount++;
    }
  }

  const isLineArt = extremeCount * 100 >= totalPx * 72;
  const rowBytes = Math.ceil(dstW / 8);
  const raw = new Uint8Array(rowBytes * dstH);
  raw.fill(0xff); // bit 1 = white, bit 0 = black

  if (isLineArt) {
    for (let y = 0; y < dstH; y++) {
      const sOff = y * dstW;
      const dOff = y * rowBytes;
      for (let x = 0; x < dstW; x++) {
        if (scaled[sOff + x] < 165) {
          raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
        }
      }
    }
  } else {
    const errBuf = new Int16Array(totalPx);
    for (let i = 0; i < totalPx; i++) errBuf[i] = scaled[i];
    for (let y = 0; y < dstH; y++) {
      const dOff = y * rowBytes;
      for (let x = 0; x < dstW; x++) {
        const idx = y * dstW + x;
        const oldV = errBuf[idx];
        const newV = oldV >= 128 ? 255 : 0;
        if (newV === 0) {
          raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
        }
        const qerr = Math.trunc((oldV - newV) / 8);
        if (qerr !== 0) {
          if (x + 1 < dstW) errBuf[idx + 1] += qerr;
          if (x + 2 < dstW) errBuf[idx + 2] += qerr;
          if (y + 1 < dstH) {
            const nr = idx + dstW;
            if (x > 0) errBuf[nr - 1] += qerr;
            errBuf[nr] += qerr;
            if (x + 1 < dstW) errBuf[nr + 1] += qerr;
          }
          if (y + 2 < dstH) errBuf[idx + dstW * 2] += qerr;
        }
      }
    }
  }

  const compressed = deflate(raw, { level: 6 });
  const b = bytesToBase64(compressed);
  if (!b) return null;
  return { w: dstW, h: dstH, b };
}

/**
 * Converts a 2-channel Gray+Alpha book cover into an 80x114 (aspect-preserving)
 * 1-bit MSB Playdate thumbnail using 2%-98% histogram contrast normalization
 * and Floyd-Steinberg dithering, matching `encode_gray_alpha_cover_to_1bit_b64` in C.
 */
export function encodeGrayAlphaCoverTo1BitBase64(
  gaPixels: Uint8Array,
  srcW: number,
  srcH: number
): BookImage | null {
  if (srcW <= 0 || srcH <= 0 || gaPixels.length < srcW * srcH * 2) return null;

  let dstW = srcW;
  let dstH = srcH;
  if (dstW > COVER_OUT_W || dstH > COVER_OUT_H) {
    if (srcW * COVER_OUT_H >= srcH * COVER_OUT_W) {
      dstW = COVER_OUT_W;
      dstH = Math.max(1, Math.round((srcH * COVER_OUT_W) / srcW));
    } else {
      dstH = COVER_OUT_H;
      dstW = Math.max(1, Math.round((srcW * COVER_OUT_H) / srcH));
    }
  }
  dstW = Math.max(1, Math.min(COVER_OUT_W, dstW));
  dstH = Math.max(1, Math.min(COVER_OUT_H, dstH));

  const totalPx = dstW * dstH;
  const scaled = new Uint8Array(totalPx);
  const hist = new Uint32Array(256);

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor((dy * srcH) / dstH);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.floor(((dy + 1) * srcH) / dstH)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor((dx * srcW) / dstW);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.floor(((dx + 1) * srcW) / dstW)));
      let sum = 0;
      let cnt = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const srow = sy * srcW * 2;
        for (let sx = sx0; sx < sx1; sx++) {
          sum += compositeGaOverWhite(gaPixels[srow + sx * 2], gaPixels[srow + sx * 2 + 1]);
          cnt++;
        }
      }
      const v = cnt > 0 ? Math.floor(sum / cnt) : 255;
      scaled[dy * dstW + dx] = v;
      hist[v]++;
    }
  }

  // 2% - 98% contrast stretch
  const loTarget = Math.floor((totalPx * 2) / 100);
  const hiTarget = Math.floor((totalPx * 98) / 100);
  let acc = 0;
  let loVal = 0;
  let hiVal = 255;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= loTarget) {
      loVal = i;
      break;
    }
  }
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= hiTarget) {
      hiVal = i;
      break;
    }
  }
  if (hiVal > loVal + 16) {
    const span = hiVal - loVal;
    for (let i = 0; i < totalPx; i++) {
      const v = scaled[i];
      if (v <= loVal) scaled[i] = 0;
      else if (v >= hiVal) scaled[i] = 255;
      else scaled[i] = Math.floor(((v - loVal) * 255) / span);
    }
  }

  // Floyd-Steinberg dithering (1 = white, 0 = black)
  const rowBytes = Math.ceil(dstW / 8);
  const raw = new Uint8Array(rowBytes * dstH);
  raw.fill(0xff);
  const errBuf = new Int16Array(totalPx);
  for (let i = 0; i < totalPx; i++) errBuf[i] = scaled[i];

  for (let y = 0; y < dstH; y++) {
    const dOff = y * rowBytes;
    for (let x = 0; x < dstW; x++) {
      const idx = y * dstW + x;
      const oldV = errBuf[idx];
      const newV = oldV >= 128 ? 255 : 0;
      if (newV === 0) {
        raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
      }
      const err = oldV - newV;
      if (err !== 0) {
        if (x + 1 < dstW) errBuf[idx + 1] += Math.trunc((err * 7) / 16);
        if (y + 1 < dstH) {
          const nr = idx + dstW;
          if (x > 0) errBuf[nr - 1] += Math.trunc((err * 3) / 16);
          errBuf[nr] += Math.trunc((err * 5) / 16);
          if (x + 1 < dstW) errBuf[nr + 1] += Math.trunc(err / 16);
        }
      }
    }
  }

  const compressed = deflate(raw, { level: 6 });
  const b = bytesToBase64(compressed);
  if (!b) return null;
  return { w: dstW, h: dstH, b };
}

export function decodePdbImageTo1Bit(img: BookImage): Uint8Array | null {
  if (!img || img.w <= 0 || img.h <= 0 || !img.b) return null;
  try {
    const expected = Math.ceil(img.w / 8) * img.h;
    const raw = inflate(base64ToBytes(img.b));
    if (raw.length < expected) return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * Blits a decoded PDB v5 1-bit image straight onto a 2D canvas context at (dstX, dstY)
 * using explicit 1-bit foreground/background RGB colors (matches Playdate LCD palette).
 */
export function blitPdbImageToCanvas2D(
  ctx: CanvasRenderingContext2D,
  img: BookImage,
  dstX: number,
  dstY: number,
  fgRgb: [number, number, number] = [0, 0, 0],
  bgRgb: [number, number, number] = [255, 255, 255]
): boolean {
  const raw = decodePdbImageTo1Bit(img);
  if (!raw) return false;
  const rowBytes = Math.ceil(img.w / 8);
  const imgData = ctx.createImageData(img.w, img.h);
  const data = imgData.data;
  for (let y = 0; y < img.h; y++) {
    const rOff = y * rowBytes;
    for (let x = 0; x < img.w; x++) {
      const isWhite = ((raw[rOff + (x >> 3)] >> (7 - (x & 7))) & 1) === 1;
      const c = isWhite ? bgRgb : fgRgb;
      const p = (y * img.w + x) * 4;
      data[p] = c[0];
      data[p + 1] = c[1];
      data[p + 2] = c[2];
      data[p + 3] = 255;
    }
  }
  ctx.putImageData(imgData, Math.round(dstX), Math.round(dstY));
  return true;
}

/**
 * Minimal pure-TS 8-bit non-interlaced PNG decoder (Grayscale, GA, RGB, RGBA) used as a
 * Node.js fallback when browser canvas/ImageBitmap APIs are unavailable.
 */
function decodePngFallbackToGrayAlpha(
  bytes: Uint8Array
): { width: number; height: number; ga: Uint8Array } | null {
  if (
    bytes.length < 33 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Uint8Array[] = [];

  while (pos + 12 <= bytes.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;

    if (type === 'IHDR' && len >= 13) {
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  const bppMap: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bpp = bppMap[colorType];
  if (!bpp || bitDepth !== 8 || interlace !== 0 || width <= 0 || height <= 0 || width * height > 2500000) {
    return null;
  }

  const totalIdat = idatChunks.reduce((acc, c) => acc + c.length, 0);
  const combined = new Uint8Array(totalIdat);
  let off = 0;
  for (const c of idatChunks) {
    combined.set(c, off);
    off += c.length;
  }

  let inflated: Uint8Array;
  try {
    inflated = inflate(combined);
  } catch {
    return null;
  }

  const stride = width * bpp;
  if (inflated.length < height * (stride + 1)) return null;

  const raw = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = inflated[srcOff + x];
      const left = x >= bpp ? raw[dstOff + x - bpp] : 0;
      const up = y > 0 ? raw[dstOff - stride + x] : 0;
      const upLeft = y > 0 && x >= bpp ? raw[dstOff - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
      raw[dstOff + x] = recon;
    }
  }

  const ga = new Uint8Array(width * height * 2);
  for (let i = 0; i < width * height; i++) {
    if (colorType === 0) {
      ga[i * 2] = raw[i];
      ga[i * 2 + 1] = 255;
    } else if (colorType === 4) {
      ga[i * 2] = raw[i * 2];
      ga[i * 2 + 1] = raw[i * 2 + 1];
    } else if (colorType === 2) {
      const r = raw[i * 3];
      const g = raw[i * 3 + 1];
      const b = raw[i * 3 + 2];
      ga[i * 2] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
      ga[i * 2 + 1] = 255;
    } else {
      const r = raw[i * 4];
      const g = raw[i * 4 + 1];
      const b = raw[i * 4 + 2];
      ga[i * 2] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
      ga[i * 2 + 1] = raw[i * 4 + 3];
    }
  }
  return { width, height, ga };
}

export async function decodeImageBytesToGrayAlpha(
  bytes: Uint8Array,
  mimeType = 'image/png'
): Promise<{ width: number; height: number; ga: Uint8Array } | null> {
  if (typeof document !== 'undefined') {
    try {
      const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
        type: mimeType,
      });
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(blob);
        try {
          if (bmp.width <= 0 || bmp.height <= 0 || bmp.width * bmp.height > 2500000) return null;
          const canvas = document.createElement('canvas');
          canvas.width = bmp.width;
          canvas.height = bmp.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) return null;
          ctx.drawImage(bmp, 0, 0);
          const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
          const ga = new Uint8Array(bmp.width * bmp.height * 2);
          for (let i = 0; i < bmp.width * bmp.height; i++) {
            const p = i * 4;
            ga[i * 2] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
            ga[i * 2 + 1] = rgba[p + 3];
          }
          return { width: bmp.width, height: bmp.height, ga };
        } finally {
          bmp.close();
        }
      }
    } catch {
      // Fall through to pure-TS PNG decoder
    }
  }
  return decodePngFallbackToGrayAlpha(bytes);
}

/**
 * Compresses a 1-bit packed page buffer using Zlib level 9 (exact XTC2 page format
 * readable by epub_bridge.c's mz_uncompress).
 */
export function compress1BitPage(raw1Bit: Uint8Array): Uint8Array {
  return deflate(raw1Bit, { level: 9 });
}

/**
 * Computes exact XTC2 vs XTC1 disk footprint using a real Zlib-compressed sample page.
 */
export function estimateBookXtcMetrics(
  compressedSampleBytes: number,
  totalChars: number,
  charsPerPage: number
): XtcFrameMetrics {
  const safeCharsPerPage = Math.max(120, charsPerPage);
  const estimatedPages = Math.max(1, Math.ceil(totalChars / safeCharsPerPage));
  const rawBytes = XTC_PAGE_BYTES;
  const compressionRatioPct = Math.max(0, Math.round((1 - compressedSampleBytes / rawBytes) * 100));
  const lutAndHeaderBytes = estimatedPages * 8 + 1024;
  const estimatedXtc2TotalKB = Math.round(
    (lutAndHeaderBytes + estimatedPages * compressedSampleBytes) / 1024
  );
  const estimatedXtc1TotalKB = Math.round((estimatedPages * rawBytes) / 1024);

  return {
    rawBytes,
    compressedBytes: compressedSampleBytes,
    compressionRatioPct,
    estimatedPages,
    estimatedXtc2TotalKB,
    estimatedXtc1TotalKB,
  };
}

/**
 * Builds a real binary `.xtc` (XTC2 Zlib compressed 400x224 1-bit) Uint8Array
 * compatible with Folio's `epub_bridge.c` (`\n---XTC2---\n` + 8-byte little-endian LUT + zlib payloads).
 */
export function encodeXtc2Container(
  compressedPages: Uint8Array[],
  chapters: Array<{ title: string; index: number }>
): Uint8Array {
  const totalPages = compressedPages.length;
  const metadata = { pages: totalPages, pageH: XTC_PAGE_H, chapters };
  const headerBytes = new TextEncoder().encode(JSON.stringify(metadata) + '\n---XTC2---\n');

  const lutBytes = new Uint8Array(totalPages * 8);
  const lutView = new DataView(lutBytes.buffer);
  let runningOffset = 0;
  let totalPayload = 0;

  for (let i = 0; i < totalPages; i++) {
    const len = compressedPages[i].length;
    lutView.setUint32(i * 8, runningOffset, true);
    lutView.setUint32(i * 8 + 4, len, true);
    runningOffset += len;
    totalPayload += len;
  }

  const out = new Uint8Array(headerBytes.length + lutBytes.length + totalPayload);
  out.set(headerBytes, 0);
  out.set(lutBytes, headerBytes.length);

  let cursor = headerBytes.length + lutBytes.length;
  for (let i = 0; i < totalPages; i++) {
    out.set(compressedPages[i], cursor);
    cursor += compressedPages[i].length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pure JS/TS EPUB3 nav, EPUB2 toc.ncx & XHTML rich-text parser
// (works identically in Browser and Node unit tests, matching c_src/epub_bridge.c)
// ---------------------------------------------------------------------------

function safeDecodeUriComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function normalizeZipPath(baseDir: string, relHref: string): string {
  const withoutHash = safeDecodeUriComponent(relHref.split('#')[0]).trim();
  if (!withoutHash) return '';
  const combined = withoutHash.startsWith('/')
    ? withoutHash.slice(1)
    : `${baseDir}${withoutHash}`;
  const parts = combined.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function getDirPrefix(fullPath: string): string {
  const slash = fullPath.lastIndexOf('/');
  return slash === -1 ? '' : fullPath.slice(0, slash + 1);
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/[\u0001-\u0006]/g, '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 6 ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 6 ? String.fromCodePoint(cp) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function parseTagAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = decodeXmlEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

function stripTagsToPlainText(fragment: string): string {
  return decodeXmlEntities(fragment.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export interface TocAnchorEntry {
  path: string;
  fragment: string;
  title: string;
}

function splitHrefFragment(baseDir: string, rawHref: string): { path: string; fragment: string } {
  const hashIdx = rawHref.indexOf('#');
  const rawPath = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
  const rawFrag = hashIdx >= 0 ? rawHref.slice(hashIdx + 1) : '';
  const path = normalizeZipPath(baseDir, rawPath).toLowerCase();
  const fragment = safeDecodeUriComponent(rawFrag).trim().toLowerCase();
  return { path, fragment };
}

function addTocAnchorEntry(
  tocByPath: Map<string, TocAnchorEntry[]>,
  baseDir: string,
  rawHref: string,
  rawTitle: string
) {
  const title = stripTagsToPlainText(rawTitle);
  const { path: fullPath, fragment } = splitHrefFragment(baseDir, rawHref);
  if (!title || !fullPath) return;

  const register = (key: string) => {
    if (!key) return;
    let list = tocByPath.get(key);
    if (!list) {
      list = [];
      tocByPath.set(key, list);
    }
    if (!list.some((e) => e.fragment === fragment)) {
      list.push({ path: fullPath, fragment, title });
    }
  };

  register(fullPath);
  const baseName = fullPath.includes('/') ? fullPath.slice(fullPath.lastIndexOf('/') + 1) : fullPath;
  if (baseName && baseName !== fullPath) {
    register(baseName);
  }
}

function extractNavSectionScope(cleanedXml: string): string {
  const tokenRe = /<(\/?)nav\b([^>]*)>/gi;
  const stack: Array<{ start: number; isToc: boolean }> = [];
  let firstNavContent: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleanedXml)) !== null) {
    const isClose = m[1] === '/';
    if (!isClose) {
      const attrs = parseTagAttributes(m[2]);
      const epubType = (attrs['epub:type'] ?? attrs['type'] ?? '').toLowerCase();
      const role = (attrs['role'] ?? '').toLowerCase();
      const isToc = /\btoc\b/.test(epubType) || role === 'doc-toc';
      stack.push({ start: tokenRe.lastIndex, isToc });
    } else if (stack.length > 0) {
      const top = stack.pop()!;
      const body = cleanedXml.slice(top.start, m.index);
      if (firstNavContent === null) firstNavContent = body;
      if (top.isToc) return body;
    }
  }
  return firstNavContent ?? cleanedXml;
}

export function parseEpub3NavTocEntries(navXml: string, navDir: string): Map<string, TocAnchorEntry[]> {
  const tocByPath = new Map<string, TocAnchorEntry[]>();
  const cleaned = navXml.replace(/<!--[\s\S]*?-->/g, '');
  const scope = extractNavSectionScope(cleaned);

  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(scope)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    if (attrs.href) {
      addTocAnchorEntry(tocByPath, navDir, attrs.href, m[2]);
    }
  }
  return tocByPath;
}

export function parseEpub3NavToc(navXml: string, navDir: string): Map<string, string> {
  const entries = parseEpub3NavTocEntries(navXml, navDir);
  const flat = new Map<string, string>();
  for (const [k, list] of entries.entries()) {
    if (list.length > 0) flat.set(k, list[0].title);
  }
  return flat;
}

export function parseEpub2NcxTocEntries(ncxXml: string, ncxDir: string): Map<string, TocAnchorEntry[]> {
  const tocByPath = new Map<string, TocAnchorEntry[]>();
  const cleaned = ncxXml.replace(/<!--[\s\S]*?-->/g, '');

  // Sequential scan handles arbitrarily nested <navPoint> elements cleanly
  const tokenRe = /<navLabel\b[^>]*>([\s\S]*?)<\/navLabel>|<content\b([^>]*?)\/?>/gi;
  let pendingLabel = '';
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[1] !== undefined) {
      const textMatch = m[1].match(/<text\b[^>]*>([\s\S]*?)<\/text>/i);
      pendingLabel = stripTagsToPlainText(textMatch ? textMatch[1] : m[1]);
    } else if (m[2] !== undefined) {
      const attrs = parseTagAttributes(m[2]);
      if (attrs.src && pendingLabel) {
        addTocAnchorEntry(tocByPath, ncxDir, attrs.src, pendingLabel);
      }
      pendingLabel = '';
    }
  }
  return tocByPath;
}

export function parseEpub2NcxToc(ncxXml: string, ncxDir: string): Map<string, string> {
  const entries = parseEpub2NcxTocEntries(ncxXml, ncxDir);
  const flat = new Map<string, string>();
  for (const [k, list] of entries.entries()) {
    if (list.length > 0) flat.set(k, list[0].title);
  }
  return flat;
}

function lookupTocEntries(
  tocByPath: Map<string, TocAnchorEntry[]>,
  zipPath: string
): TocAnchorEntry[] {
  const lower = zipPath.toLowerCase();
  if (tocByPath.has(lower)) return tocByPath.get(lower)!;
  const baseName = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  return tocByPath.get(baseName) ?? [];
}

function hasDrmEncryptionXml(xml: string): boolean {
  const encBlocks = xml.match(/<(?:[a-z0-9_-]+:)?EncryptedData\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?EncryptedData>/gi);
  if (!encBlocks || encBlocks.length === 0) return false;
  for (const block of encBlocks) {
    // Allow standard IDPF / Adobe font obfuscation; reject actual content DRM
    const isFontObfuscation =
      /http:\/\/www\.idpf\.org\/2008\/embedding/i.test(block) ||
      /http:\/\/ns\.adobe\.com\/pdf\/enc#RC/i.test(block);
    if (!isFontObfuscation) return true;
  }
  return false;
}

export interface RawFootnoteRef {
  paraIdx: number;
  offsetInPara: number;
  mark: string;
  targetPath: string;
  targetFrag: string;
  srcPath: string;
  srcId: string;
  isNoteref: boolean;
}

const MAX_FOOTNOTE_REFS = 1024;
const MAX_FOOTNOTE_TEXT_LEN = 1000;

function isPlausibleFootnoteMark(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').trim();
  if (!s || s.length > 12) return false;
  // Common symbolic markers: *, **, ***, †, ‡, §, ¶, #, º, ª, superscript digits
  if (/^[*†‡§¶#°¹²³⁰⁴⁵⁶⁷⁸⁹]+$/.test(s)) return true;
  // Bracketed or parenthesized short markers: [1], (1), [*], [a], [iv], (iv)
  if (/^[\[(](?:[*†‡§¶]+|\d{1,4}|[a-zA-Z]{1,3}|[ivxlcdmIVXLCDM]{1,5})[\])]$/.test(s)) {
    return true;
  }
  // Plain number or number with trailing dot/paren: 1, 12, 1., 1)
  if (/^\d{1,4}[.)]?$/.test(s)) return true;
  // Short explicit note prefix: fn1, n1, note1
  if (/^(?:fn|n|note)\d{1,4}$/i.test(s)) return true;
  return false;
}

function isBacklinkText(raw: string): boolean {
  const s = raw.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s) return false;
  if (/^[↑↩↵←↖^«<]+$/.test(s)) return true;
  if (s === 'back' || s === 'return' || s === 'return to text' || s === 'back to text') return true;
  return false;
}

function isBacklinkAttrs(attrs: Record<string, string>): boolean {
  const epubType = (attrs['epub:type'] ?? attrs['type'] ?? '').toLowerCase();
  const role = (attrs['role'] ?? '').toLowerCase();
  const cls = (attrs['class'] ?? '').toLowerCase();
  if (/\bbacklink\b/.test(epubType)) return true;
  if (role === 'doc-backlink') return true;
  if (/\b(backlink|fn-back|noteback|footnote-back|return-link)\b/.test(cls)) return true;
  return false;
}

function isNoterefAttrs(attrs: Record<string, string>): boolean {
  const epubType = (attrs['epub:type'] ?? attrs['type'] ?? '').toLowerCase();
  const role = (attrs['role'] ?? '').toLowerCase();
  const cls = (attrs['class'] ?? '').toLowerCase();
  if (/\bnoteref\b/.test(epubType)) return true;
  if (role === 'doc-noteref') return true;
  if (/\b(noteref|footnote-ref|fnref|fn-ref|endnoteref|endnote-ref)\b/.test(cls)) return true;
  return false;
}

function isFootnoteDefAttrs(tag: string, attrs: Record<string, string>): boolean {
  const epubType = (attrs['epub:type'] ?? attrs['type'] ?? '').toLowerCase();
  const role = (attrs['role'] ?? '').toLowerCase();
  const cls = (attrs['class'] ?? '').toLowerCase();
  if (/\b(footnote|endnote|rearnote|note)\b/.test(epubType)) return true;
  if (role === 'doc-footnote' || role === 'doc-endnote') return true;
  if (tag === 'aside' && /\b(note|footnote|endnote)\b/.test(cls)) return true;
  return false;
}

function stripLeadingFootnoteMarker(rawText: string, mark: string): string {
  let out = rawText
    .replace(/[\u0001-\u0006]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Strip trailing back-link arrows or "[back]" markers
  out = out.replace(/(?:\s*(?:[↑↩↵←↖^]|\[(?:back|return)\]|back to text|return to text))+$/i, '').trim();
  // Strip leading back-link arrows
  out = out.replace(/^(?:[↑↩↵←↖^]\s*)+/, '').trim();

  const cleanMark = mark.replace(/\s+/g, '').trim();
  const bareMark = cleanMark.replace(/^[\[(]+|[\]).:]+$/g, '');
  if (cleanMark) {
    const escapedExact = cleanMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exactRe = new RegExp(`^${escapedExact}(?:[.):\\]]|\\s)+`);
    if (exactRe.test(out)) {
      const stripped = out.replace(exactRe, '').trim();
      if (stripped.length >= 2) out = stripped;
    } else if (bareMark) {
      const escapedBare = bareMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const wrappedRe = new RegExp(`^(?:\\[${escapedBare}\\]|\\(${escapedBare}\\)|${escapedBare}[.):])\\s*`);
      if (wrappedRe.test(out)) {
        const stripped = out.replace(wrappedRe, '').trim();
        if (stripped.length >= 2) out = stripped;
      }
    }
  }
  if (out.length > MAX_FOOTNOTE_TEXT_LEN) {
    out = out.slice(0, MAX_FOOTNOTE_TEXT_LEN - 1).trimEnd() + '…';
  }
  return out;
}

/**
 * Extracts structured paragraphs from an EPUB XHTML chapter while preserving:
 * - `*Heading*` for h1-h3 (also captures first heading text for TOC fallback)
 * - `* * *` for `<hr>` scene breaks
 * - `> ` prefix for `<blockquote>`
 * - `• ` prefix for `<li>` list items
 * - `\u0002..\u0003` inline italics (`<em>`, `<i>`, `<cite>`)
 * - `\u0004..\u0005` inline bold (`<strong>`, `<b>`)
 * - Exact paragraph index positions for every element `id` / `name` anchor (for `#fragment` TOC entries)
 * - EPUB2 & EPUB3 footnote references (`rawFootnotes`)
 */
export function extractRichXhtmlChapter(
  html: string,
  currentZipPath = '',
  imageCollector?: { add: (zipPath: string) => number }
): {
  paragraphs: string[];
  firstHeading: string | null;
  anchorParagraphs: Map<string, number>;
  rawFootnotes: RawFootnoteRef[];
} {
  // Strip comments and non-prose sections
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) cleaned = bodyMatch[1];

  const paragraphs: string[] = [];
  const anchorParagraphs = new Map<string, number>();
  const rawFootnotes: RawFootnoteRef[] = [];
  let firstHeading: string | null = null;
  const currentDir = getDirPrefix(currentZipPath);
  const currentPathLower = currentZipPath.toLowerCase();

  let curText = '';
  let curKind: 'p' | 'heading' | 'blockquote' | 'li' = 'p';
  let blockquoteDepth = 0;
  let headingDepth = 0;
  let listItemDepth = 0;
  let italicDepth = 0;
  let boldDepth = 0;
  let openItalicInBuf = false;
  let openBoldInBuf = false;
  let navDepth = 0;
  let supDepth = 0;
  const noteDefTagStack: string[] = [];

  let activeLink: {
    targetPath: string;
    targetFrag: string;
    srcId: string;
    isNoteref: boolean;
    isBacklink: boolean;
    inSup: boolean;
    paraIdx: number;
    offsetInPara: number;
    text: string;
  } | null = null;

  const ensureKind = () => {
    if (curText.length > 0) return;
    if (headingDepth > 0) curKind = 'heading';
    else if (listItemDepth > 0) curKind = 'li';
    else if (blockquoteDepth > 0) curKind = 'blockquote';
    else curKind = 'p';
  };

  const flushParagraph = () => {
    if (openBoldInBuf) {
      curText += INLINE_BOLD_OFF;
      openBoldInBuf = false;
    }
    if (openItalicInBuf) {
      curText += INLINE_ITALIC_OFF;
      openItalicInBuf = false;
    }
    const normalized = curText
      .replace(/[ \t\r\n]+/g, ' ')
      .replace(/\u0002\s*\u0003/g, '')
      .replace(/\u0004\s*\u0005/g, '')
      .trim();
    curText = '';

    const visiblePlain = normalized.replace(/[\u0001-\u0006]/g, '').trim();
    if (!visiblePlain) return;

    if (curKind === 'heading') {
      if (!firstHeading) firstHeading = visiblePlain;
      paragraphs.push(`*${visiblePlain}*`);
    } else if (curKind === 'blockquote') {
      paragraphs.push(`> ${normalized}`);
    } else if (curKind === 'li') {
      paragraphs.push(`• ${normalized}`);
    } else {
      paragraphs.push(normalized);
    }
  };

  const syncInlineStyles = () => {
    const wantItalic = italicDepth > 0 && headingDepth === 0;
    const wantBold = boldDepth > 0 && headingDepth === 0;
    if (wantItalic !== openItalicInBuf) {
      curText += wantItalic ? INLINE_ITALIC_ON : INLINE_ITALIC_OFF;
      openItalicInBuf = wantItalic;
    }
    if (wantBold !== openBoldInBuf) {
      curText += wantBold ? INLINE_BOLD_ON : INLINE_BOLD_OFF;
      openBoldInBuf = wantBold;
    }
  };

  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[4] !== undefined) {
      const decoded = decodeXmlEntities(m[4]).replace(/\s+/g, ' ');
      if (activeLink) {
        activeLink.text += decoded;
      }
      if (!decoded || (decoded === ' ' && curText.length === 0)) continue;
      ensureKind();
      syncInlineStyles();
      if (decoded === ' ' && curText.endsWith(' ')) continue;
      curText += decoded;
      continue;
    }

    const isClosing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3];
    const isSelfClosing = attrStr.trim().endsWith('/');
    let parsedAttrs: Record<string, string> | null = null;
    const getAttrs = () => {
      if (parsedAttrs === null) parsedAttrs = attrStr ? parseTagAttributes(attrStr) : {};
      return parsedAttrs;
    };

    // Track <nav> and footnote definition containers so we never treat TOC or back-links as noterefs
    if (tag === 'nav' && !isSelfClosing) {
      navDepth = isClosing ? Math.max(0, navDepth - 1) : navDepth + 1;
    }
    if (tag === 'sup' && !isSelfClosing) {
      supDepth = isClosing ? Math.max(0, supDepth - 1) : supDepth + 1;
    }
    if (!isSelfClosing) {
      if (!isClosing && (tag === 'aside' || tag === 'div' || tag === 'section' || tag === 'li' || tag === 'p')) {
        if (attrStr && /\b(?:epub:type|type|role|class)\s*=/i.test(attrStr)) {
          if (isFootnoteDefAttrs(tag, getAttrs())) {
            noteDefTagStack.push(tag);
          }
        }
      } else if (isClosing && noteDefTagStack.length > 0 && noteDefTagStack[noteDefTagStack.length - 1] === tag) {
        noteDefTagStack.pop();
      }
    }

    // Track <a> tags for EPUB2 & EPUB3 footnote references
    if (tag === 'a') {
      if (!isClosing && !isSelfClosing) {
        if (
          navDepth === 0 &&
          headingDepth === 0 &&
          noteDefTagStack.length === 0 &&
          attrStr &&
          /\bhref\s*=/i.test(attrStr)
        ) {
          const attrs = getAttrs();
          const rawHref = (attrs.href ?? '').trim();
          const isExternal = /^(?:https?:|mailto:|tel:|javascript:)/i.test(rawHref);
          const isNoteref = isNoterefAttrs(attrs);
          const isBacklink = isBacklinkAttrs(attrs);
          if (rawHref && !isExternal && !isBacklink) {
            const hashIdx = rawHref.indexOf('#');
            let targetPath = '';
            let targetFrag = '';
            if (hashIdx === 0) {
              targetPath = currentPathLower;
              targetFrag = safeDecodeUriComponent(rawHref.slice(1)).trim().toLowerCase();
            } else if (hashIdx > 0) {
              const parts = splitHrefFragment(currentDir, rawHref);
              targetPath = parts.path;
              targetFrag = parts.fragment;
            } else if (isNoteref) {
              targetPath = normalizeZipPath(currentDir, rawHref).toLowerCase();
              targetFrag = '';
            }
            if (targetFrag || isNoteref) {
              activeLink = {
                targetPath: targetPath || currentPathLower,
                targetFrag,
                srcId: (attrs.id || attrs.name || '').trim().toLowerCase(),
                isNoteref,
                isBacklink: false,
                inSup: supDepth > 0,
                paraIdx: paragraphs.length,
                offsetInPara: curText.replace(/[\u0001-\u0006]/g, '').length,
                text: '',
              };
            }
          }
        }
      } else if (isClosing && activeLink) {
        const markText = activeLink.text.replace(/\s+/g, ' ').trim();
        const eligible =
          !isBacklinkText(markText) &&
          (activeLink.isNoteref ||
            (activeLink.inSup && markText.length > 0 && markText.length <= 14) ||
            isPlausibleFootnoteMark(markText));
        if (eligible && rawFootnotes.length < MAX_FOOTNOTE_REFS) {
          rawFootnotes.push({
            paraIdx: activeLink.paraIdx,
            offsetInPara: activeLink.offsetInPara,
            mark: (markText || '*').slice(0, 16),
            targetPath: activeLink.targetPath,
            targetFrag: activeLink.targetFrag,
            srcPath: currentPathLower,
            srcId: activeLink.srcId,
            isNoteref: activeLink.isNoteref,
          });
        }
        activeLink = null;
      }
    }

    // Record id/name anchor positions so multi-chapter XHTML files resolve `#fragment` TOC links accurately
    if (!isClosing && attrStr && /\b(?:id|name)\s*=/i.test(attrStr)) {
      const attrs = getAttrs();
      const anchorKey = (attrs.id || attrs.name || '').trim().toLowerCase();
      if (anchorKey && !anchorParagraphs.has(anchorKey)) {
        const isBlockTag =
          tag === 'section' ||
          tag === 'div' ||
          tag === 'article' ||
          tag === 'p' ||
          tag === 'h1' ||
          tag === 'h2' ||
          tag === 'h3' ||
          tag === 'h4' ||
          tag === 'h5' ||
          tag === 'h6' ||
          tag === 'blockquote' ||
          tag === 'li' ||
          tag === 'a';
        if (isBlockTag && curText.length > 0 && tag !== 'a') {
          flushParagraph();
        }
        anchorParagraphs.set(anchorKey, paragraphs.length);
      }
    }

    if (tag === 'hr') {
      flushParagraph();
      paragraphs.push('* * *');
      continue;
    }
    if ((tag === 'img' || tag === 'image') && !isClosing) {
      if (navDepth > 0 || noteDefTagStack.length > 0) continue;
      const attrs = getAttrs();
      const rawSrc = (tag === 'img' ? attrs.src : attrs['xlink:href'] || attrs.href || '').trim();
      const cleanAlt = (attrs.alt || '')
        .replace(/[\u0000-\u001f|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);

      let emitted = false;
      if (
        imageCollector &&
        rawSrc &&
        !/^(?:https?:|data:|mailto:)/i.test(rawSrc)
      ) {
        const cleanSrc = rawSrc.split('#')[0].split('?')[0];
        if (cleanSrc && !cleanSrc.toLowerCase().endsWith('.svg')) {
          const normSrc = normalizeZipPath(currentDir, cleanSrc);
          const imgId = imageCollector.add(normSrc);
          if (imgId > 0) {
            flushParagraph();
            paragraphs.push(
              cleanAlt ? `${INLINE_IMAGE_PREFIX}${imgId}|${cleanAlt}` : `${INLINE_IMAGE_PREFIX}${imgId}`
            );
            emitted = true;
          }
        }
      }
      if (!emitted && cleanAlt) {
        flushParagraph();
        paragraphs.push(`[${cleanAlt}]`);
      }
      continue;
    }
    if (tag === 'br') {
      if (curText.length > 0 && !curText.endsWith(' ')) curText += ' ';
      continue;
    }

    if (tag === 'em' || tag === 'i' || tag === 'cite') {
      if (!isSelfClosing) {
        italicDepth = isClosing ? Math.max(0, italicDepth - 1) : italicDepth + 1;
        if (curText.length > 0) syncInlineStyles();
      }
      continue;
    }
    if (tag === 'strong' || tag === 'b') {
      if (!isSelfClosing) {
        boldDepth = isClosing ? Math.max(0, boldDepth - 1) : boldDepth + 1;
        if (curText.length > 0) syncInlineStyles();
      }
      continue;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      flushParagraph();
      if (!isSelfClosing) {
        headingDepth = isClosing ? Math.max(0, headingDepth - 1) : headingDepth + 1;
      }
      continue;
    }

    if (tag === 'blockquote') {
      flushParagraph();
      if (!isSelfClosing) {
        blockquoteDepth = isClosing ? Math.max(0, blockquoteDepth - 1) : blockquoteDepth + 1;
      }
      continue;
    }

    if (tag === 'li') {
      flushParagraph();
      if (!isSelfClosing) {
        listItemDepth = isClosing ? Math.max(0, listItemDepth - 1) : listItemDepth + 1;
      }
      continue;
    }

    if (
      tag === 'p' ||
      tag === 'div' ||
      tag === 'section' ||
      tag === 'article' ||
      tag === 'aside' ||
      tag === 'ul' ||
      tag === 'ol' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'tr' ||
      tag === 'dd' ||
      tag === 'dt'
    ) {
      flushParagraph();
    }
  }

  flushParagraph();
  return { paragraphs, firstHeading, anchorParagraphs, rawFootnotes };
}

/**
 * Extracts resolved footnote text blocks from an EPUB XHTML target file for a set of
 * target `#fragment` IDs (supporting `<p id>`, `<aside id>`, `<div id>`, `<li id>`,
 * inline `<a id>` inside a `<p>`, and empty `<a id></a>` immediately before `<p>`).
 */
export function extractFootnoteTargetsFromXhtml(
  html: string,
  wantedFrags: Set<string>
): Map<string, string> {
  const results = new Map<string, string>();
  if (wantedFrags.size === 0) return results;

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  const bodyMatch = cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) cleaned = bodyMatch[1];

  const BLOCK_TAGS = new Set(['p', 'aside', 'div', 'li', 'dd', 'blockquote', 'section', 'article', 'tr']);
  const SKIP_BACKLINK_TEXT = true;

  // Track active open block captures (may nest e.g. <aside id="fn1"><p>...</p></aside>)
  interface CaptureFrame {
    frag: string;
    tag: string;
    depth: number;
    text: string;
    isContainer: boolean;
  }

  const activeCaptures: CaptureFrame[] = [];
  let enclosingBlockTag: string | null = null;
  let enclosingBlockDepth = 0;
  let enclosingBlockText = '';
  let enclosingBlockFrags: string[] = [];
  let pendingNextBlockFrags: string[] = [];
  let inBacklinkAnchor = 0;

  const commitText = (frag: string, raw: string) => {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (clean && !results.has(frag)) {
      results.set(frag, clean);
    }
  };

  // Handle empty-fragment whole-file note target if explicitly requested
  if (wantedFrags.has('')) {
    const plain = stripTagsToPlainText(cleaned);
    if (plain) results.set('', plain);
  }

  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[4] !== undefined) {
      if (inBacklinkAnchor > 0) continue;
      const decoded = decodeXmlEntities(m[4]).replace(/\s+/g, ' ');
      if (!decoded) continue;
      for (const cap of activeCaptures) {
        if (cap.text.length < MAX_FOOTNOTE_TEXT_LEN + 128) {
          cap.text += decoded;
        }
      }
      if (enclosingBlockTag) {
        if (enclosingBlockText.length < MAX_FOOTNOTE_TEXT_LEN + 128) {
          enclosingBlockText += decoded;
        }
      }
      continue;
    }

    const isClosing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3];
    const isSelfClosing = attrStr.trim().endsWith('/');

    if (tag === 'a' && SKIP_BACKLINK_TEXT) {
      if (!isClosing && !isSelfClosing) {
        const attrs = attrStr ? parseTagAttributes(attrStr) : {};
        if (isBacklinkAttrs(attrs)) {
          inBacklinkAnchor++;
        }
      } else if (isClosing && inBacklinkAnchor > 0) {
        inBacklinkAnchor--;
      }
    }

    // Track depth of active container captures
    for (let i = activeCaptures.length - 1; i >= 0; i--) {
      const cap = activeCaptures[i];
      if (tag === cap.tag && !isSelfClosing) {
        if (!isClosing) {
          cap.depth++;
        } else {
          cap.depth--;
          if (cap.depth <= 0) {
            commitText(cap.frag, cap.text);
            activeCaptures.splice(i, 1);
          }
        }
      } else if (cap.isContainer && !isClosing && (tag === 'p' || tag === 'br' || tag === 'li')) {
        if (cap.text.length > 0 && !cap.text.endsWith(' ')) cap.text += ' ';
      }
    }

    // Track enclosing prose block (<p>, <li>, <dd>) for inline `<a id="fn1">` or preceding empty `<a id="fn1"></a>`
    if (tag === 'p' || tag === 'li' || tag === 'dd') {
      if (!isClosing && !isSelfClosing) {
        if (!enclosingBlockTag) {
          enclosingBlockTag = tag;
          enclosingBlockDepth = 1;
          enclosingBlockText = '';
          enclosingBlockFrags = pendingNextBlockFrags.slice();
          pendingNextBlockFrags = [];
        } else if (enclosingBlockTag === tag) {
          enclosingBlockDepth++;
        }
      } else if (isClosing && enclosingBlockTag === tag) {
        enclosingBlockDepth--;
        if (enclosingBlockDepth <= 0) {
          for (const frag of enclosingBlockFrags) {
            commitText(frag, enclosingBlockText);
          }
          enclosingBlockTag = null;
          enclosingBlockDepth = 0;
          enclosingBlockText = '';
          enclosingBlockFrags = [];
        }
      }
    }

    // Check if this opening tag carries a wanted id / name
    if (!isClosing && attrStr && /\b(?:id|name)\s*=/i.test(attrStr)) {
      const attrs = parseTagAttributes(attrStr);
      const key = (attrs.id || attrs.name || '').trim().toLowerCase();
      if (key && wantedFrags.has(key) && !results.has(key)) {
        if (BLOCK_TAGS.has(tag) && !isSelfClosing) {
          activeCaptures.push({
            frag: key,
            tag,
            depth: 1,
            text: '',
            isContainer: tag === 'aside' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'blockquote',
          });
        } else if (enclosingBlockTag) {
          // Inline <a id="fn1"> or <span id="fn1"> inside an open <p>/<li>/<dd>
          if (!enclosingBlockFrags.includes(key)) {
            enclosingBlockFrags.push(key);
          }
        } else {
          // Standalone <a id="fn1"></a> right before the footnote paragraph
          if (!pendingNextBlockFrags.includes(key)) {
            pendingNextBlockFrags.push(key);
          }
        }
      }
    }
  }

  for (const cap of activeCaptures) {
    commitText(cap.frag, cap.text);
  }
  for (const frag of enclosingBlockFrags) {
    commitText(frag, enclosingBlockText);
  }

  return results;
}

/**
 * Extracts chapters and rich prose from a real `.epub` ArrayBuffer (browser or Node),
 * resolving real EPUB3 `nav` / EPUB2 `toc.ncx` chapter titles (including multi-chapter
 * `#fragment` anchors inside a single XHTML file) and preserving headings, scene breaks,
 * blockquotes, lists, and inline italic/bold markers.
 */
export async function parseEpubArrayBuffer(buffer: ArrayBuffer): Promise<{
  parsed: ParsedBook;
  rawPdbText: string;
  metadata?: {
    title?: string;
    author?: string;
    series?: string;
    seriesIndex?: number;
    tags: string[];
  };
}> {
  const zip = await JSZip.loadAsync(buffer);

  // Reject DRM-encrypted EPUBs cleanly rather than outputting garbled bytes
  const encEntry = zip.file('META-INF/encryption.xml');
  if (encEntry) {
    const encXml = await encEntry.async('string');
    if (hasDrmEncryptionXml(encXml)) {
      throw new Error('This EPUB is DRM-protected and cannot be opened.');
    }
  }

  let opfPath: string | null = null;
  const containerEntry = zip.file('META-INF/container.xml');
  if (containerEntry) {
    const containerXml = await containerEntry.async('string');
    const rfMatch = containerXml.match(/<(?:[a-z0-9_-]+:)?rootfile\b([^>]*)\/?>/i);
    if (rfMatch) {
      const attrs = parseTagAttributes(rfMatch[1]);
      if (attrs['full-path']) opfPath = attrs['full-path'];
    }
  }
  if (!opfPath) {
    const fallbackOpf = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf'));
    opfPath = fallbackOpf ?? null;
  }
  if (!opfPath) {
    throw new Error('Could not locate OPF package path in EPUB archive');
  }

  const opfDir = getDirPrefix(opfPath);
  const opfEntry = zip.file(opfPath);
  if (!opfEntry) {
    throw new Error(`Missing OPF file: ${opfPath}`);
  }
  const opfXml = await opfEntry.async('string');
  const opfMeta = parseMetadataOpfXml(opfXml);

  const manifest: Record<string, { href: string; mediaType: string; properties: string }> = {};
  let navHref: string | null = null;
  let ncxHref: string | null = null;

  const itemRe = /<(?:[a-z0-9_-]+:)?item\b([^>]*?)\/?>/gi;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRe.exec(opfXml)) !== null) {
    const attrs = parseTagAttributes(itemMatch[1]);
    if (attrs.id && attrs.href) {
      const mediaType = (attrs['media-type'] ?? '').toLowerCase();
      const properties = (attrs.properties ?? '').toLowerCase();
      manifest[attrs.id] = { href: attrs.href, mediaType, properties };
      if (!navHref && /\bnav\b/.test(properties)) {
        navHref = attrs.href;
      }
      if (!ncxHref && mediaType === 'application/x-dtbncx+xml') {
        ncxHref = attrs.href;
      }
    }
  }

  const spineTagMatch = opfXml.match(/<(?:[a-z0-9_-]+:)?spine\b([^>]*)>/i);
  if (spineTagMatch) {
    const spineAttrs = parseTagAttributes(spineTagMatch[1]);
    if (spineAttrs.toc && manifest[spineAttrs.toc]) {
      ncxHref = manifest[spineAttrs.toc].href;
    }
  }

  const spineIds: string[] = [];
  const itemrefRe = /<(?:[a-z0-9_-]+:)?itemref\b([^>]*?)\/?>/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemrefRe.exec(opfXml)) !== null) {
    const attrs = parseTagAttributes(refMatch[1]);
    if (attrs.idref) spineIds.push(attrs.idref);
  }

  // Resolve real TOC titles (preserving #fragment anchors) from EPUB3 nav first, falling back to EPUB2 toc.ncx
  let tocByPath = new Map<string, TocAnchorEntry[]>();
  if (navHref) {
    const navFull = normalizeZipPath(opfDir, navHref);
    const navEntry = zip.file(navFull) || zip.file(navHref);
    if (navEntry) {
      const navXml = await navEntry.async('string');
      tocByPath = parseEpub3NavTocEntries(navXml, getDirPrefix(navEntry.name));
    }
  }
  if (tocByPath.size === 0) {
    let ncxEntry = ncxHref ? zip.file(normalizeZipPath(opfDir, ncxHref)) || zip.file(ncxHref) : null;
    if (!ncxEntry) {
      const fallbackNcx = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.ncx'));
      if (fallbackNcx) ncxEntry = zip.file(fallbackNcx);
    }
    if (ncxEntry) {
      const ncxXml = await ncxEntry.async('string');
      tocByPath = parseEpub2NcxTocEntries(ncxXml, getDirPrefix(ncxEntry.name));
    }
  }

  const encoder = new TextEncoder();
  const chapters: Chapter[] = [];
  const metaChapters: Array<{ title: string; index: number }> = [];
  const spineHtmlCache = new Map<string, string>();
  const zipEntryByLower = new Map<string, JSZip.JSZipObject>();
  for (const [pathKey, obj] of Object.entries(zip.files)) {
    zipEntryByLower.set(pathKey.toLowerCase(), obj);
  }

  // Track TOC targets so TOC jumps are never mistaken for footnotes
  const tocTargetKeys = new Set<string>();
  for (const list of tocByPath.values()) {
    for (const item of list) {
      if (item.fragment) {
        tocTargetKeys.add(`${item.path}#${item.fragment}`);
      }
    }
  }

  interface PendingFootnote {
    charIndex: number;
    byteIndex: number;
    mark: string;
    targetPath: string;
    targetFrag: string;
    srcPath: string;
    srcId: string;
    isNoteref: boolean;
  }

  const pendingFootnotes: PendingFootnote[] = [];
  const collectedImagePaths: string[] = [];
  const imageIdByLowerPath = new Map<string, number>();
  const imageCollector = {
    add(zipPath: string): number {
      const key = zipPath.toLowerCase();
      const existing = imageIdByLowerPath.get(key);
      if (existing) return existing;
      if (collectedImagePaths.length >= MAX_BOOK_IMAGES) return 0;
      collectedImagePaths.push(zipPath);
      const id = collectedImagePaths.length;
      imageIdByLowerPath.set(key, id);
      return id;
    },
  };

  let fullText = '';
  let currentByteIndex = 1;

  for (const id of spineIds) {
    const item = manifest[id];
    if (!item) continue;
    const normalizedPath = normalizeZipPath(opfDir, item.href);
    const entry = zip.file(normalizedPath) || zip.file(item.href);
    if (!entry) continue;

    const html = await entry.async('string');
    const entryLower = entry.name.toLowerCase();
    spineHtmlCache.set(entryLower, html);

    const { paragraphs, firstHeading, anchorParagraphs, rawFootnotes } = extractRichXhtmlChapter(
      html,
      entry.name,
      imageCollector
    );
    if (paragraphs.length === 0) continue;

    // Precompute char & UTF-8 byte offsets for every paragraph inside this spine file
    const paraCharOffsets: number[] = new Array(paragraphs.length);
    const paraByteOffsets: number[] = new Array(paragraphs.length);
    let localChar = fullText.length;
    let localByte = currentByteIndex;
    for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
      paraCharOffsets[pIdx] = localChar;
      paraByteOffsets[pIdx] = localByte;
      const chunk = `${paragraphs[pIdx]}\n\n`;
      localChar += chunk.length;
      localByte += encoder.encode(chunk).length;
    }

    // Resolve each footnote reference's exact char & UTF-8 byte offset within its paragraph
    for (const rf of rawFootnotes) {
      if (pendingFootnotes.length >= MAX_FOOTNOTE_REFS) break;
      const pIdx = Math.min(paragraphs.length - 1, Math.max(0, rf.paraIdx));
      const paraStr = paragraphs[pIdx];
      const clampedOff = Math.min(paraStr.length, Math.max(0, rf.offsetInPara));
      const charIdx = paraCharOffsets[pIdx] + clampedOff;
      const byteIdx = paraByteOffsets[pIdx] + encoder.encode(paraStr.slice(0, clampedOff)).length;
      pendingFootnotes.push({
        charIndex: charIdx,
        byteIndex: byteIdx,
        mark: rf.mark,
        targetPath: rf.targetPath,
        targetFrag: rf.targetFrag,
        srcPath: rf.srcPath,
        srcId: rf.srcId,
        isNoteref: rf.isNoteref,
      });
    }

    const fileTocEntries = lookupTocEntries(tocByPath, entry.name);
    const resolvedForFile: Array<{ title: string; paraIdx: number }> = [];
    for (const tocItem of fileTocEntries) {
      if (!tocItem.fragment) {
        resolvedForFile.push({ title: tocItem.title, paraIdx: 0 });
      } else if (anchorParagraphs.has(tocItem.fragment)) {
        const pIdx = Math.min(paragraphs.length - 1, anchorParagraphs.get(tocItem.fragment)!);
        resolvedForFile.push({ title: tocItem.title, paraIdx: pIdx });
      }
    }

    if (resolvedForFile.length > 0) {
      // Keep reading order and collapse identical byte positions to avoid duplicate chapter rows
      resolvedForFile.sort((a, b) => a.paraIdx - b.paraIdx);
      let lastByte = -1;
      for (const ch of resolvedForFile) {
        const byteIdx = paraByteOffsets[ch.paraIdx];
        if (byteIdx === lastByte) continue;
        lastByte = byteIdx;
        chapters.push({ title: ch.title, index: paraCharOffsets[ch.paraIdx], rawByteIndex: byteIdx });
        metaChapters.push({ title: ch.title, index: byteIdx });
      }
    } else {
      const title =
        fileTocEntries[0]?.title ||
        firstHeading ||
        `Section ${chapters.length + 1}`;
      chapters.push({ title, index: paraCharOffsets[0], rawByteIndex: paraByteOffsets[0] });
      metaChapters.push({ title, index: paraByteOffsets[0] });
    }

    const sectionStr = paragraphs.join('\n\n') + '\n\n';
    fullText += sectionStr;
    currentByteIndex = localByte;
  }

  if (!fullText.trim()) {
    throw new Error('No readable text found inside EPUB spine');
  }

  // Post-spine footnote resolution pass: resolve unique target XHTML files & filter back-links/TOC jumps
  const wantedByFile = new Map<string, Set<string>>();
  const seenSrcKeys = new Set<string>();
  const filteredPending = pendingFootnotes.filter((pf) => {
    const key = `${pf.targetPath}#${pf.targetFrag}`;
    if (!pf.isNoteref && tocTargetKeys.has(key)) return false;
    // Exclude back-links pointing back to an earlier recorded footnote reference source id
    if (pf.targetFrag && seenSrcKeys.has(key)) return false;
    if (pf.srcId) {
      seenSrcKeys.add(`${pf.srcPath}#${pf.srcId}`);
    }
    return true;
  });

  for (const pf of filteredPending) {
    let set = wantedByFile.get(pf.targetPath);
    if (!set) {
      set = new Set<string>();
      wantedByFile.set(pf.targetPath, set);
    }
    set.add(pf.targetFrag);
  }

  const resolvedTargetsByFile = new Map<string, Map<string, string>>();
  for (const [targetPath, fragSet] of wantedByFile.entries()) {
    let html = spineHtmlCache.get(targetPath);
    if (html === undefined) {
      const targetEntry = zip.file(targetPath) || zipEntryByLower.get(targetPath);
      if (targetEntry) {
        html = await targetEntry.async('string');
      }
    }
    if (html) {
      resolvedTargetsByFile.set(targetPath, extractFootnoteTargetsFromXhtml(html, fragSet));
    }
  }

  const notes: Footnote[] = [];
  const metaNotes: Array<{ pos: number; mark: string; text: string }> = [];
  for (const pf of filteredPending) {
    const targetMap = resolvedTargetsByFile.get(pf.targetPath);
    const rawTargetText = targetMap?.get(pf.targetFrag);
    if (!rawTargetText) continue;
    const cleanNoteText = stripLeadingFootnoteMarker(rawTargetText, pf.mark);
    if (!cleanNoteText) continue;
    notes.push({
      index: pf.charIndex,
      rawByteIndex: pf.byteIndex,
      mark: pf.mark,
      text: cleanNoteText,
    });
    metaNotes.push({
      pos: pf.byteIndex,
      mark: pf.mark,
      text: cleanNoteText,
    });
  }
  notes.sort((a, b) => a.index - b.index || a.rawByteIndex - b.rawByteIndex);
  metaNotes.sort((a, b) => a.pos - b.pos);

  // Post-spine inline image encoding pass (1-bit MSB + zlib + base64, bounded to MAX_IMAGE_ARENA_BYTES)
  const images: BookImage[] = [];
  let imageArenaUsed = 0;
  for (const imgPath of collectedImagePaths) {
    let encoded: BookImage | null = null;
    if (imageArenaUsed < MAX_IMAGE_ARENA_BYTES) {
      const imgEntry = zip.file(imgPath) || zipEntryByLower.get(imgPath.toLowerCase());
      if (imgEntry) {
        try {
          const imgBytes = await imgEntry.async('uint8array');
          if (imgBytes.length > 0 && imgBytes.length <= 2 * 1024 * 1024) {
            const extLower = imgPath.toLowerCase();
            const mime = extLower.endsWith('.jpg') || extLower.endsWith('.jpeg')
              ? 'image/jpeg'
              : extLower.endsWith('.gif')
                ? 'image/gif'
                : extLower.endsWith('.bmp')
                  ? 'image/bmp'
                  : 'image/png';
            const decoded = await decodeImageBytesToGrayAlpha(imgBytes, mime);
            if (decoded) {
              const candidate = encodeGrayAlphaTo1BitBase64(decoded.ga, decoded.width, decoded.height);
              if (candidate && imageArenaUsed + candidate.b.length <= MAX_IMAGE_ARENA_BYTES) {
                encoded = candidate;
                imageArenaUsed += candidate.b.length;
              }
            }
          }
        } catch {
          // Skip corrupted image gracefully
        }
      }
    }
    images.push(encoded ?? { w: 0, h: 0, b: '' });
  }
  const hasValidImages = images.some((im) => im.w > 0 && im.h > 0 && im.b.length > 0);
  const finalImages = hasValidImages ? images : [];

  // Optional book cover thumbnail (80x114 contrast-normalized Floyd-Steinberg 1-bit)
  let coverImage: BookImage | undefined;
  const coverHref = extractOpfCoverHref(opfXml, manifest);
  if (coverHref) {
    const coverPath = normalizeZipPath(opfDir, coverHref);
    const coverEntry =
      zip.file(coverPath) ||
      zip.file(coverHref) ||
      zipEntryByLower.get(coverPath.toLowerCase()) ||
      zipEntryByLower.get(coverHref.toLowerCase());
    if (coverEntry) {
      try {
        const coverBytes = await coverEntry.async('uint8array');
        if (coverBytes.length > 0 && coverBytes.length <= 2 * 1024 * 1024) {
          const extLower = coverHref.toLowerCase();
          const mime =
            extLower.endsWith('.jpg') || extLower.endsWith('.jpeg')
              ? 'image/jpeg'
              : extLower.endsWith('.gif')
                ? 'image/gif'
                : extLower.endsWith('.bmp')
                  ? 'image/bmp'
                  : 'image/png';
          const decoded = await decodeImageBytesToGrayAlpha(coverBytes, mime);
          if (decoded) {
            const candidate = encodeGrayAlphaCoverTo1BitBase64(
              decoded.ga,
              decoded.width,
              decoded.height
            );
            if (candidate) coverImage = candidate;
          }
        }
      } catch {
        // Fallback cleanly to editorial typographic jacket
      }
    }
  }

  const headerObj: {
    v: number;
    chapters: Array<{ title: string; index: number }>;
    notes?: Array<{ pos: number; mark: string; text: string }>;
    images?: BookImage[];
    cover?: BookImage;
  } = { v: EPUB_PDB_VERSION, chapters: metaChapters };
  if (metaNotes.length > 0) {
    headerObj.notes = metaNotes;
  }
  if (finalImages.length > 0) {
    headerObj.images = finalImages;
  }
  if (coverImage) {
    headerObj.cover = coverImage;
  }

  const rawPdbText = `${JSON.stringify(headerObj)}\n---PDB---\n${fullText}`;

  return {
    parsed: {
      isPDB: true,
      body: fullText,
      chapters,
      notes,
      images: finalImages,
      ...(coverImage ? { cover: coverImage } : {}),
      totalChars: fullText.length,
    },
    rawPdbText,
    metadata: {
      title: opfMeta.title,
      author: opfMeta.authors.length > 0 ? opfMeta.authors.join(', ') : undefined,
      series: opfMeta.series,
      seriesIndex: opfMeta.seriesIndex,
      tags: opfMeta.tags,
    },
  };
}

/**
 * Models Playdate reading battery life on STM32F746 (168MHz) + Sharp 400x240 Memory LCD
 * powered by Playdate's 740mAh (2.74Wh) Li-Po cell.
 * - Sharp Memory LCD static retention: ~0.05mW (zero SPI writes while reading)
 * - Folio 50Hz active -> 10Hz ready -> 4Hz deep-idle zero-SPI governor + 3-buffer LCDBitmap cache
 */
export interface PowerEstimate {
  activeRefreshHz: number;
  idleRefreshHz: number;
  pageTurnCpuMs: number;
  estimatedBatteryHours: number;
  estimatedAvgDrawMw: number;
  ramFootprintKB: number;
  spiWritesPerMinIdle: number;
}

export function estimatePowerProfile(params: {
  renderMode: 'reflow' | 'xtc2';
  idleRefreshHz?: 4 | 10 | 20;
}): PowerEstimate {
  const { renderMode, idleRefreshHz = 4 } = params;

  if (renderMode === 'xtc2') {
    const idlePenaltyHours = idleRefreshHz === 4 ? 0 : idleRefreshHz === 10 ? 6 : 12;
    const batteryHours = Math.max(18, 36 - idlePenaltyHours);
    return {
      activeRefreshHz: 50,
      idleRefreshHz,
      pageTurnCpuMs: 2.6, // Native C mz_uncompress + direct LCDBitmap memcpy
      estimatedBatteryHours: batteryHours,
      estimatedAvgDrawMw: Math.round(2740 / batteryHours),
      ramFootprintKB: 92, // 3x 11.2KB buffers + 16KB zlib scratch + page LUT
      spiWritesPerMinIdle: 0,
    };
  }

  // Folio Reflowable .pdb / cached .epub with 3-buffer O(1) swap + deferred pre-render
  const idlePenaltyHours = idleRefreshHz === 4 ? 0 : idleRefreshHz === 10 ? 5 : 10;
  const batteryHours = Math.max(16, 30 - idlePenaltyHours);
  return {
    activeRefreshHz: 50,
    idleRefreshHz,
    pageTurnCpuMs: 4.1, // O(1) bitmap swap + deferred background pre-render
    estimatedBatteryHours: batteryHours,
    estimatedAvgDrawMw: Math.round(2740 / batteryHours),
    ramFootprintKB: 176, // 3x 11.2KB LCDBitmap + Regular/Italic/Bold trio + 3.6KB chunk + TOC
    spiWritesPerMinIdle: 0,
  };
}
