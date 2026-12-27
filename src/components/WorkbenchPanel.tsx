import React, { useRef, useState } from 'react';
import {
  CRANK_MODE_OPTIONS,
  FONT_FAMILIES,
  FONT_SIZES,
  FOOTER_MODE_OPTIONS,
  MARGIN_PRESET_MAP,
  SPACING_PRESET_MAP,
  type FolioSettings,
  type FontFamilyId,
  type MarginPreset,
  type ParsedBook,
  type SpacingPreset,
} from '../types';
import {
  estimateBookXtcMetrics,
  estimatePowerProfile,
  XTC_PAGE_BYTES,
} from '../lib/xtcAndEpub';

import { FontConverterPanel } from './FontConverterPanel';

export type WorkbenchTab = 'display' | 'studio' | 'fonts' | 'power';

export interface WorkbenchPanelProps {
  activeTab: WorkbenchTab;
  onChangeTab: (tab: WorkbenchTab) => void;
  settings: FolioSettings;
  onUpdateSettings: (patch: Partial<FolioSettings>) => void;
  activeBookName: string | null;
  parsedBook: ParsedBook | null;
  charsPerPageEstimate: number;
  lastXtcCompressedBytes: number;
  isExportingXtc: boolean;
  exportProgressPct: number;
  importStatus: { kind: 'idle' | 'ok' | 'error'; message: string };
  onImportFile: (file: File) => void;
  onExportXtc2: () => void;
  onExportPdb: () => void;
}

const MARGIN_KEYS: MarginPreset[] = ['compact', 'normal', 'wide'];
const SPACING_KEYS: SpacingPreset[] = ['tight', 'normal', 'relaxed'];

export const WorkbenchPanel: React.FC<WorkbenchPanelProps> = ({
  activeTab,
  onChangeTab,
  settings,
  onUpdateSettings,
  activeBookName,
  parsedBook,
  charsPerPageEstimate,
  lastXtcCompressedBytes,
  isExportingXtc,
  exportProgressPct,
  importStatus,
  onImportFile,
  onExportXtc2,
  onExportPdb,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [compareIdleHz, setCompareIdleHz] = useState<4 | 10 | 20>(4);
  const [isDragging, setIsDragging] = useState(false);

  const totalChars = parsedBook?.totalChars ?? 285000;
  const xtcMetrics = estimateBookXtcMetrics(
    lastXtcCompressedBytes || 1420,
    totalChars,
    charsPerPageEstimate || 680
  );
  const pdbEstKB = Math.max(8, Math.round((totalChars * 1.04) / 1024));
  const power = estimatePowerProfile({
    renderMode: settings.renderMode,
    idleRefreshHz: compareIdleHz,
  });

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onImportFile(file);
  };

  return (
    <aside
      className="w-full bg-white border border-[#E5E0D5] rounded-xl p-5 sm:p-6 flex flex-col gap-5"
      aria-label="Folio Workbench"
    >
      {/* Clean Mobile/Compact Tab Switcher (mirrors top nav links) */}
      <div
        className="grid grid-cols-4 gap-1 p-1 bg-[#F2EEE6] rounded-lg"
        role="tablist"
        aria-label="Workbench Sections"
      >
        {(
          [
            { id: 'display', label: 'Display' },
            { id: 'studio', label: 'EPUB / XTC2' },
            { id: 'fonts', label: 'Fonts' },
            { id: 'power', label: 'Power' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => onChangeTab(tab.id)}
            className={`py-1.5 px-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === tab.id
                ? 'bg-white text-[#1C1917] shadow-xs'
                : 'text-[#666159] hover:text-[#1C1917]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* PANEL 1: DISPLAY & READING TYPOGRAPHY */}
      {activeTab === 'display' && (
        <div className="flex flex-col gap-5" data-testid="panel-display">
          <div>
            <h2 className="font-display text-lg font-medium text-[#1C1917]">
              Reading &amp; Display
            </h2>
            <p className="text-xs text-[#666159] mt-0.5 leading-relaxed">
              Synced 1:1 with Folio’s 400×240 Playdate renderer, 12 reading typefaces (24–46 px), and dynamic footer HUD.
            </p>
          </div>

          {/* Engine Mode */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-[#1C1917]">Render Engine</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F2EEE6] rounded-lg">
              <button
                type="button"
                onClick={() => onUpdateSettings({ renderMode: 'reflow' })}
                className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.renderMode === 'reflow'
                    ? 'bg-[#1C1917] text-white'
                    : 'text-[#666159] hover:text-[#1C1917]'
                }`}
              >
                Reflowable PDB
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ renderMode: 'xtc2' })}
                className={`py-2 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.renderMode === 'xtc2'
                    ? 'bg-[#1C1917] text-white'
                    : 'text-[#666159] hover:text-[#1C1917]'
                }`}
              >
                1-Bit XTC2
              </button>
            </div>
          </div>

          {/* Display Polarity */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-[#1C1917]">Sharp LCD Polarity</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F2EEE6] rounded-lg">
              <button
                type="button"
                onClick={() => onUpdateSettings({ darkMode: false })}
                className={`py-1.5 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  !settings.darkMode
                    ? 'bg-white text-[#1C1917] shadow-xs'
                    : 'text-[#666159] hover:text-[#1C1917]'
                }`}
              >
                Daylight Paper
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ darkMode: true })}
                className={`py-1.5 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  settings.darkMode
                    ? 'bg-[#1C1917] text-white'
                    : 'text-[#666159] hover:text-[#1C1917]'
                }`}
              >
                Inverted Dark
              </button>
            </div>
          </div>

          {/* Footer HUD Mode & Accessible HUD Size */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="folio-footer-select" className="text-xs font-semibold text-[#1C1917]">
                Footer HUD
              </label>
              <select
                id="folio-footer-select"
                value={settings.footerMode}
                onChange={(e) =>
                  onUpdateSettings({ footerMode: e.target.value as FolioSettings['footerMode'] })
                }
                className="w-full rounded-lg border border-[#D9D3C7] bg-white px-2.5 py-2 text-xs font-medium text-[#1C1917] focus:outline-2 focus:outline-[#1C1917]"
              >
                {FOOTER_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-[#1C1917]">HUD Size</span>
              <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
                <button
                  type="button"
                  disabled={settings.footerMode === 'hidden'}
                  onClick={() => onUpdateSettings({ hudLarge: false })}
                  className={`py-1.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-45 ${
                    !settings.hudLarge
                      ? 'bg-white text-[#1C1917] shadow-xs'
                      : 'text-[#666159] hover:text-[#1C1917]'
                  }`}
                >
                  Standard
                </button>
                <button
                  type="button"
                  disabled={settings.footerMode === 'hidden'}
                  onClick={() => onUpdateSettings({ hudLarge: true })}
                  className={`py-1.5 text-[11px] font-semibold rounded-md transition-colors cursor-pointer disabled:opacity-45 ${
                    settings.hudLarge
                      ? 'bg-[#1C1917] text-white'
                      : 'text-[#666159] hover:text-[#1C1917]'
                  }`}
                >
                  Large
                </button>
              </div>
            </div>
          </div>

          <hr className="border-[#EBE6DC]" />

          {/* Font Family & Font Size (5 families x 6 sizes = 30 hardware-calibrated 1-bit fonts) */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="folio-font-family-select" className="text-xs font-semibold text-[#1C1917]">
                Font Family
              </label>
              <select
                id="folio-font-family-select"
                value={settings.fontFamilyId}
                onChange={(e) => onUpdateSettings({ fontFamilyId: e.target.value as FontFamilyId })}
                className="w-full rounded-lg border border-[#D9D3C7] bg-white px-3 py-2 text-xs font-medium text-[#1C1917] focus:outline-2 focus:outline-[#1C1917]"
              >
                {FONT_FAMILIES.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} — {f.styleNote}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1C1917]">Font Size</span>
                <span className="text-[11px] font-mono-tabular text-[#666159]">
                  {FONT_SIZES.find((s) => s.id === settings.fontSizeId)?.label ?? 'Large (33px)'}
                </span>
              </div>
              <div className="grid grid-cols-6 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
                {FONT_SIZES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onUpdateSettings({ fontSizeId: s.id })}
                    title={s.label}
                    className={`py-1.5 text-[11px] font-mono-tabular font-semibold rounded-md cursor-pointer transition-colors ${
                      settings.fontSizeId === s.id
                        ? 'bg-[#1C1917] text-white'
                        : 'text-[#666159] hover:text-[#1C1917]'
                    }`}
                  >
                    {s.lineHeightPx}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Margins & Leading */}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-[#1C1917]">Margins</span>
              <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
                {MARGIN_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onUpdateSettings({ marginPreset: key })}
                    className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                      settings.marginPreset === key
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#666159] hover:text-[#1C1917]'
                    }`}
                  >
                    {MARGIN_PRESET_MAP[key].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-[#1C1917]">Leading</span>
              <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
                {SPACING_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => onUpdateSettings({ spacingPreset: key })}
                    className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
                      settings.spacingPreset === key
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#666159] hover:text-[#1C1917]'
                    }`}
                  >
                    {SPACING_PRESET_MAP[key].label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Typographic Options */}
          <div className="flex flex-col gap-2.5 pt-1">
            <label className="flex items-center justify-between text-xs text-[#1C1917] cursor-pointer">
              <span className="font-medium">Soft &amp; Suffix Hyphenation</span>
              <input
                type="checkbox"
                checked={settings.hyphenationEnabled}
                onChange={(e) => onUpdateSettings({ hyphenationEnabled: e.target.checked })}
                className="w-4 h-4 accent-[#1C1917] cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between text-xs text-[#1C1917] cursor-pointer">
              <span className="font-medium">2 px Margin Guide Dots</span>
              <input
                type="checkbox"
                checked={settings.guideDots}
                onChange={(e) => onUpdateSettings({ guideDots: e.target.checked })}
                className="w-4 h-4 accent-[#1C1917] cursor-pointer"
              />
            </label>
          </div>

          {/* Crank Mode (Smooth Scroll vs. Page Flip Detent) */}
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold text-[#1C1917]">Crank Behaviour</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F2EEE6] rounded-lg">
              {CRANK_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ crankMode: opt.id })}
                  data-testid={`crank-mode-${opt.id}`}
                  className={`py-1.5 px-3 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    settings.crankMode === opt.id
                      ? 'bg-white text-[#1C1917] shadow-xs'
                      : 'text-[#666159] hover:text-[#1C1917]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <hr className="border-[#EBE6DC]" />

          {/* Adaptive Reading Pace */}
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#666159]">Adaptive reading pace</span>
            <span className="font-mono-tabular font-semibold text-[#1C1917]">
              {settings.charsPerMin} chars/min
            </span>
          </div>

          <details className="rounded-lg border border-[#EBE6DC] bg-[#FAF8F3] px-3 py-2 text-[11px] text-[#666159]">
            <summary className="cursor-pointer font-semibold text-[#1C1917] select-none">
              Typeface Credits &amp; Licences
            </summary>
            <ul className="mt-2 space-y-1 leading-relaxed">
              <li>
                <strong className="text-[#1C1917]">DejaVu Serif &amp; Sans:</strong> Bitstream /
                Tavmjong Bah / DejaVu Team (Bitstream Vera)
              </li>
              <li>
                <strong className="text-[#1C1917]">Neva Serif, Neva Sans &amp; UI:</strong> Derived
                from PT Serif &amp; PT Sans by ParaType Ltd. (SIL OFL 1.1)
              </li>
              <li>
                <strong className="text-[#1C1917]">Classic Serif &amp; Sans:</strong> Derived from
                Liberation 1.07 by Steve Matteson / Red Hat (GPLv2 + Font Exception)
              </li>
              <li>
                <strong className="text-[#1C1917]">Humanist Sans:</strong> Derived from Ubuntu by
                Canonical / Dalton Maag (UFL 1.0)
              </li>
              <li>
                <strong className="text-[#1C1917]">Book Slab:</strong> Derived from Bitter by Sol
                Matas / Huerta Tipográfica (SIL OFL 1.1)
              </li>
              <li>
                <strong className="text-[#1C1917]">Press Serif:</strong> Derived from Merriweather
                by Eben Sorkin / Sorkin Type (SIL OFL 1.1)
              </li>
            </ul>
            <p className="mt-2 text-[10px] text-[#78716C]">
              Full verbatim licences ship in <code>source/fonts/LICENSES.txt</code> and{' '}
              <code>THIRD_PARTY_LICENSES.md</code>.
            </p>
          </details>
        </div>
      )}

      {/* PANEL 2: EPUB & XTC2 STUDIO CONVERTER */}
      {activeTab === 'studio' && (
        <div className="flex flex-col gap-5" data-testid="panel-studio">
          <div>
            <h2 className="font-display text-lg font-medium text-[#1C1917]">
              EPUB &amp; XTC2 Studio
            </h2>
            <p className="text-xs text-[#666159] mt-0.5 leading-relaxed">
              Import `.epub`, `.pdb`, or `.txt` to preview directly on the 400×240 screen and export
              Playdate-ready `.xtc` or `.pdb` binaries.
            </p>
          </div>

          {/* File Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-lg border border-dashed p-4 text-center transition-colors ${
              isDragging
                ? 'border-[#1C1917] bg-[#F7F4EE]'
                : 'border-[#CFC8BA] bg-[#FAF8F4]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".epub,.pdb,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportFile(f);
                e.target.value = '';
              }}
              className="hidden"
            />
            <p className="text-xs font-semibold text-[#1C1917]">
              Drop an EPUB, PDB, or TXT file here
            </p>
            <p className="text-[11px] text-[#666159] mt-1">
              Processed 100% locally in your browser · chapters indexed automatically
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 px-4 py-2 rounded-lg bg-[#1C1917] text-white text-xs font-semibold hover:bg-[#332F2C] transition-colors cursor-pointer"
            >
              Choose Book File
            </button>
          </div>

          {importStatus.kind !== 'idle' && (
            <p
              role="status"
              className={`text-xs font-medium leading-relaxed ${
                importStatus.kind === 'error' ? 'text-[#9A3412]' : 'text-[#14532D]'
              }`}
            >
              {importStatus.message}
            </p>
          )}

          <hr className="border-[#EBE6DC]" />

          {/* Live 1-Bit XTC2 Threshold Tuning */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label htmlFor="xtc-threshold-slider" className="text-xs font-semibold text-[#1C1917]">
                1-Bit Ink Threshold
              </label>
              <span className="text-xs font-mono-tabular font-semibold text-[#1C1917]">
                {settings.xtcThreshold} / 255
              </span>
            </div>
            <input
              id="xtc-threshold-slider"
              type="range"
              min={80}
              max={230}
              step={5}
              value={settings.xtcThreshold}
              onChange={(e) =>
                onUpdateSettings({
                  renderMode: 'xtc2',
                  xtcThreshold: Number(e.target.value),
                })
              }
              className="w-full accent-[#1C1917] cursor-pointer"
            />
            <div className="flex items-center justify-between text-[11px] text-[#666159]">
              <span>Crisper / Thinner</span>
              <span>Darker / Bolder</span>
            </div>
          </div>

          {/* Real-Time Zlib Frame Metrics */}
          <dl className="divide-y divide-[#EBE6DC] text-xs">
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Active Title</dt>
              <dd className="font-semibold text-[#1C1917] truncate max-w-[180px]">
                {activeBookName ?? 'Select a book in Library'}
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Raw 400×224 1-Bit Frame</dt>
              <dd className="font-mono-tabular font-medium text-[#1C1917]">
                {XTC_PAGE_BYTES.toLocaleString()} B
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Zlib XTC2 Sample Frame</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                {xtcMetrics.compressedBytes.toLocaleString()} B ({xtcMetrics.compressionRatioPct}% saved)
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Est. Full Book (.xtc2)</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                ~{xtcMetrics.estimatedXtc2TotalKB.toLocaleString()} KB ({xtcMetrics.estimatedPages} pp.)
              </dd>
            </div>
          </dl>

          {/* Binary Export Actions */}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={!parsedBook || isExportingXtc}
              onClick={onExportXtc2}
              className="w-full py-2.5 px-4 rounded-lg bg-[#1C1917] text-white text-xs font-semibold hover:bg-[#332F2C] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {isExportingXtc
                ? `Packing XTC2… ${exportProgressPct}%`
                : 'Export Playdate .xtc (Zlib XTC2)'}
            </button>
            <button
              type="button"
              disabled={!parsedBook}
              onClick={onExportPdb}
              className="w-full py-2 px-4 rounded-lg border border-[#D4CEC2] bg-white text-[#1C1917] text-xs font-semibold hover:bg-[#F7F4EE] disabled:opacity-45 transition-colors cursor-pointer"
            >
              Export Reflowable .pdb
            </button>
          </div>
        </div>
      )}

      {activeTab === 'fonts' && <FontConverterPanel />}

      {/* PANEL 3: BATTERY & STORAGE ARCHITECTURE LAB */}
      {activeTab === 'power' && (
        <div className="flex flex-col gap-5" data-testid="panel-power">
          <div>
            <h2 className="font-display text-lg font-medium text-[#1C1917]">
              Battery &amp; Storage Model
            </h2>
            <p className="text-xs text-[#666159] mt-0.5 leading-relaxed">
              STM32F746 + Sharp 400×240 Memory LCD draw on Playdate’s 740 mAh (2.74 Wh) cell.
            </p>
          </div>

          {/* Idle Governor Comparison */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-[#1C1917]">Idle Loop Governor</span>
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#F2EEE6] rounded-lg">
              {([4, 10, 20] as const).map((hz) => (
                <button
                  key={hz}
                  type="button"
                  onClick={() => setCompareIdleHz(hz)}
                  className={`py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    compareIdleHz === hz
                      ? 'bg-[#1C1917] text-white'
                      : 'text-[#666159] hover:text-[#1C1917]'
                  }`}
                >
                  {hz === 4 ? '4 Hz (Folio)' : `${hz} Hz`}
                </button>
              ))}
            </div>
          </div>

          {/* Primary Quantitative Summary */}
          <div className="grid grid-cols-2 gap-4 py-3 border-y border-[#EBE6DC]">
            <div>
              <p className="text-[11px] text-[#666159]">Est. Reading Battery</p>
              <p className="font-display text-2xl font-medium text-[#1C1917] mt-0.5 font-mono-tabular">
                ~{power.estimatedBatteryHours} hrs
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#666159]">Average System Draw</p>
              <p className="font-display text-2xl font-medium text-[#1C1917] mt-0.5 font-mono-tabular">
                {power.estimatedAvgDrawMw} mW
              </p>
            </div>
          </div>

          {/* Hardware Telemetry Rows */}
          <dl className="divide-y divide-[#EBE6DC] text-xs">
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Active / Idle Refresh</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                {power.activeRefreshHz} Hz → {power.idleRefreshHz} Hz
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Idle SPI Display Writes</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                {power.spiWritesPerMinIdle} / min
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Page-Turn CPU Burst</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                {power.pageTurnCpuMs} ms
              </dd>
            </div>
            <div className="py-2 flex items-center justify-between">
              <dt className="text-[#666159]">Resident RAM (16 MB cap)</dt>
              <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                ~{power.ramFootprintKB} KB
              </dd>
            </div>
          </dl>

          {/* Disk Footprint Comparison */}
          <div className="flex flex-col gap-2 pt-1">
            <span className="text-xs font-semibold text-[#1C1917]">
              Book Disk Footprint {activeBookName ? `· ${activeBookName}` : ''}
            </span>
            <dl className="divide-y divide-[#EBE6DC] text-xs">
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#666159]">Reflowable .pdb (Default)</dt>
                <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                  ~{pdbEstKB.toLocaleString()} KB
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#666159]">Compressed .xtc2 (Zlib)</dt>
                <dd className="font-mono-tabular font-semibold text-[#1C1917]">
                  ~{xtcMetrics.estimatedXtc2TotalKB.toLocaleString()} KB
                </dd>
              </div>
              <div className="py-1.5 flex items-center justify-between">
                <dt className="text-[#666159]">Uncompressed .xtc1</dt>
                <dd className="font-mono-tabular text-[#666159]">
                  ~{xtcMetrics.estimatedXtc1TotalKB.toLocaleString()} KB
                </dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </aside>
  );
};
