/**
 * Playdate 1-Bit Bitmap Font Converter (Typed Studio Module)
 * ==========================================================
 * Converts any desktop/web typeface (.ttf, .otf, .woff, .woff2, or preset)
 * into Panic Playdate `.fnt` + `-table-W-H.png` sprite sheets with proportional
 * advance widths, collision-guarded kerning, pixel-for-pixel 1-bit LCD preview,
 * and zero-dependency ZIP export.
 */

export const ASCII_CHARS: string[] = Array.from({ length: 95 }, (_, i) =>
  String.fromCharCode(32 + i)
);

const EXTRA_CHARS: string[] = [
  '·', '…', '–', '—', '‘', '’', '“', '”', '„', '‚', '‹', '›', '«', '»', '•', '¡',
  '¿', '§', '¶', '†', '‡', '°', '±', '×', '÷', '−', '©', '®', '™', '£', '€', '¥',
  '¢', 'ª', 'º', '¹', '²', '³', '¼', '½', '¾',
  'à', 'á', 'â', 'ã', 'ä', 'å', 'æ', 'ç', 'è', 'é', 'ê', 'ë', 'ì', 'í', 'î', 'ï',
  'ð', 'ñ', 'ò', 'ó', 'ô', 'õ', 'ö', 'ø', 'ù', 'ú', 'û', 'ü', 'ý', 'þ', 'ÿ', 'ß',
  'À', 'Á', 'Â', 'Ã', 'Ä', 'Å', 'Æ', 'Ç', 'È', 'É', 'Ê', 'Ë', 'Ì', 'Í', 'Î', 'Ï',
  'Ð', 'Ñ', 'Ò', 'Ó', 'Ô', 'Õ', 'Ö', 'Ø', 'Ù', 'Ú', 'Û', 'Ü', 'Ý', 'Þ', 'Ÿ',
  'œ', 'Œ',
  'ą', 'Ą', 'ć', 'Ć', 'ę', 'Ę', 'ł', 'Ł', 'ń', 'Ń', 'ś', 'Ś', 'ź', 'Ź', 'ż', 'Ż',
  'č', 'Č', 'ď', 'Ď', 'ě', 'Ě', 'ň', 'Ň', 'ř', 'Ř', 'š', 'Š', 'ť', 'Ť', 'ů', 'Ů', 'ž', 'Ž', 'đ', 'Đ',
  'ő', 'Ő', 'ű', 'Ű',
  'ă', 'Ă', 'ş', 'Ş', 'ţ', 'Ţ', 'ș', 'Ș', 'ț', 'Ț',
  'ğ', 'Ğ', 'ı', 'İ',
  'ā', 'Ā', 'ē', 'Ē', 'ī', 'Ī', 'ō', 'Ō', 'ū', 'Ū',
  'ė', 'Ė', 'į', 'Į', 'ų', 'Ų', '¬',
];

export const FOLIO_CHARSET: string[] = [...ASCII_CHARS, ...EXTRA_CHARS];

export interface FolioPackSize {
  id: string;
  suffix: string;
  cellW: number;
  cellH: number;
  label: string;
}

export const FOLIO_PACK_SIZES: FolioPackSize[] = [
  { id: 'small',  suffix: 'Small',  cellW: 26, cellH: 24, label: 'Small (24px)' },
  { id: 'medium', suffix: 'Medium', cellW: 30, cellH: 28, label: 'Medium (28px)' },
  { id: 'large',  suffix: 'Large',  cellW: 36, cellH: 33, label: 'Large (33px)' },
  { id: 'xlarge', suffix: 'XLarge', cellW: 40, cellH: 38, label: 'X-Lrg (38px)' },
  { id: 'jumbo',  suffix: 'Jumbo',  cellW: 46, cellH: 42, label: 'Jumbo (42px)' },
  { id: 'max',    suffix: 'Max',    cellW: 50, cellH: 46, label: 'Max (46px)' },
];

export interface SampleFontPreset {
  id: string;
  label: string;
  family: string;
  sizeScale: number;
  weight: number;
}

export const SAMPLE_FONT_PRESETS: SampleFontPreset[] = [
  { id: 'dejavu-serif',     label: 'DejaVu Serif',     family: '"DejaVu Serif", Georgia, serif', sizeScale: 0.70, weight: 400 },
  { id: 'liberation-serif', label: 'Liberation Serif', family: '"Liberation Serif", "Times New Roman", Georgia, serif', sizeScale: 0.78, weight: 400 },
  { id: 'dejavu-sans',      label: 'DejaVu Sans',      family: '"DejaVu Sans", system-ui, sans-serif', sizeScale: 0.69, weight: 400 },
  { id: 'pt-serif',         label: 'PT Serif',         family: '"PT Serif", Georgia, serif', sizeScale: 0.76, weight: 400 },
  { id: 'bitter',           label: 'Bitter',           family: '"Bitter", Georgia, serif', sizeScale: 0.70, weight: 600 },
];

export const DEFAULT_FONT_PREVIEW_TEXT =
  'Call me Ishmael. Some years ago—never mind how long precisely—To Wait · ÅÉŐ gjpqyçąę 0123456789';

export type CharsetMode = 'folio' | 'ascii';
export type PreviewViewMode = 'lcd' | 'zoom' | 'sheet';

export interface KerningPair {
  pair: string;
  delta: number;
}

export interface RenderedGlyph {
  ch: string;
  slot: number;
  rawAdv: number;
  lsb: number;
  inkW: number;
  padL: number;
  width: number;
  rowLeft: Int16Array | null;
  rowRight: Int16Array | null;
}

export interface RenderedPlaydateFont {
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  sheetWidth: number;
  sheetHeight: number;
  sheetCanvas: HTMLCanvasElement;
  maskBits: Uint8Array;
  charset: string[];
  glyphs: Map<string, RenderedGlyph>;
  glyphWidths: Map<string, number>;
  kerningPairs: KerningPair[];
  kerningMap: Map<string, number>;
  tracking: number;
  fntText: string;
}

const ASCII_UPPER = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
const ASCII_LOWER = new Set('abcdefghijklmnopqrstuvwxyz');
const ACCENT_UPPER = new Set('ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒŁŚĆŹŻČŘŠŽ');
const ACCENT_LOWER = new Set('àáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłśćźżčřšž');
const DIGITS = new Set('0123456789');
const OPEN_QUOTES = new Set('‘“„‚‹«("\'');
const CLOSE_PUNCT = new Set('.,:;!?’”›»)\'"—–');

const KERN_CHARS = Array.from(
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?\'' +
    '"‘’“”„‚‹›«»()—–ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłŁśŚćĆźŹżŻčČřŘšŠžŽ'
);

export function sanitizeFontBaseName(rawName: string): string {
  const cleaned = String(rawName || 'CustomFont')
    .replace(/\.[^.]+$/, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
    .slice(0, 32);
  return cleaned || 'CustomFont';
}

export function isSafeKernPair(a: string, b: string): boolean {
  if (a === ' ' || b === ' ') return false;
  if (a === '-' && b === '-') return false;
  const aUp = ASCII_UPPER.has(a) || ACCENT_UPPER.has(a);
  const bUp = ASCII_UPPER.has(b) || ACCENT_UPPER.has(b);
  const aLo = ASCII_LOWER.has(a) || ACCENT_LOWER.has(a);
  const bLo = ASCII_LOWER.has(b) || ACCENT_LOWER.has(b);
  const aLet = aUp || aLo;
  const bLet = bUp || bLo;

  if ((ASCII_UPPER.has(a) || ASCII_LOWER.has(a)) && bLet) {
    if (ASCII_LOWER.has(a) && ACCENT_UPPER.has(b)) return false;
    return true;
  }
  if ((ACCENT_UPPER.has(a) || ACCENT_LOWER.has(a)) && ASCII_LOWER.has(b)) return true;
  if (aLet && CLOSE_PUNCT.has(b)) return true;
  if ((OPEN_QUOTES.has(a) || a === '’') && bLet) return true;
  if (DIGITS.has(a) && (DIGITS.has(b) || b === '.' || b === ',')) return true;
  return false;
}

export function computeCellDimensions(cellH: number): { cellW: number; cellH: number } {
  const clampedH = Math.max(14, Math.min(56, Math.round(cellH || 28)));
  const match = FOLIO_PACK_SIZES.find((s) => s.cellH === clampedH);
  if (match) return { cellW: match.cellW, cellH: match.cellH };
  const cellW = Math.max(16, Math.ceil((clampedH * 1.12) / 2) * 2);
  return { cellW, cellH: clampedH };
}

export function serializePlaydateFnt(
  charset: string[],
  glyphWidths: Map<string, number>,
  kerningPairs: KerningPair[],
  tracking = 0
): string {
  const lines: string[] = [`tracking=${Math.round(tracking)}`];
  for (const ch of charset) {
    const key = ch === ' ' ? 'space' : ch;
    const w = Math.max(1, Math.round(glyphWidths.get(ch) ?? 4));
    lines.push(`${key}\t${w}`);
  }
  for (const p of kerningPairs) {
    if (!p.pair || p.pair === '--' || !p.delta) continue;
    lines.push(`${p.pair}\t${Math.round(p.delta)}`);
  }
  return lines.join('\n') + '\n';
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildZipArchive(entries: Array<{ name: string; data: Uint8Array | string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const rawBytes = entry.data instanceof Uint8Array ? entry.data : encoder.encode(entry.data);
    const crc = crc32(rawBytes);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfv = new DataView(lfh.buffer);
    lfv.setUint32(0, 0x04034b50, true);
    lfv.setUint16(4, 20, true);
    lfv.setUint16(6, 0x0800, true);
    lfv.setUint16(8, 0, true);
    lfv.setUint32(14, crc, true);
    lfv.setUint32(18, rawBytes.length, true);
    lfv.setUint32(22, rawBytes.length, true);
    lfv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cdh.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, rawBytes.length, true);
    cdv.setUint32(24, rawBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    localParts.push(lfh, rawBytes);
    cdParts.push(cdh);
    offset += lfh.length + rawBytes.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

function minHorizontalClearance(
  ga: RenderedGlyph,
  gb: RenderedGlyph,
  offset: number,
  cellH: number
): number {
  if (!ga.rowRight || !gb.rowLeft) return 999;
  let minGap = 999;
  for (let y = 0; y < cellH; y++) {
    const rA = ga.rowRight[y];
    if (rA < -1000) continue;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= cellH) continue;
      const lB = gb.rowLeft[ny];
      if (lB > 1000) continue;
      const gap = offset + lB - rA - 1;
      if (gap < minGap) minGap = gap;
    }
  }
  return minGap;
}

export interface RenderBitmapFontOptions {
  fontFamily: string;
  weight?: number;
  style?: 'normal' | 'italic';
  cellW?: number;
  cellH: number;
  sizeScale?: number;
  threshold?: number;
  tracking?: number;
  charsetMode?: CharsetMode;
  enableKerning?: boolean;
}

export function renderPlaydateBitmapFont(opts: RenderBitmapFontOptions): RenderedPlaydateFont {
  const charset = opts.charsetMode === 'ascii' ? ASCII_CHARS : FOLIO_CHARSET;
  const cols = 16;
  const rows = Math.ceil(charset.length / cols);
  const dims =
    opts.cellW && opts.cellH
      ? { cellW: Math.round(opts.cellW), cellH: Math.round(opts.cellH) }
      : computeCellDimensions(opts.cellH);
  const { cellW, cellH } = dims;
  const sizeScale = Math.max(0.5, Math.min(0.92, opts.sizeScale ?? 0.72));
  const fontSizePx = Number((cellH * sizeScale).toFixed(2));
  const weight = opts.weight ?? 400;
  const style = opts.style === 'italic' ? 'italic' : 'normal';
  const threshold = Math.max(40, Math.min(230, Math.round(opts.threshold ?? 124)));
  const tracking = Math.max(-2, Math.min(4, Math.round(opts.tracking ?? 0)));
  const enableKerning = opts.enableKerning !== false;

  const fontCss = `${style === 'italic' ? 'italic ' : ''}${weight} ${fontSizePx}px ${opts.fontFamily}`;

  const scratchW = cellW * 3;
  const scratchH = cellH * 2;
  const scratch = document.createElement('canvas');
  scratch.width = scratchW;
  scratch.height = scratchH;
  const sctx = scratch.getContext('2d', { willReadFrequently: true })!;
  sctx.font = fontCss;
  sctx.textBaseline = 'alphabetic';
  sctx.textAlign = 'left';

  const capSample = sctx.measureText('ÅÉŐŠH');
  const descSample = sctx.measureText('gjpqyçąę');
  const topAsc = Math.ceil(capSample.actualBoundingBoxAscent || fontSizePx * 0.84);
  const botDesc = Math.ceil(descSample.actualBoundingBoxDescent || fontSizePx * 0.25);
  const extraV = cellH - (topAsc + botDesc);
  const baselineY = Math.min(
    cellH - botDesc,
    Math.max(topAsc, Math.round(topAsc + Math.floor(extraV * 0.55)))
  );
  const originX = Math.floor(cellW * 0.75);

  const sheet = document.createElement('canvas');
  sheet.width = cols * cellW;
  sheet.height = rows * cellH;
  const outCtx = sheet.getContext('2d', { willReadFrequently: true })!;
  const sheetImg = outCtx.createImageData(sheet.width, sheet.height);
  const sheetData = sheetImg.data;
  const maskBits = new Uint8Array(sheet.width * sheet.height);

  const glyphs = new Map<string, RenderedGlyph>();
  const glyphWidths = new Map<string, number>();

  for (let idx = 0; idx < charset.length; idx++) {
    const ch = charset[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cellOriginX = col * cellW;
    const cellOriginY = row * cellH;
    const rawAdv = sctx.measureText(ch).width;

    if (ch === ' ') {
      const minSpace = Math.max(4, Math.round(fontSizePx * 0.27));
      const spaceW = Math.min(cellW, Math.max(minSpace, Math.round(rawAdv * 1.05)));
      glyphs.set(ch, {
        ch,
        slot: idx,
        rawAdv,
        lsb: 0,
        inkW: 0,
        padL: 0,
        width: spaceW,
        rowLeft: null,
        rowRight: null,
      });
      glyphWidths.set(ch, spaceW);
      continue;
    }

    sctx.clearRect(0, 0, scratchW, scratchH);
    sctx.font = fontCss;
    sctx.fillStyle = '#000000';
    sctx.fillText(ch, originX, baselineY);

    const img = sctx.getImageData(0, 0, scratchW, cellH).data;
    let minX = scratchW;
    let maxX = -1;

    for (let y = 0; y < cellH; y++) {
      const rowBase = y * scratchW * 4;
      for (let x = 0; x < scratchW; x++) {
        if (img[rowBase + x * 4 + 3] >= threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }

    if (maxX < minX) {
      const fallbackW = Math.max(4, Math.min(cellW, Math.round(rawAdv)));
      glyphs.set(ch, {
        ch,
        slot: idx,
        rawAdv,
        lsb: 0,
        inkW: 0,
        padL: 0,
        width: fallbackW,
        rowLeft: null,
        rowRight: null,
      });
      glyphWidths.set(ch, fallbackW);
      continue;
    }

    const lsb = minX - originX;
    const inkW = maxX - minX + 1;
    let padL = Math.max(0, Math.round(lsb));
    if (padL + inkW > cellW) padL = Math.max(0, cellW - inkW);

    const idealCellAdvance = Math.round(rawAdv + (padL - lsb));
    let glyphW = Math.max(padL + inkW, idealCellAdvance);
    if (padL === 0 && glyphW === inkW && glyphW < cellW && !'—–-_'.includes(ch)) {
      glyphW += 1;
    }
    glyphW = Math.min(cellW, Math.max(1, glyphW));

    const rowLeft = new Int16Array(cellH).fill(32767);
    const rowRight = new Int16Array(cellH).fill(-32768);
    const drawInkW = Math.min(inkW, cellW - padL);

    for (let y = 0; y < cellH; y++) {
      const srcRow = y * scratchW * 4;
      const dstRowPx = (cellOriginY + y) * sheet.width;
      for (let dx = 0; dx < drawInkW; dx++) {
        if (img[srcRow + (minX + dx) * 4 + 3] >= threshold) {
          const cellX = padL + dx;
          const pxOffset = dstRowPx + cellOriginX + cellX;
          maskBits[pxOffset] = 1;
          const dstIdx = pxOffset * 4;
          sheetData[dstIdx] = 0;
          sheetData[dstIdx + 1] = 0;
          sheetData[dstIdx + 2] = 0;
          sheetData[dstIdx + 3] = 255;
          if (cellX < rowLeft[y]) rowLeft[y] = cellX;
          if (cellX > rowRight[y]) rowRight[y] = cellX;
        }
      }
    }

    glyphs.set(ch, {
      ch,
      slot: idx,
      rawAdv,
      lsb,
      inkW: drawInkW,
      padL,
      width: glyphW,
      rowLeft,
      rowRight,
    });
    glyphWidths.set(ch, glyphW);
  }

  outCtx.putImageData(sheetImg, 0, 0);

  const kerningPairs: KerningPair[] = [];
  const kerningMap = new Map<string, number>();

  if (enableKerning) {
    const avail = KERN_CHARS.filter((ch) => Boolean(glyphs.get(ch)?.rowRight));
    for (const a of avail) {
      const ga = glyphs.get(a)!;
      for (const b of avail) {
        if (!isSafeKernPair(a, b)) continue;
        const gb = glyphs.get(b)!;
        const pairAdv = sctx.measureText(a + b).width;
        const rawKern = pairAdv - (ga.rawAdv + gb.rawAdv);
        const idealDelta = ga.rawAdv + rawKern + gb.lsb - ga.lsb;
        const baseDelta = ga.width + gb.padL - ga.padL;
        let k = Math.max(-5, Math.min(3, Math.round(idealDelta - baseDelta)));

        const minAllowedGap = a === '—' || b === '—' || a === '–' || b === '–' ? 0 : 1;
        const baseGap = minHorizontalClearance(ga, gb, ga.width, cellH);
        if (k < 0) {
          while (k < 0 && minHorizontalClearance(ga, gb, ga.width + k, cellH) < minAllowedGap) {
            k += 1;
          }
        } else if (baseGap < minAllowedGap && a !== '—' && b !== '—' && a !== '–' && b !== '–') {
          while (k < 2 && minHorizontalClearance(ga, gb, ga.width + k, cellH) < minAllowedGap) {
            k += 1;
          }
        }
        if (k !== 0) {
          const pair = a + b;
          kerningPairs.push({ pair, delta: k });
          kerningMap.set(pair, k);
        }
      }
    }
  }

  const fntText = serializePlaydateFnt(charset, glyphWidths, kerningPairs, tracking);

  return {
    cellW,
    cellH,
    cols,
    rows,
    sheetWidth: sheet.width,
    sheetHeight: sheet.height,
    sheetCanvas: sheet,
    maskBits,
    charset,
    glyphs,
    glyphWidths,
    kerningPairs,
    kerningMap,
    tracking,
    fntText,
  };
}

export function drawPlaydateFontPreview(
  canvas: HTMLCanvasElement,
  fontData: RenderedPlaydateFont,
  text: string,
  opts: { inverted?: boolean; viewMode?: PreviewViewMode } = {}
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const inverted = Boolean(opts.inverted);
  const viewMode = opts.viewMode ?? 'lcd';

  const bg = inverted ? '#1a1918' : '#b7b5ad';
  const fg = inverted ? '#b7b5ad' : '#1a1918';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  if (viewMode === 'sheet') {
    const pad = 8;
    const scale = Math.min((w - pad * 2) / fontData.sheetWidth, (h - pad * 2) / fontData.sheetHeight);
    const drawW = Math.max(1, Math.floor(fontData.sheetWidth * scale));
    const drawH = Math.max(1, Math.floor(fontData.sheetHeight * scale));
    const ox = Math.floor((w - drawW) / 2);
    const oy = Math.floor((h - drawH) / 2);

    const off = document.createElement('canvas');
    off.width = fontData.sheetWidth;
    off.height = fontData.sheetHeight;
    const octx = off.getContext('2d')!;
    const id = octx.createImageData(off.width, off.height);
    const fgRgb = inverted ? [183, 181, 173] : [26, 25, 24];
    for (let i = 0; i < fontData.maskBits.length; i++) {
      if (fontData.maskBits[i]) {
        const p = i * 4;
        id.data[p] = fgRgb[0];
        id.data[p + 1] = fgRgb[1];
        id.data[p + 2] = fgRgb[2];
        id.data[p + 3] = 255;
      }
    }
    octx.putImageData(id, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, ox, oy, drawW, drawH);
    return;
  }

  const scale = viewMode === 'zoom' ? 2 : 1;
  const logicalW = Math.floor(w / scale);
  const logicalH = Math.floor(h / scale);
  const marginX = viewMode === 'zoom' ? 8 : 14;
  const marginY = viewMode === 'zoom' ? 8 : 12;
  const maxLineW = logicalW - marginX * 2;
  const lineStep = fontData.cellH + 2;

  const measureWord = (str: string) => {
    let total = 0;
    let prev: string | null = null;
    for (const ch of str) {
      if (prev !== null) total += fontData.kerningMap.get(prev + ch) ?? 0;
      const g = fontData.glyphs.get(ch) ?? fontData.glyphs.get(' ');
      total += (g ? g.width : 6) + fontData.tracking;
      prev = ch;
    }
    return total;
  };

  const lines: string[] = [];
  for (const para of (text || DEFAULT_FONT_PREVIEW_TEXT).split(/\r?\n/)) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    let cur = '';
    for (const word of words) {
      const cand = cur ? `${cur} ${word}` : word;
      if (cur && measureWord(cand) > maxLineW) {
        lines.push(cur);
        cur = word;
      } else {
        cur = cand;
      }
    }
    if (cur) lines.push(cur);
  }

  ctx.fillStyle = fg;
  const maxLines = Math.max(1, Math.floor((logicalH - marginY * 2) / lineStep));
  for (let li = 0; li < Math.min(lines.length, maxLines); li++) {
    let penX = marginX;
    const topY = marginY + li * lineStep;
    let prev: string | null = null;
    for (const ch of lines[li]) {
      if (prev !== null) penX += fontData.kerningMap.get(prev + ch) ?? 0;
      const g = fontData.glyphs.get(ch) ?? fontData.glyphs.get(' ');
      if (!g) {
        penX += 6;
        prev = ch;
        continue;
      }
      const col = g.slot % fontData.cols;
      const row = Math.floor(g.slot / fontData.cols);
      const sx0 = col * fontData.cellW;
      const sy0 = row * fontData.cellH;
      const scanW = Math.min(g.width + 2, fontData.cellW);
      for (let py = 0; py < fontData.cellH; py++) {
        const srcRow = (sy0 + py) * fontData.sheetWidth;
        const yy = (topY + py) * scale;
        if (yy >= h) break;
        for (let px = 0; px < scanW; px++) {
          if (fontData.maskBits[srcRow + sx0 + px]) {
            const xx = (penX + px) * scale;
            if (xx >= 0 && xx < w) ctx.fillRect(xx, yy, scale, scale);
          }
        }
      }
      penX += g.width + fontData.tracking;
      prev = ch;
    }
  }
}

export function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PNG sprite sheet.'));
        return;
      }
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, 'image/png');
  });
}

export async function exportPlaydateFontPackZip(params: {
  fontName: string;
  exportMode: 'single' | 'pack';
  rendered: RenderedPlaydateFont;
  fontFamily: string;
  italicFamily?: string;
  boldFamily?: string;
  weight?: number;
  sizeScale: number;
  threshold: number;
  tracking: number;
  charsetMode: CharsetMode;
  enableKerning: boolean;
  onProgress?: (done: number, total: number, stem: string) => void;
}): Promise<{ fileName: string; zipBytes: Uint8Array }> {
  const baseName = sanitizeFontBaseName(params.fontName);
  const entries: Array<{ name: string; data: Uint8Array | string }> = [];

  if (params.exportMode === 'single') {
    const pngBytes = await canvasToPngBytes(params.rendered.sheetCanvas);
    const stem = `${baseName}-${params.rendered.cellH}`;
    entries.push({ name: `${stem}.fnt`, data: params.rendered.fntText });
    entries.push({
      name: `${stem}-table-${params.rendered.cellW}-${params.rendered.cellH}.png`,
      data: pngBytes,
    });
    return {
      fileName: `${stem}-playdate-font.zip`,
      zipBytes: buildZipArchive(entries),
    };
  }

  const variants = [
    { suffix: '', style: 'normal' as const, weight: params.weight ?? 400, family: params.fontFamily },
    { suffix: '-Italic', style: 'italic' as const, weight: params.weight ?? 400, family: params.italicFamily || params.fontFamily },
    { suffix: '-Bold', style: 'normal' as const, weight: 700, family: params.boldFamily || params.fontFamily },
  ];

  const total = FOLIO_PACK_SIZES.length * variants.length;
  let done = 0;

  for (const sz of FOLIO_PACK_SIZES) {
    for (const v of variants) {
      const stem = `Folio-${baseName}-${sz.suffix}${v.suffix}`;
      const r = renderPlaydateBitmapFont({
        fontFamily: v.family,
        weight: v.weight,
        style: v.style,
        cellW: sz.cellW,
        cellH: sz.cellH,
        sizeScale: params.sizeScale,
        threshold: v.suffix === '-Italic' ? Math.max(70, params.threshold - 4) : params.threshold,
        tracking: params.tracking,
        charsetMode: params.charsetMode,
        enableKerning: params.enableKerning,
      });
      const pngBytes = await canvasToPngBytes(r.sheetCanvas);
      entries.push({ name: `fonts/folio/${stem}.fnt`, data: r.fntText });
      entries.push({
        name: `fonts/folio/${stem}-table-${sz.cellW}-${sz.cellH}.png`,
        data: pngBytes,
      });
      done++;
      params.onProgress?.(done, total, stem);
      await new Promise((res) => setTimeout(res, 0));
    }
  }

  entries.push({
    name: 'README.txt',
    data: [
      `Folio Playdate Font Pack — ${baseName}`,
      '',
      '1. Copy fonts/folio/* into your Folio source/fonts/folio/ folder.',
      '2. Add to FONT_FAMILIES in source/main.lua:',
      `   { name = "${baseName}", prefix = "fonts/folio/Folio-${baseName}" },`,
      '3. Rebuild with pdc.',
      '',
    ].join('\n'),
  });

  return {
    fileName: `Folio-${baseName}-Playdate-Fonts.zip`,
    zipBytes: buildZipArchive(entries),
  };
}
