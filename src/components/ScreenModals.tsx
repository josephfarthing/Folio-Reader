import React, { useEffect, useRef, useState } from 'react';
import {
  CRANK_MODE_OPTIONS,
  FONT_FAMILIES,
  FONT_SIZES,
  FOOTER_MODE_OPTIONS,
  MARGIN_PRESET_MAP,
  resolveReaderFont,
  SPACING_PRESET_MAP,
  type Bookmark,
  type Chapter,
  type FolioSettings,
  type FontOption,
  type Footnote,
  type JumpOrigin,
  type LibrarySortMode,
  type MarginPreset,
  type NavTab,
  type Scene,
  type SpacingPreset,
} from '../types';
import { isFooterSettingIndex, type BookSearchMatch } from '../lib/folioV11';
import { getSortModeLabel } from '../lib/libraryLogic';
import { FOLIO_VERSION_LABEL } from '../lib/appVersion';
import {
  TUTORIAL_STEPS,
  WIZARD_BOOK_SOURCES,
  WIZARD_TYPOGRAPHY_PRESETS,
  stepTutorial,
  type TutorialStep,
} from '../lib/tutorialSteps';
import { ControlPrompt, FolioColophon, PlaydateButtonGlyph } from './PlaydateButtonIcon';
import {
  formatStorageBytes,
  type LibraryStorageSummary,
} from '../lib/storageManager';
import type { BookEntry } from '../types';

export type ActiveModal =
  | 'none'
  | 'pause'
  | 'nav'
  | 'settings'
  | 'folder-assign'
  | 'storage'
  | 'new-folder'
  | 'library-search'
  | 'tutorial'
  | 'footnote'
  | 'book-end'
  | 'notice';

export interface ScreenModalsProps {
  modal: ActiveModal;
  navTab: NavTab;
  onChangeNavTab: (tab: NavTab) => void;
  scene: Scene;
  bookTitle: string | null;
  progress: number;
  pageNumber: number;
  totalPagesEstimate: number;
  currentChapter: string | null;
  currentChapterIndex: number;
  remainingTimeLabel: string;
  chapters: Chapter[];
  bookmarks: Bookmark[];
  lastJumpOrigin: JumpOrigin | null;
  bookSearchQuery: string;
  bookSearchResults: BookSearchMatch[];
  onBookSearchSubmit: (query: string) => void;
  libraryFilterQuery: string;
  onOpenLibrarySearch: () => void;
  onApplyLibraryFilter: (query: string) => void;
  onClearLibraryFilter: () => void;
  settings: FolioSettings;
  folders: string[];
  currentTabIndex: number;
  libSort: LibrarySortMode;
  hideBuiltInBooks?: boolean;
  libraryBookCount?: number;
  assignTargetBook: string | null;
  assignTargetBookSizeBytes?: number;
  assignTargetBookCanDelete?: boolean;
  assignTargetBookIsBuiltIn?: boolean;
  assignedFolderName: string | null;
  assignTargetBookFinished: boolean;
  assignTargetBookIsEpub: boolean;
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
  onReturnToLibrary: () => void;
  onOpenNav: (tab?: NavTab) => void;
  onOpenSettings: () => void;
  onOpenStore?: () => void;
  onOpenStorage?: () => void;
  onRequestDeleteBook?: (bookName: string, returnToStorageList?: boolean) => void;
  storageSummary?: LibraryStorageSummary;
  storageStatusMsg?: string | null;
  storageConfirmBook?: BookEntry | null;
  storageConfirmSizeBytes?: number;
  storageConfirmChoice?: 0 | 1;
  onSelectStorageConfirmChoice?: (choice: 0 | 1) => void;
  onConfirmDeleteBook?: () => void;
  onCancelDeleteBook?: () => void;
  onOpenTutorial: () => void;
  onCompleteTutorial: (launchChoice?: boolean) => void;
  wizardTypoIdx?: number;
  onSelectWizardTypo?: (idx: number) => void;
  wizardBookSourceIdx?: number;
  onSelectWizardBookSource?: (idx: number) => void;
  onToggleLibSort: () => void;
  onToggleHideBuiltInBooks?: () => void;
  onJumpToIndex: (charIndex: number) => void;
  onDeleteBookmark: (bookmarkIdx: number) => void;
  onUpdateSettings: (patch: Partial<FolioSettings>) => void;
  onAssignFolder: (bookName: string, folderName: string | null) => void;
  onToggleBookFinished: (bookName: string) => void;
  onResetBookProgress: (bookName: string) => void;
  onReindexEpub?: (bookName: string) => void;
  onCreateFolder: (name: string) => void;
  onDeleteCurrentFolder: () => void;
  pageFootnotes?: Footnote[];
  footnoteScrollPx?: number;
  onFootnoteScrollDelta?: (deltaPx: number) => void;
  onFootnoteMaxScrollChange?: (maxScrollPx: number) => void;
  onStepFootnote?: (delta: number) => void;
  activeFont?: FontOption;
  noticeTitle?: string;
  noticeMessage?: string;
  bookEndAuthor?: string | null;
  bookEndAlreadyFinished?: boolean;
  bookEndNextBook?: { book: BookEntry; reason: string } | null;
  onFinishAndReturnToLibrary?: () => void;
  onFinishAndOpenNextBook?: (book: BookEntry) => void;
}

const MARGIN_KEYS: MarginPreset[] = ['compact', 'normal', 'wide'];
const SPACING_KEYS: SpacingPreset[] = ['tight', 'normal', 'relaxed'];
const NAV_VISIBLE_ROWS = 4;
const FOLDER_VISIBLE_ROWS = 5;

const TutorialArt: React.FC<{ id: TutorialStep['id'] }> = ({ id }) => {
  return (
    <div
      className="w-[82px] h-[88px] shrink-0 rounded-[4px] border border-current flex items-center justify-center overflow-hidden"
      aria-hidden="true"
    >
      {id === 'welcome' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <rect x="10" y="16" width="62" height="44" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
          <line x1="41" y1="16" x2="41" y2="60" stroke="currentColor" strokeWidth="2" />
          {[25, 33, 41, 49].map((y) => (
            <g key={y}>
              <line x1="16" y1={y} x2="35" y2={y} stroke="currentColor" strokeWidth="1.5" />
              <line x1="47" y1={y} x2="66" y2={y} stroke="currentColor" strokeWidth="1.5" />
            </g>
          ))}
          <rect x="57" y="12" width="7" height="13" fill="currentColor" />
          <text x="41" y="77" textAnchor="middle" fontSize="11" fontWeight="700" fill="currentColor">
            4Hz
          </text>
        </svg>
      )}
      {id === 'pages' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <circle cx="24" cy="32" r="13" fill="none" stroke="currentColor" strokeWidth="2" />
          <text x="24" y="37" textAnchor="middle" fontSize="13" fontWeight="800" fill="currentColor">
            A
          </text>
          <circle cx="57" cy="32" r="11" fill="none" stroke="currentColor" strokeWidth="2" />
          <circle cx="57" cy="32" r="3" fill="currentColor" />
          <line x1="57" y1="32" x2="69" y2="20" stroke="currentColor" strokeWidth="2.5" />
          <rect x="66" y="15" width="7" height="10" rx="2" fill="currentColor" />
          <line x1="21" y1="60" x2="61" y2="60" stroke="currentColor" strokeWidth="1.5" />
          <polygon points="16,60 23,55 23,65" fill="currentColor" />
          <polygon points="66,60 59,55 59,65" fill="currentColor" />
          <text x="41" y="79" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="currentColor">
            SCROLL
          </text>
        </svg>
      )}
      {id === 'bookmarks' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <rect x="16" y="9" width="50" height="44" rx="3" fill="none" stroke="currentColor" strokeWidth="2" />
          <polygon points="48,9 58,9 58,31 53,26 48,31" fill="currentColor" />
          <line x1="22" y1="21" x2="43" y2="21" stroke="currentColor" strokeWidth="1.5" />
          <line x1="22" y1="29" x2="43" y2="29" stroke="currentColor" strokeWidth="1.5" />
          <line x1="22" y1="37" x2="56" y2="37" stroke="currentColor" strokeWidth="1.5" />
          <rect x="10" y="60" width="62" height="10" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <rect x="12" y="62" width="38" height="6" rx="2" fill="currentColor" />
          <text x="41" y="82" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="currentColor">
            SKIM
          </text>
        </svg>
      )}
      {id === 'ready' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <circle cx="41" cy="36" r="21" fill="none" stroke="currentColor" strokeWidth="2" />
          <polyline points="30,36 38,44 53,27" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <text x="41" y="75" textAnchor="middle" fontSize="10" fontWeight="700" fill="currentColor">
            READY
          </text>
        </svg>
      )}
      {id === 'typography' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <rect x="41" y="2" width="39" height="84" fill="currentColor" />
          <text x="21" y="42" textAnchor="middle" fontSize="22" fontWeight="700" fill="currentColor">
            A
          </text>
          <text
            x="61"
            y="42"
            textAnchor="middle"
            fontSize="22"
            fontWeight="700"
            fill="#B7B5AD"
            className="[.playdate-lcd-inverted_&]:fill-[#1A1918]"
          >
            a
          </text>
          <line x1="10" y1="58" x2="33" y2="58" stroke="currentColor" strokeWidth="1.5" />
          <line x1="10" y1="66" x2="29" y2="66" stroke="currentColor" strokeWidth="1.5" />
          <line x1="49" y1="58" x2="72" y2="58" stroke="#B7B5AD" strokeWidth="1.5" className="[.playdate-lcd-inverted_&]:stroke-[#1A1918]" />
          <line x1="49" y1="66" x2="68" y2="66" stroke="#B7B5AD" strokeWidth="1.5" className="[.playdate-lcd-inverted_&]:stroke-[#1A1918]" />
        </svg>
      )}
      {id === 'books' && (
        <svg viewBox="0 0 82 88" className="w-full h-full">
          <path
            d="M12 22 L12 17 Q12 15 14 15 L36 15 Q38 15 39 17 L41 22 L68 22 Q70 22 70 24 L70 59 Q70 61 68 61 L14 61 Q12 61 12 59 Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <text x="41" y="46" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="currentColor">
            .epub
          </text>
          <text x="41" y="77" textAnchor="middle" fontSize="10" fontWeight="700" fill="currentColor">
            books/
          </text>
        </svg>
      )}
    </div>
  );
};

export const ScreenModals: React.FC<ScreenModalsProps> = ({
  modal,
  navTab,
  onChangeNavTab,
  scene,
  bookTitle,
  progress,
  pageNumber,
  totalPagesEstimate,
  currentChapter,
  currentChapterIndex,
  remainingTimeLabel,
  chapters,
  bookmarks,
  lastJumpOrigin,
  bookSearchQuery,
  bookSearchResults,
  onBookSearchSubmit,
  libraryFilterQuery,
  onOpenLibrarySearch,
  onApplyLibraryFilter,
  onClearLibraryFilter,
  settings,
  folders,
  currentTabIndex,
  libSort,
  hideBuiltInBooks = false,
  libraryBookCount,
  assignTargetBook,
  assignTargetBookSizeBytes = 0,
  assignTargetBookCanDelete = false,
  assignTargetBookIsBuiltIn = false,
  assignedFolderName,
  assignTargetBookFinished,
  assignTargetBookIsEpub,
  selectedIndex,
  onSelectIndex,
  onClose,
  onReturnToLibrary,
  onOpenNav,
  onOpenSettings,
  onOpenStore,
  onOpenStorage,
  onRequestDeleteBook,
  storageSummary,
  storageStatusMsg,
  storageConfirmBook,
  storageConfirmSizeBytes = 0,
  storageConfirmChoice = 0,
  onSelectStorageConfirmChoice,
  onConfirmDeleteBook,
  onCancelDeleteBook,
  onOpenTutorial,
  onCompleteTutorial,
  wizardTypoIdx = 0,
  onSelectWizardTypo,
  wizardBookSourceIdx = 0,
  onSelectWizardBookSource,
  onToggleLibSort,
  onToggleHideBuiltInBooks,
  onJumpToIndex,
  onDeleteBookmark,
  onUpdateSettings,
  onAssignFolder,
  onToggleBookFinished,
  onResetBookProgress,
  onReindexEpub,
  onCreateFolder,
  onDeleteCurrentFolder,
  pageFootnotes = [],
  footnoteScrollPx = 0,
  onFootnoteScrollDelta,
  onFootnoteMaxScrollChange,
  onStepFootnote,
  activeFont,
  noticeTitle = 'Notice',
  noticeMessage = '',
  bookEndAuthor = null,
  bookEndAlreadyFinished = false,
  bookEndNextBook = null,
  onFinishAndReturnToLibrary,
  onFinishAndOpenNextBook,
}) => {
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);
  const [searchDraft, setSearchDraft] = useState(bookSearchQuery);
  const [libSearchDraft, setLibSearchDraft] = useState(libraryFilterQuery);
  const footnoteBodyRef = useRef<HTMLDivElement | null>(null);
  const [footnoteMaxScroll, setFootnoteMaxScroll] = useState<number>(0);
  const [footnoteViewH, setFootnoteViewH] = useState<number>(132);

  useEffect(() => {
    setSearchDraft(bookSearchQuery);
  }, [bookSearchQuery, modal]);

  useEffect(() => {
    if (modal === 'library-search') {
      setLibSearchDraft(libraryFilterQuery);
    }
  }, [libraryFilterQuery, modal]);

  const activeNoteIdx =
    pageFootnotes.length > 0
      ? Math.max(0, Math.min(pageFootnotes.length - 1, selectedIndex))
      : 0;
  const activeNote = pageFootnotes[activeNoteIdx] ?? null;

  useEffect(() => {
    if (modal !== 'footnote') {
      setFootnoteMaxScroll(0);
      onFootnoteMaxScrollChange?.(0);
      return;
    }
    const el = footnoteBodyRef.current;
    if (!el) return;
    const viewH = Math.max(40, el.clientHeight);
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    setFootnoteViewH(viewH);
    setFootnoteMaxScroll(maxScroll);
    onFootnoteMaxScrollChange?.(maxScroll);
    el.scrollTop = Math.max(0, Math.min(maxScroll, footnoteScrollPx));
  }, [
    modal,
    activeNoteIdx,
    activeNote?.text,
    activeFont?.fontFamily,
    activeFont?.fontSizePx,
    activeFont?.fontWeight,
    activeFont?.lineHeightPx,
    settings.spacingPreset,
    footnoteScrollPx,
    onFootnoteMaxScrollChange,
  ]);

  const onFootnoteScrollDeltaRef = useRef(onFootnoteScrollDelta);
  onFootnoteScrollDeltaRef.current = onFootnoteScrollDelta;
  const footnoteMaxScrollLocalRef = useRef(footnoteMaxScroll);
  footnoteMaxScrollLocalRef.current = footnoteMaxScroll;

  useEffect(() => {
    if (modal !== 'footnote') return;
    const el = footnoteBodyRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (footnoteMaxScrollLocalRef.current <= 0) return;
      e.preventDefault();
      e.stopPropagation();
      onFootnoteScrollDeltaRef.current?.(Math.round(e.deltaY * 0.6));
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [modal]);

  if (modal === 'none') return null;

  const modalShellBaseClass =
    'rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_currentColor]';
  const modalShellClass = `${modalShellBaseClass} folio-sheet-enter`;
  const solidBtnClass =
    'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]';
  const hoverInvertBtnClass =
    'hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918]';

  // 1. Playdate System Pause Sleep Card (exact match to source/main.lua pd.gameWillPause)
  if (modal === 'pause') {
    const pct = Math.min(100, Math.max(0, Math.floor(progress * 100)));
    const isCustomFolder =
      scene === 'LIBRARY' && currentTabIndex >= 1 && currentTabIndex <= folders.length;
    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-between px-2.5 py-2.5 bg-[#B7B5AD]/92 [.playdate-lcd-inverted_&]:bg-[#1A1918]/92"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Playdate System Menu"
        data-testid="pause-menu-modal"
      >
        {/* Left: Editorial Sleep Card */}
        <div className={`w-[184px] h-[206px] p-2.5 flex flex-col justify-between ${modalShellClass}`}>
          {scene === 'READER' && bookTitle ? (
            <>
              <div>
                <div className="mb-1 opacity-70">
                  <FolioColophon compact />
                </div>
                <p className="text-[13px] font-bold leading-snug line-clamp-2">{bookTitle}</p>
                <div className="border-b border-current my-1.5" />
                <p className="text-[13px] font-bold font-mono-tabular">
                  {settings.renderMode === 'xtc2'
                    ? `p.${pageNumber}/${totalPagesEstimate} · ${pct}%`
                    : `${pct}% · ${remainingTimeLabel}`}
                </p>
                {currentChapter && (
                  <p className="text-[11.5px] opacity-85 line-clamp-2 mt-1">{currentChapter}</p>
                )}
              </div>
              <div className="pt-1.5 border-t border-current flex items-center justify-between text-[11px] font-semibold font-mono-tabular">
                <span>94% Bat</span>
                <span>4Hz Idle</span>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="flex items-baseline justify-between gap-2">
                  <FolioColophon />
                  {FOLIO_VERSION_LABEL && (
                    <span
                      className="text-[11px] font-semibold font-mono-tabular opacity-75 shrink-0"
                      data-testid="folio-version"
                    >
                      {FOLIO_VERSION_LABEL}
                    </span>
                  )}
                </div>
                <div className="border-b border-current my-2" />
                <p className="text-[12px] opacity-85 leading-relaxed">
                  Minimalist Playdate e-reader.
                  {typeof libraryBookCount === 'number'
                    ? ` ${libraryBookCount} ${libraryBookCount === 1 ? 'book' : 'books'} in library.`
                    : ' Zero idle screen writes.'}
                </p>
              </div>
              <div className="pt-1.5 border-t border-current flex items-center justify-between text-[11px] font-semibold font-mono-tabular">
                <span>94% Bat</span>
                <span>4Hz Idle</span>
              </div>
            </>
          )}
        </div>

        {/* Right: System Menu Actions */}
        <div className={`w-[186px] p-2 flex flex-col gap-1 ${modalShellClass}`}>
          <p className="text-[10.5px] font-bold uppercase tracking-wider px-1 opacity-80">
            Playdate Menu
          </p>
          {scene === 'READER' && (
            <>
              <button
                type="button"
                onClick={onReturnToLibrary}
                className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[13px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
              >
                Library
              </button>
              <button
                type="button"
                onClick={() => onOpenNav('chapters')}
                className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[13px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
              >
                Chapters
              </button>
            </>
          )}
          {isCustomFolder && (
            <button
              type="button"
              onClick={onDeleteCurrentFolder}
              className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
            >
              Del Folder
            </button>
          )}
          {scene === 'LIBRARY' && (
            <>
              {!isCustomFolder &&
                (libraryFilterQuery.trim() ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClearLibraryFilter();
                      onClose();
                    }}
                    data-testid="pause-clear-search-btn"
                    className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
                  >
                    Clear Search
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenLibrarySearch}
                    data-testid="pause-search-btn"
                    className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
                  >
                    Search
                  </button>
                ))}
              <button
                type="button"
                onClick={onToggleLibSort}
                data-testid="lib-sort-toggle"
                className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer flex items-center justify-between`}
              >
                <span>Sort</span>
                <span className="font-mono-tabular">{getSortModeLabel(libSort)}</span>
              </button>
              {onToggleHideBuiltInBooks && (
                <button
                  type="button"
                  onClick={onToggleHideBuiltInBooks}
                  data-testid="lib-hide-builtin-toggle"
                  className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer flex items-center justify-between`}
                >
                  <span>Built-in</span>
                  <span className="font-mono-tabular">{hideBuiltInBooks ? 'Hidden' : 'Shown'}</span>
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
          >
            Typography
          </button>
          <button
            type="button"
            onClick={onClose}
            className={`w-full text-left px-2.5 py-1 rounded-[4px] text-[12.5px] font-bold ${solidBtnClass} cursor-pointer`}
          >
            Resume
          </button>
        </div>
      </div>
    );
  }

  // 2. Bookmarks, Chapters & Search Navigation Modal (3 tabs + jump-back safety)
  if (modal === 'nav') {
    const isXtc = settings.renderMode === 'xtc2';
    type NavRow =
      | { kind: 'jump-back'; origin: JumpOrigin }
      | { kind: 'bookmark'; bm: Bookmark; bmIdx: number }
      | { kind: 'chapter'; ch: Chapter; chIdx: number }
      | { kind: 'search-hit'; hit: BookSearchMatch; hitIdx: number };

    const navRows: NavRow[] = [];
    if (lastJumpOrigin && navTab !== 'search') {
      navRows.push({ kind: 'jump-back', origin: lastJumpOrigin });
    }
    if (navTab === 'bookmarks') {
      bookmarks.forEach((bm, bmIdx) => navRows.push({ kind: 'bookmark', bm, bmIdx }));
    } else if (navTab === 'chapters') {
      chapters.forEach((ch, chIdx) => navRows.push({ kind: 'chapter', ch, chIdx }));
    } else {
      if (lastJumpOrigin && bookSearchResults.length > 0) {
        navRows.push({ kind: 'jump-back', origin: lastJumpOrigin });
      }
      bookSearchResults.forEach((hit, hitIdx) => navRows.push({ kind: 'search-hit', hit, hitIdx }));
    }

    const visibleLimit = navTab === 'search' ? 3 : NAV_VISIBLE_ROWS;
    const clampedSel = Math.max(0, Math.min(Math.max(0, navRows.length - 1), selectedIndex));
    const startIdx = Math.max(
      0,
      Math.min(clampedSel - 1, Math.max(0, navRows.length - visibleLimit))
    );
    const localSel = Math.max(0, clampedSel - startIdx);
    const rowH = navTab === 'search' ? 31 : 32;
    const rowPitch = navTab === 'search' ? 34 : 35;

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Chapters, Bookmarks, and Search"
        data-testid="nav-modal"
      >
        <div className={`w-[368px] h-[216px] p-2.5 flex flex-col justify-between ${modalShellClass}`}>
          <div className="flex items-center justify-between pb-1.5 border-b border-current">
            <div className="flex items-center gap-1" role="tablist" aria-label="Reader navigation">
              <button
                type="button"
                role="tab"
                aria-selected={navTab === 'bookmarks'}
                onClick={() => onChangeNavTab('bookmarks')}
                className={`px-1.5 py-0.5 text-[12px] rounded-[4px] cursor-pointer transition-colors ${
                  navTab === 'bookmarks' ? `${solidBtnClass} font-bold` : 'font-medium opacity-85'
                }`}
              >
                Marks ({bookmarks.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={navTab === 'chapters'}
                onClick={() => onChangeNavTab('chapters')}
                className={`px-1.5 py-0.5 text-[12px] rounded-[4px] cursor-pointer transition-colors ${
                  navTab === 'chapters' ? `${solidBtnClass} font-bold` : 'font-medium opacity-85'
                }`}
              >
                Chapters ({chapters.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={navTab === 'search'}
                onClick={() => onChangeNavTab('search')}
                data-testid="nav-tab-search"
                className={`px-1.5 py-0.5 text-[12px] rounded-[4px] cursor-pointer transition-colors ${
                  navTab === 'search' ? `${solidBtnClass} font-bold` : 'font-medium opacity-85'
                }`}
              >
                Search{bookSearchQuery ? ` (${bookSearchResults.length})` : ''}
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Navigation"
              className="p-0.5 rounded-[3px] inline-flex items-center justify-center cursor-pointer hover:opacity-75"
            >
              <PlaydateButtonGlyph glyph="B" size={11} />
            </button>
          </div>

          {navTab === 'search' && !isXtc && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onBookSearchSubmit(searchDraft);
              }}
              className="flex items-center gap-1.5 pt-1.5 pb-1"
            >
              <label htmlFor="folio-book-search" className="sr-only">
                Search inside book
              </label>
              <input
                id="folio-book-search"
                type="text"
                value={searchDraft}
                onChange={(e) => setSearchDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    onClose();
                  }
                }}
                placeholder="Find word or phrase..."
                data-testid="book-search-input"
                className="flex-1 min-w-0 px-2 py-0.5 text-[12px] font-medium rounded-[3px] border border-current bg-transparent focus:outline-none"
              />
              <button
                type="submit"
                data-testid="book-search-submit"
                className={`px-2 py-0.5 text-[11.5px] font-bold rounded-[3px] ${solidBtnClass} cursor-pointer shrink-0`}
              >
                Find
              </button>
              {bookSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchDraft('');
                    onBookSearchSubmit('');
                  }}
                  aria-label="Clear book search"
                  className="px-1.5 py-0.5 text-[11px] font-bold rounded-[3px] border border-current cursor-pointer shrink-0"
                >
                  ×
                </button>
              )}
            </form>
          )}

          <div className="relative flex-1 overflow-hidden mt-1">
            {navTab === 'search' && isXtc ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-[12.5px] opacity-85 px-4">
                <p className="font-bold">Text search is unavailable in XTC2 bitmap mode.</p>
                <p className="mt-1 text-[11.5px]">Switch to Reflow mode to search full book text.</p>
              </div>
            ) : navRows.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-[13px] opacity-85 px-4">
                {navTab === 'bookmarks' ? (
                  <>
                    <p className="font-bold">No bookmarks yet.</p>
                    <p className="mt-1 text-[12px]">
                      <ControlPrompt text="Hold [B] while reading to mark a page." glyphSize={11} />
                    </p>
                  </>
                ) : navTab === 'chapters' ? (
                  <p className="font-semibold">No chapters indexed in this book.</p>
                ) : bookSearchQuery ? (
                  <>
                    <p className="font-bold">No matches for &ldquo;{bookSearchQuery}&rdquo;</p>
                    <p className="mt-1 text-[11.5px]">Try a shorter word or another spelling.</p>
                  </>
                ) : (
                  <>
                    <p className="font-bold">Search Inside Book</p>
                    <p className="mt-1 text-[11.5px]">Enter a word or phrase above to jump straight to it.</p>
                  </>
                )}
              </div>
            ) : (
              <div className="relative pr-[8px]" data-testid={navTab === 'search' ? 'book-search-results' : undefined}>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-[8px] rounded-[4px] bg-current folio-glide"
                  style={{
                    height: `${rowH}px`,
                    transform: `translateY(${localSel * rowPitch}px)`,
                  }}
                />
                {navRows.slice(startIdx, startIdx + visibleLimit).map((row, localIdx) => {
                  const absIdx = startIdx + localIdx;
                  const isSel = absIdx === clampedSel;

                  if (row.kind === 'jump-back') {
                    return (
                      <button
                        key="jump-back-origin"
                        type="button"
                        style={{ height: `${rowH}px`, marginBottom: '3px' }}
                        onClick={() => {
                          onJumpToIndex(row.origin.charIndex);
                          onClose();
                        }}
                        data-testid="jump-back-row"
                        className={`relative z-10 w-full text-left px-2 text-[12.5px] font-bold truncate cursor-pointer flex items-center ${
                          isSel
                            ? 'text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                            : 'border-b border-current/25'
                        }`}
                      >
                        {row.origin.label}
                      </button>
                    );
                  }

                  if (row.kind === 'bookmark') {
                    return (
                      <div
                        key={`bm-${row.bm.index}-${row.bmIdx}`}
                        style={{ height: `${rowH}px`, marginBottom: '3px' }}
                        className="relative z-10 flex items-center gap-1.5 px-2"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onJumpToIndex(row.bm.index);
                            onClose();
                          }}
                          className={`flex-1 min-w-0 text-left text-[13px] truncate cursor-pointer ${
                            isSel
                              ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                              : 'font-medium'
                          }`}
                        >
                          <span className="font-mono-tabular font-bold mr-1">
                            {Math.round(row.bm.progress * 100)}%
                          </span>
                          · {row.bm.snippet}
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteBookmark(row.bmIdx)}
                          aria-label={`Remove bookmark ${row.bmIdx + 1}`}
                          className={`text-[12px] font-bold px-1 cursor-pointer ${
                            isSel
                              ? 'text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                              : 'opacity-75 hover:opacity-100'
                          }`}
                        >
                          ×
                        </button>
                      </div>
                    );
                  }

                  if (row.kind === 'search-hit') {
                    return (
                      <button
                        key={`hit-${row.hit.charIndex}-${row.hitIdx}`}
                        type="button"
                        style={{ height: `${rowH}px`, marginBottom: '3px' }}
                        onClick={() => {
                          onJumpToIndex(Math.max(0, row.hit.charIndex - 20));
                          onClose();
                        }}
                        data-testid="search-result-row"
                        className={`relative z-10 w-full text-left px-2 text-[12px] truncate cursor-pointer flex items-center gap-1.5 ${
                          isSel
                            ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                            : 'font-medium border-b border-current/20'
                        }`}
                      >
                        <span className="font-mono-tabular font-bold shrink-0">{row.hit.pct}%</span>
                        <span className="truncate">{row.hit.snippet}</span>
                      </button>
                    );
                  }

                  const isCurrent = row.chIdx === currentChapterIndex;
                  return (
                    <button
                      key={`ch-${row.ch.title}-${absIdx}`}
                      type="button"
                      style={{ height: `${rowH}px`, marginBottom: '3px' }}
                      data-current-chapter={isCurrent ? 'true' : undefined}
                      data-selected={isSel ? 'true' : undefined}
                      onClick={() => {
                        onJumpToIndex(row.ch.index);
                        onClose();
                      }}
                      className={`relative z-10 w-full text-left px-2 text-[13px] truncate cursor-pointer flex items-center ${
                        isSel
                          ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                          : isCurrent
                          ? 'font-bold border-b border-current/20'
                          : 'font-medium border-b border-current/20'
                      }`}
                    >
                      {isCurrent ? `• ${row.ch.title}` : row.ch.title}
                    </button>
                  );
                })}

                {navRows.length > visibleLimit && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-0 w-[3px] h-[104px]"
                  >
                    <div className="absolute left-[1px] top-0 bottom-0 w-[1px] bg-current/35" />
                    <div
                      className="absolute left-0 w-[3px] rounded-full bg-current folio-glide"
                      style={{
                        height: `${Math.max(16, Math.floor((visibleLimit / navRows.length) * 104))}px`,
                        transform: `translateY(${Math.floor(
                          (startIdx / Math.max(1, navRows.length - visibleLimit)) *
                            (104 - Math.max(16, Math.floor((visibleLimit / navRows.length) * 104)))
                        )}px)`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="pt-1 border-t border-current text-center text-[11px] font-semibold opacity-85">
            <ControlPrompt text="[A] Jump · [L/R] Tab · [B] Close" glyphSize={11} />
          </div>
        </div>
      </div>
    );
  }

  // 3. Unobstructed Auto-Flipping Live-Preview Typography Bar (56px docked card)
  if (modal === 'settings') {
    const isXtc = settings.renderMode === 'xtc2';
    const currentFamily =
      FONT_FAMILIES.find((f) => f.id === settings.fontFamilyId) ?? FONT_FAMILIES[0];
    const currentSize =
      FONT_SIZES.find((s) => s.id === settings.fontSizeId) ?? FONT_SIZES[2];
    const currentFooter =
      FOOTER_MODE_OPTIONS.find((f) => f.id === settings.footerMode) ?? FOOTER_MODE_OPTIONS[0];

    const stepFooter = (delta: number) => {
      const idx = FOOTER_MODE_OPTIONS.findIndex((f) => f.id === settings.footerMode);
      const next =
        FOOTER_MODE_OPTIONS[(idx + delta + FOOTER_MODE_OPTIONS.length) % FOOTER_MODE_OPTIONS.length];
      onUpdateSettings({ footerMode: next.id });
    };
    const stepFontFamily = (delta: number) => {
      if (isXtc) return;
      const idx = FONT_FAMILIES.findIndex((f) => f.id === settings.fontFamilyId);
      const next = FONT_FAMILIES[(idx + delta + FONT_FAMILIES.length) % FONT_FAMILIES.length];
      onUpdateSettings({ fontFamilyId: next.id });
    };
    const stepFontSize = (delta: number) => {
      if (isXtc) return;
      const idx = FONT_SIZES.findIndex((s) => s.id === settings.fontSizeId);
      const next = FONT_SIZES[(idx + delta + FONT_SIZES.length) % FONT_SIZES.length];
      onUpdateSettings({ fontSizeId: next.id });
    };
    const stepMargin = (delta: number) => {
      if (isXtc) return;
      const idx = MARGIN_KEYS.indexOf(settings.marginPreset);
      onUpdateSettings({
        marginPreset: MARGIN_KEYS[(idx + delta + MARGIN_KEYS.length) % MARGIN_KEYS.length],
      });
    };
    const stepSpacing = (delta: number) => {
      if (isXtc) return;
      const idx = SPACING_KEYS.indexOf(settings.spacingPreset);
      onUpdateSettings({
        spacingPreset: SPACING_KEYS[(idx + delta + SPACING_KEYS.length) % SPACING_KEYS.length],
      });
    };

    const rows = [
      { label: 'Footer HUD', value: currentFooter.label, disabled: false, onStep: stepFooter },
      {
        label: 'HUD Size',
        value: settings.hudLarge ? 'Large' : 'Standard',
        disabled: settings.footerMode === 'hidden',
        onStep: () =>
          settings.footerMode !== 'hidden' && onUpdateSettings({ hudLarge: !settings.hudLarge }),
      },
      {
        label: 'Font Family',
        value: isXtc ? 'Fixed (XTC2)' : currentFamily.name,
        disabled: isXtc,
        onStep: stepFontFamily,
      },
      {
        label: 'Font Size',
        value: isXtc ? 'Fixed (XTC2)' : currentSize.label,
        disabled: isXtc,
        onStep: stepFontSize,
      },
      {
        label: 'Margins',
        value: isXtc ? 'Fixed (XTC2)' : MARGIN_PRESET_MAP[settings.marginPreset].label,
        disabled: isXtc,
        onStep: stepMargin,
      },
      {
        label: 'Line Spacing',
        value: isXtc ? 'Fixed (XTC2)' : SPACING_PRESET_MAP[settings.spacingPreset].label,
        disabled: isXtc,
        onStep: stepSpacing,
      },
      {
        label: 'Hyphenation',
        value: isXtc ? 'Baked (XTC2)' : settings.hyphenationEnabled ? 'On' : 'Off',
        disabled: isXtc,
        onStep: () =>
          !isXtc && onUpdateSettings({ hyphenationEnabled: !settings.hyphenationEnabled }),
      },
      {
        label: 'Guide Dots',
        value: settings.guideDots ? 'On' : 'Off',
        disabled: false,
        onStep: () => onUpdateSettings({ guideDots: !settings.guideDots }),
      },
      {
        label: 'Crank Mode',
        value:
          CRANK_MODE_OPTIONS.find((c) => c.id === settings.crankMode)?.label ?? 'Smooth',
        disabled: false,
        onStep: () =>
          onUpdateSettings({
            crankMode: settings.crankMode === 'smooth' ? 'page' : 'smooth',
          }),
      },
      {
        label: 'Dark Mode',
        value: settings.darkMode ? 'Inverted' : 'Paper',
        disabled: false,
        onStep: () => onUpdateSettings({ darkMode: !settings.darkMode }),
      },
      {
        label: 'Built-in Books',
        value: hideBuiltInBooks ? 'Hidden' : 'Shown',
        disabled: false,
        onStep: () => onToggleHideBuiltInBooks?.(),
      },
    ];

    const clampedSel = Math.max(0, Math.min(rows.length - 1, selectedIndex));
    const activeRow = rows[clampedSel];
    const barIsTop = isFooterSettingIndex(clampedSel);
    const barY = barIsTop ? 6 : 178;
    const sampleMargin = MARGIN_PRESET_MAP[settings.marginPreset];
    const sampleSpacing = SPACING_PRESET_MAP[settings.spacingPreset];
    const sampleFooterText =
      settings.footerMode === 'pct'
        ? '42%'
        : settings.footerMode === 'page-pct'
          ? 'p.84 · 42%'
          : settings.footerMode === 'ch-time'
            ? '42% · 14m in ch.'
            : '42% · 1h 12m left';

    return (
      <div
        className="pointer-events-none absolute inset-0 z-20"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Typography and Display"
        data-testid="settings-modal"
        data-dock-position={barIsTop ? 'top' : 'bottom'}
      >
        {/* In Library, render a live reading sample card in the open space (except on Built-in Books toggle so the shelf previews live) */}
        {scene === 'LIBRARY' && clampedSel !== 10 && (
          <div
            className={`pointer-events-auto absolute left-[14px] w-[372px] h-[136px] flex flex-col justify-between overflow-hidden ${modalShellClass}`}
            style={{ top: barIsTop ? '68px' : '34px' }}
            data-testid="typography-library-sample"
          >
            <div
              className="relative flex-1 overflow-hidden"
              style={{
                paddingLeft: `${Math.max(8, Math.round(sampleMargin.x * 0.75))}px`,
                paddingRight: `${Math.max(8, Math.round(sampleMargin.x * 0.75))}px`,
                paddingTop: '8px',
                fontFamily: activeFont?.fontFamily ?? "'DejaVu Serif', Georgia, serif",
                fontSize: `${activeFont?.fontSizePx ?? 22}px`,
                fontWeight: activeFont?.fontWeight ?? 400,
                lineHeight: `${(activeFont?.lineHeightPx ?? 33) + sampleSpacing.px}px`,
              }}
            >
              {settings.guideDots && (
                <>
                  <span className="absolute left-[6px] top-[12px] w-[2px] h-[2px] bg-current" />
                  <span className="absolute right-[6px] top-[12px] w-[2px] h-[2px] bg-current" />
                </>
              )}
              <p className="m-0">
                It was the best of times, crisp ink on reflective daylight paper — every margin and
                line space updating live.
              </p>
            </div>
            {settings.footerMode !== 'hidden' && (
              <div className="shrink-0 px-2.5 pb-1 pt-0.5 flex flex-col gap-0.5">
                <div
                  className={`flex items-center justify-between font-mono-tabular ${
                    settings.hudLarge ? 'text-[13px] font-bold' : 'text-[10.5px] font-semibold'
                  }`}
                >
                  <span>Chapter 1</span>
                  <span>{sampleFooterText}</span>
                </div>
                <div className="w-[42%] h-[2px] bg-current" />
              </div>
            )}
          </div>
        )}

        {/* Slim 56px Auto-Flipping Docked Control Bar (Zero Blocking Backdrop in Reader) */}
        <div
          className={`pointer-events-auto absolute left-[8px] w-[384px] h-[56px] px-2.5 py-1.5 flex flex-col justify-between transition-[top] duration-150 ease-out ${modalShellBaseClass}`}
          style={{ top: `${barY}px` }}
          data-testid="typography-live-bar"
        >
          <div className="flex items-center justify-between gap-2">
            {/* Setting selector ([U/D]) */}
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={() => onSelectIndex((clampedSel + rows.length - 1) % rows.length)}
                aria-label="Previous typography setting"
                className={`px-1 py-0.5 text-[10px] font-bold rounded-[3px] border border-current leading-none cursor-pointer ${hoverInvertBtnClass}`}
              >
                ▲
              </button>
              <button
                type="button"
                onClick={() => onSelectIndex((clampedSel + 1) % rows.length)}
                aria-label="Next typography setting"
                className={`px-1 py-0.5 text-[10px] font-bold rounded-[3px] border border-current leading-none cursor-pointer ${hoverInvertBtnClass}`}
              >
                ▼
              </button>
              <span
                className="text-[13px] font-bold truncate ml-0.5"
                data-testid="typography-active-label"
              >
                {activeRow.label}
              </span>
            </div>

            {/* Value stepper ([L/R]) */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={activeRow.disabled}
                onClick={() => activeRow.onStep(-1)}
                aria-label={`Previous ${activeRow.label}`}
                className={`px-1.5 py-0.5 text-[11px] font-bold rounded-[3px] border border-current leading-none ${
                  activeRow.disabled ? 'opacity-35 cursor-not-allowed' : `cursor-pointer ${hoverInvertBtnClass}`
                }`}
              >
                ◀
              </button>
              <button
                type="button"
                disabled={activeRow.disabled}
                onClick={() => activeRow.onStep(1)}
                data-testid="typography-active-value"
                className={`px-2 py-0.5 text-[12px] font-bold font-mono-tabular rounded-[3px] leading-none whitespace-nowrap ${
                  activeRow.disabled ? 'opacity-50 cursor-not-allowed border border-current' : `${solidBtnClass} cursor-pointer`
                }`}
              >
                {activeRow.value}
              </button>
              <button
                type="button"
                disabled={activeRow.disabled}
                onClick={() => activeRow.onStep(1)}
                aria-label={`Next ${activeRow.label}`}
                className={`px-1.5 py-0.5 text-[11px] font-bold rounded-[3px] border border-current leading-none ${
                  activeRow.disabled ? 'opacity-35 cursor-not-allowed' : `cursor-pointer ${hoverInvertBtnClass}`
                }`}
              >
                ▶
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Typography"
                className="ml-0.5 p-0.5 rounded-[3px] inline-flex items-center justify-center leading-none cursor-pointer hover:opacity-75"
              >
                <PlaydateButtonGlyph glyph="B" size={11} />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[10.5px] font-semibold opacity-85 border-t border-current/35 pt-0.5">
            <span className="font-mono-tabular">
              {clampedSel + 1}/{rows.length} · {barIsTop ? 'Previewing footer' : 'Live page preview'}
            </span>
            <ControlPrompt text="[U/D] Option · [L/R] Change · [B] Done" glyphSize={11} />
          </div>
        </div>
      </div>
    );
  }

  // 4. Unified Book Options Modal (Mark Finished/Unread, Reset Progress, Re-index EPUB, Shelf Assignment)
  if (modal === 'folder-assign' && assignTargetBook) {
    type BookOptRow =
      | { kind: 'finished'; label: string; testId: string }
      | { kind: 'reset'; label: string; testId: string }
      | { kind: 'reindex'; label: string; testId: string }
      | { kind: 'shelf'; label: string; value: string | null; active: boolean; testId: string }
      | { kind: 'delete'; label: string; testId: string }
      | { kind: 'storage'; label: string; testId: string }
      | { kind: 'toggle-builtin'; label: string; testId: string }
      | { kind: 'store'; label: string; testId: string }
      | { kind: 'tutorial'; label: string; testId: string };

    const options: BookOptRow[] = [
      {
        kind: 'finished',
        label: assignTargetBookFinished ? 'Mark Unread' : 'Mark Finished',
        testId: 'book-opt-finished',
      },
      {
        kind: 'reset',
        label: 'Reset Progress',
        testId: 'book-opt-reset',
      },
      ...(assignTargetBookIsEpub && onReindexEpub
        ? [{ kind: 'reindex' as const, label: 'Re-index EPUB', testId: 'book-opt-reindex' }]
        : []),
      {
        kind: 'shelf',
        label: 'Shelf: None',
        value: null,
        active: !assignedFolderName,
        testId: 'book-opt-shelf-none',
      },
      ...folders.map((folder) => ({
        kind: 'shelf' as const,
        label: `Shelf: ${folder}`,
        value: folder,
        active: assignedFolderName === folder,
        testId: `book-opt-shelf-${folder}`,
      })),
      ...(assignTargetBookCanDelete
        ? [
            {
              kind: 'delete' as const,
              label: `Delete Book (${formatStorageBytes(assignTargetBookSizeBytes)})`,
              testId: 'book-opt-delete',
            },
          ]
        : []),
      {
        kind: 'storage',
        label: 'Storage & Space',
        testId: 'book-opt-storage',
      },
      {
        kind: 'toggle-builtin',
        label: hideBuiltInBooks ? 'Show Built-in Books' : 'Hide Built-in Books',
        testId: 'book-opt-toggle-builtin',
      },
      {
        kind: 'store',
        label: 'Gutenberg Store',
        testId: 'book-opt-store',
      },
      {
        kind: 'tutorial',
        label: 'Setup Wizard',
        testId: 'book-opt-tutorial',
      },
    ];

    const clampedSel = Math.max(0, Math.min(options.length - 1, selectedIndex));
    const startIdx = Math.max(
      0,
      Math.min(clampedSel - 2, Math.max(0, options.length - FOLDER_VISIBLE_ROWS))
    );
    const visibleOpts = options.slice(startIdx, startIdx + FOLDER_VISIBLE_ROWS);
    const localSel = clampedSel - startIdx;
    const rowH = 26;
    const rowPitch = 28;
    const showScroll = options.length > FOLDER_VISIBLE_ROWS;
    const trackH = 138;
    const thumbH = Math.max(18, Math.floor((FOLDER_VISIBLE_ROWS / options.length) * trackH));
    const thumbY = Math.floor(
      (startIdx / Math.max(1, options.length - FOLDER_VISIBLE_ROWS)) * (trackH - thumbH)
    );

    const activateRow = (opt: BookOptRow) => {
      if (opt.kind === 'finished') {
        onToggleBookFinished(assignTargetBook);
        onClose();
      } else if (opt.kind === 'reset') {
        onResetBookProgress(assignTargetBook);
        onClose();
      } else if (opt.kind === 'reindex') {
        onReindexEpub?.(assignTargetBook);
        onClose();
      } else if (opt.kind === 'delete') {
        onRequestDeleteBook?.(assignTargetBook, false);
      } else if (opt.kind === 'storage') {
        onOpenStorage?.();
      } else if (opt.kind === 'toggle-builtin') {
        onToggleHideBuiltInBooks?.();
        onClose();
      } else if (opt.kind === 'store') {
        onClose();
        onOpenStore?.();
      } else if (opt.kind === 'tutorial') {
        onOpenTutorial();
      } else {
        onAssignFolder(assignTargetBook, opt.value);
        onClose();
      }
    };

    const sizeBadge = assignTargetBookSizeBytes > 0
      ? assignTargetBookIsBuiltIn
        ? `Built-in · ${formatStorageBytes(assignTargetBookSizeBytes)}`
        : formatStorageBytes(assignTargetBookSizeBytes)
      : '';

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Book Options"
        data-testid="folder-assign-modal"
      >
        <div className={`w-[336px] h-[214px] px-2.5 py-2 flex flex-col justify-between ${modalShellClass}`}>
          <div className="flex items-center justify-between pb-1 border-b border-current gap-2">
            <span className="text-[13.5px] font-bold truncate">Book Options</span>
            <div className="flex items-center gap-1.5 shrink-0">
              {sizeBadge && (
                <span className="text-[10.5px] font-mono-tabular opacity-85">{sizeBadge}</span>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Book Options"
                className="p-0.5 rounded-[3px] inline-flex items-center justify-center cursor-pointer shrink-0 hover:opacity-75"
              >
                <PlaydateButtonGlyph glyph="B" size={11} />
              </button>
            </div>
          </div>
          <div className={`relative flex-1 mt-1.5 ${showScroll ? 'pr-[8px]' : ''}`}>
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-0 left-0 ${
                showScroll ? 'right-[8px]' : 'right-0'
              } rounded-[4px] bg-current folio-glide`}
              style={{
                height: `${rowH}px`,
                transform: `translateY(${localSel * rowPitch}px)`,
              }}
            />
            {visibleOpts.map((opt, visIdx) => {
              const absIdx = startIdx + visIdx;
              const isSel = absIdx === clampedSel;
              const prefix = opt.kind === 'shelf' ? (opt.active ? '> ' : '  ') : '• ';
              return (
                <button
                  key={`${opt.kind}-${opt.label}`}
                  type="button"
                  data-testid={opt.testId}
                  style={{ height: `${rowH}px`, marginBottom: '2px' }}
                  onClick={() => activateRow(opt)}
                  className={`relative z-10 w-full text-left px-2 rounded-[4px] text-[13px] cursor-pointer flex items-center truncate ${
                    isSel
                      ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                      : 'font-medium'
                  }`}
                >
                  {prefix}
                  {opt.label}
                </button>
              );
            })}
            {showScroll && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 right-0 w-[3px]"
                style={{ height: `${trackH}px` }}
              >
                <div className="absolute left-[1px] top-0 bottom-0 w-[1px] bg-current/35" />
                <div
                  className="absolute left-0 w-[3px] rounded-full bg-current folio-glide"
                  style={{ height: `${thumbH}px`, transform: `translateY(${thumbY}px)` }}
                />
              </div>
            )}
          </div>
          <div className="pt-1 border-t border-current text-center text-[11px] font-semibold opacity-85">
            <ControlPrompt text="[A] Select · [B] Close" glyphSize={11} />
          </div>
        </div>
      </div>
    );
  }

  // 4B. Folio Storage & Book Deletion Modal
  if (modal === 'storage') {
    if (storageConfirmBook) {
      return (
        <div
          className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
          style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
          role="dialog"
          aria-label="Delete Book Confirmation"
          data-testid="delete-book-confirm-modal"
        >
          <div className={`w-[348px] h-[198px] px-3 py-2.5 flex flex-col justify-between ${modalShellClass}`}>
            <div className="text-center pb-1 border-b border-current">
              <span className="text-[13.5px] font-bold">Delete Book?</span>
            </div>
            <div className="text-center px-1">
              <div className="text-[13px] font-bold truncate">{storageConfirmBook.name}</div>
              <div className="text-[10.5px] font-mono-tabular opacity-85 mt-0.5">
                Size: {formatStorageBytes(storageConfirmSizeBytes)}
              </div>
              <div className="text-[10.5px] opacity-85">
                Removes the file, cached index &amp; bookmarks.
              </div>
            </div>
            <div className="flex flex-col gap-1.5 px-4">
              <button
                type="button"
                data-testid="confirm-delete-cancel"
                onClick={() => {
                  onSelectStorageConfirmChoice?.(0);
                  onCancelDeleteBook?.();
                }}
                className={`w-full h-[25px] rounded-[4px] border border-current text-[12.5px] cursor-pointer ${
                  storageConfirmChoice === 0 ? `${solidBtnClass} font-bold` : 'font-medium'
                }`}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-delete-ok"
                onClick={() => {
                  onSelectStorageConfirmChoice?.(1);
                  onConfirmDeleteBook?.();
                }}
                className={`w-full h-[25px] rounded-[4px] border border-current text-[12.5px] cursor-pointer ${
                  storageConfirmChoice === 1 ? `${solidBtnClass} font-bold` : 'font-medium'
                }`}
              >
                Delete Permanently
              </button>
            </div>
            <div className="text-center text-[10.5px] font-semibold opacity-85">
              <ControlPrompt text="[U/D] Choose · [A] Confirm · [B] Cancel" glyphSize={11} />
            </div>
          </div>
        </div>
      );
    }

    const items = storageSummary?.items ?? [];
    const visRows = 4;
    const clampedSel = Math.max(0, Math.min(Math.max(0, items.length - 1), selectedIndex));
    const startIdx = Math.max(
      0,
      Math.min(Math.max(0, clampedSel - 1), Math.max(0, items.length - visRows))
    );
    const visibleItems = items.slice(startIdx, startIdx + visRows);

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Folio Storage"
        data-testid="storage-modal"
      >
        <div className={`w-[368px] h-[216px] px-3 py-2 flex flex-col justify-between ${modalShellClass}`}>
          <div>
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-bold">Folio Storage</span>
              <span className="text-[13px] font-bold font-mono-tabular">
                {formatStorageBytes(storageSummary?.totalBytes ?? 0)}
              </span>
            </div>
            <div className="text-[10.5px] opacity-85 truncate pb-1 border-b border-current">
              {storageStatusMsg ??
                `${storageSummary?.bookCount ?? 0} books (${formatStorageBytes(storageSummary?.booksBytes ?? 0)}) · Cache: ${formatStorageBytes(storageSummary?.cacheBytes ?? 0)}`}
            </div>
          </div>

          <div className="flex-1 py-1 flex flex-col gap-[3px] overflow-hidden">
            {items.length === 0 ? (
              <div className="h-full flex items-center justify-center text-[12px] opacity-80">
                No books stored in Folio.
              </div>
            ) : (
              visibleItems.map((item, visIdx) => {
                const absIdx = startIdx + visIdx;
                const isSel = absIdx === clampedSel;
                const szLabel = item.book.isBuiltIn
                  ? `Built-in · ${formatStorageBytes(item.totalBytes)}`
                  : formatStorageBytes(item.totalBytes);
                return (
                  <button
                    key={item.book.name}
                    type="button"
                    onClick={() => {
                      onSelectIndex(absIdx);
                      onRequestDeleteBook?.(item.book.name, true);
                    }}
                    className={`w-full h-[27px] px-2 rounded-[4px] flex items-center justify-between gap-2 text-left cursor-pointer ${
                      isSel ? `${solidBtnClass} font-bold` : 'font-medium'
                    }`}
                  >
                    <span className="text-[12.5px] truncate">{item.book.name}</span>
                    <span className="text-[10.5px] font-mono-tabular shrink-0 opacity-85">
                      {szLabel}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="pt-1 border-t border-current flex items-center justify-between text-[10.5px] font-semibold opacity-85">
            <ControlPrompt text="[A] Delete · [U/D] Scroll · [B] Close" glyphSize={11} />
            <button
              type="button"
              onClick={onClose}
              className="underline font-bold cursor-pointer ml-1 shrink-0"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 5. New Shelf Keyboard Input Modal
  if (modal === 'new-folder') {
    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = folderNameInput.trim();
      if (!trimmed) {
        setFolderError('Enter a shelf name first.');
        return;
      }
      if (folders.some((f) => f.toLowerCase() === trimmed.toLowerCase())) {
        setFolderError('That shelf already exists.');
        return;
      }
      onCreateFolder(trimmed);
      setFolderNameInput('');
      setFolderError(null);
      onClose();
    };

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-3 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Create New Shelf"
        data-testid="new-folder-modal"
      >
        <form onSubmit={handleSubmit} className={`w-[300px] p-3 flex flex-col gap-2.5 ${modalShellClass}`}>
          <p className="text-[14px] font-bold text-center">New Shelf</p>
          <label htmlFor="folio-folder-name" className="sr-only">
            Shelf name
          </label>
          <input
            id="folio-folder-name"
            type="text"
            maxLength={18}
            autoFocus
            value={folderNameInput}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            onChange={(e) => {
              setFolderNameInput(e.target.value);
              if (folderError) setFolderError(null);
            }}
            placeholder="e.g. Classics, Essays"
            className="w-full px-2.5 py-1.5 text-[13px] font-medium rounded-[4px] border-2 border-current bg-transparent focus:outline-none"
          />
          {folderError && <p className="text-[11.5px] font-bold">{folderError}</p>}
          <div className="flex items-center justify-end gap-2 mt-0.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 text-[12px] font-semibold border border-current rounded-[4px] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className={`px-3.5 py-1 text-[12px] font-bold rounded-[4px] ${solidBtnClass} cursor-pointer`}
            >
              Create
            </button>
          </div>
        </form>
      </div>
    );
  }

  // 5b. Library Search Filter Modal
  if (modal === 'library-search') {
    const handleLibSearchSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      onApplyLibraryFilter(libSearchDraft);
      onClose();
    };

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-3 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Search Library"
        data-testid="library-search-modal"
      >
        <form
          onSubmit={handleLibSearchSubmit}
          className={`w-[308px] p-3 flex flex-col gap-2.5 ${modalShellClass}`}
        >
          <p className="text-[14px] font-bold text-center">Search Library</p>
          <label htmlFor="folio-lib-search" className="sr-only">
            Filter books by title or author
          </label>
          <input
            id="folio-lib-search"
            type="text"
            autoFocus
            value={libSearchDraft}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            onChange={(e) => setLibSearchDraft(e.target.value)}
            placeholder="Title or author..."
            data-testid="library-search-input"
            className="w-full px-2.5 py-1.5 text-[13px] font-medium rounded-[4px] border-2 border-current bg-transparent focus:outline-none"
          />
          <div className="flex items-center justify-end gap-2 mt-0.5">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 text-[12px] font-semibold border border-current rounded-[4px] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="library-search-submit"
              className={`px-3.5 py-1 text-[12px] font-bold rounded-[4px] ${solidBtnClass} cursor-pointer`}
            >
              Filter
            </button>
          </div>
        </form>
      </div>
    );
  }

  // 6. Interactive 6-Step Folio Setup Wizard (1:1 parity with source/main.lua MODAL_TUTORIAL)
  if (modal === 'tutorial') {
    const total = TUTORIAL_STEPS.length;
    const stepIdx = Math.max(0, Math.min(total - 1, selectedIndex));
    const card = TUTORIAL_STEPS[stepIdx];
    const isFirst = stepIdx === 0;
    const isLast = stepIdx === total - 1;

    const safeTypoIdx = Math.max(0, Math.min(WIZARD_TYPOGRAPHY_PRESETS.length - 1, wizardTypoIdx));
    const chosenTypo = WIZARD_TYPOGRAPHY_PRESETS[safeTypoIdx];
    const previewFont = resolveReaderFont(chosenTypo.fontFamilyId, chosenTypo.fontSizeId);

    const safeSourceIdx = Math.max(0, Math.min(WIZARD_BOOK_SOURCES.length - 1, wizardBookSourceIdx));
    const chosenSource = WIZARD_BOOK_SOURCES[safeSourceIdx];

    const handleNext = () => {
      const res = stepTutorial(stepIdx, 1, total);
      if (res.completed) {
        onCompleteTutorial(true);
      } else {
        onSelectIndex(res.nextStep);
      }
    };

    const handleBack = () => {
      const res = stepTutorial(stepIdx, -1, total);
      onSelectIndex(res.nextStep);
    };

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/90 [.playdate-lcd-inverted_&]:bg-[#1A1918]/90"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Folio Setup Wizard"
        data-testid="tutorial-modal"
      >
        <div className={`w-[376px] h-[224px] px-2.5 py-2 flex flex-col justify-between ${modalShellClass}`}>
          {/* Header */}
          <div className="flex items-center justify-between pb-1 border-b border-current shrink-0">
            <span className="text-[13.5px] font-bold truncate pr-2" data-testid="tutorial-title">
              {card.title}
            </span>
            <span className="text-[11px] font-bold font-mono-tabular shrink-0" data-testid="tutorial-step-counter">
              {stepIdx + 1} / {total}
            </span>
          </div>

          {/* Step Body */}
          {card.interactiveKind === 'typography' ? (
            <div className="flex-1 flex flex-col justify-between py-1 gap-1 overflow-hidden" data-testid="wizard-typography-step">
              <div className="grid grid-cols-2 gap-1">
                {WIZARD_TYPOGRAPHY_PRESETS.map((preset, pIdx) => {
                  const active = pIdx === safeTypoIdx;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`wizard-typo-${preset.id}`}
                      onClick={() => onSelectWizardTypo?.(pIdx)}
                      className={`px-2 py-[3px] rounded-[3px] border border-current text-left text-[10.5px] leading-tight flex items-center justify-between gap-1 cursor-pointer ${
                        active ? solidBtnClass : hoverInvertBtnClass
                      }`}
                    >
                      <span className="font-bold truncate">{preset.name}</span>
                      <span className="text-[9px] font-mono-tabular opacity-85 shrink-0">
                        {preset.darkMode ? 'Dark' : 'Light'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Live Typography Specimen Box */}
              <div
                data-testid="wizard-typo-preview"
                className={`flex-1 rounded-[4px] border border-current px-2.5 py-1.5 flex flex-col justify-between overflow-hidden ${
                  chosenTypo.darkMode
                    ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                    : 'bg-[#B7B5AD] text-[#1A1918] [.playdate-lcd-inverted_&]:bg-[#1A1918] [.playdate-lcd-inverted_&]:text-[#B7B5AD]'
                }`}
              >
                <div
                  className="line-clamp-2 overflow-hidden"
                  style={{
                    fontFamily: previewFont.fontFamily,
                    fontSize: `${Math.min(18, Math.max(12, Math.round(previewFont.fontSizePx * 0.78)))}px`,
                    fontWeight: previewFont.fontWeight ?? 400,
                    lineHeight: chosenTypo.spacingPreset === 'relaxed' ? 1.32 : 1.2,
                  }}
                >
                  {chosenTypo.sample}
                </div>
                <div className="text-[9.5px] font-mono-tabular opacity-85 truncate">
                  {chosenTypo.summary}
                </div>
              </div>
            </div>
          ) : card.interactiveKind === 'book-source' ? (
            <div className="flex-1 flex flex-col justify-between py-1 gap-1 overflow-hidden" data-testid="wizard-books-step">
              <div className="flex flex-col gap-[3px]">
                {WIZARD_BOOK_SOURCES.map((src, sIdx) => {
                  const active = sIdx === safeSourceIdx;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      data-testid={`wizard-source-${src.id}`}
                      onClick={() => onSelectWizardBookSource?.(sIdx)}
                      className={`w-full px-2 py-[3px] rounded-[3px] border border-current text-left flex items-center justify-between gap-2 cursor-pointer ${
                        active ? solidBtnClass : hoverInvertBtnClass
                      }`}
                    >
                      <span className="text-[11px] font-bold truncate">{src.label}</span>
                      <span className="text-[9.5px] font-mono-tabular opacity-85 shrink-0">
                        {src.badge}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="px-2 py-[3px] rounded-[3px] border border-current/70 text-[10px] leading-snug truncate">
                {chosenSource.detail}
              </div>
            </div>
          ) : card.interactiveKind === 'summary' ? (
            <div className="flex-1 flex flex-col justify-between py-1 gap-1.5 overflow-hidden" data-testid="wizard-summary-step">
              <div className="rounded-[4px] border border-current p-2 flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="opacity-80">Style</span>
                  <span className="font-bold truncate">{chosenTypo.name} ({chosenTypo.summary})</span>
                </div>
                <div className="border-t border-current/35" />
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="opacity-80">Books</span>
                  <span className="font-bold truncate">{chosenSource.label}</span>
                </div>
              </div>
              <p className="text-[11px] leading-[1.34] font-medium">
                <ControlPrompt text={card.body} glyphSize={11} />
              </p>
              <div className="px-2 py-0.5 rounded-[3px] border border-current text-center text-[10.5px] font-bold font-mono-tabular truncate">
                <ControlPrompt text={`[A] ${chosenSource.launchLabel} · [B] Library · [Left] Back`} glyphSize={11} />
              </div>
            </div>
          ) : (
            <>
              {/* Left 1-Bit Art + Right Copy */}
              <div className="flex items-start gap-2.5 pt-1">
                <TutorialArt id={card.id} />
                <p className="text-[11.5px] leading-[1.36] font-medium flex-1 min-w-0">
                  <ControlPrompt text={card.body} glyphSize={11} />
                </p>
              </div>

              {/* Control Highlight Strip */}
              <div className="px-2 py-0.5 rounded-[3px] border border-current text-center text-[10.5px] font-bold font-mono-tabular truncate">
                <ControlPrompt text={card.controlNote} glyphSize={11} />
              </div>
            </>
          )}

          {/* Step Dots + Action Footer */}
          <div className="flex items-center justify-between pt-1 border-t border-current gap-2 shrink-0">
            <div className="flex items-center gap-1.5">
              {isFirst ? (
                <button
                  type="button"
                  onClick={() => onCompleteTutorial(false)}
                  className={`px-2 py-0.5 rounded-[3px] border border-current text-[11px] font-semibold ${hoverInvertBtnClass} cursor-pointer`}
                >
                  Skip
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleBack}
                  className={`px-2 py-0.5 rounded-[3px] border border-current text-[11px] font-semibold ${hoverInvertBtnClass} cursor-pointer`}
                >
                  Back
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5" aria-label="Setup wizard progress">
              {TUTORIAL_STEPS.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectIndex(i)}
                  aria-label={`Go to step ${i + 1}: ${s.title}`}
                  className={`w-[7px] h-[7px] rounded-full border border-current cursor-pointer ${
                    i === stepIdx ? 'bg-current' : 'bg-transparent'
                  }`}
                />
              ))}
            </div>

            <button
              type="button"
              onClick={handleNext}
              className={`px-2.5 py-0.5 rounded-[3px] text-[11px] font-bold ${solidBtnClass} cursor-pointer whitespace-nowrap`}
              data-testid="tutorial-next-btn"
            >
              {isLast ? chosenSource.launchLabel : 'Next'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 7. Footnote Popover Card (1:1 parity with source/main.lua MODAL_FOOTNOTE)
  if (modal === 'footnote' && activeNote) {
    const totalNotes = pageFootnotes.length;
    const clampedScroll = Math.max(0, Math.min(footnoteMaxScroll, footnoteScrollPx));
    const hasScroll = footnoteMaxScroll > 2;
    const trackH = footnoteViewH;
    const thumbH = hasScroll
      ? Math.max(18, Math.round((trackH / (trackH + footnoteMaxScroll)) * trackH))
      : trackH;
    const thumbY = hasScroll
      ? Math.round((clampedScroll / Math.max(1, footnoteMaxScroll)) * (trackH - thumbH))
      : 0;

    let footerHint = '[A/B] or [Right] Close';
    if (totalNotes > 1 && hasScroll) {
      footerHint = '[L/R] Note · [U/D] Scroll · [B] Close';
    } else if (totalNotes > 1) {
      footerHint = '[L/R] Switch Note · [A/B] Close';
    } else if (hasScroll) {
      footerHint = '[U/D] or [Crank] Scroll · [A/B] Close';
    }

    const spacingPx = (SPACING_PRESET_MAP[settings.spacingPreset] ?? SPACING_PRESET_MAP.normal).px;
    const noteFontSize = activeFont ? activeFont.fontSizePx : 21;
    const noteLineHeight = activeFont ? activeFont.lineHeightPx + spacingPx : 35;

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label={`Footnote ${activeNote.mark}`}
        data-testid="footnote-modal"
      >
        <div className={`w-[368px] h-[214px] px-2.5 py-1.5 flex flex-col justify-between ${modalShellClass}`}>
          {/* Header */}
          <div className="flex items-center justify-between gap-2 pb-1 border-b border-current">
            <span className="text-[13.5px] font-bold truncate" data-testid="footnote-modal-title">
              Footnote {activeNote.mark}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {totalNotes > 1 && (
                <div className="flex items-center gap-1 text-[11px] font-bold font-mono-tabular">
                  <button
                    type="button"
                    onClick={() => onStepFootnote?.(-1)}
                    aria-label="Previous footnote"
                    className={`px-1 py-0.5 rounded-[3px] border border-current leading-none cursor-pointer ${hoverInvertBtnClass}`}
                  >
                    ◀
                  </button>
                  <span data-testid="footnote-counter">
                    {activeNoteIdx + 1}/{totalNotes}
                  </span>
                  <button
                    type="button"
                    onClick={() => onStepFootnote?.(1)}
                    aria-label="Next footnote"
                    className={`px-1 py-0.5 rounded-[3px] border border-current leading-none cursor-pointer ${hoverInvertBtnClass}`}
                  >
                    ▶
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Footnote"
                className="p-0.5 rounded-[3px] inline-flex items-center justify-center leading-none cursor-pointer hover:opacity-75"
              >
                <PlaydateButtonGlyph glyph="B" size={11} />
              </button>
            </div>
          </div>

          {/* Scrollable Footnote Prose Body */}
          <div className="relative flex-1 min-h-0 my-1">
            <div
              ref={footnoteBodyRef}
              className={`h-full overflow-hidden ${hasScroll ? 'pr-[10px]' : ''}`}
              style={{
                fontFamily: activeFont?.fontFamily ?? "'DejaVu Serif', Georgia, serif",
                fontSize: `${noteFontSize}px`,
                fontWeight: activeFont?.fontWeight ?? 400,
                lineHeight: `${noteLineHeight}px`,
              }}
              data-testid="footnote-modal-body"
            >
              <p className="whitespace-pre-wrap break-words">{activeNote.text}</p>
            </div>

            {hasScroll && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 right-0 w-[3px]"
                style={{ height: `${trackH}px` }}
              >
                <div className="absolute left-[1px] top-0 bottom-0 w-[1px] bg-current/35" />
                <div
                  className="absolute left-0 w-[3px] rounded-full bg-current folio-glide"
                  style={{ height: `${thumbH}px`, transform: `translateY(${thumbY}px)` }}
                />
              </div>
            )}
          </div>

          {/* Footer Hint */}
          <div className="pt-1 border-t border-current text-center text-[11px] font-semibold opacity-85">
            <ControlPrompt text={footerHint} glyphSize={11} />
          </div>
        </div>
      </div>
    );
  }

  if (modal === 'notice') {
    return (
      <div
        className="absolute inset-0 z-30 flex items-center justify-center bg-[#B7B5AD]/85 [.playdate-lcd-inverted_&]:bg-[#1A1918]/85 p-5"
        data-testid="notice-modal"
      >
        <div
          className="w-[348px] min-h-[140px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_currentColor] px-4 py-3 flex flex-col justify-between text-center"
          style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        >
          <div className="pb-1.5 border-b border-current text-[14px] font-bold leading-none">
            {noticeTitle || 'Notice'}
          </div>
          <p className="my-2.5 text-[12px] leading-snug whitespace-pre-line">
            {noticeMessage}
          </p>
          <div className="pt-1.5 border-t border-current/40 flex items-center justify-center">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-0.5 rounded-[3px] text-[11px] font-bold cursor-pointer bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]"
            >
              <ControlPrompt text="Press [A] or [B] to dismiss" glyphSize={11} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (modal === 'book-end') {
    const endRows: Array<{
      id: 'finish-library' | 'next-book' | 'keep-reading';
      label: string;
      badge: string;
      onActivate: () => void;
    }> = [
      {
        id: 'finish-library',
        label: bookEndAlreadyFinished ? 'Back to Library' : 'Mark Finished & Library',
        badge: bookEndAlreadyFinished ? 'Finished' : 'Done',
        onActivate: () => {
          onFinishAndReturnToLibrary?.();
        },
      },
    ];
    if (bookEndNextBook) {
      endRows.push({
        id: 'next-book',
        label: `Next: ${bookEndNextBook.book.name}`,
        badge: bookEndNextBook.reason,
        onActivate: () => {
          onFinishAndOpenNextBook?.(bookEndNextBook.book);
        },
      });
    }
    endRows.push({
      id: 'keep-reading',
      label: 'Keep Reading',
      badge: 'Stay',
      onActivate: onClose,
    });

    const safeIdx = Math.max(0, Math.min(endRows.length - 1, selectedIndex));
    const bmCount = bookmarks.length;
    const summaryParts: string[] = [];
    if (bookEndAuthor) summaryParts.push(bookEndAuthor);
    if (bmCount > 0) {
      summaryParts.push(`${bmCount} ${bmCount === 1 ? 'bookmark' : 'bookmarks'}`);
    } else if (bookEndAuthor) {
      summaryParts.push('Final page');
    } else {
      summaryParts.push("You've reached the final page");
    }

    return (
      <div
        className="absolute inset-0 z-30 flex items-center justify-center bg-[#B7B5AD]/85 [.playdate-lcd-inverted_&]:bg-[#1A1918]/85 p-3"
        data-testid="book-end-modal"
      >
        <div
          className="w-[360px] h-[196px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_currentColor] px-3 py-2 flex flex-col justify-between"
          style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
        >
          <div>
            <div className="pb-1 border-b border-current flex items-baseline justify-between gap-2">
              <span className="text-[13px] font-bold leading-none">Book Complete</span>
              <span className="text-[11px] font-mono-tabular font-semibold opacity-85 leading-none">
                100%
              </span>
            </div>
            <div className="pt-1.5 pb-1.5 border-b border-current/70">
              <div className="text-[13px] font-bold leading-tight truncate">
                {bookTitle || 'Book'}
              </div>
              <div className="text-[11px] leading-tight opacity-80 truncate mt-0.5">
                {summaryParts.join(' · ')}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-1 my-auto">
            {endRows.map((row, idx) => {
              const isSel = idx === safeIdx;
              return (
                <button
                  key={row.id}
                  type="button"
                  data-testid={`book-end-row-${row.id}`}
                  onMouseEnter={() => onSelectIndex(idx)}
                  onClick={row.onActivate}
                  className={`w-full h-[25px] px-2 rounded-[4px] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors ${
                    isSel
                      ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918] font-bold'
                      : 'hover:bg-current/10'
                  }`}
                >
                  <span className="text-[12px] leading-none truncate">{row.label}</span>
                  <span className="text-[10px] leading-none shrink-0 opacity-85">
                    {row.badge}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pt-1 border-t border-current/60 text-center text-[10px] font-semibold opacity-85">
            <ControlPrompt text="[A] Select · [U/D] Choose · [B] Stay" glyphSize={10} />
          </div>
        </div>
      </div>
    );
  }

  return null;
};
