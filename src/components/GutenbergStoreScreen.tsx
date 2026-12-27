import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { DEVICE_HEIGHT, DEVICE_WIDTH, type BookEntry } from '../types';
import {
  GUTENBERG_STORE_TABS,
  buildGutenbergSearchPath,
  fetchGutendexCatalog,
  formatGutenbergCount,
  type GutenbergBookItem,
  type GutenbergCatalogPage,
} from '../lib/gutenbergStore';
import { ControlPrompt } from './PlaydateButtonIcon';

export interface GutenbergStoreHandle {
  up: () => void;
  down: () => void;
  left: () => void;
  right: () => void;
  a: () => void;
  b: () => void;
  crankDelta: (deltaDeg: number) => void;
}

export interface GutenbergStoreScreenProps {
  installedBooks: BookEntry[];
  onClose: () => void;
  onOpenInstalledBook: (book: BookEntry) => void;
}

type StoreRow =
  | { kind: 'searchPrompt'; label: string }
  | { kind: 'prevPage'; label: string }
  | { kind: 'book'; book: GutenbergBookItem }
  | { kind: 'nextPage'; label: string };

const VISIBLE_ROWS = 4;

export const GutenbergStoreScreen = forwardRef<GutenbergStoreHandle, GutenbergStoreScreenProps>(
  function GutenbergStoreScreen({ installedBooks, onClose, onOpenInstalledBook }, ref) {
  const [tabIdx, setTabIdx] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearchInput, setShowSearchInput] = useState(false);
  const [draftQuery, setDraftQuery] = useState('');
  const [catalog, setCatalog] = useState<GutenbergCatalogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState(0);
  const [detailBook, setDetailBook] = useState<GutenbergBookItem | null>(null);
  const [detailNote, setDetailNote] = useState<string | null>(null);
  const cacheRef = useRef<Map<string, GutenbergCatalogPage>>(new Map());
  const abortRef = useRef<AbortController | null>(null);
  const crankAccumRef = useRef(0);

  const activeTab = GUTENBERG_STORE_TABS[tabIdx] ?? GUTENBERG_STORE_TABS[0];

  const findInstalled = (item: GutenbergBookItem): BookEntry | null => {
    const normTitle = item.title.trim().toLowerCase();
    const relTarget = item.destPath.slice(6).toLowerCase();
    for (const b of installedBooks) {
      if (b.filename.toLowerCase() === relTarget) return b;
      if (normTitle.length >= 4 && b.name.trim().toLowerCase() === normTitle) return b;
    }
    return null;
  };

  const loadPath = (path: string, nextPage: number, force = false) => {
    abortRef.current?.abort();
    setErrorMsg(null);
    setPageNum(nextPage);
    setSelectedRow(0);

    if (!force && cacheRef.current.has(path)) {
      setCatalog(cacheRef.current.get(path) ?? null);
      setLoading(false);
      return;
    }

    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    setCatalog(null);
    const defaultTag =
      !activeTab.isSearch && activeTab.id !== 'popular' ? activeTab.label : undefined;
    fetchGutendexCatalog(path, ac.signal, defaultTag)
      .then((res) => {
        if (ac.signal.aborted) return;
        cacheRef.current.set(path, res);
        setCatalog(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        setLoading(false);
        setErrorMsg(err instanceof Error ? err.message : 'Network error');
      });
  };

  useEffect(() => {
    if (activeTab.isSearch) {
      if (searchQuery.trim()) {
        loadPath(buildGutenbergSearchPath(searchQuery), 1);
      } else {
        abortRef.current?.abort();
        setLoading(false);
        setErrorMsg(null);
        setCatalog(null);
        setSelectedRow(0);
      }
    } else if (activeTab.path) {
      loadPath(activeTab.path, 1);
    }
    return () => {
      abortRef.current?.abort();
    };
  }, [tabIdx, searchQuery]);

  const rows: StoreRow[] = useMemo(() => {
    const out: StoreRow[] = [];
    if (activeTab.isSearch) {
      out.push({
        kind: 'searchPrompt',
        label: searchQuery.trim()
          ? `Search: "${searchQuery.trim()}"`
          : 'Search by title or author...',
      });
    }
    if (catalog?.prevPath) {
      out.push({ kind: 'prevPage', label: `<- Previous Page (Pg ${Math.max(1, pageNum - 1)})` });
    }
    for (const item of catalog?.items ?? []) {
      out.push({ kind: 'book', book: item });
    }
    if (catalog?.nextPath) {
      out.push({ kind: 'nextPage', label: `Next Page (Pg ${pageNum + 1}) ->` });
    }
    return out;
  }, [activeTab.isSearch, searchQuery, catalog, pageNum]);

  const safeSel = Math.max(0, Math.min(Math.max(0, rows.length - 1), selectedRow));
  const scrollTop = Math.max(
    0,
    Math.min(Math.max(0, rows.length - VISIBLE_ROWS), Math.max(0, safeSel - 1))
  );
  const visibleSlice = rows.slice(scrollTop, scrollTop + VISIBLE_ROWS);

  const activateRow = (row: StoreRow | undefined) => {
    if (!row) return;
    if (row.kind === 'searchPrompt') {
      setDraftQuery(searchQuery);
      setShowSearchInput(true);
    } else if (row.kind === 'prevPage' && catalog?.prevPath) {
      loadPath(catalog.prevPath, Math.max(1, pageNum - 1));
    } else if (row.kind === 'nextPage' && catalog?.nextPath) {
      loadPath(catalog.nextPath, pageNum + 1);
    } else if (row.kind === 'book') {
      setDetailBook(row.book);
      setDetailNote(null);
    }
  };

  const handleActionsRef = useRef<GutenbergStoreHandle>({
    up: () => {},
    down: () => {},
    left: () => {},
    right: () => {},
    a: () => {},
    b: () => {},
    crankDelta: () => {},
  });
  handleActionsRef.current = {
    up: () => {
      if (showSearchInput || detailBook || rows.length === 0) return;
      setSelectedRow((r) => (r - 1 + rows.length) % rows.length);
    },
    down: () => {
      if (showSearchInput || detailBook || rows.length === 0) return;
      setSelectedRow((r) => (r + 1) % rows.length);
    },
    left: () => {
      if (showSearchInput || detailBook) return;
      setTabIdx((i) => (i - 1 + GUTENBERG_STORE_TABS.length) % GUTENBERG_STORE_TABS.length);
    },
    right: () => {
      if (showSearchInput || detailBook) return;
      setTabIdx((i) => (i + 1) % GUTENBERG_STORE_TABS.length);
    },
    a: () => {
      if (showSearchInput || loading) return;
      if (detailBook) {
        const inst = findInstalled(detailBook);
        if (inst) {
          onOpenInstalledBook(inst);
        } else {
          setDetailNote('Streams directly to books/ over Wi-Fi on Playdate OS 2.7+.');
        }
      } else if (errorMsg) {
        if (activeTab.isSearch && searchQuery.trim()) {
          loadPath(buildGutenbergSearchPath(searchQuery), 1, true);
        } else if (activeTab.path) {
          loadPath(activeTab.path, pageNum, true);
        }
      } else if (activeTab.isSearch && !searchQuery.trim()) {
        setDraftQuery(searchQuery);
        setShowSearchInput(true);
      } else {
        activateRow(rows[safeSel]);
      }
    },
    b: () => {
      if (showSearchInput) {
        setShowSearchInput(false);
        return;
      }
      if (detailBook) {
        setDetailBook(null);
        setDetailNote(null);
      } else {
        onClose();
      }
    },
    crankDelta: (deltaDeg: number) => {
      if (showSearchInput || detailBook || rows.length === 0) return;
      crankAccumRef.current += deltaDeg;
      if (Math.abs(crankAccumRef.current) >= 40) {
        const dir = crankAccumRef.current > 0 ? 1 : -1;
        crankAccumRef.current = 0;
        setSelectedRow((r) => (r + dir + rows.length) % rows.length);
      }
    },
  };

  useImperativeHandle(
    ref,
    () => ({
      up: () => handleActionsRef.current.up(),
      down: () => handleActionsRef.current.down(),
      left: () => handleActionsRef.current.left(),
      right: () => handleActionsRef.current.right(),
      a: () => handleActionsRef.current.a(),
      b: () => handleActionsRef.current.b(),
      crankDelta: (deltaDeg: number) => handleActionsRef.current.crankDelta(deltaDeg),
    }),
    []
  );

  const installedDetail = detailBook ? findInstalled(detailBook) : null;

  return (
    <div
      style={{ width: DEVICE_WIDTH, height: DEVICE_HEIGHT }}
      className="relative flex flex-col bg-[#B7B5AD] text-[#1A1918] [.playdate-lcd-inverted_&]:bg-[#1A1918] [.playdate-lcd-inverted_&]:text-[#B7B5AD] select-none overflow-hidden"
      data-testid="gutenberg-store-screen"
    >
      {/* Header */}
      <div className="h-[18px] px-3 flex items-center justify-between text-[11px] leading-none shrink-0">
        <span className="font-bold">Gutenberg Store</span>
        <span className="font-mono-tabular opacity-85">
          {catalog && !loading ? `Pg ${pageNum} · Wi-Fi` : 'Wi-Fi: Ready'}
        </span>
      </div>

      {/* Category Tab Strip */}
      <div className="h-[20px] px-2 border-b border-current flex items-center gap-1 shrink-0">
        {GUTENBERG_STORE_TABS.map((t, i) => {
          const active = i === tabIdx;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setDetailBook(null);
                setTabIdx(i);
              }}
              className={`px-1.5 py-[1px] rounded-[3px] text-[11px] leading-tight cursor-pointer ${
                active
                  ? 'bg-current font-bold'
                  : 'opacity-80 hover:opacity-100'
              }`}
            >
              <span
                className={
                  active
                    ? 'text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                    : ''
                }
              >
                {t.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Main Content */}
      <div className="relative flex-1 overflow-hidden">
        {loading ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-2">
            <div className="text-[13px] font-bold">Connecting to Project Gutenberg...</div>
            <div className="text-[11px] opacity-80">
              {activeTab.isSearch ? `Searching "${searchQuery}"` : `Loading ${activeTab.label}...`}
            </div>
            <div className="w-[220px] h-[8px] border border-current rounded-[2px] overflow-hidden">
              <div className="h-full w-1/3 bg-current animate-pulse" />
            </div>
          </div>
        ) : errorMsg ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1.5">
            <div className="text-[13px] font-bold">Could Not Reach Store</div>
            <div className="text-[11px] opacity-80">{errorMsg}</div>
            <button
              type="button"
              onClick={() => {
                if (activeTab.isSearch && searchQuery.trim()) {
                  loadPath(buildGutenbergSearchPath(searchQuery), 1, true);
                } else if (activeTab.path) {
                  loadPath(activeTab.path, pageNum, true);
                }
              }}
              className="mt-1 px-2.5 py-0.5 border border-current rounded-[3px] text-[11px] font-bold cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : activeTab.isSearch && !searchQuery.trim() ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1.5">
            <div className="text-[13px] font-bold">Search Project Gutenberg</div>
            <div className="text-[11px] opacity-85">
              Browse 70,000+ free public-domain EPUBs.
            </div>
            <button
              type="button"
              onClick={() => {
                setDraftQuery(searchQuery);
                setShowSearchInput(true);
              }}
              className="mt-1 px-3 py-1 border border-current rounded-[3px] text-[11px] font-bold cursor-pointer"
            >
              Type Title or Author
            </button>
          </div>
        ) : rows.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1">
            <div className="text-[13px] font-bold">No Books Found</div>
            <div className="text-[11px] opacity-80">Try another genre or search term.</div>
          </div>
        ) : (
          <div className="h-full px-2.5 pt-0.5 flex flex-col gap-[4px]">
            {visibleSlice.map((r, visIdx) => {
              const absIdx = scrollTop + visIdx;
              const isSel = absIdx === safeSel;
              return (
                <button
                  key={r.kind === 'book' ? `b-${r.book.id}` : `${r.kind}-${absIdx}`}
                  type="button"
                  onClick={() => {
                    setSelectedRow(absIdx);
                    activateRow(r);
                  }}
                  className={`w-full h-[40px] px-2 rounded-[4px] text-left flex flex-col justify-center cursor-pointer ${
                    isSel
                      ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
                      : ''
                  }`}
                >
                  {r.kind === 'book' ? (
                    <>
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span className={`text-[12.5px] leading-tight truncate ${isSel ? 'font-bold' : 'font-semibold'}`}>
                          {r.book.title}
                        </span>
                        <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                          {findInstalled(r.book)
                            ? 'Saved'
                            : r.book.downloads > 0
                              ? formatGutenbergCount(r.book.downloads)
                              : `#${r.book.id}`}
                        </span>
                      </div>
                      <div className="text-[10.5px] leading-tight truncate opacity-85">
                        {r.book.author}
                        {r.book.tags[0] ? ` · ${r.book.tags[0]}` : ''}
                      </div>
                    </>
                  ) : (
                    <span className={`text-[12.5px] truncate ${isSel ? 'font-bold' : 'font-semibold'}`}>
                      {r.label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Control Prompt */}
      <div className="h-[20px] border-t border-current px-2 flex items-center justify-between text-[10.5px] shrink-0">
        <ControlPrompt text="[U/D] Browse · [L/R] Genre · [A] Open · [B] Library" />
        <button
          type="button"
          onClick={onClose}
          className="text-[10px] font-bold underline cursor-pointer ml-1 shrink-0"
        >
          Back
        </button>
      </div>

      {/* Book Detail & Download Card */}
      {detailBook && (
        <div
          className="absolute inset-0 bg-black/35 flex items-center justify-center p-3"
          data-testid="gutenberg-detail-card"
        >
          <div className="w-[356px] h-[208px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_0_currentColor] p-3 flex flex-col justify-between">
            <div>
              <div className="text-[13.5px] font-bold leading-snug line-clamp-2">
                {detailBook.title}
              </div>
              <div className="text-[11px] opacity-85 truncate mt-0.5">{detailBook.author}</div>
              <div className="border-t border-current my-1.5" />
              <div className="text-[10.5px] font-mono-tabular">
                PG #{detailBook.id} · {detailBook.lang} ·{' '}
                {detailBook.downloads > 0
                  ? `${formatGutenbergCount(detailBook.downloads)} downloads`
                  : 'Project Gutenberg'}
              </div>
              <div className="text-[10.5px] opacity-85 line-clamp-2 mt-0.5">
                {detailBook.tags.length > 0 ? detailBook.tags.join(' · ') : 'Public Domain Classic'}
              </div>
            </div>

            <div className="border border-current rounded-[4px] px-2.5 py-1.5 text-[11px]">
              {detailNote ? (
                <div className="leading-snug">{detailNote}</div>
              ) : installedDetail ? (
                <div>
                  <div className="font-bold">In your Folio library.</div>
                  <div className="opacity-85">Press A or click Open to start reading.</div>
                </div>
              ) : (
                <div>
                  <div className="font-bold">Free Public-Domain EPUB</div>
                  <div className="opacity-85">Downloads to books/ over Playdate Wi-Fi.</div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between text-[11px]">
              <ControlPrompt
                text={installedDetail ? '[A] Read Now · [B] Back' : '[A] Download EPUB · [B] Back'}
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (installedDetail) {
                      onOpenInstalledBook(installedDetail);
                    } else {
                      setDetailNote('Streams directly to books/ over Wi-Fi on Playdate OS 2.7+.');
                    }
                  }}
                  className="px-2 py-0.5 border border-current rounded-[3px] font-bold cursor-pointer"
                >
                  {installedDetail ? 'Open' : 'Download'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDetailBook(null);
                    setDetailNote(null);
                  }}
                  className="px-2 py-0.5 border border-current rounded-[3px] cursor-pointer"
                >
                  Back
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Search Keyboard Overlay */}
      {showSearchInput && (
        <div className="absolute inset-0 bg-black/35 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setShowSearchInput(false);
              setSearchQuery(draftQuery.trim());
            }}
            className="w-[330px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] p-3 flex flex-col gap-2"
          >
            <div className="text-[13px] font-bold">Search Project Gutenberg</div>
            <input
              type="text"
              autoFocus
              value={draftQuery}
              onChange={(e) => setDraftQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setShowSearchInput(false);
                }
              }}
              placeholder="Title or author..."
              className="w-full px-2 py-1 text-[12px] bg-transparent border border-current rounded-[3px] outline-none"
            />
            <div className="flex justify-end gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => setShowSearchInput(false)}
                className="px-2.5 py-0.5 border border-current rounded-[3px] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-2.5 py-0.5 border border-current rounded-[3px] font-bold cursor-pointer"
              >
                Search
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
});
