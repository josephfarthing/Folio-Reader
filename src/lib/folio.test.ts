import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { deflate, inflate } from 'pako';
import { formatVersionLabel, parsePdxInfoVersion } from './appVersion';
import {
  GUTENBERG_STORE_TABS,
  buildGutenbergFilename,
  buildGutenbergSearchPath,
  formatGutenbergAuthor,
  formatGutenbergCount,
  isAllowedGutenbergHost,
  parseGutenbergOpdsXml,
  parseGutendexCatalogResponse,
  parseGutendexPath,
  unescapeXmlText,
} from './gutenbergStore';
import {
  computeLibraryStorageSummary,
  formatStorageBytes,
  isSafeStorageDeletePath,
} from './storageManager';
import {
  buildCalibreDestPath,
  buildCalibreSearchPath,
  encodeBasicAuthHeader,
  normalizeCalibreServerUrl,
  parseCalibreOpdsXml,
  resolveCalibreOpdsUrl,
} from './calibreOpds';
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
  cycleSortMode,
  deleteFolderAt,
  getBooksForTab,
  getSortModeLabel,
  getTabName,
  isRangeBookmarked,
  MAX_CUSTOM_FOLDERS,
  resetBookProgress,
  sortBooks,
  TAB_ALL_BOOKS,
  TAB_READING,
  toggleBookFinished,
  toggleBookmarkForPage,
} from './libraryLogic';
import {
  buildGetBooksRows,
  buildHomeRows,
  buildLibraryRows,
  buildLibraryShelfRows,
  buildListTabs,
  buildShelfDrillRows,
  buildShelvesIndexRows,
  buildStoreHubCards,
  computeBookOpenFrame,
  computeShelfScrollX,
  extractOpfCoverHref,
  filterBooksByQuery,
  findNextBookRecommendation,
  generateProceduralCoverSpec,
  getEditorialJacketStyle,
  getFastScrollLetter,
  getShelfRowItemCount,
  hashBookTitle,
  HEADER_TOOLS,
  HOME_SHELF_LIMIT,
  HOME_STORE_HUB_CARDS,
  isFooterSettingIndex,
  resolveBookSelectionInLibrary,
  searchBookBody,
  stepListTabIndex,
  stepUnifiedTab,
  TAB_STORES_HUB,
  UNIFIED_TABS,
} from './folioV11';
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
  COVER_OUT_H,
  COVER_OUT_W,
  decodePdbImageTo1Bit,
  encodeGrayAlphaCoverTo1BitBase64,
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
import {
  stepTutorial,
  TUTORIAL_STEPS,
  WIZARD_BOOK_SOURCES,
  WIZARD_TYPOGRAPHY_PRESETS,
} from './tutorialSteps';
import {
  buildDefaultOpdsCatalogues,
  OPDS_CATALOGUE_PRESETS,
  splitCatalogueCardLines,
} from './calibreOpds';
import {
  createInitialBatteryState,
  formatConservativeHours,
  isBatteryModelCalibrated,
  predictBatteryRemaining,
  recordBatteryPageTurn,
} from './batteryPredictor';
import {
  BUTTON_GLYPH_BITMAPS,
  BUTTON_GLYPH_SIZE,
  FOLIO_MARK_BITMAP,
  FOLIO_MARK_H,
  FOLIO_MARK_W,
  compileFolioMarkRects,
  compileGlyphRects,
  parseControlPromptTokens,
  type ButtonGlyphId,
} from './buttonGlyphs';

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
  // Soft hyphens are ignored when hyphenation is off, but a single word wider than maxWidth
  // still force-hyphenates cleanly instead of overflowing or chopping without a hyphen.
  assert.equal(linesWithoutHyphen[0].text, 'hyphenati-');
  assert.equal(linesWithoutHyphen[1].text, 'on works');
  assert.ok(linesWithoutHyphen.every((l) => fixedMeasure(l.text) <= 80));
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
  assert.equal(SETTINGS_ROW_COUNT, 11);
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
  assert.equal(TUTORIAL_STEPS[5].id, 'ready');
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

  // Ensure current chapter highlighting, unified library header-focus stepping, & modal Up/Down wrap-around are wired in source/main.lua
  assert.ok(luaSrc.includes('function ui.getCurrentChapterIdx('));
  assert.ok(luaSrc.includes('function ui.focusNavTab('));
  assert.ok(luaSrc.includes('isCurrent = (navTab == 2 and i == curChapIdx)'));
  assert.ok(luaSrc.includes('ui.lib.focusZone = "header"'));
  assert.ok(luaSrc.includes('if listTotal > 0 and selectedBookIdx < listTotal then'));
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
  assert.ok(luaSrc.includes('EPUB_CACHE_VERSION <const> = 6'), 'Lua reader must bump EPUB cache version to 6 for cover sidecar support');
  assert.ok(luaSrc.includes('MODAL_FOOTNOTE <const> = 6'), 'Lua reader must define MODAL_FOOTNOTE');
  assert.ok(luaSrc.includes('ui.getPageFootnotes'), 'Lua reader must detect footnotes on current page');
  assert.ok(luaSrc.includes('ui.drawFootnoteModal'), 'Lua reader must render footnote popover card');
  assert.ok(
    luaSrc.includes('local bodyFont = readerFont or uiRegularFont'),
    'Lua footnote popup must render in the active reading font regardless of size'
  );

  const pdxinfo = fs.readFileSync(path.resolve(process.cwd(), 'source/pdxinfo'), 'utf-8');
  assert.match(pdxinfo, /version=1\.2\.1/);
  assert.match(pdxinfo, /buildNumber=50/);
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
  assert.ok(appSrc.includes('handleActivateUnifiedRow'), 'Unified library must dispatch row activation through handleActivateUnifiedRow');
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

test('Folio v1.1.0 pure logic: deterministic cover jackets, auto-flip typography dock, library filter, and book search', () => {
  // Deterministic title hash & procedural 1-bit cover specs
  assert.equal(hashBookTitle('Frankenstein'), hashBookTitle('Frankenstein'));
  const styles = new Set(
    ['Frankenstein', 'Pride and Prejudice', 'The Great Gatsby', 'Ulysses', 'Dune', 'Moby Dick'].map(
      (t) => getEditorialJacketStyle(t)
    )
  );
  assert.ok(styles.size >= 3, 'Title hash must distribute books across editorial jacket styles');

  const specA = generateProceduralCoverSpec('Frankenstein', 'Mary Shelley');
  const specB = generateProceduralCoverSpec('Frankenstein', 'Mary Shelley');
  assert.deepEqual(specA, specB, 'Procedural 1-bit cover specs must be 100% deterministic per title/author');
  const archetypes = new Set(
    [
      ['Adventures of Sherlock Holmes', 'Arthur Conan Doyle'],
      ['Folio User Guide', 'Folio'],
      ['Frankenstein', 'Mary Shelley'],
      ['Northanger Abbey', 'Jane Austen'],
      ['Pride and Prejudice', 'Jane Austen'],
      ['The Great Gatsby', 'F. Scott Fitzgerald'],
      ['Alice in Wonderland', 'Lewis Carroll'],
    ].map(([t, a]) => generateProceduralCoverSpec(t, a).archetype)
  );
  assert.ok(archetypes.size >= 3, 'Procedural cover generator must produce varied archetypes across a library');

  // Edge-clamped horizontal shelf camera math (zero empty left/right voids)
  assert.equal(computeShelfScrollX(0, 7), 0, 'First book sits flush-left with zero empty margin');
  assert.equal(computeShelfScrollX(0, 3), 0, 'Short shelves that fit within 400px never scroll');
  const midScroll = computeShelfScrollX(3, 7);
  const endScroll = computeShelfScrollX(6, 7);
  assert.ok(midScroll > 0 && endScroll >= midScroll, 'Horizontal scroll advances smoothly and clamps at shelf end');
  assert.equal(endScroll, 16 * 2 + 7 * 68 + 6 * 12 - 400, 'Last book aligns flush with right edge');

  // Stacked shelf row builder: omits empty Reading, puts Reading first when active, collapses on search
  const baseLib = buildMasterLibrary([]);
  const rowsIdle = buildLibraryShelfRows(baseLib, ['Favourites', 'To Read'], {}, {}, 'az', '');
  assert.equal(rowsIdle[0].label, 'All Books', 'When Reading is empty, All Books is first shelf row');
  assert.equal(rowsIdle[1].label, 'Favourites');
  assert.equal(rowsIdle[rowsIdle.length - 1].isNewFolder, true, 'Appends + New Folder row when slots remain');

  const rowsWithReading = buildLibraryShelfRows(
    baseLib,
    ['Favourites'],
    {},
    { Frankenstein: { progress: 0.25, lastReadAt: 100 } },
    'az',
    ''
  );
  assert.equal(rowsWithReading[0].label, 'Reading', 'Reading shelf floats to top once a book is in progress');
  assert.equal(rowsWithReading[0].books.length, 1);

  const rowsFiltered = buildLibraryShelfRows(baseLib, ['Favourites'], {}, {}, 'az', 'Austen');
  assert.equal(rowsFiltered.length, 1, 'Active search collapses shelf view to a single filtered row');
  assert.equal(rowsFiltered[0].books.length, 2);

  // Auto-flip live Typography bar dock position
  assert.equal(isFooterSettingIndex(0), true, 'Footer HUD row flips bar to top');
  assert.equal(isFooterSettingIndex(1), true, 'HUD Size row flips bar to top');
  assert.equal(isFooterSettingIndex(2), false, 'Font Family row docks bar at bottom');
  assert.equal(isFooterSettingIndex(9), false, 'Dark Mode row docks bar at bottom');

  // Library filter matches title, author, and series case-insensitively
  const sampleLib = buildMasterLibrary([]);
  const austen = filterBooksByQuery(sampleLib, 'austen');
  assert.equal(austen.length, 2, 'Author search for austen should match both Jane Austen titles');
  const gatsby = filterBooksByQuery(sampleLib, 'GATSBY');
  assert.equal(gatsby.length, 1);
  assert.equal(gatsby[0].name, 'The Great Gatsby');
  assert.equal(filterBooksByQuery(sampleLib, '   ').length, sampleLib.length);

  // In-book text search: case-insensitive, skips \x06IMG: lines, deduplicates within 24 chars, caps at 50
  const body = [
    'Chapter One begins with a lantern in the fog.',
    '\u0006IMG:1|lantern illustration alt text',
    'Lantern light lantern glow inside one short span should dedupe.',
    ...Array.from({ length: 65 }, (_, i) => `Paragraph ${i + 1} mentions the glowing lantern across the harbor.`),
  ].join('\n\n');
  const hits = searchBookBody(body, 'LANTERN', 50);
  assert.equal(hits.length, 50, 'Book search must cap results at 50');
  assert.ok(hits.every((h) => !h.snippet.includes('IMG:')), 'Search must skip inline image token lines');
  assert.ok(hits[0].charIndex < 40);
  assert.ok(hits[1].charIndex > hits[0].charIndex + 24, 'Nearby duplicate hits must be deduplicated');
  assert.deepEqual(searchBookBody(body, 'nonexistent-xyz-token'), []);

  // OPF cover discovery priority: EPUB3 cover-image > EPUB2 meta > filename heuristic (skipping SVG)
  const manifest = {
    svgCov: { href: 'images/cover.svg', mediaType: 'image/svg+xml', properties: 'cover-image' },
    img2: { href: 'images/jacket.jpg', mediaType: 'image/jpeg', properties: '' },
    img3: { href: 'images/hero.png', mediaType: 'image/png', properties: 'cover-image' },
    fallbackCov: { href: 'images/cover_art.png', mediaType: 'image/png', properties: '' },
  };
  assert.equal(
    extractOpfCoverHref('<metadata><meta name="cover" content="img2"/></metadata>', manifest),
    'images/hero.png',
    'EPUB3 raster cover-image takes top priority over EPUB2 meta and skips SVG'
  );
  const manifestEpub2 = {
    svgCov: { href: 'images/cover.svg', mediaType: 'image/svg+xml', properties: 'cover-image' },
    img2: { href: 'images/jacket.jpg', mediaType: 'image/jpeg', properties: '' },
    fallbackCov: { href: 'images/cover_art.png', mediaType: 'image/png', properties: '' },
  };
  assert.equal(
    extractOpfCoverHref('<metadata><meta content="img2" name="cover"/></metadata>', manifestEpub2),
    'images/jacket.jpg',
    'EPUB2 meta name=cover works regardless of attribute order'
  );
  assert.equal(
    extractOpfCoverHref('<metadata></metadata>', { fallbackCov: manifest.fallbackCov }),
    'images/cover_art.png',
    'Filename cover heuristic works when OPF metadata is absent'
  );
});

test('Folio v1.1.0 1-bit EPUB cover extraction round-trips through PDB v5 header and parser', async () => {
  // Low-contrast 160x228 shaded cover -> contrast-stretched Floyd-Steinberg 80x114 thumbnail
  const w = 160;
  const h = 228;
  const ga = new Uint8Array(w * h * 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 2;
      ga[p] = 80 + Math.floor((y / h) * 100);
      ga[p + 1] = 255;
    }
  }
  const encoded = encodeGrayAlphaCoverTo1BitBase64(ga, w, h);
  assert.ok(encoded, 'Cover encoder must produce a valid 1-bit thumbnail');
  assert.equal(encoded!.w, COVER_OUT_W);
  assert.equal(encoded!.h, COVER_OUT_H);
  const bits = decodePdbImageTo1Bit(encoded!);
  assert.ok(bits && bits.length === Math.ceil(COVER_OUT_W / 8) * COVER_OUT_H);
  // Contrast stretch + dithering must yield both black and white pixels
  let hasBlack = false;
  let hasWhite = false;
  for (let i = 0; i < bits!.length; i++) {
    if (bits![i] !== 0xff) hasBlack = true;
    if (bits![i] !== 0x00) hasWhite = true;
  }
  assert.ok(hasBlack && hasWhite, 'Contrast-normalized dithered cover must contain both ink and paper pixels');

  // Minimal valid 8-bit grayscale PNG helper
  const makeTestPng = (pw: number, ph: number): Uint8Array => {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
    const crc32 = (buf: Uint8Array) => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array) => {
      const out = new Uint8Array(12 + data.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, data.length);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
      return out;
    };
    const ihdr = new Uint8Array(13);
    const idv = new DataView(ihdr.buffer);
    idv.setUint32(0, pw);
    idv.setUint32(4, ph);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 0; // grayscale
    const rawScan = new Uint8Array(ph * (pw + 1));
    for (let y = 0; y < ph; y++) {
      rawScan[y * (pw + 1)] = 0;
      for (let x = 0; x < pw; x++) {
        rawScan[y * (pw + 1) + 1 + x] = ((x + y) % 8 < 4) ? 40 : 215;
      }
    }
    const idat = deflate(rawScan);
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const c1 = chunk('IHDR', ihdr);
    const c2 = chunk('IDAT', idat);
    const c3 = chunk('IEND', new Uint8Array(0));
    const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
    png.set(sig, 0);
    png.set(c1, sig.length);
    png.set(c2, sig.length + c1.length);
    png.set(c3, sig.length + c1.length + c2.length);
    return png;
  };

  const zip = new JSZip();
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  );
  zip.file(
    'OEBPS/content.opf',
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Cover Test</dc:title><meta name="cover" content="cov-img"/></metadata><manifest><item id="cov-img" href="cover.png" media-type="image/png" properties="cover-image"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>'
  );
  zip.file('OEBPS/cover.png', makeTestPng(80, 114));
  zip.file('OEBPS/ch1.xhtml', '<html><body><h1>Chapter 1</h1><p>Hello Playdate cover shelf.</p></body></html>');

  const epubBuf = await zip.generateAsync({ type: 'arraybuffer' });
  const { parsed, rawPdbText } = await parseEpubArrayBuffer(epubBuf);
  assert.ok(parsed.cover, 'parseEpubArrayBuffer must extract EPUB cover thumbnail');
  assert.equal(parsed.cover!.w, 80);
  assert.equal(parsed.cover!.h, 114);

  const reparsed = parseBookContent(rawPdbText, true);
  assert.ok(reparsed.cover, 'parseBookContent must round-trip optional PDB cover header');
  assert.equal(reparsed.cover!.b, parsed.cover!.b);
});

test('Folio v1.1.0 C and Lua invariants for Cover Shelf, Live Typography Bar, and Chunked Search', () => {
  const cSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/epub_bridge.c'), 'utf-8');
  assert.ok(/#define\s+COVER_OUT_W\s+80/.test(cSrc) && /#define\s+COVER_OUT_H\s+114/.test(cSrc), 'C bridge must define 80x114 cover dimensions');
  assert.ok(cSrc.includes('extract_opf_cover_meta_id'), 'C bridge must extract EPUB2 meta cover id');
  assert.ok(cSrc.includes('encode_gray_alpha_cover_to_1bit_b64'), 'C bridge must contrast-stretch and Floyd-Steinberg dither covers');
  assert.ok(cSrc.includes('step_encode_book_cover'), 'C bridge must emit .cov sidecar and cover payload incrementally');
  assert.ok(cSrc.includes('"cover"'), 'C bridge must emit cover phase and PDB header cover key');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('ui.lib = {') && luaSrc.includes('tab = "home"'), 'Lua unified library must initialise on the Home tab');
  assert.ok(luaSrc.includes('ui.drawBookCoverCard') && luaSrc.includes('ui.drawEditorialCover'), 'Lua must render real 1-bit covers and procedural fallback jackets');
  assert.ok(luaSrc.includes('ui.rebuildShelfRows') && luaSrc.includes('ui.selectShelfRow') && luaSrc.includes('ui.computeShelfScrollX'), 'Lua must implement stacked shelf rows with smooth 2D scroll');
  assert.ok(luaSrc.includes('ui.drawProceduralMotif') && luaSrc.includes('ui.coverPatterns') && luaSrc.includes('ui.coverPatternsInv'), 'Lua must precompute inverted procedural cover patterns');
  assert.ok(luaSrc.includes('ui.procCover') && luaSrc.includes('ui.getProceduralCoverImage'), 'Lua must cache procedural cover bitmaps for 50fps gliding');
  assert.ok(luaSrc.includes('ui.startBookOpenAnim') && luaSrc.includes('ui.drawBookOpenOverlay') && luaSrc.includes('anim.bookOpen'), 'Lua must animate opening a book from the shelf');
  assert.ok(luaSrc.includes('replaces bookmark ribbon') && !luaSrc.includes('fillPolygon(bx, ry, bx + 6'), 'Lua shelf cover cards must use bottom reading progress bar instead of bookmark ribbon');
  assert.ok(luaSrc.includes('ui.getTypoDockTargetY') && luaSrc.includes('ui.isFooterSettingRow'), 'Lua Typography modal must auto-flip between top and bottom docks');
  assert.ok(luaSrc.includes('if readerFont then') && !luaSrc.includes('activeReadingFont'), 'Lua Typography library sample card must use readerFont');
  assert.ok(luaSrc.includes('ui.stepBookSearch') && luaSrc.includes('ui.promptLibrarySearch'), 'Lua must support chunked in-book search and library filter search');
  assert.ok(luaSrc.includes('*Extracting Cover*'), 'Lua EPUB indexer must display Extracting Cover phase');
  assert.ok(luaSrc.includes('ui.drawKeyboardOverlay()'), 'Lua Reader must draw keyboard overlay for in-book search');

  // Verify two-phase physical shelf-open (hinged cover -> open two-page spread + fluttering pages) -> Phase 2 zoom-in
  const startRect = { x: 16, y: 25, w: 68, h: 96 };
  const f0 = computeBookOpenFrame(0, startRect, 400, 240);
  const fHinge = computeBookOpenFrame(0.10, startRect, 400, 240);
  const fSpread = computeBookOpenFrame(0.45, startRect, 400, 240);
  const fZoom = computeBookOpenFrame(0.80, startRect, 400, 240);
  const f1 = computeBookOpenFrame(1, startRect, 400, 240);

  assert.equal(f0.x, 16);
  assert.equal(f0.y, 25);
  assert.equal(f0.w, 68);
  assert.equal(f0.h, 96);
  assert.equal(f0.zoomT, 0);
  assert.equal(f0.leftSpreadW, 0);
  assert.equal(f0.flutterPages.length, 0);

  // Phase 1a: Front cover still hinging open to the left, right page stays near shelf scale
  assert.ok(fHinge.frontCoverRightW > 20, 'Early Phase 1 frame should show front cover swinging open');
  assert.equal(fHinge.leftSpreadW, 0);
  assert.equal(fHinge.zoomT, 0);

  // Phase 1b: Real two-page hardcover spread right on the library shelf with fluttering pages across the spine
  assert.equal(fSpread.zoomT, 0, 'Book should remain at shelf spread scale while pages flutter in Phase 1');
  assert.ok(fSpread.x >= 80, 'Book #1 near left edge should nudge right so left cover unfolds cleanly in view');
  assert.ok(fSpread.w < 100 && fSpread.h < 130, 'Open spread on shelf should stay compact before Phase 2 zoom');
  assert.equal(fSpread.frontCoverRightW, 0, 'Front cover should have swung past 90 deg by mid-Phase 1');
  assert.ok(fSpread.leftSpreadW > 50, 'Opened left page should unfold cleanly to the left of the spine');
  assert.ok(fSpread.flutterPages.length >= 2, 'Mid-Phase 1 spread should display multiple staggered fluttering pages');
  assert.ok(fSpread.flutterPages.every((p) => p.archPx >= 2 && p.shadowW >= 2), 'Fluttering leaves should carry crisp arch and fold shadow');
  assert.ok(fSpread.foreEdgeLines >= 2, 'Stacked right fore-edge lines should be visible on the open spread');

  // Phase 2: Zooming into the right-hand reading page
  assert.ok(fZoom.zoomT > 0.4 && fZoom.zoomT < 0.9, 'Phase 2 should smoothly interpolate zoom toward full screen');
  assert.ok(fZoom.w > 200 && fZoom.w < 400, 'Right page should expand smoothly toward 400px during zoom');

  // Landing at t = 1: Right page fills 400x240 seamlessly
  assert.equal(f1.x, 0);
  assert.equal(f1.y, 0);
  assert.equal(f1.w, 400);
  assert.equal(f1.h, 240);
  assert.equal(f1.zoomT, 1);
  assert.equal(f1.frontCoverRightW, 0);
  assert.equal(f1.flutterPages.length, 0);
  assert.equal(f1.foreEdgeLines, 0);
  assert.ok(luaSrc.includes('leafStarts = { 0.22, 0.32, 0.42 }') && luaSrc.includes('leftW'), 'Lua book-open overlay must render 2-phase hinged spread, 3 fluttering spine leaves, and Phase 2 zoom');
});

test('11x11 pixel-art Playdate button sprites, control prompt tokenizer, and Lua rich sprite parity', () => {
  const glyphIds = Object.keys(BUTTON_GLYPH_BITMAPS) as ButtonGlyphId[];
  assert.deepEqual(
    glyphIds.sort(),
    ['A', 'B', 'CRANK', 'DOWN', 'LEFT', 'LR', 'MENU', 'RIGHT', 'UD', 'UP'],
    'All 10 Playdate hardware button sprites must be defined'
  );

  for (const id of glyphIds) {
    const rows = BUTTON_GLYPH_BITMAPS[id];
    assert.equal(rows.length, BUTTON_GLYPH_SIZE, `Glyph ${id} must have ${BUTTON_GLYPH_SIZE} rows`);
    for (const row of rows) {
      assert.equal(row.length, BUTTON_GLYPH_SIZE, `Glyph ${id} rows must be ${BUTTON_GLYPH_SIZE}px wide`);
      assert.match(row, /^[#.]+$/, `Glyph ${id} rows must contain only '#' and '.'`);
    }
    const rects = compileGlyphRects(id);
    assert.ok(rects.length >= 6, `Glyph ${id} must compile into crisp 1-bit pixel rects`);
  }

  const shelfSegs = parseControlPromptTokens('[A] Open · [L/R] Books · [U/D] Shelves');
  assert.deepEqual(
    shelfSegs.filter((s) => s.kind === 'glyph').map((s) => s.glyph),
    ['A', 'LR', 'UD']
  );

  const compoundSegs = parseControlPromptTokens('[A/B] or [Right] Close · [U/D / Crank] Scroll · [Menu]');
  assert.deepEqual(
    compoundSegs.filter((s) => s.kind === 'glyph').map((s) => s.glyph),
    ['A', 'B', 'RIGHT', 'UD', 'CRANK', 'MENU']
  );

  assert.equal(FOLIO_MARK_BITMAP.length, FOLIO_MARK_H, 'Folio open-book mark must be 9px tall');
  for (const row of FOLIO_MARK_BITMAP) {
    assert.equal(row.length, FOLIO_MARK_W, 'Folio open-book mark rows must be 11px wide');
    assert.match(row, /^[#.]+$/);
  }
  assert.ok(compileFolioMarkRects().length >= 8, 'Folio open-book mark must compile into crisp 1-bit pixel rects');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('ui.btnSpritePatterns') && luaSrc.includes('function ui.getButtonSprite'), 'Lua must build cached 11x11 1-bit button sprites');
  assert.ok(luaSrc.includes('ui.folioMarkPattern') && luaSrc.includes('function ui.drawFolioColophon'), 'Lua must render subtle 1-bit Folio open-book colophon');
  assert.ok(luaSrc.includes('function ui.drawRichText') && luaSrc.includes('function ui.drawRichTextWrapped'), 'Lua must render inline button sprites in single-line and wrapped UI prompts');
  assert.ok(!/gfx\.drawText(?:Aligned)?\([^)\n]*"[^"\n]*\[(?:A|B|U\/D|L\/R|Left|Right|Up|Down)\]/.test(luaSrc), 'Lua UI prompts must route bracketed hardware button tokens through ui.drawRichText');
});

test('Library Pause Card version reads dynamically from source/pdxinfo and stays synced with package.json', () => {
  assert.equal(parsePdxInfoVersion('name=Folio\nversion=1.2.3\nbuildNumber=40\n'), '1.2.3');
  assert.equal(parsePdxInfoVersion('name=Folio\n'), null);
  assert.equal(formatVersionLabel('1.1.0'), 'v1.1.0');
  assert.equal(formatVersionLabel('v1.1.0'), 'v1.1.0');
  assert.equal(formatVersionLabel(''), '');

  const pdxinfoRaw = fs.readFileSync(path.resolve(process.cwd(), 'source/pdxinfo'), 'utf-8');
  const pdxVer = parsePdxInfoVersion(pdxinfoRaw);
  const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as {
    version: string;
  };
  assert.ok(pdxVer, 'source/pdxinfo must declare a non-empty version');
  assert.equal(pkg.version, pdxVer, 'package.json version must stay synced with source/pdxinfo');

  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(
    luaSrc.includes('local appVer = pd.metadata and pd.metadata.version'),
    'Lua Library Pause Card must read version dynamically from pd.metadata.version (pdxinfo)'
  );
  assert.ok(
    luaSrc.includes('gfx.drawTextAligned("v" .. tostring(appVer), 182, verY, kTextAlignment.right)'),
    'Lua Library Pause Card must right-align the version number beside the Folio colophon'
  );
});

test('Playdate Home Screen pause safety and end-to-end shelf cover loading invariants', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  const cSrc = fs.readFileSync(path.resolve(process.cwd(), 'c_src/epub_bridge.c'), 'utf-8');

  // Home Screen pause card must never reference non-existent global masterBooks
  assert.ok(!/\bmasterBooks\b/.test(luaSrc), 'source/main.lua must never reference nil global masterBooks');
  assert.ok(
    luaSrc.includes('if masterLibrary then') &&
      luaSrc.includes('calibre.isBookVisible(masterLibrary[i])'),
    'Library Pause Card must safely count visible books in masterLibrary'
  );

  // Playdate Lua SDK: pd.file.open(path, pd.file.kFileRead) ONLY reads .pdx bundle and returns nil for Data/ files!
  assert.ok(
    !/pd\.file\.open\([^)\n]+,\s*pd\.file\.kFileRead\s*\)/.test(luaSrc),
    'source/main.lua must omit mode (not pass bare pd.file.kFileRead) so Data/ cache and sideloaded books open cleanly'
  );

  // Automatic background shelf cover extraction & sentinel caching
  assert.ok(luaSrc.includes('function ui.probePdbCoverHeader('), 'Lua must support fast header-only PDB cover probing');
  assert.ok(luaSrc.includes('function ui.extractCoverForBook('), 'Lua must extract covers from PDBs, Calibre sibling images, and EPUBs');
  assert.ok(luaSrc.includes('function ui.stepShelfCoverScan('), 'Lua must step shelf cover extraction on idle Library frames');
  assert.ok(luaSrc.includes('ui.stepShelfCoverScan(now)'), 'pd.update must invoke ui.stepShelfCoverScan on idle Library frames');
  assert.ok(luaSrc.includes('function ui.writeEmptyCoverSentinel('), 'Lua must write empty cover sentinels so coverless books are not re-scanned');

  // Upgraded C 5-tier cover discovery, 1-channel low-RAM JPEG/PNG decoding, and standalone Lua exports
  assert.ok(cSrc.includes('find_epub_cover_href'), 'C bridge must implement 5-tier find_epub_cover_href');
  assert.ok(cSrc.includes('extract_cover_img_from_xhtml'), 'C bridge must extract cover images from wrapper XHTML/SVG pages');
  assert.ok(cSrc.includes('inspect_jpeg_cover_layout'), 'C bridge must inspect JPEG SOF markers for safe Playdate RAM caps');
  assert.ok(cSrc.includes('int req_comp = (img_comp == 2 || img_comp == 4) ? 2 : 1;'), 'C cover decoder must use 1-channel grayscale for opaque covers');
  assert.ok(cSrc.includes('folio_c.extractEpubCover'), 'C bridge must export folio_c.extractEpubCover');
  assert.ok(cSrc.includes('folio_c.encodeCoverFile'), 'C bridge must export folio_c.encodeCoverFile');

  // Every anim.<field> access in source/main.lua must reference a real key declared on anim = { ... }
  const animBlock = luaSrc.match(/\banim\s*=\s*\{([\s\S]*?)\n\s*\}/);
  assert.ok(animBlock, 'source/main.lua must define anim = { ... }');
  const declaredAnimFields = new Set(
    Array.from(animBlock[1].matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm), (m) => m[1])
  );
  for (const m of luaSrc.matchAll(/\banim\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    assert.ok(
      declaredAnimFields.has(m[1]),
      `Undeclared anim field 'anim.${m[1]}' referenced in source/main.lua`
    );
  }

  // Unified library row rebuilds & tab switching keep per-tab selection intact cleanly
  assert.ok(
    luaSrc.includes('function ui.rebuildUnifiedLibraryRows()') &&
      luaSrc.includes('function ui.selectUnifiedTab(tabId)') &&
      luaSrc.includes('ui.rebuildUnifiedLibraryRows()'),
    'Unified library must rebuild rows via ui.rebuildUnifiedLibraryRows and switch tabs via ui.selectUnifiedTab'
  );

  // Typography dock must match Web Simulator 2-row horizontal layout with pixel-art arrows and safe vertical clearance
  assert.ok(luaSrc.includes('function ui.drawTypoArrowBox('), 'Lua must draw 1-bit pixel-art arrow boxes instead of unsupported Unicode triangles');
  assert.ok(
    luaSrc.includes('"Previewing footer"') &&
      luaSrc.includes('"Live page preview"') &&
      luaSrc.includes('"[U/D] Option · [L/R] Change · [B] Done"'),
    'Lua Typography dock must mirror the Web Simulator 2-row status & control prompt layout'
  );
  assert.ok(
    luaSrc.includes('barY + 35') && !luaSrc.includes('barY + 43'),
    'Lua Typography dock bottom row must sit at barY + 35 so 17px uiMetaFont never clips the bottom border'
  );

  // Every non-ASCII glyph used in Lua code lines must exist in Folio-UI-Meta.fnt (prevents missing-glyph ? diamonds)
  const metaFnt = fs.readFileSync(path.resolve(process.cwd(), 'source/fonts/folio/Folio-UI-Meta.fnt'), 'utf-8');
  const supportedMetaGlyphs = new Set<string>();
  for (const line of metaFnt.split('\n')) {
    const tabIdx = line.indexOf('\t');
    if (tabIdx > 0) {
      const ch = line.slice(0, tabIdx);
      if (ch === 'space') supportedMetaGlyphs.add(' ');
      else if ([...ch].length === 1) supportedMetaGlyphs.add(ch);
    }
  }
  const luaLines = luaSrc.split('\n');
  for (let i = 0; i < luaLines.length; i++) {
    const trimmed = luaLines[i].trimStart();
    if (trimmed.startsWith('--')) continue;
    const codePart = luaLines[i].split('--')[0];
    for (const ch of codePart) {
      if ((ch.codePointAt(0) ?? 0) > 127) {
        assert.ok(
          supportedMetaGlyphs.has(ch),
          `Unsupported non-ASCII glyph '${ch}' (U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}) on source/main.lua:${i + 1}`
        );
      }
    }
  }
});

test('Built-in books ship with embedded 68x96 1-bit covers and support Hide Built-in Books across Playdate & Web', () => {
  // 1. Every bundled Web book has isBuiltIn=true and a valid decodable 68x96 1-bit cover
  const fullLib = buildMasterLibrary([], false);
  assert.equal(fullLib.length, 7);
  for (const book of fullLib) {
    assert.equal(book.isBuiltIn, true, `Bundled book '${book.name}' must be flagged isBuiltIn`);
    assert.ok(book.cover && book.cover.w === 68 && book.cover.h === 96 && book.cover.b.length > 50, `Bundled book '${book.name}' must ship with a 68x96 1-bit cover`);
    const decoded = decodePdbImageTo1Bit(book.cover!);
    assert.ok(decoded && decoded.length === Math.ceil(68 / 8) * 96, `Cover for '${book.name}' must zlib-decode cleanly`);
  }

  // 2. buildMasterLibrary(..., true) hides all built-in books while keeping custom books
  assert.equal(buildMasterLibrary([], true).length, 0);
  const customOnly = buildMasterLibrary(
    [
      {
        name: 'My Custom Novel',
        filename: 'My Custom Novel.epub',
        ext: '.epub',
        path: '',
        isPDB: false,
      },
    ],
    true
  );
  assert.deepEqual(
    customOnly.map((b) => b.name),
    ['My Custom Novel']
  );

  // 3. Every bundled Playdate .pdb in source/books/ embeds a decodable 68x96 1-bit cover in its JSON header
  const sourceBooksDir = path.resolve(process.cwd(), 'source/books');
  const pdbFiles = fs.readdirSync(sourceBooksDir).filter((f) => f.endsWith('.pdb'));
  assert.equal(pdbFiles.length, 7);
  for (const file of pdbFiles) {
    const raw = fs.readFileSync(path.join(sourceBooksDir, file), 'utf-8');
    const parsed = parseBookContent(raw, true);
    assert.ok(parsed.cover && parsed.cover.w === 68 && parsed.cover.h === 96, `Playdate built-in '${file}' must embed a 68x96 cover`);
    const decoded = decodePdbImageTo1Bit(parsed.cover!);
    assert.ok(decoded && decoded.length === Math.ceil(68 / 8) * 96, `Playdate cover in '${file}' must decode cleanly`);
  }

  // 4. Every bundled Playdate .pdb also ships a native 68x96 1-bit PNG in source/images/covers/ (instant .pdi via pdc)
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  const builtinCoverMatches = Array.from(
    luaSrc.matchAll(/\["([^"]+\.pdb)"\]\s*=\s*"(images\/covers\/[a-z0-9_]+)"/g)
  );
  assert.equal(builtinCoverMatches.length, 7, 'calibre.builtinCovers must map all 7 built-in Playdate books');
  for (const [, normName, assetPath] of builtinCoverMatches) {
    const pngPath = path.resolve(process.cwd(), 'source', `${assetPath}.png`);
    assert.ok(fs.existsSync(pngPath), `Missing native Playdate cover PNG for '${normName}': ${pngPath}`);
    const pngBytes = fs.readFileSync(pngPath);
    assert.equal(pngBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${assetPath}.png must be a valid PNG`);
    const pngW = pngBytes.readUInt32BE(16);
    const pngH = pngBytes.readUInt32BE(20);
    const bitDepth = pngBytes[24];
    const colorType = pngBytes[25];
    assert.equal(pngW, 68, `${assetPath}.png width must be 68`);
    assert.equal(pngH, 96, `${assetPath}.png height must be 96`);
    assert.equal(bitDepth, 1, `${assetPath}.png must be 1-bit for Playdate pdc`);
    assert.equal(colorType, 0, `${assetPath}.png must be grayscale color type 0`);
  }

  // 5. Playdate Lua wires native cover loading, hideBuiltIn, stale sentinel refresh, Book Options & Settings toggle, and empty-shelf recovery
  assert.ok(luaSrc.includes('hideBuiltIn = false'), 'Lua state must declare hideBuiltIn preference');
  assert.ok(luaSrc.includes('calibre.builtinCovers') && luaSrc.includes('function calibre.getBuiltinCoverAsset('), 'Lua must map native bundled cover assets for built-in books');
  assert.ok(luaSrc.includes('local img = gfx.image.new(builtinAsset)'), 'ui.getCoverImage must load native bundled Playdate cover bitmaps directly');
  assert.ok(luaSrc.includes('function ui.needsCoverScan('), 'Lua must detect and refresh stale empty cover sentinels when a .pdb changes');
  assert.ok(luaSrc.includes('function calibre.isBookVisible('), 'Lua must filter built-in books when hidden');
  assert.ok(luaSrc.includes('"Built-in Books"') && luaSrc.includes('kind = "toggleBuiltIn"'), 'Lua must expose Built-in Books toggle in Display bar and Book Options');
  assert.ok(luaSrc.includes('Built-in books hidden'), 'Lua must offer clear empty-library recovery when built-in books are hidden');
});

test('Project Gutenberg Storefront (1.1.6-a3) validates hosts/filenames/catalog parsing and wires Playdate SCENE_STORE safely', () => {
  // 1. Pure TypeScript Storefront helpers
  assert.equal(GUTENBERG_STORE_TABS.length, 6);
  assert.equal(GUTENBERG_STORE_TABS[0].id, 'popular');
  assert.equal(GUTENBERG_STORE_TABS[5].isSearch, true);

  assert.equal(isAllowedGutenbergHost('gutendex.com'), true);
  assert.equal(isAllowedGutenbergHost('www.gutenberg.org'), true);
  assert.equal(isAllowedGutenbergHost('cdn.gutenberg.org'), true);
  assert.equal(isAllowedGutenbergHost('evil.example.com'), false);
  assert.equal(isAllowedGutenbergHost('gutendex.com.evil.org'), false);

  assert.equal(formatGutenbergAuthor('Shelley, Mary Wollstonecraft'), 'Mary Wollstonecraft Shelley');
  assert.equal(formatGutenbergAuthor('Austen, Jane'), 'Jane Austen');
  assert.equal(formatGutenbergAuthor(''), 'Unknown Author');

  assert.equal(formatGutenbergCount(842), '842');
  assert.equal(formatGutenbergCount(12600), '12.6k');
  assert.equal(formatGutenbergCount(134200), '134k');

  const safeFile = buildGutenbergFilename('../Frankenstein: Or, The Modern Prometheus?', 'Mary Shelley', 84);
  assert.ok(safeFile.startsWith('books/') && safeFile.endsWith('.epub'), 'Filename must stay inside books/*.epub');
  assert.ok(!safeFile.includes('..') && !safeFile.includes(':') && !safeFile.includes('?'), 'Filename must strip traversal and illegal FAT32 characters');

  assert.equal(parseGutendexPath('https://www.gutenberg.org/ebooks/search.opds/?sort_order=downloads&amp;start_index=26'), '/ebooks/search.opds/?sort_order=downloads&start_index=26');
  assert.equal(parseGutendexPath('https://evil.example.com/books/?page=2'), null);
  assert.ok(buildGutenbergSearchPath('moby dick').includes('/ebooks/search.opds/?query=l.en+moby%20dick'));
  assert.equal(unescapeXmlText('Pride &amp; Prejudice&#39;s\r\n  Tale'), "Pride & Prejudice's Tale");

  const opdsSample = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <link rel="previous" type="application/atom+xml;profile=opds-catalog" href="/ebooks/search.opds/?query=l.en&amp;sort_order=downloads"/>
    <link rel="next" type="application/atom+xml;profile=opds-catalog" href="/ebooks/search.opds/?query=l.en&amp;sort_order=downloads&amp;start_index=26"/>
    <entry>
      <id>https://www.gutenberg.org/ebooks/1342.opds</id>
      <title>Pride &amp; Prejudice</title>
      <content type="text">Jane Austen</content>
    </entry>
    <entry>
      <id>https://www.gutenberg.org/ebooks/18637.opds</id>
      <title>The Constitution of the United States</title>
      <content type="text">73678 downloads</content>
    </entry>
  </feed>`;
  const opdsCatalog = parseGutenbergOpdsXml(opdsSample, 'Fiction');
  assert.ok(opdsCatalog, 'Valid Project Gutenberg OPDS XML must parse');
  assert.equal(opdsCatalog.items.length, 2);
  assert.equal(opdsCatalog.prevPath, '/ebooks/search.opds/?query=l.en&sort_order=downloads');
  assert.equal(opdsCatalog.nextPath, '/ebooks/search.opds/?query=l.en&sort_order=downloads&start_index=26');
  assert.equal(opdsCatalog.items[0].title, 'Pride & Prejudice');
  assert.equal(opdsCatalog.items[0].author, 'Jane Austen');
  assert.deepEqual(opdsCatalog.items[0].tags, ['Fiction']);
  assert.equal(opdsCatalog.items[0].epubUrl, 'https://www.gutenberg.org/cache/epub/1342/pg1342-images.epub');
  assert.equal(opdsCatalog.items[1].author, 'Project Gutenberg');
  assert.equal(opdsCatalog.items[1].downloads, 73678);

  const catalog = parseGutendexCatalogResponse({
    count: 2,
    next: 'https://gutendex.com/books/?languages=en&page=2',
    previous: null,
    results: [
      {
        id: 84,
        title: 'Frankenstein;\nOr, The Modern Prometheus',
        authors: [{ name: 'Shelley, Mary Wollstonecraft' }],
        languages: ['en'],
        bookshelves: ['Browsing: Science-Fiction & Fantasy', 'Gothic Fiction -- Classics'],
        download_count: 98500,
        formats: { 'application/epub+zip': 'https://www.gutenberg.org/ebooks/84.epub3.images' },
      },
      {
        id: 1342,
        title: 'Pride and Prejudice',
        authors: [{ name: 'Austen, Jane' }],
        languages: ['en'],
        subjects: ['Courtship -- Fiction'],
        download_count: 72100,
        formats: {},
      },
    ],
  });
  assert.ok(catalog, 'Fallback Gutendex JSON parser must still parse cleanly');
  assert.equal(catalog.items.length, 2);
  assert.equal(catalog.items[0].author, 'Mary Wollstonecraft Shelley');
  assert.equal(catalog.items[1].epubUrl, 'https://www.gutenberg.org/cache/epub/1342/pg1342-images.epub');

  // 2. Playdate Lua SCENE_STORE architecture, fast OPDS feed, bold tab sizing, British English & safety invariants
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.match(luaSrc, /local SCENE_STORE <const>\s*=\s*4/, 'Lua must define full-screen SCENE_STORE');
  assert.ok(!luaSrc.includes('MODAL_NETTEST') && !luaSrc.includes('ui.netTest'), 'Legacy alpha MODAL_NETTEST must be replaced by SCENE_STORE');
  assert.ok(luaSrc.includes('kind = "store", label = "Gutenberg Store"'), 'Book Options must expose Gutenberg Store');
  assert.ok(luaSrc.includes('isStore = true') && luaSrc.includes('label = "Stores & Sync"'), 'Library Home Screen must expose the fixed-design Stores & Sync shelf row');
  assert.ok(luaSrc.includes('/ebooks/search.opds/?query=l.en&sort_order=downloads'), 'Lua store must use fast native Project Gutenberg OPDS catalogue');
  assert.ok(luaSrc.includes('function ui.storeParseCatalogOpds('), 'Lua store must parse OPDS XML feeds');
  assert.ok(luaSrc.includes('local textW = gfx.getTextSize(lbl)'), 'Store tabs must measure active bold text width via gfx.getTextSize(lbl) to prevent clipping');
  assert.ok(luaSrc.includes('Receiving catalogue...') && luaSrc.includes('*Finalising Book*'), 'Playdate UI copy must use British English spelling');
  assert.ok(luaSrc.includes('function ui.netHasApi()'), 'Storefront must feature-gate Playdate OS 2.7+ HTTP API');
  assert.ok(luaSrc.includes('function ui.netIsAllowedHost('), 'Storefront must enforce host allowlist for Project Gutenberg');
  assert.ok(luaSrc.includes('function ui.storeBuildFilename('), 'Storefront must sanitize EPUB filenames inside books/');
  assert.ok(luaSrc.includes('ui.stepStore(now)'), 'pd.update must dispatch pending store HTTP requests outside input callbacks');
  assert.ok(luaSrc.includes('pd.network.setEnabled(false)'), 'Storefront must shut down Wi-Fi on exit, sleep, and terminate to preserve battery');
  assert.ok(luaSrc.includes('byte(head4, 1) == 80 and byte(head4, 2) == 75'), 'EPUB downloader must verify ZIP magic header before renaming into books/');
});

test('Large-library (119+ books) unified Split-Pane cover cache & performance optimizations are wired cleanly in Playdate Lua', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('maxItems = 24'), 'Split-pane cover and procedural cover LRU caches must be sized tightly to 24 entries for low RAM');
  assert.ok(luaSrc.includes('function ui.fitCoverToCard(') && luaSrc.includes('coverEntry.img:draw(covX + 1, covY + 1)'), 'Covers must be pre-scaled once to 82x116 so split-pane drawing uses 1:1 DMA draw without per-frame drawScaled');
  assert.ok(luaSrc.includes('function ui.stepCoverPrewarm()') && luaSrc.includes('if not ui.stepCoverPrewarm() then'), 'Idle Library frames must pre-warm focused and ±2 neighbor covers before scanning disk');
  assert.ok(luaSrc.includes('function ui.trimCoverCaches()') && luaSrc.includes('ui.trimCoverCaches()'), 'Cover caches must trim cleanly before C EPUB indexing');
  assert.ok(luaSrc.includes('if book._covPath then return book._covPath end'), 'ui.getBookCoverPath must memoize cache paths per book');
  assert.ok(luaSrc.includes('sortKey = lower(displayTitle)'), 'calibre.scanDir must precompute lowercase sort keys');
  assert.ok(luaSrc.includes('local offsets = { 0, 1, -1, 2, -2 }'), 'ui.stepCoverPrewarm and ui.stepShelfCoverScan must scan only focused and ±2 neighbor covers on demand');
  assert.ok(luaSrc.includes('ui.cover.scannedSet'), 'ui.stepShelfCoverScan must track scanned books to avoid repeated Flash rescans');

  const pdxinfoRaw = fs.readFileSync(path.resolve(process.cwd(), 'source/pdxinfo'), 'utf-8');
  assert.ok(pdxinfoRaw.includes('version=1.2.1') && pdxinfoRaw.includes('buildNumber=50'), 'source/pdxinfo must be bumped to 1.2.1 (build 50)');
});

test('Folio Storage & Book Deletion (1.1.6-a5) validates safe delete paths, formats sizes, sorts largest-first, and wires Playdate ui.MODAL_STORAGE', () => {
  // 1. Human-readable byte formatting (matches Playdate ui.formatBytes)
  assert.equal(formatStorageBytes(0), '0 B');
  assert.equal(formatStorageBytes(512), '512 B');
  assert.equal(formatStorageBytes(1536), '2 KB');
  assert.equal(formatStorageBytes(452_608), '442 KB');
  assert.equal(formatStorageBytes(1_572_864), '1.5 MB');
  assert.equal(formatStorageBytes(157_286_400), '150 MB');
  assert.equal(formatStorageBytes(-42), '0 B');

  // 2. Strict safe delete path allowlist (books/* and cache/* only, no traversal or absolute paths)
  assert.equal(isSafeStorageDeletePath('books/Frankenstein.epub'), true);
  assert.equal(isSafeStorageDeletePath('books/Sci-Fi/Dune.pdb'), true);
  assert.equal(isSafeStorageDeletePath('cache/pg84.pdb'), true);
  assert.equal(isSafeStorageDeletePath('cache/pg84.cov'), true);
  assert.equal(isSafeStorageDeletePath('../secret.txt'), false);
  assert.equal(isSafeStorageDeletePath('books/../folio_state.json'), false);
  assert.equal(isSafeStorageDeletePath('/etc/passwd'), false);
  assert.equal(isSafeStorageDeletePath('books/'), false);
  assert.equal(isSafeStorageDeletePath('cache/'), false);
  assert.equal(isSafeStorageDeletePath('folio_state.json'), false);
  assert.equal(isSafeStorageDeletePath(''), false);

  // 3. Largest-first storage breakdown summary
  const summary = computeLibraryStorageSummary(
    [
      {
        id: 'small-book',
        name: 'Small Book',
        author: 'A. Author',
        filename: 'small.pdb',
        source: 'Sample',
        isBuiltIn: false,
        customContent: 'a'.repeat(4096),
      },
      {
        id: 'big-book',
        name: 'Big Book',
        author: 'B. Author',
        filename: 'big.pdb',
        source: 'Sample',
        isBuiltIn: false,
        customContent: 'b'.repeat(250_000),
      },
      {
        id: 'moby',
        name: 'Moby Dick',
        author: 'Herman Melville',
        filename: 'Moby Dick.pdb',
        source: 'Built-in',
        isBuiltIn: true,
      },
    ],
    65_536
  );

  assert.equal(summary.bookCount, 3);
  assert.equal(summary.items[0].book.id, 'moby');
  assert.equal(summary.items[1].book.id, 'big-book');
  assert.equal(summary.items[2].book.id, 'small-book');
  assert.equal(summary.cacheBytes, 65_536);
  assert.equal(summary.totalBytes, summary.booksBytes + 65_536);

  // 4. Playdate Lua storage & deletion invariants (zero extra top-level locals, safe defaults, read-only built-ins)
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('ui.MODAL_STORAGE = 8'), 'Playdate Lua must define ui.MODAL_STORAGE = 8 on the ui table');
  assert.ok(luaSrc.includes('function ui.formatBytes('), 'Playdate Lua must define ui.formatBytes');
  assert.ok(luaSrc.includes('function ui.isSafeDeletePath('), 'Playdate Lua must enforce safe delete paths');
  assert.ok(luaSrc.includes('function ui.getBookStorageInfo('), 'Playdate Lua must measure per-book file + cache sizes');
  assert.ok(luaSrc.includes('function ui.refreshStorageStats()'), 'Playdate Lua must compute largest-first storage totals');
  assert.ok(luaSrc.includes('function ui.clearFolioCache()'), 'Playdate Lua must support clearing Folio EPUB & cover cache');
  assert.ok(luaSrc.includes('function ui.deleteBookFromStorage('), 'Playdate Lua must delete books and their cached .pdb/.cov files cleanly');
  assert.ok(luaSrc.includes('confirmChoice = 1'), 'Delete confirmation must always default to Cancel (choice 1)');
  assert.ok(luaSrc.includes('kind = "deleteBook"'), 'Book Options must include Delete Book action for removable books');
  assert.ok(luaSrc.includes('kind = "storage"'), 'Book Options must include Storage & Space action');
  assert.ok(luaSrc.includes('Built-in books are read-only.'), 'Playdate Lua must guard read-only built-in books from deletion');
});

test('Unified Hybrid Home Screen (1.1.6-a6) caps Home cover shelves, surfaces Recently Added & Stores & Sync hub, and bridges to Full List', () => {
  // 1. Large 25-book library caps Home showcase shelves to HOME_SHELF_LIMIT (8) + View All card
  const customBooks = Array.from({ length: 20 }, (_, i) => ({
    name: `Downloaded Book ${String(i + 1).padStart(2, '0')}`,
    filename: `book-${i + 1}.epub`,
    ext: '.epub' as const,
    path: '',
    isPDB: true,
    isBuiltIn: false,
    addedAt: 1000 + i * 10,
  }));
  const largeLib = buildMasterLibrary(customBooks);
  const rows = buildLibraryShelfRows(
    largeLib,
    ['Sci-Fi'],
    {
      'Downloaded Book 01': 'Sci-Fi',
      'Downloaded Book 02': 'Sci-Fi',
    },
    {
      'Downloaded Book 05': { readIndex: 500, progress: 0.3, bookmarks: [], lastReadAt: 50 },
      'Downloaded Book 12': { readIndex: 900, progress: 0.6, bookmarks: [], lastReadAt: 90 },
    },
    'az',
    ''
  );

  // Reading floats first and sorts most recently read first
  assert.equal(rows[0].label, 'Reading');
  assert.equal(rows[0].books[0].name, 'Downloaded Book 12');
  assert.equal(rows[0].books[1].name, 'Downloaded Book 05');
  assert.equal(rows[0].hasViewAll, false);

  // Recently Added surfaces newest non-built-in downloads first, capped at HOME_SHELF_LIMIT + View All
  const recentRow = rows.find((r) => r.label === 'Recently Added');
  assert.ok(recentRow, 'Recently Added shelf must appear when user/downloaded books exist');
  assert.equal(recentRow.books.length, HOME_SHELF_LIMIT);
  assert.equal(recentRow.totalCount, 20);
  assert.equal(recentRow.books[0].name, 'Downloaded Book 20', 'Newest added book must appear first');
  assert.equal(recentRow.hasViewAll, true);
  assert.equal(getShelfRowItemCount(recentRow), HOME_SHELF_LIMIT + 1);

  // All Books caps to HOME_SHELF_LIMIT covers + View All card with full totalCount
  const allRow = rows.find((r) => r.label === 'All Books');
  assert.ok(allRow);
  assert.equal(allRow.books.length, HOME_SHELF_LIMIT);
  assert.equal(allRow.totalCount, largeLib.length);
  assert.equal(allRow.hasViewAll, true);
  assert.equal(getShelfRowItemCount(allRow), HOME_SHELF_LIMIT + 1);

  // Fixed-design Stores & Sync hub row (zero Wi-Fi calls on Home)
  const hubRow = rows.find((r) => r.isStoreHub);
  assert.ok(hubRow, 'Hybrid Home must include the fixed-design Stores & Sync shelf row');
  assert.equal(hubRow.label, 'Stores & Sync');
  assert.equal(hubRow.storeCards?.length, HOME_STORE_HUB_CARDS.length);
  assert.deepEqual(
    hubRow.storeCards?.map((c) => c.id),
    ['gutenberg', 'standard-ebooks', 'calibre', 'add-catalogue', 'storage']
  );
  assert.equal(getShelfRowItemCount(hubRow), 5);

  // 2. Playdate Lua Hybrid Home Screen static invariants
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('ui.HOME_SHELF_LIMIT = 8'), 'Playdate Lua must cap Home shelves to 8 covers');
  assert.ok(luaSrc.includes('ui.storeHubCards = {}'), 'Playdate Lua must define dynamic Stores & Sync cards table');
  assert.ok(luaSrc.includes('function ui.drawViewAllCard('), 'Playdate Lua must render 1-bit View All cards');
  assert.ok(luaSrc.includes('function ui.drawStoreHubCard('), 'Playdate Lua must render 1-bit Stores & Sync cards');
  assert.ok(luaSrc.includes('function ui.openListForShelf('), 'Playdate Lua must support drilling straight from View All into Full Catalogue List');
  assert.ok(luaSrc.includes('function ui.activateStoreHubCard('), 'Playdate Lua must dispatch Stores & Sync card actions');
  assert.ok(luaSrc.includes('label = "Recently Added"'), 'Playdate Lua must build Recently Added shelf sorted by file modtime');
  assert.ok(luaSrc.includes('local offsets = { 0, 1, -1, 2, -2 }'), 'Background cover scan must only scan focused and ±2 neighbor books on demand');
});

test('Calibre Content Server OPDS integration (1.1.6-a7), full-text Stores & Sync cards, and Playdate Lua bare-global guard', () => {
  // 1. Stores & Sync cards must display full readable 2-line titles (no PG / SE / CAL / MEM codes)
  assert.deepEqual(
    HOME_STORE_HUB_CARDS.map((c) => c.cardLines),
    [
      ['Project', 'Gutenberg'],
      ['Standard', 'Ebooks'],
      ['Calibre', 'Sync'],
      ['+ Add', 'Catalogue'],
      ['Folio', 'Storage'],
    ]
  );
  const calibreCard = HOME_STORE_HUB_CARDS.find((c) => c.id === 'calibre');
  assert.ok(calibreCard && calibreCard.available === true && calibreCard.badge === 'Set Up', 'Unconfigured Calibre Sync card must be enabled with Set Up badge');
  const configuredCalibreCard = buildStoreHubCards(buildDefaultOpdsCatalogues('http://192.168.1.50:8080', '')).find((c) => c.id === 'calibre');
  assert.ok(configuredCalibreCard && configuredCalibreCard.badge === 'Wi-Fi', 'Configured Calibre Sync card must show Wi-Fi badge');

  // 2. Calibre server URL normalisation
  const lan = normalizeCalibreServerUrl('192.168.1.50:8080');
  assert.ok(lan);
  assert.equal(lan.origin, 'http://192.168.1.50:8080');
  assert.equal(lan.host, '192.168.1.50');
  assert.equal(lan.port, 8080);
  assert.equal(lan.ssl, false);
  assert.equal(lan.opdsPath, '/opds');

  const withOpds = normalizeCalibreServerUrl('http://my-mac.local:8080/opds/');
  assert.ok(withOpds);
  assert.equal(withOpds.basePath, '');
  assert.equal(withOpds.opdsPath, '/opds');

  const reverseProxy = normalizeCalibreServerUrl('https://books.example.com/calibre');
  assert.ok(reverseProxy);
  assert.equal(reverseProxy.ssl, true);
  assert.equal(reverseProxy.basePath, '/calibre');
  assert.equal(reverseProxy.opdsPath, '/calibre/opds');
  assert.equal(buildCalibreSearchPath(reverseProxy, 'jane austen'), '/calibre/opds/search/jane%20austen');

  assert.equal(normalizeCalibreServerUrl(''), null);
  assert.equal(normalizeCalibreServerUrl('ftp://192.168.1.50:21'), null);

  // 3. Strict same-host link resolution (rejects cross-host redirects)
  assert.deepEqual(resolveCalibreOpdsUrl(lan, '/opds/navcatalog/4e6577657374'), {
    path: '/opds/navcatalog/4e6577657374',
    url: 'http://192.168.1.50:8080/opds/navcatalog/4e6577657374',
  });
  assert.deepEqual(resolveCalibreOpdsUrl(lan, 'navcatalog/123', '/opds/index'), {
    path: '/opds/navcatalog/123',
    url: 'http://192.168.1.50:8080/opds/navcatalog/123',
  });
  assert.equal(resolveCalibreOpdsUrl(lan, 'https://evil.example.com/get/epub/1'), null);

  // 4. Optional HTTP Basic Auth header encoding & safe destination filenames
  assert.equal(encodeBasicAuthHeader('', ''), null);
  assert.equal(encodeBasicAuthHeader('reader', 'secret'), 'Basic cmVhZGVyOnNlY3JldA==');
  assert.equal(
    buildCalibreDestPath('Dune: Messiah?', 'Frank Herbert', '.epub', '42'),
    'books/Dune Messiah - Frank Herbert.epub'
  );

  // 5. Real Calibre Content Server OPDS 1.2 XML feed parsing (folders + books + EPUB preference + pagination)
  const sampleCalibreOpds = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <title>Calibre Library</title>
    <link rel="search" type="application/atom+xml" href="/opds/search/{searchTerms}"/>
    <link rel="previous" type="application/atom+xml" href="/opds/navcatalog/root?offset=0"/>
    <link rel="next" type="application/atom+xml" href="/opds/navcatalog/root?offset=50"/>
    <entry>
      <title>Newest</title>
      <id>calibre:newest</id>
      <content type="text">Sorted by date added</content>
      <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/opds/navcatalog/4e6577657374"/>
    </entry>
    <entry>
      <title>By Author</title>
      <id>calibre:authors</id>
      <summary>Browse library authors</summary>
      <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/opds/categorygroup/617574686f7273"/>
    </entry>
    <entry>
      <title>The Left Hand of Darkness</title>
      <id>urn:uuid:1111</id>
      <author><name>Ursula K. Le Guin</name></author>
      <summary>Sci-Fi classic on Winter.</summary>
      <link rel="http://opds-spec.org/acquisition" type="text/plain" href="/get/txt/42/Calibre_Library"/>
      <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/get/epub/42/Calibre_Library"/>
    </entry>
    <entry>
      <title>Field Notes</title>
      <id>urn:uuid:2222</id>
      <author><name>A. Explorer</name></author>
      <link rel="http://opds-spec.org/acquisition" type="text/plain" href="/get/txt/99/Calibre_Library"/>
    </entry>
  </feed>`;

  const parsed = parseCalibreOpdsXml(sampleCalibreOpds, lan, '/opds');
  assert.ok(parsed, 'Calibre OPDS XML must parse cleanly');
  assert.equal(parsed.title, 'Calibre Library');
  assert.equal(parsed.prevPath, '/opds/navcatalog/root?offset=0');
  assert.equal(parsed.nextPath, '/opds/navcatalog/root?offset=50');
  assert.equal(parsed.searchTemplate, '/opds/search/{searchTerms}');
  assert.equal(parsed.navItems.length, 2);
  assert.equal(parsed.navItems[0].title, 'Newest');
  assert.equal(parsed.navItems[0].path, '/opds/navcatalog/4e6577657374');
  assert.equal(parsed.books.length, 2);
  assert.equal(parsed.books[0].title, 'The Left Hand of Darkness');
  assert.equal(parsed.books[0].author, 'Ursula K. Le Guin');
  assert.equal(parsed.books[0].ext, '.epub', 'Must prefer EPUB over TXT when both acquisition links exist');
  assert.equal(parsed.books[0].downloadPath, '/get/epub/42/Calibre_Library');
  assert.equal(parsed.books[1].ext, '.txt', 'Must fall back cleanly to TXT when EPUB is absent');

  // 6. Playdate Lua Calibre Sync invariants & bare-global regression guard (catches global 'gmatch' nil crash!)
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(!luaSrc.includes('shortCode ='), 'Playdate Lua Stores & Sync cards must use full-text cardLines instead of cryptic shortCode');
  assert.ok(luaSrc.includes('cardLines = { "Project", "Gutenberg" }') && luaSrc.includes('cardLines = { "+ Add", "Catalogue" }'), 'Playdate Lua must define full-text 2-line titles on Stores & Sync cards');
  assert.ok(luaSrc.includes('function ui.openCalibre('), 'Playdate Lua must implement ui.openCalibre');
  assert.ok(luaSrc.includes('function ui.calibreParseOpds('), 'Playdate Lua must implement OPDS parser for Calibre');
  assert.ok(luaSrc.includes('function ui.storeIsAllowedHost('), 'Playdate Lua must strictly lock Calibre requests to configured host');
  assert.ok(luaSrc.includes('function ui.netBase64('), 'Playdate Lua must support optional HTTP Basic Auth via Base64');
  assert.ok(luaSrc.includes('calibreUrl = ""'), 'Playdate Lua must persist state.calibreUrl');

  // Guard against un-aliased standard Lua library globals (e.g. bare gmatch/upper/char/concat/sort)
  const luaLines = luaSrc.split('\n');
  const forbiddenBareGlobals = /(?:^|[^.:_a-zA-Z0-9])(gmatch|upper|char|rep|reverse|concat|sort|sqrt|sin|cos)\s*\(/;
  for (let i = 0; i < luaLines.length; i++) {
    const codePart = luaLines[i].split('--')[0];
    const m = codePart.match(forbiddenBareGlobals);
    assert.equal(
      m,
      null,
      `Bare Lua stdlib call '${m?.[1]}' on source/main.lua:${i + 1} — must use string.*/table.*/math.* prefix`
    );
  }
});

test('Stores & Sync tab parity in Compact List view (1.1.6-a8) across Web Simulator and Playdate Lua', () => {
  // 1. Default tab order with no custom folders: Reading -> All Books -> Stores & Sync -> + Folder
  const baseTabs = buildListTabs([]);
  assert.deepEqual(
    baseTabs.map((t) => ({ idx: t.idx, label: t.label })),
    [
      { idx: TAB_READING, label: 'Reading' },
      { idx: TAB_ALL_BOOKS, label: 'All Books' },
      { idx: TAB_STORES_HUB, label: 'Stores & Sync' },
      { idx: 1, label: '+ Folder' },
    ]
  );

  // 2. Custom folders sit before Stores & Sync; + Folder disappears at MAX_CUSTOM_FOLDERS
  const withFolders = buildListTabs(['Sci-Fi', 'History']);
  assert.deepEqual(
    withFolders.map((t) => t.label),
    ['Reading', 'All Books', 'Sci-Fi', 'History', 'Stores & Sync', '+ Folder']
  );

  const fullFolders = buildListTabs(['A', 'B', 'C', 'D', 'E']);
  assert.equal(fullFolders.length, 8);
  assert.equal(fullFolders[fullFolders.length - 1].idx, TAB_STORES_HUB);
  assert.equal(fullFolders[fullFolders.length - 1].label, 'Stores & Sync');

  // 3. Left/Right tab stepping traverses custom folders -> Stores & Sync -> + Folder seamlessly
  assert.equal(stepListTabIndex(TAB_READING, -1, ['Sci-Fi']), TAB_READING);
  assert.equal(stepListTabIndex(TAB_READING, 1, ['Sci-Fi']), TAB_ALL_BOOKS);
  assert.equal(stepListTabIndex(TAB_ALL_BOOKS, 1, ['Sci-Fi']), 1);
  assert.equal(stepListTabIndex(1, 1, ['Sci-Fi']), TAB_STORES_HUB);
  assert.equal(stepListTabIndex(TAB_STORES_HUB, 1, ['Sci-Fi']), 2);
  assert.equal(stepListTabIndex(2, 1, ['Sci-Fi']), 2);
  assert.equal(stepListTabIndex(2, -1, ['Sci-Fi']), TAB_STORES_HUB);
  assert.equal(stepListTabIndex(TAB_STORES_HUB, -1, ['Sci-Fi']), 1);

  // 4. Playdate Lua Compact List parity invariants
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(
    luaSrc.includes('insert(tabs, { idx = ui.TAB_STORES_HUB, label = "Stores & Sync" })'),
    'Playdate computeTabLayout must include the Stores & Sync tab'
  );
  assert.ok(
    luaSrc.includes('function ui.stepListTab(delta)'),
    'Playdate list view must step left/right through ordered tabs via ui.stepListTab'
  );
  assert.ok(
    luaSrc.includes('if focused.kind == "store-card" and focused.card then') &&
      luaSrc.includes('local cards = ui.storeHubCards or {}'),
    'Playdate unified Get Books tab must render and dispatch Stores & Sync service rows'
  );
  assert.ok(
    luaSrc.includes('ui.stepUnifiedTab(-1)') && luaSrc.includes('ui.stepUnifiedTab(1)'),
    'Playdate left/right buttons in Library must switch unified tabs via ui.stepUnifiedTab'
  );
});

test('Customisable OPDS catalogues with presets & auth + expanded interactive Setup Wizard (1.1.6-a9)', () => {
  // 1. Built-in presets include Standard Ebooks public feed, Standard Ebooks Patrons, Calibre, Gutenberg OPDS, and Custom
  assert.deepEqual(
    OPDS_CATALOGUE_PRESETS.map((p) => p.id),
    ['standard-ebooks-public', 'standard-ebooks-patrons', 'calibre', 'gutenberg-opds', 'custom']
  );

  // 2. Explicit OPDS / Atom feed URLs are preserved verbatim (never mangled with /opds)
  const sePublic = normalizeCalibreServerUrl('https://standardebooks.org/feeds/atom/new-releases');
  assert.ok(sePublic);
  assert.equal(sePublic.ssl, true);
  assert.equal(sePublic.host, 'standardebooks.org');
  assert.equal(sePublic.opdsPath, '/feeds/atom/new-releases');

  const sePatrons = normalizeCalibreServerUrl('https://standardebooks.org/feeds/opds');
  assert.ok(sePatrons);
  assert.equal(sePatrons.opdsPath, '/feeds/opds');

  const pgOpds = normalizeCalibreServerUrl('https://www.gutenberg.org/ebooks/search.opds/');
  assert.ok(pgOpds);
  assert.equal(pgOpds.opdsPath, '/ebooks/search.opds/');

  // 3. Atom rel="enclosure" parsing (Standard Ebooks public feed) prefers compatible .epub over _advanced.epub / .kepub.epub
  const seAtomXml = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <title>Standard Ebooks - New Releases</title>
    <entry>
      <id>https://standardebooks.org/ebooks/jane-austen/persuasion</id>
      <title>Persuasion</title>
      <author><name>Jane Austen</name></author>
      <summary>Anne Elliot's quiet second chance at love.</summary>
      <link rel="enclosure" type="application/epub+zip" href="https://standardebooks.org/ebooks/jane-austen/persuasion/downloads/jane-austen_persuasion_advanced.epub"/>
      <link rel="enclosure" type="application/epub+zip" href="https://standardebooks.org/ebooks/jane-austen/persuasion/downloads/jane-austen_persuasion.epub"/>
      <link rel="enclosure" type="application/epub+zip" href="https://standardebooks.org/ebooks/jane-austen/persuasion/downloads/jane-austen_persuasion.kepub.epub"/>
    </entry>
  </feed>`;
  const parsedSe = parseCalibreOpdsXml(seAtomXml, sePublic, '/feeds/atom/new-releases');
  assert.ok(parsedSe);
  assert.equal(parsedSe.books.length, 1);
  assert.equal(parsedSe.books[0].title, 'Persuasion');
  assert.equal(parsedSe.books[0].author, 'Jane Austen');
  assert.equal(
    parsedSe.books[0].downloadPath,
    '/ebooks/jane-austen/persuasion/downloads/jane-austen_persuasion.epub',
    'Must prefer compatible .epub over _advanced.epub and .kepub.epub'
  );

  // 4. Dynamic Stores & Sync cards grow when custom OPDS catalogues are added
  const customCats = [
    ...buildDefaultOpdsCatalogues('http://192.168.1.50:8080', 'reader'),
    {
      id: 'kavita-home',
      name: 'Kavita Home',
      url: 'https://kavita.example.com/api/opds/abc123.xml',
      username: 'joe',
      presetId: 'custom' as const,
    },
  ];
  const cards = buildStoreHubCards(customCats);
  assert.deepEqual(
    cards.map((c) => c.id),
    ['gutenberg', 'standard-ebooks', 'calibre', 'kavita-home', 'add-catalogue', 'storage']
  );
  assert.deepEqual(splitCatalogueCardLines('Kavita Home'), ['Kavita', 'Home']);
  assert.equal(cards[3].iconKind, 'opds');
  assert.equal(cards[4].iconKind, 'add');

  // 5. Interactive Setup Wizard defines 4 typography presets + 4 book sources across 6 steps
  assert.equal(WIZARD_TYPOGRAPHY_PRESETS.length, 4);
  assert.equal(WIZARD_BOOK_SOURCES.length, 4);
  assert.equal(TUTORIAL_STEPS[1].interactiveKind, 'typography');
  assert.equal(TUTORIAL_STEPS[2].interactiveKind, 'book-source');
  assert.equal(TUTORIAL_STEPS[5].interactiveKind, 'summary');
  for (const preset of WIZARD_TYPOGRAPHY_PRESETS) {
    assert.ok(preset.sample.length > 20);
    assert.ok(preset.summary.length > 5);
  }

  // 6. Playdate Lua static invariants for customisable OPDS catalogues & Setup Wizard
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('ui.opdsPresets = {'), 'Playdate Lua must define built-in OPDS catalogue presets');
  assert.ok(luaSrc.includes('function ui.refreshStoreHubCards()'), 'Playdate Lua must dynamically rebuild Stores & Sync cards');
  assert.ok(luaSrc.includes('function ui.applyOpdsPreset('), 'Playdate Lua must support applying or adding OPDS presets');
  assert.ok(luaSrc.includes('function ui.removeActiveOpdsCatalogue()'), 'Playdate Lua must support removing custom OPDS catalogues');
  assert.ok(luaSrc.includes('ui.wizard = {'), 'Playdate Lua must define interactive Setup Wizard state & presets');
  assert.ok(luaSrc.includes('function ui.applyWizardTypography('), 'Playdate Lua must apply live typography presets during Setup Wizard');
  assert.ok(luaSrc.includes('function ui.finishTutorial(launchChoice)'), 'Playdate Lua must launch the chosen book source on Setup Wizard finish');
});

test('Cleanup pass: UI consistency, responsiveness, and bug/perf regression guards (1.1.6-a10)', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
  const consoleSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PlaydateConsole.tsx'), 'utf-8');
  const calibreSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CalibreSyncScreen.tsx'), 'utf-8');
  const modalsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/ScreenModals.tsx'), 'utf-8');
  const workbenchSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/WorkbenchPanel.tsx'), 'utf-8');

  // 1. Playdate Lua Hold-A guard must prevent Book Options opening on Stores & Sync, View All, or open modals
  assert.ok(
    luaSrc.includes('activeModal == MODAL_NONE and isHoldingA and not aHoldTriggered'),
    'Playdate Hold-A check must require activeModal == MODAL_NONE'
  );
  assert.ok(
    luaSrc.includes('if ui.lib.focusZone == "list" and ui.getFocusedLibraryBook() ~= nil then'),
    'Playdate Hold-A must guard against header focus, store rows, shelf rows, and non-book entries'
  );

  // 2. Playdate Lua & Web consistent naming (Setup Wizard + generic OPDS copy + British English)
  assert.ok(!luaSrc.includes('"Folio Tutorial"'), 'Playdate Book Options must use Setup Wizard');
  assert.ok(!modalsSrc.includes("'Folio Tutorial'"), 'Web Book Options must use Setup Wizard');
  assert.ok(!luaSrc.includes('*Search Calibre Library*'), 'Playdate OPDS search empty state must use active catalogue name');
  assert.ok(!luaSrc.includes('"Calibre OPDS section"'), 'Playdate OPDS nav subtitle fallback must be generic OPDS');
  assert.ok(luaSrc.includes('"[U/D] Presets · [A] Add Catalogue · [B] Library"'), 'Playdate Presets footer must reflect presetAddMode');
  assert.ok(workbenchSrc.includes('Crank Behaviour') && !workbenchSrc.includes('Crank Behavior'), 'Workbench must use British English Crank Behaviour');

  // 3. Web performance & responsiveness invariants
  assert.ok(appSrc.includes("window.addEventListener('pagehide', flush)"), 'App must debounce localStorage saves with pagehide flush');
  assert.ok(appSrc.includes('if (e.metaKey || e.ctrlKey || e.altKey) return;'), 'Keyboard shortcuts must ignore Ctrl/Cmd/Alt combinations');
  assert.ok(consoleSrc.includes("{ passive: false }"), 'PlaydateConsole wheel listener must be non-passive for smooth cranking');
  assert.ok(consoleSrc.includes('data-testid="mobile-crank-dock"'), 'PlaydateConsole must expose compact crank strip on narrow/mobile screens');
  assert.ok(calibreSrc.includes('skipNextEffectLoadRef'), 'CalibreSyncScreen must avoid duplicate OPDS fetch on Connect/Preset switch');
  assert.ok(calibreSrc.includes('handleActionsRef'), 'CalibreSyncScreen imperative handle must avoid stale closures');
});

test('Pre-beta battery, efficiency, and OPDS copy polish pass (1.1.6-a11)', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  const opdsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/calibreOpds.ts'), 'utf-8');

  // 1. Wi-Fi idle timeout & lock-screen teardown
  assert.ok(luaSrc.includes('WIFI_IDLE_OFF_MS <const>   = 35000'), 'Playdate governor must auto-disable Wi-Fi after 35s of inactivity');
  assert.ok(luaSrc.includes('ui.store.wifiActive'), 'Playdate store must track active Wi-Fi state across requests');
  const lockBlock = luaSrc.slice(luaSrc.indexOf('function pd.deviceWillLock()'), luaSrc.lastIndexOf('loadState()'));
  assert.ok(lockBlock.includes('ui.storeCancelRequest(true)'), 'pd.deviceWillLock must cancel active store requests and disable Wi-Fi');

  // 2. Multi-stage deep-idle refresh governor (4Hz Library/Store/Modals, 2Hz Reader, 15Hz Store busy)
  assert.ok(luaSrc.includes('STORE_BUSY_HZ <const>      = 15'), 'Active network waits must cap refresh rate at 15Hz instead of 50Hz');
  assert.ok(luaSrc.includes('READER_DEEP_IDLE_HZ <const> = 2'), 'Static Reader deep idle must step down to 2Hz');
  assert.ok(luaSrc.includes('setRefreshHz(DEEP_IDLE_HZ)'), 'Idle Library, Store, and Modals must drop to 4Hz deep idle');
  assert.ok(luaSrc.includes('st.lastStatusMs') && luaSrc.includes('st.lastPulseMs'), 'Store download progress status updates and pulse repaints must use separate throttled timers');

  // 3. Per-book pageLUT sidecar persistence + 8s debounce + cache cleanup
  assert.ok(luaSrc.includes('SAVE_DEBOUNCE_MS <const>    = 8000'), 'Reading Flash save debounce should be 8s');
  assert.ok(luaSrc.includes('function ui.saveBookLut(') && luaSrc.includes('function ui.loadBookLut('), 'pageLUT must persist to per-book cache/<slug>.lut sidecar files');
  assert.ok(!luaSrc.includes('bEntry.lut = pageLUT'), 'flushStateToDisk must not embed full pageLUT arrays in folio_state.json');
  assert.ok(luaSrc.includes('ext4 == ".pdb" or ext4 == ".cov" or ext4 == ".lut"'), 'clearFolioCache must clear .lut sidecars too');
  assert.ok(luaSrc.includes('ui.cover.lru = {}') && !luaSrc.includes('ui.cover.cache = {}'), 'clearFolioCache must reset active ui.cover.lru fields');

  // 4. Indexing redraw guard & on-demand ±2 cover scan
  assert.ok(luaSrc.includes('indexProgress.lastDrawnPhase'), 'SCENE_INDEXING must skip redundant redraws when progress is unchanged');
  assert.ok(luaSrc.includes('local offsets = { 0, 1, -1, 2, -2 }'), 'stepShelfCoverScan must scan only focused and ±2 neighbor covers on demand');

  // 5. Generic OPDS catalogue copy (no Calibre strings leaking into Standard Ebooks or custom OPDS)
  assert.ok(luaSrc.includes('function ui.getActiveOpdsName()'), 'Playdate store must resolve active OPDS catalogue display name');
  assert.ok(!luaSrc.includes('"Connecting to Calibre..."'), 'Playdate store must not hardcode "Connecting to Calibre..."');
  assert.ok(!luaSrc.includes('"Browse your Calibre Content Server"'), 'Playdate network permission reason must use active catalogue name');
  assert.ok(!luaSrc.includes('"Search Calibre"'), 'Playdate search prompt must use active catalogue name');
  assert.ok(!luaSrc.includes('"Download book from Calibre server"'), 'Playdate download reason must use active catalogue name');
  assert.ok(!luaSrc.includes('or "Calibre Library"'), 'Playdate OPDS parser fallback title must use active catalogue name');
  assert.ok(!opdsSrc.includes("'Calibre Library'"), 'Web OPDS parser fallback title must be generic OPDS Library');
  assert.ok(!opdsSrc.includes('Calibre server returned HTTP'), 'Web OPDS HTTP errors must not hardcode Calibre');
  assert.ok(!opdsSrc.includes('Blocked untrusted Calibre redirect'), 'Web OPDS redirect errors must not hardcode Calibre');
});

test('Unified 400x240 Split-Pane Library UI (1.1.6-a12) across Web Simulator and Playdate Lua', () => {
  // 1. Four fixed Kobo-style tabs + 4 compact header tools
  assert.deepEqual(
    UNIFIED_TABS.map((t) => t.id),
    ['home', 'library', 'shelves', 'stores']
  );
  assert.deepEqual(
    UNIFIED_TABS.map((t) => t.label),
    ['Home', 'Library', 'Shelves', 'Get Books']
  );
  assert.deepEqual(
    HEADER_TOOLS.map((t) => t.id),
    ['search', 'sort', 'storage', 'settings']
  );
  assert.equal(stepUnifiedTab('home', -1), 'home');
  assert.equal(stepUnifiedTab('home', 1), 'library');
  assert.equal(stepUnifiedTab('library', 1), 'shelves');
  assert.equal(stepUnifiedTab('shelves', 1), 'stores');
  assert.equal(stepUnifiedTab('stores', 1), 'stores');

  // 2. 4-mode Sort cycling & sorting behaviour (Recent -> A-Z -> Author -> Unread)
  assert.equal(cycleSortMode('recent'), 'az');
  assert.equal(cycleSortMode('az'), 'author');
  assert.equal(cycleSortMode('author'), 'unread');
  assert.equal(cycleSortMode('unread'), 'recent');
  assert.equal(getSortModeLabel('recent'), 'Recent');
  assert.equal(getSortModeLabel('az'), 'A–Z');
  assert.equal(getSortModeLabel('author'), 'Author');
  assert.equal(getSortModeLabel('unread'), 'Unread');

  const sampleBooks = [
    { name: 'Zeta', filename: 'zeta.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Alice Smith', addedAt: 100 },
    { name: 'Alpha', filename: 'alpha.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Zoe Brown', addedAt: 300 },
    { name: 'Middle', filename: 'middle.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Bob Jones', addedAt: 200 },
  ];
  const progressMap = {
    Zeta: { readIndex: 250, progress: 0.4, bookmarks: [], lastReadAt: 500 },
    Alpha: { readIndex: 1000, progress: 1.0, bookmarks: [], lastReadAt: 900, finished: true },
  };

  assert.deepEqual(
    sortBooks(sampleBooks, progressMap, 'recent').map((b) => b.name),
    ['Alpha', 'Zeta', 'Middle']
  );
  assert.deepEqual(
    sortBooks(sampleBooks, progressMap, 'az').map((b) => b.name),
    ['Alpha', 'Middle', 'Zeta']
  );
  assert.deepEqual(
    sortBooks(sampleBooks, progressMap, 'author').map((b) => b.name),
    ['Zeta', 'Middle', 'Alpha']
  );
  assert.deepEqual(
    sortBooks(sampleBooks, progressMap, 'unread').map((b) => b.name),
    ['Middle', 'Zeta', 'Alpha']
  );

  // 3. Home, Library, Shelves (with preview books), Shelf Drill, and Get Books builders
  const homeRows = buildHomeRows(sampleBooks, progressMap, '');
  assert.equal(homeRows.length, 2, 'Home lists in-progress books plus recent unread books');
  assert.equal(homeRows[0].kind, 'book');
  if (homeRows[0].kind === 'book') {
    assert.equal(homeRows[0].book.name, 'Zeta', 'In-progress reading books must float to the top of Home');
  }

  const libRows = buildLibraryRows(sampleBooks, progressMap, 'az', 'alpha');
  assert.equal(libRows.length, 1);
  assert.equal(libRows[0].kind, 'book');

  const shelvesRows = buildShelvesIndexRows(
    sampleBooks,
    progressMap,
    ['Sci-Fi'],
    { Zeta: 'Sci-Fi', Middle: 'Sci-Fi' }
  );
  assert.equal(shelvesRows[0].kind, 'shelf');
  if (shelvesRows[0].kind === 'shelf') {
    assert.equal(shelvesRows[0].target.label, 'Reading');
    assert.equal(shelvesRows[0].totalCount, 1);
  }
  assert.equal(shelvesRows[1].kind, 'shelf');
  if (shelvesRows[1].kind === 'shelf') {
    assert.equal(shelvesRows[1].target.label, 'Unread');
    assert.equal(shelvesRows[1].totalCount, 1);
  }
  assert.equal(shelvesRows[2].kind, 'shelf');
  if (shelvesRows[2].kind === 'shelf') {
    assert.equal(shelvesRows[2].target.label, 'Finished');
    assert.equal(shelvesRows[2].totalCount, 1);
  }
  const customShelf = shelvesRows.find((r) => r.kind === 'shelf' && r.target.label === 'Sci-Fi');
  assert.ok(customShelf && customShelf.kind === 'shelf');
  assert.equal(customShelf.totalCount, 2);
  assert.equal(customShelf.books.length, 2);
  assert.equal(shelvesRows[shelvesRows.length - 1].kind, 'newShelf');

  const drilledRows = buildShelfDrillRows(
    { kind: 'folder', name: 'Sci-Fi', label: 'Sci-Fi' },
    sampleBooks,
    progressMap,
    { Zeta: 'Sci-Fi', Middle: 'Sci-Fi' },
    'az',
    ''
  );
  assert.equal(drilledRows.length, 2);

  const getBooksRows = buildGetBooksRows(HOME_STORE_HUB_CARDS);
  assert.equal(getBooksRows.length, HOME_STORE_HUB_CARDS.length);
  assert.equal(getBooksRows[0].kind, 'store');

  // 4. Playdate Lua unified split-pane invariants & retirement of dual libViewMode
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(!luaSrc.includes('libViewMode'), 'Dual libViewMode must be fully retired from source/main.lua');
  assert.ok(luaSrc.includes('ui.lib = {'), 'Playdate Lua must define unified ui.lib state');
  assert.ok(luaSrc.includes('function ui.drawHeaderToolIcon('), 'Playdate Lua must render 4 compact 1-bit header tool icons');
  assert.ok(luaSrc.includes('function ui.rebuildUnifiedLibraryRows()'), 'Playdate Lua must build unified rows for all 4 tabs');
  assert.ok(luaSrc.includes('function ui.cycleLibSort()'), 'Playdate Lua must support cycling 4 sort modes with toast feedback');
  assert.ok(luaSrc.includes('function ui.activateHeaderTool('), 'Playdate Lua must dispatch Search, Sort, Storage, and Settings header icons');
  assert.ok(luaSrc.includes('82, 116'), 'Playdate split-pane covers must target 82x116 inside the 84x118 frame');
  assert.ok(luaSrc.includes('sysMenu:addMenuItem("Del Shelf"'), 'Playdate System Menu must expose Del Shelf when drilled into a custom shelf');
  assert.ok(
    luaSrc.includes('sysMenu:addOptionsMenuItem("Sort", { "Recent", "A-Z", "Author", "Unread" }'),
    'Playdate System Menu Sort must expose all 4 sort modes'
  );
});

test('Folio 1.2.0 release hardening: Gutenberg/OPDS download completion & progress, fast Storage screen, and website sync', () => {
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  const siteHtml = fs.readFileSync(path.resolve(process.cwd(), 'public/site/index.html'), 'utf-8');
  const pkgJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));

  // 1. Version 1.2.1 consistency
  assert.equal(pkgJson.version, '1.2.1');

  // 2. Gutenberg / OPDS download EOF & live progress fixes
  assert.ok(luaSrc.includes('conn:setKeepAlive(false)'), 'Downloads must disable HTTP keep-alive so servers close cleanly at EOF');
  assert.ok(luaSrc.includes('Connection = "close"'), 'Downloads must send Connection: close header');
  assert.ok(luaSrc.includes('content-length'), 'Downloads must parse Content-Length response header for determinate progress');
  assert.ok(luaSrc.includes('conn:setConnectionClosedCallback(finishRequest)'), 'Downloads must handle connection-closed EOF completion');
  assert.ok(luaSrc.includes('function ui.registerDownloadedBook('), 'Downloads must register new books incrementally without a blocking full scanBooks()');
  assert.ok(luaSrc.includes('st.drainFn'), 'ui.stepStore must actively drain queued download bytes on active ticks');

  // 3. Fast Storage Manager (single-pass cache map, chunked scan, fast modal redraw)
  assert.ok(luaSrc.includes('function ui.buildCacheSizeMap()'), 'Storage stats must scan cache/ in a single pass instead of per-book Flash lookups');
  assert.ok(luaSrc.includes('function ui.stepStorageScan()'), 'Storage stats must chunk uncached Flash reads across frames');
  assert.ok(luaSrc.includes('function ui.finalizeStorageRows('), 'Storage stats must pre-compute formatted size labels and widths');
  assert.ok(luaSrc.includes('book._fileBytes'), 'Storage stats must memoise book file sizes per BookEntry');
  assert.ok(
    luaSrc.includes('if activeModal == ui.MODAL_STORAGE then') && luaSrc.includes('ui.drawStorageModal(now)'),
    'ui.drawLibrary must use fast early-return path when Storage modal is open'
  );

  // 4. Website reflects v1.2.0 unified library, wireless catalogues, and Calibre OPDS
  assert.ok(siteHtml.includes('What’s New in Folio 1.2'), 'Website must highlight Folio 1.2 release features');
  assert.ok(siteHtml.includes('Get Books'), 'Website must reference the unified Get Books tab');
  assert.ok(siteHtml.includes('Wireless Calibre OPDS'), 'Website Calibre section must document wireless OPDS sync');
});

test('Oversized words with no logical hyphenation points force-hyphenate cleanly without overflowing page edges', () => {
  const maxWidth = 96; // 12 chars at 8px/char
  const unbreakable = 'bcdfghjklmnpqrstvwxyzbcdfghjklmnpqrstvwxyz'; // 42 consonants, zero vowels / zero syllable breaks

  // 1. Standalone oversized unbreakable word at line start (both hyphenation On and Off)
  for (const hyphenationEnabled of [true, false]) {
    const lines = wrapParagraph(unbreakable, 0, {
      maxWidth,
      lineHeight: 20,
      hyphenationEnabled,
      measureText: fixedMeasure,
    });
    assert.ok(lines.length >= 4, '42-char unbreakable word must wrap across 4+ lines at 12-char width');
    for (const ln of lines) {
      assert.ok(fixedMeasure(ln.text) <= maxWidth, `Line "${ln.text}" must fit strictly within ${maxWidth}px`);
    }
    for (let i = 0; i < lines.length - 1; i++) {
      assert.ok(lines[i].text.endsWith('-'), `Forced-break line ${i} ("${lines[i].text}") must end with hyphen`);
    }
    // Reconstruct original word losslessly
    const reconstructed = lines
      .map((ln, idx) => (idx < lines.length - 1 ? ln.text.slice(0, -1) : ln.text))
      .join('');
    assert.equal(reconstructed, unbreakable, 'Forced hyphenation must preserve every single character losslessly');
  }

  // 2. Oversized word appearing mid-paragraph after earlier words & inside inline italic styling
  const midPara = `See \u0002${unbreakable}\u0003 now.`;
  const midLines = wrapParagraph(midPara, 0, {
    maxWidth,
    lineHeight: 20,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  });
  for (const ln of midLines) {
    assert.ok(fixedMeasure(ln.text) <= maxWidth, `Mid-paragraph line "${ln.text}" must not exceed ${maxWidth}px`);
  }
  assert.ok(midLines[0].text.startsWith('See ') && midLines[0].text.endsWith('-'), 'Mid-paragraph oversized word starts cleanly on line 0 when room permits');
  assert.ok(midLines[midLines.length - 1].text.endsWith('now.'), 'Trailing prose after oversized word must remain intact');

  // 3. Oversized word in a centered heading must also wrap within maxWidth
  const headingLines = wrapParagraph(`*${unbreakable}*`, 0, {
    maxWidth,
    lineHeight: 20,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  });
  assert.ok(headingLines.length >= 4);
  for (const ln of headingLines) {
    assert.ok(fixedMeasure(ln.text) <= maxWidth, `Heading line "${ln.text}" must not exceed ${maxWidth}px`);
  }

  // 4. Backward page pagination across forced-hyphenated lines works cleanly
  const backLines = layoutBackwardLines(unbreakable, unbreakable.length, 10, {
    maxWidth,
    lineHeight: 20,
    hyphenationEnabled: true,
    measureText: fixedMeasure,
  });
  assert.equal(backLines.length, 4);
  assert.equal(backLines[0].start, 0);

  // 5. Playdate Lua invariants for forced hyphenation across prose, headings, and footnotes
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('local function splitOversizedWord('), 'Playdate renderPageToBuffer must define splitOversizedWord for oversized tokens');
  assert.ok(luaSrc.includes('if wordW > fullLineW then'), 'Playdate renderPageToBuffer must branch on wordW > fullLineW to prevent right-edge overflow');
  assert.ok(luaSrc.includes('function ui.forceBreakLongWord('), 'Playdate Lua must define ui.forceBreakLongWord for headings and footnotes');
  assert.ok(luaSrc.includes('local chunks = ui.forceBreakLongWord(word, maxW, f)'), 'wrapCenteredHeadingLines must break oversized heading words');
  assert.ok(luaSrc.includes('local chunks = ui.forceBreakLongWord(word, maxW, font)'), 'ui.wrapFootnoteText must break oversized footnote words');
});

test('Returning to the Library always focuses the just-read book even if it reordered or moved shelves', () => {
  const books = [
    { name: 'Alpha', filename: 'alpha.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'A', addedAt: 100 },
    { name: 'Beta', filename: 'beta.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'B', addedAt: 200 },
    { name: 'Gamma', filename: 'gamma.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'C', addedAt: 300 },
  ];
  // Gamma was just opened and read, jumping ahead of Alpha & Beta in Recent/Home
  const progress = {
    Alpha: { readIndex: 100, progress: 0.2, bookmarks: [], lastReadAt: 500 },
    Gamma: { readIndex: 200, progress: 0.35, bookmarks: [], lastReadAt: 900 },
  };

  // 1. On Home tab, Gamma moved to index 0
  const homeRes = resolveBookSelectionInLibrary({
    bookName: 'Gamma',
    currentTab: 'home',
    currentDrillTarget: null,
    currentFilterQuery: '',
    masterLibrary: books,
    booksState: progress,
    libSort: 'recent',
    effectiveFolderMap: {},
  });
  assert.deepEqual(homeRes, { tab: 'home', drillTarget: null, clearFilter: false, index: 0 });

  // 2. On Library tab sorted by A-Z, Gamma stays on Library at index 2
  const libAzRes = resolveBookSelectionInLibrary({
    bookName: 'Gamma',
    currentTab: 'library',
    currentDrillTarget: null,
    currentFilterQuery: '',
    masterLibrary: books,
    booksState: progress,
    libSort: 'az',
    effectiveFolderMap: {},
  });
  assert.deepEqual(libAzRes, { tab: 'library', drillTarget: null, clearFilter: false, index: 2 });

  // 3. Graduated out of Shelves -> Unread (now Reading): falls back cleanly to Home row 0
  const gradRes = resolveBookSelectionInLibrary({
    bookName: 'Gamma',
    currentTab: 'shelves',
    currentDrillTarget: { kind: 'smart', id: 'unread', label: 'Unread' },
    currentFilterQuery: '',
    masterLibrary: books,
    booksState: progress,
    libSort: 'recent',
    effectiveFolderMap: {},
  });
  assert.deepEqual(gradRes, { tab: 'home', drillTarget: null, clearFilter: false, index: 0 });

  // 4. Opened straight from Get Books: switches to Home and selects Gamma at row 0
  const storeRes = resolveBookSelectionInLibrary({
    bookName: 'Gamma',
    currentTab: 'stores',
    currentDrillTarget: null,
    currentFilterQuery: '',
    masterLibrary: books,
    booksState: progress,
    libSort: 'recent',
    effectiveFolderMap: {},
  });
  assert.deepEqual(storeRes, { tab: 'home', drillTarget: null, clearFilter: false, index: 0 });

  // 5. Playdate Lua wires ui.focusBookInLibrary(currentBook) on Library menu return
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('function ui.focusBookInLibrary(targetBook, preferLibraryTab)'), 'Playdate Lua must define ui.focusBookInLibrary');
  assert.ok(luaSrc.includes('ui.focusBookInLibrary(currentBook)'), 'Playdate Library menu return must call ui.focusBookInLibrary(currentBook)');
});

test('Folio 1.2.1 QoL: download auto-focus, fast-scroll letter badge, and End-of-Book summary card', () => {
  const books = [
    { name: '1984', filename: '1984.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'George Orwell', addedAt: 100 },
    { name: 'Dune', filename: 'dune.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Frank Herbert', series: 'Dune', seriesIndex: 1, addedAt: 200 },
    { name: 'Dune Messiah', filename: 'dune2.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Frank Herbert', series: 'Dune', seriesIndex: 2, addedAt: 300 },
    { name: 'Children of Dune', filename: 'dune3.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Frank Herbert', series: 'Dune', seriesIndex: 3, addedAt: 400 },
    { name: '“The” Hobbit', filename: 'hobbit.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'J.R.R. Tolkien', addedAt: 500 },
    { name: 'Zebra Tales', filename: 'zebra.pdb', ext: '.pdb' as const, path: '', isPDB: true, author: 'Ada Lovelace', addedAt: 600 },
  ];

  // 1. Jump to newly downloaded book directly in Library tab (clearing any active filter)
  const dlFocus = resolveBookSelectionInLibrary({
    bookName: 'Zebra Tales',
    currentTab: 'stores',
    currentDrillTarget: null,
    currentFilterQuery: 'Dune',
    masterLibrary: books,
    booksState: {},
    libSort: 'az',
    effectiveFolderMap: {},
    preferLibraryTab: true,
  });
  assert.deepEqual(dlFocus, { tab: 'library', drillTarget: null, clearFilter: true, index: 5 });

  // 2. Fast-scroll letter badge (A–Z, Author, punctuation-stripped, numeric #)
  assert.equal(getFastScrollLetter(books[0], 'az'), '#');
  assert.equal(getFastScrollLetter(books[0], 'author'), 'G');
  assert.equal(getFastScrollLetter(books[1], 'az'), 'D');
  assert.equal(getFastScrollLetter(books[4], 'az'), 'T');
  assert.equal(getFastScrollLetter(books[5], 'author'), 'A');
  assert.equal(getFastScrollLetter({ name: '!!!', author: '' }, 'az'), '#');

  // 3. End-of-Book next-book recommendation priority:
  //    a) Same Calibre series next index
  const recSeries = findNextBookRecommendation({
    currentBook: books[1], // Dune #1
    masterLibrary: books,
    booksState: {},
    effectiveFolderMap: { Dune: 'Sci-Fi', '1984': 'Sci-Fi' },
  });
  assert.equal(recSeries?.book.name, 'Dune Messiah');
  assert.equal(recSeries?.reason, 'Next in series · #2');

  //    b) Skips already-finished #2 in series to prefer unfinished #3
  const recSeriesSkip = findNextBookRecommendation({
    currentBook: books[1], // Dune #1
    masterLibrary: books,
    booksState: { 'Dune Messiah': { readIndex: 999, progress: 1, finished: true, bookmarks: [] } },
    effectiveFolderMap: {},
  });
  assert.equal(recSeriesSkip?.book.name, 'Children of Dune');
  assert.equal(recSeriesSkip?.reason, 'Next in series · #3');

  //    c) End of series falls back to unfinished book in same custom shelf
  const recShelf = findNextBookRecommendation({
    currentBook: books[3], // Children of Dune (#3, final in series)
    masterLibrary: books,
    booksState: {
      Dune: { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
      'Dune Messiah': { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
    },
    effectiveFolderMap: { 'Children of Dune': 'Sci-Fi', '1984': 'Sci-Fi' },
  });
  assert.equal(recShelf?.book.name, '1984');
  assert.equal(recShelf?.reason, 'Up next in Sci-Fi');

  //    d) No same-shelf unread falls back to Library unread (A–Z)
  const recLibrary = findNextBookRecommendation({
    currentBook: books[3],
    masterLibrary: books,
    booksState: {
      '1984': { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
      Dune: { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
      'Dune Messiah': { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
      '“The” Hobbit': { readIndex: 1, progress: 1, finished: true, bookmarks: [] },
    },
    effectiveFolderMap: { 'Children of Dune': 'Sci-Fi', '1984': 'Sci-Fi' },
  });
  assert.equal(recLibrary?.book.name, 'Zebra Tales');
  assert.equal(recLibrary?.reason, 'Up next in Library');

  //    e) Returns null when every other book is already finished
  const allFinished = Object.fromEntries(
    books.map((b) => [b.name, { readIndex: 1, progress: 1, finished: true, bookmarks: [] }])
  );
  const recNone = findNextBookRecommendation({
    currentBook: books[3],
    masterLibrary: books,
    booksState: allFinished,
    effectiveFolderMap: {},
  });
  assert.equal(recNone, null);

  // 4. Playdate Lua invariants for all 3 QoL features + version 1.2.1 (build 50)
  const luaSrc = fs.readFileSync(path.resolve(process.cwd(), 'source/main.lua'), 'utf-8');
  assert.ok(luaSrc.includes('lastDownloadedBook = nil'), 'ui.store must track lastDownloadedBook');
  assert.ok(luaSrc.includes('ui.store.lastDownloadedBook = newBook'), 'ui.registerDownloadedBook must record newly downloaded book');
  assert.ok(luaSrc.includes('ui.focusBookInLibrary(dlBook, true)'), 'ui.storeClose must jump to newly downloaded book in Library');
  assert.ok(luaSrc.includes('ui.storeClose(true, true)'), 'Open Now in store must skip download auto-focus before launching reader');
  assert.ok(luaSrc.includes('function ui.getFastScrollLetter(book)'), 'Playdate Lua must define ui.getFastScrollLetter');
  assert.ok(luaSrc.includes('function ui.maybeShowFastScrollBadge(fromCrank)'), 'Playdate Lua must define ui.maybeShowFastScrollBadge');
  assert.ok(luaSrc.includes('lib.letterBadge and now < (lib.letterBadgeUntil or 0)'), 'ui.drawLibrary must render the fast-scroll letter badge');
  assert.ok(luaSrc.includes('ui.MODAL_BOOK_END = 9'), 'Playdate Lua must define ui.MODAL_BOOK_END');
  assert.ok(luaSrc.includes('function ui.findNextBookRecommendation(book)'), 'Playdate Lua must recommend next book in series/shelf/library');
  assert.ok(luaSrc.includes('function ui.openBookEndModal()'), 'Playdate Lua must define ui.openBookEndModal');
  assert.ok(luaSrc.includes('function ui.drawBookEndModal(now)'), 'Playdate Lua must define ui.drawBookEndModal');
  assert.ok(luaSrc.includes('seriesIndex = meta and meta.seriesIndex or nil'), 'calibre.scanDir must preserve seriesIndex for series next-book recommendations');
});




