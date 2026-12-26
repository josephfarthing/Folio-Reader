import React, { useEffect, useMemo, useRef } from 'react';
import type { BookImage } from '../types';
import {
  generateProceduralCoverSpec,
  type ProceduralCoverSpec,
  type ProceduralPattern,
} from '../lib/folioV11';
import { blitPdbImageToCanvas2D } from '../lib/xtcAndEpub';

export const SHELF_COVER_W = 68;
export const SHELF_COVER_H = 96;

export interface BookCoverCardProps {
  title: string;
  author?: string;
  cover?: BookImage;
  width?: number;
  height?: number;
  isSelected: boolean;
  isActiveRow?: boolean;
  isLaunching?: boolean;
  progress?: number;
  isStarted: boolean;
  isFinished: boolean;
  darkMode: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
}

function samplePatternPixel(pattern: ProceduralPattern, x: number, y: number): boolean {
  switch (pattern) {
    case 'solid':
      return true;
    case 'bayer50':
      return ((x + y) & 1) === 0;
    case 'diag':
      return ((x + y) % 4) === 0;
    case 'horiz':
      return (y % 3) === 0;
    case 'dots':
      return (x % 3) === 0 && (y % 3) === 0;
    case 'checker':
      return ((((x >> 1) + (y >> 1)) & 1) === 0);
  }
}

/**
 * Renders a crisp, deterministic 1-bit procedural cover artwork layer on an exact
 * integer pixel canvas (matching Playdate's Sharp Memory LCD).
 */
export function drawProceduralCoverArtwork(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  spec: ProceduralCoverSpec,
  fgRgb: [number, number, number],
  bgRgb: [number, number, number]
): void {
  const img = ctx.createImageData(w, h);
  const data = img.data;
  const ink = spec.inverted ? bgRgb : fgRgb;
  const paper = spec.inverted ? fgRgb : bgRgb;

  // Fill background with jacket paper tone
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    data[o] = paper[0];
    data[o + 1] = paper[1];
    data[o + 2] = paper[2];
    data[o + 3] = 255;
  }

  const putPx = (x: number, y: number, useInk: boolean) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 4;
    const c = useInk ? ink : paper;
    data[o] = c[0];
    data[o + 1] = c[1];
    data[o + 2] = c[2];
  };

  const fillPatternRect = (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    pattern: ProceduralPattern,
    useInk = true
  ) => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(w, Math.floor(rx + rw));
    const y1 = Math.min(h, Math.floor(ry + rh));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if (samplePatternPixel(pattern, x, y)) {
          putPx(x, y, useInk);
        }
      }
    }
  };

  const drawRectOutline = (rx: number, ry: number, rw: number, rh: number, useInk = true) => {
    for (let x = rx; x < rx + rw; x++) {
      putPx(x, ry, useInk);
      putPx(x, ry + rh - 1, useInk);
    }
    for (let y = ry; y < ry + rh; y++) {
      putPx(rx, y, useInk);
      putPx(rx + rw - 1, y, useInk);
    }
  };

  const fillCircle = (
    cx: number,
    cy: number,
    r: number,
    pattern: ProceduralPattern,
    useInk = true
  ) => {
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2 && samplePatternPixel(pattern, x, y)) {
          putPx(x, y, useInk);
        }
      }
    }
  };

  const drawCircleRing = (cx: number, cy: number, r: number, useInk = true) => {
    for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
      for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (Math.abs(d - r) <= 0.75) {
          putPx(x, y, useInk);
        }
      }
    }
  };

  const fillDiamond = (
    cx: number,
    cy: number,
    r: number,
    pattern: ProceduralPattern,
    useInk = true
  ) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (Math.abs(x - cx) + Math.abs(y - cy) <= r && samplePatternPixel(pattern, x, y)) {
          putPx(x, y, useInk);
        }
      }
    }
  };

  const drawMotifInZone = (zx: number, zy: number, zw: number, zh: number) => {
    const cx = Math.floor(zx + zw / 2 + spec.accentOffset * 5);
    const cy = Math.floor(zy + zh / 2);
    const minDim = Math.min(zw, zh);

    switch (spec.motif) {
      case 'circles': {
        const r = Math.max(6, Math.floor(minDim * 0.38));
        fillCircle(cx - 5, cy, r, spec.pattern, true);
        drawCircleRing(cx + 6, cy + 1, Math.max(5, r - 2), true);
        break;
      }
      case 'rings': {
        const maxR = Math.max(7, Math.floor(minDim * 0.44));
        for (let i = 0; i < Math.min(4, spec.motifCount); i++) {
          const r = maxR - i * 4;
          if (r >= 3) drawCircleRing(cx, cy, r, true);
        }
        fillCircle(cx, cy, 2, 'solid', true);
        break;
      }
      case 'diamonds': {
        const count = Math.min(3, Math.max(2, spec.motifCount - 1));
        const step = Math.floor(zw / (count + 1));
        const r = Math.max(4, Math.min(9, Math.floor(minDim * 0.28)));
        for (let i = 0; i < count; i++) {
          const dx = zx + step * (i + 1);
          fillDiamond(dx, cy, r, i % 2 === 0 ? 'solid' : spec.pattern, true);
        }
        break;
      }
      case 'bars': {
        const count = Math.min(5, spec.motifCount + 1);
        const barW = Math.max(4, Math.floor((zw - 10) / (count * 1.45)));
        const startX = Math.floor(zx + (zw - count * (barW + 3)) / 2);
        for (let i = 0; i < count; i++) {
          const bh = Math.max(6, Math.floor(zh * (0.35 + ((i * 37 + spec.seed) % 55) / 100)));
          fillPatternRect(
            startX + i * (barW + 3),
            zy + zh - bh - 2,
            barW,
            bh,
            i % 2 === 0 ? 'solid' : spec.pattern,
            true
          );
        }
        break;
      }
      case 'arch': {
        const r = Math.max(8, Math.floor(Math.min(zw * 0.36, zh * 0.62)));
        fillCircle(cx, zy + zh - 2, r, spec.pattern, true);
        drawCircleRing(cx, zy + zh - 2, r + 3, true);
        break;
      }
      case 'grid': {
        const cols = 4;
        const rows = 2;
        const cell = Math.max(5, Math.min(9, Math.floor(minDim / 2.6)));
        const gx = Math.floor(zx + (zw - cols * (cell + 2)) / 2);
        const gy = Math.floor(zy + (zh - rows * (cell + 2)) / 2);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const bit = ((spec.seed >> (r * cols + c)) & 1) === 1;
            const px = gx + c * (cell + 2);
            const py = gy + r * (cell + 2);
            if (bit) {
              fillPatternRect(px, py, cell, cell, 'solid', true);
            } else {
              drawRectOutline(px, py, cell, cell, true);
            }
          }
        }
        break;
      }
    }
  };

  // Draw archetype composition while keeping the title zone crisp and readable
  switch (spec.archetype) {
    case 'triband': {
      const topH = Math.floor(h * 0.2);
      const botH = Math.floor(h * 0.24);
      fillPatternRect(0, 0, w, topH, spec.pattern, true);
      fillPatternRect(0, h - botH, w, botH, spec.pattern, true);
      fillPatternRect(0, topH, w, 2, 'solid', true);
      fillPatternRect(0, h - botH - 2, w, 2, 'solid', true);
      // Small geometric emblem inside bottom band (cleared pill)
      fillPatternRect(w / 2 - 12, h - botH + 5, 24, botH - 10, 'solid', false);
      fillDiamond(Math.floor(w / 2), Math.floor(h - botH / 2), 4, 'solid', true);
      break;
    }
    case 'bauhaus': {
      const splitY = Math.floor(h * 0.56);
      fillPatternRect(4, splitY, w - 8, 1, 'solid', true);
      drawMotifInZone(6, splitY + 3, w - 12, h - splitY - 6);
      break;
    }
    case 'spine': {
      const sw = spec.spineWidth;
      fillPatternRect(0, 0, sw, h, spec.pattern === 'dots' ? 'solid' : spec.pattern, true);
      fillPatternRect(sw, 0, 1, h, 'solid', true);
      // Bottom geometric rule + small motif on right
      const ruleY = h - 22;
      fillPatternRect(sw + 4, ruleY, w - sw - 8, 1, 'solid', true);
      drawMotifInZone(sw + 4, ruleY + 2, w - sw - 8, 18);
      break;
    }
    case 'monograph': {
      drawRectOutline(3, 3, w - 6, h - 6, true);
      if (spec.border === 'double' || spec.border === 'framed') {
        drawRectOutline(6, 6, w - 12, h - 12, true);
      } else if (spec.border === 'notched') {
        // Corner pips
        fillPatternRect(3, 3, 5, 5, 'solid', true);
        fillPatternRect(w - 8, 3, 5, 5, 'solid', true);
        fillPatternRect(3, h - 8, 5, 5, 'solid', true);
        fillPatternRect(w - 8, h - 8, 5, 5, 'solid', true);
      }
      drawMotifInZone(10, h - 32, w - 20, 22);
      break;
    }
    case 'diagonal': {
      // Crisp 1-bit diagonal wedge in lower-right corner
      for (let y = Math.floor(h * 0.45); y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (x + (y - Math.floor(h * 0.45)) * 1.15 > w * 0.85) {
            if (samplePatternPixel(spec.pattern, x, y)) {
              putPx(x, y, true);
            }
          }
        }
      }
      // Crisp top accent bar
      fillPatternRect(6, 6, w - 12, 3, 'solid', true);
      break;
    }
    case 'weave': {
      // Decorative 1-bit patterned frieze around a crisp paper title cartouche
      fillPatternRect(0, 0, w, h, spec.pattern === 'solid' ? 'bayer50' : spec.pattern, true);
      const padX = 6;
      const padTop = 9;
      const padBot = 14;
      fillPatternRect(padX, padTop, w - padX * 2, h - padTop - padBot, 'solid', false);
      drawRectOutline(padX, padTop, w - padX * 2, h - padTop - padBot, true);
      break;
    }
  }

  // Subtle book spine crease line (3px from left edge; omitted on spine/weave jackets)
  if (spec.archetype !== 'spine' && spec.archetype !== 'weave') {
    for (let y = 3; y < h - 3; y += 3) {
      putPx(3, y, true);
    }
  }

  ctx.putImageData(img, 0, 0);
}

export const BookCoverCard: React.FC<BookCoverCardProps> = React.memo(({
  title,
  author,
  cover,
  width = SHELF_COVER_W,
  height = SHELF_COVER_H,
  isSelected,
  isActiveRow = true,
  isLaunching = false,
  progress = 0,
  isStarted,
  isFinished,
  darkMode,
  onClick,
  onDoubleClick,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spec = useMemo(() => generateProceduralCoverSpec(title, author), [title, author]);
  const hasRealCover = Boolean(cover && cover.w > 0 && cover.h > 0 && cover.b);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const fg: [number, number, number] = darkMode ? [183, 181, 173] : [26, 25, 24];
    const bg: [number, number, number] = darkMode ? [26, 25, 24] : [183, 181, 173];

    if (hasRealCover && cover) {
      canvas.width = cover.w;
      canvas.height = cover.h;
      blitPdbImageToCanvas2D(ctx, cover, 0, 0, fg, bg);
    } else {
      const cw = Math.max(16, width - 2);
      const ch = Math.max(24, height - 2);
      canvas.width = cw;
      canvas.height = ch;
      drawProceduralCoverArtwork(ctx, cw, ch, spec, fg, bg);
    }
  }, [hasRealCover, cover, width, height, spec, darkMode]);

  const titleTextColor = spec.inverted
    ? 'text-[#B7B5AD] [.playdate-lcd-inverted_&]:text-[#1A1918]'
    : 'text-[#1A1918] [.playdate-lcd-inverted_&]:text-[#B7B5AD]';

  // Position title cleanly inside the archetype's unobstructed typographic zone
  const titleZoneClass = useMemo(() => {
    switch (spec.archetype) {
      case 'triband':
        return 'left-[6px] right-[4px] top-[23%] bottom-[27%] items-center justify-center text-center';
      case 'bauhaus':
        return 'left-[8px] right-[5px] top-[6px] bottom-[46%] items-start justify-start text-left';
      case 'spine':
        return 'top-[7px] bottom-[24px] right-[4px] items-start justify-between text-left';
      case 'monograph':
        return 'inset-x-[8px] top-[10px] bottom-[34px] items-center justify-center text-center';
      case 'diagonal':
        return 'left-[8px] right-[5px] top-[13px] bottom-[36%] items-start justify-start text-left';
      case 'weave':
        return 'inset-x-[9px] top-[13px] bottom-[18px] items-center justify-center text-center';
    }
  }, [spec.archetype]);

  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      aria-label={`${title}${author ? ` by ${author}` : ''}${isSelected ? ' (selected)' : ''}`}
      aria-pressed={isSelected}
      data-cover-card="true"
      data-selected={isSelected && isActiveRow ? 'true' : 'false'}
      data-testid={isSelected && isActiveRow ? 'shelf-hero-cover' : 'shelf-neighbor-cover'}
      data-procedural-archetype={hasRealCover ? 'real-cover' : spec.archetype}
      style={{ width: `${width}px`, height: `${height}px` }}
      className={`relative shrink-0 rounded-[3px] text-left cursor-pointer select-none overflow-hidden transition-[transform,box-shadow,outline-color,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] ${
        isLaunching
          ? 'opacity-0 pointer-events-none'
          : isSelected && isActiveRow
            ? 'border-2 border-current outline outline-2 outline-offset-[2px] outline-current shadow-[2px_3px_0_currentColor] -translate-y-[5px] z-10'
            : 'border border-current shadow-[1px_2px_0_currentColor] translate-y-0 opacity-95 hover:-translate-y-[2px]'
      }`}
    >
      {/* 1-bit pixel art canvas (real EPUB cover OR seeded procedural 1-bit cover) */}
      <canvas
        ref={canvasRef}
        className="w-full h-full object-contain [image-rendering:pixelated] block"
        aria-hidden="true"
      />

      {/* Crisp typographic title layer for procedural jackets */}
      {!hasRealCover && (
        <div
          className={`pointer-events-none absolute flex flex-col overflow-hidden ${titleZoneClass} ${titleTextColor}`}
          style={
            spec.archetype === 'spine' ? { left: `${spec.spineWidth + 4}px` } : undefined
          }
        >
          <span
            className="font-bold text-[8.5px] leading-[1.15] tracking-[-0.02em] line-clamp-3 w-full"
            style={{
              fontFamily: spec.serifTitle
                ? "'PT Serif', Georgia, serif"
                : "'PT Sans', system-ui, sans-serif",
            }}
          >
            {title}
          </span>
          {author && (spec.archetype === 'spine' || spec.archetype === 'weave') && (
            <span className="mt-[2px] text-[6.5px] leading-[1.05] opacity-85 truncate w-full">
              {author}
            </span>
          )}
        </div>
      )}

      {/* Crisp 1-bit reading progress bar docked at bottom edge of started/finished covers */}
      {(isFinished || isStarted || progress > 0.005) && (() => {
        const clampedRatio = isFinished ? 1 : Math.max(0.06, Math.min(1, progress));
        const pctInt = isFinished ? 100 : Math.max(1, Math.round(clampedRatio * 100));
        return (
          <div
            data-testid="cover-progress-bar"
            aria-label={isFinished ? 'Finished (100%)' : `Reading progress ${pctInt}%`}
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[7px] px-[4px] flex items-center bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] border-t border-[#1A1918] [.playdate-lcd-inverted_&]:border-[#B7B5AD]"
          >
            <div className="w-full h-[3px] border border-[#1A1918] [.playdate-lcd-inverted_&]:border-[#B7B5AD] bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918] overflow-hidden">
              <div
                className="h-full bg-[#1A1918] [.playdate-lcd-inverted_&]:bg-[#B7B5AD]"
                style={{ width: `${Math.round(clampedRatio * 100)}%` }}
              />
            </div>
          </div>
        );
      })()}
    </button>
  );
});
BookCoverCard.displayName = 'BookCoverCard';
