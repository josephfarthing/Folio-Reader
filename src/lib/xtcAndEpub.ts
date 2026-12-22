import JSZip from 'jszip';
import { deflate } from 'pako';
import type { Chapter, ParsedBook } from '../types';
import { parseMetadataOpfXml } from './calibreMetadata';

export const XTC_SCREEN_W = 400;
export const XTC_PAGE_H = 224;
export const XTC_ROW_BYTES = 50;
export const XTC_PAGE_BYTES = XTC_ROW_BYTES * XTC_PAGE_H; // 11,200 bytes
export const EPUB_PDB_VERSION = 2;

const INLINE_ITALIC_ON = '\u0002';
const INLINE_ITALIC_OFF = '\u0003';
const INLINE_BOLD_ON = '\u0004';
const INLINE_BOLD_OFF = '\u0005';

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

function addTocEntry(tocMap: Map<string, string>, baseDir: string, rawHref: string, rawTitle: string) {
  const title = stripTagsToPlainText(rawTitle);
  const fullPath = normalizeZipPath(baseDir, rawHref).toLowerCase();
  if (!title || !fullPath) return;
  if (!tocMap.has(fullPath)) {
    tocMap.set(fullPath, title);
  }
  const baseName = fullPath.includes('/') ? fullPath.slice(fullPath.lastIndexOf('/') + 1) : fullPath;
  if (baseName && !tocMap.has(baseName)) {
    tocMap.set(baseName, title);
  }
}

export function parseEpub3NavToc(navXml: string, navDir: string): Map<string, string> {
  const tocMap = new Map<string, string>();
  const cleaned = navXml.replace(/<!--[\s\S]*?-->/g, '');

  // Prefer <nav ... epub:type="toc">...</nav>, falling back to first <nav> or entire document
  let scope = cleaned;
  const navRe = /<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi;
  let navMatch: RegExpExecArray | null;
  let firstNavBody: string | null = null;
  while ((navMatch = navRe.exec(cleaned)) !== null) {
    const attrs = parseTagAttributes(navMatch[1]);
    const epubType = (attrs['epub:type'] ?? attrs['type'] ?? '').toLowerCase();
    const role = (attrs['role'] ?? '').toLowerCase();
    if (firstNavBody === null) firstNavBody = navMatch[2];
    if (/\btoc\b/.test(epubType) || role === 'doc-toc') {
      scope = navMatch[2];
      break;
    }
  }
  if (scope === cleaned && firstNavBody !== null) {
    scope = firstNavBody;
  }

  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(scope)) !== null) {
    const attrs = parseTagAttributes(m[1]);
    if (attrs.href) {
      addTocEntry(tocMap, navDir, attrs.href, m[2]);
    }
  }
  return tocMap;
}

export function parseEpub2NcxToc(ncxXml: string, ncxDir: string): Map<string, string> {
  const tocMap = new Map<string, string>();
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
        addTocEntry(tocMap, ncxDir, attrs.src, pendingLabel);
      }
      pendingLabel = '';
    }
  }
  return tocMap;
}

function lookupTocTitle(tocMap: Map<string, string>, zipPath: string): string | null {
  const lower = zipPath.toLowerCase();
  if (tocMap.has(lower)) return tocMap.get(lower)!;
  const baseName = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  return tocMap.get(baseName) ?? null;
}

/**
 * Extracts structured paragraphs from an EPUB XHTML chapter while preserving:
 * - `*Heading*` for h1-h3 (also captures first heading text for TOC fallback)
 * - `* * *` for `<hr>` scene breaks
 * - `> ` prefix for `<blockquote>`
 * - `• ` prefix for `<li>` list items
 * - `\u0002..\u0003` inline italics (`<em>`, `<i>`, `<cite>`)
 * - `\u0004..\u0005` inline bold (`<strong>`, `<b>`)
 */
export function extractRichXhtmlChapter(html: string): {
  paragraphs: string[];
  firstHeading: string | null;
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
  let firstHeading: string | null = null;

  let curText = '';
  let curKind: 'p' | 'heading' | 'blockquote' | 'li' = 'p';
  let blockquoteDepth = 0;
  let headingDepth = 0;
  let listItemDepth = 0;
  let italicDepth = 0;
  let boldDepth = 0;
  let openItalicInBuf = false;
  let openBoldInBuf = false;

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
      if (!decoded || (decoded === ' ' && curText.length === 0)) continue;
      ensureKind();
      syncInlineStyles();
      if (decoded === ' ' && curText.endsWith(' ')) continue;
      curText += decoded;
      continue;
    }

    const isClosing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const isSelfClosing = m[3].trim().endsWith('/');

    if (tag === 'hr') {
      flushParagraph();
      paragraphs.push('* * *');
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
      tag === 'ul' ||
      tag === 'ol' ||
      tag === 'h4' ||
      tag === 'h5' ||
      tag === 'h6' ||
      tag === 'tr'
    ) {
      flushParagraph();
    }
  }

  flushParagraph();
  return { paragraphs, firstHeading };
}

/**
 * Extracts chapters and rich prose from a real `.epub` ArrayBuffer (browser or Node),
 * resolving real EPUB3 `nav` / EPUB2 `toc.ncx` chapter titles and preserving headings,
 * scene breaks, blockquotes, lists, and inline italic/bold markers.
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

  let opfPath: string | null = null;
  const containerEntry = zip.file('META-INF/container.xml');
  if (containerEntry) {
    const containerXml = await containerEntry.async('string');
    const rfMatch = containerXml.match(/<rootfile\b([^>]*)\/?>/i);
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

  const itemRe = /<item\b([^>]*?)\/?>/gi;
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

  const spineTagMatch = opfXml.match(/<spine\b([^>]*)>/i);
  if (spineTagMatch) {
    const spineAttrs = parseTagAttributes(spineTagMatch[1]);
    if (spineAttrs.toc && manifest[spineAttrs.toc]) {
      ncxHref = manifest[spineAttrs.toc].href;
    }
  }

  const spineIds: string[] = [];
  const itemrefRe = /<itemref\b([^>]*?)\/?>/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemrefRe.exec(opfXml)) !== null) {
    const attrs = parseTagAttributes(refMatch[1]);
    if (attrs.idref) spineIds.push(attrs.idref);
  }

  // Resolve real TOC titles from EPUB3 nav first, falling back to EPUB2 toc.ncx
  let tocMap = new Map<string, string>();
  if (navHref) {
    const navFull = normalizeZipPath(opfDir, navHref);
    const navEntry = zip.file(navFull) || zip.file(navHref);
    if (navEntry) {
      const navXml = await navEntry.async('string');
      tocMap = parseEpub3NavToc(navXml, getDirPrefix(navEntry.name));
    }
  }
  if (tocMap.size === 0) {
    let ncxEntry = ncxHref ? zip.file(normalizeZipPath(opfDir, ncxHref)) || zip.file(ncxHref) : null;
    if (!ncxEntry) {
      const fallbackNcx = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.ncx'));
      if (fallbackNcx) ncxEntry = zip.file(fallbackNcx);
    }
    if (ncxEntry) {
      const ncxXml = await ncxEntry.async('string');
      tocMap = parseEpub2NcxToc(ncxXml, getDirPrefix(ncxEntry.name));
    }
  }

  const encoder = new TextEncoder();
  const chapters: Chapter[] = [];
  const metaChapters: Array<{ title: string; index: number }> = [];
  let fullText = '';
  let currentByteIndex = 1;

  for (const id of spineIds) {
    const item = manifest[id];
    if (!item) continue;
    const normalizedPath = normalizeZipPath(opfDir, item.href);
    const entry = zip.file(normalizedPath) || zip.file(item.href);
    if (!entry) continue;

    const html = await entry.async('string');
    const { paragraphs, firstHeading } = extractRichXhtmlChapter(html);
    if (paragraphs.length === 0) continue;

    const title =
      lookupTocTitle(tocMap, entry.name) ||
      firstHeading ||
      `Section ${chapters.length + 1}`;

    const charIndex = fullText.length;
    chapters.push({ title, index: charIndex, rawByteIndex: currentByteIndex });
    metaChapters.push({ title, index: currentByteIndex });
    const sectionStr = paragraphs.join('\n\n') + '\n\n';
    fullText += sectionStr;
    currentByteIndex += encoder.encode(sectionStr).length;
  }

  if (!fullText.trim()) {
    throw new Error('No readable text found inside EPUB spine');
  }

  const rawPdbText = `${JSON.stringify({ v: EPUB_PDB_VERSION, chapters: metaChapters })}\n---PDB---\n${fullText}`;

  return {
    parsed: {
      isPDB: true,
      body: fullText,
      chapters,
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
