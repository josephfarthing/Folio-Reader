import React, { useState } from 'react';
import {
  FONT_FAMILIES,
  FONT_SIZES,
  FOOTER_MODE_OPTIONS,
  MARGIN_PRESET_MAP,
  SPACING_PRESET_MAP,
  type Bookmark,
  type Chapter,
  type FolioSettings,
  type MarginPreset,
  type Scene,
  type SpacingPreset,
} from '../types';

export type ActiveModal = 'none' | 'pause' | 'nav' | 'settings' | 'folder-assign' | 'new-folder';

export interface ScreenModalsProps {
  modal: ActiveModal;
  navTab: 'bookmarks' | 'chapters';
  onChangeNavTab: (tab: 'bookmarks' | 'chapters') => void;
  scene: Scene;
  bookTitle: string | null;
  progress: number;
  pageNumber: number;
  totalPagesEstimate: number;
  currentChapter: string | null;
  remainingTimeLabel: string;
  chapters: Chapter[];
  bookmarks: Bookmark[];
  settings: FolioSettings;
  folders: string[];
  currentTabIndex: number;
  assignTargetBook: string | null;
  assignedFolderName: string | null;
  selectedIndex: number;
  onSelectIndex: (idx: number) => void;
  onClose: () => void;
  onReturnToLibrary: () => void;
  onOpenNav: (tab?: 'bookmarks' | 'chapters') => void;
  onOpenSettings: () => void;
  onJumpToIndex: (charIndex: number) => void;
  onDeleteBookmark: (bookmarkIdx: number) => void;
  onUpdateSettings: (patch: Partial<FolioSettings>) => void;
  onAssignFolder: (bookName: string, folderName: string | null) => void;
  onCreateFolder: (name: string) => void;
  onDeleteCurrentFolder: () => void;
}

const MARGIN_KEYS: MarginPreset[] = ['compact', 'normal', 'wide'];
const SPACING_KEYS: SpacingPreset[] = ['tight', 'normal', 'relaxed'];
const SETTINGS_VISIBLE_ROWS = 5;
const NAV_VISIBLE_ROWS = 4;
const FOLDER_VISIBLE_ROWS = 5;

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
  remainingTimeLabel,
  chapters,
  bookmarks,
  settings,
  folders,
  currentTabIndex,
  assignTargetBook,
  assignedFolderName,
  selectedIndex,
  onSelectIndex,
  onClose,
  onReturnToLibrary,
  onOpenNav,
  onOpenSettings,
  onJumpToIndex,
  onDeleteBookmark,
  onUpdateSettings,
  onAssignFolder,
  onCreateFolder,
  onDeleteCurrentFolder,
}) => {
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);

  if (modal === 'none') return null;

  const modalShellClass =
    'rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_currentColor] folio-sheet-enter';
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
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Playdate System Menu"
        data-testid="pause-menu-modal"
      >
        {/* Left: Editorial Sleep Card */}
        <div className={`w-[184px] h-[206px] p-2.5 flex flex-col justify-between ${modalShellClass}`}>
          {scene === 'READER' && bookTitle ? (
            <>
              <div>
                <p className="text-[13.5px] font-bold leading-snug line-clamp-2">{bookTitle}</p>
                <div className="border-b border-current my-2" />
                <p className="text-[13px] font-bold font-mono-tabular">
                  {settings.renderMode === 'xtc2'
                    ? `p.${pageNumber}/${totalPagesEstimate} · ${pct}%`
                    : `${pct}% · ${remainingTimeLabel}`}
                </p>
                {currentChapter && (
                  <p className="text-[12px] opacity-85 line-clamp-2 mt-1.5">{currentChapter}</p>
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
                <p className="text-[15px] font-bold">Folio</p>
                <div className="border-b border-current my-2" />
                <p className="text-[12px] opacity-85 leading-relaxed">
                  Minimalist Playdate e-reader. Zero idle screen writes.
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
        <div className={`w-[186px] p-2.5 flex flex-col gap-1.5 ${modalShellClass}`}>
          <p className="text-[11px] font-bold uppercase tracking-wider px-1 opacity-80">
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
              className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[13px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
            >
              Del Folder
            </button>
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[13px] font-semibold border border-current ${hoverInvertBtnClass} cursor-pointer`}
          >
            Typography
          </button>
          <button
            type="button"
            onClick={onClose}
            className={`w-full text-left px-2.5 py-1.5 rounded-[4px] text-[13px] font-bold ${solidBtnClass} cursor-pointer`}
          >
            Resume
          </button>
        </div>
      </div>
    );
  }

  // 2. Bookmarks & Chapters Navigation Modal (4 roomy rows + gliding highlight)
  if (modal === 'nav') {
    const activeItems = navTab === 'bookmarks' ? bookmarks : chapters;
    const clampedSel = Math.max(0, Math.min(Math.max(0, activeItems.length - 1), selectedIndex));
    const startIdx = Math.max(
      0,
      Math.min(clampedSel - 1, Math.max(0, activeItems.length - NAV_VISIBLE_ROWS))
    );
    const localSel = Math.max(0, clampedSel - startIdx);
    const rowH = 32;
    const rowPitch = 35;

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Chapters and Bookmarks"
        data-testid="nav-modal"
      >
        <div className={`w-[364px] h-[214px] p-2.5 flex flex-col justify-between ${modalShellClass}`}>
          <div className="flex items-center justify-between pb-1.5 border-b border-current">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onChangeNavTab('bookmarks');
                  onSelectIndex(0);
                }}
                className={`px-2 py-0.5 text-[12.5px] rounded-[4px] cursor-pointer transition-colors ${
                  navTab === 'bookmarks' ? `${solidBtnClass} font-bold` : 'font-medium opacity-85'
                }`}
              >
                Bookmarks ({bookmarks.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  onChangeNavTab('chapters');
                  onSelectIndex(0);
                }}
                className={`px-2 py-0.5 text-[12.5px] rounded-[4px] cursor-pointer transition-colors ${
                  navTab === 'chapters' ? `${solidBtnClass} font-bold` : 'font-medium opacity-85'
                }`}
              >
                Chapters ({chapters.length})
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Navigation"
              className="text-[11px] font-bold px-1.5 py-0.5 border border-current rounded-[3px] cursor-pointer"
            >
              [B]
            </button>
          </div>

          <div className="relative flex-1 overflow-hidden mt-1.5">
            {activeItems.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-[13px] opacity-85 px-4">
                {navTab === 'bookmarks' ? (
                  <>
                    <p className="font-bold">No bookmarks yet.</p>
                    <p className="mt-1 text-[12px]">Hold [B] while reading to mark a page.</p>
                  </>
                ) : (
                  <p className="font-semibold">No chapters indexed in this book.</p>
                )}
              </div>
            ) : (
              <div className="relative pr-[8px]">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-0 right-[8px] rounded-[4px] bg-current folio-glide"
                  style={{
                    height: `${rowH}px`,
                    transform: `translateY(${localSel * rowPitch}px)`,
                  }}
                />
                {navTab === 'bookmarks'
                  ? bookmarks.slice(startIdx, startIdx + NAV_VISIBLE_ROWS).map((bm, localIdx) => {
                      const absIdx = startIdx + localIdx;
                      const isSel = absIdx === clampedSel;
                      return (
                        <div
                          key={`${bm.index}-${absIdx}`}
                          style={{ height: `${rowH}px`, marginBottom: '3px' }}
                          className="relative z-10 flex items-center gap-1.5 px-2"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onJumpToIndex(bm.index);
                              onClose();
                            }}
                            className={`flex-1 min-w-0 text-left text-[13px] truncate cursor-pointer ${
                              isSel
                                ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                                : 'font-medium'
                            }`}
                          >
                            <span className="font-mono-tabular font-bold mr-1">
                              {Math.round(bm.progress * 100)}%
                            </span>
                            · {bm.snippet}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteBookmark(absIdx)}
                            aria-label={`Remove bookmark ${absIdx + 1}`}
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
                    })
                  : chapters.slice(startIdx, startIdx + NAV_VISIBLE_ROWS).map((ch, localIdx) => {
                      const absIdx = startIdx + localIdx;
                      const isSel = absIdx === clampedSel;
                      return (
                        <button
                          key={`${ch.title}-${absIdx}`}
                          type="button"
                          style={{ height: `${rowH}px`, marginBottom: '3px' }}
                          onClick={() => {
                            onJumpToIndex(ch.index);
                            onClose();
                          }}
                          className={`relative z-10 w-full text-left px-2 text-[13px] truncate cursor-pointer flex items-center ${
                            isSel
                              ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                              : 'font-medium border-b border-current/20'
                          }`}
                        >
                          {ch.title}
                        </button>
                      );
                    })}

                {/* Scrollbar when > 4 items */}
                {activeItems.length > NAV_VISIBLE_ROWS && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-0 w-[3px] h-[136px]"
                  >
                    <div className="absolute left-[1px] top-0 bottom-0 w-[1px] bg-current/35" />
                    <div
                      className="absolute left-0 w-[3px] rounded-full bg-current folio-glide"
                      style={{
                        height: `${Math.max(16, Math.floor((NAV_VISIBLE_ROWS / activeItems.length) * 136))}px`,
                        transform: `translateY(${Math.floor(
                          (startIdx / Math.max(1, activeItems.length - NAV_VISIBLE_ROWS)) *
                            (136 - Math.max(16, Math.floor((NAV_VISIBLE_ROWS / activeItems.length) * 136)))
                        )}px)`,
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="pt-1 border-t border-current text-center text-[11px] font-semibold opacity-85">
            [A] Jump · [L/R] Switch · [B] Close
          </div>
        </div>
      </div>
    );
  }

  // 3. Scrollable 9-Row Typography & Display Modal (5 visible 26px rows + gliding highlight)
  if (modal === 'settings') {
    const isXtc = settings.renderMode === 'xtc2';
    const currentFamily =
      FONT_FAMILIES.find((f) => f.id === settings.fontFamilyId) ?? FONT_FAMILIES[0];
    const currentSize =
      FONT_SIZES.find((s) => s.id === settings.fontSizeId) ?? FONT_SIZES[2];
    const currentFooter =
      FOOTER_MODE_OPTIONS.find((f) => f.id === settings.footerMode) ?? FOOTER_MODE_OPTIONS[0];

    const cycleFooter = () => {
      const idx = FOOTER_MODE_OPTIONS.findIndex((f) => f.id === settings.footerMode);
      const next = FOOTER_MODE_OPTIONS[(idx + 1) % FOOTER_MODE_OPTIONS.length];
      onUpdateSettings({ footerMode: next.id });
    };
    const cycleFontFamily = () => {
      if (isXtc) return;
      const idx = FONT_FAMILIES.findIndex((f) => f.id === settings.fontFamilyId);
      const next = FONT_FAMILIES[(idx + 1) % FONT_FAMILIES.length];
      onUpdateSettings({ fontFamilyId: next.id });
    };
    const cycleFontSize = () => {
      if (isXtc) return;
      const idx = FONT_SIZES.findIndex((s) => s.id === settings.fontSizeId);
      const next = FONT_SIZES[(idx + 1) % FONT_SIZES.length];
      onUpdateSettings({ fontSizeId: next.id });
    };
    const cycleMargin = () => {
      if (isXtc) return;
      const idx = MARGIN_KEYS.indexOf(settings.marginPreset);
      onUpdateSettings({ marginPreset: MARGIN_KEYS[(idx + 1) % MARGIN_KEYS.length] });
    };
    const cycleSpacing = () => {
      if (isXtc) return;
      const idx = SPACING_KEYS.indexOf(settings.spacingPreset);
      onUpdateSettings({ spacingPreset: SPACING_KEYS[(idx + 1) % SPACING_KEYS.length] });
    };

    const rows = [
      { label: 'Footer HUD', value: currentFooter.label, disabled: false, onClick: cycleFooter },
      {
        label: 'HUD Size',
        value: settings.hudLarge ? 'Large' : 'Standard',
        disabled: settings.footerMode === 'hidden',
        onClick: () =>
          settings.footerMode !== 'hidden' && onUpdateSettings({ hudLarge: !settings.hudLarge }),
      },
      {
        label: 'Font Family',
        value: isXtc ? 'Fixed (XTC2)' : currentFamily.name,
        disabled: isXtc,
        onClick: cycleFontFamily,
      },
      {
        label: 'Font Size',
        value: isXtc ? 'Fixed (XTC2)' : currentSize.label,
        disabled: isXtc,
        onClick: cycleFontSize,
      },
      {
        label: 'Margins',
        value: isXtc ? 'Fixed (XTC2)' : MARGIN_PRESET_MAP[settings.marginPreset].label,
        disabled: isXtc,
        onClick: cycleMargin,
      },
      {
        label: 'Line Spacing',
        value: isXtc ? 'Fixed (XTC2)' : SPACING_PRESET_MAP[settings.spacingPreset].label,
        disabled: isXtc,
        onClick: cycleSpacing,
      },
      {
        label: 'Hyphenation',
        value: isXtc ? 'Baked (XTC2)' : settings.hyphenationEnabled ? 'On' : 'Off',
        disabled: isXtc,
        onClick: () =>
          !isXtc && onUpdateSettings({ hyphenationEnabled: !settings.hyphenationEnabled }),
      },
      {
        label: 'Guide Dots',
        value: settings.guideDots ? 'On' : 'Off',
        disabled: false,
        onClick: () => onUpdateSettings({ guideDots: !settings.guideDots }),
      },
      {
        label: 'Dark Mode',
        value: settings.darkMode ? 'Inverted' : 'Paper',
        disabled: false,
        onClick: () => onUpdateSettings({ darkMode: !settings.darkMode }),
      },
    ];

    const clampedSel = Math.max(0, Math.min(rows.length - 1, selectedIndex));
    const startIdx = Math.max(
      0,
      Math.min(clampedSel - 2, Math.max(0, rows.length - SETTINGS_VISIBLE_ROWS))
    );
    const visibleRows = rows.slice(startIdx, startIdx + SETTINGS_VISIBLE_ROWS);
    const localSel = clampedSel - startIdx;
    const rowH = 26;
    const rowPitch = 28;
    const trackH = 138;
    const thumbH = Math.floor((SETTINGS_VISIBLE_ROWS / rows.length) * trackH);
    const thumbY = Math.floor(
      (startIdx / Math.max(1, rows.length - SETTINGS_VISIBLE_ROWS)) * (trackH - thumbH)
    );

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Typography and Display"
        data-testid="settings-modal"
      >
        <div className={`w-[364px] h-[218px] px-2.5 py-2 flex flex-col justify-between ${modalShellClass}`}>
          <div className="flex items-center justify-between pb-1 border-b border-current">
            <span className="text-[14px] font-bold">Typography &amp; Display</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Typography"
              className="text-[11px] font-bold px-1.5 py-0.5 border border-current rounded-[3px] cursor-pointer"
            >
              [B]
            </button>
          </div>

          <div className="relative flex-1 mt-1.5 pr-[8px]">
            {/* Gliding 26px Selection Highlight */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-[8px] rounded-[4px] bg-current folio-glide"
              style={{
                height: `${rowH}px`,
                transform: `translateY(${localSel * rowPitch}px)`,
              }}
              data-testid="settings-selection-pill"
            />

            {visibleRows.map((r, visIdx) => {
              const absIdx = startIdx + visIdx;
              const isSel = absIdx === clampedSel;
              return (
                <button
                  key={r.label}
                  type="button"
                  disabled={r.disabled}
                  onClick={() => {
                    onSelectIndex(absIdx);
                    r.onClick();
                  }}
                  style={{ height: `${rowH}px`, marginBottom: '2px' }}
                  className={`relative z-10 w-full px-2 rounded-[4px] flex items-center justify-between text-[13px] transition-colors duration-100 ${
                    r.disabled
                      ? 'opacity-45 cursor-not-allowed'
                      : 'cursor-pointer'
                  } ${
                    isSel
                      ? 'text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                      : ''
                  }`}
                >
                  <span className={isSel ? 'font-bold' : 'font-medium'}>{r.label}</span>
                  <span className="font-semibold font-mono-tabular whitespace-nowrap">
                    {r.disabled ? r.value : `< ${r.value} >`}
                  </span>
                </button>
              );
            })}

            {/* Right-edge scroll position track */}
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
          </div>

          <div className="pt-1 border-t border-current flex items-center justify-between text-[11px] font-semibold opacity-85">
            <span>[U/D] Scroll ({clampedSel + 1}/{rows.length})</span>
            <span>[L/R] Change · [B] Close</span>
          </div>
        </div>
      </div>
    );
  }

  // 4. Move Book to Folder Modal (larger text + gliding selection)
  if (modal === 'folder-assign' && assignTargetBook) {
    const options: Array<{ label: string; value: string | null; active: boolean }> = [
      { label: 'None (Remove)', value: null, active: !assignedFolderName },
      ...folders.map((folder) => ({
        label: folder,
        value: folder,
        active: assignedFolderName === folder,
      })),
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

    return (
      <div
        className="absolute inset-0 z-20 flex items-center justify-center p-2 bg-[#B7B5AD]/88 [.playdate-lcd-inverted_&]:bg-[#1A1918]/88"
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Move Book to Folder"
        data-testid="folder-assign-modal"
      >
        <div className={`w-[316px] h-[206px] p-2.5 flex flex-col justify-between ${modalShellClass}`}>
          <div className="flex items-center justify-between pb-1.5 border-b border-current">
            <span className="text-[13.5px] font-bold truncate pr-2">Move to Folder</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Move Modal"
              className="text-[11px] font-bold px-1.5 py-0.5 border border-current rounded-[3px] cursor-pointer shrink-0"
            >
              [B]
            </button>
          </div>
          <div className="relative flex-1 mt-1.5">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-0 right-0 rounded-[4px] bg-current folio-glide"
              style={{
                height: `${rowH}px`,
                transform: `translateY(${localSel * rowPitch}px)`,
              }}
            />
            {visibleOpts.map((opt, visIdx) => {
              const absIdx = startIdx + visIdx;
              const isSel = absIdx === clampedSel;
              return (
                <button
                  key={opt.label}
                  type="button"
                  style={{ height: `${rowH}px`, marginBottom: '2px' }}
                  onClick={() => {
                    onAssignFolder(assignTargetBook, opt.value);
                    onClose();
                  }}
                  className={`relative z-10 w-full text-left px-2 rounded-[4px] text-[13px] cursor-pointer flex items-center ${
                    isSel
                      ? 'font-bold text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                      : 'font-medium'
                  }`}
                >
                  {opt.active ? '> ' : '  '}
                  {opt.label}
                </button>
              );
            })}
          </div>
          <div className="pt-1 border-t border-current text-center text-[11px] font-semibold opacity-85">
            [A] Assign · [B] Cancel
          </div>
        </div>
      </div>
    );
  }

  // 5. New Folder Keyboard Input Modal
  if (modal === 'new-folder') {
    const handleSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const trimmed = folderNameInput.trim();
      if (!trimmed) {
        setFolderError('Enter a folder name first.');
        return;
      }
      if (folders.some((f) => f.toLowerCase() === trimmed.toLowerCase())) {
        setFolderError('That folder already exists.');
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
        style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
        role="dialog"
        aria-label="Create New Folder"
        data-testid="new-folder-modal"
      >
        <form onSubmit={handleSubmit} className={`w-[300px] p-3 flex flex-col gap-2.5 ${modalShellClass}`}>
          <p className="text-[14px] font-bold text-center">New Shelf Folder</p>
          <label htmlFor="folio-folder-name" className="sr-only">
            Folder name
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

  return null;
};
