export type ButtonGlyphId =
  | 'A'
  | 'B'
  | 'UP'
  | 'DOWN'
  | 'LEFT'
  | 'RIGHT'
  | 'UD'
  | 'LR'
  | 'CRANK'
  | 'MENU';

export interface GlyphRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PromptSegment =
  | { kind: 'text'; value: string }
  | { kind: 'glyph'; glyph: ButtonGlyphId; label: string };

export const BUTTON_GLYPH_SIZE = 11;

/**
 * 11x11 1-bit pixel-art sprites for Playdate hardware controls.
 * Mirrors `ui.btnSpritePatterns` in `source/main.lua` pixel-for-pixel.
 * '#' = foreground ink pixel, '.' = transparent paper pixel.
 */
export const BUTTON_GLYPH_BITMAPS: Record<ButtonGlyphId, readonly string[]> = {
  A: [
    '..#######..',
    '.#########.',
    '###########',
    '####...####',
    '###.###.###',
    '###.....###',
    '###.###.###',
    '###.###.###',
    '###########',
    '.#########.',
    '..#######..',
  ],
  B: [
    '..#######..',
    '.#########.',
    '###########',
    '###....####',
    '###.###.###',
    '###....####',
    '###.###.###',
    '###....####',
    '###########',
    '.#########.',
    '..#######..',
  ],
  UP: [
    '...#####...',
    '...#####...',
    '...#####...',
    '####...####',
    '#.........#',
    '#....#....#',
    '#.........#',
    '####...####',
    '...#...#...',
    '...#...#...',
    '...#####...',
  ],
  DOWN: [
    '...#####...',
    '...#...#...',
    '...#...#...',
    '####...####',
    '#.........#',
    '#....#....#',
    '#.........#',
    '####...####',
    '...#####...',
    '...#####...',
    '...#####...',
  ],
  LEFT: [
    '...#####...',
    '...#...#...',
    '...#...#...',
    '####...####',
    '###.......#',
    '###..#....#',
    '###.......#',
    '####...####',
    '...#...#...',
    '...#...#...',
    '...#####...',
  ],
  RIGHT: [
    '...#####...',
    '...#...#...',
    '...#...#...',
    '####...####',
    '#.......###',
    '#....#..###',
    '#.......###',
    '####...####',
    '...#...#...',
    '...#...#...',
    '...#####...',
  ],
  UD: [
    '...#####...',
    '...#####...',
    '...#####...',
    '####...####',
    '#.........#',
    '#....#....#',
    '#.........#',
    '####...####',
    '...#####...',
    '...#####...',
    '...#####...',
  ],
  LR: [
    '...#####...',
    '...#...#...',
    '...#...#...',
    '####...####',
    '###.....###',
    '###..#..###',
    '###.....###',
    '####...####',
    '...#...#...',
    '...#...#...',
    '...#####...',
  ],
  CRANK: [
    '.....######',
    '.....######',
    '......##...',
    '.....##....',
    '..#####....',
    '.##...##...',
    '.#.....#...',
    '.#..#..#...',
    '.#.....#...',
    '.##...##...',
    '..#####....',
  ],
  MENU: [
    '..#######..',
    '.#########.',
    '###########',
    '###.....###',
    '###########',
    '###.....###',
    '###########',
    '###.....###',
    '###########',
    '.#########.',
    '..#######..',
  ],
};

export const BUTTON_GLYPH_LABELS: Record<ButtonGlyphId, string> = {
  A: 'A button',
  B: 'B button',
  UP: 'D-Pad Up',
  DOWN: 'D-Pad Down',
  LEFT: 'D-Pad Left',
  RIGHT: 'D-Pad Right',
  UD: 'D-Pad Up or Down',
  LR: 'D-Pad Left or Right',
  CRANK: 'Crank',
  MENU: 'Menu button',
};

export const FOLIO_MARK_W = 11;
export const FOLIO_MARK_H = 9;

/**
 * 11x9 1-bit pixel-art open-book colophon emblem for subtle "Folio" editorial branding.
 * Mirrors `ui.folioMarkPattern` in `source/main.lua` pixel-for-pixel.
 */
export const FOLIO_MARK_BITMAP: readonly string[] = [
  '.####.####.',
  '##...#...##',
  '#.##.#.##.#',
  '#....#....#',
  '#.##.#.##.#',
  '#....#....#',
  '##...#...##',
  '.####.####.',
  '.....#.....',
];

function compileBitmapRows(rows: readonly string[]): GlyphRect[] {
  const rects: GlyphRect[] = [];
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    let x = 0;
    while (x < row.length) {
      if (row[x] === '#') {
        let end = x + 1;
        while (end < row.length && row[end] === '#') end++;
        rects.push({ x, y, w: end - x, h: 1 });
        x = end;
      } else {
        x++;
      }
    }
  }
  return rects;
}

/**
 * Run-length merges contiguous '#' pixels per scanline into minimal 1px-tall SVG rects
 * for crisp 1-bit rendering with minimal DOM nodes.
 */
export function compileGlyphRects(glyph: ButtonGlyphId): GlyphRect[] {
  return compileBitmapRows(BUTTON_GLYPH_BITMAPS[glyph]);
}

export function compileFolioMarkRects(): GlyphRect[] {
  return compileBitmapRows(FOLIO_MARK_BITMAP);
}

const TOKEN_GLYPH_MAP: Record<string, ButtonGlyphId[]> = {
  A: ['A'],
  B: ['B'],
  U: ['UP'],
  UP: ['UP'],
  D: ['DOWN'],
  DOWN: ['DOWN'],
  L: ['LEFT'],
  LEFT: ['LEFT'],
  R: ['RIGHT'],
  RIGHT: ['RIGHT'],
  '▶': ['RIGHT'],
  'U/D': ['UD'],
  'L/R': ['LR'],
  CRANK: ['CRANK'],
  MENU: ['MENU'],
  'A/B': ['A', 'B'],
  'A/RIGHT': ['A', 'RIGHT'],
  'A/B/RIGHT': ['A', 'B', 'RIGHT'],
  'U/D / CRANK': ['UD', 'CRANK'],
  'U/D/CRANK': ['UD', 'CRANK'],
};

const PROMPT_TOKEN_RE =
  /\[(A\/B\/Right|A\/Right|A\/B|U\/D\s*\/\s*Crank|U\/D|L\/R|Up|Down|Left|Right|Crank|Menu|▶|A|B|U|D|L|R)\]/gi;

/**
 * Splits a Playdate UI hint string containing bracket tokens (e.g. "[A] Open · [L/R] Books · [U/D] Shelves")
 * into alternating plain-text runs and pixel-art button glyph tokens.
 */
export function parseControlPromptTokens(text: string): PromptSegment[] {
  const segments: PromptSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  PROMPT_TOKEN_RE.lastIndex = 0;

  while ((match = PROMPT_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', value: text.slice(lastIndex, match.index) });
    }
    const rawKey = match[1].replace(/\s+/g, ' ').trim().toUpperCase();
    const glyphs = TOKEN_GLYPH_MAP[rawKey];
    if (glyphs && glyphs.length > 0) {
      glyphs.forEach((glyph, idx) => {
        if (idx > 0) {
          segments.push({ kind: 'text', value: '/' });
        }
        segments.push({ kind: 'glyph', glyph, label: BUTTON_GLYPH_LABELS[glyph] });
      });
    } else {
      segments.push({ kind: 'text', value: match[0] });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}
