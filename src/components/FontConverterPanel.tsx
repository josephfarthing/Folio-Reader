import React, { useEffect, useRef, useState } from 'react';
import {
  canvasToPngBytes,
  DEFAULT_FONT_PREVIEW_TEXT,
  drawPlaydateFontPreview,
  exportPlaydateFontPackZip,
  renderPlaydateBitmapFont,
  SAMPLE_FONT_PRESETS,
  sanitizeFontBaseName,
  type CharsetMode,
  type PreviewViewMode,
  type RenderedPlaydateFont,
} from '../lib/fontConverter';

function triggerDownload(bytes: Uint8Array, fileName: string, mime: string) {
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export const FontConverterPanel: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [presetId, setPresetId] = useState(SAMPLE_FONT_PRESETS[0].id);
  const [customFamily, setCustomFamily] = useState<string>('');
  const [sourceLabel, setSourceLabel] = useState<string>('Sample preset');
  const [fontName, setFontName] = useState<string>('DejaVuSerif');
  const [exportMode, setExportMode] = useState<'single' | 'pack'>('single');
  const [cellH, setCellH] = useState<number>(28);
  const [sizeScale, setSizeScale] = useState<number>(70);
  const [threshold, setThreshold] = useState<number>(124);
  const [tracking, setTracking] = useState<number>(0);
  const [charsetMode, setCharsetMode] = useState<CharsetMode>('folio');
  const [enableKerning, setEnableKerning] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<PreviewViewMode>('lcd');
  const [inverted, setInverted] = useState<boolean>(false);
  const [sampleText, setSampleText] = useState<string>(DEFAULT_FONT_PREVIEW_TEXT);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [status, setStatus] = useState<string>('Live 1-bit preview rendered from generated Playdate glyphs.');
  const [rendered, setRendered] = useState<RenderedPlaydateFont | null>(null);

  const activePreset =
    SAMPLE_FONT_PRESETS.find((p) => p.id === presetId) ?? SAMPLE_FONT_PRESETS[0];
  const activeFamily = customFamily || activePreset.family;
  const activeWeight = customFamily ? 400 : activePreset.weight;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = renderPlaydateBitmapFont({
        fontFamily: activeFamily,
        weight: activeWeight,
        style: 'normal',
        cellH,
        sizeScale: sizeScale / 100,
        threshold,
        tracking,
        charsetMode,
        enableKerning,
      });
      setRendered(next);
    }, 25);
    return () => window.clearTimeout(timer);
  }, [activeFamily, activeWeight, cellH, sizeScale, threshold, tracking, charsetMode, enableKerning]);

  useEffect(() => {
    if (previewCanvasRef.current && rendered) {
      drawPlaydateFontPreview(previewCanvasRef.current, rendered, sampleText, {
        inverted,
        viewMode,
      });
    }
  }, [rendered, sampleText, inverted, viewMode]);

  const handleLoadFontFile = async (file: File) => {
    if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) {
      setStatus('Choose a .ttf, .otf, .woff, or .woff2 font file.');
      return;
    }
    try {
      setStatus(`Loading ${file.name}…`);
      const buf = await file.arrayBuffer();
      const famName = `StudioFont_${Date.now()}`;
      const face = new FontFace(famName, buf);
      await face.load();
      document.fonts.add(face);
      setCustomFamily(`"${famName}"`);
      setSourceLabel(file.name);
      setFontName(sanitizeFontBaseName(file.name));
      setStatus(`Loaded ${file.name} — 1-bit Playdate bitmap ready.`);
    } catch (err) {
      setStatus(`Could not load font: ${err instanceof Error ? err.message : 'Invalid file'}`);
    }
  };

  const handleDownloadZip = async () => {
    if (!rendered || isExporting) return;
    setIsExporting(true);
    try {
      setStatus(
        exportMode === 'pack'
          ? 'Generating 18 Playdate bitmap fonts (6 sizes × Regular/Italic/Bold)…'
          : 'Packaging Playdate .fnt + PNG table…'
      );
      const res = await exportPlaydateFontPackZip({
        fontName,
        exportMode,
        rendered,
        fontFamily: activeFamily,
        weight: activeWeight,
        sizeScale: sizeScale / 100,
        threshold,
        tracking,
        charsetMode,
        enableKerning,
        onProgress: (done, total, stem) => setStatus(`Rendering ${done}/${total}: ${stem}…`),
      });
      triggerDownload(res.zipBytes, res.fileName, 'application/zip');
      setStatus(`Downloaded ${res.fileName} (${Math.round(res.zipBytes.byteLength / 1024)} KB).`);
    } catch (err) {
      setStatus(`Export failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadFnt = () => {
    if (!rendered) return;
    const base = sanitizeFontBaseName(fontName);
    const name = `${base}-${rendered.cellH}.fnt`;
    triggerDownload(new TextEncoder().encode(rendered.fntText), name, 'text/plain;charset=utf-8');
    setStatus(`Downloaded ${name}.`);
  };

  const handleDownloadPng = async () => {
    if (!rendered) return;
    const base = sanitizeFontBaseName(fontName);
    const pngBytes = await canvasToPngBytes(rendered.sheetCanvas);
    const name = `${base}-${rendered.cellH}-table-${rendered.cellW}-${rendered.cellH}.png`;
    triggerDownload(pngBytes, name, 'image/png');
    setStatus(`Downloaded ${name}.`);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="studio-font-converter">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold text-[#1C1917]">Playdate 1-Bit Font Converter</h3>
        <p className="text-xs text-[#666159]">
          Convert any .ttf, .otf, .woff, or .woff2 typeface into Playdate .fnt + PNG sprite sheets
          with proportional metrics and collision-guarded kerning.
        </p>
      </div>

      {/* Live 1-Bit Playdate LCD Preview */}
      <div className="rounded-lg border border-[#D9D3C7] bg-[#23221F] p-2.5 flex flex-col gap-2">
        <canvas
          ref={previewCanvasRef}
          width={400}
          height={240}
          className="w-full h-auto rounded-xs block"
          style={{ imageRendering: 'pixelated' }}
          aria-label="Live 1-bit Playdate font bitmap preview"
        />
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#CFCBC0]">
          <span className="truncate">
            {rendered ? `${rendered.cellW}×${rendered.cellH} · ${rendered.charset.length} gl · ${rendered.kerningPairs.length} kerns` : 'Rendering…'}
          </span>
          <button
            type="button"
            onClick={() => setInverted((v) => !v)}
            className="px-2 py-0.5 rounded-sm bg-[#3A3833] text-[#F2EEE6] hover:bg-[#4A4842] whitespace-nowrap shrink-0 cursor-pointer"
          >
            {inverted ? 'Light LCD' : 'Dark LCD'}
          </button>
        </div>
      </div>

      {/* View Mode Switcher */}
      <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
        {(
          [
            { id: 'lcd', label: '1:1 LCD' },
            { id: 'zoom', label: '2× Zoom' },
            { id: 'sheet', label: 'Glyph Sheet' },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setViewMode(m.id)}
            className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
              viewMode === m.id ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#666159] hover:text-[#1C1917]'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Upload or Sample Preset */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-2 text-xs font-semibold rounded-lg border border-[#D9D3C7] bg-white text-[#1C1917] hover:bg-[#F7F4EE] cursor-pointer shrink-0"
          >
            Load Font File
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".ttf,.otf,.woff,.woff2"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleLoadFontFile(f);
              e.target.value = '';
            }}
          />
          <select
            aria-label="Sample typeface preset"
            value={presetId}
            onChange={(e) => {
              const nextPreset = SAMPLE_FONT_PRESETS.find((p) => p.id === e.target.value);
              if (!nextPreset) return;
              setPresetId(nextPreset.id);
              setCustomFamily('');
              setSourceLabel('Sample preset');
              setFontName(sanitizeFontBaseName(nextPreset.label));
              setSizeScale(Math.round(nextPreset.sizeScale * 100));
            }}
            className="flex-1 min-w-0 rounded-lg border border-[#D9D3C7] bg-white px-2.5 py-2 text-xs text-[#1C1917]"
          >
            {SAMPLE_FONT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                Sample: {p.label}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="studio-font-name" className="text-[11px] font-semibold text-[#1C1917]">
              Font Name
            </label>
            <input
              id="studio-font-name"
              type="text"
              value={fontName}
              onChange={(e) => setFontName(e.target.value)}
              className="rounded-lg border border-[#D9D3C7] bg-white px-2.5 py-1.5 text-xs text-[#1C1917]"
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-semibold text-[#1C1917]">Source</span>
            <span className="text-xs text-[#666159] truncate py-1.5" title={sourceLabel}>
              {sourceLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Export Mode */}
      <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
        <button
          type="button"
          onClick={() => setExportMode('single')}
          className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
            exportMode === 'single' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#666159]'
          }`}
        >
          Single Size
        </button>
        <button
          type="button"
          onClick={() => setExportMode('pack')}
          className={`py-1.5 text-[11px] font-semibold rounded-md cursor-pointer transition-colors ${
            exportMode === 'pack' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#666159]'
          }`}
        >
          Folio 6-Size Pack
        </button>
      </div>

      {/* Sliders */}
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1">
          <span className="flex justify-between text-[11px] font-semibold text-[#1C1917]">
            <span>Cell Height</span>
            <span className="font-mono-tabular text-[#666159]">{cellH}px</span>
          </span>
          <input
            type="range"
            min={16}
            max={46}
            value={cellH}
            onChange={(e) => setCellH(Number(e.target.value))}
            className="accent-[#1C1917]"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex justify-between text-[11px] font-semibold text-[#1C1917]">
            <span>Glyph Scale</span>
            <span className="font-mono-tabular text-[#666159]">{sizeScale}%</span>
          </span>
          <input
            type="range"
            min={56}
            max={88}
            value={sizeScale}
            onChange={(e) => setSizeScale(Number(e.target.value))}
            className="accent-[#1C1917]"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex justify-between text-[11px] font-semibold text-[#1C1917]">
            <span>Ink Weight</span>
            <span className="font-mono-tabular text-[#666159]">{threshold}</span>
          </span>
          <input
            type="range"
            min={70}
            max={200}
            step={2}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
            className="accent-[#1C1917]"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="flex justify-between text-[11px] font-semibold text-[#1C1917]">
            <span>Tracking</span>
            <span className="font-mono-tabular text-[#666159]">{tracking > 0 ? `+${tracking}` : tracking}px</span>
          </span>
          <input
            type="range"
            min={-1}
            max={2}
            value={tracking}
            onChange={(e) => setTracking(Number(e.target.value))}
            className="accent-[#1C1917]"
          />
        </label>
      </div>

      {/* Charset + Kerning */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#F2EEE6] rounded-lg">
          <button
            type="button"
            onClick={() => setCharsetMode('folio')}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md cursor-pointer ${
              charsetMode === 'folio' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#666159]'
            }`}
          >
            Folio (272)
          </button>
          <button
            type="button"
            onClick={() => setCharsetMode('ascii')}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md cursor-pointer ${
              charsetMode === 'ascii' ? 'bg-white text-[#1C1917] shadow-xs' : 'text-[#666159]'
            }`}
          >
            ASCII (95)
          </button>
        </div>

        <label className="flex items-center gap-1.5 text-xs text-[#3F3A34] cursor-pointer">
          <input
            type="checkbox"
            checked={enableKerning}
            onChange={(e) => setEnableKerning(e.target.checked)}
            className="accent-[#1C1917]"
          />
          <span>Kerning pairs</span>
        </label>
      </div>

      {/* Sample Text */}
      <textarea
        rows={2}
        value={sampleText}
        onChange={(e) => setSampleText(e.target.value)}
        aria-label="Font preview text"
        className="w-full rounded-lg border border-[#D9D3C7] bg-white px-2.5 py-1.5 text-xs text-[#1C1917] resize-y"
      />

      {/* Export Buttons */}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={handleDownloadZip}
          disabled={isExporting || !rendered}
          className="w-full py-2.5 px-4 rounded-lg bg-[#1C1917] text-white text-xs font-semibold hover:bg-[#332E2A] disabled:opacity-50 cursor-pointer"
        >
          {isExporting
            ? 'Exporting…'
            : exportMode === 'pack'
            ? 'Download Full Folio Pack (.zip)'
            : 'Download Playdate Font (.zip)'}
        </button>

        {exportMode === 'single' && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleDownloadFnt}
              disabled={!rendered}
              className="py-1.5 px-3 rounded-lg border border-[#D9D3C7] text-xs font-semibold text-[#1C1917] hover:bg-[#F7F4EE] cursor-pointer"
            >
              Download .fnt
            </button>
            <button
              type="button"
              onClick={handleDownloadPng}
              disabled={!rendered}
              className="py-1.5 px-3 rounded-lg border border-[#D9D3C7] text-xs font-semibold text-[#1C1917] hover:bg-[#F7F4EE] cursor-pointer"
            >
              Download PNG Table
            </button>
          </div>
        )}

        <p className="text-[11px] text-[#666159]" role="status">
          {status}
        </p>
      </div>
    </div>
  );
};
