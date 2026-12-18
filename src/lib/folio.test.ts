import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inflate } from 'pako';
import {
  CONTENT_HEIGHT,
  CRANK_MODE_OPTIONS,
  DEFAULT_FONT_FAMILY_ID,
  DEFAULT_FONT_SIZE_ID,
  FONT_FAMILIES,
  FONT_SIZES,
  FOOTER_MODE_OPTIONS,
  getFooterHeightPx,
  getReflowContentHeight,
  HUD_LARGE_HEIGHT,
  HUD_STANDARD_HEIGHT,
  resolveReaderFont,
  SETTINGS_ROW_COUNT,
} from '../types';
import {
  findCurrentChapter,
  formatChapterRemainingTime,
  formatRemainingTime,
  parseBookContent,
  updateReadingPaceEma,
} from './pdbParser';
import {
  findSuffixHyphenBreak,
  isHeadingParagraph,
  isSceneBreakParagraph,
  layoutBackwardLines,
  layoutForwardLines,
  wrapParagraph,
} from './layoutEngine';
import {
  assignBookToFolder,
  buildMasterLibrary,
  createFolder,
  deleteFolderAt,
  getBooksForTab,
  getTabName,
  isRangeBookmarked,
  MAX_CUSTOM_FOLDERS,
  TAB_ALL_BOOKS,
  TAB_READING,
  toggleBookmarkForPage,
} from './libraryLogic';
import {
  compress1BitPage,
  encodeXtc2Container,
  estimateBookXtcMetrics,
  estimatePowerProfile,
  packRgbaTo1Bit,
  XTC_PAGE_BYTES,
  XTC_PAGE_H,
  XTC_SCREEN_W,
} from './xtcAndEpub';
import { stepTutorial, TUTORIAL_STEPS } from './tutorialSteps';

const fixedMeasure = (text: string) => text.length * 8;

test('parseBookContent extracts Folio User Guide PDB chapters accurately with UTF-8 byte-to-char mapping', () => {
  const guidePath = path.resolve(process.cwd(), 'public/books/Folio User Guide.pdb');
  const raw = fs.readFileSync(guidePath, 'utf-8');
  const parsed = parseBookContent(raw, true);

  assert.equal(parsed.isPDB, true);
  assert.equal(parsed.chapters.length, 6);
  assert.equal(parsed.chapters[0].title, 'Welcome to Folio');
  assert.equal(parsed.chapters[0].index, 0);
  const ch2Slice = parsed.body.slice(parsed.chapters[1].index, parsed.chapters[1].index + 28);
  assert.ok(
    ch2Slice.includes('ADDING BOOKS'),
    `Expected chapter 2 slice to start at ADDING BOOKS, got: ${ch2Slice}`
  );
  const ch6Slice = parsed.body.slice(parsed.chapters[5].index, parsed.chapters[5].index + 28);
  assert.ok(
    ch6Slice.includes('BATTERY'),
    `Expected chapter 6 slice to start at BATTERY, got: ${ch6Slice}`
  );
});

test('wrapParagraph supports soft hyphens, suffix hyphenation fallback, and strips soft hyphens when off', () => {
  const word = 'hy\u00ADphen\u00ADa\u00ADtion works';
  const linesWithHyphen = wrapParagraph(word, 0, {
    maxWidth: 64,
    lineHeight: 20,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  });

  assert.equal(linesWithHyphen[0].text, 'hyphena-');
  assert.equal(linesWithHyphen[1].text, 'tion');
  assert.equal(linesWithHyphen[2].text, 'works');

  assert.equal(findSuffixHyphenBreak('navigation', 64, fixedMeasure), 6);

  const linesWithoutHyphen = wrapParagraph(word, 0, {
    maxWidth: 80,
    lineHeight: 20,
    hyphenationEnabled: false,
    measureText: fixedMeasure,
  });
  assert.equal(linesWithoutHyphen[0].text, 'hyphenatio');
  assert.ok(!linesWithoutHyphen.some((l) => l.text.includes('\u00AD')));
});

test('layoutForwardLines and layoutBackwardLines paginate consistently across paragraphs', () => {
  const body = 'Alpha beta gamma delta.\n\nEpsilon zeta eta theta iota.\n\nKappa lambda mu nu.';
  const cfg = {
    maxWidth: 100,
    lineHeight: 20,
    paraIndent: 12,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  };

  const forward = layoutForwardLines(body, 0, 20, cfg);
  assert.ok(forward.length >= 6);
  assert.equal(forward[0].isParagraphStart, true);

  const midLine = forward[4];
  const backward = layoutBackwardLines(body, midLine.start, 4, cfg);
  assert.ok(backward.length >= 2);
  assert.ok(backward[backward.length - 1].start < midLine.start);
});

test('library shelf tabs enforce A-Z sorting, 5-folder cap, folderMap assignment, and Reading filter', () => {
  const library = buildMasterLibrary([]);
  assert.equal(library.length, 7);
  assert.equal(library[0].name, 'Adventures of Sherlock Holmes');
  assert.equal(library[1].name, 'Folio User Guide');
  assert.equal(library[library.length - 1].name, 'Ulysses - James Joyce');

  let folders = createFolder([], 'Classics');
  assert.equal(folders.length, 1);
  assert.equal(getTabName(1, folders), 'Classics');
  assert.equal(getTabName(2, folders), '+ Folder');
  assert.equal(getTabName(TAB_ALL_BOOKS, folders), 'All Books');
  assert.equal(getTabName(TAB_READING, folders), 'Reading');

  let folderMap = assignBookToFolder({}, 'Frankenstein', 'Classics');
  const folderBooks = getBooksForTab(1, library, {}, folders, folderMap);
  assert.equal(folderBooks.length, 1);
  assert.equal(folderBooks[0].name, 'Frankenstein');

  const readingBooks = getBooksForTab(
    TAB_READING,
    library,
    {
      Frankenstein: { readIndex: 500, progress: 0.25, bookmarks: [] },
      'The Great Gatsby': { readIndex: 9999, progress: 0.999, bookmarks: [] },
    },
    folders,
    folderMap
  );
  assert.equal(readingBooks.length, 1);
  assert.equal(readingBooks[0].name, 'Frankenstein');

  folderMap = assignBookToFolder(folderMap, 'Frankenstein', null);
  assert.equal(getBooksForTab(1, library, {}, folders, folderMap).length, 0);

  for (let i = 0; i < 8; i++) {
    folders = createFolder(folders, `Shelf ${i}`);
  }
  assert.equal(folders.length, MAX_CUSTOM_FOLDERS);
  assert.equal(getTabName(MAX_CUSTOM_FOLDERS + 1, folders), null);

  folderMap = assignBookToFolder(folderMap, 'Frankenstein', folders[0]);
  const deleted = deleteFolderAt(folders, folderMap, 1);
  assert.equal(deleted.folders.length, MAX_CUSTOM_FOLDERS - 1);
  assert.equal(deleted.folderMap['Frankenstein'], undefined);
});

test('bookmarks capture snippets, toggle cleanly, and adaptive time-remaining updates accurately', () => {
  const fixedDate = new Date(2026, 11, 15, 9, 30);
  const step1 = toggleBookmarkForPage(
    [],
    100,
    400,
    0.1,
    'It is a truth universally acknowledged',
    fixedDate
  );
  assert.equal(step1.added, true);
  assert.equal(step1.bookmarks.length, 1);
  assert.equal(step1.bookmarks[0].snippet, 'It is a truth universally acknowledged');
  assert.equal(isRangeBookmarked(step1.bookmarks, 80, 420), true);

  const step2 = toggleBookmarkForPage(step1.bookmarks, 80, 420, 0.1, '', fixedDate);
  assert.equal(step2.added, false);
  assert.equal(step2.bookmarks.length, 0);

  assert.equal(updateReadingPaceEma(1350, 900, 2), 1350);
  const fasterPace = updateReadingPaceEma(1350, 1800, 60);
  assert.ok(fasterPace > 1350 && fasterPace < 1800);

  assert.equal(formatRemainingTime(0, 13500, 1350), '10m left');
  assert.equal(formatRemainingTime(0, 135000, 1350), '1h 40m left');
  assert.equal(formatRemainingTime(0.996, 135000, 1350), 'Done');

  assert.equal(
    findCurrentChapter(
      [
        { title: 'Ch 1', index: 0, rawByteIndex: 1 },
        { title: 'Ch 2', index: 500, rawByteIndex: 501 },
      ],
      600
    ),
    'Ch 2'
  );
});

test('XTC2 1-bit packer, Zlib container, and 4Hz power profile match c_src/epub_bridge.c and source/main.lua', () => {
  const rgba = new Uint8ClampedArray(XTC_SCREEN_W * XTC_PAGE_H * 4);
  rgba.fill(255);
  rgba[0] = 0;
  rgba[1] = 0;
  rgba[2] = 0;

  const packed = packRgbaTo1Bit(rgba, XTC_SCREEN_W, XTC_PAGE_H, 160, false);
  assert.equal(packed.length, XTC_PAGE_BYTES);
  assert.equal(packed[0], 0x7f);
  assert.equal(packed[1], 0xff);

  const compressed = compress1BitPage(packed);
  assert.ok(compressed.length < 500);

  const container = encodeXtc2Container([compressed], [{ title: 'Chapter 1', index: 1 }]);
  const textPrefix = new TextDecoder().decode(container.slice(0, 120));
  assert.ok(textPrefix.includes('\n---XTC2---\n'));

  const sepStr = '\n---XTC2---\n';
  const sepPos = textPrefix.indexOf(sepStr);
  const lutStart = sepPos + sepStr.length;
  const view = new DataView(container.buffer, container.byteOffset + lutStart, 8);
  const pageOffset = view.getUint32(0, true);
  const pageLen = view.getUint32(4, true);
  assert.equal(pageOffset, 0);
  assert.equal(pageLen, compressed.length);

  const payload = container.slice(lutStart + 8, lutStart + 8 + pageLen);
  const inflated = inflate(payload);
  assert.equal(inflated.length, XTC_PAGE_BYTES);
  assert.equal(inflated[0], 0x7f);

  const metrics = estimateBookXtcMetrics(1100, 300000, 750);
  assert.equal(metrics.estimatedPages, 400);
  assert.ok(metrics.estimatedXtc2TotalKB < metrics.estimatedXtc1TotalKB);

  const xtc4Hz = estimatePowerProfile({ renderMode: 'xtc2', idleRefreshHz: 4 });
  const xtc20Hz = estimatePowerProfile({ renderMode: 'xtc2', idleRefreshHz: 20 });
  assert.ok(xtc4Hz.estimatedBatteryHours > xtc20Hz.estimatedBatteryHours);
  assert.equal(xtc4Hz.spiWritesPerMinIdle, 0);
});

test('5 reading font families x 6 sizes (24-46px) match Playdate .fnt assets and Large HUD viewport math', () => {
  assert.equal(FONT_FAMILIES.length, 5);
  assert.equal(FONT_SIZES.length, 6);
  assert.equal(SETTINGS_ROW_COUNT, 10);
  assert.ok(FOOTER_MODE_OPTIONS.some((o) => o.id === 'ch-time'));
  assert.deepEqual(
    CRANK_MODE_OPTIONS.map((o) => o.id),
    ['smooth', 'page']
  );

  const defaultFont = resolveReaderFont(DEFAULT_FONT_FAMILY_ID, DEFAULT_FONT_SIZE_ID);
  assert.equal(defaultFont.familyId, 'literata-bold');
  assert.equal(defaultFont.sizeId, 'large');
  assert.equal(defaultFont.fontWeight, 600);
  assert.equal(defaultFont.lineHeightPx, 33);

  const familyPrefixes: Record<string, string> = {
    'literata-bold': 'Folio-LiterataBold',
    literata: 'Folio-Literata',
    bitter: 'Folio-Bitter',
    merriweather: 'Folio-Merriweather',
    atkinson: 'Folio-Atkinson',
  };
  const sizeSuffixes: Record<string, string> = {
    small: 'Small',
    medium: 'Medium',
    large: 'Large',
    xlarge: 'XLarge',
    jumbo: 'Jumbo',
    max: 'Max',
  };

  const fontDir = path.resolve(process.cwd(), 'source/fonts/folio');
  const dirEntries = fs.readdirSync(fontDir);

  for (const fam of FONT_FAMILIES) {
    for (const sz of FONT_SIZES) {
      const resolved = resolveReaderFont(fam.id, sz.id);
      assert.ok(resolved.lineHeightPx >= 24 && resolved.lineHeightPx <= 46);
      assert.ok(resolved.fontSizePx > 14 && resolved.fontSizePx < resolved.lineHeightPx);

      const base = `${familyPrefixes[fam.id]}-${sizeSuffixes[sz.id]}`;
      assert.ok(dirEntries.includes(`${base}.fnt`), `Missing Playdate font metadata: ${base}.fnt`);
      assert.ok(
        dirEntries.some((f) => f.startsWith(`${base}-table-`) && f.endsWith(`-${sz.lineHeightPx}.png`)),
        `Missing Playdate 1-bit font sheet for ${base} at height ${sz.lineHeightPx}px`
      );
    }
  }

  assert.equal(getFooterHeightPx('pct-time', false), HUD_STANDARD_HEIGHT);
  assert.equal(getFooterHeightPx('pct-time', true), HUD_LARGE_HEIGHT);
  assert.equal(getFooterHeightPx('hidden', true), 0);

  assert.equal(getReflowContentHeight('pct-time', false), 222);
  assert.equal(getReflowContentHeight('pct-time', true), 216);
  assert.equal(getReflowContentHeight('hidden', true), CONTENT_HEIGHT);
});

test('interactive Folio tutorial has 6 steps and steps forward, backward, and completes cleanly', () => {
  assert.equal(TUTORIAL_STEPS.length, 6);
  assert.equal(TUTORIAL_STEPS[0].id, 'welcome');
  assert.equal(TUTORIAL_STEPS[5].id, 'books');
  for (const step of TUTORIAL_STEPS) {
    assert.ok(step.title.length > 0);
    assert.ok(step.body.length > 30);
    assert.ok(step.controlNote.length > 0);
  }

  // Clamps backward on first step
  assert.deepEqual(stepTutorial(0, -1), { nextStep: 0, completed: false });
  // Advances through middle steps
  assert.deepEqual(stepTutorial(0, 1), { nextStep: 1, completed: false });
  assert.deepEqual(stepTutorial(3, -1), { nextStep: 2, completed: false });
  // Advancing past the final step completes the tutorial
  assert.deepEqual(stepTutorial(5, 1), { nextStep: 5, completed: true });
});

test('all 34 Playdate .fnt files include 272 multilingual glyphs, tracking=0, valid PNG tables, and kerning pairs', () => {
  const fontDir = path.resolve(process.cwd(), 'source/fonts/folio');
  const fntFiles = fs.readdirSync(fontDir).filter((f) => f.endsWith('.fnt')).sort();
  assert.equal(fntFiles.length, 34);

  const requiredChars = ['space', 'f', 'u', 'é', 'ü', 'ñ', 'ß', 'œ', 'ł', 'ž', 'ș', 'ğ', 'Æ', '«', '—', '’', '€'];

  for (const fntName of fntFiles) {
    const base = fntName.slice(0, -4);
    const pngName = fs.readdirSync(fontDir).find((f) => f.startsWith(`${base}-table-`) && f.endsWith('.png'));
    assert.ok(pngName, `Missing PNG sheet for ${fntName}`);

    const dimMatch = pngName.match(/-table-(\d+)-(\d+)\.png$/);
    assert.ok(dimMatch, `Invalid table filename: ${pngName}`);
    const cellW = Number(dimMatch[1]);
    const cellH = Number(dimMatch[2]);

    const pngBuf = fs.readFileSync(path.join(fontDir, pngName));
    const pngW = pngBuf.readUInt32BE(16);
    const pngH = pngBuf.readUInt32BE(20);
    assert.equal(pngW, cellW * 16, `${pngName} width mismatch`);
    assert.equal(pngH, cellH * 17, `${pngName} height mismatch`);

    const lines = fs.readFileSync(path.join(fontDir, fntName), 'utf-8').split('\n');
    assert.equal(lines[0], 'tracking=0', `${fntName} should use tracking=0`);

    let sawKerning = false;
    let glyphCount = 0;
    let kernCount = 0;
    const glyphWidths = new Map<string, number>();

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trimEnd();
      if (!line) continue;
      assert.ok(!line.startsWith('--'), `${fntName} must not emit -- kerning comment collision`);
      const tab = line.lastIndexOf('\t');
      assert.ok(tab > 0, `Malformed line in ${fntName}: ${line}`);
      const key = line.slice(0, tab);
      const val = Number(line.slice(tab + 1));
      assert.ok(Number.isInteger(val), `Non-integer value in ${fntName}: ${line}`);

      if (key === 'space' || Array.from(key).length === 1) {
        assert.equal(sawKerning, false, `Glyph width after kerning in ${fntName}: ${line}`);
        assert.ok(val >= 1 && val <= cellW, `Glyph width out of range in ${fntName}: ${line}`);
        glyphWidths.set(key, val);
        glyphCount++;
      } else {
        assert.equal(Array.from(key).length, 2, `Invalid kerning key in ${fntName}: ${line}`);
        assert.ok(val >= -5 && val <= 3 && val !== 0, `Kerning offset out of bounds in ${fntName}: ${line}`);
        sawKerning = true;
        kernCount++;
      }
    }

    assert.equal(glyphCount, 272, `${fntName} should define 272 glyphs`);
    assert.ok(kernCount >= 500, `${fntName} should contain rich OpenType kerning pairs (got ${kernCount})`);
    for (const req of requiredChars) {
      assert.ok(glyphWidths.has(req), `${fntName} missing required glyph: ${req}`);
    }
    if (!base.startsWith('Folio-UI') && !base.startsWith('Folio-HUD')) {
      assert.ok((glyphWidths.get('space') ?? 0) >= 5, `${fntName} word space too narrow`);
    }
  }

  // Multi-point syllable hyphenation: natural breaks on real prose words, never "peru-sed,"
  assert.equal(findSuffixHyphenBreak('perused,', 56, fixedMeasure), -1);
  assert.equal(findSuffixHyphenBreak('unforgettable', 80, fixedMeasure), 8); // unforget-table
  assert.equal(findSuffixHyphenBreak('effusions', 48, fixedMeasure), 4);     // effu-sions
  assert.equal(findSuffixHyphenBreak('effusions', 32, fixedMeasure), 2);     // ef-fusions
  assert.equal(findSuffixHyphenBreak('enterprise', 56, fixedMeasure), 5);    // enter-prise
  assert.equal(findSuffixHyphenBreak('philosophers', 64, fixedMeasure), 7);  // philoso-phers
  assert.equal(findSuffixHyphenBreak('expedition', 48, fixedMeasure), 4);    // expe-dition
});

test('editorial headings, scene breaks, flush-left opening paragraphs, and chapter time HUD work consistently', () => {
  assert.equal(isHeadingParagraph('*Chapter One*'), true);
  assert.equal(isHeadingParagraph('* * *'), false);
  assert.equal(isSceneBreakParagraph('* * *'), true);
  assert.equal(isSceneBreakParagraph('***'), true);
  assert.equal(isSceneBreakParagraph('---'), true);
  assert.equal(isSceneBreakParagraph('• • •'), true);
  assert.equal(isSceneBreakParagraph('Normal prose.'), false);

  const sampleBook = [
    '*WELCOME TO FOLIO*',
    '',
    'First paragraph right after the chapter heading starts flush left.',
    'Second paragraph restores standard book indentation.',
    '* * *',
    'Opening paragraph after a scene break is also flush left.',
    'Following paragraph is indented again.',
  ].join('\n');

  const cfg = {
    maxWidth: 320,
    lineHeight: 28,
    paraIndent: 14,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  };

  const lines = layoutForwardLines(sampleBook, 0, 20, cfg);

  // Heading line is centered with hairline divider and no paragraph indent
  const headingLine = lines.find((l) => l.text === 'WELCOME TO FOLIO');
  assert.ok(headingLine);
  assert.equal(headingLine.isHeading, true);
  assert.equal(headingLine.hasHeadingRule, true);
  assert.equal(headingLine.isParagraphStart, false);

  // Opening paragraph immediately after heading is flush-left (no indent)
  const firstParaLine = lines.find((l) => l.text.startsWith('First paragraph'));
  assert.ok(firstParaLine);
  assert.equal(firstParaLine.isParagraphStart, false);

  // Subsequent prose paragraph keeps standard indent
  const secondParaLine = lines.find((l) => l.text.startsWith('Second paragraph'));
  assert.ok(secondParaLine);
  assert.equal(secondParaLine.isParagraphStart, true);

  // Scene break renders as dedicated ornament line
  const sceneBreakLine = lines.find((l) => l.isSceneBreak);
  assert.ok(sceneBreakLine);
  assert.equal(sceneBreakLine.text, '');

  // Paragraph immediately after scene break is flush-left; next paragraph indents
  const afterBreakLine = lines.find((l) => l.text.startsWith('Opening paragraph'));
  assert.ok(afterBreakLine);
  assert.equal(afterBreakLine.isParagraphStart, false);

  const afterAfterBreakLine = lines.find((l) => l.text.startsWith('Following paragraph'));
  assert.ok(afterAfterBreakLine);
  assert.equal(afterAfterBreakLine.isParagraphStart, true);

  // Time left in chapter HUD calculations + fallback
  const chapters = [
    { title: 'Ch 1', index: 0, rawByteIndex: 1 },
    { title: 'Ch 2', index: 6750, rawByteIndex: 6751 },
    { title: 'Ch 3', index: 135000, rawByteIndex: 135001 },
  ];
  assert.equal(formatChapterRemainingTime(chapters, 0, 200000, 1350), '5m in ch.');
  assert.equal(formatChapterRemainingTime(chapters, 6750, 200000, 1350), '1h 35m in ch.');
  // Final chapter falls back gracefully to book time remaining
  assert.equal(formatChapterRemainingTime(chapters, 135000, 148500, 1350), '10m left');
  // Chapterless .txt falls back gracefully to book time remaining
  assert.equal(formatChapterRemainingTime([], 0, 13500, 1350), '10m left');
});
