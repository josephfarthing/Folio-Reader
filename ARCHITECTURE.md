# Folio Playdate Technical Architecture

This guide documents the Playdate Lua (`source/main.lua`) and native C (`c_src/epub_bridge.c`) codebase for contributors and developers extending Folio.

---

## 1. High-Level Split

| Layer | File(s) | Responsibility |
| :--- | :--- | :--- |
| **Lua Runtime & UI** | `source/main.lua` | Scenes (`Library`, `Reader`, `Indexing`), modals, 3-buffer reflow renderer, hyphenator, battery governor, crank filtering, persistence (`folio_state`), and pause sleep card. |
| **Native C Extension** | `c_src/epub_bridge.c`, `c_src/miniz.{c,h}` | Stepped on-device `.epub` → `.pdb` indexer (1 spine chapter/frame) and direct 1-bit `LCDBitmap*` blitter for `.xtc` (XTC1 raw & XTC2 Zlib). |
| **Build System** | `CMakeLists.txt` | Discovers the Playdate SDK, builds `Folio_DEVICE` (ARM ELF `pdex.bin`) or Simulator shared library, and invokes `pdc` to bundle `source/` into `Folio.pdx`. |
| **Bitmap Fonts** | `source/fonts/folio/*.fnt` | 4 resident UI/HUD fonts + 90 lazy-loaded reading fonts (5 families × 6 sizes × Regular / Italic / Bold, 24–46 px). |

The C extension (`folio_c.*`) is **optional at runtime**: Lua guards every `folio_c` call so a Lua-only `pdc source Folio.pdx` build still reads `.pdb`, `.txt`, and uncompressed `.xtc` (XTC1) books.

---

## 2. Playdate Hardware Constraints & Budgets

Folio targets the Playdate's **STM32F746** (ARM Cortex-M7, 16 MB RAM, small thread stack) and its **400×240 1-bit reflective Sharp Memory LCD**:

- **Heap discipline (C)**: Never call standard `malloc`/`free`. All C allocations and `miniz` callbacks go through `pd->system->realloc(ptr, size)`.
- **Stack safety (C)**: `tinfl_decompressor` is ~34 KB and will overflow the Playdate thread stack if placed on the stack. `extract_zip_file_str` uses `mz_zip_reader_extract_iter_new` (heap-backed), and `l_read_xtc_page` uses `mz_inflateInit` wired to `miniz_alloc_cb`.
- **ARM alignment**: `MINIZ_USE_UNALIGNED_LOADS_AND_STORES=0` is enforced in both `CMakeLists.txt` and `c_src/epub_bridge.c`.
- **Resident bitmap memory**: Exactly three 400×224 1-bit off-screen buffers (`pageBuffers.prev`, `curr`, `next` = ~33.6 KB total) are allocated once at startup and rotated by reference on page turns.
- **Font memory**: Only 4 small UI/HUD fonts stay permanently loaded. Reading fonts are lazy-loaded one family+size trio (Regular, `-Italic`, `-Bold`) at a time by `loadReaderFont(familyIdx, sizeIdx)` (~45 KB RAM).
- **Streaming `.pdb` header parser**: `parsePdbChaptersOnly()` scans `.pdb` headers in 64 KB chunks (with a 16-byte `prevTail` overlap across chunk boundaries) and extracts *only* the `"chapters":[...]` array via a bracket-depth + string-escape state machine, discarding huge optional blobs before running `collectgarbage("collect")`.

---

## 3. Battery Governor & Zero-SPI Idle

The Sharp Memory LCD holds a static 1-bit image without CPU refresh. Folio minimizes both CPU wakeups and SPI bus writes:

| Condition | Refresh Rate | Display Writes |
| :--- | :---: | :--- |
| Active tween (130–155 ms), EPUB indexing, keyboard open, hold gesture, or deferred neighbor pre-render | **50 Hz** | Only when `isDirty` |
| Library or any open modal (>2 s idle) | **30 Hz** | **0 SPI writes** when static |
| Static Reader (2 s – 8 s idle) | **10 Hz** | **0 SPI writes** |
| Static Reader (>8 s idle) | **4 Hz** | **0 SPI writes** (<125 ms avg wake) |

- **Micro-animations (`anim.*`)**: Short cubic ease-out tweens self-expire in `evalTween()`. `animWasRunning` forces one settled draw at exact target coordinates before releasing the SPI bus.
- **Deferred pre-render**: `pd.update()` draws the dirty visible frame first and returns immediately; neighbor buffers (`pageBuffers.prev` / `next`) render on the following idle frame (`executePendingPreRender()`).
- **Debounced flash writes**: Page turns call `markStateDirty()` in memory; `updatePowerGovernor()` flushes `folio_state` to disk after `SAVE_DEBOUNCE_MS` (3 s) of inactivity, or immediately on bookmarks, folder edits, pause, sleep, lock, or terminate.

---

## 4. Lua ↔ C FFI Contract (`folio_c.*`)

Registered in `eventHandler()` on `kEventInitLua`; cleaned up automatically on `kEventTerminate`.

| Function | Arguments | Returns | Notes |
| :--- | :--- | :--- | :--- |
| `folio_c.beginEpubIndex` | `(epubPath: string, outPdbPath: string)` | `(ok: bool, totalChapters \| errMsg)` | Opens ZIP, resolves OPF via `META-INF/container.xml` (or `.opf` central-directory fallback), parses EPUB3 `nav` / EPUB2 `toc.ncx` chapter titles, builds spine list, and opens `<out>.tmp`. |
| `folio_c.stepEpubIndex` | `()` | `(done: bool, current: int, total: int)` | Processes **1 spine chapter per call**, stripping XHTML in place (`w <= r`) while emitting `*Heading*`, `* * *` (`<hr>`), `> ` (`<blockquote>`), `• ` (`<li>`), and `\x02..\x03` / `\x04..\x05` inline italic/bold spans. On the final call, writes `{"v":2,"chapters":[...]}\n---PDB---\n` + streamed 16 KB copy of `.tmp` to `outPdbPath`, then unlinks `.tmp`. |
| `folio_c.openXtc` | `(path: string)` | `(ok: bool, totalPages?: int, jsonMeta?: string)` | Probes up to 64 KB header, detects XTC2 vs XTC1, loads XTC2 LUT into RAM, and pre-allocates reusable decode scratch buffers (`active_xtc`). |
| `folio_c.readXtcPage` | `(pageIndex: int, targetBitmap: LCDBitmap)` | `(ok: bool)` | 1-based `pageIndex`. Inflates/reads 1-bit frame and copies row-by-row (`50 B/row`) into `targetBitmap` respecting Playdate's 32-bit `rowbytes` stride; fills extra rows with `0xFF` (white). |
| `folio_c.closeXtc` | `()` | `()` | Closes `SDFile*` and frees LUT + scratch buffers. |

---

## 5. File & Container Formats

### `.pdb` (Reflowable Book — Format v2)
```text
{"v":2,"chapters":[{"title":"Chapter 1","index":1}, ...]}
---PDB---
<UTF-8 plain text body>
```
- `chapters[i].index` is a **1-based byte offset** into the UTF-8 body immediately after `\n---PDB---\n`.
- `"v": 2` stamps cached EPUB `.pdb` files; `openBook()` checks both `EPUB_CACHE_VERSION` and the source `.epub` byte size (`pd.file.getSize`) so updated EPUBs auto-reindex transparently, and users can force re-indexing from Hold `[A]` → **Book Options** → **Re-index EPUB**.
- Paragraphs are separated by `\n\n`. Editorial conventions understood by `renderPageToBuffer()`:
  - Standalone `*Heading Text*` lines render centered in the family's `-Bold` font with an automatic hairline divider and orphan prevention.
  - Standalone `* * *`, `---`, `___`, or `• • •` lines render as centered 3-dot scene breaks.
  - `> ` paragraph prefixes render as blockquotes with a 2 px vertical left editorial rule, 14 px left indent, and 6 px right inset.
  - `• ` paragraph prefixes render as hanging-indent bullet list items (16 px indent).
  - Inline control markers `\x02`/`\x03` (italic on/off) and `\x04`/`\x05` (bold on/off) switch between the loaded Regular, `-Italic`, and `-Bold` `.fnt` faces seamlessly, with 512-byte lookbehind across page breaks (`getInitialParagraphContext()`).
  - Opening paragraphs after a heading or scene break render flush-left (including across page breaks via `isStartAfterHeadingOrBreak()`).
  - Pre-baked UTF-8 soft hyphens (`U+00AD`, `\xC2\xAD`) are preserved by `c_src/epub_bridge.c` and prioritized by `tryHyphenateWord()`.

### `.xtc` (Pre-Rendered 1-Bit Pages — XTC2 & XTC1)

Intended specifically for **non-Latin scripts** (Japanese, Chinese, Korean, Arabic/Persian RTL, Hebrew RTL, Cyrillic, Greek, Devanagari, Thai), **custom desktop fonts**, and **complex or fixed-layout books** that cannot be rendered with Playdate's built-in 272-glyph bitmap `.fnt` tables. Standard Latin-script prose should use native `.epub` or reflowable `.pdb`.

```text
XTC2: <JSON metadata>\n---XTC2---\n<uint32 offset, uint32 length>[pages]<zlib 1-bit frames...>
XTC1: <JSON metadata>\n---XTC---\n<raw uncompressed 1-bit frames...>
```
- **Pixel packing**: 400 px wide = `50` bytes/row, MSB-first, bit `1` = white, bit `0` = black.
- **Height**: `224` rows (`11,200 B`, leaves room for Folio's footer HUD) or `240` rows (`12,000 B`, full screen).
- **XTC2 LUT**: Contiguous little-endian `XtcPageEntry` structs (`offset` relative to the first byte *after* the LUT, `length` in compressed bytes).

### `folio_state` (Datastore Persistence)
Stored via `pd.datastore.write(state, "folio_state")` with schema migration guards (`fontScaleV3`, `footerV2`):
- Global preferences: `darkMode`, `fontFamilyIdx`, `fontSizeIdx`, `marginIdx`, `spacingIdx`, `footerMode`, `hudLarge`, `hyphenate`, `guideDots`, `crankMode`, `libSort` (`1 = A-Z`, `2 = Recent`), `readSeq`, `tutorialSeen`.
- Adaptive reading pace EMAs: `charsPerMin` (reflowable) and `pagesPerMin` (XTC), sampled only for genuine 4 s–180 s page turns.
- Organization: `folders` (up to 5), `folderMap[bookTitle]`, `lastBookPath`.
- Per-book progress: `books[bookTitle] = { byte, pct, finished, lastReadAt, cacheVer, epubSize, bookmarks, lutKey, lut }`. `lutKey` (`getLayoutSignature()`) invalidates saved `pageLUT` offsets whenever font, size, margins, spacing, hyphenation, or HUD height changes.

---

## 6. Reflow Engine, Dual-Mode Addressing & Gapless Scrolling

### Dual-Mode Addressing Invariant
To keep HUD, bookmarks, chapters, Fast Skim, and Jump-Back unified across formats:
- **Reflowable (`isXTC == false`)**: `startByte`, `endByte`, `bookLength`, `chapters[i].index`, and `bookmark.byte` are **1-based UTF-8 byte offsets** past `textStartOffset`.
- **XTC (`isXTC == true`)**: Those exact same fields hold **1-based page numbers** (`1 .. totalPages`).

### 3-Stage Hyphenation (`tryHyphenateWord`)
Only invoked when at least two lines fit on the current page (`canFitSecondLine`), so words never hyphenate across a page break:
1. Pre-baked UTF-8 soft hyphens (`\194\173`) — language-agnostic.
2. Existing compound hyphens (`-`) or em-dashes (`\226\128\148`).
3. Multi-point English syllable heuristic (`getSyllableBreaks`) for plain `.txt` and on-device `.epub` files.

### O(1) Buffer Rotation & Gapless Crank Seam Stitching
- Turning forward rotates `prev ← curr ← next ← oldPrev` without reallocating bitmaps.
- Each reflowable page records `contentEndY` (bottom of last drawn line, plus paragraph gap if cut on a blank line) and `stitchH = contentEndY - marginY`.
- During Smooth Crank scrolling (`scrollY ~= 0`), `drawReader()` clips `curr` at `seamY = currEndY + scrollY` (forward) or `clipMarginY + scrollY` (backward) and draws the neighbor buffer flush against that seam, eliminating empty bottom-margin gaps between pages.

---

## 7. Input & Hold-Gesture State Machine

| Input | Library | Reader |
| :--- | :--- | :--- |
| **`[A]` tap / hold** | Tap: open book · Hold ≥600 ms: Book Options modal (Finished, Reset, Re-index, Shelf) | Next page |
| **`[B]` tap / hold** | Close modal | Tap: prev page · Hold ≥500 ms: toggle bookmark ribbon |
| **`[Up]` / `[Down]`** | Move book selection | Prev / Next page |
| **`[Left]` tap / hold** | Previous shelf tab | Tap: Chapters & Bookmarks modal · Hold + Crank: Fast Skim |
| **`[Right]`** | Next shelf tab | Switch modal tabs / adjust settings |
| **Crank** | 45° filtered detents (`consumeMenuCrankTicks`) | `Smooth` pixel scroll or `Page Flip` (45° detents) |

`consumeMenuCrankTicks()` applies a Hall-effect deadzone (`2.0°` menus, `1.0°` reading), decays partial rotation after `350 ms`, and cancels partial buildup on direction reversal so resting crank jitter never triggers phantom row moves or page turns.
