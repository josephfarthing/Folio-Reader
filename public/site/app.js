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
      fontPreset: 'serif-bold',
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
            fontPreset: 'serif-bold',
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
            fontPreset: 'serif-bold',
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
        loadSampleBook(isPdb ? 'serif-bold' : state.xtcStyle.fontPreset).catch(function (err) {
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
          : 'serif-bold';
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

  // Initial render with sample book so preview is immediately alive
  loadSampleBook();
  syncGitHubRelease();
  bindCopyButtons();
})();
