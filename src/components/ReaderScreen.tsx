import React, { useEffect, useRef } from 'react';
import {
  DEVICE_HEIGHT,
  DEVICE_WIDTH,
  getFooterHeightPx,
  getReflowContentHeight,
  type FontOption,
  type FooterMode,
  type LayoutLine,
  type MarginPreset,
  MARGIN_PRESET_MAP,
  type RenderFormat,
  type SpacingPreset,
  SPACING_PRESET_MAP,
} from '../types';
import {
  compress1BitPage,
  packRgbaTo1Bit,
  XTC_PAGE_H,
  XTC_SCREEN_W,
} from '../lib/xtcAndEpub';

export interface ReaderScreenProps {
  visibleLines: LayoutLine[];
  scrollYOffset: number;
  font: FontOption;
  marginPreset: MarginPreset;
  spacingPreset: SpacingPreset;
  footerMode: FooterMode;
  hudLarge: boolean;
  guideDots: boolean;
  darkMode: boolean;
  renderMode: RenderFormat;
  xtcThreshold: number;
  progress: number;
  pageNumber: number;
  totalPagesEstimate: number;
  currentChapter: string | null;
  remainingTimeLabel: string;
  chapterTimeLabel: string;
  isBookmarked: boolean;
  isSkimming: boolean;
  skimProgress: number;
  skimChapter: string | null;
  isLoading: boolean;
  onXtcSampleMetrics?: (compressedBytes: number) => void;
}

export const ReaderScreen: React.FC<ReaderScreenProps> = ({
  visibleLines,
  scrollYOffset,
  font,
  marginPreset,
  spacingPreset,
  footerMode,
  hudLarge,
  guideDots,
  darkMode,
  renderMode,
  xtcThreshold,
  progress,
  pageNumber,
  totalPagesEstimate,
  currentChapter,
  remainingTimeLabel,
  chapterTimeLabel,
  isBookmarked,
  isSkimming,
  skimProgress,
  skimChapter,
  isLoading,
  onXtcSampleMetrics,
}) => {
  const xtcCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const margin = MARGIN_PRESET_MAP[marginPreset];
  const spacing = SPACING_PRESET_MAP[spacingPreset];
  const effectiveLineHeight = font.lineHeightPx + spacing.px;
  const footerHeight = getFooterHeightPx(footerMode, hudLarge);
  const reflowHeight = getReflowContentHeight(footerMode, hudLarge);

  // Live 1-bit 400x224 XTC2 rasterizer + Zlib sample byte counter
  useEffect(() => {
    if (renderMode !== 'xtc2') return;
    const canvas = xtcCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'top';

    let y = margin.y - scrollYOffset;
    const weight = font.fontWeight ?? 400;
    for (const line of visibleLines) {
      if (y > XTC_PAGE_H) break;
      if (y + line.height >= 0) {
        if (line.isSceneBreak) {
          const cx = Math.floor(XTC_SCREEN_W / 2);
          const midY = y + Math.floor(line.height * 0.5);
          for (const dx of [-18, 0, 18]) {
            ctx.beginPath();
            ctx.arc(cx + dx, midY, 2, 0, Math.PI * 2);
            ctx.fill();
          }
        } else if (line.text.trim().length > 0) {
          ctx.font = `${line.isBoldLine ? 700 : weight} ${font.fontSizePx}px ${font.fontFamily}`;
          if (line.isHeading) {
            const w = ctx.measureText(line.text).width;
            const x = Math.max(margin.x, Math.floor((XTC_SCREEN_W - w) / 2));
            ctx.fillText(line.text, x, y);
            if (line.hasHeadingRule) {
              const ruleW = Math.min(140, Math.max(48, Math.floor(w * 0.65)));
              const ruleX = Math.floor((XTC_SCREEN_W - ruleW) / 2);
              const ruleY = y + effectiveLineHeight + 2;
              if (ruleY < XTC_PAGE_H) {
                ctx.fillRect(ruleX, ruleY, ruleW, 1);
              }
            }
          } else {
            const x = margin.x + (line.isParagraphStart ? margin.indent : 0);
            ctx.fillText(line.text, x, y);
          }
        }
      }
      y += line.height;
    }

    const imgData = ctx.getImageData(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
    const packed = packRgbaTo1Bit(imgData.data, XTC_SCREEN_W, XTC_PAGE_H, xtcThreshold, true);
    const compressed = compress1BitPage(packed);
    onXtcSampleMetrics?.(compressed.length);

    // Map pure 1-bit pixels to exact Playdate reflective LCD palette
    const bgRgb = darkMode ? [26, 25, 24] : [183, 181, 173];
    const fgRgb = darkMode ? [183, 181, 173] : [26, 25, 24];
    for (let i = 0; i < imgData.data.length; i += 4) {
      const isWhite = imgData.data[i] > 128;
      const c = isWhite ? bgRgb : fgRgb;
      imgData.data[i] = c[0];
      imgData.data[i + 1] = c[1];
      imgData.data[i + 2] = c[2];
      imgData.data[i + 3] = 255;
    }
    ctx.putImageData(imgData, 0, 0);
  }, [
    renderMode,
    visibleLines,
    scrollYOffset,
    font,
    margin.x,
    margin.y,
    margin.indent,
    effectiveLineHeight,
    xtcThreshold,
    darkMode,
    onXtcSampleMetrics,
  ]);

  const pct = Math.min(100, Math.max(0, Math.floor(progress * 100)));
  let footerRight = '';
  if (footerMode === 'pct-time') {
    footerRight = `${pct}% · ${remainingTimeLabel}`;
  } else if (footerMode === 'ch-time') {
    footerRight = `${pct}% · ${chapterTimeLabel}`;
  } else if (footerMode === 'page-pct') {
    footerRight = `p.${pageNumber}/${totalPagesEstimate} · ${pct}%`;
  } else if (footerMode === 'pct') {
    footerRight = `${pct}%`;
  }

  return (
    <div
      className="relative w-full h-full overflow-hidden"
      style={{ width: `${DEVICE_WIDTH}px`, height: `${DEVICE_HEIGHT}px` }}
      data-testid="folio-reader"
      data-render-mode={renderMode}
      data-hud-size={hudLarge ? 'large' : 'standard'}
    >
      {/* Reading Viewport (dynamically adapts to 18px Standard or 24px Large HUD for reflow) */}
      <div
        className="relative overflow-hidden"
        style={{
          width: `${DEVICE_WIDTH}px`,
          height: `${renderMode === 'xtc2' ? XTC_PAGE_H : reflowHeight}px`,
        }}
      >
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center text-[14px] font-semibold">
            Opening book…
          </div>
        ) : renderMode === 'xtc2' ? (
          <canvas
            ref={xtcCanvasRef}
            width={XTC_SCREEN_W}
            height={XTC_PAGE_H}
            className="w-[400px] h-[224px] block pixelated"
            data-testid="xtc2-preview-canvas"
          />
        ) : (
          <div
            className="absolute left-0 right-0"
            style={{
              top: `${margin.y - scrollYOffset}px`,
              paddingLeft: `${margin.x}px`,
              paddingRight: `${margin.x}px`,
              fontFamily: font.fontFamily,
              fontSize: `${font.fontSizePx}px`,
              fontWeight: font.fontWeight ?? 400,
            }}
          >
            {visibleLines.map((line, idx) =>
              line.isSceneBreak ? (
                <div
                  key={`${line.start}-${idx}`}
                  style={{ height: `${line.height}px` }}
                  className="flex items-center justify-center gap-[14px]"
                  aria-label="Scene break"
                  data-testid="scene-break-line"
                >
                  <span className="w-[4px] h-[4px] rounded-full bg-current" />
                  <span className="w-[4px] h-[4px] rounded-full bg-current" />
                  <span className="w-[4px] h-[4px] rounded-full bg-current" />
                </div>
              ) : line.isHeading ? (
                <div
                  key={`${line.start}-${idx}`}
                  style={{ height: `${line.height}px` }}
                  className="flex flex-col items-center justify-start overflow-hidden"
                  data-testid="chapter-heading-line"
                >
                  <div
                    style={{
                      height: `${effectiveLineHeight}px`,
                      lineHeight: `${effectiveLineHeight}px`,
                    }}
                    className="whitespace-pre text-center font-bold"
                  >
                    {line.text}
                  </div>
                  {line.hasHeadingRule && (
                    <div
                      className="w-[96px] h-[1px] bg-current mt-[2px]"
                      aria-hidden="true"
                      data-testid="chapter-heading-rule"
                    />
                  )}
                </div>
              ) : (
                <div
                  key={`${line.start}-${idx}`}
                  style={{
                    height: `${line.height}px`,
                    lineHeight: `${line.height}px`,
                    paddingLeft: line.isParagraphStart ? `${margin.indent}px` : '0px',
                  }}
                  className={`whitespace-pre overflow-hidden ${line.isBoldLine ? 'font-bold' : ''}`}
                >
                  {line.text || '\u00A0'}
                </div>
              )
            )}
          </div>
        )}

        {/* Optional 2x2 Margin Guide Dots */}
        {guideDots && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            {Array.from({
              length: Math.max(1, Math.floor((reflowHeight - 16) / (effectiveLineHeight * 2))),
            }).map((_, i) => {
              const top = margin.y + Math.round(effectiveLineHeight * 0.5) + i * effectiveLineHeight * 2;
              return (
                <React.Fragment key={i}>
                  <span
                    className="absolute w-[2px] h-[2px] bg-current opacity-65"
                    style={{ left: '2px', top: `${top}px` }}
                  />
                  <span
                    className="absolute w-[2px] h-[2px] bg-current opacity-65"
                    style={{ right: '2px', top: `${top}px` }}
                  />
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Animated Top-Right Bookmark Ribbon (smooth drop / retract) */}
        <svg
          width="14"
          height="24"
          viewBox="0 0 14 24"
          className="absolute top-0 right-[8px] pointer-events-none folio-ribbon"
          style={{
            transform: `scaleY(${isBookmarked ? 1 : 0})`,
            opacity: isBookmarked ? 1 : 0,
          }}
          aria-hidden={!isBookmarked}
          aria-label="Page bookmarked"
          data-testid="bookmark-ribbon"
          data-bookmarked={isBookmarked ? 'true' : 'false'}
        >
          <polygon points="0,0 14,0 14,24 7,18 0,24" fill="currentColor" />
        </svg>
      </div>

      {/* Dynamic Editorial Footer HUD (18px Standard or 24px Accessible Large HUD) */}
      {footerMode !== 'hidden' && (
        <div
          className="absolute bottom-0 left-0 right-0 flex items-center justify-between overflow-hidden bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918]"
          style={{
            height: `${footerHeight}px`,
            paddingLeft: `${margin.x}px`,
            paddingRight: `${margin.x}px`,
            paddingBottom: '2px',
            fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
          }}
          data-testid="folio-footer-hud"
        >
          <span
            className={`${
              hudLarge ? 'text-[14.5px] font-semibold' : 'text-[11.5px] font-semibold'
            } truncate pr-2 opacity-90`}
          >
            {currentChapter ?? ''}
          </span>
          <span
            className={`${
              hudLarge ? 'text-[14.5px] font-semibold' : 'text-[11.5px] font-semibold'
            } font-mono-tabular whitespace-nowrap shrink-0`}
          >
            {footerRight}
          </span>
          {/* 2px Editorial Progress Hairline */}
          <div
            className="absolute bottom-0 left-0 h-[2px] bg-current"
            style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * DEVICE_WIDTH)}px` }}
          />
        </div>
      )}

      {/* Fast Skim Overlay Card (Hold Left + Crank) */}
      {isSkimming && (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
          style={{ fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif" }}
          data-testid="fast-skim-card"
        >
          <div className="w-[320px] rounded-[5px] border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] shadow-[3px_3px_0_currentColor] px-4 py-3.5 text-center folio-sheet-enter">
            <p className="text-[14.5px] font-bold">
              {renderMode === 'xtc2'
                ? `Skim: p.${Math.max(1, Math.round(skimProgress * totalPagesEstimate))} / ${totalPagesEstimate} (${Math.round(
                    skimProgress * 100
                  )}%)`
                : `Fast Skim: ${Math.round(skimProgress * 100)}%`}
            </p>
            {skimChapter && (
              <p className="text-[12.5px] opacity-85 truncate mt-1">{skimChapter}</p>
            )}
            <div className="mt-3 h-[14px] w-full rounded-[4px] border border-current p-[2px]">
              <div
                className="h-full bg-current rounded-[2px]"
                style={{ width: `${Math.round(Math.min(1, Math.max(0, skimProgress)) * 100)}%` }}
              />
            </div>
            <p className="mt-2.5 text-[11.5px] font-semibold opacity-80">Release [Left] to jump</p>
          </div>
        </div>
      )}
    </div>
  );
};
