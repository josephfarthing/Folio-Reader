import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEVICE_HEIGHT, DEVICE_WIDTH, type BookEntry } from '../types';
import {
  computeBookOpenFrame,
  generateProceduralCoverSpec,
  type BookOpenRect,
} from '../lib/folioV11';
import { blitPdbImageToCanvas2D } from '../lib/xtcAndEpub';
import { drawProceduralCoverArtwork } from './BookCoverCard';

export interface BookOpenOverlayProps {
  book: BookEntry;
  startRect: BookOpenRect;
  darkMode: boolean;
  durationMs?: number;
  onComplete: () => void;
}

/**
 * Tactile 1-bit two-phase shelf-to-reader hardcover opening animation inside the 400x240 LCD.
 * Mirrors `anim.bookOpen` in `source/main.lua`:
 *  Phase 1 (t = 0.00..0.58, right on the library shelf):
 *    - Selected hardcover lifts gently off its shelf slot (keeping the shelf visible behind it)
 *    - Front cover hinges open left along the spine into a real two-page hardcover spread
 *    - Three staggered arched paper leaves flutter right-to-left across the center spine
 *  Phase 2 (t = 0.58..1.00, zoom-in):
 *    - Smoothly zooms into the right-hand open reading page until it fills 400x240
 *    - Opened left page slides naturally off the left edge before handing off to the live Reader.
 */
export const BookOpenOverlay: React.FC<BookOpenOverlayProps> = ({
  book,
  startRect,
  darkMode,
  durationMs = 460,
  onComplete,
}) => {
  const [rawT, setRawT] = useState(0);
  const coverCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const spec = useMemo(
    () => generateProceduralCoverSpec(book.name, book.author),
    [book.name, book.author]
  );
  const hasRealCover = Boolean(book.cover && book.cover.w > 0 && book.cover.h > 0 && book.cover.b);

  // Render the launching book's exact cover onto the hinged front cover leaf once
  useEffect(() => {
    const canvas = coverCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const fg: [number, number, number] = darkMode ? [183, 181, 173] : [26, 25, 24];
    const bg: [number, number, number] = darkMode ? [26, 25, 24] : [183, 181, 173];

    if (hasRealCover && book.cover) {
      canvas.width = book.cover.w;
      canvas.height = book.cover.h;
      blitPdbImageToCanvas2D(ctx, book.cover, 0, 0, fg, bg);
    } else {
      const cw = Math.max(16, Math.round(startRect.w) - 2);
      const ch = Math.max(24, Math.round(startRect.h) - 2);
      canvas.width = cw;
      canvas.height = ch;
      drawProceduralCoverArtwork(ctx, cw, ch, spec, fg, bg);
    }
  }, [hasRealCover, book.cover, startRect.w, startRect.h, spec, darkMode]);

  useEffect(() => {
    completedRef.current = false;
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion || durationMs <= 0) {
      setRawT(1);
      completedRef.current = true;
      onCompleteRef.current();
      return;
    }

    let rafId = 0;
    const startTs = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTs;
      const nextT = Math.min(1, elapsed / durationMs);
      setRawT(nextT);
      if (nextT >= 1) {
        if (!completedRef.current) {
          completedRef.current = true;
          onCompleteRef.current();
        }
        return;
      }
      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [book.name, durationMs]);

  const frame = computeBookOpenFrame(rawT, startRect, DEVICE_WIDTH, DEVICE_HEIGHT);
  const paperHex = darkMode ? '#1A1918' : '#B7B5AD';
  const inkHex = darkMode ? '#B7B5AD' : '#1A1918';

  const rx = frame.x;
  const ry = frame.y;
  const rw = frame.w;
  const rh = frame.h;
  const leftW = frame.leftSpreadW;
  const leftX = rx - leftW;
  const showHardcoverRim = frame.zoomT < 0.85;
  const rimPx = showHardcoverRim ? 3 : 0;
  const pageLinesOpacity =
    frame.zoomT < 0.65 ? 0.34 : Math.max(0, 0.34 * (1 - (frame.zoomT - 0.65) / 0.35));
  const titleHintOpacity =
    frame.zoomT > 0.2 && frame.zoomT < 0.9
      ? Math.sin(((frame.zoomT - 0.2) / 0.7) * Math.PI) * 0.78
      : 0;

  const lineCount = rh >= 150 ? 7 : 5;
  const rightLineGap = Math.max(10, Math.floor((rh - 30) / Math.max(1, lineCount)));
  const phaseLabel =
    frame.zoomT > 0 ? 'zoom' : frame.frontCoverRightW > 2 ? 'hinge' : 'spread';

  // Subtle upward perspective tilt on the front cover while it swings from 0 -> 90 deg
  const coverSkewDeg =
    frame.frontCoverRightW > 4
      ? -Math.min(16, (frame.frontCoverLiftPx / Math.max(12, frame.frontCoverRightW)) * 42)
      : 0;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-40 overflow-hidden"
      data-testid="book-open-overlay"
      data-phase={phaseLabel}
      data-zoom-t={frame.zoomT.toFixed(2)}
      data-left-spread-w={leftW}
      data-front-cover-w={frame.frontCoverRightW}
      data-flutter-count={frame.flutterPages.length}
      aria-hidden="true"
    >
      {/* Subtle 1-bit scrim over the library shelf (shelf stays clearly visible during Phase 1) */}
      <div className="absolute inset-0 bg-current" style={{ opacity: frame.veilOpacity }} />

      {/* Full-LCD crisp 1-bit vector layer: hardcover spread, pages, spine crease, and arched fluttering leaves */}
      <svg
        width={DEVICE_WIDTH}
        height={DEVICE_HEIGHT}
        viewBox={`0 0 ${DEVICE_WIDTH} ${DEVICE_HEIGHT}`}
        className="pointer-events-none absolute inset-0 block"
      >
        {/* Tactile hardcover cast drop shadow beneath the lifted open book */}
        {frame.zoomT < 0.9 && (
          <rect
            x={leftX - rimPx + 4}
            y={ry - rimPx + 5}
            width={leftW + rw + rimPx * 2}
            height={rh + rimPx * 2}
            rx={3}
            fill={inkHex}
            fillOpacity={0.38 * (1 - frame.zoomT)}
          />
        )}

        {/* Solid 1-bit hardcover jacket backing rim behind the open two-page spread */}
        {showHardcoverRim && (
          <rect
            x={leftX - rimPx}
            y={ry - rimPx}
            width={leftW + rw + rimPx * 2}
            height={rh + rimPx * 2}
            rx={3}
            fill={inkHex}
          />
        )}

        {/* Left opened page (unfolds left of spine once front cover swings past 90°, slides off-screen during Phase 2 zoom) */}
        {leftW > 2 && (
          <g data-testid="book-open-left-page">
            <rect
              x={leftX}
              y={ry}
              width={leftW}
              height={rh}
              fill={paperHex}
              stroke={inkHex}
              strokeWidth={1.5}
              shapeRendering="crispEdges"
            />
            {/* Stacked left fore-edge page lines */}
            {leftW > 20 &&
              Array.from({ length: Math.min(2, frame.foreEdgeLines) }).map((_, i) => (
                <line
                  key={`lfe-${i}`}
                  x1={leftX + 3 + i * 3}
                  y1={ry + 2}
                  x2={leftX + 3 + i * 3}
                  y2={ry + rh - 2}
                  stroke={inkHex}
                  strokeWidth={1}
                  strokeOpacity={0.48 - i * 0.14}
                  shapeRendering="crispEdges"
                />
              ))}
            {/* Subtle miniature printed lines on the left opened page */}
            {leftW > 26 &&
              pageLinesOpacity > 0.02 &&
              Array.from({ length: lineCount }).map((_, li) => {
                const ly = ry + 16 + li * rightLineGap;
                if (ly >= ry + rh - 10) return null;
                const insetL = Math.max(7, Math.round(leftW * 0.16));
                const insetR = Math.max(6, Math.round(leftW * 0.14));
                const lw = Math.max(
                  0,
                  Math.round((leftW - insetL - insetR) * (li === lineCount - 1 ? 0.58 : 1))
                );
                return lw > 6 ? (
                  <line
                    key={`lln-${li}`}
                    x1={leftX + insetL}
                    y1={ly}
                    x2={leftX + insetL + lw}
                    y2={ly}
                    stroke={inkHex}
                    strokeWidth={1.5}
                    strokeOpacity={pageLinesOpacity}
                    shapeRendering="crispEdges"
                  />
                ) : null;
              })}
            {/* Center spine gutter crease shading on inner left edge */}
            <rect
              x={Math.max(leftX, rx - 5)}
              y={ry + 1}
              width={Math.min(5, leftW)}
              height={Math.max(2, rh - 2)}
              fill={inkHex}
              fillOpacity={0.16}
            />
          </g>
        )}

        {/* Right open reading page (zoom target for Phase 2 -> fills 400x240) */}
        <g data-testid="book-open-right-page">
          <rect
            x={rx}
            y={ry}
            width={rw}
            height={rh}
            fill={paperHex}
            stroke={inkHex}
            strokeWidth={frame.zoomT < 0.92 ? 1.5 : 0}
            shapeRendering="crispEdges"
          />

          {/* Center spine crease shading on inner right edge */}
          {leftW > 2 && frame.zoomT < 0.85 && (
            <rect
              x={rx}
              y={ry + 1}
              width={4}
              height={Math.max(2, rh - 2)}
              fill={inkHex}
              fillOpacity={0.14 * (1 - frame.zoomT)}
            />
          )}

          {/* Stacked paper fore-edge lines along the right rim */}
          {Array.from({ length: frame.foreEdgeLines }).map((_, i) => {
            const fx = rx + rw - 3 - i * 3;
            return fx > rx + 12 ? (
              <line
                key={`rfe-${i}`}
                x1={fx}
                y1={ry + 2}
                x2={fx}
                y2={ry + rh - 2}
                stroke={inkHex}
                strokeWidth={1}
                strokeOpacity={0.55 - i * 0.12}
                shapeRendering="crispEdges"
              />
            ) : null;
          })}

          {/* Miniature chapter rule & printed lines on the right page */}
          {rw > 34 &&
            pageLinesOpacity > 0.02 &&
            Array.from({ length: lineCount }).map((_, li) => {
              const ly = ry + 16 + li * rightLineGap;
              if (ly >= ry + rh - 10) return null;
              const insetL = Math.max(8, Math.round(rw * 0.14));
              const insetR = Math.max(10, Math.round(rw * 0.16));
              const ratio = li === 0 ? 0.48 : li === lineCount - 1 ? 0.64 : 1;
              const lw = Math.max(0, Math.round((rw - insetL - insetR) * ratio));
              return lw > 6 ? (
                <line
                  key={`rln-${li}`}
                  x1={rx + insetL}
                  y1={ly}
                  x2={rx + insetL + lw}
                  y2={ly}
                  stroke={inkHex}
                  strokeWidth={li === 0 ? 2 : 1.5}
                  strokeOpacity={li === 0 ? pageLinesOpacity * 1.25 : pageLinesOpacity}
                  shapeRendering="crispEdges"
                />
              ) : null;
            })}
        </g>

        {/* Crisp center spine rule dividing the two-page spread */}
        {leftW > 2 && frame.zoomT < 0.88 && (
          <line
            x1={rx}
            y1={ry - rimPx}
            x2={rx}
            y2={ry + rh + rimPx}
            stroke={inkHex}
            strokeWidth={2}
            shapeRendering="crispEdges"
          />
        )}

        {/* Three staggered arched paper leaves fluttering right-to-left across the open spine */}
        {frame.flutterPages.map((leaf, idx) => {
          const tipX = rx + leaf.tipOffsetX;
          const arch = leaf.archPx;
          const topTipY = ry - Math.round(arch * 0.55);
          const botTipY = ry + rh - Math.round(arch * 0.45);
          const midX = Math.round(rx + leaf.tipOffsetX * 0.52);
          const topCtrlY = ry - Math.round(arch * 1.15);
          const botCtrlY = ry + rh - Math.round(arch * 0.9);
          const d = `M ${rx} ${ry} Q ${midX} ${topCtrlY} ${tipX} ${topTipY} L ${tipX} ${botTipY} Q ${midX} ${botCtrlY} ${rx} ${ry + rh} Z`;
          const leafSpan = Math.abs(leaf.tipOffsetX);
          const minLeafX = Math.min(rx, tipX);
          const leafLines = rh >= 130 ? 5 : 4;
          const leafLineGap = Math.max(10, Math.floor((rh - 24) / Math.max(1, leafLines)));

          return (
            <g key={`leaf-${idx}`} data-testid="book-open-flutter-leaf">
              {/* Soft underside cast shadow trailing just behind the arched turning leaf */}
              <rect
                x={leaf.tipOffsetX >= 0 ? tipX : tipX - leaf.shadowW}
                y={Math.max(ry, topTipY + 4)}
                width={leaf.shadowW}
                height={Math.max(6, rh - 6)}
                fill={inkHex}
                fillOpacity={0.2}
              />
              {/* Curved 1-bit paper leaf sweeping over the spine */}
              <path
                d={d}
                fill={paperHex}
                stroke={inkHex}
                strokeWidth={1.5}
                shapeRendering="geometricPrecision"
              />
              {/* Miniature printed lines riding along the fluttering sheet */}
              {leafSpan > 22 &&
                Array.from({ length: leafLines }).map((_, li) => {
                  const ly = topTipY + 14 + li * leafLineGap;
                  if (ly >= botTipY - 8) return null;
                  const inset = Math.max(5, Math.round(leafSpan * 0.18));
                  const lw = Math.max(
                    0,
                    Math.round((leafSpan - inset * 2) * (li === leafLines - 1 ? 0.6 : 1))
                  );
                  return lw > 6 ? (
                    <line
                      key={`fln-${idx}-${li}`}
                      x1={minLeafX + inset}
                      y1={ly}
                      x2={minLeafX + inset + lw}
                      y2={ly}
                      stroke={inkHex}
                      strokeWidth={1.25}
                      strokeOpacity={0.34}
                    />
                  ) : null;
                })}
            </g>
          );
        })}
      </svg>

      {/* Brief centered title hint inside the right page as it zooms to full screen */}
      {titleHintOpacity > 0.02 && rw >= 160 && (
        <div
          className="absolute flex flex-col items-center justify-center px-6 text-center"
          style={{
            left: `${rx}px`,
            top: `${ry}px`,
            width: `${rw}px`,
            height: `${rh}px`,
            opacity: titleHintOpacity,
          }}
        >
          <p
            className="font-bold text-[14px] leading-snug line-clamp-2 max-w-[260px]"
            style={{ fontFamily: "'PT Serif', Georgia, serif" }}
          >
            {book.name}
          </p>
          {book.author && (
            <p className="mt-1 text-[10px] truncate max-w-[220px] opacity-80">{book.author}</p>
          )}
        </div>
      )}

      {/* Hinged front cover artwork swinging open along the left spine hinge (0° -> 90°) */}
      <div
        data-testid="book-open-front-cover"
        className="absolute overflow-hidden border-2 border-current bg-[#B7B5AD] [.playdate-lcd-inverted_&]:bg-[#1A1918]"
        style={{
          display: frame.frontCoverRightW > 2 ? 'block' : 'none',
          left: `${rx}px`,
          top: `${ry}px`,
          width: `${Math.max(2, frame.frontCoverRightW)}px`,
          height: `${rh}px`,
          transformOrigin: 'left center',
          transform: coverSkewDeg !== 0 ? `skewY(${coverSkewDeg.toFixed(1)}deg)` : undefined,
        }}
      >
        <canvas
          ref={coverCanvasRef}
          className="w-full h-full object-fill [image-rendering:pixelated] block"
        />
      </div>
    </div>
  );
};
