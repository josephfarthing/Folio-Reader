import type { BookEntry } from '../types';

export interface CalibreBookMeta {
  lpath: string;
  title?: string;
  authors: string[];
  tags: string[];
  series?: string;
  seriesIndex?: number;
}

export const CALIBRE_EXPLICIT_NONE = '';

const SUPPORTED_BOOK_EXTS = new Set(['.epub', '.pdb', '.txt', '.xtc']);

export function isSupportedBookFilename(filename: string): boolean {
  const trimmed = filename.trim();
  if (!trimmed) return false;
  const base = trimmed.split(/[\\/]/).pop() ?? trimmed;
  if (!base || base.startsWith('.')) return false;
  const lower = base.toLowerCase();
  if (
    lower === 'metadata.calibre' ||
    lower === 'driveinfo.calibre' ||
    lower === 'metadata.opf' ||
    lower.endsWith('.opf') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.png')
  ) {
    return false;
  }
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return false;
  return SUPPORTED_BOOK_EXTS.has(lower.slice(dot));
}

export function normalizeCalibrePath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/^books\//i, '')
    .replace(/\/+/g, '/')
    .trim()
    .toLowerCase();
}

export function cleanCalibreFilename(filePath: string): string {
  const base = (filePath.split(/[\\/]/).pop() ?? filePath).trim();
  const withoutExt = base.replace(/\.[a-zA-Z0-9]+$/, '');
  // Strip trailing Calibre numeric book IDs like "Dune (42)"
  const withoutId = withoutExt.replace(/\s*\(\d+\)\s*$/, '').trim();
  return withoutId || withoutExt || base;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

export function parseMetadataCalibreJson(rawJson: string): Map<string, CalibreBookMeta> {
  const index = new Map<string, CalibreBookMeta>();
  if (!rawJson || !rawJson.trim()) return index;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return index;
  }

  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
    ? Object.values(parsed as Record<string, unknown>)
    : [];

  const basenameCounts = new Map<string, number>();
  const basenameEntries = new Map<string, CalibreBookMeta>();

  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const lpathRaw = typeof obj.lpath === 'string' ? obj.lpath.trim() : '';
    if (!lpathRaw) continue;

    const normPath = normalizeCalibrePath(lpathRaw);
    const title = typeof obj.title === 'string' ? obj.title.trim() : undefined;
    const rawAuthors = Array.isArray(obj.authors)
      ? obj.authors
      : typeof obj.authors === 'string'
      ? [obj.authors]
      : [];
    const authors = rawAuthors
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim())
      .filter((a) => a.length > 0 && a.toLowerCase() !== 'unknown');

    const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
    const tags = rawTags
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    const series =
      typeof obj.series === 'string' && obj.series.trim().length > 0
        ? obj.series.trim()
        : undefined;
    const seriesIndex =
      typeof obj.series_index === 'number' && Number.isFinite(obj.series_index)
        ? obj.series_index
        : typeof obj.series_index === 'string' && Number.isFinite(Number(obj.series_index))
        ? Number(obj.series_index)
        : undefined;

    const record: CalibreBookMeta = {
      lpath: normPath,
      title: title || undefined,
      authors,
      tags,
      series,
      seriesIndex,
    };

    index.set(normPath, record);
    const base = normPath.split('/').pop() ?? normPath;
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
    basenameEntries.set(base, record);
  }

  for (const [base, count] of basenameCounts.entries()) {
    if (count === 1) {
      const rec = basenameEntries.get(base);
      if (rec) index.set(`__base__:${base}`, rec);
    }
  }

  return index;
}

export function lookupCalibreMeta(
  index: Map<string, CalibreBookMeta>,
  relPath: string
): CalibreBookMeta | undefined {
  const norm = normalizeCalibrePath(relPath);
  const direct = index.get(norm);
  if (direct) return direct;
  const base = norm.split('/').pop() ?? norm;
  return index.get(`__base__:${base}`);
}

export function parseMetadataOpfXml(xml: string): Omit<CalibreBookMeta, 'lpath'> {
  const empty: Omit<CalibreBookMeta, 'lpath'> = { authors: [], tags: [] };
  if (!xml || !xml.trim()) return empty;

  const titleMatch = xml.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i);
  const title = titleMatch ? decodeXmlEntities(titleMatch[1].replace(/<[^>]+>/g, '')).trim() : undefined;

  const authors: string[] = [];
  const creatorRe = /<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/gi;
  let cm: RegExpExecArray | null;
  while ((cm = creatorRe.exec(xml)) !== null) {
    const val = decodeXmlEntities(cm[1].replace(/<[^>]+>/g, '')).trim();
    if (val && val.toLowerCase() !== 'unknown' && !authors.includes(val)) {
      authors.push(val);
    }
  }

  const tags: string[] = [];
  const subjectRe = /<dc:subject\b[^>]*>([\s\S]*?)<\/dc:subject>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = subjectRe.exec(xml)) !== null) {
    const val = decodeXmlEntities(sm[1].replace(/<[^>]+>/g, '')).trim();
    if (val && !tags.some((t) => t.toLowerCase() === val.toLowerCase())) {
      tags.push(val);
    }
  }

  let series: string | undefined;
  let seriesIndex: number | undefined;
  const metaRe = /<meta\b([^>]*?)\/?>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = metaRe.exec(xml)) !== null) {
    const attrs = mm[1];
    const nameMatch = attrs.match(/\bname\s*=\s*["']([^"']+)["']/i);
    const contentMatch = attrs.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch || !contentMatch) continue;
    const name = nameMatch[1].toLowerCase();
    const content = decodeXmlEntities(contentMatch[1]).trim();
    if (name === 'calibre:series' && content) {
      series = content;
    } else if (name === 'calibre:series_index' && content) {
      const parsedNum = Number(content);
      if (Number.isFinite(parsedNum)) seriesIndex = parsedNum;
    }
  }

  return {
    title: title || undefined,
    authors,
    tags,
    series,
    seriesIndex,
  };
}

export function formatAuthorSubtitle(
  author?: string,
  series?: string | null,
  seriesIndex?: number | null
): string | undefined {
  const cleanAuthor = author?.trim() ?? '';
  const cleanSeries = series?.trim() ?? '';
  let seriesLabel = '';
  if (cleanSeries) {
    if (typeof seriesIndex === 'number' && Number.isFinite(seriesIndex) && seriesIndex > 0) {
      const idxText = Number.isInteger(seriesIndex)
        ? String(seriesIndex)
        : String(Number(seriesIndex.toFixed(1)));
      seriesLabel = `${cleanSeries} #${idxText}`;
    } else {
      seriesLabel = cleanSeries;
    }
  }

  if (cleanAuthor && seriesLabel) {
    return `${cleanAuthor} · ${seriesLabel}`;
  }
  return cleanAuthor || seriesLabel || undefined;
}

/**
 * Produces a flat, collision-resistant cache filename for nested EPUB paths inside `cache/`.
 * Mirrors `calibre.buildCacheSlug()` in `source/main.lua`.
 */
export function buildFlatEpubCacheKey(relPath: string): string {
  const norm = normalizeCalibrePath(relPath);
  const cleaned = norm
    .replace(/\.epub$/i, '')
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);

  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const suffix = hash.toString(16).padStart(8, '0').slice(0, 6);
  return `${cleaned || 'epub_book'}_${suffix}`;
}

export interface ResolvedShelvesResult {
  folders: string[];
  effectiveFolderMap: Record<string, string>;
}

/**
 * Resolves automatic shelf tabs from Calibre tags up to `maxFolders` while preserving
 * existing user shelves and letting manual assignments (including explicit None) always win.
 */
export function resolveCalibreShelves(
  books: BookEntry[],
  existingFolders: string[],
  manualFolderMap: Record<string, string>,
  maxFolders = 5
): ResolvedShelvesResult {
  const folders: string[] = [];
  const canonicalByLower = new Map<string, string>();

  for (const f of existingFolders) {
    const trimmed = f.trim().slice(0, 18);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!canonicalByLower.has(key) && folders.length < maxFolders) {
      canonicalByLower.set(key, trimmed);
      folders.push(trimmed);
    }
  }

  // Count candidate tags from books without a manual shelf override
  const tagFreq = new Map<string, { label: string; count: number }>();
  for (const book of books) {
    if (Object.prototype.hasOwnProperty.call(manualFolderMap, book.name)) continue;
    const tags = book.tags ?? [];
    if (tags.length === 0) continue;

    // If any tag already matches an existing shelf, this book is already placed
    const matchesExisting = tags.some((t) => canonicalByLower.has(t.trim().slice(0, 18).toLowerCase()));
    if (matchesExisting) continue;

    // Count the book's primary tag first (prevents one noisy book from consuming all shelf slots)
    const primary = tags[0]?.trim().slice(0, 18);
    if (!primary) continue;
    const key = primary.toLowerCase();
    const prev = tagFreq.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      tagFreq.set(key, { label: primary, count: 1 });
    }
  }

  const rankedTags = Array.from(tagFreq.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.label.toLowerCase().localeCompare(b.label.toLowerCase());
  });

  for (const candidate of rankedTags) {
    if (folders.length >= maxFolders) break;
    const key = candidate.label.toLowerCase();
    if (!canonicalByLower.has(key)) {
      canonicalByLower.set(key, candidate.label);
      folders.push(candidate.label);
    }
  }

  const effectiveFolderMap: Record<string, string> = {};
  for (const book of books) {
    if (Object.prototype.hasOwnProperty.call(manualFolderMap, book.name)) {
      const manual = manualFolderMap[book.name];
      if (manual && manual !== CALIBRE_EXPLICIT_NONE) {
        effectiveFolderMap[book.name] = manual;
      }
      continue;
    }
    const tags = book.tags ?? [];
    for (const rawTag of tags) {
      const canonical = canonicalByLower.get(rawTag.trim().slice(0, 18).toLowerCase());
      if (canonical) {
        effectiveFolderMap[book.name] = canonical;
        break;
      }
    }
  }

  return { folders, effectiveFolderMap };
}
