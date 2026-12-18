import type { LayoutLine } from '../types';

const SOFT_HYPHEN = '\u00AD';
const COMMON_SUFFIXES = [
  'tions',
  'sions',
  'ments',
  'nesses',
  'fuls',
  'less',
  'ship',
  'ward',
  'hood',
  'some',
  'like',
  'wise',
  'tion',
  'sion',
  'ment',
  'ness',
  'ful',
  'able',
  'ible',
  'ance',
  'ence',
  'ing',
];

const COMMON_PREFIXES = [
  'counter',
  'circum',
  'contra',
  'super',
  'inter',
  'intro',
  'trans',
  'under',
  'after',
  'extra',
  'hyper',
  'macro',
  'micro',
  'multi',
  'photo',
  'proto',
  'pseudo',
  'retro',
  'ultra',
  'anti',
  'auto',
  'fore',
  'over',
  'post',
  'semi',
  'dis',
  'mis',
  'non',
  'out',
  'pre',
  'pro',
  'sub',
  'sur',
];

const ONSET_PAIRS = new Set([
  'bl', 'br', 'ch', 'ck', 'cl', 'cr', 'dr', 'fl', 'fr', 'gh', 'gl', 'gr',
  'ng', 'ph', 'pl', 'pr', 'qu', 'sc', 'sh', 'sk', 'sl', 'sm', 'sn', 'sp',
  'st', 'sw', 'th', 'tr', 'tw', 'wh', 'wr',
]);

const DIGRAPHS = new Set(['ch', 'ck', 'gh', 'ng', 'ph', 'qu', 'sh', 'th', 'wh']);

function isAsciiVowel(ch: string | undefined): boolean {
  return Boolean(ch && 'aeiouy'.includes(ch));
}

function hasPronouncedVowel(s: string): boolean {
  if (s.length >= 3 && s.endsWith('le') && !isAsciiVowel(s[s.length - 3])) return true;
  if (s.length >= 3 && (s.endsWith('ted') || s.endsWith('ded'))) return true;
  let core = s;
  if (core.length > 2 && (core.endsWith('ed') || core.endsWith('es'))) {
    core = core.slice(0, -2);
  } else if (core.length > 1 && core.endsWith('e')) {
    core = core.slice(0, -1);
  }
  for (let i = 0; i < core.length; i++) {
    if (isAsciiVowel(core[i])) return true;
  }
  return false;
}

export function getSyllableBreaks(core: string): number[] {
  const n = core.length;
  if (n < 6) return [];

  const lw = core.toLowerCase();
  const seen = new Set<number>();

  const addBreak = (pos: number, minL = 3) => {
    if (pos < minL || n - pos < 3 || seen.has(pos)) return;
    let leftHasV = false;
    for (let k = 0; k < pos; k++) {
      if (isAsciiVowel(lw[k])) {
        leftHasV = true;
        break;
      }
    }
    if (!leftHasV || !hasPronouncedVowel(lw.slice(pos))) return;
    seen.add(pos);
  };

  for (const pre of COMMON_PREFIXES) {
    if (n - pre.length >= 3 && lw.startsWith(pre)) {
      addBreak(pre.length, 3);
      break;
    }
  }

  let i = 0;
  while (i < n) {
    if (!isAsciiVowel(lw[i])) {
      i++;
      continue;
    }
    let vEnd = i;
    while (vEnd < n && isAsciiVowel(lw[vEnd])) vEnd++;
    const cStart = vEnd;
    let cEnd = cStart;
    while (cEnd < n && !isAsciiVowel(lw[cEnd])) cEnd++;
    const cLen = cEnd - cStart;
    if (cEnd < n) {
      if (cLen === 1) {
        addBreak(cStart, 3);
      } else if (cLen === 2) {
        const pair = lw.slice(cStart, cEnd);
        if (ONSET_PAIRS.has(pair)) {
          addBreak(cStart, 3);
        } else {
          addBreak(cStart + 1, n >= 7 ? 2 : 3);
        }
      } else if (cLen >= 3) {
        if (lw.slice(cStart, cStart + 3) === 'tch') {
          addBreak(cStart + 3, 3);
        } else {
          const firstTwo = lw.slice(cStart, cStart + 2);
          const splitPos = DIGRAPHS.has(firstTwo) ? cStart + 2 : cStart + 1;
          addBreak(splitPos, n >= 7 ? 2 : 3);
        }
      }
    }
    i = cEnd;
  }

  for (const suf of COMMON_SUFFIXES) {
    if (n > suf.length && lw.endsWith(suf)) {
      let pos = n - suf.length;
      if (
        pos >= 4 &&
        'aeiou'.includes(suf[0]) &&
        lw[pos - 1] === lw[pos - 2] &&
        !isAsciiVowel(lw[pos - 1])
      ) {
        pos -= 1;
      }
      if (!seen.has(pos - 1) && !seen.has(pos + 1)) {
        addBreak(pos, 3);
      }
      break;
    }
  }

  return Array.from(seen).sort((a, b) => a - b);
}

export type MeasureTextFn = (text: string) => number;

export interface LayoutConfig {
  maxWidth: number;
  lineHeight: number;
  paraIndent?: number;
  hyphenationEnabled: boolean;
  measureText: MeasureTextFn;
}

export function isSceneBreakParagraph(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return (
    /^\*\s*\*\s*\*$/.test(trimmed) ||
    /^---+$/.test(trimmed) ||
    /^___+$/.test(trimmed) ||
    /^•\s*•\s*•$/.test(trimmed)
  );
}

export function isHeadingParagraph(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 3 || isSceneBreakParagraph(trimmed)) return false;
  return trimmed.startsWith('*') && trimmed.endsWith('*');
}

export function stripPlaydateBold(line: string): { display: string; isBoldLine: boolean } {
  if (isHeadingParagraph(line)) {
    return {
      display: line.replace(/^\s*\*/, '').replace(/\*\s*$/, '').trim(),
      isBoldLine: true,
    };
  }
  return { display: line, isBoldLine: false };
}

export function findParagraphStart(body: string, charIndex: number): number {
  const clamped = Math.max(0, Math.min(body.length, charIndex));
  if (clamped === 0) return 0;
  const prevNl = body.lastIndexOf('\n', clamped - 1);
  return prevNl === -1 ? 0 : prevNl + 1;
}

function isPrecededByHeadingOrBreak(body: string, paraStart: number): boolean {
  if (paraStart <= 0) return false;
  let end = paraStart - 1;
  while (end >= 0 && (body[end] === '\n' || body[end] === '\r' || body[end] === ' ' || body[end] === '\t')) {
    end--;
  }
  if (end < 0) return false;
  const prevNl = body.lastIndexOf('\n', end);
  const prevLine = body.slice(prevNl === -1 ? 0 : prevNl + 1, end + 1);
  return isHeadingParagraph(prevLine) || isSceneBreakParagraph(prevLine);
}

/**
 * Multi-point syllable hyphenation fallback for plain `.txt` / `.epub` words
 * without soft hyphens, matching `tryHyphenateWord` in `source/main.lua`.
 */
export function findSuffixHyphenBreak(
  word: string,
  maxPixelWidth: number,
  measureText: MeasureTextFn
): number {
  const m = word.match(/^([^a-zA-Z]*)([a-zA-Z]+)([^a-zA-Z]*)$/);
  if (!m) return -1;
  const [, leadPunct, core] = m;
  const pts = getSyllableBreaks(core);
  if (pts.length === 0) return -1;

  for (let idx = pts.length - 1; idx >= 0; idx--) {
    const splitIdx = leadPunct.length + pts[idx];
    if (measureText(word.slice(0, splitIdx) + '-') <= maxPixelWidth) {
      return splitIdx;
    }
  }
  return -1;
}

export interface WrapParagraphOptions {
  suppressIndent?: boolean;
}

/**
 * Wraps a single paragraph into exact LayoutLine entries, honoring Folio soft hyphens (\u00AD)
 * first and falling back cleanly to syllable hyphenation when enabled.
 * Detects centered chapter headings (`*Heading*`), editorial scene breaks (`* * *`, `---`, `• • •`),
 * and suppresses opening-paragraph indents right after a heading or scene break.
 */
export function wrapParagraph(
  paragraph: string,
  paragraphStartOffset: number,
  config: LayoutConfig,
  options: WrapParagraphOptions = {}
): LayoutLine[] {
  const { maxWidth, lineHeight, paraIndent = 0, hyphenationEnabled, measureText } = config;
  const { suppressIndent = false } = options;

  if (paragraph.length === 0) {
    return [
      {
        text: '',
        start: paragraphStartOffset,
        stop: paragraphStartOffset,
        height: Math.round(lineHeight * 0.35),
        isBoldLine: false,
        isParagraphStart: false,
      },
    ];
  }

  if (isSceneBreakParagraph(paragraph)) {
    return [
      {
        text: '',
        start: paragraphStartOffset,
        stop: paragraphStartOffset + Math.max(0, paragraph.length - 1),
        height: lineHeight,
        isBoldLine: false,
        isParagraphStart: false,
        isSceneBreak: true,
      },
    ];
  }

  const { display: rawPara, isBoldLine } = stripPlaydateBold(paragraph);
  const isHeading = isBoldLine;
  const boldOffsetShift = isHeading ? paragraph.indexOf('*') + 1 : 0;

  const lines: LayoutLine[] = [];
  let visibleLine = '';
  let lineStartInPara = 0;

  let lastSpaceVisIdx = -1;
  let lastSpaceRawIdx = -1;
  let lastHyphenVisIdx = -1;
  let lastHyphenRawIdx = -1;
  let lastHyphenIsSoft = false;

  const shouldIndentFirstLine = !isHeading && !suppressIndent;

  const currentLineMaxWidth = () =>
    lines.length === 0 && shouldIndentFirstLine ? Math.max(40, maxWidth - paraIndent) : maxWidth;

  const commitLine = (text: string, rawStart: number, rawStop: number) => {
    const cleanText = text.replace(/\s+$/, '');
    lines.push({
      text: cleanText,
      start: paragraphStartOffset + boldOffsetShift + rawStart,
      stop: paragraphStartOffset + boldOffsetShift + Math.max(rawStart, rawStop),
      height: lineHeight,
      isBoldLine,
      isParagraphStart: lines.length === 0 && shouldIndentFirstLine,
      ...(isHeading ? { isHeading: true } : {}),
    });
  };

  let i = 0;
  while (i < rawPara.length) {
    const ch = rawPara[i];
    const activeMaxW = currentLineMaxWidth();

    if (ch === SOFT_HYPHEN) {
      if (hyphenationEnabled && visibleLine.length > 0) {
        if (measureText(visibleLine + '-') <= activeMaxW) {
          lastHyphenVisIdx = visibleLine.length;
          lastHyphenRawIdx = i;
          lastHyphenIsSoft = true;
        }
      }
      i++;
      continue;
    }

    const candidate = visibleLine + ch;
    const width = measureText(candidate);

    if (width > activeMaxW && visibleLine.length > 0) {
      if (lastHyphenVisIdx > 0 && lastHyphenVisIdx > lastSpaceVisIdx) {
        const dash = lastHyphenIsSoft ? '-' : '';
        const emitted = visibleLine.slice(0, lastHyphenVisIdx) + dash;
        commitLine(emitted, lineStartInPara, lastHyphenRawIdx);

        i = lastHyphenRawIdx + 1;
        while (i < rawPara.length && rawPara[i] === ' ') i++;
        lineStartInPara = i;
      } else if (lastSpaceVisIdx > 0) {
        // Optional syllable-hyphenation fallback if current word has no soft hyphens
        let splitHandled = false;
        if (hyphenationEnabled && !isHeading) {
          let wordEnd = i;
          while (wordEnd < rawPara.length && rawPara[wordEnd] !== ' ' && rawPara[wordEnd] !== SOFT_HYPHEN) {
            wordEnd++;
          }
          const rawWordStart = lastSpaceRawIdx + 1;
          const wholeWord = rawPara.slice(rawWordStart, wordEnd);
          if (!wholeWord.includes(SOFT_HYPHEN)) {
            const prefix = visibleLine.slice(0, lastSpaceVisIdx);
            const availW = activeMaxW - measureText(prefix);
            const splitAt = findSuffixHyphenBreak(wholeWord, availW, measureText);
            if (splitAt > 0) {
              const emitted = prefix + wholeWord.slice(0, splitAt) + '-';
              commitLine(emitted, lineStartInPara, rawWordStart + splitAt - 1);
              i = rawWordStart + splitAt;
              lineStartInPara = i;
              splitHandled = true;
            }
          }
        }

        if (!splitHandled) {
          const emitted = visibleLine.slice(0, lastSpaceVisIdx);
          commitLine(emitted, lineStartInPara, lastSpaceRawIdx);

          i = lastSpaceRawIdx + 1;
          while (i < rawPara.length && rawPara[i] === ' ') i++;
          lineStartInPara = i;
        }
      } else {
        commitLine(visibleLine, lineStartInPara, Math.max(lineStartInPara, i - 1));
        lineStartInPara = i;
      }

      visibleLine = '';
      lastSpaceVisIdx = -1;
      lastSpaceRawIdx = -1;
      lastHyphenVisIdx = -1;
      lastHyphenRawIdx = -1;
      lastHyphenIsSoft = false;
      continue;
    }

    visibleLine = candidate;
    if (ch === ' ') {
      lastSpaceVisIdx = visibleLine.length;
      lastSpaceRawIdx = i;
    } else if (ch === '-' || ch === '—') {
      lastHyphenVisIdx = visibleLine.length;
      lastHyphenRawIdx = i;
      lastHyphenIsSoft = false;
    }
    i++;
  }

  if (visibleLine.length > 0) {
    commitLine(visibleLine, lineStartInPara, Math.max(lineStartInPara, rawPara.length - 1));
  }

  if (isHeading && lines.length > 0) {
    const lastLine = lines[lines.length - 1];
    lastLine.hasHeadingRule = true;
    lastLine.height = lineHeight + 8;
  }

  return lines;
}

export function layoutForwardLines(
  body: string,
  startCharIndex: number,
  targetLineCount: number,
  config: LayoutConfig
): LayoutLine[] {
  if (body.length === 0) return [];
  const clampedStart = Math.max(0, Math.min(body.length - 1, startCharIndex));
  const paraStart = findParagraphStart(body, clampedStart);

  const result: LayoutLine[] = [];
  let cursor = paraStart;
  let firstPara = true;
  let suppressNextIndent = isPrecededByHeadingOrBreak(body, paraStart);

  while (cursor <= body.length && result.length < targetLineCount) {
    const nextNl = body.indexOf('\n', cursor);
    const paraEnd = nextNl === -1 ? body.length : nextNl;
    const paraText = body.slice(cursor, paraEnd);

    if (paraText.length === 0 && suppressNextIndent) {
      if (nextNl === -1) break;
      cursor = nextNl + 1;
      continue;
    }

    const isBlock = isHeadingParagraph(paraText) || isSceneBreakParagraph(paraText);
    const paraLines = wrapParagraph(paraText, cursor, config, {
      suppressIndent: suppressNextIndent,
    });

    if (isBlock) {
      suppressNextIndent = true;
    } else if (paraText.trim().length > 0) {
      suppressNextIndent = false;
    }

    if (firstPara) {
      firstPara = false;
      const startLineIdx = paraLines.findIndex((l) => l.stop >= clampedStart);
      const sliced = startLineIdx === -1 ? paraLines : paraLines.slice(startLineIdx);
      result.push(...sliced);
    } else {
      result.push(...paraLines);
    }

    if (nextNl === -1) break;
    cursor = nextNl + 1;
  }

  return result;
}

export function layoutBackwardLines(
  body: string,
  beforeCharIndex: number,
  targetLineCount: number,
  config: LayoutConfig
): LayoutLine[] {
  if (body.length === 0 || beforeCharIndex <= 0) return [];

  const collected: LayoutLine[] = [];
  let paraEnd = beforeCharIndex;
  let safety = 0;

  while (paraEnd > 0 && collected.length < targetLineCount && safety < 200) {
    safety++;
    const searchFrom = Math.max(0, paraEnd - 1);
    const prevNl = body.lastIndexOf('\n', searchFrom);
    let paraStart: number;
    let sliceEnd: number;

    if (body[searchFrom] === '\n') {
      const earlierNl = searchFrom > 0 ? body.lastIndexOf('\n', searchFrom - 1) : -1;
      paraStart = earlierNl + 1;
      sliceEnd = searchFrom;
      paraEnd = earlierNl === -1 ? 0 : earlierNl + 1;
    } else {
      paraStart = prevNl + 1;
      sliceEnd = paraEnd;
      paraEnd = prevNl === -1 ? 0 : prevNl + 1;
    }

    const fullParaEnd = body.indexOf('\n', paraStart);
    const actualEnd = fullParaEnd === -1 ? body.length : fullParaEnd;
    const paraText = body.slice(paraStart, actualEnd);
    const precededByBlock = isPrecededByHeadingOrBreak(body, paraStart);

    if (paraText.length === 0 && precededByBlock) {
      if (paraStart === 0) break;
      continue;
    }

    const paraLines = wrapParagraph(paraText, paraStart, config, {
      suppressIndent: precededByBlock,
    });
    const validLines = paraLines.filter((l) => l.start < sliceEnd);

    collected.unshift(...validLines);
    if (paraStart === 0) break;
  }

  return collected.slice(-targetLineCount);
}
