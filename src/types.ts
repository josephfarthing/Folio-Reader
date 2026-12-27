export type Scene = 'LIBRARY' | 'READER';

export type FooterMode = 'pct-time' | 'ch-time' | 'page-pct' | 'pct' | 'hidden';
export type CrankMode = 'smooth' | 'page';
export type MarginPreset = 'compact' | 'normal' | 'wide';
export type SpacingPreset = 'tight' | 'normal' | 'relaxed';
export type RenderFormat = 'reflow' | 'xtc2';
export type LibrarySortMode = 'az' | 'recent' | 'author' | 'unread';
export type LibraryViewMode = 'shelf' | 'list';
export type UnifiedLibraryTab = 'home' | 'library' | 'shelves' | 'stores';
export type HeaderToolId = 'search' | 'sort' | 'storage' | 'settings';
export type ShelfDrillTarget =
  | { kind: 'smart'; id: 'reading' | 'unread' | 'finished'; label: string }
  | { kind: 'folder'; name: string; label: string };
export type NavTab = 'bookmarks' | 'chapters' | 'search';

export interface JumpOrigin {
  charIndex: number;
  progress: number;
  label: string;
}

export type FontFamilyId =
  | 'dejavu-serif'
  | 'dejavu-serif-bold'
  | 'neva-serif'
  | 'neva-serif-bold'
  | 'classic-serif'
  | 'classic-serif-bold'
  | 'dejavu-sans'
  | 'neva-sans'
  | 'classic-sans'
  | 'humanist-sans'
  | 'book-slab'
  | 'press-serif';
export type FontSizeId = 'small' | 'medium' | 'large' | 'xlarge' | 'jumbo' | 'max';

export interface FontFamilyOption {
  id: FontFamilyId;
  name: string;
  styleNote: string;
  fontFamily: string;
  fontWeight: number;
  boldWeight: number;
  sizeScale: number;
}

export interface FontSizeOption {
  id: FontSizeId;
  name: string;
  label: string;
  lineHeightPx: number;
}

export interface FontOption {
  familyId: FontFamilyId;
  sizeId: FontSizeId;
  name: string;
  fontFamily: string;
  fontSizePx: number;
  lineHeightPx: number;
  fontWeight?: number;
  boldWeight?: number;
}

export interface BookEntry {
  name: string;
  filename: string;
  ext: '.pdb' | '.txt' | '.epub' | '.xtc';
  path: string;
  isPDB: boolean;
  customContent?: string;
  author?: string;
  series?: string;
  seriesIndex?: number;
  tags?: string[];
  cover?: BookImage;
  isBuiltIn?: boolean;
  addedAt?: number;
}

export interface Chapter {
  title: string;
  index: number; // 0-based char offset in parsed body
  rawByteIndex: number; // 1-based UTF-8 byte offset from PDB/EPUB
}

export interface Footnote {
  index: number; // 0-based char offset in parsed body
  rawByteIndex: number; // 1-based UTF-8 byte offset from PDB/EPUB
  mark: string; // Display marker ("*", "1", "†", etc.)
  text: string; // Resolved footnote prose
}

export interface BookImage {
  w: number;
  h: number;
  b: string; // base64(zlib(1-bit MSB rows, bit 1 = white, bit 0 = black))
}

export interface ParsedBook {
  isPDB: boolean;
  body: string;
  chapters: Chapter[];
  notes: Footnote[];
  images: BookImage[];
  cover?: BookImage;
  totalChars: number;
}

export interface Bookmark {
  index: number; // 0-based char offset
  progress: number; // 0..1
  snippet: string;
  time: string;
}

export interface BookProgressState {
  readIndex: number;
  progress: number;
  bookmarks: Bookmark[];
  finished?: boolean;
  lastReadAt?: number;
}

export interface FolioSettings {
  darkMode: boolean;
  fontFamilyId: FontFamilyId;
  fontSizeId: FontSizeId;
  marginPreset: MarginPreset;
  spacingPreset: SpacingPreset;
  footerMode: FooterMode;
  hudLarge: boolean;
  hyphenationEnabled: boolean;
  guideDots: boolean;
  crankMode: CrankMode;
  charsPerMin: number;
  pagesPerMin: number;
  renderMode: RenderFormat;
  xtcThreshold: number;
}

export interface PersistedState extends FolioSettings {
  fontScaleV3?: boolean;
  fontDefaultV4?: boolean;
  tutorialSeen?: boolean;
  libSort: LibrarySortMode;
  libViewMode: LibraryViewMode;
  hideBuiltInBooks?: boolean;
  readSeq: number;
  books: Record<string, BookProgressState>;
  lastBookKey: string | null;
  folders: string[];
  folderMap: Record<string, string>;
  calibreUrl?: string;
  calibreUser?: string;
  opdsCatalogues?: Array<{
    id: string;
    name: string;
    url: string;
    username: string;
    presetId:
      | 'standard-ebooks-public'
      | 'standard-ebooks-patrons'
      | 'calibre'
      | 'gutenberg-opds'
      | 'custom';
  }>;
  customBooks: Array<{
    name: string;
    filename: string;
    ext: '.pdb' | '.txt' | '.epub' | '.xtc';
    isPDB: boolean;
    content: string;
    author?: string;
    series?: string;
    seriesIndex?: number;
    tags?: string[];
    cover?: BookImage;
    addedAt?: number;
  }>;
}

export interface LayoutSegment {
  text: string;
  italic?: boolean;
  bold?: boolean;
}

export interface LayoutLine {
  text: string;
  segments?: LayoutSegment[];
  start: number;
  stop: number;
  height: number;
  isBoldLine: boolean;
  isParagraphStart: boolean;
  isHeading?: boolean;
  isSceneBreak?: boolean;
  hasHeadingRule?: boolean;
  isBlockquote?: boolean;
  isListItem?: boolean;
  isListFirstLine?: boolean;
  isImage?: boolean;
  imageId?: number;
  imageW?: number;
  imageH?: number;
  imageAlt?: string;
}

export const DEVICE_WIDTH = 400;
export const DEVICE_HEIGHT = 240;
export const CONTENT_HEIGHT = 224; // Standard 400x224 XTC2 & base reflowable viewport
export const HUD_STANDARD_HEIGHT = 18;
export const HUD_LARGE_HEIGHT = 24;
export const SETTINGS_ROW_COUNT = 11;
export const DEFAULT_FONT_FAMILY_ID: FontFamilyId = 'dejavu-serif';
export const DEFAULT_FONT_SIZE_ID: FontSizeId = 'large';

export function getFooterHeightPx(footerMode: FooterMode, hudLarge: boolean): number {
  if (footerMode === 'hidden') return 0;
  return hudLarge ? HUD_LARGE_HEIGHT : HUD_STANDARD_HEIGHT;
}

export function getReflowContentHeight(footerMode: FooterMode, hudLarge: boolean): number {
  if (footerMode === 'hidden') return CONTENT_HEIGHT;
  return DEVICE_HEIGHT - getFooterHeightPx(footerMode, hudLarge);
}

export const MARGIN_PRESET_MAP: Record<
  MarginPreset,
  { label: string; x: number; y: number; indent: number }
> = {
  compact: { label: 'Compact', x: 10, y: 6, indent: 12 },
  normal: { label: 'Normal', x: 16, y: 8, indent: 14 },
  wide: { label: 'Wide', x: 26, y: 10, indent: 18 },
};

export const SPACING_PRESET_MAP: Record<SpacingPreset, { label: string; px: number }> = {
  tight: { label: 'Tight', px: 0 },
  normal: { label: 'Normal', px: 2 },
  relaxed: { label: 'Relaxed', px: 5 },
};

export const FOOTER_MODE_OPTIONS: Array<{ id: FooterMode; label: string }> = [
  { id: 'pct-time', label: '% + Time Left' },
  { id: 'ch-time', label: 'Ch. Time + %' },
  { id: 'page-pct', label: 'Page + %' },
  { id: 'pct', label: 'Minimal %' },
  { id: 'hidden', label: 'Hidden' },
];

export const CRANK_MODE_OPTIONS: Array<{ id: CrankMode; label: string }> = [
  { id: 'smooth', label: 'Smooth' },
  { id: 'page', label: 'Page Flip' },
];

export const FONT_FAMILIES: FontFamilyOption[] = [
  {
    id: 'dejavu-serif',
    name: 'DejaVu Serif',
    styleNote: '1-bit hinted serif',
    fontFamily: "'DejaVu Serif', Georgia, serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.70,
  },
  {
    id: 'dejavu-serif-bold',
    name: 'DejaVu Serif Bold',
    styleNote: 'Thicker 1-bit serif',
    fontFamily: "'DejaVu Serif', Georgia, serif",
    fontWeight: 700,
    boldWeight: 800,
    sizeScale: 0.68,
  },
  {
    id: 'neva-serif',
    name: 'Neva Serif',
    styleNote: '1-bit literary serif',
    fontFamily: "'PT Serif', Georgia, serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.76,
  },
  {
    id: 'neva-serif-bold',
    name: 'Neva Serif Bold',
    styleNote: 'Thicker 1-bit literary',
    fontFamily: "'PT Serif', Georgia, serif",
    fontWeight: 700,
    boldWeight: 800,
    sizeScale: 0.73,
  },
  {
    id: 'classic-serif',
    name: 'Classic Serif',
    styleNote: '1-bit classic serif',
    fontFamily: "'Liberation Serif', 'Times New Roman', Georgia, serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.79,
  },
  {
    id: 'classic-serif-bold',
    name: 'Classic Serif Bold',
    styleNote: 'Thicker 1-bit classic',
    fontFamily: "'Liberation Serif', 'Times New Roman', Georgia, serif",
    fontWeight: 700,
    boldWeight: 800,
    sizeScale: 0.76,
  },
  {
    id: 'dejavu-sans',
    name: 'DejaVu Sans',
    styleNote: '1-bit hinted sans',
    fontFamily: "'DejaVu Sans', system-ui, sans-serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.69,
  },
  {
    id: 'neva-sans',
    name: 'Neva Sans',
    styleNote: '1-bit humanist sans',
    fontFamily: "'PT Sans', system-ui, sans-serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.73,
  },
  {
    id: 'classic-sans',
    name: 'Classic Sans',
    styleNote: '1-bit crisp sans',
    fontFamily: "'Liberation Sans', Arial, system-ui, sans-serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.70,
  },
  {
    id: 'humanist-sans',
    name: 'Humanist Sans',
    styleNote: '1-bit warm sans',
    fontFamily: "'Ubuntu', system-ui, sans-serif",
    fontWeight: 400,
    boldWeight: 700,
    sizeScale: 0.70,
  },
  {
    id: 'book-slab',
    name: 'Book Slab',
    styleNote: 'Sturdy slab serif',
    fontFamily: "'Bitter', Georgia, serif",
    fontWeight: 600,
    boldWeight: 700,
    sizeScale: 0.72,
  },
  {
    id: 'press-serif',
    name: 'Press Serif',
    styleNote: 'Crisp book serif',
    fontFamily: "'Merriweather', Georgia, serif",
    fontWeight: 600,
    boldWeight: 700,
    sizeScale: 0.67,
  },
];

export const FONT_SIZES: FontSizeOption[] = [
  { id: 'small', name: 'Small', label: 'Small (24px)', lineHeightPx: 24 },
  { id: 'medium', name: 'Medium', label: 'Medium (28px)', lineHeightPx: 28 },
  { id: 'large', name: 'Large', label: 'Large (33px)', lineHeightPx: 33 },
  { id: 'xlarge', name: 'X-Lrg', label: 'X-Lrg (38px)', lineHeightPx: 38 },
  { id: 'jumbo', name: 'Jumbo', label: 'Jumbo (42px)', lineHeightPx: 42 },
  { id: 'max', name: 'Max', label: 'Max (46px)', lineHeightPx: 46 },
];

export function resolveReaderFont(
  familyId: FontFamilyId = DEFAULT_FONT_FAMILY_ID,
  sizeId: FontSizeId = DEFAULT_FONT_SIZE_ID
): FontOption {
  const family = FONT_FAMILIES.find((f) => f.id === familyId) ?? FONT_FAMILIES[0];
  const size = FONT_SIZES.find((s) => s.id === sizeId) ?? FONT_SIZES[2];
  return {
    familyId: family.id,
    sizeId: size.id,
    name: `${family.name} · ${size.name}`,
    fontFamily: family.fontFamily,
    fontWeight: family.fontWeight,
    boldWeight: family.boldWeight,
    fontSizePx: Number((size.lineHeightPx * family.sizeScale).toFixed(2)),
    lineHeightPx: size.lineHeightPx,
  };
}
