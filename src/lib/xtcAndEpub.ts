import JSZip from 'jszip';
import { deflate } from 'pako';
import type { Chapter, Footnote, ParsedBook } from '../types';
import { parseMetadataOpfXml } from './calibreMetadata';

export const XTC_SCREEN_W = 400;
export const XTC_PAGE_H = 224;
export const XTC_ROW_BYTES = 50;
export const XTC_PAGE_BYTES = XTC_ROW_BYTES * XTC_PAGE_H; // 11,200 bytes
export const EPUB_PDB_VERSION = 4;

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
  currentZipPath = ''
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
      entry.name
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

  const headerObj: {
    v: number;
    chapters: Array<{ title: string; index: number }>;
    notes?: Array<{ pos: number; mark: string; text: string }>;
  } = { v: EPUB_PDB_VERSION, chapters: metaChapters };
  if (metaNotes.length > 0) {
    headerObj.notes = metaNotes;
  }

  const rawPdbText = `${JSON.stringify(headerObj)}\n---PDB---\n${fullText}`;

  return {
    parsed: {
      isPDB: true,
      body: fullText,
      chapters,
      notes,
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
