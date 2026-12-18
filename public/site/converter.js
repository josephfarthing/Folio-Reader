/**
 * Folio Local Book Converter (Zero-Dependency Static Module)
 * ==========================================================
 * Runs 100% locally in the browser using native Web APIs
 * (DecompressionStream, CompressionStream, Canvas 2D).
 * Produces byte-compatible Folio `.pdb` (reflowable) and `.xtc` (XTC2 1-bit Zlib)
 * files for Panic Playdate with zero external plugins or server uploads.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FolioConverter = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const XTC_SCREEN_W = 400;
  const XTC_SCREEN_H = 240;
  const XTC_PAGE_H = 224;
  const XTC_ROW_BYTES = 50;
  const XTC_PAGE_BYTES = XTC_ROW_BYTES * XTC_PAGE_H; // 11,200 bytes

  const FONT_PRESETS = {
    'serif-bold': {
      label: 'Literata Bold (Latin)',
      weight: '600',
      family: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
      dir: 'ltr',
    },
    'serif-regular': {
      label: 'Editorial Serif (Latin)',
      weight: '400',
      family: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
      dir: 'ltr',
    },
    'slab-serif': {
      label: 'Slab Serif (Latin)',
      weight: '500',
      family: 'Rockwell, "Courier Prime", Georgia, serif',
      dir: 'ltr',
    },
    'clean-sans': {
      label: 'Clean Sans (Latin)',
      weight: '500',
      family: '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
      dir: 'ltr',
    },
    'ja-mincho': {
      label: 'Japanese Serif (Mincho)',
      weight: '500',
      family: '"Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif CJK JP", "IPAexMincho", "MS PMincho", serif',
      dir: 'ltr',
    },
    'ja-gothic': {
      label: 'Japanese Sans (Gothic)',
      weight: '500',
      family: '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Noto Sans CJK JP", "IPAexGothic", "Meiryo", sans-serif',
      dir: 'ltr',
    },
    'zh-song': {
      label: 'Chinese Serif (Songti)',
      weight: '500',
      family: '"Songti SC", "Songti TC", "STSong", "Noto Serif CJK SC", "SimSun", "PMingLiU", serif',
      dir: 'ltr',
    },
    'zh-hei': {
      label: 'Chinese Sans (Heiti)',
      weight: '500',
      family: '"PingFang SC", "PingFang TC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
      dir: 'ltr',
    },
    'ko-serif': {
      label: 'Korean (Myungjo / Gothic)',
      weight: '500',
      family: '"AppleMyungjo", "Batang", "Malgun Gothic", "Apple SD Gothic Neo", "Noto Serif CJK KR", "Noto Sans CJK KR", serif',
      dir: 'ltr',
    },
    'arabic-naskh': {
      label: 'Arabic / Persian (RTL)',
      weight: '500',
      family: '"Geeza Pro", "SF Arabic", "Noto Naskh Arabic", "Amiri", "Traditional Arabic", "Tahoma", serif',
      dir: 'rtl',
    },
    'hebrew-serif': {
      label: 'Hebrew (RTL)',
      weight: '500',
      family: '"New Peninim MT", "Arial Hebrew", "David", "Frank Ruhl Libre", "Noto Serif Hebrew", serif',
      dir: 'rtl',
    },
    'cyrillic-greek': {
      label: 'Cyrillic & Greek Serif',
      weight: '500',
      family: '"PT Serif", Georgia, "Times New Roman", "Noto Serif", "Liberation Serif", serif',
      dir: 'ltr',
    },
    'devanagari-sans': {
      label: 'Devanagari / Indic',
      weight: '500',
      family: '"Kohinoor Devanagari", "Devanagari Sangam MN", "Nirmala UI", "Noto Sans Devanagari", sans-serif',
      dir: 'ltr',
    },
    'thai-sans': {
      label: 'Thai',
      weight: '500',
      family: '"Thonburi", "Leelawadee UI", "Tahoma", "Noto Sans Thai", sans-serif',
      dir: 'ltr',
    },
  };

  const SCRIPT_TO_FONT = {
    ja: 'ja-mincho',
    zh: 'zh-song',
    ko: 'ko-serif',
    ar: 'arabic-naskh',
    he: 'hebrew-serif',
    cyrl: 'cyrillic-greek',
    grek: 'cyrillic-greek',
    deva: 'devanagari-sans',
    thai: 'thai-sans',
    latin: 'serif-bold',
  };

  const SCRIPT_LABELS = {
    ja: 'Japanese',
    zh: 'Chinese',
    ko: 'Korean',
    ar: 'Arabic / Persian',
    he: 'Hebrew',
    cyrl: 'Cyrillic',
    grek: 'Greek',
    deva: 'Devanagari',
    thai: 'Thai',
    latin: 'Latin',
  };

  /**
   * Samples a document's text to detect non-Latin scripts and recommend an XTC font preset + direction.
   */
  function detectDocumentScript(text) {
    const sample = (text || '').slice(0, 12000);
    const counts = {
      kana: 0,
      han: 0,
      hangul: 0,
      arabic: 0,
      hebrew: 0,
      cyrillic: 0,
      greek: 0,
      devanagari: 0,
      thai: 0,
      latin: 0,
    };

    for (let i = 0; i < sample.length; i++) {
      const cp = sample.charCodeAt(i);
      if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) {
        counts.kana++;
      } else if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) {
        counts.han++;
      } else if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff)) {
        counts.hangul++;
      } else if (
        (cp >= 0x0600 && cp <= 0x06ff) ||
        (cp >= 0x0750 && cp <= 0x077f) ||
        (cp >= 0xfb50 && cp <= 0xfdff) ||
        (cp >= 0xfe70 && cp <= 0xfeff)
      ) {
        counts.arabic++;
      } else if (cp >= 0x0590 && cp <= 0x05ff) {
        counts.hebrew++;
      } else if (cp >= 0x0400 && cp <= 0x04ff) {
        counts.cyrillic++;
      } else if (cp >= 0x0370 && cp <= 0x03ff) {
        counts.greek++;
      } else if (cp >= 0x0900 && cp <= 0x097f) {
        counts.devanagari++;
      } else if (cp >= 0x0e00 && cp <= 0x0e7f) {
        counts.thai++;
      } else if ((cp >= 0x0041 && cp <= 0x007a) || (cp >= 0x00c0 && cp <= 0x024f)) {
        counts.latin++;
      }
    }

    const cjkTotal = counts.kana + counts.han + counts.hangul;
    const nonLatinCandidates = [
      { id: 'ja', score: counts.kana > 3 ? counts.kana * 2 + counts.han : 0 },
      { id: 'ko', score: counts.hangul },
      { id: 'zh', score: counts.kana <= 3 && counts.hangul <= 3 ? counts.han : 0 },
      { id: 'ar', score: counts.arabic },
      { id: 'he', score: counts.hebrew },
      { id: 'cyrl', score: counts.cyrillic },
      { id: 'grek', score: counts.greek },
      { id: 'deva', score: counts.devanagari },
      { id: 'thai', score: counts.thai },
    ];

    let best = { id: 'latin', score: 0 };
    for (let i = 0; i < nonLatinCandidates.length; i++) {
      if (nonLatinCandidates[i].score > best.score) {
        best = nonLatinCandidates[i];
      }
    }

    const totalLetters =
      counts.latin +
      cjkTotal +
      counts.arabic +
      counts.hebrew +
      counts.cyrillic +
      counts.greek +
      counts.devanagari +
      counts.thai;
    const isNonLatin =
      best.id !== 'latin' &&
      best.score >= 8 &&
      (best.score >= counts.latin * 0.2 || totalLetters === best.score);

    const script = isNonLatin ? best.id : 'latin';
    const recommendedFont = SCRIPT_TO_FONT[script] || 'serif-bold';
    const isRtl = script === 'ar' || script === 'he';

    return {
      script,
      label: SCRIPT_LABELS[script] || 'Latin',
      isNonLatin,
      isRtl,
      recommendedFont,
    };
  }

  const SPACING_MULT = {
    tight: 1.24,
    normal: 1.38,
    airy: 1.54,
  };

  const MARGIN_PX = {
    compact: 10,
    standard: 16,
    wide: 24,
  };

  const SAMPLE_BOOK = {
    title: 'Field Notes on Pocket Reading',
    fileName: 'Field_Notes_on_Pocket_Reading.txt',
    text: [
      '# Chapter 1: Paper and Daylight',
      '',
      'A reflective monochrome screen behaves far more like ink on rag paper than like a backlit glass slab. Without a glow competing against the afternoon sun, the page settles quietly into the room around it.',
      '',
      'On a small handheld display, every pixel of margin and every millimeter of leading matters. Generous line height lets the eye glide back cleanly from the end of one line to the beginning of the next without losing its place.',
      '',
      'When reading outdoors or on a train, a pocket-sized book becomes an effortless companion. You pull it from a jacket pocket, read four pages while waiting for coffee, and put it away without a single notification interrupting the sentence.',
      '',
      '# Chapter 2: Reflowable and Bitmap Formats',
      '',
      'Folio reads three formats natively on Playdate hardware. You can drop raw EPUB books directly onto your device, prepare fast reflowable PDB files here, or pre-render pixel-exact 1-bit XTC bitmap pages.',
      '',
      'Reflowable PDB files keep your chapters intact while letting you switch between five hardware-calibrated font families and six sizes on the device at any time. Bookmarks and reading progress stay synced to the exact byte offset.',
      '',
      'Compressed XTC2 bitmap books render every page ahead of time at 400 by 224 pixels, then pack each 1-bit frame with Zlib compression. Page turns take just milliseconds and keep the Sharp Memory LCD idle between flips.',
      '',
      '# Chapter 3: The Rhythm of the Crank',
      '',
      'A gentle turn of the crank advances a page without shifting your grip. Up and down buttons work just as comfortably when you prefer one-handed reading, while holding B drops a bookmark ribbon at the top corner of the page.',
      '',
      'Nothing leaves your computer when you use this converter. Every archive is unpacked, cleaned, hyphenated, and packed right inside your browser.',
    ].join('\n'),
  };

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder('utf-8', { fatal: false });

  /* =========================================================================
   * 1. NATIVE WEB STREAM ZLIB / DEFLATE HELPERS (ZERO EXTERNAL LIBRARIES)
   * ========================================================================= */
  async function runStreamTransform(bytes, stream) {
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(bytes).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks = [];
    let totalLen = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        totalLen += value.byteLength;
      }
    }
    await writePromise;

    const out = new Uint8Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return out;
  }

  async function inflateRawBytes(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support native DecompressionStream for EPUB reading.');
    }
    return runStreamTransform(compressedBytes, new DecompressionStream('deflate-raw'));
  }

  async function compressZlibBytes(rawBytes) {
    if (typeof CompressionStream === 'undefined') {
      throw new Error('This browser does not support native CompressionStream for XTC2 compression.');
    }
    return runStreamTransform(rawBytes, new CompressionStream('deflate'));
  }

  async function decompressZlibBytes(zlibBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support native DecompressionStream.');
    }
    return runStreamTransform(zlibBytes, new DecompressionStream('deflate'));
  }

  /* =========================================================================
   * 2. PURE JAVASCRIPT ZIP READER (EPUB ARCHIVE UNPACKER)
   * ========================================================================= */
  function normalizeZipPath(baseDir, relPath) {
    let raw = relPath || '';
    try {
      raw = decodeURIComponent(raw);
    } catch (_) {
      // Keep original string if malformed percent-encoding
    }
    const combined = raw.startsWith('/') ? raw.slice(1) : (baseDir || '') + raw;
    const parts = combined.replace(/\\/g, '/').split('/');
    const stack = [];
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    return stack.join('/');
  }

  function parseZipCentralDirectory(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (bytes.byteLength < 22) {
      throw new Error('File is too small to be a valid ZIP/EPUB archive.');
    }

    // Locate End of Central Directory (0x06054b50) scanning backward up to 65KB comment window
    const minPos = Math.max(0, bytes.byteLength - 65557);
    let eocdOffset = -1;
    for (let i = bytes.byteLength - 22; i >= minPos; i--) {
      if (
        bytes[i] === 0x50 &&
        bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 &&
        bytes[i + 3] === 0x06
      ) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) {
      throw new Error('Could not find ZIP directory header. Is this a valid .epub file?');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);

    if (cdOffset + cdSize > bytes.byteLength) {
      throw new Error('ZIP central directory exceeds file bounds.');
    }

    const entries = new Map();
    const entriesLower = new Map();
    let ptr = cdOffset;

    for (let i = 0; i < totalEntries && ptr + 46 <= bytes.byteLength; i++) {
      const sig = view.getUint32(ptr, true);
      if (sig !== 0x02014b50) break;

      const method = view.getUint16(ptr + 10, true);
      const compSize = view.getUint32(ptr + 20, true);
      const uncompSize = view.getUint32(ptr + 24, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);

      const nameBytes = bytes.subarray(ptr + 46, ptr + 46 + nameLen);
      const name = normalizeZipPath('', textDecoder.decode(nameBytes));

      const meta = {
        name,
        method,
        compSize,
        uncompSize,
        localHeaderOffset,
      };
      entries.set(name, meta);
      entriesLower.set(name.toLowerCase(), meta);

      ptr += 46 + nameLen + extraLen + commentLen;
    }

    return { bytes, view, entries, entriesLower };
  }

  async function readZipEntryBytes(zip, entryPath) {
    const normalized = normalizeZipPath('', entryPath);
    const meta =
      zip.entries.get(normalized) || zip.entriesLower.get(normalized.toLowerCase());
    if (!meta) return null;

    const { bytes, view } = zip;
    const lh = meta.localHeaderOffset;
    if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
      throw new Error('Corrupted ZIP local file header for ' + meta.name);
    }
    const nameLen = view.getUint16(lh + 26, true);
    const extraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + nameLen + extraLen;
    const dataEnd = dataStart + meta.compSize;

    if (dataEnd > bytes.byteLength) {
      throw new Error('Unexpected end of ZIP archive reading ' + meta.name);
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    if (meta.method === 0) {
      return new Uint8Array(slice);
    }
    if (meta.method === 8) {
      return inflateRawBytes(slice);
    }
    throw new Error('Unsupported ZIP compression method (' + meta.method + ') in ' + meta.name);
  }

  async function readZipEntryText(zip, entryPath) {
    const raw = await readZipEntryBytes(zip, entryPath);
    if (!raw) return null;
    return textDecoder.decode(raw);
  }

  /* =========================================================================
   * 3. XML / XHTML EXTRACTION & SOFT HYPHENATION
   * ========================================================================= */
  const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    shy: '\u00AD',
    rsquo: '\u2019',
    lsquo: '\u2018',
    ldquo: '\u201C',
    rdquo: '\u201D',
    mdash: '\u2014',
    ndash: '\u2013',
    hellip: '...',
    copy: '\u00A9',
    eacute: '\u00E9',
    egrave: '\u00E8',
    aacute: '\u00E1',
    oacute: '\u00F3',
    uacute: '\u00FA',
    ntilde: '\u00F1',
  };

  function decodeHtmlEntities(str) {
    return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (match, body) {
      if (body[0] === '#') {
        const cp =
          body[1] === 'x' || body[1] === 'X'
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return '';
        if (cp === 0x00a0) return ' ';
        try {
          return String.fromCodePoint(cp);
        } catch (_) {
          return '';
        }
      }
      const lower = body.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower)
        ? NAMED_ENTITIES[lower]
        : match;
    });
  }

  function extractXmlAttribute(tagText, attrName) {
    const re = new RegExp(
      '(?:^|[\\s:])' + attrName.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&') + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')',
      'i'
    );
    const m = tagText.match(re);
    if (!m) return null;
    return decodeHtmlEntities(m[1] !== undefined ? m[1] : m[2]);
  }

  function stripXhtmlToChapter(xhtml, fallbackTitle) {
    let clean = xhtml.replace(/^\uFEFF/, '');
    clean = clean.replace(/<!--[\s\S]*?-->/g, ' ');
    // Strip <head>, <style>, <script>, <title> blocks (avoiding self-closing tags and <header>)
    clean = clean.replace(/<(head|style|script|title)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, ' ');

    let detectedTitle = '';
    const headingMatch = clean.match(/<h[1-3](?:\s[^>]*)?>([\s\S]*?)<\/h[1-3]\s*>/i);
    if (headingMatch) {
      detectedTitle = decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
    }

    // Wrap h1-h3 blocks in Folio's *Heading* convention before stripping tags
    clean = clean.replace(/<h[1-3](?:\s[^>]*)?>([\s\S]*?)<\/h[1-3]\s*>/gi, function (_, inner) {
      const txt = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      return txt ? '\n\n*' + txt + '*\n\n' : '\n\n';
    });

    // Convert block-level separators into paragraph breaks
    clean = clean.replace(/<br\s*\/?>/gi, '\n\n');
    clean = clean.replace(/<\/(p|div|blockquote|li|section|article|tr|dd|dt|h[4-6])\s*>/gi, '\n\n');
    clean = clean.replace(/<[^>]+>/g, '');
    clean = decodeHtmlEntities(clean);

    const paragraphs = clean
      .split(/\n{2,}/)
      .map(function (p) {
        return p.replace(/[ \t\r\n]+/g, ' ').trim();
      })
      .filter(Boolean);

    const title = (detectedTitle || fallbackTitle || 'Section').slice(0, 92);
    return {
      title,
      paragraphs,
    };
  }

  function injectSoftHyphens(text) {
    const VOWELS = 'aeiouyAEIOUY';
    return text.replace(/[A-Za-z]{7,}/g, function (word) {
      let out = '';
      let lastBreak = 0;
      for (let i = 2; i < word.length - 3; i++) {
        const c0 = word[i - 1];
        const c1 = word[i];
        const c2 = word[i + 1];
        const v0 = VOWELS.indexOf(c0) >= 0;
        const v1 = VOWELS.indexOf(c1) >= 0;
        const v2 = VOWELS.indexOf(c2) >= 0;

        // Break cleanly between two consonants after a vowel (VC-CV) or after a vowel before CV
        if ((v0 && !v1 && !v2 && i - lastBreak >= 3) || (v0 && !v1 && v2 && i - lastBreak >= 4)) {
          out += word.slice(lastBreak, i + (v0 && !v1 && !v2 ? 1 : 0)) + '\u00AD';
          lastBreak = i + (v0 && !v1 && !v2 ? 1 : 0);
        }
      }
      out += word.slice(lastBreak);
      return out;
    });
  }

  function sanitizeTitleFromFilename(fileName) {
    return (fileName || 'Untitled Book')
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Untitled Book';
  }

  /* =========================================================================
   * 4. EPUB / TXT / MD / HTML PARSERS -> UNIFIED FOLIO BOOK MODEL
   * ========================================================================= */
  async function parseEpubBuffer(arrayBuffer, fileName, options) {
    const opts = options || {};
    const zip = parseZipCentralDirectory(arrayBuffer);

    // 1. Locate OPF package path from META-INF/container.xml (skipping <rootfiles>)
    let rawOpfPath = '';
    const containerXml = await readZipEntryText(zip, 'META-INF/container.xml');
    if (containerXml) {
      const rootfileMatches = containerXml.match(/<(?:[a-z0-9_-]+:)?rootfile\s+[^>]*>/gi) || [];
      for (let i = 0; i < rootfileMatches.length; i++) {
        const fp = extractXmlAttribute(rootfileMatches[i], 'full-path');
        if (fp) {
          rawOpfPath = fp;
          break;
        }
      }
    }

    // Fallback: scan ZIP central directory for first .opf file
    if (!rawOpfPath) {
      for (const name of zip.entries.keys()) {
        if (name.toLowerCase().endsWith('.opf')) {
          rawOpfPath = name;
          break;
        }
      }
    }

    if (!rawOpfPath) {
      throw new Error('Could not locate OPF package path inside EPUB archive.');
    }

    const opfPath = normalizeZipPath('', rawOpfPath);
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const opfXml = await readZipEntryText(zip, opfPath);
    if (!opfXml) {
      throw new Error('Could not read OPF file: ' + opfPath);
    }

    // Extract book title from dc:title if present
    let bookTitle = sanitizeTitleFromFilename(fileName);
    const dcTitleMatch = opfXml.match(/<(?:[a-z0-9_-]+:)?title(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?title\s*>/i);
    if (dcTitleMatch) {
      const cleanedTitle = decodeHtmlEntities(dcTitleMatch[1].replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (cleanedTitle) bookTitle = cleanedTitle;
    }

    // Parse manifest <item id="..." href="...">
    const manifest = new Map();
    const itemTags = opfXml.match(/<(?:[a-z0-9_-]+:)?item\s+[^>]*>/gi) || [];
    for (let i = 0; i < itemTags.length; i++) {
      const id = extractXmlAttribute(itemTags[i], 'id');
      const href = extractXmlAttribute(itemTags[i], 'href');
      if (id && href) {
        manifest.set(id, href.split('#')[0]);
      }
    }

    // Parse spine <itemref idref="...">
    const spineHrefs = [];
    const itemRefTags = opfXml.match(/<(?:[a-z0-9_-]+:)?itemref\s+[^>]*>/gi) || [];
    for (let i = 0; i < itemRefTags.length; i++) {
      const idref = extractXmlAttribute(itemRefTags[i], 'idref');
      if (idref && manifest.has(idref)) {
        spineHrefs.push(normalizeZipPath(opfDir, manifest.get(idref)));
      }
    }

    if (spineHrefs.length === 0) {
      throw new Error('No readable chapters found in EPUB spine.');
    }

    const chapters = [];
    const bodyParts = [];
    let currentByteIndex = 1;

    for (let i = 0; i < spineHrefs.length; i++) {
      const html = await readZipEntryText(zip, spineHrefs[i]);
      if (!html) continue;
      const chap = stripXhtmlToChapter(html, 'Section ' + (chapters.length + 1));
      if (chap.paragraphs.length === 0) continue;

      const processedParas = opts.softHyphens
        ? chap.paragraphs.map(function (p) {
            return p.startsWith('*') && p.endsWith('*') ? p : injectSoftHyphens(p);
          })
        : chap.paragraphs;
      const sectionText = processedParas.join('\n\n') + '\n\n';

      chapters.push({
        title: chap.title.replace(/["\\\r\n\t]/g, ' ').trim() || 'Section ' + (chapters.length + 1),
        index: currentByteIndex,
      });
      bodyParts.push(sectionText);
      currentByteIndex += textEncoder.encode(sectionText).byteLength;
    }

    const body = bodyParts.join('');
    if (!body.trim()) {
      throw new Error('EPUB archive contained no readable text paragraphs.');
    }

    return {
      title: bookTitle,
      sourceFormat: 'epub',
      chapters,
      body,
      wordCount: body.trim().split(/\s+/).length,
    };
  }

  function parseTextDocument(rawText, fileName, options) {
    const opts = options || {};
    const lowerName = (fileName || '').toLowerCase();
    const bookTitle = sanitizeTitleFromFilename(fileName);

    if (lowerName.endsWith('.html') || lowerName.endsWith('.htm') || lowerName.endsWith('.xhtml')) {
      const chap = stripXhtmlToChapter(rawText, bookTitle);
      let body = chap.paragraphs.join('\n\n') + '\n\n';
      if (opts.softHyphens) body = injectSoftHyphens(body);
      return {
        title: chap.title || bookTitle,
        sourceFormat: 'html',
        chapters: [{ title: chap.title || bookTitle, index: 1 }],
        body,
        wordCount: body.trim() ? body.trim().split(/\s+/).length : 0,
      };
    }

    // Handle pre-existing .pdb input gracefully
    let text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const pdbSep = text.indexOf('\n---PDB---\n');
    if (pdbSep >= 0) {
      text = text.slice(pdbSep + 11);
    }

    const rawBlocks = text.split(/\n{2,}/);
    const chapters = [];
    const outBlocks = [];
    let currentByteIndex = 1;

    for (let i = 0; i < rawBlocks.length; i++) {
      const block = rawBlocks[i].trim();
      if (!block) continue;

      const mdHeading = block.match(/^#{1,3}\s+(.+)$/);
      const chapterLine = block.match(/^((?:chapter|part|book|section)\s+[ivxlcdm0-9]+[^\n]*)$/i);
      const folioHeading = block.match(/^\*(.+)\*$/);

      let formatted = block.replace(/[ \t]+/g, ' ');
      if (mdHeading) {
        const headingTitle = mdHeading[1].replace(/[#*]/g, '').trim();
        chapters.push({ title: headingTitle.slice(0, 92), index: currentByteIndex });
        formatted = '*' + headingTitle + '*';
      } else if (chapterLine && block.length <= 96) {
        const headingTitle = chapterLine[1].trim();
        chapters.push({ title: headingTitle.slice(0, 92), index: currentByteIndex });
        formatted = '*' + headingTitle + '*';
      } else if (folioHeading && block.length <= 96) {
        const headingTitle = folioHeading[1].trim();
        chapters.push({ title: headingTitle.slice(0, 92), index: currentByteIndex });
        formatted = '*' + headingTitle + '*';
      } else if (opts.collapseNewlines !== false) {
        formatted = formatted.replace(/\n+/g, ' ');
      }

      if (opts.softHyphens && !formatted.startsWith('*')) {
        formatted = injectSoftHyphens(formatted);
      }

      const chunk = formatted + '\n\n';
      outBlocks.push(chunk);
      currentByteIndex += textEncoder.encode(chunk).byteLength;
    }

    if (chapters.length === 0) {
      chapters.push({ title: bookTitle.slice(0, 92), index: 1 });
    }

    const body = outBlocks.join('');
    if (!body.trim()) {
      throw new Error('The selected file contains no readable text.');
    }

    return {
      title: bookTitle,
      sourceFormat: lowerName.endsWith('.md') ? 'markdown' : 'text',
      chapters,
      body,
      wordCount: body.trim().split(/\s+/).length,
    };
  }

  /* =========================================================================
   * 5. FOLIO .PDB & .XTC (XTC2) BINARY CONTAINER ENCODERS
   * ========================================================================= */
  function buildPdbOutput(book) {
    const cleanChapters = book.chapters.map(function (ch) {
      return {
        title: String(ch.title || 'Section').replace(/["\\\r\n\t]/g, ' ').trim(),
        index: Math.max(1, Math.floor(ch.index || 1)),
      };
    });
    const text = JSON.stringify({ chapters: cleanChapters }) + '\n---PDB---\n' + book.body;
    const bytes = textEncoder.encode(text);
    return {
      text,
      bytes,
      byteLength: bytes.byteLength,
    };
  }

  /**
   * Packs a 400x224 RGBA buffer into Playdate 1-bit MSB-first format
   * (1 = white, 0 = black, 50 bytes/row * 224 rows = 11,200 bytes).
   */
  function packRgbaTo1Bit(rgba, width, height, threshold, mutateForPreview) {
    const rowBytes = Math.ceil(width / 8);
    const out = new Uint8Array(rowBytes * height);
    const thresh = typeof threshold === 'number' ? threshold : 148;

    for (let y = 0; y < height; y++) {
      const rowOff = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        const lum = rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114;
        const isWhite = lum > thresh;
        if (isWhite) {
          out[rowOff + (x >> 3)] |= 0x80 >> (x & 7);
        }
        if (mutateForPreview) {
          const v = isWhite ? 255 : 0;
          rgba[idx] = v;
          rgba[idx + 1] = v;
          rgba[idx + 2] = v;
          rgba[idx + 3] = 255;
        }
      }
    }
    return out;
  }

  /**
   * Builds a binary `.xtc` (XTC2 Zlib 400x224 1-bit) Uint8Array directly readable
   * by Folio's native C blitter (`c_src/epub_bridge.c`).
   */
  function encodeXtc2Container(compressedPages, chapters) {
    const totalPages = compressedPages.length;
    const metadata = {
      pages: totalPages,
      pageH: XTC_PAGE_H,
      chapters: (chapters || []).map(function (ch) {
        return {
          title: String(ch.title || 'Section').replace(/["\\\r\n\t]/g, ' ').trim(),
          index: Math.max(1, Math.floor(ch.index || 1)),
        };
      }),
    };
    const headerBytes = textEncoder.encode(JSON.stringify(metadata) + '\n---XTC2---\n');
    const lutBytes = new Uint8Array(totalPages * 8);
    const lutView = new DataView(lutBytes.buffer);

    let runningOffset = 0;
    let totalPayload = 0;
    for (let i = 0; i < totalPages; i++) {
      const len = compressedPages[i].byteLength;
      lutView.setUint32(i * 8, runningOffset, true);
      lutView.setUint32(i * 8 + 4, len, true);
      runningOffset += len;
      totalPayload += len;
    }

    const out = new Uint8Array(headerBytes.byteLength + lutBytes.byteLength + totalPayload);
    out.set(headerBytes, 0);
    out.set(lutBytes, headerBytes.byteLength);

    let cursor = headerBytes.byteLength + lutBytes.byteLength;
    for (let i = 0; i < totalPages; i++) {
      out.set(compressedPages[i], cursor);
      cursor += compressedPages[i].byteLength;
    }
    return out;
  }

  /* =========================================================================
   * 6. 400x224 TYPESETTER & LIVE 400x240 PLAYDATE 1-BIT SCREEN RENDERER
   * ========================================================================= */
  function getCanvasFontString(style, isHeading) {
    const size = Math.max(15, Math.min(34, Math.round(style.fontSize || 20)));
    const scaledSize = isHeading ? Math.min(36, Math.round(size * 1.12)) : size;
    if (style && style.fontPreset === 'custom' && style.customFontFamily) {
      const weight = isHeading ? '700' : '500';
      return (
        weight +
        ' ' +
        scaledSize +
        'px "' +
        style.customFontFamily.replace(/"/g, '') +
        '", "Noto Serif CJK JP", "Noto Sans", serif'
      );
    }
    const preset = FONT_PRESETS[(style && style.fontPreset) || 'serif-bold'] || FONT_PRESETS['serif-bold'];
    const weight = isHeading ? '700' : preset.weight;
    return weight + ' ' + scaledSize + 'px ' + preset.family;
  }

  function isCjkOrNoSpaceChar(cp) {
    return (
      (cp >= 0x3000 && cp <= 0x30ff) || // CJK punctuation, Hiragana, Katakana
      (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
      (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
      (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility
      (cp >= 0xff00 && cp <= 0xffef) || // Fullwidth forms
      (cp >= 0x0e00 && cp <= 0x0e7f)    // Thai
    );
  }

  // Characters that must stay attached to the preceding glyph (basic kinsoku shori)
  const NO_LINE_START_RE = /^[。、．，！？：；」』）】》〉・ー〜….,!?;:)\]]$/;
  // Opening brackets that should stay attached to the following glyph
  const NO_LINE_END_RE = /^[（「『（【《〈([]$/;

  /**
   * Tokenizes a paragraph into breakable runs supporting both space-delimited scripts
   * (Latin, Cyrillic, Greek, Arabic, Hebrew, Korean, Devanagari) and no-space scripts
   * (Japanese, Chinese, Thai) without inserting artificial spaces between CJK glyphs.
   */
  function tokenizeForWrap(clean) {
    const tokens = [];
    let i = 0;
    while (i < clean.length) {
      const ch = clean[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      const cp = clean.charCodeAt(i);
      if (isCjkOrNoSpaceChar(cp)) {
        let cluster = ch;
        i++;
        // Attach opening bracket to the next character so it doesn't strand at line end
        if (NO_LINE_END_RE.test(ch) && i < clean.length && !/\s/.test(clean[i])) {
          cluster += clean[i];
          i++;
        }
        // Attach trailing closing punctuation (kinsoku) to this glyph
        while (i < clean.length && NO_LINE_START_RE.test(clean[i])) {
          cluster += clean[i];
          i++;
        }
        tokens.push({ text: cluster, spaceBefore: false });
      } else {
        const hadSpaceBefore = i > 0 && /\s/.test(clean[i - 1]);
        let word = '';
        while (i < clean.length && !/\s/.test(clean[i]) && !isCjkOrNoSpaceChar(clean.charCodeAt(i))) {
          word += clean[i];
          i++;
        }
        // Attach immediate CJK closing punctuation if a Latin word precedes it
        while (i < clean.length && NO_LINE_START_RE.test(clean[i])) {
          word += clean[i];
          i++;
        }
        tokens.push({ text: word, spaceBefore: tokens.length > 0 && hadSpaceBefore });
      }
    }
    return tokens;
  }

  function wrapParagraphForCtx(ctx, text, maxWidth, firstLineIndent) {
    const clean = text.replace(/\u00AD/g, '').trim();
    if (!clean) return [];

    const tokens = tokenizeForWrap(clean);
    if (tokens.length === 0) return [];

    const lines = [];
    let currentLine = '';
    let isFirst = true;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const availWidth = isFirst ? maxWidth - firstLineIndent : maxWidth;
      const sep = currentLine && tok.spaceBefore ? ' ' : '';
      const candidate = currentLine ? currentLine + sep + tok.text : tok.text;

      if (ctx.measureText(candidate).width <= availWidth) {
        currentLine = candidate;
      } else if (!currentLine) {
        // Hard-break an oversized single token cleanly
        let chunk = '';
        for (let c = 0; c < tok.text.length; c++) {
          if (ctx.measureText(chunk + tok.text[c]).width > availWidth && chunk.length > 0) {
            lines.push({ text: chunk, indent: isFirst ? firstLineIndent : 0 });
            isFirst = false;
            chunk = tok.text[c];
          } else {
            chunk += tok.text[c];
          }
        }
        currentLine = chunk;
      } else {
        lines.push({ text: currentLine, indent: isFirst ? firstLineIndent : 0 });
        isFirst = false;
        currentLine = tok.text;
      }
    }

    if (currentLine) {
      lines.push({ text: currentLine, indent: isFirst ? firstLineIndent : 0 });
    }
    return lines;
  }

  function resolveTextDirection(book, style) {
    if (style && (style.direction === 'rtl' || style.direction === 'ltr')) {
      return style.direction;
    }
    const preset = style && FONT_PRESETS[style.fontPreset];
    if (preset && preset.dir === 'rtl') return 'rtl';
    if (book && book.detectedScript && book.detectedScript.isRtl) return 'rtl';
    if (book && book.body && detectDocumentScript(book.body).isRtl) return 'rtl';
    return 'ltr';
  }

  function paginateBookForCanvas(book, style, measureCtx) {
    const fontSize = Math.max(15, Math.min(34, Math.round(style.fontSize || 20)));
    const lineHeight = Math.round(fontSize * (SPACING_MULT[style.spacing] || SPACING_MULT.normal));
    const marginX = MARGIN_PX[style.margins] || MARGIN_PX.standard;
    const marginTop = 10;
    const marginBottom = 8;
    const maxWidth = XTC_SCREEN_W - marginX * 2;
    const maxY = XTC_PAGE_H - marginBottom;
    const paraGap = Math.max(6, Math.round(lineHeight * 0.34));
    const indentPx = style.indent !== false ? Math.round(fontSize * 0.7) : 0;
    const dir = resolveTextDirection(book, style);

    const rawParas = book.body
      .split(/\n{2,}/)
      .map(function (p) {
        return p.trim();
      })
      .filter(Boolean);

    const pages = [];
    const pageChapters = [];
    let currentLines = [];
    let y = marginTop;
    let activeChapterTitle = (book.chapters[0] && book.chapters[0].title) || book.title;
    let prevWasHeading = false;

    function pushPage() {
      if (currentLines.length > 0) {
        pages.push({
          lines: currentLines,
          chapterTitle: activeChapterTitle,
          dir: dir,
        });
        currentLines = [];
      }
      y = marginTop;
    }

    for (let i = 0; i < rawParas.length; i++) {
      const para = rawParas[i];
      const isHeading = para.startsWith('*') && para.endsWith('*') && para.length > 2;
      const cleanPara = isHeading ? para.slice(1, -1).trim() : para;

      if (isHeading) {
        if (currentLines.length > 0 && y + lineHeight * 2 > maxY) {
          pushPage();
        }
        activeChapterTitle = cleanPara.slice(0, 92);
        pageChapters.push({
          title: activeChapterTitle,
          index: pages.length + 1,
        });
      }

      measureCtx.font = getCanvasFontString(style, isHeading);
      const useIndent = !isHeading && !prevWasHeading ? indentPx : 0;
      const wrapped = wrapParagraphForCtx(measureCtx, cleanPara, maxWidth, useIndent);

      const headingLines = [];
      let headingMaxW = 0;

      for (let l = 0; l < wrapped.length; l++) {
        if (y + lineHeight > maxY && currentLines.length > 0) {
          pushPage();
        }
        let lineX =
          dir === 'rtl'
            ? XTC_SCREEN_W - marginX - wrapped[l].indent
            : marginX + wrapped[l].indent;
        let align = dir === 'rtl' ? 'right' : 'left';
        if (isHeading) {
          const w = measureCtx.measureText(wrapped[l].text).width;
          if (w > headingMaxW) headingMaxW = w;
          lineX = Math.floor(XTC_SCREEN_W / 2);
          align = 'center';
        }
        const entry = {
          text: wrapped[l].text,
          x: lineX,
          y: y,
          isHeading: isHeading,
          align: align,
          dir: dir,
        };
        currentLines.push(entry);
        if (isHeading) headingLines.push(entry);
        y += lineHeight;
      }

      if (isHeading && headingLines.length > 0) {
        const ruleW = Math.min(140, Math.max(48, Math.floor(headingMaxW * 0.65)));
        const ruleY = y + 2;
        if (ruleY < maxY) {
          headingLines[headingLines.length - 1].rule = {
            x: Math.floor((XTC_SCREEN_W - ruleW) / 2),
            y: ruleY,
            w: ruleW,
          };
        }
        y += 8;
      }

      prevWasHeading = isHeading;
      y += paraGap;
    }

    if (currentLines.length > 0) {
      pushPage();
    }

    if (pages.length === 0) {
      pages.push({ lines: [], chapterTitle: book.title, dir: dir });
    }
    if (pageChapters.length === 0) {
      pageChapters.push({ title: book.title, index: 1 });
    }

    return {
      pages,
      pageChapters,
      lineHeight,
      dir,
    };
  }

  function renderPageTo1BitData(page, style, workCanvas) {
    workCanvas.width = XTC_SCREEN_W;
    workCanvas.height = XTC_PAGE_H;
    const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'top';

    for (let i = 0; i < page.lines.length; i++) {
      const line = page.lines[i];
      ctx.font = getCanvasFontString(style, line.isHeading);
      ctx.direction = line.dir === 'rtl' ? 'rtl' : 'ltr';
      ctx.textAlign = line.align || (line.dir === 'rtl' ? 'right' : 'left');
      ctx.fillText(line.text, line.x, line.y);
      if (line.rule) {
        ctx.fillRect(line.rule.x, line.rule.y, line.rule.w, 1);
      }
    }
    ctx.direction = 'ltr';
    ctx.textAlign = 'left';

    const imageData = ctx.getImageData(0, 0, XTC_SCREEN_W, XTC_PAGE_H);
    const packed = packRgbaTo1Bit(imageData.data, XTC_SCREEN_W, XTC_PAGE_H, style.threshold || 148, true);
    return { packed, imageData };
  }

  /**
   * Computes exact Playdate footer HUD geometry matching `ui.drawDynamicFooterHud()`
   * in `source/main.lua`: 18px strip at y=222..240, chapter title + right status centered
   * in the top 16px, and a 2px progress hairline flush along the bottom edge (y=238..240).
   */
  function computePreviewFooterLayout(page, pageIndex, totalPages, style) {
    const hudH = 18;
    const hudY = XTC_SCREEN_H - hudH; // 222
    const progressBarH = 2;
    const progressBarY = XTC_SCREEN_H - progressBarH; // 238
    const textCenterY = hudY + Math.floor((hudH - progressBarH) / 2); // 230
    const marginX = MARGIN_PX[(style && style.margins) || 'standard'] || MARGIN_PX.standard;
    const safeTotal = Math.max(1, totalPages || 1);
    const safeIdx = Math.max(0, Math.min(safeTotal - 1, pageIndex || 0));
    const pct = safeTotal > 1 ? Math.round(((safeIdx + 1) / safeTotal) * 100) : 100;
    const progressBarW = Math.max(2, Math.round((pct / 100) * XTC_SCREEN_W));
    const chapterTitle = (page && page.chapterTitle) || 'Folio';
    const rightLabel = 'p.' + (safeIdx + 1) + ' \u00B7 ' + pct + '%';

    return {
      hudH,
      hudY,
      marginX,
      textCenterY,
      progressBarY,
      progressBarH,
      progressBarW,
      pct,
      chapterTitle,
      rightLabel,
    };
  }

  function truncateCanvasText(ctx, text, maxWidth) {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxWidth) return text;
    const ellipsis = '\u2026';
    const ellipsisW = ctx.measureText(ellipsis).width;
    let out = text;
    while (out.length > 1 && ctx.measureText(out).width + ellipsisW > maxWidth) {
      out = out.slice(0, -1);
    }
    return out.trimEnd() + ellipsis;
  }

  /**
   * Renders a full 400x240 Playdate Sharp Memory LCD preview (content + authentic Folio footer)
   * onto a visible preview <canvas>.
   */
  function renderPreviewScreen(previewCanvas, page, pageIndex, totalPages, style, inverted) {
    const workCanvas = document.createElement('canvas');
    const { imageData } = renderPageTo1BitData(page, style, workCanvas);

    // Map binary black/white pixels onto Playdate's reflective Sharp Memory LCD palette
    const bgR = inverted ? 0x1a : 0xb7;
    const bgG = inverted ? 0x19 : 0xb5;
    const bgB = inverted ? 0x18 : 0xad;
    const fgR = inverted ? 0xb7 : 0x1a;
    const fgG = inverted ? 0xb5 : 0x19;
    const fgB = inverted ? 0xad : 0x18;

    const px = imageData.data;
    for (let i = 0; i < px.length; i += 4) {
      const isPaper = px[i] > 127;
      px[i] = isPaper ? bgR : fgR;
      px[i + 1] = isPaper ? bgG : fgG;
      px[i + 2] = isPaper ? bgB : fgB;
      px[i + 3] = 255;
    }

    previewCanvas.width = XTC_SCREEN_W;
    previewCanvas.height = XTC_SCREEN_H;
    const ctx = previewCanvas.getContext('2d');
    ctx.putImageData(imageData, 0, 0);

    // Draw Folio's authentic 18px editorial footer HUD at y=222..240
    // (No top divider; chapter title + page/percent in clean sans; 2px progress bar at y=238..240)
    const hud = computePreviewFooterLayout(page, pageIndex, totalPages, style);
    const paperHex = inverted ? '#1a1918' : '#b7b5ad';
    const inkHex = inverted ? '#b7b5ad' : '#1a1918';

    ctx.fillStyle = paperHex;
    ctx.fillRect(0, hud.hudY, XTC_SCREEN_W, hud.hudH);

    ctx.fillStyle = inkHex;
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';
    ctx.textBaseline = 'middle';

    ctx.textAlign = 'right';
    ctx.fillText(hud.rightLabel, XTC_SCREEN_W - hud.marginX, hud.textCenterY);

    const rightW = ctx.measureText(hud.rightLabel).width;
    const maxChapW = Math.max(40, XTC_SCREEN_W - hud.marginX * 2 - rightW - 12);
    const chapLabel = truncateCanvasText(ctx, hud.chapterTitle, maxChapW);
    ctx.textAlign = 'left';
    ctx.fillText(chapLabel, hud.marginX, hud.textCenterY);

    // 2px editorial progress hairline flush along the bottom edge (below the text)
    ctx.fillRect(0, hud.progressBarY, hud.progressBarW, hud.progressBarH);
  }

  /**
   * Builds a complete XTC2 binary `.xtc` file by rendering & Zlib-compressing every page locally.
   */
  async function buildXtc2File(book, style, onProgress) {
    const workCanvas = document.createElement('canvas');
    const measureCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    const layout = paginateBookForCanvas(book, style, measureCtx);
    const compressedPages = [];

    for (let i = 0; i < layout.pages.length; i++) {
      const { packed } = renderPageTo1BitData(layout.pages[i], style, workCanvas);
      const zipped = await compressZlibBytes(packed);
      compressedPages.push(zipped);

      if (onProgress && (i % 6 === 0 || i === layout.pages.length - 1)) {
        onProgress(i + 1, layout.pages.length);
        // Yield briefly so the browser stays responsive on long novels
        await new Promise(function (resolve) {
          setTimeout(resolve, 0);
        });
      }
    }

    const bytes = encodeXtc2Container(compressedPages, layout.pageChapters);
    return {
      bytes,
      totalPages: layout.pages.length,
      byteLength: bytes.byteLength,
    };
  }

  return {
    XTC_SCREEN_W,
    XTC_SCREEN_H,
    XTC_PAGE_H,
    XTC_ROW_BYTES,
    XTC_PAGE_BYTES,
    FONT_PRESETS,
    SCRIPT_TO_FONT,
    SAMPLE_BOOK,
    detectDocumentScript,
    normalizeZipPath,
    parseZipCentralDirectory,
    readZipEntryBytes,
    readZipEntryText,
    decodeHtmlEntities,
    stripXhtmlToChapter,
    injectSoftHyphens,
    parseEpubBuffer,
    parseTextDocument,
    buildPdbOutput,
    packRgbaTo1Bit,
    compressZlibBytes,
    decompressZlibBytes,
    encodeXtc2Container,
    wrapParagraphForCtx,
    resolveTextDirection,
    paginateBookForCanvas,
    renderPageTo1BitData,
    computePreviewFooterLayout,
    renderPreviewScreen,
    buildXtc2File,
  };
});
