/**
 * Folio Playdate 1-Bit Font Converter (Zero-Dependency Static Module)
 * ===================================================================
 * Converts any desktop/web font (.ttf, .otf, .woff, .woff2, or preset family)
 * into authentic Panic Playdate `.fnt` + `-table-W-H.png` 1-bit bitmap font packs
 * locally in the browser using Canvas 2D and a pure-JS ZIP builder.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FolioFontConverter = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ASCII_CHARS = Array.from({ length: 95 }, function (_, i) {
    return String.fromCharCode(32 + i);
  });

  const EXTRA_CHARS = [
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

  const FOLIO_CHARSET = ASCII_CHARS.concat(EXTRA_CHARS); // 272 glyphs = 16 x 17

  const FOLIO_SIZES = [
    { id: 'small',  suffix: 'Small',  cellW: 26, cellH: 24, label: 'Small (24px)' },
    { id: 'medium', suffix: 'Medium', cellW: 30, cellH: 28, label: 'Medium (28px)' },
    { id: 'large',  suffix: 'Large',  cellW: 36, cellH: 33, label: 'Large (33px)' },
    { id: 'xlarge', suffix: 'XLarge', cellW: 40, cellH: 38, label: 'X-Lrg (38px)' },
    { id: 'jumbo',  suffix: 'Jumbo',  cellW: 46, cellH: 42, label: 'Jumbo (42px)' },
    { id: 'max',    suffix: 'Max',    cellW: 50, cellH: 46, label: 'Max (46px)' },
  ];

  const SAMPLE_FONT_PRESETS = [
    { id: 'dejavu-serif',     label: 'DejaVu Serif',     family: '"DejaVu Serif", Georgia, serif', sizeScale: 0.70, weight: 400 },
    { id: 'liberation-serif', label: 'Liberation Serif', family: '"Liberation Serif", "Times New Roman", Georgia, serif', sizeScale: 0.78, weight: 400 },
    { id: 'dejavu-sans',      label: 'DejaVu Sans',      family: '"DejaVu Sans", -apple-system, BlinkMacSystemFont, sans-serif', sizeScale: 0.69, weight: 400 },
    { id: 'georgia',          label: 'Georgia (Book)',   family: 'Georgia, "Times New Roman", serif', sizeScale: 0.72, weight: 400 },
    { id: 'palatino',         label: 'Iowan / Palatino', family: '"Iowan Old Style", "Palatino Linotype", Georgia, serif', sizeScale: 0.72, weight: 400 },
  ];

  const DEFAULT_PREVIEW_TEXT =
    'Call me Ishmael. Some years ago—never mind how long precisely—having little or no money in my purse, I thought I would sail about a little. To Wait · ÅÉŐ gjpqyçąę 0123456789';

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

  function sanitizeFontBaseName(rawName) {
    const cleaned = String(rawName || 'CustomFont')
      .replace(/\.[^.]+$/, '')
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(function (part) {
        return part.charAt(0).toUpperCase() + part.slice(1);
      })
      .join('')
      .slice(0, 32);
    return cleaned || 'CustomFont';
  }

  function isSafeKernPair(a, b) {
    if (a === ' ' || b === ' ') return false;
    if (a === '-' && b === '-') return false; // '--' is a comment in Playdate .fnt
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

  function getCharset(mode) {
    return mode === 'ascii' ? ASCII_CHARS.slice() : FOLIO_CHARSET.slice();
  }

  function computeCellDimensions(cellH) {
    const clampedH = Math.max(14, Math.min(56, Math.round(Number(cellH) || 28)));
    const match = FOLIO_SIZES.find(function (s) {
      return s.cellH === clampedH;
    });
    if (match) {
      return { cellW: match.cellW, cellH: match.cellH };
    }
    // Generous proportional width (~1.1x height, rounded to even integer) for wide glyphs like M, W, —
    const cellW = Math.max(16, Math.ceil((clampedH * 1.12) / 2) * 2);
    return { cellW: cellW, cellH: clampedH };
  }

  function minHorizontalClearance(ga, gb, offset, cellH) {
    if (!ga || !gb || !ga.rowRight || !gb.rowLeft) return 999;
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

  /**
   * Serializes a Playdate `.fnt` text specification from measured glyph widths & kerning pairs.
   * Strictly enforces Playdate `.fnt` grammar:
   *   1. `tracking=<N>`
   *   2. All glyph widths in exact sprite-sheet order (`space` for U+0020)
   *   3. Non-zero kerning pairs (never emitting `--` comment collision)
   */
  function serializePlaydateFnt(charset, glyphWidths, kerningPairs, tracking) {
    const t = Number.isFinite(tracking) ? Math.round(tracking) : 0;
    const lines = ['tracking=' + t];
    for (let i = 0; i < charset.length; i++) {
      const ch = charset[i];
      const key = ch === ' ' ? 'space' : ch;
      const w = Math.max(1, Math.round(glyphWidths.get(ch) || 4));
      lines.push(key + '\t' + w);
    }
    if (Array.isArray(kerningPairs)) {
      for (let i = 0; i < kerningPairs.length; i++) {
        const p = kerningPairs[i];
        if (!p || !p.pair || p.pair === '--' || !p.delta) continue;
        lines.push(p.pair + '\t' + Math.round(p.delta));
      }
    }
    return lines.join('\n') + '\n';
  }

  /**
   * Pure-JS CRC-32 (IEEE 802.3) for zero-dependency ZIP & PNG encoding.
   */
  const CRC_TABLE = (function () {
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

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  /**
   * Builds a standards-compliant uncompressed (STORE) ZIP archive in pure JS.
   * Accepts `[{ name: string, data: Uint8Array | string }]`.
   */
  function buildZipArchive(entries) {
    const encoder = new TextEncoder();
    const localParts = [];
    const cdParts = [];
    let offset = 0;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const nameBytes = encoder.encode(entry.name);
      const rawBytes =
        entry.data instanceof Uint8Array
          ? entry.data
          : encoder.encode(String(entry.data || ''));
      const crc = crc32(rawBytes);

      const lfh = new Uint8Array(30 + nameBytes.length);
      const lfv = new DataView(lfh.buffer);
      lfv.setUint32(0, 0x04034b50, true);
      lfv.setUint16(4, 20, true);
      lfv.setUint16(6, 0x0800, true); // UTF-8 filenames
      lfv.setUint16(8, 0, true); // STORE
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

    let cdSize = 0;
    for (let i = 0; i < cdParts.length; i++) cdSize += cdParts[i].length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    const out = new Uint8Array(offset + cdSize + eocd.length);
    let cursor = 0;
    for (let i = 0; i < localParts.length; i++) {
      out.set(localParts[i], cursor);
      cursor += localParts[i].length;
    }
    for (let i = 0; i < cdParts.length; i++) {
      out.set(cdParts[i], cursor);
      cursor += cdParts[i].length;
    }
    out.set(eocd, cursor);
    return out;
  }

  /**
   * Rasterizes a font into a genuine 1-bit Playdate sprite sheet + `.fnt` text + kerning map.
   * Requires a browser Canvas environment (`document.createElement('canvas')`).
   */
  function renderBitmapFont(options) {
    const opts = options || {};
    const charset = getCharset(opts.charsetMode || 'folio');
    const cols = 16;
    const rows = Math.ceil(charset.length / cols);
    const dims =
      opts.cellW && opts.cellH
        ? { cellW: Math.round(opts.cellW), cellH: Math.round(opts.cellH) }
        : computeCellDimensions(opts.cellH || 28);
    const cellW = dims.cellW;
    const cellH = dims.cellH;
    const sizeScale = Math.max(0.5, Math.min(0.92, Number(opts.sizeScale) || 0.72));
    const fontSizePx = Number((opts.fontSizePx || cellH * sizeScale).toFixed(2));
    const weight = opts.weight || 400;
    const style = opts.style === 'italic' ? 'italic' : 'normal';
    const fontFamily = opts.fontFamily || 'Georgia, serif';
    const threshold = Math.max(40, Math.min(230, Math.round(Number(opts.threshold) || 124)));
    const tracking = Math.max(-2, Math.min(4, Math.round(Number(opts.tracking) || 0)));
    const enableKerning = opts.enableKerning !== false;

    const fontCss = (style === 'italic' ? 'italic ' : '') + weight + ' ' + fontSizePx + 'px ' + fontFamily;

    const scratchW = cellW * 3;
    const scratchH = cellH * 2;
    const scratch = document.createElement('canvas');
    scratch.width = scratchW;
    scratch.height = scratchH;
    const sctx = scratch.getContext('2d', { willReadFrequently: true });
    sctx.font = fontCss;
    sctx.textBaseline = 'alphabetic';
    sctx.textAlign = 'left';

    const capSample = sctx.measureText('ÅÉŐŠH');
    const descSample = sctx.measureText('gjpqyçąę');
    const topAsc = Math.ceil(capSample.actualBoundingBoxAscent || fontSizePx * 0.84);
    const botDesc = Math.ceil(descSample.actualBoundingBoxDescent || fontSizePx * 0.25);
    const totalSpan = topAsc + botDesc;
    const extraV = cellH - totalSpan;
    const baselineY = Math.min(
      cellH - botDesc,
      Math.max(topAsc, Math.round(topAsc + Math.floor(extraV * 0.55)))
    );
    const originX = Math.floor(cellW * 0.75);

    const sheet = document.createElement('canvas');
    sheet.width = cols * cellW;
    sheet.height = rows * cellH;
    const outCtx = sheet.getContext('2d', { willReadFrequently: true });
    const sheetImg = outCtx.createImageData(sheet.width, sheet.height);
    const sheetData = sheetImg.data;
    const maskBits = new Uint8Array(sheet.width * sheet.height);

    const glyphs = new Map();
    const glyphWidths = new Map();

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
          ch: ch,
          slot: idx,
          rawAdv: rawAdv,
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
      let minY = cellH;
      let maxY = -1;

      for (let y = 0; y < cellH; y++) {
        const rowBase = y * scratchW * 4;
        for (let x = 0; x < scratchW; x++) {
          if (img[rowBase + x * 4 + 3] >= threshold) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (maxX < minX) {
        const fallbackW = Math.max(4, Math.min(cellW, Math.round(rawAdv)));
        glyphs.set(ch, {
          ch: ch,
          slot: idx,
          rawAdv: rawAdv,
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
      if (padL + inkW > cellW) {
        padL = Math.max(0, cellW - inkW);
      }

      const shiftRight = padL - lsb;
      const idealCellAdvance = Math.round(rawAdv + shiftRight);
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
          const sx = minX + dx;
          if (img[srcRow + sx * 4 + 3] >= threshold) {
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
        ch: ch,
        slot: idx,
        rawAdv: rawAdv,
        lsb: lsb,
        inkW: drawInkW,
        padL: padL,
        width: glyphW,
        rowLeft: rowLeft,
        rowRight: rowRight,
      });
      glyphWidths.set(ch, glyphW);
    }

    outCtx.putImageData(sheetImg, 0, 0);

    const kerningPairs = [];
    const kerningMap = new Map();

    if (enableKerning) {
      const availKern = KERN_CHARS.filter(function (ch) {
        const g = glyphs.get(ch);
        return Boolean(g && g.rowRight);
      });

      for (let i = 0; i < availKern.length; i++) {
        const a = availKern[i];
        const ga = glyphs.get(a);
        for (let j = 0; j < availKern.length; j++) {
          const b = availKern[j];
          if (!isSafeKernPair(a, b)) continue;
          const gb = glyphs.get(b);
          const pairAdv = sctx.measureText(a + b).width;
          const rawKern = pairAdv - (ga.rawAdv + gb.rawAdv);

          const idealDelta = ga.rawAdv + rawKern + gb.lsb - ga.lsb;
          const baseDelta = ga.width + gb.padL - ga.padL;
          let k = Math.round(idealDelta - baseDelta);
          k = Math.max(-5, Math.min(3, k));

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
            kerningPairs.push({ pair: pair, delta: k });
            kerningMap.set(pair, k);
          }
        }
      }
    }

    const fntText = serializePlaydateFnt(charset, glyphWidths, kerningPairs, tracking);

    return {
      cellW: cellW,
      cellH: cellH,
      cols: cols,
      rows: rows,
      sheetWidth: sheet.width,
      sheetHeight: sheet.height,
      sheetCanvas: sheet,
      maskBits: maskBits,
      charset: charset,
      glyphs: glyphs,
      glyphWidths: glyphWidths,
      kerningPairs: kerningPairs,
      kerningMap: kerningMap,
      tracking: tracking,
      fntText: fntText,
    };
  }

  /**
   * Blits authentic pixel-for-pixel 1-bit text using a rendered Playdate bitmap font
   * onto a 400x240 Playdate LCD preview canvas (supports 1:1, 2x pixel zoom, and Glyph Sheet view).
   */
  function drawBitmapFontPreview(canvas, fontData, text, opts) {
    if (!canvas || !fontData) return;
    const o = opts || {};
    const inverted = Boolean(o.inverted);
    const viewMode = o.viewMode || 'lcd'; // 'lcd' | 'zoom' | 'sheet'
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;

    const bg = inverted ? '#1a1918' : '#b7b5ad';
    const fg = inverted ? '#b7b5ad' : '#1a1918';
    const gridColor = inverted ? 'rgba(183, 181, 173, 0.18)' : 'rgba(26, 25, 24, 0.14)';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (viewMode === 'sheet') {
      // Draw the raw Playdate glyph sprite sheet fitted cleanly into 400x240
      const pad = 10;
      const availW = w - pad * 2;
      const availH = h - pad * 2;
      const scale = Math.min(availW / fontData.sheetWidth, availH / fontData.sheetHeight);
      const drawW = Math.max(1, Math.floor(fontData.sheetWidth * scale));
      const drawH = Math.max(1, Math.floor(fontData.sheetHeight * scale));
      const ox = Math.floor((w - drawW) / 2);
      const oy = Math.floor((h - drawH) / 2);

      // Tint monochrome pixels onto LCD
      const off = document.createElement('canvas');
      off.width = fontData.sheetWidth;
      off.height = fontData.sheetHeight;
      const octx = off.getContext('2d');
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

      // Subtle cell boundary frame
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(ox + 0.5, oy + 0.5, drawW - 1, drawH - 1);
      return;
    }

    const scale = viewMode === 'zoom' ? 2 : 1;
    const logicalW = Math.floor(w / scale);
    const logicalH = Math.floor(h / scale);
    const marginX = viewMode === 'zoom' ? 8 : 16;
    const marginY = viewMode === 'zoom' ? 8 : 14;
    const maxLineW = logicalW - marginX * 2;
    const lineStep = fontData.cellH + 2;

    function measureWord(str) {
      let total = 0;
      let prev = null;
      for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (prev !== null) {
          total += fontData.kerningMap.get(prev + ch) || 0;
        }
        const g = fontData.glyphs.get(ch) || fontData.glyphs.get(' ');
        total += (g ? g.width : 6) + fontData.tracking;
        prev = ch;
      }
      return total;
    }

    // Wrap text cleanly into Playdate screen lines
    const rawParagraphs = String(text || DEFAULT_PREVIEW_TEXT).split(/\r?\n/);
    const lines = [];
    for (let p = 0; p < rawParagraphs.length; p++) {
      const words = rawParagraphs[p].trim().split(/\s+/).filter(Boolean);
      let current = '';
      for (let wi = 0; wi < words.length; wi++) {
        const candidate = current ? current + ' ' + words[wi] : words[wi];
        if (current && measureWord(candidate) > maxLineW) {
          lines.push(current);
          current = words[wi];
        } else {
          current = candidate;
        }
      }
      if (current) lines.push(current);
    }

    ctx.fillStyle = fg;
    const maxLines = Math.max(1, Math.floor((logicalH - marginY * 2) / lineStep));
    const drawLines = lines.slice(0, maxLines);

    for (let li = 0; li < drawLines.length; li++) {
      const line = drawLines[li];
      let penX = marginX;
      const topY = marginY + li * lineStep;
      let prev = null;

      for (let ci = 0; ci < line.length; ci++) {
        const ch = line[ci];
        if (prev !== null) {
          penX += fontData.kerningMap.get(prev + ch) || 0;
        }
        const g = fontData.glyphs.get(ch) || fontData.glyphs.get(' ');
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
              if (xx >= 0 && xx < w) {
                ctx.fillRect(xx, yy, scale, scale);
              }
            }
          }
        }

        penX += g.width + fontData.tracking;
        prev = ch;
      }
    }
  }

  function canvasToPngBytes(canvas) {
    return new Promise(function (resolve, reject) {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob(function (blob) {
          if (!blob) {
            reject(new Error('Failed to encode PNG sprite sheet.'));
            return;
          }
          blob.arrayBuffer().then(function (buf) {
            resolve(new Uint8Array(buf));
          }, reject);
        }, 'image/png');
      } else {
        const dataUrl = canvas.toDataURL('image/png');
        const b64 = dataUrl.split(',')[1] || '';
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        resolve(out);
      }
    });
  }

  function buildReadmeText(baseName, mode, sizeSummary) {
    const safePrefix = 'Folio-' + baseName;
    return [
      'Folio Playdate 1-Bit Font Pack — ' + baseName,
      '==================================================',
      '',
      'Generated locally by the Folio Playdate Font Converter.',
      'Mode: ' + (mode === 'pack' ? 'Full Folio 6-Size Pack (Small–Max, Regular/Italic/Bold)' : 'Single Size (' + sizeSummary + ')'),
      '',
      'HOW TO USE IN PLAYDATE SDK / FOLIO:',
      '1. Copy the .fnt and -table-W-H.png files into your Playdate project',
      '   (for Folio custom builds: source/fonts/folio/).',
      '2. For a full Folio 6-size pack, add one line to FONT_FAMILIES in source/main.lua:',
      '   { name = "' + baseName + '", prefix = "fonts/folio/' + safePrefix + '" },',
      '3. Build with pdc as usual — pdc compiles .fnt + PNG sheets into Playdate .pft fonts.',
      '',
      'Want to read a book in this font right now without the Playdate SDK?',
      'Click "Use in Book Converter (.xtc)" in Folio\'s Font Converter to bake crisp',
      '1-bit Playdate pages in this exact typeface.',
      '',
    ].join('\n');
  }

  /**
   * Builds a downloadable `.zip` containing either a single Playdate font pair
   * or a full Folio 6-size family (Small–Max × Regular/Italic/Bold).
   */
  async function exportPlaydateFontZip(config) {
    const cfg = config || {};
    const baseName = sanitizeFontBaseName(cfg.fontName || 'CustomFont');
    const mode = cfg.exportMode === 'pack' ? 'pack' : 'single';
    const entries = [];

    if (mode === 'single') {
      const rendered = cfg.rendered || renderBitmapFont(cfg);
      const pngBytes = await canvasToPngBytes(rendered.sheetCanvas);
      const stem = baseName + '-' + rendered.cellH;
      entries.push({ name: stem + '.fnt', data: rendered.fntText });
      entries.push({
        name: stem + '-table-' + rendered.cellW + '-' + rendered.cellH + '.png',
        data: pngBytes,
      });
      entries.push({
        name: 'README.txt',
        data: buildReadmeText(baseName, 'single', rendered.cellW + 'x' + rendered.cellH),
      });
      return {
        fileName: stem + '-playdate-font.zip',
        zipBytes: buildZipArchive(entries),
        fileCount: entries.length,
      };
    }

    // Full Folio 6-Size Pack (Small..Max x Regular, Italic, Bold = 18 pairs)
    const variants = [
      { suffix: '', style: 'normal', weight: cfg.regularWeight || 400, family: cfg.regularFamily || cfg.fontFamily },
      { suffix: '-Italic', style: 'italic', weight: cfg.italicWeight || cfg.regularWeight || 400, family: cfg.italicFamily || cfg.regularFamily || cfg.fontFamily },
      { suffix: '-Bold', style: 'normal', weight: cfg.boldWeight || 700, family: cfg.boldFamily || cfg.regularFamily || cfg.fontFamily },
    ];

    const totalJobs = FOLIO_SIZES.length * variants.length;
    let done = 0;

    for (let si = 0; si < FOLIO_SIZES.length; si++) {
      const sz = FOLIO_SIZES[si];
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        const stem = 'Folio-' + baseName + '-' + sz.suffix + v.suffix;
        const rendered = renderBitmapFont({
          fontFamily: v.family,
          weight: v.weight,
          style: v.style,
          cellW: sz.cellW,
          cellH: sz.cellH,
          sizeScale: cfg.sizeScale || 0.72,
          threshold: v.suffix === '-Italic' ? Math.max(70, (cfg.threshold || 124) - 4) : (cfg.threshold || 124),
          tracking: cfg.tracking || 0,
          charsetMode: cfg.charsetMode || 'folio',
          enableKerning: cfg.enableKerning !== false,
        });
        const pngBytes = await canvasToPngBytes(rendered.sheetCanvas);
        entries.push({ name: 'fonts/folio/' + stem + '.fnt', data: rendered.fntText });
        entries.push({
          name: 'fonts/folio/' + stem + '-table-' + sz.cellW + '-' + sz.cellH + '.png',
          data: pngBytes,
        });
        done++;
        if (typeof cfg.onProgress === 'function') {
          cfg.onProgress(done, totalJobs, stem);
        }
        // Yield briefly to keep UI responsive during 18-font batch render
        await new Promise(function (r) {
          setTimeout(r, 0);
        });
      }
    }

    entries.push({
      name: 'README.txt',
      data: buildReadmeText(baseName, 'pack', '6 sizes'),
    });

    return {
      fileName: 'Folio-' + baseName + '-Playdate-Fonts.zip',
      zipBytes: buildZipArchive(entries),
      fileCount: entries.length,
    };
  }

  return {
    ASCII_CHARS: ASCII_CHARS,
    FOLIO_CHARSET: FOLIO_CHARSET,
    FOLIO_SIZES: FOLIO_SIZES,
    SAMPLE_FONT_PRESETS: SAMPLE_FONT_PRESETS,
    DEFAULT_PREVIEW_TEXT: DEFAULT_PREVIEW_TEXT,
    sanitizeFontBaseName: sanitizeFontBaseName,
    isSafeKernPair: isSafeKernPair,
    getCharset: getCharset,
    computeCellDimensions: computeCellDimensions,
    serializePlaydateFnt: serializePlaydateFnt,
    crc32: crc32,
    buildZipArchive: buildZipArchive,
    renderBitmapFont: renderBitmapFont,
    drawBitmapFontPreview: drawBitmapFontPreview,
    canvasToPngBytes: canvasToPngBytes,
    buildReadmeText: buildReadmeText,
    exportPlaydateFontZip: exportPlaydateFontZip,
  };
});
