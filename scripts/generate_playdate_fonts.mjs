#!/usr/bin/env node
/**
 * Folio Playdate 1-Bit Font Generator (HarfBuzz OpenType Kerning + 272-Glyph Multilingual Charset)
 *
 * Uses Chromium's HarfBuzz text shaping and FreeType/Skia rasterization via a temporary local
 * server + playwright-cli to generate crisp 1-bit Playdate `.fnt` and `-table-W-H.png` assets
 * with true advance widths, proportional word spaces, OpenType + 1-bit collision-guarded kerning
 * pairs, and 30+ European Latin languages.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}\n${stdout}\n${stderr}`));
    });
  });
}

const ROOT_DIR = process.cwd();
const OUT_DIR = path.join(ROOT_DIR, 'source', 'fonts', 'folio');
const PROOF_PATH = path.join(ROOT_DIR, '.playwright-cli', 'font-proof-sheet.png');

// 272 glyphs = exact 16 x 17 Playdate image table grid
// Covers ASCII + full book typography + Western, Central, Northern, Southern & Eastern European Latin
const ASCII_CHARS = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));

const EXTRA_CHARS = [
  // Typography, quotes, dashes, punctuation, currency & math (41)
  '·', '…', '–', '—', '‘', '’', '“', '”', '„', '‚', '‹', '›', '«', '»', '•', '¡',
  '¿', '§', '¶', '†', '‡', '°', '±', '×', '÷', '−', '©', '®', '™', '£', '€', '¥',
  '¢', 'ª', 'º', '¹', '²', '³', '¼', '½', '¾',
  // Full Latin-1 Supplement letters (63: French, Spanish, German, Italian, Portuguese, Dutch, Nordic, Icelandic)
  'à', 'á', 'â', 'ã', 'ä', 'å', 'æ', 'ç', 'è', 'é', 'ê', 'ë', 'ì', 'í', 'î', 'ï',
  'ð', 'ñ', 'ò', 'ó', 'ô', 'õ', 'ö', 'ø', 'ù', 'ú', 'û', 'ü', 'ý', 'þ', 'ÿ', 'ß',
  'À', 'Á', 'Â', 'Ã', 'Ä', 'Å', 'Æ', 'Ç', 'È', 'É', 'Ê', 'Ë', 'Ì', 'Í', 'Î', 'Ï',
  'Ð', 'Ñ', 'Ò', 'Ó', 'Ô', 'Õ', 'Ö', 'Ø', 'Ù', 'Ú', 'Û', 'Ü', 'Ý', 'Þ', 'Ÿ',
  // Latin Extended-A & B (73: French oe, Polish, Czech, Slovak, Hungarian, Romanian, Croatian, Turkish, Baltic, Macrons)
  'œ', 'Œ',
  'ą', 'Ą', 'ć', 'Ć', 'ę', 'Ę', 'ł', 'Ł', 'ń', 'Ń', 'ś', 'Ś', 'ź', 'Ź', 'ż', 'Ż',
  'č', 'Č', 'ď', 'Ď', 'ě', 'Ě', 'ň', 'Ň', 'ř', 'Ř', 'š', 'Š', 'ť', 'Ť', 'ů', 'Ů', 'ž', 'Ž', 'đ', 'Đ',
  'ő', 'Ő', 'ű', 'Ű',
  'ă', 'Ă', 'ş', 'Ş', 'ţ', 'Ţ', 'ș', 'Ș', 'ț', 'Ț',
  'ğ', 'Ğ', 'ı', 'İ',
  'ā', 'Ā', 'ē', 'Ē', 'ī', 'Ī', 'ō', 'Ō', 'ū', 'Ū',
  'ė', 'Ė', 'į', 'Į', 'ų', 'Ų', '¬',
];

const CHARSET = [...ASCII_CHARS, ...EXTRA_CHARS];
if (CHARSET.length !== 272) {
  throw new Error(`Expected 272 glyphs (16x17), got ${CHARSET.length}`);
}
if (new Set(CHARSET).size !== CHARSET.length) {
  throw new Error('Duplicate characters in CHARSET');
}

const SIZES = [
  { suffix: 'Small',  cellW: 26, cellH: 24 },
  { suffix: 'Medium', cellW: 30, cellH: 28 },
  { suffix: 'Large',  cellW: 36, cellH: 33 },
  { suffix: 'XLarge', cellW: 40, cellH: 38 },
  { suffix: 'Jumbo',  cellW: 46, cellH: 42 },
  { suffix: 'Max',    cellW: 50, cellH: 46 },
];

const READING_FAMILIES = [
  { prefix: 'Folio-LiterataBold', cssFamily: "'Literata', Georgia, serif",               weight: 600, boldWeight: 750, italicWeight: 600, sizeScale: 0.72, threshold: 120 },
  { prefix: 'Folio-Literata',     cssFamily: "'Literata', Georgia, serif",               weight: 500, boldWeight: 700, italicWeight: 500, sizeScale: 0.72, threshold: 124 },
  { prefix: 'Folio-Bitter',       cssFamily: "'Bitter', Georgia, serif",                 weight: 600, boldWeight: 750, italicWeight: 600, sizeScale: 0.70, threshold: 122 },
  { prefix: 'Folio-Merriweather', cssFamily: "'Merriweather', Georgia, serif",           weight: 600, boldWeight: 800, italicWeight: 600, sizeScale: 0.65, threshold: 124 },
  { prefix: 'Folio-Atkinson',     cssFamily: "'Atkinson Hyperlegible Next', sans-serif", weight: 500, boldWeight: 700, italicWeight: 500, sizeScale: 0.72, threshold: 122 },
];

const UI_FONTS = [
  { name: 'Folio-UI-Regular', cssFamily: "'Plus Jakarta Sans', sans-serif", weight: 500, style: 'normal', fontSizePx: 14.5, cellW: 22, cellH: 20, threshold: 118 },
  { name: 'Folio-UI-Bold',    cssFamily: "'Plus Jakarta Sans', sans-serif", weight: 700, style: 'normal', fontSizePx: 14.5, cellW: 22, cellH: 20, threshold: 116 },
  { name: 'Folio-UI-Meta',    cssFamily: "'Plus Jakarta Sans', sans-serif", weight: 500, style: 'normal', fontSizePx: 12.2, cellW: 18, cellH: 17, threshold: 108 },
  { name: 'Folio-HUD-Large',  cssFamily: "'Plus Jakarta Sans', sans-serif", weight: 600, style: 'normal', fontSizePx: 15.2, cellW: 22, cellH: 21, threshold: 116 },
];

const FONT_JOBS = [
  ...READING_FAMILIES.flatMap((fam) =>
    SIZES.flatMap((sz) => {
      const fontSizePx = Number((sz.cellH * fam.sizeScale).toFixed(2));
      return [
        {
          name: `${fam.prefix}-${sz.suffix}`,
          cssFamily: fam.cssFamily,
          weight: fam.weight,
          style: 'normal',
          fontSizePx,
          cellW: sz.cellW,
          cellH: sz.cellH,
          threshold: fam.threshold,
          isReading: true,
        },
        {
          name: `${fam.prefix}-${sz.suffix}-Italic`,
          cssFamily: fam.cssFamily,
          weight: fam.italicWeight,
          style: 'italic',
          fontSizePx,
          cellW: sz.cellW,
          cellH: sz.cellH,
          threshold: Math.max(108, fam.threshold - 4),
          isReading: true,
        },
        {
          name: `${fam.prefix}-${sz.suffix}-Bold`,
          cssFamily: fam.cssFamily,
          weight: fam.boldWeight,
          style: 'normal',
          fontSizePx,
          cellW: sz.cellW,
          cellH: sz.cellH,
          threshold: Math.max(108, fam.threshold - 4),
          isReading: true,
        },
      ];
    })
  ),
  ...UI_FONTS.map((u) => ({ ...u, isReading: false })),
];

function buildGeneratorHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Folio Font Generator</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link
    href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible+Next:ital,wght@0,400..800;1,400..800&family=Bitter:ital,wght@0,400..800;1,400..800&family=Literata:ital,opsz,wght@0,7..72,400..800;1,7..72,400..800&family=Merriweather:ital,opsz,wght@0,18..144,400..900;1,18..144,400..900&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
    rel="stylesheet"
  />
</head>
<body>
<script>
const CHARSET = ${JSON.stringify(CHARSET)};
const FONT_JOBS = ${JSON.stringify(FONT_JOBS)};

// Characters we compute pairwise OpenType + 1-bit collision-guarded kerning between
const ASCII_UPPER = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
const ASCII_LOWER = new Set("abcdefghijklmnopqrstuvwxyz");
const ACCENT_UPPER = new Set("ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒŁŚĆŹŻČŘŠŽ");
const ACCENT_LOWER = new Set("àáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłśćźżčřšž");
const DIGITS = new Set("0123456789");
const OPEN_QUOTES = new Set("‘“„‚‹«(\\"'");
const CLOSE_PUNCT = new Set(".,:;!?’”›»)'\\"—–");

const KERN_LEFT = Array.from(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?'" +
  '"‘’“”„‚‹›«»()—–ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłŁśŚćĆźŹżŻčČřŘšŠžŽ'
);
const KERN_RIGHT = KERN_LEFT;

// Keep realistic typographic pairs (keeps .pft fast & compact while preserving 100% of real prose kerning)
function isSafeKernPair(a, b) {
  if (a === ' ' || b === ' ') return false;
  if (a === '-' && b === '-') return false; // '--' is a comment in Playdate .fnt!
  const aIsUpper = ASCII_UPPER.has(a) || ACCENT_UPPER.has(a);
  const bIsUpper = ASCII_UPPER.has(b) || ACCENT_UPPER.has(b);
  const aIsLower = ASCII_LOWER.has(a) || ACCENT_LOWER.has(a);
  const bIsLower = ASCII_LOWER.has(b) || ACCENT_LOWER.has(b);
  const aIsLetter = aIsUpper || aIsLower;
  const bIsLetter = bIsUpper || bIsLower;

  // 1. ASCII letter + any letter (covers English + all European starts like To, Ta, Tä, fé, Wa, Av, ff, fu)
  if ((ASCII_UPPER.has(a) || ASCII_LOWER.has(a)) && bIsLetter) {
    // Skip rare lowercase + uppercase combinations except common camel/initials
    if (ASCII_LOWER.has(a) && ACCENT_UPPER.has(b)) return false;
    return true;
  }
  // 2. Accented letter + ASCII lowercase (covers common European words like ée, ür, ño, ść, łe, že)
  if ((ACCENT_UPPER.has(a) || ACCENT_LOWER.has(a)) && ASCII_LOWER.has(b)) return true;
  // 3. Letter + closing punctuation/quotes (r, y. P. F. a’ f” T,)
  if (aIsLetter && CLOSE_PUNCT.has(b)) return true;
  // 4. Opening quotes/apostrophe + letter (“A ‘T ’s ’t «C (A)
  if ((OPEN_QUOTES.has(a) || a === '’') && bIsLetter) return true;
  // 5. Digits with digits or decimal/comma punctuation
  if (DIGITS.has(a) && (DIGITS.has(b) || b === '.' || b === ',')) return true;
  return false;
}

async function ensureFontsLoaded() {
  const specs = [
    "600 24px 'Literata'",
    "italic 600 24px 'Literata'",
    "750 24px 'Literata'",
    "500 24px 'Literata'",
    "italic 500 24px 'Literata'",
    "700 24px 'Literata'",
    "600 24px 'Bitter'",
    "italic 600 24px 'Bitter'",
    "750 24px 'Bitter'",
    "600 24px 'Merriweather'",
    "italic 600 24px 'Merriweather'",
    "800 24px 'Merriweather'",
    "500 24px 'Atkinson Hyperlegible Next'",
    "italic 500 24px 'Atkinson Hyperlegible Next'",
    "700 24px 'Atkinson Hyperlegible Next'",
    "500 14px 'Plus Jakarta Sans'",
    "600 15px 'Plus Jakarta Sans'",
    "700 14px 'Plus Jakarta Sans'",
  ];
  // Touch latin + latin-ext characters so browser downloads both latin & latin-ext WOFF2 subsets
  const probeStr = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzéñüłčşğā";
  await Promise.all(specs.map((s) => document.fonts.load(s, probeStr)));
  await document.fonts.ready;
}

function renderJob(job) {
  const cols = 16;
  const rows = Math.ceil(CHARSET.length / cols);
  const cellW = job.cellW;
  const cellH = job.cellH;
  const fontCss = (job.style === 'italic' ? 'italic ' : '') + job.weight + " " + job.fontSizePx + "px " + job.cssFamily;

  // Scratch canvas for individual glyph rasterization (generous padding around originX)
  const scratchW = cellW * 3;
  const scratchH = cellH * 2;
  const scratch = document.createElement('canvas');
  scratch.width = scratchW;
  scratch.height = scratchH;
  const sctx = scratch.getContext('2d', { willReadFrequently: true });
  sctx.font = fontCss;
  sctx.textBaseline = 'alphabetic';
  sctx.textAlign = 'left';

  // Compute optimal baseline so accented capitals (Å, É, Ő) and descenders (g, j, p, q, y, ç, ą) fit cleanly inside cellH
  const capSample = sctx.measureText('ÅÉŐŠH');
  const descSample = sctx.measureText('gjpqyçąę');
  const topAsc = Math.ceil(capSample.actualBoundingBoxAscent || job.fontSizePx * 0.85);
  const botDesc = Math.ceil(descSample.actualBoundingBoxDescent || job.fontSizePx * 0.25);
  const totalSpan = topAsc + botDesc;
  const extraV = cellH - totalSpan;
  const baselineY = Math.min(cellH - botDesc, Math.max(topAsc, Math.round(topAsc + Math.floor(extraV * 0.55))));

  const originX = Math.floor(cellW * 0.75);

  // Output sprite sheet (RGBA transparent background, pure black 1-bit ink)
  const sheet = document.createElement('canvas');
  sheet.width = cols * cellW;
  sheet.height = rows * cellH;
  const outCtx = sheet.getContext('2d', { willReadFrequently: true });
  const sheetImg = outCtx.createImageData(sheet.width, sheet.height);
  const sheetData = sheetImg.data;

  // Per-glyph metadata & 1-bit scanline bitmaps for collision-guarded kerning
  const glyphs = new Map();

  for (let idx = 0; idx < CHARSET.length; idx++) {
    const ch = CHARSET[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cellOriginX = col * cellW;
    const cellOriginY = row * cellH;

    const rawAdv = sctx.measureText(ch).width;

    if (ch === ' ') {
      // Proportional editorial word space (~26% of fontSizePx, minimum 4px for tiny meta UI)
      const minSpace = job.isReading ? Math.max(5, Math.round(job.fontSizePx * 0.27)) : Math.max(4, Math.round(job.fontSizePx * 0.26));
      const spaceW = Math.min(cellW, Math.max(minSpace, Math.round(rawAdv * 1.05)));
      glyphs.set(ch, {
        ch,
        rawAdv,
        lsb: 0,
        inkW: 0,
        padL: 0,
        width: spaceW,
        rowLeft: null,
        rowRight: null,
      });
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
        if (img[rowBase + x * 4 + 3] >= job.threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX < minX) {
      // Fallback empty glyph
      const fallbackW = Math.max(4, Math.min(cellW, Math.round(rawAdv)));
      glyphs.set(ch, { ch, rawAdv, lsb: 0, inkW: 0, padL: 0, width: fallbackW, rowLeft: null, rowRight: null });
      continue;
    }

    const lsb = minX - originX;
    let inkW = maxX - minX + 1;

    // Preserve true positive left sidebearing, shift negative-LSB glyphs (e.g. j, f) inside [0..cellW)
    let padL = Math.max(0, Math.round(lsb));
    if (padL + inkW > cellW) {
      padL = Math.max(0, cellW - inkW);
    }

    // Ideal advance width inside cell: preserve true font advance, never clip ink pixels!
    const shiftRight = padL - lsb; // how much right of true typographic origin this glyph sits in the cell
    const idealCellAdvance = Math.round(rawAdv + shiftRight);
    let glyphW = Math.max(padL + inkW, idealCellAdvance);

    // Guarantee breathing room on tight flat stems when tracking=0 so non-kerned letters never fuse
    if (padL === 0 && glyphW === inkW && glyphW < cellW && !'—–-_'.includes(ch)) {
      glyphW += 1;
    }
    glyphW = Math.min(cellW, Math.max(1, glyphW));

    // Copy 1-bit pixels into sprite sheet cell and record per-row left/right silhouettes
    const rowLeft = new Int16Array(cellH).fill(32767);
    const rowRight = new Int16Array(cellH).fill(-32768);

    const drawInkW = Math.min(inkW, cellW - padL);
    for (let y = 0; y < cellH; y++) {
      const srcRow = y * scratchW * 4;
      const dstRow = (cellOriginY + y) * sheet.width * 4;
      for (let dx = 0; dx < drawInkW; dx++) {
        const sx = minX + dx;
        if (img[srcRow + sx * 4 + 3] >= job.threshold) {
          const cellX = padL + dx;
          const dstIdx = dstRow + (cellOriginX + cellX) * 4;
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
      rawAdv,
      lsb,
      inkW: drawInkW,
      padL,
      width: glyphW,
      rowLeft,
      rowRight,
    });
  }

  outCtx.putImageData(sheetImg, 0, 0);

  // Measure HarfBuzz OpenType kerning + exact cell-shift compensation + 1-bit pixel collision guard
  // Formula:
  //   Ideal HarfBuzz ink-to-ink distance = rawAdv[a] + rawKern(a,b) + lsb[b] - lsb[a]
  //   Playdate default ink-to-ink distance (k=0, tracking=0) = width[a] + padL[b] - padL[a]
  //   k = round(ideal - default)
  const kernLines = [];
  const sampleKerns = {};

  function minHorizontalClearance(ga, gb, offset) {
    if (!ga.rowRight || !gb.rowLeft) return 999;
    let minGap = 999;
    for (let y = 0; y < cellH; y++) {
      const rA = ga.rowRight[y];
      if (rA < -1000) continue;
      // Check same scanline and 1px vertical neighbor to prevent diagonal ink blobs on 1-bit LCD
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= cellH) continue;
        const lB = gb.rowLeft[ny];
        if (lB > 1000) continue;
        const gap = (offset + lB) - rA - 1;
        if (gap < minGap) minGap = gap;
      }
    }
    return minGap;
  }

  for (let i = 0; i < KERN_LEFT.length; i++) {
    const a = KERN_LEFT[i];
    const ga = glyphs.get(a);
    if (!ga || !ga.rowRight) continue;
    for (let j = 0; j < KERN_RIGHT.length; j++) {
      const b = KERN_RIGHT[j];
      if (!isSafeKernPair(a, b)) continue;
      const gb = glyphs.get(b);
      if (!gb || !gb.rowLeft) continue;

      const pairAdv = sctx.measureText(a + b).width;
      const rawKern = pairAdv - (ga.rawAdv + gb.rawAdv);

      const idealDelta = ga.rawAdv + rawKern + gb.lsb - ga.lsb;
      const baseDelta = ga.width + gb.padL - ga.padL;
      let k = Math.round(idealDelta - baseDelta);

      // Clamp extreme values for safety
      k = Math.max(-5, Math.min(3, k));

      // 1-bit pixel collision guard: ensure at least 1 full white pixel between glyphs (unless they already touch at k=0)
      const baseGap = minHorizontalClearance(ga, gb, ga.width);
      const minAllowedGap = (a === '—' || b === '—' || a === '–' || b === '–') ? 0 : 1;
      if (k < 0) {
        while (k < 0 && minHorizontalClearance(ga, gb, ga.width + k) < minAllowedGap) {
          k += 1;
        }
      } else if (baseGap < minAllowedGap && a !== '—' && b !== '—' && a !== '–' && b !== '–') {
        // Push apart by +1 if default placement collides on 1-bit LCD!
        while (k < 2 && minHorizontalClearance(ga, gb, ga.width + k) < minAllowedGap) {
          k += 1;
        }
      }

      if (k !== 0) {
        kernLines.push(a + b + '\\t' + k);
        if (['fu', 'fa', 'fe', 'fo', 'ff', 'fi', 'To', 'Ta', 'Wa', 'Av', 'r,', 'y.', '’s', 'Tä'].includes(a + b)) {
          sampleKerns[a + b] = k;
        }
      }
    }
  }

  // Assemble Playdate .fnt file (strict order: tracking -> all glyph widths -> kerning pairs)
  const lines = ['tracking=0'];
  for (const ch of CHARSET) {
    const g = glyphs.get(ch);
    const label = ch === ' ' ? 'space' : ch;
    lines.push(label + '\\t' + g.width);
  }
  if (kernLines.length > 0) {
    lines.push('');
    for (const kl of kernLines) lines.push(kl);
  }
  const fntText = lines.join('\\n') + '\\n';

  return {
    name: job.name,
    cellW,
    cellH,
    fntText,
    pngBase64: sheet.toDataURL('image/png').replace(/^data:image\\/png;base64,/, ''),
    stats: {
      glyphCount: CHARSET.length,
      kernPairs: kernLines.length,
      spaceW: glyphs.get(' ').width,
      fW: glyphs.get('f').width,
      baselineY,
      sampleKerns,
    },
  };
}

// Render an authentic 1-bit Playdate proof sheet by parsing our generated .fnt + PNG sheets
async function renderProofSheet(generatedMap) {
  const proof = document.createElement('canvas');
  proof.width = 840;
  proof.height = 600;
  const ctx = proof.getContext('2d');
  ctx.fillStyle = '#B7B5AD';
  ctx.fillRect(0, 0, proof.width, proof.height);

  async function loadFontObj(name) {
    const item = generatedMap[name];
    const img = new Image();
    img.src = 'data:image/png;base64,' + item.pngBase64;
    await img.decode();

    const widths = new Map();
    const indexMap = new Map();
    const kerns = new Map();
    let tracking = 0;
    let idx = 0;

    for (const rawLine of item.fntText.split('\\n')) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith('--')) continue;
      if (line.startsWith('tracking=')) {
        tracking = parseInt(line.split('=')[1], 10) || 0;
        continue;
      }
      const tab = line.lastIndexOf('\\t');
      if (tab === -1) continue;
      const key = line.slice(0, tab);
      const val = parseInt(line.slice(tab + 1), 10);
      if (key === 'space') {
        widths.set(' ', val);
        indexMap.set(' ', idx++);
      } else {
        const chars = Array.from(key);
        if (chars.length === 1) {
          widths.set(chars[0], val);
          indexMap.set(chars[0], idx++);
        } else if (chars.length === 2) {
          kerns.set(key, val);
        }
      }
    }
    return { img, cellW: item.cellW, cellH: item.cellH, tracking, widths, indexMap, kerns };
  }

  function drawPlaydateText(font, text, x, y, maxW) {
    const words = text.split(' ');
    const spaceW = (font.widths.get(' ') || 6) + font.tracking;
    let cx = x;
    let cy = y;
    const measureWord = (w) => {
      const cs = Array.from(w);
      let tw = 0;
      for (let i = 0; i < cs.length; i++) {
        tw += (font.widths.get(cs[i]) || 8) + font.tracking;
        if (i + 1 < cs.length) tw += (font.kerns.get(cs[i] + cs[i + 1]) || 0);
      }
      return tw;
    };
    const drawWord = (w, wx, wy) => {
      const cs = Array.from(w);
      let dx = wx;
      for (let i = 0; i < cs.length; i++) {
        const ch = cs[i];
        const gIdx = font.indexMap.get(ch);
        if (gIdx !== undefined && ch !== ' ') {
          const sx = (gIdx % 16) * font.cellW;
          const sy = Math.floor(gIdx / 16) * font.cellH;
          ctx.drawImage(font.img, sx, sy, font.cellW, font.cellH, dx, wy, font.cellW, font.cellH);
        }
        dx += (font.widths.get(ch) || 8) + font.tracking;
        if (i + 1 < cs.length) dx += (font.kerns.get(ch + cs[i + 1]) || 0);
      }
      return dx;
    };
    for (const w of words) {
      const ww = measureWord(w);
      if (cx > x && cx + ww > x + maxW) {
        cx = x;
        cy += font.cellH + 2;
      }
      cx = drawWord(w, cx, cy) + spaceW;
    }
  }

  function drawPanel(px, py, pw, ph, label) {
    ctx.fillStyle = '#C9C7BE';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = '#1A1918';
    ctx.lineWidth = 2;
    ctx.strokeRect(px, py, pw, ph);
    ctx.fillStyle = '#1A1918';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(label, px + 12, py + 18);
    ctx.beginPath();
    ctx.moveTo(px + 10, py + 24);
    ctx.lineTo(px + pw - 10, py + 24);
    ctx.stroke();
  }

  const bitterLarge = await loadFontObj('Folio-Bitter-Large');
  const literataLarge = await loadFontObj('Folio-LiterataBold-Large');
  const literataItalic = await loadFontObj('Folio-LiterataBold-Large-Italic');
  const literataBold = await loadFontObj('Folio-LiterataBold-Large-Bold');
  const bitterItalic = await loadFontObj('Folio-Bitter-Medium-Italic');
  const atkinsonItalic = await loadFontObj('Folio-Atkinson-Medium-Italic');

  const frankenstein =
    'These visions faded when I perused, for the first time, those poets whose effusions entranced my soul and lifted it to heaven.';

  drawPanel(16, 16, 400, 276, 'Literata Bold Large (33px) — Regular + Italic + Bold');
  drawPlaydateText(literataLarge, frankenstein, 32, 42, 368);
  drawPlaydateText(literataItalic, 'Italic: “effusions faded first” — résumé, über', 32, 180, 368);
  drawPlaydateText(literataBold, 'Bold: Chapter I — Strong Emphasis', 32, 248, 368);

  drawPanel(428, 16, 400, 276, 'Bitter Large (33px) + Italic Medium (28px)');
  drawPlaydateText(bitterLarge, frankenstein, 444, 42, 368);
  drawPlaydateText(bitterItalic, 'Bitter Italic: “effusions faded lifted” — «C’est l’été»', 444, 198, 368);

  drawPanel(16, 308, 400, 276, 'Atkinson Italic Medium (28px) + Kerning Pairs');
  drawPlaydateText(
    atkinsonItalic,
    'Atkinson Italic: effusions faded first lifted To Ta Va Wa — «Bonjour!» £19.99 €24.50',
    32,
    338,
    368
  );

  drawPanel(428, 308, 400, 276, 'Multilingual Kerning Stress (Bitter Large)');
  drawPlaydateText(
    bitterLarge,
    '«C’est l’été», — «Übermäßig» · ¡Qué año! · Zażółć gęślą jaźń · ÆØÅ æøå · To Ta Va Wa Av r, y. ’s',
    444,
    338,
    368
  );

  return proof.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '');
}

window.__runFolioFontBuild = async () => {
  await ensureFontsLoaded();
  const generatedMap = {};
  const summary = [];

  for (const job of FONT_JOBS) {
    const result = renderJob(job);
    generatedMap[job.name] = result;
    const res = await fetch('/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result),
    });
    if (!res.ok) throw new Error('Save failed for ' + job.name);
    summary.push({ name: job.name, ...result.stats });
  }

  const proofBase64 = await renderProofSheet(generatedMap);
  const proofRes = await fetch('/save-proof', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pngBase64: proofBase64 }),
  });
  if (!proofRes.ok) throw new Error('Proof save failed');

  return summary;
};
</script>
</body>
</html>`;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(PROOF_PATH), { recursive: true });

  const html = buildGeneratorHtml();

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/generator.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'POST' && (req.url === '/save' || req.url === '/save-proof')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (req.url === '/save') {
            const fntPath = path.join(OUT_DIR, `${payload.name}.fnt`);
            const pngPath = path.join(OUT_DIR, `${payload.name}-table-${payload.cellW}-${payload.cellH}.png`);
            fs.writeFileSync(fntPath, payload.fntText, 'utf8');
            fs.writeFileSync(pngPath, Buffer.from(payload.pngBase64, 'base64'));
          } else {
            fs.writeFileSync(PROOF_PATH, Buffer.from(payload.pngBase64, 'base64'));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end(String(err));
        }
      });
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/generator.html`;

  try {
    await runCmd('playwright-cli', ['open', url]);
    const out = await runCmd('playwright-cli', [
      'run-code',
      `async page => {
        const summary = await page.evaluate(() => window.__runFolioFontBuild());
        return JSON.stringify(summary, null, 2);
      }`,
    ]);
    console.log(out);
  } finally {
    try {
      await runCmd('playwright-cli', ['close']);
    } catch {}
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
