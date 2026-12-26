import type { BookImage, Chapter, Footnote, NavTab, ParsedBook } from '../types';

const PDB_SEPARATOR = '\n---PDB---\n';

/**
 * Converts sorted 1-based UTF-8 byte offsets into 0-based JS UTF-16 string indices.
 */
export function mapUtf8ByteOffsetsToCharIndices(
  body: string,
  byteOffsets: number[]
): Map<number, number> {
  const result = new Map<number, number>();
  if (byteOffsets.length === 0) return result;

  const uniqueSorted = Array.from(new Set(byteOffsets)).sort((a, b) => a - b);
  let targetIdx = 0;
  let currentByte = 1;

  for (let i = 0; i < body.length && targetIdx < uniqueSorted.length; i++) {
    while (targetIdx < uniqueSorted.length && uniqueSorted[targetIdx] <= currentByte) {
      result.set(uniqueSorted[targetIdx], i);
      targetIdx++;
    }
    const code = body.charCodeAt(i);
    if (code < 0x80) {
      currentByte += 1;
    } else if (code < 0x800) {
      currentByte += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < body.length) {
      currentByte += 4;
      i++;
    } else {
      currentByte += 3;
    }
  }

  while (targetIdx < uniqueSorted.length) {
    result.set(uniqueSorted[targetIdx], Math.max(0, body.length - 1));
    targetIdx++;
  }

  return result;
}

/**
 * Extracts `chapters` and optional `notes` metadata from a `.pdb` header (mirroring Folio's
 * memory-safe Lua parser that avoids loading multi-megabyte glossary blobs into RAM).
 */
export function parseBookContent(rawText: string, isPDB: boolean): ParsedBook {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  if (!isPDB) {
    return {
      isPDB: false,
      body: normalized,
      chapters: [],
      notes: [],
      images: [],
      totalChars: normalized.length,
    };
  }

  const sepIdx = normalized.indexOf(PDB_SEPARATOR);
  if (sepIdx === -1) {
    return {
      isPDB: true,
      body: normalized,
      chapters: [],
      notes: [],
      images: [],
      totalChars: normalized.length,
    };
  }

  const headerJson = normalized.slice(0, sepIdx);
  const body = normalized.slice(sepIdx + PDB_SEPARATOR.length);

  let rawChapters: Array<{ title?: string; index?: number }> = [];
  let rawNotes: Array<{ pos?: number; mark?: string; text?: string }> = [];
  let rawImages: Array<{ w?: number; h?: number; b?: string }> = [];
  let rawCover: { w?: number; h?: number; b?: string } | undefined;
  try {
    const metadata = JSON.parse(headerJson) as {
      chapters?: Array<{ title?: string; index?: number }>;
      notes?: Array<{ pos?: number; mark?: string; text?: string }>;
      images?: Array<{ w?: number; h?: number; b?: string }>;
      cover?: { w?: number; h?: number; b?: string };
    };
    if (Array.isArray(metadata.chapters)) {
      rawChapters = metadata.chapters;
    }
    if (Array.isArray(metadata.notes)) {
      rawNotes = metadata.notes;
    }
    if (Array.isArray(metadata.images)) {
      rawImages = metadata.images;
    }
    if (metadata.cover && typeof metadata.cover === 'object') {
      rawCover = metadata.cover;
    }
  } catch {
    // Graceful fallback if header JSON is malformed
  }

  const chapterByteOffsets = rawChapters.map((c) => Math.max(1, Number(c.index ?? 1)));
  const noteByteOffsets = rawNotes.map((n) => Math.max(1, Number(n.pos ?? 1)));
  const offsetMap = mapUtf8ByteOffsetsToCharIndices(body, [
    ...chapterByteOffsets,
    ...noteByteOffsets,
  ]);

  const chapters: Chapter[] = rawChapters.map((c, idx) => {
    const rawByteIndex = Math.max(1, Number(c.index ?? 1));
    const cleanTitle = (c.title ?? '').replace(/[\u0001-\u0006]/g, '').replace(/\s+/g, ' ').trim();
    return {
      title: cleanTitle || `Chapter ${idx + 1}`,
      rawByteIndex,
      index: offsetMap.get(rawByteIndex) ?? 0,
    };
  });

  const notes: Footnote[] = [];
  for (const n of rawNotes) {
    const cleanText = (n.text ?? '').replace(/[\u0001-\u0006]/g, '').replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;
    const rawByteIndex = Math.max(1, Number(n.pos ?? 1));
    const cleanMark = (n.mark ?? '*').replace(/[\u0001-\u0006]/g, '').replace(/\s+/g, ' ').trim() || '*';
    notes.push({
      index: offsetMap.get(rawByteIndex) ?? 0,
      rawByteIndex,
      mark: cleanMark.slice(0, 16),
      text: cleanText,
    });
  }
  notes.sort((a, b) => a.index - b.index || a.rawByteIndex - b.rawByteIndex);

  const images: BookImage[] = rawImages.map((im) => {
    const w = Math.max(0, Math.floor(Number(im?.w ?? 0)));
    const h = Math.max(0, Math.floor(Number(im?.h ?? 0)));
    const b = typeof im?.b === 'string' ? im.b : '';
    return w > 0 && h > 0 && b.length > 0 ? { w, h, b } : { w: 0, h: 0, b: '' };
  });

  let cover: BookImage | undefined;
  if (rawCover) {
    const cw = Math.max(0, Math.floor(Number(rawCover.w ?? 0)));
    const ch = Math.max(0, Math.floor(Number(rawCover.h ?? 0)));
    const cb = typeof rawCover.b === 'string' ? rawCover.b : '';
    if (cw > 0 && ch > 0 && cb.length > 0) {
      cover = { w: cw, h: ch, b: cb };
    }
  }

  return {
    isPDB: true,
    body,
    chapters,
    notes,
    images,
    ...(cover ? { cover } : {}),
    totalChars: body.length,
  };
}

/**
 * Binary-searches sorted footnotes to return all footnotes anchored on the visible page [startChar, endChar].
 */
export function findFootnotesInRange(
  notes: Footnote[],
  startChar: number,
  endChar: number
): Footnote[] {
  if (!notes || notes.length === 0 || endChar < startChar) return [];
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].index < startChar) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const result: Footnote[] = [];
  for (let i = lo; i < notes.length; i++) {
    if (notes[i].index > endChar) break;
    result.push(notes[i]);
  }
  return result;
}

/**
 * Updates the adaptive exponential moving average reading pace (matching source/main.lua).
 * Only samples genuine reading intervals (4s .. 180s).
 */
export function updateReadingPaceEma(
  currentCharsPerMin: number,
  charsAdvanced: number,
  elapsedSec: number
): number {
  if (charsAdvanced <= 0 || elapsedSec < 4 || elapsedSec > 180) {
    return currentCharsPerMin;
  }
  const sample = Math.max(350, Math.min(3200, charsAdvanced / (elapsedSec / 60)));
  return Math.round(currentCharsPerMin * 0.85 + sample * 0.15);
}

export function formatRemainingTime(
  progress: number,
  totalChars: number,
  charsPerMin = 1350
): string {
  const clamped = Math.max(0, Math.min(1, progress));
  if (clamped >= 0.995) return 'Done';
  const safeSpeed = Math.max(350, charsPerMin);
  const minsRemaining = Math.max(1, Math.ceil(((1 - clamped) * totalChars) / safeSpeed));
  if (minsRemaining >= 60) {
    return `${Math.floor(minsRemaining / 60)}h ${minsRemaining % 60}m left`;
  }
  return `${minsRemaining}m left`;
}

export function formatChapterRemainingTime(
  chapters: Chapter[],
  charIndex: number,
  totalChars: number,
  charsPerMin = 1350
): string {
  if (totalChars <= 0) return '';
  let nextChapterIndex: number | null = null;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i].index > charIndex) {
      nextChapterIndex = chapters[i].index;
      break;
    }
  }
  if (nextChapterIndex === null) {
    const progress = charIndex / Math.max(1, totalChars);
    if (progress >= 0.995) return 'Done';
    const remainingChars = Math.max(1, totalChars - charIndex);
    const safeSpeed = Math.max(350, charsPerMin);
    const minsRemaining = Math.max(1, Math.ceil(remainingChars / safeSpeed));
    if (minsRemaining >= 60) {
      return `${Math.floor(minsRemaining / 60)}h ${minsRemaining % 60}m left`;
    }
    return `${minsRemaining}m left`;
  }
  const remainingChars = Math.max(1, nextChapterIndex - charIndex);
  const safeSpeed = Math.max(350, charsPerMin);
  const minsRemaining = Math.max(1, Math.ceil(remainingChars / safeSpeed));
  if (minsRemaining >= 60) {
    return `${Math.floor(minsRemaining / 60)}h ${minsRemaining % 60}m in ch.`;
  }
  return `${minsRemaining}m in ch.`;
}

export function findCurrentChapterIndex(chapters: Chapter[], charIndex: number): number {
  if (chapters.length === 0) return -1;
  let currentIdx = 0;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i].index <= charIndex) {
      currentIdx = i;
    } else {
      break;
    }
  }
  return currentIdx;
}

export function findCurrentChapter(chapters: Chapter[], charIndex: number): string | null {
  const idx = findCurrentChapterIndex(chapters, charIndex);
  return idx >= 0 ? chapters[idx].title : null;
}

export function getNavInitialSelectedIndex(
  navTab: NavTab,
  chapters: Chapter[],
  charIndex: number,
  hasJumpBack: boolean
): number {
  if (navTab !== 'chapters' || chapters.length === 0) return 0;
  const activeIdx = findCurrentChapterIndex(chapters, charIndex);
  if (activeIdx < 0) return 0;
  return activeIdx + (hasJumpBack ? 1 : 0);
}

export function wrapListIndex(currentIndex: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return (((currentIndex + delta) % length) + length) % length;
}

