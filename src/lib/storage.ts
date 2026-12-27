import {
  DEFAULT_FONT_FAMILY_ID,
  DEFAULT_FONT_SIZE_ID,
  FONT_FAMILIES,
  FONT_SIZES,
  type PersistedState,
} from '../types';
import { buildDefaultOpdsCatalogues, MAX_OPDS_CATALOGUES } from './calibreOpds';

const STORAGE_KEY = 'folio_playdate_state_v1';

export const DEFAULT_PERSISTED_STATE: PersistedState = {
  fontScaleV3: true,
  fontDefaultV4: true,
  tutorialSeen: false,
  darkMode: false,
  fontFamilyId: DEFAULT_FONT_FAMILY_ID, // DejaVu Serif (native 1-bit hinted)
  fontSizeId: DEFAULT_FONT_SIZE_ID, // Large (33px)
  marginPreset: 'normal',
  spacingPreset: 'normal',
  footerMode: 'pct-time',
  hudLarge: false,
  hyphenationEnabled: true,
  guideDots: false,
  crankMode: 'smooth',
  charsPerMin: 1350,
  pagesPerMin: 1.4,
  renderMode: 'reflow',
  xtcThreshold: 155,
  libSort: 'az',
  libViewMode: 'shelf',
  hideBuiltInBooks: false,
  readSeq: 0,
  books: {},
  lastBookKey: null,
  folders: ['Favourites', 'To Read'],
  folderMap: {},
  calibreUrl: '',
  calibreUser: '',
  opdsCatalogues: buildDefaultOpdsCatalogues(),
  customBooks: [],
};

export function loadPersistedState(): PersistedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PERSISTED_STATE;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const rawFamily = parsed.fontFamilyId as string | undefined;
    const legacyFamilyMap: Record<string, PersistedState['fontFamilyId']> = {
      'pt-serif': 'neva-serif',
      'pt-serif-bold': 'neva-serif-bold',
      'liberation-serif': 'classic-serif',
      'liberation-serif-bold': 'classic-serif-bold',
      'pt-sans': 'neva-sans',
      'liberation-sans': 'classic-sans',
      ubuntu: 'humanist-sans',
      bitter: 'book-slab',
      merriweather: 'press-serif',
      atkinson: 'dejavu-sans',
    };
    const mappedFamily = rawFamily ? (legacyFamilyMap[rawFamily] ?? rawFamily) : undefined;
    let validFamily =
      parsed.fontScaleV3 && FONT_FAMILIES.some((f) => f.id === mappedFamily)
        ? (mappedFamily as PersistedState['fontFamilyId'])
        : DEFAULT_FONT_FAMILY_ID;
    if (!parsed.fontDefaultV4 && rawFamily === 'literata-bold') {
      validFamily = DEFAULT_FONT_FAMILY_ID;
    }
    const validSize =
      parsed.fontScaleV3 && FONT_SIZES.some((s) => s.id === parsed.fontSizeId)
        ? parsed.fontSizeId!
        : DEFAULT_FONT_SIZE_ID;
    return {
      ...DEFAULT_PERSISTED_STATE,
      ...parsed,
      fontScaleV3: true,
      fontDefaultV4: true,
      tutorialSeen: Boolean(parsed.tutorialSeen),
      fontFamilyId: validFamily,
      fontSizeId: validSize,
      hudLarge: Boolean(parsed.hudLarge),
      crankMode: parsed.crankMode === 'page' ? 'page' : 'smooth',
      libSort: parsed.libSort === 'recent' ? 'recent' : 'az',
      libViewMode: parsed.libViewMode === 'list' ? 'list' : 'shelf',
      hideBuiltInBooks: Boolean(parsed.hideBuiltInBooks),
      readSeq: typeof parsed.readSeq === 'number' && Number.isFinite(parsed.readSeq) ? parsed.readSeq : 0,
      books: parsed.books && typeof parsed.books === 'object' ? parsed.books : {},
      folders: Array.isArray(parsed.folders) ? parsed.folders : DEFAULT_PERSISTED_STATE.folders,
      folderMap:
        parsed.folderMap && typeof parsed.folderMap === 'object' ? parsed.folderMap : {},
      calibreUrl: typeof parsed.calibreUrl === 'string' ? parsed.calibreUrl : '',
      calibreUser: typeof parsed.calibreUser === 'string' ? parsed.calibreUser : '',
      opdsCatalogues:
        Array.isArray(parsed.opdsCatalogues) && parsed.opdsCatalogues.length > 0
          ? parsed.opdsCatalogues
              .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
              .slice(0, MAX_OPDS_CATALOGUES)
          : buildDefaultOpdsCatalogues(
              typeof parsed.calibreUrl === 'string' ? parsed.calibreUrl : '',
              typeof parsed.calibreUser === 'string' ? parsed.calibreUser : ''
            ),
      customBooks: Array.isArray(parsed.customBooks) ? parsed.customBooks : [],
    };
  } catch {
    return DEFAULT_PERSISTED_STATE;
  }
}

export function savePersistedState(state: PersistedState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
