import React from 'react';
import {
  DEVICE_HEIGHT,
  DEVICE_WIDTH,
  type BookEntry,
  type BookProgressState,
  type HeaderToolId,
  type LibrarySortMode,
  type ShelfDrillTarget,
  type UnifiedLibraryTab,
} from '../types';
import { formatAuthorSubtitle } from '../lib/calibreMetadata';
import { getSortModeLabel } from '../lib/libraryLogic';
import {
  HEADER_TOOLS,
  UNIFIED_TABS,
  isBookFinished,
  type StoreHubCard,
  type UnifiedLibraryRow,
} from '../lib/folioV11';
import { BookCoverCard } from './BookCoverCard';
import { ControlPrompt, FolioColophon } from './PlaydateButtonIcon';

export interface LibraryScreenProps {
  activeTab: UnifiedLibraryTab;
  shelfDrillTarget: ShelfDrillTarget | null;
  focusZone: 'list' | 'header';
  headerToolIndex: number;
  rows: UnifiedLibraryRow[];
  selectedIndex: number;
  sortMode: LibrarySortMode;
  sortToast?: string | null;
  fastScrollLetter?: string | null;
  filterQuery: string;
  folderMap: Record<string, string>;
  booksState: Record<string, BookProgressState>;
  hideBuiltInBooks?: boolean;
  darkMode: boolean;
  launchingBookName?: string | null;
  onSelectTab: (tab: UnifiedLibraryTab) => void;
  onSelectRow: (index: number) => void;
  onActivateRow: (row: UnifiedLibraryRow) => void;
  onOpenBookOptions: (book: BookEntry) => void;
  onActivateHeaderTool: (tool: HeaderToolId) => void;
  onPopShelfDrill: () => void;
  onClearFilter: () => void;
  onOpenSetupWizard?: () => void;
  onShowBuiltInBooks?: () => void;
}

const PREVIEW_COVER_W = 84;
const PREVIEW_COVER_H = 118;

function HeaderToolIcon({ id }: { id: HeaderToolId }) {
  if (id === 'search') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <circle cx="5" cy="5" r="3.4" stroke="currentColor" strokeWidth="1.5" />
        <line x1="7.8" y1="7.8" x2="10.8" y2="10.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (id === 'sort') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3.5 2V10M3.5 2L1.5 4M3.5 2L5.5 4" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M8.5 10V2M8.5 10L6.5 8M8.5 10L10.5 8" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (id === 'storage') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.2" width="9" height="7.6" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
        <rect x="3" y="6.8" width="6" height="1.6" fill="currentColor" />
        <circle cx="3.6" cy="4.5" r="0.8" fill="currentColor" />
        <line x1="5.3" y1="4.5" x2="9" y2="4.5" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <line x1="1.5" y1="3" x2="10.5" y2="3" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="4.2" cy="3" r="1.4" fill="currentColor" />
      <line x1="1.5" y1="6" x2="10.5" y2="6" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="8" cy="6" r="1.4" fill="currentColor" />
      <line x1="1.5" y1="9" x2="10.5" y2="9" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="5.2" cy="9" r="1.4" fill="currentColor" />
    </svg>
  );
}

function StoreServiceEmblem({ card }: { card: StoreHubCard }) {
  const kind = card.iconKind ?? card.id;
  return (
    <div
      className="flex flex-col items-center justify-between border-[1.5px] border-current rounded-[3px] px-2 py-2.5 shadow-[2px_3px_0_0_currentColor]"
      style={{ width: `${PREVIEW_COVER_W}px`, height: `${PREVIEW_COVER_H}px` }}
    >
      <div className="flex-1 flex items-center justify-center">
        {kind === 'gutenberg' ? (
          <svg width="46" height="30" viewBox="0 0 46 30" fill="none" aria-hidden="true">
            <rect x="3" y="3" width="18" height="24" stroke="currentColor" strokeWidth="1.5" />
            <rect x="25" y="3" width="18" height="24" stroke="currentColor" strokeWidth="1.5" />
            <line x1="7" y1="9" x2="17" y2="9" stroke="currentColor" strokeWidth="1.4" />
            <line x1="7" y1="15" x2="17" y2="15" stroke="currentColor" strokeWidth="1.4" />
            <line x1="7" y1="21" x2="14" y2="21" stroke="currentColor" strokeWidth="1.4" />
            <line x1="29" y1="9" x2="39" y2="9" stroke="currentColor" strokeWidth="1.4" />
            <line x1="29" y1="15" x2="39" y2="15" stroke="currentColor" strokeWidth="1.4" />
            <line x1="29" y1="21" x2="36" y2="21" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        ) : kind === 'standard-ebooks' ? (
          <svg width="46" height="30" viewBox="0 0 46 30" fill="none" aria-hidden="true">
            <rect x="4" y="3" width="38" height="24" stroke="currentColor" strokeWidth="1.5" />
            <polygon points="23,6 35,15 23,24 11,15" stroke="currentColor" strokeWidth="1.5" fill="none" />
            <circle cx="23" cy="15" r="3.4" fill="currentColor" />
          </svg>
        ) : kind === 'calibre' ? (
          <svg width="48" height="30" viewBox="0 0 48 30" fill="none" aria-hidden="true">
            <rect x="3" y="5" width="9" height="21" stroke="currentColor" strokeWidth="1.4" />
            <rect x="14" y="3" width="9" height="23" stroke="currentColor" strokeWidth="1.4" />
            <rect x="25" y="7" width="9" height="19" stroke="currentColor" strokeWidth="1.4" />
            <rect x="5" y="10" width="5" height="2" fill="currentColor" />
            <rect x="16" y="8" width="5" height="2" fill="currentColor" />
            <line x1="37" y1="11" x2="43" y2="11" stroke="currentColor" strokeWidth="1.5" />
            <polygon points="43,8 47,11 43,14" fill="currentColor" />
            <line x1="40" y1="20" x2="46" y2="20" stroke="currentColor" strokeWidth="1.5" />
            <polygon points="40,17 36,20 40,23" fill="currentColor" />
          </svg>
        ) : kind === 'opds' ? (
          <svg width="40" height="30" viewBox="0 0 40 30" fill="none" aria-hidden="true">
            <circle cx="20" cy="15" r="11" stroke="currentColor" strokeWidth="1.5" />
            <line x1="9" y1="15" x2="31" y2="15" stroke="currentColor" strokeWidth="1.4" />
            <line x1="20" y1="4" x2="20" y2="26" stroke="currentColor" strokeWidth="1.4" />
            <rect x="14" y="7" width="12" height="16" rx="6" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        ) : kind === 'add' ? (
          <svg width="40" height="30" viewBox="0 0 40 30" fill="none" aria-hidden="true">
            <rect x="5" y="4" width="30" height="22" rx="3" stroke="currentColor" strokeWidth="1.5" />
            <rect x="18.5" y="8.5" width="3" height="13" fill="currentColor" />
            <rect x="13.5" y="13.5" width="13" height="3" fill="currentColor" />
          </svg>
        ) : (
          <svg width="44" height="30" viewBox="0 0 44 30" fill="none" aria-hidden="true">
            <rect x="4" y="4" width="36" height="22" rx="3" stroke="currentColor" strokeWidth="1.5" />
            <rect x="9" y="16" width="26" height="5" stroke="currentColor" strokeWidth="1.3" />
            <rect x="10.5" y="17.5" width="16" height="2" fill="currentColor" />
            <circle cx="11.5" cy="10.5" r="2" fill="currentColor" />
            <line x1="17" y1="10.5" x2="35" y2="10.5" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        )}
      </div>
      <div className="w-full text-center leading-tight">
        <div className="text-[10px] font-bold truncate">{card.cardLines[0]}</div>
        {card.cardLines[1] && (
          <div className="text-[10px] font-bold truncate">{card.cardLines[1]}</div>
        )}
        <div className="mt-1 pt-0.5 border-t border-current text-[9px] font-mono-tabular opacity-85 truncate">
          {card.badge}
        </div>
      </div>
    </div>
  );
}

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  activeTab,
  shelfDrillTarget,
  focusZone,
  headerToolIndex,
  rows,
  selectedIndex,
  sortMode,
  sortToast = null,
  fastScrollLetter = null,
  filterQuery,
  folderMap,
  booksState,
  hideBuiltInBooks = false,
  darkMode,
  launchingBookName = null,
  onSelectTab,
  onSelectRow,
  onActivateRow,
  onOpenBookOptions,
  onActivateHeaderTool,
  onPopShelfDrill,
  onClearFilter,
  onOpenSetupWizard,
  onShowBuiltInBooks,
}) => {
  const hasFilter = filterQuery.trim().length > 0;
  const hasContextStrip = Boolean(shelfDrillTarget) || (hasFilter && activeTab !== 'stores');
  const visibleRowCount = hasContextStrip ? 4 : 5;
  const rowHeightPx = hasContextStrip ? 40 : 36;
  const rowGapPx = hasContextStrip ? 3 : 2;

  const safeSel = Math.max(0, Math.min(Math.max(0, rows.length - 1), selectedIndex));
  const startIdx = Math.max(
    0,
    Math.min(
      Math.max(0, safeSel - Math.floor(visibleRowCount / 2)),
      Math.max(0, rows.length - visibleRowCount)
    )
  );
  const visibleSlice = rows.slice(startIdx, startIdx + visibleRowCount);
  const focusedRow = rows[safeSel] ?? null;

  const showScrollbar = rows.length > visibleRowCount;
  const trackH = hasContextStrip ? 168 : 186;
  const thumbH = Math.max(16, Math.floor((visibleRowCount / Math.max(1, rows.length)) * trackH));
  const maxScroll = Math.max(1, rows.length - visibleRowCount);
  const thumbY = Math.floor((startIdx / maxScroll) * (trackH - thumbH));

  const getBookStats = (book: BookEntry) => {
    const st = booksState[book.name];
    const pctRatio = Math.max(0, Math.min(1, st?.progress ?? 0));
    const finished = isBookFinished(st);
    const pct = finished ? 100 : Math.floor(pctRatio * 100);
    const started = finished || pct > 0;
    const shelfName = folderMap[book.name] ?? null;
    const extLabel = book.ext.replace('.', '').toUpperCase();
    const statusShort = finished ? 'Done' : started ? `${pct}%` : extLabel;
    const authorSub = formatAuthorSubtitle(book.author, book.series, book.seriesIndex);
    return { pctRatio, finished, pct, started, shelfName, extLabel, statusShort, authorSub };
  };

  let footerHint: string;
  if (sortToast) {
    footerHint = sortToast;
  } else if (focusZone === 'header') {
    const activeTool = HEADER_TOOLS[headerToolIndex] ?? HEADER_TOOLS[0];
    footerHint = `[L/R] Tool · [A] ${activeTool.label} · [D/B] List`;
  } else if (shelfDrillTarget) {
    footerHint = '[A] Read · Hold [A] Options · [B] Shelves';
  } else if (hasFilter) {
    footerHint = '[A] Open · [B] Clear Search · [L/R] Tabs';
  } else if (focusedRow?.kind === 'book') {
    footerHint = '[A] Read · Hold [A] Options · [L/R] Tabs';
  } else if (focusedRow?.kind === 'shelf') {
    footerHint = '[A] Open Shelf · [L/R] Tabs · [U] Tools';
  } else if (focusedRow?.kind === 'newShelf') {
    footerHint = '[A] Create Shelf · [L/R] Tabs';
  } else if (focusedRow?.kind === 'store') {
    footerHint = '[A] Open · [L/R] Tabs · [U] Tools';
  } else {
    footerHint = '[L/R] Tabs · [U] Tools';
  }

  return (
    <div
      className="relative w-full h-full overflow-hidden flex flex-col justify-between select-none"
      style={{
        width: `${DEVICE_WIDTH}px`,
        height: `${DEVICE_HEIGHT}px`,
        fontFamily: "'PT Sans', system-ui, sans-serif",
      }}
      data-testid="folio-library"
      data-unified-tab={activeTab}
      data-focus-zone={focusZone}
    >
      {/* Top Kobo-style Navigation Bar + Compact Header Utility Icons (24px) */}
      <div
        className="h-[24px] px-1.5 border-b border-current flex items-center justify-between gap-1 shrink-0"
        data-testid="library-top-bar"
      >
        <div className="flex items-center gap-0.5 min-w-0">
          {UNIFIED_TABS.map((t) => {
            const isActive = t.id === activeTab;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`unified-tab-${t.id}`}
                onClick={() => onSelectTab(t.id)}
                className={`px-1.5 h-[18px] rounded-[3px] text-[11px] leading-none whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918] font-bold'
                    : 'font-normal opacity-80 hover:opacity-100'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Compact Utility Icon Strip: Search · Sort · Storage · Settings */}
        <div
          className="flex items-center gap-0.5 shrink-0"
          data-testid="library-header-tools"
        >
          {HEADER_TOOLS.map((tool, i) => {
            const isFocused = focusZone === 'header' && headerToolIndex === i;
            const isSearchActive = tool.id === 'search' && hasFilter;
            const inverted = isFocused || isSearchActive;
            const tooltip =
              tool.id === 'sort'
                ? `Sort: ${getSortModeLabel(sortMode)} (click to cycle)`
                : tool.label;
            return (
              <button
                key={tool.id}
                type="button"
                title={tooltip}
                aria-label={tooltip}
                data-testid={`header-tool-${tool.id}`}
                onClick={() => onActivateHeaderTool(tool.id)}
                className={`w-[20px] h-[18px] rounded-[3px] flex items-center justify-center cursor-pointer transition-colors ${
                  inverted
                    ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                    : 'opacity-80 hover:opacity-100'
                }`}
              >
                <HeaderToolIcon id={tool.id} />
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Asymmetric Split-Pane Stage (196px) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Pane (132px): Live 1-bit Cover / Shelf Stack / Service Preview */}
        <div
          className="w-[132px] shrink-0 border-r border-current px-2 py-2 flex flex-col items-center justify-between overflow-hidden"
          data-testid="library-preview-pane"
        >
          {focusedRow?.kind === 'book' ? (
            (() => {
              const b = focusedRow.book;
              const stats = getBookStats(b);
              const isLaunching = launchingBookName === b.name;
              return (
                <>
                  <div className="pt-0.5">
                    <BookCoverCard
                      title={b.name}
                      author={b.author}
                      cover={b.cover}
                      width={PREVIEW_COVER_W}
                      height={PREVIEW_COVER_H}
                      isSelected={focusZone === 'list'}
                      isActiveRow={true}
                      isLaunching={isLaunching}
                      progress={stats.pctRatio}
                      isStarted={stats.started}
                      isFinished={stats.finished}
                      darkMode={darkMode}
                      onClick={() => onActivateRow(focusedRow)}
                    />
                  </div>
                  <div className="w-full px-1 flex flex-col items-center gap-1">
                    {stats.started && (
                      <div className="w-full h-[4px] border border-current rounded-[1px] overflow-hidden">
                        <div
                          className="h-full bg-current"
                          style={{ width: `${Math.max(4, Math.round(stats.pctRatio * 100))}%` }}
                        />
                      </div>
                    )}
                    <div className="w-full text-center text-[10px] leading-tight font-mono-tabular truncate">
                      {stats.finished
                        ? 'Finished · 100%'
                        : stats.started
                          ? `${stats.pct}% · Reading`
                          : `Unread · ${stats.extLabel}`}
                    </div>
                    <div className="w-full text-center text-[9.5px] leading-tight opacity-75 truncate">
                      {stats.shelfName
                        ? stats.shelfName
                        : focusedRow.sectionTag === 'reading'
                          ? 'Continue Reading'
                          : focusedRow.sectionTag === 'recent'
                            ? 'Recently Added'
                            : b.author || 'Folio Library'}
                    </div>
                  </div>
                </>
              );
            })()
          ) : focusedRow?.kind === 'shelf' ? (
            (() => {
              const previewBooks = focusedRow.books.slice(0, 3);
              return (
                <>
                  <div className="relative w-[104px] h-[118px] flex items-center justify-center pt-1">
                    {previewBooks.length > 0 ? (
                      previewBooks.map((pb, idx) => {
                        const offset = (previewBooks.length - 1 - idx) * 10;
                        const topOff = idx * 6;
                        return (
                          <div
                            key={pb.name}
                            className="absolute"
                            style={{
                              left: `${12 + offset}px`,
                              top: `${12 + topOff}px`,
                              zIndex: previewBooks.length - idx,
                            }}
                          >
                            <BookCoverCard
                              title={pb.name}
                              author={pb.author}
                              cover={pb.cover}
                              width={60}
                              height={84}
                              isSelected={idx === 0}
                              isActiveRow={true}
                              isStarted={false}
                              isFinished={false}
                              darkMode={darkMode}
                              onClick={() => onActivateRow(focusedRow)}
                            />
                          </div>
                        );
                      })
                    ) : (
                      <div className="w-[84px] h-[112px] border-[1.5px] border-current rounded-[3px] flex flex-col items-center justify-center gap-1.5 opacity-80">
                        <svg width="28" height="22" viewBox="0 0 28 22" fill="none" aria-hidden="true">
                          <path d="M2 5.5C2 4.4 2.9 3.5 4 3.5H10.5L12.8 6H24C25.1 6 26 6.9 26 8V18C26 19.1 25.1 20 24 20H4C2.9 20 2 19.1 2 18V5.5Z" stroke="currentColor" strokeWidth="1.6" />
                        </svg>
                        <span className="text-[10px] font-bold">Empty</span>
                      </div>
                    )}
                  </div>
                  <div className="w-full px-1 text-center">
                    <div className="text-[11px] font-bold leading-tight truncate">
                      {focusedRow.target.label}
                    </div>
                    <div className="text-[10px] font-mono-tabular leading-tight mt-0.5 opacity-85 truncate">
                      {focusedRow.totalCount} {focusedRow.totalCount === 1 ? 'book' : 'books'}
                    </div>
                    <div className="text-[9.5px] leading-tight opacity-75 truncate">
                      {focusedRow.finishedCount > 0
                        ? `${focusedRow.finishedCount} finished`
                        : focusedRow.target.kind === 'smart'
                          ? 'Smart collection'
                          : 'Custom shelf'}
                    </div>
                  </div>
                </>
              );
            })()
          ) : focusedRow?.kind === 'newShelf' ? (
            <>
              <button
                type="button"
                onClick={() => onActivateRow(focusedRow)}
                className="w-[84px] h-[118px] mt-0.5 border-[1.5px] border-dashed border-current rounded-[3px] flex flex-col items-center justify-center gap-1 cursor-pointer"
              >
                <span className="text-[28px] leading-none font-bold">+</span>
                <span className="text-[10.5px] font-bold">New Shelf</span>
              </button>
              <div className="w-full px-1 text-center text-[9.5px] leading-snug opacity-80">
                Group books into custom collections.
              </div>
            </>
          ) : focusedRow?.kind === 'store' ? (
            <>
              <div className="pt-0.5">
                <StoreServiceEmblem card={focusedRow.card} />
              </div>
              <div className="w-full px-0.5 text-center text-[9.5px] leading-snug opacity-85 line-clamp-3">
                {focusedRow.card.subtitle}
              </div>
            </>
          ) : (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-center px-1">
              <FolioColophon />
              <div className="text-[10px] leading-snug opacity-80">
                {hasFilter
                  ? 'No matching books.'
                  : activeTab === 'home'
                    ? 'Ready to read.'
                    : 'No books here yet.'}
              </div>
            </div>
          )}
        </div>

        {/* Right Pane (268px): Optional Context Strip + Fast 5-Row Scrollable List */}
        <div
          className="flex-1 min-w-0 flex flex-col overflow-hidden relative"
          data-testid="library-list-pane"
        >
          {/* Context Strip (Shelf Breadcrumb or Active Search Filter) */}
          {hasContextStrip && (
            <div
              className="h-[18px] px-2 border-b border-current flex items-center justify-between gap-2 text-[10px] leading-none shrink-0"
              data-testid="library-context-strip"
            >
              {shelfDrillTarget ? (
                <>
                  <button
                    type="button"
                    onClick={onPopShelfDrill}
                    className="font-bold truncate cursor-pointer hover:underline"
                    data-testid="shelf-breadcrumb-back"
                  >
                    ← Shelves / {shelfDrillTarget.label}
                  </button>
                  <span className="font-mono-tabular opacity-80 shrink-0">
                    {hasFilter ? `"${filterQuery.trim()}"` : `${rows.length}`}
                  </span>
                </>
              ) : (
                <>
                  <span className="truncate font-bold">
                    Search: &ldquo;{filterQuery.trim()}&rdquo; ({rows.length})
                  </span>
                  <button
                    type="button"
                    onClick={onClearFilter}
                    className="shrink-0 underline font-bold cursor-pointer"
                    data-testid="clear-search-btn"
                  >
                    Clear
                  </button>
                </>
              )}
            </div>
          )}

          {/* List Body */}
          {rows.length === 0 ? (
            <div
              className="flex-1 px-4 flex flex-col items-center justify-center text-center gap-2"
              data-testid="library-empty-state"
            >
              <div className="text-[12.5px] font-bold">
                {hasFilter
                  ? `No books match "${filterQuery.trim()}"`
                  : shelfDrillTarget
                    ? `${shelfDrillTarget.label} is empty`
                    : hideBuiltInBooks
                      ? 'All built-in books are hidden'
                      : 'Your library is empty'}
              </div>
              <div className="text-[10.5px] opacity-80 leading-snug">
                {hasFilter
                  ? 'Press B to clear your search filter.'
                  : shelfDrillTarget
                    ? 'Hold A on any book in Library to add it to a shelf.'
                    : 'Download classics in Get Books or drop EPUB, PDB, or TXT files in books/.'}
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                {hasFilter ? (
                  <button
                    type="button"
                    onClick={onClearFilter}
                    className="px-2.5 py-0.5 border border-current rounded-[3px] text-[10.5px] font-bold cursor-pointer"
                  >
                    Clear Search
                  </button>
                ) : shelfDrillTarget ? (
                  <button
                    type="button"
                    onClick={onPopShelfDrill}
                    className="px-2.5 py-0.5 border border-current rounded-[3px] text-[10.5px] font-bold cursor-pointer"
                  >
                    Back to Shelves
                  </button>
                ) : hideBuiltInBooks && onShowBuiltInBooks ? (
                  <button
                    type="button"
                    onClick={onShowBuiltInBooks}
                    className="px-2.5 py-0.5 border border-current rounded-[3px] text-[10.5px] font-bold cursor-pointer"
                  >
                    Show Built-in Books
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => onSelectTab('stores')}
                      className="px-2.5 py-0.5 border border-current rounded-[3px] text-[10.5px] font-bold cursor-pointer"
                    >
                      Get Books
                    </button>
                    {onOpenSetupWizard && (
                      <button
                        type="button"
                        onClick={onOpenSetupWizard}
                        className="px-2.5 py-0.5 border border-current rounded-[3px] text-[10.5px] cursor-pointer"
                      >
                        Setup Wizard
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div
              className="flex-1 px-1.5 py-1 flex flex-col overflow-hidden"
              style={{ gap: `${rowGapPx}px`, paddingRight: showScrollbar ? '10px' : '6px' }}
            >
              {visibleSlice.map((row, visIdx) => {
                const absIdx = startIdx + visIdx;
                const isSel = focusZone === 'list' && absIdx === safeSel;
                return (
                  <button
                    key={row.key}
                    type="button"
                    data-testid={`library-row-${absIdx}`}
                    data-row-kind={row.kind}
                    onClick={() => {
                      if (absIdx === safeSel && focusZone === 'list') {
                        onActivateRow(row);
                      } else {
                        onSelectRow(absIdx);
                      }
                    }}
                    onDoubleClick={() => onActivateRow(row)}
                    onContextMenu={(e) => {
                      if (row.kind === 'book') {
                        e.preventDefault();
                        onSelectRow(absIdx);
                        onOpenBookOptions(row.book);
                      }
                    }}
                    style={{ height: `${rowHeightPx}px` }}
                    className={`w-full px-2 rounded-[4px] text-left flex flex-col justify-center shrink-0 cursor-pointer transition-colors ${
                      isSel
                        ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                        : ''
                    }`}
                  >
                    {row.kind === 'book' ? (
                      (() => {
                        const stats = getBookStats(row.book);
                        const secondary = stats.authorSub
                          || (row.sectionTag === 'reading'
                            ? 'Continue Reading'
                            : row.sectionTag === 'recent'
                              ? 'Recently Added'
                              : stats.extLabel);
                        return (
                          <>
                            <div className="flex items-baseline justify-between gap-2 w-full min-w-0">
                              <span
                                className={`text-[12px] leading-tight truncate ${
                                  isSel ? 'font-bold' : 'font-semibold'
                                }`}
                              >
                                {row.book.name}
                              </span>
                              <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                                {stats.statusShort}
                              </span>
                            </div>
                            <div className="text-[10px] leading-tight truncate opacity-80 mt-[1px]">
                              {secondary}
                            </div>
                          </>
                        );
                      })()
                    ) : row.kind === 'shelf' ? (
                      <>
                        <div className="flex items-baseline justify-between gap-2 w-full min-w-0">
                          <span
                            className={`text-[12px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {row.target.label}
                          </span>
                          <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                            {row.totalCount} &gt;
                          </span>
                        </div>
                        <div className="text-[10px] leading-tight truncate opacity-80 mt-[1px]">
                          {row.totalCount === 0
                            ? 'No books yet'
                            : row.books
                                .slice(0, 2)
                                .map((b) => b.name)
                                .join(' · ')}
                        </div>
                      </>
                    ) : row.kind === 'newShelf' ? (
                      <>
                        <div className="flex items-baseline justify-between gap-2 w-full min-w-0">
                          <span
                            className={`text-[12px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {row.label}
                          </span>
                        </div>
                        <div className="text-[10px] leading-tight truncate opacity-80 mt-[1px]">
                          Organise books into custom shelves
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex items-baseline justify-between gap-2 w-full min-w-0">
                          <span
                            className={`text-[12px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {row.card.title}
                          </span>
                          <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                            {row.card.badge}
                          </span>
                        </div>
                        <div className="text-[10px] leading-tight truncate opacity-80 mt-[1px]">
                          {row.card.subtitle}
                        </div>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Crisp 3px Right Scrollbar */}
          {showScrollbar && (
            <div
              className="absolute right-[3px] w-[3px]"
              style={{ top: hasContextStrip ? '22px' : '5px', height: `${trackH}px` }}
              aria-hidden="true"
            >
              <div className="w-[1px] h-full mx-auto bg-current opacity-35" />
              <div
                className="absolute left-0 w-[3px] rounded-[1px] bg-current"
                style={{ top: `${thumbY}px`, height: `${thumbH}px` }}
              />
            </div>
          )}

          {/* Fast-Scroll Letter Badge (A–Z / #) */}
          {fastScrollLetter && (
            <div
              className="pointer-events-none absolute right-[11px] top-1/2 -translate-y-1/2 z-20 w-[28px] h-[28px] rounded-[5px] border-2 border-[#B7B5AD] [.playdate-lcd-inverted_&]:border-[#1A1918] bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918] shadow-[1px_1px_0_currentColor] flex items-center justify-center text-[15px] font-bold leading-none"
              data-testid="fast-scroll-letter-badge"
              aria-hidden="true"
            >
              {fastScrollLetter}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Hardware Control Strip (20px) */}
      <div
        className="h-[20px] px-2 border-t border-current flex items-center justify-between gap-2 text-[10px] leading-none shrink-0"
        data-testid="library-footer"
      >
        <div className="min-w-0 truncate">
          <ControlPrompt text={footerHint} />
        </div>
        <div className="font-mono-tabular opacity-80 shrink-0">
          {rows.length > 0 ? `${safeSel + 1} / ${rows.length}` : getSortModeLabel(sortMode)}
        </div>
      </div>
    </div>
  );
};
