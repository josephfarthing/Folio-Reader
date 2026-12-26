import type { BookEntry } from '../types';

export interface BookStorageItem {
  book: BookEntry;
  fileBytes: number;
  cacheBytes: number;
  totalBytes: number;
}

export interface LibraryStorageSummary {
  items: BookStorageItem[];
  booksBytes: number;
  cacheBytes: number;
  totalBytes: number;
  bookCount: number;
}

/**
 * Formats a byte count into a concise human-readable storage label matching
 * Playdate Lua's `ui.formatBytes` (`B`, `KB`, `MB`).
 */
export function formatStorageBytes(bytes: number): string {
  const b = Math.max(0, Math.floor(Number.isFinite(bytes) ? bytes : 0));
  if (b >= 1024 * 1024) {
    const mb = b / (1024 * 1024);
    if (mb >= 100) return `${Math.round(mb)} MB`;
    return `${mb.toFixed(1)} MB`;
  }
  if (b >= 1024) {
    return `${Math.max(1, Math.floor((b + 512) / 1024))} KB`;
  }
  return `${b} B`;
}

/**
 * Validates that a deletion path stays strictly inside Folio's `books/` or `cache/`
 * directories with zero path-traversal segments (`..`) or absolute paths.
 */
export function isSafeStorageDeletePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (path.includes('..')) return false;
  if (path.startsWith('/')) return false;
  return (
    (path.startsWith('books/') && path.length > 6) ||
    (path.startsWith('cache/') && path.length > 6)
  );
}

const BUILTIN_SAMPLE_SIZES: Record<string, number> = {
  'alice in wonderland.pdb': 188_416,
  'frankenstein.pdb': 452_608,
  'moby dick.pdb': 1_269_760,
  'pride and prejudice.pdb': 749_568,
  'sherlock holmes.pdb': 602_112,
  'the time machine.pdb': 208_896,
};

export function estimateBookStorageBytes(book: BookEntry): number {
  if (book.customContent) {
    return Math.max(1024, new TextEncoder().encode(book.customContent).length);
  }
  const key = (book.filename || '').trim().toLowerCase();
  return BUILTIN_SAMPLE_SIZES[key] ?? 245_760;
}

export function computeLibraryStorageSummary(
  books: BookEntry[],
  extraCacheBytes = 0
): LibraryStorageSummary {
  const items: BookStorageItem[] = [];
  let booksBytes = 0;

  for (const book of books) {
    const fileBytes = estimateBookStorageBytes(book);
    const cacheBytes = 0;
    booksBytes += fileBytes;
    items.push({
      book,
      fileBytes,
      cacheBytes,
      totalBytes: fileBytes + cacheBytes,
    });
  }

  items.sort((a, b) => {
    if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
    return a.book.name.localeCompare(b.book.name);
  });

  const safeCache = Math.max(0, Math.floor(extraCacheBytes));
  return {
    items,
    booksBytes,
    cacheBytes: safeCache,
    totalBytes: booksBytes + safeCache,
    bookCount: books.length,
  };
}
