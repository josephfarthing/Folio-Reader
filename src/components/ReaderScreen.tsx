import React, { useEffect, useRef } from 'react';
import {
  DEVICE_HEIGHT,
  DEVICE_WIDTH,
  getFooterHeightPx,
  getReflowContentHeight,
  type BookImage,
  type FontOption,
  type FooterMode,
  type Footnote,
  type LayoutLine,
  type MarginPreset,
  MARGIN_PRESET_MAP,
  type RenderFormat,
  type SpacingPreset,
  SPACING_PRESET_MAP,
} from '../types';
import {
  blitPdbImageToCanvas2D,
  compress1BitPage,
  packRgbaTo1Bit,
  XTC_PAGE_H,
  XTC_SCREEN_W,
} from '../lib/xtcAndEpub';
import { ControlPrompt } from './PlaydateButtonIcon';

const InlinePdbImageCanvas: React.FC<{
  image: BookImage;
  darkMode: boolean;
  alt?: string;
}> = ({ image, darkMode, alt }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const fg: [number, number, number] = darkMode ? [183, 181, 173] : [26, 25, 24];
    const bg: [number, number, number] = darkMode ? [26, 25, 24] : [183, 181, 173];
    blitPdbImageToCanvas2D(ctx, image, 0, 0, fg, bg);
  }, [image, darkMode]);

  return (
    <canvas
      ref={canvasRef}
      width={image.w}
      height={image.h}
      aria-label={alt || 'Book illustration'}
      className="block pixelated"
      style={{ width: `${image.w}px`, height: `${image.h}px` }}
      data-testid="inline-book-image-canvas"
    />
  );
};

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
  pageFootnotes?: Footnote[];
  bookImages?: BookImage[];
  onOpenFootnotes?: () => void;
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
  pageFootnotes = [],
  bookImages = [],
  onOpenFootnotes,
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
    const boldWeight = font.boldWeight ?? 700;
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
        } else if (line.isImage && line.imageId) {
          const img = bookImages[line.imageId - 1];
          if (img && img.w > 0 && img.h > 0 && img.b) {
            const drawX = Math.floor((XTC_SCREEN_W - img.w) / 2);
            const drawY = y + Math.max(0, Math.floor((line.height - img.h) / 2));
            blitPdbImageToCanvas2D(ctx, img, drawX, drawY, [0, 0, 0], [255, 255, 255]);
          }
        } else if (line.text.trim().length > 0) {
          if (line.isHeading) {
            ctx.font = `${boldWeight} ${font.fontSizePx}px ${font.fontFamily}`;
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
            let drawX = margin.x;
            if (line.isBlockquote) {
              ctx.fillRect(margin.x + 5, y, 2, line.height);
              drawX = margin.x + 14;
            } else if (line.isListItem) {
              if (line.isListFirstLine) {
                ctx.font = `${weight} ${font.fontSizePx}px ${font.fontFamily}`;
                ctx.fillText('•', margin.x + 3, y);
              }
              drawX = margin.x + 16;
            } else if (line.isParagraphStart) {
              drawX = margin.x + margin.indent;
            }

            if (line.segments && line.segments.length > 0) {
              let cx = drawX;
              for (const seg of line.segments) {
                const segW = seg.bold ? boldWeight : weight;
                const segStyle = seg.italic ? 'italic ' : '';
                ctx.font = `${segStyle}${segW} ${font.fontSizePx}px ${font.fontFamily}`;
                ctx.fillText(seg.text, cx, y);
                cx += ctx.measureText(seg.text).width;
              }
            } else {
              ctx.font = `${line.isBoldLine ? boldWeight : weight} ${font.fontSizePx}px ${font.fontFamily}`;
              ctx.fillText(line.text, drawX, y);
            }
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
    bookImages,
    onXtcSampleMetrics,
  ]);

  const boldWeight = font.boldWeight ?? 700;
  const renderLineContent = (line: LayoutLine) => {
    if (!line.segments || line.segments.length === 0) {
      return line.text || '\u00A0';
    }
    return line.segments.map((seg, sIdx) => {
      if (seg.bold && seg.italic) {
        return (
          <strong key={sIdx} style={{ fontWeight: boldWeight }} className="italic">
            {seg.text}
          </strong>
        );
      }
      if (seg.bold) {
        return (
          <strong key={sIdx} style={{ fontWeight: boldWeight }}>
            {seg.text}
          </strong>
        );
      }
      if (seg.italic) {
        return (
          <em key={sIdx} className="italic">
            {seg.text}
          </em>
        );
      }
      return <React.Fragment key={sIdx}>{seg.text}</React.Fragment>;
    });
  };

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
              ) : line.isImage && line.imageId && bookImages[line.imageId - 1] ? (
                <div
                  key={`${line.start}-${idx}`}
                  style={{ height: `${line.height}px` }}
                  className="flex items-center justify-center overflow-hidden"
                  data-testid="inline-book-image"
                >
                  <InlinePdbImageCanvas
                    image={bookImages[line.imageId - 1]}
                    darkMode={darkMode}
                    alt={line.imageAlt}
                  />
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
                      fontWeight: boldWeight,
                    }}
                    className="whitespace-pre text-center"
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
              ) : line.isBlockquote ? (
                <div
                  key={`${line.start}-${idx}`}
                  style={{
                    height: `${line.height}px`,
                    lineHeight: `${line.height}px`,
                    paddingLeft: '14px',
                    paddingRight: '6px',
                  }}
                  className="relative whitespace-pre overflow-hidden"
                  data-testid="blockquote-line"
                >
                  <span
                    aria-hidden="true"
                    className="absolute left-[5px] top-0 bottom-0 w-[2px] bg-current"
                  />
                  {renderLineContent(line)}
                </div>
              ) : line.isListItem ? (
                <div
                  key={`${line.start}-${idx}`}
                  style={{
                    height: `${line.height}px`,
                    lineHeight: `${line.height}px`,
                    paddingLeft: '16px',
                  }}
                  className="relative whitespace-pre overflow-hidden"
                  data-testid="list-item-line"
                >
                  {line.isListFirstLine && (
                    <span aria-hidden="true" className="absolute left-[3px] top-0">
                      •
                    </span>
                  )}
                  {renderLineContent(line)}
                </div>
              ) : (
                <div
                  key={`${line.start}-${idx}`}
                  style={{
                    height: `${line.height}px`,
                    lineHeight: `${line.height}px`,
                    paddingLeft: line.isParagraphStart ? `${margin.indent}px` : '0px',
                    fontWeight: line.isBoldLine ? boldWeight : undefined,
                  }}
                  className="whitespace-pre overflow-hidden"
                >
                  {renderLineContent(line)}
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
      {footerMode !== 'hidden' ? (
        <div
          className="absolute bottom-0 left-0 right-0 flex items-center justify-between gap-2 overflow-hidden bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918]"
          style={{
            height: `${footerHeight}px`,
            paddingLeft: `${margin.x}px`,
            paddingRight: `${margin.x}px`,
            paddingBottom: '2px',
            fontFamily: "'PT Sans', system-ui, sans-serif",
          }}
          data-testid="folio-footer-hud"
        >
          <span
            className={`${
              hudLarge ? 'text-[14.5px] font-semibold' : 'text-[11.5px] font-semibold'
            } min-w-0 flex-1 truncate opacity-90`}
          >
            {currentChapter ?? ''}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {pageFootnotes.length > 0 && (
              <button
                type="button"
                onClick={onOpenFootnotes}
                aria-label={
                  pageFootnotes.length === 1
                    ? `Open footnote ${pageFootnotes[0].mark}`
                    : `Open ${pageFootnotes.length} footnotes on this page`
                }
                data-testid="footer-footnote-cue"
                className={`inline-flex items-center gap-1 rounded-[3px] border border-current px-1.5 leading-none font-bold cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918] ${
                  hudLarge ? 'h-[17px] text-[11.5px]' : 'h-[13px] text-[9.5px]'
                }`}
              >
                <span>
                  {pageFootnotes.length === 1
                    ? `Note${pageFootnotes[0].mark.length <= 4 ? ` ${pageFootnotes[0].mark}` : ''}`
                    : `${pageFootnotes.length} Notes`}
                </span>
                <svg
                  width="5"
                  height="7"
                  viewBox="0 0 5 7"
                  aria-hidden="true"
                  className="shrink-0"
                >
                  <polygon points="0,0 5,3.5 0,7" fill="currentColor" />
                </svg>
              </button>
            )}
            <span
              className={`${
                hudLarge ? 'text-[14.5px] font-semibold' : 'text-[11.5px] font-semibold'
              } font-mono-tabular whitespace-nowrap shrink-0`}
            >
              {footerRight}
            </span>
          </div>
          {/* 2px Editorial Progress Hairline */}
          <div
            className="absolute bottom-0 left-0 h-[2px] bg-current"
            style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * DEVICE_WIDTH)}px` }}
          />
        </div>
      ) : (
        pageFootnotes.length > 0 && (
          <button
            type="button"
            onClick={onOpenFootnotes}
            aria-label={
              pageFootnotes.length === 1
                ? `Open footnote ${pageFootnotes[0].mark}`
                : `Open ${pageFootnotes.length} footnotes on this page`
            }
            data-testid="footer-footnote-cue"
            style={{
              right: `${margin.x}px`,
              fontFamily: "'PT Sans', system-ui, sans-serif",
            }}
            className="absolute bottom-[3px] inline-flex items-center gap-1 h-[14px] px-1.5 rounded-[3px] border border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] text-[9.5px] leading-none font-bold cursor-pointer hover:bg-[#1A1918] hover:text-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:bg-[#B7B5AD] [.playdate-lcd-inverted_&]:hover:text-[#1A1918]"
          >
            <span>
              {pageFootnotes.length === 1
                ? `Note${pageFootnotes[0].mark.length <= 4 ? ` ${pageFootnotes[0].mark}` : ''}`
                : `${pageFootnotes.length} Notes`}
            </span>
            <svg width="5" height="7" viewBox="0 0 5 7" aria-hidden="true" className="shrink-0">
              <polygon points="0,0 5,3.5 0,7" fill="currentColor" />
            </svg>
          </button>
        )
      )}

      {/* Fast Skim Overlay Card (Hold Left + Crank) */}
      {isSkimming && (
        <div
          className="absolute inset-0 flex items-center justify-center pointer-events-none"
          style={{ fontFamily: "'PT Sans', system-ui, sans-serif" }}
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
            <p className="mt-2.5 text-[11.5px] font-semibold opacity-80">
              <ControlPrompt text="Release [Left] to jump" glyphSize={11} />
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
