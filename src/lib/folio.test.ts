import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { deflate, inflate } from 'pako';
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
  findCurrentChapterIndex,
  findFootnotesInRange,
  formatChapterRemainingTime,
  formatRemainingTime,
  getNavInitialSelectedIndex,
  parseBookContent,
  updateReadingPaceEma,
  wrapListIndex,
} from './pdbParser';
import {
  findSuffixHyphenBreak,
  INLINE_BOLD_OFF,
  INLINE_BOLD_ON,
  INLINE_IMAGE_PREFIX,
  INLINE_ITALIC_OFF,
  INLINE_ITALIC_ON,
  isHeadingParagraph,
  isSceneBreakParagraph,
  layoutBackwardLines,
  layoutBackwardPage,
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
  resetBookProgress,
  TAB_ALL_BOOKS,
  TAB_READING,
  toggleBookFinished,
  toggleBookmarkForPage,
} from './libraryLogic';
import {
  buildFlatEpubCacheKey,
  CALIBRE_EXPLICIT_NONE,
  cleanCalibreFilename,
  formatAuthorSubtitle,
  isSupportedBookFilename,
  lookupCalibreMeta,
  normalizeCalibrePath,
  parseMetadataCalibreJson,
  parseMetadataOpfXml,
  resolveCalibreShelves,
} from './calibreMetadata';
import {
  compress1BitPage,
  decodePdbImageTo1Bit,
  encodeGrayAlphaTo1BitBase64,
  encodeXtc2Container,
  estimateBookXtcMetrics,
  estimatePowerProfile,
  MAX_IMAGE_OUT_H,
  MAX_IMAGE_OUT_W,
  packRgbaTo1Bit,
  parseEpubArrayBuffer,
  XTC_PAGE_BYTES,
  XTC_PAGE_H,
  XTC_SCREEN_W,
} from './xtcAndEpub';
import { stepTutorial, TUTORIAL_STEPS } from './tutorialSteps';
import {
  createInitialBatteryState,
  formatConservativeHours,
  isBatteryModelCalibrated,
  predictBatteryRemaining,
  recordBatteryPageTurn,
} from './batteryPredictor';

const fixedMeasure = (text: string) => text.length * 8;

test('parseBookContent extracts Folio User Guide PDB chapters accurately with UTF-8 byte-to-char mapping', () => {
  const guidePath = path.resolve(process.cwd(), 'public/books/Folio User Guide.pdb');
  const raw = fs.readFileSync(guidePath, 'utf-8');
  const parsed = parseBookContent(raw, true);

  assert.equal(parsed.isPDB, true);
  assert.equal(parsed.chapters.length, 7);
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
  const ch7Slice = parsed.body.slice(parsed.chapters[6].index, parsed.chapters[6].index + 32);
  assert.equal(parsed.chapters[6].title, 'Credits & Font Licences');
  assert.ok(
    ch7Slice.includes('CREDITS & FONT LICENCES'),
    `Expected chapter 7 slice to start at CREDITS & FONT LICENCES, got: ${ch7Slice}`
  );
  assert.equal(parsed.notes.length, 1);
  assert.equal(parsed.notes[0].mark, '*');
  assert.ok(
    parsed.notes[0].index >= parsed.chapters[3].index &&
      parsed.notes[0].index < parsed.chapters[4].index,
    'Sample footnote should sit inside Chapter 4 (Reading Controls)'
  );
  assert.ok(parsed.notes[0].text.includes('Discworld'));
  const sourceGuide = fs.readFileSync(path.resolve(process.cwd(), 'source/books/Folio User Guide.pdb'), 'utf-8');
  assert.equal(sourceGuide, raw, 'source/ and public/ Folio User Guide.pdb must stay in sync');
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

test('12 reading font families x 6 sizes (24-46px) match Playdate .fnt assets and Large HUD viewport math', () => {
  assert.equal(FONT_FAMILIES.length, 12);
  assert.equal(FONT_SIZES.length, 6);
  assert.equal(SETTINGS_ROW_COUNT, 10);
  assert.ok(FOOTER_MODE_OPTIONS.some((o) => o.id === 'ch-time'));
  assert.deepEqual(
    CRANK_MODE_OPTIONS.map((o) => o.id),
    ['smooth', 'page']
  );

  const defaultFont = resolveReaderFont(DEFAULT_FONT_FAMILY_ID, DEFAULT_FONT_SIZE_ID);
  assert.equal(defaultFont.familyId, 'dejavu-serif');
  assert.equal(defaultFont.sizeId, 'large');
  assert.equal(defaultFont.fontWeight, 400);
  assert.equal(defaultFont.lineHeightPx, 33);

  const familyPrefixes: Record<string, string> = {
    'dejavu-serif': 'Folio-DejaVuSerif',
    'dejavu-serif-bold': 'Folio-DejaVuSerifBold',
    'neva-serif': 'Folio-NevaSerif',
    'neva-serif-bold': 'Folio-NevaSerifBold',
    'classic-serif': 'Folio-ClassicSerif',
    'classic-serif-bold': 'Folio-ClassicSerifBold',
    'dejavu-sans': 'Folio-DejaVuSans',
    'neva-sans': 'Folio-NevaSans',
    'classic-sans': 'Folio-ClassicSans',
    'humanist-sans': 'Folio-HumanistSans',
    'book-slab': 'Folio-BookSlab',
    'press-serif': 'Folio-PressSerif',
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
      assert.ok((resolved.boldWeight ?? 0) >= 700);

      for (const styleSuffix of ['', '-Italic', '-Bold']) {
        const base = `${familyPrefixes[fam.id]}-${sizeSuffixes[sz.id]}${styleSuffix}`;
        assert.ok(dirEntries.includes(`${base}.fnt`), `Missing Playdate font metadata: ${base}.fnt`);
        assert.ok(
          dirEntries.some((f) => f.startsWith(`${base}-table-`) && f.endsWith(`-${sz.lineHeightPx}.png`)),
          `Missing Playdate 1-bit font sheet for ${base} at height ${sz.lineHeightPx}px`
        );
      }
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

test('all 220 Playdate .fnt files (Regular, Italic, Bold + UI/HUD) honour RFN rules, include 272 multilingual glyphs, valid PNG tables, kerning, and verbatim licences', () => {
  const fontDir = path.resolve(process.cwd(), 'source/fonts/folio');
  const fntFiles = fs.readdirSync(fontDir).filter((f) => f.endsWith('.fnt')).sort();
  assert.equal(fntFiles.length, 220);

  // Verify zero Playdate bitmap filenames infringe upstream Reserved Font Names / trademarks
  const forbiddenRfnTokens = ['PTSerif', 'PTSans', 'ParaType', 'Liberation', 'Ubuntu', 'Bitter', 'Merriweather'];
  for (const fntName of fntFiles) {
    for (const token of forbiddenRfnTokens) {
      assert.ok(!fntName.includes(token), `RFN/trademark token '${token}' must not appear in bitmap font filename: ${fntName}`);
    }
  }

  // Verify full verbatim licence bundles exist in Folio.pdx (source/fonts/), scripts/fonts/, and repo root
  const pdxLicenses = fs.readFileSync(path.resolve(process.cwd(), 'source/fonts/LICENSES.txt'), 'utf-8');
  assert.ok(pdxLicenses.includes('SIL OPEN FONT LICENSE Version 1.1'));
  assert.ok(pdxLicenses.includes('UBUNTU FONT LICENCE Version 1.0'));
  assert.ok(pdxLicenses.includes('Bitstream Vera Fonts Copyright'));
  assert.ok(pdxLicenses.includes('GNU GENERAL PUBLIC LICENSE'));
  const scriptsLicenses = fs.readFileSync(path.resolve(process.cwd(), 'scripts/fonts/LICENSES.txt'), 'utf-8');
  assert.ok(scriptsLicenses.includes('SIL OPEN FONT LICENSE Version 1.1'));
  assert.ok(scriptsLicenses.includes('UBUNTU FONT LICENCE Version 1.0'));
  const rootLicenses = fs.readFileSync(path.resolve(process.cwd(), 'THIRD_PARTY_LICENSES.md'), 'utf-8');
  assert.ok(rootLicenses.includes('ParaType Ltd.') && rootLicenses.includes('Dalton Maag') && rootLicenses.includes('Sol Matas') && rootLicenses.includes('Eben Sorkin'));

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

test('inline italics/bold segments, blockquotes, and hanging bullet lists wrap accurately across lines', () => {
  const body = [
    `She whispered ${INLINE_ITALIC_ON}very softly indeed across the room${INLINE_ITALIC_OFF} while ${INLINE_BOLD_ON}standing firm${INLINE_BOLD_OFF}.`,
    `> A long blockquote with ${INLINE_ITALIC_ON}emphasized words${INLINE_ITALIC_OFF} that wraps onto a second line.`,
    `• First bullet item with ${INLINE_BOLD_ON}strong lead${INLINE_BOLD_OFF} and continuation text that wraps cleanly.`,
  ].join('\n');

  const cfg = {
    maxWidth: 200,
    lineHeight: 28,
    paraIndent: 14,
    hyphenationEnabled: false,
    measureText: fixedMeasure,
  };

  const lines = layoutForwardLines(body, 0, 20, cfg);

  // Markers never leak into rendered text
  for (const line of lines) {
    assert.ok(!/[\u0001-\u0006]/.test(line.text), `Control marker leaked into line: ${line.text}`);
  }

  // Inline italic span wraps across two lines and preserves italic=true on both
  const italicSegments = lines.flatMap((l) => (l.segments ?? []).filter((s) => s.italic));
  assert.ok(italicSegments.length >= 2, 'Expected wrapped italic segments across lines');
  assert.ok(italicSegments.some((s) => s.text.includes('softly')));

  // Inline bold segment captured cleanly
  const boldSegments = lines.flatMap((l) => (l.segments ?? []).filter((s) => s.bold));
  assert.ok(boldSegments.some((s) => s.text.includes('standing') || s.text.includes('firm')));

  // Blockquote lines strip "> ", set isBlockquote=true, and suppress paragraph indent
  const bqLines = lines.filter((l) => l.isBlockquote);
  assert.ok(bqLines.length >= 2, 'Expected multi-line blockquote');
  assert.equal(bqLines[0].isParagraphStart, false);
  assert.ok(bqLines[0].text.startsWith('A long blockquote'));

  // Hanging bullet list strips "• ", sets isListFirstLine only on line 0
  const liLines = lines.filter((l) => l.isListItem);
  assert.ok(liLines.length >= 2, 'Expected multi-line list item');
  assert.equal(liLines[0].isListFirstLine, true);
  assert.equal(liLines[1].isListFirstLine, false);
  assert.ok(liLines[0].text.startsWith('First bullet item'));
});

test('parseEpubArrayBuffer resolves real EPUB3 nav and EPUB2 toc.ncx chapter titles plus rich XHTML formatting', async () => {
  // 1. EPUB3 archive with nav.xhtml TOC + rich formatting
  const zip3 = new JSZip();
  zip3.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  zip3.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package version="3.0"><manifest>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="c2" href="Text/ch2.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`
  );
  zip3.file(
    'OEBPS/nav.xhtml',
    `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
      <nav epub:type="toc"><ol>
        <li><a href="Text/ch1.xhtml#top">I. The Loomings</a></li>
        <li><a href="Text/ch2.xhtml">II. The Carpet-Bag</a></li>
      </ol></nav>
    </body></html>`
  );
  zip3.file(
    'OEBPS/Text/ch1.xhtml',
    `<html><body>
      <h1>Chapter One</h1>
      <p>Call me <em>Ishmael</em> and remember <strong>this night</strong>.</p>
      <blockquote><p>Truth is rarely pure and never simple.</p></blockquote>
      <hr/>
      <ul><li>Pack <em>warm</em> coat</li><li>Board the ship</li></ul>
    </body></html>`
  );
  zip3.file(
    'OEBPS/Text/ch2.xhtml',
    `<html><body><p>Opening paragraph without an h1 tag.</p></body></html>`
  );

  const buf3 = await zip3.generateAsync({ type: 'arraybuffer' });
  const res3 = await parseEpubArrayBuffer(buf3);

  assert.equal(res3.parsed.chapters.length, 2);
  assert.equal(res3.parsed.chapters[0].title, 'I. The Loomings');
  assert.equal(res3.parsed.chapters[1].title, 'II. The Carpet-Bag');
  assert.ok(res3.rawPdbText.startsWith('{"v":5,"chapters":'));
  assert.ok(res3.parsed.body.includes('*Chapter One*'));
  assert.ok(res3.parsed.body.includes(`${INLINE_ITALIC_ON}Ishmael${INLINE_ITALIC_OFF}`));
  assert.ok(res3.parsed.body.includes(`${INLINE_BOLD_ON}this night${INLINE_BOLD_OFF}`));
  assert.ok(res3.parsed.body.includes('> Truth is rarely pure and never simple.'));
  assert.ok(res3.parsed.body.includes('* * *'));
  assert.ok(res3.parsed.body.includes(`• Pack ${INLINE_ITALIC_ON}warm${INLINE_ITALIC_OFF} coat`));

  // 2. EPUB2 archive with nested toc.ncx
  const zip2 = new JSZip();
  zip2.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>`
  );
  zip2.file(
    'OPS/book.opf',
    `<package version="2.0"><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="p1" href="part1.xhtml" media-type="application/xhtml+xml"/>
      <item id="p2" href="part2.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="p1"/><itemref idref="p2"/></spine></package>`
  );
  zip2.file(
    'OPS/toc.ncx',
    `<ncx><navMap>
      <navPoint id="np1"><navLabel><text>Part One: Arrival</text></navLabel><content src="part1.xhtml"/>
        <navPoint id="np2"><navLabel><text>Part Two: Departure</text></navLabel><content src="part2.xhtml#sec1"/></navPoint>
      </navPoint>
    </navMap></ncx>`
  );
  zip2.file('OPS/part1.xhtml', `<html><body><p>First scene.</p></body></html>`);
  zip2.file('OPS/part2.xhtml', `<html><body><p>Second scene.</p></body></html>`);

  const buf2 = await zip2.generateAsync({ type: 'arraybuffer' });
  const res2 = await parseEpubArrayBuffer(buf2);

  assert.equal(res2.parsed.chapters.length, 2);
  assert.equal(res2.parsed.chapters[0].title, 'Part One: Arrival');
  assert.equal(res2.parsed.chapters[1].title, 'Part Two: Departure');
});

test('Library Recent sort, Mark Finished/Unread, and Reset Progress behave consistently', () => {
  const library = buildMasterLibrary([]);
  let state: Record<string, { readIndex: number; progress: number; bookmarks: []; finished?: boolean; lastReadAt?: number }> = {
    'The Great Gatsby': { readIndex: 500, progress: 0.25, bookmarks: [], lastReadAt: 10 },
    Frankenstein: { readIndex: 800, progress: 0.4, bookmarks: [], lastReadAt: 25 },
  };

  // Recent sort orders most recently opened first, with A-Z tiebreak for unread titles
  const recentOrder = getBooksForTab(TAB_ALL_BOOKS, library, state, [], {}, 'recent');
  assert.equal(recentOrder[0].name, 'Frankenstein');
  assert.equal(recentOrder[1].name, 'The Great Gatsby');
  assert.equal(recentOrder[2].name, 'Adventures of Sherlock Holmes');

  // A-Z sort preserves alphabetical order regardless of lastReadAt
  const azOrder = getBooksForTab(TAB_ALL_BOOKS, library, state, [], {}, 'az');
  assert.equal(azOrder[0].name, 'Adventures of Sherlock Holmes');

  // Mark Finished removes book from Reading tab and sets finished=true, progress=1
  state = toggleBookFinished(state, 'Frankenstein') as typeof state;
  assert.equal(state.Frankenstein.finished, true);
  assert.equal(state.Frankenstein.progress, 1);
  const readingAfterFinish = getBooksForTab(TAB_READING, library, state, [], {}, 'recent');
  assert.deepEqual(
    readingAfterFinish.map((b) => b.name),
    ['The Great Gatsby']
  );

  // Toggle Finished again marks it Unread
  state = toggleBookFinished(state, 'Frankenstein') as typeof state;
  assert.equal(state.Frankenstein.finished, false);
  assert.equal(state.Frankenstein.progress, 0);

  // Reset Progress zeroes readIndex, progress, finished, and lastReadAt
  state = resetBookProgress(state, 'The Great Gatsby') as typeof state;
  assert.equal(state['The Great Gatsby'].readIndex, 0);
  assert.equal(state['The Great Gatsby'].progress, 0);
  assert.equal(state['The Great Gatsby'].finished, false);
  assert.equal(state['The Great Gatsby'].lastReadAt, 0);
  assert.equal(getBooksForTab(TAB_READING, library, state, [], {}, 'az').length, 0);
});

test('source/main.lua stays strictly under Playdate Lua 220-local chunk limit with balanced blocks and valid ui.* calls', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');

  // Tokenize Lua identifiers/symbols while skipping comments and emitting placeholder string tokens
  const tokens: { type: 'ident' | 'sym' | 'str'; val: string; line: number }[] = [];
  let i = 0;
  let line = 1;
  while (i < luaSrc.length) {
    const ch = luaSrc[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }
    // Comments: --[[ ... ]] or -- ...
    if (ch === '-' && luaSrc[i + 1] === '-') {
      if (luaSrc[i + 2] === '[' && luaSrc[i + 3] === '[') {
        const endIdx = luaSrc.indexOf(']]', i + 4);
        const stop = endIdx === -1 ? luaSrc.length : endIdx + 2;
        for (let k = i; k < stop; k++) if (luaSrc[k] === '\n') line++;
        i = stop;
      } else {
        while (i < luaSrc.length && luaSrc[i] !== '\n') i++;
      }
      continue;
    }
    // Quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      i++;
      while (i < luaSrc.length && luaSrc[i] !== quote) {
        if (luaSrc[i] === '\\') i++;
        else if (luaSrc[i] === '\n') line++;
        i++;
      }
      i++;
      tokens.push({ type: 'str', val: '', line: startLine });
      continue;
    }
    // Long bracket strings [[ ... ]]
    if (ch === '[' && luaSrc[i + 1] === '[') {
      const startLine = line;
      const endIdx = luaSrc.indexOf(']]', i + 2);
      const stop = endIdx === -1 ? luaSrc.length : endIdx + 2;
      for (let k = i; k < stop; k++) if (luaSrc[k] === '\n') line++;
      i = stop;
      tokens.push({ type: 'str', val: '', line: startLine });
      continue;
    }
    // Identifiers / keywords
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < luaSrc.length && /[A-Za-z0-9_]/.test(luaSrc[j])) j++;
      tokens.push({ type: 'ident', val: luaSrc.slice(i, j), line });
      i = j;
      continue;
    }
    tokens.push({ type: 'sym', val: ch, line });
    i++;
  }

  let depth = 0;
  let topLevelLocals = 0;
  const uiMethods = new Set<string>();
  let forOrWhileExpectsDo = false;

  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    const prev = t > 0 ? tokens[t - 1] : null;
    const isFieldAccess = prev?.type === 'sym' && (prev.val === '.' || prev.val === ':');

    // Collect `function ui.<name>` definitions
    if (
      tok.type === 'ident' &&
      tok.val === 'function' &&
      !isFieldAccess &&
      tokens[t + 1]?.val === 'ui' &&
      tokens[t + 2]?.val === '.' &&
      tokens[t + 3]?.type === 'ident'
    ) {
      uiMethods.add(tokens[t + 3].val);
    }

    if (tok.type !== 'ident' || isFieldAccess) continue;

    if (tok.val === 'local' && depth === 0) {
      if (tokens[t + 1]?.type === 'ident' && tokens[t + 1].val === 'function') {
        topLevelLocals += 1;
      } else {
        // Count comma-separated names before `=` or end of declaration
        let k = t + 1;
        while (k < tokens.length) {
          if (tokens[k].type === 'ident') {
            topLevelLocals += 1;
            k++;
            // Skip optional Lua 5.4 attribute like <const> or <close>
            if (tokens[k]?.val === '<' && tokens[k + 2]?.val === '>') {
              k += 3;
            }
          }
          if (tokens[k]?.val === ',') {
            k++;
          } else {
            break;
          }
        }
      }
    }

    if (tok.val === 'for' || tok.val === 'while') {
      depth += 1;
      forOrWhileExpectsDo = true;
    } else if (tok.val === 'do') {
      if (forOrWhileExpectsDo) {
        forOrWhileExpectsDo = false;
      } else {
        depth += 1;
      }
    } else if (tok.val === 'function' || tok.val === 'if' || tok.val === 'repeat') {
      depth += 1;
    } else if (tok.val === 'end' || tok.val === 'until') {
      depth -= 1;
      assert.ok(depth >= 0, `Unmatched '${tok.val}' at source/main.lua:${tok.line}`);
    }
  }

  assert.equal(depth, 0, `Unbalanced block depth at EOF in source/main.lua (depth=${depth})`);
  assert.ok(
    topLevelLocals <= 195,
    `source/main.lua has ${topLevelLocals} top-level locals (must stay <= 195, well below Playdate's 220 limit)`
  );
  assert.ok(uiMethods.size >= 20, `Expected >= 20 ui.* helpers, found ${uiMethods.size}`);

  // Ensure none of the moved ui.* helpers are still called as bare globals/locals
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t];
    if (tok.type !== 'ident' || !uiMethods.has(tok.val)) continue;
    const prev = t > 0 ? tokens[t - 1] : null;
    assert.ok(
      prev?.type === 'sym' && prev.val === '.',
      `Bare reference to moved ui helper '${tok.val}' at source/main.lua:${tok.line}`
    );
  }

  // Ensure every pd.file.* call uses a valid Playdate Lua SDK playdate.file member (not C-only APIs like unlink)
  const validPlaydateFileMembers = new Set([
    'open',
    'listFiles',
    'exists',
    'isdir',
    'mkdir',
    'delete',
    'getSize',
    'getType',
    'modtime',
    'rename',
    'load',
    'run',
    'kFileRead',
    'kFileWrite',
    'kFileAppend',
    'kSeekSet',
    'kSeekFromCurrent',
    'kSeekFromEnd',
  ]);
  for (const m of luaSrc.matchAll(/\bpd\.file\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    assert.ok(
      validPlaydateFileMembers.has(m[1]),
      `Invalid Playdate Lua API 'pd.file.${m[1]}' in source/main.lua`
    );
  }

  // Ensure backward pagination uses exact dry-run reflow, never the old 650-byte heuristic
  assert.ok(luaSrc.includes('function findPrevPageStartByte('));
  assert.ok(!luaSrc.includes('currPageMeta.startByte - 650'));

  // Ensure blank-last-line pagination fixes & empirical pause-menu battery prediction are wired in
  assert.ok(luaSrc.includes('local lastLineH = readerFont:getHeight()'));
  assert.ok(luaSrc.includes('"^[ \\t]*\\r?\\n"'));
  assert.ok(luaSrc.includes('elseif not lineHasDrawn then'));
  assert.ok(luaSrc.includes('battery.recordPageTurn()'));
  assert.ok(luaSrc.includes('battery.formatPauseStatus()'));
  assert.ok(luaSrc.includes('pd.getPowerStatus and pd.getPowerStatus()'));
  assert.ok(luaSrc.includes('pd.getSecondsSinceEpoch and pd.getSecondsSinceEpoch()'));

  // Ensure current chapter highlighting & Up/Down list wrap-around are wired in source/main.lua
  assert.ok(luaSrc.includes('function ui.getCurrentChapterIdx('));
  assert.ok(luaSrc.includes('function ui.focusNavTab('));
  assert.ok(luaSrc.includes('isCurrent = (navTab == 2 and i == curChapIdx)'));
  assert.ok(luaSrc.includes('((selectedBookIdx - 2) % #visibleBooks) + 1'));
  assert.ok(luaSrc.includes('(selectedBookIdx % #visibleBooks) + 1'));
  assert.ok(luaSrc.includes('((folderSelectedRow - 2) % totalRows) + 1'));
  assert.ok(luaSrc.includes('(folderSelectedRow % totalRows) + 1'));
  assert.ok(luaSrc.includes('((navSelectedRow - 2) % #list) + 1'));
  assert.ok(luaSrc.includes('(navSelectedRow % #list) + 1'));

  // Ensure Calibre recursive subfolder scan, metadata.calibre/OPF parsing, flat cache slug, auto-shelves, and 2-line Library rows are wired in source/main.lua
  assert.ok(luaSrc.includes('local calibre = {}'));
  assert.ok(luaSrc.includes('function calibre.scanDir('));
  assert.ok(luaSrc.includes('function calibre.loadManifest('));
  assert.ok(luaSrc.includes('function calibre.readSiblingOpf('));
  assert.ok(luaSrc.includes('function calibre.resolveShelves('));
  assert.ok(luaSrc.includes('function calibre.buildCacheSlug('));
  assert.ok(luaSrc.includes('function calibre.formatSubtitle('));
  assert.ok(luaSrc.includes('b.subtitle'));
  assert.ok(luaSrc.includes('local DEFAULT_FONT_FAMILY_IDX <const> = 1'));
  assert.ok(luaSrc.includes('fontListV5 = true'));
  assert.ok(!luaSrc.includes('Folio-Literata'));
  assert.ok(!luaSrc.includes('Folio-Atkinson'));
  assert.ok(!luaSrc.includes('Folio-PTSerif'));
  assert.ok(!luaSrc.includes('Folio-Liberation'));
  assert.ok(!luaSrc.includes('Folio-Ubuntu'));
  assert.ok(!luaSrc.includes('Folio-Bitter'));
  assert.ok(!luaSrc.includes('Folio-Merriweather'));
  assert.ok(luaSrc.includes('Folio-DejaVuSerifBold'));
  assert.ok(luaSrc.includes('Folio-NevaSerif'));
  assert.ok(luaSrc.includes('Folio-NevaSerifBold'));
  assert.ok(luaSrc.includes('Folio-NevaSans'));
  assert.ok(luaSrc.includes('Folio-ClassicSerif'));
  assert.ok(luaSrc.includes('Folio-ClassicSerifBold'));
  assert.ok(luaSrc.includes('Folio-ClassicSans'));
  assert.ok(luaSrc.includes('Folio-HumanistSans'));
  assert.ok(luaSrc.includes('Folio-BookSlab'));
  assert.ok(luaSrc.includes('Folio-PressSerif'));
});

test('layoutBackwardPage lands cleanly at the end of the previous chapter with zero lost text and zero 1-line drift', () => {
  const ch1 = [
    '*CHAPTER I*',
    '',
    'First paragraph of chapter one with enough prose to wrap across several lines on the Playdate display.',
    '',
    'Second paragraph of chapter one continues with additional sentences so multiple pages are formed cleanly.',
    '',
    'Final paragraph of chapter one ends right before the chapter break with memorable closing words.',
  ].join('\n');
  const ch2 = [
    '*CHAPTER II*',
    '',
    'Opening paragraph of chapter two starts immediately after the chapter divider.',
  ].join('\n');
  const body = `${ch1}\n\n${ch2}`;
  const ch2Start = body.indexOf('*CHAPTER II*');

  const cfg = {
    maxWidth: 260,
    lineHeight: 28,
    paraIndent: 12,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  };
  const maxHeightPx = 196;

  // Step backward from the exact start of Chapter II
  const prevPage = layoutBackwardPage(body, ch2Start, maxHeightPx, cfg);
  assert.ok(prevPage.length > 0);
  // The closing words of Chapter I must be present (zero text lost at end of chapter)
  const combinedPrevText = prevPage.map((l) => l.text).join(' ');
  assert.ok(
    combinedPrevText.includes('closing words.'),
    `Expected end of chapter 1 on previous page, got: ${combinedPrevText}`
  );
  // Chapter II heading must NOT leak onto the end of Chapter I
  assert.ok(!combinedPrevText.includes('CHAPTER II'));

  // Stepping forward from prevPage[0].start must reach Chapter II without skipping text
  const forwardFromPrev = layoutForwardLines(body, prevPage[0].start, 16, cfg);
  let y = 0;
  const visibleForward: typeof forwardFromPrev = [];
  for (const ln of forwardFromPrev) {
    if (y + ln.height > maxHeightPx && visibleForward.length > 0) break;
    visibleForward.push(ln);
    y += ln.height;
  }
  const lastStop = visibleForward[visibleForward.length - 1].stop;
  const between = body.slice(lastStop + 1, ch2Start).trim();
  assert.equal(between, '', `Lost visible text between previous page and Chapter II: "${between}"`);

  // Stepping backward a second page and then forward must preserve exact boundaries (zero 1-line drift)
  const prevPrevPage = layoutBackwardPage(body, prevPage[0].start, maxHeightPx, cfg);
  assert.ok(prevPrevPage.length > 0);
  assert.ok(prevPrevPage[0].start < prevPage[0].start);
  const gapBetweenPrevPages = body
    .slice(prevPrevPage[prevPrevPage.length - 1].stop + 1, prevPage[0].start)
    .trim();
  assert.equal(gapBetweenPrevPages, '', `Lost text between two backward pages: "${gapBetweenPrevPages}"`);
});

test('baseline-grid paragraph pagination fills all lines consistently without blank bottom lines mid-sentence', () => {
  const multiParaProse = [
    'The first paragraph ends near the top of the page after just one short sentence.',
    '',
    'The second paragraph continues across many words so that it wraps across line two, line three, line four, line five, and well onto the next page without breaking.',
    '',
    'A third paragraph follows cleanly with first-line indentation and steady line rhythm.',
  ].join('\n');

  // XLarge-like Playdate vertical budget: 5 lines * 40px = 200px inside 210px viewport
  const cfg = {
    maxWidth: 368,
    lineHeight: 40,
    paraIndent: 14,
    hyphenationEnabled: true,
    measureText: (s: string) => s.length * 10,
  };
  const availH = 210;
  const lines = layoutForwardLines(multiParaProse, 0, 12, cfg);

  // Pack one page using the same height rule as the reader
  let y = 0;
  const page1: typeof lines = [];
  for (const ln of lines) {
    if (y + ln.height > availH && page1.length > 0) break;
    page1.push(ln);
    y += ln.height;
  }

  // Must fill all 5 lines instead of dropping to 4 lines due to a paragraph gap
  assert.equal(page1.length, 5);
  assert.ok(page1.every((l) => l.text.trim().length > 0));
  // Paragraph 2 still starts with first-line indentation
  const para2Start = page1.find((l) => l.text.startsWith('The second paragraph'));
  assert.ok(para2Start);
  assert.equal(para2Start.isParagraphStart, true);

  // Explicit double blank line (\n\n\n) still emits a structural spacer
  const withExplicitBreak = 'First section.\n\n\nSecond section.';
  const breakLines = layoutForwardLines(withExplicitBreak, 0, 10, cfg);
  assert.ok(breakLines.some((l) => l.text === '' && l.height > 0));
});

test('empirical battery predictor waits for real page-turn data, ignores charging/outliers, adapts to aging, and errs conservatively', () => {
  let st = createInitialBatteryState();

  // 0 turns: never guesses — reports Learning...
  assert.equal(isBatteryModelCalibrated(st), false);
  assert.equal(predictBatteryRemaining(st, 85, false).label, 'Learning...');
  assert.equal(predictBatteryRemaining(st, 85, true).label, 'Charging');

  // Simulate 15 turns with only 1.5% drop (below 2% window threshold): still Learning...
  let pct = 90.0;
  let epoch = 1_700_000_000;
  st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 30, epochSec: epoch });
  for (let i = 1; i <= 15; i++) {
    pct -= 0.1;
    epoch += 30;
    st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 30, epochSec: epoch });
  }
  assert.equal(st.windowCount, 0);
  assert.equal(predictBatteryRemaining(st, pct, false).label, 'Learning...');

  // Minor ADC bounce (+0.4%) must NOT discard the in-progress window
  st = recordBatteryPageTurn(st, { batteryPct: pct + 0.4, isCharging: false, dwellSec: 30, epochSec: epoch + 30 });
  assert.ok(st.winPages >= 15);

  // Charging resets open window cleanly without corrupting learned model
  const chargingSt = recordBatteryPageTurn(st, { batteryPct: pct + 2.0, isCharging: true, dwellSec: 30, epochSec: epoch + 60 });
  assert.equal(chargingSt.winStartPct, null);
  assert.equal(chargingSt.winPages, 0);

  // Run 2 clean discharge windows on a fresh device: 2.5% drop over 25 turns * 72s = 30 min (5.0%/hr)
  st = createInitialBatteryState();
  pct = 90.0;
  epoch = 1_700_000_000;
  st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 0, epochSec: epoch });
  for (let w = 0; w < 2; w++) {
    for (let i = 0; i < 25; i++) {
      pct -= 0.1;
      epoch += 72;
      st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 72, epochSec: epoch });
    }
    if (w === 0) {
      // After only 1 window, still waits for a second clean window before displaying a time estimate
      assert.equal(st.windowCount, 1);
      assert.equal(predictBatteryRemaining(st, pct, false).label, 'Learning...');
    }
  }

  assert.equal(st.windowCount, 2);
  assert.equal(isBatteryModelCalibrated(st), true);

  // At 85% remaining with 5%/hr true drain:
  // raw naive time would be 85 / 5 = 17.0h; conservative (reserve 5% -> 80% / 5 * 0.75 = 12.0h)
  const pred = predictBatteryRemaining(st, 85, false);
  assert.equal(pred.status, 'ready');
  assert.ok(pred.conservativeHours !== null && pred.conservativeHours <= 12.2 && pred.conservativeHours >= 11.5);
  assert.equal(pred.label, '~12h left');

  // Multi-day sleep with shelf drain (only 2 turns, 5% drop over 48 hours) must NOT corrupt pctPerHour
  const rateBeforeSleep = st.pctPerHour!;
  epoch += 48 * 3600;
  pct -= 5.0;
  st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 40, epochSec: epoch });
  assert.equal(st.pctPerHour, rateBeforeSleep);

  // Battery aging: later windows drain twice as fast (10%/hr) -> learned rate adapts upward,
  // reducing predicted remaining hours significantly
  for (let w = 0; w < 6; w++) {
    for (let i = 0; i < 20; i++) {
      pct -= 0.15;
      epoch += 54;
      st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 54, epochSec: epoch });
    }
    // Recharge between cycles to keep pct in realistic mid-band
    if (pct < 20) {
      pct = 85;
      epoch += 3600;
      st = recordBatteryPageTurn(st, { batteryPct: pct, isCharging: false, dwellSec: 30, epochSec: epoch });
    }
  }
  const agedPred = predictBatteryRemaining(st, 85, false);
  assert.ok(agedPred.conservativeHours !== null && agedPred.conservativeHours < pred.conservativeHours! - 2);

  // Low battery & conservative rounding formatting checks
  assert.equal(predictBatteryRemaining(st, 5, false).label, 'Low');
  assert.equal(formatConservativeHours(14.9), '~14h left');
  assert.equal(formatConservativeHours(4.85), '~4h 30m left');
  assert.equal(formatConservativeHours(4.4), '~4h left');
  assert.equal(formatConservativeHours(0.9), '~45m left');
  assert.equal(formatConservativeHours(0.15), '<15m left');
});

test('chapters menu pre-selects active chapter and Up/Down navigation wraps cleanly across list bounds', () => {
  const chapters = [
    { title: 'Chapter 1', index: 0, rawByteIndex: 1 },
    { title: 'Chapter 2', index: 1200, rawByteIndex: 1201 },
    { title: 'Chapter 3', index: 2600, rawByteIndex: 2601 },
    { title: 'Chapter 4', index: 4200, rawByteIndex: 4201 },
  ];

  // Active chapter index resolution across positions
  assert.equal(findCurrentChapterIndex([], 500), -1);
  assert.equal(findCurrentChapterIndex(chapters, 0), 0);
  assert.equal(findCurrentChapterIndex(chapters, 1199), 0);
  assert.equal(findCurrentChapterIndex(chapters, 1200), 1);
  assert.equal(findCurrentChapterIndex(chapters, 3100), 2);
  assert.equal(findCurrentChapterIndex(chapters, 9000), 3);

  // Initial nav selection highlights active chapter on Chapters tab (accounting for jump-back row)
  assert.equal(getNavInitialSelectedIndex('bookmarks', chapters, 3100, false), 0);
  assert.equal(getNavInitialSelectedIndex('bookmarks', chapters, 3100, true), 0);
  assert.equal(getNavInitialSelectedIndex('chapters', chapters, 3100, false), 2);
  assert.equal(getNavInitialSelectedIndex('chapters', chapters, 3100, true), 3);
  assert.equal(getNavInitialSelectedIndex('chapters', [], 3100, false), 0);

  // Wrap-around list index helper loops top <-> bottom and handles edge lengths
  assert.equal(wrapListIndex(0, -1, 7), 6);
  assert.equal(wrapListIndex(6, 1, 7), 0);
  assert.equal(wrapListIndex(2, 1, 7), 3);
  assert.equal(wrapListIndex(2, -1, 7), 1);
  assert.equal(wrapListIndex(0, -1, 1), 0);
  assert.equal(wrapListIndex(0, 1, 1), 0);
  assert.equal(wrapListIndex(0, 1, 0), 0);
});

test('Calibre metadata.calibre, metadata.opf, filename cleanup, subtitle formatting, and flat cache slugs work accurately', () => {
  // Supported filenames filter out Calibre sidecar metadata/covers/dotfiles
  assert.equal(isSupportedBookFilename('Frankenstein.epub'), true);
  assert.equal(isSupportedBookFilename('Notes.txt'), true);
  assert.equal(isSupportedBookFilename('Book.pdb'), true);
  assert.equal(isSupportedBookFilename('Manga.xtc'), true);
  assert.equal(isSupportedBookFilename('metadata.calibre'), false);
  assert.equal(isSupportedBookFilename('metadata.opf'), false);
  assert.equal(isSupportedBookFilename('cover.jpg'), false);
  assert.equal(isSupportedBookFilename('.DS_Store'), false);
  assert.equal(isSupportedBookFilename('._Frankenstein.epub'), false);

  // Path normalization and filename cleanup (strips extension & trailing Calibre numeric ID)
  assert.equal(
    normalizeCalibrePath('books\\Shelley, Mary\\Frankenstein - Mary Shelley (12).epub'),
    'shelley, mary/frankenstein - mary shelley (12).epub'
  );
  assert.equal(cleanCalibreFilename('Frankenstein (42).epub'), 'Frankenstein');
  assert.equal(cleanCalibreFilename('Dune - Messiah (7).epub'), 'Dune - Messiah');

  // metadata.calibre JSON parsing + path/basename fallback lookup
  const manifestJson = JSON.stringify([
    {
      lpath: 'Shelley, Mary/Frankenstein - Mary Shelley.epub',
      title: 'Frankenstein',
      authors: ['Mary Shelley'],
      series: 'Gothic Classics',
      series_index: 1,
      tags: ['Classics', 'Sci-Fi'],
    },
    {
      lpath: 'Le Guin, Ursula K/The Left Hand of Darkness.epub',
      title: 'The Left Hand of Darkness',
      authors: ['Ursula K. Le Guin'],
      series: 'Hainish Cycle',
      series_index: 4,
      tags: ['Sci-Fi', 'Award Winners'],
    },
  ]);
  const index = parseMetadataCalibreJson(manifestJson);
  const frank = lookupCalibreMeta(index, 'books/Shelley, Mary/Frankenstein - Mary Shelley.epub');
  assert.ok(frank);
  assert.equal(frank.title, 'Frankenstein');
  assert.deepEqual(frank.authors, ['Mary Shelley']);
  assert.equal(frank.series, 'Gothic Classics');
  assert.equal(frank.seriesIndex, 1);
  assert.deepEqual(frank.tags, ['Classics', 'Sci-Fi']);

  // Fallback lookup by basename when copied without subfolder
  const leguin = lookupCalibreMeta(index, 'The Left Hand of Darkness.epub');
  assert.ok(leguin);
  assert.deepEqual(leguin.authors, ['Ursula K. Le Guin']);

  // Sibling metadata.opf XML parsing with HTML entities + calibre series metas
  const opfXml = `<?xml version="1.0" encoding="utf-8"?>
  <package xmlns="http://www.idpf.org/2007/opf">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>Pride &amp; Prejudice</dc:title>
      <dc:creator opf:role="aut">Jane Austen</dc:creator>
      <dc:subject>Classics</dc:subject>
      <dc:subject>Romance</dc:subject>
      <meta name="calibre:series" content="Regency Collection"/>
      <meta name="calibre:series_index" content="2.0"/>
    </metadata>
  </package>`;
  const opf = parseMetadataOpfXml(opfXml);
  assert.ok(opf);
  assert.equal(opf.title, 'Pride & Prejudice');
  assert.deepEqual(opf.authors, ['Jane Austen']);
  assert.equal(opf.series, 'Regency Collection');
  assert.equal(opf.seriesIndex, 2);
  assert.deepEqual(opf.tags, ['Classics', 'Romance']);

  // Author/series subtitle formatting
  assert.equal(
    formatAuthorSubtitle('Ursula K. Le Guin', 'Hainish Cycle', 4),
    'Ursula K. Le Guin · Hainish Cycle #4'
  );
  assert.equal(formatAuthorSubtitle('Mary Shelley'), 'Mary Shelley');
  assert.equal(formatAuthorSubtitle(undefined, 'Dune', 1), 'Dune #1');
  assert.equal(formatAuthorSubtitle(), undefined);

  // Flat cache slugs never contain slashes and disambiguate identical basenames in different folders
  const slugA = buildFlatEpubCacheKey('books/Author A/Essays.epub');
  const slugB = buildFlatEpubCacheKey('books/Author B/Essays.epub');
  assert.ok(!slugA.includes('/') && !slugA.includes('\\'));
  assert.ok(!slugB.includes('/') && !slugB.includes('\\'));
  assert.notEqual(slugA, slugB);
});

test('resolveCalibreShelves auto-creates up to 5 shelves from tags while respecting manual overrides and explicit None', () => {
  const mkBook = (name: string, tags: string[]) => ({
    name,
    format: 'epub' as const,
    bundled: false,
    tags,
  });
  const books = [
    mkBook('Book 1', ['Sci-Fi', 'Space']),
    mkBook('Book 2', ['Sci-Fi', 'Classics']),
    mkBook('Book 3', ['History']),
    mkBook('Book 4', ['Mystery']),
    mkBook('Book 5', ['Poetry']),
    mkBook('Book 6', ['Essays']),
    mkBook('Book 7', ['Sci-Fi']),
    mkBook('Book 8', ['Sci-Fi']),
  ];

  // Existing shelf "Favorites" stays first; Book 1 manually pinned to Favorites; Book 2 explicitly set to None ("")
  const resolved = resolveCalibreShelves(
    books,
    ['Favorites'],
    {
      'Book 1': 'Favorites',
      'Book 2': CALIBRE_EXPLICIT_NONE,
    },
    MAX_CUSTOM_FOLDERS
  );

  // Total shelves never exceed MAX_CUSTOM_FOLDERS (5)
  assert.equal(resolved.folders.length, 5);
  assert.equal(resolved.folders[0], 'Favorites');
  // Auto-created shelves include top unmapped tag 'Sci-Fi'
  assert.ok(resolved.folders.includes('Sci-Fi'));

  // Manual override always wins
  assert.equal(resolved.effectiveFolderMap['Book 1'], 'Favorites');
  // Explicit None ("") prevents auto-reassignment by tag
  assert.equal(resolved.effectiveFolderMap['Book 2'], undefined);
  // Untouched book with 'Sci-Fi' tag is auto-assigned to 'Sci-Fi'
  assert.equal(resolved.effectiveFolderMap['Book 8'], 'Sci-Fi');
});

test('parseEpubArrayBuffer extracts OPF title, author, series, and tags metadata', async () => {
  const zip = new JSZip();
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0"?><package version="3.0">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>Dune</dc:title>
        <dc:creator>Frank Herbert</dc:creator>
        <dc:subject>Sci-Fi</dc:subject>
        <dc:subject>Classics</dc:subject>
        <meta name="calibre:series" content="Dune Chronicles"/>
        <meta name="calibre:series_index" content="1"/>
      </metadata>
      <manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
      <spine><itemref idref="c1"/></spine>
    </package>`
  );
  zip.file('OEBPS/ch1.xhtml', `<html><body><h1>Chapter 1</h1><p>A beginning is the time for taking the most delicate care.</p></body></html>`);

  const buf = await zip.generateAsync({ type: 'arraybuffer' });
  const parsed = await parseEpubArrayBuffer(buf);

  assert.equal(parsed.metadata?.title, 'Dune');
  assert.equal(parsed.metadata?.author, 'Frank Herbert');
  assert.equal(parsed.metadata?.series, 'Dune Chronicles');
  assert.equal(parsed.metadata?.seriesIndex, 1);
  assert.deepEqual(parsed.metadata?.tags, ['Sci-Fi', 'Classics']);
});

test('Calibre Playdate plugin archive is packaged cleanly and linked from the website', async () => {
  const zipPath = path.resolve(process.cwd(), 'public/site/downloads/Folio-Playdate-Calibre-Plugin.zip');
  assert.ok(fs.existsSync(zipPath), 'Calibre plugin ZIP must exist in public/site/downloads/');

  const zipBytes = fs.readFileSync(zipPath);
  const archive = await JSZip.loadAsync(zipBytes);
  const files = Object.keys(archive.files);
  assert.ok(files.includes('__init__.py'), 'Plugin ZIP must contain root-level __init__.py');
  assert.ok(
    files.includes('plugin-import-name-folio_playdate.txt'),
    'Plugin ZIP must contain root-level Calibre import namespace marker'
  );

  const initPy = await archive.file('__init__.py')!.async('string');
  assert.ok(initPy.includes('VENDOR_ID = 0x1331'));
  assert.ok(initPy.includes("FORMATS = ['epub', 'txt']"));
  assert.ok(initPy.includes('BCD = None'));
  assert.ok(initPy.includes('write_folio_sandbox_manifest'));

  const siteHtml = fs.readFileSync(path.resolve(process.cwd(), 'public/site/index.html'), 'utf-8');
  assert.ok(siteHtml.includes('./downloads/Folio-Playdate-Calibre-Plugin.zip'));
  assert.ok(siteHtml.includes('id="calibre"'));
});

test('parseEpubArrayBuffer resolves multi-chapter #fragment anchors in EPUB3 nested nav and EPUB2 NCX', async () => {
  // 1. EPUB3 with nested <nav>, role="doc-toc", and 3 chapters inside a single XHTML file
  const zip3 = new JSZip();
  zip3.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  zip3.file(
    'OEBPS/content.opf',
    `<package version="3.0"><manifest>
      <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
      <item id="all" href="book.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="all"/></spine></package>`
  );
  zip3.file(
    'OEBPS/nav.xhtml',
    `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
      <nav epub:type="landmarks"><ol><li><a href="book.xhtml">Cover</a></li></ol></nav>
      <nav role="doc-toc"><ol>
        <li><a href="book.xhtml#ch1">Chapter I: Fog</a></li>
        <li><nav><ol><li><a href="book.xhtml#ch2">Chapter II: Harbor</a></li></ol></nav></li>
        <li><a href="book.xhtml#ch3">Chapter III: Open Sea</a></li>
      </ol></nav>
    </body></html>`
  );
  zip3.file(
    'OEBPS/book.xhtml',
    `<html><body>
      <section id="ch1"><h2>One</h2><p>Thick mist rolled over the pier.</p></section>
      <section id="ch2"><h2>Two</h2><p>Bells rang across the dark harbor.</p></section>
      <a name="ch3"></a><h2>Three</h2><p>Morning wind filled every sail.</p>
    </body></html>`
  );

  const res3 = await parseEpubArrayBuffer(await zip3.generateAsync({ type: 'arraybuffer' }));
  assert.equal(res3.parsed.chapters.length, 3);
  assert.deepEqual(
    res3.parsed.chapters.map((c) => c.title),
    ['Chapter I: Fog', 'Chapter II: Harbor', 'Chapter III: Open Sea']
  );
  assert.ok(res3.parsed.chapters[0].index < res3.parsed.chapters[1].index);
  assert.ok(res3.parsed.chapters[1].index < res3.parsed.chapters[2].index);
  assert.ok(res3.parsed.body.slice(res3.parsed.chapters[1].index).startsWith('*Two*'));
  assert.ok(res3.parsed.body.slice(res3.parsed.chapters[2].index).startsWith('*Three*'));

  // 2. EPUB2 toc.ncx with multiple #fragment anchors in one XHTML file + benign IDPF font obfuscation
  const zip2 = new JSZip();
  zip2.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>`
  );
  zip2.file(
    'META-INF/encryption.xml',
    `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>`
  );
  zip2.file(
    'book.opf',
    `<package version="2.0"><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="doc" href="combined.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="doc"/></spine></package>`
  );
  zip2.file(
    'toc.ncx',
    `<ncx><navMap>
      <navPoint id="n1"><navLabel><text>Prologue</text></navLabel><content src="combined.xhtml#p0"/></navPoint>
      <navPoint id="n2"><navLabel><text>Epilogue</text></navLabel><content src="combined.xhtml#p1"/></navPoint>
    </navMap></ncx>`
  );
  zip2.file(
    'combined.xhtml',
    `<html><body>
      <div id="p0"><p>Before the journey began.</p></div>
      <div id="p1"><p>After the journey ended.</p></div>
    </body></html>`
  );

  const res2 = await parseEpubArrayBuffer(await zip2.generateAsync({ type: 'arraybuffer' }));
  assert.equal(res2.parsed.chapters.length, 2);
  assert.deepEqual(
    res2.parsed.chapters.map((c) => c.title),
    ['Prologue', 'Epilogue']
  );
  assert.ok(res2.parsed.body.slice(res2.parsed.chapters[1].index).startsWith('After the journey'));

  // 3. Real DRM encryption.xml is cleanly rejected
  const zipDrm = new JSZip();
  zipDrm.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>`
  );
  zipDrm.file(
    'META-INF/encryption.xml',
    `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>`
  );
  zipDrm.file(
    'book.opf',
    `<package version="2.0"><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`
  );
  zipDrm.file('c1.xhtml', `<html><body><p>Ciphertext</p></body></html>`);

  await assert.rejects(
    async () => parseEpubArrayBuffer(await zipDrm.generateAsync({ type: 'arraybuffer' })),
    /DRM/i
  );
});

test('c_src/epub_bridge.c uses streaming XHTML extraction, chunked PDB finalization, DRM guard, and filtered manifest', () => {
  const cSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/epub_bridge.c'), 'utf-8');
  assert.ok(!cSrc.includes('MAX_EXTRACTED_FILE_BYTES'), 'Chapter XHTML must not have a whole-file 2MB cap');
  assert.ok(cSrc.includes('XHTML_STEP_BUDGET_BYTES'), 'Giant XHTML chapters must yield across Playdate frames');
  assert.ok(cSrc.includes('FINAL_COPY_CHUNK_BYTES'), 'PDB finalization must copy in bounded per-frame chunks');
  assert.ok(cSrc.includes('check_epub_drm'), 'C indexer must guard against DRM-encrypted EPUBs');
  assert.ok(cSrc.includes('is_manifest_readable_or_toc'), 'C OPF manifest must ignore images/CSS/fonts');
  assert.ok(cSrc.includes('find_matching_nav_close'), 'EPUB3 nav parser must track nested <nav> depth');
  assert.ok(cSrc.includes('xs_match_anchor'), 'C streaming XHTML parser must resolve #fragment anchors');
  assert.match(cSrc, /#define\s+EPUB_PDB_VERSION\s+5/, 'C EPUB bridge must emit v5 PDB headers');
  assert.ok(cSrc.includes('step_resolve_footnote_file'), 'C EPUB bridge must resolve footnote targets in a streaming pass');
  assert.ok(cSrc.includes('\\"notes\\":['), 'C EPUB bridge must serialize notes array in PDB header');
  assert.ok(cSrc.includes('\\"images\\":['), 'C EPUB bridge must serialize images array in PDB header');
  assert.ok(cSrc.includes('blitPdbImage'), 'C EPUB bridge must expose folio_c.blitPdbImage to Lua');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('EPUB_CACHE_VERSION <const> = 5'), 'Lua reader must bump EPUB cache version to 5');
  assert.ok(luaSrc.includes('MODAL_FOOTNOTE <const> = 6'), 'Lua reader must define MODAL_FOOTNOTE');
  assert.ok(luaSrc.includes('ui.getPageFootnotes'), 'Lua reader must detect footnotes on current page');
  assert.ok(luaSrc.includes('ui.drawFootnoteModal'), 'Lua reader must render footnote popover card');
  assert.ok(
    luaSrc.includes('local bodyFont = readerFont or uiRegularFont'),
    'Lua footnote popup must render in the active reading font regardless of size'
  );

  const pdxinfo = fs.readFileSync(path.resolve(process.cwd(), 'source/pdxinfo'), 'utf-8');
  assert.match(pdxinfo, /version=1\.0\.30/);
  assert.match(pdxinfo, /buildNumber=30/);
});

test('parseEpubArrayBuffer extracts EPUB2 (Discworld-style) and EPUB3 footnotes, skips back-links, and round-trips through parseBookContent', async () => {
  // 1. EPUB2 with asterisk, superscript number, inline anchor inside <p>, empty anchor before <p>, and back-links
  const zip2 = new JSZip();
  zip2.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  zip2.file(
    'OEBPS/content.opf',
    `<package version="2.0"><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="notes" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine toc="ncx"><itemref idref="ch1"/><itemref idref="notes"/></spine></package>`
  );
  zip2.file(
    'OEBPS/toc.ncx',
    `<ncx><navMap><navPoint id="n1"><navLabel><text>Reaper Man</text></navLabel><content src="ch1.xhtml"/></navPoint></navMap></ncx>`
  );
  zip2.file(
    'OEBPS/ch1.xhtml',
    `<html><body>
      <h1>Reaper Man</h1>
      <p>The Auditor looked down at the hourglass<a id="ref1" href="endnotes.xhtml#fn1">*</a> and frowned.</p>
      <p>Bill Door sharpened his scythe<sup><a id="ref2" href="endnotes.xhtml#fn2">2</a></sup> in the barn.</p>
      <p>Meanwhile the Wizards argued<a id="ref3" href="endnotes.xhtml#fn3">[3]</a> over dinner.</p>
      <p>Death himself paused<a id="ref4" href="endnotes.xhtml#fn4">†</a> at the gate.</p>
    </body></html>`
  );
  zip2.file(
    'OEBPS/endnotes.xhtml',
    `<html><body>
      <h2>Notes</h2>
      <p id="fn1">* Specifically, the hourglass with the glowing blue sand. <a href="ch1.xhtml#ref1">↑</a></p>
      <div id="fn2"><p>2. It was a very sharp scythe indeed.</p><a epub:type="backlink" href="ch1.xhtml#ref2">Back</a></div>
      <p><a id="fn3" href="ch1.xhtml#ref3">[3]</a> Mostly about whether cheese counts as a course.</p>
      <a id="fn4"></a><p>† Because gates are traditional.</p>
    </body></html>`
  );

  const res2 = await parseEpubArrayBuffer(await zip2.generateAsync({ type: 'arraybuffer' }));
  assert.equal(res2.parsed.notes.length, 4, 'All 4 forward footnote refs should resolve and back-links must be skipped');
  assert.deepEqual(
    res2.parsed.notes.map((n) => n.mark),
    ['*', '2', '[3]', '†']
  );
  assert.equal(res2.parsed.notes[0].text, 'Specifically, the hourglass with the glowing blue sand.');
  assert.equal(res2.parsed.notes[1].text, 'It was a very sharp scythe indeed.');
  assert.equal(res2.parsed.notes[2].text, 'Mostly about whether cheese counts as a course.');
  assert.equal(res2.parsed.notes[3].text, 'Because gates are traditional.');

  // Round-trip through parseBookContent & verify page range lookup
  const roundTripped = parseBookContent(res2.rawPdbText, true);
  assert.equal(roundTripped.notes.length, 4);
  assert.equal(roundTripped.notes[0].text, res2.parsed.notes[0].text);
  const firstTwo = findFootnotesInRange(
    roundTripped.notes,
    roundTripped.notes[0].index,
    roundTripped.notes[1].index + 1
  );
  assert.deepEqual(
    firstTwo.map((n) => n.mark),
    ['*', '2']
  );

  // 2. EPUB3 semantic epub:type="noteref" pointing to same-file <aside epub:type="footnote">
  const zip3 = new JSZip();
  zip3.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/package.opf"/></rootfiles></container>`
  );
  zip3.file(
    'OEBPS/package.opf',
    `<package version="3.0"><manifest>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    </manifest><spine><itemref idref="c1"/></spine></package>`
  );
  zip3.file(
    'OEBPS/nav.xhtml',
    `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter 1</a></li></ol></nav></body></html>`
  );
  zip3.file(
    'OEBPS/c1.xhtml',
    `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
      <p>Ankh-Morpork is famous for its river<a epub:type="noteref" href="#note-river">1</a>.</p>
      <aside epub:type="footnote" id="note-river"><p>1. You can walk across it in a dry summer.</p></aside>
    </body></html>`
  );

  const res3 = await parseEpubArrayBuffer(await zip3.generateAsync({ type: 'arraybuffer' }));
  assert.equal(res3.parsed.notes.length, 1);
  assert.equal(res3.parsed.notes[0].mark, '1');
  assert.equal(res3.parsed.notes[0].text, 'You can walk across it in a dry summer.');
});

test('Code review regression invariants across C, Lua, Python, and Web Simulator', () => {
  const cSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/epub_bridge.c'), 'utf-8');
  assert.ok(cSrc.includes('leaf_block_depth'), 'C footnote resolver must track leaf prose block depth separately from wrapper <div>/<section>');
  assert.ok(cSrc.includes('backlink_depth'), 'C footnote resolver must skip text inside explicit back-link anchors');
  assert.ok(cSrc.includes('pd_write_all'), 'C EPUB finalizer must check pd->file->write return values');
  assert.ok(cSrc.includes('unlink(active_job->out_pdb_path, 0)'), 'C EPUB finalizer must unlink incomplete .pdb files on write failure');
  assert.ok(cSrc.includes('(uint32_t)EPUB_PDB_VERSION'), 'C EPUB header writer must serialize EPUB_PDB_VERSION macro');
  assert.ok(!cSrc.includes('\\"v\\":4,'), 'C EPUB header writer must not hardcode literal "v":4');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('uiBoldFont:drawText(titleStr, 28, 21 + my)'), 'Lua footnote modal title must use literal font:drawText for * / _ markers');
  assert.ok(luaSrc.includes('bodyFont:drawText(fn.wrappedLines[i], viewX, drawY)'), 'Lua footnote modal body must use literal font:drawText');
  assert.ok(luaSrc.includes('uiMetaFont:drawText(badgeLabel,'), 'Lua hidden footer footnote chip must use literal font:drawText');
  assert.ok(luaSrc.includes('activeHudFont:drawText(badgeLabel,'), 'Lua visible footer footnote chip must use literal font:drawText');
  assert.ok(luaSrc.includes('tostring(state.fontFamilyIdx) .. "|" .. tostring(state.fontSizeIdx)'), 'Lua footnote wrap cache key must read state.fontFamilyIdx/fontSizeIdx');
  assert.ok(!luaSrc.includes('config.fontFamilyIdx'), 'Lua must not reference undefined config.fontFamilyIdx');
  assert.ok(luaSrc.includes('local prevSig = getLayoutSignature()'), 'Lua adjustSettingOption must diff getLayoutSignature() before resetting pageLUT');
  assert.ok(luaSrc.includes('12 built-in fonts'), 'Lua tutorial card must advertise 12 built-in fonts');

  const tutorialTs = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/tutorialSteps.ts'), 'utf-8');
  assert.ok(tutorialTs.includes('12 built-in fonts'), 'Web tutorialSteps.ts must advertise 12 built-in fonts');
  assert.ok(tutorialTs.includes('[Right]'), 'Web tutorialSteps.ts must mention [Right] footnotes');

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  assert.ok(appSrc.includes('currentTabIdx === resolvedShelves.folders.length + 1'), 'Library [A] tab check must use resolvedShelves.folders.length + 1');
  assert.ok(appSrc.includes('saveProgressForBook(cleanName, 0, parsed.totalChars, true, true)'), 'EPUB import must save initial progress under cleanName');

  const pySrc = fs.readFileSync(path.resolve(process.cwd(), 'build_pdb.py'), 'utf-8');
  assert.ok(pySrc.includes('PDB_VERSION = 5'), 'build_pdb.py must emit Folio PDB v5');
  assert.ok(pySrc.includes('resolve_footnote_body'), 'build_pdb.py must resolve footnotes into v5 header');
  assert.ok(pySrc.includes('encode_image_bytes_to_1bit_b64'), 'build_pdb.py must encode inline images into v5 header');
});

function buildMinimalRgbaPng(w: number, h: number, rgba: Uint8Array): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const ihdv = new DataView(ihdr.buffer);
  ihdv.setUint32(0, w, false);
  ihdv.setUint32(4, h, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (1 + w * 4) + 1);
  }
  const idat = deflate(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = makeChunk('IHDR', ihdr);
  const c2 = makeChunk('IDAT', idat);
  const c3 = makeChunk('IEND', new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let o = 0;
  for (const part of [sig, c1, c2, c3]) {
    png.set(part, o);
    o += part.length;
  }
  return png;
}

test('encodeGrayAlphaTo1BitBase64 auto-trims transparent line art, dithers midtones, downscales oversize, and rejects blank spacers', () => {
  // 1. Transparent-background black-ink note with generous empty padding -> auto-trimmed
  const w1 = 220;
  const h1 = 100;
  const ga1 = new Uint8Array(w1 * h1 * 2);
  // All pixels transparent (alpha = 0) except a 60x20 black handwritten stroke box at (80..140, 40..60)
  for (let y = 40; y < 60; y++) {
    for (let x = 80; x < 140; x++) {
      if (y === 40 || y === 59 || x === 80 || x === 139 || (x + y) % 7 === 0) {
        ga1[(y * w1 + x) * 2] = 10;
        ga1[(y * w1 + x) * 2 + 1] = 255;
      }
    }
  }
  const enc1 = encodeGrayAlphaTo1BitBase64(ga1, w1, h1);
  assert.ok(enc1, 'Line-art note should encode');
  assert.ok(enc1.w <= 70 && enc1.h <= 30, `Expected tight auto-trim around 64x24, got ${enc1.w}x${enc1.h}`);
  const dec1 = decodePdbImageTo1Bit(enc1);
  assert.ok(dec1);
  const stride1 = Math.ceil(enc1.w / 8);
  assert.equal(dec1.length, stride1 * enc1.h);
  let blackPixels = 0;
  for (let y = 0; y < enc1.h; y++) {
    for (let x = 0; x < enc1.w; x++) {
      const bit = (dec1[y * stride1 + (x >> 3)] >> (7 - (x & 7))) & 1;
      if (bit === 0) blackPixels++;
    }
  }
  assert.ok(blackPixels > 100, 'Decoded 1-bit line art should preserve black ink pixels');

  // 2. Shaded midtone gradient -> Atkinson dithering produces a balanced mix of black & white bits
  const w2 = 120;
  const h2 = 60;
  const ga2 = new Uint8Array(w2 * h2 * 2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      ga2[(y * w2 + x) * 2] = Math.round(40 + (x / (w2 - 1)) * 180);
      ga2[(y * w2 + x) * 2 + 1] = 255;
    }
  }
  const enc2 = encodeGrayAlphaTo1BitBase64(ga2, w2, h2);
  assert.ok(enc2);
  const dec2 = decodePdbImageTo1Bit(enc2);
  assert.ok(dec2);
  const stride2 = Math.ceil(enc2.w / 8);
  let midBlack = 0;
  for (let y = 0; y < enc2.h; y++) {
    for (let x = 0; x < enc2.w; x++) {
      if (((dec2[y * stride2 + (x >> 3)] >> (7 - (x & 7))) & 1) === 0) midBlack++;
    }
  }
  assert.ok(midBlack > w2 * h2 * 0.25 && midBlack < w2 * h2 * 0.75, 'Atkinson dithering should yield balanced halftone');

  // 3. Oversize image downscales uniformly to fit within MAX_IMAGE_OUT_W x MAX_IMAGE_OUT_H
  const w3 = 700;
  const h3 = 400;
  const ga3 = new Uint8Array(w3 * h3 * 2);
  for (let i = 0; i < w3 * h3; i++) {
    ga3[i * 2] = i % 13 === 0 ? 0 : 255;
    ga3[i * 2 + 1] = 255;
  }
  const enc3 = encodeGrayAlphaTo1BitBase64(ga3, w3, h3);
  assert.ok(enc3);
  assert.ok(enc3.w <= MAX_IMAGE_OUT_W && enc3.h <= MAX_IMAGE_OUT_H, `Oversize image must fit ${MAX_IMAGE_OUT_W}x${MAX_IMAGE_OUT_H}`);

  // 4. Blank white spacer is rejected (returns null)
  const ga4 = new Uint8Array(40 * 20 * 2).fill(255);
  assert.equal(encodeGrayAlphaTo1BitBase64(ga4, 40, 20), null);
});

test('EPUB inline black-and-white images round-trip through PDB v5, layoutForwardLines, and layoutBackwardPage', async () => {
  // Build a crisp 160x48 handwritten-note RGBA PNG (black text-like strokes on transparent background)
  const w = 160;
  const h = 48;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 8; y < 40; y++) {
    for (let x = 12; x < 148; x++) {
      const border = y === 8 || y === 39 || x === 12 || x === 147;
      const scrawl = y >= 18 && y <= 30 && ((x % 12 < 3) || (y === 24 && x % 12 < 8));
      if (border || scrawl) {
        const idx = (y * w + x) * 4;
        rgba[idx] = 15;
        rgba[idx + 1] = 15;
        rgba[idx + 2] = 15;
        rgba[idx + 3] = 255;
      }
    }
  }
  const notePng = buildMinimalRgbaPng(w, h, rgba);

  const zip = new JSZip();
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
  );
  zip.file(
    'OEBPS/content.opf',
    `<package version="2.0"><manifest>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="img1" href="Images/handwritten_note.png" media-type="image/png"/>
    </manifest><spine toc="ncx"><itemref idref="ch1"/></spine></package>`
  );
  zip.file(
    'OEBPS/toc.ncx',
    `<ncx><navMap><navPoint id="n1"><navLabel><text>Reaper Man</text></navLabel><content src="Text/ch1.xhtml"/></navPoint></navMap></ncx>`
  );
  zip.file('OEBPS/Images/handwritten_note.png', notePng);
  zip.file(
    'OEBPS/Text/ch1.xhtml',
    `<html><body>
      <h1>Reaper Man</h1>
      <p>He unfolded the crumpled paper pinned to the barn door:</p>
      <p><img src="../Images/handwritten_note.png" alt="GONE TO SHARPEN SCYTHE"/></p>
      <p>The ink was still slightly damp at the edges.</p>
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <image xlink:href="../Images/handwritten_note.png"/>
      </svg>
      <p><img src="../Images/missing_note.png" alt="Handwritten postscript"/></p>
    </body></html>`
  );

  const res = await parseEpubArrayBuffer(await zip.generateAsync({ type: 'arraybuffer' }));
  assert.ok(res.rawPdbText.startsWith('{"v":5,"chapters":'), 'EPUB with images must emit v5 PDB header');
  assert.equal(res.parsed.images.length, 2, 'Duplicate image href must reuse slot 1; missing image keeps slot 2 placeholder');
  assert.ok(res.parsed.images[0].w > 0 && res.parsed.images[0].h > 0 && res.parsed.images[0].b.length > 0);
  assert.equal(res.parsed.images[1].w, 0, 'Missing image asset should encode as empty placeholder slot');
  assert.ok(res.parsed.body.includes(`${INLINE_IMAGE_PREFIX}1|GONE TO SHARPEN SCYTHE`));
  assert.ok(res.parsed.body.includes(`${INLINE_IMAGE_PREFIX}2|Handwritten postscript`));

  // Round-trip through parseBookContent
  const book = parseBookContent(res.rawPdbText, true);
  assert.equal(book.images.length, 2);
  assert.equal(book.images[0].w, res.parsed.images[0].w);
  assert.equal(book.images[0].h, res.parsed.images[0].h);
  assert.equal(book.images[0].b, res.parsed.images[0].b);

  // Verify inline layout engine renders the image block, keeps following paragraph flush-left, and supports backward paging
  const cfg = {
    maxWidth: 360,
    lineHeight: 20,
    paraIndent: 12,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
    images: book.images,
  };
  const allLines = layoutForwardLines(book.body, 0, 40, cfg);
  const imgLineIdx = allLines.findIndex((ln) => ln.isImage && ln.imageId === 1);
  assert.ok(imgLineIdx > 0, 'Inline image should appear in flow after opening prose');
  const imgLine = allLines[imgLineIdx];
  assert.equal(imgLine.imageW, book.images[0].w);
  assert.equal(imgLine.imageH, book.images[0].h);
  assert.equal(imgLine.height, book.images[0].h + 12);

  // Paragraph immediately following an inline image must render flush-left (no first-line indent)
  const afterImgLine = allLines.slice(imgLineIdx + 1).find((ln) => ln.text.trim().length > 0 && !ln.isImage);
  assert.ok(afterImgLine, 'Expected prose line after inline image');
  assert.equal(afterImgLine.isParagraphStart, false, 'Paragraph following inline image must not be indented');

  // Missing image with alt text should fall back to centered italic [alt] text
  const combinedText = allLines.map((l) => l.text).join('\n');
  assert.ok(combinedText.includes('[Handwritten postscript]'), 'Missing image with alt text should render bracketed fallback');

  // Backward layout must preserve inline images (never trim them as blank lines)
  const backLines = layoutBackwardPage(book.body, imgLine.stop + 1, CONTENT_HEIGHT, cfg);
  assert.ok(
    backLines.some((ln) => ln.isImage && ln.imageId === 1),
    'Backward pagination ending right after an inline image must retain the image on screen'
  );
});

test('Inline image invariants across C, Lua, Python, and vendored stb_image.h', () => {
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'c_src/stb_image.h')), 'c_src/stb_image.h must be vendored');
  const licenses = fs.readFileSync(path.resolve(process.cwd(), 'THIRD_PARTY_LICENSES.md'), 'utf-8');
  assert.ok(licenses.includes('stb_image'), 'THIRD_PARTY_LICENSES.md must credit stb_image.h');

  const cSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/epub_bridge.c'), 'utf-8');
  assert.ok(cSrc.includes('step_encode_book_image'), 'C EPUB indexer must encode inline images incrementally');
  assert.ok(cSrc.includes('l_blit_pdb_image'), 'C EPUB bridge must implement native 1-bit image blitter');
  assert.ok(cSrc.includes('#define STBI_ASSERT(x)'), 'C EPUB bridge must stub STBI_ASSERT for bare-metal Playdate');
  assert.ok(cSrc.includes('#define STBI_NO_FAILURE_STRINGS'), 'C EPUB bridge must disable stb_image failure strings');
  assert.ok(cSrc.includes('pd->lua->argIsNil(4)'), 'l_blit_pdb_image must guard nil bitmap argument before getBitmap(4)');
  assert.ok(cSrc.includes('push_step_result(0, active_job->current_image_idx, active_job->image_count, "images")'), 'l_step_epub_index must report live image indexing progress');
  assert.ok(cSrc.includes('MAX_SHADED_IMAGE_PX'), 'C image encoder must filter out overly large detailed shaded illustrations');
  assert.ok(cSrc.includes('active_job->skip_images = skip_images;'), 'beginEpubIndex must support optional skipImages mode');

  const stbiSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/stb_image.h'), 'utf-8');
  assert.ok(!stbiSrc.includes('stbi__zbuf a;'), 'stb_image.h must heap-allocate stbi__zbuf (~4 KB) off Playdate thread stack');
  assert.ok(stbiSrc.includes('stbi_uc *revbuf = g->revbuf;'), 'stb_image.h must keep GIF revbuf[4096] on heap-allocated stbi__gif');
  assert.ok(!stbiSrc.includes('stbi__zhuffman z_codelength;'), 'stb_image.h must heap-allocate z_codelength (~2.6 KB)');
  assert.ok(!stbiSrc.includes('stbi_uc palette[1024],'), 'stb_image.h must keep PNG palette[1024] inside heap-allocated stbi__png');
  assert.ok(!stbiSrc.includes('stbi_uc pal[256][4];'), 'stb_image.h must heap-allocate BMP palette');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('local bookImages = {}'), 'Lua reader must hold parsed bookImages');
  assert.ok(luaSrc.includes('sub(prevLine, 1, 5) == "\\6IMG:"'), 'Lua indent rule must treat inline images as flush-left breaks');
  assert.ok(luaSrc.includes('folio_c.blitPdbImage(img.b, img.w, img.h, targetImage, drawX, cursorY)'), 'Lua renderer must pass targetImage to blitPdbImage');
  assert.ok(!luaSrc.includes('targetBuffer'), 'Lua renderer must never reference undefined targetBuffer');
  assert.ok(luaSrc.includes('*Processing Images*'), 'Indexing UI must show live Processing Images stage');
  assert.ok(luaSrc.includes('Image %d of %d'), 'Indexing UI must display per-image counter');
  assert.ok(luaSrc.includes('find(probe, inStr and \'[\\\\"]\' or \'["%[%]]\', pos)'), 'extractJsonArray must use C-speed string.find jumps to avoid Playdate 10s watchdog stalls');
  assert.ok(luaSrc.includes('MODAL_RECOVERY') && luaSrc.includes('Convert Without Images'), 'Lua startup must offer crash-recovery Convert Without Images modal');
  assert.ok(luaSrc.includes('state.pendingIndex'), 'Lua must persist pendingIndex before conversion and clear it after openBookStream succeeds');
});

