import type {
  BookEntry,
  BookProgressState,
  HeaderToolId,
  LibrarySortMode,
  ShelfDrillTarget,
  UnifiedLibraryTab,
} from '../types';
import {
  DEFAULT_OPDS_CATALOGUES,
  OPDS_CATALOGUE_PRESETS,
  splitCatalogueCardLines,
  type SavedOpdsCatalogue,
} from './calibreOpds';
import {
  MAX_CUSTOM_FOLDERS,
  TAB_ALL_BOOKS,
  TAB_READING,
  getBooksForTab,
  sortBooks,
} from './libraryLogic';

export type EditorialJacketStyle = 0 | 1 | 2 | 3;

export type ProceduralArchetype =
  | 'triband'
  | 'bauhaus'
  | 'spine'
  | 'monograph'
  | 'diagonal'
  | 'weave';

export type ProceduralPattern = 'solid' | 'bayer50' | 'diag' | 'horiz' | 'dots' | 'checker';

export type ProceduralMotif = 'circles' | 'rings' | 'diamonds' | 'bars' | 'arch' | 'grid';

export type ProceduralBorder = 'single' | 'double' | 'notched' | 'framed';

export interface ProceduralCoverSpec {
  seed: number;
  archetype: ProceduralArchetype;
  archetypeIndex: number;
  pattern: ProceduralPattern;
  patternIndex: number;
  motif: ProceduralMotif;
  motifIndex: number;
  border: ProceduralBorder;
  borderIndex: number;
  inverted: boolean;
  serifTitle: boolean;
  bandRatio: number;
  motifCount: number;
  accentOffset: number;
  spineWidth: number;
}

export const HOME_SHELF_LIMIT = 8;
export const TAB_RECENTLY_ADDED = -3;
export const TAB_STORES_HUB = -2;

export type StoreHubCardId = string;

export type StoreHubIconKind = 'gutenberg' | 'standard-ebooks' | 'calibre' | 'opds' | 'add' | 'storage';

export interface StoreHubCard {
  id: StoreHubCardId;
  title: string;
  cardLines: [string, string];
  badge: string;
  subtitle: string;
  available: boolean;
  iconKind?: StoreHubIconKind;
  catalogueId?: string;
}

export function buildStoreHubCards(
  opdsCatalogues: SavedOpdsCatalogue[] = DEFAULT_OPDS_CATALOGUES
): StoreHubCard[] {
  const list =
    opdsCatalogues && opdsCatalogues.length > 0 ? opdsCatalogues : DEFAULT_OPDS_CATALOGUES;

  const cards: StoreHubCard[] = [
    {
      id: 'gutenberg',
      title: 'Project Gutenberg',
      cardLines: ['Project', 'Gutenberg'],
      badge: '70k+ Free',
      subtitle: 'Browse & download free public-domain EPUBs over Wi-Fi.',
      available: true,
      iconKind: 'gutenberg',
    },
  ];

  for (const cat of list) {
    const preset = OPDS_CATALOGUE_PRESETS.find((p) => p.id === cat.presetId);
    const isStandard =
      cat.presetId === 'standard-ebooks-public' || cat.presetId === 'standard-ebooks-patrons';
    const isCalibre = cat.presetId === 'calibre';
    const hasAuth = Boolean(cat.username?.trim());
    const badge =
      cat.presetId === 'standard-ebooks-patrons'
        ? hasAuth
          ? 'Patrons'
          : 'Login'
        : isStandard
          ? 'Free'
          : isCalibre
            ? cat.url?.trim()
              ? 'Wi-Fi'
              : 'Set Up'
            : hasAuth
              ? 'Auth'
              : preset?.badge ?? 'OPDS';
    const subtitle =
      cat.presetId === 'standard-ebooks-patrons'
        ? hasAuth
          ? 'Full Standard Ebooks Patrons Circle OPDS catalogue.'
          : 'Full curated OPDS catalogue · enter Patrons email in Server tab.'
        : isStandard
          ? 'Curated classic editions · public New Releases or Patrons OPDS.'
          : isCalibre
            ? cat.url?.trim()
              ? `Calibre server: ${cat.url.trim()}`
              : 'Browse & download books from your Calibre Content Server over Wi-Fi.'
            : cat.url?.trim()
              ? `OPDS catalogue: ${cat.url.trim()}`
              : preset?.subtitle ?? 'Custom OPDS 1.2 library with optional authentication.';

    cards.push({
      id: cat.id,
      title: cat.name,
      cardLines: splitCatalogueCardLines(cat.name),
      badge,
      subtitle,
      available: true,
      iconKind: isStandard ? 'standard-ebooks' : isCalibre ? 'calibre' : 'opds',
      catalogueId: cat.id,
    });
  }

  cards.push(
    {
      id: 'add-catalogue',
      title: 'Add Catalogue',
      cardLines: ['+ Add', 'Catalogue'],
      badge: 'Presets',
      subtitle: 'Add Standard Ebooks, Calibre, or any custom OPDS server with auth.',
      available: true,
      iconKind: 'add',
    },
    {
      id: 'storage',
      title: 'Folio Storage',
      cardLines: ['Folio', 'Storage'],
      badge: 'Manage',
      subtitle: 'Inspect book sizes, delete books & clear EPUB cache.',
      available: true,
      iconKind: 'storage',
    }
  );

  return cards;
}

export const HOME_STORE_HUB_CARDS: StoreHubCard[] = buildStoreHubCards(DEFAULT_OPDS_CATALOGUES);

export interface LibraryShelfRow {
  tabIdx: number;
  label: string;
  books: BookEntry[];
  totalCount: number;
  hasViewAll?: boolean;
  viewAllTargetTabIdx?: number;
  isStoreHub?: boolean;
  storeCards?: StoreHubCard[];
  isNewFolder?: boolean;
  isSearchRow?: boolean;
}

export function getShelfRowItemCount(row: LibraryShelfRow | null | undefined): number {
  if (!row) return 0;
  if (row.isStoreHub) return row.storeCards?.length ?? 0;
  if (row.isNewFolder) return 1;
  return row.books.length + (row.hasViewAll ? 1 : 0);
}

export interface LibraryListTab {
  idx: number;
  label: string;
}

/**
 * Builds the canonical Compact List tab strip in the same order as the Hybrid Home screen:
 * Reading -> All Books -> Custom Folders -> Stores & Sync -> + Folder (when slots remain).
 */
export function buildListTabs(folders: string[]): LibraryListTab[] {
  const tabs: LibraryListTab[] = [
    { idx: TAB_READING, label: 'Reading' },
    { idx: TAB_ALL_BOOKS, label: 'All Books' },
  ];
  folders.forEach((name, i) => {
    tabs.push({ idx: i + 1, label: name });
  });
  tabs.push({ idx: TAB_STORES_HUB, label: 'Stores & Sync' });
  if (folders.length < MAX_CUSTOM_FOLDERS) {
    tabs.push({ idx: folders.length + 1, label: '+ Folder' });
  }
  return tabs;
}

/**
 * Steps left/right through the ordered Compact List tabs, clamping cleanly at both ends.
 */
export function stepListTabIndex(
  currentTabIdx: number,
  delta: number,
  folders: string[]
): number {
  const tabs = buildListTabs(folders);
  if (tabs.length === 0) return TAB_ALL_BOOKS;
  const curPos = tabs.findIndex((t) => t.idx === currentTabIdx);
  const basePos = curPos >= 0 ? curPos : tabs.findIndex((t) => t.idx === TAB_ALL_BOOKS);
  const safeBase = basePos >= 0 ? basePos : 0;
  const nextPos = Math.max(0, Math.min(tabs.length - 1, safeBase + delta));
  return tabs[nextPos].idx;
}

export interface BookSearchMatch {
  charIndex: number;
  progress: number;
  pct: number;
  snippet: string;
}

const ARCHETYPES: ProceduralArchetype[] = [
  'triband',
  'bauhaus',
  'spine',
  'monograph',
  'diagonal',
  'weave',
];
const PATTERNS: ProceduralPattern[] = ['solid', 'bayer50', 'diag', 'horiz', 'dots', 'checker'];
const MOTIFS: ProceduralMotif[] = ['circles', 'rings', 'diamonds', 'bars', 'arch', 'grid'];
const BORDERS: ProceduralBorder[] = ['single', 'double', 'notched', 'framed'];

/**
 * Deterministic title hash matching `ui.hashTitle` in `source/main.lua`
 * so fallback procedural jackets stay identical across Playdate and Web Simulator.
 */
export function hashBookTitle(title: string): number {
  const s = title || 'Book';
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = (h * 33 + (s.charCodeAt(i) & 0xff)) % 1000003;
  }
  return h;
}

export function getEditorialJacketStyle(title: string): EditorialJacketStyle {
  return (hashBookTitle(title) % 4) as EditorialJacketStyle;
}

/**
 * Deterministic seeded PRNG (LCG matching `ui.coverSeedNext` in `source/main.lua`)
 * that generates reproducible, varied 1-bit editorial book covers from title + author.
 */
export function generateProceduralCoverSpec(
  title: string,
  author?: string
): ProceduralCoverSpec {
  const key = `${title || 'Book'}|${author || ''}`;
  let seed = hashBookTitle(key);
  const nextInt = (mod: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483647;
    return seed % mod;
  };

  const archetypeIndex = nextInt(ARCHETYPES.length);
  const patternIndex = nextInt(PATTERNS.length);
  const motifIndex = nextInt(MOTIFS.length);
  const borderIndex = nextInt(BORDERS.length);
  const inverted = nextInt(100) < 28;
  const serifTitle = nextInt(100) < 68;
  const bandRatio = 0.34 + nextInt(19) * 0.01; // 0.34 .. 0.52
  const motifCount = 2 + nextInt(4); // 2 .. 5
  const accentOffset = nextInt(3) - 1; // -1, 0, +1
  const spineWidth = 7 + nextInt(5); // 7 .. 11px

  return {
    seed,
    archetype: ARCHETYPES[archetypeIndex],
    archetypeIndex,
    pattern: PATTERNS[patternIndex],
    patternIndex,
    motif: MOTIFS[motifIndex],
    motifIndex,
    border: BORDERS[borderIndex],
    borderIndex,
    inverted,
    serifTitle,
    bandRatio,
    motifCount,
    accentOffset,
    spineWidth,
  };
}

/**
 * Computes edge-clamped horizontal scroll offset (in px) for a uniform-height shelf row
 * so Book #1 sits cleanly flush-left with 4–5 books filling the full 400px screen,
 * middle books glide smoothly centered, and the last book rests cleanly flush-right.
 */
export function computeShelfScrollX(
  selectedIdx: number,
  bookCount: number,
  cardW = 68,
  gap = 12,
  viewportW = 400,
  padX = 16
): number {
  if (bookCount <= 0) return 0;
  const pitch = cardW + gap;
  const totalContentW = padX * 2 + bookCount * cardW + Math.max(0, bookCount - 1) * gap;
  const maxScroll = Math.max(0, totalContentW - viewportW);
  if (maxScroll <= 0) return 0;

  const clampedIdx = Math.max(0, Math.min(bookCount - 1, selectedIdx));
  const cardCenter = padX + clampedIdx * pitch + cardW / 2;
  const desired = cardCenter - viewportW / 2;
  return Math.max(0, Math.min(maxScroll, Math.round(desired)));
}

export interface BookOpenRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BookOpenFlutterPage {
  /** Normalized turn progress 0 (right page edge) -> 1 (settled onto left page) */
  progress: number;
  /** Signed X offset of the fluttering page tip relative to spineX (+pageW .. -leftW) */
  tipOffsetX: number;
  /** Outward vertical arch height in px as the leaf lifts over the spine */
  archPx: number;
  /** Width of the underside shadow near the hinge/fold */
  shadowW: number;
}

export interface BookOpenFrame {
  /** Spine hinge X in 400x240 LCD coordinates (becomes 0 at full zoom) */
  x: number;
  /** Top Y of the right reading page in 400x240 LCD coordinates (becomes 0 at full zoom) */
  y: number;
  /** Width of the right reading page (68 -> 400 on zoom) */
  w: number;
  /** Height of the right reading page (96 -> 240 on zoom) */
  h: number;
  /** Phase 2 zoom progress 0..1 */
  zoomT: number;
  /** Cover hinge angle in radians: 0 (closed over right page) -> ~2.95 (open to left of spine) */
  coverAngle: number;
  /** Width of the front cover still on the RIGHT of spineX while opening (coverAngle < PI/2) */
  frontCoverRightW: number;
  /** Perspective vertical lift of the opening cover's outer edge in px */
  frontCoverLiftPx: number;
  /** Width of the opened left page / inside cover to the LEFT of spineX (coverAngle >= PI/2) */
  leftSpreadW: number;
  /** Stacked fore-edge lines along the right edge of the open book */
  foreEdgeLines: number;
  /** Active fluttering pages sweeping right-to-left over the open spine */
  flutterPages: BookOpenFlutterPage[];
  /** Opacity of subtle scrim behind the floating open book */
  veilOpacity: number;
}

/**
 * Two-phase physical book-opening choreography on the 400x240 Playdate LCD:
 *  - Phase 1 (t = 0.00..0.58): Book lifts slightly right on the shelf, front cover hinges
 *    open to the left into a real two-page spread, and 3 crisp paper leaves flutter across
 *    the spine from right to left.
 *  - Phase 2 (t = 0.58..1.00): Camera zooms smoothly into the right-hand open page from
 *    its shelf size up to the full 400x240 reading viewport (sliding the left page off-screen).
 */
export function computeBookOpenFrame(
  rawT: number,
  startRect: BookOpenRect,
  screenW = 400,
  screenH = 240
): BookOpenFrame {
  const t = Math.max(0, Math.min(1, rawT));

  // Phase 1 lift & gentle horizontal nudge so even Book #1 has room for its left cover to open
  const liftRaw = Math.min(1, t / 0.24);
  const liftEase = 1 - Math.pow(1 - liftRaw, 3);
  const openSpineX = Math.max(startRect.x, Math.min(screenW - startRect.w - 16, 86));
  const openPageY = Math.max(14, startRect.y - 6);
  const openW = Math.round(startRect.w * (1 + 0.12 * liftEase));
  const openH = Math.round(startRect.h * (1 + 0.12 * liftEase));
  const p1X = startRect.x + (openSpineX - startRect.x) * liftEase;
  const p1Y = startRect.y + (openPageY - startRect.y) * liftEase;

  // Phase 2 zoom-in (t = 0.58 -> 1.00): right-hand reading page zooms smoothly to fill 400x240
  const zoomRaw = t <= 0.58 ? 0 : Math.min(1, (t - 0.58) / 0.42);
  const zoomT = zoomRaw < 0.5
    ? 2 * zoomRaw * zoomRaw
    : 1 - Math.pow(-2 * zoomRaw + 2, 2) / 2;

  const x = Math.round(p1X + (0 - p1X) * zoomT);
  const y = Math.round(p1Y + (0 - p1Y) * zoomT);
  const w = Math.round(openW + (screenW - openW) * zoomT);
  const h = Math.round(openH + (screenH - openH) * zoomT);

  // Hinged front cover swings from 0 rad (closed) -> 2.95 rad (open flat to the left) over t = 0..0.34
  const coverRaw = Math.min(1, t / 0.34);
  const coverEase = coverRaw < 0.5
    ? 2 * coverRaw * coverRaw
    : 1 - Math.pow(-2 * coverRaw + 2, 2) / 2;
  const coverAngle = coverEase * (Math.PI * 0.94);

  const cosA = Math.cos(coverAngle);
  const sinA = Math.sin(coverAngle);
  const frontCoverRightW = cosA > 0 ? Math.round(cosA * w) : 0;
  const frontCoverLiftPx = cosA > 0 ? Math.round(sinA * Math.min(12, h * 0.1)) : 0;
  const leftSpreadW = cosA < 0 ? Math.round(Math.abs(cosA) * w * 0.94) : 0;

  // Three staggered crisp paper leaves flutter across the open spine during Phase 1 (t = 0.22..0.64)
  const starts = [0.22, 0.32, 0.42];
  const leafDur = 0.23;
  const flutterPages: BookOpenFlutterPage[] = [];
  if (zoomT < 0.55) {
    for (let i = 0; i < starts.length; i++) {
      const localT = (t - starts[i]) / leafDur;
      if (localT > 0.02 && localT < 0.98) {
        const p = localT < 0.5 ? 2 * localT * localT : 1 - Math.pow(-2 * localT + 2, 2) / 2;
        const angle = p * Math.PI;
        const sine = Math.sin(angle);
        const tipOffsetX = Math.round(Math.cos(angle) * w * 0.94);
        const archPx = Math.max(2, Math.round(sine * Math.min(14, h * 0.11)));
        const shadowW = Math.max(2, Math.round(sine * 7));
        flutterPages.push({ progress: p, tipOffsetX, archPx, shadowW });
      }
    }
  }

  // Stacked paper fore-edge lines on the right rim of the open book (fade as we zoom into the page)
  const foreEdgeLines = zoomT < 0.65 ? Math.max(1, Math.round((1 - zoomT / 0.65) * 3)) : 0;
  const veilOpacity = Math.min(0.45, liftEase * 0.18 + zoomT * 0.28);

  return {
    x,
    y,
    w,
    h,
    zoomT,
    coverAngle,
    frontCoverRightW,
    frontCoverLiftPx,
    leftSpreadW,
    foreEdgeLines,
    flutterPages,
    veilOpacity,
  };
}

/**
 * Builds the ordered list of stacked horizontal shelf rows for Cover Shelf mode.
 * Mirrors `ui.getShelfRows` in `source/main.lua`:
 * - Active search filter collapses to a single filtered "Search Results" row
 * - Reading row appears at top once at least one book is in progress
 * - All Books + custom folders follow in order, ending with "+ New Folder" when slots remain
 */
export function buildLibraryShelfRows(
  allBooks: BookEntry[],
  folders: string[],
  folderMap: Record<string, string>,
  booksState: Record<string, BookProgressState>,
  sortMode: LibrarySortMode,
  filterQuery: string,
  storeCards: StoreHubCard[] = HOME_STORE_HUB_CARDS
): LibraryShelfRow[] {
  const trimmed = filterQuery.trim();
  if (trimmed.length > 0) {
    const allSorted = getBooksForTab(
      TAB_ALL_BOOKS,
      allBooks,
      booksState,
      folders,
      folderMap,
      sortMode
    );
    const matched = filterBooksByQuery(allSorted, trimmed);
    return [
      {
        tabIdx: TAB_ALL_BOOKS,
        label: `Search: "${trimmed}"`,
        books: matched.slice(0, HOME_SHELF_LIMIT),
        totalCount: matched.length,
        hasViewAll: matched.length > HOME_SHELF_LIMIT,
        viewAllTargetTabIdx: TAB_ALL_BOOKS,
        isSearchRow: true,
      },
    ];
  }

  const rows: LibraryShelfRow[] = [];

  // 1. Continue Reading (most recently read first, capped to HOME_SHELF_LIMIT covers)
  const readingBooks = getBooksForTab(
    TAB_READING,
    allBooks,
    booksState,
    folders,
    folderMap,
    'recent'
  );
  if (readingBooks.length > 0) {
    rows.push({
      tabIdx: TAB_READING,
      label: 'Reading',
      books: readingBooks.slice(0, HOME_SHELF_LIMIT),
      totalCount: readingBooks.length,
      hasViewAll: readingBooks.length > HOME_SHELF_LIMIT,
      viewAllTargetTabIdx: TAB_READING,
    });
  }

  // 2. Recently Added (downloaded / sideloaded non-built-in books, newest first)
  const addedBooks = allBooks
    .filter((b) => !b.isBuiltIn)
    .sort((a, b) => {
      const aa = a.addedAt ?? 0;
      const ab = b.addedAt ?? 0;
      if (aa !== ab) return ab - aa;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
  if (addedBooks.length > 0) {
    rows.push({
      tabIdx: TAB_RECENTLY_ADDED,
      label: 'Recently Added',
      books: addedBooks.slice(0, HOME_SHELF_LIMIT),
      totalCount: addedBooks.length,
      hasViewAll: addedBooks.length > HOME_SHELF_LIMIT,
      viewAllTargetTabIdx: TAB_ALL_BOOKS,
    });
  }

  // 3. All Books showcase (capped to HOME_SHELF_LIMIT covers + View All bridge card)
  const allSorted = getBooksForTab(
    TAB_ALL_BOOKS,
    allBooks,
    booksState,
    folders,
    folderMap,
    sortMode
  );
  rows.push({
    tabIdx: TAB_ALL_BOOKS,
    label: 'All Books',
    books: allSorted.slice(0, HOME_SHELF_LIMIT),
    totalCount: allSorted.length,
    hasViewAll: allSorted.length > 0,
    viewAllTargetTabIdx: TAB_ALL_BOOKS,
  });

  // 4. Custom Folders (each capped to HOME_SHELF_LIMIT covers + View All when overflowing)
  folders.forEach((folderName, idx) => {
    const tabIdx = idx + 1;
    const fBooks = getBooksForTab(tabIdx, allBooks, booksState, folders, folderMap, sortMode);
    rows.push({
      tabIdx,
      label: folderName,
      books: fBooks.slice(0, HOME_SHELF_LIMIT),
      totalCount: fBooks.length,
      hasViewAll: fBooks.length > HOME_SHELF_LIMIT,
      viewAllTargetTabIdx: tabIdx,
    });
  });

  // 5. Stores & Sync fixed-design editorial card shelf (zero Wi-Fi overhead on Home)
  rows.push({
    tabIdx: TAB_STORES_HUB,
    label: 'Stores & Sync',
    books: [],
    totalCount: storeCards.length,
    isStoreHub: true,
    storeCards,
  });

  // 6. + New Folder creation row when custom shelf slots remain
  if (folders.length < MAX_CUSTOM_FOLDERS) {
    rows.push({
      tabIdx: folders.length + 1,
      label: '+ New Folder',
      books: [],
      totalCount: 0,
      isNewFolder: true,
    });
  }

  return rows;
}

/**
 * Mirrors `ui.isFooterSettingRow` in `source/main.lua`:
 * Row 0 (Footer HUD) and Row 1 (HUD Size) dock the live Typography bar to the top
 * so the bottom reading HUD stays completely unobstructed; all other rows dock at the bottom.
 */
export function isFooterSettingIndex(rowIndex: number): boolean {
  return rowIndex === 0 || rowIndex === 1;
}

/**
 * Filters a library shelf by case-insensitive substring on title or author.
 */
export function filterBooksByQuery(books: BookEntry[], rawQuery: string): BookEntry[] {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return books;
  return books.filter((book) => {
    if (book.name.toLowerCase().includes(needle)) return true;
    if (book.author && book.author.toLowerCase().includes(needle)) return true;
    if (book.series && book.series.toLowerCase().includes(needle)) return true;
    return false;
  });
}

function cleanSnippetText(raw: string): string {
  return raw
    .replace(/\u0006IMG:[^\n]*/g, ' ')
    .replace(/[\u0001-\u0006]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Case-insensitive plain substring search over a parsed book body, mirroring Folio's
 * chunked Lua scanner (`MAX_RESULTS = 50`, 24-char hit deduplication, concise context snippets).
 */
export function searchBookBody(
  body: string,
  rawQuery: string,
  maxResults = 50
): BookSearchMatch[] {
  const needle = rawQuery.trim().toLowerCase();
  if (!body || !needle) return [];

  const haystack = body.toLowerCase();
  const totalLen = Math.max(1, body.length);
  const results: BookSearchMatch[] = [];
  let pos = 0;
  let lastHitEnd = -25;

  while (results.length < maxResults && pos < haystack.length) {
    const found = haystack.indexOf(needle, pos);
    if (found === -1) break;

    // Skip matches inside internal inline image token lines (\x06IMG:...)
    const lineStart = body.lastIndexOf('\n', found) + 1;
    if (body.startsWith('\u0006IMG:', lineStart)) {
      pos = found + needle.length;
      continue;
    }

    if (found > lastHitEnd + 24) {
      const ctxStart = Math.max(0, found - 18);
      const ctxEnd = Math.min(body.length, found + needle.length + 28);
      let snippet = cleanSnippetText(body.slice(ctxStart, ctxEnd));
      if (ctxStart > 0 && snippet) snippet = `...${snippet}`;
      if (ctxEnd < body.length && snippet) snippet = `${snippet}...`;
      const progress = Math.max(0, Math.min(1, found / totalLen));
      results.push({
        charIndex: found,
        progress,
        pct: Math.floor(progress * 100),
        snippet: snippet || rawQuery.trim(),
      });
      lastHitEnd = found + needle.length;
    }

    pos = found + needle.length;
  }

  return results;
}

function isRasterCoverItem(item: { href: string; mediaType: string }): boolean {
  const mt = item.mediaType.toLowerCase();
  if (mt.includes('svg')) return false;
  if (mt.startsWith('image/')) return true;
  return /\.(?:jpe?g|png|gif|bmp|webp)$/i.test(item.href);
}

/**
 * Discovers the EPUB cover image href from OPF XML + manifest in priority order:
 * 1. EPUB3 `properties="cover-image"`
 * 2. EPUB2 `<meta name="cover" content="id"/>`
 * 3. Manifest raster image whose id or href contains "cover"
 */
export function extractOpfCoverHref(
  opfXml: string,
  manifest: Record<string, { href: string; mediaType: string; properties: string }>
): string | null {
  // 1. EPUB3 properties="cover-image"
  for (const item of Object.values(manifest)) {
    if (/\bcover-image\b/i.test(item.properties) && isRasterCoverItem(item)) {
      return item.href;
    }
  }

  // 2. EPUB2 <meta name="cover" content="..."/>
  const metaRe = /<(?:[a-z0-9_-]+:)?meta\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRe.exec(opfXml)) !== null) {
    const attrs = m[1];
    const nameMatch = attrs.match(/\bname\s*=\s*["']([^"']+)["']/i);
    const contentMatch = attrs.match(/\bcontent\s*=\s*["']([^"']+)["']/i);
    if (nameMatch && contentMatch && nameMatch[1].trim().toLowerCase() === 'cover') {
      const id = contentMatch[1].trim();
      const target = manifest[id];
      if (target && isRasterCoverItem(target)) {
        return target.href;
      }
    }
  }

  // 3. Filename / ID heuristic
  for (const [id, item] of Object.entries(manifest)) {
    if (!isRasterCoverItem(item)) continue;
    if (/cover/i.test(id) || /cover/i.test(item.href)) {
      return item.href;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Unified Split-Pane Library UI Model (v1.1.6-a12)
// ---------------------------------------------------------------------------

export const UNIFIED_TABS: Array<{ id: UnifiedLibraryTab; label: string }> = [
  { id: 'home', label: 'Home' },
  { id: 'library', label: 'Library' },
  { id: 'shelves', label: 'Shelves' },
  { id: 'stores', label: 'Get Books' },
];

export const HEADER_TOOLS: Array<{ id: HeaderToolId; label: string }> = [
  { id: 'search', label: 'Search' },
  { id: 'sort', label: 'Sort' },
  { id: 'storage', label: 'Storage' },
  { id: 'settings', label: 'Settings' },
];

export type UnifiedLibraryRow =
  | {
      kind: 'book';
      key: string;
      book: BookEntry;
      sectionTag?: 'reading' | 'recent';
    }
  | {
      kind: 'shelf';
      key: string;
      target: ShelfDrillTarget;
      books: BookEntry[];
      totalCount: number;
      finishedCount: number;
    }
  | {
      kind: 'newShelf';
      key: string;
      label: string;
    }
  | {
      kind: 'store';
      key: string;
      card: StoreHubCard;
    };

export function stepUnifiedTab(
  current: UnifiedLibraryTab,
  delta: number
): UnifiedLibraryTab {
  const idx = UNIFIED_TABS.findIndex((t) => t.id === current);
  const safe = idx >= 0 ? idx : 0;
  const next = Math.max(0, Math.min(UNIFIED_TABS.length - 1, safe + delta));
  return UNIFIED_TABS[next].id;
}

export function matchesBookFilter(book: BookEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (book.name.toLowerCase().includes(q)) return true;
  if (book.author && book.author.toLowerCase().includes(q)) return true;
  if (book.series && book.series.toLowerCase().includes(q)) return true;
  return false;
}

export function isBookFinished(st?: BookProgressState): boolean {
  return Boolean(st?.finished) || (st?.progress ?? 0) >= 0.995;
}

export function isBookReading(st?: BookProgressState): boolean {
  if (!st || isBookFinished(st)) return false;
  return (st.progress ?? 0) > 0.005;
}

export function isBookUnread(st?: BookProgressState): boolean {
  if (!st) return true;
  return !isBookFinished(st) && (st.progress ?? 0) <= 0.005;
}

export function buildHomeRows(
  masterLibrary: BookEntry[],
  booksState: Record<string, BookProgressState>,
  filterQuery = ''
): UnifiedLibraryRow[] {
  const filtered = filterQuery.trim()
    ? masterLibrary.filter((b) => matchesBookFilter(b, filterQuery))
    : masterLibrary;

  const reading = filtered
    .filter((b) => isBookReading(booksState[b.name]))
    .sort((a, b) => {
      const ra = booksState[a.name]?.lastReadAt ?? 0;
      const rb = booksState[b.name]?.lastReadAt ?? 0;
      if (ra !== rb) return rb - ra;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

  const readingSet = new Set(reading.map((b) => b.name));
  const recentUnread = filtered
    .filter((b) => !readingSet.has(b.name) && isBookUnread(booksState[b.name]))
    .sort((a, b) => {
      const ta = a.addedAt ?? 0;
      const tb = b.addedAt ?? 0;
      if (ta !== tb) return tb - ta;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

  const maxRecent = reading.length > 0 ? 6 : 8;
  const rows: UnifiedLibraryRow[] = [];

  for (const b of reading) {
    rows.push({ kind: 'book', key: `home-read:${b.name}`, book: b, sectionTag: 'reading' });
  }
  for (const b of recentUnread.slice(0, maxRecent)) {
    rows.push({ kind: 'book', key: `home-new:${b.name}`, book: b, sectionTag: 'recent' });
  }

  // If every book in the library is finished, still surface recent finished books on Home
  if (rows.length === 0 && filtered.length > 0) {
    const fallback = sortBooks(filtered, booksState, 'recent').slice(0, 8);
    for (const b of fallback) {
      rows.push({ kind: 'book', key: `home-fin:${b.name}`, book: b });
    }
  }

  return rows;
}

export function buildLibraryRows(
  masterLibrary: BookEntry[],
  booksState: Record<string, BookProgressState>,
  sortMode: LibrarySortMode = 'az',
  filterQuery = ''
): UnifiedLibraryRow[] {
  const filtered = filterQuery.trim()
    ? masterLibrary.filter((b) => matchesBookFilter(b, filterQuery))
    : masterLibrary;
  const sorted = sortBooks(filtered, booksState, sortMode);
  return sorted.map((book) => ({
    kind: 'book',
    key: `lib:${book.name}`,
    book,
  }));
}

export function buildShelvesIndexRows(
  masterLibrary: BookEntry[],
  booksState: Record<string, BookProgressState>,
  folders: string[],
  folderMap: Record<string, string>,
  filterQuery = ''
): UnifiedLibraryRow[] {
  const q = filterQuery.trim().toLowerCase();
  const rows: UnifiedLibraryRow[] = [];

  const smartDefs: Array<{
    id: 'reading' | 'unread' | 'finished';
    label: string;
    pred: (b: BookEntry) => boolean;
  }> = [
    { id: 'reading', label: 'Reading', pred: (b) => isBookReading(booksState[b.name]) },
    { id: 'unread', label: 'Unread', pred: (b) => isBookUnread(booksState[b.name]) },
    { id: 'finished', label: 'Finished', pred: (b) => isBookFinished(booksState[b.name]) },
  ];

  for (const def of smartDefs) {
    const matchedBooks = masterLibrary.filter(def.pred);
    const shelfMatches = !q || def.label.toLowerCase().includes(q) || matchedBooks.some((b) => matchesBookFilter(b, q));
    if (!shelfMatches) continue;
    const finishedCount = matchedBooks.filter((b) => isBookFinished(booksState[b.name])).length;
    rows.push({
      kind: 'shelf',
      key: `smart:${def.id}`,
      target: { kind: 'smart', id: def.id, label: def.label },
      books: sortBooks(matchedBooks, booksState, 'recent'),
      totalCount: matchedBooks.length,
      finishedCount,
    });
  }

  for (const folderName of folders) {
    const folderBooks = masterLibrary.filter((b) => folderMap[b.name] === folderName);
    const shelfMatches = !q || folderName.toLowerCase().includes(q) || folderBooks.some((b) => matchesBookFilter(b, q));
    if (!shelfMatches) continue;
    const finishedCount = folderBooks.filter((b) => isBookFinished(booksState[b.name])).length;
    rows.push({
      kind: 'shelf',
      key: `folder:${folderName}`,
      target: { kind: 'folder', name: folderName, label: folderName },
      books: sortBooks(folderBooks, booksState, 'recent'),
      totalCount: folderBooks.length,
      finishedCount,
    });
  }

  if (!q && folders.length < MAX_CUSTOM_FOLDERS) {
    rows.push({
      kind: 'newShelf',
      key: 'new-shelf',
      label: '+ New Shelf',
    });
  }

  return rows;
}

export function buildShelfDrillRows(
  target: ShelfDrillTarget,
  masterLibrary: BookEntry[],
  booksState: Record<string, BookProgressState>,
  folderMap: Record<string, string>,
  sortMode: LibrarySortMode = 'az',
  filterQuery = ''
): UnifiedLibraryRow[] {
  let pool: BookEntry[];
  if (target.kind === 'smart') {
    if (target.id === 'reading') {
      pool = masterLibrary.filter((b) => isBookReading(booksState[b.name]));
    } else if (target.id === 'unread') {
      pool = masterLibrary.filter((b) => isBookUnread(booksState[b.name]));
    } else {
      pool = masterLibrary.filter((b) => isBookFinished(booksState[b.name]));
    }
  } else {
    pool = masterLibrary.filter((b) => folderMap[b.name] === target.name);
  }
  const filtered = filterQuery.trim()
    ? pool.filter((b) => matchesBookFilter(b, filterQuery))
    : pool;
  const sorted = sortBooks(filtered, booksState, sortMode);
  return sorted.map((book) => ({
    kind: 'book',
    key: `drill:${target.label}:${book.name}`,
    book,
  }));
}

export function buildGetBooksRows(storeHubCards: StoreHubCard[]): UnifiedLibraryRow[] {
  return storeHubCards.map((card) => ({
    kind: 'store',
    key: `store:${card.id}`,
    card,
  }));
}

export interface LibraryBookFocusResolution {
  tab: UnifiedLibraryTab;
  drillTarget: ShelfDrillTarget | null;
  clearFilter: boolean;
  index: number;
}

export function resolveBookSelectionInLibrary(params: {
  bookName: string;
  currentTab: UnifiedLibraryTab;
  currentDrillTarget: ShelfDrillTarget | null;
  currentFilterQuery: string;
  masterLibrary: BookEntry[];
  booksState: Record<string, BookProgressState>;
  libSort: LibrarySortMode;
  effectiveFolderMap: Record<string, string>;
  preferLibraryTab?: boolean;
}): LibraryBookFocusResolution | null {
  const {
    bookName,
    currentTab,
    currentDrillTarget,
    currentFilterQuery,
    masterLibrary,
    booksState,
    libSort,
    effectiveFolderMap,
    preferLibraryTab = false,
  } = params;

  const findInRows = (rows: UnifiedLibraryRow[]): number =>
    rows.findIndex((r) => r.kind === 'book' && r.book.name === bookName);

  const buildRowsForView = (
    tab: UnifiedLibraryTab,
    drill: ShelfDrillTarget | null,
    filter: string
  ): UnifiedLibraryRow[] => {
    if (tab === 'home') {
      return buildHomeRows(masterLibrary, booksState, filter);
    }
    if (tab === 'library') {
      return buildLibraryRows(masterLibrary, booksState, libSort, filter);
    }
    if (tab === 'shelves' && drill) {
      return buildShelfDrillRows(drill, masterLibrary, booksState, effectiveFolderMap, libSort, filter);
    }
    return [];
  };

  const hadFilter = currentFilterQuery.trim().length > 0;

  if (preferLibraryTab) {
    const libIdx = findInRows(buildRowsForView('library', null, ''));
    if (libIdx >= 0) {
      return {
        tab: 'library',
        drillTarget: null,
        clearFilter: hadFilter,
        index: libIdx,
      };
    }
  }

  // 1. Prefer the book's updated position inside the current tab / shelf view
  const curIdx = findInRows(buildRowsForView(currentTab, currentDrillTarget, currentFilterQuery));
  if (curIdx >= 0) {
    return {
      tab: currentTab,
      drillTarget: currentDrillTarget,
      clearFilter: false,
      index: curIdx,
    };
  }

  // 2. If an active search filter hid the book, clear it and re-check the current view
  if (hadFilter) {
    const unfilteredIdx = findInRows(buildRowsForView(currentTab, currentDrillTarget, ''));
    if (unfilteredIdx >= 0) {
      return {
        tab: currentTab,
        drillTarget: currentDrillTarget,
        clearFilter: true,
        index: unfilteredIdx,
      };
    }
  }

  // 3. Book graduated out of its previous shelf (e.g. Unread -> Reading) or came from Get Books:
  //    check Home first, then fall back to the full Library tab.
  for (const fallbackTab of ['home', 'library'] as const) {
    const idx = findInRows(buildRowsForView(fallbackTab, null, ''));
    if (idx >= 0) {
      return {
        tab: fallbackTab,
        drillTarget: null,
        clearFilter: hadFilter,
        index: idx,
      };
    }
  }

  return null;
}

/**
 * Returns the uppercase fast-scroll index letter ('A'..'Z', or '#' for digits/symbols/empty)
 * matching Folio's Library sort order (`az` by title, `author` by author name).
 */
export function getFastScrollLetter(
  book: Pick<BookEntry, 'name' | 'author'>,
  sortMode: LibrarySortMode
): string {
  const raw = sortMode === 'author' ? (book.author ?? '').trim() : (book.name ?? '').trim();
  const match = raw.match(/[A-Za-z0-9]/);
  if (!match) return '#';
  const ch = match[0].toUpperCase();
  return ch >= 'A' && ch <= 'Z' ? ch : '#';
}

export interface NextBookRecommendation {
  book: BookEntry;
  reason: string;
}

/**
 * Picks the best "Up Next" book for the End-of-Book summary card:
 *   1. Next volume in the same Calibre series (`seriesIndex > current.seriesIndex`), preferring unfinished.
 *   2. Next unfinished book in the same custom shelf (A–Z).
 *   3. Next unfinished book in the Library (A–Z).
 */
export function findNextBookRecommendation(params: {
  currentBook: BookEntry;
  masterLibrary: BookEntry[];
  booksState: Record<string, BookProgressState>;
  effectiveFolderMap: Record<string, string>;
}): NextBookRecommendation | null {
  const { currentBook, masterLibrary, booksState, effectiveFolderMap } = params;
  const others = masterLibrary.filter((b) => b.name !== currentBook.name);
  if (others.length === 0) return null;

  // 1. Same Calibre series, next volume in order
  const curSeries = (currentBook.series ?? '').trim().toLowerCase();
  if (curSeries) {
    const curIdx = currentBook.seriesIndex;
    const sameSeries = others
      .filter((b) => (b.series ?? '').trim().toLowerCase() === curSeries)
      .sort((a, b) => {
        const ia = a.seriesIndex ?? Number.POSITIVE_INFINITY;
        const ib = b.seriesIndex ?? Number.POSITIVE_INFINITY;
        if (ia !== ib) return ia - ib;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      });

    const later =
      curIdx !== undefined
        ? sameSeries.filter((b) => (b.seriesIndex ?? Number.NEGATIVE_INFINITY) > curIdx)
        : sameSeries.filter((b) => !isBookFinished(booksState[b.name]));

    const preferredLater = later.find((b) => !isBookFinished(booksState[b.name])) ?? later[0];
    if (preferredLater) {
      const idxLabel =
        preferredLater.seriesIndex !== undefined ? ` · #${preferredLater.seriesIndex}` : '';
      return {
        book: preferredLater,
        reason: `Next in series${idxLabel}`,
      };
    }
  }

  // 2. Same custom shelf (unfinished, A–Z)
  const curFolder = effectiveFolderMap[currentBook.name];
  if (curFolder) {
    const shelfUnfinished = others
      .filter(
        (b) =>
          effectiveFolderMap[b.name] === curFolder && !isBookFinished(booksState[b.name])
      )
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    if (shelfUnfinished.length > 0) {
      return {
        book: shelfUnfinished[0],
        reason: `Up next in ${curFolder}`,
      };
    }
  }

  // 3. Any unfinished book in Library (A–Z)
  const libraryUnfinished = others
    .filter((b) => !isBookFinished(booksState[b.name]))
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  if (libraryUnfinished.length > 0) {
    return {
      book: libraryUnfinished[0],
      reason: 'Up next in Library',
    };
  }

  return null;
}



