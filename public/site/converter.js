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
      label: 'Editorial Bold Serif (Latin)',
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
    'dejavu-serif': {
      label: 'DejaVu Serif (1-Bit Hinted)',
      weight: '400',
      family: '"DejaVu Serif", Georgia, serif',
      dir: 'ltr',
    },
    'dejavu-serif-bold': {
      label: 'DejaVu Serif Bold (1-Bit Thick)',
      weight: '700',
      family: '"DejaVu Serif", Georgia, serif',
      dir: 'ltr',
    },
    'liberation-serif': {
      label: 'Liberation Serif (1-Bit Classic)',
      weight: '400',
      family: '"Liberation Serif", "Times New Roman", Georgia, serif',
      dir: 'ltr',
    },
    'liberation-serif-bold': {
      label: 'Liberation Serif Bold (1-Bit Thick)',
      weight: '700',
      family: '"Liberation Serif", "Times New Roman", Georgia, serif',
      dir: 'ltr',
    },
    'liberation-sans': {
      label: 'Liberation Sans (1-Bit Hinted)',
      weight: '400',
      family: '"Liberation Sans", Arial, Helvetica, sans-serif',
      dir: 'ltr',
    },
    'pt-serif': {
      label: 'PT Serif (1-Bit Literary)',
      weight: '400',
      family: '"PT Serif", Georgia, serif',
      dir: 'ltr',
    },
    'pt-serif-bold': {
      label: 'PT Serif Bold (1-Bit Thick)',
      weight: '700',
      family: '"PT Serif", Georgia, serif',
      dir: 'ltr',
    },
    'pt-sans': {
      label: 'PT Sans (1-Bit Humanist)',
      weight: '400',
      family: '"PT Sans", -apple-system, BlinkMacSystemFont, sans-serif',
      dir: 'ltr',
    },
    'ubuntu': {
      label: 'Ubuntu (1-Bit Warm Sans)',
      weight: '400',
      family: '"Ubuntu", -apple-system, BlinkMacSystemFont, sans-serif',
      dir: 'ltr',
    },
    'dejavu-sans': {
      label: 'DejaVu Sans (1-Bit Hinted)',
      weight: '400',
      family: '"DejaVu Sans", -apple-system, BlinkMacSystemFont, sans-serif',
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
    'ukrainian-serif': {
      label: 'Ukrainian (Cyrillic)',
      weight: '500',
      family: '"PT Serif", Georgia, "Times New Roman", "Noto Serif", "Liberation Serif", serif',
      dir: 'ltr',
      sampleKey: 'uk',
    },
    'greek-serif': {
      label: 'Greek',
      weight: '500',
      family: '"PT Serif", Georgia, "Times New Roman", "Noto Serif", "Liberation Serif", serif',
      dir: 'ltr',
      sampleKey: 'el',
    },
    'cyrillic-greek': {
      label: 'Ukrainian & Greek Serif',
      weight: '500',
      family: '"PT Serif", Georgia, "Times New Roman", "Noto Serif", "Liberation Serif", serif',
      dir: 'ltr',
      sampleKey: 'uk',
    },
    'devanagari-sans': {
      label: 'Devanagari / Indic',
      weight: '500',
      family: '"Kohinoor Devanagari", "Devanagari Sangam MN", "Nirmala UI", "Noto Sans Devanagari", sans-serif',
      dir: 'ltr',
      sampleKey: 'hi',
    },
    'thai-sans': {
      label: 'Thai',
      weight: '500',
      family: '"Thonburi", "Leelawadee UI", "Tahoma", "Noto Sans Thai", sans-serif',
      dir: 'ltr',
      sampleKey: 'th',
    },
  };

  const SCRIPT_TO_FONT = {
    ja: 'ja-mincho',
    zh: 'zh-song',
    ko: 'ko-serif',
    ar: 'arabic-naskh',
    he: 'hebrew-serif',
    cyrl: 'ukrainian-serif',
    grek: 'greek-serif',
    deva: 'devanagari-sans',
    thai: 'thai-sans',
    latin: 'dejavu-serif',
  };

  const SCRIPT_LABELS = {
    ja: 'Japanese',
    zh: 'Chinese',
    ko: 'Korean',
    ar: 'Arabic / Persian',
    he: 'Hebrew',
    cyrl: 'Ukrainian / Cyrillic',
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
    const recommendedFont = SCRIPT_TO_FONT[script] || 'dejavu-serif';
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

  const SCRIPT_SAMPLE_BOOKS = {
    ja: {
      scriptLabel: 'Japanese',
      title: 'ポケット読書ノート',
      fileName: 'Pocket_Reading_JA.txt',
      text: [
        '# 第一章：紙と日光',
        '',
        '反射型のモノクロ画面は、バックライト付きのガラス板よりも、紙に刷られたインクに近い佇まいをしています。午後の陽射しの下でも眩しさがなく、文字が静かに手元へ落ち着きます。',
        '',
        '小さな画面ほど、余白と行間のバランスが読み心地を左右します。クランクをそっと回せば、握りを変えることなく次の頁へ滑らかに進めます。',
        '',
        '# 第二章：一ビットの頁',
        '',
        '日本語や中国語のように文字数の多い言語でも、あらかじめブラウザで一ビット画像へ組版しておけば、端末上では瞬時に頁をめくれます。',
      ].join('\n'),
    },
    zh: {
      scriptLabel: 'Chinese',
      title: '掌中阅读随笔',
      fileName: 'Pocket_Reading_ZH.txt',
      text: [
        '# 第一章：纸墨与日光',
        '',
        '反射式单色屏幕更接近印在纸上的墨迹，而不是发光的玻璃。在午后的阳光下阅读，没有眩光干扰，字句安静地落入眼帘。',
        '',
        '掌中书页虽小，留白与行距却格外重要。轻轻转动摇柄，便可顺滑翻过下一页，在等咖啡的片刻读完几段文字。',
        '',
        '# 第二章：一比特书页',
        '',
        '所有排版与压缩都在浏览器本地完成，无需上传文件，就能在掌机上清晰呈现完整的中文典籍与小说。',
      ].join('\n'),
    },
    ko: {
      scriptLabel: 'Korean',
      title: '주머니 속 독서 노트',
      fileName: 'Pocket_Reading_KO.txt',
      text: [
        '# 제1장: 종이와 햇빛',
        '',
        '반사형 흑백 화면은 빛나는 유리보다 종이 위의 잉크에 훨씬 가깝습니다. 오후의 햇살 아래에서도 눈부심 없이 문장이 차분하게 다가옵니다.',
        '',
        '작은 휴대용 화면에서는 여백과 줄 간격이 읽기의 리듬을 만듭니다. 크랭크를 부드럽게 돌리면 손 위치를 바꾸지 않고도 다음 쪽으로 넘어갑니다.',
        '',
        '# 제2장: 1비트 페이지',
        '',
        '브라우저에서 미리 1비트 페이지로 조판하면 한글 글꼴과 문장 부호가 또렷하게 유지되며 기기에서 즉시 열립니다.',
      ].join('\n'),
    },
    ar: {
      scriptLabel: 'Arabic / Persian',
      title: 'ملاحظات في القراءة',
      fileName: 'Pocket_Reading_AR.txt',
      text: [
        '# الفصل الأول: الورق وضوء النهار',
        '',
        'الشاشة الأحادية العاكسة تشبه الحبر على الورق أكثر من الشاشات المضيئة. تحت شمس الظهيرة تستقر الحروف بهدوء من دون وهج يرهق العين.',
        '',
        'في الكتب الجيبية الصغيرة يصنع توازن الهوامش وتباعد السطور راحة القراءة. بلمسة خفيفة على الذراع تنتقل الصفحة بسلاسة تامة.',
        '',
        '# الفصل الثاني: صفحات أحادية البت',
        '',
        'تُجهَّز الصفحات العربية مباشرة داخل المتصفح مع ضبط اتجاه النص من اليمين إلى اليسار من دون رفع أي ملفات.',
      ].join('\n'),
    },
    he: {
      scriptLabel: 'Hebrew',
      title: 'רשימות על קריאה בכיס',
      fileName: 'Pocket_Reading_HE.txt',
      text: [
        '# פרק ראשון: נייר ואור יום',
        '',
        'מסך מונוכרום רפלקטיבי מזכיר דיו על נייר הרבה יותר מאשר זכוכית מוארת. באור אחר הצהריים האותיות נחות בשקט ללא סנוור.',
        '',
        'במסך כיס קטן, לכל שוליים ולכל מרווח בין שורות יש משמעות. סיבוב עדין של הידית מעביר דף בקלילות בלי לשנות אחיזה.',
        '',
        '# פרק שני: עמודי ביט אחד',
        '',
        'העמודים מעובדים ישירות בדפדפן בכיוון ימין לשמאל, כך שכל ספר בעברית נפתח מיד ובחדות מלאה.',
      ].join('\n'),
    },
    uk: {
      scriptLabel: 'Ukrainian',
      title: 'Нотатки про кишенькове читання',
      fileName: 'Pocket_Reading_UK.txt',
      text: [
        '# Розділ 1: Папір і денне світло',
        '',
        'Рефлективний монохромний екран набагато ближчий до чорнила на папері, ніж до підсвіченого скла. У денному світлі рядки лягають спокійно й виразно, не втомлюючи очей.',
        '',
        'На кишеньковому дисплеї важливий кожен піксель полів і міжряддя. Легкий поворот ручки плавно гортає сторінку, поки ви чекаєте на каву чи їдете в поїзді.',
        '',
        '# Розділ 2: Однобітні сторінки',
        '',
        'Конвертер готує сторінки прямо у браузері, зберігаючи українську типографіку, літери «ї», «є», «ґ» та чіткий 1-бітний контраст.',
      ].join('\n'),
    },
    el: {
      scriptLabel: 'Greek',
      title: 'Σημειώσεις για την ανάγνωση τσέπης',
      fileName: 'Pocket_Reading_EL.txt',
      text: [
        '# Κεφάλαιο 1: Χαρτί και φως της ημέρας',
        '',
        'Μια ανακλαστική μονόχρωμη οθόνη μοιάζει πολύ περισσότερο με μελάνι σε χαρτί παρά με φωτιζόμενο γυαλί. Κάτω από το απογευματινό φως οι λέξεις στέκονται ήρεμα χωρίς αντανακλάσεις.',
        '',
        'Σε μια μικρή φορητή οθόνη κάθε περιθώριο και διάστιχο μετράει. Μια απαλή περιστροφή της μανιβέλας γυρίζει σελίδα αβίαστα.',
        '',
        '# Κεφάλαιο 2: Σελίδες ενός bit',
        '',
        'Όλη η στοιχειοθεσία γίνεται τοπικά στον περιηγητή σας, αποδίδοντας καθαρά τους ελληνικούς χαρακτήρες και τους τόνους.',
      ].join('\n'),
    },
    hi: {
      scriptLabel: 'Devanagari',
      title: 'पॉकेट पठन टिप्पणियाँ',
      fileName: 'Pocket_Reading_HI.txt',
      text: [
        '# अध्याय 1: कागज़ और दिन की रोशनी',
        '',
        'परावर्तक मोनोक्रोम स्क्रीन चमकते कांच की बजाय कागज़ पर छपी स्याही जैसी लगती है। दोपहर की धूप में बिना किसी चमक के अक्षर सहजता से पढ़े जाते हैं।',
        '',
        'छोटी स्क्रीन पर हाशिये और पंक्तियों के बीच का संतुलन पढ़ने की लय बनाता है। क्रैंक को हल्के से घुमाते ही अगला पृष्ठ तुरंत खुल जाता है।',
      ].join('\n'),
    },
    th: {
      scriptLabel: 'Thai',
      title: 'บันทึกการอ่านฉบับพกพา',
      fileName: 'Pocket_Reading_TH.txt',
      text: [
        '# บทที่ ๑: กระดาษและแสงแดด',
        '',
        'หน้าจอขาวดำแบบสะท้อนแสงให้ความรู้สึกใกล้เคียงหมึกบนกระดาษมากกว่ากระจกเรืองแสง แม้ในแสงแดดยามบ่าย ตัวอักษรยังคงคมชัดและสบายตา',
        '',
        'เพียงหมุนก้านเบาๆ หน้าหนังสือก็เลื่อนผ่านอย่างนุ่มนวล ทุกหน้าถูกจัดเรียงภายในเบราว์เซอร์ของคุณโดยตรงโดยไม่อัปโหลดไฟล์ใดๆ',
      ].join('\n'),
    },
  };

  const PRESET_TO_SAMPLE_KEY = {
    'ja-mincho': 'ja',
    'ja-gothic': 'ja',
    'zh-song': 'zh',
    'zh-hei': 'zh',
    'ko-serif': 'ko',
    'arabic-naskh': 'ar',
    'hebrew-serif': 'he',
    'ukrainian-serif': 'uk',
    'greek-serif': 'el',
    'cyrillic-greek': 'uk',
    'devanagari-sans': 'hi',
    'thai-sans': 'th',
  };

  function getSampleBookForPreset(presetId) {
    const key = PRESET_TO_SAMPLE_KEY[presetId];
    if (key && SCRIPT_SAMPLE_BOOKS[key]) {
      return SCRIPT_SAMPLE_BOOKS[key];
    }
    return SAMPLE_BOOK;
  }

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

  function stripTagsToPlainText(fragment) {
    return decodeHtmlEntities(String(fragment || '').replace(/<[^>]+>/g, ' '))
      .replace(/\s+/g, ' ')
      .trim();
  }

  function splitHrefWithFragment(baseDir, rawHref) {
    const str = String(rawHref || '');
    const hashIdx = str.indexOf('#');
    const rawPath = hashIdx >= 0 ? str.slice(0, hashIdx) : str;
    let rawFrag = hashIdx >= 0 ? str.slice(hashIdx + 1) : '';
    try {
      rawFrag = decodeURIComponent(rawFrag);
    } catch (_) {
      // Keep raw fragment if malformed percent-encoding
    }
    return {
      path: normalizeZipPath(baseDir, rawPath).toLowerCase(),
      fragment: rawFrag.trim().toLowerCase(),
    };
  }

  function addTocAnchorEntry(tocByPath, baseDir, rawHref, rawTitle) {
    const title = stripTagsToPlainText(rawTitle).slice(0, 92);
    const parts = splitHrefWithFragment(baseDir, rawHref);
    if (!title || !parts.path) return;

    function register(key) {
      if (!key) return;
      let list = tocByPath.get(key);
      if (!list) {
        list = [];
        tocByPath.set(key, list);
      }
      if (!list.some(function (e) { return e.fragment === parts.fragment; })) {
        list.push({ path: parts.path, fragment: parts.fragment, title: title });
      }
    }

    register(parts.path);
    const slash = parts.path.lastIndexOf('/');
    const baseName = slash >= 0 ? parts.path.slice(slash + 1) : parts.path;
    if (baseName && baseName !== parts.path) {
      register(baseName);
    }
  }

  function extractNavTocScope(cleanedXml) {
    const tokenRe = /<(\/?)nav\b([^>]*)>/gi;
    const stack = [];
    let firstNavBody = null;
    let m;
    while ((m = tokenRe.exec(cleanedXml)) !== null) {
      if (m[1] !== '/') {
        const attrText = m[2] || '';
        const epubType = (extractXmlAttribute(attrText, 'type') || '').toLowerCase();
        const role = (extractXmlAttribute(attrText, 'role') || '').toLowerCase();
        const isToc = /\btoc\b/.test(epubType) || role === 'doc-toc';
        stack.push({ start: tokenRe.lastIndex, isToc: isToc });
      } else if (stack.length > 0) {
        const top = stack.pop();
        const body = cleanedXml.slice(top.start, m.index);
        if (firstNavBody === null) firstNavBody = body;
        if (top.isToc) return body;
      }
    }
    return firstNavBody !== null ? firstNavBody : cleanedXml;
  }

  function parseEpub3NavToc(navXml, navDir) {
    const tocByPath = new Map();
    const cleaned = String(navXml || '').replace(/<!--[\s\S]*?-->/g, '');
    const scope = extractNavTocScope(cleaned);
    const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = linkRe.exec(scope)) !== null) {
      const href = extractXmlAttribute(m[1] || '', 'href');
      if (href) {
        addTocAnchorEntry(tocByPath, navDir, href, m[2]);
      }
    }
    return tocByPath;
  }

  function parseEpub2NcxToc(ncxXml, ncxDir) {
    const tocByPath = new Map();
    const cleaned = String(ncxXml || '').replace(/<!--[\s\S]*?-->/g, '');
    const tokenRe = /<(?:[a-z0-9_-]+:)?navLabel\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?navLabel>|<(?:[a-z0-9_-]+:)?content\b([^>]*?)\/?>/gi;
    let pendingLabel = '';
    let m;
    while ((m = tokenRe.exec(cleaned)) !== null) {
      if (m[1] !== undefined) {
        const textMatch = m[1].match(/<(?:[a-z0-9_-]+:)?text\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?text>/i);
        pendingLabel = stripTagsToPlainText(textMatch ? textMatch[1] : m[1]);
      } else if (m[2] !== undefined) {
        const src = extractXmlAttribute(m[2], 'src');
        if (src && pendingLabel) {
          addTocAnchorEntry(tocByPath, ncxDir, src, pendingLabel);
        }
        pendingLabel = '';
      }
    }
    return tocByPath;
  }

  function lookupTocEntries(tocByPath, zipPath) {
    const lower = String(zipPath || '').toLowerCase();
    if (tocByPath.has(lower)) return tocByPath.get(lower);
    const slash = lower.lastIndexOf('/');
    const baseName = slash >= 0 ? lower.slice(slash + 1) : lower;
    return tocByPath.get(baseName) || [];
  }

  function hasDrmEncryptionXml(xml) {
    const blocks = String(xml || '').match(/<(?:[a-z0-9_-]+:)?EncryptedData\b[\s\S]*?<\/(?:[a-z0-9_-]+:)?EncryptedData>/gi);
    if (!blocks || blocks.length === 0) return false;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const isFontObfuscation =
        /http:\/\/www\.idpf\.org\/2008\/embedding/i.test(b) ||
        /http:\/\/ns\.adobe\.com\/pdf\/enc#RC/i.test(b);
      if (!isFontObfuscation) return true;
    }
    return false;
  }

  const MAX_FOOTNOTE_REFS = 1024;
  const MAX_FOOTNOTE_TEXT_LEN = 1000;
  const MAX_BOOK_IMAGES = 64;
  const MAX_IMAGE_OUT_W = 348;
  const MAX_IMAGE_OUT_H = 184;
  const MAX_IMAGE_ARENA_BYTES = 384 * 1024;
  const INLINE_IMAGE_PREFIX = '\u0006IMG:';
  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function bytesToBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < bytes.length;
      const has2 = i + 2 < bytes.length;
      const v = (b0 << 16) | ((has1 ? bytes[i + 1] : 0) << 8) | (has2 ? bytes[i + 2] : 0);
      out +=
        B64_CHARS[(v >> 18) & 63] +
        B64_CHARS[(v >> 12) & 63] +
        (has1 ? B64_CHARS[(v >> 6) & 63] : '=') +
        (has2 ? B64_CHARS[v & 63] : '=');
    }
    return out;
  }

  function compositeGaOverWhite(gray, alpha) {
    if (alpha >= 255) return gray;
    if (alpha <= 0) return 255;
    return Math.floor((gray * alpha + 255 * (255 - alpha) + 127) / 255);
  }

  async function encodeGrayAlphaTo1BitBase64(gaPixels, srcW, srcH) {
    if (!gaPixels || srcW <= 0 || srcH <= 0 || gaPixels.length < srcW * srcH * 2) return null;
    let minX = srcW;
    let minY = srcH;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < srcH; y++) {
      const rowOff = y * srcW * 2;
      for (let x = 0; x < srcW; x++) {
        const g = compositeGaOverWhite(gaPixels[rowOff + x * 2], gaPixels[rowOff + x * 2 + 1]);
        if (g < 248) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;

    const cropX0 = Math.max(0, minX - 2);
    const cropY0 = Math.max(0, minY - 2);
    const cropX1 = Math.min(srcW - 1, maxX + 2);
    const cropY1 = Math.min(srcH - 1, maxY + 2);
    const cropW = cropX1 - cropX0 + 1;
    const cropH = cropY1 - cropY0 + 1;

    let dstW = cropW;
    let dstH = cropH;
    if (dstW > MAX_IMAGE_OUT_W || dstH > MAX_IMAGE_OUT_H) {
      if (cropW * MAX_IMAGE_OUT_H >= cropH * MAX_IMAGE_OUT_W) {
        dstW = MAX_IMAGE_OUT_W;
        dstH = Math.max(1, Math.round((cropH * MAX_IMAGE_OUT_W) / cropW));
      } else {
        dstH = MAX_IMAGE_OUT_H;
        dstW = Math.max(1, Math.round((cropW * MAX_IMAGE_OUT_H) / cropH));
      }
    }
    dstW = Math.max(1, Math.min(MAX_IMAGE_OUT_W, dstW));
    dstH = Math.max(1, Math.min(MAX_IMAGE_OUT_H, dstH));

    const totalPx = dstW * dstH;
    const scaled = new Uint8Array(totalPx);
    let extremeCount = 0;

    for (let dy = 0; dy < dstH; dy++) {
      const sy0 = cropY0 + Math.floor((dy * cropH) / dstH);
      const sy1 = Math.min(cropY0 + cropH, Math.max(sy0 + 1, cropY0 + Math.floor(((dy + 1) * cropH) / dstH)));
      for (let dx = 0; dx < dstW; dx++) {
        const sx0 = cropX0 + Math.floor((dx * cropW) / dstW);
        const sx1 = Math.min(cropX0 + cropW, Math.max(sx0 + 1, cropX0 + Math.floor(((dx + 1) * cropW) / dstW)));
        let sum = 0;
        let cnt = 0;
        let minV = 255;
        for (let sy = sy0; sy < sy1; sy++) {
          const srow = sy * srcW * 2;
          for (let sx = sx0; sx < sx1; sx++) {
            const g = compositeGaOverWhite(gaPixels[srow + sx * 2], gaPixels[srow + sx * 2 + 1]);
            sum += g;
            cnt++;
            if (g < minV) minV = g;
          }
        }
        const avg = cnt > 0 ? Math.floor(sum / cnt) : 255;
        const v = cnt > 1 && minV < 96 ? Math.floor((avg * 7 + minV * 3) / 10) : avg;
        scaled[dy * dstW + dx] = v;
        if (v <= 48 || v >= 208) extremeCount++;
      }
    }

    const isLineArt = extremeCount * 100 >= totalPx * 72;
    const rowBytes = Math.ceil(dstW / 8);
    const raw = new Uint8Array(rowBytes * dstH);
    raw.fill(0xff);

    if (isLineArt) {
      for (let y = 0; y < dstH; y++) {
        const sOff = y * dstW;
        const dOff = y * rowBytes;
        for (let x = 0; x < dstW; x++) {
          if (scaled[sOff + x] < 165) {
            raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
          }
        }
      }
    } else {
      const errBuf = new Int16Array(totalPx);
      for (let i = 0; i < totalPx; i++) errBuf[i] = scaled[i];
      for (let y = 0; y < dstH; y++) {
        const dOff = y * rowBytes;
        for (let x = 0; x < dstW; x++) {
          const idx = y * dstW + x;
          const oldV = errBuf[idx];
          const newV = oldV >= 128 ? 255 : 0;
          if (newV === 0) {
            raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
          }
          const qerr = Math.trunc((oldV - newV) / 8);
          if (qerr !== 0) {
            if (x + 1 < dstW) errBuf[idx + 1] += qerr;
            if (x + 2 < dstW) errBuf[idx + 2] += qerr;
            if (y + 1 < dstH) {
              const nr = idx + dstW;
              if (x > 0) errBuf[nr - 1] += qerr;
              errBuf[nr] += qerr;
              if (x + 1 < dstW) errBuf[nr + 1] += qerr;
            }
            if (y + 2 < dstH) errBuf[idx + dstW * 2] += qerr;
          }
        }
      }
    }

    const compressed = await compressZlibBytes(raw);
    const b = bytesToBase64(compressed);
    if (!b) return null;
    return { w: dstW, h: dstH, b: b };
  }

  async function encodeGrayAlphaCoverTo1BitBase64(gaPixels, srcW, srcH) {
    const COVER_W = 80;
    const COVER_H = 114;
    if (srcW <= 0 || srcH <= 0 || !gaPixels || gaPixels.length < srcW * srcH * 2) return null;

    let dstW = srcW;
    let dstH = srcH;
    if (dstW > COVER_W || dstH > COVER_H) {
      if (srcW * COVER_H >= srcH * COVER_W) {
        dstW = COVER_W;
        dstH = Math.max(1, Math.round((srcH * COVER_W) / srcW));
      } else {
        dstH = COVER_H;
        dstW = Math.max(1, Math.round((srcW * COVER_H) / srcH));
      }
    }
    dstW = Math.max(1, Math.min(COVER_W, dstW));
    dstH = Math.max(1, Math.min(COVER_H, dstH));

    const totalPx = dstW * dstH;
    const scaled = new Uint8Array(totalPx);
    const hist = new Uint32Array(256);

    for (let dy = 0; dy < dstH; dy++) {
      const sy0 = Math.floor((dy * srcH) / dstH);
      const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.floor(((dy + 1) * srcH) / dstH)));
      for (let dx = 0; dx < dstW; dx++) {
        const sx0 = Math.floor((dx * srcW) / dstW);
        const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.floor(((dx + 1) * srcW) / dstW)));
        let sum = 0;
        let cnt = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          const srow = sy * srcW * 2;
          for (let sx = sx0; sx < sx1; sx++) {
            sum += compositeGaOverWhite(gaPixels[srow + sx * 2], gaPixels[srow + sx * 2 + 1]);
            cnt++;
          }
        }
        const v = cnt > 0 ? Math.floor(sum / cnt) : 255;
        scaled[dy * dstW + dx] = v;
        hist[v]++;
      }
    }

    const loTarget = Math.floor((totalPx * 2) / 100);
    const hiTarget = Math.floor((totalPx * 98) / 100);
    let acc = 0;
    let loVal = 0;
    let hiVal = 255;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= loTarget) { loVal = i; break; }
    }
    acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= hiTarget) { hiVal = i; break; }
    }
    if (hiVal > loVal + 16) {
      const span = hiVal - loVal;
      for (let i = 0; i < totalPx; i++) {
        const v = scaled[i];
        if (v <= loVal) scaled[i] = 0;
        else if (v >= hiVal) scaled[i] = 255;
        else scaled[i] = Math.floor(((v - loVal) * 255) / span);
      }
    }

    const rowBytes = Math.ceil(dstW / 8);
    const raw = new Uint8Array(rowBytes * dstH);
    raw.fill(0xff);
    const errBuf = new Int16Array(totalPx);
    for (let i = 0; i < totalPx; i++) errBuf[i] = scaled[i];

    for (let y = 0; y < dstH; y++) {
      const dOff = y * rowBytes;
      for (let x = 0; x < dstW; x++) {
        const idx = y * dstW + x;
        const oldV = errBuf[idx];
        const newV = oldV >= 128 ? 255 : 0;
        if (newV === 0) {
          raw[dOff + (x >> 3)] &= ~(0x80 >> (x & 7));
        }
        const err = oldV - newV;
        if (err !== 0) {
          if (x + 1 < dstW) errBuf[idx + 1] += Math.trunc((err * 7) / 16);
          if (y + 1 < dstH) {
            const nr = idx + dstW;
            if (x > 0) errBuf[nr - 1] += Math.trunc((err * 3) / 16);
            errBuf[nr] += Math.trunc((err * 5) / 16);
            if (x + 1 < dstW) errBuf[nr + 1] += Math.trunc(err / 16);
          }
        }
      }
    }

    const compressed = await compressZlibBytes(raw);
    const b = bytesToBase64(compressed);
    if (!b) return null;
    return { w: dstW, h: dstH, b: b };
  }

  async function decodePngFallbackToGrayAlpha(bytes) {
    if (
      !bytes ||
      bytes.length < 33 ||
      bytes[0] !== 0x89 ||
      bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e ||
      bytes[3] !== 0x47
    ) {
      return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks = [];

    while (pos + 12 <= bytes.length) {
      const len = view.getUint32(pos);
      const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
      const dataStart = pos + 8;
      const dataEnd = dataStart + len;
      if (dataEnd + 4 > bytes.length) break;
      if (type === 'IHDR' && len >= 13) {
        width = view.getUint32(dataStart);
        height = view.getUint32(dataStart + 4);
        bitDepth = bytes[dataStart + 8];
        colorType = bytes[dataStart + 9];
        interlace = bytes[dataStart + 12];
      } else if (type === 'IDAT') {
        idatChunks.push(bytes.subarray(dataStart, dataEnd));
      } else if (type === 'IEND') {
        break;
      }
      pos = dataEnd + 4;
    }

    const bppMap = { 0: 1, 2: 3, 4: 2, 6: 4 };
    const bpp = bppMap[colorType];
    if (!bpp || bitDepth !== 8 || interlace !== 0 || width <= 0 || height <= 0 || width * height > 2500000) {
      return null;
    }
    let totalIdat = 0;
    for (let i = 0; i < idatChunks.length; i++) totalIdat += idatChunks[i].length;
    const combined = new Uint8Array(totalIdat);
    let off = 0;
    for (let i = 0; i < idatChunks.length; i++) {
      combined.set(idatChunks[i], off);
      off += idatChunks[i].length;
    }

    let inflated;
    try {
      inflated = await decompressZlibBytes(combined);
    } catch (_) {
      return null;
    }

    const stride = width * bpp;
    if (inflated.length < height * (stride + 1)) return null;
    const raw = new Uint8Array(height * stride);
    function paeth(a, b, c) {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    for (let y = 0; y < height; y++) {
      const filter = inflated[y * (stride + 1)];
      const srcOff = y * (stride + 1) + 1;
      const dstOff = y * stride;
      for (let x = 0; x < stride; x++) {
        const val = inflated[srcOff + x];
        const left = x >= bpp ? raw[dstOff + x - bpp] : 0;
        const up = y > 0 ? raw[dstOff - stride + x] : 0;
        const upLeft = y > 0 && x >= bpp ? raw[dstOff - stride + x - bpp] : 0;
        let recon = val;
        if (filter === 1) recon = (val + left) & 0xff;
        else if (filter === 2) recon = (val + up) & 0xff;
        else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
        raw[dstOff + x] = recon;
      }
    }

    const ga = new Uint8Array(width * height * 2);
    for (let i = 0; i < width * height; i++) {
      if (colorType === 0) {
        ga[i * 2] = raw[i];
        ga[i * 2 + 1] = 255;
      } else if (colorType === 4) {
        ga[i * 2] = raw[i * 2];
        ga[i * 2 + 1] = raw[i * 2 + 1];
      } else if (colorType === 2) {
        ga[i * 2] = Math.round(raw[i * 3] * 0.299 + raw[i * 3 + 1] * 0.587 + raw[i * 3 + 2] * 0.114);
        ga[i * 2 + 1] = 255;
      } else {
        ga[i * 2] = Math.round(raw[i * 4] * 0.299 + raw[i * 4 + 1] * 0.587 + raw[i * 4 + 2] * 0.114);
        ga[i * 2 + 1] = raw[i * 4 + 3];
      }
    }
    return { width: width, height: height, ga: ga };
  }

  async function decodeImageBytesToGrayAlpha(bytes, mimeType) {
    if (typeof document !== 'undefined' && typeof createImageBitmap === 'function') {
      try {
        const blob = new Blob([bytes], { type: mimeType || 'image/png' });
        const bmp = await createImageBitmap(blob);
        try {
          if (bmp.width > 0 && bmp.height > 0 && bmp.width * bmp.height <= 2500000) {
            const canvas = document.createElement('canvas');
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(bmp, 0, 0);
              const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
              const ga = new Uint8Array(bmp.width * bmp.height * 2);
              for (let i = 0; i < bmp.width * bmp.height; i++) {
                const p = i * 4;
                ga[i * 2] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
                ga[i * 2 + 1] = rgba[p + 3];
              }
              return { width: bmp.width, height: bmp.height, ga: ga };
            }
          }
        } finally {
          bmp.close();
        }
      } catch (_) {
        // Fall through to pure-JS PNG decoder
      }
    }
    return decodePngFallbackToGrayAlpha(bytes);
  }

  function isPlausibleFootnoteMark(raw) {
    const s = String(raw || '').replace(/\s+/g, '').trim();
    if (!s || s.length > 12) return false;
    if (/^[*†‡§¶#°¹²³⁰⁴⁵⁶⁷⁸⁹]+$/.test(s)) return true;
    if (/^[\[(](?:[*†‡§¶]+|\d{1,4}|[a-zA-Z]{1,3}|[ivxlcdmIVXLCDM]{1,5})[\])]$/.test(s)) {
      return true;
    }
    if (/^\d{1,4}[.)]?$/.test(s)) return true;
    if (/^(?:fn|n|note)\d{1,4}$/i.test(s)) return true;
    return false;
  }

  function isBacklinkText(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!s) return false;
    if (/^[↑↩↵←↖^«<]+$/.test(s)) return true;
    return s === 'back' || s === 'return' || s === 'return to text' || s === 'back to text';
  }

  function isBacklinkAttrText(attrText) {
    const epubType = (extractXmlAttribute(attrText, 'type') || '').toLowerCase();
    const role = (extractXmlAttribute(attrText, 'role') || '').toLowerCase();
    const cls = (extractXmlAttribute(attrText, 'class') || '').toLowerCase();
    if (/\bbacklink\b/.test(epubType)) return true;
    if (role === 'doc-backlink') return true;
    return /\b(backlink|fn-back|noteback|footnote-back|return-link)\b/.test(cls);
  }

  function isNoterefAttrText(attrText) {
    const epubType = (extractXmlAttribute(attrText, 'type') || '').toLowerCase();
    const role = (extractXmlAttribute(attrText, 'role') || '').toLowerCase();
    const cls = (extractXmlAttribute(attrText, 'class') || '').toLowerCase();
    if (/\bnoteref\b/.test(epubType)) return true;
    if (role === 'doc-noteref') return true;
    return /\b(noteref|footnote-ref|fnref|fn-ref|endnoteref|endnote-ref)\b/.test(cls);
  }

  function isFootnoteDefAttrText(tag, attrText) {
    const epubType = (extractXmlAttribute(attrText, 'type') || '').toLowerCase();
    const role = (extractXmlAttribute(attrText, 'role') || '').toLowerCase();
    const cls = (extractXmlAttribute(attrText, 'class') || '').toLowerCase();
    if (/\b(footnote|endnote|rearnote|note)\b/.test(epubType)) return true;
    if (role === 'doc-footnote' || role === 'doc-endnote') return true;
    return tag === 'aside' && /\b(note|footnote|endnote)\b/.test(cls);
  }

  function stripLeadingFootnoteMarker(rawText, mark) {
    let out = String(rawText || '')
      .replace(/[\u0001-\u0006]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    out = out.replace(/(?:\s*(?:[↑↩↵←↖^]|\[(?:back|return)\]|back to text|return to text))+$/i, '').trim();
    out = out.replace(/^(?:[↑↩↵←↖^]\s*)+/, '').trim();

    const cleanMark = String(mark || '').replace(/\s+/g, '').trim();
    const bareMark = cleanMark.replace(/^[\[(]+|[\]).:]+$/g, '');
    if (cleanMark) {
      const escapedExact = cleanMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const exactRe = new RegExp('^' + escapedExact + '(?:[.):\\]]|\\s)+');
      if (exactRe.test(out)) {
        const stripped = out.replace(exactRe, '').trim();
        if (stripped.length >= 2) out = stripped;
      } else if (bareMark) {
        const escapedBare = bareMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const wrappedRe = new RegExp(
          '^(?:\\[' + escapedBare + '\\]|\\(' + escapedBare + '\\)|' + escapedBare + '[.):])\\s*'
        );
        if (wrappedRe.test(out)) {
          const stripped = out.replace(wrappedRe, '').trim();
          if (stripped.length >= 2) out = stripped;
        }
      }
    }
    if (out.length > MAX_FOOTNOTE_TEXT_LEN) {
      out = out.slice(0, MAX_FOOTNOTE_TEXT_LEN - 1).trimEnd() + '…';
    }
    return out;
  }

  function extractFootnoteTargetsFromXhtml(xhtml, wantedFrags) {
    const results = new Map();
    if (!wantedFrags || wantedFrags.size === 0) return results;

    let clean = String(xhtml || '').replace(/^\uFEFF/, '');
    clean = clean.replace(/<!--[\s\S]*?-->/g, ' ');
    clean = clean.replace(/<(head|style|script|title)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, ' ');
    const bodyMatch = clean.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) clean = bodyMatch[1];

    if (wantedFrags.has('')) {
      const plain = stripTagsToPlainText(clean);
      if (plain) results.set('', plain);
    }

    const BLOCK_TAGS = new Set(['p', 'aside', 'div', 'li', 'dd', 'blockquote', 'section', 'article', 'tr']);
    const activeCaptures = [];
    let enclosingBlockTag = null;
    let enclosingBlockDepth = 0;
    let enclosingBlockText = '';
    let enclosingBlockFrags = [];
    let pendingNextBlockFrags = [];
    let inBacklinkAnchor = 0;

    function commitText(frag, raw) {
      const text = String(raw || '').replace(/\s+/g, ' ').trim();
      if (text && !results.has(frag)) {
        results.set(frag, text);
      }
    }

    const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(clean)) !== null) {
      if (m[4] !== undefined) {
        if (inBacklinkAnchor > 0) continue;
        const decoded = decodeHtmlEntities(m[4]).replace(/\s+/g, ' ');
        if (!decoded) continue;
        for (let i = 0; i < activeCaptures.length; i++) {
          if (activeCaptures[i].text.length < MAX_FOOTNOTE_TEXT_LEN + 128) {
            activeCaptures[i].text += decoded;
          }
        }
        if (enclosingBlockTag && enclosingBlockText.length < MAX_FOOTNOTE_TEXT_LEN + 128) {
          enclosingBlockText += decoded;
        }
        continue;
      }

      const isClosing = m[1] === '/';
      const tag = m[2].toLowerCase();
      const attrStr = m[3] || '';
      const isSelfClosing = attrStr.trim().endsWith('/');

      if (tag === 'a') {
        if (!isClosing && !isSelfClosing && attrStr && isBacklinkAttrText(attrStr)) {
          inBacklinkAnchor++;
        } else if (isClosing && inBacklinkAnchor > 0) {
          inBacklinkAnchor--;
        }
      }

      for (let i = activeCaptures.length - 1; i >= 0; i--) {
        const cap = activeCaptures[i];
        if (tag === cap.tag && !isSelfClosing) {
          if (!isClosing) {
            cap.depth++;
          } else {
            cap.depth--;
            if (cap.depth <= 0) {
              commitText(cap.frag, cap.text);
              activeCaptures.splice(i, 1);
            }
          }
        } else if (cap.isContainer && !isClosing && (tag === 'p' || tag === 'br' || tag === 'li')) {
          if (cap.text.length > 0 && !cap.text.endsWith(' ')) cap.text += ' ';
        }
      }

      if (tag === 'p' || tag === 'li' || tag === 'dd') {
        if (!isClosing && !isSelfClosing) {
          if (!enclosingBlockTag) {
            enclosingBlockTag = tag;
            enclosingBlockDepth = 1;
            enclosingBlockText = '';
            enclosingBlockFrags = pendingNextBlockFrags.slice();
            pendingNextBlockFrags = [];
          } else if (enclosingBlockTag === tag) {
            enclosingBlockDepth++;
          }
        } else if (isClosing && enclosingBlockTag === tag) {
          enclosingBlockDepth--;
          if (enclosingBlockDepth <= 0) {
            for (let f = 0; f < enclosingBlockFrags.length; f++) {
              commitText(enclosingBlockFrags[f], enclosingBlockText);
            }
            enclosingBlockTag = null;
            enclosingBlockDepth = 0;
            enclosingBlockText = '';
            enclosingBlockFrags = [];
          }
        }
      }

      if (!isClosing && attrStr && /\b(?:id|name)\s*=/i.test(attrStr)) {
        const rawId = extractXmlAttribute(attrStr, 'id') || extractXmlAttribute(attrStr, 'name');
        const key = rawId ? rawId.trim().toLowerCase() : '';
        if (key && wantedFrags.has(key) && !results.has(key)) {
          if (BLOCK_TAGS.has(tag) && !isSelfClosing) {
            activeCaptures.push({
              frag: key,
              tag: tag,
              depth: 1,
              text: '',
              isContainer:
                tag === 'aside' ||
                tag === 'div' ||
                tag === 'section' ||
                tag === 'article' ||
                tag === 'blockquote',
            });
          } else if (enclosingBlockTag) {
            if (enclosingBlockFrags.indexOf(key) === -1) {
              enclosingBlockFrags.push(key);
            }
          } else {
            if (pendingNextBlockFrags.indexOf(key) === -1) {
              pendingNextBlockFrags.push(key);
            }
          }
        }
      }
    }

    for (let i = 0; i < activeCaptures.length; i++) {
      commitText(activeCaptures[i].frag, activeCaptures[i].text);
    }
    for (let f = 0; f < enclosingBlockFrags.length; f++) {
      commitText(enclosingBlockFrags[f], enclosingBlockText);
    }
    return results;
  }

  function stripXhtmlToChapter(xhtml, fallbackTitle, currentZipPath, imageCollector) {
    let clean = String(xhtml || '').replace(/^\uFEFF/, '');
    clean = clean.replace(/<!--[\s\S]*?-->/g, ' ');
    // Strip <head>, <style>, <script>, <title> blocks (avoiding self-closing tags and <header>)
    clean = clean.replace(/<(head|style|script|title)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi, ' ');

    const bodyMatch = clean.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch) clean = bodyMatch[1];

    const paragraphs = [];
    const anchorParagraphs = new Map();
    const rawFootnotes = [];
    const curPath = String(currentZipPath || '');
    const curDir = curPath.includes('/') ? curPath.slice(0, curPath.lastIndexOf('/') + 1) : '';
    const curPathLower = curPath.toLowerCase();

    let detectedTitle = '';
    let curText = '';
    let curKind = 'p';
    let headingDepth = 0;
    let blockquoteDepth = 0;
    let listItemDepth = 0;
    let navDepth = 0;
    let supDepth = 0;
    const noteDefTagStack = [];
    let activeLink = null;

    function ensureKind() {
      if (curText.length > 0) return;
      if (headingDepth > 0) curKind = 'heading';
      else if (listItemDepth > 0) curKind = 'li';
      else if (blockquoteDepth > 0) curKind = 'blockquote';
      else curKind = 'p';
    }

    function flushParagraph() {
      const normalized = curText.replace(/[ \t\r\n]+/g, ' ').trim();
      curText = '';
      if (!normalized) return;
      if (curKind === 'heading') {
        if (!detectedTitle) detectedTitle = normalized;
        paragraphs.push('*' + normalized + '*');
      } else if (curKind === 'blockquote') {
        paragraphs.push('> ' + normalized);
      } else if (curKind === 'li') {
        paragraphs.push('• ' + normalized);
      } else {
        paragraphs.push(normalized);
      }
    }

    const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(clean)) !== null) {
      if (m[4] !== undefined) {
        const decoded = decodeHtmlEntities(m[4]).replace(/\s+/g, ' ');
        if (activeLink) {
          activeLink.text += decoded;
        }
        if (!decoded || (decoded === ' ' && curText.length === 0)) continue;
        ensureKind();
        if (decoded === ' ' && curText.endsWith(' ')) continue;
        curText += decoded;
        continue;
      }

      const isClosing = m[1] === '/';
      const tag = m[2].toLowerCase();
      const attrStr = m[3] || '';
      const isSelfClosing = attrStr.trim().endsWith('/');

      if (tag === 'nav' && !isSelfClosing) {
        navDepth = isClosing ? Math.max(0, navDepth - 1) : navDepth + 1;
      }
      if (tag === 'sup' && !isSelfClosing) {
        supDepth = isClosing ? Math.max(0, supDepth - 1) : supDepth + 1;
      }
      if (!isSelfClosing) {
        if (
          !isClosing &&
          (tag === 'aside' || tag === 'div' || tag === 'section' || tag === 'li' || tag === 'p')
        ) {
          if (attrStr && /\b(?:epub:type|type|role|class)\s*=/i.test(attrStr)) {
            if (isFootnoteDefAttrText(tag, attrStr)) {
              noteDefTagStack.push(tag);
            }
          }
        } else if (
          isClosing &&
          noteDefTagStack.length > 0 &&
          noteDefTagStack[noteDefTagStack.length - 1] === tag
        ) {
          noteDefTagStack.pop();
        }
      }

      if (tag === 'a') {
        if (!isClosing && !isSelfClosing) {
          if (
            navDepth === 0 &&
            headingDepth === 0 &&
            noteDefTagStack.length === 0 &&
            attrStr &&
            /\bhref\s*=/i.test(attrStr)
          ) {
            const rawHref = (extractXmlAttribute(attrStr, 'href') || '').trim();
            const isExternal = /^(?:https?:|mailto:|tel:|javascript:)/i.test(rawHref);
            const isNoteref = isNoterefAttrText(attrStr);
            const isBacklink = isBacklinkAttrText(attrStr);
            if (rawHref && !isExternal && !isBacklink) {
              const hashIdx = rawHref.indexOf('#');
              let targetPath = '';
              let targetFrag = '';
              if (hashIdx === 0) {
                targetPath = curPathLower;
                let frag = rawHref.slice(1);
                try {
                  frag = decodeURIComponent(frag);
                } catch (_) {
                  // keep raw
                }
                targetFrag = frag.trim().toLowerCase();
              } else if (hashIdx > 0) {
                const parts = splitHrefWithFragment(curDir, rawHref);
                targetPath = parts.path;
                targetFrag = parts.fragment;
              } else if (isNoteref) {
                targetPath = normalizeZipPath(curDir, rawHref).toLowerCase();
                targetFrag = '';
              }
              if (targetFrag || isNoteref) {
                const rawSrcId = extractXmlAttribute(attrStr, 'id') || extractXmlAttribute(attrStr, 'name') || '';
                activeLink = {
                  targetPath: targetPath || curPathLower,
                  targetFrag: targetFrag,
                  srcId: rawSrcId.trim().toLowerCase(),
                  isNoteref: isNoteref,
                  inSup: supDepth > 0,
                  paraIdx: paragraphs.length,
                  offsetInPara: curText.length,
                  text: '',
                };
              }
            }
          }
        } else if (isClosing && activeLink) {
          const markText = activeLink.text.replace(/\s+/g, ' ').trim();
          const eligible =
            !isBacklinkText(markText) &&
            (activeLink.isNoteref ||
              (activeLink.inSup && markText.length > 0 && markText.length <= 14) ||
              isPlausibleFootnoteMark(markText));
          if (eligible && rawFootnotes.length < MAX_FOOTNOTE_REFS) {
            rawFootnotes.push({
              paraIdx: activeLink.paraIdx,
              offsetInPara: activeLink.offsetInPara,
              mark: (markText || '*').slice(0, 16),
              targetPath: activeLink.targetPath,
              targetFrag: activeLink.targetFrag,
              srcPath: curPathLower,
              srcId: activeLink.srcId,
              isNoteref: activeLink.isNoteref,
            });
          }
          activeLink = null;
        }
      }

      if (!isClosing && attrStr && /\b(?:id|name)\s*=/i.test(attrStr)) {
        const rawId = extractXmlAttribute(attrStr, 'id') || extractXmlAttribute(attrStr, 'name');
        const anchorKey = rawId ? rawId.trim().toLowerCase() : '';
        if (anchorKey && !anchorParagraphs.has(anchorKey)) {
          if (tag !== 'a' && tag !== 'span' && curText.length > 0) {
            flushParagraph();
          }
          anchorParagraphs.set(anchorKey, paragraphs.length);
        }
      }

      if (tag === 'hr') {
        flushParagraph();
        paragraphs.push('* * *');
        continue;
      }
      if ((tag === 'img' || tag === 'image') && !isClosing) {
        if (navDepth > 0 || noteDefTagStack.length > 0) continue;
        const rawSrc = (
          tag === 'img'
            ? extractXmlAttribute(attrStr, 'src')
            : extractXmlAttribute(attrStr, 'href')
        ) || '';
        const trimmedSrc = rawSrc.trim();
        const rawAlt = extractXmlAttribute(attrStr, 'alt') || '';
        const cleanAlt = rawAlt
          .replace(/[\u0000-\u001f|]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80);

        let emitted = false;
        if (imageCollector && trimmedSrc && !/^(?:https?:|data:|mailto:)/i.test(trimmedSrc)) {
          const cleanSrc = trimmedSrc.split('#')[0].split('?')[0];
          if (cleanSrc && !cleanSrc.toLowerCase().endsWith('.svg')) {
            const normSrc = normalizeZipPath(curDir, cleanSrc);
            const imgId = imageCollector.add(normSrc);
            if (imgId > 0) {
              flushParagraph();
              paragraphs.push(
                cleanAlt ? INLINE_IMAGE_PREFIX + imgId + '|' + cleanAlt : INLINE_IMAGE_PREFIX + imgId
              );
              emitted = true;
            }
          }
        }
        if (!emitted && cleanAlt) {
          flushParagraph();
          paragraphs.push('[' + cleanAlt + ']');
        }
        continue;
      }
      if (tag === 'br') {
        if (curText.length > 0 && !curText.endsWith(' ')) curText += ' ';
        continue;
      }
      if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
        flushParagraph();
        if (!isSelfClosing) {
          headingDepth = isClosing ? Math.max(0, headingDepth - 1) : headingDepth + 1;
        }
        continue;
      }
      if (tag === 'blockquote') {
        flushParagraph();
        if (!isSelfClosing) {
          blockquoteDepth = isClosing ? Math.max(0, blockquoteDepth - 1) : blockquoteDepth + 1;
        }
        continue;
      }
      if (tag === 'li') {
        flushParagraph();
        if (!isSelfClosing) {
          listItemDepth = isClosing ? Math.max(0, listItemDepth - 1) : listItemDepth + 1;
        }
        continue;
      }
      if (
        tag === 'p' ||
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'aside' ||
        tag === 'ul' ||
        tag === 'ol' ||
        tag === 'h4' ||
        tag === 'h5' ||
        tag === 'h6' ||
        tag === 'tr' ||
        tag === 'dd' ||
        tag === 'dt'
      ) {
        flushParagraph();
      }
    }

    flushParagraph();

    const title = (detectedTitle || fallbackTitle || 'Section').slice(0, 92);
    return {
      title,
      detectedTitle,
      paragraphs,
      anchorParagraphs,
      rawFootnotes,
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

    // Reject DRM-encrypted EPUBs cleanly rather than outputting gibberish
    const encXml = await readZipEntryText(zip, 'META-INF/encryption.xml');
    if (encXml && hasDrmEncryptionXml(encXml)) {
      throw new Error('This EPUB is DRM-protected and cannot be converted.');
    }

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

    // Parse manifest <item id="..." href="..." properties="..." media-type="...">
    const manifest = new Map();
    const manifestMeta = new Map();
    let navHref = '';
    let ncxHref = '';
    let coverHref = '';
    let coverFallbackHref = '';
    const itemTags = opfXml.match(/<(?:[a-z0-9_-]+:)?item\s+[^>]*>/gi) || [];
    for (let i = 0; i < itemTags.length; i++) {
      const tagText = itemTags[i];
      const id = extractXmlAttribute(tagText, 'id');
      const href = extractXmlAttribute(tagText, 'href');
      if (id && href) {
        const cleanHref = href.split('#')[0];
        manifest.set(id, cleanHref);
        const props = (extractXmlAttribute(tagText, 'properties') || '').toLowerCase();
        const mediaType = (extractXmlAttribute(tagText, 'media-type') || '').toLowerCase();
        const isRaster =
          !mediaType.includes('svg') &&
          (mediaType.startsWith('image/') || /\.(?:jpe?g|png|gif|bmp|webp)$/i.test(cleanHref));
        manifestMeta.set(id, { href: cleanHref, isRaster: isRaster });
        if (!navHref && /\bnav\b/.test(props)) {
          navHref = cleanHref;
        }
        if (!ncxHref && mediaType === 'application/x-dtbncx+xml') {
          ncxHref = cleanHref;
        }
        if (!coverHref && isRaster && /\bcover-image\b/.test(props)) {
          coverHref = cleanHref;
        }
        if (!coverFallbackHref && isRaster && (/cover/i.test(id) || /cover/i.test(cleanHref))) {
          coverFallbackHref = cleanHref;
        }
      }
    }
    if (!coverHref) {
      const metaTags = opfXml.match(/<(?:[a-z0-9_-]+:)?meta\s+[^>]*>/gi) || [];
      for (let i = 0; i < metaTags.length; i++) {
        const nameAttr = (extractXmlAttribute(metaTags[i], 'name') || '').trim().toLowerCase();
        const contentAttr = (extractXmlAttribute(metaTags[i], 'content') || '').trim();
        if (nameAttr === 'cover' && contentAttr) {
          const itemInfo = manifestMeta.get(contentAttr);
          if (itemInfo && itemInfo.isRaster) {
            coverHref = itemInfo.href;
            break;
          }
        }
      }
    }
    if (!coverHref && coverFallbackHref) {
      coverHref = coverFallbackHref;
    }

    // Check <spine toc="..."> pointer for EPUB2 NCX
    const spineMatch = opfXml.match(/<(?:[a-z0-9_-]+:)?spine\b([^>]*)>/i);
    if (spineMatch) {
      const tocId = extractXmlAttribute(spineMatch[1] || '', 'toc');
      if (tocId && manifest.has(tocId)) {
        ncxHref = manifest.get(tocId);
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

    // Parse real Table of Contents (EPUB3 nav first, falling back to EPUB2 toc.ncx)
    let tocByPath = new Map();
    if (navHref) {
      const navPath = normalizeZipPath(opfDir, navHref);
      const navXml = await readZipEntryText(zip, navPath);
      if (navXml) {
        const navDir = navPath.includes('/') ? navPath.slice(0, navPath.lastIndexOf('/') + 1) : '';
        tocByPath = parseEpub3NavToc(navXml, navDir);
      }
    }
    if (tocByPath.size === 0) {
      let ncxPath = ncxHref ? normalizeZipPath(opfDir, ncxHref) : '';
      if (!ncxPath) {
        for (const name of zip.entries.keys()) {
          if (name.toLowerCase().endsWith('.ncx')) {
            ncxPath = name;
            break;
          }
        }
      }
      if (ncxPath) {
        const ncxXml = await readZipEntryText(zip, ncxPath);
        if (ncxXml) {
          const ncxDir = ncxPath.includes('/') ? ncxPath.slice(0, ncxPath.lastIndexOf('/') + 1) : '';
          tocByPath = parseEpub2NcxToc(ncxXml, ncxDir);
        }
      }
    }

    const chapters = [];
    const bodyParts = [];
    const spineHtmlCache = new Map();
    const tocTargetKeys = new Set();
    for (const list of tocByPath.values()) {
      for (let t = 0; t < list.length; t++) {
        if (list[t].fragment) {
          tocTargetKeys.add(list[t].path + '#' + list[t].fragment);
        }
      }
    }
    const pendingFootnotes = [];
    const collectedImagePaths = [];
    const imageIdByLowerPath = new Map();
    const imageCollector = {
      add: function (zipPath) {
        const key = String(zipPath || '').toLowerCase();
        if (!key) return 0;
        const existing = imageIdByLowerPath.get(key);
        if (existing) return existing;
        if (collectedImagePaths.length >= MAX_BOOK_IMAGES) return 0;
        collectedImagePaths.push(zipPath);
        const id = collectedImagePaths.length;
        imageIdByLowerPath.set(key, id);
        return id;
      },
    };
    let currentByteIndex = 1;

    function mapOffsetAcrossSoftHyphens(hyphenatedStr, plainOffset) {
      if (!opts.softHyphens || plainOffset <= 0) {
        return Math.min(hyphenatedStr.length, Math.max(0, plainOffset));
      }
      let seen = 0;
      for (let idx = 0; idx < hyphenatedStr.length; idx++) {
        if (seen >= plainOffset) return idx;
        if (hyphenatedStr.charCodeAt(idx) !== 0x00ad) seen++;
      }
      return hyphenatedStr.length;
    }

    for (let i = 0; i < spineHrefs.length; i++) {
      const zipHref = spineHrefs[i];
      const html = await readZipEntryText(zip, zipHref);
      if (!html) continue;
      spineHtmlCache.set(zipHref.toLowerCase(), html);

      const chap = stripXhtmlToChapter(
        html,
        'Section ' + (chapters.length + 1),
        zipHref,
        imageCollector
      );
      if (chap.paragraphs.length === 0) continue;

      const processedParas = opts.softHyphens
        ? chap.paragraphs.map(function (p) {
            return (p.startsWith('*') && p.endsWith('*')) || p.startsWith(INLINE_IMAGE_PREFIX)
              ? p
              : injectSoftHyphens(p);
          })
        : chap.paragraphs;

      // Track exact byte offset of each paragraph so multi-chapter #fragment TOC entries land accurately
      const paraByteOffsets = new Array(processedParas.length);
      let localByte = currentByteIndex;
      for (let pIdx = 0; pIdx < processedParas.length; pIdx++) {
        paraByteOffsets[pIdx] = localByte;
        localByte += textEncoder.encode(processedParas[pIdx] + '\n\n').byteLength;
      }

      // Record footnote references with exact UTF-8 byte positions
      for (let f = 0; f < chap.rawFootnotes.length && pendingFootnotes.length < MAX_FOOTNOTE_REFS; f++) {
        const rf = chap.rawFootnotes[f];
        const pIdx = Math.min(processedParas.length - 1, Math.max(0, rf.paraIdx));
        const mappedOff = mapOffsetAcrossSoftHyphens(processedParas[pIdx], rf.offsetInPara);
        const byteIdx =
          paraByteOffsets[pIdx] + textEncoder.encode(processedParas[pIdx].slice(0, mappedOff)).byteLength;
        pendingFootnotes.push({
          pos: byteIdx,
          mark: rf.mark,
          targetPath: rf.targetPath,
          targetFrag: rf.targetFrag,
          srcPath: rf.srcPath,
          srcId: rf.srcId,
          isNoteref: rf.isNoteref,
        });
      }

      const fileTocEntries = lookupTocEntries(tocByPath, zipHref);
      const resolvedForFile = [];
      for (let t = 0; t < fileTocEntries.length; t++) {
        const tocItem = fileTocEntries[t];
        if (!tocItem.fragment) {
          resolvedForFile.push({ title: tocItem.title, paraIdx: 0 });
        } else if (chap.anchorParagraphs.has(tocItem.fragment)) {
          const pIdx = Math.min(processedParas.length - 1, chap.anchorParagraphs.get(tocItem.fragment));
          resolvedForFile.push({ title: tocItem.title, paraIdx: pIdx });
        }
      }

      if (resolvedForFile.length > 0) {
        resolvedForFile.sort(function (a, b) { return a.paraIdx - b.paraIdx; });
        let lastByte = -1;
        for (let r = 0; r < resolvedForFile.length; r++) {
          const byteIdx = paraByteOffsets[resolvedForFile[r].paraIdx];
          if (byteIdx === lastByte) continue;
          lastByte = byteIdx;
          const cleanTitle = resolvedForFile[r].title.replace(/["\\\r\n\t]/g, ' ').trim();
          chapters.push({
            title: cleanTitle || 'Section ' + (chapters.length + 1),
            index: byteIdx,
          });
        }
      } else {
        const fallback =
          (fileTocEntries[0] && fileTocEntries[0].title) ||
          chap.detectedTitle ||
          'Section ' + (chapters.length + 1);
        chapters.push({
          title: fallback.replace(/["\\\r\n\t]/g, ' ').trim() || 'Section ' + (chapters.length + 1),
          index: paraByteOffsets[0],
        });
      }

      const sectionText = processedParas.join('\n\n') + '\n\n';
      bodyParts.push(sectionText);
      currentByteIndex = localByte;
    }

    const body = bodyParts.join('');
    if (!body.trim()) {
      throw new Error('EPUB archive contained no readable text paragraphs.');
    }

    // Post-spine footnote resolution pass
    const seenSrcKeys = new Set();
    const filteredPending = pendingFootnotes.filter(function (pf) {
      const key = pf.targetPath + '#' + pf.targetFrag;
      if (!pf.isNoteref && tocTargetKeys.has(key)) return false;
      if (pf.targetFrag && seenSrcKeys.has(key)) return false;
      if (pf.srcId) {
        seenSrcKeys.add(pf.srcPath + '#' + pf.srcId);
      }
      return true;
    });

    const wantedByFile = new Map();
    for (let i = 0; i < filteredPending.length; i++) {
      const pf = filteredPending[i];
      let set = wantedByFile.get(pf.targetPath);
      if (!set) {
        set = new Set();
        wantedByFile.set(pf.targetPath, set);
      }
      set.add(pf.targetFrag);
    }

    const resolvedTargetsByFile = new Map();
    for (const entry of wantedByFile.entries()) {
      const targetPath = entry[0];
      const fragSet = entry[1];
      let html = spineHtmlCache.get(targetPath);
      if (html === undefined) {
        html = await readZipEntryText(zip, targetPath);
      }
      if (html) {
        resolvedTargetsByFile.set(targetPath, extractFootnoteTargetsFromXhtml(html, fragSet));
      }
    }

    const notes = [];
    for (let i = 0; i < filteredPending.length; i++) {
      const pf = filteredPending[i];
      const targetMap = resolvedTargetsByFile.get(pf.targetPath);
      const rawTargetText = targetMap && targetMap.get(pf.targetFrag);
      if (!rawTargetText) continue;
      const cleanNoteText = stripLeadingFootnoteMarker(rawTargetText, pf.mark);
      if (!cleanNoteText) continue;
      notes.push({
        pos: pf.pos,
        mark: pf.mark,
        text: cleanNoteText,
      });
    }
    notes.sort(function (a, b) { return a.pos - b.pos; });

    // Post-spine inline image conversion pass (1-bit MSB + zlib + base64)
    const images = [];
    let imageArenaUsed = 0;
    for (let i = 0; i < collectedImagePaths.length; i++) {
      const imgPath = collectedImagePaths[i];
      let encoded = null;
      if (imageArenaUsed < MAX_IMAGE_ARENA_BYTES) {
        try {
          const imgBytes = await readZipEntryBytes(zip, imgPath);
          if (imgBytes && imgBytes.length > 0 && imgBytes.length <= 2 * 1024 * 1024) {
            const lower = imgPath.toLowerCase();
            const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
              ? 'image/jpeg'
              : lower.endsWith('.gif')
                ? 'image/gif'
                : lower.endsWith('.bmp')
                  ? 'image/bmp'
                  : 'image/png';
            const decoded = await decodeImageBytesToGrayAlpha(imgBytes, mime);
            if (decoded) {
              const cand = await encodeGrayAlphaTo1BitBase64(decoded.ga, decoded.width, decoded.height);
              if (cand && imageArenaUsed + cand.b.length <= MAX_IMAGE_ARENA_BYTES) {
                encoded = cand;
                imageArenaUsed += cand.b.length;
              }
            }
          }
        } catch (_) {
          // Skip undecodable image gracefully
        }
      }
      images.push(encoded || { w: 0, h: 0, b: '' });
    }
    const hasValidImages = images.some(function (im) { return im.w > 0 && im.h > 0 && im.b.length > 0; });

    let coverImage = null;
    if (coverHref) {
      try {
        const coverPath = normalizeZipPath(opfDir, coverHref);
        const coverBytes =
          (await readZipEntryBytes(zip, coverPath)) || (await readZipEntryBytes(zip, coverHref));
        if (coverBytes && coverBytes.length > 0 && coverBytes.length <= 2 * 1024 * 1024) {
          const lower = coverHref.toLowerCase();
          const mime = lower.endsWith('.jpg') || lower.endsWith('.jpeg')
            ? 'image/jpeg'
            : lower.endsWith('.gif')
              ? 'image/gif'
              : lower.endsWith('.bmp')
                ? 'image/bmp'
                : 'image/png';
          const decoded = await decodeImageBytesToGrayAlpha(coverBytes, mime);
          if (decoded) {
            coverImage = await encodeGrayAlphaCoverTo1BitBase64(decoded.ga, decoded.width, decoded.height);
          }
        }
      } catch (_) {
        // Fallback to editorial jacket
      }
    }

    return {
      title: bookTitle,
      sourceFormat: 'epub',
      chapters,
      notes,
      images: hasValidImages ? images : [],
      cover: coverImage,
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
    const cleanNotes = Array.isArray(book.notes)
      ? book.notes
          .map(function (n) {
            const text = String(n.text || '').replace(/[\u0001-\u0006\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (!text) return null;
            return {
              pos: Math.max(1, Math.floor(n.pos || 1)),
              mark: String(n.mark || '*').replace(/[\u0001-\u0006\r\n\t]+/g, ' ').trim().slice(0, 16) || '*',
              text: text,
            };
          })
          .filter(Boolean)
      : [];
    const cleanImages = Array.isArray(book.images)
      ? book.images.map(function (im) {
          const w = Math.max(0, Math.floor((im && im.w) || 0));
          const h = Math.max(0, Math.floor((im && im.h) || 0));
          const b = im && typeof im.b === 'string' ? im.b : '';
          return w > 0 && h > 0 && b.length > 0 ? { w: w, h: h, b: b } : { w: 0, h: 0, b: '' };
        })
      : [];
    const hasValidImages = cleanImages.some(function (im) { return im.w > 0 && im.h > 0 && im.b.length > 0; });
    const cleanCover =
      book.cover && book.cover.w > 0 && book.cover.h > 0 && typeof book.cover.b === 'string' && book.cover.b.length > 0
        ? { w: Math.floor(book.cover.w), h: Math.floor(book.cover.h), b: book.cover.b }
        : null;
    const headerObj =
      cleanNotes.length > 0 || hasValidImages || cleanCover
        ? Object.assign(
            { v: 5, chapters: cleanChapters },
            cleanNotes.length > 0 ? { notes: cleanNotes } : {},
            hasValidImages ? { images: cleanImages } : {},
            cleanCover ? { cover: cleanCover } : {}
          )
        : { chapters: cleanChapters };
    const text = JSON.stringify(headerObj) + '\n---PDB---\n' + book.body;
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
    const preset = FONT_PRESETS[(style && style.fontPreset) || 'dejavu-serif'] || FONT_PRESETS['dejavu-serif'];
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

    function pushOversizedToken(tokText) {
      const useHyphen = /[A-Za-z0-9\u00C0-\u024F\u0370-\u04FF]/.test(tokText);
      let rem = tokText;
      let guard = 0;
      while (rem.length > 0 && guard < 128) {
        guard++;
        const curAvail = isFirst ? maxWidth - firstLineIndent : maxWidth;
        if (ctx.measureText(rem).width <= curAvail) {
          currentLine = rem;
          return;
        }
        let bestLen = 0;
        let bestDash = '';
        for (let k = 1; k < rem.length; k++) {
          const code = rem.charCodeAt(k - 1);
          if (code >= 0xd800 && code <= 0xdbff && k < rem.length) continue;
          const prefix = rem.slice(0, k);
          const dash = useHyphen && !/[-—/]$/.test(prefix) ? '-' : '';
          if (ctx.measureText(prefix + dash).width <= curAvail) {
            bestLen = k;
            bestDash = dash;
          } else {
            break;
          }
        }
        if (bestLen <= 0) {
          bestLen = 1;
          if (rem.length >= 2) {
            const c0 = rem.charCodeAt(0);
            if (c0 >= 0xd800 && c0 <= 0xdbff) bestLen = 2;
          }
          const prefix = rem.slice(0, bestLen);
          bestDash = useHyphen && bestLen < rem.length && !/[-—/]$/.test(prefix) ? '-' : '';
        }
        lines.push({ text: rem.slice(0, bestLen) + bestDash, indent: isFirst ? firstLineIndent : 0 });
        isFirst = false;
        rem = rem.slice(bestLen);
      }
      currentLine = rem;
    }

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const availWidth = isFirst ? maxWidth - firstLineIndent : maxWidth;
      const sep = currentLine && tok.spaceBefore ? ' ' : '';
      const candidate = currentLine ? currentLine + sep + tok.text : tok.text;

      if (ctx.measureText(candidate).width <= availWidth) {
        currentLine = candidate;
      } else if (!currentLine) {
        pushOversizedToken(tok.text);
      } else {
        lines.push({ text: currentLine, indent: isFirst ? firstLineIndent : 0 });
        isFirst = false;
        currentLine = '';
        if (ctx.measureText(tok.text).width <= maxWidth) {
          currentLine = tok.text;
        } else {
          pushOversizedToken(tok.text);
        }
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
    SCRIPT_SAMPLE_BOOKS,
    getSampleBookForPreset,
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
