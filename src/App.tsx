import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CONTENT_HEIGHT,
  DEVICE_WIDTH,
  FONT_FAMILIES,
  FONT_SIZES,
  FOOTER_MODE_OPTIONS,
  getReflowContentHeight,
  MARGIN_PRESET_MAP,
  resolveReaderFont,
  SETTINGS_ROW_COUNT,
  SPACING_PRESET_MAP,
  type BookEntry,
  type FolioSettings,
  type HeaderToolId,
  type JumpOrigin,
  type LayoutLine,
  type MarginPreset,
  type NavTab,
  type ParsedBook,
  type PersistedState,
  type Scene,
  type ShelfDrillTarget,
  type SpacingPreset,
  type UnifiedLibraryTab,
} from './types';
import {
  buildGetBooksRows,
  buildHomeRows,
  buildLibraryRows,
  buildShelfDrillRows,
  buildShelvesIndexRows,
  buildStoreHubCards,
  findNextBookRecommendation,
  getFastScrollLetter,
  HEADER_TOOLS,
  isBookFinished,
  resolveBookSelectionInLibrary,
  searchBookBody,
  stepUnifiedTab,
  type BookOpenRect,
  type StoreHubCard,
  type UnifiedLibraryRow,
} from './lib/folioV11';
import {
  findCurrentChapter,
  findCurrentChapterIndex,
  findFootnotesInRange,
  formatChapterRemainingTime,
  formatRemainingTime,
  getNavInitialSelectedIndex,
  parseBookContent,
  updateReadingPaceEma,
  wrapListIndex,
} from './lib/pdbParser';
import { layoutBackwardPage, layoutForwardLines } from './lib/layoutEngine';
import {
  assignBookToFolder,
  buildMasterLibrary,
  createFolder,
  cycleSortMode,
  deleteFolderAt,
  getSortModeLabel,
  isRangeBookmarked,
  resetBookProgress,
  toggleBookFinished,
  toggleBookmarkForPage,
} from './lib/libraryLogic';
import {
  CALIBRE_EXPLICIT_NONE,
  cleanCalibreFilename,
  resolveCalibreShelves,
} from './lib/calibreMetadata';
import { loadPersistedState, savePersistedState } from './lib/storage';
import {
  computeLibraryStorageSummary,
  estimateBookStorageBytes,
  formatStorageBytes,
} from './lib/storageManager';
import {
  buildDefaultOpdsCatalogues,
  MAX_OPDS_CATALOGUES,
  type OpdsCataloguePreset,
  type SavedOpdsCatalogue,
} from './lib/calibreOpds';
import {
  stepTutorial,
  TUTORIAL_STEPS,
  WIZARD_BOOK_SOURCES,
  WIZARD_TYPOGRAPHY_PRESETS,
} from './lib/tutorialSteps';
import {
  blitPdbImageToCanvas2D,
  compress1BitPage,
  encodeXtc2Container,
  EPUB_PDB_VERSION,
  packRgbaTo1Bit,
  parseEpubArrayBuffer,
  XTC_PAGE_H,
  XTC_SCREEN_W,
} from './lib/xtcAndEpub';
import { PlaydateConsole } from './components/PlaydateConsole';
import { LibraryScreen } from './components/LibraryScreen';
import { ReaderScreen } from './components/ReaderScreen';
import { ScreenModals, type ActiveModal } from './components/ScreenModals';
import { WorkbenchPanel, type WorkbenchTab } from './components/WorkbenchPanel';
import { BookOpenOverlay } from './components/BookOpenOverlay';
import {
  GutenbergStoreScreen,
  type GutenbergStoreHandle,
} from './components/GutenbergStoreScreen';
import {
  CalibreSyncScreen,
  type CalibreSyncHandle,
  type OpdsTabId,
} from './components/CalibreSyncScreen';

const HOLD_BOOKMARK_MS = 500;
const HOLD_FOLDER_MS = 600;

export function App() {
  const [persisted, setPersisted] = useState<PersistedState>(() => loadPersistedState());
  const [scene, setScene] = useState<Scene>('LIBRARY');
  const [showGutenbergStore, setShowGutenbergStore] = useState<boolean>(false);
  const storeRef = useRef<GutenbergStoreHandle | null>(null);
  const [showCalibreSync, setShowCalibreSync] = useState<boolean>(false);
  const [activeOpdsCatalogueId, setActiveOpdsCatalogueId] = useState<string>('calibre');
  const [opdsOpenTab, setOpdsOpenTab] = useState<OpdsTabId | undefined>(undefined);
  const [opdsPresetAddMode, setOpdsPresetAddMode] = useState<boolean>(false);
  const calibreRef = useRef<CalibreSyncHandle | null>(null);
  const [activeModal, setActiveModal] = useState<ActiveModal>('none');
  const [wizardTypoIdx, setWizardTypoIdx] = useState<number>(0);
  const [wizardBookSourceIdx, setWizardBookSourceIdx] = useState<number>(0);
  const [noticeModal, setNoticeModal] = useState<{ title: string; message: string }>({
    title: 'Notice',
    message: '',
  });
  const [modalSelectedIdx, setModalSelectedIdx] = useState<number>(0);
  const [navTab, setNavTab] = useState<NavTab>('bookmarks');
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>('display');
  const [screenScale, setScreenScale] = useState<number>(1.25);
  const [fontsReadyTick, setFontsReadyTick] = useState<number>(0);

  // Unified Library UI state (4 fixed tabs + split-pane live cover preview)
  const [activeUnifiedTab, setActiveUnifiedTab] = useState<UnifiedLibraryTab>('home');
  const [shelfDrillTarget, setShelfDrillTarget] = useState<ShelfDrillTarget | null>(null);
  const [libraryFocusZone, setLibraryFocusZone] = useState<'list' | 'header'>('list');
  const [headerToolIndex, setHeaderToolIndex] = useState<number>(0);
  const [selectedIndexByTab, setSelectedIndexByTab] = useState<Record<UnifiedLibraryTab, number>>({
    home: 0,
    library: 0,
    shelves: 0,
    stores: 0,
  });
  const [drillSelectedIdx, setDrillSelectedIdx] = useState<number>(0);
  const [sortToast, setSortToast] = useState<string | null>(null);
  const sortToastTimerRef = useRef<number | null>(null);
  const [assignTargetBook, setAssignTargetBook] = useState<string | null>(null);
  const [storageConfirmBook, setStorageConfirmBook] = useState<BookEntry | null>(null);
  const [storageConfirmChoice, setStorageConfirmChoice] = useState<0 | 1>(0);
  const [storageReturnToList, setStorageReturnToList] = useState<boolean>(true);
  const [storageStatusMsg, setStorageStatusMsg] = useState<string | null>(null);
  const [libraryFilterQuery, setLibraryFilterQuery] = useState<string>('');
  const [bookSearchQuery, setBookSearchQuery] = useState<string>('');
  const [openingTransition, setOpeningTransition] = useState<{
    book: BookEntry;
    startRect: BookOpenRect;
  } | null>(null);
  const openLoadPromiseRef = useRef<Promise<void> | null>(null);
  const [fastScrollLetter, setFastScrollLetter] = useState<string | null>(null);
  const fastScrollTimerRef = useRef<number | null>(null);
  const fastScrollMoveRef = useRef<{ lastMs: number; rapidCount: number }>({
    lastMs: 0,
    rapidCount: 0,
  });
  const lastDownloadedBookNameRef = useRef<string | null>(null);

  // Reader state
  const [activeBook, setActiveBook] = useState<BookEntry | null>(null);
  const [parsedBook, setParsedBook] = useState<ParsedBook | null>(null);
  const [isLoadingBook, setIsLoadingBook] = useState(false);
  const [charIndex, setCharIndex] = useState<number>(0);
  const [scrollYOffset, setScrollYOffset] = useState<number>(0);
  const [crankAngle, setCrankAngle] = useState<number>(0);
  const [lastJumpOrigin, setLastJumpOrigin] = useState<JumpOrigin | null>(null);
  const [footnoteScrollPx, setFootnoteScrollPx] = useState<number>(0);
  const footnoteMaxScrollRef = useRef<number>(0);

  // Fast Skim state (Hold Left + Crank)
  const [isSkimming, setIsSkimming] = useState(false);
  const [skimProgress, setSkimProgress] = useState(0);
  const leftHeldRef = useRef(false);
  const skimmedDuringHoldRef = useRef(false);

  // Hold timers & press guards for B (bookmark) and A (assign folder)
  const bHoldTimerRef = useRef<number | null>(null);
  const bPressActiveRef = useRef(false);
  const bHoldTriggeredRef = useRef(false);
  const aHoldTimerRef = useRef<number | null>(null);
  const aPressActiveRef = useRef(false);
  const aHoldTriggeredRef = useRef(false);

  // Adaptive reading pace timestamp & visited page history stack (mirrors Playdate pageLUT)
  const pageEnteredAtRef = useRef<number>(Date.now());
  const pageHistoryRef = useRef<number[]>([]);

  // Studio converter & metrics state
  const [lastXtcCompressedBytes, setLastXtcCompressedBytes] = useState<number>(1420);
  const [isExportingXtc, setIsExportingXtc] = useState(false);
  const [exportProgressPct, setExportProgressPct] = useState(0);
  const [importStatus, setImportStatus] = useState<{
    kind: 'idle' | 'ok' | 'error';
    message: string;
  }>({ kind: 'idle', message: '' });

  // Hidden top-bar file picker ref
  const headerFileInputRef = useRef<HTMLInputElement | null>(null);

  // Responsive Playdate LCD scale on narrow viewports
  useEffect(() => {
    const updateScale = () => {
      const vw = window.innerWidth;
      if (vw < 460) {
        setScreenScale(Math.max(0.72, Math.min(0.86, (vw - 56) / DEVICE_WIDTH)));
      } else if (vw < 720) {
        setScreenScale(1.0);
      } else {
        setScreenScale((prev) => (prev < 1 ? 1.25 : prev));
      }
    };
    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, []);

  // Re-measure line wrapping once web fonts (Literata, Plus Jakarta Sans, etc.) finish loading
  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts) return;
    let cancelled = false;
    const bump = () => {
      if (!cancelled) setFontsReadyTick((t) => t + 1);
    };
    void document.fonts.ready.then(bump);
    document.fonts.addEventListener?.('loadingdone', bump);
    return () => {
      cancelled = true;
      document.fonts.removeEventListener?.('loadingdone', bump);
    };
  }, []);

  // Debounced persistence to localStorage so large imported books never stall
  // page turns, crank scrolling, or slider drags; always flushed on page unload.
  const latestPersistedRef = useRef(persisted);
  latestPersistedRef.current = persisted;
  const persistDirtyRef = useRef(false);

  useEffect(() => {
    persistDirtyRef.current = true;
    const timer = window.setTimeout(() => {
      persistDirtyRef.current = false;
      savePersistedState(latestPersistedRef.current);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [persisted]);

  useEffect(() => {
    const flush = () => {
      if (persistDirtyRef.current) {
        persistDirtyRef.current = false;
        savePersistedState(latestPersistedRef.current);
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, []);

  const settings: FolioSettings = useMemo(
    () => ({
      darkMode: persisted.darkMode,
      fontFamilyId: persisted.fontFamilyId,
      fontSizeId: persisted.fontSizeId,
      marginPreset: persisted.marginPreset,
      spacingPreset: persisted.spacingPreset,
      footerMode: persisted.footerMode,
      hudLarge: persisted.hudLarge,
      hyphenationEnabled: persisted.hyphenationEnabled,
      guideDots: persisted.guideDots,
      crankMode: persisted.crankMode,
      charsPerMin: persisted.charsPerMin,
      pagesPerMin: persisted.pagesPerMin,
      renderMode: persisted.renderMode,
      xtcThreshold: persisted.xtcThreshold,
    }),
    [persisted]
  );

  const updateSettings = useCallback((patch: Partial<FolioSettings>) => {
    setPersisted((prev) => ({ ...prev, ...patch }));
  }, []);

  // Master library & visible books for active shelf tab
  const customBookEntries: BookEntry[] = useMemo(
    () =>
      persisted.customBooks.map((cb) => ({
        name: cb.name,
        filename: cb.filename,
        ext: cb.ext,
        path: '',
        isPDB: cb.isPDB,
        customContent: cb.content,
        author: cb.author,
        series: cb.series,
        seriesIndex: cb.seriesIndex,
        tags: cb.tags,
        cover: cb.cover,
        addedAt: cb.addedAt,
      })),
    [persisted.customBooks]
  );

  const masterLibrary = useMemo(
    () => buildMasterLibrary(customBookEntries, Boolean(persisted.hideBuiltInBooks)),
    [customBookEntries, persisted.hideBuiltInBooks]
  );

  const resolvedShelves = useMemo(
    () => resolveCalibreShelves(masterLibrary, persisted.folders, persisted.folderMap),
    [masterLibrary, persisted.folders, persisted.folderMap]
  );

  const assignTargetEntry = useMemo(
    () => (assignTargetBook ? masterLibrary.find((b) => b.name === assignTargetBook) ?? null : null),
    [assignTargetBook, masterLibrary]
  );
  const assignTargetBookFinished = useMemo(() => {
    if (!assignTargetBook) return false;
    const st = persisted.books[assignTargetBook];
    return Boolean(st?.finished) || (st?.progress ?? 0) >= 0.995;
  }, [assignTargetBook, persisted.books]);
  const assignTargetBookIsEpub = assignTargetEntry?.ext === '.epub';
  const assignTargetBookCanDelete = Boolean(assignTargetEntry && !assignTargetEntry.isBuiltIn);
  const assignTargetBookSizeBytes = useMemo(
    () => (assignTargetEntry ? estimateBookStorageBytes(assignTargetEntry) : 0),
    [assignTargetEntry]
  );
  const storageSummary = useMemo(
    () => computeLibraryStorageSummary(masterLibrary, 0),
    [masterLibrary]
  );
  const bookOptionsCount =
    2 + 1 + resolvedShelves.folders.length + (assignTargetBookCanDelete ? 1 : 0) + 4;

  const handleOpenStorage = useCallback(() => {
    setShowGutenbergStore(false);
    setStorageConfirmBook(null);
    setStorageConfirmChoice(0);
    setStorageReturnToList(true);
    setStorageStatusMsg(null);
    setModalSelectedIdx(0);
    setActiveModal('storage');
  }, []);

  const handleRequestDeleteBook = useCallback(
    (bookName: string, returnToStorageList = false) => {
      const target = masterLibrary.find((b) => b.name === bookName) ?? null;
      if (!target) return;
      if (target.isBuiltIn) {
        setStorageStatusMsg('Built-in books are read-only. Use Hide Built-in Books.');
        return;
      }
      setStorageConfirmBook(target);
      setStorageConfirmChoice(0);
      setStorageReturnToList(returnToStorageList);
      setStorageStatusMsg(null);
      setActiveModal('storage');
    },
    [masterLibrary]
  );

  const handleCancelDeleteBook = useCallback(() => {
    setStorageConfirmBook(null);
    setStorageConfirmChoice(0);
    if (!storageReturnToList) {
      setActiveModal('none');
    }
  }, [storageReturnToList]);

  const handleConfirmDeleteBook = useCallback(() => {
    if (!storageConfirmBook || storageConfirmBook.isBuiltIn) {
      setStorageConfirmBook(null);
      return;
    }
    const target = storageConfirmBook;
    const freed = estimateBookStorageBytes(target);
    setPersisted((prev) => {
      const nextBooks = { ...prev.books };
      delete nextBooks[target.name];
      const nextFolderMap = { ...prev.folderMap };
      delete nextFolderMap[target.name];
      return {
        ...prev,
        customBooks: prev.customBooks.filter((b) => b.name !== target.name),
        books: nextBooks,
        folderMap: nextFolderMap,
      };
    });
    if (activeBook?.name === target.name) {
      setActiveBook(null);
      setParsedBook(null);
      setScene('LIBRARY');
    }
    setStorageConfirmBook(null);
    setStorageConfirmChoice(0);
    if (storageReturnToList) {
      setStorageStatusMsg(`Deleted (freed ${formatStorageBytes(freed)}).`);
      setModalSelectedIdx((idx) => Math.max(0, Math.min(idx, Math.max(0, storageSummary.items.length - 2))));
    } else {
      setActiveModal('none');
    }
  }, [storageConfirmBook, activeBook?.name, storageReturnToList, storageSummary.items.length]);

  const savedOpdsCatalogues: SavedOpdsCatalogue[] = useMemo(() => {
    if (persisted.opdsCatalogues && persisted.opdsCatalogues.length > 0) {
      return persisted.opdsCatalogues;
    }
    return buildDefaultOpdsCatalogues(persisted.calibreUrl ?? '', persisted.calibreUser ?? '');
  }, [persisted.opdsCatalogues, persisted.calibreUrl, persisted.calibreUser]);

  const storeHubCards: StoreHubCard[] = useMemo(
    () => buildStoreHubCards(savedOpdsCatalogues),
    [savedOpdsCatalogues]
  );

  const unifiedRows: UnifiedLibraryRow[] = useMemo(() => {
    if (activeUnifiedTab === 'home') {
      return buildHomeRows(masterLibrary, persisted.books, libraryFilterQuery);
    }
    if (activeUnifiedTab === 'library') {
      return buildLibraryRows(
        masterLibrary,
        persisted.books,
        persisted.libSort,
        libraryFilterQuery
      );
    }
    if (activeUnifiedTab === 'shelves') {
      if (shelfDrillTarget) {
        return buildShelfDrillRows(
          shelfDrillTarget,
          masterLibrary,
          persisted.books,
          resolvedShelves.effectiveFolderMap,
          persisted.libSort,
          libraryFilterQuery
        );
      }
      return buildShelvesIndexRows(
        masterLibrary,
        persisted.books,
        resolvedShelves.folders,
        resolvedShelves.effectiveFolderMap,
        libraryFilterQuery
      );
    }
    return buildGetBooksRows(storeHubCards);
  }, [
    activeUnifiedTab,
    shelfDrillTarget,
    masterLibrary,
    persisted.books,
    persisted.libSort,
    libraryFilterQuery,
    resolvedShelves.folders,
    resolvedShelves.effectiveFolderMap,
    storeHubCards,
  ]);

  const rawSelectedRowIdx =
    activeUnifiedTab === 'shelves' && shelfDrillTarget
      ? drillSelectedIdx
      : selectedIndexByTab[activeUnifiedTab] ?? 0;

  const selectedRowIdx =
    unifiedRows.length > 0
      ? Math.max(0, Math.min(unifiedRows.length - 1, rawSelectedRowIdx))
      : 0;

  const setSelectedRowIdx = useCallback(
    (nextIdx: number) => {
      const clamped = Math.max(0, nextIdx);
      if (activeUnifiedTab === 'shelves' && shelfDrillTarget) {
        setDrillSelectedIdx(clamped);
      } else {
        setSelectedIndexByTab((prev) =>
          prev[activeUnifiedTab] === clamped
            ? prev
            : { ...prev, [activeUnifiedTab]: clamped }
        );
      }
    },
    [activeUnifiedTab, shelfDrillTarget]
  );

  const selectUnifiedTab = useCallback((nextTab: UnifiedLibraryTab) => {
    setActiveUnifiedTab(nextTab);
    setShelfDrillTarget(null);
    setLibraryFocusZone('list');
  }, []);

  const clearFastScrollBadge = useCallback(() => {
    if (fastScrollTimerRef.current) {
      window.clearTimeout(fastScrollTimerRef.current);
      fastScrollTimerRef.current = null;
    }
    fastScrollMoveRef.current.rapidCount = 0;
    setFastScrollLetter(null);
  }, []);

  useEffect(() => {
    clearFastScrollBadge();
  }, [activeUnifiedTab, shelfDrillTarget, persisted.libSort, scene, activeModal, clearFastScrollBadge]);

  useEffect(() => {
    return () => {
      if (fastScrollTimerRef.current) window.clearTimeout(fastScrollTimerRef.current);
    };
  }, []);

  const triggerFastScrollBadge = useCallback(
    (targetIdx: number, fromCrank: boolean) => {
      const inSortableView =
        activeUnifiedTab === 'library' ||
        (activeUnifiedTab === 'shelves' && shelfDrillTarget !== null);
      const isAlphaSort = persisted.libSort === 'az' || persisted.libSort === 'author';
      if (!inSortableView || !isAlphaSort || unifiedRows.length < 6) {
        clearFastScrollBadge();
        return;
      }
      const now = Date.now();
      if (fromCrank) {
        fastScrollMoveRef.current.rapidCount = 2;
      } else if (now - fastScrollMoveRef.current.lastMs <= 380) {
        fastScrollMoveRef.current.rapidCount += 1;
      } else {
        fastScrollMoveRef.current.rapidCount = 1;
      }
      fastScrollMoveRef.current.lastMs = now;
      if (fastScrollMoveRef.current.rapidCount < 2) return;

      const row = unifiedRows[targetIdx];
      if (!row || row.kind !== 'book') return;
      const letter = getFastScrollLetter(row.book, persisted.libSort);
      setFastScrollLetter(letter);
      if (fastScrollTimerRef.current) window.clearTimeout(fastScrollTimerRef.current);
      fastScrollTimerRef.current = window.setTimeout(() => {
        fastScrollTimerRef.current = null;
        setFastScrollLetter(null);
      }, 750);
    },
    [activeUnifiedTab, shelfDrillTarget, persisted.libSort, unifiedRows, clearFastScrollBadge]
  );

  const focusBookInLibrary = useCallback(
    (
      bookName: string,
      preferLibraryTab = false,
      booksStateOverride?: PersistedState['books']
    ) => {
      const resolved = resolveBookSelectionInLibrary({
        bookName,
        currentTab: activeUnifiedTab,
        currentDrillTarget: shelfDrillTarget,
        currentFilterQuery: libraryFilterQuery,
        masterLibrary,
        booksState: booksStateOverride ?? persisted.books,
        libSort: persisted.libSort,
        effectiveFolderMap: resolvedShelves.effectiveFolderMap,
        preferLibraryTab,
      });
      if (!resolved) return;
      setActiveUnifiedTab(resolved.tab);
      setShelfDrillTarget(resolved.drillTarget);
      if (resolved.clearFilter) setLibraryFilterQuery('');
      setLibraryFocusZone('list');
      if (resolved.tab === 'shelves' && resolved.drillTarget) {
        setDrillSelectedIdx(resolved.index);
      } else {
        setSelectedIndexByTab((prev) =>
          prev[resolved.tab] === resolved.index
            ? prev
            : { ...prev, [resolved.tab]: resolved.index }
        );
      }
    },
    [
      activeUnifiedTab,
      shelfDrillTarget,
      libraryFilterQuery,
      masterLibrary,
      persisted.books,
      persisted.libSort,
      resolvedShelves.effectiveFolderMap,
    ]
  );

  const handleReturnToLibrary = useCallback(() => {
    if (activeBook) {
      focusBookInLibrary(activeBook.name, false);
    }
    setScene('LIBRARY');
    setActiveModal('none');
  }, [activeBook, focusBookInLibrary]);

  const drilledCustomFolderPauseIdx = useMemo(() => {
    if (activeUnifiedTab !== 'shelves' || shelfDrillTarget?.kind !== 'folder') return 0;
    const idx = persisted.folders.indexOf(shelfDrillTarget.name);
    return idx >= 0 ? idx + 1 : 0;
  }, [activeUnifiedTab, shelfDrillTarget, persisted.folders]);

  useEffect(() => {
    if (unifiedRows.length === 0) return;
    if (rawSelectedRowIdx >= unifiedRows.length) {
      setSelectedRowIdx(unifiedRows.length - 1);
    }
  }, [unifiedRows.length, rawSelectedRowIdx, setSelectedRowIdx]);

  useEffect(() => {
    return () => {
      if (sortToastTimerRef.current) {
        window.clearTimeout(sortToastTimerRef.current);
      }
    };
  }, []);

  // Active font & layout metrics
  const activeFont = useMemo(
    () => resolveReaderFont(persisted.fontFamilyId, persisted.fontSizeId),
    [persisted.fontFamilyId, persisted.fontSizeId]
  );
  const marginCfg = MARGIN_PRESET_MAP[persisted.marginPreset];
  const spacingCfg = SPACING_PRESET_MAP[persisted.spacingPreset];
  const effectiveLineHeight = activeFont.lineHeightPx + spacingCfg.px;
  const reflowContentH = getReflowContentHeight(persisted.footerMode, persisted.hudLarge);
  // Reserve 8px safety buffer so bold headings & browser subpixel kerning never clip the right margin
  const maxTextWidth = DEVICE_WIDTH - marginCfg.x * 2 - 8;
  const linesPerScreen = Math.max(3, Math.floor((reflowContentH - marginCfg.y - 4) / effectiveLineHeight));

  // Offscreen canvas measureText for pixel-accurate wrapping
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const measureText = useCallback(
    (text: string): number => {
      void fontsReadyTick;
      if (!measureCtxRef.current && typeof document !== 'undefined') {
        const c = document.createElement('canvas');
        measureCtxRef.current = c.getContext('2d');
      }
      const ctx = measureCtxRef.current;
      if (!ctx) return text.length * (activeFont.fontSizePx * 0.56);
      ctx.font = `${activeFont.fontWeight ?? 400} ${activeFont.fontSizePx}px ${activeFont.fontFamily}`;
      return ctx.measureText(text).width;
    },
    [activeFont.fontFamily, activeFont.fontSizePx, activeFont.fontWeight, fontsReadyTick]
  );

  const layoutConfig = useMemo(
    () => ({
      maxWidth: maxTextWidth,
      lineHeight: effectiveLineHeight,
      paraIndent: marginCfg.indent,
      hyphenationEnabled: persisted.hyphenationEnabled,
      measureText,
      images: parsedBook?.images,
    }),
    [
      maxTextWidth,
      effectiveLineHeight,
      marginCfg.indent,
      persisted.hyphenationEnabled,
      measureText,
      parsedBook?.images,
    ]
  );

  // Reset visited page history whenever layout metrics or active book change
  useEffect(() => {
    pageHistoryRef.current = [];
  }, [activeBook?.name, layoutConfig, reflowContentH, marginCfg.y]);

  // Visible lines for the reading viewport (+ buffer lines for smooth crank scrolling)
  const visibleLines: LayoutLine[] = useMemo(() => {
    if (!parsedBook) return [];
    return layoutForwardLines(parsedBook.body, charIndex, linesPerScreen + 5, layoutConfig);
  }, [parsedBook, charIndex, linesPerScreen, layoutConfig]);

  const pageLines = useMemo(() => {
    const out: LayoutLine[] = [];
    let y = marginCfg.y;
    for (const line of visibleLines) {
      if (y + line.height > reflowContentH - 4 && out.length > 0) break;
      out.push(line);
      y += line.height;
    }
    return out;
  }, [visibleLines, marginCfg.y, reflowContentH]);

  const pageStartChar = pageLines[0]?.start ?? charIndex;
  const pageEndChar = pageLines[pageLines.length - 1]?.stop ?? charIndex;
  const charsPerPageEstimate = Math.max(
    180,
    pageLines.reduce((acc, l) => acc + l.text.length + 1, 0)
  );

  const progress = useMemo(() => {
    if (!parsedBook || parsedBook.totalChars <= 1) return 0;
    return Math.max(0, Math.min(1, charIndex / parsedBook.totalChars));
  }, [parsedBook, charIndex]);

  const totalPagesEstimate = useMemo(() => {
    if (!parsedBook) return 1;
    return Math.max(1, Math.ceil(parsedBook.totalChars / charsPerPageEstimate));
  }, [parsedBook, charsPerPageEstimate]);

  const pageNumber = useMemo(
    () => Math.max(1, Math.min(totalPagesEstimate, Math.floor(progress * totalPagesEstimate) + 1)),
    [progress, totalPagesEstimate]
  );

  const currentChapter = useMemo(
    () => (parsedBook ? findCurrentChapter(parsedBook.chapters, pageStartChar) : null),
    [parsedBook, pageStartChar]
  );

  const currentChapterIndex = useMemo(
    () => (parsedBook ? findCurrentChapterIndex(parsedBook.chapters, pageStartChar) : -1),
    [parsedBook, pageStartChar]
  );

  const bookSearchResults = useMemo(() => {
    if (!parsedBook || !bookSearchQuery.trim() || persisted.renderMode === 'xtc2') return [];
    return searchBookBody(parsedBook.body, bookSearchQuery, 50);
  }, [parsedBook, bookSearchQuery, persisted.renderMode]);

  const focusNavTab = useCallback(
    (tab: NavTab) => {
      setNavTab(tab);
      setModalSelectedIdx(
        getNavInitialSelectedIndex(
          tab,
          parsedBook?.chapters ?? [],
          pageStartChar,
          Boolean(lastJumpOrigin)
        )
      );
    },
    [parsedBook?.chapters, pageStartChar, lastJumpOrigin]
  );

  const skimChapter = useMemo(() => {
    if (!parsedBook) return null;
    return findCurrentChapter(parsedBook.chapters, Math.floor(skimProgress * parsedBook.totalChars));
  }, [parsedBook, skimProgress]);

  const remainingTimeLabel = useMemo(() => {
    if (!parsedBook) return '';
    return formatRemainingTime(progress, parsedBook.totalChars, persisted.charsPerMin);
  }, [parsedBook, progress, persisted.charsPerMin]);

  const chapterTimeLabel = useMemo(() => {
    if (!parsedBook) return '';
    return formatChapterRemainingTime(
      parsedBook.chapters,
      pageStartChar,
      parsedBook.totalChars,
      persisted.charsPerMin
    );
  }, [parsedBook, pageStartChar, persisted.charsPerMin]);

  const activeBookmarks = useMemo(
    () => (activeBook ? persisted.books[activeBook.name]?.bookmarks ?? [] : []),
    [activeBook, persisted.books]
  );

  const isCurrentPageBookmarked = useMemo(
    () => isRangeBookmarked(activeBookmarks, pageStartChar, pageEndChar),
    [activeBookmarks, pageStartChar, pageEndChar]
  );

  const pageFootnotes = useMemo(
    () => (parsedBook ? findFootnotesInRange(parsedBook.notes, pageStartChar, pageEndChar) : []),
    [parsedBook, pageStartChar, pageEndChar]
  );

  const handleOpenFootnotes = useCallback(() => {
    if (pageFootnotes.length === 0) return;
    setModalSelectedIdx(0);
    setFootnoteScrollPx(0);
    setActiveModal('footnote');
  }, [pageFootnotes.length]);

  const handleStepFootnote = useCallback(
    (delta: number) => {
      if (pageFootnotes.length <= 1) {
        setActiveModal('none');
        return;
      }
      setModalSelectedIdx((idx) => wrapListIndex(idx, delta, pageFootnotes.length));
      setFootnoteScrollPx(0);
    },
    [pageFootnotes.length]
  );

  const handleFootnoteScrollDelta = useCallback((deltaPx: number) => {
    setFootnoteScrollPx((y) => Math.max(0, Math.min(footnoteMaxScrollRef.current, Math.round(y + deltaPx))));
  }, []);

  const handleFootnoteMaxScrollChange = useCallback((maxScrollPx: number) => {
    footnoteMaxScrollRef.current = Math.max(0, maxScrollPx);
  }, []);

  // Persist reading position cleanly (with monotonic readSeq for Recent sorting)
  const saveProgressForBook = useCallback(
    (bookName: string, nextChar: number, totalChars: number, bumpRecent = false, clearFinished = false) => {
      const pct = totalChars > 1 ? Math.max(0, Math.min(1, nextChar / totalChars)) : 0;
      setPersisted((prev) => {
        const existing = prev.books[bookName] ?? { readIndex: 0, progress: 0, bookmarks: [] };
        const nextSeq = bumpRecent ? (prev.readSeq ?? 0) + 1 : prev.readSeq ?? 0;
        const nextFinished = clearFinished
          ? pct >= 0.995
          : existing.finished || pct >= 0.995;
        return {
          ...prev,
          readSeq: nextSeq,
          lastBookKey: bookName,
          books: {
            ...prev.books,
            [bookName]: {
              ...existing,
              readIndex: nextChar,
              progress: nextFinished && !clearFinished ? Math.max(pct, existing.progress) : pct,
              finished: nextFinished,
              lastReadAt: bumpRecent ? nextSeq : existing.lastReadAt ?? nextSeq,
            },
          },
        };
      });
    },
    []
  );

  // Open a book into Reader (optionally keeping scene on LIBRARY while cover-open animation plays)
  const openBook = useCallback(
    async (book: BookEntry, deferSceneSwitch = false) => {
      setActiveBook(book);
      if (!deferSceneSwitch) {
        setOpeningTransition(null);
        setScene('READER');
      }
      setActiveModal('none');
      setIsLoadingBook(true);
      setScrollYOffset(0);
      setLastJumpOrigin(null);
      setBookSearchQuery('');

      try {
        let rawText = book.customContent;
        if (rawText === undefined) {
          const res = await fetch(book.path);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          rawText = await res.text();
        }
        const parsed = parseBookContent(rawText, book.isPDB);
        const savedIdx = persisted.books[book.name]?.readIndex ?? 0;
        const clampedIdx = Math.max(0, Math.min(Math.max(0, parsed.totalChars - 1), savedIdx));
        setParsedBook(parsed);
        setCharIndex(clampedIdx);
        pageEnteredAtRef.current = Date.now();
        saveProgressForBook(book.name, clampedIdx, parsed.totalChars, true, false);
      } catch (err) {
        setOpeningTransition(null);
        setImportStatus({
          kind: 'error',
          message: `Failed to open "${book.name}": ${err instanceof Error ? err.message : 'Unknown error'}`,
        });
        setScene('LIBRARY');
      } finally {
        setIsLoadingBook(false);
      }
    },
    [persisted.books, saveProgressForBook]
  );

  // Launch a book from the split-pane preview cover with a crisp hardcover-open transition
  const launchBookFromShelf = useCallback(
    (book: BookEntry) => {
      if (openingTransition) return;
      if (scene !== 'LIBRARY') {
        void openBook(book, false);
        return;
      }
      setOpeningTransition({
        book,
        startRect: { x: 24, y: 34, w: 84, h: 118 },
      });
      openLoadPromiseRef.current = openBook(book, true);
    },
    [openingTransition, scene, openBook]
  );

  const handleCompleteBookOpenAnim = useCallback(() => {
    setOpeningTransition(null);
    setScene('READER');
  }, []);

  // Support ?autostart=1 or ?tutorial=1 for direct verification flows
  const autostartDoneRef = useRef(false);
  useEffect(() => {
    if (autostartDoneRef.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tutorial') === '1') {
      autostartDoneRef.current = true;
      setModalSelectedIdx(0);
      setActiveModal('tutorial');
      return;
    }
    if (params.get('autostart') === '1') {
      autostartDoneRef.current = true;
      const target =
        masterLibrary.find((b) => b.name === 'Folio User Guide') ?? masterLibrary[0];
      if (target) {
        void openBook(target);
      }
    }
  }, [masterLibrary, openBook]);

  const handleOpenTutorial = useCallback(() => {
    setModalSelectedIdx(0);
    setActiveModal('tutorial');
  }, []);

  const handleSelectWizardTypo = useCallback((idx: number) => {
    const safeIdx = Math.max(0, Math.min(WIZARD_TYPOGRAPHY_PRESETS.length - 1, idx));
    const preset = WIZARD_TYPOGRAPHY_PRESETS[safeIdx];
    setWizardTypoIdx(safeIdx);
    setPersisted((prev) => ({
      ...prev,
      fontFamilyId: preset.fontFamilyId,
      fontSizeId: preset.fontSizeId,
      marginPreset: preset.marginPreset,
      spacingPreset: preset.spacingPreset,
      darkMode: preset.darkMode,
    }));
  }, []);

  const handleCompleteTutorial = useCallback(
    (launchChoice = false) => {
      setPersisted((prev) => (prev.tutorialSeen ? prev : { ...prev, tutorialSeen: true }));
      setActiveModal('none');
      if (launchChoice) {
        const chosen = WIZARD_BOOK_SOURCES[wizardBookSourceIdx];
        if (chosen?.id === 'gutenberg') {
          setShowCalibreSync(false);
          setShowGutenbergStore(true);
        } else if (chosen?.id === 'opds') {
          setShowGutenbergStore(false);
          setActiveOpdsCatalogueId(savedOpdsCatalogues[0]?.id ?? 'calibre');
          setOpdsOpenTab('presets');
          setOpdsPresetAddMode(false);
          setShowCalibreSync(true);
        }
      }
    },
    [wizardBookSourceIdx, savedOpdsCatalogues]
  );

  const bookEndRecommendation = useMemo(() => {
    if (!activeBook) return null;
    return findNextBookRecommendation({
      currentBook: activeBook,
      masterLibrary,
      booksState: persisted.books,
      effectiveFolderMap: resolvedShelves.effectiveFolderMap,
    });
  }, [activeBook, masterLibrary, persisted.books, resolvedShelves.effectiveFolderMap]);

  const bookEndAlreadyFinished = useMemo(
    () => (activeBook ? isBookFinished(persisted.books[activeBook.name]) : false),
    [activeBook, persisted.books]
  );

  const bookEndRowCount = bookEndRecommendation ? 3 : 2;

  const markActiveBookFinished = useCallback((): PersistedState['books'] => {
    if (!activeBook) return persisted.books;
    const bookName = activeBook.name;
    const existing = persisted.books[bookName] ?? { readIndex: charIndex, progress: 1, bookmarks: [] };
    const nextSeq = (persisted.readSeq ?? 0) + 1;
    const updatedBooks: PersistedState['books'] = {
      ...persisted.books,
      [bookName]: {
        ...existing,
        readIndex: parsedBook ? Math.max(0, parsedBook.totalChars - 1) : existing.readIndex,
        progress: 1,
        finished: true,
        lastReadAt: nextSeq,
      },
    };
    setPersisted((prev) => {
      const prevExisting = prev.books[bookName] ?? { readIndex: charIndex, progress: 1, bookmarks: [] };
      const seq = (prev.readSeq ?? 0) + 1;
      return {
        ...prev,
        readSeq: seq,
        lastBookKey: bookName,
        books: {
          ...prev.books,
          [bookName]: {
            ...prevExisting,
            readIndex: parsedBook ? Math.max(0, parsedBook.totalChars - 1) : prevExisting.readIndex,
            progress: 1,
            finished: true,
            lastReadAt: seq,
          },
        },
      };
    });
    return updatedBooks;
  }, [activeBook, persisted.books, persisted.readSeq, charIndex, parsedBook]);

  const handleFinishAndReturnToLibrary = useCallback(() => {
    const updatedBooks = markActiveBookFinished();
    if (activeBook) {
      focusBookInLibrary(activeBook.name, false, updatedBooks);
    }
    setScene('LIBRARY');
    setActiveModal('none');
  }, [markActiveBookFinished, activeBook, focusBookInLibrary]);

  const handleFinishAndOpenNextBook = useCallback(
    (nextBook: BookEntry) => {
      markActiveBookFinished();
      setActiveModal('none');
      void openBook(nextBook, false);
    },
    [markActiveBookFinished, openBook]
  );

  // Page navigation with adaptive reading speed EMA update
  const goToNextPage = useCallback(() => {
    if (!parsedBook || !activeBook || pageLines.length === 0) return;
    const lastVisible = pageLines[pageLines.length - 1];
    const nextStart = Math.min(parsedBook.totalChars - 1, lastVisible.stop + 1);
    if (nextStart <= charIndex) {
      if (scene === 'READER' && activeModal === 'none') {
        setModalSelectedIdx(0);
        setActiveModal('book-end');
      }
      return;
    }

    const elapsedSec = (Date.now() - pageEnteredAtRef.current) / 1000;
    const advanced = nextStart - charIndex;
    const nextPace = updateReadingPaceEma(persisted.charsPerMin, advanced, elapsedSec);
    if (nextPace !== persisted.charsPerMin) {
      setPersisted((prev) => ({ ...prev, charsPerMin: nextPace }));
    }

    pageHistoryRef.current.push(charIndex);
    pageEnteredAtRef.current = Date.now();
    setScrollYOffset(0);
    setCharIndex(nextStart);
    saveProgressForBook(activeBook.name, nextStart, parsedBook.totalChars, false, true);
  }, [
    parsedBook,
    activeBook,
    pageLines,
    charIndex,
    scene,
    activeModal,
    persisted.charsPerMin,
    saveProgressForBook,
  ]);

  const goToPrevPage = useCallback(() => {
    if (!parsedBook || !activeBook || charIndex <= 0) return;
    let prevStart: number;
    if (pageHistoryRef.current.length > 0) {
      prevStart = pageHistoryRef.current.pop() ?? 0;
    } else {
      const availH = Math.max(effectiveLineHeight, reflowContentH - marginCfg.y - 4);
      const backLines = layoutBackwardPage(parsedBook.body, charIndex, availH, layoutConfig);
      prevStart = backLines[0]?.start ?? 0;
    }
    pageEnteredAtRef.current = Date.now();
    setScrollYOffset(0);
    setCharIndex(prevStart);
    saveProgressForBook(activeBook.name, prevStart, parsedBook.totalChars, false, true);
  }, [
    parsedBook,
    activeBook,
    charIndex,
    effectiveLineHeight,
    reflowContentH,
    marginCfg.y,
    layoutConfig,
    saveProgressForBook,
  ]);

  const jumpToCharIndex = useCallback(
    (targetIdx: number) => {
      if (!parsedBook || !activeBook) return;
      const clamped = Math.max(0, Math.min(Math.max(0, parsedBook.totalChars - 1), targetIdx));
      if (clamped !== charIndex) {
        const originPct = Math.min(100, Math.max(0, Math.floor(progress * 100)));
        setLastJumpOrigin({
          charIndex,
          progress,
          label: `← Back to previous spot (${originPct}%)`,
        });
      }
      pageHistoryRef.current = [];
      pageEnteredAtRef.current = Date.now();
      setScrollYOffset(0);
      setCharIndex(clamped);
      saveProgressForBook(activeBook.name, clamped, parsedBook.totalChars, false, true);
    },
    [parsedBook, activeBook, charIndex, progress, saveProgressForBook]
  );

  // Toggle bookmark on current page with snippet capture
  const handleToggleBookmark = useCallback(() => {
    if (!activeBook || !parsedBook) return;
    const snippet = pageLines
      .map((l) => l.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 42);

    setPersisted((prev) => {
      const existing = prev.books[activeBook.name] ?? {
        readIndex: charIndex,
        progress,
        bookmarks: [],
      };
      const res = toggleBookmarkForPage(
        existing.bookmarks,
        pageStartChar,
        pageEndChar,
        progress,
        snippet
      );
      return {
        ...prev,
        books: {
          ...prev.books,
          [activeBook.name]: {
            ...existing,
            bookmarks: res.bookmarks,
          },
        },
      };
    });
  }, [activeBook, parsedBook, pageLines, charIndex, progress, pageStartChar, pageEndChar]);

  const handleDeleteBookmark = useCallback(
    (idx: number) => {
      if (!activeBook) return;
      setPersisted((prev) => {
        const existing = prev.books[activeBook.name];
        if (!existing) return prev;
        return {
          ...prev,
          books: {
            ...prev.books,
            [activeBook.name]: {
              ...existing,
              bookmarks: existing.bookmarks.filter((_, i) => i !== idx),
            },
          },
        };
      });
    },
    [activeBook]
  );

  // Folder management
  const handleCreateFolder = useCallback((name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setPersisted((prev) => {
      const nextFolders = createFolder(prev.folders, trimmed);
      return { ...prev, folders: nextFolders };
    });
    setActiveUnifiedTab('shelves');
    setShelfDrillTarget({ kind: 'folder', name: trimmed, label: trimmed });
    setDrillSelectedIdx(0);
    setLibraryFocusZone('list');
  }, []);

  const handleAssignFolder = useCallback((bookName: string, folderName: string | null) => {
    setPersisted((prev) => ({
      ...prev,
      folderMap:
        folderName === null
          ? { ...prev.folderMap, [bookName]: CALIBRE_EXPLICIT_NONE }
          : assignBookToFolder(prev.folderMap, bookName, folderName),
    }));
  }, []);

  const handleToggleBookFinished = useCallback((bookName: string) => {
    setPersisted((prev) => ({
      ...prev,
      books: toggleBookFinished(prev.books, bookName),
    }));
  }, []);

  const handleResetBookProgress = useCallback((bookName: string) => {
    setPersisted((prev) => ({
      ...prev,
      books: resetBookProgress(prev.books, bookName),
    }));
  }, []);

  const handleCycleLibSort = useCallback(() => {
    setPersisted((prev) => {
      const nextSort = cycleSortMode(prev.libSort);
      const label = getSortModeLabel(nextSort);
      setSortToast(`Sorted: ${label}`);
      if (sortToastTimerRef.current) window.clearTimeout(sortToastTimerRef.current);
      sortToastTimerRef.current = window.setTimeout(() => {
        setSortToast(null);
      }, 1600);
      return {
        ...prev,
        libSort: nextSort,
      };
    });
  }, []);

  const handleActivateHeaderTool = useCallback(
    (tool: HeaderToolId, keepHeaderFocusOnSort = false) => {
      if (tool === 'search') {
        setLibraryFocusZone('list');
        setActiveModal('library-search');
      } else if (tool === 'sort') {
        if (!keepHeaderFocusOnSort) {
          setLibraryFocusZone('list');
        }
        handleCycleLibSort();
      } else if (tool === 'storage') {
        setLibraryFocusZone('list');
        handleOpenStorage();
      } else if (tool === 'settings') {
        setLibraryFocusZone('list');
        setModalSelectedIdx(0);
        setActiveModal('settings');
      }
    },
    [handleCycleLibSort, handleOpenStorage]
  );

  const handleActivateStoreCard = useCallback(
    (card: StoreHubCard) => {
      if (card.id === 'gutenberg') {
        setActiveModal('none');
        setShowCalibreSync(false);
        setShowGutenbergStore(true);
      } else if (card.id === 'storage') {
        handleOpenStorage();
      } else if (card.id === 'add-catalogue') {
        setActiveModal('none');
        setShowGutenbergStore(false);
        setActiveOpdsCatalogueId(savedOpdsCatalogues[0]?.id ?? 'calibre');
        setOpdsOpenTab('presets');
        setOpdsPresetAddMode(true);
        setShowCalibreSync(true);
      } else if (card.catalogueId) {
        const target = savedOpdsCatalogues.find((c) => c.id === card.catalogueId);
        setActiveModal('none');
        setShowGutenbergStore(false);
        setActiveOpdsCatalogueId(card.catalogueId);
        setOpdsOpenTab(target?.url.trim() ? 'browse' : 'server');
        setOpdsPresetAddMode(false);
        setShowCalibreSync(true);
      } else {
        setNoticeModal({
          title: card.title,
          message: card.subtitle,
        });
        setActiveModal('notice');
      }
    },
    [handleOpenStorage, savedOpdsCatalogues]
  );

  const handleUpdateOpdsCatalogue = useCallback((updated: SavedOpdsCatalogue) => {
    setPersisted((prev) => {
      const base =
        prev.opdsCatalogues && prev.opdsCatalogues.length > 0
          ? prev.opdsCatalogues
          : buildDefaultOpdsCatalogues(prev.calibreUrl ?? '', prev.calibreUser ?? '');
      const nextList = base.map((c) => (c.id === updated.id ? updated : c));
      return {
        ...prev,
        opdsCatalogues: nextList,
        ...(updated.id === 'calibre'
          ? { calibreUrl: updated.url, calibreUser: updated.username }
          : {}),
      };
    });
  }, []);

  const handleApplyOpdsPreset = useCallback(
    (preset: OpdsCataloguePreset, addNew: boolean): SavedOpdsCatalogue => {
      const currentList = savedOpdsCatalogues;
      if (addNew && currentList.length < MAX_OPDS_CATALOGUES) {
        let newId = preset.id as string;
        let suffix = 2;
        while (currentList.some((c) => c.id === newId)) {
          newId = `${preset.id}-${suffix}`;
          suffix++;
        }
        const created: SavedOpdsCatalogue = {
          id: newId,
          name: preset.name,
          url: preset.defaultUrl,
          username: '',
          presetId: preset.id,
        };
        setPersisted((prev) => {
          const base =
            prev.opdsCatalogues && prev.opdsCatalogues.length > 0
              ? prev.opdsCatalogues
              : buildDefaultOpdsCatalogues(prev.calibreUrl ?? '', prev.calibreUser ?? '');
          return {
            ...prev,
            opdsCatalogues: [...base, created].slice(0, MAX_OPDS_CATALOGUES),
          };
        });
        setActiveOpdsCatalogueId(created.id);
        return created;
      }

      const existing =
        currentList.find((c) => c.id === activeOpdsCatalogueId) ?? currentList[0];
      const updated: SavedOpdsCatalogue = {
        id: existing?.id ?? 'calibre',
        name: preset.name,
        url: preset.defaultUrl,
        username: preset.requiresAuth ? existing?.username ?? '' : '',
        presetId: preset.id,
      };
      handleUpdateOpdsCatalogue(updated);
      return updated;
    },
    [savedOpdsCatalogues, activeOpdsCatalogueId, handleUpdateOpdsCatalogue]
  );

  const handleRemoveOpdsCatalogue = useCallback((catalogueId: string) => {
    setPersisted((prev) => {
      const base =
        prev.opdsCatalogues && prev.opdsCatalogues.length > 0
          ? prev.opdsCatalogues
          : buildDefaultOpdsCatalogues(prev.calibreUrl ?? '', prev.calibreUser ?? '');
      if (base.length <= 1) return prev;
      const nextList = base.filter((c) => c.id !== catalogueId);
      setActiveOpdsCatalogueId(nextList[0]?.id ?? 'calibre');
      return {
        ...prev,
        opdsCatalogues: nextList,
      };
    });
  }, []);

  const handleToggleHideBuiltInBooks = useCallback(() => {
    setPersisted((prev) => ({
      ...prev,
      hideBuiltInBooks: !prev.hideBuiltInBooks,
    }));
    setSelectedRowIdx(0);
  }, [setSelectedRowIdx]);

  const handleDeleteCurrentFolder = useCallback(() => {
    if (shelfDrillTarget?.kind === 'folder') {
      const folderName = shelfDrillTarget.name;
      setPersisted((prev) => {
        const idx = prev.folders.indexOf(folderName);
        if (idx < 0) return prev;
        const res = deleteFolderAt(prev.folders, prev.folderMap, idx + 1);
        return { ...prev, folders: res.folders, folderMap: res.folderMap };
      });
      setShelfDrillTarget(null);
      setDrillSelectedIdx(0);
    }
    setActiveModal('none');
  }, [shelfDrillTarget]);

  const handleActivateUnifiedRow = useCallback(
    (row: UnifiedLibraryRow) => {
      if (row.kind === 'book') {
        launchBookFromShelf(row.book);
      } else if (row.kind === 'shelf') {
        setShelfDrillTarget(row.target);
        setDrillSelectedIdx(0);
        setLibraryFocusZone('list');
      } else if (row.kind === 'newShelf') {
        setActiveModal('new-folder');
      } else if (row.kind === 'store') {
        handleActivateStoreCard(row.card);
      }
    },
    [launchBookFromShelf, handleActivateStoreCard]
  );

  const adjustSettingRow = useCallback(
    (rowIdx: number, delta: number) => {
      const isXtc = persisted.renderMode === 'xtc2';
      const marginKeys: MarginPreset[] = ['compact', 'normal', 'wide'];
      const spacingKeys: SpacingPreset[] = ['tight', 'normal', 'relaxed'];
      if (rowIdx === 0) {
        const idx = FOOTER_MODE_OPTIONS.findIndex((f) => f.id === persisted.footerMode);
        const next =
          FOOTER_MODE_OPTIONS[(idx + delta + FOOTER_MODE_OPTIONS.length) % FOOTER_MODE_OPTIONS.length];
        updateSettings({ footerMode: next.id });
      } else if (rowIdx === 1 && persisted.footerMode !== 'hidden') {
        updateSettings({ hudLarge: !persisted.hudLarge });
      } else if (rowIdx === 2 && !isXtc) {
        const idx = FONT_FAMILIES.findIndex((f) => f.id === persisted.fontFamilyId);
        const next = FONT_FAMILIES[(idx + delta + FONT_FAMILIES.length) % FONT_FAMILIES.length];
        updateSettings({ fontFamilyId: next.id });
      } else if (rowIdx === 3 && !isXtc) {
        const idx = FONT_SIZES.findIndex((s) => s.id === persisted.fontSizeId);
        const next = FONT_SIZES[(idx + delta + FONT_SIZES.length) % FONT_SIZES.length];
        updateSettings({ fontSizeId: next.id });
      } else if (rowIdx === 4 && !isXtc) {
        const idx = marginKeys.indexOf(persisted.marginPreset);
        updateSettings({
          marginPreset: marginKeys[(idx + delta + marginKeys.length) % marginKeys.length],
        });
      } else if (rowIdx === 5 && !isXtc) {
        const idx = spacingKeys.indexOf(persisted.spacingPreset);
        updateSettings({
          spacingPreset: spacingKeys[(idx + delta + spacingKeys.length) % spacingKeys.length],
        });
      } else if (rowIdx === 6 && !isXtc) {
        updateSettings({ hyphenationEnabled: !persisted.hyphenationEnabled });
      } else if (rowIdx === 7) {
        updateSettings({ guideDots: !persisted.guideDots });
      } else if (rowIdx === 8) {
        updateSettings({ crankMode: persisted.crankMode === 'smooth' ? 'page' : 'smooth' });
      } else if (rowIdx === 9) {
        updateSettings({ darkMode: !persisted.darkMode });
      } else if (rowIdx === 10) {
        handleToggleHideBuiltInBooks();
      }
    },
    [persisted, updateSettings, handleToggleHideBuiltInBooks]
  );

  // Crank delta handler (Library browsing, modal scrolling, Fast Skim, or gapless Reader scroll)
  const crankAccumRef = useRef(0);
  useEffect(() => {
    crankAccumRef.current = 0;
  }, [activeModal, scene]);

  const handleCrankDelta = useCallback(
    (deltaDeg: number) => {
      setCrankAngle((a) => a + deltaDeg);
      if (showGutenbergStore) {
        storeRef.current?.crankDelta(deltaDeg);
        return;
      }
      if (showCalibreSync) {
        calibreRef.current?.crankDelta(deltaDeg);
        return;
      }
      if (activeModal === 'tutorial') {
        if ((crankAccumRef.current > 0 && deltaDeg < 0) || (crankAccumRef.current < 0 && deltaDeg > 0)) {
          crankAccumRef.current = 0;
        }
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 45) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          const step = TUTORIAL_STEPS[modalSelectedIdx];
          if (step?.interactiveKind === 'typography') {
            handleSelectWizardTypo(
              (wizardTypoIdx + dir + WIZARD_TYPOGRAPHY_PRESETS.length) %
                WIZARD_TYPOGRAPHY_PRESETS.length
            );
          } else if (step?.interactiveKind === 'book-source') {
            setWizardBookSourceIdx(
              (i) => (i + dir + WIZARD_BOOK_SOURCES.length) % WIZARD_BOOK_SOURCES.length
            );
          } else {
            setModalSelectedIdx((idx) =>
              Math.max(0, Math.min(TUTORIAL_STEPS.length - 1, idx + dir))
            );
          }
        }
        return;
      }
      if (activeModal === 'settings') {
        if ((crankAccumRef.current > 0 && deltaDeg < 0) || (crankAccumRef.current < 0 && deltaDeg > 0)) {
          crankAccumRef.current = 0;
        }
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 45) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          setModalSelectedIdx((idx) => Math.max(0, Math.min(SETTINGS_ROW_COUNT - 1, idx + dir)));
        }
        return;
      }
      if (activeModal === 'folder-assign') {
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 42) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          setModalSelectedIdx((idx) =>
            Math.max(0, Math.min(Math.max(0, bookOptionsCount - 1), idx + dir))
          );
        }
        return;
      }
      if (activeModal === 'storage') {
        if (storageConfirmBook) return;
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 42) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          setModalSelectedIdx((idx) =>
            Math.max(0, Math.min(Math.max(0, storageSummary.items.length - 1), idx + dir))
          );
        }
        return;
      }
      if (activeModal === 'nav') {
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 42) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          const baseLen =
            navTab === 'bookmarks'
              ? activeBookmarks.length
              : navTab === 'chapters'
                ? parsedBook?.chapters.length ?? 0
                : bookSearchResults.length;
          const hasJump = Boolean(lastJumpOrigin) && (navTab !== 'search' || bookSearchResults.length > 0);
          const activeLen = baseLen + (hasJump ? 1 : 0);
          setModalSelectedIdx((idx) =>
            Math.max(0, Math.min(Math.max(0, activeLen - 1), idx + dir))
          );
        }
        return;
      }
      if (activeModal === 'book-end') {
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 42) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          setModalSelectedIdx((idx) =>
            Math.max(0, Math.min(Math.max(0, bookEndRowCount - 1), idx + dir))
          );
        }
        return;
      }
      if (activeModal === 'footnote') {
        handleFootnoteScrollDelta(deltaDeg * 0.75);
        return;
      }
      if (activeModal !== 'none') return;

      if (scene === 'LIBRARY') {
        crankAccumRef.current += deltaDeg;
        if (Math.abs(crankAccumRef.current) >= 36) {
          const dir = crankAccumRef.current > 0 ? 1 : -1;
          crankAccumRef.current = 0;
          if (libraryFocusZone === 'header') {
            setLibraryFocusZone('list');
          }
          if (unifiedRows.length > 0) {
            const nextIdx = Math.max(0, Math.min(unifiedRows.length - 1, selectedRowIdx + dir));
            setSelectedRowIdx(nextIdx);
            triggerFastScrollBadge(nextIdx, true);
          }
        }
        return;
      }

      if (scene === 'READER' && parsedBook) {
        if (leftHeldRef.current) {
          skimmedDuringHoldRef.current = true;
          setIsSkimming(true);
          setSkimProgress((prev) => {
            const base = isSkimming ? prev : progress;
            return Math.max(0, Math.min(1, base + (deltaDeg / 360) * 0.12));
          });
          return;
        }

        // Optional Page Flip mode: crisp 45-degree detent per full page turn
        if (persisted.crankMode === 'page') {
          if (
            (crankAccumRef.current > 0 && deltaDeg < 0) ||
            (crankAccumRef.current < 0 && deltaDeg > 0)
          ) {
            crankAccumRef.current = 0;
          }
          crankAccumRef.current += deltaDeg;
          if (Math.abs(crankAccumRef.current) >= 45) {
            const dir = crankAccumRef.current > 0 ? 1 : -1;
            crankAccumRef.current = 0;
            if (dir > 0) {
              goToNextPage();
            } else {
              goToPrevPage();
            }
          }
          return;
        }

        // Default Smooth mode: gapless crank scroll across viewport
        setScrollYOffset((prev) => {
          const next = prev + deltaDeg * 0.85;
          if (next >= effectiveLineHeight * 2) {
            goToNextPage();
            return 0;
          }
          if (next <= -effectiveLineHeight * 2) {
            goToPrevPage();
            return 0;
          }
          return next;
        });
      }
    },
    [
      activeModal,
      navTab,
      activeBookmarks.length,
      bookSearchResults.length,
      lastJumpOrigin,
      bookOptionsCount,
      persisted.crankMode,
      scene,
      libraryFocusZone,
      unifiedRows.length,
      selectedRowIdx,
      setSelectedRowIdx,
      parsedBook,
      isSkimming,
      progress,
      effectiveLineHeight,
      goToNextPage,
      goToPrevPage,
      handleFootnoteScrollDelta,
      showGutenbergStore,
      showCalibreSync,
      storageConfirmBook,
      storageSummary.items.length,
      modalSelectedIdx,
      wizardTypoIdx,
      handleSelectWizardTypo,
      bookEndRowCount,
      triggerFastScrollBadge,
    ]
  );

  // Playdate hardware button handlers
  const handleUp = useCallback(() => {
    crankAccumRef.current = 0;
    if (showGutenbergStore) {
      storeRef.current?.up();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.up();
      return;
    }
    if (activeModal === 'footnote') {
      const step = effectiveLineHeight >= 38 ? effectiveLineHeight : effectiveLineHeight * 2;
      handleFootnoteScrollDelta(-step);
      return;
    }
    if (activeModal === 'tutorial') {
      const step = TUTORIAL_STEPS[modalSelectedIdx];
      if (step?.interactiveKind === 'typography') {
        handleSelectWizardTypo(
          (wizardTypoIdx - 1 + WIZARD_TYPOGRAPHY_PRESETS.length) %
            WIZARD_TYPOGRAPHY_PRESETS.length
        );
      } else if (step?.interactiveKind === 'book-source') {
        setWizardBookSourceIdx(
          (i) => (i - 1 + WIZARD_BOOK_SOURCES.length) % WIZARD_BOOK_SOURCES.length
        );
      }
      return;
    }
    if (activeModal === 'settings') {
      setModalSelectedIdx((i) => (i + SETTINGS_ROW_COUNT - 1) % SETTINGS_ROW_COUNT);
      return;
    }
    if (activeModal === 'folder-assign') {
      setModalSelectedIdx((i) => wrapListIndex(i, -1, bookOptionsCount));
      return;
    }
    if (activeModal === 'storage') {
      if (storageConfirmBook) {
        setStorageConfirmChoice((c) => (c === 0 ? 1 : 0));
      } else {
        setModalSelectedIdx((i) => wrapListIndex(i, -1, storageSummary.items.length));
      }
      return;
    }
    if (activeModal === 'nav') {
      const baseLen =
        navTab === 'bookmarks'
          ? activeBookmarks.length
          : navTab === 'chapters'
            ? parsedBook?.chapters.length ?? 0
            : bookSearchResults.length;
      const hasJump = Boolean(lastJumpOrigin) && (navTab !== 'search' || bookSearchResults.length > 0);
      const activeLen = baseLen + (hasJump ? 1 : 0);
      setModalSelectedIdx((i) => wrapListIndex(i, -1, activeLen));
      return;
    }
    if (activeModal === 'book-end') {
      setModalSelectedIdx((i) => wrapListIndex(i, -1, bookEndRowCount));
      return;
    }
    if (activeModal !== 'none') return;
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'list') {
        if (unifiedRows.length === 0 || selectedRowIdx <= 0) {
          setLibraryFocusZone('header');
          clearFastScrollBadge();
        } else {
          const nextIdx = selectedRowIdx - 1;
          setSelectedRowIdx(nextIdx);
          triggerFastScrollBadge(nextIdx, false);
        }
      }
    } else {
      goToPrevPage();
    }
  }, [
    activeModal,
    effectiveLineHeight,
    handleFootnoteScrollDelta,
    navTab,
    bookOptionsCount,
    bookEndRowCount,
    activeBookmarks.length,
    bookSearchResults.length,
    lastJumpOrigin,
    parsedBook?.chapters.length,
    scene,
    libraryFocusZone,
    unifiedRows.length,
    selectedRowIdx,
    setSelectedRowIdx,
    triggerFastScrollBadge,
    clearFastScrollBadge,
    goToPrevPage,
    showGutenbergStore,
    showCalibreSync,
    storageConfirmBook,
    storageSummary.items.length,
    modalSelectedIdx,
    wizardTypoIdx,
    handleSelectWizardTypo,
  ]);

  const handleDown = useCallback(() => {
    crankAccumRef.current = 0;
    if (showGutenbergStore) {
      storeRef.current?.down();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.down();
      return;
    }
    if (activeModal === 'footnote') {
      const step = effectiveLineHeight >= 38 ? effectiveLineHeight : effectiveLineHeight * 2;
      handleFootnoteScrollDelta(step);
      return;
    }
    if (activeModal === 'tutorial') {
      const step = TUTORIAL_STEPS[modalSelectedIdx];
      if (step?.interactiveKind === 'typography') {
        handleSelectWizardTypo((wizardTypoIdx + 1) % WIZARD_TYPOGRAPHY_PRESETS.length);
      } else if (step?.interactiveKind === 'book-source') {
        setWizardBookSourceIdx((i) => (i + 1) % WIZARD_BOOK_SOURCES.length);
      }
      return;
    }
    if (activeModal === 'settings') {
      setModalSelectedIdx((i) => (i + 1) % SETTINGS_ROW_COUNT);
      return;
    }
    if (activeModal === 'folder-assign') {
      setModalSelectedIdx((i) => wrapListIndex(i, 1, bookOptionsCount));
      return;
    }
    if (activeModal === 'storage') {
      if (storageConfirmBook) {
        setStorageConfirmChoice((c) => (c === 0 ? 1 : 0));
      } else {
        setModalSelectedIdx((i) => wrapListIndex(i, 1, storageSummary.items.length));
      }
      return;
    }
    if (activeModal === 'nav') {
      const baseLen =
        navTab === 'bookmarks'
          ? activeBookmarks.length
          : navTab === 'chapters'
            ? parsedBook?.chapters.length ?? 0
            : bookSearchResults.length;
      const hasJump = Boolean(lastJumpOrigin) && (navTab !== 'search' || bookSearchResults.length > 0);
      const activeLen = baseLen + (hasJump ? 1 : 0);
      setModalSelectedIdx((i) => wrapListIndex(i, 1, activeLen));
      return;
    }
    if (activeModal === 'book-end') {
      setModalSelectedIdx((i) => wrapListIndex(i, 1, bookEndRowCount));
      return;
    }
    if (activeModal !== 'none') return;
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'header') {
        setLibraryFocusZone('list');
      } else if (unifiedRows.length > 0) {
        const nextIdx = Math.min(unifiedRows.length - 1, selectedRowIdx + 1);
        setSelectedRowIdx(nextIdx);
        triggerFastScrollBadge(nextIdx, false);
      }
    } else {
      goToNextPage();
    }
  }, [
    activeModal,
    effectiveLineHeight,
    handleFootnoteScrollDelta,
    navTab,
    bookOptionsCount,
    bookEndRowCount,
    activeBookmarks.length,
    bookSearchResults.length,
    lastJumpOrigin,
    parsedBook?.chapters.length,
    scene,
    libraryFocusZone,
    unifiedRows.length,
    selectedRowIdx,
    setSelectedRowIdx,
    triggerFastScrollBadge,
    goToNextPage,
    showGutenbergStore,
    showCalibreSync,
    storageConfirmBook,
    storageSummary.items.length,
    modalSelectedIdx,
    wizardTypoIdx,
    handleSelectWizardTypo,
  ]);

  const handleLeftDown = useCallback(() => {
    if (showGutenbergStore) {
      storeRef.current?.left();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.left();
      return;
    }
    if (activeModal === 'footnote') {
      handleStepFootnote(-1);
      return;
    }
    if (activeModal === 'tutorial') {
      setModalSelectedIdx((idx) => stepTutorial(idx, -1, TUTORIAL_STEPS.length).nextStep);
      return;
    }
    if (activeModal === 'settings') {
      adjustSettingRow(modalSelectedIdx, -1);
      return;
    }
    if (activeModal === 'nav') {
      const order: NavTab[] = ['bookmarks', 'chapters', 'search'];
      const cur = order.indexOf(navTab);
      focusNavTab(order[(cur + order.length - 1) % order.length]);
      return;
    }
    if (activeModal !== 'none') return;
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'header') {
        setHeaderToolIndex((i) => (i + HEADER_TOOLS.length - 1) % HEADER_TOOLS.length);
      } else {
        selectUnifiedTab(stepUnifiedTab(activeUnifiedTab, -1));
      }
    } else {
      leftHeldRef.current = true;
      skimmedDuringHoldRef.current = false;
      setSkimProgress(progress);
    }
  }, [
    activeModal,
    handleStepFootnote,
    adjustSettingRow,
    modalSelectedIdx,
    navTab,
    focusNavTab,
    scene,
    libraryFocusZone,
    activeUnifiedTab,
    selectUnifiedTab,
    progress,
    showGutenbergStore,
    showCalibreSync,
  ]);

  const handleLeftUp = useCallback(() => {
    if (showGutenbergStore || showCalibreSync) return;
    if (scene === 'READER' && leftHeldRef.current) {
      leftHeldRef.current = false;
      if (skimmedDuringHoldRef.current && parsedBook) {
        skimmedDuringHoldRef.current = false;
        setIsSkimming(false);
        jumpToCharIndex(Math.floor(skimProgress * parsedBook.totalChars));
      } else if (activeModal === 'none') {
        focusNavTab('bookmarks');
        setActiveModal('nav');
      }
    }
  }, [showGutenbergStore, showCalibreSync, scene, parsedBook, skimProgress, activeModal, jumpToCharIndex, focusNavTab]);

  const handleRightDown = useCallback(() => {
    if (showGutenbergStore) {
      storeRef.current?.right();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.right();
      return;
    }
    if (activeModal === 'footnote') {
      handleStepFootnote(1);
      return;
    }
    if (activeModal === 'tutorial') {
      setModalSelectedIdx((idx) => Math.min(TUTORIAL_STEPS.length - 1, idx + 1));
      return;
    }
    if (activeModal === 'settings') {
      adjustSettingRow(modalSelectedIdx, 1);
      return;
    }
    if (activeModal === 'nav') {
      const order: NavTab[] = ['bookmarks', 'chapters', 'search'];
      const cur = order.indexOf(navTab);
      focusNavTab(order[(cur + 1) % order.length]);
      return;
    }
    if (activeModal !== 'none') return;
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'header') {
        setHeaderToolIndex((i) => (i + 1) % HEADER_TOOLS.length);
      } else {
        selectUnifiedTab(stepUnifiedTab(activeUnifiedTab, 1));
      }
    } else if (scene === 'READER' && !isSkimming && pageFootnotes.length > 0) {
      handleOpenFootnotes();
    }
  }, [
    activeModal,
    handleStepFootnote,
    adjustSettingRow,
    modalSelectedIdx,
    navTab,
    focusNavTab,
    scene,
    libraryFocusZone,
    activeUnifiedTab,
    selectUnifiedTab,
    isSkimming,
    pageFootnotes.length,
    handleOpenFootnotes,
    showGutenbergStore,
    showCalibreSync,
  ]);

  const handleRightUp = useCallback(() => {}, []);

  const handleADown = useCallback(() => {
    if (showGutenbergStore) {
      storeRef.current?.a();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.a();
      return;
    }
    if (activeModal === 'footnote' || activeModal === 'notice') {
      setActiveModal('none');
      return;
    }
    if (activeModal === 'book-end') {
      if (modalSelectedIdx === 0) {
        handleFinishAndReturnToLibrary();
      } else if (bookEndRecommendation && modalSelectedIdx === 1) {
        handleFinishAndOpenNextBook(bookEndRecommendation.book);
      } else {
        setActiveModal('none');
      }
      return;
    }
    if (activeModal === 'tutorial') {
      const res = stepTutorial(modalSelectedIdx, 1, TUTORIAL_STEPS.length);
      if (res.completed) {
        handleCompleteTutorial(true);
      } else {
        setModalSelectedIdx(res.nextStep);
      }
      return;
    }
    if (activeModal === 'settings') {
      adjustSettingRow(modalSelectedIdx, 1);
      return;
    }
    if (activeModal === 'storage') {
      if (storageConfirmBook) {
        if (storageConfirmChoice === 1) {
          handleConfirmDeleteBook();
        } else {
          handleCancelDeleteBook();
        }
      } else {
        const chosen = storageSummary.items[modalSelectedIdx];
        if (chosen) {
          handleRequestDeleteBook(chosen.book.name, true);
        }
      }
      return;
    }
    if (activeModal === 'folder-assign' && assignTargetBook) {
      const afterShelvesIdx = 2 + 1 + resolvedShelves.folders.length;
      const deleteRowIdx = assignTargetBookCanDelete ? afterShelvesIdx : -1;
      const storageRowIdx = assignTargetBookCanDelete ? afterShelvesIdx + 1 : afterShelvesIdx;
      const toggleBuiltInRowIdx = storageRowIdx + 1;
      const storeRowIdx = toggleBuiltInRowIdx + 1;
      const tutorialRowIdx = storeRowIdx + 1;
      if (modalSelectedIdx === 0) {
        handleToggleBookFinished(assignTargetBook);
        setActiveModal('none');
      } else if (modalSelectedIdx === 1) {
        handleResetBookProgress(assignTargetBook);
        setActiveModal('none');
      } else if (assignTargetBookCanDelete && modalSelectedIdx === deleteRowIdx) {
        handleRequestDeleteBook(assignTargetBook, false);
      } else if (modalSelectedIdx === storageRowIdx) {
        handleOpenStorage();
      } else if (modalSelectedIdx === toggleBuiltInRowIdx) {
        handleToggleHideBuiltInBooks();
        setActiveModal('none');
      } else if (modalSelectedIdx === storeRowIdx) {
        setActiveModal('none');
        setShowGutenbergStore(true);
      } else if (modalSelectedIdx === tutorialRowIdx) {
        handleOpenTutorial();
      } else {
        const shelfIdx = modalSelectedIdx - 2;
        const folder = shelfIdx === 0 ? null : resolvedShelves.folders[shelfIdx - 1] ?? null;
        handleAssignFolder(assignTargetBook, folder);
        setActiveModal('none');
      }
      return;
    }
    if (activeModal === 'nav') {
      const hasJump = Boolean(lastJumpOrigin) && (navTab !== 'search' || bookSearchResults.length > 0);
      if (hasJump && lastJumpOrigin && modalSelectedIdx === 0) {
        jumpToCharIndex(lastJumpOrigin.charIndex);
        setActiveModal('none');
        return;
      }
      const listIdx = hasJump ? modalSelectedIdx - 1 : modalSelectedIdx;
      if (navTab === 'bookmarks') {
        const bm = activeBookmarks[listIdx];
        if (bm) {
          jumpToCharIndex(bm.index);
          setActiveModal('none');
        }
      } else if (navTab === 'chapters') {
        const ch = parsedBook?.chapters[listIdx];
        if (ch) {
          jumpToCharIndex(ch.index);
          setActiveModal('none');
        }
      } else {
        const hit = bookSearchResults[listIdx];
        if (hit) {
          jumpToCharIndex(Math.max(0, hit.charIndex - 20));
          setActiveModal('none');
        }
      }
      return;
    }
    if (activeModal !== 'none') return;
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'header') {
        const tool = HEADER_TOOLS[headerToolIndex];
        if (tool) {
          handleActivateHeaderTool(tool.id, true);
        }
        return;
      }
      if (unifiedRows.length === 0) {
        if (
          persisted.hideBuiltInBooks &&
          (activeUnifiedTab === 'home' || activeUnifiedTab === 'library') &&
          !libraryFilterQuery.trim()
        ) {
          handleToggleHideBuiltInBooks();
        }
        return;
      }
      const focused = unifiedRows[selectedRowIdx];
      if (!focused) return;
      if (focused.kind !== 'book') {
        handleActivateUnifiedRow(focused);
        return;
      }
      aPressActiveRef.current = true;
      aHoldTriggeredRef.current = false;
      if (aHoldTimerRef.current) window.clearTimeout(aHoldTimerRef.current);
      aHoldTimerRef.current = window.setTimeout(() => {
        aHoldTriggeredRef.current = true;
        aPressActiveRef.current = false;
        setAssignTargetBook(focused.book.name);
        setModalSelectedIdx(0);
        setActiveModal('folder-assign');
      }, HOLD_FOLDER_MS);
    } else if (scene === 'READER' && !isSkimming) {
      goToNextPage();
    }
  }, [
    activeModal,
    adjustSettingRow,
    modalSelectedIdx,
    assignTargetBook,
    resolvedShelves.folders,
    handleAssignFolder,
    handleToggleBookFinished,
    handleResetBookProgress,
    handleToggleHideBuiltInBooks,
    handleOpenTutorial,
    navTab,
    lastJumpOrigin,
    activeBookmarks,
    bookSearchResults,
    parsedBook,
    jumpToCharIndex,
    scene,
    libraryFocusZone,
    headerToolIndex,
    handleActivateHeaderTool,
    unifiedRows,
    selectedRowIdx,
    activeUnifiedTab,
    persisted.hideBuiltInBooks,
    libraryFilterQuery,
    handleActivateUnifiedRow,
    isSkimming,
    goToNextPage,
    handleCompleteTutorial,
    showGutenbergStore,
    showCalibreSync,
    assignTargetBookCanDelete,
    handleRequestDeleteBook,
    handleOpenStorage,
    handleConfirmDeleteBook,
    handleCancelDeleteBook,
    storageConfirmBook,
    storageConfirmChoice,
    storageSummary.items,
    bookEndRecommendation,
    handleFinishAndReturnToLibrary,
    handleFinishAndOpenNextBook,
  ]);

  const handleAUp = useCallback(() => {
    if (aHoldTimerRef.current) {
      window.clearTimeout(aHoldTimerRef.current);
      aHoldTimerRef.current = null;
    }
    if (!aPressActiveRef.current) return;
    aPressActiveRef.current = false;
    if (
      scene === 'LIBRARY' &&
      !showGutenbergStore &&
      !showCalibreSync &&
      activeModal === 'none' &&
      libraryFocusZone === 'list' &&
      !aHoldTriggeredRef.current
    ) {
      const focused = unifiedRows[selectedRowIdx];
      if (focused?.kind === 'book') {
        launchBookFromShelf(focused.book);
      }
    }
  }, [
    scene,
    showGutenbergStore,
    showCalibreSync,
    activeModal,
    libraryFocusZone,
    unifiedRows,
    selectedRowIdx,
    launchBookFromShelf,
  ]);

  const handleBDown = useCallback(() => {
    if (showGutenbergStore) {
      storeRef.current?.b();
      return;
    }
    if (showCalibreSync) {
      calibreRef.current?.b();
      return;
    }
    if (activeModal === 'storage' && storageConfirmBook) {
      handleCancelDeleteBook();
      return;
    }
    if (activeModal === 'tutorial') {
      handleCompleteTutorial(false);
      return;
    }
    if (activeModal !== 'none') {
      setActiveModal('none');
      return;
    }
    if (scene === 'LIBRARY') {
      if (libraryFocusZone === 'header') {
        setLibraryFocusZone('list');
      } else if (activeUnifiedTab === 'shelves' && shelfDrillTarget) {
        setShelfDrillTarget(null);
        setDrillSelectedIdx(0);
      } else if (libraryFilterQuery.trim()) {
        setLibraryFilterQuery('');
        setSelectedRowIdx(0);
      }
      return;
    }
    if (scene === 'READER' && !isSkimming) {
      bPressActiveRef.current = true;
      bHoldTriggeredRef.current = false;
      if (bHoldTimerRef.current) window.clearTimeout(bHoldTimerRef.current);
      bHoldTimerRef.current = window.setTimeout(() => {
        bHoldTriggeredRef.current = true;
        bPressActiveRef.current = false;
        handleToggleBookmark();
      }, HOLD_BOOKMARK_MS);
    }
  }, [
    activeModal,
    scene,
    libraryFocusZone,
    activeUnifiedTab,
    shelfDrillTarget,
    libraryFilterQuery,
    setSelectedRowIdx,
    isSkimming,
    handleToggleBookmark,
    handleCompleteTutorial,
    showGutenbergStore,
    showCalibreSync,
    storageConfirmBook,
    handleCancelDeleteBook,
  ]);

  const handleBUp = useCallback(() => {
    if (bHoldTimerRef.current) {
      window.clearTimeout(bHoldTimerRef.current);
      bHoldTimerRef.current = null;
    }
    if (!bPressActiveRef.current) return;
    bPressActiveRef.current = false;
    if (scene === 'READER' && activeModal === 'none' && !bHoldTriggeredRef.current) {
      goToPrevPage();
    }
  }, [scene, activeModal, goToPrevPage]);

  const handleMenu = useCallback(() => {
    setActiveModal((m) => (m === 'pause' ? 'none' : 'pause'));
  }, []);

  // Keyboard shortcuts mapped to Playdate controls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        handleUp();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        handleDown();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!e.repeat) handleLeftDown();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleRightDown();
      } else if (e.key === 'z' || e.key === 'Z' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) handleADown();
      } else if (e.key === 'x' || e.key === 'X' || e.key === 'Backspace') {
        e.preventDefault();
        if (!e.repeat) handleBDown();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleMenu();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (showGutenbergStore) {
          storeRef.current?.b();
        } else if (showCalibreSync) {
          calibreRef.current?.b();
        } else {
          setActiveModal((m) => (m === 'none' ? 'pause' : 'none'));
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') handleLeftUp();
      else if (e.key === 'z' || e.key === 'Z' || e.key === 'Enter' || e.key === ' ') handleAUp();
      else if (e.key === 'x' || e.key === 'X' || e.key === 'Backspace') handleBUp();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    handleUp,
    handleDown,
    handleLeftDown,
    handleLeftUp,
    handleRightDown,
    handleADown,
    handleAUp,
    handleBDown,
    handleBUp,
    handleMenu,
    showGutenbergStore,
    showCalibreSync,
  ]);

  // Import .epub / .pdb / .txt into library + open immediately
  const handleImportFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      const baseName = file.name.replace(/\.[^.]+$/, '');
      setImportStatus({ kind: 'idle', message: '' });

      try {
        if (lower.endsWith('.epub')) {
          const buf = await file.arrayBuffer();
          const { parsed, rawPdbText, metadata } = await parseEpubArrayBuffer(buf);
          const cleanName = metadata?.title?.trim() || cleanCalibreFilename(file.name);
          const entry: BookEntry = {
            name: cleanName,
            filename: `${baseName}.pdb`,
            ext: '.epub',
            path: '',
            isPDB: true,
            customContent: rawPdbText,
            author: metadata?.author,
            series: metadata?.series,
            seriesIndex: metadata?.seriesIndex,
            tags: metadata?.tags,
            cover: parsed.cover,
            addedAt: Date.now(),
          };
          setPersisted((prev) => ({
            ...prev,
            customBooks: [
              ...prev.customBooks.filter((b) => b.name !== cleanName),
              {
                name: cleanName,
                filename: `${baseName}.pdb`,
                ext: '.epub',
                isPDB: true,
                content: rawPdbText,
                author: metadata?.author,
                series: metadata?.series,
                seriesIndex: metadata?.seriesIndex,
                tags: metadata?.tags,
                cover: parsed.cover,
                addedAt: entry.addedAt,
              },
            ],
          }));
          setActiveBook(entry);
          setParsedBook(parsed);
          setCharIndex(0);
          setScrollYOffset(0);
          setLastJumpOrigin(null);
          setBookSearchQuery('');
          setScene('READER');
          setActiveModal('none');
          saveProgressForBook(cleanName, 0, parsed.totalChars, true, true);
          const noteSummary =
            parsed.notes.length > 0 ? `, ${parsed.notes.length} footnotes` : '';
          const validImageCount = parsed.images.filter((im) => im.w > 0 && im.h > 0).length;
          const imgSummary = validImageCount > 0 ? `, ${validImageCount} images` : '';
          setImportStatus({
            kind: 'ok',
            message: `Indexed "${cleanName}" (${parsed.chapters.length} chapters${noteSummary}${imgSummary}) — ready to read or export.`,
          });
          return;
        }

        if (lower.endsWith('.pdb') || lower.endsWith('.txt')) {
          const rawText = await file.text();
          const isPDB = lower.endsWith('.pdb');
          const parsed = parseBookContent(rawText, isPDB);
          const ext = isPDB ? '.pdb' : '.txt';
          const entry: BookEntry = {
            name: baseName,
            filename: file.name,
            ext,
            path: '',
            isPDB,
            customContent: rawText,
            cover: parsed.cover,
            addedAt: Date.now(),
          };
          setPersisted((prev) => ({
            ...prev,
            customBooks: [
              ...prev.customBooks.filter((b) => b.name !== baseName),
              {
                name: baseName,
                filename: file.name,
                ext,
                isPDB,
                content: rawText,
                cover: parsed.cover,
                addedAt: entry.addedAt,
              },
            ],
          }));
          setActiveBook(entry);
          setParsedBook(parsed);
          setCharIndex(0);
          setScrollYOffset(0);
          setLastJumpOrigin(null);
          setBookSearchQuery('');
          setScene('READER');
          setActiveModal('none');
          saveProgressForBook(baseName, 0, parsed.totalChars, true, true);
          setImportStatus({
            kind: 'ok',
            message: `Loaded "${baseName}" (${parsed.chapters.length} chapters).`,
          });
          return;
        }

        setImportStatus({
          kind: 'error',
          message: 'Unsupported file type. Choose an .epub, .pdb, or .txt file.',
        });
      } catch (err) {
        setImportStatus({
          kind: 'error',
          message: `Import failed: ${err instanceof Error ? err.message : 'Invalid file'}`,
        });
      }
    },
    [saveProgressForBook]
  );

  // Export real Playdate-ready Zlib .xtc (XTC2) binary
  const handleExportXtc2 = useCallback(async () => {
    if (!parsedBook || !activeBook || isExportingXtc) return;
    setIsExportingXtc(true);
    setExportProgressPct(0);

    try {
      const offscreen = document.createElement('canvas');
      offscreen.width = XTC_SCREEN_W;
      offscreen.height = XTC_PAGE_H;
      const ctx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas unavailable');

      const compressedPages: Uint8Array[] = [];
      const xtcChapters: Array<{ title: string; index: number }> = [];
      let nextChapIdx = 0;
      let cursor = 0;
      const maxPages = 600; // Safety cap for instant browser export

      while (cursor < parsedBook.totalChars && compressedPages.length < maxPages) {
        const lines = layoutForwardLines(parsedBook.body, cursor, linesPerScreen + 2, layoutConfig);
        if (lines.length === 0) break;

        const pageFit: LayoutLine[] = [];
        let y = marginCfg.y;
        for (const l of lines) {
          if (y + l.height > CONTENT_HEIGHT - 2 && pageFit.length > 0) break;
          pageFit.push(l);
          y += l.height;
        }
        if (pageFit.length === 0) break;

        const pStart = pageFit[0].start;
        const pEnd = pageFit[pageFit.length - 1].stop;
        const pageNum = compressedPages.length + 1;

        while (
          nextChapIdx < parsedBook.chapters.length &&
          parsedBook.chapters[nextChapIdx].index <= pEnd
        ) {
          if (parsedBook.chapters[nextChapIdx].index >= pStart || pageNum === 1) {
            xtcChapters.push({ title: parsedBook.chapters[nextChapIdx].title, index: pageNum });
          }
          nextChapIdx++;
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
        ctx.fillStyle = '#000000';
        ctx.textBaseline = 'top';

        let drawY = marginCfg.y;
        const baseWeight = activeFont.fontWeight ?? 400;
        const boldWeight = activeFont.boldWeight ?? 700;
        for (const l of pageFit) {
          if (l.isSceneBreak) {
            const cx = Math.floor(XTC_SCREEN_W / 2);
            const midY = drawY + Math.floor(l.height * 0.5);
            for (const dx of [-18, 0, 18]) {
              ctx.beginPath();
              ctx.arc(cx + dx, midY, 2, 0, Math.PI * 2);
              ctx.fill();
            }
          } else if (l.isImage && l.imageId) {
            const img = parsedBook.images[l.imageId - 1];
            if (img && img.w > 0 && img.h > 0 && img.b) {
              const drawX = Math.floor((XTC_SCREEN_W - img.w) / 2);
              const imgY = drawY + Math.max(0, Math.floor((l.height - img.h) / 2));
              blitPdbImageToCanvas2D(ctx, img, drawX, imgY, [0, 0, 0], [255, 255, 255]);
            }
          } else if (l.text.trim().length > 0) {
            if (l.isHeading) {
              ctx.font = `${boldWeight} ${activeFont.fontSizePx}px ${activeFont.fontFamily}`;
              const w = ctx.measureText(l.text).width;
              const drawX = Math.max(marginCfg.x, Math.floor((XTC_SCREEN_W - w) / 2));
              ctx.fillText(l.text, drawX, drawY);
              if (l.hasHeadingRule) {
                const ruleW = Math.min(140, Math.max(48, Math.floor(w * 0.65)));
                const ruleX = Math.floor((XTC_SCREEN_W - ruleW) / 2);
                const ruleY = drawY + effectiveLineHeight + 2;
                if (ruleY < XTC_PAGE_H) {
                  ctx.fillRect(ruleX, ruleY, ruleW, 1);
                }
              }
            } else {
              let drawX = marginCfg.x;
              if (l.isBlockquote) {
                ctx.fillRect(marginCfg.x + 5, drawY, 2, l.height);
                drawX = marginCfg.x + 14;
              } else if (l.isListItem) {
                if (l.isListFirstLine) {
                  ctx.font = `${baseWeight} ${activeFont.fontSizePx}px ${activeFont.fontFamily}`;
                  ctx.fillText('•', marginCfg.x + 3, drawY);
                }
                drawX = marginCfg.x + 16;
              } else if (l.isParagraphStart) {
                drawX = marginCfg.x + marginCfg.indent;
              }

              if (l.segments && l.segments.length > 0) {
                let cx = drawX;
                for (const seg of l.segments) {
                  const segW = seg.bold ? boldWeight : baseWeight;
                  const segStyle = seg.italic ? 'italic ' : '';
                  ctx.font = `${segStyle}${segW} ${activeFont.fontSizePx}px ${activeFont.fontFamily}`;
                  ctx.fillText(seg.text, cx, drawY);
                  cx += ctx.measureText(seg.text).width;
                }
              } else {
                ctx.font = `${l.isBoldLine ? boldWeight : baseWeight} ${activeFont.fontSizePx}px ${activeFont.fontFamily}`;
                ctx.fillText(l.text, drawX, drawY);
              }
            }
          }
          drawY += l.height;
        }

        const imgData = ctx.getImageData(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
        const packed = packRgbaTo1Bit(imgData.data, XTC_SCREEN_W, XTC_PAGE_H, persisted.xtcThreshold, false);
        compressedPages.push(compress1BitPage(packed));

        const nextCursor = pEnd + 1;
        if (nextCursor <= cursor) break;
        cursor = nextCursor;

        if (compressedPages.length % 10 === 0) {
          setExportProgressPct(Math.min(99, Math.round((cursor / parsedBook.totalChars) * 100)));
          await new Promise((r) => window.setTimeout(r, 0));
        }
      }

      const container = encodeXtc2Container(compressedPages, xtcChapters);
      const blob = new Blob([container.buffer as ArrayBuffer], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeBook.name}.xtc`;
      a.click();
      URL.revokeObjectURL(url);

      setExportProgressPct(100);
      setImportStatus({
        kind: 'ok',
        message: `Exported ${activeBook.name}.xtc (${compressedPages.length} pages, ${Math.round(
          container.length / 1024
        )} KB).`,
      });
    } catch (err) {
      setImportStatus({
        kind: 'error',
        message: `Export failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
      });
    } finally {
      setIsExportingXtc(false);
    }
  }, [parsedBook, activeBook, isExportingXtc, linesPerScreen, layoutConfig, marginCfg, activeFont, effectiveLineHeight, persisted.xtcThreshold]);

  // Export clean Playdate-ready .pdb (chapters + footnotes, zero glossary bloat)
  const handleExportPdb = useCallback(() => {
    if (!parsedBook || !activeBook) return;
    const encoder = new TextEncoder();
    const metaChapters = parsedBook.chapters.map((ch) => ({
      title: ch.title,
      index: encoder.encode(parsedBook.body.slice(0, ch.index)).length + 1,
    }));
    const metaNotes = parsedBook.notes.map((n) => ({
      pos: encoder.encode(parsedBook.body.slice(0, n.index)).length + 1,
      mark: n.mark,
      text: n.text,
    }));
    const headerObj: {
      v: number;
      chapters: Array<{ title: string; index: number }>;
      notes?: Array<{ pos: number; mark: string; text: string }>;
      images?: typeof parsedBook.images;
    } = { v: EPUB_PDB_VERSION, chapters: metaChapters };
    if (metaNotes.length > 0) {
      headerObj.notes = metaNotes;
    }
    if (parsedBook.images.some((im) => im.w > 0 && im.h > 0 && im.b.length > 0)) {
      headerObj.images = parsedBook.images;
    }
    const rawPdb = `${JSON.stringify(headerObj)}\n---PDB---\n${parsedBook.body}`;
    const blob = new Blob([rawPdb], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeBook.name}.pdb`;
    a.click();
    URL.revokeObjectURL(url);
    setImportStatus({
      kind: 'ok',
      message: `Exported ${activeBook.name}.pdb (${Math.round(blob.size / 1024)} KB).`,
    });
  }, [parsedBook, activeBook]);

  const contextMetaLine =
    scene === 'READER' && activeBook
      ? [
          activeBook.name,
          currentChapter,
          `${Math.floor(progress * 100)}%`,
          remainingTimeLabel,
        ]
          .filter(Boolean)
          .join(' · ')
      : `Library · ${masterLibrary.length} ${masterLibrary.length === 1 ? 'title' : 'titles'} · ${resolvedShelves.folders.length} ${resolvedShelves.folders.length === 1 ? 'shelf' : 'shelves'}`;

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F4EE] text-[#1C1917]">
      {/* Strict 3-Zone Editorial Top Bar Contract */}
      <header className="w-full border-b border-[#E5E0D5] bg-[#F7F4EE]">
        <div className="max-w-[1320px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-element editorial wordmark */}
          <button
            type="button"
            onClick={() => {
              if (scene === 'READER') {
                handleReturnToLibrary();
              } else {
                setScene('LIBRARY');
                setActiveModal('none');
              }
            }}
            className="font-display text-2xl font-medium tracking-tight text-[#1C1917] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Folio
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav
            className="hidden md:flex items-center gap-7 text-sm font-medium text-[#666159]"
            aria-label="Primary Navigation"
          >
            {(
              [
                { id: 'display', label: 'Display & Reading' },
                { id: 'studio', label: 'EPUB / XTC2 Studio' },
                { id: 'fonts', label: 'Font Converter' },
                { id: 'power', label: 'Battery & Storage' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setWorkbenchTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer border-b-2 ${
                  workbenchTab === item.id
                    ? 'text-[#1C1917] border-[#1C1917]'
                    : 'border-transparent hover:text-[#1C1917]'
                }`}
              >
                {item.label}
              </button>
            ))}
            <a
              href="/site/index.html"
              className="py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 border-transparent hover:text-[#1C1917] hover:border-[#1C1917]"
            >
              Website
            </a>
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            <input
              ref={headerFileInputRef}
              type="file"
              accept=".epub,.pdb,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => headerFileInputRef.current?.click()}
              className="px-4 py-2 rounded-lg bg-[#1C1917] text-white text-xs font-semibold hover:bg-[#332F2C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Load Book
            </button>
          </div>
        </div>
      </header>

      {/* Main 2-Column Archival Workspace (Focal Playdate Rig + Streamlined Side Rail) */}
      <main className="flex-1 max-w-[1320px] w-full mx-auto px-5 sm:px-8 py-6 sm:py-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Focal Column (7 cols on desktop): Playdate 400x240 Hardware Simulator */}
          <section className="lg:col-span-7 xl:col-span-8 flex flex-col items-center gap-5">
            {/* Quiet Editorial Context Bar (Zero-Pill Metadata) */}
            <div className="w-full flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E5E0D5]">
              <p
                className="text-xs text-[#666159] truncate max-w-full sm:max-w-[70%]"
                data-testid="active-context-meta"
              >
                {contextMetaLine}
              </p>

              <div className="hidden sm:flex items-center gap-2 text-xs text-[#666159] shrink-0">
                <span>Zoom</span>
                <div className="flex items-center gap-1 p-0.5 bg-[#ECE7DD] rounded-md">
                  {[1, 1.25, 1.5].map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => setScreenScale(z)}
                      className={`px-2 py-0.5 text-[11px] font-mono-tabular font-semibold rounded cursor-pointer ${
                        Math.abs(screenScale - z) < 0.05
                          ? 'bg-white text-[#1C1917] shadow-xs'
                          : 'text-[#666159] hover:text-[#1C1917]'
                      }`}
                    >
                      {z}×
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Playdate Hardware Simulator */}
            <PlaydateConsole
              inverted={persisted.darkMode}
              scale={screenScale}
              crankAngle={crankAngle}
              onCrankDelta={handleCrankDelta}
              onUp={handleUp}
              onDown={handleDown}
              onLeftDown={handleLeftDown}
              onLeftUp={handleLeftUp}
              onRightDown={handleRightDown}
              onRightUp={handleRightUp}
              onADown={handleADown}
              onAUp={handleAUp}
              onBDown={handleBDown}
              onBUp={handleBUp}
              onMenu={handleMenu}
            >
              {showGutenbergStore ? (
                <GutenbergStoreScreen
                  ref={storeRef}
                  installedBooks={masterLibrary}
                  onClose={() => {
                    setShowGutenbergStore(false);
                    const dlName = lastDownloadedBookNameRef.current;
                    lastDownloadedBookNameRef.current = null;
                    if (dlName) {
                      focusBookInLibrary(dlName, true);
                    }
                  }}
                  onOpenInstalledBook={(book) => {
                    lastDownloadedBookNameRef.current = null;
                    setShowGutenbergStore(false);
                    launchBookFromShelf(book);
                  }}
                />
              ) : showCalibreSync ? (
                <CalibreSyncScreen
                  ref={calibreRef}
                  installedBooks={masterLibrary}
                  catalogues={savedOpdsCatalogues}
                  activeCatalogueId={activeOpdsCatalogueId}
                  initialTab={opdsOpenTab}
                  initialPresetAddMode={opdsPresetAddMode}
                  onUpdateCatalogue={handleUpdateOpdsCatalogue}
                  onApplyPreset={handleApplyOpdsPreset}
                  onRemoveCatalogue={handleRemoveOpdsCatalogue}
                  onImportDownloadedFile={handleImportFile}
                  onClose={() => {
                    setShowCalibreSync(false);
                    setOpdsOpenTab(undefined);
                    setOpdsPresetAddMode(false);
                    const dlName = lastDownloadedBookNameRef.current;
                    lastDownloadedBookNameRef.current = null;
                    if (dlName) {
                      focusBookInLibrary(dlName, true);
                    }
                  }}
                  onOpenInstalledBook={(book) => {
                    lastDownloadedBookNameRef.current = null;
                    setShowCalibreSync(false);
                    setOpdsOpenTab(undefined);
                    setOpdsPresetAddMode(false);
                    launchBookFromShelf(book);
                  }}
                />
              ) : scene === 'LIBRARY' ? (
                <LibraryScreen
                  activeTab={activeUnifiedTab}
                  shelfDrillTarget={shelfDrillTarget}
                  focusZone={libraryFocusZone}
                  headerToolIndex={headerToolIndex}
                  rows={unifiedRows}
                  selectedIndex={selectedRowIdx}
                  sortMode={persisted.libSort}
                  sortToast={sortToast}
                  fastScrollLetter={fastScrollLetter}
                  filterQuery={libraryFilterQuery}
                  folderMap={resolvedShelves.effectiveFolderMap}
                  booksState={persisted.books}
                  hideBuiltInBooks={Boolean(persisted.hideBuiltInBooks)}
                  darkMode={persisted.darkMode}
                  launchingBookName={openingTransition?.book.name ?? null}
                  onSelectTab={selectUnifiedTab}
                  onSelectRow={(idx) => {
                    setLibraryFocusZone('list');
                    setSelectedRowIdx(idx);
                  }}
                  onActivateRow={handleActivateUnifiedRow}
                  onOpenBookOptions={(book) => {
                    setAssignTargetBook(book.name);
                    setModalSelectedIdx(0);
                    setActiveModal('folder-assign');
                  }}
                  onActivateHeaderTool={(tool) => handleActivateHeaderTool(tool, false)}
                  onPopShelfDrill={() => {
                    setShelfDrillTarget(null);
                    setDrillSelectedIdx(0);
                    setLibraryFocusZone('list');
                  }}
                  onClearFilter={() => {
                    setLibraryFilterQuery('');
                    setSelectedRowIdx(0);
                  }}
                  onOpenSetupWizard={handleOpenTutorial}
                  onShowBuiltInBooks={handleToggleHideBuiltInBooks}
                />
              ) : (
                <ReaderScreen
                  visibleLines={scrollYOffset === 0 ? pageLines : visibleLines}
                  scrollYOffset={scrollYOffset}
                  font={activeFont}
                  marginPreset={persisted.marginPreset}
                  spacingPreset={persisted.spacingPreset}
                  footerMode={persisted.footerMode}
                  hudLarge={persisted.hudLarge}
                  guideDots={persisted.guideDots}
                  darkMode={persisted.darkMode}
                  renderMode={persisted.renderMode}
                  xtcThreshold={persisted.xtcThreshold}
                  progress={progress}
                  pageNumber={pageNumber}
                  totalPagesEstimate={totalPagesEstimate}
                  currentChapter={currentChapter}
                  remainingTimeLabel={remainingTimeLabel}
                  chapterTimeLabel={chapterTimeLabel}
                  isBookmarked={isCurrentPageBookmarked}
                  isSkimming={isSkimming}
                  skimProgress={skimProgress}
                  skimChapter={skimChapter}
                  isLoading={isLoadingBook}
                  pageFootnotes={pageFootnotes}
                  bookImages={parsedBook?.images}
                  onOpenFootnotes={handleOpenFootnotes}
                  onXtcSampleMetrics={setLastXtcCompressedBytes}
                />
              )}

              {openingTransition && (
                <BookOpenOverlay
                  book={openingTransition.book}
                  startRect={openingTransition.startRect}
                  darkMode={persisted.darkMode}
                  onComplete={handleCompleteBookOpenAnim}
                />
              )}

              <ScreenModals
                modal={activeModal}
                navTab={navTab}
                onChangeNavTab={focusNavTab}
                scene={scene}
                bookTitle={activeBook?.name ?? null}
                progress={progress}
                pageNumber={pageNumber}
                totalPagesEstimate={totalPagesEstimate}
                currentChapter={currentChapter}
                currentChapterIndex={currentChapterIndex}
                remainingTimeLabel={remainingTimeLabel}
                chapters={parsedBook?.chapters ?? []}
                bookmarks={activeBookmarks}
                lastJumpOrigin={lastJumpOrigin}
                bookSearchQuery={bookSearchQuery}
                bookSearchResults={bookSearchResults}
                onBookSearchSubmit={(query) => {
                  setBookSearchQuery(query.trim());
                  setModalSelectedIdx(0);
                }}
                libraryFilterQuery={libraryFilterQuery}
                onOpenLibrarySearch={() => setActiveModal('library-search')}
                onApplyLibraryFilter={(query) => {
                  setLibraryFilterQuery(query.trim());
                  setSelectedRowIdx(0);
                }}
                onClearLibraryFilter={() => {
                  setLibraryFilterQuery('');
                  setSelectedRowIdx(0);
                }}
                settings={settings}
                folders={resolvedShelves.folders}
                currentTabIndex={drilledCustomFolderPauseIdx}
                libSort={persisted.libSort}
                hideBuiltInBooks={Boolean(persisted.hideBuiltInBooks)}
                libraryBookCount={masterLibrary.length}
                assignTargetBook={assignTargetBook}
                assignTargetBookSizeBytes={assignTargetBookSizeBytes}
                assignTargetBookCanDelete={assignTargetBookCanDelete}
                assignTargetBookIsBuiltIn={Boolean(assignTargetEntry?.isBuiltIn)}
                assignedFolderName={
                  assignTargetBook ? resolvedShelves.effectiveFolderMap[assignTargetBook] ?? null : null
                }
                assignTargetBookFinished={assignTargetBookFinished}
                assignTargetBookIsEpub={assignTargetBookIsEpub}
                selectedIndex={modalSelectedIdx}
                onSelectIndex={setModalSelectedIdx}
                onClose={() => {
                  setStorageConfirmBook(null);
                  setActiveModal('none');
                }}
                onReturnToLibrary={handleReturnToLibrary}
                onOpenNav={(tab) => {
                  focusNavTab(tab ?? 'bookmarks');
                  setActiveModal('nav');
                }}
                onOpenSettings={() => {
                  setModalSelectedIdx(scene === 'READER' && settings.renderMode !== 'xtc2' ? 2 : 0);
                  setActiveModal('settings');
                }}
                onOpenStore={() => {
                  setActiveModal('none');
                  setShowGutenbergStore(true);
                }}
                onOpenStorage={handleOpenStorage}
                onRequestDeleteBook={handleRequestDeleteBook}
                storageSummary={storageSummary}
                storageStatusMsg={storageStatusMsg}
                storageConfirmBook={storageConfirmBook}
                storageConfirmSizeBytes={
                  storageConfirmBook ? estimateBookStorageBytes(storageConfirmBook) : 0
                }
                storageConfirmChoice={storageConfirmChoice}
                onSelectStorageConfirmChoice={setStorageConfirmChoice}
                onConfirmDeleteBook={handleConfirmDeleteBook}
                onCancelDeleteBook={handleCancelDeleteBook}
                onOpenTutorial={handleOpenTutorial}
                onCompleteTutorial={handleCompleteTutorial}
                wizardTypoIdx={wizardTypoIdx}
                onSelectWizardTypo={handleSelectWizardTypo}
                wizardBookSourceIdx={wizardBookSourceIdx}
                onSelectWizardBookSource={setWizardBookSourceIdx}
                onToggleLibSort={handleCycleLibSort}
                onToggleHideBuiltInBooks={handleToggleHideBuiltInBooks}
                onJumpToIndex={jumpToCharIndex}
                onDeleteBookmark={handleDeleteBookmark}
                onUpdateSettings={updateSettings}
                onAssignFolder={handleAssignFolder}
                onToggleBookFinished={handleToggleBookFinished}
                onResetBookProgress={handleResetBookProgress}
                onCreateFolder={handleCreateFolder}
                onDeleteCurrentFolder={handleDeleteCurrentFolder}
                pageFootnotes={pageFootnotes}
                footnoteScrollPx={footnoteScrollPx}
                onFootnoteScrollDelta={handleFootnoteScrollDelta}
                onFootnoteMaxScrollChange={handleFootnoteMaxScrollChange}
                onStepFootnote={handleStepFootnote}
                activeFont={activeFont}
                noticeTitle={noticeModal.title}
                noticeMessage={noticeModal.message}
                bookEndAuthor={activeBook?.author ?? null}
                bookEndAlreadyFinished={bookEndAlreadyFinished}
                bookEndNextBook={bookEndRecommendation}
                onFinishAndReturnToLibrary={handleFinishAndReturnToLibrary}
                onFinishAndOpenNextBook={handleFinishAndOpenNextBook}
              />
            </PlaydateConsole>

            {/* Quiet Quick-Action Bar & Keyboard Reference below console */}
            <div className="w-full flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-[#666159]">
              <div className="flex flex-wrap items-center gap-2">
                {scene === 'READER' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleReturnToLibrary}
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Library
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalSelectedIdx(settings.renderMode !== 'xtc2' ? 2 : 0);
                        setActiveModal('settings');
                      }}
                      data-testid="quick-typography-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Typography
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        focusNavTab('search');
                        setActiveModal('nav');
                      }}
                      data-testid="quick-search-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Search Book
                    </button>
                    <button
                      type="button"
                      onClick={handleToggleBookmark}
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      {isCurrentPageBookmarked ? 'Remove Bookmark' : 'Bookmark Page'}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleCycleLibSort}
                      data-testid="quick-sort-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Sort: {getSortModeLabel(persisted.libSort)}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveModal('library-search')}
                      data-testid="quick-lib-search-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Search Library
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveModal('new-folder')}
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      New Shelf
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveModal('none');
                        setShowCalibreSync(false);
                        setShowGutenbergStore((open) => !open);
                      }}
                      data-testid="quick-store-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      {showGutenbergStore ? 'Back to Library' : 'Gutenberg Store'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveModal('none');
                        setShowGutenbergStore(false);
                        setActiveOpdsCatalogueId(savedOpdsCatalogues[0]?.id ?? 'calibre');
                        setOpdsOpenTab(undefined);
                        setOpdsPresetAddMode(false);
                        setShowCalibreSync((open) => !open);
                      }}
                      data-testid="quick-calibre-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      {showCalibreSync ? 'Back to Library' : 'OPDS / Calibre'}
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenStorage}
                      data-testid="quick-storage-btn"
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                    >
                      Storage ({formatStorageBytes(storageSummary.totalBytes)})
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenTutorial}
                      className="px-3 py-1.5 rounded-md border border-[#D9D3C7] bg-white text-[#1C1917] font-medium hover:bg-[#F2EEE6] cursor-pointer whitespace-nowrap"
                      data-testid="open-tutorial-btn"
                    >
                      Setup Wizard
                    </button>
                  </>
                )}
              </div>

              <span className="text-[11px] text-[#666159]">
                Keys: Arrows · Z (A) · X (B) · M (Menu) · Wheel (Crank)
              </span>
            </div>
          </section>

          {/* Right Utility Column (5/4 cols on desktop): Display, Studio & Power */}
          <div className="lg:col-span-5 xl:col-span-4">
            <WorkbenchPanel
              activeTab={workbenchTab}
              onChangeTab={setWorkbenchTab}
              settings={settings}
              onUpdateSettings={updateSettings}
              activeBookName={activeBook?.name ?? null}
              parsedBook={parsedBook}
              charsPerPageEstimate={charsPerPageEstimate}
              lastXtcCompressedBytes={lastXtcCompressedBytes}
              isExportingXtc={isExportingXtc}
              exportProgressPct={exportProgressPct}
              importStatus={importStatus}
              onImportFile={(file) => void handleImportFile(file)}
              onExportXtc2={() => void handleExportXtc2()}
              onExportPdb={handleExportPdb}
            />
          </div>
        </div>
      </main>
    </div>
  );
}

export default App;
