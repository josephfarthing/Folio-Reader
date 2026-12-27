import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { DEVICE_HEIGHT, DEVICE_WIDTH, type BookEntry } from '../types';
import {
  buildCalibreSearchPath,
  encodeBasicAuthHeader,
  fetchCalibreOpdsFeed,
  MAX_OPDS_CATALOGUES,
  normalizeCalibreServerUrl,
  OPDS_CATALOGUE_PRESETS,
  type CalibreBookItem,
  type CalibreNavItem,
  type CalibreOpdsFeed,
  type NormalizedCalibreServer,
  type OpdsCataloguePreset,
  type SavedOpdsCatalogue,
} from '../lib/calibreOpds';
import { ControlPrompt } from './PlaydateButtonIcon';

export interface CalibreSyncHandle {
  up: () => void;
  down: () => void;
  left: () => void;
  right: () => void;
  a: () => void;
  b: () => void;
  crankDelta: (deltaDeg: number) => void;
}

export type OpdsTabId = 'browse' | 'search' | 'server' | 'presets';

export interface CalibreSyncScreenProps {
  installedBooks: BookEntry[];
  catalogues: SavedOpdsCatalogue[];
  activeCatalogueId: string;
  initialTab?: OpdsTabId;
  initialPresetAddMode?: boolean;
  onUpdateCatalogue: (catalogue: SavedOpdsCatalogue) => void;
  onApplyPreset: (preset: OpdsCataloguePreset, addNew: boolean) => SavedOpdsCatalogue;
  onRemoveCatalogue: (catalogueId: string) => void;
  onImportDownloadedFile: (file: File) => Promise<void>;
  onClose: () => void;
  onOpenInstalledBook: (book: BookEntry) => void;
}

const OPDS_TABS: ReadonlyArray<{ id: OpdsTabId; label: string }> = [
  { id: 'browse', label: 'Browse' },
  { id: 'search', label: 'Search' },
  { id: 'server', label: 'Server' },
  { id: 'presets', label: 'Presets' },
];

type OpdsRow =
  | { kind: 'preset'; preset: OpdsCataloguePreset }
  | { kind: 'field'; field: 'name' | 'url' | 'user' | 'pass'; label: string; value: string }
  | { kind: 'connect'; label: string; value: string }
  | { kind: 'remove'; label: string; value: string }
  | { kind: 'searchPrompt'; label: string }
  | { kind: 'back'; label: string }
  | { kind: 'prevPage'; label: string }
  | { kind: 'nav'; nav: CalibreNavItem }
  | { kind: 'book'; book: CalibreBookItem }
  | { kind: 'nextPage'; label: string };

const VISIBLE_ROWS = 4;

export const CalibreSyncScreen = forwardRef<CalibreSyncHandle, CalibreSyncScreenProps>(
  function CalibreSyncScreen(
    {
      installedBooks,
      catalogues,
      activeCatalogueId,
      initialTab,
      initialPresetAddMode = false,
      onUpdateCatalogue,
      onApplyPreset,
      onRemoveCatalogue,
      onImportDownloadedFile,
      onClose,
      onOpenInstalledBook,
    },
    ref
  ) {
    const activeCat: SavedOpdsCatalogue = useMemo(() => {
      return (
        catalogues.find((c) => c.id === activeCatalogueId) ??
        catalogues[0] ?? {
          id: 'calibre',
          name: 'Calibre Sync',
          url: '',
          username: '',
          presetId: 'calibre',
        }
      );
    }, [catalogues, activeCatalogueId]);

    const activePreset = useMemo(
      () => OPDS_CATALOGUE_PRESETS.find((p) => p.id === activeCat.presetId),
      [activeCat.presetId]
    );

    const server: NormalizedCalibreServer | null = useMemo(
      () => normalizeCalibreServerUrl(activeCat.url),
      [activeCat.url]
    );

    const resolveInitialTabIdx = (): number => {
      if (initialTab) {
        const idx = OPDS_TABS.findIndex((t) => t.id === initialTab);
        if (idx >= 0) return idx;
      }
      if (initialPresetAddMode) return 3;
      return server ? 0 : 2;
    };

    const [tabIdx, setTabIdx] = useState<number>(resolveInitialTabIdx);
    const [presetAddMode, setPresetAddMode] = useState<boolean>(initialPresetAddMode);
    const [passwordsByCat, setPasswordsByCat] = useState<Record<string, string>>({});
    const [pageNum, setPageNum] = useState<number>(1);
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [stack, setStack] = useState<Array<{ label: string; path: string }>>(() =>
      server ? [{ label: activeCat.name, path: server.opdsPath }] : []
    );
    const [feed, setFeed] = useState<CalibreOpdsFeed | null>(null);
    const [loading, setLoading] = useState<boolean>(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    const [selectedRow, setSelectedRow] = useState<number>(0);
    const [detailBook, setDetailBook] = useState<CalibreBookItem | null>(null);
    const [downloading, setDownloading] = useState<boolean>(false);
    const [detailMsg, setDetailMsg] = useState<string | null>(null);
    const [detailError, setDetailError] = useState<string | null>(null);

    const [editModal, setEditModal] = useState<
      null | {
        kind: 'name' | 'url' | 'user' | 'pass' | 'search';
        title: string;
        placeholder: string;
        hint?: string;
      }
    >(null);
    const [draftInput, setDraftInput] = useState<string>('');

    const cacheRef = useRef<Map<string, CalibreOpdsFeed>>(new Map());
    const abortRef = useRef<AbortController | null>(null);
    const crankAccumRef = useRef<number>(0);
    const skipNextEffectLoadRef = useRef<boolean>(false);

    const password = passwordsByCat[activeCat.id] ?? '';
    const activeTab = OPDS_TABS[tabIdx] ?? OPDS_TABS[0];

    // Reset stack & transient state when switching active catalogue
    const prevCatIdRef = useRef<string>(activeCat.id);
    useEffect(() => {
      if (prevCatIdRef.current !== activeCat.id) {
        prevCatIdRef.current = activeCat.id;
        abortRef.current?.abort();
        setSearchQuery('');
        setFeed(null);
        setErrorMsg(null);
        setDetailBook(null);
        setSelectedRow(0);
        const srv = normalizeCalibreServerUrl(activeCat.url);
        setStack(srv ? [{ label: activeCat.name, path: srv.opdsPath }] : []);
      }
    }, [activeCat.id, activeCat.name, activeCat.url]);

    const findInstalled = (item: CalibreBookItem): BookEntry | null => {
      const normTitle = item.title.trim().toLowerCase();
      const relTarget = item.destPath.slice(6).toLowerCase();
      for (const b of installedBooks) {
        if (b.filename.toLowerCase() === relTarget) return b;
        if (normTitle.length >= 4 && b.name.trim().toLowerCase() === normTitle) return b;
      }
      return null;
    };

    const loadPath = (
      srv: NormalizedCalibreServer,
      path: string,
      nextPage: number,
      force = false,
      authUser = activeCat.username,
      authPass = password
    ) => {
      abortRef.current?.abort();
      setErrorMsg(null);
      setPageNum(nextPage);
      setSelectedRow(0);

      const cacheKey = `${activeCat.id}:${srv.displayHost}:${path}`;
      if (!force && cacheRef.current.has(cacheKey)) {
        setFeed(cacheRef.current.get(cacheKey) ?? null);
        setLoading(false);
        return;
      }

      const ac = new AbortController();
      abortRef.current = ac;
      setLoading(true);
      setFeed(null);

      fetchCalibreOpdsFeed(srv, path, {
        username: authUser,
        password: authPass,
        signal: ac.signal,
      })
        .then((res) => {
          if (ac.signal.aborted) return;
          cacheRef.current.set(cacheKey, res);
          setFeed(res);
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted) return;
          setLoading(false);
          setErrorMsg(err instanceof Error ? err.message : 'Could not reach OPDS catalogue.');
        });
    };

    const connectRoot = (force = false, overrideCat?: SavedOpdsCatalogue) => {
      const targetCat = overrideCat ?? activeCat;
      const targetSrv = normalizeCalibreServerUrl(targetCat.url);
      if (!targetSrv) {
        setTabIdx(2);
        return;
      }
      const rootStack = [{ label: targetCat.name, path: targetSrv.opdsPath }];
      setStack(rootStack);
      if (tabIdx !== 0 || targetCat.id !== activeCat.id) {
        skipNextEffectLoadRef.current = true;
      }
      setTabIdx(0);
      loadPath(
        targetSrv,
        targetSrv.opdsPath,
        1,
        force,
        targetCat.username,
        passwordsByCat[targetCat.id] ?? ''
      );
    };

    useEffect(() => {
      if (skipNextEffectLoadRef.current) {
        skipNextEffectLoadRef.current = false;
        return;
      }
      if (activeTab.id === 'server' || activeTab.id === 'presets') {
        abortRef.current?.abort();
        setLoading(false);
        setErrorMsg(null);
        setSelectedRow(0);
        return;
      }
      if (!server) {
        setTabIdx(2);
        return;
      }
      if (activeTab.id === 'search') {
        if (searchQuery.trim()) {
          loadPath(server, buildCalibreSearchPath(server, searchQuery, feed?.searchTemplate), 1);
        } else {
          abortRef.current?.abort();
          setLoading(false);
          setErrorMsg(null);
          setFeed(null);
          setSelectedRow(0);
        }
      } else {
        const top = stack[stack.length - 1] ?? { label: activeCat.name, path: server.opdsPath };
        if (stack.length === 0) {
          setStack([top]);
        }
        loadPath(server, top.path, 1);
      }
      return () => {
        abortRef.current?.abort();
      };
    }, [tabIdx, searchQuery, activeCat.id]);

    const handleDownloadDetailBook = async (item: CalibreBookItem) => {
      if (!server || downloading) return;
      setDownloading(true);
      setDetailError(null);
      setDetailMsg(`Downloading ${item.formatLabel}...`);
      try {
        const headers: Record<string, string> = {};
        const auth = encodeBasicAuthHeader(activeCat.username, password);
        if (auth) headers.Authorization = auth;
        const resp = await fetch(item.downloadUrl, { headers });
        if (!resp.ok) {
          throw new Error(`Server returned HTTP ${resp.status}.`);
        }
        const blob = await resp.blob();
        const filename = item.destPath.replace(/^books\//, '');
        const file = new File([blob], filename, { type: blob.type || 'application/epub+zip' });
        await onImportDownloadedFile(file);
        setDownloading(false);
        setDetailBook(null);
        onClose();
      } catch (err: unknown) {
        setDownloading(false);
        setDetailMsg(null);
        setDetailError(
          err instanceof Error
            ? err.message
            : 'Download blocked by browser CORS. Playdate hardware downloads directly over Wi-Fi.'
        );
      }
    };

    const rows: OpdsRow[] = useMemo(() => {
      if (activeTab.id === 'presets') {
        return OPDS_CATALOGUE_PRESETS.map((preset) => ({ kind: 'preset', preset }));
      }
      if (activeTab.id === 'server') {
        const isPatrons = activeCat.presetId === 'standard-ebooks-patrons';
        const out: OpdsRow[] = [
          {
            kind: 'field',
            field: 'name',
            label: 'Catalogue Name',
            value: activeCat.name || 'Custom OPDS',
          },
          {
            kind: 'field',
            field: 'url',
            label: 'Server / Feed URL',
            value: activeCat.url.trim() || 'Not set (e.g. 192.168.1.50:8080)',
          },
          {
            kind: 'field',
            field: 'user',
            label: isPatrons ? 'Patrons Email' : 'Username',
            value:
              activeCat.username.trim() ||
              (isPatrons ? 'Required for Patrons Circle' : 'None (optional)'),
          },
          {
            kind: 'field',
            field: 'pass',
            label: 'Password',
            value: password
              ? 'Entered for session'
              : isPatrons
                ? 'Leave blank for Patrons'
                : 'None (optional)',
          },
          {
            kind: 'connect',
            label: `Connect to ${activeCat.name || 'Catalogue'}`,
            value: server
              ? `Open ${server.displayHost}${server.opdsPath}`
              : 'Enter a server or feed URL above first',
          },
        ];
        if (catalogues.length > 1) {
          out.push({
            kind: 'remove',
            label: 'Remove Catalogue',
            value: `Delete "${activeCat.name}" from Stores & Sync`,
          });
        }
        return out;
      }

      const out: OpdsRow[] = [];
      if (activeTab.id === 'search') {
        out.push({
          kind: 'searchPrompt',
          label: searchQuery.trim()
            ? `Search: "${searchQuery.trim()}"`
            : `Search ${activeCat.name} by title or author...`,
        });
      }
      if (activeTab.id === 'browse' && stack.length > 1) {
        const parent = stack[stack.length - 2];
        out.push({ kind: 'back', label: `<- Back to ${parent?.label ?? activeCat.name}` });
      }
      if (feed?.prevPath) {
        out.push({ kind: 'prevPage', label: `<- Previous Page (Pg ${Math.max(1, pageNum - 1)})` });
      }
      for (const nav of feed?.navItems ?? []) {
        out.push({ kind: 'nav', nav });
      }
      for (const book of feed?.books ?? []) {
        out.push({ kind: 'book', book });
      }
      if (feed?.nextPath) {
        out.push({ kind: 'nextPage', label: `Next Page (Pg ${pageNum + 1}) ->` });
      }
      return out;
    }, [
      activeTab.id,
      activeCat,
      password,
      server,
      catalogues.length,
      searchQuery,
      stack,
      feed,
      pageNum,
    ]);

    const safeSel = Math.max(0, Math.min(Math.max(0, rows.length - 1), selectedRow));
    const scrollTop = Math.max(
      0,
      Math.min(Math.max(0, rows.length - VISIBLE_ROWS), Math.max(0, safeSel - 1))
    );
    const visibleSlice = rows.slice(scrollTop, scrollTop + VISIBLE_ROWS);

    const openFieldEditor = (kind: 'name' | 'url' | 'user' | 'pass' | 'search') => {
      const isPatrons = activeCat.presetId === 'standard-ebooks-patrons';
      if (kind === 'name') {
        setDraftInput(activeCat.name);
        setEditModal({
          kind: 'name',
          title: 'Catalogue Display Name',
          placeholder: 'e.g. Home Calibre or Kavita',
        });
      } else if (kind === 'url') {
        setDraftInput(activeCat.url || 'http://192.168.');
        setEditModal({
          kind: 'url',
          title: 'OPDS Server / Feed URL',
          placeholder: 'https://... or http://192.168.1.50:8080',
          hint: activePreset?.authHint ?? 'Enter a Calibre LAN host or full OPDS/Atom feed URL.',
        });
      } else if (kind === 'user') {
        setDraftInput(activeCat.username);
        setEditModal({
          kind: 'user',
          title: isPatrons ? 'Patrons Circle Email' : 'HTTP Basic Auth Username',
          placeholder: isPatrons ? 'you@example.com' : 'Leave blank if no login',
          hint: isPatrons
            ? 'Standard Ebooks Patrons Circle uses your member email as the username.'
            : undefined,
        });
      } else if (kind === 'pass') {
        setDraftInput(password);
        setEditModal({
          kind: 'pass',
          title: 'HTTP Basic Auth Password',
          placeholder: isPatrons ? 'Leave blank for Patrons Circle' : 'Session-only password',
        });
      } else {
        setDraftInput(searchQuery);
        setEditModal({
          kind: 'search',
          title: `Search ${activeCat.name}`,
          placeholder: 'Title, author, series, or tag...',
        });
      }
    };

    const popStack = (): boolean => {
      if (!server || stack.length <= 1) return false;
      const nextStack = stack.slice(0, -1);
      const top = nextStack[nextStack.length - 1];
      setStack(nextStack);
      if (top) {
        loadPath(server, top.path, 1);
      }
      return true;
    };

    const handleSelectPreset = (preset: OpdsCataloguePreset) => {
      const addNew = presetAddMode && catalogues.length < MAX_OPDS_CATALOGUES;
      const createdOrUpdated = onApplyPreset(preset, addNew);
      setPresetAddMode(false);
      cacheRef.current.clear();
      if (createdOrUpdated.url.trim() && !preset.requiresAuth) {
        connectRoot(true, createdOrUpdated);
      } else {
        setTabIdx(2);
        setSelectedRow(preset.requiresAuth ? 2 : 1);
      }
    };

    const activateRow = (row: OpdsRow | undefined) => {
      if (!row) return;
      if (row.kind === 'preset') {
        handleSelectPreset(row.preset);
      } else if (row.kind === 'field') {
        openFieldEditor(row.field);
      } else if (row.kind === 'connect') {
        if (server) {
          connectRoot(true);
        } else {
          openFieldEditor('url');
        }
      } else if (row.kind === 'remove') {
        onRemoveCatalogue(activeCat.id);
        onClose();
      } else if (row.kind === 'searchPrompt') {
        openFieldEditor('search');
      } else if (row.kind === 'back') {
        popStack();
      } else if (row.kind === 'prevPage' && server && feed?.prevPath) {
        loadPath(server, feed.prevPath, Math.max(1, pageNum - 1));
      } else if (row.kind === 'nextPage' && server && feed?.nextPath) {
        loadPath(server, feed.nextPath, pageNum + 1);
      } else if (row.kind === 'nav' && server) {
        setStack((prev) => [...prev, { label: row.nav.title, path: row.nav.path }]);
        loadPath(server, row.nav.path, 1);
      } else if (row.kind === 'book') {
        setDetailBook(row.book);
        setDetailMsg(null);
        setDetailError(null);
      }
    };

    const handleActionsRef = useRef<CalibreSyncHandle>({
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
        if (editModal || detailBook || rows.length === 0) return;
        setSelectedRow((r) => (r - 1 + rows.length) % rows.length);
      },
      down: () => {
        if (editModal || detailBook || rows.length === 0) return;
        setSelectedRow((r) => (r + 1) % rows.length);
      },
      left: () => {
        if (editModal || detailBook) return;
        setTabIdx((i) => (i - 1 + OPDS_TABS.length) % OPDS_TABS.length);
      },
      right: () => {
        if (editModal || detailBook) return;
        setTabIdx((i) => (i + 1) % OPDS_TABS.length);
      },
      a: () => {
        if (editModal || loading) return;
        if (detailBook) {
          const inst = findInstalled(detailBook);
          if (inst) {
            onOpenInstalledBook(inst);
          } else {
            void handleDownloadDetailBook(detailBook);
          }
        } else if (errorMsg && activeTab.id !== 'server' && activeTab.id !== 'presets') {
          if (server) {
            if (activeTab.id === 'search' && searchQuery.trim()) {
              loadPath(server, buildCalibreSearchPath(server, searchQuery, feed?.searchTemplate), 1, true);
            } else {
              const top = stack[stack.length - 1] ?? { label: activeCat.name, path: server.opdsPath };
              loadPath(server, top.path, pageNum, true);
            }
          }
        } else if (activeTab.id === 'search' && !searchQuery.trim()) {
          openFieldEditor('search');
        } else {
          activateRow(rows[safeSel]);
        }
      },
      b: () => {
        if (editModal) {
          setEditModal(null);
          return;
        }
        if (detailBook) {
          if (!downloading) {
            setDetailBook(null);
            setDetailMsg(null);
            setDetailError(null);
          }
          return;
        }
        if (activeTab.id === 'browse' && popStack()) {
          return;
        }
        onClose();
      },
      crankDelta: (deltaDeg: number) => {
        if (editModal || detailBook || rows.length === 0) return;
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
    const topCrumb = stack[stack.length - 1];
    const headerTitle =
      activeTab.id === 'presets' && presetAddMode
        ? 'Add OPDS Catalogue'
        : activeTab.id === 'browse' && stack.length > 1 && topCrumb
          ? `${activeCat.name} · ${topCrumb.label}`
          : activeCat.name;

    return (
      <div
        style={{ width: DEVICE_WIDTH, height: DEVICE_HEIGHT }}
        className="relative flex flex-col bg-[#B7B5AD] text-[#1A1918] [.playdate-lcd-inverted_&]:bg-[#1A1918] [.playdate-lcd-inverted_&]:text-[#B7B5AD] select-none overflow-hidden"
        data-testid="calibre-sync-screen"
      >
        {/* Header */}
        <div className="h-[18px] px-3 flex items-center justify-between text-[11px] leading-none shrink-0 gap-2">
          <span className="font-bold truncate" data-testid="opds-header-title">
            {headerTitle}
          </span>
          <span className="font-mono-tabular opacity-85 truncate shrink-0 max-w-[165px]">
            {server ? server.displayHost : 'Wi-Fi: Not Set'}
          </span>
        </div>

        {/* Tab Strip */}
        <div className="h-[20px] px-2 border-b border-current flex items-center gap-1 shrink-0">
          {OPDS_TABS.map((t, i) => {
            const active = i === tabIdx;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`opds-tab-${t.id}`}
                onClick={() => {
                  setDetailBook(null);
                  setTabIdx(i);
                }}
                className={`px-2 py-[1px] rounded-[3px] text-[11px] leading-tight cursor-pointer ${
                  active
                    ? 'bg-[#1A1918] text-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918] font-bold'
                    : 'opacity-80 hover:opacity-100'
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Main Content */}
        <div className="relative flex-1 overflow-hidden">
          {loading ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-2">
              <div className="text-[13px] font-bold">Connecting to {activeCat.name}...</div>
              <div className="text-[11px] opacity-80 truncate max-w-full">
                {server?.displayHost ?? 'OPDS Catalogue'}
              </div>
              <div className="w-[220px] h-[8px] border border-current rounded-[2px] overflow-hidden">
                <div className="h-full w-1/3 bg-current animate-pulse" />
              </div>
            </div>
          ) : errorMsg && activeTab.id !== 'server' && activeTab.id !== 'presets' ? (
            <div className="h-full flex flex-col items-center justify-center px-5 text-center gap-1.5">
              <div className="text-[13px] font-bold">Could Not Reach Catalogue</div>
              <div className="text-[10.5px] leading-snug opacity-85">{errorMsg}</div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (server) {
                      const top = stack[stack.length - 1] ?? {
                        label: activeCat.name,
                        path: server.opdsPath,
                      };
                      loadPath(server, top.path, pageNum, true);
                    }
                  }}
                  className="px-2.5 py-0.5 border border-current rounded-[3px] text-[11px] font-bold cursor-pointer"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setTabIdx(2)}
                  className="px-2.5 py-0.5 border border-current rounded-[3px] text-[11px] cursor-pointer"
                >
                  Server Setup
                </button>
              </div>
            </div>
          ) : activeTab.id === 'search' && !searchQuery.trim() ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1.5">
              <div className="text-[13px] font-bold">Search {activeCat.name}</div>
              <div className="text-[11px] opacity-85">
                Query {server?.displayHost ?? 'your OPDS server'} over Wi-Fi.
              </div>
              <button
                type="button"
                onClick={() => openFieldEditor('search')}
                className="mt-1 px-3 py-1 border border-current rounded-[3px] text-[11px] font-bold cursor-pointer"
              >
                Type Title or Author
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-1">
              <div className="text-[13px] font-bold">No Items Found</div>
              <div className="text-[11px] opacity-80">
                Try another section, or switch server under Presets.
              </div>
            </div>
          ) : (
            <div className="h-full px-2.5 pt-0.5 flex flex-col gap-[4px]">
              {visibleSlice.map((r, visIdx) => {
                const absIdx = scrollTop + visIdx;
                const isSel = absIdx === safeSel;
                return (
                  <button
                    key={`${r.kind}-${absIdx}`}
                    type="button"
                    data-testid={
                      r.kind === 'preset'
                        ? `opds-preset-row-${r.preset.id}`
                        : r.kind === 'field'
                          ? `opds-field-${r.field}`
                          : undefined
                    }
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
                    {r.kind === 'preset' ? (
                      <>
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span
                            className={`text-[12.5px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {r.preset.name}
                          </span>
                          <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                            {r.preset.badge}
                          </span>
                        </div>
                        <div className="text-[10.5px] leading-tight truncate opacity-85">
                          {r.preset.subtitle}
                        </div>
                      </>
                    ) : r.kind === 'book' ? (
                      <>
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span
                            className={`text-[12.5px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {r.book.title}
                          </span>
                          <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                            {findInstalled(r.book) ? 'Saved' : r.book.formatLabel}
                          </span>
                        </div>
                        <div className="text-[10.5px] leading-tight truncate opacity-85">
                          {r.book.author}
                        </div>
                      </>
                    ) : r.kind === 'nav' ? (
                      <>
                        <div className="flex items-center justify-between gap-2 w-full">
                          <span
                            className={`text-[12.5px] leading-tight truncate ${
                              isSel ? 'font-bold' : 'font-semibold'
                            }`}
                          >
                            {r.nav.title}
                          </span>
                          <span className="text-[10px] font-mono-tabular shrink-0 opacity-85">
                            Open &gt;
                          </span>
                        </div>
                        <div className="text-[10.5px] leading-tight truncate opacity-85">
                          {r.nav.subtitle || 'OPDS catalogue section'}
                        </div>
                      </>
                    ) : r.kind === 'field' || r.kind === 'connect' || r.kind === 'remove' ? (
                      <>
                        <span
                          className={`text-[12.5px] leading-tight truncate ${
                            isSel ? 'font-bold' : 'font-semibold'
                          }`}
                        >
                          {r.label}
                        </span>
                        <span className="text-[10.5px] leading-tight truncate opacity-85">
                          {r.value}
                        </span>
                      </>
                    ) : (
                      <span
                        className={`text-[12.5px] truncate ${
                          isSel ? 'font-bold' : 'font-semibold'
                        }`}
                      >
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
          <ControlPrompt
            text={
              activeTab.id === 'presets'
                ? presetAddMode
                  ? '[A] Add Catalogue · [L/R] Tabs · [B] Library'
                  : '[A] Apply Preset · [L/R] Tabs · [B] Library'
                : activeTab.id === 'server'
                  ? '[A] Edit/Connect · [L/R] Tabs · [B] Library'
                  : stack.length > 1
                    ? '[U/D] Browse · [A] Open · [B] Up'
                    : '[U/D] Browse · [L/R] Tabs · [A] Open · [B] Library'
            }
          />
          <button
            type="button"
            onClick={onClose}
            className="text-[10px] font-bold underline cursor-pointer ml-1 shrink-0"
          >
            Back
          </button>
        </div>

        {/* Book Detail & Download Sheet */}
        {detailBook && (
          <div
            className="absolute inset-0 bg-black/35 flex items-center justify-center p-3"
            data-testid="calibre-detail-card"
          >
            <div className="w-[356px] h-[208px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_0_currentColor] p-3 flex flex-col justify-between">
              <div>
                <div className="text-[13.5px] font-bold leading-snug line-clamp-2">
                  {detailBook.title}
                </div>
                <div className="text-[11px] opacity-85 truncate mt-0.5">{detailBook.author}</div>
                <div className="border-t border-current my-1.5" />
                <div className="text-[10.5px] font-mono-tabular">
                  {activeCat.name} · {detailBook.formatLabel} · {server?.displayHost ?? 'OPDS'}
                </div>
                <div className="text-[10.5px] opacity-85 line-clamp-2 mt-0.5">
                  {detailBook.summary || `From ${activeCat.name}.`}
                </div>
              </div>

              <div className="border border-current rounded-[4px] px-2.5 py-1.5 text-[11px]">
                {downloading ? (
                  <div className="font-bold">{detailMsg ?? 'Downloading...'}</div>
                ) : detailError ? (
                  <div className="leading-snug">{detailError}</div>
                ) : installedDetail ? (
                  <div>
                    <div className="font-bold">In your Folio library.</div>
                    <div className="opacity-85">Press A or click Open to start reading.</div>
                  </div>
                ) : (
                  <div>
                    <div className="font-bold">{detailBook.formatLabel} Download</div>
                    <div className="opacity-85">Saves to books/ for offline reading.</div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-[11px]">
                <ControlPrompt
                  text={
                    installedDetail
                      ? '[A] Read Now · [B] Back'
                      : `[A] Download ${detailBook.formatLabel} · [B] Back`
                  }
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={downloading}
                    onClick={() => {
                      if (installedDetail) {
                        onOpenInstalledBook(installedDetail);
                      } else {
                        void handleDownloadDetailBook(detailBook);
                      }
                    }}
                    className="px-2 py-0.5 border border-current rounded-[3px] font-bold cursor-pointer disabled:opacity-50"
                  >
                    {installedDetail ? 'Open' : downloading ? 'Saving...' : 'Download'}
                  </button>
                  <button
                    type="button"
                    disabled={downloading}
                    onClick={() => {
                      setDetailBook(null);
                      setDetailMsg(null);
                      setDetailError(null);
                    }}
                    className="px-2 py-0.5 border border-current rounded-[3px] cursor-pointer disabled:opacity-50"
                  >
                    Back
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Input Overlay (Name / Server URL / Username / Password / Search) */}
        {editModal && (
          <div className="absolute inset-0 bg-black/35 flex items-center justify-center p-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const val = draftInput.trim();
                if (editModal.kind === 'name') {
                  onUpdateCatalogue({ ...activeCat, name: val || activeCat.name });
                } else if (editModal.kind === 'url') {
                  onUpdateCatalogue({ ...activeCat, url: val });
                  cacheRef.current.clear();
                } else if (editModal.kind === 'user') {
                  onUpdateCatalogue({ ...activeCat, username: val });
                  cacheRef.current.clear();
                } else if (editModal.kind === 'pass') {
                  setPasswordsByCat((prev) => ({ ...prev, [activeCat.id]: draftInput }));
                  cacheRef.current.clear();
                } else if (editModal.kind === 'search') {
                  setSearchQuery(val);
                  setTabIdx(1);
                }
                setEditModal(null);
              }}
              className="w-[336px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] p-3 flex flex-col gap-2"
            >
              <div className="text-[13px] font-bold">{editModal.title}</div>
              <input
                type={editModal.kind === 'pass' ? 'password' : 'text'}
                autoFocus
                value={draftInput}
                onChange={(e) => setDraftInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setEditModal(null);
                  }
                }}
                placeholder={editModal.placeholder}
                className="w-full px-2 py-1 text-[12px] bg-transparent border border-current rounded-[3px] outline-none"
              />
              {editModal.hint && (
                <div className="text-[10px] opacity-80 leading-snug">{editModal.hint}</div>
              )}
              <div className="flex justify-end gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setEditModal(null)}
                  className="px-2.5 py-0.5 border border-current rounded-[3px] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-2.5 py-0.5 border border-current rounded-[3px] font-bold cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }
);
