import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  DEVICE_HEIGHT,
  DEVICE_WIDTH,
  type BookEntry,
  type BookProgressState,
} from '../types';
import { MAX_CUSTOM_FOLDERS, TAB_ALL_BOOKS, TAB_READING } from '../lib/libraryLogic';
import { formatAuthorSubtitle } from '../lib/calibreMetadata';

export interface LibraryScreenProps {
  books: BookEntry[];
  highlightedIndex: number;
  currentTabIndex: number;
  folders: string[];
  folderMap: Record<string, string>;
  booksState: Record<string, BookProgressState>;
  onSelectTab: (tabIdx: number) => void;
  onHighlightBook: (idx: number) => void;
  onOpenBook: (book: BookEntry) => void;
  onAssignFolderForBook: (book: BookEntry) => void;
  onRequestNewFolder: () => void;
}

const LIB_VISIBLE_ROWS = 4;
const ROW_H = 40;
const ROW_PITCH = 44;

export const LibraryScreen: React.FC<LibraryScreenProps> = ({
  books,
  highlightedIndex,
  currentTabIndex,
  folders,
  folderMap,
  booksState,
  onSelectTab,
  onHighlightBook,
  onOpenBook,
  onAssignFolderForBook,
  onRequestNewFolder,
}) => {
  const isNewFolderTab =
    currentTabIndex === folders.length + 1 && folders.length < MAX_CUSTOM_FOLDERS;

  const tabs: Array<{ idx: number; label: string }> = [
    { idx: TAB_READING, label: 'Reading' },
    { idx: TAB_ALL_BOOKS, label: 'All Books' },
    ...folders.map((name, i) => ({ idx: i + 1, label: name })),
    ...(folders.length < MAX_CUSTOM_FOLDERS
      ? [{ idx: folders.length + 1, label: '+ Folder' }]
      : []),
  ];

  // Gliding shelf tab highlight measurement
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const tabBtnRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const [tabPill, setTabPill] = useState<{ x: number; w: number; ready: boolean }>({
    x: 8,
    w: 76,
    ready: false,
  });

  useLayoutEffect(() => {
    const btn = tabBtnRefs.current[currentTabIndex];
    const bar = tabBarRef.current;
    if (!btn || !bar) return;
    // Keep active tab scrolled smoothly into view if custom folders overflow
    if (btn.offsetLeft + btn.offsetWidth > bar.scrollLeft + bar.clientWidth - 6) {
      bar.scrollLeft = btn.offsetLeft + btn.offsetWidth - bar.clientWidth + 8;
    } else if (btn.offsetLeft < bar.scrollLeft + 6) {
      bar.scrollLeft = Math.max(0, btn.offsetLeft - 8);
    }
    setTabPill({ x: btn.offsetLeft, w: btn.offsetWidth, ready: true });
  }, [currentTabIndex, folders.length]);

  // 4-row scrolling window matching source/main.lua drawLibrary
  const startIdx = Math.max(
    0,
    Math.min(highlightedIndex - 1, Math.max(0, books.length - LIB_VISIBLE_ROWS))
  );
  const visibleSlice = books.slice(startIdx, startIdx + LIB_VISIBLE_ROWS);
  const localSelectedIdx = Math.max(0, Math.min(visibleSlice.length - 1, highlightedIndex - startIdx));

  // Scrollbar geometry when > 4 books
  const showScrollbar = books.length > LIB_VISIBLE_ROWS && !isNewFolderTab;
  const trackH = 170;
  const thumbH = Math.max(18, Math.floor((LIB_VISIBLE_ROWS / Math.max(1, books.length)) * trackH));
  const maxScroll = Math.max(1, books.length - LIB_VISIBLE_ROWS);
  const thumbY = Math.floor((startIdx / maxScroll) * (trackH - thumbH));

  return (
    <div
      className="relative w-full h-full overflow-hidden flex flex-col justify-between"
      style={{
        width: `${DEVICE_WIDTH}px`,
        height: `${DEVICE_HEIGHT}px`,
        fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
      }}
      data-testid="folio-library"
    >
      {/* 30px Minimalist Editorial Tab Bar with Smooth Gliding Highlight */}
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

      {/* Main 4-Row Roomy Book List Area (186px) */}
      <div className="relative flex-1 px-[10px] py-[5px] overflow-hidden">
        {isNewFolderTab ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2.5 px-6">
            <p className="text-[15px] font-bold">Create a Custom Shelf</p>
            <p className="text-[12.5px] opacity-85">
              Press [A] or click below to name a new folder (up to {MAX_CUSTOM_FOLDERS}).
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
              {currentTabIndex === TAB_READING
                ? 'No books in progress yet.'
                : 'No books in this shelf yet.'}
            </p>
            <p className="text-[12px] opacity-80">
              {currentTabIndex === TAB_READING
                ? 'Open a book from All Books to begin reading.'
                : 'Hold [A] on any book in All Books to assign it here.'}
            </p>
          </div>
        ) : (
          <div
            className="relative pr-[6px]"
            role="listbox"
            aria-label="Books in shelf"
            data-visible-rows={visibleSlice.length}
          >
            {/* Gliding 40px Inverted Selection Highlight Pill */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-[6px] h-[40px] rounded-[5px] bg-current folio-glide"
              style={{
                transform: `translateY(${localSelectedIdx * ROW_PITCH}px)`,
              }}
              data-testid="library-selection-pill"
            />

            {visibleSlice.map((book, localIdx) => {
              const absIdx = startIdx + localIdx;
              const isSelected = absIdx === highlightedIndex;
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
                assignedFolder && currentTabIndex <= 0
                  ? `${assignedFolder} · ${statusTag}`
                  : statusTag;

              return (
                <div
                  key={book.name}
                  style={{ height: `${ROW_H}px`, marginBottom: localIdx < LIB_VISIBLE_ROWS - 1 ? '4px' : '0px' }}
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
                        subtitle ? 'text-[13.5px] leading-[1.15]' : 'text-[14px] leading-tight'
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
                        className={`text-[11.5px] font-semibold font-mono-tabular whitespace-nowrap transition-colors duration-100 ${
                          isSelected
                            ? 'text-[#B7B5AD]/90 [.playdate-lcd-inverted_&]:text-[#1A1918]/90'
                            : 'opacity-80'
                        }`}
                        data-testid={`book-status-${book.name}`}
                      >
                        {rightLabel}
                      </span>
                      {isSelected && (
                        <button
                          type="button"
                          onClick={() => onAssignFolderForBook(book)}
                          aria-label={`Book options for ${book.name}`}
                          title="Book options (Hold A)"
                          data-testid="book-options-btn"
                          className="px-1.5 py-[1px] text-[10.5px] font-bold rounded-[3px] border border-[#B7B5AD]/70 text-[#B7B5AD] [.playdate-lcd-inverted_&]:border-[#1A1918]/70 [.playdate-lcd-inverted_&]:text-[#1A1918] cursor-pointer hover:opacity-80"
                        >
                          Options
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Quiet Author / Series Subtitle Line (synced with Calibre metadata) */}
                  {subtitle && (
                    <div
                      className={`text-[11px] leading-[1.15] truncate mt-[1px] transition-colors duration-100 ${
                        isSelected
                          ? 'text-[#B7B5AD]/85 [.playdate-lcd-inverted_&]:text-[#1A1918]/85'
                          : 'opacity-75'
                      }`}
                      data-testid="book-author"
                    >
                      {subtitle}
                    </div>
                  )}

                  {/* Inline 3px Editorial Reading Progress Bar for started/finished books */}
                  {hasProgress && (
                    <div
                      className={`${subtitle ? 'mt-[3px]' : 'mt-[5px]'} relative h-[3px] w-full flex items-center`}
                      aria-label={isFinished ? 'Finished' : `${pct}% read`}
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
                        style={{ width: `${isFinished ? 100 : Math.max(2, Math.round(pctRatio * 100))}%` }}
                      />
                    </div>
                  )}

                  {/* Row hairline in the 4px gutter between rows */}
                  {localIdx < LIB_VISIBLE_ROWS - 1 && absIdx < books.length - 1 && !isSelected && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -bottom-[2px] left-1 right-1 h-[1px] bg-current/30"
                    />
                  )}
                </div>
              );
            })}

            {/* Minimal Right-Edge Scrollbar when shelf exceeds 4 books */}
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
        )}
      </div>

      {/* 24px Editorial Hint Strip */}
      <div className="h-[24px] border-t border-current flex items-center justify-center px-2 text-[11.5px] font-semibold tracking-tight shrink-0">
        [A] Open · Hold [A] Options · [L/R] Tab
      </div>
    </div>
  );
};
