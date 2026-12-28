import type { BookImage, LayoutLine, LayoutSegment } from '../types';

const SOFT_HYPHEN = '\u00AD';
export const INLINE_ITALIC_ON = '\u0002';
export const INLINE_ITALIC_OFF = '\u0003';
export const INLINE_BOLD_ON = '\u0004';
export const INLINE_BOLD_OFF = '\u0005';
export const INLINE_IMAGE_PREFIX = '\u0006IMG:';

const STYLE_ITALIC = 1;
const STYLE_BOLD = 2;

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

export function stripInlineMarkers(text: string): string {
  return text.replace(/[\u0001-\u0006]/g, '');
}

function isInlineMarker(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 1 && c <= 6;
}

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
  images?: BookImage[];
}

export function parseImageMarker(line: string): { id: number; alt: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(INLINE_IMAGE_PREFIX)) return null;
  const match = trimmed.match(/^\u0006IMG:(\d+)(?:\|(.*))?$/);
  if (!match) return null;
  const id = Number(match[1]);
  if (!Number.isFinite(id) || id < 1) return null;
  return { id, alt: (match[2] ?? '').trim() };
}

export function isSceneBreakParagraph(line: string): boolean {
  const trimmed = stripInlineMarkers(line).trim();
  if (!trimmed) return false;
  return (
    /^\*\s*\*\s*\*$/.test(trimmed) ||
    /^---+$/.test(trimmed) ||
    /^___+$/.test(trimmed) ||
    /^•\s*•\s*•$/.test(trimmed)
  );
}

export function isHeadingParagraph(line: string): boolean {
  const trimmed = stripInlineMarkers(line).trim();
  if (trimmed.length < 3 || isSceneBreakParagraph(trimmed)) return false;
  return trimmed.startsWith('*') && trimmed.endsWith('*');
}

export function isBlockquoteParagraph(line: string): boolean {
  return line.startsWith('> ');
}

export function isListItemParagraph(line: string): boolean {
  return line.startsWith('• ');
}

export function stripPlaydateBold(line: string): { display: string; isBoldLine: boolean } {
  if (isHeadingParagraph(line)) {
    return {
      display: stripInlineMarkers(line).replace(/^\s*\*/, '').replace(/\*\s*$/, '').trim(),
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
  return (
    isHeadingParagraph(prevLine) ||
    isSceneBreakParagraph(prevLine) ||
    parseImageMarker(prevLine) !== null
  );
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

function buildSegmentsFromStyles(text: string, styles: number[]): LayoutSegment[] | undefined {
  let hasStyled = false;
  for (let k = 0; k < text.length; k++) {
    if ((styles[k] ?? 0) !== 0) {
      hasStyled = true;
      break;
    }
  }
  if (!hasStyled) return undefined;

  const segments: LayoutSegment[] = [];
  let segStart = 0;
  let curStyle = styles[0] ?? 0;

  for (let k = 1; k <= text.length; k++) {
    const st = k < text.length ? (styles[k] ?? 0) : -1;
    if (st !== curStyle) {
      segments.push({
        text: text.slice(segStart, k),
        ...(curStyle & STYLE_ITALIC ? { italic: true } : {}),
        ...(curStyle & STYLE_BOLD ? { bold: true } : {}),
      });
      segStart = k;
      curStyle = st;
    }
  }
  return segments;
}

function styleBitmaskAtRawIndex(rawPara: string, targetIdx: number): number {
  let mask = 0;
  for (let k = 0; k < targetIdx && k < rawPara.length; k++) {
    const ch = rawPara[k];
    if (ch === INLINE_ITALIC_ON) mask |= STYLE_ITALIC;
    else if (ch === INLINE_ITALIC_OFF) mask &= ~STYLE_ITALIC;
    else if (ch === INLINE_BOLD_ON) mask |= STYLE_BOLD;
    else if (ch === INLINE_BOLD_OFF) mask &= ~STYLE_BOLD;
  }
  return mask;
}

export interface WrapParagraphOptions {
  suppressIndent?: boolean;
}

/**
 * Wraps a single paragraph into exact LayoutLine entries, honoring Folio soft hyphens (\u00AD),
 * syllable hyphenation fallback, centered chapter headings (`*Heading*`), scene breaks (`* * *`),
 * blockquotes (`> `), hanging bullet lists (`• `), and inline italic (`\u0002..\u0003`) /
 * bold (`\u0004..\u0005`) spans.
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

  const imgMarker = parseImageMarker(paragraph);
  if (imgMarker) {
    const img = config.images?.[imgMarker.id - 1];
    if (img && img.w > 0 && img.h > 0 && img.b.length > 0) {
      return [
        {
          text: '',
          start: paragraphStartOffset,
          stop: paragraphStartOffset + Math.max(0, paragraph.length - 1),
          height: img.h + 12,
          isBoldLine: false,
          isParagraphStart: false,
          isImage: true,
          imageId: imgMarker.id,
          imageW: img.w,
          imageH: img.h,
          ...(imgMarker.alt ? { imageAlt: imgMarker.alt } : {}),
        },
      ];
    }
    if (imgMarker.alt) {
      return wrapParagraph(
        `${INLINE_ITALIC_ON}[${imgMarker.alt}]${INLINE_ITALIC_OFF}`,
        paragraphStartOffset,
        config,
        { suppressIndent: true }
      ).map((ln) => ({
        ...ln,
        start: paragraphStartOffset,
        stop: paragraphStartOffset + Math.max(0, paragraph.length - 1),
      }));
    }
    return [];
  }

  const { display: strippedPara, isBoldLine } = stripPlaydateBold(paragraph);
  const isHeading = isBoldLine;
  let rawPara = strippedPara;
  let offsetShift = isHeading ? paragraph.indexOf('*') + 1 : 0;

  let isBlockquote = false;
  let isListItem = false;
  let blockMaxWidth = maxWidth;

  if (!isHeading && isBlockquoteParagraph(rawPara)) {
    isBlockquote = true;
    rawPara = rawPara.slice(2);
    offsetShift += 2;
    blockMaxWidth = Math.max(40, maxWidth - 20);
  } else if (!isHeading && isListItemParagraph(rawPara)) {
    isListItem = true;
    rawPara = rawPara.slice(2);
    offsetShift += 2;
    blockMaxWidth = Math.max(40, maxWidth - 16);
  }

  const lines: LayoutLine[] = [];
  let visibleLine = '';
  let visibleStyles: number[] = [];
  let lineStartInPara = 0;

  let lastSpaceVisIdx = -1;
  let lastSpaceRawIdx = -1;
  let lastHyphenVisIdx = -1;
  let lastHyphenRawIdx = -1;
  let lastHyphenIsSoft = false;

  const shouldIndentFirstLine = !isHeading && !isBlockquote && !isListItem && !suppressIndent;

  const currentLineMaxWidth = () =>
    lines.length === 0 && shouldIndentFirstLine
      ? Math.max(40, blockMaxWidth - paraIndent)
      : blockMaxWidth;

  const commitLine = (
    text: string,
    styles: number[],
    rawStart: number,
    rawStop: number
  ) => {
    const cleanText = text.replace(/\s+$/, '');
    const trimmedStyles = styles.slice(0, cleanText.length);
    const segments = buildSegmentsFromStyles(cleanText, trimmedStyles);
    const isFirstLine = lines.length === 0;
    lines.push({
      text: cleanText,
      ...(segments ? { segments } : {}),
      start: paragraphStartOffset + offsetShift + rawStart,
      stop: paragraphStartOffset + offsetShift + Math.max(rawStart, rawStop),
      height: lineHeight,
      isBoldLine,
      isParagraphStart: isFirstLine && shouldIndentFirstLine,
      ...(isHeading ? { isHeading: true } : {}),
      ...(isBlockquote ? { isBlockquote: true } : {}),
      ...(isListItem ? { isListItem: true, isListFirstLine: isFirstLine } : {}),
    });
  };

  let curStyle = 0;
  let i = 0;
  while (i < rawPara.length) {
    const ch = rawPara[i];

    // Consume zero-width inline style control markers
    if (isInlineMarker(ch)) {
      if (ch === INLINE_ITALIC_ON) curStyle |= STYLE_ITALIC;
      else if (ch === INLINE_ITALIC_OFF) curStyle &= ~STYLE_ITALIC;
      else if (ch === INLINE_BOLD_ON) curStyle |= STYLE_BOLD;
      else if (ch === INLINE_BOLD_OFF) curStyle &= ~STYLE_BOLD;
      i++;
      continue;
    }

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
        const emittedStyles = visibleStyles.slice(0, lastHyphenVisIdx);
        if (dash) emittedStyles.push(visibleStyles[lastHyphenVisIdx - 1] ?? curStyle);
        commitLine(emitted, emittedStyles, lineStartInPara, lastHyphenRawIdx);

        i = lastHyphenRawIdx + 1;
        while (i < rawPara.length && rawPara[i] === ' ') i++;
        lineStartInPara = i;
        curStyle = styleBitmaskAtRawIndex(rawPara, i);
      } else if (lastSpaceVisIdx > 0) {
        // Optional syllable-hyphenation fallback if current word has no soft hyphens
        let splitHandled = false;
        let wordEnd = i;
        while (wordEnd < rawPara.length && rawPara[wordEnd] !== ' ') {
          wordEnd++;
        }
        const rawWordStart = lastSpaceRawIdx + 1;
        const rawWordSlice = rawPara.slice(rawWordStart, wordEnd);
        const cleanWord = stripInlineMarkers(rawWordSlice).replace(/\u00AD/g, '');
        const prefix = visibleLine.slice(0, lastSpaceVisIdx);
        const availW = activeMaxW - measureText(prefix);

        const emitWordSplitAt = (splitAt: number, addDash: boolean) => {
          let seenVis = 0;
          let rawSplitPos = rawWordStart;
          let wordStyle = styleBitmaskAtRawIndex(rawPara, rawWordStart);
          const wordSegStyles: number[] = [];
          while (rawSplitPos < wordEnd && seenVis < splitAt) {
            const wc = rawPara[rawSplitPos];
            if (isInlineMarker(wc)) {
              if (wc === INLINE_ITALIC_ON) wordStyle |= STYLE_ITALIC;
              else if (wc === INLINE_ITALIC_OFF) wordStyle &= ~STYLE_ITALIC;
              else if (wc === INLINE_BOLD_ON) wordStyle |= STYLE_BOLD;
              else if (wc === INLINE_BOLD_OFF) wordStyle &= ~STYLE_BOLD;
            } else if (wc !== SOFT_HYPHEN) {
              wordSegStyles.push(wordStyle);
              seenVis++;
            }
            rawSplitPos++;
          }
          while (rawSplitPos < wordEnd && rawPara[rawSplitPos] === SOFT_HYPHEN) {
            rawSplitPos++;
          }
          const emitted = prefix + cleanWord.slice(0, splitAt) + (addDash ? '-' : '');
          const emittedStyles = [
            ...visibleStyles.slice(0, lastSpaceVisIdx),
            ...wordSegStyles,
            ...(addDash ? [wordStyle] : []),
          ];
          commitLine(emitted, emittedStyles, lineStartInPara, Math.max(lineStartInPara, rawSplitPos - 1));
          i = rawSplitPos;
          lineStartInPara = i;
          curStyle = styleBitmaskAtRawIndex(rawPara, i);
          splitHandled = true;
        };

        if (hyphenationEnabled && !isHeading && !rawWordSlice.includes(SOFT_HYPHEN) && cleanWord.length > 0) {
          const splitAt = findSuffixHyphenBreak(cleanWord, availW, measureText);
          if (splitAt > 0) {
            emitWordSplitAt(splitAt, true);
          }
        }

        // If the word itself is wider than a full line and enough room remains on this line,
        // start force-hyphenating right here (matching Playdate Lua behaviour).
        if (!splitHandled && cleanWord.length > 1 && measureText(cleanWord) > blockMaxWidth && availW >= Math.floor(activeMaxW * 0.25)) {
          // Try logical syllable break first even if hyphenation toggle is off, if it uses >=35% of availW
          const logicalSplit = !isHeading ? findSuffixHyphenBreak(cleanWord, availW, measureText) : -1;
          if (
            logicalSplit > 0 &&
            (measureText(cleanWord.slice(0, logicalSplit) + '-') >= Math.floor(availW * 0.35) ||
              measureText(cleanWord.slice(logicalSplit)) <= blockMaxWidth)
          ) {
            emitWordSplitAt(logicalSplit, true);
          } else {
            let cutLen = 0;
            let cutDash = true;
            for (let k = 1; k < cleanWord.length; k++) {
              const code = cleanWord.charCodeAt(k - 1);
              if (code >= 0xd800 && code <= 0xdbff && k < cleanWord.length) continue;
              const lastCh = cleanWord[k - 1];
              const needDash = lastCh !== '-' && lastCh !== '—' && lastCh !== '/';
              if (measureText(cleanWord.slice(0, k) + (needDash ? '-' : '')) <= availW) {
                cutLen = k;
                cutDash = needDash;
              } else {
                break;
              }
            }
            if (cutLen >= 2) {
              emitWordSplitAt(cutLen, cutDash);
            }
          }
        }

        if (!splitHandled) {
          const emitted = visibleLine.slice(0, lastSpaceVisIdx);
          const emittedStyles = visibleStyles.slice(0, lastSpaceVisIdx);
          commitLine(emitted, emittedStyles, lineStartInPara, lastSpaceRawIdx);

          i = lastSpaceRawIdx + 1;
          while (i < rawPara.length && rawPara[i] === ' ') i++;
          lineStartInPara = i;
          curStyle = styleBitmaskAtRawIndex(rawPara, i);
        }
      } else {
        // Oversized single word starting a line (wider than activeMaxW): prefer logical syllable
        // break if it fits nicely, otherwise force-hyphenate on a character boundary within activeMaxW.
        let lineSplitHandled = false;
        let wordEnd = i;
        while (wordEnd < rawPara.length && rawPara[wordEnd] !== ' ') {
          wordEnd++;
        }
        const rawWordSlice = rawPara.slice(lineStartInPara, wordEnd);
        const cleanWord = stripInlineMarkers(rawWordSlice).replace(/\u00AD/g, '');

        const emitOversizedStartSplit = (splitAt: number, addDash: boolean) => {
          let seenVis = 0;
          let rawSplitPos = lineStartInPara;
          let wordStyle = styleBitmaskAtRawIndex(rawPara, lineStartInPara);
          const segStyles: number[] = [];
          while (rawSplitPos < wordEnd && seenVis < splitAt) {
            const wc = rawPara[rawSplitPos];
            if (isInlineMarker(wc)) {
              if (wc === INLINE_ITALIC_ON) wordStyle |= STYLE_ITALIC;
              else if (wc === INLINE_ITALIC_OFF) wordStyle &= ~STYLE_ITALIC;
              else if (wc === INLINE_BOLD_ON) wordStyle |= STYLE_BOLD;
              else if (wc === INLINE_BOLD_OFF) wordStyle &= ~STYLE_BOLD;
            } else if (wc !== SOFT_HYPHEN) {
              segStyles.push(wordStyle);
              seenVis++;
            }
            rawSplitPos++;
          }
          while (rawSplitPos < wordEnd && rawPara[rawSplitPos] === SOFT_HYPHEN) {
            rawSplitPos++;
          }
          const emitted = cleanWord.slice(0, splitAt) + (addDash ? '-' : '');
          const emittedStyles = addDash ? [...segStyles, wordStyle] : segStyles;
          commitLine(emitted, emittedStyles, lineStartInPara, Math.max(lineStartInPara, rawSplitPos - 1));
          i = rawSplitPos;
          lineStartInPara = i;
          curStyle = styleBitmaskAtRawIndex(rawPara, i);
          lineSplitHandled = true;
        };

        if (hyphenationEnabled && !isHeading && !rawWordSlice.includes(SOFT_HYPHEN) && cleanWord.length > 0) {
          const splitAt = findSuffixHyphenBreak(cleanWord, activeMaxW, measureText);
          if (
            splitAt > 0 &&
            (measureText(cleanWord.slice(0, splitAt) + '-') >= Math.floor(activeMaxW * 0.35) ||
              measureText(cleanWord.slice(splitAt)) <= blockMaxWidth)
          ) {
            emitOversizedStartSplit(splitAt, true);
          }
        }

        if (!lineSplitHandled) {
          // Guaranteed forced hyphenation on a character boundary so text never overflows
          let cutLen = visibleLine.length;
          let cutDash = true;
          while (cutLen > 1) {
            const prevCode = visibleLine.charCodeAt(cutLen - 1);
            if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
              cutLen--;
              continue;
            }
            const lastCh = visibleLine[cutLen - 1];
            const needDash = lastCh !== '-' && lastCh !== '—' && lastCh !== '/';
            if (measureText(visibleLine.slice(0, cutLen) + (needDash ? '-' : '')) <= activeMaxW) {
              cutDash = needDash;
              break;
            }
            cutLen--;
          }
          if (cutLen <= 1) {
            cutLen = 1;
            if (visibleLine.length >= 2) {
              const c0 = visibleLine.charCodeAt(0);
              if (c0 >= 0xd800 && c0 <= 0xdbff) cutLen = 2;
            }
            const lastCh = visibleLine[cutLen - 1];
            cutDash = lastCh !== '-' && lastCh !== '—' && lastCh !== '/';
          }
          emitOversizedStartSplit(cutLen, cutDash && cutLen < cleanWord.length);
        }
      }

      visibleLine = '';
      visibleStyles = [];
      lastSpaceVisIdx = -1;
      lastSpaceRawIdx = -1;
      lastHyphenVisIdx = -1;
      lastHyphenRawIdx = -1;
      lastHyphenIsSoft = false;
      continue;
    }

    visibleLine = candidate;
    visibleStyles.push(curStyle);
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
    commitLine(visibleLine, visibleStyles, lineStartInPara, Math.max(lineStartInPara, rawPara.length - 1));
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
  let prevWasBlock = false;
  let consecutiveBlanks = 0;

  while (cursor <= body.length && result.length < targetLineCount) {
    const nextNl = body.indexOf('\n', cursor);
    const paraEnd = nextNl === -1 ? body.length : nextNl;
    const paraText = body.slice(cursor, paraEnd);

    if (paraText.length === 0) {
      consecutiveBlanks++;
      const needsGap = !suppressNextIndent && (prevWasBlock || consecutiveBlanks >= 2);
      if (!needsGap) {
        if (nextNl === -1) break;
        cursor = nextNl + 1;
        continue;
      }
      prevWasBlock = false;
    } else {
      consecutiveBlanks = 0;
    }

    const isBlock =
      isHeadingParagraph(paraText) ||
      isSceneBreakParagraph(paraText) ||
      parseImageMarker(paraText) !== null;
    const paraLines = wrapParagraph(paraText, cursor, config, {
      suppressIndent: suppressNextIndent,
    });

    if (isBlock) {
      suppressNextIndent = true;
      prevWasBlock = false;
    } else if (stripInlineMarkers(paraText).trim().length > 0) {
      suppressNextIndent = false;
      prevWasBlock = isBlockquoteParagraph(paraText) || isListItemParagraph(paraText);
    }

    if (paraLines.length > 0) {
      if (firstPara) {
        firstPara = false;
        const startLineIdx = paraLines.findIndex((l) => l.stop >= clampedStart);
        const sliced = startLineIdx === -1 ? paraLines : paraLines.slice(startLineIdx);
        result.push(...sliced);
      } else {
        result.push(...paraLines);
      }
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

    if (paraText.length === 0) {
      // Only emit a vertical blank spacer if preceded by a blockquote/list or another blank line
      const prevLineEnd = paraStart - 2;
      let keepSpacer = false;
      if (!precededByBlock && prevLineEnd >= 0) {
        if (body[prevLineEnd] === '\n') {
          keepSpacer = true;
        } else {
          const prevLineStart = body.lastIndexOf('\n', prevLineEnd) + 1;
          const prevLine = body.slice(prevLineStart, prevLineEnd + 1);
          keepSpacer = isBlockquoteParagraph(prevLine) || isListItemParagraph(prevLine);
        }
      }
      if (!keepSpacer) {
        if (paraStart === 0) break;
        continue;
      }
    }

    const paraLines = wrapParagraph(paraText, paraStart, config, {
      suppressIndent: precededByBlock,
    });
    const validLines =
      paraText.length === 0
        ? paraStart < beforeCharIndex
          ? paraLines
          : []
        : paraLines.filter((l) => l.start < sliceEnd);

    collected.unshift(...validLines);
    if (paraStart === 0) break;
  }

  return collected.slice(-targetLineCount);
}

/**
 * Exact pixel-height backward page solver: packs visual lines ending right before
 * `beforeCharIndex` up to `maxHeightPx`, matching forward `pageLines` height packing
 * so stepping backward across blank paragraph breaks, headings, or chapter jumps never
 * drops trailing text or drifts by 1 line per page.
 */
export function layoutBackwardPage(
  body: string,
  beforeCharIndex: number,
  maxHeightPx: number,
  config: LayoutConfig
): LayoutLine[] {
  if (body.length === 0 || beforeCharIndex <= 0) return [];
  const minLineH = Math.max(10, Math.round(config.lineHeight * 0.35));
  const probeLines = Math.max(12, Math.ceil(maxHeightPx / minLineH) + 6);
  const candidates = layoutBackwardLines(body, beforeCharIndex, probeLines, config);
  if (candidates.length === 0) return [];

  // Trim trailing blank paragraph spacer lines immediately before beforeCharIndex
  let lastContentIdx = candidates.length - 1;
  while (
    lastContentIdx > 0 &&
    candidates[lastContentIdx].text === '' &&
    !candidates[lastContentIdx].isSceneBreak &&
    !candidates[lastContentIdx].isImage
  ) {
    lastContentIdx--;
  }

  let usedH = 0;
  let startIdx = lastContentIdx;
  for (let i = lastContentIdx; i >= 0; i--) {
    const ln = candidates[i];
    const isBlank = ln.text === '' && !ln.isSceneBreak && !ln.isImage;
    if (usedH + ln.height <= maxHeightPx || i === lastContentIdx) {
      usedH += ln.height;
      if (!isBlank) {
        startIdx = i;
      }
    } else {
      break;
    }
  }

  return candidates.slice(startIdx, lastContentIdx + 1);
}

