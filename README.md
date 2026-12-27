# Folio

**Folio** is a minimalist, ultra-low-battery e-book reader for Panic Playdate (`source/` + `c_src/`), paired with a 1:1 synced 400×240 web simulator and EPUB/XTC2 book studio (`src/`).

## Highlights

- **Unified Split-Pane Library**: One consistent 400×240 interface across **Home**, **Library**, **Shelves**, and **Get Books** tabs — pairing fast vertical scrolling with live 1-bit cover previews, quick header icons for Search, Sort, Storage, and Settings, and hold-`[A]` book options.
- **Wireless Book Catalogues (Playdate OS 2.7+)**: Browse, search, and download DRM-free EPUBs straight onto Playdate over Wi-Fi from **Project Gutenberg**, **Standard Ebooks**, or any **Calibre Content Server / OPDS** catalogue, complete with live download progress.
- **Hardware-Calibrated Typography**: 1-bit pixel fonts tuned for Playdate's 2.7" (173 PPI) reflective Sharp Memory LCD — compact 1-bit hinted UI/HUD text, an optional **Large HUD** mode, and **12 reading families** (**DejaVu Serif**, **DejaVu Serif Bold**, **Neva Serif**, **Neva Serif Bold**, **Classic Serif**, **Classic Serif Bold**, **DejaVu Sans**, **Neva Sans**, **Classic Sans**, **Humanist Sans**, **Book Slab**, and **Press Serif**) from **24–46 px** with Regular, Italic, and Bold styles.
- **Zero-SPI Battery Governor**: Runs at 50 Hz during brief micro-animations and input, caps network waits at 15 Hz, steps down to **4 Hz** idle in Library/modals and **2 Hz** with zero idle display writes while reading, and powers down Wi-Fi automatically after 35 seconds of inactivity.
- **3-Buffer O(1) Page Cache & Per-Book Index Sidecars**: Pre-renders `prev` / `curr` / `next` bitmaps for instant button page turns and gapless crank scrolling, with per-book `.lut` index sidecars in `cache/`.
- **Clean Format Support**: Native on-device `.epub` indexing (`c_src/epub_bridge.c`) and reflowable `.pdb` / `.txt` for everyday reading, plus Zlib-compressed 1-bit `.xtc` (XTC2) specifically for non-Latin scripts (CJK, Arabic, Hebrew, Cyrillic, Greek, Indic, Thai) and complex or custom-font books.
- **Essential Reading Tools**: First-launch Setup Wizard, Chapters & bookmarks (hold `[B]` to mark), adaptive reading time remaining, Fast Skim (hold `[Left]` + Crank), instant Storage Manager, and custom library shelves.

## Building for Playdate

### Option A — Lua-only build (`.pdb`, `.txt`, uncompressed `.xtc`)

```bash
pdc source Folio.pdx
```

### Option B — Full Lua + C build (adds on-device `.epub` & Zlib `.xtc2`)

1. Download single-file `miniz.c` and `miniz.h` from [richgel999/miniz](https://github.com/richgel999/miniz) and place them in `c_src/`.
2. Ensure `PLAYDATE_SDK_PATH` is exported (defaults to `~/Developer/PlaydateSDK` on macOS) and the GNU ARM toolchain (`arm-none-eabi-gcc`) is installed.
3. Build for Playdate Hardware (ARM Cortex-M7 — **required** to produce `pdex.bin` for the physical device):

```bash
export PLAYDATE_SDK_PATH="${PLAYDATE_SDK_PATH:-$HOME/Developer/PlaydateSDK}"
rm -rf build-device
cmake -B build-device -DCMAKE_TOOLCHAIN_FILE="$PLAYDATE_SDK_PATH/C_API/buildsupport/arm.cmake"
cmake --build build-device
```

4. *(Optional)* Build for the Playdate Simulator (`pdex.dylib` / `.so` / `.dll` only — does not run C code on hardware):

```bash
cmake -B build-sim
cmake --build build-sim
```

5. Confirm `Folio.pdx` contains **`pdex.bin`** (`ls Folio.pdx`) before sideloading onto your Playdate. On case-sensitive filesystems (Linux / case-sensitive macOS), make sure `Source` symlinks to `source` (`ln -s source Source`) so `playdate_game.cmake` packages `pdex.elf` alongside `main.lua`.

## Adding Books to Playdate

- **Over Wi-Fi (Playdate OS 2.7+):** Open the **Get Books** tab in Folio to browse and download DRM-free EPUBs straight from **Project Gutenberg**, **Standard Ebooks**, or your own **Calibre / OPDS** server.
- **Over USB Data Disk:** Mount your Playdate in Data Disk mode and copy `.pdb`, `.epub`, `.xtc`, or `.txt` files into:

```text
PLAYDATE/Data/com.folio.reader/books/
```

*(Web-sideloaded installs from `play.date/account` use `PLAYDATE/Data/user.<id>.folio/books/`.)*

You can also convert `.epub` files to soft-hyphenated `.pdb` via the web studio (`npm run dev`) or the CLI helper:

```bash
pip install ebooklib beautifulsoup4 pyphen
python build_pdb.py "book.epub" "book.pdb"
```

## Using with Calibre

Folio natively reads nested Calibre author subfolders (up to 3 levels deep), `books/metadata.calibre`, and sibling `metadata.opf` files — showing clean titles, an author/series subtitle line, and automatic shelves from Calibre tags (up to 5 shelves; manual overrides on Playdate always take priority).

- **Wireless Calibre Content Server (OPDS, Playdate OS 2.7+):** Start Calibre's Content server (**Connect/share → Start Content server**) and connect straight from Folio's **Get Books** tab over local Wi-Fi.
- **1-Click Playdate USB Plugin (Recommended for USB):** Install `public/site/downloads/Folio-Playdate-Calibre-Plugin.zip` (built via `python3 scripts/build_calibre_plugin.py` from `calibre_plugin/`) in Calibre via **Preferences → Plugins → Load plugin from file**, restart Calibre, reboot Playdate into Data Disk mode, and click **Send to device**. The plugin sends native `.epub` (and `.txt`) directly, auto-detects both `user.<id>.folio` and `com.folio.reader`, and mirrors `metadata.calibre` inside `books/`.
- **Zero-Plugin Folder Sync:** In Calibre, choose **Connect/share → Connect to folder** and point it directly at your Playdate's Folio `books/` folder.
- **Format note:** Send native **EPUB** from Calibre — do not use Calibre's built-in `.pdb` converter (Calibre's `.pdb` is legacy PalmDOC, not Folio's `.pdb` format).

## Architecture & Developer Guide

For a deep dive into the Playdate Lua engine (`source/main.lua`), native C EPUB/XTC2 extension (`c_src/epub_bridge.c`), binary container formats, memory/battery budgets, and the `folio_c.*` FFI contract, see [`ARCHITECTURE.md`](./ARCHITECTURE.md).

## Typeface Credits & Licences

Folio's Playdate bitmap fonts (`source/fonts/folio/`) are derived from open-source typefaces and use distinct Folio derivative names where required by upstream Reserved Font Name (RFN) or trademark clauses. Complete copyright notices and verbatim licence texts are bundled inside `Folio.pdx` at [`source/fonts/LICENSES.txt`](./source/fonts/LICENSES.txt) and collected in [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md):

| Folio Font | Derived From | Designers / Foundry | Licence |
|---|---|---|---|
| **DejaVu Serif** & **Bold**, **DejaVu Sans** | DejaVu 2.37 | Bitstream, Inc., Tavmjong Bah & DejaVu Fonts Team | Bitstream Vera & Arev Licences / Public Domain |
| **Neva Serif** & **Bold**, **Neva Sans**, **Folio UI/HUD** | PT Serif & PT Sans | Alexandra Korolkova, Olga Umpeleva, Vladimir Yefimov (ParaType Ltd.) | SIL OFL 1.1 |
| **Classic Serif** & **Bold**, **Classic Sans** | Liberation 1.07.4 | Steve Matteson / Ascender Corp. (Red Hat, Inc.) | GPLv2 + Font Exception & Red Hat EULA |
| **Humanist Sans** | Ubuntu 0.83 | Dalton Maag Ltd. (Canonical Ltd.) | Ubuntu Font Licence 1.0 |
| **Book Slab** | Bitter | Sol Matas / Huerta Tipográfica | SIL OFL 1.1 |
| **Press Serif** | Merriweather | Eben Sorkin / Sorkin Type | SIL OFL 1.1 |

## License

Inspired by PlayBook by Idrees *(originally forked from PlayBook and since rewritten from the ground up)*. Folio is licensed under the Mozilla Public License 2.0 ([`LICENSE`](./LICENSE)); third-party typefaces and bundled Project Gutenberg sample books remain under their respective licences ([`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md)).
