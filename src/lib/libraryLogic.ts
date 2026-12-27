import type { BookEntry, Bookmark, BookProgressState, LibrarySortMode } from '../types';
import { BUNDLED_BOOK_COVERS } from './bundledCovers';

export const TAB_READING = -1;
export const TAB_ALL_BOOKS = 0;
export const MAX_CUSTOM_FOLDERS = 5;

export const BUNDLED_BOOKS: BookEntry[] = [
  {
    name: 'Adventures of Sherlock Holmes',
    filename: 'Adventures of Sherlock Holmes.txt',
    ext: '.txt',
    path: '/books/Adventures%20of%20Sherlock%20Holmes.txt',
    isPDB: false,
    author: 'Arthur Conan Doyle',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Adventures of Sherlock Holmes'],
  },
  {
    name: 'Frankenstein',
    filename: 'Frankenstein.txt',
    ext: '.txt',
    path: '/books/Frankenstein.txt',
    isPDB: false,
    author: 'Mary Shelley',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Frankenstein'],
  },
  {
    name: 'Northanger Abbey',
    filename: 'Northanger Abbey.txt',
    ext: '.txt',
    path: '/books/Northanger%20Abbey.txt',
    isPDB: false,
    author: 'Jane Austen',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Northanger Abbey'],
  },
  {
    name: 'Pride and Prejudice',
    filename: 'Pride and Prejudice.txt',
    ext: '.txt',
    path: '/books/Pride%20and%20Prejudice.txt',
    isPDB: false,
    author: 'Jane Austen',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Pride and Prejudice'],
  },
  {
    name: 'The Great Gatsby',
    filename: 'The Great Gatsby.txt',
    ext: '.txt',
    path: '/books/The%20Great%20Gatsby.txt',
    isPDB: false,
    author: 'F. Scott Fitzgerald',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['The Great Gatsby'],
  },
  {
    name: 'Folio User Guide',
    filename: 'Folio User Guide.pdb',
    ext: '.pdb',
    path: '/books/Folio%20User%20Guide.pdb',
    isPDB: true,
    author: 'Folio',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Folio User Guide'],
  },
  {
    name: 'Ulysses - James Joyce',
    filename: 'Ulysses - James Joyce.pdb',
    ext: '.pdb',
    path: '/books/Ulysses%20-%20James%20Joyce.pdb',
    isPDB: true,
    author: 'James Joyce',
    isBuiltIn: true,
    cover: BUNDLED_BOOK_COVERS['Ulysses - James Joyce'],
  },
];

export function sortBooksAZ(books: BookEntry[]): BookEntry[] {
  return [...books].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export const SORT_MODE_ORDER: LibrarySortMode[] = ['recent', 'az', 'author', 'unread'];

export function cycleSortMode(current: LibrarySortMode): LibrarySortMode {
  const idx = SORT_MODE_ORDER.indexOf(current);
  return SORT_MODE_ORDER[(idx + 1) % SORT_MODE_ORDER.length];
}

export function getSortModeLabel(mode: LibrarySortMode): string {
  switch (mode) {
    case 'recent':
      return 'Recent';
    case 'author':
      return 'Author';
    case 'unread':
      return 'Unread';
    case 'az':
    default:
      return 'A–Z';
  }
}

export function sortBooks(
  books: BookEntry[],
  booksState: Record<string, BookProgressState>,
  sortMode: LibrarySortMode = 'az'
): BookEntry[] {
  if (sortMode === 'recent') {
    return [...books].sort((a, b) => {
      const ra = booksState[a.name]?.lastReadAt ?? 0;
      const rb = booksState[b.name]?.lastReadAt ?? 0;
      if (ra !== rb) return rb - ra;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  }
  if (sortMode === 'author') {
    return [...books].sort((a, b) => {
      const aa = (a.author ?? '').trim().toLowerCase();
      const ab = (b.author ?? '').trim().toLowerCase();
      if (aa && !ab) return -1;
      if (!aa && ab) return 1;
      if (aa !== ab) return aa.localeCompare(ab);
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  }
  if (sortMode === 'unread') {
    const rank = (book: BookEntry): number => {
      const st = booksState[book.name];
      const pct = st?.progress ?? 0;
      if (st?.finished || pct >= 0.995) return 2; // Finished last
      if (pct > 0.005) return 1; // Reading second
      return 0; // Unread first
    };
    return [...books].sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  }
  return sortBooksAZ(books);
}

export function buildMasterLibrary(
  customBooks: BookEntry[],
  hideBuiltIn = false
): BookEntry[] {
  const byName = new Map<string, BookEntry>();
  if (!hideBuiltIn) {
    for (const book of BUNDLED_BOOKS) byName.set(book.name, book);
  }
  for (const book of customBooks) byName.set(book.name, book);
  return sortBooksAZ(Array.from(byName.values()));
}

export function getTabName(tabIndex: number, folders: string[]): string | null {
  if (tabIndex === TAB_READING) return 'Reading';
  if (tabIndex === TAB_ALL_BOOKS) return 'All Books';
  if (tabIndex >= 1 && tabIndex <= folders.length) return folders[tabIndex - 1];
  if (tabIndex === folders.length + 1 && folders.length < MAX_CUSTOM_FOLDERS) return '+ Folder';
  return null;
}

export function getMaxTabIndex(folders: string[]): number {
  return folders.length < MAX_CUSTOM_FOLDERS ? folders.length + 1 : folders.length;
}

export function getBooksForTab(
  tabIndex: number,
  masterLibrary: BookEntry[],
  booksState: Record<string, BookProgressState>,
  folders: string[],
  folderMap: Record<string, string>,
  sortMode: LibrarySortMode = 'az'
): BookEntry[] {
  let filtered: BookEntry[];
  if (tabIndex === TAB_ALL_BOOKS) {
    filtered = masterLibrary;
  } else if (tabIndex === TAB_READING) {
    filtered = masterLibrary.filter((book) => {
      const entry = booksState[book.name];
      const progress = entry?.progress ?? 0;
      return !entry?.finished && progress > 0.005 && progress < 0.995;
    });
  } else if (tabIndex >= 1 && tabIndex <= folders.length) {
    const folderName = folders[tabIndex - 1];
    filtered = masterLibrary.filter((book) => folderMap[book.name] === folderName);
  } else {
    return [];
  }
  return sortBooks(filtered, booksState, sortMode);
}

export function toggleBookFinished(
  booksState: Record<string, BookProgressState>,
  bookName: string
): Record<string, BookProgressState> {
  const existing = booksState[bookName] ?? { readIndex: 0, progress: 0, bookmarks: [] };
  const isNowFinished = !(existing.finished || existing.progress >= 0.995);
  return {
    ...booksState,
    [bookName]: {
      ...existing,
      finished: isNowFinished,
      progress: isNowFinished ? 1 : existing.progress >= 0.995 ? 0 : existing.progress,
      readIndex: !isNowFinished && existing.progress >= 0.995 ? 0 : existing.readIndex,
    },
  };
}

export function resetBookProgress(
  booksState: Record<string, BookProgressState>,
  bookName: string
): Record<string, BookProgressState> {
  const existing = booksState[bookName];
  return {
    ...booksState,
    [bookName]: {
      readIndex: 0,
      progress: 0,
      finished: false,
      lastReadAt: 0,
      bookmarks: existing?.bookmarks ?? [],
    },
  };
}

export function createFolder(folders: string[], rawName: string): string[] {
  const trimmed = rawName.trim().slice(0, 18);
  if (!trimmed || folders.length >= MAX_CUSTOM_FOLDERS) return folders;
  if (folders.some((f) => f.toLowerCase() === trimmed.toLowerCase())) return folders;
  return [...folders, trimmed];
}

export function deleteFolderAt(
  folders: string[],
  folderMap: Record<string, string>,
  folderIndex: number
): { folders: string[]; folderMap: Record<string, string> } {
  if (folderIndex < 1 || folderIndex > folders.length) {
    return { folders, folderMap };
  }
  const removedName = folders[folderIndex - 1];
  const nextFolders = folders.filter((_, idx) => idx !== folderIndex - 1);
  const nextMap: Record<string, string> = {};
  for (const [bookTitle, assigned] of Object.entries(folderMap)) {
    if (assigned !== removedName) nextMap[bookTitle] = assigned;
  }
  return { folders: nextFolders, folderMap: nextMap };
}

export function assignBookToFolder(
  folderMap: Record<string, string>,
  bookName: string,
  folderName: string | null
): Record<string, string> {
  const next = { ...folderMap };
  if (!folderName) {
    delete next[bookName];
  } else {
    next[bookName] = folderName;
  }
  return next;
}

export function isRangeBookmarked(
  bookmarks: Bookmark[],
  pageStart: number,
  pageEnd: number
): boolean {
  return bookmarks.some((bm) => bm.index >= pageStart && bm.index <= Math.max(pageStart, pageEnd));
}

export function formatBookmarkTimestamp(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function toggleBookmarkForPage(
  bookmarks: Bookmark[],
  pageStart: number,
  pageEnd: number,
  progress: number,
  snippet: string,
  now: Date = new Date()
): { bookmarks: Bookmark[]; added: boolean } {
  const existingIdx = bookmarks.findIndex(
    (bm) => bm.index >= pageStart && bm.index <= Math.max(pageStart, pageEnd)
  );
  if (existingIdx !== -1) {
    return {
      bookmarks: bookmarks.filter((_, idx) => idx !== existingIdx),
      added: false,
    };
  }
  const cleanSnippet = snippet.trim().slice(0, 42) || `Page at ${Math.round(progress * 100)}%`;
  const next = [
    ...bookmarks,
    {
      index: pageStart,
      progress,
      snippet: cleanSnippet,
      time: formatBookmarkTimestamp(now),
    },
  ].sort((a, b) => a.index - b.index);
  return { bookmarks: next, added: true };
}
