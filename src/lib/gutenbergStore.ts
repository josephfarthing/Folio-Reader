export interface GutenbergStoreTab {
  id: 'popular' | 'fiction' | 'scifi' | 'mystery' | 'history' | 'search';
  label: string;
  path?: string;
  isSearch?: boolean;
}

export interface GutenbergBookItem {
  id: number;
  title: string;
  author: string;
  downloads: number;
  lang: string;
  tags: string[];
  epubUrl: string;
  destPath: string;
}

export interface GutenbergCatalogPage {
  items: GutenbergBookItem[];
  totalCount: number;
  nextPath: string | null;
  prevPath: string | null;
}

export const GUTENBERG_STORE_TABS: GutenbergStoreTab[] = [
  { id: 'popular', label: 'Popular', path: '/books/?languages=en&mime_type=application%2Fepub' },
  {
    id: 'fiction',
    label: 'Fiction',
    path: '/books/?languages=en&topic=fiction&mime_type=application%2Fepub',
  },
  {
    id: 'scifi',
    label: 'Sci-Fi',
    path: '/books/?languages=en&topic=science%20fiction&mime_type=application%2Fepub',
  },
  {
    id: 'mystery',
    label: 'Mystery',
    path: '/books/?languages=en&topic=detective&mime_type=application%2Fepub',
  },
  {
    id: 'history',
    label: 'History',
    path: '/books/?languages=en&topic=history&mime_type=application%2Fepub',
  },
  { id: 'search', label: 'Search', isSearch: true },
];

export const GUTENBERG_ALLOWED_HOSTS = new Set([
  'gutendex.com',
  'www.gutendex.com',
  'gutenberg.org',
  'www.gutenberg.org',
]);

export function isAllowedGutenbergHost(host: string): boolean {
  const h = (host || '').trim().toLowerCase();
  if (!h) return false;
  if (GUTENBERG_ALLOWED_HOSTS.has(h)) return true;
  return h.endsWith('.gutenberg.org');
}

export function formatGutenbergAuthor(rawName: string | null | undefined): string {
  const s = (rawName ?? '').trim();
  if (!s) return 'Unknown Author';
  const commaIdx = s.indexOf(',');
  if (commaIdx > 0) {
    const last = s.slice(0, commaIdx).trim();
    const rest = s.slice(commaIdx + 1).trim();
    const firstPart = rest.split(',')[0]?.trim() ?? '';
    if (firstPart) {
      return `${firstPart} ${last}`;
    }
  }
  return s;
}

export function formatGutenbergCount(n: number): string {
  const num = Number.isFinite(n) ? Math.max(0, n) : 0;
  if (num >= 100000) return `${Math.round(num / 1000)}k`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(Math.floor(num));
}

function cleanFilenameSegment(raw: string, maxLen: number): string {
  let out = (raw || '')
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '')
    .replace(/[\s.]+$/, '');
  if (out.length > maxLen) {
    out = out.slice(0, maxLen).replace(/[\s.]+$/, '');
  }
  return out;
}

export function buildGutenbergFilename(title: string, author: string, id: number): string {
  const tPart = cleanFilenameSegment(title, 46);
  const aPart = author && author !== 'Unknown Author' ? cleanFilenameSegment(author, 22) : '';
  let stem = tPart;
  if (stem && aPart) {
    stem = `${stem} - ${aPart}`;
  } else if (!stem) {
    stem = `Gutenberg_${id || 0}`;
  }
  return `books/${stem}.epub`;
}

export function parseGutendexPath(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!isAllowedGutenbergHost(parsed.hostname)) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function parseGutendexCatalogResponse(raw: unknown): GutenbergCatalogPage | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.results)) return null;

  const items: GutenbergBookItem[] = [];
  for (const entry of obj.results) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const id = typeof r.id === 'number' ? Math.floor(r.id) : Number(r.id);
    const titleRaw = typeof r.title === 'string' ? r.title.replace(/[\r\n]+/g, ' ').trim() : '';
    if (!Number.isFinite(id) || id <= 0 || !titleRaw) continue;

    let rawAuthor = '';
    if (Array.isArray(r.authors) && r.authors[0] && typeof r.authors[0] === 'object') {
      const a0 = r.authors[0] as Record<string, unknown>;
      if (typeof a0.name === 'string') rawAuthor = a0.name;
    }
    const author = formatGutenbergAuthor(rawAuthor);

    let lang = 'EN';
    if (Array.isArray(r.languages) && typeof r.languages[0] === 'string') {
      lang = r.languages[0].toUpperCase();
    }

    let epubUrl = '';
    if (r.formats && typeof r.formats === 'object') {
      const formats = r.formats as Record<string, unknown>;
      if (typeof formats['application/epub+zip'] === 'string') {
        epubUrl = formats['application/epub+zip'];
      }
    }
    if (!epubUrl) {
      epubUrl = `https://www.gutenberg.org/cache/epub/${id}/pg${id}-images.epub`;
    }

    const srcTags =
      Array.isArray(r.bookshelves) && r.bookshelves.length > 0
        ? r.bookshelves
        : Array.isArray(r.subjects)
          ? r.subjects
          : [];
    const tags: string[] = [];
    for (const rawTag of srcTags.slice(0, 3)) {
      if (typeof rawTag !== 'string') continue;
      const cleaned = rawTag
        .replace(/^Browsing:\s*/i, '')
        .replace(/\s*--\s*.*$/, '')
        .trim();
      if (cleaned.length > 0 && cleaned.length <= 34) {
        tags.push(cleaned);
      }
    }

    items.push({
      id,
      title: titleRaw,
      author,
      downloads: typeof r.download_count === 'number' ? r.download_count : 0,
      lang,
      tags,
      epubUrl,
      destPath: buildGutenbergFilename(titleRaw, author, id),
    });
  }

  return {
    items,
    totalCount: typeof obj.count === 'number' ? obj.count : items.length,
    nextPath: parseGutendexPath(typeof obj.next === 'string' ? obj.next : null),
    prevPath: parseGutendexPath(typeof obj.previous === 'string' ? obj.previous : null),
  };
}

export function buildGutenbergSearchPath(query: string): string {
  return `/books/?languages=en&mime_type=application%2Fepub&search=${encodeURIComponent(query.trim())}`;
}

export async function fetchGutendexCatalog(
  path: string,
  signal?: AbortSignal
): Promise<GutenbergCatalogPage> {
  const safePath = path.startsWith('/') ? path : `/${path}`;
  const resp = await fetch(`https://gutendex.com${safePath}`, { signal });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const json: unknown = await resp.json();
  const parsed = parseGutendexCatalogResponse(json);
  if (!parsed) {
    throw new Error('Could not parse catalog response.');
  }
  return parsed;
}
