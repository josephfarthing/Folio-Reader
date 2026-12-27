import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  DEVICE_HEIGHT,
  DEVICE_WIDTH,
  type BookEntry,
  type BookProgressState,
  type LibraryViewMode,
} from '../types';
import { MAX_CUSTOM_FOLDERS, TAB_ALL_BOOKS, TAB_READING } from '../lib/libraryLogic';
import { formatAuthorSubtitle } from '../lib/calibreMetadata';
import {
  buildListTabs,
  computeShelfScrollX,
  getShelfRowItemCount,
  HOME_STORE_HUB_CARDS,
  TAB_STORES_HUB,
  type LibraryShelfRow,
  type StoreHubCard,
} from '../lib/folioV11';
import { BookCoverCard, SHELF_COVER_H, SHELF_COVER_W } from './BookCoverCard';
import { ControlPrompt, FolioColophon, PlaydateButtonGlyph } from './PlaydateButtonIcon';

export interface LibraryScreenProps {
  books: BookEntry[];
  shelfRows: LibraryShelfRow[];
  storeHubCards?: StoreHubCard[];
  activeShelfRowIndex: number;
  shelfBookIndices: Record<number, number>;
  highlightedIndex: number;
  currentTabIndex: number;
  folders: string[];
  folderMap: Record<string, string>;
  booksState: Record<string, BookProgressState>;
  viewMode: LibraryViewMode;
  filterQuery: string;
  hideBuiltInBooks?: boolean;
  darkMode: boolean;
  launchingBookName?: string | null;
  onSelectTab: (tabIdx: number) => void;
  onHighlightBook: (idx: number) => void;
  onSelectShelfBook: (rowIdx: number, bookIdx: number) => void;
  onSelectShelfRow: (rowIdx: number) => void;
  onOpenBook: (book: BookEntry) => void;
  onOpenViewAll?: (targetTabIdx: number) => void;
  onActivateStoreCard?: (card: StoreHubCard) => void;
  onAssignFolderForBook: (book: BookEntry) => void;
  onRequestNewFolder: () => void;
  onToggleViewMode: () => void;
  onClearFilter: () => void;
  onShowBuiltInBooks?: () => void;
}

const LIB_VISIBLE_ROWS = 4;
const ROW_H = 40;
const ROW_PITCH = 44;

// Uniform-height stacked bookshelf row geometry (400x240 LCD)
const SHELF_CARD_GAP = 12;
const SHELF_PAD_X = 16;
const SHELF_ROW_PITCH_Y = 132;

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  books,
  shelfRows,
  storeHubCards = HOME_STORE_HUB_CARDS,
  activeShelfRowIndex,
  shelfBookIndices,
  highlightedIndex,
  currentTabIndex,
  folders,
  folderMap,
  booksState,
  viewMode,
  filterQuery,
  hideBuiltInBooks = false,
  darkMode,
  launchingBookName = null,
  onSelectTab,
  onHighlightBook,
  onSelectShelfBook,
  onSelectShelfRow,
  onOpenBook,
  onOpenViewAll,
  onActivateStoreCard,
  onAssignFolderForBook,
  onRequestNewFolder,
  onToggleViewMode,
  onClearFilter,
  onShowBuiltInBooks,
}) => {
  const isStoresHubTab = currentTabIndex === TAB_STORES_HUB;
  const isNewFolderTab =
    currentTabIndex === folders.length + 1 && folders.length < MAX_CUSTOM_FOLDERS;
  const hasFilter = filterQuery.trim().length > 0;
  const isShelfMode = viewMode !== 'list';

  const tabs = buildListTabs(folders);

  // Gliding shelf tab highlight measurement (Compact List mode)
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const tabBtnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const [tabPill, setTabPill] = useState<{ x: number; w: number; ready: boolean }>({
    x: 8,
    w: 76,
    ready: false,
  });

  useLayoutEffect(() => {
    if (isShelfMode) return;
    const measure = () => {
      const btn = tabBtnRefs.current[currentTabIndex];
      const bar = tabBarRef.current;
      if (!btn || !bar) return;
      if (btn.offsetLeft + btn.offsetWidth > bar.scrollLeft + bar.clientWidth - 6) {
        bar.scrollLeft = btn.offsetLeft + btn.offsetWidth - bar.clientWidth + 8;
      } else if (btn.offsetLeft < bar.scrollLeft + 6) {
        bar.scrollLeft = Math.max(0, btn.offsetLeft - 8);
      }
      setTabPill({ x: btn.offsetLeft, w: btn.offsetWidth, ready: true });
    };
    measure();
    let active = true;
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (active) measure();
      });
    }
    const btn = tabBtnRefs.current[currentTabIndex];
    const ro =
      typeof ResizeObserver !== 'undefined' && btn
        ? new ResizeObserver(() => {
            if (active) measure();
          })
        : null;
    if (ro && btn) ro.observe(btn);
    return () => {
      active = false;
      ro?.disconnect();
    };
  }, [currentTabIndex, folders.length, isShelfMode]);

  const safeSelIdx = Math.max(0, Math.min(Math.max(0, books.length - 1), highlightedIndex));
  const safeShelfRowIdx = Math.max(
    0,
    Math.min(Math.max(0, shelfRows.length - 1), activeShelfRowIndex)
  );
  const activeShelfRow = shelfRows[safeShelfRowIdx] ?? null;
  const activeShelfBooks = activeShelfRow?.books ?? [];
  const activeShelfItemCount = getShelfRowItemCount(activeShelfRow);
  const activeShelfItemIdx = Math.max(
    0,
    Math.min(Math.max(0, activeShelfItemCount - 1), highlightedIndex)
  );
  const isViewAllFocused = Boolean(
    activeShelfRow &&
      activeShelfRow.hasViewAll &&
      activeShelfItemIdx === activeShelfBooks.length
  );
  const activeStoreCards = activeShelfRow?.storeCards ?? [];
  const selectedStoreCard = activeShelfRow?.isStoreHub
    ? activeStoreCards[Math.min(Math.max(0, activeStoreCards.length - 1), activeShelfItemIdx)] ?? null
    : null;
  const selectedShelfBook =
    !activeShelfRow?.isStoreHub && !isViewAllFocused
      ? activeShelfBooks[activeShelfItemIdx] ?? null
      : null;

  // 4-row scrolling window for Compact List mode (books or Stores & Sync hub)
  const listItemTotal = isStoresHubTab ? storeHubCards.length : books.length;
  const safeListSelIdx = Math.max(0, Math.min(Math.max(0, listItemTotal - 1), highlightedIndex));
  const startIdx = Math.max(
    0,
    Math.min(safeListSelIdx - 1, Math.max(0, listItemTotal - LIB_VISIBLE_ROWS))
  );
  const visibleSlice = books.slice(startIdx, startIdx + LIB_VISIBLE_ROWS);
  const visibleStoreCards = storeHubCards.slice(startIdx, startIdx + LIB_VISIBLE_ROWS);
  const localSelectedIdx = Math.max(
    0,
    Math.min(
      Math.max(0, (isStoresHubTab ? visibleStoreCards.length : visibleSlice.length) - 1),
      safeListSelIdx - startIdx
    )
  );

  const showFilterBanner = hasFilter && (isShelfMode || !isStoresHubTab);
  const listRowH = showFilterBanner ? 36 : ROW_H;
  const listRowPitch = showFilterBanner ? 40 : ROW_PITCH;
  const showScrollbar = !isShelfMode && listItemTotal > LIB_VISIBLE_ROWS && !isNewFolderTab;
  const trackH = showFilterBanner ? 154 : 170;
  const thumbH = Math.max(18, Math.floor((LIB_VISIBLE_ROWS / Math.max(1, listItemTotal)) * trackH));
  const maxScroll = Math.max(1, listItemTotal - LIB_VISIBLE_ROWS);
  const thumbY = Math.floor((startIdx / maxScroll) * (trackH - thumbH));

  const getBookMeta = (book: BookEntry, tabIdxForContext: number) => {
    const bookState = booksState[book.name];
    const pctRatio = Math.max(0, Math.min(1, bookState?.progress ?? 0));
    const isFinished = Boolean(bookState?.finished) || pctRatio >= 0.995;
    const pct = isFinished ? 100 : Math.floor(pctRatio * 100);
    const hasProgress = isFinished || pct > 0;
    const assignedFolder = folderMap[book.name];
    const subtitle = formatAuthorSubtitle(book.author, book.series, book.seriesIndex);
    const formatLabel = book.ext.replace('.', '');
    const statusTag = isFinished ? 'Done' : hasProgress ? `${pct}%` : formatLabel;
    const rightLabel =
      assignedFolder && tabIdxForContext <= 0 ? `${assignedFolder} · ${statusTag}` : statusTag;
    return { pctRatio, isFinished, pct, hasProgress, subtitle, rightLabel };
  };

  return (
    <div
      className="relative w-full h-full overflow-hidden flex flex-col justify-between"
      style={{
        width: `${DEVICE_WIDTH}px`,
        height: `${DEVICE_HEIGHT}px`,
        fontFamily: "'PT Sans', system-ui, sans-serif",
      }}
      data-testid="folio-library"
      data-view-mode={isShelfMode ? 'shelf' : 'list'}
    >
      {/* Top Tab Bar: shown only in Compact List mode; Shelf mode uses stacked shelf rows */}
      {!isShelfMode && (
        <div
          ref={tabBarRef}
          className="relative h-[30px] border-b border-current flex items-center gap-1 px-2 overflow-x-hidden shrink-0"
          role="tablist"
          aria-label="Library Shelves"
        >
          {tabPill.ready && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-[4px] left-0 h-[22px] rounded-[4px] bg-current folio-glide"
              style={{
                width: `${tabPill.w}px`,
                transform: `translateX(${tabPill.x}px)`,
              }}
            />
          )}
          {tabs.map((tab) => {
            const active = tab.idx === currentTabIndex;
            return (
              <button
                key={tab.idx}
                ref={(el) => {
                  tabBtnRefs.current[tab.idx] = el;
                }}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tab.idx)}
                className={`relative z-10 px-2 h-[22px] flex items-center text-[13px] leading-none rounded-[4px] whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 ${
                  active
                    ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                    : 'font-medium opacity-90 hover:opacity-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Active Search Filter Strip */}
      {showFilterBanner && (
        <div
          className="h-[18px] px-2.5 border-b border-current/40 flex items-center justify-between text-[11px] font-semibold shrink-0"
          data-testid="library-filter-banner"
        >
          <span className="truncate">
            Search: &ldquo;{filterQuery.trim()}&rdquo; ·{' '}
            {isShelfMode ? activeShelfRow?.totalCount ?? activeShelfBooks.length : books.length}{' '}
            {(isShelfMode ? activeShelfRow?.totalCount ?? activeShelfBooks.length : books.length) === 1
              ? 'book'
              : 'books'}
          </span>
          <button
            type="button"
            onClick={onClearFilter}
            aria-label="Clear search filter"
            className="ml-2 inline-flex items-center gap-1 underline font-bold cursor-pointer shrink-0"
          >
            <span>Clear</span>
            <PlaydateButtonGlyph glyph="B" size={11} />
          </button>
        </div>
      )}

      {/* Main Content Area: Stacked Uniform-Height Cover Shelves ↔ Compact List */}
      {isShelfMode ? (
        <div
          className="relative flex-1 flex flex-col justify-between overflow-hidden"
          data-testid="cover-shelf-view"
        >
          {/* Vertically Scrolling Shelf Rows Viewport (~174px, revealing a 42px peek of the next shelf) */}
          <div className="relative flex-1 overflow-hidden">
            <div
              className="absolute inset-x-0 top-0 transition-transform duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
              style={{
                transform: `translate3d(0, -${safeShelfRowIdx * SHELF_ROW_PITCH_Y}px, 0)`,
              }}
              data-testid="shelf-rows-track"
            >
              {shelfRows.map((row, rowIdx) => {
                const isActiveRow = rowIdx === safeShelfRowIdx;
                const rowItemCount = getShelfRowItemCount(row);
                const rowSelIdx = isActiveRow
                  ? activeShelfItemIdx
                  : Math.max(
                      0,
                      Math.min(
                        Math.max(0, rowItemCount - 1),
                        shelfBookIndices[row.tabIdx] ?? 0
                      )
                    );
                const scrollX = computeShelfScrollX(
                  rowSelIdx,
                  rowItemCount,
                  SHELF_COVER_W,
                  SHELF_CARD_GAP,
                  DEVICE_WIDTH,
                  SHELF_PAD_X
                );

                return (
                  <section
                    key={`${row.tabIdx}-${row.label}`}
                    aria-label={row.label}
                    data-testid={isActiveRow ? 'active-shelf-row' : 'inactive-shelf-row'}
                    data-shelf-label={row.label}
                    style={{ height: `${SHELF_ROW_PITCH_Y}px` }}
                    className={`relative flex flex-col justify-between pt-[4px] transition-opacity duration-200 ${
                      isActiveRow ? 'opacity-100' : 'opacity-65'
                    }`}
                  >
                    {/* Shelf Row Editorial Header (22px) */}
                    <div className="relative h-[22px] px-[14px] flex items-center justify-between gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onSelectShelfRow(rowIdx)}
                        className="flex items-center gap-1.5 min-w-0 max-w-[150px] cursor-pointer text-left"
                      >
                        <span
                          className={`text-[12.5px] leading-none truncate ${
                            isActiveRow ? 'font-bold' : 'font-semibold'
                          }`}
                        >
                          {row.label}
                        </span>
                        {!row.isNewFolder && !row.isStoreHub && (
                          <span className="text-[10px] font-mono-tabular opacity-75 shrink-0">
                            ({row.totalCount})
                          </span>
                        )}
                      </button>

                      {/* Subtle Folio colophon centered quietly on the top shelf row */}
                      {rowIdx === 0 && !hasFilter && (
                        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 flex items-center opacity-75">
                          <FolioColophon compact />
                        </div>
                      )}

                      {/* Shelf position indicator + vertical scroll cues */}
                      {shelfRows.length > 1 && (
                        <div className="flex items-center gap-1 text-[10px] font-mono-tabular opacity-80 shrink-0">
                          {isActiveRow && rowIdx > 0 && (
                            <button
                              type="button"
                              aria-label="Previous shelf row"
                              onClick={() => onSelectShelfRow(rowIdx - 1)}
                              className="px-0.5 cursor-pointer hover:opacity-100"
                            >
                              ▲
                            </button>
                          )}
                          <span>
                            {rowIdx + 1}/{shelfRows.length}
                          </span>
                          {isActiveRow && rowIdx < shelfRows.length - 1 && (
                            <button
                              type="button"
                              aria-label="Next shelf row"
                              onClick={() => onSelectShelfRow(rowIdx + 1)}
                              className="px-0.5 cursor-pointer hover:opacity-100"
                            >
                              ▼
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Shelf Content: Uniform-Height Horizontally Sliding Cover Strip */}
                    <div className="relative flex-1 flex flex-col justify-end pb-[4px] overflow-hidden">
                      {row.isNewFolder ? (
                        <div className="px-[16px] pb-[6px] flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectShelfRow(rowIdx);
                              onRequestNewFolder();
                            }}
                            style={{ width: `${SHELF_COVER_W}px`, height: `${SHELF_COVER_H - 12}px` }}
                            className={`rounded-[3px] border-2 border-dashed border-current flex flex-col items-center justify-center gap-1 cursor-pointer transition-transform duration-200 ${
                              isActiveRow ? '-translate-y-[3px] shadow-[2px_3px_0_currentColor]' : ''
                            }`}
                          >
                            <span className="text-[20px] font-bold leading-none">+</span>
                            <span className="text-[8.5px] font-bold uppercase tracking-wider">
                              Folder
                            </span>
                          </button>
                          <div className="text-left">
                            <p className="text-[12.5px] font-bold">Create a Custom Shelf</p>
                            <p className="text-[10.5px] opacity-80">
                              <ControlPrompt
                                text={`Press [A] to organise books into a new shelf (up to ${MAX_CUSTOM_FOLDERS}).`}
                                glyphSize={11}
                              />
                            </p>
                          </div>
                        </div>
                      ) : row.isStoreHub ? (
                        <div className="relative w-full overflow-hidden pt-[8px] pb-[6px]">
                          <div
                            className="flex items-end transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                            style={{
                              paddingLeft: `${SHELF_PAD_X}px`,
                              paddingRight: `${SHELF_PAD_X}px`,
                              gap: `${SHELF_CARD_GAP}px`,
                              transform: `translate3d(-${scrollX}px, 0, 0)`,
                            }}
                            data-testid={isActiveRow ? 'active-store-hub-track' : 'store-hub-track'}
                          >
                            {(row.storeCards ?? []).map((card, cIdx) => {
                              const isCardSelected = isActiveRow && cIdx === rowSelIdx;
                              return (
                                <button
                                  key={card.id}
                                  type="button"
                                  data-testid={`store-hub-card-${card.id}`}
                                  onClick={() => {
                                    if (isCardSelected) {
                                      onActivateStoreCard?.(card);
                                    } else {
                                      onSelectShelfBook(rowIdx, cIdx);
                                    }
                                  }}
                                  onDoubleClick={() => onActivateStoreCard?.(card)}
                                  style={{ width: `${SHELF_COVER_W}px`, height: `${SHELF_COVER_H}px` }}
                                  className={`relative shrink-0 rounded-[3px] bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] flex flex-col items-center justify-between pt-[7px] pb-[5px] px-[4px] cursor-pointer transition-transform duration-150 ${
                                    isCardSelected
                                      ? 'border-2 border-current -translate-y-[4px] shadow-[2px_3px_0_currentColor]'
                                      : 'border border-current'
                                  }`}
                                >
                                  {/* Distinct fixed-design 1-bit emblem per service */}
                                  <svg
                                    viewBox="0 0 48 28"
                                    className="w-[40px] h-[23px] shrink-0"
                                    aria-hidden="true"
                                  >
                                    {card.iconKind === 'gutenberg' && (
                                      <>
                                        <rect x="4" y="2" width="19" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="25" y="2" width="19" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="8" y1="8" x2="19" y2="8" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="8" y1="14" x2="19" y2="14" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="8" y1="20" x2="16" y2="20" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="29" y1="8" x2="40" y2="8" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="29" y1="14" x2="40" y2="14" stroke="currentColor" strokeWidth="1.5" />
                                        <line x1="29" y1="20" x2="37" y2="20" stroke="currentColor" strokeWidth="1.5" />
                                      </>
                                    )}
                                    {card.iconKind === 'standard-ebooks' && (
                                      <>
                                        <rect x="6" y="2" width="36" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <polygon points="24,5 35,14 24,23 13,14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <circle cx="24" cy="14" r="3" fill="currentColor" />
                                      </>
                                    )}
                                    {card.iconKind === 'calibre' && (
                                      <>
                                        <rect x="4" y="4" width="9" height="21" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="15" y="2" width="9" height="23" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="26" y="6" width="9" height="19" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="6" y="8" width="5" height="2" fill="currentColor" />
                                        <rect x="17" y="6" width="5" height="2" fill="currentColor" />
                                        <line x1="37" y1="11" x2="43" y2="11" stroke="currentColor" strokeWidth="1.5" />
                                        <polygon points="43,8 43,14 47,11" fill="currentColor" />
                                        <line x1="40" y1="19" x2="46" y2="19" stroke="currentColor" strokeWidth="1.5" />
                                        <polygon points="40,16 40,22 36,19" fill="currentColor" />
                                      </>
                                    )}
                                    {card.iconKind === 'opds' && (
                                      <>
                                        <circle cx="24" cy="14" r="11" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <ellipse cx="24" cy="14" rx="5.5" ry="11" fill="none" stroke="currentColor" strokeWidth="1.3" />
                                        <line x1="13" y1="14" x2="35" y2="14" stroke="currentColor" strokeWidth="1.3" />
                                        <line x1="15" y1="9" x2="33" y2="9" stroke="currentColor" strokeWidth="1.1" />
                                        <line x1="15" y1="19" x2="33" y2="19" stroke="currentColor" strokeWidth="1.1" />
                                      </>
                                    )}
                                    {card.iconKind === 'add' && (
                                      <>
                                        <rect x="11" y="2" width="26" height="24" rx="4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
                                        <line x1="24" y1="8" x2="24" y2="20" stroke="currentColor" strokeWidth="2.2" />
                                        <line x1="18" y1="14" x2="30" y2="14" stroke="currentColor" strokeWidth="2.2" />
                                      </>
                                    )}
                                    {card.iconKind === 'storage' && (
                                      <>
                                        <rect x="4" y="3" width="40" height="22" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="9" y="15" width="30" height="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                        <rect x="10" y="16" width="18" height="3" fill="currentColor" />
                                        <circle cx="12" cy="9" r="2" fill="currentColor" />
                                        <line x1="18" y1="9" x2="37" y2="9" stroke="currentColor" strokeWidth="1.5" />
                                      </>
                                    )}
                                  </svg>

                                  <div className="w-full flex flex-col items-center justify-center leading-[1.12] text-center">
                                    <span className="w-full text-[9.5px] font-bold tracking-tight truncate">
                                      {card.cardLines[0]}
                                    </span>
                                    <span className="w-full text-[9.5px] font-bold tracking-tight truncate">
                                      {card.cardLines[1]}
                                    </span>
                                  </div>

                                  <span
                                    className={`w-full py-[2px] rounded-[3px] text-[8.5px] font-bold leading-none text-center truncate ${
                                      card.available
                                        ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                                        : 'border border-current'
                                    }`}
                                  >
                                    {card.available ? card.badge : 'Soon'}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ) : row.books.length === 0 ? (
                        <div className="px-[16px] pb-[14px] flex items-center gap-2.5 opacity-90">
                          <div
                            style={{ width: `${SHELF_COVER_W}px`, height: `${SHELF_COVER_H - 24}px` }}
                            className="rounded-[3px] border border-dashed border-current/70 flex items-center justify-center text-[10px] font-semibold shrink-0"
                          >
                            {hideBuiltInBooks && row.tabIdx === TAB_ALL_BOOKS && !hasFilter
                              ? 'Hidden'
                              : 'Empty'}
                          </div>
                          <div className="text-[11px] leading-snug max-w-[268px] flex flex-col items-start gap-1.5">
                            <ControlPrompt
                              text={
                                hasFilter
                                  ? `No matches for "${filterQuery.trim()}". Press [B] to clear.`
                                  : hideBuiltInBooks && row.tabIdx === TAB_ALL_BOOKS
                                    ? 'Built-in books are hidden. Import a book or press [A] to show built-in books.'
                                    : 'Hold [A] on any book in All Books to place it on this shelf.'
                              }
                              glyphSize={11}
                            />
                            {hideBuiltInBooks &&
                              row.tabIdx === TAB_ALL_BOOKS &&
                              !hasFilter &&
                              onShowBuiltInBooks && (
                                <button
                                  type="button"
                                  onClick={onShowBuiltInBooks}
                                  data-testid="empty-show-builtin-btn"
                                  className="px-2 py-0.5 text-[10.5px] font-bold rounded-[3px] border border-current cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918]"
                                >
                                  Show Built-in Books
                                </button>
                              )}
                          </div>
                        </div>
                      ) : (
                        <div className="relative w-full overflow-hidden pt-[8px] pb-[6px]">
                          <div
                            className="flex items-end transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform"
                            style={{
                              paddingLeft: `${SHELF_PAD_X}px`,
                              paddingRight: `${SHELF_PAD_X}px`,
                              gap: `${SHELF_CARD_GAP}px`,
                              transform: `translate3d(-${scrollX}px, 0, 0)`,
                            }}
                            data-testid={isActiveRow ? 'active-shelf-books-track' : undefined}
                          >
                            {row.books.map((book, bIdx) => {
                              const bm = getBookMeta(book, row.tabIdx);
                              const isBookSelected = isActiveRow && bIdx === rowSelIdx;
                              return (
                                <BookCoverCard
                                  key={`${row.tabIdx}-${book.name}`}
                                  title={book.name}
                                  author={book.author}
                                  cover={book.cover}
                                  width={SHELF_COVER_W}
                                  height={SHELF_COVER_H}
                                  isSelected={isBookSelected}
                                  isActiveRow={isActiveRow}
                                  isLaunching={isBookSelected && launchingBookName === book.name}
                                  progress={bm.pctRatio}
                                  isStarted={bm.hasProgress}
                                  isFinished={bm.isFinished}
                                  darkMode={darkMode}
                                  onClick={() => {
                                    if (isBookSelected) {
                                      onOpenBook(book);
                                    } else {
                                      onSelectShelfBook(rowIdx, bIdx);
                                    }
                                  }}
                                  onDoubleClick={() => onOpenBook(book)}
                                />
                              );
                            })}
                            {row.hasViewAll && (() => {
                              const viewAllIdx = row.books.length;
                              const isViewAllSelected = isActiveRow && rowSelIdx === viewAllIdx;
                              const targetTab = row.viewAllTargetTabIdx ?? TAB_ALL_BOOKS;
                              return (
                                <button
                                  key={`${row.tabIdx}-view-all`}
                                  type="button"
                                  data-testid={`shelf-view-all-${row.tabIdx}`}
                                  onClick={() => {
                                    if (isViewAllSelected) {
                                      onOpenViewAll?.(targetTab);
                                    } else {
                                      onSelectShelfBook(rowIdx, viewAllIdx);
                                    }
                                  }}
                                  onDoubleClick={() => onOpenViewAll?.(targetTab)}
                                  style={{ width: `${SHELF_COVER_W}px`, height: `${SHELF_COVER_H}px` }}
                                  className={`relative shrink-0 rounded-[3px] bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] p-[4px] flex flex-col cursor-pointer transition-transform duration-150 ${
                                    isViewAllSelected
                                      ? 'border-2 border-current -translate-y-[4px] shadow-[2px_3px_0_currentColor]'
                                      : 'border border-current'
                                  }`}
                                >
                                  <div className="w-full h-full border border-current flex flex-col items-center justify-between py-[10px] px-[6px]">
                                    <svg
                                      viewBox="0 0 38 26"
                                      className="w-[38px] h-[26px] shrink-0"
                                      aria-hidden="true"
                                    >
                                      {[0, 7, 14, 21].map((y, idx) => (
                                        <g key={y}>
                                          <rect x="0" y={y} width="4" height="3" fill="currentColor" />
                                          <rect
                                            x="7"
                                            y={y + 1}
                                            width={idx % 2 === 0 ? 30 : 23}
                                            height="2"
                                            fill="currentColor"
                                          />
                                        </g>
                                      ))}
                                    </svg>
                                    <div className="flex flex-col items-center leading-tight">
                                      <span className="text-[12.5px] font-bold">All</span>
                                      <span className="text-[9.5px] font-mono-tabular opacity-85">
                                        {row.totalCount} {row.totalCount === 1 ? 'book' : 'books'}
                                      </span>
                                    </div>
                                  </div>
                                </button>
                              );
                            })()}
                          </div>
                        </div>
                      )}

                      {/* Crisp Editorial Bookshelf Ledge */}
                      <div className="px-[10px]">
                        <div aria-hidden="true" className="w-full h-[2px] bg-current" />
                        <div
                          aria-hidden="true"
                          className="w-[97%] mx-auto h-[1px] bg-current/35 mt-[1px]"
                        />
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          </div>

          {/* Focused Book Editorial Caption Bar (40px) */}
          <div className="h-[40px] border-t border-current/45 px-3 py-[3px] flex flex-col justify-center shrink-0">
            {activeShelfRow?.isNewFolder ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold leading-tight truncate">
                    + New Custom Shelf
                  </div>
                  <div className="text-[10.5px] opacity-80 truncate">
                    <ControlPrompt text="Press [A] to create a new shelf row" glyphSize={11} />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onRequestNewFolder}
                  className="px-2 py-[2px] text-[10.5px] font-bold rounded-[3px] border border-current cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] shrink-0"
                >
                  Create
                </button>
              </div>
            ) : activeShelfRow?.isStoreHub && selectedStoreCard ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onActivateStoreCard?.(selectedStoreCard)}
                      className="text-[12.5px] font-bold leading-tight truncate text-left cursor-pointer hover:underline"
                      data-testid="store-hub-hero-title"
                    >
                      {selectedStoreCard.title}
                    </button>
                    <span className="text-[10px] font-mono-tabular opacity-80 shrink-0">
                      {activeShelfItemIdx + 1}/{activeStoreCards.length}
                    </span>
                  </div>
                  <div className="text-[10.5px] opacity-85 truncate mt-[1px]">
                    {selectedStoreCard.subtitle}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onActivateStoreCard?.(selectedStoreCard)}
                  className="px-2 py-[2px] text-[10.5px] font-bold rounded-[3px] border border-current cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] shrink-0"
                >
                  {selectedStoreCard.available ? 'Open' : 'Info'}
                </button>
              </div>
            ) : isViewAllFocused && activeShelfRow ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div
                    className="text-[12.5px] font-bold leading-tight truncate"
                    data-testid="view-all-hero-title"
                  >
                    View All · {activeShelfRow.label} ({activeShelfRow.totalCount})
                  </div>
                  <div className="text-[10.5px] opacity-85 truncate mt-[1px]">
                    <ControlPrompt
                      text="Press [A] to open the full fast catalogue list."
                      glyphSize={11}
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onOpenViewAll?.(activeShelfRow.viewAllTargetTabIdx ?? TAB_ALL_BOOKS)
                  }
                  className="px-2 py-[2px] text-[10.5px] font-bold rounded-[3px] border border-current cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] shrink-0"
                >
                  Open List
                </button>
              </div>
            ) : selectedShelfBook && activeShelfRow ? (
              (() => {
                const meta = getBookMeta(selectedShelfBook, activeShelfRow.tabIdx);
                return (
                  <>
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenBook(selectedShelfBook)}
                        className="text-[12.5px] font-bold leading-tight truncate text-left cursor-pointer hover:underline min-w-0"
                        data-testid="shelf-hero-title"
                      >
                        {selectedShelfBook.name}
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[10px] font-mono-tabular opacity-80">
                          {activeShelfItemIdx + 1}/{activeShelfRow.totalCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => onAssignFolderForBook(selectedShelfBook)}
                          aria-label={`Book options for ${selectedShelfBook.name}`}
                          data-testid="book-options-btn"
                          className="px-1.5 py-0 text-[10px] leading-[15px] font-bold rounded-[3px] border border-current cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] shrink-0"
                        >
                          Options
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10.5px] leading-tight mt-[1px]">
                      <div className="flex items-center gap-1.5 min-w-0 opacity-85">
                        {meta.subtitle && <span className="truncate">{meta.subtitle}</span>}
                        {meta.subtitle && <span aria-hidden="true">·</span>}
                        <span
                          className="font-mono-tabular font-semibold shrink-0"
                          data-testid={`book-status-${selectedShelfBook.name}`}
                        >
                          {meta.rightLabel}
                        </span>
                      </div>
                      {meta.hasProgress && (
                        <div
                          className="relative h-[3px] w-[72px] flex items-center shrink-0"
                          data-testid={`book-progress-${selectedShelfBook.name}`}
                        >
                          <div className="w-full h-[1px] bg-current/35" />
                          <div
                            className="absolute left-0 top-0 h-[3px] bg-current"
                            style={{
                              width: `${
                                meta.isFinished
                                  ? 100
                                  : Math.max(4, Math.round(meta.pctRatio * 100))
                              }%`,
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </>
                );
              })()
            ) : (
              <div className="text-[11.5px] opacity-80 truncate">
                {activeShelfRow?.label ?? 'Library'} · Empty shelf
              </div>
            )}
          </div>
        </div>
      ) : (
        /* 4-Row Roomy Compact List View */
        <div className="relative flex-1 overflow-hidden">
          {isStoresHubTab ? (
            <div
              className="relative h-full px-[10px] py-[5px] overflow-hidden"
              data-testid="stores-sync-list-view"
            >
              <div
                className="relative pr-[6px]"
                role="listbox"
                aria-label="Stores & Sync services"
                data-visible-rows={visibleStoreCards.length}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-[6px] rounded-[5px] bg-current folio-glide"
                  style={{
                    height: `${listRowH}px`,
                    transform: `translateY(${localSelectedIdx * listRowPitch}px)`,
                  }}
                  data-testid="library-selection-pill"
                />

                {visibleStoreCards.map((card, localIdx) => {
                  const absIdx = startIdx + localIdx;
                  const isSelected = absIdx === safeListSelIdx;
                  const badge = card.available ? card.badge : 'Soon';

                  return (
                    <div
                      key={card.id}
                      style={{
                        height: `${listRowH}px`,
                        marginBottom: localIdx < LIB_VISIBLE_ROWS - 1 ? '4px' : '0px',
                      }}
                      className="relative z-10 px-2.5 flex flex-col justify-center"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-testid={`store-list-row-${card.id}`}
                          onClick={() => {
                            if (isSelected) {
                              onActivateStoreCard?.(card);
                            } else {
                              onHighlightBook(absIdx);
                            }
                          }}
                          onDoubleClick={() => onActivateStoreCard?.(card)}
                          className={`flex-1 min-w-0 text-left text-[13px] leading-[1.12] truncate cursor-pointer transition-colors duration-100 ${
                            isSelected
                              ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                              : 'font-medium'
                          }`}
                        >
                          {card.title}
                        </button>
                        <span
                          className={`text-[11px] font-semibold font-mono-tabular whitespace-nowrap shrink-0 transition-colors duration-100 ${
                            isSelected
                              ? 'text-[#B7B5AD]/90 [.playdate-lcd-inverted_&]:text-[#1A1918]/90'
                              : 'opacity-80'
                          }`}
                        >
                          {badge}
                        </span>
                      </div>

                      <div
                        className={`text-[10.5px] leading-[1.1] truncate mt-[1px] transition-colors duration-100 ${
                          isSelected
                            ? 'text-[#B7B5AD]/85 [.playdate-lcd-inverted_&]:text-[#1A1918]/85'
                            : 'opacity-75'
                        }`}
                      >
                        {card.subtitle}
                      </div>

                      {localIdx < LIB_VISIBLE_ROWS - 1 &&
                        absIdx < storeHubCards.length - 1 &&
                        !isSelected && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[1px] bg-current/30"
                          />
                        )}
                    </div>
                  );
                })}

                {showScrollbar && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[2px] right-0 w-[3px]"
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
            </div>
          ) : isNewFolderTab ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-2.5 px-6">
              <p className="text-[15px] font-bold">Create a Custom Shelf</p>
              <p className="text-[12.5px] opacity-85">
                <ControlPrompt
                  text={`Press [A] or click below to name a new folder (up to ${MAX_CUSTOM_FOLDERS}).`}
                  glyphSize={11}
                />
              </p>
              <button
                type="button"
                onClick={onRequestNewFolder}
                className="mt-1 px-3.5 py-1.5 rounded-[4px] border-2 border-current text-[12.5px] font-bold cursor-pointer hover:opacity-80"
              >
                Name New Folder
              </button>
            </div>
          ) : books.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-1.5 px-6">
              <p className="text-[14.5px] font-bold">
                {hasFilter
                  ? `No matches for "${filterQuery.trim()}"`
                  : hideBuiltInBooks && currentTabIndex === TAB_ALL_BOOKS
                    ? 'Built-in books are hidden.'
                    : currentTabIndex === TAB_READING
                      ? 'No books in progress yet.'
                      : 'No books in this shelf yet.'}
              </p>
              <p className="text-[12px] opacity-80">
                <ControlPrompt
                  text={
                    hasFilter
                      ? 'Press [B] to clear the search filter.'
                      : hideBuiltInBooks && currentTabIndex === TAB_ALL_BOOKS
                        ? 'Import your own books or press [A] to show built-in books.'
                        : currentTabIndex === TAB_READING
                          ? 'Open a book from All Books to begin reading.'
                          : 'Hold [A] on any book in All Books to assign it here.'
                  }
                  glyphSize={11}
                />
              </p>
              {hideBuiltInBooks &&
                currentTabIndex === TAB_ALL_BOOKS &&
                !hasFilter &&
                onShowBuiltInBooks && (
                  <button
                    type="button"
                    onClick={onShowBuiltInBooks}
                    data-testid="list-empty-show-builtin-btn"
                    className="mt-1 px-3 py-1 rounded-[4px] border-2 border-current text-[12px] font-bold cursor-pointer hover:opacity-80"
                  >
                    Show Built-in Books
                  </button>
                )}
            </div>
          ) : (
            <div
              className="relative h-full px-[10px] py-[5px] overflow-hidden"
              data-testid="compact-list-view"
            >
              <div
                className="relative pr-[6px]"
                role="listbox"
                aria-label="Books in shelf"
                data-visible-rows={visibleSlice.length}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-[6px] rounded-[5px] bg-current folio-glide"
                  style={{
                    height: `${listRowH}px`,
                    transform: `translateY(${localSelectedIdx * listRowPitch}px)`,
                  }}
                  data-testid="library-selection-pill"
                />

                {visibleSlice.map((book, localIdx) => {
                  const absIdx = startIdx + localIdx;
                  const isSelected = absIdx === safeSelIdx;
                  const meta = getBookMeta(book, currentTabIndex);

                  return (
                    <div
                      key={book.name}
                      style={{
                        height: `${listRowH}px`,
                        marginBottom: localIdx < LIB_VISIBLE_ROWS - 1 ? '4px' : '0px',
                      }}
                      className="relative z-10 px-2.5 flex flex-col justify-center"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            if (isSelected) {
                              onOpenBook(book);
                            } else {
                              onHighlightBook(absIdx);
                            }
                          }}
                          onDoubleClick={() => onOpenBook(book)}
                          className={`flex-1 min-w-0 text-left ${
                            meta.subtitle
                              ? 'text-[13px] leading-[1.12]'
                              : 'text-[14px] leading-tight'
                          } truncate cursor-pointer transition-colors duration-100 ${
                            isSelected
                              ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                              : 'font-medium'
                          }`}
                        >
                          {book.name}
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`text-[11px] font-semibold font-mono-tabular whitespace-nowrap transition-colors duration-100 ${
                              isSelected
                                ? 'text-[#B7B5AD]/90 [.playdate-lcd-inverted_&]:text-[#1A1918]/90'
                                : 'opacity-80'
                            }`}
                            data-testid={`book-status-${book.name}`}
                          >
                            {meta.rightLabel}
                          </span>
                          {isSelected && (
                            <button
                              type="button"
                              onClick={() => onAssignFolderForBook(book)}
                              aria-label={`Book options for ${book.name}`}
                              title="Book options (Hold A)"
                              data-testid="book-options-btn"
                              className="px-1.5 py-0 text-[10px] leading-[14px] font-bold rounded-[3px] border border-[#B7B5AD]/70 text-[#B7B5AD] [.playdate-lcd-inverted_&]:border-[#1A1918]/70 [.playdate-lcd-inverted_&]:text-[#1A1918] cursor-pointer hover:opacity-80"
                            >
                              Options
                            </button>
                          )}
                        </div>
                      </div>

                      {meta.subtitle && (
                        <div
                          className={`text-[10.5px] leading-[1.1] truncate mt-[1px] transition-colors duration-100 ${
                            isSelected
                              ? 'text-[#B7B5AD]/85 [.playdate-lcd-inverted_&]:text-[#1A1918]/85'
                              : 'opacity-75'
                          }`}
                          data-testid="book-author"
                        >
                          {meta.subtitle}
                        </div>
                      )}

                      {meta.hasProgress && (
                        <div
                          className={`${
                            meta.subtitle ? 'mt-[3px]' : 'mt-[5px]'
                          } relative h-[3px] w-full flex items-center`}
                          aria-label={meta.isFinished ? 'Finished' : `${meta.pct}% read`}
                          data-testid={`book-progress-${book.name}`}
                        >
                          <div
                            className={`w-full h-[1px] ${
                              isSelected
                                ? 'bg-[#B7B5AD]/45 [.playdate-lcd-inverted_&]:bg-[#1A1918]/45'
                                : 'bg-current/35'
                            }`}
                          />
                          <div
                            className={`absolute left-0 top-0 h-[3px] ${
                              isSelected
                                ? 'bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918]'
                                : 'bg-current'
                            }`}
                            style={{
                              width: `${
                                meta.isFinished
                                  ? 100
                                  : Math.max(2, Math.round(meta.pctRatio * 100))
                              }%`,
                            }}
                          />
                        </div>
                      )}

                      {localIdx < LIB_VISIBLE_ROWS - 1 &&
                        absIdx < books.length - 1 &&
                        !isSelected && (
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[1px] bg-current/30"
                          />
                        )}
                    </div>
                  );
                })}

                {showScrollbar && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[2px] right-0 w-[3px]"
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
            </div>
          )}
        </div>
      )}

      {/* 24px Editorial Hint Strip with Interactive View Toggle */}
      <div className="h-[24px] border-t border-current flex items-center justify-between px-2.5 text-[11px] font-semibold tracking-tight shrink-0">
        <span className="truncate">
          <ControlPrompt
            text={
              hasFilter
                ? '[A] Open · Hold [A] Options · [B] Clear'
                : isShelfMode
                  ? activeShelfRow?.isStoreHub
                    ? '[A] Open · [L/R] Services · [U/D] Shelves'
                    : isViewAllFocused
                      ? '[A] View Full List · [L/R] Books · [U/D] Shelves'
                      : '[A] Open · [L/R] Books · [U/D] Shelves'
                  : isStoresHubTab
                    ? '[A] Open · [L/R] Tab'
                    : '[A] Open · Hold [A] Options · [L/R] Tab'
            }
            glyphSize={11}
          />
        </span>
        <button
          type="button"
          onClick={hasFilter ? onClearFilter : onToggleViewMode}
          data-testid="library-view-toggle"
          aria-label={
            hasFilter
              ? 'Clear search filter'
              : isShelfMode
                ? 'Open Full Catalogue List'
                : 'Return to Hybrid Home'
          }
          className="ml-2 px-1.5 py-[1px] rounded-[3px] border border-current text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] shrink-0"
        >
          <PlaydateButtonGlyph glyph="B" size={11} />
          <span>{hasFilter ? 'Clear' : isShelfMode ? 'List' : 'Home'}</span>
        </button>
      </div>
    </div>
  );
};
