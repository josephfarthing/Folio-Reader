import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { parseBookContent } from './pdbParser';
import { decodePdbImageTo1Bit } from './xtcAndEpub';

import {
  FOLIO_CHARSET as TS_FOLIO_CHARSET,
  sanitizeFontBaseName as tsSanitizeFontBaseName,
  serializePlaydateFnt as tsSerializePlaydateFnt,
  buildZipArchive as tsBuildZipArchive,
} from './fontConverter';

const require = createRequire(import.meta.url);
const FC = require('../../public/site/converter.js');
const FFC = require('../../public/site/font-converter.js');
const FR = require('../../public/site/releases.js');

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Builds a minimal real ZIP archive (mix of Stored & Deflated entries) for testing
 * public/site/converter.js's zero-dependency EPUB reader.
 */
function buildTestZip(files: Array<{ name: string; content: string | Uint8Array; deflate?: boolean }>): ArrayBuffer {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = encoder.encode(f.name);
    const rawBytes = typeof f.content === 'string' ? encoder.encode(f.content) : f.content;
    const compBytes = f.deflate ? new Uint8Array(deflateRawSync(rawBytes)) : rawBytes;
    const method = f.deflate ? 8 : 0;
    const crc = crc32(rawBytes);

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfv = new DataView(lfh.buffer);
    lfv.setUint32(0, 0x04034b50, true);
    lfv.setUint16(4, 20, true);
    lfv.setUint16(8, method, true);
    lfv.setUint32(14, crc, true);
    lfv.setUint32(18, compBytes.length, true);
    lfv.setUint32(22, rawBytes.length, true);
    lfv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cdh.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, method, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, compBytes.length, true);
    cdv.setUint32(24, rawBytes.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    localParts.push(lfh, compBytes);
    cdParts.push(cdh);
    offset += lfh.length + compBytes.length;
  }

  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out.buffer;
}

test('static converter unpacks deflated EPUB, skips <rootfiles>, preserves <header>, and builds valid Folio .pdb', async () => {
  const epubBuf = buildTestZip([
    { name: 'mimetype', content: 'application/epub+zip', deflate: false },
    {
      name: 'META-INF/container.xml',
      deflate: true,
      content: `<?xml version="1.0" encoding="UTF-8"?>
        <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
          <rootfiles>
            <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
          </rootfiles>
        </container>`,
    },
    {
      name: 'OEBPS/content.opf',
      deflate: true,
      content: `<?xml version="1.0" encoding="UTF-8"?>
        <package version="3.0">
          <metadata><dc:title>The Pocket Lighthouse</dc:title></metadata>
          <manifest>
            <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine>
            <itemref idref="ch1"/>
            <itemref idref="ch2"/>
          </spine>
        </package>`,
    },
    {
      name: 'OEBPS/text/ch1.xhtml',
      deflate: true,
      content: `<html><head><title>Ignored</title><style>p{color:black}</style></head>
        <body><header><h1>Chapter One: Fog</h1></header>
        <p>Morning light &mdash; crisp &amp; bright &#x201C;across the harbor.&#x201D;</p></body></html>`,
    },
    {
      name: 'OEBPS/text/ch2.xhtml',
      deflate: true,
      content: `<html><head><title/></head>
        <body><h2>Chapter Two: Lantern</h2>
        <p>A steady beam guided every vessel safely home.</p></body></html>`,
    },
  ]);

  const book = await FC.parseEpubBuffer(epubBuf, 'lighthouse.epub', { softHyphens: true });
  assert.equal(book.title, 'The Pocket Lighthouse');
  assert.equal(book.chapters.length, 2);
  assert.equal(book.chapters[0].title, 'Chapter One: Fog');
  assert.equal(book.chapters[1].title, 'Chapter Two: Lantern');
  assert.match(book.body, /\*Chapter One: Fog\*/);
  assert.match(book.body, /Morning light \u2014 crisp & bright/);
  assert.doesNotMatch(book.body, /Ignored|color:black/);

  const pdb = FC.buildPdbOutput(book);
  assert.ok(pdb.text.includes('\n---PDB---\n'));

  // Verify Folio's main PDB parser reads it cleanly with matching chapter count
  const parsed = parseBookContent(pdb.text, true);
  assert.equal(parsed.isPDB, true);
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.chapters[0].title, 'Chapter One: Fog');
  assert.equal(parsed.chapters[1].title, 'Chapter Two: Lantern');
});

test('static converter parses Markdown/Text sample and encodes roundtrip-valid XTC2 Zlib container', async () => {
  const sample = FC.parseTextDocument(FC.SAMPLE_BOOK.text, FC.SAMPLE_BOOK.fileName, {
    softHyphens: false,
    collapseNewlines: true,
  });
  assert.equal(sample.chapters.length, 3);
  assert.equal(sample.chapters[0].title, 'Chapter 1: Paper and Daylight');

  // Create a synthetic 400x224 RGBA frame with a black horizontal stripe
  const rgba = new Uint8ClampedArray(FC.XTC_SCREEN_W * FC.XTC_PAGE_H * 4);
  rgba.fill(255);
  for (let x = 0; x < 16; x++) {
    const idx = (5 * FC.XTC_SCREEN_W + x) * 4;
    rgba[idx] = 0;
    rgba[idx + 1] = 0;
    rgba[idx + 2] = 0;
  }

  const packed = FC.packRgbaTo1Bit(rgba, FC.XTC_SCREEN_W, FC.XTC_PAGE_H, 148, false);
  assert.equal(packed.byteLength, 11200);
  // Row 5, first 2 bytes (16 black pixels) must be 0x00; byte 2 (white pixels) must be 0xFF
  assert.equal(packed[5 * 50], 0x00);
  assert.equal(packed[5 * 50 + 1], 0x00);
  assert.equal(packed[5 * 50 + 2], 0xff);

  const compressed = await FC.compressZlibBytes(packed);
  assert.ok(compressed.byteLength < 500);
  // RFC 1950 zlib header check (CMF low nibble = 8 for deflate)
  assert.equal(compressed[0] & 0x0f, 8);

  const container = FC.encodeXtc2Container([compressed], [{ title: 'Page 1', index: 1 }]);
  const textHead = new TextDecoder().decode(container.subarray(0, 128));
  const sepIdx = textHead.indexOf('\n---XTC2---\n');
  assert.ok(sepIdx > 0);

  const lutOffset = sepIdx + 12;
  const view = new DataView(container.buffer, container.byteOffset, container.byteLength);
  assert.equal(view.getUint32(lutOffset, true), 0);
  assert.equal(view.getUint32(lutOffset + 4, true), compressed.byteLength);

  const payload = container.subarray(lutOffset + 8, lutOffset + 8 + compressed.byteLength);
  const inflated = await FC.decompressZlibBytes(payload);
  assert.equal(inflated.byteLength, 11200);
  assert.equal(inflated[5 * 50], 0x00);
  assert.equal(inflated[5 * 50 + 2], 0xff);
});

test('GitHub release resolver prefers .pdx.zip bundles over other assets and formats metadata', () => {
  const versioned = FR.resolveGitHubReleaseDownload(
    {
      tag_name: 'v1.0.15',
      html_url: 'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.15',
      published_at: '2026-12-18T12:00:00Z',
      assets: [
        {
          name: 'notes.zip',
          size: 4200,
          browser_download_url:
            'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.15/notes.zip',
        },
        {
          name: 'Folio-1.0.15.pdx.zip',
          size: 2516582,
          browser_download_url:
            'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.15/Folio-1.0.15.pdx.zip',
        },
      ],
    },
    'josephfarthing/Folio-Reader'
  );

  assert.equal(versioned.hasDirectAsset, true);
  assert.equal(versioned.version, 'v1.0.15');
  assert.equal(versioned.assetName, 'Folio-1.0.15.pdx.zip');
  assert.equal(versioned.assetSizeLabel, '2.4 MB');
  assert.equal(
    versioned.downloadUrl,
    'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.15/Folio-1.0.15.pdx.zip'
  );
  assert.equal(
    versioned.releaseUrl,
    'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.15'
  );

  // Exact Folio.pdx.zip wins even if another .pdx.zip appears first
  const exactPreferred = FR.resolveGitHubReleaseDownload(
    {
      tag_name: 'v1.0.16',
      html_url: 'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.16',
      assets: [
        {
          name: 'Folio-debug.pdx.zip',
          size: 1000,
          browser_download_url:
            'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.16/Folio-debug.pdx.zip',
        },
        {
          name: 'Folio.pdx.zip',
          size: 1200,
          browser_download_url:
            'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.16/Folio.pdx.zip',
        },
      ],
    },
    'josephfarthing/Folio-Reader'
  );
  assert.equal(exactPreferred.assetName, 'Folio.pdx.zip');
});

test('GitHub release resolver rejects untrusted URLs and falls back cleanly on drafts or missing assets', () => {
  const noAssets = FR.resolveGitHubReleaseDownload(
    {
      tag_name: 'v1.0.15',
      html_url: 'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.15',
      assets: [
        {
          name: 'Folio.pdx.zip',
          size: 1024,
          browser_download_url: 'https://evil.example.com/Folio.pdx.zip',
        },
        {
          name: 'README.txt',
          size: 200,
          browser_download_url:
            'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.15/README.txt',
        },
      ],
    },
    'josephfarthing/Folio-Reader'
  );
  assert.equal(noAssets.hasDirectAsset, false);
  assert.equal(
    noAssets.downloadUrl,
    'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.15'
  );

  const draft = FR.resolveGitHubReleaseDownload(
    {
      draft: true,
      tag_name: 'v2.0.0-draft',
      html_url: 'https://github.com/josephfarthing/Folio-Reader/releases/tag/v2.0.0-draft',
    },
    'josephfarthing/Folio-Reader'
  );
  assert.equal(draft.hasDirectAsset, false);
  assert.equal(draft.version, '');
  assert.equal(
    draft.downloadUrl,
    'https://github.com/josephfarthing/Folio-Reader/releases/latest'
  );
});

test('fetchLatestGitHubRelease caches responses and falls back to recent releases on 404', async () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  let fetchCount = 0;
  const mockFetch = async (url: string) => {
    fetchCount++;
    if (url.endsWith('/releases/latest')) {
      return { ok: false, status: 404, json: async () => ({ message: 'Not Found' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => [
        { draft: true, tag_name: 'v9.9.9' },
        {
          draft: false,
          prerelease: true,
          tag_name: 'v1.0.15-beta',
          html_url: 'https://github.com/josephfarthing/Folio-Reader/releases/tag/v1.0.15-beta',
          assets: [
            {
              name: 'Folio.pdx.zip',
              size: 860160,
              browser_download_url:
                'https://github.com/josephfarthing/Folio-Reader/releases/download/v1.0.15-beta/Folio.pdx.zip',
            },
          ],
        },
      ],
    };
  };

  const first = await FR.fetchLatestGitHubRelease('josephfarthing/Folio-Reader', {
    fetch: mockFetch,
    storage: mockStorage,
  });
  assert.equal(first.version, 'v1.0.15-beta');
  assert.equal(first.hasDirectAsset, true);
  assert.equal(first.assetSizeLabel, '840.0 KB');
  assert.equal(fetchCount, 2);

  // Second call hits session cache with zero extra network calls
  const second = await FR.fetchLatestGitHubRelease('josephfarthing/Folio-Reader', {
    fetch: mockFetch,
    storage: mockStorage,
  });
  assert.equal(second.downloadUrl, first.downloadUrl);
  assert.equal(fetchCount, 2);
});

test('preview footer HUD places 2px progress bar flush at bottom edge below chapter name and percent', () => {
  const hud = FC.computePreviewFooterLayout(
    { chapterTitle: 'Chapter 1: Paper and Daylight' },
    1,
    8,
    { margins: 'standard' }
  );

  assert.equal(hud.hudH, 18);
  assert.equal(hud.hudY, 222);
  assert.equal(hud.marginX, 16);
  assert.equal(hud.progressBarH, 2);
  assert.equal(hud.progressBarY, 238);
  assert.ok(
    hud.textCenterY < hud.progressBarY,
    'Chapter name and percent text must sit above the bottom progress bar'
  );
  assert.equal(hud.rightLabel, 'p.2 · 25%');
  assert.equal(hud.progressBarW, 100);
});

test('detectDocumentScript identifies non-Latin scripts and recommends matching XTC font presets', () => {
  const ja = FC.detectDocumentScript('吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。');
  assert.equal(ja.script, 'ja');
  assert.equal(ja.isNonLatin, true);
  assert.equal(ja.isRtl, false);
  assert.equal(ja.recommendedFont, 'ja-mincho');

  const zh = FC.detectDocumentScript('天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。寒来暑往，秋收冬藏。');
  assert.equal(zh.script, 'zh');
  assert.equal(zh.recommendedFont, 'zh-song');

  const ko = FC.detectDocumentScript('하늘을 우러러 한 점 부끄럼이 없기를 잎새에 이는 바람에도 나는 괴로워했다.');
  assert.equal(ko.script, 'ko');
  assert.equal(ko.recommendedFont, 'ko-serif');

  const ar = FC.detectDocumentScript('كان يا ما كان في قديم الزمان مدينة هادئة على ضفاف البحر الأبيض.');
  assert.equal(ar.script, 'ar');
  assert.equal(ar.isRtl, true);
  assert.equal(ar.recommendedFont, 'arabic-naskh');

  const he = FC.detectDocumentScript('בראשית ברא אלהים את השמים ואת הארץ והארץ היתה תהו ובהו.');
  assert.equal(he.script, 'he');
  assert.equal(he.isRtl, true);
  assert.equal(he.recommendedFont, 'hebrew-serif');

  const cyrl = FC.detectDocumentScript('Рефлективний монохромний екран набагато ближчий до чорнила на папері, зберігаючи літери ї, є та ґ.');
  assert.equal(cyrl.script, 'cyrl');
  assert.equal(cyrl.recommendedFont, 'ukrainian-serif');

  const grek = FC.detectDocumentScript('Μια ανακλαστική μονόχρωμη οθόνη μοιάζει πολύ περισσότερο με μελάνι σε χαρτί.');
  assert.equal(grek.script, 'grek');
  assert.equal(grek.recommendedFont, 'greek-serif');

  const latin = FC.detectDocumentScript('Call me Ishmael. Some years ago—never mind how long precisely.');
  assert.equal(latin.script, 'latin');
  assert.equal(latin.isNonLatin, false);
});

test('getSampleBookForPreset provides authentic preview text for every non-Latin alphabet (using Ukrainian and Greek)', () => {
  const expected: Array<[string, string]> = [
    ['ja-mincho', 'ja'],
    ['ja-gothic', 'ja'],
    ['zh-song', 'zh'],
    ['zh-hei', 'zh'],
    ['ko-serif', 'ko'],
    ['arabic-naskh', 'ar'],
    ['hebrew-serif', 'he'],
    ['ukrainian-serif', 'cyrl'],
    ['greek-serif', 'grek'],
    ['devanagari-sans', 'deva'],
    ['thai-sans', 'thai'],
    ['serif-bold', 'latin'],
  ];

  for (const [presetId, expectedScript] of expected) {
    const sample = FC.getSampleBookForPreset(presetId);
    assert.ok(sample && sample.text.length > 40, `Expected sample text for ${presetId}`);
    const detected = FC.detectDocumentScript(sample.text);
    assert.equal(
      detected.script,
      expectedScript,
      `Sample text for ${presetId} should detect as ${expectedScript}, got ${detected.script}`
    );
  }

  // Verify Ukrainian sample specifically uses Ukrainian orthography (і / ї / є)
  const ukSample = FC.getSampleBookForPreset('ukrainian-serif');
  assert.match(ukSample.text, /[іїєґ]/i);
});

test('XTC typesetter wraps CJK without artificial spaces, respects kinsoku punctuation, and lays out Arabic RTL', () => {
  // Deterministic monospace stub ctx: each character is 16px wide
  const stubCtx = {
    font: '',
    measureText: (s: string) => ({ width: s.length * 16 }),
  };

  const jaLines = FC.wrapParagraphForCtx(
    stubCtx,
    '吾輩は猫である。名前はまだ無い。どこで生れたか見当がつかぬ。',
    112, // 7 chars per line
    0
  );
  assert.ok(jaLines.length >= 3);
  for (const line of jaLines) {
    assert.ok(!line.text.includes(' '), 'CJK lines must not gain artificial ASCII spaces');
    assert.ok(
      !/^[。、！？）」』]/.test(line.text),
      `Line must not start with closing CJK punctuation: ${line.text}`
    );
  }

  const arBook = FC.parseTextDocument(
    '# الفصل الأول\n\nكان يا ما كان في قديم الزمان مدينة هادئة على ضفاف البحر.',
    'arabic_story.txt',
    { softHyphens: false, collapseNewlines: true }
  );
  const arLayout = FC.paginateBookForCanvas(
    arBook,
    { fontPreset: 'arabic-naskh', fontSize: 20, spacing: 'normal', margins: 'standard', direction: 'auto' },
    stubCtx
  );
  assert.equal(arLayout.dir, 'rtl');
  const bodyLine = arLayout.pages[0].lines.find((l: { isHeading: boolean }) => !l.isHeading);
  assert.ok(bodyLine);
  assert.equal(bodyLine.align, 'right');
  assert.equal(bodyLine.dir, 'rtl');
  assert.equal(bodyLine.x, FC.XTC_SCREEN_W - 16);
});

test('static converter parses EPUB3 nav.xhtml & EPUB2 toc.ncx including multi-chapter #fragment anchors and rejects DRM', async () => {
  // 1. EPUB3 with nested <nav>, role="doc-toc", and 3 chapters inside one XHTML spine file
  const epub3Buf = buildTestZip([
    { name: 'mimetype', content: 'application/epub+zip', deflate: false },
    {
      name: 'META-INF/container.xml',
      deflate: true,
      content: `<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    },
    {
      name: 'OEBPS/content.opf',
      deflate: true,
      content: `<package version="3.0">
        <metadata><dc:title>Collected Voyages</dc:title></metadata>
        <manifest>
          <item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>
          <item id="book" href="text/all.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine><itemref idref="book"/></spine>
      </package>`,
    },
    {
      name: 'OEBPS/nav.xhtml',
      deflate: true,
      content: `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
        <nav epub:type="landmarks"><ol><li><a href="text/all.xhtml">Start</a></li></ol></nav>
        <nav role="doc-toc"><ol>
          <li><a href="text/all.xhtml#c1">I. Departure</a></li>
          <li><nav><ol><li><a href="text/all.xhtml#c2">II. Storm at Sea</a></li></ol></nav></li>
          <li><a href="text/all.xhtml#c3">III. Landfall</a></li>
        </ol></nav>
      </body></html>`,
    },
    {
      name: 'OEBPS/text/all.xhtml',
      deflate: true,
      content: `<html><body>
        <section id="c1"><h1>Departure</h1><p>We cast off at dawn with fair winds.</p></section>
        <section id="c2"><h1>Storm</h1><blockquote><p>Hold fast the helm!</p></blockquote><hr/></section>
        <a name="c3"></a><h1>Landfall</h1><ul><li>Drop anchor</li><li>Lower boats</li></ul>
      </body></html>`,
    },
  ]);

  const book3 = await FC.parseEpubBuffer(epub3Buf, 'voyages.epub', { softHyphens: false });
  assert.equal(book3.chapters.length, 3);
  assert.deepEqual(
    book3.chapters.map((c: { title: string }) => c.title),
    ['I. Departure', 'II. Storm at Sea', 'III. Landfall']
  );
  assert.ok(book3.chapters[0].index < book3.chapters[1].index);
  assert.ok(book3.chapters[1].index < book3.chapters[2].index);
  assert.match(book3.body, /> Hold fast the helm!/);
  assert.match(book3.body, /\* \* \*/);
  assert.match(book3.body, /• Drop anchor/);

  const pdb3 = FC.buildPdbOutput(book3);
  const parsed3 = parseBookContent(pdb3.text, true);
  assert.equal(parsed3.chapters.length, 3);
  assert.equal(parsed3.chapters[2].title, 'III. Landfall');

  // 2. EPUB2 toc.ncx with #fragment anchors and benign IDPF font obfuscation
  const epub2Buf = buildTestZip([
    { name: 'META-INF/container.xml', content: `<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>` },
    {
      name: 'META-INF/encryption.xml',
      content: `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>`,
    },
    {
      name: 'book.opf',
      content: `<package version="2.0"><manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        <item id="main" href="main.xhtml" media-type="application/xhtml+xml"/>
      </manifest><spine toc="ncx"><itemref idref="main"/></spine></package>`,
    },
    {
      name: 'toc.ncx',
      content: `<ncx><navMap>
        <navPoint id="p1"><navLabel><text>Part One</text></navLabel><content src="main.xhtml#s1"/></navPoint>
        <navPoint id="p2"><navLabel><text>Part Two</text></navLabel><content src="main.xhtml#s2"/></navPoint>
      </navMap></ncx>`,
    },
    {
      name: 'main.xhtml',
      content: `<html><body><div id="s1"><p>Opening scene.</p></div><div id="s2"><p>Closing scene.</p></div></body></html>`,
    },
  ]);
  const book2 = await FC.parseEpubBuffer(epub2Buf, 'two_parts.epub', { softHyphens: false });
  assert.equal(book2.chapters.length, 2);
  assert.deepEqual(
    book2.chapters.map((c: { title: string }) => c.title),
    ['Part One', 'Part Two']
  );

  // 3. Content DRM encryption.xml is rejected with clear message
  const drmBuf = buildTestZip([
    { name: 'META-INF/container.xml', content: `<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>` },
    {
      name: 'META-INF/encryption.xml',
      content: `<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>`,
    },
    {
      name: 'book.opf',
      content: `<package version="2.0"><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`,
    },
    { name: 'c1.xhtml', content: `<html><body><p>Encrypted</p></body></html>` },
  ]);
  await assert.rejects(
    () => FC.parseEpubBuffer(drmBuf, 'locked.epub', { softHyphens: false }),
    /DRM/i
  );
});

test('Playdate Font Converter serializes spec-valid .fnt, filters -- kerning, builds valid ZIP, and exposes 1-bit presets', () => {
  // New 1-bit hinted presets are registered in Book Converter too, and DejaVu Serif is the Latin default
  assert.ok(FC.FONT_PRESETS['dejavu-serif']);
  assert.ok(FC.FONT_PRESETS['dejavu-serif-bold']);
  assert.ok(FC.FONT_PRESETS['pt-serif']);
  assert.ok(FC.FONT_PRESETS['pt-serif-bold']);
  assert.ok(FC.FONT_PRESETS['pt-sans']);
  assert.ok(FC.FONT_PRESETS['liberation-serif']);
  assert.ok(FC.FONT_PRESETS['liberation-serif-bold']);
  assert.ok(FC.FONT_PRESETS['liberation-sans']);
  assert.ok(FC.FONT_PRESETS['ubuntu']);
  assert.ok(FC.FONT_PRESETS['dejavu-sans']);
  assert.equal(FC.detectDocumentScript('Call me Ishmael.').recommendedFont, 'dejavu-serif');

  // Exact 272-glyph Folio charset (16x17) and 95-glyph ASCII charset with zero duplicates
  assert.equal(FFC.FOLIO_CHARSET.length, 272);
  assert.equal(new Set(FFC.FOLIO_CHARSET).size, 272);
  assert.equal(FFC.ASCII_CHARS.length, 95);
  assert.equal(TS_FOLIO_CHARSET.length, 272);
  assert.deepEqual(FFC.FOLIO_CHARSET, TS_FOLIO_CHARSET);

  // Sanitizer and cell dimension calculation
  assert.equal(FFC.sanitizeFontBaseName('eb-garamond_regular.ttf'), 'EbGaramondRegular');
  assert.equal(tsSanitizeFontBaseName('  my_font!.woff2 '), 'MyFont');
  assert.deepEqual(FFC.computeCellDimensions(28), { cellW: 30, cellH: 28 });
  assert.deepEqual(FFC.computeCellDimensions(33), { cellW: 36, cellH: 33 });
  const customDims = FFC.computeCellDimensions(22);
  assert.equal(customDims.cellH, 22);
  assert.ok(customDims.cellW >= 24 && customDims.cellW % 2 === 0);

  // Kerning safety rejects Playdate comment token '--' and spaces
  assert.equal(FFC.isSafeKernPair('-', '-'), false);
  assert.equal(FFC.isSafeKernPair(' ', 'A'), false);
  assert.equal(FFC.isSafeKernPair('T', 'o'), true);
  assert.equal(FFC.isSafeKernPair('r', ','), true);
  assert.equal(FFC.isSafeKernPair('T', 'ä'), true);

  // .fnt serialization strictly emits tracking -> space & glyphs -> safe non-zero kerns
  const widths = new Map<string, number>([
    [' ', 6],
    ['A', 14],
    ['V', 13],
    ['-', 8],
  ]);
  const kerns = [
    { pair: 'AV', delta: -2 },
    { pair: '--', delta: -1 },
    { pair: 'VA', delta: 0 },
  ];
  const fntStatic = FFC.serializePlaydateFnt([' ', 'A', 'V', '-'], widths, kerns, 0);
  const fntTs = tsSerializePlaydateFnt([' ', 'A', 'V', '-'], widths, kerns, 0);
  assert.equal(fntStatic, fntTs);
  assert.equal(fntStatic, 'tracking=0\nspace\t6\nA\t14\nV\t13\n-\t8\nAV\t-2\n');

  // Pure-JS ZIP archive builder emits valid PKZIP structure readable by standard ZIP parsers
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const zipStatic = FFC.buildZipArchive([
    { name: 'Custom-28.fnt', data: fntStatic },
    { name: 'Custom-28-table-30-28.png', data: fakePng },
  ]);
  const zipTs = tsBuildZipArchive([
    { name: 'Custom-28.fnt', data: fntStatic },
    { name: 'Custom-28-table-30-28.png', data: fakePng },
  ]);
  assert.deepEqual(zipStatic, zipTs);
  const dv = new DataView(zipStatic.buffer, zipStatic.byteOffset, zipStatic.byteLength);
  assert.equal(dv.getUint32(0, true), 0x04034b50); // Local File Header signature
  assert.equal(dv.getUint32(zipStatic.byteLength - 22, true), 0x06054b50); // EOCD signature
  assert.equal(dv.getUint16(zipStatic.byteLength - 14, true), 2); // 2 entries
});

test('site converter extracts EPUB2 and EPUB3 footnotes, skips back-links, and emits v4 PDB notes header', async () => {
  const epubBuf = buildTestZip([
    {
      name: 'META-INF/container.xml',
      content: `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    },
    {
      name: 'OEBPS/content.opf',
      content: `<package version="2.0"><manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        <item id="end" href="endnotes.xhtml" media-type="application/xhtml+xml"/>
      </manifest><spine toc="ncx"><itemref idref="ch1"/><itemref idref="end"/></spine></package>`,
    },
    {
      name: 'OEBPS/toc.ncx',
      content: `<ncx><navMap><navPoint id="n1"><navLabel><text>Chapter One</text></navLabel><content src="ch1.xhtml"/></navPoint></navMap></ncx>`,
    },
    {
      name: 'OEBPS/ch1.xhtml',
      content: `<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
        <h1>Chapter One</h1>
        <p>The Librarian said Ook<a id="r1" href="endnotes.xhtml#fn1">*</a> and adjusted his glasses.</p>
        <p>Rincewind ran faster<sup><a id="r2" href="endnotes.xhtml#fn2">2</a></sup> than usual.</p>
        <p>The luggage followed<a epub:type="noteref" href="#fn3">3</a> faithfully.</p>
        <p>Nanny Ogg winked<a id="r4" href="endnotes.xhtml#fn4">[4]</a> at the room.</p>
        <aside epub:type="footnote" id="fn3"><p>3. On hundreds of little legs.</p></aside>
      </body></html>`,
    },
    {
      name: 'OEBPS/endnotes.xhtml',
      content: `<html><body>
        <p id="fn1">* Which translates loosely as "mind the banana." <a href="ch1.xhtml#r1">↑</a></p>
        <div id="fn2"><p>2. Which is saying something.</p><a href="ch1.xhtml#r2">↩</a></div>
        <p><a id="fn4" href="ch1.xhtml#r4">[4]</a> Everyone immediately looked away.</p>
      </body></html>`,
    },
  ]);

  const parsed = await FC.parseEpubBuffer(epubBuf, 'discworld_sample.epub', { softHyphens: false });
  assert.equal(parsed.notes.length, 4);
  assert.deepEqual(
    parsed.notes.map((n: { mark: string }) => n.mark),
    ['*', '2', '3', '[4]']
  );
  assert.equal(parsed.notes[0].text, 'Which translates loosely as "mind the banana."');
  assert.equal(parsed.notes[1].text, 'Which is saying something.');
  assert.equal(parsed.notes[2].text, 'On hundreds of little legs.');
  assert.equal(parsed.notes[3].text, 'Everyone immediately looked away.');

  const pdbOut = FC.buildPdbOutput(parsed);
  const pdbText = pdbOut.text;
  assert.ok(pdbText.startsWith('{"v":5,"chapters":'), 'PDB with footnotes should emit v5 header');
  const roundTripped = parseBookContent(pdbText, true);
  assert.equal(roundTripped.notes.length, 4);
  assert.equal(roundTripped.notes[0].mark, '*');
  assert.equal(roundTripped.notes[0].text, 'Which translates loosely as "mind the banana."');
  assert.equal(roundTripped.notes[3].text, 'Everyone immediately looked away.');
});

test('site converter extracts inline EPUB images into PDB v5 header without hyphenating image markers', async () => {
  // Build a minimal 100x36 black-ink-on-transparent PNG
  const w = 100;
  const h = 36;
  const raw = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    for (let x = 0; x < w; x++) {
      if (y >= 8 && y < 28 && x >= 10 && x < 90 && (y === 8 || y === 27 || x === 10 || x === 89 || x % 9 === 0)) {
        const o = y * (1 + w * 4) + 1 + x * 4;
        raw[o] = 10;
        raw[o + 1] = 10;
        raw[o + 2] = 10;
        raw[o + 3] = 255;
      }
    }
  }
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', new Uint8Array(deflateSync(raw))), makeChunk('IEND', new Uint8Array(0))];
  const png = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    png.set(p, pos);
    pos += p.length;
  }

  const epubBuf = buildTestZip([
    {
      name: 'META-INF/container.xml',
      content: `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
    },
    {
      name: 'OEBPS/content.opf',
      content: `<package version="2.0"><manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
        <item id="img1" href="img/note.png" media-type="image/png"/>
      </manifest><spine toc="ncx"><itemref idref="ch1"/></spine></package>`,
    },
    {
      name: 'OEBPS/toc.ncx',
      content: `<ncx><navMap><navPoint id="n1"><navLabel><text>Chapter 1</text></navLabel><content src="ch1.xhtml"/></navPoint></navMap></ncx>`,
    },
    {
      name: 'OEBPS/img/note.png',
      content: png,
    },
    {
      name: 'OEBPS/ch1.xhtml',
      content: `<html><body>
        <h1>Chapter 1</h1>
        <p>A handwritten notice appeared on the wall:</p>
        <p><img src="img/note.png" alt="EXTRAORDINARY HANDWRITTEN PROCLAMATION"/></p>
        <p>Everyone stared at it silently.</p>
      </body></html>`,
    },
  ]);

  const parsed = await FC.parseEpubBuffer(epubBuf, 'note_sample.epub', { softHyphens: true });
  assert.equal(parsed.images.length, 1);
  assert.ok(parsed.images[0].w > 0 && parsed.images[0].h > 0 && parsed.images[0].b.length > 0);
  assert.ok(
    parsed.body.includes('\u0006IMG:1|EXTRAORDINARY HANDWRITTEN PROCLAMATION'),
    'Soft hyphen injection must never corrupt \\x06IMG: markers or alt text'
  );

  const pdbOut = FC.buildPdbOutput(parsed);
  assert.ok(pdbOut.text.startsWith('{"v":5,"chapters":'));
  const rt = parseBookContent(pdbOut.text, true);
  assert.equal(rt.images.length, 1);
  const decoded = decodePdbImageTo1Bit(rt.images[0]);
  assert.ok(decoded && decoded.length === Math.ceil(rt.images[0].w / 8) * rt.images[0].h);
});

test('XTC typesetter force-hyphenates oversized Latin words both at line start and mid-paragraph without overflow', () => {
  const mockCtx = {
    measureText: (s: string) => ({ width: s.length * 10 }),
  };
  const monster = 'bcdfghjklmnpqrstvwxyzbcdfghjklmnpqrstvwxyz';
  const maxWidth = 100; // 10 chars per line

  const linesStart = FC.wrapParagraphForCtx(mockCtx, monster, maxWidth, 10);
  assert.ok(linesStart.length >= 5);
  for (let i = 0; i < linesStart.length; i++) {
    const avail = i === 0 ? maxWidth - 10 : maxWidth;
    assert.ok(
      mockCtx.measureText(linesStart[i].text).width <= avail,
      `XTC line ${i} ("${linesStart[i].text}") must fit within ${avail}px`
    );
    if (i < linesStart.length - 1) {
      assert.ok(linesStart[i].text.endsWith('-'), `XTC forced-break line ${i} must end with hyphen`);
    }
  }

  const linesMid = FC.wrapParagraphForCtx(mockCtx, `See ${monster} end.`, maxWidth, 0);
  assert.ok(linesMid.length >= 5);
  for (const ln of linesMid) {
    assert.ok(
      mockCtx.measureText(ln.text).width <= maxWidth,
      `Mid-paragraph XTC line ("${ln.text}") must fit within ${maxWidth}px`
    );
  }
  assert.equal(linesMid[0].text, 'See');
  assert.ok(linesMid[1].text.endsWith('-'));
  assert.ok(linesMid[linesMid.length - 1].text.endsWith('end.'));
});







