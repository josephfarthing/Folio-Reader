import React, { useMemo } from 'react';
import {
  BUTTON_GLYPH_LABELS,
  BUTTON_GLYPH_SIZE,
  FOLIO_MARK_H,
  FOLIO_MARK_W,
  compileFolioMarkRects,
  compileGlyphRects,
  parseControlPromptTokens,
  type ButtonGlyphId,
} from '../lib/buttonGlyphs';

const COMPILED_CACHE: Partial<Record<ButtonGlyphId, ReturnType<typeof compileGlyphRects>>> = {};
const FOLIO_MARK_RECTS = compileFolioMarkRects();

function getGlyphRects(glyph: ButtonGlyphId) {
  let cached = COMPILED_CACHE[glyph];
  if (!cached) {
    cached = compileGlyphRects(glyph);
    COMPILED_CACHE[glyph] = cached;
  }
  return cached;
}

export interface PlaydateButtonGlyphProps {
  glyph: ButtonGlyphId;
  size?: number;
  className?: string;
  decorative?: boolean;
}

/**
 * Crisp 1-bit pixel-art Playdate hardware button sprite (A, B, D-Pad directions, Crank, Menu).
 * Uses `currentColor` so Daylight Paper, Inverted Dark Mode, and inverted hover states work automatically.
 */
export const PlaydateButtonGlyph: React.FC<PlaydateButtonGlyphProps> = ({
  glyph,
  size = BUTTON_GLYPH_SIZE,
  className = '',
  decorative = true,
}) => {
  const rects = getGlyphRects(glyph);
  const label = BUTTON_GLYPH_LABELS[glyph];

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${BUTTON_GLYPH_SIZE} ${BUTTON_GLYPH_SIZE}`}
      shapeRendering="crispEdges"
      className={`inline-block shrink-0 align-[-1.5px] ${className}`}
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? 'true' : undefined}
      aria-label={decorative ? undefined : label}
      data-testid={`pd-glyph-${glyph.toLowerCase()}`}
    >
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill="currentColor" />
      ))}
    </svg>
  );
};

export interface FolioColophonProps {
  compact?: boolean;
  className?: string;
}

/**
 * Subtle 1-bit pixel-art open-book emblem + refined serif "Folio" editorial colophon.
 * Mirrors `ui.drawFolioColophon` in `source/main.lua`.
 */
export const FolioColophon: React.FC<FolioColophonProps> = ({
  compact = false,
  className = '',
}) => (
  <span
    className={`inline-flex items-center gap-[4px] select-none ${className}`}
    data-testid="folio-colophon"
  >
    <svg
      width={FOLIO_MARK_W}
      height={FOLIO_MARK_H}
      viewBox={`0 0 ${FOLIO_MARK_W} ${FOLIO_MARK_H}`}
      shapeRendering="crispEdges"
      className="inline-block shrink-0"
      aria-hidden="true"
    >
      {FOLIO_MARK_RECTS.map((r, i) => (
        <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill="currentColor" />
      ))}
    </svg>
    <span
      className={
        compact
          ? 'text-[10.5px] font-bold tracking-[0.04em] leading-none'
          : 'text-[14px] font-bold tracking-[0.03em] leading-none'
      }
      style={{ fontFamily: "'PT Serif', Georgia, serif" }}
    >
      Folio
    </span>
  </span>
);

export interface ControlPromptProps {
  text: string;
  glyphSize?: number;
  className?: string;
}

/**
 * Renders any Playdate UI hint string with crisp inline 1-bit pixel-art button icons
 * in place of raw bracket tokens like [A], [B], [U/D], [L/R], [Left], [Right], [Crank].
 */
export const ControlPrompt: React.FC<ControlPromptProps> = ({
  text,
  glyphSize = BUTTON_GLYPH_SIZE,
  className,
}) => {
  const segments = useMemo(() => parseControlPromptTokens(text), [text]);

  return (
    <span className={className} data-control-prompt="true">
      {segments.map((seg, idx) =>
        seg.kind === 'glyph' ? (
          <React.Fragment key={`g-${idx}`}>
            <PlaydateButtonGlyph glyph={seg.glyph} size={glyphSize} />
            <span className="sr-only">{seg.label}</span>
          </React.Fragment>
        ) : (
          <React.Fragment key={`t-${idx}`}>{seg.value}</React.Fragment>
        )
      )}
    </span>
  );
};
