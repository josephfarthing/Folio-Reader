import React, { useEffect, useRef, useState } from 'react';
import { DEVICE_HEIGHT, DEVICE_WIDTH } from '../types';

export interface PlaydateConsoleProps {
  inverted: boolean;
  scale: number;
  crankAngle: number;
  onCrankDelta: (deltaDeg: number) => void;
  onUp: () => void;
  onDown: () => void;
  onLeftDown: () => void;
  onLeftUp: () => void;
  onRightDown: () => void;
  onRightUp: () => void;
  onADown: () => void;
  onAUp: () => void;
  onBDown: () => void;
  onBUp: () => void;
  onMenu: () => void;
  children: React.ReactNode;
}

export const PlaydateConsole: React.FC<PlaydateConsoleProps> = ({
  inverted,
  scale,
  crankAngle,
  onCrankDelta,
  onUp,
  onDown,
  onLeftDown,
  onLeftUp,
  onRightDown,
  onRightUp,
  onADown,
  onAUp,
  onBDown,
  onBUp,
  onMenu,
  children,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const crankTrackRef = useRef<HTMLDivElement | null>(null);
  const lastDragY = useRef<number | null>(null);
  const lastDragX = useRef<number | null>(null);
  const onCrankDeltaRef = useRef(onCrankDelta);
  onCrankDeltaRef.current = onCrankDelta;
  const [pressedKey, setPressedKey] = useState<string | null>(null);

  // Attach a non-passive wheel listener so mouse-wheel cranking smoothly turns the crank
  // without scrolling the surrounding page or triggering passive-listener warnings.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      onCrankDeltaRef.current(e.deltaY * 0.45);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const handleCrankPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    lastDragY.current = e.clientY;
  };

  const handleCrankPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lastDragY.current === null) return;
    const dy = e.clientY - lastDragY.current;
    lastDragY.current = e.clientY;
    if (Math.abs(dy) > 0.5) {
      onCrankDelta(dy * 2.2);
    }
  };

  const handleCrankPointerUp = () => {
    lastDragY.current = null;
  };

  const handleMobileCrankPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    lastDragX.current = e.clientX;
  };

  const handleMobileCrankPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lastDragX.current === null) return;
    const dx = e.clientX - lastDragX.current;
    lastDragX.current = e.clientX;
    if (Math.abs(dx) > 0.5) {
      onCrankDelta(dx * 2.2);
    }
  };

  const handleMobileCrankPointerUp = () => {
    lastDragX.current = null;
  };

  // Compute physical handle offset along the crank track for tactile visual rotation
  const rad = (crankAngle * Math.PI) / 180;
  const knobOffsetPx = Math.sin(rad) * 44;
  const mobileKnobOffsetPx = Math.sin(rad) * 34;

  return (
    <div className="flex items-center justify-center select-none">
      <div className="relative flex items-center">
        {/* Main Playdate Yellow Hardware Shell */}
        <div
          className="playdate-chassis rounded-[20px] sm:rounded-[24px] p-3 sm:p-6 border border-[#C99B00]"
          data-testid="playdate-console"
        >
          {/* Top Speaker Grille & Subtle Model Mark */}
          <div className="flex items-center justify-between mb-2.5 sm:mb-3 px-1">
            <div className="flex items-center gap-1.5" aria-hidden="true">
              {Array.from({ length: 7 }).map((_, i) => (
                <span key={i} className="w-1 h-2.5 rounded-full bg-[#24231F]/35" />
              ))}
            </div>
            <span className="text-[10px] sm:text-[11px] font-semibold tracking-[0.14em] uppercase text-[#5A4700]">
              400 × 240 · 1-Bit Memory LCD
            </span>
          </div>

          {/* Dark Bezel + Exact 400x240 Logical Screen */}
          <div className="playdate-bezel rounded-[10px] sm:rounded-[12px] p-1.5 sm:p-3">
            <div
              ref={viewportRef}
              className="relative overflow-hidden rounded-[4px] lcd-shadow"
              style={{
                width: `${DEVICE_WIDTH * scale}px`,
                height: `${DEVICE_HEIGHT * scale}px`,
              }}
              data-testid="playdate-screen-viewport"
              data-inverted={inverted ? 'true' : 'false'}
            >
              <div
                className={`origin-top-left relative overflow-hidden ${
                  inverted ? 'playdate-lcd-inverted' : 'playdate-lcd'
                }`}
                style={{
                  width: `${DEVICE_WIDTH}px`,
                  height: `${DEVICE_HEIGHT}px`,
                  transform: `scale(${scale})`,
                }}
                data-testid="playdate-lcd"
              >
                {children}
              </div>
            </div>
          </div>

          {/* Lower Tactile Hardware Controls Row */}
          <div className="mt-4 sm:mt-5 flex items-center justify-between gap-3 sm:gap-4 px-1.5 sm:px-4">
            {/* D-Pad */}
            <div className="relative w-[108px] h-[108px] shrink-0 touch-none" role="group" aria-label="D-Pad">
              {/* Up */}
              <button
                type="button"
                aria-label="D-Pad Up"
                data-pressed={pressedKey === 'up'}
                onPointerDown={() => {
                  setPressedKey('up');
                  onUp();
                }}
                onPointerUp={() => setPressedKey(null)}
                onPointerLeave={() => setPressedKey(null)}
                className="playdate-dpad absolute top-0 left-[36px] w-[36px] h-[38px] rounded-t-[7px] flex items-center justify-center text-[#E5E3DC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
              >
                <span className="text-[11px] leading-none">▲</span>
              </button>
              {/* Down */}
              <button
                type="button"
                aria-label="D-Pad Down"
                data-pressed={pressedKey === 'down'}
                onPointerDown={() => {
                  setPressedKey('down');
                  onDown();
                }}
                onPointerUp={() => setPressedKey(null)}
                onPointerLeave={() => setPressedKey(null)}
                className="playdate-dpad absolute bottom-0 left-[36px] w-[36px] h-[38px] rounded-b-[7px] flex items-center justify-center text-[#E5E3DC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
              >
                <span className="text-[11px] leading-none">▼</span>
              </button>
              {/* Left (Tap: Chapters & Marks, Hold + Crank: Fast Skim) */}
              <button
                type="button"
                aria-label="D-Pad Left (Chapters and Fast Skim)"
                title="Left · Tap for Chapters & Marks · Hold + Crank to Fast Skim"
                data-pressed={pressedKey === 'left'}
                onPointerDown={() => {
                  setPressedKey('left');
                  onLeftDown();
                }}
                onPointerUp={() => {
                  setPressedKey(null);
                  onLeftUp();
                }}
                onPointerLeave={() => {
                  if (pressedKey === 'left') {
                    setPressedKey(null);
                    onLeftUp();
                  }
                }}
                className="playdate-dpad absolute top-[36px] left-0 w-[38px] h-[36px] rounded-l-[7px] flex items-center justify-center text-[#E5E3DC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
              >
                <span className="text-[11px] leading-none">◀</span>
              </button>
              {/* Right (Next Shelf Tab / Switch Modal Tab) */}
              <button
                type="button"
                aria-label="D-Pad Right"
                title="Right · Next Shelf Tab / Switch Modal Tab"
                data-pressed={pressedKey === 'right'}
                onPointerDown={() => {
                  setPressedKey('right');
                  onRightDown();
                }}
                onPointerUp={() => {
                  setPressedKey(null);
                  onRightUp();
                }}
                onPointerLeave={() => {
                  if (pressedKey === 'right') {
                    setPressedKey(null);
                    onRightUp();
                  }
                }}
                className="playdate-dpad absolute top-[36px] right-0 w-[38px] h-[36px] rounded-r-[7px] flex items-center justify-center text-[#E5E3DC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
              >
                <span className="text-[11px] leading-none">▶</span>
              </button>
              {/* Center hub */}
              <div
                className="absolute top-[36px] left-[36px] w-[36px] h-[36px] bg-[#2D2C28] flex items-center justify-center pointer-events-none"
                aria-hidden="true"
              >
                <div className="w-3.5 h-3.5 rounded-full bg-[#22211E] shadow-inner" />
              </div>
            </div>

            {/* Center Menu & Hardware Hint */}
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                aria-label="System Menu"
                title="System Pause Menu (M or Esc)"
                onClick={onMenu}
                className="playdate-btn w-11 h-11 rounded-full flex items-center justify-center text-[11px] font-bold tracking-wider text-[#F4F2EC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
              >
                MENU
              </button>
              <span className="text-[11px] font-medium text-[#5A4700] whitespace-nowrap">
                M / Esc
              </span>
            </div>

            {/* B & A Buttons */}
            <div className="flex items-center gap-3 sm:gap-4 shrink-0 touch-none" role="group" aria-label="Action Buttons">
              <div className="flex flex-col items-center gap-1.5 mt-3">
                <button
                  type="button"
                  aria-label="B Button (Previous Page / Hold to Bookmark)"
                  title="B · Prev Page · Hold 0.5s to Bookmark (X / Backspace)"
                  data-pressed={pressedKey === 'b'}
                  onPointerDown={() => {
                    setPressedKey('b');
                    onBDown();
                  }}
                  onPointerUp={() => {
                    setPressedKey(null);
                    onBUp();
                  }}
                  onPointerLeave={() => {
                    if (pressedKey === 'b') {
                      setPressedKey(null);
                      onBUp();
                    }
                  }}
                  className="playdate-btn w-12 h-12 rounded-full flex items-center justify-center text-base font-bold text-[#F4F2EC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
                >
                  B
                </button>
                <span className="text-[11px] font-medium text-[#5A4700]">Back / Mark</span>
              </div>

              <div className="flex flex-col items-center gap-1.5 -mt-3">
                <button
                  type="button"
                  aria-label="A Button (Next Page / Open)"
                  title="A · Next Page / Open (Z / Enter / Space)"
                  data-pressed={pressedKey === 'a'}
                  onPointerDown={() => {
                    setPressedKey('a');
                    onADown();
                  }}
                  onPointerUp={() => {
                    setPressedKey(null);
                    onAUp();
                  }}
                  onPointerLeave={() => {
                    if (pressedKey === 'a') {
                      setPressedKey(null);
                      onAUp();
                    }
                  }}
                  className="playdate-btn w-12 h-12 rounded-full flex items-center justify-center text-base font-bold text-[#F4F2EC] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-[#1C1B18] cursor-pointer"
                >
                  A
                </button>
                <span className="text-[11px] font-medium text-[#5A4700]">Next / Open</span>
              </div>
            </div>
          </div>

          {/* Compact Mobile Crank Strip (<sm screens where the side crank dock is hidden) */}
          <div
            className="mt-4 pt-3 border-t border-[#D4A400]/50 flex sm:hidden items-center justify-between gap-2.5 px-1 touch-none"
            data-testid="mobile-crank-dock"
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5A4700] shrink-0">
              Crank
            </span>
            <button
              type="button"
              aria-label="Crank Backward"
              onClick={() => onCrankDelta(-45)}
              className="w-8 h-7 rounded-md border border-[#C99B00] bg-[#FFE066] text-[#1C1B18] text-xs font-bold cursor-pointer flex items-center justify-center shrink-0"
            >
              −
            </button>
            <div
              onPointerDown={handleMobileCrankPointerDown}
              onPointerMove={handleMobileCrankPointerMove}
              onPointerUp={handleMobileCrankPointerUp}
              onPointerCancel={handleMobileCrankPointerUp}
              role="slider"
              aria-label="Mobile Playdate Rotary Crank"
              aria-valuemin={0}
              aria-valuemax={360}
              aria-valuenow={Math.round(((crankAngle % 360) + 360) % 360)}
              tabIndex={0}
              className="relative flex-1 h-7 rounded-full bg-[#E5B80B]/70 border border-[#B89000] shadow-inner cursor-ew-resize flex items-center justify-center touch-none"
            >
              <div className="w-[78%] h-1.5 rounded-full bg-[#7A5E00]/35" />
              <div
                className="absolute w-7 h-5 rounded-sm bg-gradient-to-b from-[#2E2D29] to-[#1A1916] border border-[#0E0E0D] shadow-sm pointer-events-none"
                style={{ transform: `translateX(${mobileKnobOffsetPx}px)` }}
              />
            </div>
            <button
              type="button"
              aria-label="Crank Forward"
              onClick={() => onCrankDelta(45)}
              className="w-8 h-7 rounded-md border border-[#C99B00] bg-[#FFE066] text-[#1C1B18] text-xs font-bold cursor-pointer flex items-center justify-center shrink-0"
            >
              +
            </button>
          </div>
        </div>

        {/* Interactive Side Crank Dock */}
        <div className="hidden sm:flex flex-col items-center ml-2 gap-2">
          <button
            type="button"
            aria-label="Crank Backward"
            onClick={() => onCrankDelta(-45)}
            className="w-8 h-8 rounded-lg border border-[#D4CFC4] bg-white text-[#1C1B18] text-xs font-bold hover:bg-[#EFECE4] cursor-pointer flex items-center justify-center"
            title="Turn Crank Backward"
          >
            −
          </button>
          <div
            ref={crankTrackRef}
            onPointerDown={handleCrankPointerDown}
            onPointerMove={handleCrankPointerMove}
            onPointerUp={handleCrankPointerUp}
            onPointerCancel={handleCrankPointerUp}
            role="slider"
            aria-label="Playdate Rotary Crank"
            aria-valuemin={0}
            aria-valuemax={360}
            aria-valuenow={Math.round(((crankAngle % 360) + 360) % 360)}
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                onCrankDelta(-35);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                onCrankDelta(35);
              }
            }}
            title="Drag vertically or use mouse wheel to turn the Playdate Crank"
            className="relative w-11 h-32 rounded-full bg-[#DEDAD0] border border-[#BEB8AA] shadow-inner cursor-ns-resize touch-none flex items-center justify-center focus-visible:outline-2 focus-visible:outline-[#1C1B18]"
          >
            {/* Metallic crank arm */}
            <div className="w-2.5 h-24 rounded-full bg-gradient-to-b from-[#A8A399] via-[#D8D4CB] to-[#8C877D]" />
            {/* Yellow rotating handle */}
            <div
              className="absolute w-9 h-7 rounded-md bg-gradient-to-b from-[#FFD233] to-[#E5AE00] border border-[#B08600] shadow-md flex items-center justify-center pointer-events-none"
              style={{ transform: `translateY(${knobOffsetPx}px)` }}
            >
              <span className="w-4 h-0.5 rounded-full bg-[#7A5E00]/50" />
            </div>
          </div>
          <button
            type="button"
            aria-label="Crank Forward"
            onClick={() => onCrankDelta(45)}
            className="w-8 h-8 rounded-lg border border-[#D4CFC4] bg-white text-[#1C1B18] text-xs font-bold hover:bg-[#EFECE4] cursor-pointer flex items-center justify-center"
            title="Turn Crank Forward"
          >
            +
          </button>
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#66635C]">
            Crank
          </span>
        </div>
      </div>
    </div>
  );
};
