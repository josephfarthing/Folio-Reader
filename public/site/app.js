/**
 * Folio Static Website — Interactive Controller
 * Zero external libraries. Wires file upload, drag-and-drop, format switching,
 * live 400x240 Playdate 1-bit screen preview, and local .pdb / .xtc export.
 */
(function () {
  'use strict';

  const FC = window.FolioConverter;
  if (!FC) return;

  const state = {
    sourceType: 'sample', // 'sample' | 'epub' | 'text'
    sourceFileName: FC.SAMPLE_BOOK.fileName,
    sourceArrayBuffer: null,
    sourceRawText: FC.SAMPLE_BOOK.text,
    book: null,
    format: 'pdb', // 'pdb' | 'xtc'
    softHyphens: true,
    collapseNewlines: true,
    xtcStyle: {
      fontPreset: 'dejavu-serif',
      customFontFamily: '',
      fontSize: 20,
      spacing: 'normal',
      margins: 'standard',
      indent: true,
      direction: 'auto',
      threshold: 148,
    },
    pages: [],
    currentPage: 0,
    inverted: false,
    isExporting: false,
  };

  // DOM handles
  const el = {
    dropzone: document.getElementById('dropzone'),
    dropzoneTitle: document.getElementById('dropzone-title'),
    dropzoneSub: document.getElementById('dropzone-sub'),
    chooseFileBtn: document.getElementById('choose-file-btn'),
    fileInput: document.getElementById('book-file-input'),
    loadSampleBtn: document.getElementById('load-sample-btn'),
    titleInput: document.getElementById('book-title-input'),
    sourceFormatLabel: document.getElementById('source-format-label'),
    fmtPdbBtn: document.getElementById('fmt-pdb-btn'),
    fmtXtcBtn: document.getElementById('fmt-xtc-btn'),
    formatCaption: document.getElementById('format-caption'),
    pdbOptions: document.getElementById('pdb-options'),
    xtcOptions: document.getElementById('xtc-options'),
    optSoftHyphens: document.getElementById('opt-soft-hyphens'),
    optCollapseLines: document.getElementById('opt-collapse-lines'),
    xtcFontSelect: document.getElementById('xtc-font-select'),
    xtcCustomFontBtn: document.getElementById('xtc-custom-font-btn'),
    xtcCustomFontInput: document.getElementById('xtc-custom-font-input'),
    xtcCustomFontName: document.getElementById('xtc-custom-font-name'),
    xtcSizeRange: document.getElementById('xtc-size-range'),
    xtcSizeValue: document.getElementById('xtc-size-value'),
    spacingBtns: Array.from(document.querySelectorAll('.spacing-btn')),
    dirBtns: Array.from(document.querySelectorAll('.dir-btn')),
    xtcThresholdRange: document.getElementById('xtc-threshold-range'),
    xtcThresholdValue: document.getElementById('xtc-threshold-value'),
    statChapters: document.getElementById('stat-chapters'),
    statWords: document.getElementById('stat-words'),
    statSizeLabel: document.getElementById('stat-size-label'),
    statSize: document.getElementById('stat-size'),
    downloadBtn: document.getElementById('download-converted-btn'),
    statusMsg: document.getElementById('converter-status'),
    previewCanvas: document.getElementById('playdate-preview'),
    previewFormatTag: document.getElementById('preview-format-tag'),
    prevPageBtn: document.getElementById('prev-page-btn'),
    nextPageBtn: document.getElementById('next-page-btn'),
    pageCounter: document.getElementById('page-counter'),
    invertLcdBtn: document.getElementById('invert-lcd-btn'),
  };

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');

  function formatBytes(byteCount) {
    if (byteCount < 1024) return byteCount + ' B';
    if (byteCount < 1024 * 1024) return (byteCount / 1024).toFixed(1) + ' KB';
    return (byteCount / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function sanitizeDownloadName(rawTitle, ext) {
    const clean = (rawTitle || 'Folio_Book')
      .trim()
      .replace(/[^A-Za-z0-9\-_ .]+/g, '')
      .replace(/\s+/g, '_')
      .slice(0, 64);
    return (clean || 'Folio_Book') + '.' + ext;
  }

  function setStatus(message, kind) {
    el.statusMsg.textContent = message;
    el.statusMsg.dataset.state = kind || 'idle';
  }

  function triggerBlobDownload(bytes, fileName, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 2000);
  }

  async function reparseCurrentSource() {
    const opts = {
      softHyphens: state.format === 'pdb' ? state.softHyphens : false,
      collapseNewlines: state.collapseNewlines,
    };

    if (state.sourceType === 'epub' && state.sourceArrayBuffer) {
      state.book = await FC.parseEpubBuffer(state.sourceArrayBuffer, state.sourceFileName, opts);
    } else {
      state.book = FC.parseTextDocument(state.sourceRawText || '', state.sourceFileName, opts);
    }

    repaginateAndRender(true);
  }

  function repaginateAndRender(resetPage) {
    if (!state.book) return;

    const previewStyle =
      state.format === 'xtc'
        ? state.xtcStyle
        : {
            fontPreset: 'dejavu-serif',
            fontSize: 20,
            spacing: 'normal',
            margins: 'standard',
            indent: true,
            threshold: 148,
          };

    const layout = FC.paginateBookForCanvas(state.book, previewStyle, measureCtx);
    state.pages = layout.pages;
    if (resetPage || state.currentPage >= state.pages.length) {
      state.currentPage = 0;
    }

    renderCurrentPreview();
    updateSummaryStats();
  }

  function renderCurrentPreview() {
    if (!state.pages.length) return;
    const previewStyle =
      state.format === 'xtc'
        ? state.xtcStyle
        : {
            fontPreset: 'dejavu-serif',
            fontSize: 20,
            spacing: 'normal',
            margins: 'standard',
            indent: true,
            threshold: 148,
          };

    FC.renderPreviewScreen(
      el.previewCanvas,
      state.pages[state.currentPage],
      state.currentPage,
      state.pages.length,
      previewStyle,
      state.inverted
    );

    el.pageCounter.textContent =
      (state.currentPage + 1) + ' / ' + state.pages.length;
    el.prevPageBtn.disabled = state.currentPage <= 0;
    el.nextPageBtn.disabled = state.currentPage >= state.pages.length - 1;
    el.previewFormatTag.textContent =
      state.format === 'xtc' ? 'XTC' : 'PDB';
  }

  function updateSummaryStats() {
    if (!state.book) return;
    el.statChapters.textContent = String(state.book.chapters.length);
    el.statWords.textContent = state.book.wordCount.toLocaleString();

    if (state.format === 'pdb') {
      const pdb = FC.buildPdbOutput(state.book);
      el.statSizeLabel.textContent = 'Size';
      el.statSize.textContent = formatBytes(pdb.byteLength);
      el.downloadBtn.textContent = 'Download .pdb';
    } else {
      // Conservative estimate (~1.7 KB Zlib compressed per 400x224 1-bit text page)
      const estBytes = state.pages.length * 1750 + state.pages.length * 8 + 512;
      el.statSizeLabel.textContent = 'Est. (' + state.pages.length + ' pg)';
      el.statSize.textContent = '~' + formatBytes(estBytes);
      el.downloadBtn.textContent = 'Download .xtc';
    }
  }

  function setFormat(nextFormat, skipReparse) {
    state.format = nextFormat;
    const isPdb = nextFormat === 'pdb';
    el.fmtPdbBtn.setAttribute('aria-pressed', String(isPdb));
    el.fmtXtcBtn.setAttribute('aria-pressed', String(!isPdb));
    el.pdbOptions.classList.toggle('hidden', !isPdb);
    el.xtcOptions.classList.toggle('hidden', isPdb);
    el.formatCaption.textContent = isPdb
      ? 'Recommended for most books — opens instantly while letting you change fonts, sizes, and margins on Playdate.'
      : 'Intended for non-Latin scripts (Japanese, Chinese, Korean, Arabic, Hebrew, Ukrainian, Greek, Indic, Thai) or complex custom-font books — bakes fixed 400×224 1-bit pages.';

    if (!skipReparse) {
      if (state.sourceType === 'sample') {
        loadSampleBook(isPdb ? 'dejavu-serif' : state.xtcStyle.fontPreset).catch(function (err) {
          setStatus('Error: ' + err.message, 'error');
        });
      } else {
        reparseCurrentSource().catch(function (err) {
          setStatus('Error: ' + err.message, 'error');
        });
      }
    }
  }

  async function handleFileSelection(file) {
    if (!file) return;
    const lower = file.name.toLowerCase();
    const allowed = ['.epub', '.txt', '.md', '.html', '.htm', '.pdb'];
    const isSupported = allowed.some(function (ext) {
      return lower.endsWith(ext);
    });

    if (!isSupported) {
      setStatus('Unsupported file. Choose .epub, .txt, .md, or .html.', 'error');
      return;
    }

    setStatus('Reading ' + file.name + '…', 'idle');

    try {
      if (lower.endsWith('.epub')) {
        const buffer = await file.arrayBuffer();
        state.sourceType = 'epub';
        state.sourceFileName = file.name;
        state.sourceArrayBuffer = buffer;
        state.sourceRawText = null;
      } else {
        const text = await file.text();
        state.sourceType = 'text';
        state.sourceFileName = file.name;
        state.sourceArrayBuffer = null;
        state.sourceRawText = text;
      }

      await reparseCurrentSource();

      const detected = FC.detectDocumentScript ? FC.detectDocumentScript(state.book.body) : null;
      state.book.detectedScript = detected;

      el.titleInput.value = state.book.title;
      el.dropzoneTitle.textContent = file.name;
      el.dropzoneSub.textContent =
        formatBytes(file.size) +
        ' · ' +
        state.book.chapters.length +
        ' chapter' +
        (state.book.chapters.length === 1 ? '' : 's');
      el.sourceFormatLabel.textContent =
        detected && detected.isNonLatin
          ? state.book.sourceFormat.toUpperCase() + ' · ' + detected.label
          : state.book.sourceFormat.toUpperCase();

      if (detected && detected.isNonLatin) {
        state.xtcStyle.fontPreset = detected.recommendedFont;
        if (el.xtcFontSelect) el.xtcFontSelect.value = detected.recommendedFont;
        setFormat('xtc', true);
        await reparseCurrentSource();
        const presetLabel =
          (FC.FONT_PRESETS[detected.recommendedFont] &&
            FC.FONT_PRESETS[detected.recommendedFont].label) ||
          detected.label;
        setStatus(
          'Detected ' +
            detected.label +
            ' text — switched to .xtc (' +
            presetLabel +
            ').',
          'success'
        );
      } else {
        setStatus('Loaded "' + state.book.title + '".', 'success');
      }
    } catch (err) {
      setStatus(err && err.message ? err.message : 'Could not read that file.', 'error');
    }
  }

  async function loadSampleBook(presetOverride) {
    const activePreset =
      presetOverride !== undefined
        ? presetOverride
        : state.format === 'xtc'
          ? state.xtcStyle.fontPreset
          : 'dejavu-serif';
    const sample = FC.getSampleBookForPreset
      ? FC.getSampleBookForPreset(activePreset)
      : FC.SAMPLE_BOOK;

    state.sourceType = 'sample';
    state.sourceFileName = sample.fileName;
    state.sourceArrayBuffer = null;
    state.sourceRawText = sample.text;
    await reparseCurrentSource();

    el.titleInput.value = sample.title;
    el.dropzoneTitle.textContent = 'Drop a book here';
    el.dropzoneSub.textContent = '.epub, .txt, .md, or .html';
    el.sourceFormatLabel.textContent = sample.scriptLabel
      ? 'Sample · ' + sample.scriptLabel
      : 'Sample';
    setStatus('Ready.', 'idle');
  }

  async function handleDownloadConverted() {
    if (!state.book || state.isExporting) return;

    const chosenTitle = el.titleInput.value.trim() || state.book.title;
    state.isExporting = true;
    el.downloadBtn.disabled = true;

    try {
      if (state.format === 'pdb') {
        const pdb = FC.buildPdbOutput(state.book);
        const fileName = sanitizeDownloadName(chosenTitle, 'pdb');
        triggerBlobDownload(pdb.bytes, fileName, 'text/plain;charset=utf-8');
        setStatus('Saved ' + fileName + ' (' + formatBytes(pdb.byteLength) + ').', 'success');
      } else {
        setStatus('Rendering 1-bit pages…', 'idle');
        const result = await FC.buildXtc2File(
          state.book,
          state.xtcStyle,
          function (donePages, totalPages) {
            setStatus('Packing page ' + donePages + ' / ' + totalPages + '…', 'idle');
          }
        );
        const fileName = sanitizeDownloadName(chosenTitle, 'xtc');
        triggerBlobDownload(result.bytes, fileName, 'application/octet-stream');
        el.statSizeLabel.textContent = 'Size (' + result.totalPages + ' pg)';
        el.statSize.textContent = formatBytes(result.byteLength);
        setStatus(
          'Saved ' +
            fileName +
            ' (' +
            result.totalPages +
            ' pages, ' +
            formatBytes(result.byteLength) +
            ').',
          'success'
        );
      }
    } catch (err) {
      setStatus(
        'Export failed: ' + (err && err.message ? err.message : 'Unknown error'),
        'error'
      );
    } finally {
      state.isExporting = false;
      el.downloadBtn.disabled = false;
    }
  }

  // Wire UI listeners
  el.chooseFileBtn.addEventListener('click', function () {
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', function (e) {
    const file = e.target.files && e.target.files[0];
    if (file) handleFileSelection(file);
    e.target.value = '';
  });

  el.loadSampleBtn.addEventListener('click', function () {
    loadSampleBook();
  });

  ['dragenter', 'dragover'].forEach(function (evtName) {
    el.dropzone.addEventListener(evtName, function (e) {
      e.preventDefault();
      e.stopPropagation();
      el.dropzone.dataset.drag = 'true';
    });
  });

  ['dragleave', 'drop'].forEach(function (evtName) {
    el.dropzone.addEventListener(evtName, function (e) {
      e.preventDefault();
      e.stopPropagation();
      el.dropzone.dataset.drag = 'false';
    });
  });

  el.dropzone.addEventListener('drop', function (e) {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFileSelection(file);
  });

  el.fmtPdbBtn.addEventListener('click', function () {
    setFormat('pdb');
  });

  el.fmtXtcBtn.addEventListener('click', function () {
    setFormat('xtc');
  });

  el.optSoftHyphens.addEventListener('change', function () {
    state.softHyphens = el.optSoftHyphens.checked;
    reparseCurrentSource();
  });

  el.optCollapseLines.addEventListener('change', function () {
    state.collapseNewlines = el.optCollapseLines.checked;
    reparseCurrentSource();
  });

  el.xtcFontSelect.addEventListener('change', function () {
    state.xtcStyle.fontPreset = el.xtcFontSelect.value;
    if (state.sourceType === 'sample' && state.format === 'xtc') {
      loadSampleBook(state.xtcStyle.fontPreset);
    } else {
      repaginateAndRender(false);
    }
  });

  if (el.xtcCustomFontBtn && el.xtcCustomFontInput) {
    el.xtcCustomFontBtn.addEventListener('click', function () {
      el.xtcCustomFontInput.click();
    });

    el.xtcCustomFontInput.addEventListener('change', async function (e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;

      if (typeof FontFace !== 'function' || !document.fonts) {
        setStatus('Custom font loading is not supported in this browser.', 'error');
        return;
      }

      try {
        setStatus('Loading font ' + file.name + '…', 'idle');
        const buf = await file.arrayBuffer();
        const familyName = 'FolioCustom_' + Date.now();
        const face = new FontFace(familyName, buf);
        await face.load();
        document.fonts.add(face);

        state.xtcStyle.customFontFamily = familyName;
        state.xtcStyle.fontPreset = 'custom';

        let customOpt = el.xtcFontSelect.querySelector('option[value="custom"]');
        const cleanLabel = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').slice(0, 28);
        if (!customOpt) {
          customOpt = document.createElement('option');
          customOpt.value = 'custom';
          el.xtcFontSelect.insertBefore(customOpt, el.xtcFontSelect.firstChild);
        }
        customOpt.textContent = 'Custom: ' + cleanLabel;
        el.xtcFontSelect.value = 'custom';
        if (el.xtcCustomFontName) {
          el.xtcCustomFontName.textContent = file.name;
        }
        repaginateAndRender(false);
        setStatus('Loaded custom font "' + cleanLabel + '".', 'success');
      } catch (err) {
        setStatus(
          'Could not load font: ' + (err && err.message ? err.message : 'Invalid font file'),
          'error'
        );
      }
    });
  }

  el.xtcSizeRange.addEventListener('input', function () {
    state.xtcStyle.fontSize = Number(el.xtcSizeRange.value);
    el.xtcSizeValue.textContent = state.xtcStyle.fontSize + ' px';
    repaginateAndRender(false);
  });

  el.spacingBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const next = btn.dataset.spacing;
      state.xtcStyle.spacing = next;
      el.spacingBtns.forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.spacing === next));
      });
      repaginateAndRender(false);
    });
  });

  el.dirBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      const next = btn.dataset.dir || 'auto';
      state.xtcStyle.direction = next;
      el.dirBtns.forEach(function (b) {
        b.setAttribute('aria-pressed', String(b.dataset.dir === next));
      });
      repaginateAndRender(false);
    });
  });

  el.xtcThresholdRange.addEventListener('input', function () {
    state.xtcStyle.threshold = Number(el.xtcThresholdRange.value);
    el.xtcThresholdValue.textContent = String(state.xtcStyle.threshold);
    renderCurrentPreview();
  });

  el.prevPageBtn.addEventListener('click', function () {
    if (state.currentPage > 0) {
      state.currentPage--;
      renderCurrentPreview();
    }
  });

  el.nextPageBtn.addEventListener('click', function () {
    if (state.currentPage < state.pages.length - 1) {
      state.currentPage++;
      renderCurrentPreview();
    }
  });

  el.invertLcdBtn.addEventListener('click', function () {
    state.inverted = !state.inverted;
    el.invertLcdBtn.setAttribute('aria-pressed', String(state.inverted));
    el.invertLcdBtn.textContent = state.inverted ? 'Normal' : 'Invert';
    renderCurrentPreview();
  });

  el.downloadBtn.addEventListener('click', handleDownloadConverted);

  // Hero demo video: click to pause/resume, pause initially if reduced motion is preferred
  const heroVideo = document.getElementById('hero-demo-video');
  if (heroVideo) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      heroVideo.pause();
    }
    heroVideo.addEventListener('click', function () {
      if (heroVideo.paused) {
        heroVideo.play().catch(function () {});
      } else {
        heroVideo.pause();
      }
    });
  }

  // Interactive Reading Controls <-> Playdate hardware schematic sync
  const controlRows = Array.from(document.querySelectorAll('.control-row'));
  const schematicParts = Array.from(document.querySelectorAll('.playdate-schematic [data-part]'));
  let pinnedControl = 'next';

  function applyControlHighlight(controlId) {
    const activeRow = controlRows.find(function (row) {
      return row.dataset.control === controlId;
    });
    const targetParts = activeRow
      ? (activeRow.dataset.targets || '').split(/\s+/).filter(Boolean)
      : [];

    controlRows.forEach(function (row) {
      row.setAttribute('aria-pressed', String(row.dataset.control === controlId));
    });

    schematicParts.forEach(function (part) {
      const partName = part.dataset.part;
      const isMatch = targetParts.indexOf(partName) !== -1;
      part.classList.toggle('is-active', isMatch);
      part.classList.toggle('is-hold', isMatch && controlId === 'bookmark' && partName === 'btn-b');
    });
  }

  if (controlRows.length && schematicParts.length) {
    controlRows.forEach(function (row) {
      const id = row.dataset.control;
      row.addEventListener('mouseenter', function () {
        applyControlHighlight(id);
      });
      row.addEventListener('focus', function () {
        applyControlHighlight(id);
      });
      row.addEventListener('click', function () {
        pinnedControl = id;
        applyControlHighlight(id);
      });
      row.addEventListener('mouseleave', function () {
        applyControlHighlight(pinnedControl);
      });
    });

    schematicParts.forEach(function (part) {
      const activates = part.dataset.activates;
      if (!activates) return;
      part.addEventListener('mouseenter', function () {
        applyControlHighlight(activates);
      });
      part.addEventListener('mouseleave', function () {
        applyControlHighlight(pinnedControl);
      });
      part.addEventListener('click', function () {
        // Clicking B toggles between prev page and hold-to-bookmark
        if (part.dataset.part === 'btn-b' && pinnedControl === 'prev') {
          pinnedControl = 'bookmark';
        } else {
          pinnedControl = activates;
        }
        applyControlHighlight(pinnedControl);
      });
      part.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pinnedControl = activates;
          applyControlHighlight(pinnedControl);
        }
      });
    });

    applyControlHighlight(pinnedControl);
  }

  // Sync website download links with the latest published GitHub Release
  function renderReleaseMetadata(metaEl, info) {
    if (!metaEl || !info) return;
    metaEl.textContent = '';

    const hasDetails = Boolean(info.version || info.assetSizeLabel);
    if (!hasDetails) {
      metaEl.appendChild(document.createTextNode('Latest release via '));
      const fallbackLink = document.createElement('a');
      fallbackLink.href = info.releaseUrl;
      fallbackLink.target = '_blank';
      fallbackLink.rel = 'noopener noreferrer';
      fallbackLink.className = 'release-notes-link';
      fallbackLink.textContent = 'GitHub Releases';
      metaEl.appendChild(fallbackLink);
      return;
    }

    const parts = [];
    if (info.version) {
      const verSpan = document.createElement('span');
      verSpan.className = 'tabular';
      verSpan.textContent = info.version;
      parts.push(verSpan);
    }
    if (info.assetSizeLabel) {
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'tabular';
      sizeSpan.textContent = info.assetSizeLabel;
      parts.push(sizeSpan);
    }

    const notesLink = document.createElement('a');
    notesLink.href = info.releaseUrl;
    notesLink.target = '_blank';
    notesLink.rel = 'noopener noreferrer';
    notesLink.className = 'release-notes-link';
    notesLink.textContent = 'Release notes';
    parts.push(notesLink);

    parts.forEach(function (node, idx) {
      if (idx > 0) {
        metaEl.appendChild(document.createTextNode(' · '));
      }
      metaEl.appendChild(node);
    });
  }

  function syncGitHubRelease() {
    const FR = window.FolioReleases;
    if (!FR) return;

    const repoSlug =
      (document.body && document.body.dataset && document.body.dataset.githubRepo) ||
      FR.DEFAULT_REPO;
    const downloadLinks = Array.from(document.querySelectorAll('[data-release-download]'));
    const heroBtn = document.getElementById('hero-download-btn');
    const releaseMeta = document.getElementById('release-meta');

    FR.fetchLatestGitHubRelease(repoSlug).then(function (info) {
      if (!info) return;

      downloadLinks.forEach(function (link) {
        link.href = info.downloadUrl;
        if (info.hasDirectAsset) {
          link.removeAttribute('target');
          link.removeAttribute('rel');
        } else {
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
        }
      });

      if (heroBtn) {
        if (info.hasDirectAsset && info.assetName && info.assetName.length <= 28) {
          heroBtn.textContent = 'Download ' + info.assetName;
        } else if (info.version) {
          heroBtn.textContent = 'Download ' + info.version;
        }
      }

      renderReleaseMetadata(releaseMeta, info);
    });
  }

  function bindCopyButtons() {
    const buttons = Array.from(document.querySelectorAll('[data-copy-text]'));
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const text = btn.dataset.copyText || '';
        if (!text) return;

        function markCopied() {
          const prevLabel = btn.dataset.origLabel || btn.textContent || 'Copy';
          btn.dataset.origLabel = prevLabel;
          btn.textContent = 'Copied';
          if (btn._copyTimer) clearTimeout(btn._copyTimer);
          btn._copyTimer = setTimeout(function () {
            btn.textContent = btn.dataset.origLabel || 'Copy';
          }, 1800);
        }

        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(text).then(markCopied).catch(function () {
            fallbackCopy(text, markCopied);
          });
        } else {
          fallbackCopy(text, markCopied);
        }
      });
    });
  }

  function fallbackCopy(text, onDone) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      onDone();
    } catch (_) {
      // Clipboard unavailable in restricted context
    }
  }

  // ==========================================================================
  // Playdate 1-Bit Font Converter Controller
  // ==========================================================================
  function initFontConverter() {
    const FFC = window.FolioFontConverter;
    const dropzone = document.getElementById('font-dropzone');
    const previewCanvas = document.getElementById('font-preview-canvas');
    if (!FFC || !dropzone || !previewCanvas) return;

    const fel = {
      dropzone: dropzone,
      dropTitle: document.getElementById('font-dropzone-title'),
      dropSub: document.getElementById('font-dropzone-sub'),
      chooseBtn: document.getElementById('font-choose-btn'),
      fileInput: document.getElementById('font-file-input'),
      presetSelect: document.getElementById('font-preset-select'),
      nameInput: document.getElementById('font-name-input'),
      sourceLabel: document.getElementById('font-source-label'),
      modeSingleBtn: document.getElementById('font-mode-single-btn'),
      modePackBtn: document.getElementById('font-mode-pack-btn'),
      modeCaption: document.getElementById('font-mode-caption'),
      variantsRow: document.getElementById('font-variants-row'),
      italicBtn: document.getElementById('font-italic-btn'),
      italicInput: document.getElementById('font-italic-input'),
      boldBtn: document.getElementById('font-bold-btn'),
      boldInput: document.getElementById('font-bold-input'),
      cellHeightWrap: document.getElementById('font-cell-height-wrap'),
      sizeRange: document.getElementById('font-size-range'),
      sizeValue: document.getElementById('font-size-value'),
      scaleRange: document.getElementById('font-scale-range'),
      scaleValue: document.getElementById('font-scale-value'),
      thresholdRange: document.getElementById('font-threshold-range'),
      thresholdValue: document.getElementById('font-threshold-value'),
      trackingRange: document.getElementById('font-tracking-range'),
      trackingValue: document.getElementById('font-tracking-value'),
      charsetBtns: Array.from(document.querySelectorAll('.font-charset-btn')),
      kerningCheck: document.getElementById('font-kerning-check'),
      statGlyphs: document.getElementById('font-stat-glyphs'),
      statKerns: document.getElementById('font-stat-kerns'),
      statCell: document.getElementById('font-stat-cell'),
      downloadZipBtn: document.getElementById('font-download-zip-btn'),
      useXtcBtn: document.getElementById('font-use-xtc-btn'),
      quickFiles: document.getElementById('font-quick-files'),
      downloadFntBtn: document.getElementById('font-download-fnt-btn'),
      downloadPngBtn: document.getElementById('font-download-png-btn'),
      status: document.getElementById('font-converter-status'),
      previewCanvas: previewCanvas,
      previewMeta: document.getElementById('font-preview-meta'),
      previewSheetDim: document.getElementById('font-preview-sheet-dim'),
      viewBtns: Array.from(document.querySelectorAll('.font-view-btn')),
      invertBtn: document.getElementById('font-invert-btn'),
      sampleInput: document.getElementById('font-sample-input'),
    };

    const fstate = {
      presetId: 'dejavu-serif',
      customFamily: '',
      customItalicFamily: '',
      customBoldFamily: '',
      customLabel: '',
      fontFamily: FFC.SAMPLE_FONT_PRESETS[0].family,
      weight: 400,
      exportMode: 'single', // 'single' | 'pack'
      cellH: 28,
      sizeScale: 0.70,
      threshold: 124,
      tracking: 0,
      charsetMode: 'folio', // 'folio' | 'ascii'
      enableKerning: true,
      viewMode: 'lcd', // 'lcd' | 'zoom' | 'sheet'
      inverted: false,
      rendered: null,
      isExporting: false,
    };

    function setFontStatus(msg, kind) {
      if (!fel.status) return;
      fel.status.textContent = msg;
      fel.status.dataset.state = kind || 'idle';
    }

    function renderFontNow() {
      const rendered = FFC.renderBitmapFont({
        fontFamily: fstate.customFamily || fstate.fontFamily,
        weight: fstate.weight,
        style: 'normal',
        cellH: fstate.cellH,
        sizeScale: fstate.sizeScale,
        threshold: fstate.threshold,
        tracking: fstate.tracking,
        charsetMode: fstate.charsetMode,
        enableKerning: fstate.enableKerning,
      });
      fstate.rendered = rendered;

      FFC.drawBitmapFontPreview(
        fel.previewCanvas,
        rendered,
        fel.sampleInput ? fel.sampleInput.value : FFC.DEFAULT_PREVIEW_TEXT,
        { inverted: fstate.inverted, viewMode: fstate.viewMode }
      );

      if (fel.statGlyphs) fel.statGlyphs.textContent = String(rendered.charset.length);
      if (fel.statKerns) fel.statKerns.textContent = String(rendered.kerningPairs.length);
      if (fel.statCell) fel.statCell.textContent = rendered.cellW + '×' + rendered.cellH;

      if (fel.previewMeta) {
        const modeTag =
          fstate.viewMode === 'zoom'
            ? '2× PIXEL ZOOM'
            : fstate.viewMode === 'sheet'
            ? 'GLYPH SHEET'
            : '1:1 PLAYDATE';
        fel.previewMeta.textContent = modeTag + ' · ' + rendered.cellW + '×' + rendered.cellH;
      }
      if (fel.previewSheetDim) {
        fel.previewSheetDim.textContent =
          rendered.sheetWidth + '×' + rendered.sheetHeight + ' PNG';
      }
    }

    let renderTimer = null;
    function scheduleFontRender() {
      if (renderTimer) clearTimeout(renderTimer);
      renderTimer = setTimeout(renderFontNow, 30);
    }

    async function loadCustomFontFile(file, variant) {
      if (!file) return;
      const lower = file.name.toLowerCase();
      if (!/\.(ttf|otf|woff2?)$/.test(lower)) {
        setFontStatus('Unsupported font file. Choose .ttf, .otf, .woff, or .woff2.', 'error');
        return;
      }
      setFontStatus('Loading ' + file.name + '…', 'idle');
      try {
        const buf = await file.arrayBuffer();
        const familyName = 'FolioConv_' + variant + '_' + Date.now();
        const face = new FontFace(familyName, buf);
        await face.load();
        document.fonts.add(face);

        const cleanName = FFC.sanitizeFontBaseName(file.name);
        if (variant === 'regular') {
          fstate.customFamily = '"' + familyName + '"';
          fstate.customLabel = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
          fstate.weight = 400;
          if (fel.nameInput) fel.nameInput.value = cleanName;
          if (fel.sourceLabel) fel.sourceLabel.textContent = file.name;
          if (fel.dropTitle) fel.dropTitle.textContent = file.name;
          if (fel.dropSub) fel.dropSub.textContent = 'Loaded — drop another font to replace';
        } else if (variant === 'italic') {
          fstate.customItalicFamily = '"' + familyName + '"';
          if (fel.italicBtn) fel.italicBtn.textContent = 'Italic: ' + file.name.slice(0, 18);
        } else if (variant === 'bold') {
          fstate.customBoldFamily = '"' + familyName + '"';
          if (fel.boldBtn) fel.boldBtn.textContent = 'Bold: ' + file.name.slice(0, 18);
        }

        renderFontNow();
        setFontStatus('Loaded ' + file.name + ' — live 1-bit bitmap updated.', 'success');
      } catch (err) {
        setFontStatus(
          'Could not load font: ' + (err && err.message ? err.message : 'Invalid font file'),
          'error'
        );
      }
    }

    function setExportMode(mode) {
      fstate.exportMode = mode;
      const isSingle = mode === 'single';
      fel.modeSingleBtn.setAttribute('aria-pressed', String(isSingle));
      fel.modePackBtn.setAttribute('aria-pressed', String(!isSingle));
      if (fel.variantsRow) fel.variantsRow.classList.toggle('hidden', isSingle);
      if (fel.quickFiles) fel.quickFiles.classList.toggle('hidden', !isSingle);
      if (fel.modeCaption) {
        fel.modeCaption.textContent = isSingle
          ? 'Exports one Playdate .fnt file and its 1-bit sprite table at your chosen height.'
          : 'Exports all 6 Folio sizes (Small–Max × Regular, Italic, Bold = 18 pairs) ready for Folio custom builds.';
      }
      if (fel.downloadZipBtn) {
        fel.downloadZipBtn.textContent = isSingle
          ? 'Download Playdate Font (.zip)'
          : 'Download Full Folio Pack (.zip)';
      }
    }

    // Bind events
    fel.chooseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      fel.fileInput.click();
    });
    fel.dropzone.addEventListener('click', function (e) {
      if (e.target === fel.presetSelect || e.target.closest('select') || e.target.closest('button')) return;
      fel.fileInput.click();
    });
    fel.fileInput.addEventListener('change', function () {
      if (fel.fileInput.files && fel.fileInput.files[0]) {
        loadCustomFontFile(fel.fileInput.files[0], 'regular');
        fel.fileInput.value = '';
      }
    });
    ['dragenter', 'dragover'].forEach(function (evName) {
      fel.dropzone.addEventListener(evName, function (e) {
        e.preventDefault();
        fel.dropzone.dataset.drag = 'true';
      });
    });
    ['dragleave', 'drop'].forEach(function (evName) {
      fel.dropzone.addEventListener(evName, function (e) {
        e.preventDefault();
        fel.dropzone.dataset.drag = 'false';
      });
    });
    fel.dropzone.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        loadCustomFontFile(e.dataTransfer.files[0], 'regular');
      }
    });

    if (fel.presetSelect) {
      fel.presetSelect.addEventListener('change', function () {
        const preset = FFC.SAMPLE_FONT_PRESETS.find(function (p) {
          return p.id === fel.presetSelect.value;
        });
        if (!preset) return;
        fstate.presetId = preset.id;
        fstate.customFamily = '';
        fstate.customItalicFamily = '';
        fstate.customBoldFamily = '';
        fstate.customLabel = '';
        fstate.fontFamily = preset.family;
        fstate.weight = preset.weight;
        fstate.sizeScale = preset.sizeScale;
        if (fel.scaleRange) fel.scaleRange.value = String(Math.round(preset.sizeScale * 100));
        if (fel.scaleValue) fel.scaleValue.textContent = Math.round(preset.sizeScale * 100) + '%';
        if (fel.nameInput) fel.nameInput.value = FFC.sanitizeFontBaseName(preset.label);
        if (fel.sourceLabel) fel.sourceLabel.textContent = 'Sample preset';
        if (fel.dropTitle) fel.dropTitle.textContent = 'Drop a font file here';
        if (fel.dropSub) fel.dropSub.textContent = '.ttf, .otf, .woff, or .woff2';
        renderFontNow();
        setFontStatus('Previewing ' + preset.label + '.', 'idle');
      });
    }

    if (fel.italicBtn && fel.italicInput) {
      fel.italicBtn.addEventListener('click', function () {
        fel.italicInput.click();
      });
      fel.italicInput.addEventListener('change', function () {
        if (fel.italicInput.files && fel.italicInput.files[0]) {
          loadCustomFontFile(fel.italicInput.files[0], 'italic');
          fel.italicInput.value = '';
        }
      });
    }
    if (fel.boldBtn && fel.boldInput) {
      fel.boldBtn.addEventListener('click', function () {
        fel.boldInput.click();
      });
      fel.boldInput.addEventListener('change', function () {
        if (fel.boldInput.files && fel.boldInput.files[0]) {
          loadCustomFontFile(fel.boldInput.files[0], 'bold');
          fel.boldInput.value = '';
        }
      });
    }

    fel.modeSingleBtn.addEventListener('click', function () {
      setExportMode('single');
    });
    fel.modePackBtn.addEventListener('click', function () {
      setExportMode('pack');
    });

    fel.sizeRange.addEventListener('input', function () {
      fstate.cellH = Number(fel.sizeRange.value);
      fel.sizeValue.textContent = fstate.cellH + ' px';
      scheduleFontRender();
    });
    fel.scaleRange.addEventListener('input', function () {
      const pct = Number(fel.scaleRange.value);
      fstate.sizeScale = pct / 100;
      fel.scaleValue.textContent = pct + '%';
      scheduleFontRender();
    });
    fel.thresholdRange.addEventListener('input', function () {
      fstate.threshold = Number(fel.thresholdRange.value);
      fel.thresholdValue.textContent = String(fstate.threshold);
      scheduleFontRender();
    });
    fel.trackingRange.addEventListener('input', function () {
      fstate.tracking = Number(fel.trackingRange.value);
      fel.trackingValue.textContent = (fstate.tracking > 0 ? '+' : '') + fstate.tracking + ' px';
      scheduleFontRender();
    });

    fel.charsetBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const next = btn.dataset.charset || 'folio';
        fstate.charsetMode = next;
        fel.charsetBtns.forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.charset === next));
        });
        renderFontNow();
      });
    });

    fel.kerningCheck.addEventListener('change', function () {
      fstate.enableKerning = fel.kerningCheck.checked;
      renderFontNow();
    });

    fel.viewBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const next = btn.dataset.view || 'lcd';
        fstate.viewMode = next;
        fel.viewBtns.forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.dataset.view === next));
        });
        if (fstate.rendered) {
          FFC.drawBitmapFontPreview(
            fel.previewCanvas,
            fstate.rendered,
            fel.sampleInput ? fel.sampleInput.value : FFC.DEFAULT_PREVIEW_TEXT,
            { inverted: fstate.inverted, viewMode: fstate.viewMode }
          );
          if (fel.previewMeta) {
            const modeTag =
              next === 'zoom' ? '2× PIXEL ZOOM' : next === 'sheet' ? 'GLYPH SHEET' : '1:1 PLAYDATE';
            fel.previewMeta.textContent =
              modeTag + ' · ' + fstate.rendered.cellW + '×' + fstate.rendered.cellH;
          }
        }
      });
    });

    fel.invertBtn.addEventListener('click', function () {
      fstate.inverted = !fstate.inverted;
      fel.invertBtn.setAttribute('aria-pressed', String(fstate.inverted));
      if (fstate.rendered) {
        FFC.drawBitmapFontPreview(
          fel.previewCanvas,
          fstate.rendered,
          fel.sampleInput ? fel.sampleInput.value : FFC.DEFAULT_PREVIEW_TEXT,
          { inverted: fstate.inverted, viewMode: fstate.viewMode }
        );
      }
    });

    if (fel.sampleInput) {
      fel.sampleInput.addEventListener('input', function () {
        if (fstate.rendered) {
          FFC.drawBitmapFontPreview(fel.previewCanvas, fstate.rendered, fel.sampleInput.value, {
            inverted: fstate.inverted,
            viewMode: fstate.viewMode,
          });
        }
      });
    }

    fel.downloadZipBtn.addEventListener('click', async function () {
      if (fstate.isExporting) return;
      fstate.isExporting = true;
      fel.downloadZipBtn.disabled = true;
      try {
        const fontName = fel.nameInput ? fel.nameInput.value : 'CustomFont';
        setFontStatus(
          fstate.exportMode === 'pack'
            ? 'Generating 18 Playdate bitmap fonts (6 sizes × Regular/Italic/Bold)…'
            : 'Packaging Playdate .fnt + PNG table…',
          'idle'
        );
        const result = await FFC.exportPlaydateFontZip({
          fontName: fontName,
          exportMode: fstate.exportMode,
          rendered: fstate.exportMode === 'single' ? fstate.rendered : null,
          fontFamily: fstate.customFamily || fstate.fontFamily,
          regularFamily: fstate.customFamily || fstate.fontFamily,
          italicFamily: fstate.customItalicFamily || fstate.customFamily || fstate.fontFamily,
          boldFamily: fstate.customBoldFamily || fstate.customFamily || fstate.fontFamily,
          regularWeight: fstate.weight,
          boldWeight: 700,
          cellH: fstate.cellH,
          sizeScale: fstate.sizeScale,
          threshold: fstate.threshold,
          tracking: fstate.tracking,
          charsetMode: fstate.charsetMode,
          enableKerning: fstate.enableKerning,
          onProgress: function (done, total, stem) {
            setFontStatus('Rendering ' + done + '/' + total + ': ' + stem + '…', 'idle');
          },
        });
        triggerBlobDownload(result.zipBytes, result.fileName, 'application/zip');
        setFontStatus(
          'Downloaded ' + result.fileName + ' (' + formatBytes(result.zipBytes.byteLength) + ').',
          'success'
        );
      } catch (err) {
        setFontStatus('Export failed: ' + (err && err.message ? err.message : 'Unknown error'), 'error');
      } finally {
        fstate.isExporting = false;
        fel.downloadZipBtn.disabled = false;
      }
    });

    fel.downloadFntBtn.addEventListener('click', function () {
      if (!fstate.rendered) return;
      const base = FFC.sanitizeFontBaseName(fel.nameInput ? fel.nameInput.value : 'CustomFont');
      const name = base + '-' + fstate.rendered.cellH + '.fnt';
      triggerBlobDownload(new TextEncoder().encode(fstate.rendered.fntText), name, 'text/plain;charset=utf-8');
      setFontStatus('Downloaded ' + name + '.', 'success');
    });

    fel.downloadPngBtn.addEventListener('click', async function () {
      if (!fstate.rendered) return;
      const base = FFC.sanitizeFontBaseName(fel.nameInput ? fel.nameInput.value : 'CustomFont');
      const pngBytes = await FFC.canvasToPngBytes(fstate.rendered.sheetCanvas);
      const name =
        base +
        '-' +
        fstate.rendered.cellH +
        '-table-' +
        fstate.rendered.cellW +
        '-' +
        fstate.rendered.cellH +
        '.png';
      triggerBlobDownload(pngBytes, name, 'image/png');
      setFontStatus('Downloaded ' + name + '.', 'success');
    });

    fel.useXtcBtn.addEventListener('click', function () {
      const fam = fstate.customFamily || fstate.fontFamily;
      const label = fstate.customLabel || (fel.nameInput ? fel.nameInput.value : 'Converted Font');
      state.xtcStyle.customFontFamily = fam.replace(/^"|"$/g, '');
      state.xtcStyle.fontPreset = 'custom';
      state.xtcStyle.threshold = Math.max(110, Math.min(190, fstate.threshold));
      if (el.xtcThresholdRange) el.xtcThresholdRange.value = String(state.xtcStyle.threshold);
      if (el.xtcThresholdValue) el.xtcThresholdValue.textContent = String(state.xtcStyle.threshold);

      let customOpt = el.xtcFontSelect.querySelector('option[value="custom"]');
      if (!customOpt) {
        customOpt = document.createElement('option');
        customOpt.value = 'custom';
        el.xtcFontSelect.insertBefore(customOpt, el.xtcFontSelect.firstChild);
      }
      customOpt.textContent = 'Custom: ' + label.slice(0, 28);
      el.xtcFontSelect.value = 'custom';
      if (el.xtcCustomFontName) el.xtcCustomFontName.textContent = label + ' (from Font Converter)';

      setFormat('xtc', false);
      setStatus('Applied "' + label + '" from Font Converter to 1-Bit Pages (.xtc).', 'success');
      const convSec = document.getElementById('converter');
      if (convSec && typeof convSec.scrollIntoView === 'function') {
        convSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });

    // Initial live bitmap render
    if (fel.scaleRange) fel.scaleRange.value = String(Math.round(fstate.sizeScale * 100));
    if (fel.scaleValue) fel.scaleValue.textContent = Math.round(fstate.sizeScale * 100) + '%';
    renderFontNow();
  }

  // Initial render with sample book so preview is immediately alive
  loadSampleBook();
  initFontConverter();
  syncGitHubRelease();
  bindCopyButtons();
})();
