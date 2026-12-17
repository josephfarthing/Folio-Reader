import type { LayoutLine } from '../types';

const SOFT_HYPHEN = '\u00AD';
const COMMON_SUFFIXES = [
  'tion',
  'sion',
  'ment',
  'ness',
  'able',
  'ible',
  'ical',
  'ious',
  'eous',
  'less',
  'ance',
  'ence',
  'ship',
  'ward',
  'ing',
  'ful',
  'ity',
  'ive',
  'ous',
  'est',
];

export type MeasureTextFn = (text: string) => number;

export interface LayoutConfig {
  maxWidth: number;
  lineHeight: number;
  paraIndent?: number;
  hyphenationEnabled: boolean;
  measureText: MeasureTextFn;
}

export function stripPlaydateBold(line: string): { display: string; isBoldLine: boolean } {
  const trimmed = line.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('*') && trimmed.endsWith('*')) {
    return {
      display: line.replace(/^\s*\*/, '').replace(/\*\s*$/, ''),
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

/**
 * Clean suffix + double-consonant hyphenation fallback for plain `.txt` / `.epub` words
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
  if (core.length < 8) return -1;

  const lower = core.toLowerCase();
  for (const suf of COMMON_SUFFIXES) {
    const stemLen = core.length - suf.length;
    if (lower.endsWith(suf) && stemLen >= 4) {
      let breakAt = stemLen;
      if (
        breakAt >= 5 &&
        'aeiou'.includes(suf[0]) &&
        lower[breakAt - 1] === lower[breakAt - 2] &&
        !'aeiouy'.includes(lower[breakAt - 1])
      ) {
        breakAt -= 1;
      }
      const splitIdx = leadPunct.length + breakAt;
      if (measureText(word.slice(0, splitIdx) + '-') <= maxPixelWidth) {
        return splitIdx;
      }
    }
  }

  // Double-consonant break on long words (e.g. "effusions", "communicate")
  if (core.length >= 9) {
    const maxPos = Math.min(core.length - 4, 10);
    for (let pos = maxPos; pos >= 4; pos--) {
      const c1 = lower[pos - 1];
      const c2 = lower[pos];
      if (c1 === c2 && !'aeiouy'.includes(c1)) {
        const splitIdx = leadPunct.length + pos;
        if (measureText(word.slice(0, splitIdx) + '-') <= maxPixelWidth) {
          return splitIdx;
        }
      }
    }
  }
  return -1;
}

/**
 * Wraps a single paragraph into exact LayoutLine entries, honoring Folio soft hyphens (\u00AD)
 * first and falling back cleanly to suffix hyphenation when enabled.
 */
export function wrapParagraph(
  paragraph: string,
  paragraphStartOffset: number,
  config: LayoutConfig
): LayoutLine[] {
  const { maxWidth, lineHeight, paraIndent = 0, hyphenationEnabled, measureText } = config;

  if (paragraph.length === 0) {
    return [
      {
        text: '',
        start: paragraphStartOffset,
        stop: paragraphStartOffset,
        height: Math.round(lineHeight * 0.4),
        isBoldLine: false,
        isParagraphStart: false,
      },
    ];
  }

  const { display: rawPara, isBoldLine } = stripPlaydateBold(paragraph);
  const boldOffsetShift = isBoldLine ? paragraph.indexOf('*') + 1 : 0;

  const lines: LayoutLine[] = [];
  let visibleLine = '';
  let lineStartInPara = 0;

  let lastSpaceVisIdx = -1;
  let lastSpaceRawIdx = -1;
  let lastHyphenVisIdx = -1;
  let lastHyphenRawIdx = -1;
  let lastHyphenIsSoft = false;

  const currentLineMaxWidth = () =>
    lines.length === 0 && !isBoldLine ? Math.max(40, maxWidth - paraIndent) : maxWidth;

  const commitLine = (text: string, rawStart: number, rawStop: number) => {
    const cleanText = text.replace(/\s+$/, '');
    lines.push({
      text: cleanText,
      start: paragraphStartOffset + boldOffsetShift + rawStart,
      stop: paragraphStartOffset + boldOffsetShift + Math.max(rawStart, rawStop),
      height: lineHeight,
      isBoldLine,
      isParagraphStart: lines.length === 0 && !isBoldLine,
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
        // Optional suffix-hyphenation fallback if current word has no soft hyphens
        let splitHandled = false;
        if (hyphenationEnabled) {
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
    } else if (ch === '-') {
      lastHyphenVisIdx = visibleLine.length;
      lastHyphenRawIdx = i;
      lastHyphenIsSoft = false;
    }
    i++;
  }

  if (visibleLine.length > 0) {
    commitLine(visibleLine, lineStartInPara, Math.max(lineStartInPara, rawPara.length - 1));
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

  while (cursor <= body.length && result.length < targetLineCount) {
    const nextNl = body.indexOf('\n', cursor);
    const paraEnd = nextNl === -1 ? body.length : nextNl;
    const paraText = body.slice(cursor, paraEnd);
    const paraLines = wrapParagraph(paraText, cursor, config);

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
    const paraLines = wrapParagraph(paraText, paraStart, config);
    const validLines = paraLines.filter((l) => l.start < sliceEnd);

    collected.unshift(...validLines);
    if (paraStart === 0) break;
  }

  return collected.slice(-targetLineCount);
}
