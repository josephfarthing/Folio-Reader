--[[
  Folio — Minimalist, Low-Battery E-Book Reader for Panic Playdate
  ================================================================
  Pure editorial minimalism tuned for Playdate's 2.7" (173 PPI) 1-bit Sharp LCD
  (400x240 px, STM32F746 ARM Cortex-M7, 16 MB RAM).

  Architecture Overview (Section Index):
    1. Hardware, Power & Geometry Constants  — display, refresh tiers, crank deadzones
    2. Typography & Display Presets          — 4 resident UI fonts + 90 lazy-loaded book fonts
    3. Persistent State & Runtime Variables  — `folio_state` schema, 3-buffer bitmap cache
   3B. Micro-Animation Engine                — self-expiring 50Hz ease-out tweens (0 idle SPI)
    4. Typography, HUD & Persistence         — layout signature, pace EMA, debounced saves
    5. Battery Governor & Crank Filtering    — 50Hz -> 30Hz -> 10Hz -> 4Hz state machine
    6. Editorial UI Primitives               — cards, scrollbars, keyboard overlay, UTF-8 clean
    7. Bookmarks, Hyphenator & Reflow Engine — 3-stage hyphenation + editorial page renderer
    8. O(1) Page Turns & Buffer Rotation     — pointer swap (`prev`/`curr`/`next`) + pre-render
    9. Streaming PDB Parser & Library        — chapter-only JSON scanner, EPUB/XTC open paths
   10. Scene & Modal Renderers               — Library, Reader (gapless stitching), Modals
   11. Main Loop & Input Callbacks           — hold-vs-tap disambiguation, Fast Skim, Crank
   12. Pause Sleep Card, System Menu & Boot  — left-half 200px pause card, auto-resume

  Key Design Invariants:
    - Dual-Mode Addressing: In reflowable books (`.pdb`/`.txt`/cached `.epub`), `startByte`,
      `endByte`, `bookLength`, `chapters[i].index`, and bookmark `.byte` are 1-based UTF-8
      byte offsets past `textStartOffset`. In `.xtc` books (`isXTC == true`), those same
      fields hold 1-based page numbers so navigation, bookmarks, and HUD code stay unified.
    - Zero Idle SPI Writes: The Sharp Memory LCD retains its image statically without CPU
      refresh. `pd.update()` only draws when `isDirty == true`, stepping refresh down to 4Hz.
    - Optional C Extension (`folio_c`): Built from `c_src/epub_bridge.c` for stepped EPUB
      indexing and fast XTC2 zlib blitting. Pure-Lua fallback supports `.txt`, `.pdb`, and
      uncompressed `.xtc` (XTC1) even without the C binary.
--]]

import "CoreLibs/graphics"
import "CoreLibs/ui"
import "CoreLibs/keyboard"
import "CoreLibs/timer"

local pd <const> = playdate
local gfx <const> = pd.graphics
local disp <const> = pd.display
local floor <const> = math.floor
local ceil <const> = math.ceil
local max <const> = math.max
local min <const> = math.min
local abs <const> = math.abs
local sub <const> = string.sub
local byte <const> = string.byte
local gsub <const> = string.gsub
local lower <const> = string.lower
local match <const> = string.match
local find <const> = string.find
local format <const> = string.format
local insert <const> = table.insert
local remove <const> = table.remove

----------------------------------------------------------------------
-- 1. HARDWARE, POWER & GEOMETRY CONSTANTS
----------------------------------------------------------------------
local SCREEN_W <const> = 400
local SCREEN_H <const> = 240
local CONTENT_H <const> = 224          -- Standard 400x224 XTC2 & reflowable buffer height
local HUD_STD_H <const> = 18           -- Crisp 18px footer strip (17px Folio-UI-Meta)
local HUD_LARGE_H <const> = 24         -- Accessible 24px footer strip (21px Folio-HUD-Large)
local XTC_ROW_BYTES <const> = 50
local XTC_PAGE_BYTES <const> = 11200   -- 50 bytes/row * 224 rows

local ACTIVE_REFRESH_HZ <const> = 50
local MENU_REFRESH_HZ <const>   = 30   -- Snappy zero-lag input in Library & open modals
local READ_WAIT_HZ <const>      = 10   -- Fast page-turn responsiveness while reading
local DEEP_IDLE_HZ <const>      = 4    -- Low-power idle for Library, Store & Modals (0 SPI writes)
local ACTIVE_HOLD_MS <const>    = 2000
local DEEP_IDLE_MS <const>      = 8000
local SAVE_DEBOUNCE_MS <const>    = 8000 -- Light Flash writes during reading; pause/sleep/lock/exit flush immediately
local MAX_CUSTOM_FOLDERS <const>  = 5
local CRANK_TICK_DEG <const>      = 45   -- Deliberate 45-degree twist per menu row
local CRANK_MENU_DEADZONE <const> = 2.0  -- Filter Hall-effect jitter & button-press vibration
local CRANK_READ_DEADZONE <const> = 1.0  -- Filter resting micro-jitter while reading
local CRANK_RESET_IDLE_MS <const> = 350  -- Clear partial crank twist after brief pause

local SCENE_LIBRARY <const>  = 1
local SCENE_READER <const>   = 2
local SCENE_INDEXING <const> = 3
local SCENE_STORE <const>    = 4

local MODAL_NONE <const>     = 0
local MODAL_NAV <const>      = 1
local MODAL_FOLDER <const>   = 2
local MODAL_SETTINGS <const> = 3
local MODAL_ALERT <const>    = 4
local MODAL_TUTORIAL <const> = 5
local MODAL_FOOTNOTE <const> = 6
local MODAL_RECOVERY <const> = 7
local TUTORIAL_STEP_COUNT <const> = 6
local EPUB_CACHE_VERSION <const> = 6
local LIB_SORT_AZ <const> = 1
local LIB_SORT_RECENT <const> = 2

----------------------------------------------------------------------
-- 2. TYPOGRAPHY & DISPLAY PRESETS (173 PPI HARDWARE-CALIBRATED)
----------------------------------------------------------------------
local uiRegularFont <const>  = gfx.font.new("fonts/folio/Folio-UI-Regular") or gfx.getSystemFont(gfx.font.kVariantNormal)
local uiBoldFont <const>     = gfx.font.new("fonts/folio/Folio-UI-Bold") or gfx.getSystemFont(gfx.font.kVariantBold)
local uiMetaFont <const>     = gfx.font.new("fonts/folio/Folio-UI-Meta") or uiRegularFont
local uiHudLargeFont <const> = gfx.font.new("fonts/folio/Folio-HUD-Large") or uiBoldFont

local uiFontFamily <const>  = {
    [gfx.font.kVariantNormal] = uiRegularFont,
    [gfx.font.kVariantBold]   = uiBoldFont,
    [gfx.font.kVariantItalic] = uiRegularFont
}
local UI_FONT_H <const>      = uiRegularFont:getHeight()
local UI_META_H <const>      = uiMetaFont:getHeight()
local UI_HUD_LARGE_H <const> = uiHudLargeFont:getHeight()

local function setUiFont()
    gfx.setFontFamily(uiFontFamily)
    gfx.setFont(uiRegularFont)
end

local function setUiMetaFont()
    gfx.setFont(uiMetaFont)
end

local function setUiHudLargeFont()
    gfx.setFont(uiHudLargeFont)
end

-- 12 hardware-calibrated 1-bit reading families x 6 sizes (24px–46px), lazy-loaded on demand
-- (indices 1–10 use FreeType FT_LOAD_TARGET_MONO native TrueType 1-bit bytecode hinting;
--  bitmap derivatives carry distinct Folio names per upstream RFN/trademark licences — see fonts/LICENSES.txt)
local FONT_FAMILIES <const> = {
    { name = "DejaVu Serif",       prefix = "fonts/folio/Folio-DejaVuSerif" },
    { name = "DejaVu Serif Bold",  prefix = "fonts/folio/Folio-DejaVuSerifBold" },
    { name = "Neva Serif",         prefix = "fonts/folio/Folio-NevaSerif" },
    { name = "Neva Serif Bold",    prefix = "fonts/folio/Folio-NevaSerifBold" },
    { name = "Classic Serif",      prefix = "fonts/folio/Folio-ClassicSerif" },
    { name = "Classic Serif Bold", prefix = "fonts/folio/Folio-ClassicSerifBold" },
    { name = "DejaVu Sans",        prefix = "fonts/folio/Folio-DejaVuSans" },
    { name = "Neva Sans",          prefix = "fonts/folio/Folio-NevaSans" },
    { name = "Classic Sans",       prefix = "fonts/folio/Folio-ClassicSans" },
    { name = "Humanist Sans",      prefix = "fonts/folio/Folio-HumanistSans" },
    { name = "Book Slab",          prefix = "fonts/folio/Folio-BookSlab" },
    { name = "Press Serif",        prefix = "fonts/folio/Folio-PressSerif" },
}

local FONT_SIZES <const> = {
    { name = "Small (24px)",  suffix = "Small" },
    { name = "Medium (28px)", suffix = "Medium" },
    { name = "Large (33px)",  suffix = "Large" },
    { name = "X-Lrg (38px)",  suffix = "XLarge" },
    { name = "Jumbo (42px)",  suffix = "Jumbo" },
    { name = "Max (46px)",    suffix = "Max" },
}

local DEFAULT_FONT_FAMILY_IDX <const> = 1 -- DejaVu Serif (native 1-bit bytecode-hinted book serif)
local DEFAULT_FONT_SIZE_IDX <const>   = 3 -- Large (33px)

-- Lazy-loads the active reading family+size trio (Regular, -Italic, -Bold) on demand so
-- only the 4 compact UI/HUD fonts plus 3 active reading fonts (~45 KB) stay resident in RAM.
local loadedReaderFontPath = nil
local readerFont = uiRegularFont
local readerItalicFont = uiRegularFont
local readerBoldFont = uiBoldFont

local function loadReaderFont(familyIdx, sizeIdx)
    local fam = FONT_FAMILIES[familyIdx] or FONT_FAMILIES[DEFAULT_FONT_FAMILY_IDX]
    local sz = FONT_SIZES[sizeIdx] or FONT_SIZES[DEFAULT_FONT_SIZE_IDX]
    local path = fam.prefix .. "-" .. sz.suffix
    if loadedReaderFontPath ~= path then
        local f = gfx.font.new(path)
        if f then
            readerFont = f
            readerItalicFont = gfx.font.new(path .. "-Italic") or f
            readerBoldFont = gfx.font.new(path .. "-Bold") or f
            loadedReaderFontPath = path
        else
            readerFont = uiRegularFont
            readerItalicFont = uiRegularFont
            readerBoldFont = uiBoldFont
            loadedReaderFontPath = nil
        end
    end
    return readerFont
end

local MARGIN_PRESETS <const> = {
    { name = "Compact", x = 10, y = 6,  indent = 12 },
    { name = "Normal",  x = 16, y = 8,  indent = 14 },
    { name = "Wide",    x = 26, y = 10, indent = 18 },
}

local SPACING_PRESETS <const> = {
    { name = "Tight",   px = 0 },
    { name = "Normal",  px = 2 },
    { name = "Relaxed", px = 5 },
}

local FOOTER_MODES <const> = {
    "% + Time Left",
    "Ch. Time + %",
    "Page + %",
    "Minimal %",
    "Hidden"
}

local CRANK_MODES <const> = {
    "Smooth",
    "Page Flip"
}

local SETTINGS_ROW_COUNT <const> = 11
local SETTINGS_VISIBLE_ROWS <const> = 5
local LIB_VISIBLE_ROWS <const> = 4
local NAV_VISIBLE_ROWS <const> = 4
local FOLDER_VISIBLE_ROWS <const> = 5

----------------------------------------------------------------------
-- 3. PERSISTENT STATE & RUNTIME VARIABLES
----------------------------------------------------------------------
-- Persisted to `Data/<bundle>/folio_state.json` via `pd.datastore` (debounced on writes).
-- Migration flags (`fontScaleV3`, `fontDefaultV4`, `fontListV5`, `footerV2`, `builtinCoversV1`) let older save files upgrade cleanly in `loadState()`.
-- `books[title]` stores `{ byte, pct, bookmarks = { { byte, pct, snippet } }, lutKey, lut }`.
local state = {
    fontScaleV3 = true,
    fontDefaultV4 = true,
    fontListV5 = true,
    footerV2 = true,
    builtinCoversV1 = false,
    darkMode = false,
    fontFamilyIdx = DEFAULT_FONT_FAMILY_IDX,
    fontSizeIdx = DEFAULT_FONT_SIZE_IDX,
    marginIdx = 2,
    spacingIdx = 2,
    footerMode = 1,
    hudLarge = false,
    hyphenate = true,
    guideDots = false,
    crankMode = 1,      -- 1 = Smooth scroll, 2 = Page Flip (45 deg detent)
    libSort = LIB_SORT_RECENT, -- 1 = A-Z, 2 = Recent, 3 = Author, 4 = Unread
    hideBuiltIn = false,   -- Hide bundled .pdx books from Library
    readSeq = 0,        -- Monotonic sequence counter for Recently Read sorting
    charsPerMin = 1350, -- Adaptive EMA reading pace for reflowable books
    pagesPerMin = 1.4,  -- Adaptive EMA reading pace for XTC2 books
    battery = nil,      -- Empirical per-device battery drain model (calibrated over many page turns)
    lastBookPath = nil,
    tutorialSeen = false,
    folders = { "Favourites", "To Read" },
    folderMap = {},
    books = {},
    calibreUrl = "",
    calibreUser = "",
    calibrePass = "",
    opdsCatalogues = nil
}

local scene = SCENE_LIBRARY
local activeModal = MODAL_NONE
local alertMessage = ""
local isDirty = true
local currentRefreshHz = ACTIVE_REFRESH_HZ
local lastInputTime = 0
local stateDirty = false
local pendingPreRender = nil -- Deferred off-screen render job: nil | "next" | "prev" | "both"

local keyboardPrompt = { active = false, title = "", hint = "" }

local lineHeight = 35
local config = { marginX = 16, marginY = 8, lineSpacing = 2, paraIndent = 14 }

-- Tabs: -1 = Reading, 0 = All Books, 1..N = Custom Folders, N+1 = + Folder
local masterLibrary = {}
local visibleBooks = {}
local selectedBookIdx = 1
local libScrollTop = 1
local currentTabIdx = 0

-- Active book stream state (`bookLength` = text bytes for reflowable, total pages for XTC).
local currentBook = nil
local bookFile = nil
local isXTC = false
local usingCBlitter = false
local bookLength = 0
local textStartOffset = 0 -- Byte offset where text (PDB) or frame 1 (XTC1) begins in `bookFile`
local chapters = {}       -- Ordered `{ title, index }` array (1-based byte offset or page number)
local footnotes = {}      -- Ordered `{ pos, mark, text }` array (1-based byte offset in reflowable books)
local bookImages = {}     -- Ordered `{ w, h, b }` array (1-based ID matching `\6IMG:<id>` inline markers)

-- 3-Buffer 1-Bit Page Cache (3 * 11.2KB = ~33.6KB RAM).
-- Turning a page rotates these 3 references in O(1) without allocating new `LCDBitmap`s.
local pageBuffers = {
    prev = gfx.image.new(SCREEN_W, CONTENT_H, gfx.kColorWhite),
    curr = gfx.image.new(SCREEN_W, CONTENT_H, gfx.kColorWhite),
    next = gfx.image.new(SCREEN_W, CONTENT_H, gfx.kColorWhite)
}

-- `pageLUT` records visited reflowable page start bytes so stepping backward lands on exact
-- prior page cuts (invalidated whenever `getLayoutSignature()` changes).
-- `contentEndY` / `stitchH` measure the actual drawn bottom of each page so smooth crank
-- scrolling stitches consecutive pages with no awkward whitespace gap at the page break.
local scrollY = 0
local pageLUT = { 1 }
local currentPageIdx = 1
local currPageMeta = { startByte = 1, endByte = 1, snippet = "", contentEndY = CONTENT_H, stitchH = CONTENT_H }
local nextPageMeta = { startByte = 1, endByte = 1, snippet = "", contentEndY = CONTENT_H, stitchH = CONTENT_H }
local prevPageMeta = { startByte = 1, endByte = 1, snippet = "", contentEndY = CONTENT_H, stitchH = CONTENT_H }

-- Adaptive reading-speed session tracking
local pageEnteredMs = 0

-- Hold-button & fast-skim tracking
local bHoldStart = 0
local isHoldingB = false
local bHoldTriggered = false

local aHoldStart = 0
local isHoldingA = false
local aHoldTriggered = false

local isHoldingLeft = false
local isSkimming = false
local skimRatio = 0
local crankMenuAccum = 0
local lastCrankEventMs = 0

local navTab = 1 -- 1 = Bookmarks, 2 = Chapters
local navSelectedRow = 1
local navScrollTop = 1
local lastJumpPos = nil -- In-memory jump-back safety: { byte = N, pct = P, label = "..." }
local folderSelectedRow = 1
local folderScrollTop = 1
local settingsSelectedRow = 1
local settingsScrollTop = 1
local tutorialStep = 1

local indexingBook = nil
local indexProgress = { curr = 0, total = 1, phase = "chapters" }

----------------------------------------------------------------------
-- 3B. SELF-EXPIRING 50Hz MICRO-ANIMATION ENGINE (ZERO IDLE SPI)
----------------------------------------------------------------------
-- All UI transitions (selection pills, shelf tab underline, modal slide-in,
-- bookmark ribbon) run as short (130–155ms) cubic ease-out tweens. While any
-- tween is active, `updatePowerGovernor()` holds 50Hz; once the last tween
-- finishes, `animWasRunning` forces one settled draw at exact target coords
-- before letting the display drop to zero-SPI idle.
local anim
do
    local function makeTween(initial)
        return { from = initial, to = initial, val = initial, startMs = 0, dur = 1, active = false }
    end

    anim = {
        libSelY      = makeTween(35),
        shelfIdx     = makeTween(1),
        shelfScrollX = makeTween(0),
        shelfScrollY = makeTween(0),
        shelfLift    = makeTween(5),
        bookOpen     = makeTween(0),
        tabX         = makeTween(0),
        tabW         = makeTween(0),
        tabInit      = false,
        modalY       = makeTween(0),
        typoY        = makeTween(178),
        listSelY     = makeTween(0),
        listInit     = false,
        bookmarkH    = makeTween(0),
    }
end
local animWasRunning = false

local function evalTween(tw, now)
    if not tw.active then return tw.val end
    local elapsed = now - tw.startMs
    if elapsed >= tw.dur then
        tw.val = tw.to
        tw.active = false
        return tw.val
    end
    local t = max(0, min(1, elapsed / tw.dur))
    local inv = 1 - t
    tw.val = tw.from + (tw.to - tw.from) * (1 - (inv * inv * inv))
    return tw.val
end

local function startTween(tw, fromVal, toVal, durationMs)
    local now = pd.getCurrentTimeMilliseconds()
    if abs(toVal - fromVal) < 0.5 then
        tw.from = toVal
        tw.to = toVal
        tw.val = toVal
        tw.active = false
        return
    end
    tw.from = fromVal
    tw.to = toVal
    tw.val = fromVal
    tw.startMs = now
    tw.dur = max(1, durationMs)
    tw.active = true
    lastInputTime = now
    isDirty = true
end

local function snapTween(tw, targetVal)
    tw.from = targetVal
    tw.to = targetVal
    tw.val = targetVal
    tw.active = false
end

local function hasActiveAnimations()
    return anim.libSelY.active
        or anim.shelfIdx.active
        or anim.shelfScrollX.active
        or anim.shelfScrollY.active
        or anim.shelfLift.active
        or anim.bookOpen.active
        or anim.tabX.active
        or anim.tabW.active
        or anim.modalY.active
        or anim.typoY.active
        or anim.listSelY.active
        or anim.bookmarkH.active
end

local ui = {}
local setupMenus, rebuildPageCache, refreshVisibleBooks, executePendingPreRender, scanBooks

----------------------------------------------------------------------
-- 4. TYPOGRAPHY, DYNAMIC HUD & DEBOUNCED PERSISTENCE
----------------------------------------------------------------------
local function getFooterHeight()
    if state.footerMode == 5 then return 0 end
    return state.hudLarge and HUD_LARGE_H or HUD_STD_H
end

local function getReflowMaxH()
    if state.footerMode == 5 then return CONTENT_H - 4 end
    return SCREEN_H - getFooterHeight() - 4
end

-- Cache key for persisted `pageLUT`: any setting that changes how many bytes fit on
-- a reflowable page invalidates the saved page-start table on next book load.
local function getLayoutSignature()
    return format("%d_%d_%d_%d_%s_%s_v2",
        state.fontFamilyIdx, state.fontSizeIdx, state.marginIdx, state.spacingIdx,
        tostring(state.hyphenate), tostring(state.hudLarge and (state.footerMode ~= 5)))
end

local function applyTypographyMetrics()
    state.fontFamilyIdx = max(1, min(#FONT_FAMILIES, state.fontFamilyIdx or DEFAULT_FONT_FAMILY_IDX))
    state.fontSizeIdx = max(1, min(#FONT_SIZES, state.fontSizeIdx or DEFAULT_FONT_SIZE_IDX))
    state.marginIdx = max(1, min(#MARGIN_PRESETS, state.marginIdx or 2))
    state.spacingIdx = max(1, min(#SPACING_PRESETS, state.spacingIdx or 2))
    state.footerMode = max(1, min(#FOOTER_MODES, state.footerMode or 1))
    state.crankMode = max(1, min(#CRANK_MODES, state.crankMode or 1))

    readerFont = loadReaderFont(state.fontFamilyIdx, state.fontSizeIdx)
    local mp = MARGIN_PRESETS[state.marginIdx]
    local sp = SPACING_PRESETS[state.spacingIdx]

    config.marginX = mp.x
    config.marginY = mp.y
    config.paraIndent = mp.indent
    config.lineSpacing = sp.px
    lineHeight = readerFont:getHeight() + config.lineSpacing
end

local function recordReadingPace(unitsAdvanced)
    if unitsAdvanced <= 0 or pageEnteredMs <= 0 then return end
    local now = pd.getCurrentTimeMilliseconds()
    local elapsedSec = (now - pageEnteredMs) / 1000
    -- Only sample genuine reading intervals (4s .. 180s)
    if elapsedSec >= 4 and elapsedSec <= 180 then
        local elapsedMin = elapsedSec / 60
        if isXTC then
            local sample = max(0.3, min(4.5, unitsAdvanced / elapsedMin))
            state.pagesPerMin = (state.pagesPerMin * 0.8) + (sample * 0.2)
        else
            local sample = max(350, min(3200, unitsAdvanced / elapsedMin))
            state.charsPerMin = floor((state.charsPerMin * 0.85) + (sample * 0.15))
        end
    end
end

local function formatTimeRemaining()
    if bookLength <= 0 then return "" end
    local ratio = currPageMeta.startByte / max(1, bookLength)
    if ratio >= 0.995 then return "Done" end

    local remainingUnits = max(0, bookLength - currPageMeta.startByte)
    local minsLeft = 1
    if isXTC then
        minsLeft = max(1, ceil(remainingUnits / max(0.3, state.pagesPerMin or 1.4)))
    else
        minsLeft = max(1, ceil(remainingUnits / max(350, state.charsPerMin or 1350)))
    end

    if minsLeft >= 60 then
        return format("%dh %dm left", floor(minsLeft / 60), minsLeft % 60)
    end
    return format("%dm left", minsLeft)
end

-- Computes ETA to the next chapter boundary; falls back to book-remaining time on the final chapter.
local function formatChapterTimeRemaining()
    if bookLength <= 0 then return "" end
    local currPos = currPageMeta.startByte or 1
    local nextChapIdx = nil
    for i = 1, #chapters do
        if chapters[i].index and chapters[i].index > currPos then
            nextChapIdx = chapters[i].index
            break
        end
    end
    if not nextChapIdx then
        return formatTimeRemaining()
    end

    local remainingUnits = max(1, nextChapIdx - currPos)
    local minsLeft = 1
    if isXTC then
        minsLeft = max(1, ceil(remainingUnits / max(0.3, state.pagesPerMin or 1.4)))
    else
        minsLeft = max(1, ceil(remainingUnits / max(350, state.charsPerMin or 1350)))
    end

    if minsLeft >= 60 then
        return format("%dh %dm in ch.", floor(minsLeft / 60), minsLeft % 60)
    end
    return format("%dm in ch.", minsLeft)
end

-- Writes compact `state` to flash (per-book `pageLUT` arrays are persisted separately
-- in `cache/<slug>.lut` so `folio_state.json` stays small and fast as libraries grow).
-- Called on pause/sleep/lock/terminate, explicit actions, or after `SAVE_DEBOUNCE_MS` idle.
local function flushStateToDisk()
    if currentBook and state.books[currentBook.title] and currPageMeta.startByte then
        local bEntry = state.books[currentBook.title]
        bEntry.byte = currPageMeta.startByte
        local newPct = currPageMeta.startByte / max(1, bookLength)
        if bEntry.finished and newPct < 0.99 then
            bEntry.finished = false
        end
        bEntry.pct = bEntry.finished and 1 or newPct
        if isXTC then
            bEntry.lutKey = "xtc"
            bEntry.lut = nil
        else
            local sig = getLayoutSignature()
            bEntry.lutKey = sig
            bEntry.lut = nil
            if ui and ui.saveBookLut and pageLUT and #pageLUT > 0 then
                ui.saveBookLut(currentBook, sig, pageLUT)
            end
        end
    end
    pd.datastore.write(state, "folio_state")
    stateDirty = false
end

local function markStateDirty()
    if currentBook and state.books[currentBook.title] and currPageMeta.startByte then
        local bEntry = state.books[currentBook.title]
        bEntry.byte = currPageMeta.startByte
        local newPct = currPageMeta.startByte / max(1, bookLength)
        if bEntry.finished and newPct < 0.99 then
            bEntry.finished = false
        end
        bEntry.pct = bEntry.finished and 1 or newPct
    end
    stateDirty = true
end

local function loadState()
    local loaded = pd.datastore.read("folio_state")
    if loaded then
        state.darkMode = loaded.darkMode or false
        if loaded.fontScaleV3 then
            state.fontFamilyIdx = loaded.fontFamilyIdx or DEFAULT_FONT_FAMILY_IDX
            state.fontSizeIdx = loaded.fontSizeIdx or DEFAULT_FONT_SIZE_IDX
        else
            state.fontFamilyIdx = DEFAULT_FONT_FAMILY_IDX
            state.fontSizeIdx = DEFAULT_FONT_SIZE_IDX
        end
        if not loaded.fontListV5 then
            -- Map pre-v5 indices (1..15) onto the streamlined 12-font list; upgrade retired Literata/Atkinson cleanly
            local v5Map = { 1, 1, 11, 12, 7, 1, 5, 7, 2, 3, 4, 8, 6, 9, 10 }
            state.fontFamilyIdx = v5Map[state.fontFamilyIdx] or DEFAULT_FONT_FAMILY_IDX
        end
        state.fontScaleV3 = true
        state.fontDefaultV4 = true
        state.fontListV5 = true
        state.marginIdx = loaded.marginIdx or 2
        state.spacingIdx = loaded.spacingIdx or 2
        if loaded.footerV2 then
            state.footerMode = loaded.footerMode or 1
        else
            local oldMode = loaded.footerMode or 1
            state.footerMode = (oldMode >= 2) and (oldMode + 1) or 1
        end
        state.footerV2 = true
        state.hudLarge = loaded.hudLarge or false
        if loaded.hyphenate ~= nil then state.hyphenate = loaded.hyphenate end
        if loaded.guideDots ~= nil then state.guideDots = loaded.guideDots end
        if loaded.crankMode then state.crankMode = loaded.crankMode end
        if type(loaded.libSort) == "number" and loaded.libSort >= 1 and loaded.libSort <= 4 then
            state.libSort = floor(loaded.libSort)
        end
        if loaded.hideBuiltIn ~= nil then state.hideBuiltIn = loaded.hideBuiltIn end
        if loaded.builtinCoversV1 ~= nil then state.builtinCoversV1 = loaded.builtinCoversV1 end
        if loaded.readSeq then state.readSeq = loaded.readSeq end
        if loaded.charsPerMin then state.charsPerMin = loaded.charsPerMin end
        if loaded.pagesPerMin then state.pagesPerMin = loaded.pagesPerMin end
        if type(loaded.battery) == "table" then state.battery = loaded.battery end
        state.lastBookPath = loaded.lastBookPath
        if loaded.tutorialSeen ~= nil then state.tutorialSeen = loaded.tutorialSeen end
        state.folders = loaded.folders or { "Favourites", "To Read" }
        state.folderMap = loaded.folderMap or {}
        state.books = loaded.books or {}
        if type(loaded.calibreUrl) == "string" then state.calibreUrl = loaded.calibreUrl end
        if type(loaded.calibreUser) == "string" then state.calibreUser = loaded.calibreUser end
        if type(loaded.calibrePass) == "string" then state.calibrePass = loaded.calibrePass end
        if type(loaded.opdsCatalogues) == "table" and #loaded.opdsCatalogues > 0 then
            state.opdsCatalogues = loaded.opdsCatalogues
        end
    end
    disp.setInverted(state.darkMode)
    applyTypographyMetrics()
    if ui and ui.refreshStoreHubCards then
        ui.refreshStoreHubCards()
    end
end

----------------------------------------------------------------------
-- 4B. EMPIRICAL, CONSERVATIVE BATTERY LIFE PREDICTOR
----------------------------------------------------------------------
-- Monitors real battery % drops across many page turns on this specific device.
-- Never guesses before sufficient clean discharge data is collected; adapts over
-- time as battery capacity changes and errs on the side of caution when displayed.
local battery = {}
do
    local WIN_MIN_DROP_PCT <const>     = 2.0
    local WIN_MIN_PAGES <const>        = 15
    local WIN_MIN_ACTIVE_SEC <const>   = 180
    local CAL_MIN_WINDOWS <const>      = 2
    local CAL_MIN_DROP_PCT <const>     = 4.0
    local CAL_MIN_PAGES <const>        = 30
    local MIN_DWELL_SEC <const>        = 0.5
    local MAX_DWELL_SEC <const>        = 180
    local LONG_SLEEP_GAP_SEC <const>   = 12 * 3600
    local CHARGE_RISE_PCT <const>      = 0.8
    local MIN_PCT_PER_HR <const>       = 0.3
    local MAX_PCT_PER_HR <const>       = 30.0
    local RESERVE_BOTTOM_PCT <const>   = 5.0
    local EARLY_SAFETY <const>         = 0.75
    local STEADY_SAFETY <const>        = 0.80
    local STEADY_WINDOWS <const>       = 6
    local EMA_WORSE <const>            = 0.25
    local EMA_BETTER <const>           = 0.15
    local MAX_DISPLAY_HOURS <const>    = 99

    local function resetOpenWindow(st, anchorPct, epochSec)
        st.winStartPct = anchorPct
        st.winPages = 0
        st.winActiveSec = 0
        st.lastTurnEpochSec = epochSec
    end

    function battery.ensureState()
        if type(state.battery) ~= "table" then
            state.battery = {
                pctPerHour = nil,
                pctPer100Pages = nil,
                totalDropPct = 0,
                totalPages = 0,
                totalActiveSec = 0,
                windowCount = 0,
                winStartPct = nil,
                winPages = 0,
                winActiveSec = 0,
                lastTurnEpochSec = nil,
            }
        else
            local st = state.battery
            st.totalDropPct = st.totalDropPct or 0
            st.totalPages = st.totalPages or 0
            st.totalActiveSec = st.totalActiveSec or 0
            st.windowCount = st.windowCount or 0
            st.winPages = st.winPages or 0
            st.winActiveSec = st.winActiveSec or 0
        end
        return state.battery
    end

    function battery.getPowerSnapshot()
        local pct = pd.getBatteryPercentage and pd.getBatteryPercentage() or 100
        pct = max(0, min(100, pct))
        local pwr = pd.getPowerStatus and pd.getPowerStatus() or nil
        local isCharging = (pwr and (pwr.charging or pwr.USB)) and true or false
        local epochSec = pd.getSecondsSinceEpoch and pd.getSecondsSinceEpoch() or nil
        return pct, isCharging, epochSec
    end

    function battery.recordPageTurn()
        local st = battery.ensureState()
        local pct, isCharging, epochSec = battery.getPowerSnapshot()

        if isCharging then
            if st.winStartPct ~= nil or st.winPages > 0 then
                resetOpenWindow(st, nil, epochSec)
                stateDirty = true
            end
            return
        end

        if st.winStartPct == nil then
            resetOpenWindow(st, pct, epochSec)
            stateDirty = true
            return
        end

        -- Device was charged since the previous turn (ignore minor <= 0.7% ADC bounce)
        if pct >= st.winStartPct + CHARGE_RISE_PCT then
            resetOpenWindow(st, pct, epochSec)
            stateDirty = true
            return
        end

        -- Guard against multi-day sleep/standby drain skewing active reading rate
        if epochSec and st.lastTurnEpochSec and (epochSec - st.lastTurnEpochSec) > LONG_SLEEP_GAP_SEC then
            if (st.winStartPct - pct) >= WIN_MIN_DROP_PCT and st.winPages < WIN_MIN_PAGES then
                resetOpenWindow(st, pct, epochSec)
                stateDirty = true
                return
            end
        end

        st.winPages = st.winPages + 1
        if pageEnteredMs > 0 then
            local dwellSec = (pd.getCurrentTimeMilliseconds() - pageEnteredMs) / 1000
            if dwellSec >= MIN_DWELL_SEC and dwellSec <= MAX_DWELL_SEC then
                st.winActiveSec = st.winActiveSec + dwellSec
            end
        end
        st.lastTurnEpochSec = epochSec

        local dropPct = st.winStartPct - pct
        if dropPct >= WIN_MIN_DROP_PCT and st.winPages >= WIN_MIN_PAGES and st.winActiveSec >= WIN_MIN_ACTIVE_SEC then
            local winHours = st.winActiveSec / 3600
            local winPctPerHr = dropPct / winHours
            local winPctPer100 = (dropPct / st.winPages) * 100

            if winPctPerHr >= MIN_PCT_PER_HR and winPctPerHr <= MAX_PCT_PER_HR and winPctPer100 > 0 and winPctPer100 <= 150 then
                st.windowCount = st.windowCount + 1
                st.totalDropPct = st.totalDropPct + dropPct
                st.totalPages = st.totalPages + st.winPages
                st.totalActiveSec = st.totalActiveSec + st.winActiveSec

                if not st.pctPerHour or not st.pctPer100Pages or st.windowCount == 1 then
                    st.pctPerHour = winPctPerHr
                    st.pctPer100Pages = winPctPer100
                elseif st.windowCount <= 4 then
                    local alpha = 1 / st.windowCount
                    st.pctPerHour = st.pctPerHour * (1 - alpha) + winPctPerHr * alpha
                    st.pctPer100Pages = st.pctPer100Pages * (1 - alpha) + winPctPer100 * alpha
                else
                    -- Asymmetric EMA: adapt faster when drain worsens (battery aging)
                    local aHr = (winPctPerHr > st.pctPerHour) and EMA_WORSE or EMA_BETTER
                    local aPg = (winPctPer100 > st.pctPer100Pages) and EMA_WORSE or EMA_BETTER
                    st.pctPerHour = st.pctPerHour * (1 - aHr) + winPctPerHr * aHr
                    st.pctPer100Pages = st.pctPer100Pages * (1 - aPg) + winPctPer100 * aPg
                end
            end

            resetOpenWindow(st, pct, epochSec)
            stateDirty = true
        end
    end

    function battery.formatPauseStatus()
        local st = battery.ensureState()
        local pct, isCharging = battery.getPowerSnapshot()

        if isCharging then return "Charging" end
        if pct <= RESERVE_BOTTOM_PCT then return "Low" end

        local calibrated = st.pctPerHour and st.pctPer100Pages
            and st.windowCount >= CAL_MIN_WINDOWS
            and st.totalDropPct >= CAL_MIN_DROP_PCT
            and st.totalPages >= CAL_MIN_PAGES
            and st.totalActiveSec >= WIN_MIN_ACTIVE_SEC
        if not calibrated then
            return "Learning..."
        end

        local usablePct = max(0, pct - RESERVE_BOTTOM_PCT)
        local hoursByTime = usablePct / max(MIN_PCT_PER_HR, st.pctPerHour)
        local avgPagesPerHr = max(10, min(300, (st.totalPages / max(1, st.totalActiveSec)) * 3600))
        local pagesLeft = usablePct / max(0.01, st.pctPer100Pages / 100)
        local hoursByPages = pagesLeft / avgPagesPerHr

        local rawHours = min(hoursByTime, hoursByPages)
        local safety = (st.windowCount >= STEADY_WINDOWS) and STEADY_SAFETY or EARLY_SAFETY
        local safeHours = max(0, min(MAX_DISPLAY_HOURS, rawHours * safety))

        if safeHours >= 10 then
            return format("~%dh left", floor(safeHours))
        elseif safeHours >= 1 then
            local halfHours = floor(safeHours * 2)
            local hrs = floor(halfHours / 2)
            local mins = (halfHours % 2) * 30
            if mins > 0 then
                return format("~%dh %dm left", hrs, mins)
            end
            return format("~%dh left", hrs)
        else
            local mins = floor((safeHours * 60) / 15) * 15
            if mins < 15 then return "<15m left" end
            return format("~%dm left", mins)
        end
    end
end

----------------------------------------------------------------------
-- 5. EVENT-DRIVEN 50Hz -> 30Hz (MENUS) -> 10Hz -> 4Hz BATTERY GOVERNOR
----------------------------------------------------------------------
local function setRefreshHz(hz)
    if currentRefreshHz ~= hz then
        disp.setRefreshRate(hz)
        currentRefreshHz = hz
    end
end

local function wakeDisplay()
    lastInputTime = pd.getCurrentTimeMilliseconds()
    isDirty = true
    setRefreshHz(ACTIVE_REFRESH_HZ)
end

local function resetCrankAccum()
    crankMenuAccum = 0
    lastCrankEventMs = 0
end

-- Converts noisy Hall-effect crank deltas into discrete +/-1 detent ticks (45 deg/step).
-- Shared by Library, Modals, and Reader `Page Flip` mode. Filters resting micro-jitter,
-- decays partial rotation after 350ms, and cancels partial buildup on direction reversal.
local function consumeMenuCrankTicks(change)
    if pd.isCrankDocked() or abs(change) < CRANK_MENU_DEADZONE then
        return 0
    end
    local now = pd.getCurrentTimeMilliseconds()
    if lastCrankEventMs > 0 and (now - lastCrankEventMs) > CRANK_RESET_IDLE_MS then
        crankMenuAccum = 0
    end
    lastCrankEventMs = now
    -- Reversing twist direction cancels prior partial buildup so jitter cannot oscillate across a tick
    if (crankMenuAccum > 0 and change < 0) or (crankMenuAccum < 0 and change > 0) then
        crankMenuAccum = 0
    end
    crankMenuAccum = crankMenuAccum + change
    local ticks = 0
    while crankMenuAccum >= CRANK_TICK_DEG do
        ticks = ticks + 1
        crankMenuAccum = crankMenuAccum - CRANK_TICK_DEG
    end
    while crankMenuAccum <= -CRANK_TICK_DEG do
        ticks = ticks - 1
        crankMenuAccum = crankMenuAccum + CRANK_TICK_DEG
    end
    return ticks
end

local function clearHoldStates()
    isHoldingA = false
    aHoldTriggered = false
    isHoldingB = false
    bHoldTriggered = false
    isHoldingLeft = false
    isSkimming = false
    if ui and ui.openAnim and ui.openAnim.active then
        ui.openAnim.active = false
        ui.openAnim.book = nil
        snapTween(anim.bookOpen, 0)
    end
    resetCrankAccum()
end

local function openModal(modalType)
    clearHoldStates()
    activeModal = modalType
    anim.listInit = false
    startTween(anim.modalY, 14, 0, 150)
    wakeDisplay()
end

local function closeModal()
    resetCrankAccum()
    activeModal = MODAL_NONE
    if ui then ui.alertTitle = nil end
    anim.listInit = false
    snapTween(anim.modalY, 0)
    wakeDisplay()
end

-- Multi-stage battery governor executed at the start of every `pd.update()` tick:
--   - Active animation / indexing / hold gesture / pre-render -> 50Hz
--   - Store / OPDS active HTTP transfer                       -> 15Hz (throttled progress repaints)
--   - Library / Modals (>2s -> >8s idle)                      -> 30Hz -> 4Hz (0 SPI writes)
--   - Store (>2s -> >8s idle)                                 -> 10Hz -> 4Hz (0 SPI writes)
--   - Static Reader (>2s -> >8s idle)                         -> 10Hz -> 2Hz (0 SPI writes)
--   - Wi-Fi radio auto-off after 35s of network inactivity
-- Also flushes debounced `folio_state` writes once the user pauses for >8s.
local function updatePowerGovernor()
    local STORE_BUSY_HZ <const>      = 15
    local READER_DEEP_IDLE_HZ <const> = 2
    local WIFI_IDLE_OFF_MS <const>   = 35000

    local now = pd.getCurrentTimeMilliseconds()
    local kbOpen = pd.keyboard.isVisible()
    local animating = hasActiveAnimations()

    -- Automatically power down the ESP32 Wi-Fi radio after 35s of network inactivity
    if ui.store and ui.store.wifiActive
        and not ui.store.busy and not ui.store.pendingReq and not ui.store.pendingRedirect
        and (now - (ui.store.lastNetMs or 0) > WIFI_IDLE_OFF_MS) then
        if pd.network and pd.network.setEnabled then
            pcall(function() pd.network.setEnabled(false) end)
        end
        ui.store.wifiActive = false
        ui.store.lastNetMs = 0
        if scene == SCENE_STORE then
            isDirty = true
        end
    end

    if animating then
        animWasRunning = true
        lastInputTime = now
        isDirty = true
        setRefreshHz(ACTIVE_REFRESH_HZ)
        return
    elseif animWasRunning then
        -- Draw one final settled frame at exact target coordinates, then release SPI
        animWasRunning = false
        isDirty = true
    end

    if scene == SCENE_INDEXING or kbOpen or isHoldingB or isHoldingA or isSkimming or pendingPreRender or (ui.search and ui.search.scanning) or (ui.storage and ui.storage.scanning) or (ui.store and (ui.store.pendingReq or ui.store.pendingRedirect)) then
        lastInputTime = now
        setRefreshHz(ACTIVE_REFRESH_HZ)
        if kbOpen then isDirty = true end
        return
    end

    if ui.store and ui.store.busy then
        lastInputTime = now
        setRefreshHz(STORE_BUSY_HZ)
        return
    end

    local idleMs = now - lastInputTime

    if stateDirty and (idleMs > SAVE_DEBOUNCE_MS) then
        flushStateToDisk()
    end

    -- Library, Store & open modals: snappy on interaction, then drop all the way to 4Hz deep idle (0 SPI writes)
    if scene == SCENE_LIBRARY or scene == SCENE_STORE or activeModal ~= MODAL_NONE then
        if scene == SCENE_LIBRARY and activeModal == MODAL_NONE and ui and ui.cover and ui.cover.prewarmPending then
            setRefreshHz(ACTIVE_REFRESH_HZ)
            return
        end
        if idleMs > DEEP_IDLE_MS then
            setRefreshHz(DEEP_IDLE_HZ)
        elseif idleMs > ACTIVE_HOLD_MS then
            setRefreshHz((scene == SCENE_STORE) and READ_WAIT_HZ or MENU_REFRESH_HZ)
        else
            setRefreshHz(ACTIVE_REFRESH_HZ)
        end
        return
    end

    -- Static Reader: 50Hz -> 10Hz -> 2Hz deep idle (hardware input callbacks still wake instantly to 50Hz)
    if idleMs > DEEP_IDLE_MS then
        setRefreshHz(READER_DEEP_IDLE_HZ)
    elseif idleMs > ACTIVE_HOLD_MS then
        setRefreshHz(READ_WAIT_HZ)
    else
        setRefreshHz(ACTIVE_REFRESH_HZ)
    end
end

----------------------------------------------------------------------
-- 6. EDITORIAL UI PRIMITIVES, SCROLLBAR & KEYBOARD OVERLAY
----------------------------------------------------------------------
-- UI / modal / scene render namespace (declared above clearHoldStates; keeps top-level chunk locals well below Playdate's 220 limit).

function ui.drawCard(x, y, w, h)
    gfx.setColor(gfx.kColorBlack)
    gfx.fillRoundRect(x + 3, y + 3, w, h, 5)
    gfx.setColor(gfx.kColorWhite)
    gfx.fillRoundRect(x, y, w, h, 5)
    gfx.setColor(gfx.kColorBlack)
    gfx.setLineWidth(2)
    gfx.drawRoundRect(x, y, w, h, 5)
    gfx.setLineWidth(1)
end

function ui.drawScrollBar(x, y, trackH, totalCount, visibleCount, scrollTop)
    if totalCount <= visibleCount then return end
    gfx.setColor(gfx.kColorBlack)
    gfx.drawLine(x + 1, y, x + 1, y + trackH)
    local thumbH = max(14, floor((visibleCount / totalCount) * trackH))
    local maxScroll = max(1, totalCount - visibleCount)
    local ratio = max(0, min(1, (scrollTop - 1) / maxScroll))
    local thumbY = y + floor(ratio * (trackH - thumbH))
    gfx.fillRoundRect(x, thumbY, 3, thumbH, 1)
end

function ui.drawRowText(text, x, rowY, rowH)
    local ty = rowY + floor((rowH - UI_FONT_H) / 2)
    gfx.drawText(text, x, ty)
end

-- 11x11 1-bit pixel-art Playdate hardware button sprites (pixel-identical to Web Simulator)
ui.btnSpriteSize = 11
ui.btnSpritePatterns = {
    A = {
        "..#######..",
        ".#########.",
        "###########",
        "####...####",
        "###.###.###",
        "###.....###",
        "###.###.###",
        "###.###.###",
        "###########",
        ".#########.",
        "..#######..",
    },
    B = {
        "..#######..",
        ".#########.",
        "###########",
        "###....####",
        "###.###.###",
        "###....####",
        "###.###.###",
        "###....####",
        "###########",
        ".#########.",
        "..#######..",
    },
    UP = {
        "...#####...",
        "...#####...",
        "...#####...",
        "####...####",
        "#.........#",
        "#....#....#",
        "#.........#",
        "####...####",
        "...#...#...",
        "...#...#...",
        "...#####...",
    },
    DOWN = {
        "...#####...",
        "...#...#...",
        "...#...#...",
        "####...####",
        "#.........#",
        "#....#....#",
        "#.........#",
        "####...####",
        "...#####...",
        "...#####...",
        "...#####...",
    },
    LEFT = {
        "...#####...",
        "...#...#...",
        "...#...#...",
        "####...####",
        "###.......#",
        "###..#....#",
        "###.......#",
        "####...####",
        "...#...#...",
        "...#...#...",
        "...#####...",
    },
    RIGHT = {
        "...#####...",
        "...#...#...",
        "...#...#...",
        "####...####",
        "#.......###",
        "#....#..###",
        "#.......###",
        "####...####",
        "...#...#...",
        "...#...#...",
        "...#####...",
    },
    UD = {
        "...#####...",
        "...#####...",
        "...#####...",
        "####...####",
        "#.........#",
        "#....#....#",
        "#.........#",
        "####...####",
        "...#####...",
        "...#####...",
        "...#####...",
    },
    LR = {
        "...#####...",
        "...#...#...",
        "...#...#...",
        "####...####",
        "###.....###",
        "###..#..###",
        "###.....###",
        "####...####",
        "...#...#...",
        "...#...#...",
        "...#####...",
    },
    CRANK = {
        ".....######",
        ".....######",
        "......##...",
        ".....##....",
        "..#####....",
        ".##...##...",
        ".#.....#...",
        ".#..#..#...",
        ".#.....#...",
        ".##...##...",
        "..#####....",
    },
    MENU = {
        "..#######..",
        ".#########.",
        "###########",
        "###.....###",
        "###########",
        "###.....###",
        "###########",
        "###.....###",
        "###########",
        ".#########.",
        "..#######..",
    },
}

ui.btnTokenMap = {
    ["A"]           = { "A" },
    ["B"]           = { "B" },
    ["U"]           = { "UP" },
    ["UP"]          = { "UP" },
    ["D"]           = { "DOWN" },
    ["DOWN"]        = { "DOWN" },
    ["L"]           = { "LEFT" },
    ["LEFT"]        = { "LEFT" },
    ["R"]           = { "RIGHT" },
    ["RIGHT"]       = { "RIGHT" },
    ["U/D"]         = { "UD" },
    ["L/R"]         = { "LR" },
    ["CRANK"]       = { "CRANK" },
    ["MENU"]        = { "MENU" },
    ["A/B"]         = { "A", "B" },
    ["A/RIGHT"]     = { "A", "RIGHT" },
    ["A/B/RIGHT"]   = { "A", "B", "RIGHT" },
    ["U/D / CRANK"] = { "UD", "CRANK" },
    ["U/D/CRANK"]   = { "UD", "CRANK" },
}

ui.btnSprites = {}

function ui.getButtonSprite(id)
    local cached = ui.btnSprites[id]
    if cached then return cached end
    local rows = ui.btnSpritePatterns[id]
    if not rows then return nil end
    local sz = ui.btnSpriteSize
    local img = gfx.image.new(sz, sz, gfx.kColorClear)
    gfx.pushContext(img)
    gfx.setColor(gfx.kColorBlack)
    for ry = 1, #rows do
        local row = rows[ry]
        for cx = 1, #row do
            if string.sub(row, cx, cx) == "#" then
                gfx.fillRect(cx - 1, ry - 1, 1, 1)
            end
        end
    end
    gfx.popContext()
    ui.btnSprites[id] = img
    return img
end

-- 11x9 1-bit open-book colophon emblem for subtle "Folio" editorial branding
ui.folioMarkPattern = {
    ".####.####.",
    "##...#...##",
    "#.##.#.##.#",
    "#....#....#",
    "#.##.#.##.#",
    "#....#....#",
    "##...#...##",
    ".####.####.",
    ".....#.....",
}
ui.folioMarkSprite = nil

function ui.getFolioMarkSprite()
    if ui.folioMarkSprite then return ui.folioMarkSprite end
    local img = gfx.image.new(11, 9, gfx.kColorClear)
    gfx.pushContext(img)
    gfx.setColor(gfx.kColorBlack)
    for ry = 1, #ui.folioMarkPattern do
        local row = ui.folioMarkPattern[ry]
        for cx = 1, #row do
            if string.sub(row, cx, cx) == "#" then
                gfx.fillRect(cx - 1, ry - 1, 1, 1)
            end
        end
    end
    gfx.popContext()
    ui.folioMarkSprite = img
    return img
end

function ui.drawFolioColophon(x, y, align, large)
    local font = large and uiBoldFont or uiMetaFont
    local word = "Folio"
    local iconW, iconH, gap = 11, 9, 4
    local totalW = iconW + gap + font:getTextWidth(word)
    local drawX = x
    if align == kTextAlignment.center then
        drawX = floor(x - totalW / 2 + 0.5)
    elseif align == kTextAlignment.right then
        drawX = floor(x - totalW + 0.5)
    end
    local fontH = font:getHeight()
    local mark = ui.getFolioMarkSprite()
    if mark then
        mark:draw(drawX, floor(y + (fontH - iconH) / 2 + 0.5))
    end
    font:drawText(word, drawX + iconW + gap, y)
end

function ui.parseRichTokens(str)
    local segs = {}
    if not str or str == "" then return segs end
    local pos = 1
    local len = #str
    while pos <= len do
        local s, e, raw = string.find(str, "%[([^%]]+)%]", pos)
        if not s then
            insert(segs, { kind = "text", text = string.sub(str, pos) })
            break
        end
        if s > pos then
            insert(segs, { kind = "text", text = string.sub(str, pos, s - 1) })
        end
        local key = string.upper(string.gsub(raw, "%s+", " "))
        local ids = ui.btnTokenMap[key]
        if ids then
            for i = 1, #ids do
                if i > 1 then insert(segs, { kind = "text", text = "/" }) end
                insert(segs, { kind = "sprite", id = ids[i] })
            end
        else
            insert(segs, { kind = "text", text = string.sub(str, s, e) })
        end
        pos = e + 1
    end
    return segs
end

function ui.measureRichTokens(segs, font)
    local totalW = 0
    local sz = ui.btnSpriteSize
    for i = 1, #segs do
        local seg = segs[i]
        if seg.kind == "sprite" then
            totalW = totalW + sz
        else
            totalW = totalW + font:getTextWidth(seg.text)
        end
    end
    return totalW
end

function ui.drawRichText(str, x, y, align)
    if not str or str == "" then return end
    local font = gfx.getFont() or uiMetaFont
    local fontH = font:getHeight()
    local lineStep = fontH + 3

    -- Support explicit multiline strings separated by "\n"
    if string.find(str, "\n", 1, true) then
        local curY = y
        local pos = 1
        while pos <= #str do
            local nl = string.find(str, "\n", pos, true)
            local line = nl and string.sub(str, pos, nl - 1) or string.sub(str, pos)
            ui.drawRichText(line, x, curY, align)
            if not nl then break end
            pos = nl + 1
            curY = curY + lineStep
        end
        return
    end

    local segs = ui.parseRichTokens(str)
    local totalW = ui.measureRichTokens(segs, font)
    local drawX = x
    if align == kTextAlignment.center then
        drawX = floor(x - totalW / 2 + 0.5)
    elseif align == kTextAlignment.right then
        drawX = floor(x - totalW + 0.5)
    end

    local sz = ui.btnSpriteSize
    local spriteY = floor(y + (fontH - sz) / 2 + 0.5)
    for i = 1, #segs do
        local seg = segs[i]
        if seg.kind == "sprite" then
            local img = ui.getButtonSprite(seg.id)
            if img then
                img:draw(drawX, spriteY)
            end
            drawX = drawX + sz
        else
            font:drawText(seg.text, drawX, y)
            drawX = drawX + font:getTextWidth(seg.text)
        end
    end
end

function ui.drawRichTextWrapped(str, x, y, maxW, leadingExtra)
    if not str or str == "" then return end
    local font = gfx.getFont() or uiMetaFont
    local lineH = font:getHeight() + (leadingExtra or 2)
    local curY = y
    local lineStr = ""

    local function flushLine()
        if lineStr ~= "" then
            ui.drawRichText(lineStr, x, curY, kTextAlignment.left)
            curY = curY + lineH
            lineStr = ""
        end
    end

    for word in string.gmatch(str, "%S+") do
        local candidate = (lineStr == "") and word or (lineStr .. " " .. word)
        local candW = ui.measureRichTokens(ui.parseRichTokens(candidate), font)
        if lineStr ~= "" and candW > maxW then
            flushLine()
            lineStr = word
        else
            lineStr = candidate
        end
    end
    flushLine()
end

function ui.drawBottomHint(label)
    gfx.setColor(gfx.kColorWhite)
    gfx.fillRect(0, SCREEN_H - 24, SCREEN_W, 24)
    gfx.setColor(gfx.kColorBlack)
    gfx.drawLine(0, SCREEN_H - 24, SCREEN_W, SCREEN_H - 24)
    setUiMetaFont()
    ui.drawRichText(label, SCREEN_W / 2, SCREEN_H - 20, kTextAlignment.center)
    setUiFont()
end

function ui.drawKeyboardOverlay()
    if not pd.keyboard.isVisible() then return end
    setUiFont()
    local kx, ky, kw, kh = 8, 36, 204, 134
    ui.drawCard(kx, ky, kw, kh)

    local title = keyboardPrompt.title ~= "" and keyboardPrompt.title or "New Folder"
    gfx.drawTextAligned("*" .. title .. "*", kx + floor(kw / 2), ky + 10, kTextAlignment.center)

    local fx, fy, fw, fh = kx + 10, ky + 38, kw - 20, 34
    gfx.setColor(gfx.kColorBlack)
    gfx.setLineWidth(2)
    gfx.drawRoundRect(fx, fy, fw, fh, 4)
    gfx.setLineWidth(1)

    local txt = pd.keyboard.text or ""
    local blink = ((pd.getCurrentTimeMilliseconds() // 450) % 2 == 0) and "_" or ""
    local displayStr = txt .. blink
    local tw = uiBoldFont:getTextWidth(displayStr)
    local align = (tw > fw - 14) and kTextAlignment.right or kTextAlignment.left
    gfx.drawTextInRect("*" .. displayStr .. "*", fx + 6, fy + 7, fw - 12, UI_FONT_H + 2, nil, nil, align)

    setUiMetaFont()
    if keyboardPrompt.hint ~= "" then
        gfx.drawTextAligned(keyboardPrompt.hint, kx + floor(kw / 2), ky + 84, kTextAlignment.center)
    end
    gfx.drawTextAligned("Select OK when done", kx + floor(kw / 2), ky + 106, kTextAlignment.center)
    setUiFont()
end

local function getChapterTitleAtByte(targetByte)
    if #chapters == 0 then return nil end
    local title = chapters[1].title
    for i = 1, #chapters do
        if chapters[i].index <= targetByte then
            title = chapters[i].title
        else
            break
        end
    end
    return title
end

local function sanitizeDisplayText(w)
    w = gsub(w, "[\1-\6]", "")      -- Strip inline emphasis markers (0x02..0x05)
    w = gsub(w, "\194\173", "")     -- Strip soft hyphens for display
    w = gsub(w, "\226\128\139", "") -- Strip zero-width spaces
    w = gsub(w, "\194\160", " ")    -- Non-breaking space -> space
    w = gsub(w, "\226\128\137", " ") -- Thin space -> space
    w = gsub(w, "\226\128\175", " ") -- Narrow NBSP -> space
    return w
end

----------------------------------------------------------------------
-- 7. BOOKMARKS & SOFT-HYPHEN + SUFFIX REFLOW ENGINE
----------------------------------------------------------------------
local function isByteBookmarked(startByte, endByte)
    if not currentBook then return false, nil end
    local bEntry = state.books[currentBook.title]
    local bms = bEntry and bEntry.bookmarks or nil
    if not bms then return false, nil end
    for i = 1, #bms do
        if bms[i].byte >= startByte and bms[i].byte <= max(startByte, endByte) then
            return true, i
        end
    end
    return false, nil
end

function ui.drawBookmarkRibbon(topY, ribbonH)
    if ribbonH <= 1 then return end
    local notch = min(6, floor(ribbonH * 0.28))
    gfx.setColor(gfx.kColorBlack)
    gfx.fillPolygon(
        SCREEN_W - 22, topY,
        SCREEN_W - 8,  topY,
        SCREEN_W - 8,  topY + ribbonH,
        SCREEN_W - 15, topY + ribbonH - notch,
        SCREEN_W - 22, topY + ribbonH
    )
end

local tryHyphenateWord
do
local COMMON_SUFFIXES <const> = {
    "tions", "sions", "ments", "nesses", "fuls", "less", "ship", "ward",
    "hood", "some", "like", "wise", "tion", "sion", "ment", "ness",
    "ful", "able", "ible", "ance", "ence", "ing"
}

local COMMON_PREFIXES <const> = {
    "counter", "circum", "contra", "super", "inter", "intro", "trans",
    "under", "after", "extra", "hyper", "macro", "micro", "multi",
    "photo", "proto", "pseudo", "retro", "ultra", "anti", "auto",
    "fore", "over", "post", "semi", "dis", "mis", "non", "out",
    "pre", "pro", "sub", "sur"
}

local ONSET_PAIRS <const> = {
    bl = true, br = true, ch = true, ck = true, cl = true, cr = true,
    dr = true, fl = true, fr = true, gh = true, gl = true, gr = true,
    ng = true, ph = true, pl = true, pr = true, qu = true, sc = true,
    sh = true, sk = true, sl = true, sm = true, sn = true, sp = true,
    st = true, sw = true, th = true, tr = true, tw = true, wh = true,
    wr = true
}

local DIGRAPHS <const> = {
    ch = true, ck = true, gh = true, ng = true, ph = true,
    qu = true, sh = true, th = true, wh = true
}

local function isAsciiVowel(ch)
    return ch ~= "" and find("aeiouy", ch, 1, true) ~= nil
end

local function hasPronouncedVowel(s)
    local len = #s
    if len >= 3 and sub(s, -2) == "le" and not isAsciiVowel(sub(s, len - 2, len - 2)) then
        return true
    end
    if len >= 3 and (sub(s, -3) == "ted" or sub(s, -3) == "ded") then
        return true
    end
    local core = s
    if len > 2 and (sub(s, -2) == "ed" or sub(s, -2) == "es") then
        core = sub(s, 1, len - 2)
    elseif len > 1 and sub(s, -1) == "e" then
        core = sub(s, 1, len - 1)
    end
    return find(core, "[aeiouy]") ~= nil
end

local function getSyllableBreaks(core)
    local n = #core
    if n < 6 then return nil end

    local lw = lower(core)
    local seen = {}
    local pts = {}

    local function addBreak(pos, minL)
        minL = minL or 3
        if pos < minL or (n - pos) < 3 or seen[pos] then return end
        if not find(sub(lw, 1, pos), "[aeiouy]") then return end
        if not hasPronouncedVowel(sub(lw, pos + 1)) then return end
        seen[pos] = true
        pts[#pts + 1] = pos
    end

    -- 1. Common prefixes
    for i = 1, #COMMON_PREFIXES do
        local pre = COMMON_PREFIXES[i]
        local pLen = #pre
        if n - pLen >= 3 and sub(lw, 1, pLen) == pre then
            addBreak(pLen, 3)
            break
        end
    end

    -- 2. Vowel-Consonant syllable boundaries (V-CV, VC-CV, VC-CCV)
    local i = 1
    while i <= n do
        if not isAsciiVowel(sub(lw, i, i)) then
            i = i + 1
        else
            local vEnd = i
            while vEnd <= n and isAsciiVowel(sub(lw, vEnd, vEnd)) do
                vEnd = vEnd + 1
            end
            local cStart = vEnd
            local cEnd = cStart
            while cEnd <= n and not isAsciiVowel(sub(lw, cEnd, cEnd)) do
                cEnd = cEnd + 1
            end
            local cLen = cEnd - cStart
            if cEnd <= n then
                if cLen == 1 then
                    addBreak(cStart - 1, 3)
                elseif cLen == 2 then
                    local pair = sub(lw, cStart, cEnd - 1)
                    if ONSET_PAIRS[pair] then
                        addBreak(cStart - 1, 3)
                    else
                        addBreak(cStart, (n >= 7) and 2 or 3)
                    end
                elseif cLen >= 3 then
                    if sub(lw, cStart, cStart + 2) == "tch" then
                        addBreak(cStart + 2, 3)
                    else
                        local firstTwo = sub(lw, cStart, cStart + 1)
                        local splitPos = DIGRAPHS[firstTwo] and (cStart + 1) or cStart
                        addBreak(splitPos, (n >= 7) and 2 or 3)
                    end
                end
            end
            i = cEnd
        end
    end

    -- 3. Clean suffixes (skip if directly adjacent to a syllable boundary)
    for idx = 1, #COMMON_SUFFIXES do
        local suf = COMMON_SUFFIXES[idx]
        local sLen = #suf
        if n > sLen and sub(lw, -sLen) == suf then
            local pos = n - sLen
            if pos >= 4 and find("aeiou", sub(suf, 1, 1), 1, true) then
                local c1 = sub(lw, pos - 1, pos - 1)
                local c2 = sub(lw, pos, pos)
                if c1 == c2 and not isAsciiVowel(c1) then
                    pos = pos - 1
                end
            end
            if not seen[pos - 1] and not seen[pos + 1] then
                addBreak(pos, 3)
            end
            break
        end
    end

    if #pts == 0 then return nil end
    table.sort(pts)
    return pts
end

local function mapCleanBytesToRawEnd(rawWord, targetCleanBytes)
    if targetCleanBytes <= 0 then return 0 end
    local rawLen = #rawWord
    local pos = 1
    local cleanCount = 0
    while pos <= rawLen and cleanCount < targetCleanBytes do
        local b = byte(rawWord, pos)
        if b >= 1 and b <= 6 then
            pos = pos + 1
        elseif b == 194 and byte(rawWord, pos + 1) == 173 then
            pos = pos + 2
        elseif b == 226 and byte(rawWord, pos + 1) == 128 and byte(rawWord, pos + 2) == 139 then
            pos = pos + 3
        elseif b == 194 and byte(rawWord, pos + 1) == 160 then
            cleanCount = cleanCount + 1
            pos = pos + 2
        elseif b == 226 and byte(rawWord, pos + 1) == 128 and (byte(rawWord, pos + 2) == 137 or byte(rawWord, pos + 2) == 175) then
            cleanCount = cleanCount + 1
            pos = pos + 3
        else
            cleanCount = cleanCount + 1
            pos = pos + 1
        end
    end
    while pos <= rawLen do
        if byte(rawWord, pos) == 194 and byte(rawWord, pos + 1) == 173 then
            pos = pos + 2
        else
            break
        end
    end
    return pos - 1
end

-- Three-stage hyphenation pipeline (returns `leftHalf, rightHalf, splitRawEnd` or `nil, nil, nil`):
--   1. Pre-baked UTF-8 soft hyphens (`U+00AD` = `\194\173`) — language-agnostic.
--   2. Existing ASCII hyphens, em-dashes (`U+2014` = `\226\128\148`), or `/` (when `ignoreToggle` is set for oversized tokens).
--   3. English multi-point syllable heuristic (`getSyllableBreaks`) for plain `.txt`/`.epub`.
-- Always picks the rightmost split whose `leftHalf` fits within `maxPixelWidth`.
function tryHyphenateWord(rawWord, maxPixelWidth, activeFont, ignoreToggle)
    if not ignoreToggle and not state.hyphenate then return nil, nil, nil end
    local measureFont = activeFont or readerFont

    -- 1. Pre-baked soft hyphen breakpoints (Folio .pdb & soft-hyphenated EPUBs — works for all languages)
    if find(rawWord, "\194\173", 1, true) then
        local bestLeft, bestRight, bestRawEnd = nil, nil, nil
        local searchPos = 1
        while true do
            local s, e = find(rawWord, "\194\173", searchPos, true)
            if not s then break end
            local leftClean = sanitizeDisplayText(sub(rawWord, 1, s - 1)) .. "-"
            if measureFont:getTextWidth(leftClean) <= maxPixelWidth then
                bestLeft = leftClean
                bestRight = sanitizeDisplayText(sub(rawWord, e + 1))
                bestRawEnd = e
                searchPos = e + 1
            else
                break
            end
        end
        if bestLeft and bestRight and #bestRight > 0 then
            return bestLeft, bestRight, bestRawEnd
        end
    end

    local clean = sanitizeDisplayText(rawWord)

    -- 2. Existing hyphen, em-dash, or slash (for oversized URLs/paths) inside compound tokens
    local bestDashLeft, bestDashRight, bestDashCleanEnd = nil, nil, nil
    local searchPos = 2
    while searchPos < #clean do
        local hPos = find(clean, "-", searchPos, true)
        local emS, emE = find(clean, "\226\128\148", searchPos, true)
        local slPos = ignoreToggle and find(clean, "/", searchPos, true) or nil
        local dStart, dEnd = nil, nil
        if hPos then
            dStart, dEnd = hPos, hPos
        end
        if emS and (not dStart or emS < dStart) then
            dStart, dEnd = emS, emE
        end
        if slPos and (not dStart or slPos < dStart) then
            dStart, dEnd = slPos, slPos
        end
        if not dStart then break end
        if dEnd < #clean then
            local leftPart = sub(clean, 1, dEnd)
            local rightPart = sub(clean, dEnd + 1)
            if #rightPart > 0 and measureFont:getTextWidth(leftPart) <= maxPixelWidth then
                bestDashLeft, bestDashRight, bestDashCleanEnd = leftPart, rightPart, dEnd
            else
                break
            end
        end
        searchPos = dEnd + 1
    end
    if bestDashLeft and bestDashRight then
        return bestDashLeft, bestDashRight, mapCleanBytesToRawEnd(rawWord, bestDashCleanEnd)
    end

    -- 3. Multi-point syllable hyphenation for plain .txt / on-device .epub
    local leadPunct, core, trailPunct = match(clean, "^([^a-zA-Z]*)([a-zA-Z]+)([^a-zA-Z]*)$")
    if not core or #core < 6 then return nil, nil, nil end

    local pts = getSyllableBreaks(core)
    if not pts then return nil, nil, nil end

    for idx = #pts, 1, -1 do
        local pos = pts[idx]
        local leftPart = leadPunct .. sub(core, 1, pos) .. "-"
        if measureFont:getTextWidth(leftPart) <= maxPixelWidth then
            return leftPart, sub(core, pos + 1) .. trailPunct, mapCleanBytesToRawEnd(rawWord, #leadPunct + pos)
        end
    end

    return nil, nil, nil
end
end

-- Breaks an oversized single token into lines <= `maxW`, preferring logical hyphenation
-- and falling back to forced UTF-8 character hyphenation so no word overflows the page edge.
function ui.forceBreakLongWord(word, maxW, font)
    local f = font or readerFont
    local out = {}
    local rem = word or ""
    local guard = 0
    while #rem > 0 and guard < 64 do
        guard = guard + 1
        if f:getTextWidth(rem) <= maxW then
            insert(out, rem)
            break
        end
        local leftHalf, rightHalf = tryHyphenateWord(rem, maxW, f, true)
        if leftHalf and rightHalf and #rightHalf > 0 and #rightHalf < #rem then
            local lw = f:getTextWidth(leftHalf)
            local rw = f:getTextWidth(rightHalf)
            if lw >= floor(maxW * 0.35) or rw <= maxW then
                insert(out, leftHalf)
                rem = rightHalf
            else
                leftHalf = nil
            end
        else
            leftHalf = nil
        end
        if not leftHalf then
            local pos = 1
            local remLen = #rem
            local bestEnd = 0
            local bestDash = true
            local vis = 0
            while pos <= remLen do
                local b = byte(rem, pos)
                local step = 1
                if b >= 240 then step = 4
                elseif b >= 224 then step = 3
                elseif b >= 192 then step = 2
                end
                local cEnd = min(remLen, pos + step - 1)
                local ch = sub(rem, pos, cEnd)
                vis = vis + 1
                local hasMore = (cEnd < remLen)
                local needDash = hasMore and (ch ~= "-" and ch ~= "\226\128\148" and ch ~= "/")
                local cand = sub(rem, 1, cEnd) .. (needDash and "-" or "")
                local cw = f:getTextWidth(cand)
                if cw <= maxW or vis == 1 then
                    bestEnd = cEnd
                    bestDash = needDash
                    if cw > maxW then break end
                else
                    break
                end
                pos = cEnd + 1
            end
            if bestEnd <= 0 or bestEnd >= remLen then
                insert(out, rem)
                break
            end
            insert(out, sub(rem, 1, bestEnd) .. (bestDash and "-" or ""))
            rem = sub(rem, bestEnd + 1)
        end
    end
    return out
end

local function readSafeChunk(startByte, length)
    if not bookFile or startByte > bookLength then return "" end
    local clamped = max(1, startByte)
    bookFile:seek(textStartOffset + clamped - 1)
    return bookFile:read(min(length, bookLength - clamped + 1)) or ""
end

local function alignToWordBoundary(rawByte)
    if isXTC then return max(1, min(bookLength, floor(rawByte))) end
    if rawByte <= 1 then return 1 end
    if rawByte >= bookLength then return max(1, bookLength - 200) end
    local probe = readSafeChunk(rawByte, 96)
    local nlPos = find(probe, "\n")
    if nlPos and nlPos <= 48 then
        return min(bookLength, rawByte + nlPos)
    end
    local spPos = find(probe, " ")
    if spPos then
        return min(bookLength, rawByte + spPos)
    end
    return rawByte
end

-- Precomputed black-pixel horizontal runs for pure-Lua uncompressed XTC1 fallback.
-- Scoped inside `do ... end` so `BYTE_BLACK_RUNS` does not consume a top-level local slot.
local renderXtcPagePureLua
do
    local BYTE_BLACK_RUNS <const> = {}
    for b = 0, 254 do
        local runs = {}
        local inRun = false
        local runStart = 0
        for bitPos = 0, 7 do
            local mask = 128 >> bitPos
            local isBlack = ((b & mask) == 0)
            if isBlack and not inRun then
                inRun = true
                runStart = bitPos
            elseif not isBlack and inRun then
                insert(runs, runStart)
                insert(runs, bitPos - runStart)
                inRun = false
            end
        end
        if inRun then
            insert(runs, runStart)
            insert(runs, 8 - runStart)
        end
        BYTE_BLACK_RUNS[b] = runs
    end

    function renderXtcPagePureLua(pageNum, targetImage)
        if not bookFile then return end
        local targetOffset = textStartOffset + (pageNum - 1) * XTC_PAGE_BYTES
        bookFile:seek(targetOffset)
        local frame = bookFile:read(XTC_PAGE_BYTES)
        if not frame or #frame < XTC_PAGE_BYTES then return end

        gfx.pushContext(targetImage)
        gfx.clear(gfx.kColorWhite)
        gfx.setColor(gfx.kColorBlack)

        local pos = 1
        while pos <= XTC_PAGE_BYTES do
            local s, e = find(frame, "[^\255]+", pos)
            if not s then break end
            for idx = s, e do
                local b = byte(frame, idx)
                local y = floor((idx - 1) / XTC_ROW_BYTES)
                local baseX = ((idx - 1) % XTC_ROW_BYTES) * 8
                if b == 0 then
                    gfx.fillRect(baseX, y, 8, 1)
                else
                    local runs = BYTE_BLACK_RUNS[b]
                    for r = 1, #runs, 2 do
                        gfx.fillRect(baseX + runs[r], y, runs[r + 1], 1)
                    end
                end
            end
            pos = e + 1
        end
        gfx.popContext()
    end
end

local renderPageToBuffer, findPrevPageStartByte
do
local function isSceneBreakText(trimmed)
    if not trimmed or #trimmed == 0 then return false end
    if find(trimmed, "^%*%s*%*%s*%*$") then return true end
    if find(trimmed, "^%-%-%-+$") then return true end
    if find(trimmed, "^%_%_%_+$") then return true end
    if find(trimmed, "^\226\128\162%s*\226\128\162%s*\226\128\162$") then return true end
    return false
end

local function isHeadingText(trimmed)
    if not trimmed or #trimmed < 3 then return false end
    if isSceneBreakText(trimmed) then return false end
    return sub(trimmed, 1, 1) == "*" and sub(trimmed, -1) == "*"
end

-- Looks backward up to 8 bytes before `startByte` to determine whether the current
-- page begins a new paragraph (needed so mid-paragraph continuations do not re-indent).
local function isStartOfParagraph(startByte)
    if not bookFile or startByte <= 1 then return true end
    local lookback = min(8, startByte - 1)
    bookFile:seek(textStartOffset + (startByte - 1) - lookback)
    local prev = bookFile:read(lookback)
    if not prev then return false end
    -- Walk backward past spaces/tabs; only a true paragraph start if preceded by a newline
    for i = #prev, 1, -1 do
        local b = byte(prev, i)
        if b == 10 or b == 13 then
            return true
        elseif b ~= 32 and b ~= 9 then
            return false
        end
    end
    return (startByte - 1) <= lookback
end

-- Looks backward up to 160 bytes for the last non-empty line preceding `startByte`.
-- Ensures that when a `*Chapter Heading*` or scene break lands at the very bottom of
-- page N, the opening paragraph at the top of page N+1 still renders flush-left.
local function isStartAfterHeadingOrBreak(startByte)
    if not bookFile or startByte <= 1 then return false end
    local lookback = min(160, startByte - 1)
    bookFile:seek(textStartOffset + (startByte - 1) - lookback)
    local prev = bookFile:read(lookback)
    if not prev or #prev == 0 then return false end

    local endIdx = #prev
    while endIdx >= 1 do
        local b = byte(prev, endIdx)
        if b == 10 or b == 13 or b == 32 or b == 9 then
            endIdx = endIdx - 1
        else
            break
        end
    end
    if endIdx < 1 then return false end

    local startIdx = endIdx
    while startIdx >= 1 do
        local b = byte(prev, startIdx)
        if b == 10 or b == 13 then
            startIdx = startIdx + 1
            break
        end
        startIdx = startIdx - 1
    end
    if startIdx < 1 then startIdx = 1 end

    local prevLine = match(sub(prev, startIdx, endIdx), "^%s*(.-)%s*$")
    return isHeadingText(prevLine) or isSceneBreakText(prevLine) or (sub(prevLine, 1, 5) == "\6IMG:")
end

local function wrapCenteredHeadingLines(text, maxW, font)
    local f = font or readerBoldFont or readerFont
    local lines = {}
    local cur = ""
    local spaceW = f:getTextWidth(" ")
    local curW = 0
    for word in string.gmatch(text, "[^%s]+") do
        local ww = f:getTextWidth(word)
        if ww > maxW then
            if cur ~= "" then
                insert(lines, cur)
                cur = ""
                curW = 0
            end
            local chunks = ui.forceBreakLongWord(word, maxW, f)
            for ci = 1, #chunks - 1 do
                insert(lines, chunks[ci])
            end
            if #chunks > 0 then
                cur = chunks[#chunks]
                curW = f:getTextWidth(cur)
            end
        elseif cur == "" then
            cur = word
            curW = ww
        elseif curW + spaceW + ww <= maxW then
            cur = cur .. " " .. word
            curW = curW + spaceW + ww
        else
            insert(lines, cur)
            cur = word
            curW = ww
        end
    end
    if cur ~= "" then
        insert(lines, cur)
    end
    return lines
end

local function getFontForInlineStyle(isItalic, isBold)
    if isItalic then return readerItalicFont end
    if isBold then return readerBoldFont end
    return readerFont
end

-- Scans backward up to 512 bytes (stopping at the start of the active paragraph) so that
-- mid-paragraph page breaks preserve active italic/bold emphasis, blockquote left rules,
-- and list hanging indentation cleanly on the next page.
local function getInitialParagraphContext(startByte, isNewParagraph)
    if isNewParagraph or not bookFile or startByte <= 1 then
        return false, false, false, false
    end
    local lookback = min(512, startByte - 1)
    bookFile:seek(textStartOffset + (startByte - 1) - lookback)
    local prev = bookFile:read(lookback)
    if not prev or #prev == 0 then
        return false, false, false, false
    end

    local paraStart = 1
    for i = #prev, 1, -1 do
        local b = byte(prev, i)
        if b == 10 or b == 13 then
            paraStart = i + 1
            break
        end
    end
    while paraStart <= #prev and (byte(prev, paraStart) == 32 or byte(prev, paraStart) == 9) do
        paraStart = paraStart + 1
    end

    local inBq = (sub(prev, paraStart, paraStart + 1) == "> ")
    local inLi = (sub(prev, paraStart, paraStart + 3) == "\226\128\162 ")
    local inIt, inBd = false, false
    for i = paraStart, #prev do
        local b = byte(prev, i)
        if b == 2 then
            inIt = true
        elseif b == 3 then
            inIt = false
        elseif b == 4 then
            inBd = true
        elseif b == 5 then
            inBd = false
        end
    end
    return inIt, inBd, inBq, inLi
end

-- Splits a word containing inline style markers (`\2`/`\3` italic, `\4`/`\5` bold) into
-- measured `{ text, font, w }` segments. Returns `segments, totalW, nextIt, nextBd, cleanPlain, uniformFont`.
local function parseStyledWord(rawWord, initIt, initBd)
    local segments = {}
    local curIt, curBd = initIt, initBd
    local totalW = 0
    local cleanParts = {}
    local uniformFont = nil
    local hasMultipleStyles = false
    local pos = 1
    local len = #rawWord

    while pos <= len do
        local mPos = find(rawWord, "[\2-\5]", pos)
        local sliceEnd = mPos and (mPos - 1) or len
        if sliceEnd >= pos then
            local piece = sanitizeDisplayText(sub(rawWord, pos, sliceEnd))
            if #piece > 0 then
                local f = getFontForInlineStyle(curIt, curBd)
                local w = f:getTextWidth(piece)
                insert(segments, { text = piece, font = f, w = w })
                insert(cleanParts, piece)
                totalW = totalW + w
                if not uniformFont then
                    uniformFont = f
                elseif uniformFont ~= f then
                    hasMultipleStyles = true
                end
            end
        end
        if not mPos then break end
        local mb = byte(rawWord, mPos)
        if mb == 2 then
            curIt = true
        elseif mb == 3 then
            curIt = false
        elseif mb == 4 then
            curBd = true
        elseif mb == 5 then
            curBd = false
        end
        pos = mPos + 1
    end

    return segments, totalW, curIt, curBd, table.concat(cleanParts), (not hasMultipleStyles) and uniformFont or nil
end

local function drawStyledSegments(segments, x, y)
    local cx = x
    for i = 1, #segments do
        local seg = segments[i]
        seg.font:drawText(seg.text, cx, y)
        cx = cx + seg.w
    end
end

local function utf8CharEnd(s, pos)
    local b = byte(s, pos)
    if not b then return pos end
    local step = 1
    if b >= 240 then step = 4
    elseif b >= 224 then step = 3
    elseif b >= 192 then step = 2
    end
    return min(#s, pos + step - 1)
end

-- Force-splits an oversized token that exceeds a single line (or available width).
-- Prefers logical breaks (soft hyphen, dash/slash, English syllable) when they fill a
-- reasonable portion of `availW` or allow the tail to fit on the next line; otherwise
-- hyphenates cleanly on a UTF-8 character boundary so no word ever overflows the page edge.
-- Returns `segments, consumedBytes, endIt, endBd, visChars`.
local function splitOversizedWord(rawWord, availW, fullLineW, initIt, initBd)
    local rawLen = #rawWord
    local isUniform = (not find(rawWord, "[\2-\5]"))
    local baseFont = getFontForInlineStyle(initIt, initBd)

    if isUniform and availW > 0 then
        local leftHalf, rightHalf, splitRawEnd = tryHyphenateWord(rawWord, availW, baseFont, true)
        if leftHalf and rightHalf and splitRawEnd and splitRawEnd >= 1 and splitRawEnd < rawLen then
            local lw = baseFont:getTextWidth(leftHalf)
            local rw = baseFont:getTextWidth(rightHalf)
            if lw >= floor(availW * 0.35) or rw <= fullLineW then
                return { { text = leftHalf, font = baseFont, w = lw } }, splitRawEnd, initIt, initBd, #leftHalf
            end
        end
    end

    local curIt, curBd = initIt, initBd
    local pos = 1
    local visCount = 0
    local runs = {}
    local bestRawEnd = 0
    local bestIt, bestBd = initIt, initBd
    local bestRuns = nil
    local bestNeedsDash = true
    local bestVisCount = 0

    local function cloneRuns(src)
        local out = {}
        for ri = 1, #src do
            out[ri] = { text = src[ri].text, font = src[ri].font }
        end
        return out
    end

    local function measureRunsWithDash(rList, addDash)
        local total = 0
        local n = #rList
        for ri = 1, n do
            local seg = rList[ri]
            local txt = (addDash and ri == n) and (seg.text .. "-") or seg.text
            total = total + seg.font:getTextWidth(txt)
        end
        return total
    end

    while pos <= rawLen do
        local b = byte(rawWord, pos)
        if b == 2 then
            curIt = true
            pos = pos + 1
        elseif b == 3 then
            curIt = false
            pos = pos + 1
        elseif b == 4 then
            curBd = true
            pos = pos + 1
        elseif b == 5 then
            curBd = false
            pos = pos + 1
        elseif b == 1 or b == 6 then
            pos = pos + 1
        elseif b == 194 and byte(rawWord, pos + 1) == 173 then
            pos = pos + 2
        elseif b == 226 and byte(rawWord, pos + 1) == 128 and byte(rawWord, pos + 2) == 139 then
            pos = pos + 3
        else
            local cEnd = utf8CharEnd(rawWord, pos)
            local ch = sub(rawWord, pos, cEnd)
            if ch == "\194\160" or ch == "\226\128\137" or ch == "\226\128\175" then
                ch = " "
            end
            local f = getFontForInlineStyle(curIt, curBd)
            local lastRun = runs[#runs]
            if lastRun and lastRun.font == f then
                lastRun.text = lastRun.text .. ch
            else
                insert(runs, { text = ch, font = f })
            end
            visCount = visCount + 1

            local hasMoreVisible = (cEnd < rawLen) and (find(rawWord, "[^\1-\6]", cEnd + 1) ~= nil)
            local needsDash = hasMoreVisible and (ch ~= "-" and ch ~= "\226\128\148" and ch ~= "/")
            local candW = measureRunsWithDash(runs, needsDash)

            if candW <= availW or visCount == 1 then
                bestRawEnd = hasMoreVisible and cEnd or rawLen
                bestIt, bestBd = curIt, curBd
                bestRuns = cloneRuns(runs)
                bestNeedsDash = needsDash
                bestVisCount = visCount
                if candW > availW then
                    break
                end
            else
                break
            end
            pos = cEnd + 1
        end
    end

    while bestRawEnd < rawLen do
        if byte(rawWord, bestRawEnd + 1) == 194 and byte(rawWord, bestRawEnd + 2) == 173 then
            bestRawEnd = bestRawEnd + 2
        else
            break
        end
    end

    if not bestRuns or #bestRuns == 0 then
        local clean = sanitizeDisplayText(rawWord)
        return { { text = clean, font = baseFont, w = baseFont:getTextWidth(clean) } }, rawLen, curIt, curBd, 1
    end

    if bestNeedsDash and bestRawEnd < rawLen then
        local lastSeg = bestRuns[#bestRuns]
        lastSeg.text = lastSeg.text .. "-"
    end
    for ri = 1, #bestRuns do
        bestRuns[ri].w = bestRuns[ri].font:getTextWidth(bestRuns[ri].text)
    end
    return bestRuns, bestRawEnd, bestIt, bestBd, bestVisCount
end

-- Renders one page starting at `startByte` (1-based byte offset for reflowable, or
-- 1-based page number for XTC) into `targetImage` (400x224 `LCDBitmap`).
-- Returns page metadata `{ startByte, endByte, snippet, contentEndY, stitchH }`:
--   - `contentEndY`: Y pixel below the last drawn line (plus paragraph break if on cut).
--   - `stitchH`: `contentEndY - marginY`, used by `drawReader()` to stitch consecutive
--     pages seamlessly during smooth crank scrolling with no double-margin gap.
function renderPageToBuffer(startByte, targetImage, stopBeforeByte, lineLog)
    if isXTC then
        local pageNum = max(1, min(bookLength, floor(startByte)))
        if usingCBlitter and folio_c and folio_c.readXtcPage then
            folio_c.readXtcPage(pageNum, targetImage)
        else
            renderXtcPagePureLua(pageNum, targetImage)
        end

        if state.guideDots then
            gfx.pushContext(targetImage)
            gfx.setColor(gfx.kColorBlack)
            local dotY = 18
            while dotY < CONTENT_H - 8 do
                gfx.fillRect(2, dotY, 2, 2)
                gfx.fillRect(SCREEN_W - 4, dotY, 2, 2)
                dotY = dotY + 36
            end
            gfx.popContext()
        end

        local chap = getChapterTitleAtByte(pageNum)
        return {
            startByte   = pageNum,
            endByte     = pageNum,
            snippet     = chap and (chap .. " (p." .. pageNum .. ")") or ("Page " .. pageNum),
            contentEndY = CONTENT_H,
            stitchH     = CONTENT_H
        }
    end

    local doDraw = (targetImage ~= nil)
    if doDraw then
        gfx.pushContext(targetImage)
        gfx.clear(gfx.kColorWhite)
        gfx.setFont(readerFont)
        gfx.setColor(gfx.kColorBlack)
    end

    local meta = { startByte = startByte, endByte = startByte, snippet = "", contentEndY = CONTENT_H, stitchH = CONTENT_H }
    if not bookFile or startByte > bookLength then
        if doDraw then gfx.popContext() end
        return meta
    end

    local isNewParagraph = isStartOfParagraph(startByte)
    local suppressNextIndent = isNewParagraph and isStartAfterHeadingOrBreak(startByte)
    local inItalic, inBold, inBlockquote, inListItem = getInitialParagraphContext(startByte, isNewParagraph)
    local maxRead = 3600
    if stopBeforeByte and stopBeforeByte > startByte then
        maxRead = min(lineLog and 6400 or 3600, stopBeforeByte - startByte)
    end
    local rawChunk = readSafeChunk(startByte, maxRead)
    local maxH = lineLog and 1000000 or getReflowMaxH()
    local lastLineH = readerFont:getHeight()
    local maxLineW = SCREEN_W - (config.marginX * 2)

    local leftMargin = inBlockquote and (config.marginX + 14) or (inListItem and (config.marginX + 16) or config.marginX)
    local rightLimit = inBlockquote and (SCREEN_W - config.marginX - 6) or (SCREEN_W - config.marginX)
    local cursorX = leftMargin
    local cursorY = config.marginY
    local bqBarDrawnY = -1
    local bytePos = 1
    local chunkLen = #rawChunk
    local lineStartPos = nil
    local blockStartPos = nil
    local consecutiveBlankLines = 0
    local prevWasBlock = false

    local function ensureBlockquoteRule(y)
        if doDraw and inBlockquote and bqBarDrawnY ~= y then
            gfx.fillRect(config.marginX + 5, y + 2, 2, max(4, lineHeight - 2))
            bqBarDrawnY = y
        end
    end

    while bytePos <= chunkLen and (cursorY + lastLineH <= maxH) do
        local nlStart, nlEnd = find(rawChunk, "^[ \t]*\r?\n", bytePos)
        if not nlStart then
            nlStart, nlEnd = find(rawChunk, "^[ \t]*\r", bytePos)
        end
        if nlStart then
            local nlBytePos = bytePos
            bytePos = nlEnd + 1
            if cursorX > leftMargin then
                if lineLog and lineStartPos then
                    insert(lineLog, { startByte = startByte + lineStartPos - 1, height = lineHeight })
                    lineStartPos = nil
                end
                cursorY = cursorY + lineHeight
                prevWasBlock = inBlockquote or inListItem
                consecutiveBlankLines = 0
            else
                consecutiveBlankLines = consecutiveBlankLines + 1
                -- Keep prose paragraphs on a strict baseline grid (first-line indent marks
                -- new paragraphs so pages never lose their bottom line mid-sentence). Only
                -- add a vertical gap after unindented blocks or explicit extra blank lines.
                if cursorY > config.marginY and not suppressNextIndent and (prevWasBlock or consecutiveBlankLines >= 2) then
                    local gapH = floor(lineHeight * 0.35)
                    if lineLog then
                        insert(lineLog, { startByte = startByte + nlBytePos - 1, height = gapH, isBlank = true })
                    end
                    cursorY = cursorY + gapH
                    prevWasBlock = false
                end
            end
            inItalic = false
            inBold = false
            inBlockquote = false
            inListItem = false
            blockStartPos = nil
            leftMargin = config.marginX
            rightLimit = SCREEN_W - config.marginX
            cursorX = leftMargin
            isNewParagraph = true
        else
            local spStart, spEnd = find(rawChunk, "^[ \t]+", bytePos)
            if spStart then bytePos = spEnd + 1 end
            if bytePos > chunkLen then break end

            -- Editorial typography check at paragraph start: scene breaks, centered headings, blockquotes, lists
            local handledBlock = false
            if isNewParagraph and cursorX == leftMargin then
                local _, lineEnd, rawLine = find(rawChunk, "^([^\r\n]+)", bytePos)
                if rawLine then
                    local trimmed = match(rawLine, "^%s*(.-)%s*$")
                    if isSceneBreakText(trimmed) then
                        if doDraw then
                            local cx = floor(SCREEN_W / 2)
                            local midY = cursorY + floor(lineHeight * 0.5)
                            gfx.fillCircleAtPoint(cx - 18, midY, 2)
                            gfx.fillCircleAtPoint(cx, midY, 2)
                            gfx.fillCircleAtPoint(cx + 18, midY, 2)
                        elseif lineLog then
                            insert(lineLog, { startByte = startByte + bytePos - 1, height = lineHeight })
                        end
                        cursorY = cursorY + lineHeight
                        cursorX = config.marginX
                        bytePos = lineEnd + 1
                        local _, afterNl = find(rawChunk, "^\r?\n", bytePos)
                        if afterNl then bytePos = afterNl + 1 end
                        isNewParagraph = true
                        suppressNextIndent = true
                        handledBlock = true
                    elseif isHeadingText(trimmed) then
                        local headingBody = match(sanitizeDisplayText(sub(trimmed, 2, -2)), "^%s*(.-)%s*$")
                        local hFont = readerBoldFont or readerFont
                        local hLines = wrapCenteredHeadingLines(headingBody, maxLineW, hFont)
                        if #hLines > 0 then
                            local topPad = (cursorY > config.marginY) and floor(lineHeight * 0.25) or 0
                            local ruleSpace = 8
                            local neededH = topPad + (#hLines * lineHeight) + ruleSpace
                            if cursorY > config.marginY and (cursorY + neededH > maxH) then
                                break
                            end
                            if lineLog then
                                insert(lineLog, {
                                    startByte = startByte + bytePos - 1,
                                    height = (#hLines * lineHeight) + ruleSpace,
                                    topPad = floor(lineHeight * 0.25)
                                })
                            end
                            cursorY = cursorY + topPad
                            local maxDrawnW = 0
                            for hi = 1, #hLines do
                                if cursorY + lastLineH > maxH then break end
                                local hl = hLines[hi]
                                if doDraw then
                                    local hw = hFont:getTextWidth(hl)
                                    if hw > maxDrawnW then maxDrawnW = hw end
                                    hFont:drawText(hl, floor((SCREEN_W - hw) / 2), cursorY)
                                end
                                cursorY = cursorY + lineHeight
                            end
                            if doDraw then
                                local ruleW = min(140, max(48, floor(maxDrawnW * 0.65)))
                                local ruleX = floor((SCREEN_W - ruleW) / 2)
                                local ruleY = cursorY + 2
                                if ruleY < maxH then
                                    gfx.fillRect(ruleX, ruleY, ruleW, 1)
                                end
                            end
                            cursorY = cursorY + ruleSpace
                            if doDraw and #meta.snippet < 36 then
                                meta.snippet = meta.snippet .. (#meta.snippet > 0 and " " or "") .. headingBody
                            end
                            cursorX = config.marginX
                            bytePos = lineEnd + 1
                            local _, afterNl = find(rawChunk, "^\r?\n", bytePos)
                            if afterNl then bytePos = afterNl + 1 end
                            isNewParagraph = true
                            suppressNextIndent = true
                            handledBlock = true
                        end
                    elseif sub(trimmed, 1, 5) == "\6IMG:" then
                        local imgIdStr, imgAlt = match(trimmed, "^\6IMG:(%d+)|?(.*)$")
                        local imgId = tonumber(imgIdStr)
                        local img = imgId and bookImages[imgId] or nil
                        if img and img.w and img.h and img.w > 0 and img.h > 0 and img.b and #img.b > 0 then
                            local topPad = (cursorY > config.marginY) and 6 or 0
                            local botPad = 6
                            if cursorY > config.marginY and (cursorY + topPad + img.h > maxH) then
                                break
                            end
                            if lineLog then
                                insert(lineLog, {
                                    startByte = startByte + bytePos - 1,
                                    height = img.h + botPad,
                                    topPad = 6
                                })
                            end
                            cursorY = cursorY + topPad
                            if doDraw then
                                local drawX = floor((SCREEN_W - img.w) / 2)
                                local blitted = false
                                if targetImage and folio_c and folio_c.blitPdbImage then
                                    blitted = folio_c.blitPdbImage(img.b, img.w, img.h, targetImage, drawX, cursorY)
                                end
                                if not blitted then
                                    gfx.drawRect(drawX, cursorY, img.w, img.h)
                                    local label = (imgAlt and #imgAlt > 0) and sanitizeDisplayText(imgAlt) or "[Image]"
                                    gfx.drawTextInRect(label, drawX + 6, cursorY + max(4, floor((img.h - lineHeight) / 2)), max(20, img.w - 12), lineHeight, nil, "...", kTextAlignment.center)
                                end
                                if #meta.snippet < 36 then
                                    local sn = (imgAlt and #imgAlt > 0) and sanitizeDisplayText(imgAlt) or "[Image]"
                                    meta.snippet = meta.snippet .. (#meta.snippet > 0 and " " or "") .. sn
                                end
                            end
                            cursorY = cursorY + img.h + botPad
                            cursorX = config.marginX
                            bytePos = lineEnd + 1
                            local _, afterNl = find(rawChunk, "^\r?\n", bytePos)
                            if afterNl then bytePos = afterNl + 1 end
                            isNewParagraph = true
                            suppressNextIndent = true
                            handledBlock = true
                        elseif imgAlt and #imgAlt > 0 then
                            local cap = "[" .. sanitizeDisplayText(imgAlt) .. "]"
                            local capFont = readerItalicFont or readerFont
                            local capLines = wrapCenteredHeadingLines(cap, maxLineW, capFont)
                            if #capLines > 0 then
                                local neededH = #capLines * lineHeight
                                if cursorY > config.marginY and (cursorY + neededH > maxH) then
                                    break
                                end
                                if lineLog then
                                    insert(lineLog, { startByte = startByte + bytePos - 1, height = neededH })
                                end
                                for ci = 1, #capLines do
                                    if cursorY + lastLineH > maxH then break end
                                    if doDraw then
                                        local cw = capFont:getTextWidth(capLines[ci])
                                        capFont:drawText(capLines[ci], floor((SCREEN_W - cw) / 2), cursorY)
                                    end
                                    cursorY = cursorY + lineHeight
                                end
                            end
                            cursorX = config.marginX
                            bytePos = lineEnd + 1
                            local _, afterNl = find(rawChunk, "^\r?\n", bytePos)
                            if afterNl then bytePos = afterNl + 1 end
                            isNewParagraph = true
                            suppressNextIndent = true
                            handledBlock = true
                        else
                            bytePos = lineEnd + 1
                            local _, afterNl = find(rawChunk, "^\r?\n", bytePos)
                            if afterNl then bytePos = afterNl + 1 end
                            isNewParagraph = true
                            handledBlock = true
                        end
                    elseif sub(rawChunk, bytePos, bytePos + 1) == "> " then
                        if lineLog then blockStartPos = bytePos end
                        bytePos = bytePos + 2
                        inBlockquote = true
                        inListItem = false
                        leftMargin = config.marginX + 14
                        rightLimit = SCREEN_W - config.marginX - 6
                        cursorX = leftMargin
                        suppressNextIndent = true
                    elseif sub(rawChunk, bytePos, bytePos + 3) == "\226\128\162 " then
                        if lineLog then blockStartPos = bytePos end
                        bytePos = bytePos + 4
                        inListItem = true
                        inBlockquote = false
                        leftMargin = config.marginX + 16
                        rightLimit = SCREEN_W - config.marginX
                        if doDraw then
                            readerFont:drawText("\226\128\162", config.marginX + 3, cursorY)
                        end
                        cursorX = leftMargin
                        suppressNextIndent = true
                    end
                end
            end

            if not handledBlock then
                local wStart, wEnd, rawWord = find(rawChunk, "^([^ \t\r\n]+)", bytePos)
                if not wStart then break end

                local lineHasDrawn = (cursorX > leftMargin)
                if isNewParagraph then
                    if not suppressNextIndent and not inBlockquote and not inListItem and sub(rawWord, 1, 1) ~= "*" then
                        cursorX = leftMargin + config.paraIndent
                    end
                    suppressNextIndent = false
                    isNewParagraph = false
                end

                local isPlain = (not inItalic) and (not inBold) and (not find(rawWord, "[\2-\5]"))
                local segments, wordW, nextIt, nextBd, cleanWord, uniformFont

                if isPlain then
                    cleanWord = sanitizeDisplayText(rawWord)
                    wordW = readerFont:getTextWidth(cleanWord)
                    nextIt, nextBd = false, false
                    uniformFont = readerFont
                else
                    segments, wordW, nextIt, nextBd, cleanWord, uniformFont = parseStyledWord(rawWord, inItalic, inBold)
                end

                if #cleanWord == 0 then
                    inItalic = nextIt
                    inBold = nextBd
                    bytePos = wEnd + 1
                else
                    if doDraw and #meta.snippet < 36 then
                        meta.snippet = meta.snippet .. (#meta.snippet > 0 and " " or "") .. cleanWord
                    end

                    local activeSpaceW = getFontForInlineStyle(nextIt, nextBd):getTextWidth(" ")
                    consecutiveBlankLines = 0
                    prevWasBlock = false

                    if cursorX + wordW <= rightLimit then
                        if lineLog and not lineStartPos then
                            lineStartPos = blockStartPos or wStart
                            blockStartPos = nil
                        end
                        if doDraw then
                            ensureBlockquoteRule(cursorY)
                            if isPlain then
                                readerFont:drawText(cleanWord, cursorX, cursorY)
                            else
                                drawStyledSegments(segments, cursorX, cursorY)
                            end
                        end
                        cursorX = cursorX + wordW + activeSpaceW
                        inItalic = nextIt
                        inBold = nextBd
                        bytePos = wEnd + 1
                    else
                        local fullLineW = rightLimit - leftMargin
                        local availW = rightLimit - cursorX
                        -- Only hyphenate normal words when a second line fits on this page
                        local canFitSecondLine = (cursorY + lineHeight + lastLineH <= maxH)

                        if wordW > fullLineW then
                            -- Oversized word wider than a single full line: must hyphenate/wrap cleanly
                            if lineHasDrawn and (not canFitSecondLine or availW < floor(fullLineW * 0.25)) then
                                if lineLog and lineStartPos then
                                    insert(lineLog, { startByte = startByte + lineStartPos - 1, height = lineHeight })
                                    lineStartPos = nil
                                end
                                cursorY = cursorY + lineHeight
                                cursorX = leftMargin
                                if cursorY + lastLineH > maxH then
                                    break
                                end
                            else
                                local splitSegs, consumedBytes, splitIt, splitBd, splitVis =
                                    splitOversizedWord(rawWord, availW, fullLineW, inItalic, inBold)
                                if lineHasDrawn and splitVis < 2 and consumedBytes < #rawWord then
                                    if lineLog and lineStartPos then
                                        insert(lineLog, { startByte = startByte + lineStartPos - 1, height = lineHeight })
                                        lineStartPos = nil
                                    end
                                    cursorY = cursorY + lineHeight
                                    cursorX = leftMargin
                                    if cursorY + lastLineH > maxH then
                                        break
                                    end
                                else
                                    if lineLog then
                                        local lStart = lineStartPos or blockStartPos or wStart
                                        insert(lineLog, { startByte = startByte + lStart - 1, height = lineHeight })
                                        lineStartPos = nil
                                        blockStartPos = nil
                                    end
                                    if doDraw then
                                        ensureBlockquoteRule(cursorY)
                                        drawStyledSegments(splitSegs, cursorX, cursorY)
                                    end
                                    cursorY = cursorY + lineHeight
                                    cursorX = leftMargin
                                    inItalic = splitIt
                                    inBold = splitBd
                                    if consumedBytes >= #rawWord then
                                        bytePos = wEnd + 1
                                    else
                                        bytePos = wStart + consumedBytes
                                    end
                                end
                            end
                        else
                            local leftHalf, rightHalf = nil, nil
                            if canFitSecondLine and uniformFont then
                                leftHalf, rightHalf = tryHyphenateWord(rawWord, availW, uniformFont)
                            end

                            if leftHalf and rightHalf then
                                if lineLog then
                                    local lStart = lineStartPos or blockStartPos or wStart
                                    insert(lineLog, { startByte = startByte + lStart - 1, height = lineHeight })
                                    lineStartPos = wStart
                                    blockStartPos = nil
                                end
                                if doDraw then
                                    ensureBlockquoteRule(cursorY)
                                    uniformFont:drawText(leftHalf, cursorX, cursorY)
                                end
                                cursorY = cursorY + lineHeight
                                cursorX = leftMargin
                                local rightW = uniformFont:getTextWidth(rightHalf)
                                if doDraw then
                                    ensureBlockquoteRule(cursorY)
                                    uniformFont:drawText(rightHalf, cursorX, cursorY)
                                end
                                cursorX = cursorX + rightW + activeSpaceW
                                inItalic = nextIt
                                inBold = nextBd
                                bytePos = wEnd + 1
                            elseif not lineHasDrawn then
                                -- Word fits on an unindented line (dropped paraIndent on first line)
                                cursorX = leftMargin
                                if lineLog and not lineStartPos then
                                    lineStartPos = blockStartPos or wStart
                                    blockStartPos = nil
                                end
                                if doDraw then
                                    ensureBlockquoteRule(cursorY)
                                    if isPlain then
                                        readerFont:drawText(cleanWord, cursorX, cursorY)
                                    else
                                        drawStyledSegments(segments, cursorX, cursorY)
                                    end
                                end
                                cursorX = cursorX + wordW + activeSpaceW
                                inItalic = nextIt
                                inBold = nextBd
                                bytePos = wEnd + 1
                            else
                                if lineLog and lineStartPos then
                                    insert(lineLog, { startByte = startByte + lineStartPos - 1, height = lineHeight })
                                    lineStartPos = nil
                                end
                                cursorY = cursorY + lineHeight
                                cursorX = leftMargin
                                if cursorY + lastLineH <= maxH then
                                    if lineLog then
                                        lineStartPos = blockStartPos or wStart
                                        blockStartPos = nil
                                    end
                                    if doDraw then
                                        ensureBlockquoteRule(cursorY)
                                        if isPlain then
                                            readerFont:drawText(cleanWord, cursorX, cursorY)
                                        else
                                            drawStyledSegments(segments, cursorX, cursorY)
                                        end
                                    end
                                    cursorX = cursorX + wordW + activeSpaceW
                                    inItalic = nextIt
                                    inBold = nextBd
                                    bytePos = wEnd + 1
                                else
                                    break
                                end
                            end
                        end
                    end
                end
            end
        end
    end

    if lineLog and lineStartPos then
        insert(lineLog, { startByte = startByte + lineStartPos - 1, height = lineHeight })
    end

    local contentEndY = (cursorX > leftMargin) and (cursorY + lineHeight) or cursorY
    if contentEndY <= config.marginY then
        contentEndY = config.marginY + lineHeight
    elseif cursorX == leftMargin and bytePos <= chunkLen and find(rawChunk, "^\r?\n\r?\n", bytePos) then
        -- Preserve explicit double-blank-line spacing when it sits right on the page cut
        contentEndY = contentEndY + floor(lineHeight * 0.35)
    end
    contentEndY = min(CONTENT_H, contentEndY)
    meta.contentEndY = contentEndY
    meta.stitchH = max(lineHeight, contentEndY - config.marginY)
    local consumed = (bytePos > 1) and (bytePos - 2) or 1
    meta.endByte = min(bookLength, startByte + consumed)
    if stopBeforeByte and stopBeforeByte > startByte and meta.endByte < stopBeforeByte - 1 then
        if bytePos > chunkLen or not find(rawChunk, "%S", bytePos) then
            meta.endByte = min(bookLength, stopBeforeByte - 1)
        end
    end

    if doDraw and state.guideDots then
        local dotY = config.marginY + floor(lineHeight * 0.5)
        while dotY < maxH do
            gfx.fillRect(2, dotY, 2, 2)
            gfx.fillRect(SCREEN_W - 4, dotY, 2, 2)
            dotY = dotY + (lineHeight * 2)
        end
    end

    if doDraw then gfx.popContext() end
    return meta
end

local function hasVisibleBytes(fromByte, toByte)
    if not bookFile or fromByte > toByte then return false end
    local chunk = readSafeChunk(fromByte, toByte - fromByte + 1)
    return find(chunk, "%S") ~= nil
end

local function findAnchorBefore(targetByte, lookback)
    local rawStart = max(1, targetByte - lookback)
    if rawStart <= 1 then return 1 end
    local scanLen = min(600, rawStart - 1)
    local scanStart = rawStart - scanLen
    local probe = readSafeChunk(scanStart, scanLen)
    for i = #probe, 1, -1 do
        local b = byte(probe, i)
        if b == 10 or b == 13 then
            return scanStart + i
        end
    end
    return (scanStart <= 1) and 1 or alignToWordBoundary(rawStart)
end

-- Exact backward reflow solver used when stepping backward before the first cached `pageLUT`
-- entry (e.g. immediately after a chapter, bookmark, or Fast Skim jump). Collects visual lines
-- from a paragraph-aligned anchor up to `targetByte`, packs backward by exact pixel height,
-- and verifies with a 1-page dry-run that zero visible bytes are lost before `targetByte`.
function findPrevPageStartByte(targetByte)
    if targetByte <= 1 then return nil end
    local lastLineH = readerFont:getHeight()
    local availH = max(lastLineH, getReflowMaxH() - config.marginY)
    local lineLog = {}
    local lookbacks = { 1400, 2800, 5200 }

    for li = 1, #lookbacks do
        local anchor = findAnchorBefore(targetByte, lookbacks[li])
        lineLog = {}
        renderPageToBuffer(anchor, nil, targetByte, lineLog)
        local totalH = 0
        for i = 1, #lineLog do
            totalH = totalH + lineLog[i].height + ((i > 1) and (lineLog[i].topPad or 0) or 0)
        end
        if anchor <= 1 or totalH > availH + lineHeight then
            break
        end
    end

    if #lineLog == 0 then
        return 1
    end

    local lastContentIdx = #lineLog
    while lastContentIdx > 1 and lineLog[lastContentIdx].isBlank do
        lastContentIdx = lastContentIdx - 1
    end

    local usedH = 0
    local bestIdx = lastContentIdx
    for idx = lastContentIdx, 1, -1 do
        local ln = lineLog[idx]
        local effH = (idx == lastContentIdx and not ln.isBlank and ln.height == lineHeight) and lastLineH or ln.height
        if usedH + effH <= availH then
            if not ln.isBlank then
                bestIdx = idx
            end
            usedH = usedH + effH + (ln.topPad or 0)
        else
            break
        end
    end

    -- Verify 1-page dry run reaches targetByte without dropping trailing visible text
    for _ = 1, 3 do
        local candStart = lineLog[bestIdx].startByte
        local check = renderPageToBuffer(candStart, nil, targetByte)
        if check.endByte >= targetByte - 1 or not hasVisibleBytes(check.endByte + 1, targetByte - 1) then
            break
        end
        local nextIdx = bestIdx + 1
        while nextIdx <= lastContentIdx and lineLog[nextIdx].isBlank do
            nextIdx = nextIdx + 1
        end
        if nextIdx <= lastContentIdx then
            bestIdx = nextIdx
        else
            break
        end
    end

    return max(1, min(targetByte - 1, lineLog[bestIdx].startByte))
end
end

-- Resolves the start address of the page immediately preceding `currPageMeta`:
-- uses exact `pageLUT` history when available, or runs exact dry-run backward reflow
-- (`findPrevPageStartByte`) after a mid-book chapter, bookmark, or skim jump.
local function getPrevPageTargetByte()
    if isXTC then
        return max(1, currPageMeta.startByte - 1)
    end
    if currentPageIdx > 1 and pageLUT[currentPageIdx - 1] then
        return pageLUT[currentPageIdx - 1]
    end
    if currPageMeta.startByte > 1 then
        return findPrevPageStartByte(currPageMeta.startByte)
    end
    return nil
end

-- Executes deferred off-screen rendering for `pageBuffers.next` and/or `pageBuffers.prev`.
-- Normally runs on an idle `pd.update()` frame *after* the visible page has already drawn,
-- keeping page-turn latency near-zero; called synchronously if the user scrolls/flips faster.
executePendingPreRender = function()
    if not pendingPreRender then return end
    if pendingPreRender == "next" or pendingPreRender == "both" then
        if currPageMeta.endByte < bookLength then
            local nextStart = currPageMeta.endByte + 1
            local nextStop = (not isXTC and pageLUT[currentPageIdx + 2] and pageLUT[currentPageIdx + 2] > nextStart)
                and pageLUT[currentPageIdx + 2] or nil
            nextPageMeta = renderPageToBuffer(nextStart, pageBuffers.next, nextStop)
        end
    end
    if pendingPreRender == "prev" or pendingPreRender == "both" then
        local prevByte = getPrevPageTargetByte()
        if prevByte then
            local prevStop = (not isXTC) and currPageMeta.startByte or nil
            prevPageMeta = renderPageToBuffer(prevByte, pageBuffers.prev, prevStop)
        end
    end
    pendingPreRender = nil
end

-- Cold-renders `curr` at `targetStartByte` and queues `prev`/`next` for background pre-render.
rebuildPageCache = function(targetStartByte)
    targetStartByte = max(1, min(bookLength, floor(targetStartByte)))
    if isXTC then
        currentPageIdx = targetStartByte
    end
    currPageMeta = renderPageToBuffer(targetStartByte, pageBuffers.curr)
    pendingPreRender = "both"
    scrollY = 0
    snapTween(anim.bookmarkH, isByteBookmarked(currPageMeta.startByte, currPageMeta.endByte) and 24 or 0)
    pageEnteredMs = pd.getCurrentTimeMilliseconds()
    markStateDirty()
    wakeDisplay()
end

----------------------------------------------------------------------
-- 8. O(1) BITMAP PAGE TURNS & GAPLESS 224px CRANK SCROLLING
----------------------------------------------------------------------
-- Rotates the 3 bitmap buffers forward (`prev <- curr <- next <- oldPrev`) in O(1).
-- When `keepScrollRemainder` is true (smooth crank scrolling across a page seam),
-- shifts `scrollY` by `stepH` (`stitchH`) so the transition is pixel-continuous.
local function nextPage(keepScrollRemainder)
    if currPageMeta.endByte >= bookLength then
        scrollY = 0
        if not keepScrollRemainder and scene == SCENE_READER and activeModal == MODAL_NONE and currentBook and ui.openBookEndModal then
            ui.openBookEndModal()
        end
        return
    end
    if ui.bookEnd then ui.bookEnd.endPullAccum = 0 end
    wakeDisplay()

    if pendingPreRender == "next" or pendingPreRender == "both" then
        executePendingPreRender()
    end

    local advancedUnits = isXTC and 1 or max(1, nextPageMeta.startByte - currPageMeta.startByte)
    recordReadingPace(advancedUnits)
    battery.recordPageTurn()
    pageEnteredMs = pd.getCurrentTimeMilliseconds()

    if isXTC then
        currentPageIdx = currPageMeta.endByte + 1
    else
        currentPageIdx = currentPageIdx + 1
        pageLUT[currentPageIdx] = nextPageMeta.startByte
    end

    local oldPrev = pageBuffers.prev
    pageBuffers.prev = pageBuffers.curr
    pageBuffers.curr = pageBuffers.next
    pageBuffers.next = oldPrev

    local stepH = currPageMeta.stitchH or CONTENT_H
    prevPageMeta = currPageMeta
    currPageMeta = nextPageMeta

    scrollY = keepScrollRemainder and (scrollY + stepH) or 0
    snapTween(anim.bookmarkH, isByteBookmarked(currPageMeta.startByte, currPageMeta.endByte) and 24 or 0)
    pendingPreRender = "next"

    if scrollY ~= 0 then
        executePendingPreRender()
    end
    markStateDirty()
end

local function prevPage(keepScrollRemainder)
    if ui.bookEnd then ui.bookEnd.endPullAccum = 0 end
    if currPageMeta.startByte <= 1 then
        scrollY = 0
        return
    end
    wakeDisplay()

    if not keepScrollRemainder and scrollY < -10 then
        scrollY = 0
        return
    end

    if pendingPreRender == "prev" or pendingPreRender == "both" then
        executePendingPreRender()
    end

    battery.recordPageTurn()
    pageEnteredMs = pd.getCurrentTimeMilliseconds()

    if isXTC then
        currentPageIdx = max(1, currPageMeta.startByte - 1)
    elseif currentPageIdx > 1 then
        currentPageIdx = currentPageIdx - 1
    else
        if #pageLUT == 0 or pageLUT[1] ~= currPageMeta.startByte then
            pageLUT = { currPageMeta.startByte }
        end
        insert(pageLUT, 1, prevPageMeta.startByte)
        currentPageIdx = 1
    end

    local oldNext = pageBuffers.next
    pageBuffers.next = pageBuffers.curr
    pageBuffers.curr = pageBuffers.prev
    pageBuffers.prev = oldNext

    local stepH = prevPageMeta.stitchH or CONTENT_H
    nextPageMeta = currPageMeta
    currPageMeta = prevPageMeta

    scrollY = keepScrollRemainder and (scrollY - stepH) or 0
    snapTween(anim.bookmarkH, isByteBookmarked(currPageMeta.startByte, currPageMeta.endByte) and 24 or 0)
    pendingPreRender = "prev"

    if scrollY ~= 0 then
        executePendingPreRender()
    end
    markStateDirty()
end

local function toggleCurrentPageBookmark()
    if not currentBook then return end
    local bms = state.books[currentBook.title].bookmarks
    local found, idx = isByteBookmarked(currPageMeta.startByte, currPageMeta.endByte)

    if found then
        remove(bms, idx)
        startTween(anim.bookmarkH, 24, 0, 150)
    else
        local pct = floor((currPageMeta.startByte / max(1, bookLength)) * 100)
        insert(bms, {
            byte = currPageMeta.startByte,
            pct = pct,
            snippet = currPageMeta.snippet ~= "" and currPageMeta.snippet or ("Page at " .. pct .. "%")
        })
        table.sort(bms, function(a, b) return a.byte < b.byte end)
        startTween(anim.bookmarkH, 0, 24, 155)
    end
    flushStateToDisk()
    wakeDisplay()
end

----------------------------------------------------------------------
-- 9. MEMORY-SAFE PDB HEADER PARSER & LIBRARY MANAGEMENT
----------------------------------------------------------------------
-- Streams a `.pdb` header in 64 KB chunks (up to 8 MB) to find `\n---PDB---\n`
-- while extracting only `"chapters":[...]` and optional `"notes":[...]` JSON arrays
-- via a bracket-depth + string-escape scanner. Keeping large optional metadata (e.g.
-- glossaries) out of `json.decode` prevents OOM spikes on Playdate's 16 MB heap.
-- Uses a 16-byte `prevTail` overlap so the separator is found even if split across chunks.
local function parsePdbChaptersOnly(file)
    local extractedChapters = {}
    local extractedNotes = {}
    local extractedImages = {}
    local sepPos = nil
    local chunks = {}
    local prevTail = ""
    local totalRead = 0
    local chaptersJson = nil
    local notesJson = nil
    local imagesJson = nil

    local function extractJsonArray(probe, keyPattern)
        local kStart = find(probe, keyPattern)
        if not kStart then return nil end
        local bracketStart = find(probe, '%[', kStart)
        if not bracketStart then return nil end
        local depth = 0
        local inStr = false
        local pos = bracketStart
        local len = #probe
        while pos <= len do
            local hit = find(probe, inStr and '[\\"]' or '["%[%]]', pos)
            if not hit then return nil end
            local b = byte(probe, hit)
            if inStr then
                if b == 92 then -- '\': skip escaped next byte
                    pos = hit + 2
                else -- '"': closing quote
                    inStr = false
                    pos = hit + 1
                end
            else
                if b == 34 then -- '"': opening quote
                    inStr = true
                elseif b == 91 then -- '['
                    depth = depth + 1
                elseif b == 93 then -- ']'
                    depth = depth - 1
                    if depth == 0 then
                        return sub(probe, bracketStart, hit)
                    end
                end
                pos = hit + 1
            end
        end
        return nil
    end

    file:seek(0)
    while totalRead < 8 * 1024 * 1024 do
        local c = file:read(64 * 1024)
        if not c or #c == 0 then break end
        local chunkStart = totalRead + 1
        totalRead = totalRead + #c

        local scanStr = (#prevTail > 0) and (prevTail .. c) or c
        local s = find(scanStr, "\n%-%-%-PDB%-%-%-\n")
        if s then
            sepPos = (chunkStart - #prevTail) + s - 1
        end

        if totalRead <= 1024 * 1024 then
            if sepPos then
                local keepLen = sepPos - (chunkStart - 1)
                if keepLen > 0 then
                    insert(chunks, sub(c, 1, keepLen))
                end
            else
                insert(chunks, c)
            end
        elseif chunks and #chunks > 0 then
            chunks = {}
        end

        if sepPos then break end
        prevTail = sub(c, -16)
    end

    local coverJson = nil
    if chunks and #chunks > 0 then
        local probe = table.concat(chunks)
        chunks = nil
        chaptersJson = extractJsonArray(probe, '"chapters"%s*:%s*%[')
        notesJson = extractJsonArray(probe, '"notes"%s*:%s*%[')
        imagesJson = extractJsonArray(probe, '"images"%s*:%s*%[')
        local cs, ce = find(probe, '"cover"%s*:%s*{')
        if cs and ce then
            local closeBrace = find(probe, "}", ce, true)
            if closeBrace then
                coverJson = sub(probe, ce, closeBrace)
            end
        end
        probe = nil
    else
        chunks = nil
    end
    collectgarbage("collect")

    if chaptersJson then
        local ok, parsed = pcall(json.decode, chaptersJson)
        if ok and type(parsed) == "table" then
            extractedChapters = parsed
        end
        chaptersJson = nil
        collectgarbage("collect")
    end

    if notesJson then
        local ok, parsed = pcall(json.decode, notesJson)
        if ok and type(parsed) == "table" then
            for i = 1, #parsed do
                local n = parsed[i]
                if type(n) == "table" and type(n.text) == "string" and #n.text > 0 then
                    insert(extractedNotes, {
                        pos = max(1, tonumber(n.pos) or 1),
                        mark = (type(n.mark) == "string" and #n.mark > 0) and n.mark or "*",
                        text = n.text
                    })
                end
            end
            table.sort(extractedNotes, function(a, b) return a.pos < b.pos end)
        end
        notesJson = nil
        collectgarbage("collect")
    end

    if imagesJson then
        local ok, parsed = pcall(json.decode, imagesJson)
        if ok and type(parsed) == "table" then
            for i = 1, #parsed do
                local im = parsed[i]
                if type(im) == "table" and tonumber(im.w) and tonumber(im.h) and type(im.b) == "string" then
                    extractedImages[i] = {
                        w = max(0, floor(tonumber(im.w) or 0)),
                        h = max(0, floor(tonumber(im.h) or 0)),
                        b = im.b
                    }
                else
                    extractedImages[i] = { w = 0, h = 0, b = "" }
                end
            end
        end
        imagesJson = nil
        collectgarbage("collect")
    end

    local extractedCover = nil
    if coverJson then
        local ok, parsed = pcall(json.decode, coverJson)
        if ok and type(parsed) == "table" and tonumber(parsed.w) and tonumber(parsed.h) and type(parsed.b) == "string" and #parsed.b > 0 then
            extractedCover = {
                w = floor(tonumber(parsed.w)),
                h = floor(tonumber(parsed.h)),
                b = parsed.b
            }
        end
        coverJson = nil
    end

    return extractedChapters, sepPos and (sepPos + 10) or 0, extractedNotes, extractedImages, extractedCover
end

local function syncLibrarySelection(animate)
    local lib = ui and ui.lib
    local rows = (lib and lib.rows) or {}
    local total = #rows
    if total == 0 then
        selectedBookIdx = 1
        libScrollTop = 1
        if lib then
            lib.scrollTop = 1
        end
        snapTween(anim.libSelY, 26)
        return
    end
    local prevScroll = libScrollTop
    selectedBookIdx = max(1, min(selectedBookIdx, total))
    if lib then
        if lib.tab == "shelves" and lib.drill then
            lib.drillSel = selectedBookIdx
        else
            lib.selByTab[lib.tab] = selectedBookIdx
        end
    end
    local hasStrip = (lib and lib.sortToast ~= nil)
        or (lib and lib.tab == "shelves" and lib.drill ~= nil)
        or (ui and ui.libFilter ~= nil and #ui.libFilter > 0 and (lib == nil or lib.tab ~= "stores"))
    local visCount = hasStrip and 4 or 5
    local listTop = hasStrip and 43 or 26
    local rowPitch = hasStrip and 42 or 37

    if selectedBookIdx < libScrollTop then
        libScrollTop = selectedBookIdx
    elseif selectedBookIdx > libScrollTop + visCount - 1 then
        libScrollTop = selectedBookIdx - visCount + 1
    end
    libScrollTop = max(1, min(libScrollTop, max(1, total - visCount + 1)))
    if lib then
        lib.scrollTop = libScrollTop
    end

    local now = pd.getCurrentTimeMilliseconds()
    local targetY = listTop + (selectedBookIdx - libScrollTop) * rowPitch
    if animate and (prevScroll == libScrollTop) then
        startTween(anim.libSelY, evalTween(anim.libSelY, now), targetY, 120)
    else
        snapTween(anim.libSelY, targetY)
    end
    if ui and ui.cover then
        ui.cover.prewarmPending = true
    end
end

----------------------------------------------------------------------
-- 7B. CALIBRE SUBFOLDER SCANNER, METADATA PARSER & AUTO-TAG SHELVES
----------------------------------------------------------------------
local calibre = {}
do
    local MAX_SCAN_DEPTH <const> = 3
    local MAX_MANIFEST_BYTES <const> = 512 * 1024
    calibre.autoFolderMap = {}

    local function trimStr(s)
        if type(s) ~= "string" then return "" end
        return (gsub(s, "^%s*(.-)%s*$", "%1"))
    end

    local function decodeXml(s)
        if not s or #s == 0 then return "" end
        s = gsub(s, "&amp;", "&")
        s = gsub(s, "&lt;", "<")
        s = gsub(s, "&gt;", ">")
        s = gsub(s, "&quot;", "\"")
        s = gsub(s, "&apos;", "'")
        s = gsub(s, "&#39;", "'")
        return trimStr(s)
    end

    function calibre.normalizePath(p)
        if type(p) ~= "string" then return "" end
        local s = gsub(p, "\\", "/")
        s = gsub(s, "^%./+", "")
        s = gsub(s, "^/+", "")
        s = gsub(s, "/+", "/")
        s = trimStr(s)
        local low = lower(s)
        if sub(low, 1, 6) == "books/" then
            low = sub(low, 7)
        end
        return low
    end

    function calibre.basename(p)
        local norm = gsub(p or "", "\\", "/")
        return (gsub(norm, "^.*/", ""))
    end

    function calibre.cleanFilename(relPath)
        local base = calibre.basename(relPath)
        local stem = gsub(base, "%.[a-zA-Z0-9]+$", "")
        local clean = trimStr(gsub(stem, "%s*%(%d+%)%s*$", ""))
        return (#clean > 0) and clean or stem
    end

    function calibre.buildCacheSlug(relPath)
        local norm = calibre.normalizePath(relPath)
        local stem = gsub(norm, "%.epub$", "")
        local clean = gsub(stem, "[^%w%-%_%.]", "_")
        clean = gsub(clean, "^_+", "")
        clean = gsub(clean, "_+$", "")
        if #clean > 36 then clean = sub(clean, 1, 36) end
        if #clean == 0 then clean = "epub_book" end
        local h = 5381
        for i = 1, #norm do
            h = (h * 33 + byte(norm, i)) % 16777216
        end
        return clean .. "_" .. string.format("%06x", h)
    end

    function calibre.formatSubtitle(author, series, seriesIndex)
        local a = trimStr(author or "")
        local s = trimStr(series or "")
        local sLabel = ""
        if #s > 0 then
            local idxNum = tonumber(seriesIndex)
            if idxNum and idxNum > 0 then
                local idxText = (floor(idxNum) == idxNum) and tostring(floor(idxNum)) or string.format("%.1f", idxNum)
                sLabel = s .. " #" .. idxText
            else
                sLabel = s
            end
        end
        if #a > 0 and #sLabel > 0 then
            return a .. " · " .. sLabel
        elseif #a > 0 then
            return a
        elseif #sLabel > 0 then
            return sLabel
        end
        return nil
    end

    function calibre.loadManifest()
        local byPath = {}
        local byBase = {}
        local baseCount = {}
        local candidates = { "books/metadata.calibre", "books/.metadata.calibre" }
        local raw = nil
        for i = 1, #candidates do
            if pd.file.exists(candidates[i]) then
                local f = pd.file.open(candidates[i])
                if f then
                    raw = f:read(MAX_MANIFEST_BYTES)
                    f:close()
                    if raw and #raw > 0 then break end
                end
            end
        end
        if not raw or #raw == 0 then
            return { byPath = byPath, byBase = byBase }
        end

        local ok, decoded = pcall(json.decode, raw)
        if not ok or type(decoded) ~= "table" then
            return { byPath = byPath, byBase = byBase }
        end

        for _, entry in pairs(decoded) do
            if type(entry) == "table" and type(entry.lpath) == "string" and #entry.lpath > 0 then
                local norm = calibre.normalizePath(entry.lpath)
                local authors = {}
                if type(entry.authors) == "table" then
                    for j = 1, #entry.authors do
                        local a = trimStr(entry.authors[j])
                        if #a > 0 and lower(a) ~= "unknown" then insert(authors, a) end
                    end
                elseif type(entry.authors) == "string" then
                    local a = trimStr(entry.authors)
                    if #a > 0 and lower(a) ~= "unknown" then insert(authors, a) end
                end

                local tags = {}
                if type(entry.tags) == "table" then
                    for j = 1, #entry.tags do
                        local t = trimStr(entry.tags[j])
                        if #t > 0 then insert(tags, t) end
                    end
                end

                local rec = {
                    title = (type(entry.title) == "string" and #trimStr(entry.title) > 0) and trimStr(entry.title) or nil,
                    author = (#authors > 0) and table.concat(authors, ", ") or nil,
                    series = (type(entry.series) == "string" and #trimStr(entry.series) > 0) and trimStr(entry.series) or nil,
                    seriesIndex = tonumber(entry.series_index),
                    tags = tags,
                }
                byPath[norm] = rec
                local base = calibre.basename(norm)
                baseCount[base] = (baseCount[base] or 0) + 1
                byBase[base] = rec
            end
        end

        for base, cnt in pairs(baseCount) do
            if cnt > 1 then byBase[base] = nil end
        end
        return { byPath = byPath, byBase = byBase }
    end

    function calibre.readSiblingOpf(relDir, opfCache)
        if not relDir or #relDir == 0 then return nil end
        if opfCache[relDir] ~= nil then
            return opfCache[relDir] or nil
        end
        local opfPath = "books/" .. relDir .. "metadata.opf"
        if not pd.file.exists(opfPath) then
            opfCache[relDir] = false
            return nil
        end
        local f = pd.file.open(opfPath)
        if not f then
            opfCache[relDir] = false
            return nil
        end
        local xml = f:read(32 * 1024) or ""
        f:close()

        local title = xml:match("<dc:title[^>]*>(.-)</dc:title>")
        if title then title = decodeXml(gsub(title, "<[^>]+>", "")) end

        local authors = {}
        for creator in xml:gmatch("<dc:creator[^>]*>(.-)</dc:creator>") do
            local a = decodeXml(gsub(creator, "<[^>]+>", ""))
            if #a > 0 and lower(a) ~= "unknown" then insert(authors, a) end
        end

        local tags = {}
        for subj in xml:gmatch("<dc:subject[^>]*>(.-)</dc:subject>") do
            local t = decodeXml(gsub(subj, "<[^>]+>", ""))
            if #t > 0 then insert(tags, t) end
        end

        local series, seriesIndex = nil, nil
        for tagAttrs in xml:gmatch("<meta%s+([^>]-)/?>") do
            local mName = tagAttrs:match("name%s*=%s*[\"'](.-)[\"']")
            local mContent = tagAttrs:match("content%s*=%s*[\"'](.-)[\"']")
            if mName and mContent then
                local lowName = lower(mName)
                if lowName == "calibre:series" then
                    series = decodeXml(mContent)
                elseif lowName == "calibre:series_index" then
                    seriesIndex = tonumber(mContent)
                end
            end
        end

        local rec = {
            title = (title and #title > 0) and title or nil,
            author = (#authors > 0) and table.concat(authors, ", ") or nil,
            series = (series and #series > 0) and series or nil,
            seriesIndex = seriesIndex,
            tags = tags,
        }
        opfCache[relDir] = rec
        return rec
    end

    -- Native 1-bit Playdate covers compiled by pdc from source/images/covers/*.png
    calibre.builtinCovers = {
        ["dracula - bram stoker.pdb"] = "images/covers/dracula",
        ["folio user guide.pdb"] = "images/covers/folio_user_guide",
        ["frankenstein; or, the modern prometheus - mary wollstonecraft shelley.pdb"] = "images/covers/frankenstein",
        ["grimms fairy tales - jacob grimm.pdb"] = "images/covers/grimms_fairy_tales",
        ["middlemarch - george eliot.pdb"] = "images/covers/middlemarch",
        ["moby dick; or, the whale - herman melville.pdb"] = "images/covers/moby_dick",
        ["the great gatsby  - f. scott fitzgerald .pdb"] = "images/covers/great_gatsby",
    }
    calibre.builtinPaths = calibre.builtinCovers

    function calibre.getBuiltinCoverAsset(book)
        if not book or not book.path then return nil end
        if book.builtinCover then return book.builtinCover end
        local norm = calibre.normalizePath(book.path)
        return calibre.builtinCovers[norm] or calibre.builtinCovers[calibre.basename(norm)]
    end

    function calibre.isBookVisible(book)
        return not (state.hideBuiltIn and book and book.isBuiltIn)
    end

    function calibre.scanDir(relDir, depth, manifest, opfCache, outList)
        local diskDir = (#relDir > 0) and ("books/" .. sub(relDir, 1, -2)) or "books"
        local entries = pd.file.listFiles(diskDir) or {}
        for i = 1, #entries do
            local rawName = entries[i]
            if rawName and sub(rawName, 1, 1) ~= "." then
                local hasSlash = (sub(rawName, -1) == "/")
                local cleanName = hasSlash and sub(rawName, 1, -2) or rawName
                if #cleanName > 0 and sub(cleanName, 1, 1) ~= "." then
                    local relPath = relDir .. cleanName
                    local fullPath = "books/" .. relPath
                    local isDir = hasSlash or pd.file.isdir(fullPath)
                    if isDir then
                        if depth < MAX_SCAN_DEPTH then
                            calibre.scanDir(relPath .. "/", depth + 1, manifest, opfCache, outList)
                        end
                    else
                        local ext5 = lower(sub(cleanName, -5))
                        local ext4 = lower(sub(cleanName, -4))
                        if ext5 == ".epub" or ext4 == ".pdb" or ext4 == ".txt" or ext4 == ".xtc" then
                            local ext = (ext5 == ".epub") and ".epub" or ext4
                            local normRel = calibre.normalizePath(relPath)
                            local builtinCover = calibre.builtinCovers[normRel] or calibre.builtinCovers[lower(cleanName)]
                            local isBuiltIn = (builtinCover ~= nil)
                            local meta = manifest.byPath[normRel] or manifest.byBase[lower(cleanName)]
                            if not meta and #relDir > 0 then
                                meta = calibre.readSiblingOpf(relDir, opfCache)
                            end
                            local legacyStem = gsub(cleanName, "%.[a-zA-Z0-9]+$", "")
                            local displayTitle = (meta and meta.title) or calibre.cleanFilename(cleanName)
                            local author = meta and meta.author or nil
                            local subtitle = meta and calibre.formatSubtitle(author, meta.series, meta.seriesIndex) or nil
                            local tags = (meta and meta.tags) or {}

                            -- Preserve prior progress & manual shelf overrides if upgrading from raw filename
                            if not state.books[displayTitle] and state.books[legacyStem] then
                                state.books[displayTitle] = state.books[legacyStem]
                            end
                            if state.folderMap[displayTitle] == nil and state.folderMap[legacyStem] ~= nil then
                                state.folderMap[displayTitle] = state.folderMap[legacyStem]
                            end
                            if not state.books[displayTitle] then
                                state.books[displayTitle] = { byte = 1, pct = 0, bookmarks = {}, lutKey = "", lut = { 1 } }
                            end

                            local addedAt = 0
                            if not isBuiltIn and pd.file.modtime then
                                local mt = pd.file.modtime(fullPath)
                                if type(mt) == "table" then
                                    addedAt = (((((tonumber(mt.year) or 0) * 100 + (tonumber(mt.month) or 0)) * 100
                                        + (tonumber(mt.day) or 0)) * 100 + (tonumber(mt.hour) or 0)) * 100
                                        + (tonumber(mt.minute) or 0)) * 100 + (tonumber(mt.second) or 0)
                                end
                            end

                            insert(outList, {
                                path = relPath,
                                title = displayTitle,
                                sortKey = lower(displayTitle),
                                author = author,
                                subtitle = subtitle,
                                series = meta and meta.series or nil,
                                seriesIndex = meta and meta.seriesIndex or nil,
                                tags = tags,
                                ext = ext,
                                isBuiltIn = isBuiltIn,
                                builtinCover = builtinCover,
                                addedAt = addedAt,
                            })
                        end
                    end
                end
            end
        end
    end

    function calibre.remapAutoFoldersOnly()
        calibre.autoFolderMap = {}
        local canonical = {}
        for i = 1, #state.folders do
            local f = trimStr(state.folders[i])
            if #f > 0 then canonical[lower(f)] = f end
        end
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if state.folderMap[b.title] == nil and b.tags and #b.tags > 0 then
                for j = 1, #b.tags do
                    local key = lower(sub(trimStr(b.tags[j]), 1, 18))
                    if canonical[key] then
                        calibre.autoFolderMap[b.title] = canonical[key]
                        break
                    end
                end
            end
        end
    end

    function calibre.resolveShelves()
        local canonical = {}
        for i = 1, #state.folders do
            local f = trimStr(state.folders[i])
            if #f > 0 then canonical[lower(f)] = f end
        end

        -- Count primary unmapped tags across books without manual overrides
        local freq = {}
        local candidates = {}
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if state.folderMap[b.title] == nil and b.tags and #b.tags > 0 then
                local matchedExisting = false
                for j = 1, #b.tags do
                    if canonical[lower(sub(trimStr(b.tags[j]), 1, 18))] then
                        matchedExisting = true
                        break
                    end
                end
                if not matchedExisting then
                    local primary = sub(trimStr(b.tags[1]), 1, 18)
                    if #primary > 0 then
                        local key = lower(primary)
                        if not freq[key] then
                            freq[key] = { label = primary, count = 1 }
                            insert(candidates, freq[key])
                        else
                            freq[key].count = freq[key].count + 1
                        end
                    end
                end
            end
        end

        table.sort(candidates, function(a, b)
            if a.count ~= b.count then return a.count > b.count end
            return lower(a.label) < lower(b.label)
        end)

        for i = 1, #candidates do
            if #state.folders >= MAX_CUSTOM_FOLDERS then break end
            local c = candidates[i]
            local key = lower(c.label)
            if not canonical[key] then
                canonical[key] = c.label
                insert(state.folders, c.label)
            end
        end

        calibre.remapAutoFoldersOnly()
    end

    function calibre.getBookFolder(bookTitle)
        local manual = state.folderMap[bookTitle]
        if manual ~= nil then
            return (#manual > 0) and manual or nil
        end
        return calibre.autoFolderMap[bookTitle]
    end
end

refreshVisibleBooks = function()
    if ui and ui.rebuildUnifiedLibraryRows then
        ui.rebuildUnifiedLibraryRows()
    else
        visibleBooks = {}
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if calibre.isBookVisible(b) then insert(visibleBooks, b) end
        end
    end
    local rows = (ui and ui.lib and ui.lib.rows) or {}
    if ui and ui.lib then
        local savedSel = (ui.lib.tab == "shelves" and ui.lib.drill)
            and (ui.lib.drillSel or 1)
            or (ui.lib.selByTab[ui.lib.tab] or 1)
        selectedBookIdx = max(1, min(max(1, #rows), savedSel))
    else
        selectedBookIdx = max(1, min(max(1, #visibleBooks), selectedBookIdx))
    end
    syncLibrarySelection(false)
    setupMenus()
    wakeDisplay()
end

scanBooks = function()
    masterLibrary = {}
    if not pd.file.isdir("books") then pd.file.mkdir("books") end
    if not pd.file.isdir("cache") then pd.file.mkdir("cache") end
    if ui and ui.cover then
        ui.cover.scanDone = false
        ui.cover.scanCursor = 1
        ui.cover.scannedSet = {}
        ui.cover.prewarmPending = true
    end

    local manifest = calibre.loadManifest()
    local opfCache = {}
    calibre.scanDir("", 0, manifest, opfCache, masterLibrary)
    -- Clear pre-v1.1.4 empty cover sentinels for built-in books so newly embedded 1-bit covers appear immediately
    if not state.builtinCoversV1 then
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if b and b.isBuiltIn and ui and ui.getBookCoverPath then
                local covPath = ui.getBookCoverPath(b)
                if covPath and pd.file.exists(covPath) and (pd.file.getSize(covPath) or 0) <= 32 then
                    pd.file.delete(covPath)
                end
            end
        end
        state.builtinCoversV1 = true
        markStateDirty()
    end
    calibre.resolveShelves()
    table.sort(masterLibrary, function(a, b) return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title)) end)
    refreshVisibleBooks()
end

-- Opens a `.pdb`, `.txt`, or `.xtc` stream, closing any prior handle and forcing GC.
-- For `.xtc`, prefers the C extension (`folio_c.openXtc` -> XTC2/XTC1) and falls back
-- to pure-Lua XTC1 if `folio_c` is absent. Restores `pageLUT` only if `lutKey` matches
-- the active typography layout signature.
local function openBookStream(book, filePath)
    if bookFile then
        bookFile:close()
        bookFile = nil
    end
    if folio_c and folio_c.closeXtc then
        folio_c.closeXtc()
    end
    collectgarbage("collect")

    currentBook = book
    state.lastBookPath = book.path
    if not state.books[book.title] then
        state.books[book.title] = { byte = 1, pct = 0, bookmarks = {}, lutKey = "", lut = { 1 } }
    end
    state.readSeq = (state.readSeq or 0) + 1
    state.books[book.title].lastReadAt = state.readSeq
    textStartOffset = 0
    chapters = {}
    footnotes = {}
    bookImages = {}
    lastJumpPos = nil
    isXTC = (lower(sub(filePath, -4)) == ".xtc")
    usingCBlitter = false

    if isXTC then
        if folio_c and folio_c.openXtc then
            local ok, totalPages, jsonStr = folio_c.openXtc(filePath)
            if ok then
                usingCBlitter = true
                bookLength = max(1, totalPages)
                if jsonStr and #jsonStr > 0 then
                    local okMeta, meta = pcall(json.decode, jsonStr)
                    if okMeta and meta and meta.chapters then chapters = meta.chapters end
                end
            end
        end

        if not usingCBlitter then
            bookFile = pd.file.open(filePath)
            if not bookFile then return end
            local hdrProbe = bookFile:read(64 * 1024) or ""
            local sep = find(hdrProbe, "\n%-%-%-XTC%-%-%-\n")
            if not sep then
                bookFile:close()
                bookFile = nil
                alertMessage = "Compressed .XTC2 requires the Folio C extension."
                openModal(MODAL_ALERT)
                return
            end
            local jsonStr = sub(hdrProbe, 1, sep - 1)
            local okMeta, meta = pcall(json.decode, jsonStr)
            if okMeta and meta and meta.chapters then chapters = meta.chapters end
            textStartOffset = sep + 10
            bookFile:seek(0, pd.file.kSeekFromEnd)
            local payloadBytes = bookFile:tell() - textStartOffset
            bookLength = max(1, floor(payloadBytes / XTC_PAGE_BYTES))
        end

        local bEntry = state.books[book.title]
        local savedPage = max(1, min(bookLength, (bEntry and bEntry.byte) or 1))
        pageLUT = {}
        currentPageIdx = savedPage
        scene = SCENE_READER
        activeModal = MODAL_NONE
        setupMenus()
        rebuildPageCache(savedPage)
        return
    end

    bookFile = pd.file.open(filePath)
    if not bookFile then return end

    if ui.search and ui.search.bookPath ~= book.path then
        ui.resetBookSearch(book.path)
    end

    if lower(sub(filePath, -4)) == ".pdb" then
        local extractedCover
        chapters, textStartOffset, footnotes, bookImages, extractedCover = parsePdbChaptersOnly(bookFile)
        if extractedCover and ui.materializeCoverSidecar then
            ui.materializeCoverSidecar(book, extractedCover)
        end
    end

    bookFile:seek(0, pd.file.kSeekFromEnd)
    bookLength = max(1, bookFile:tell() - textStartOffset)

    local bEntry = state.books[book.title]
    local savedByte = (bEntry and bEntry.byte) or 1
    local currentSig = getLayoutSignature()
    local restoredLut = (ui and ui.loadBookLut) and ui.loadBookLut(book, currentSig) or nil
    if not restoredLut and bEntry and bEntry.lutKey == currentSig and type(bEntry.lut) == "table" and #bEntry.lut > 0 then
        restoredLut = bEntry.lut
        bEntry.lut = nil -- Migrate legacy inline LUT out of folio_state.json into per-book cache/<slug>.lut
    elseif bEntry and bEntry.lut ~= nil then
        bEntry.lut = nil
    end

    if restoredLut and #restoredLut > 0 then
        pageLUT = restoredLut
        currentPageIdx = 1
        for i = 1, #pageLUT do
            if pageLUT[i] == savedByte then
                currentPageIdx = i
                break
            end
        end
        if pageLUT[currentPageIdx] ~= savedByte then
            pageLUT = { savedByte }
            currentPageIdx = 1
        end
    else
        pageLUT = { savedByte }
        currentPageIdx = 1
    end

    scene = SCENE_READER
    activeModal = MODAL_NONE
    setupMenus()
    rebuildPageCache(savedByte)
end

-- Entry point when selecting a book in the Library. Raw `.epub` files are indexed once
-- on-device via `folio_c.beginEpubIndex` into `cache/<safeName>.pdb` (1 chapter/frame in
-- `SCENE_INDEXING`). Cache entries are version- and file-size-stamped so updated EPUBs
-- or indexer upgrades automatically invalidate stale caches (or via manual Re-index).
local function openBook(book, forceReindex, skipImages)
    wakeDisplay()
    if ui.bookEnd then ui.bookEnd.endPullAccum = 0 end
    if ui.lib then ui.lib.letterBadge = nil end
    if lower(sub(book.path, -5)) == ".epub" then
        if not pd.file.isdir("cache") then pd.file.mkdir("cache") end
        local safeName = calibre.buildCacheSlug(book.path)
        local cachePath = "cache/" .. safeName .. ".pdb"
        local epubSize = pd.file.getSize("books/" .. book.path) or 0
        local bEntry = state.books[book.title]
        local useSkipImages = (skipImages ~= nil) and (skipImages and true or false)
            or (bEntry and bEntry.skipImages and true or false)
        local cacheValid = (not forceReindex)
            and pd.file.exists(cachePath)
            and bEntry
            and (bEntry.cacheVer == EPUB_CACHE_VERSION)
            and ((not bEntry.epubSize) or (bEntry.epubSize == epubSize))

        if cacheValid then
            -- Guard cached EPUB opens too so a stall/crash parsing a heavy image header
            -- automatically offers "Convert Without Images" on the next launch.
            state.pendingIndex = {
                path = book.path,
                title = book.title,
                skipImages = useSkipImages,
            }
            flushStateToDisk()
            openBookStream(book, cachePath)
            state.pendingIndex = nil
            flushStateToDisk()
            return
        end
        if bookFile then
            bookFile:close()
            bookFile = nil
        end
        if pd.file.exists(cachePath) then
            pd.file.delete(cachePath)
        end
        if forceReindex then
            if ui.getBookCoverPath then
                local covPath = ui.getBookCoverPath(book)
                if covPath and pd.file.exists(covPath) then
                    pd.file.delete(covPath)
                end
                ui.invalidateBookCover(book.path)
                ui.cover.scanDone = false
                ui.cover.scanCursor = 1
                ui.cover.scanQueue = nil
            end
            if ui.getBookLutPath then
                local lutPath = ui.getBookLutPath(book)
                if lutPath and pd.file.exists(lutPath) then
                    pd.file.delete(lutPath)
                end
            end
        end
        if folio_c and folio_c.beginEpubIndex then
            if ui and ui.trimCoverCaches then
                ui.trimCoverCaches()
            end
            state.pendingIndex = {
                path = book.path,
                title = book.title,
                skipImages = useSkipImages,
            }
            flushStateToDisk()

            local ok, totalOrErr = folio_c.beginEpubIndex("books/" .. book.path, cachePath, useSkipImages and 1 or 0)
            if ok then
                indexingBook = {
                    book = book,
                    cachePath = cachePath,
                    epubSize = epubSize,
                    skipImages = useSkipImages,
                }
                indexProgress.curr = 0
                indexProgress.total = max(1, totalOrErr)
                indexProgress.phase = "chapters"
                indexProgress.lastDrawnPhase = nil
                indexProgress.lastDrawnCurr = -1
                indexProgress.lastDrawnTotal = -1
                scene = SCENE_INDEXING
                return
            else
                state.pendingIndex = nil
                flushStateToDisk()
                alertMessage = "EPUB Error: " .. tostring(totalOrErr)
                openModal(MODAL_ALERT)
                return
            end
        else
            alertMessage = "Raw .EPUB requires the Folio C extension.\nConvert to .PDB or .XTC2 in Folio Studio."
            openModal(MODAL_ALERT)
            return
        end
    end
    openBookStream(book, "books/" .. book.path)
end

local function promptCreateFolder()
    if #state.folders >= MAX_CUSTOM_FOLDERS then
        alertMessage = "Maximum of " .. MAX_CUSTOM_FOLDERS .. " custom shelves reached."
        openModal(MODAL_ALERT)
        return
    end
    keyboardPrompt.active = true
    keyboardPrompt.title = "New Shelf"
    keyboardPrompt.hint = "e.g. Classics, Essays"

    pd.keyboard.textChangedCallback = function()
        wakeDisplay()
    end

    pd.keyboard.keyboardWillHideCallback = function(pressedOK)
        keyboardPrompt.active = false
        pd.keyboard.textChangedCallback = nil
        if pressedOK then
            local name = pd.keyboard.text
            if name and match(name, "%S") then
                name = gsub(name, "^%s*(.-)%s*$", "%1")
                if #name > 18 then name = sub(name, 1, 18) end
                insert(state.folders, name)
                if ui and ui.lib then
                    ui.lib.tab = "shelves"
                    ui.lib.drill = { kind = "custom", name = name }
                    ui.lib.drillSel = 1
                    ui.lib.focusZone = "list"
                end
                flushStateToDisk()
                refreshVisibleBooks()
            end
        end
        wakeDisplay()
    end
    pd.keyboard.show("")
    wakeDisplay()
end

----------------------------------------------------------------------
-- 10. EDITORIAL RENDERERS (4-ROW LIBRARY, LARGE-TYPE MODALS, READER)
----------------------------------------------------------------------
local function computeTabLayout()
    local tabs = {
        { idx = -1, label = "Reading" },
        { idx = 0,  label = "All Books" },
    }
    for i = 1, #state.folders do
        insert(tabs, { idx = i, label = state.folders[i] })
    end
    insert(tabs, { idx = ui.TAB_STORES_HUB, label = "Stores & Sync" })
    if #state.folders < MAX_CUSTOM_FOLDERS then
        insert(tabs, { idx = #state.folders + 1, label = "+ Folder" })
    end

    setUiFont()
    local activePos = 1
    local cursorX = 8
    for i = 1, #tabs do
        local t = tabs[i]
        local boldW = gfx.getTextSize("*" .. t.label .. "*")
        t.w = boldW + 14
        t.x = cursorX
        cursorX = cursorX + t.w + 4
        if t.idx == currentTabIdx then activePos = i end
    end

    -- Keep active shelf tab cleanly inside the 400px viewport when custom folders overflow
    local activeTab = tabs[activePos]
    local scrollX = 0
    if activeTab.x + activeTab.w > SCREEN_W - 8 then
        scrollX = (activeTab.x + activeTab.w) - (SCREEN_W - 8)
    end
    for i = 1, #tabs do
        tabs[i].drawX = tabs[i].x - scrollX
    end
    return tabs, activeTab
end

function ui.updateModalListTween(targetRowY, animate)
    local now = pd.getCurrentTimeMilliseconds()
    if not anim.listInit or not animate then
        anim.listInit = true
        snapTween(anim.listSelY, targetRowY)
    else
        startTween(anim.listSelY, evalTween(anim.listSelY, now), targetRowY, 130)
    end
end

function ui.drawAlertModal(now)
    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(26, 48 + my, 348, 140)
    setUiFont()
    local titleStr = (ui.alertTitle and #ui.alertTitle > 0) and ui.alertTitle or "Notice"
    gfx.drawTextAligned("*" .. sanitizeDisplayText(titleStr) .. "*", SCREEN_W / 2, 58 + my, kTextAlignment.center)
    gfx.drawLine(38, 82 + my, 362, 82 + my)
    gfx.drawTextInRect(alertMessage, 38, 90 + my, 324, 62, nil, nil, kTextAlignment.center)
    setUiMetaFont()
    ui.drawRichText("Press [A] or [B] to dismiss", SCREEN_W / 2, 164 + my, kTextAlignment.center)
    setUiFont()
end

ui.recovery = { book = nil, selected = 1 }

function ui.drawRecoveryModal(now)
    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(22, 24 + my, 356, 192)
    setUiFont()
    gfx.drawTextAligned("*Indexing Interrupted*", SCREEN_W / 2, 34 + my, kTextAlignment.center)
    gfx.drawLine(34, 56 + my, 366, 56 + my)
    local title = (ui.recovery.book and ui.recovery.book.title) or "This book"
    local msg = "\"" .. sanitizeDisplayText(title) .. "\" didn't finish converting last time. Convert without images?"
    gfx.drawTextInRect(msg, 34, 64 + my, 332, 52, nil, "...", kTextAlignment.center)

    local opts = { "Convert Without Images", "Back to Library" }
    for i = 1, 2 do
        local ry = 122 + (i - 1) * 32 + my
        local ty = ry + floor((26 - UI_FONT_H) / 2)
        gfx.drawTextAligned(opts[i], SCREEN_W / 2, ty, kTextAlignment.center)
        if ui.recovery.selected == i then
            gfx.setColor(gfx.kColorXOR)
            gfx.fillRoundRect(42, ry, 316, 26, 4)
            gfx.setColor(gfx.kColorBlack)
        end
    end

    gfx.drawLine(34, 188 + my, 366, 188 + my)
    setUiMetaFont()
    ui.drawRichText("[U/D] Choose · [A] Confirm · [B] Cancel", SCREEN_W / 2, 193 + my, kTextAlignment.center)
    setUiFont()
end

ui.wizard = {
    typoIdx = 1,
    bookSourceIdx = 1,
    typoPresets = {
        {
            name = "Classic Book",
            summary = "DejaVu Serif · Large · Light",
            sample = "Call me Ishmael. Some years ago, never mind how long precisely...",
            familyIdx = 1,
            sizeIdx = 3,
            marginIdx = 2,
            spacingIdx = 2,
            darkMode = false,
        },
        {
            name = "Crisp Sans",
            summary = "DejaVu Sans · Medium · Light",
            sample = "It is a truth universally acknowledged, that a single man...",
            familyIdx = 7,
            sizeIdx = 2,
            marginIdx = 2,
            spacingIdx = 2,
            darkMode = false,
        },
        {
            name = "Large & Clear",
            summary = "Neva Serif Bold · X-Lrg · Relaxed",
            sample = "In a hole in the ground there lived a hobbit. Not a nasty...",
            familyIdx = 4,
            sizeIdx = 4,
            marginIdx = 1,
            spacingIdx = 3,
            darkMode = false,
        },
        {
            name = "Night Ink",
            summary = "Book Slab · Large · Dark Mode",
            sample = "It was a bright cold day in April, and the clocks struck...",
            familyIdx = 11,
            sizeIdx = 3,
            marginIdx = 2,
            spacingIdx = 2,
            darkMode = true,
        },
    },
    bookSources = {
        {
            id = "gutenberg",
            label = "Free Classics (Wi-Fi)",
            badge = "Wi-Fi",
            detail = "Browse 70,000+ free books from Gutenberg & Standard Ebooks.",
            launchLabel = "Open Store",
        },
        {
            id = "opds",
            label = "Calibre / OPDS Server",
            badge = "Sync",
            detail = "Connect wirelessly to Calibre, Patrons, or custom OPDS.",
            launchLabel = "Set Up OPDS",
        },
        {
            id = "usb",
            label = "Copy via USB Disk",
            badge = "USB",
            detail = "Reboot to Data Disk and drop .epub/.pdb/.txt into books/.",
            launchLabel = "Open Library",
        },
        {
            id = "builtin",
            label = "Read Built-in Classics",
            badge = "Ready",
            detail = "Jump straight into the curated books bundled in Folio.",
            launchLabel = "Start Reading",
        },
    },
}

function ui.applyWizardTypography(idx)
    local presets = ui.wizard.typoPresets
    local clamped = ((idx - 1) % #presets) + 1
    ui.wizard.typoIdx = clamped
    local p = presets[clamped]
    if not p then return end
    state.fontFamilyIdx = p.familyIdx
    state.fontSizeIdx = p.sizeIdx
    state.marginIdx = p.marginIdx
    state.spacingIdx = p.spacingIdx
    state.darkMode = p.darkMode
    disp.setInverted(state.darkMode)
    applyTypographyMetrics()
    loadReaderFont(state.fontFamilyIdx, state.fontSizeIdx)
    flushStateToDisk()
    wakeDisplay()
end

function ui.finishTutorial(launchChoice)
    state.tutorialSeen = true
    flushStateToDisk()
    closeModal()
    if launchChoice and scene == SCENE_LIBRARY then
        local src = ui.wizard.bookSources[ui.wizard.bookSourceIdx]
        if src and src.id == "gutenberg" then
            ui.openStore()
        elseif src and src.id == "opds" then
            ui.openOpdsPresets()
        end
    end
end

do
local TUTORIAL_CARDS <const> = {
    {
        title = "Welcome to Folio",
        body  = "Let's set up your Playdate e-reader: pick a reading style, choose how you add books, and learn the core controls.",
        note  = "Native EPUB · 4Hz Idle · Quick Setup",
    },
    {
        title = "Choose Reading Style",
        body  = "Press [U/D] to preview 4 curated styles live. Fine-tune 12 built-in fonts anytime in Typography.",
        note  = "[U/D] Try Style · [A/Right] Keep & Next",
    },
    {
        title = "How Will You Add Books?",
        body  = "Pick your preferred source. All catalogues stay under the Get Books tab.",
        note  = "[U/D] Pick Source · [A/Right] Next",
    },
    {
        title = "Turning Pages & Crank",
        body  = "Press [A] or [Down] for the next page, and [B] or [Up] to go back. Rotate [Crank] for smooth, gapless scrolling between pages.",
        note  = "[A]/[Down] Next · [Crank] Scroll",
    },
    {
        title = "Bookmarks & Notes",
        body  = "Hold [B] to drop a bookmark ribbon. Tap [Left] for Chapters & Search, hold [Left]+[Crank] to Skim, or tap [Right] for footnotes.",
        note  = "Hold [B] Mark · [Left] Chapters · [Right] Notes",
    },
    {
        title = "You're All Set!",
        body  = "Use [L/R] to switch tabs, [U/D] or [Crank] to browse, [Up] for Search & Sort, or hold [A] on any book for options.",
        note  = "[A] Finish · [Left] Back",
    },
}

local function drawTutorialArt(stepIdx, x, y, w, h)
    gfx.setColor(gfx.kColorWhite)
    gfx.fillRoundRect(x, y, w, h, 4)
    gfx.setColor(gfx.kColorBlack)
    gfx.setLineWidth(1)
    gfx.drawRoundRect(x, y, w, h, 4)

    if stepIdx == 1 then
        -- Open editorial book + 4Hz idle tag
        local bx, by = x + 10, y + 18
        gfx.setLineWidth(2)
        gfx.drawRoundRect(bx, by, 62, 44, 3)
        gfx.drawLine(bx + 31, by, bx + 31, by + 44)
        gfx.setLineWidth(1)
        for row = 0, 3 do
            local ly = by + 9 + row * 8
            gfx.drawLine(bx + 6, ly, bx + 25, ly)
            gfx.drawLine(bx + 37, ly, bx + 56, ly)
        end
        gfx.fillRect(bx + 47, by - 4, 7, 13)
        setUiMetaFont()
        gfx.drawTextAligned("4Hz", x + w / 2, y + 67, kTextAlignment.center)
    elseif stepIdx == 4 then
        -- [A] button + Crank dial with scroll arrows
        gfx.setLineWidth(2)
        gfx.drawCircleAtPoint(x + 25, y + 34, 13)
        setUiFont()
        gfx.drawTextAligned("*A*", x + 25, y + 24, kTextAlignment.center)
        gfx.drawCircleAtPoint(x + 58, y + 34, 11)
        gfx.fillCircleAtPoint(x + 58, y + 34, 3)
        gfx.drawLine(x + 58, y + 34, x + 70, y + 22)
        gfx.fillRoundRect(x + 67, y + 17, 7, 10, 2)
        gfx.setLineWidth(1)
        gfx.drawLine(x + 22, y + 64, x + 60, y + 64)
        gfx.fillTriangle(x + 18, y + 64, x + 25, y + 59, x + 25, y + 69)
        gfx.fillTriangle(x + 64, y + 64, x + 57, y + 59, x + 57, y + 69)
        setUiMetaFont()
        gfx.drawTextAligned("SCROLL", x + w / 2, y + 70, kTextAlignment.center)
    else
        -- Bookmarked page + Fast Skim bar
        gfx.setLineWidth(2)
        gfx.drawRoundRect(x + 16, y + 10, 50, 44, 3)
        gfx.fillRect(x + 48, y + 10, 10, 22)
        gfx.setColor(gfx.kColorWhite)
        gfx.fillTriangle(x + 48, y + 32, x + 58, y + 32, x + 53, y + 26)
        gfx.setColor(gfx.kColorBlack)
        gfx.setLineWidth(1)
        gfx.drawLine(x + 22, y + 22, x + 43, y + 22)
        gfx.drawLine(x + 22, y + 30, x + 43, y + 30)
        gfx.drawLine(x + 22, y + 38, x + 56, y + 38)
        gfx.drawRoundRect(x + 10, y + 62, 62, 10, 3)
        gfx.fillRoundRect(x + 12, y + 64, 38, 6, 2)
        setUiMetaFont()
        gfx.drawTextAligned("SKIM", x + w / 2, y + 72, kTextAlignment.center)
    end
    gfx.setLineWidth(1)
    setUiFont()
end

function ui.drawTutorialModal(now)
    local my = floor(evalTween(anim.modalY, now))
    local stepIdx = max(1, min(TUTORIAL_STEP_COUNT, tutorialStep))
    local card = TUTORIAL_CARDS[stepIdx]

    ui.drawCard(14, 8 + my, 372, 224)

    -- Header row: bold title + right-aligned step counter
    setUiFont()
    gfx.drawText("*" .. card.title .. "*", 24, 14 + my)
    setUiMetaFont()
    gfx.drawTextAligned(stepIdx .. " / " .. TUTORIAL_STEP_COUNT, 374, 16 + my, kTextAlignment.right)
    gfx.drawLine(24, 37 + my, 376, 37 + my)

    if stepIdx == 2 then
        -- Interactive Step 2: Live Typography Style Picker + Real Reader Font Preview
        local presets = ui.wizard.typoPresets
        local activePreset = presets[ui.wizard.typoIdx] or presets[1]
        for i = 1, #presets do
            local p = presets[i]
            local ry = 43 + (i - 1) * 24 + my
            local isSel = (i == ui.wizard.typoIdx)
            if isSel then
                gfx.fillRoundRect(24, ry, 134, 21, 3)
                gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
                gfx.drawText("*" .. p.name .. "*", 30, ry + 3)
                gfx.setImageDrawMode(gfx.kDrawModeCopy)
            else
                gfx.drawRoundRect(24, ry, 134, 21, 3)
                gfx.drawText(p.name, 30, ry + 3)
            end
        end

        -- Live reader specimen card rendered with actual Playdate readerFont
        local px, py, pw, ph = 166, 43 + my, 210, 93
        gfx.drawRoundRect(px, py, pw, ph, 4)
        gfx.drawTextInRect("*" .. activePreset.summary .. "*", px + 6, py + 4, pw - 12, UI_META_H + 2, nil, "...")
        gfx.drawLine(px + 6, py + 21, px + pw - 6, py + 21)
        loadReaderFont(activePreset.familyIdx, activePreset.sizeIdx)
        gfx.setFont(readerFont or uiRegularFont)
        gfx.drawTextInRect(activePreset.sample, px + 8, py + 24, pw - 16, ph - 28, nil, "...")
        setUiMetaFont()

        gfx.drawRoundRect(24, 144 + my, 352, 22, 3)
        ui.drawRichText(card.note, SCREEN_W / 2, 147 + my, kTextAlignment.center)
    elseif stepIdx == 3 then
        -- Interactive Step 3: Book Source Chooser
        local sources = ui.wizard.bookSources
        local activeSrc = sources[ui.wizard.bookSourceIdx] or sources[1]
        for i = 1, #sources do
            local src = sources[i]
            local ry = 42 + (i - 1) * 24 + my
            local isSel = (i == ui.wizard.bookSourceIdx)
            if isSel then
                gfx.fillRoundRect(24, ry, 352, 22, 3)
                gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
                gfx.drawText("*" .. src.label .. "*", 32, ry + 3)
                gfx.drawTextAligned(src.badge, 368, ry + 3, kTextAlignment.right)
                gfx.setImageDrawMode(gfx.kDrawModeCopy)
            else
                gfx.drawRoundRect(24, ry, 352, 22, 3)
                gfx.drawText(src.label, 32, ry + 3)
                gfx.drawTextAligned(src.badge, 368, ry + 3, kTextAlignment.right)
            end
        end

        gfx.drawRoundRect(24, 142 + my, 352, 24, 3)
        gfx.drawTextInRect(activeSrc.detail, 30, 146 + my, 340, UI_META_H + 2, nil, "...", kTextAlignment.center)
    elseif stepIdx == 6 then
        -- Interactive Step 6: Setup Summary + Tailored Launch
        local activePreset = ui.wizard.typoPresets[ui.wizard.typoIdx] or ui.wizard.typoPresets[1]
        local activeSrc = ui.wizard.bookSources[ui.wizard.bookSourceIdx] or ui.wizard.bookSources[1]
        gfx.drawRoundRect(24, 44 + my, 352, 54, 4)
        gfx.drawTextInRect("*Style:* " .. activePreset.name .. " (" .. activePreset.summary .. ")", 32, 51 + my, 336, UI_META_H + 2, nil, "...")
        gfx.drawTextInRect("*Books:* " .. activeSrc.label, 32, 72 + my, 336, UI_META_H + 2, nil, "...")
        ui.drawRichTextWrapped(card.body, 26, 105 + my, 348, 2)
        gfx.drawRoundRect(24, 144 + my, 352, 22, 3)
        ui.drawRichText("[A] " .. activeSrc.launchLabel .. " · [B] Library", SCREEN_W / 2, 147 + my, kTextAlignment.center)
    else
        -- Standard editorial art + body card (Steps 1, 4, 5)
        drawTutorialArt(stepIdx, 24, 45 + my, 82, 88)
        setUiMetaFont()
        ui.drawRichTextWrapped(card.body, 116, 45 + my, 258, 2)
        gfx.drawRoundRect(24, 144 + my, 352, 22, 3)
        ui.drawRichText(card.note, SCREEN_W / 2, 147 + my, kTextAlignment.center)
    end

    -- 6 step indicator dots
    local dotSpacing = 14
    local dotsStartX = SCREEN_W / 2 - ((TUTORIAL_STEP_COUNT - 1) * dotSpacing) / 2
    local dotsY = 179 + my
    for i = 1, TUTORIAL_STEP_COUNT do
        local cx = dotsStartX + (i - 1) * dotSpacing
        if i == stepIdx then
            gfx.fillCircleAtPoint(cx, dotsY, 3.5)
        else
            gfx.drawCircleAtPoint(cx, dotsY, 3)
        end
    end

    -- Footer navigation hint
    gfx.drawLine(24, 192 + my, 376, 192 + my)
    local footerHint
    if stepIdx == 1 then
        footerHint = "[A/Right] Start Setup · [B] Skip"
    elseif stepIdx == 2 or stepIdx == 3 then
        footerHint = "[U/D] Choose · [Left] Back · [A/Right] Next"
    elseif stepIdx == TUTORIAL_STEP_COUNT then
        local activeSrc = ui.wizard.bookSources[ui.wizard.bookSourceIdx] or ui.wizard.bookSources[1]
        footerHint = "[Left] Back · [A] " .. activeSrc.launchLabel .. " · [B] Library"
    else
        footerHint = "[Left] Back · [A/Right] Next · [B] Skip"
    end
    ui.drawRichText(footerHint, SCREEN_W / 2, 198 + my, kTextAlignment.center)
    setUiFont()
end
end

ui.libFilter = ""
ui.shelfBookIndices = {}
ui.shelfRowsCache = {}
ui.alertTitle = nil
ui.HOME_SHELF_LIMIT = 8
ui.TAB_RECENTLY_ADDED = -3
ui.TAB_STORES_HUB = -2
ui.MAX_OPDS_CATALOGUES = 6
ui.opdsPresets = {
    {
        id = "standard-ebooks-public",
        name = "Standard Ebooks",
        url = "https://standardebooks.org/feeds/atom/new-releases",
        badge = "Free",
        subtitle = "Public new-releases Atom feed (15 latest editions, no login).",
        authHint = "No login needed for public feed",
        requiresAuth = false,
    },
    {
        id = "standard-ebooks-patrons",
        name = "Standard Ebooks Patrons",
        url = "https://standardebooks.org/feeds/opds",
        badge = "Patrons",
        subtitle = "Full curated OPDS catalogue for Patrons Circle members.",
        authHint = "Patrons Circle email (leave password blank)",
        requiresAuth = true,
    },
    {
        id = "calibre",
        name = "Calibre Sync",
        url = "",
        badge = "Wi-Fi",
        subtitle = "Browse & download from your local Calibre Content Server.",
        authHint = "e.g. 192.168.1.50:8080 (optional auth)",
        requiresAuth = false,
    },
    {
        id = "gutenberg-opds",
        name = "Gutenberg OPDS",
        url = "https://www.gutenberg.org/ebooks/search.opds/",
        badge = "OPDS",
        subtitle = "Direct Project Gutenberg OPDS 1.2 catalogue feed.",
        authHint = "No login required",
        requiresAuth = false,
    },
    {
        id = "custom",
        name = "Custom OPDS",
        url = "",
        badge = "OPDS",
        subtitle = "Connect Kavita, Komga, Calibre-Web, COPS, or any OPDS server.",
        authHint = "Full OPDS URL + optional Basic Auth",
        requiresAuth = false,
    },
}

function ui.splitCatalogueCardLines(name)
    local clean = gsub(sanitizeDisplayText(name or "OPDS Server"), "^%s*(.-)%s*$", "%1")
    clean = gsub(clean, "%s+", " ")
    local sp = find(clean, " ", 1, true)
    if sp then
        return { sub(clean, 1, min(12, sp - 1)), sub(clean, sp + 1, sp + 12) }
    end
    return { sub(clean, 1, 12), "Catalogue" }
end

function ui.ensureOpdsCatalogues()
    if type(state.opdsCatalogues) ~= "table" or #state.opdsCatalogues == 0 then
        state.opdsCatalogues = {
            {
                id = "standard-ebooks",
                name = "Standard Ebooks",
                url = "https://standardebooks.org/feeds/atom/new-releases",
                username = "",
                password = "",
                presetId = "standard-ebooks-public",
            },
            {
                id = "calibre",
                name = "Calibre Sync",
                url = state.calibreUrl or "",
                username = state.calibreUser or "",
                password = state.calibrePass or "",
                presetId = "calibre",
            },
        }
    end
    return state.opdsCatalogues
end

function ui.findOpdsCatalogue(catId)
    local list = ui.ensureOpdsCatalogues()
    for i = 1, #list do
        if list[i].id == catId then
            return list[i], i
        end
    end
    return list[1], 1
end

function ui.refreshStoreHubCards()
    local cats = ui.ensureOpdsCatalogues()
    local cards = {
        {
            id = "gutenberg",
            title = "Project Gutenberg",
            cardLines = { "Project", "Gutenberg" },
            badge = "70k+ Free",
            subtitle = "Browse & download free public-domain EPUBs over Wi-Fi.",
            available = true,
            iconKind = "gutenberg",
        },
    }
    for i = 1, #cats do
        local c = cats[i]
        local isStd = (c.presetId == "standard-ebooks-public" or c.presetId == "standard-ebooks-patrons")
        local isCal = (c.presetId == "calibre")
        local hasAuth = (#(c.username or "") > 0)
        local badge
        if c.presetId == "standard-ebooks-patrons" then
            badge = hasAuth and "Patrons" or "Login"
        elseif isStd then
            badge = "Free"
        elseif isCal then
            badge = (#(c.url or "") > 0) and "Wi-Fi" or "Set Up"
        else
            badge = hasAuth and "Auth" or "OPDS"
        end
        local subtitle
        if c.presetId == "standard-ebooks-patrons" then
            subtitle = hasAuth and "Full Standard Ebooks Patrons Circle OPDS catalogue."
                or "Full curated OPDS catalogue · enter Patrons email in Server tab."
        elseif isStd then
            subtitle = "Curated classic editions · public New Releases or Patrons OPDS."
        elseif isCal then
            subtitle = (#(c.url or "") > 0) and ("Calibre server: " .. sanitizeDisplayText(c.url))
                or "Browse & download books from your Calibre Content Server."
        else
            subtitle = (#(c.url or "") > 0) and ("OPDS catalogue: " .. sanitizeDisplayText(c.url))
                or "Custom OPDS 1.2 library with optional authentication."
        end
        insert(cards, {
            id = c.id,
            title = c.name or "OPDS Catalogue",
            cardLines = ui.splitCatalogueCardLines(c.name or "OPDS"),
            badge = badge,
            subtitle = subtitle,
            available = true,
            iconKind = isStd and "standard-ebooks" or (isCal and "calibre" or "opds"),
            catalogueId = c.id,
        })
    end
    insert(cards, {
        id = "add-catalogue",
        title = "Add Catalogue",
        cardLines = { "+ Add", "Catalogue" },
        badge = "Presets",
        subtitle = "Add Standard Ebooks, Calibre, or any custom OPDS server with auth.",
        available = true,
        iconKind = "add",
    })
    insert(cards, {
        id = "storage",
        title = "Folio Storage",
        cardLines = { "Folio", "Storage" },
        badge = "Manage",
        subtitle = "Inspect book sizes, delete books & clear EPUB cache.",
        available = true,
        iconKind = "storage",
    })
    ui.storeHubCards = cards
end

ui.storeHubCards = {}
ui.refreshStoreHubCards()

-- Playdate 8x8 1-bit patterns for deterministic procedural cover art
ui.coverPatterns = {
    { 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 }, -- 0: solid ink
    { 0xAA, 0x55, 0xAA, 0x55, 0xAA, 0x55, 0xAA, 0x55 }, -- 1: bayer 50%
    { 0x77, 0xEE, 0xDD, 0xBB, 0x77, 0xEE, 0xDD, 0xBB }, -- 2: diagonal stripes
    { 0x00, 0xFF, 0xFF, 0x00, 0xFF, 0xFF, 0x00, 0xFF }, -- 3: horizontal rules
    { 0xDB, 0xFF, 0xFF, 0xDB, 0xFF, 0xFF, 0xDB, 0xFF }, -- 4: dot matrix
    { 0x33, 0x33, 0xCC, 0xCC, 0x33, 0x33, 0xCC, 0xCC }, -- 5: 2x2 checkerboard
}
ui.coverPatternsInv = {}
for pi = 1, #ui.coverPatterns do
    local inv = {}
    for bi = 1, 8 do inv[bi] = 255 - ui.coverPatterns[pi][bi] end
    ui.coverPatternsInv[pi] = inv
end

ui.cover = {
    lru = {},
    used = {},
    count = 0,
    tick = 0,
    maxItems = 24,
    scanDone = false,
    scanCursor = 1,
    scanQueue = nil,
    scannedSet = {},
    lastScanMs = 0,
    prewarmPending = true,
}

-- Off-screen 1-bit bitmap cache for procedural covers (capped at 24 for low RAM footprint)
ui.procCover = {
    lru = {},
    used = {},
    count = 0,
    tick = 0,
    maxItems = 24,
}

ui.openAnim = {
    active = false,
    book = nil,
    x = 24,
    y = 32,
    w = 84,
    h = 118,
}

-- Unified 400x240 Split-Pane Library UI state (Kobo tabs + live cover preview + 4-icon header strip)
ui.LIB_SORT_AUTHOR = 3
ui.LIB_SORT_UNREAD = 4
ui.SORT_ORDER = { LIB_SORT_RECENT, LIB_SORT_AZ, 3, 4 }
ui.SORT_LABELS = {
    [1] = "A-Z",
    [2] = "Recent",
    [3] = "Author",
    [4] = "Unread",
}

ui.lib = {
    tabs = {
        { id = "home",    label = "Home" },
        { id = "library", label = "Library" },
        { id = "shelves", label = "Shelves" },
        { id = "stores",  label = "Get Books" },
    },
    headerTools = {
        { id = "search",   label = "Search" },
        { id = "sort",     label = "Sort" },
        { id = "storage",  label = "Storage" },
        { id = "settings", label = "Settings" },
    },
    tab = "home",
    drill = nil,
    focusZone = "list",
    headerToolIdx = 1,
    selByTab = { home = 1, library = 1, shelves = 1, stores = 1 },
    drillSel = 1,
    rows = {},
    scrollTop = 1,
    sortToast = nil,
    sortToastUntil = 0,
    letterBadge = nil,
    letterBadgeUntil = 0,
    lastMoveMs = 0,
    rapidMoves = 0,
}

function ui.getFocusedLibraryRow()
    local rows = ui.lib.rows
    if not rows or #rows == 0 then return nil end
    local idx = max(1, min(#rows, selectedBookIdx or 1))
    return rows[idx]
end

function ui.getFocusedLibraryBook()
    local row = ui.getFocusedLibraryRow()
    if row and row.kind == "book" then
        return row.book
    end
    return nil
end

function ui.isBookFinished(book)
    if not book then return false end
    local st = state.books[book.title]
    return (st ~= nil) and (st.finished == true or (st.pct or 0) >= 0.995)
end

function ui.isBookReading(book)
    if not book then return false end
    local st = state.books[book.title]
    return (st ~= nil) and (not st.finished) and ((st.pct or 0) > 0.005) and ((st.pct or 0) < 0.995)
end

function ui.isBookUnread(book)
    if not book then return true end
    return (not ui.isBookFinished(book)) and (not ui.isBookReading(book))
end

function ui.matchesLibFilter(book)
    if not ui.libFilter or #ui.libFilter == 0 then return true end
    local needle = lower(ui.libFilter)
    local hay = lower((book.title or "") .. " " .. (book.subtitle or "") .. " " .. (book.author or ""))
    return find(hay, needle, 1, true) ~= nil
end

function ui.selectUnifiedTab(tabId)
    ui.lib.tab = tabId
    ui.lib.drill = nil
    ui.lib.focusZone = "list"
    libScrollTop = 1
    refreshVisibleBooks()
end

function ui.stepUnifiedTab(delta)
    local tabs = ui.lib.tabs
    local cur = 1
    for i = 1, #tabs do
        if tabs[i].id == ui.lib.tab then
            cur = i
            break
        end
    end
    local nextIdx = max(1, min(#tabs, cur + delta))
    if nextIdx ~= cur then
        ui.selectUnifiedTab(tabs[nextIdx].id)
    end
end

function ui.cycleLibSort()
    local curIdx = 1
    for i = 1, #ui.SORT_ORDER do
        if ui.SORT_ORDER[i] == state.libSort then
            curIdx = i
            break
        end
    end
    local nextSort = ui.SORT_ORDER[(curIdx % #ui.SORT_ORDER) + 1]
    state.libSort = nextSort
    ui.lib.sortToast = "Sorted: " .. (ui.SORT_LABELS[nextSort] or "A-Z")
    ui.lib.sortToastUntil = pd.getCurrentTimeMilliseconds() + 1600
    flushStateToDisk()
    refreshVisibleBooks()
end

function ui.activateHeaderTool(toolId, keepHeaderFocusOnSort)
    if toolId == "search" then
        ui.lib.focusZone = "list"
        ui.promptLibrarySearch()
    elseif toolId == "sort" then
        if not keepHeaderFocusOnSort then
            ui.lib.focusZone = "list"
        end
        ui.cycleLibSort()
    elseif toolId == "storage" then
        ui.lib.focusZone = "list"
        ui.openStorageModal()
    elseif toolId == "settings" then
        ui.lib.focusZone = "list"
        settingsSelectedRow = 1
        settingsScrollTop = 1
        openModal(MODAL_SETTINGS)
    end
end

function ui.rebuildUnifiedLibraryRows()
    local lib = ui.lib
    local rows = {}
    local flatBooks = {}
    local allVis = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        if calibre.isBookVisible(b) then
            insert(allVis, b)
        end
    end

    if lib.tab == "home" then
        local reading = {}
        local rest = {}
        for i = 1, #allVis do
            local b = allVis[i]
            if ui.matchesLibFilter(b) then
                if ui.isBookReading(b) then
                    insert(reading, b)
                else
                    insert(rest, b)
                end
            end
        end
        table.sort(reading, function(a, b)
            local ra = (state.books[a.title] and state.books[a.title].lastReadAt) or 0
            local rb = (state.books[b.title] and state.books[b.title].lastReadAt) or 0
            if ra ~= rb then return ra > rb end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
        table.sort(rest, function(a, b)
            local ra = (state.books[a.title] and state.books[a.title].lastReadAt) or 0
            local rb = (state.books[b.title] and state.books[b.title].lastReadAt) or 0
            if ra ~= rb then return ra > rb end
            local aa = a.addedAt or 0
            local ab = b.addedAt or 0
            if aa ~= ab then return aa > ab end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
        for i = 1, #reading do
            if #rows >= 12 then break end
            insert(rows, { kind = "book", book = reading[i], tag = "Reading" })
            insert(flatBooks, reading[i])
        end
        for i = 1, #rest do
            if #rows >= 12 then break end
            insert(rows, { kind = "book", book = rest[i], tag = "Recent" })
            insert(flatBooks, rest[i])
        end
    elseif lib.tab == "library" then
        local list = {}
        for i = 1, #allVis do
            local b = allVis[i]
            if ui.matchesLibFilter(b) then
                insert(list, b)
            end
        end
        ui.sortBookSlice(list)
        for i = 1, #list do
            insert(rows, { kind = "book", book = list[i] })
            insert(flatBooks, list[i])
        end
    elseif lib.tab == "shelves" then
        if lib.drill then
            local list = {}
            local dk = lib.drill.kind
            local dname = lib.drill.name
            for i = 1, #allVis do
                local b = allVis[i]
                if ui.matchesLibFilter(b) then
                    local ok = false
                    if dk == "reading" then
                        ok = ui.isBookReading(b)
                    elseif dk == "unread" then
                        ok = ui.isBookUnread(b)
                    elseif dk == "finished" then
                        ok = ui.isBookFinished(b)
                    elseif dk == "custom" then
                        ok = (calibre.getBookFolder(b.title) == dname)
                    end
                    if ok then insert(list, b) end
                end
            end
            ui.sortBookSlice(list)
            for i = 1, #list do
                insert(rows, { kind = "book", book = list[i] })
                insert(flatBooks, list[i])
            end
        else
            local readingList, unreadList, finishedList = {}, {}, {}
            for i = 1, #allVis do
                local b = allVis[i]
                if ui.isBookReading(b) then
                    insert(readingList, b)
                elseif ui.isBookFinished(b) then
                    insert(finishedList, b)
                else
                    insert(unreadList, b)
                end
            end
            table.sort(readingList, function(a, b)
                local ra = (state.books[a.title] and state.books[a.title].lastReadAt) or 0
                local rb = (state.books[b.title] and state.books[b.title].lastReadAt) or 0
                if ra ~= rb then return ra > rb end
                return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
            end)
            local needle = (ui.libFilter and #ui.libFilter > 0) and lower(ui.libFilter) or ""
            local function shelfMatches(label, arr)
                if #needle == 0 then return true end
                if find(lower(label or ""), needle, 1, true) then return true end
                for k = 1, #arr do
                    if ui.matchesLibFilter(arr[k]) then return true end
                end
                return false
            end
            local function topThree(arr)
                local out = {}
                for k = 1, min(3, #arr) do out[k] = arr[k] end
                return out
            end
            if shelfMatches("Reading", readingList) then
                insert(rows, { kind = "shelf", target = { kind = "reading" },  label = "Reading",  subtitle = "In progress", count = #readingList,  previewBooks = topThree(readingList) })
            end
            if shelfMatches("Unread", unreadList) then
                insert(rows, { kind = "shelf", target = { kind = "unread" },   label = "Unread",   subtitle = "Not started", count = #unreadList,   previewBooks = topThree(unreadList) })
            end
            if shelfMatches("Finished", finishedList) then
                insert(rows, { kind = "shelf", target = { kind = "finished" }, label = "Finished", subtitle = "Completed",   count = #finishedList, previewBooks = topThree(finishedList) })
            end
            for fi = 1, #state.folders do
                local fname = state.folders[fi]
                local fBooks = {}
                for i = 1, #allVis do
                    if calibre.getBookFolder(allVis[i].title) == fname then
                        insert(fBooks, allVis[i])
                    end
                end
                if shelfMatches(fname, fBooks) then
                    insert(rows, { kind = "shelf", target = { kind = "custom", name = fname }, label = fname, subtitle = "Custom shelf", count = #fBooks, previewBooks = topThree(fBooks) })
                end
            end
            if #needle == 0 and #state.folders < MAX_CUSTOM_FOLDERS then
                insert(rows, { kind = "new-shelf", label = "+ New Shelf", subtitle = "Create a custom shelf" })
            end
        end
    else
        local cards = ui.storeHubCards or {}
        for i = 1, #cards do
            insert(rows, { kind = "store-card", card = cards[i] })
        end
    end

    lib.rows = rows
    visibleBooks = flatBooks
    if ui.cover then
        ui.cover.prewarmPending = true
        ui.cover.scanDone = false
    end
end

function ui.focusBookInLibrary(targetBook, preferLibraryTab)
    if not targetBook or not ui.lib then return false end
    local targetPath = targetBook.path
    local targetTitle = targetBook.title

    local function findRowIndex()
        local rows = ui.lib.rows or {}
        for i = 1, #rows do
            local r = rows[i]
            if r and r.kind == "book" and r.book then
                if (targetPath and r.book.path == targetPath) or (targetTitle and r.book.title == targetTitle) then
                    return i
                end
            end
        end
        return nil
    end

    local function applyFound(idx)
        selectedBookIdx = idx
        ui.lib.focusZone = "list"
        ui.lib.letterBadge = nil
        syncLibrarySelection(false)
        setupMenus()
        wakeDisplay()
        return true
    end

    -- 0. When jumping straight to a newly downloaded book, open the Library tab directly.
    if preferLibraryTab then
        ui.lib.tab = "library"
        ui.lib.drill = nil
        ui.lib.focusZone = "list"
        if ui.libFilter and #ui.libFilter > 0 then ui.libFilter = "" end
        libScrollTop = 1
        ui.rebuildUnifiedLibraryRows()
        local libIdx = findRowIndex()
        if libIdx then return applyFound(libIdx) end
    end

    -- 1. Prefer the book's updated position inside the current tab / shelf view
    local idx = findRowIndex()
    if idx then return applyFound(idx) end

    -- 2. If an active search filter hid the book, clear it and re-check
    if ui.libFilter and #ui.libFilter > 0 then
        ui.libFilter = ""
        ui.rebuildUnifiedLibraryRows()
        idx = findRowIndex()
        if idx then return applyFound(idx) end
    end

    -- 3. Book graduated out of its previous shelf (e.g. Unread -> Reading) or came from Get Books:
    --    check Home first, then fall back to the full Library tab.
    local fallbacks = { "home", "library" }
    for fi = 1, #fallbacks do
        ui.lib.tab = fallbacks[fi]
        ui.lib.drill = nil
        ui.lib.focusZone = "list"
        libScrollTop = 1
        ui.rebuildUnifiedLibraryRows()
        idx = findRowIndex()
        if idx then return applyFound(idx) end
    end

    return false
end

function ui.getFastScrollLetter(book)
    if not book then return nil end
    local raw
    if state.libSort == ui.LIB_SORT_AUTHOR then
        raw = book.author or book.subtitle or ""
    else
        raw = book.title or ""
    end
    local ch = string.match(raw, "[%a%d]")
    if not ch then return "#" end
    local up = string.upper(ch)
    if string.match(up, "%a") then
        return up
    end
    return "#"
end

function ui.maybeShowFastScrollBadge(fromCrank)
    local lib = ui.lib
    if not lib then return end
    local inSortableView = (lib.tab == "library") or (lib.tab == "shelves" and lib.drill ~= nil)
    local isAlphaSort = (state.libSort ~= LIB_SORT_RECENT and state.libSort ~= ui.LIB_SORT_UNREAD)
    if not inSortableView or not isAlphaSort or #(lib.rows or {}) < 6 then
        lib.letterBadge = nil
        lib.rapidMoves = 0
        return
    end
    local now = pd.getCurrentTimeMilliseconds()
    if fromCrank then
        lib.rapidMoves = 2
    else
        if now - (lib.lastMoveMs or 0) <= 380 then
            lib.rapidMoves = (lib.rapidMoves or 0) + 1
        else
            lib.rapidMoves = 1
        end
    end
    lib.lastMoveMs = now
    if lib.rapidMoves >= 2 then
        local focused = ui.getFocusedLibraryBook()
        local letter = ui.getFastScrollLetter(focused)
        if letter then
            lib.letterBadge = letter
            lib.letterBadgeUntil = now + 750
            isDirty = true
        end
    end
end

ui.search = {
    bookPath = nil,
    query = "",
    lowerQuery = "",
    scanning = false,
    scanOffset = 0,
    prevTail = "",
    results = {},
    truncated = false,
}

function ui.isFooterSettingRow(row)
    return row == 1 or row == 2
end

function ui.getTypoDockTargetY(row)
    return ui.isFooterSettingRow(row) and 6 or 178
end

function ui.resetBookSearch(bookPath)
    ui.search.bookPath = bookPath
    ui.search.query = ""
    ui.search.lowerQuery = ""
    ui.search.scanning = false
    ui.search.scanOffset = 0
    ui.search.prevTail = ""
    ui.search.results = {}
    ui.search.truncated = false
end

function ui.startBookSearch(query)
    local trimmed = gsub(query or "", "^%s*(.-)%s*$", "%1")
    if #trimmed == 0 then return end
    ui.search.bookPath = currentBook and currentBook.path or nil
    ui.search.query = trimmed
    ui.search.lowerQuery = lower(trimmed)
    ui.search.scanning = (not isXTC) and (bookFile ~= nil) and (bookLength > 0)
    ui.search.scanOffset = 0
    ui.search.prevTail = ""
    ui.search.results = {}
    ui.search.truncated = false
    navSelectedRow = 1
    navScrollTop = 1
    anim.listInit = false
    wakeDisplay()
end

function ui.stepBookSearch()
    local s = ui.search
    if not s.scanning or not bookFile or isXTC or bookLength <= 0 then
        s.scanning = false
        return
    end
    local q = s.lowerQuery
    local qLen = #q
    if qLen == 0 then
        s.scanning = false
        return
    end
    local chunkBudget = 32 * 1024
    local remaining = bookLength - s.scanOffset
    if remaining <= 0 then
        s.scanning = false
        wakeDisplay()
        return
    end
    local toRead = min(chunkBudget, remaining)
    bookFile:seek(textStartOffset + s.scanOffset)
    local raw = bookFile:read(toRead) or ""
    if #raw == 0 then
        s.scanning = false
        wakeDisplay()
        return
    end

    local tailLen = #s.prevTail
    local combined = (tailLen > 0) and (s.prevTail .. raw) or raw
    local lowCombined = lower(combined)
    local searchFrom = 1
    local lastHitByte = (#s.results > 0) and s.results[#s.results].byte or -999

    while #s.results < 50 do
        local hitStart = find(lowCombined, q, searchFrom, true)
        if not hitStart then break end
        local absByte = (s.scanOffset - tailLen) + hitStart
        if absByte >= 1 and absByte <= bookLength and (absByte - lastHitByte) >= 24 then
            local snipStart = max(1, hitStart - 16)
            local snipEnd = min(#combined, hitStart + qLen + 26)
            local snip = sub(combined, snipStart, snipEnd)
            snip = gsub(snip, "[\1-\31]+", " ")
            snip = gsub(snip, "%s+", " ")
            snip = gsub(snip, "^%s*(.-)%s*$", "%1")
            local pct = floor((absByte / max(1, bookLength)) * 100)
            insert(s.results, {
                byte = absByte,
                pct = pct,
                snippet = snip
            })
            lastHitByte = absByte
        end
        searchFrom = hitStart + max(1, qLen)
    end

    s.scanOffset = s.scanOffset + #raw
    if #s.results >= 50 then
        s.truncated = (s.scanOffset < bookLength)
        s.scanning = false
    elseif s.scanOffset >= bookLength then
        s.scanning = false
    else
        local keep = min(#raw, max(48, qLen + 24))
        s.prevTail = sub(raw, #raw - keep + 1)
    end
    isDirty = true
end

function ui.promptBookSearch()
    if isXTC then return end
    keyboardPrompt.active = true
    keyboardPrompt.title = "Search Book"
    keyboardPrompt.hint = "Enter word or phrase"
    pd.keyboard.textChangedCallback = function()
        isDirty = true
    end
    pd.keyboard.keyboardWillHideCallback = function(pressedOK)
        keyboardPrompt.active = false
        pd.keyboard.textChangedCallback = nil
        if pressedOK then
            local q = pd.keyboard.text or ""
            q = gsub(q, "^%s*(.-)%s*$", "%1")
            if #q > 0 then
                ui.startBookSearch(q)
            end
        end
        wakeDisplay()
    end
    pd.keyboard.show(ui.search.query or "")
    wakeDisplay()
end

function ui.promptLibrarySearch()
    keyboardPrompt.active = true
    keyboardPrompt.title = "Filter Library"
    keyboardPrompt.hint = "Title or author (blank clears)"
    pd.keyboard.textChangedCallback = function()
        isDirty = true
    end
    pd.keyboard.keyboardWillHideCallback = function(pressedOK)
        keyboardPrompt.active = false
        pd.keyboard.textChangedCallback = nil
        if pressedOK then
            local q = pd.keyboard.text or ""
            ui.libFilter = gsub(q, "^%s*(.-)%s*$", "%1")
            selectedBookIdx = 1
            libScrollTop = 1
            refreshVisibleBooks()
        end
        wakeDisplay()
    end
    pd.keyboard.show(ui.libFilter or "")
    wakeDisplay()
end

function ui.openListForShelf(targetTabIdx)
    ui.selectUnifiedTab("library")
end

function ui.toggleLibraryViewMode()
    -- Unified split-pane Library UI is always active; cycle Home <-> Library if invoked
    ui.selectUnifiedTab((ui.lib.tab == "home") and "library" or "home")
end

function ui.invalidateBookCover(bookPath)
    if not bookPath then return end
    if ui.cover.lru[bookPath] ~= nil then
        ui.cover.lru[bookPath] = nil
        ui.cover.used[bookPath] = nil
        ui.cover.count = max(0, (ui.cover.count or 0) - 1)
    end
    if ui.cover.scannedSet then
        ui.cover.scannedSet[bookPath] = nil
    end
    ui.cover.prewarmPending = true
end

function ui.trimCoverCaches()
    ui.cover.lru = {}
    ui.cover.used = {}
    ui.cover.count = 0
    ui.cover.prewarmPending = true
    ui.procCover.lru = {}
    ui.procCover.used = {}
    ui.procCover.count = 0
    collectgarbage("collect")
end

function ui.getBookCoverPath(book)
    if not book or not book.path then return nil end
    if book._covPath then return book._covPath end
    local covPath = "cache/" .. calibre.buildCacheSlug(book.path) .. ".cov"
    book._covPath = covPath
    return covPath
end

ui.lutSaveMeta = { path = nil, sig = nil, len = 0, first = nil, last = nil }

function ui.getBookLutPath(book)
    if not book or not book.path then return nil end
    if book._lutPath then return book._lutPath end
    local lutPath = "cache/" .. calibre.buildCacheSlug(book.path) .. ".lut"
    book._lutPath = lutPath
    return lutPath
end

function ui.saveBookLut(book, sig, lut)
    if not book or not book.path or type(lut) ~= "table" or #lut == 0 then return end
    local lutPath = ui.getBookLutPath(book)
    if not lutPath then return end
    local n = #lut
    local m = ui.lutSaveMeta
    if m.path == lutPath and m.sig == sig and m.len == n and m.first == lut[1] and m.last == lut[n] then
        return
    end
    if not pd.file.isdir("cache") then pd.file.mkdir("cache") end
    local f = pd.file.open(lutPath, pd.file.kFileWrite)
    if not f then return end
    local ok, encoded = pcall(json.encode, { key = sig, lut = lut })
    if ok and encoded and #encoded > 0 then
        f:write(encoded)
        m.path = lutPath
        m.sig = sig
        m.len = n
        m.first = lut[1]
        m.last = lut[n]
    end
    f:close()
end

function ui.loadBookLut(book, expectedSig)
    if not book or not book.path or not expectedSig then return nil end
    local lutPath = ui.getBookLutPath(book)
    if not lutPath or not pd.file.exists(lutPath) then return nil end
    local f = pd.file.open(lutPath)
    if not f then return nil end
    local sz = pd.file.getSize(lutPath) or 0
    if sz <= 0 or sz > 65536 then
        f:close()
        return nil
    end
    local raw = f:read(sz)
    f:close()
    if not raw or #raw == 0 then return nil end
    local ok, dec = pcall(json.decode, raw)
    if ok and type(dec) == "table" and dec.key == expectedSig and type(dec.lut) == "table" and #dec.lut > 0 then
        local n = #dec.lut
        local m = ui.lutSaveMeta
        m.path = lutPath
        m.sig = expectedSig
        m.len = n
        m.first = dec.lut[1]
        m.last = dec.lut[n]
        return dec.lut
    end
    return nil
end

function ui.materializeCoverSidecar(book, coverObj)
    if not book or not coverObj or not coverObj.b or #coverObj.b == 0 then return end
    if calibre.getBuiltinCoverAsset(book) then return end
    if not pd.file.isdir("cache") then pd.file.mkdir("cache") end
    local covPath = ui.getBookCoverPath(book)
    if not covPath then return end
    local existingSize = pd.file.exists(covPath) and (pd.file.getSize(covPath) or 0) or 0
    if existingSize <= 64 then
        local f = pd.file.open(covPath, pd.file.kFileWrite)
        if f then
            local payload = format('{"w":%d,"h":%d,"b":"%s"}', coverObj.w, coverObj.h, coverObj.b)
            f:write(payload)
            f:close()
        end
    end
    ui.invalidateBookCover(book.path)
end

function ui.writeEmptyCoverSentinel(covPath, srcSize)
    if not covPath then return end
    if not pd.file.isdir("cache") then pd.file.mkdir("cache") end
    local f = pd.file.open(covPath, pd.file.kFileWrite)
    if f then
        if srcSize and srcSize > 0 then
            f:write(format('{"w":0,"h":0,"b":"","s":%d}', floor(srcSize)))
        else
            f:write('{"w":0,"h":0,"b":""}')
        end
        f:close()
    end
end

function ui.needsCoverScan(book)
    if not book or not book.path then return false end
    if calibre.getBuiltinCoverAsset(book) then return false end
    local covPath = ui.getBookCoverPath(book)
    if not covPath then return false end
    if not pd.file.exists(covPath) then return true end
    -- Re-probe stale empty sentinels when an updated .pdb file's size changed (or lacks a size stamp)
    if lower(book.ext or "") == ".pdb" and (pd.file.getSize(covPath) or 0) <= 64 then
        local f = pd.file.open(covPath)
        if f then
            local raw = f:read(128)
            f:close()
            if raw and #raw > 0 then
                local ok, dec = pcall(json.decode, raw)
                if ok and type(dec) == "table" and (tonumber(dec.w) or 0) == 0 then
                    local curSize = pd.file.getSize("books/" .. book.path) or 0
                    if curSize > 0 and tonumber(dec.s) ~= curSize then
                        pd.file.delete(covPath)
                        return true
                    end
                end
            end
        end
    end
    return false
end

function ui.probePdbCoverHeader(pdbPath)
    if not pdbPath or not pd.file.exists(pdbPath) then return nil end
    local f = pd.file.open(pdbPath)
    if not f then return nil end
    local chunks = {}
    local prevTail = ""
    local totalRead = 0
    local sepPos = nil
    while totalRead < 256 * 1024 do
        local c = f:read(32 * 1024)
        if not c or #c == 0 then break end
        local chunkStart = totalRead + 1
        totalRead = totalRead + #c
        local scanStr = (#prevTail > 0) and (prevTail .. c) or c
        local s = find(scanStr, "\n%-%-%-PDB%-%-%-\n")
        if s then
            sepPos = (chunkStart - #prevTail) + s - 1
            local keepLen = sepPos - (chunkStart - 1)
            if keepLen > 0 then insert(chunks, sub(c, 1, keepLen)) end
            break
        else
            insert(chunks, c)
        end
        prevTail = sub(c, -16)
    end
    f:close()
    if #chunks == 0 then return nil end
    local probe = table.concat(chunks)
    chunks = nil
    local cs, ce = find(probe, '"cover"%s*:%s*{')
    if cs and ce then
        local closeBrace = find(probe, "}", ce, true)
        if closeBrace then
            local ok, parsed = pcall(json.decode, sub(probe, ce, closeBrace))
            if ok and type(parsed) == "table" and tonumber(parsed.w) and tonumber(parsed.h) and type(parsed.b) == "string" and #parsed.b > 0 then
                return { w = floor(tonumber(parsed.w)), h = floor(tonumber(parsed.h)), b = parsed.b }
            end
        end
    end
    return nil
end

function ui.extractCoverForBook(book)
    if not book or not book.path then return false end
    if calibre.getBuiltinCoverAsset(book) then return false end
    local covPath = ui.getBookCoverPath(book)
    if not covPath or pd.file.exists(covPath) then return false end
    if not pd.file.isdir("cache") then pd.file.mkdir("cache") end

    local ext = lower(book.ext or "")
    local gotCover = false

    -- 1. Embedded cover in a .pdb file (or already-cached EPUB .pdb)
    if ext == ".pdb" then
        local covObj = ui.probePdbCoverHeader("books/" .. book.path)
        if covObj then
            ui.materializeCoverSidecar(book, covObj)
            gotCover = true
        end
    elseif ext == ".epub" then
        local cachePdb = "cache/" .. calibre.buildCacheSlug(book.path) .. ".pdb"
        if pd.file.exists(cachePdb) then
            local covObj = ui.probePdbCoverHeader(cachePdb)
            if covObj then
                ui.materializeCoverSidecar(book, covObj)
                gotCover = true
            end
        end
    end

    -- 2. Calibre sibling cover.jpg / cover.jpeg / cover.png inside book subfolder
    if not gotCover and folio_c and folio_c.encodeCoverFile then
        local slashPos = nil
        for i = #book.path, 1, -1 do
            if sub(book.path, i, i) == "/" then
                slashPos = i
                break
            end
        end
        if slashPos then
            local dirPrefix = "books/" .. sub(book.path, 1, slashPos)
            local sibNames = { "cover.jpg", "cover.jpeg", "cover.png", "Cover.jpg", "Cover.png" }
            for i = 1, #sibNames do
                local sibPath = dirPrefix .. sibNames[i]
                if pd.file.exists(sibPath) then
                    collectgarbage("collect")
                    if folio_c.encodeCoverFile(sibPath, covPath) then
                        gotCover = true
                        break
                    end
                end
            end
        end
    end

    -- 3. Standalone lightweight EPUB cover extraction (OPF + cover image only, no chapter indexing)
    if not gotCover and ext == ".epub" and folio_c and folio_c.extractEpubCover then
        collectgarbage("collect")
        if folio_c.extractEpubCover("books/" .. book.path, covPath) then
            gotCover = true
        end
    end

    if gotCover then
        ui.invalidateBookCover(book.path)
        return true
    end

    local srcSize = pd.file.getSize("books/" .. book.path) or 0
    ui.writeEmptyCoverSentinel(covPath, srcSize)
    ui.cachePutCover(book.path, false)
    return false
end

function ui.cachePutCover(bookPath, entry)
    if not bookPath then return end
    local c = ui.cover
    c.tick = (c.tick or 0) + 1
    if c.lru[bookPath] == nil then
        if (c.count or 0) >= (c.maxItems or 96) then
            local oldestKey, oldestTick = nil, nil
            for k, t in pairs(c.used) do
                if not oldestTick or t < oldestTick then
                    oldestTick = t
                    oldestKey = k
                end
            end
            if oldestKey then
                c.lru[oldestKey] = nil
                c.used[oldestKey] = nil
                c.count = max(0, (c.count or 1) - 1)
            end
        end
        c.count = (c.count or 0) + 1
    end
    c.lru[bookPath] = entry
    c.used[bookPath] = c.tick
end

-- Pre-scales/centers a cover bitmap ONCE into exact 82x116 split-pane preview art so
-- rendering uses pure 1:1 DMA img:draw() instead of slow per-frame software drawScaled().
function ui.fitCoverToCard(srcImg, srcW, srcH, targetW, targetH)
    if not srcImg then return nil end
    local tw = targetW or 82
    local th = targetH or 116
    local sw = max(1, floor(srcW or tw))
    local sh = max(1, floor(srcH or th))
    if sw == tw and sh == th then
        return srcImg
    end
    local fitted = gfx.image.new(tw, th, gfx.kColorWhite)
    if not fitted then return srcImg end
    gfx.pushContext(fitted)
    local scale = min(tw / sw, th / sh)
    if abs(scale - 1.0) < 0.06 then
        local dx = floor((tw - sw) / 2)
        local dy = floor((th - sh) / 2)
        srcImg:draw(dx, dy)
    else
        local dw = floor(sw * scale)
        local dh = floor(sh * scale)
        local dx = floor((tw - dw) / 2)
        local dy = floor((th - dh) / 2)
        srcImg:drawScaled(dx, dy, scale)
    end
    gfx.popContext()
    return fitted
end

function ui.stepCoverPrewarm()
    if not ui.cover.prewarmPending then return false end
    if hasActiveAnimations() then return false end

    local rows = ui.lib.rows
    if not rows or #rows == 0 then
        ui.cover.prewarmPending = false
        return false
    end

    local function tryWarmBook(b, isFocused)
        if not b or not b.path then return false end
        local cached = ui.cover.lru[b.path]
        if cached == nil then
            local entry = ui.getCoverImage(b, false)
            if not entry then
                ui.getProceduralCoverImage(b, 82, 116, false)
            end
            if isFocused then
                isDirty = true
            end
            return true
        elseif cached == false then
            local procKey = (b.title or "Book") .. "|" .. (b.author or "") .. "|82x116"
            if not ui.procCover.lru[procKey] then
                ui.getProceduralCoverImage(b, 82, 116, false)
                if isFocused then
                    isDirty = true
                end
                return true
            end
        end
        return false
    end

    -- On-demand split-pane prewarm: warm ONLY focused row and +/-2 neighbours
    local center = max(1, min(#rows, selectedBookIdx or 1))
    local offsets = { 0, 1, -1, 2, -2 }
    for oi = 1, #offsets do
        local idx = center + offsets[oi]
        local r = rows[idx]
        if r then
            if r.kind == "book" and r.book then
                if tryWarmBook(r.book, oi == 1) then return true end
            elseif oi == 1 and r.kind == "shelf" and r.previewBooks then
                for pi = 1, #r.previewBooks do
                    if tryWarmBook(r.previewBooks[pi], true) then return true end
                end
            end
        end
    end

    ui.cover.prewarmPending = false
    return false
end

function ui.stepShelfCoverScan(now)
    if ui.cover.scanDone then return end
    if now - (ui.cover.lastScanMs or 0) < 90 then return end
    if hasActiveAnimations() then return end
    ui.cover.lastScanMs = now

    local scanned = ui.cover.scannedSet
    if not scanned then
        scanned = {}
        ui.cover.scannedSet = scanned
    end

    -- Extract covers strictly on-demand for focused row +/-2 (never scans 119+ Flash files)
    local target = nil
    local rows = ui.lib.rows
    if rows and #rows > 0 then
        local center = max(1, min(#rows, selectedBookIdx or 1))
        local offsets = { 0, 1, -1, 2, -2 }
        for oi = 1, #offsets do
            local r = rows[center + offsets[oi]]
            if r and r.kind == "book" and r.book and r.book.path and not scanned[r.book.path] then
                if ui.needsCoverScan(r.book) then
                    target = r.book
                    break
                else
                    scanned[r.book.path] = true
                end
            elseif oi == 1 and r and r.kind == "shelf" and r.previewBooks then
                for pi = 1, #r.previewBooks do
                    local pb = r.previewBooks[pi]
                    if pb and pb.path and not scanned[pb.path] then
                        if ui.needsCoverScan(pb) then
                            target = pb
                            break
                        else
                            scanned[pb.path] = true
                        end
                    end
                end
                if target then break end
            end
        end
    end

    if not target then
        ui.cover.scanDone = true
        return
    end

    local extracted = ui.extractCoverForBook(target)
    scanned[target.path] = true
    if extracted then
        ui.cover.prewarmPending = true
        isDirty = true
        wakeDisplay()
    end
end

function ui.getCoverImage(book, deferDecode)
    if not book or not book.path then return nil, false end
    local cached = ui.cover.lru[book.path]
    if cached ~= nil then
        ui.cover.tick = (ui.cover.tick or 0) + 1
        ui.cover.used[book.path] = ui.cover.tick
        return (cached ~= false) and cached or nil, false
    end

    if deferDecode then
        ui.cover.prewarmPending = true
        return nil, true
    end

    local entry = false
    local covPath = ui.getBookCoverPath(book)
    if covPath and pd.file.exists(covPath) and folio_c and folio_c.blitPdbImage then
        local f = pd.file.open(covPath)
        if f then
            local raw = f:read(8192)
            f:close()
            if raw and #raw > 0 then
                local ok, dec = pcall(json.decode, raw)
                if ok and type(dec) == "table" and tonumber(dec.w) and tonumber(dec.h)
                    and tonumber(dec.w) > 0 and tonumber(dec.h) > 0
                    and type(dec.b) == "string" and #dec.b > 0 then
                    local cw = max(1, min(120, floor(tonumber(dec.w))))
                    local ch = max(1, min(160, floor(tonumber(dec.h))))
                    local img = gfx.image.new(cw, ch, gfx.kColorWhite)
                    if img and folio_c.blitPdbImage(dec.b, cw, ch, img, 0, 0) then
                        local fitted = ui.fitCoverToCard(img, cw, ch, 82, 116)
                        entry = { img = fitted or img, w = 82, h = 116 }
                    end
                end
            end
        end
    end

    -- Native bundled Playdate cover artwork (.pdi compiled from source/images/covers/*.png)
    if not entry then
        local builtinAsset = calibre.getBuiltinCoverAsset(book)
        if builtinAsset then
            local img = gfx.image.new(builtinAsset)
            if img then
                local bw, bh = img:getSize()
                local fitted = ui.fitCoverToCard(img, bw or 82, bh or 116, 82, 116)
                entry = { img = fitted or img, w = 82, h = 116 }
            end
        end
    end

    ui.cachePutCover(book.path, entry)
    return (entry ~= false) and entry or nil, false
end

function ui.hashTitle(str)
    local h = 5381
    local s = str or "Book"
    for i = 1, #s do
        h = (h * 33 + byte(s, i)) % 1000003
    end
    return h
end

function ui.computeShelfScrollX(selIdx, bookCount)
    if not bookCount or bookCount <= 0 then return 0 end
    local cardW = 68
    local gap = 12
    local pitch = cardW + gap
    local padX = 16
    local totalW = padX * 2 + bookCount * cardW + max(0, bookCount - 1) * gap
    local maxScroll = max(0, totalW - SCREEN_W)
    if maxScroll <= 0 then return 0 end
    local clamped = max(1, min(bookCount, selIdx or 1))
    local cardCenter = padX + (clamped - 1) * pitch + (cardW / 2)
    local desired = cardCenter - (SCREEN_W / 2)
    return max(0, min(maxScroll, floor(desired + 0.5)))
end

function ui.sortBookSlice(list)
    if state.libSort == LIB_SORT_RECENT then
        table.sort(list, function(a, b)
            local sa = state.books[a.title]
            local sb = state.books[b.title]
            local ra = (sa and sa.lastReadAt) or 0
            local rb = (sb and sb.lastReadAt) or 0
            if ra ~= rb then return ra > rb end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
    elseif state.libSort == ui.LIB_SORT_AUTHOR then
        table.sort(list, function(a, b)
            local aa = lower(a.author or a.subtitle or "zzz")
            local ab = lower(b.author or b.subtitle or "zzz")
            if aa ~= ab then return aa < ab end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
    elseif state.libSort == ui.LIB_SORT_UNREAD then
        table.sort(list, function(a, b)
            local ra = ui.isBookUnread(a) and 0 or (ui.isBookReading(a) and 1 or 2)
            local rb = ui.isBookUnread(b) and 0 or (ui.isBookReading(b) and 1 or 2)
            if ra ~= rb then return ra < rb end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
    else
        table.sort(list, function(a, b)
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
    end
end

function ui.sliceBooks(list, maxCount)
    local out = {}
    local limit = min(#list, maxCount or ui.HOME_SHELF_LIMIT)
    for i = 1, limit do
        out[i] = list[i]
    end
    return out
end

function ui.getShelfRowItemCount(row)
    if not row then return 0 end
    if row.isStore then
        return #(row.storeCards or ui.storeHubCards)
    end
    if row.isNewFolder then
        return 1
    end
    return #(row.books or {}) + (row.hasViewAll and 1 or 0)
end

function ui.isViewAllSelected(row, idx)
    if not row or not row.hasViewAll then return false end
    return idx == (#(row.books or {}) + 1)
end

function ui.activateStoreHubCard(card)
    if not card then return end
    if card.id == "gutenberg" then
        ui.openStore()
    elseif card.id == "storage" then
        ui.openStorageModal()
    elseif card.id == "add-catalogue" then
        ui.openOpdsPresets()
    elseif card.catalogueId then
        ui.openCalibre(card.catalogueId)
    else
        ui.openCalibre("calibre")
    end
end

function ui.rebuildShelfRows()
    local rows = {}
    local limit = ui.HOME_SHELF_LIMIT or 8
    local hasFilter = (ui.libFilter ~= nil and #ui.libFilter > 0)
    if hasFilter then
        local needle = lower(ui.libFilter)
        local matched = {}
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if calibre.isBookVisible(b) then
                local hay = lower((b.title or "") .. " " .. (b.subtitle or "") .. " " .. (b.author or ""))
                if find(hay, needle, 1, true) then
                    insert(matched, b)
                end
            end
        end
        ui.sortBookSlice(matched)
        insert(rows, {
            tabIdx = 0,
            label = 'Search: "' .. ui.libFilter .. '"',
            books = ui.sliceBooks(matched, limit),
            totalCount = #matched,
            hasViewAll = (#matched > limit),
            viewAllTargetTabIdx = 0,
            isSearchRow = true,
        })
        ui.shelfRowsCache = rows
        if ui.cover then
            ui.cover.scanDone = false
            ui.cover.scanCursor = 1
            ui.cover.scanQueue = nil
        end
        return
    end

    -- 1. Continue Reading (most recently read first, capped to 8 covers)
    local readingBooks = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        if calibre.isBookVisible(b) then
            local bState = state.books[b.title]
            if bState and not bState.finished and bState.pct and bState.pct > 0.005 and bState.pct < 0.995 then
                insert(readingBooks, b)
            end
        end
    end
    if #readingBooks > 0 then
        table.sort(readingBooks, function(a, b)
            local sa = state.books[a.title]
            local sb = state.books[b.title]
            local ra = (sa and sa.lastReadAt) or 0
            local rb = (sb and sb.lastReadAt) or 0
            if ra ~= rb then return ra > rb end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
        insert(rows, {
            tabIdx = -1,
            label = "Reading",
            books = ui.sliceBooks(readingBooks, limit),
            totalCount = #readingBooks,
            hasViewAll = (#readingBooks > limit),
            viewAllTargetTabIdx = -1,
        })
    end

    -- 2. Recently Added (downloaded / sideloaded user books, newest first, capped to 8 covers)
    local addedBooks = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        if calibre.isBookVisible(b) and not b.isBuiltIn then
            insert(addedBooks, b)
        end
    end
    if #addedBooks > 0 then
        table.sort(addedBooks, function(a, b)
            local aa = a.addedAt or 0
            local ab = b.addedAt or 0
            if aa ~= ab then return aa > ab end
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
        insert(rows, {
            tabIdx = ui.TAB_RECENTLY_ADDED,
            label = "Recently Added",
            books = ui.sliceBooks(addedBooks, limit),
            totalCount = #addedBooks,
            hasViewAll = (#addedBooks > limit),
            viewAllTargetTabIdx = 0,
        })
    end

    -- 3. All Books showcase (capped to 8 covers + View All bridge card to Full Catalogue List)
    local allList = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        if calibre.isBookVisible(b) then insert(allList, b) end
    end
    ui.sortBookSlice(allList)
    insert(rows, {
        tabIdx = 0,
        label = "All Books",
        books = ui.sliceBooks(allList, limit),
        totalCount = #allList,
        hasViewAll = (#allList > 0),
        viewAllTargetTabIdx = 0,
    })

    -- 4. Custom Folders (capped to 8 covers each + View All when overflowing)
    for fi = 1, #state.folders do
        local folderName = state.folders[fi]
        local fBooks = {}
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if calibre.isBookVisible(b) and calibre.getBookFolder(b.title) == folderName then
                insert(fBooks, b)
            end
        end
        ui.sortBookSlice(fBooks)
        insert(rows, {
            tabIdx = fi,
            label = folderName,
            books = ui.sliceBooks(fBooks, limit),
            totalCount = #fBooks,
            hasViewAll = (#fBooks > limit),
            viewAllTargetTabIdx = fi,
        })
    end

    -- 5. Stores & Sync fixed-design editorial card hub (zero Wi-Fi overhead on Home)
    insert(rows, {
        tabIdx = ui.TAB_STORES_HUB,
        label = "Stores & Sync",
        books = {},
        totalCount = #ui.storeHubCards,
        isStore = true,
        storeCards = ui.storeHubCards,
    })

    -- 6. + New Folder creation row when custom shelf slots remain
    if #state.folders < MAX_CUSTOM_FOLDERS then
        insert(rows, {
            tabIdx = #state.folders + 1,
            label = "+ New Folder",
            books = {},
            totalCount = 0,
            isNewFolder = true,
        })
    end

    ui.shelfRowsCache = rows
    if ui.cover then
        ui.cover.scanDone = false
        ui.cover.scanCursor = 1
        ui.cover.scanQueue = nil
    end
end

function ui.getActiveShelfRowIndex()
    local rows = ui.shelfRowsCache
    for i = 1, #rows do
        if rows[i].tabIdx == currentTabIdx then
            return i
        end
    end
    return 1
end

function ui.getActiveShelfRow()
    local rows = ui.shelfRowsCache
    if not rows or #rows == 0 then return nil end
    return rows[ui.getActiveShelfRowIndex()]
end

function ui.syncShelfRowScroll(animate)
    local rowIdx = ui.getActiveShelfRowIndex()
    local targetY = (rowIdx - 1) * 132
    local now = pd.getCurrentTimeMilliseconds()
    if animate then
        startTween(anim.shelfScrollY, evalTween(anim.shelfScrollY, now), targetY, 240)
    else
        snapTween(anim.shelfScrollY, targetY)
    end
end

function ui.selectShelfRow(nextRowIdx)
    local rows = ui.shelfRowsCache
    if #rows == 0 then return end
    local clamped = max(1, min(#rows, nextRowIdx))
    local row = rows[clamped]
    if not row or row.tabIdx == currentTabIdx then return end
    local prevTabIdx = currentTabIdx
    currentTabIdx = row.tabIdx
    visibleBooks = row.books or {}
    local itemCount = ui.getShelfRowItemCount(row)
    local savedIdx = ui.shelfBookIndices[currentTabIdx] or 1
    selectedBookIdx = max(1, min(max(1, itemCount), savedIdx))
    syncLibrarySelection(false)
    startTween(anim.shelfLift, 0, 4, 180)
    ui.syncShelfRowScroll(true)
    local prevIsFolder = (prevTabIdx > 0 and prevTabIdx <= #state.folders)
    local nextIsFolder = (currentTabIdx > 0 and currentTabIdx <= #state.folders)
    if prevIsFolder ~= nextIsFolder then
        setupMenus()
    end
    wakeDisplay()
end

function ui.setCoverPattern(patternIdx, inverted)
    if patternIdx == 0 then
        gfx.setColor(inverted and gfx.kColorWhite or gfx.kColorBlack)
        return
    end
    local idx = (patternIdx % #ui.coverPatterns) + 1
    if inverted then
        gfx.setPattern(ui.coverPatternsInv[idx] or ui.coverPatternsInv[2])
    else
        gfx.setPattern(ui.coverPatterns[idx] or ui.coverPatterns[2])
    end
end

function ui.drawProceduralMotif(motifIdx, patternIdx, inverted, motifCount, accentOffset, seed, zx, zy, zw, zh)
    local cx = floor(zx + zw / 2 + accentOffset * 4)
    local cy = floor(zy + zh / 2)
    local minDim = min(zw, zh)
    local inkColor = inverted and gfx.kColorWhite or gfx.kColorBlack

    if motifIdx == 0 then
        -- Overlapping circles
        local r = max(5, floor(minDim * 0.38))
        ui.setCoverPattern(patternIdx, inverted)
        gfx.fillCircleAtPoint(cx - 4, cy, r)
        gfx.setColor(inkColor)
        gfx.drawCircleAtPoint(cx + 5, cy + 1, max(4, r - 2))
    elseif motifIdx == 1 then
        -- Concentric rings
        gfx.setColor(inkColor)
        local maxR = max(6, floor(minDim * 0.44))
        for i = 0, min(3, motifCount - 1) do
            local r = maxR - i * 4
            if r >= 3 then gfx.drawCircleAtPoint(cx, cy, r) end
        end
        gfx.fillCircleAtPoint(cx, cy, 2)
    elseif motifIdx == 2 then
        -- Row of diamonds
        local count = min(3, max(2, motifCount - 1))
        local step = floor(zw / (count + 1))
        local r = max(4, min(8, floor(minDim * 0.28)))
        for i = 1, count do
            local dx = zx + step * i
            ui.setCoverPattern((i % 2 == 1) and 0 or patternIdx, inverted)
            gfx.fillPolygon(dx, cy - r, dx + r, cy, dx, cy + r, dx - r, cy)
        end
    elseif motifIdx == 3 then
        -- Stepped Bauhaus bars
        local count = min(5, motifCount + 1)
        local barW = max(4, floor((zw - 8) / (count * 1.45)))
        local startX = floor(zx + (zw - count * (barW + 3)) / 2)
        for i = 0, count - 1 do
            local bh = max(6, floor(zh * (0.35 + ((i * 37 + seed) % 55) / 100)))
            ui.setCoverPattern((i % 2 == 0) and 0 or patternIdx, inverted)
            gfx.fillRect(startX + i * (barW + 3), zy + zh - bh - 2, barW, bh)
        end
    elseif motifIdx == 4 then
        -- Rising arch (bounded polygon so parent shelf clip rect is preserved)
        local r = max(7, floor(min(zw * 0.40, zh * 0.82)))
        local baseY = zy + zh - 2
        local r7 = floor(r * 0.72)
        ui.setCoverPattern(patternIdx, inverted)
        gfx.fillPolygon(
            cx - r, baseY,
            cx - r7, baseY - r7,
            cx, baseY - r,
            cx + r7, baseY - r7,
            cx + r, baseY
        )
        gfx.setColor(inkColor)
        gfx.drawLine(cx - r, baseY, cx + r, baseY)
        gfx.drawLine(cx - r, baseY, cx - r7, baseY - r7)
        gfx.drawLine(cx - r7, baseY - r7, cx, baseY - r)
        gfx.drawLine(cx, baseY - r, cx + r7, baseY - r7)
        gfx.drawLine(cx + r7, baseY - r7, cx + r, baseY)
    else
        -- 4x2 Swiss grid blocks
        local cell = max(4, min(7, floor(minDim / 2.6)))
        local gx = floor(zx + (zw - 4 * (cell + 2)) / 2)
        local gy = floor(zy + (zh - 2 * (cell + 2)) / 2)
        gfx.setColor(inkColor)
        for r = 0, 1 do
            for c = 0, 3 do
                local bit = floor(seed / (2 ^ (r * 4 + c))) % 2
                local px = gx + c * (cell + 2)
                local py = gy + r * (cell + 2)
                if bit == 1 then
                    gfx.fillRect(px, py, cell, cell)
                else
                    gfx.drawRect(px, py, cell, cell)
                end
            end
        end
    end
    gfx.setColor(gfx.kColorBlack)
end

function ui.drawEditorialCover(book, x, y, w, h)
    local titleTxt = sanitizeDisplayText(book.title or "Untitled")
    local authorTxt = sanitizeDisplayText(book.author or book.subtitle or "")
    local seed = ui.hashTitle((book.title or "Book") .. "|" .. (book.author or ""))
    local function nextInt(mod)
        seed = (seed * 1103515245 + 12345) % 2147483647
        return seed % mod
    end

    local archetype = nextInt(6)
    local patternIdx = nextInt(6)
    local motifIdx = nextInt(6)
    local borderStyle = nextInt(4)
    local inverted = (nextInt(100) < 28)
    local _serifTitle = nextInt(100)
    local _bandRatio = nextInt(19)
    local motifCount = 2 + nextInt(4)
    local accentOffset = nextInt(3) - 1
    local spineW = 7 + nextInt(5)

    local paperColor = inverted and gfx.kColorBlack or gfx.kColorWhite
    local inkColor = inverted and gfx.kColorWhite or gfx.kColorBlack

    gfx.setColor(paperColor)
    gfx.fillRect(x, y, w, h)

    local tx, ty, tw, th, align = x + 4, y + 8, w - 8, h - 24, kTextAlignment.center

    if archetype == 0 then
        -- Tri-Band Pelican jacket
        local topH = floor(h * 0.20)
        local botH = floor(h * 0.24)
        ui.setCoverPattern(patternIdx, inverted)
        gfx.fillRect(x, y, w, topH)
        gfx.fillRect(x, y + h - botH, w, botH)
        gfx.setColor(inkColor)
        gfx.fillRect(x, y + topH, w, 2)
        gfx.fillRect(x, y + h - botH - 2, w, 2)
        gfx.setColor(paperColor)
        gfx.fillRect(x + floor(w / 2) - 10, y + h - botH + 4, 20, botH - 8)
        gfx.setColor(inkColor)
        local dmX = x + floor(w / 2)
        local dmY = y + h - floor(botH / 2)
        gfx.fillPolygon(dmX, dmY - 4, dmX + 4, dmY, dmX, dmY + 4, dmX - 4, dmY)
        tx, ty, tw, th, align = x + 4, y + topH + 4, w - 8, h - topH - botH - 8, kTextAlignment.center
    elseif archetype == 1 then
        -- Bauhaus Geometric
        local splitY = y + floor(h * 0.56)
        gfx.setColor(inkColor)
        gfx.drawLine(x + 4, splitY, x + w - 4, splitY)
        ui.drawProceduralMotif(motifIdx, patternIdx, inverted, motifCount, accentOffset, seed, x + 5, splitY + 3, w - 10, (y + h) - splitY - 5)
        tx, ty, tw, th, align = x + 8, y + 5, w - 13, floor(h * 0.50), kTextAlignment.left
    elseif archetype == 2 then
        -- Archival Spine & Rule
        ui.setCoverPattern((patternIdx == 4) and 0 or patternIdx, inverted)
        gfx.fillRect(x, y, spineW, h)
        gfx.setColor(inkColor)
        gfx.drawLine(x + spineW, y, x + spineW, y + h)
        local ruleY = y + h - 22
        gfx.drawLine(x + spineW + 3, ruleY, x + w - 4, ruleY)
        ui.drawProceduralMotif(motifIdx, patternIdx, inverted, motifCount, 0, seed, x + spineW + 3, ruleY + 2, w - spineW - 6, 18)
        tx, ty, tw, th, align = x + spineW + 4, y + 6, w - spineW - 7, h - 30, kTextAlignment.left
    elseif archetype == 3 then
        -- Framed Monograph
        gfx.setColor(inkColor)
        gfx.drawRect(x + 3, y + 3, w - 6, h - 6)
        if borderStyle == 1 or borderStyle == 3 then
            gfx.drawRect(x + 6, y + 6, w - 12, h - 12)
        elseif borderStyle == 2 then
            gfx.fillRect(x + 3, y + 3, 4, 4)
            gfx.fillRect(x + w - 7, y + 3, 4, 4)
            gfx.fillRect(x + 3, y + h - 7, 4, 4)
            gfx.fillRect(x + w - 7, y + h - 7, 4, 4)
        end
        ui.drawProceduralMotif(motifIdx, patternIdx, inverted, motifCount, accentOffset, seed, x + 8, y + h - 30, w - 16, 20)
        tx, ty, tw, th, align = x + 7, y + 9, w - 14, h - 41, kTextAlignment.center
    elseif archetype == 4 then
        -- Diagonal Poster Wedge
        ui.setCoverPattern(patternIdx, inverted)
        gfx.fillTriangle(x + floor(w * 0.28), y + h, x + w, y + floor(h * 0.44), x + w, y + h)
        gfx.setColor(inkColor)
        gfx.fillRect(x + 6, y + 5, w - 11, 3)
        tx, ty, tw, th, align = x + 8, y + 12, w - 13, floor(h * 0.50), kTextAlignment.left
    else
        -- Woodcut Patterned Weave Cartouche
        ui.setCoverPattern((patternIdx == 0) and 1 or patternIdx, inverted)
        gfx.fillRect(x, y, w, h)
        gfx.setColor(paperColor)
        gfx.fillRect(x + 5, y + 8, w - 10, h - 20)
        gfx.setColor(inkColor)
        gfx.drawRect(x + 5, y + 8, w - 10, h - 20)
        tx, ty, tw, th, align = x + 8, y + 12, w - 16, h - 28, kTextAlignment.center
    end

    -- Subtle spine crease (omitted on spine/weave archetypes so text and weave stay crisp)
    if archetype ~= 2 and archetype ~= 5 then
        gfx.setColor(inkColor)
        for cy = y + 3, y + h - 4, 3 do
            gfx.drawPixel(x + 3, cy)
        end
    end

    -- Draw title in unobstructed zone
    setUiMetaFont()
    if inverted then gfx.setImageDrawMode(gfx.kDrawModeFillWhite) end
    gfx.drawTextInRect("*" .. titleTxt .. "*", tx, ty, tw, th, nil, "...", align)
    if (archetype == 2 or archetype == 5) and #authorTxt > 0 and th >= 42 then
        gfx.drawTextInRect(authorTxt, tx, ty + th - UI_META_H, tw, UI_META_H, nil, "...", align)
    end
    gfx.setImageDrawMode(gfx.kDrawModeCopy)
    gfx.setColor(gfx.kColorBlack)
    setUiFont()
end

function ui.getProceduralCoverImage(book, w, h, deferRender)
    local key = (book.title or "Book") .. "|" .. (book.author or "") .. "|" .. w .. "x" .. h
    local pc = ui.procCover
    local cached = pc.lru[key]
    if cached then
        pc.tick = (pc.tick or 0) + 1
        pc.used[key] = pc.tick
        return cached
    end
    if deferRender then
        ui.cover.prewarmPending = true
        return nil
    end

    local img = gfx.image.new(w, h, gfx.kColorWhite)
    if not img then return nil end
    gfx.pushContext(img)
    ui.drawEditorialCover(book, 0, 0, w, h)
    gfx.popContext()

    pc.tick = (pc.tick or 0) + 1
    if pc.lru[key] == nil then
        if (pc.count or 0) >= (pc.maxItems or 64) then
            local oldestKey, oldestTick = nil, nil
            for k, t in pairs(pc.used) do
                if not oldestTick or t < oldestTick then
                    oldestTick = t
                    oldestKey = k
                end
            end
            if oldestKey then
                pc.lru[oldestKey] = nil
                pc.used[oldestKey] = nil
                pc.count = max(0, (pc.count or 1) - 1)
            end
        end
        pc.count = (pc.count or 0) + 1
    end
    pc.lru[key] = img
    pc.used[key] = pc.tick
    return img
end

function ui.startBookOpenAnim(book)
    if not book then return end
    ui.openAnim.active = true
    ui.openAnim.book = book
    ui.openAnim.x = 24
    ui.openAnim.y = 32
    ui.openAnim.w = 84
    ui.openAnim.h = 118
    startTween(anim.bookOpen, 0, 100, 420)
    wakeDisplay()
end

function ui.drawBookOpenOverlay(now)
    if not ui.openAnim.active or not ui.openAnim.book then return end
    evalTween(anim.bookOpen, now)
    local t = anim.bookOpen.active
        and max(0, min(1, (now - anim.bookOpen.startMs) / max(1, anim.bookOpen.dur)))
        or 1
    local sx, sy, sw, sh = ui.openAnim.x, ui.openAnim.y, ui.openAnim.w, ui.openAnim.h

    -- Phase 1 (t = 0..0.58): Lift gently on shelf, nudge right if near left edge so cover has room to swing open
    local liftRaw = min(1, t / 0.24)
    local liftEase = 1 - ((1 - liftRaw) ^ 3)
    local openSpineX = max(sx, min(SCREEN_W - sw - 16, 86))
    local openPageY = max(14, sy - 6)
    local openW = floor(sw * (1 + 0.12 * liftEase) + 0.5)
    local openH = floor(sh * (1 + 0.12 * liftEase) + 0.5)
    local p1X = sx + (openSpineX - sx) * liftEase
    local p1Y = sy + (openPageY - sy) * liftEase

    -- Phase 2 (t = 0.58..1.00): Zoom smoothly into the right-hand open reading page to fill 400x240
    local zoomRaw = (t <= 0.58) and 0 or min(1, (t - 0.58) / 0.42)
    local zoomT = (zoomRaw < 0.5)
        and (2 * zoomRaw * zoomRaw)
        or (1 - ((-2 * zoomRaw + 2) ^ 2) / 2)

    local rx = floor(p1X + (0 - p1X) * zoomT + 0.5)
    local ry = floor(p1Y + (0 - p1Y) * zoomT + 0.5)
    local rw = floor(openW + (SCREEN_W - openW) * zoomT + 0.5)
    local rh = floor(openH + (SCREEN_H - openH) * zoomT + 0.5)

    -- Hinged front cover swings 0 -> 0.94*pi along left spine hinge (t = 0..0.34)
    local coverRaw = min(1, t / 0.34)
    local coverEase = (coverRaw < 0.5)
        and (2 * coverRaw * coverRaw)
        or (1 - ((-2 * coverRaw + 2) ^ 2) / 2)
    local coverAngle = coverEase * (math.pi * 0.94)
    local cosA = math.cos(coverAngle)
    local sinA = math.sin(coverAngle)
    local frontCoverRightW = (cosA > 0) and floor(cosA * rw + 0.5) or 0
    local frontCoverLiftPx = (cosA > 0) and floor(sinA * min(12, rh * 0.1) + 0.5) or 0
    local leftW = (cosA < 0) and floor(math.abs(cosA) * rw * 0.94 + 0.5) or 0
    local leftX = rx - leftW
    local rimPx = (zoomT < 0.85) and 3 or 0
    local foreLines = (zoomT < 0.65) and max(1, floor((1 - zoomT / 0.65) * 3 + 0.5)) or 0

    -- Subtle 1-bit dither veil over the shelf (shelf stays clearly visible during Phase 1)
    gfx.setColor(gfx.kColorBlack)
    gfx.setDitherPattern(max(0.55, 0.92 - (liftEase * 0.12 + zoomT * 0.25)), gfx.image.kDitherTypeBayer4x4)
    gfx.fillRect(0, 0, SCREEN_W, SCREEN_H)

    -- Cast shadow + solid 1-bit hardcover backing rim behind open spread
    gfx.setColor(gfx.kColorBlack)
    if zoomT < 0.9 then
        gfx.setDitherPattern(0.55, gfx.image.kDitherTypeBayer4x4)
        gfx.fillRoundRect(leftX - rimPx + 4, ry - rimPx + 5, leftW + rw + rimPx * 2, rh + rimPx * 2, 3)
        gfx.setColor(gfx.kColorBlack)
    end
    if rimPx > 0 then
        gfx.fillRoundRect(leftX - rimPx, ry - rimPx, leftW + rw + rimPx * 2, rh + rimPx * 2, 3)
    end

    local lineCount = (rh >= 150) and 7 or 5
    local lineGap = max(10, floor((rh - 30) / lineCount))

    -- Left opened page (unfolds left of spine once cover swings past 90 deg, slides off left during Phase 2)
    if leftW > 2 then
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRect(leftX, ry, leftW, rh)
        gfx.setColor(gfx.kColorBlack)
        gfx.drawRect(leftX, ry, leftW, rh)
        if leftW > 20 and foreLines > 0 then
            for fi = 0, min(1, foreLines - 1) do
                gfx.drawLine(leftX + 3 + fi * 3, ry + 2, leftX + 3 + fi * 3, ry + rh - 2)
            end
        end
        if leftW > 26 and zoomT < 0.72 then
            gfx.setDitherPattern(0.65, gfx.image.kDitherTypeBayer4x4)
            local insetL = max(7, floor(leftW * 0.16))
            local insetR = max(6, floor(leftW * 0.14))
            for li = 0, lineCount - 1 do
                local ly = ry + 16 + li * lineGap
                if ly < ry + rh - 10 then
                    local lw = floor((leftW - insetL - insetR) * ((li == lineCount - 1) and 0.58 or 1))
                    if lw > 6 then gfx.fillRect(leftX + insetL, ly, lw, 2) end
                end
            end
            gfx.setColor(gfx.kColorBlack)
        end
        gfx.setDitherPattern(0.75, gfx.image.kDitherTypeBayer4x4)
        gfx.fillRect(max(leftX, rx - 4), ry + 1, min(4, leftW), max(2, rh - 2))
        gfx.setColor(gfx.kColorBlack)
    end

    -- Right open reading page (zoom target for Phase 2 -> fills 400x240)
    gfx.setColor(gfx.kColorWhite)
    gfx.fillRect(rx, ry, rw, rh)
    gfx.setColor(gfx.kColorBlack)
    if zoomT < 0.92 then
        gfx.drawRect(rx, ry, rw, rh)
    end
    if foreLines > 0 then
        for fi = 0, foreLines - 1 do
            local fx = rx + rw - 3 - fi * 3
            if fx > rx + 12 then
                gfx.drawLine(fx, ry + 2, fx, ry + rh - 2)
            end
        end
    end
    if rw > 34 and zoomT < 0.72 then
        gfx.setDitherPattern(0.65, gfx.image.kDitherTypeBayer4x4)
        local insetL = max(8, floor(rw * 0.14))
        local insetR = max(10, floor(rw * 0.16))
        for li = 0, lineCount - 1 do
            local ly = ry + 16 + li * lineGap
            if ly < ry + rh - 10 then
                local ratio = (li == 0) and 0.48 or ((li == lineCount - 1) and 0.64 or 1)
                local lw = floor((rw - insetL - insetR) * ratio)
                if lw > 6 then gfx.fillRect(rx + insetL, ly, lw, (li == 0) and 2 or 1) end
            end
        end
        gfx.setColor(gfx.kColorBlack)
    end

    -- Brief centered book title hint during Phase 2 zoom-in
    if zoomT > 0.25 and zoomT < 0.85 and rw >= 160 then
        setUiFont()
        gfx.setColor(gfx.kColorBlack)
        gfx.drawTextInRect("*" .. sanitizeDisplayText(ui.openAnim.book.title or "") .. "*", rx + 24, ry + floor(rh / 2) - 18, rw - 48, 36, nil, "...", kTextAlignment.center)
    end

    -- Crisp center spine rule dividing the two-page spread
    if leftW > 2 and zoomT < 0.88 then
        gfx.setColor(gfx.kColorBlack)
        gfx.fillRect(rx - 1, ry - rimPx, 2, rh + rimPx * 2)
    end

    -- Three staggered arched paper leaves fluttering right-to-left across the open spine during Phase 1
    if zoomT < 0.55 then
        local leafStarts = { 0.22, 0.32, 0.42 }
        local leafDur = 0.23
        for li = 1, #leafStarts do
            local localT = (t - leafStarts[li]) / leafDur
            if localT > 0.02 and localT < 0.98 then
                local p = (localT < 0.5) and (2 * localT * localT) or (1 - ((-2 * localT + 2) ^ 2) / 2)
                local angle = p * math.pi
                local sine = math.sin(angle)
                local tipOff = floor(math.cos(angle) * rw * 0.94 + 0.5)
                local arch = max(2, floor(sine * min(14, rh * 0.11) + 0.5))
                local shadowW = max(2, floor(sine * 7 + 0.5))
                local tipX = rx + tipOff
                local midX = rx + floor(tipOff * 0.52)
                local topMidY = ry - arch
                local botMidY = ry + rh - floor(arch * 0.8)
                local topTipY = ry - floor(arch * 0.55)
                local botTipY = ry + rh - floor(arch * 0.45)

                -- Trailing underside Bayer dither shadow behind turning leaf
                gfx.setColor(gfx.kColorBlack)
                gfx.setDitherPattern(0.75, gfx.image.kDitherTypeBayer4x4)
                local shX = (tipOff >= 0) and tipX or (tipX - shadowW)
                gfx.fillRect(shX, max(ry, topTipY + 4), shadowW, max(6, rh - 6))

                -- Arched paper leaf polygon sweeping across the center spine
                gfx.setColor(gfx.kColorWhite)
                gfx.fillPolygon(rx, ry, midX, topMidY, tipX, topTipY, tipX, botTipY, midX, botMidY, rx, ry + rh)
                gfx.setColor(gfx.kColorBlack)
                gfx.drawLine(rx, ry, midX, topMidY)
                gfx.drawLine(midX, topMidY, tipX, topTipY)
                gfx.drawLine(tipX, topTipY, tipX, botTipY)
                gfx.drawLine(tipX, botTipY, midX, botMidY)
                gfx.drawLine(midX, botMidY, rx, ry + rh)

                -- Miniature text lines sweeping along the fluttering sheet
                local leafSpan = math.abs(tipOff)
                if leafSpan > 22 then
                    gfx.setDitherPattern(0.62, gfx.image.kDitherTypeBayer4x4)
                    local minLX = min(rx, tipX)
                    local flLines = (rh >= 130) and 5 or 4
                    local flGap = max(10, floor((rh - 24) / flLines))
                    local inset = max(5, floor(leafSpan * 0.18))
                    for lIdx = 0, flLines - 1 do
                        local ly = topTipY + 14 + lIdx * flGap
                        if ly < botTipY - 8 then
                            local lw = floor((leafSpan - inset * 2) * ((lIdx == flLines - 1) and 0.6 or 1))
                            if lw > 6 then gfx.fillRect(minLX + inset, ly, lw, 1) end
                        end
                    end
                    gfx.setColor(gfx.kColorBlack)
                end
            end
        end
    end

    -- Hinged front cover artwork swinging open along the left spine hinge (0 deg -> 90 deg)
    if frontCoverRightW > 2 then
        local coverEntry = ui.getCoverImage(ui.openAnim.book)
        local covImg = (coverEntry and coverEntry.img) or ui.getProceduralCoverImage(ui.openAnim.book, sw - 2, sh - 2)
        local coverTop = ry - floor(frontCoverLiftPx * 0.35)
        gfx.setClipRect(rx + 1, coverTop + 1, max(1, frontCoverRightW - 1), max(1, rh - 2))
        if covImg then
            local cw, ch = covImg:getSize()
            if cw and ch and cw > 0 and ch > 0 then
                covImg:drawScaled(rx + 1, coverTop + 1, frontCoverRightW / cw, (rh - 2) / ch)
            end
        end
        gfx.clearClipRect()
        gfx.setColor(gfx.kColorBlack)
        gfx.setLineWidth(2)
        gfx.drawRect(rx, coverTop, frontCoverRightW, rh)
        gfx.setLineWidth(1)
    end
end

function ui.drawBookCoverCard(book, x, y, cardW, cardH, isFocused, isFinished, pctRatio, deferDecode)
    local rx = floor(x)
    local ry = floor(y)

    -- Tactile cast drop shadow (uniform 68x96 card; focused lifts cleanly with crisp halo)
    gfx.setColor(gfx.kColorBlack)
    if isFocused then
        gfx.fillRoundRect(rx + 2, ry + 3, cardW, cardH, 3)
    else
        gfx.fillRect(rx + 1, ry + 2, cardW, cardH)
    end

    gfx.setColor(gfx.kColorWhite)
    gfx.fillRect(rx, ry, cardW, cardH)

    -- Pre-scaled 66x94 1-bit cover thumbnail or cached procedural bitmap (1:1 DMA draw at 50fps)
    local coverEntry, coverDeferred = ui.getCoverImage(book, deferDecode)
    if coverEntry and coverEntry.img then
        coverEntry.img:draw(rx + 1, ry + 1)
    elseif coverDeferred then
        local procImg = ui.getProceduralCoverImage(book, cardW - 2, cardH - 2, true)
        if procImg then
            procImg:draw(rx + 1, ry + 1)
        else
            -- Lightweight zero-hitch editorial placeholder while idle pre-warmer decodes cover
            gfx.setColor(gfx.kColorBlack)
            gfx.drawLine(rx + 4, ry + 2, rx + 4, ry + cardH - 3)
            gfx.drawRect(rx + 9, ry + 12, cardW - 15, cardH - 28)
        end
    else
        local procImg = ui.getProceduralCoverImage(book, cardW - 2, cardH - 2, deferDecode)
        if procImg then
            procImg:draw(rx + 1, ry + 1)
        elseif deferDecode then
            gfx.setColor(gfx.kColorBlack)
            gfx.drawLine(rx + 4, ry + 2, rx + 4, ry + cardH - 3)
            gfx.drawRect(rx + 9, ry + 12, cardW - 15, cardH - 28)
        else
            ui.drawEditorialCover(book, rx + 1, ry + 1, cardW - 2, cardH - 2)
        end
    end

    -- Crisp 1-bit reading progress bar docked at bottom edge of started/finished covers
    -- (replaces bookmark ribbon, which is reserved for saved bookmarks in Folio)
    if isFinished or (pctRatio and pctRatio > 0.005) then
        local barH = 7
        local by = ry + cardH - barH - 1
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRect(rx + 1, by, cardW - 2, barH)
        gfx.setColor(gfx.kColorBlack)
        gfx.drawLine(rx + 1, by, rx + cardW - 2, by)
        local trackX = rx + 5
        local trackY = by + 2
        local trackW = cardW - 10
        gfx.drawRect(trackX, trackY, trackW, 3)
        local ratio = isFinished and 1 or max(0.06, min(1, pctRatio or 0))
        local fillW = isFinished and max(1, trackW - 2) or max(2, floor((trackW - 2) * ratio + 0.5))
        gfx.fillRect(trackX + 1, trackY + 1, fillW, 1)
    end

    -- Crisp outer frame (+ Playdate 2px offset focus halo; spine crease drawn inside cover art)
    gfx.setColor(gfx.kColorBlack)
    if coverEntry and coverEntry.img then
        gfx.drawLine(rx + 3, ry + 1, rx + 3, ry + cardH - 2)
    end
    if isFocused then
        gfx.setLineWidth(2)
        gfx.drawRoundRect(rx, ry, cardW, cardH, 2)
        gfx.drawRoundRect(rx - 3, ry - 3, cardW + 6, cardH + 6, 4)
        gfx.setLineWidth(1)
    else
        gfx.drawRect(rx, ry, cardW, cardH)
    end
end

function ui.drawTypographySampleCard(barIsTop)
    local cardY = barIsTop and 68 or 34
    local cardH = 136
    ui.drawCard(14, cardY, 372, cardH)

    local padX = max(8, floor(config.marginX * 0.7))
    local sampleText = "It was the best of times, it was the crispest of ink on reflective daylight paper—every margin and line space updating live."
    local previewY = cardY + 8
    local footerH = (state.footerMode == 5) and 0 or (state.hudLarge and 22 or 16)
    local textH = cardH - 14 - footerH

    if state.guideDots then
        gfx.setColor(gfx.kColorBlack)
        gfx.fillRect(14 + padX - 4, previewY + 4, 2, 2)
        gfx.fillRect(14 + 372 - padX + 2, previewY + 4, 2, 2)
    end

    if readerFont then
        gfx.setFont(readerFont)
    else
        setUiFont()
    end
    gfx.setColor(gfx.kColorBlack)
    gfx.drawTextInRect(sampleText, 14 + padX, previewY, 372 - padX * 2, textH, config.lineSpacing, "...", kTextAlignment.left)

    if state.footerMode ~= 5 then
        local fy = cardY + cardH - footerH - 2
        if state.hudLarge then setUiHudLargeFont() else setUiMetaFont() end
        local leftTxt = "Chapter 1"
        local rightTxt = (state.footerMode == 4) and "42%"
            or (state.footerMode == 3 and "p.84 · 42%")
            or (state.footerMode == 2 and "42% · 14m in ch.")
            or "42% · 1h 12m left"
        gfx.drawText(leftTxt, 24, fy)
        gfx.drawTextAligned(rightTxt, 376, fy, kTextAlignment.right)
        gfx.fillRect(16, cardY + cardH - 4, 156, 2)
    end
    setUiFont()
end

function ui.drawTypoArrowBox(x, y, w, h, dir, disabled)
    if disabled then
        gfx.setDitherPattern(0.5, gfx.image.kDitherTypeBayer2x2)
    else
        gfx.setColor(gfx.kColorBlack)
    end
    gfx.drawRoundRect(x, y, w, h, 3)
    local cx = x + floor(w / 2)
    local cy = y + floor(h / 2)
    if dir == "up" then
        gfx.fillRect(cx,     cy - 2, 1, 1)
        gfx.fillRect(cx - 1, cy - 1, 3, 1)
        gfx.fillRect(cx - 2, cy,     5, 1)
        gfx.fillRect(cx - 3, cy + 1, 7, 1)
    elseif dir == "down" then
        gfx.fillRect(cx - 3, cy - 1, 7, 1)
        gfx.fillRect(cx - 2, cy,     5, 1)
        gfx.fillRect(cx - 1, cy + 1, 3, 1)
        gfx.fillRect(cx,     cy + 2, 1, 1)
    elseif dir == "left" then
        gfx.fillRect(cx - 2, cy,     1, 1)
        gfx.fillRect(cx - 1, cy - 1, 1, 3)
        gfx.fillRect(cx,     cy - 2, 1, 5)
        gfx.fillRect(cx + 1, cy - 3, 1, 7)
    elseif dir == "right" then
        gfx.fillRect(cx - 1, cy - 3, 1, 7)
        gfx.fillRect(cx,     cy - 2, 1, 5)
        gfx.fillRect(cx + 1, cy - 1, 1, 3)
        gfx.fillRect(cx + 2, cy,     1, 1)
    end
    if disabled then
        gfx.setColor(gfx.kColorBlack)
    end
end

function ui.drawSettingsModal(now)
    local targetBarY = ui.getTypoDockTargetY(settingsSelectedRow)
    if not anim.listInit then
        anim.listInit = true
        snapTween(anim.typoY, targetBarY)
    end
    local slideOffset = floor(evalTween(anim.modalY, now))
    local barIsTop = ui.isFooterSettingRow(settingsSelectedRow)
    local barY = floor(evalTween(anim.typoY, now)) + (barIsTop and -slideOffset or slideOffset)

    -- In Library, render a live reading sample in the open viewport (except on Built-in Books toggle so the shelf previews live)
    if scene == SCENE_LIBRARY and settingsSelectedRow ~= 11 then
        ui.drawTypographySampleCard(barIsTop)
    end

    local rows = {
        { label = "Footer HUD",     val = FOOTER_MODES[state.footerMode],        disabled = false },
        { label = "HUD Size",       val = state.hudLarge and "Large" or "Standard", disabled = (state.footerMode == 5) },
        { label = "Font Family",    val = isXTC and "Fixed (XTC2)" or FONT_FAMILIES[state.fontFamilyIdx].name, disabled = isXTC },
        { label = "Font Size",      val = isXTC and "Fixed (XTC2)" or FONT_SIZES[state.fontSizeIdx].name, disabled = isXTC },
        { label = "Margins",        val = isXTC and "Fixed (XTC2)" or MARGIN_PRESETS[state.marginIdx].name, disabled = isXTC },
        { label = "Line Spacing",   val = isXTC and "Fixed (XTC2)" or SPACING_PRESETS[state.spacingIdx].name, disabled = isXTC },
        { label = "Hyphenation",    val = isXTC and "Baked (XTC2)" or (state.hyphenate and "On" or "Off"), disabled = isXTC },
        { label = "Guide Dots",     val = state.guideDots and "On" or "Off",     disabled = false },
        { label = "Crank Mode",     val = CRANK_MODES[state.crankMode],          disabled = false },
        { label = "Dark Mode",      val = state.darkMode and "Inverted" or "Paper", disabled = false },
        { label = "Built-in Books", val = state.hideBuiltIn and "Hidden" or "Shown", disabled = false },
    }
    local cur = rows[settingsSelectedRow] or rows[1]

    -- Sleek 56px 2-row docked control bar (1:1 parity with Web Simulator)
    ui.drawCard(8, barY, 384, 56)

    -- Row 1 (Left): [▲] [▼] Setting Label
    ui.drawTypoArrowBox(16, barY + 8, 15, 17, "up", false)
    ui.drawTypoArrowBox(34, barY + 8, 15, 17, "down", false)
    gfx.setColor(gfx.kColorBlack)
    uiBoldFont:drawText(cur.label, 54, barY + 7)

    -- Row 1 (Right): [◀] [ Value ] [▶] [B]
    local closeSprite = ui.getButtonSprite("B")
    if closeSprite then
        closeSprite:draw(373, barY + 11)
    end
    local rightArrowX = 353
    ui.drawTypoArrowBox(rightArrowX, barY + 8, 15, 17, "right", cur.disabled)

    local valW = uiBoldFont:getTextWidth(cur.val)
    local pillW = max(56, min(148, valW + 14))
    local pillX = rightArrowX - 4 - pillW
    local pillY = barY + 7
    local pillH = 19
    if cur.disabled then
        gfx.setColor(gfx.kColorBlack)
        gfx.drawRoundRect(pillX, pillY, pillW, pillH, 3)
        uiBoldFont:drawText(cur.val, pillX + floor((pillW - valW) / 2), pillY)
    else
        gfx.setColor(gfx.kColorBlack)
        gfx.fillRoundRect(pillX, pillY, pillW, pillH, 3)
        gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
        uiBoldFont:drawText(cur.val, pillX + floor((pillW - valW) / 2), pillY)
        gfx.setImageDrawMode(gfx.kDrawModeCopy)
    end

    local leftArrowX = pillX - 4 - 15
    ui.drawTypoArrowBox(leftArrowX, barY + 8, 15, 17, "left", cur.disabled)

    -- Subtle 1px dithered divider separating controls from status + button guide
    gfx.setDitherPattern(0.5, gfx.image.kDitherTypeBayer2x2)
    gfx.drawLine(16, barY + 31, 384, barY + 31)
    gfx.setColor(gfx.kColorBlack)

    -- Row 2: Step counter & live preview hint on left, pixel button guide on right (4px bottom margin)
    setUiMetaFont()
    local previewLabel = barIsTop and "Previewing footer" or "Live page preview"
    uiMetaFont:drawText(format("%d/%d · %s", settingsSelectedRow, SETTINGS_ROW_COUNT, previewLabel), 16, barY + 35)
    ui.drawRichText("[U/D] Option · [L/R] Change · [B] Done", 384, barY + 35, kTextAlignment.right)
    setUiFont()
end

ui.MODAL_STORAGE = 8
ui.MODAL_BOOK_END = 9

ui.bookEnd = {
    selected = 1,
    rows = {},
    nextBook = nil,
    nextReason = nil,
    endPullAccum = 0,
}

function ui.findNextBookRecommendation(book)
    if not book then return nil, nil end
    local others = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        if b and b ~= book and b.path ~= book.path and b.title ~= book.title and calibre.isBookVisible(b) then
            insert(others, b)
        end
    end
    if #others == 0 then return nil, nil end

    -- 1. Same Calibre series, next volume in order
    local curSeries = book.series and lower(trimStr(book.series)) or ""
    if #curSeries > 0 then
        local sameSeries = {}
        for i = 1, #others do
            local b = others[i]
            if b.series and lower(trimStr(b.series)) == curSeries then
                insert(sameSeries, b)
            end
        end
        if #sameSeries > 0 then
            table.sort(sameSeries, function(a, b)
                local ia = tonumber(a.seriesIndex) or 1e9
                local ib = tonumber(b.seriesIndex) or 1e9
                if ia ~= ib then return ia < ib end
                return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
            end)
            local curIdx = tonumber(book.seriesIndex)
            local later = {}
            for i = 1, #sameSeries do
                local b = sameSeries[i]
                if curIdx ~= nil then
                    local bi = tonumber(b.seriesIndex)
                    if bi ~= nil and bi > curIdx then
                        insert(later, b)
                    end
                elseif not ui.isBookFinished(b) then
                    insert(later, b)
                end
            end
            local pick = nil
            for i = 1, #later do
                if not ui.isBookFinished(later[i]) then
                    pick = later[i]
                    break
                end
            end
            if not pick then pick = later[1] end
            if pick then
                local idxNum = tonumber(pick.seriesIndex)
                local badge = idxNum and ("Series #" .. tostring(idxNum)) or "Next in series"
                return pick, badge
            end
        end
    end

    -- 2. Next unfinished book in the same custom shelf (A-Z)
    local curFolder = calibre.getBookFolder(book.title)
    if curFolder and #curFolder > 0 then
        local shelfList = {}
        for i = 1, #others do
            local b = others[i]
            if calibre.getBookFolder(b.title) == curFolder and not ui.isBookFinished(b) then
                insert(shelfList, b)
            end
        end
        if #shelfList > 0 then
            table.sort(shelfList, function(a, b)
                return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
            end)
            return shelfList[1], curFolder
        end
    end

    -- 3. Next unfinished book in the Library (A-Z)
    local libList = {}
    for i = 1, #others do
        local b = others[i]
        if not ui.isBookFinished(b) then
            insert(libList, b)
        end
    end
    if #libList > 0 then
        table.sort(libList, function(a, b)
            return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title))
        end)
        return libList[1], "Up next"
    end

    return nil, nil
end

function ui.openBookEndModal()
    if not currentBook then return end
    local alreadyFinished = ui.isBookFinished(currentBook)
    local nextBook, nextReason = ui.findNextBookRecommendation(currentBook)
    local rows = {
        {
            id = "finish_library",
            label = alreadyFinished and "Back to Library" or "Mark Finished & Library",
            badge = alreadyFinished and "Finished" or "Done",
        },
    }
    if nextBook then
        insert(rows, {
            id = "next_book",
            label = "Next: " .. sanitizeDisplayText(nextBook.title or ""),
            badge = nextReason or "Up next",
            book = nextBook,
        })
    end
    insert(rows, {
        id = "keep_reading",
        label = "Keep Reading",
        badge = "Stay",
    })
    ui.bookEnd.rows = rows
    ui.bookEnd.selected = 1
    ui.bookEnd.nextBook = nextBook
    ui.bookEnd.nextReason = nextReason
    ui.bookEnd.endPullAccum = 0
    openModal(ui.MODAL_BOOK_END)
end

function ui.activateBookEndRow()
    local row = ui.bookEnd.rows and ui.bookEnd.rows[ui.bookEnd.selected]
    if not row then
        closeModal()
        return
    end
    if row.id == "keep_reading" then
        closeModal()
        return
    end
    local finishedBook = currentBook
    if finishedBook then
        local st = state.books[finishedBook.title]
        if not st then
            st = { byte = currPageMeta.startByte or 1, pct = 1, bookmarks = {}, lutKey = "", lut = { 1 } }
            state.books[finishedBook.title] = st
        end
        st.finished = true
        st.pct = 1
        st.lastReadAt = (pd.getSecondsSinceEpoch and pd.getSecondsSinceEpoch()) or (st.lastReadAt or 0)
        flushStateToDisk()
    end
    closeModal()
    if row.id == "next_book" and row.book then
        openBook(row.book)
        return
    end
    scene = SCENE_LIBRARY
    refreshVisibleBooks()
    if finishedBook then
        ui.focusBookInLibrary(finishedBook, false)
    else
        setupMenus()
        wakeDisplay()
    end
end

function ui.drawBookEndModal(now)
    local my = floor(evalTween(anim.modalY, now))
    local cardX, cardY, cardW, cardH = 20, 22 + my, 360, 196
    ui.drawCard(cardX, cardY, cardW, cardH)
    setUiFont()
    gfx.drawText("*Book Complete*", cardX + 12, cardY + 9)
    setUiMetaFont()
    gfx.drawTextAligned("100%", cardX + cardW - 12, cardY + 11, kTextAlignment.right)
    gfx.drawLine(cardX + 10, cardY + 28, cardX + cardW - 10, cardY + 28)

    local titleStr = sanitizeDisplayText((currentBook and currentBook.title) or "Book")
    setUiFont()
    gfx.drawTextInRect("*" .. titleStr .. "*", cardX + 12, cardY + 34, cardW - 24, UI_FONT_H + 1, nil, "...", kTextAlignment.left)

    local authorStr = (currentBook and currentBook.author and #currentBook.author > 0) and sanitizeDisplayText(currentBook.author) or nil
    local bmCount = (currentBook and state.books[currentBook.title] and state.books[currentBook.title].bookmarks and #state.books[currentBook.title].bookmarks) or 0
    local metaLine
    if authorStr and bmCount > 0 then
        metaLine = authorStr .. " · " .. tostring(bmCount) .. (bmCount == 1 and " bookmark" or " bookmarks")
    elseif authorStr then
        metaLine = authorStr .. " · Final page"
    elseif bmCount > 0 then
        metaLine = "Final page · " .. tostring(bmCount) .. (bmCount == 1 and " bookmark" or " bookmarks")
    else
        metaLine = "You've reached the final page"
    end
    setUiMetaFont()
    gfx.drawTextInRect(metaLine, cardX + 12, cardY + 52, cardW - 24, UI_META_H + 2, nil, "...", kTextAlignment.left)
    gfx.drawLine(cardX + 10, cardY + 69, cardX + cardW - 10, cardY + 69)

    local rows = ui.bookEnd.rows or {}
    local rowH = 25
    local rowPitch = 29
    local startY = cardY + 76 + ((#rows <= 2) and 14 or 0)
    for i = 1, #rows do
        local row = rows[i]
        local ry = startY + (i - 1) * rowPitch
        local isSel = (i == ui.bookEnd.selected)
        local badgeStr = row.badge or ""
        setUiMetaFont()
        local badgeW = (#badgeStr > 0) and (uiMetaFont:getTextWidth(badgeStr) + 10) or 0
        setUiFont()
        local labelMaxW = (cardW - 36) - badgeW
        local labelText = isSel and ("*" .. row.label .. "*") or row.label
        gfx.drawTextInRect(labelText, cardX + 18, ry + floor((rowH - UI_FONT_H) / 2), labelMaxW, UI_FONT_H + 1, nil, "...", kTextAlignment.left)
        if #badgeStr > 0 then
            setUiMetaFont()
            gfx.drawTextAligned(badgeStr, cardX + cardW - 18, ry + floor((rowH - UI_META_H) / 2), kTextAlignment.right)
            setUiFont()
        end
        if isSel then
            gfx.setColor(gfx.kColorXOR)
            gfx.fillRoundRect(cardX + 10, ry, cardW - 20, rowH, 4)
            gfx.setColor(gfx.kColorBlack)
        end
    end

    gfx.drawLine(cardX + 10, cardY + cardH - 25, cardX + cardW - 10, cardY + cardH - 25)
    setUiMetaFont()
    ui.drawRichText("[A] Select · [U/D] Choose · [B] Stay", SCREEN_W / 2, cardY + cardH - 19, kTextAlignment.center)
    setUiFont()
end

ui.storage = {
    rows = {},
    selectedRow = 1,
    scrollTop = 1,
    booksBytes = 0,
    cacheBytes = 0,
    totalBytes = 0,
    bookCount = 0,
    statusMsg = nil,
    confirmBook = nil,
    confirmStats = nil,
    confirmChoice = 1, -- 1 = Cancel (safe default), 2 = Delete Permanently
    returnToList = false,
    scanning = false,
    scanIdx = 1,
    scanBooks = nil,
    scanCacheSizes = nil,
    scanBooksBytes = 0,
}

function ui.formatBytes(bytes)
    local b = floor(tonumber(bytes) or 0)
    if b < 0 then b = 0 end
    if b >= 1024 * 1024 then
        local mb = b / (1024 * 1024)
        if mb >= 100 then
            return format("%d MB", floor(mb + 0.5))
        end
        return format("%.1f MB", mb)
    elseif b >= 1024 then
        return format("%d KB", max(1, floor((b + 512) / 1024)))
    end
    return format("%d B", b)
end

function ui.isSafeDeletePath(path)
    if type(path) ~= "string" or #path == 0 then return false end
    if find(path, "..", 1, true) then return false end
    if sub(path, 1, 1) == "/" then return false end
    return (sub(path, 1, 6) == "books/" and #path > 6)
        or (sub(path, 1, 6) == "cache/" and #path > 6)
end

function ui.getBookStorageInfo(book, cacheSizes)
    if not book or not book.path then
        return { fileBytes = 0, cacheBytes = 0, totalBytes = 0, cachePdb = nil, covPath = nil, lutPath = nil }
    end
    local fileBytes = book._fileBytes
    if fileBytes == nil then
        local fullPath = "books/" .. book.path
        fileBytes = pd.file.getSize(fullPath) or 0
        book._fileBytes = fileBytes
    end
    local slug = calibre.buildCacheSlug(book.path)
    local pdbFile = slug .. ".pdb"
    local covFile = slug .. ".cov"
    local lutFile = slug .. ".lut"
    local cachePdb = "cache/" .. pdbFile
    local covPath = ui.getBookCoverPath(book) or ("cache/" .. covFile)
    local lutPath = ui.getBookLutPath(book) or ("cache/" .. lutFile)
    local pdbBytes, covBytes, lutBytes
    if cacheSizes then
        pdbBytes = cacheSizes[pdbFile] or 0
        covBytes = cacheSizes[covFile] or 0
        lutBytes = cacheSizes[lutFile] or 0
    else
        pdbBytes = pd.file.getSize(cachePdb) or 0
        covBytes = (covPath and pd.file.getSize(covPath)) or 0
        lutBytes = (lutPath and pd.file.getSize(lutPath)) or 0
    end
    local cacheBytes = pdbBytes + covBytes + lutBytes
    return {
        fileBytes = fileBytes,
        cacheBytes = cacheBytes,
        totalBytes = fileBytes + cacheBytes,
        cachePdb = cachePdb,
        covPath = covPath,
        lutPath = lutPath,
    }
end

function ui.buildCacheSizeMap()
    local cacheSizes = {}
    local cacheBytes = 0
    if pd.file.isdir("cache") then
        local cFiles = pd.file.listFiles("cache") or {}
        for i = 1, #cFiles do
            local fname = cFiles[i]
            if fname and sub(fname, -1) ~= "/" and sub(fname, 1, 1) ~= "." then
                local sz = pd.file.getSize("cache/" .. fname) or 0
                cacheSizes[fname] = sz
                cacheBytes = cacheBytes + sz
            end
        end
    end
    return cacheSizes, cacheBytes
end

function ui.finalizeStorageRows(bookItems, booksBytes, cacheBytes)
    local st = ui.storage
    table.sort(bookItems, function(a, b)
        if a.bytes ~= b.bytes then return a.bytes > b.bytes end
        return (a.book.sortKey or "") < (b.book.sortKey or "")
    end)

    local rows = {}
    if cacheBytes > 0 then
        insert(rows, {
            kind = "clearCache",
            label = "Clear Cache (" .. ui.formatBytes(cacheBytes) .. ")",
            bytes = cacheBytes,
        })
    end
    setUiMetaFont()
    for i = 1, #bookItems do
        local item = bookItems[i]
        local b = item.book
        local szStr = ui.formatBytes(item.bytes)
        if b.isBuiltIn then szStr = "Built-in · " .. szStr end
        item.sizeLabel = szStr
        item.sizeLabelW = uiMetaFont:getTextWidth(szStr)
        item.titleClean = sanitizeDisplayText(b.title or "")
        insert(rows, item)
    end
    setUiFont()

    st.rows = rows
    st.booksBytes = booksBytes
    st.cacheBytes = cacheBytes
    st.totalBytes = booksBytes + cacheBytes
    st.bookCount = #masterLibrary
    st.selectedRow = max(1, min(max(1, #rows), st.selectedRow))
    st.scrollTop = max(1, min(st.scrollTop, max(1, #rows - 3)))
    st.scanning = false
    st.scanBooks = nil
    st.scanCacheSizes = nil
    anim.listInit = false
end

function ui.refreshStorageStats()
    local cacheSizes, cacheBytes = ui.buildCacheSizeMap()
    local booksBytes = 0
    local bookItems = {}
    for i = 1, #masterLibrary do
        local b = masterLibrary[i]
        local info = ui.getBookStorageInfo(b, cacheSizes)
        booksBytes = booksBytes + info.fileBytes
        insert(bookItems, {
            kind = "book",
            book = b,
            info = info,
            bytes = info.totalBytes,
        })
    end
    ui.finalizeStorageRows(bookItems, booksBytes, cacheBytes)
end

function ui.stepStorageScan()
    local st = ui.storage
    if not st.scanning then return end
    local total = #masterLibrary
    local items = st.scanBooks or {}
    local cacheSizes = st.scanCacheSizes or {}
    local booksBytes = st.scanBooksBytes or 0
    local batchEnd = min(total, (st.scanIdx or 1) + 19)
    for i = (st.scanIdx or 1), batchEnd do
        local b = masterLibrary[i]
        if b then
            local info = ui.getBookStorageInfo(b, cacheSizes)
            booksBytes = booksBytes + info.fileBytes
            insert(items, {
                kind = "book",
                book = b,
                info = info,
                bytes = info.totalBytes,
            })
        end
    end
    st.scanBooks = items
    st.scanBooksBytes = booksBytes
    st.scanIdx = batchEnd + 1
    if st.scanIdx > total then
        ui.finalizeStorageRows(items, booksBytes, st.cacheBytes or 0)
    end
    isDirty = true
end

function ui.openStorageModal()
    local st = ui.storage
    st.confirmBook = nil
    st.confirmStats = nil
    st.confirmChoice = 1
    st.returnToList = true
    st.statusMsg = nil
    st.selectedRow = 1
    st.scrollTop = 1

    local cacheSizes, cacheBytes = ui.buildCacheSizeMap()
    local allCached = true
    for i = 1, #masterLibrary do
        if masterLibrary[i] and masterLibrary[i]._fileBytes == nil then
            allCached = false
            break
        end
    end
    if allCached or #masterLibrary <= 20 then
        local booksBytes = 0
        local bookItems = {}
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            local info = ui.getBookStorageInfo(b, cacheSizes)
            booksBytes = booksBytes + info.fileBytes
            insert(bookItems, {
                kind = "book",
                book = b,
                info = info,
                bytes = info.totalBytes,
            })
        end
        ui.finalizeStorageRows(bookItems, booksBytes, cacheBytes)
    else
        st.rows = {}
        st.booksBytes = 0
        st.cacheBytes = cacheBytes
        st.totalBytes = cacheBytes
        st.bookCount = #masterLibrary
        st.scanning = true
        st.scanIdx = 1
        st.scanBooks = {}
        st.scanCacheSizes = cacheSizes
        st.scanBooksBytes = 0
    end
    openModal(ui.MODAL_STORAGE)
end

function ui.openDeleteConfirm(book, returnToList)
    if not book then return end
    local st = ui.storage
    if book.isBuiltIn then
        st.statusMsg = "Built-in books are read-only. Use Hide Built-in Books."
        wakeDisplay()
        return
    end
    st.confirmBook = book
    st.confirmStats = ui.getBookStorageInfo(book)
    st.confirmChoice = 1 -- Always default to Cancel
    st.returnToList = (returnToList == true)
    st.statusMsg = nil
    openModal(ui.MODAL_STORAGE)
end

function ui.clearFolioCache()
    local freed = 0
    if pd.file.isdir("cache") then
        local cFiles = pd.file.listFiles("cache") or {}
        for i = 1, #cFiles do
            local fname = cFiles[i]
            if fname and sub(fname, -1) ~= "/" then
                local ext4 = lower(sub(fname, -4))
                if ext4 == ".pdb" or ext4 == ".cov" or ext4 == ".lut" then
                    local cp = "cache/" .. fname
                    if ui.isSafeDeletePath(cp) then
                        local sz = pd.file.getSize(cp) or 0
                        if pd.file.delete(cp) then
                            freed = freed + sz
                        end
                    end
                end
            end
        end
    end
    if ui.trimCoverCaches then ui.trimCoverCaches() end
    if ui.cover then
        ui.cover.lru = {}
        ui.cover.used = {}
        ui.cover.count = 0
        ui.cover.scannedSet = {}
        ui.cover.scanCursor = 1
        ui.cover.scanQueue = nil
        ui.cover.scanDone = false
        ui.cover.prewarmPending = true
    end
    if ui.lutSaveMeta then
        ui.lutSaveMeta.path = nil
        ui.lutSaveMeta.sig = nil
        ui.lutSaveMeta.len = 0
    end
    ui.refreshStorageStats()
    ui.storage.statusMsg = "Cleared cache (freed " .. ui.formatBytes(freed) .. ")."
    wakeDisplay()
end

function ui.deleteBookFromStorage(book)
    if not book or not book.path or book.isBuiltIn then
        return false, "Built-in books are read-only."
    end
    local fullPath = "books/" .. book.path
    if not ui.isSafeDeletePath(fullPath) then
        return false, "Invalid book path."
    end
    local info = ui.getBookStorageInfo(book)
    if currentBook and currentBook.path == book.path then
        if bookFile then
            pcall(function() bookFile:close() end)
            bookFile = nil
        end
        currentBook = nil
    end
    local okDel = pd.file.delete(fullPath)
    if not okDel then
        return false, "Could not delete (file may be read-only)."
    end
    if info.cachePdb and ui.isSafeDeletePath(info.cachePdb) then
        pd.file.delete(info.cachePdb)
    end
    if info.covPath and ui.isSafeDeletePath(info.covPath) then
        pd.file.delete(info.covPath)
    end
    if info.lutPath and ui.isSafeDeletePath(info.lutPath) then
        pd.file.delete(info.lutPath)
    end
    ui.invalidateBookCover(book.path)
    state.books[book.title] = nil
    state.folderMap[book.title] = nil
    for i = #masterLibrary, 1, -1 do
        if masterLibrary[i] and masterLibrary[i].path == book.path then
            remove(masterLibrary, i)
            break
        end
    end
    flushStateToDisk()
    refreshVisibleBooks()
    return true, "Deleted (freed " .. ui.formatBytes(info.totalBytes) .. ")."
end

function ui.moveStorageSelection(nextRow)
    local st = ui.storage
    local total = #st.rows
    if total == 0 then return end
    local prevScroll = st.scrollTop
    st.selectedRow = max(1, min(total, nextRow))
    local visRows = 4
    if st.selectedRow < st.scrollTop then
        st.scrollTop = st.selectedRow
    elseif st.selectedRow > st.scrollTop + visRows - 1 then
        st.scrollTop = st.selectedRow - visRows + 1
    end
    st.scrollTop = max(1, min(st.scrollTop, max(1, total - visRows + 1)))
    local targetLocalY = 66 + (st.selectedRow - st.scrollTop) * 30
    ui.updateModalListTween(targetLocalY, prevScroll == st.scrollTop)
end

function ui.drawStorageModal(now)
    local st = ui.storage
    local my = floor(evalTween(anim.modalY, now))

    -- Sub-view A: Safe Delete Confirmation Card
    if st.confirmBook then
        local b = st.confirmBook
        local info = st.confirmStats or ui.getBookStorageInfo(b)
        ui.drawCard(26, 20 + my, 348, 198)
        setUiFont()
        gfx.drawTextAligned("*Delete Book?*", SCREEN_W / 2, 28 + my, kTextAlignment.center)
        gfx.drawLine(38, 50 + my, 362, 50 + my)

        gfx.drawTextInRect("*" .. sanitizeDisplayText(b.title or "") .. "*", 40, 56 + my, 320, 24, nil, "...", kTextAlignment.center)
        setUiMetaFont()
        local sizeBreakdown = (info.cacheBytes > 0)
            and format("Book: %s · Cache: %s (%s total)", ui.formatBytes(info.fileBytes), ui.formatBytes(info.cacheBytes), ui.formatBytes(info.totalBytes))
            or format("Size: %s on Playdate flash", ui.formatBytes(info.fileBytes))
        gfx.drawTextAligned(sizeBreakdown, SCREEN_W / 2, 82 + my, kTextAlignment.center)
        gfx.drawTextAligned("Removes the file, cached index & bookmarks.", SCREEN_W / 2, 100 + my, kTextAlignment.center)

        local choices = { "Cancel", "Delete Permanently" }
        setUiFont()
        for ci = 1, 2 do
            local cy = 122 + (ci - 1) * 30 + my
            local isSel = (st.confirmChoice == ci)
            if isSel then
                gfx.fillRoundRect(56, cy, 288, 25, 4)
                gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
                gfx.drawTextAligned("*" .. choices[ci] .. "*", SCREEN_W / 2, cy + 3, kTextAlignment.center)
                gfx.setImageDrawMode(gfx.kDrawModeCopy)
            else
                gfx.drawRoundRect(56, cy, 288, 25, 4)
                gfx.drawTextAligned(choices[ci], SCREEN_W / 2, cy + 3, kTextAlignment.center)
            end
        end

        setUiMetaFont()
        ui.drawRichText("[U/D] Choose · [A] Confirm · [B] Cancel", SCREEN_W / 2, 196 + my, kTextAlignment.center)
        setUiFont()
        return
    end

    -- Sub-view B: Folio Storage Breakdown & Largest-First Cleanup List
    ui.drawCard(16, 12 + my, 368, 216)
    setUiFont()
    gfx.drawText("*Folio Storage*", 28, 19 + my)
    gfx.drawTextAligned("*" .. (st.scanning and "..." or ui.formatBytes(st.totalBytes)) .. "*", 372, 19 + my, kTextAlignment.right)

    setUiMetaFont()
    local subSummary = st.scanning
        and format("Scanning library (%d / %d)...", min(st.bookCount, max(0, (st.scanIdx or 1) - 1)), st.bookCount)
        or (st.statusMsg or format("%d books (%s) · Cache: %s", st.bookCount, ui.formatBytes(st.booksBytes), ui.formatBytes(st.cacheBytes)))
    gfx.drawTextInRect(sanitizeDisplayText(subSummary), 28, 41 + my, 344, 18, nil, "...")
    gfx.drawLine(26, 60 + my, 374, 60 + my)

    local rows = st.rows
    local totalRows = #rows
    local visRows = 4
    if st.scanning then
        setUiFont()
        gfx.drawTextAligned("Measuring book sizes...", SCREEN_W / 2, 108 + my, kTextAlignment.center)
        local barX, barY, barW = 84, 134 + my, 232
        gfx.drawRoundRect(barX, barY, barW, 10, 3)
        local ratio = min(1, max(0, ((st.scanIdx or 1) - 1) / max(1, st.bookCount)))
        local fw = floor((barW - 4) * ratio)
        if fw > 0 then gfx.fillRoundRect(barX + 2, barY + 2, fw, 6, 2) end
    elseif totalRows == 0 then
        setUiFont()
        gfx.drawTextAligned("No books stored in Folio.", SCREEN_W / 2, 114 + my, kTextAlignment.center)
    else
        st.selectedRow = max(1, min(totalRows, st.selectedRow))
        if st.selectedRow < st.scrollTop then
            st.scrollTop = st.selectedRow
        elseif st.selectedRow > st.scrollTop + visRows - 1 then
            st.scrollTop = st.selectedRow - visRows + 1
        end
        st.scrollTop = max(1, min(st.scrollTop, max(1, totalRows - visRows + 1)))

        local yStart = 66
        local rowPitch = 30
        local rowH = 27
        local targetLocalY = yStart + (st.selectedRow - st.scrollTop) * rowPitch
        if not anim.listInit then
            anim.listInit = true
            snapTween(anim.listSelY, targetLocalY)
        end

        gfx.setColor(gfx.kColorBlack)
        for vis = 0, visRows - 1 do
            local ri = st.scrollTop + vis
            local r = rows[ri]
            if r then
                local ry = yStart + vis * rowPitch + my
                local isSel = (ri == st.selectedRow)
                if r.kind == "clearCache" then
                    setUiFont()
                    local lbl = isSel and ("*" .. r.label .. "*") or r.label
                    ui.drawRowText(lbl, 34, ry, rowH)
                else
                    local szStr = r.sizeLabel or ui.formatBytes(r.bytes)
                    local sw = r.sizeLabelW or 64
                    setUiMetaFont()
                    gfx.drawTextAligned(szStr, 360, ry + 6, kTextAlignment.right)
                    setUiFont()
                    local cleanTitle = r.titleClean or sanitizeDisplayText(r.book and r.book.title or "")
                    local titleTxt = isSel and ("*" .. cleanTitle .. "*") or cleanTitle
                    gfx.drawTextInRect(titleTxt, 34, ry + 4, 318 - sw, UI_FONT_H + 2, nil, "...")
                end
            end
        end

        local selY = floor(evalTween(anim.listSelY, now)) + my
        gfx.setColor(gfx.kColorXOR)
        gfx.fillRoundRect(26, selY, 340, rowH, 4)
        gfx.setColor(gfx.kColorBlack)

        ui.drawScrollBar(372, 66 + my, 120, totalRows, visRows, st.scrollTop)
    end

    gfx.drawLine(26, 198 + my, 374, 198 + my)
    setUiMetaFont()
    ui.drawRichText("[A] Delete / Clear · [U/D] Scroll · [B] Close", SCREEN_W / 2, 204 + my, kTextAlignment.center)
    setUiFont()
end

function ui.getBookOptionRows(targetBook)
    local rows = {}
    if not targetBook then return rows end
    local bState = state.books[targetBook.title]
    local isFinished = bState and (bState.finished or (bState.pct or 0) >= 0.995)
    insert(rows, { kind = "toggleFinished", label = isFinished and "Mark Unread" or "Mark Finished" })
    insert(rows, { kind = "resetProgress", label = "Reset Progress" })
    if lower(targetBook.ext or "") == ".epub" then
        insert(rows, { kind = "reindexEpub", label = "Re-index EPUB" })
        insert(rows, { kind = "reindexNoImages", label = "Re-index (No Images)" })
    end
    local curFolder = calibre.getBookFolder(targetBook.title)
    insert(rows, { kind = "shelf", folder = nil, label = (not curFolder and "> " or "  ") .. "Shelf: None" })
    for i = 1, #state.folders do
        local fName = state.folders[i]
        insert(rows, { kind = "shelf", folder = fName, label = ((curFolder == fName) and "> " or "  ") .. "Shelf: " .. fName })
    end
    if not targetBook.isBuiltIn then
        local info = ui.getBookStorageInfo(targetBook)
        insert(rows, { kind = "deleteBook", label = "Delete Book (" .. ui.formatBytes(info.totalBytes) .. ")" })
    end
    insert(rows, { kind = "storage", label = "Storage & Space" })
    insert(rows, { kind = "toggleBuiltIn", label = state.hideBuiltIn and "Show Built-in Books" or "Hide Built-in Books" })
    insert(rows, { kind = "store", label = "Gutenberg Store" })
    insert(rows, { kind = "tutorial", label = "Setup Wizard" })
    return rows
end

function ui.drawFolderModal(now)
    local targetBook = ui.getFocusedLibraryBook()
    if not targetBook then return end
    local rows = ui.getBookOptionRows(targetBook)
    local totalRows = #rows
    if totalRows == 0 then return end

    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(36, 16 + my, 328, 206)
    setUiFont()
    gfx.drawText("*Book Options*", 50, 24 + my)
    setUiMetaFont()
    local bookInfo = ui.getBookStorageInfo(targetBook)
    local sizeTag = targetBook.isBuiltIn and ("Built-in · " .. ui.formatBytes(bookInfo.totalBytes)) or ui.formatBytes(bookInfo.totalBytes)
    gfx.drawTextAligned(sizeTag, 350, 26 + my, kTextAlignment.right)
    setUiFont()
    gfx.drawLine(48, 47 + my, 352, 47 + my)

    folderSelectedRow = max(1, min(folderSelectedRow, totalRows))
    if folderSelectedRow < folderScrollTop then
        folderScrollTop = folderSelectedRow
    elseif folderSelectedRow > folderScrollTop + FOLDER_VISIBLE_ROWS - 1 then
        folderScrollTop = folderSelectedRow - FOLDER_VISIBLE_ROWS + 1
    end
    folderScrollTop = max(1, min(folderScrollTop, max(1, totalRows - FOLDER_VISIBLE_ROWS + 1)))

    local yStart = 54
    local rowPitch = 28
    local rowH = 26
    local targetLocalY = yStart + (folderSelectedRow - folderScrollTop) * rowPitch
    if not anim.listInit then
        anim.listInit = true
        snapTween(anim.listSelY, targetLocalY)
    end

    gfx.setColor(gfx.kColorBlack)
    for vis = 0, FOLDER_VISIBLE_ROWS - 1 do
        local rowIdx = folderScrollTop + vis
        local r = rows[rowIdx]
        if r then
            local fy = yStart + vis * rowPitch + my
            local text = (rowIdx == folderSelectedRow) and ("*" .. r.label .. "*") or r.label
            ui.drawRowText(text, 54, fy, rowH)
        end
    end

    local selY = floor(evalTween(anim.listSelY, now)) + my
    gfx.setColor(gfx.kColorXOR)
    gfx.fillRoundRect(46, selY, 298, rowH, 4)
    gfx.setColor(gfx.kColorBlack)

    ui.drawScrollBar(352, 54 + my, 138, totalRows, FOLDER_VISIBLE_ROWS, folderScrollTop)

    setUiMetaFont()
    ui.drawRichText("[A] Select · [B] Cancel", SCREEN_W / 2, 198 + my, kTextAlignment.center)
    setUiFont()
end

----------------------------------------------------------------------
-- 10A-STORE. PROJECT GUTENBERG STOREFRONT (`SCENE_STORE`, OS 2.7+)
----------------------------------------------------------------------
-- Browse & search 70,000+ free public-domain EPUBs via Project Gutenberg's native
-- OPDS catalogue (`www.gutenberg.org/ebooks/search.opds/`) and stream `.epub` files
-- directly from the same host (`www.gutenberg.org`) into `books/` on flash.
-- All `http.new(...)` calls execute from `pd.update()` via `ui.stepStore(now)` so
-- Playdate's OS network permission modal can yield cleanly.
ui.storeTabs = {
    { id = "popular", label = "Popular", path = "/ebooks/search.opds/?query=l.en&sort_order=downloads" },
    { id = "fiction", label = "Fiction", path = "/ebooks/search.opds/?query=l.en+fiction&sort_order=downloads" },
    { id = "scifi",   label = "Sci-Fi",  path = "/ebooks/search.opds/?query=l.en+science+fiction&sort_order=downloads" },
    { id = "mystery", label = "Mystery", path = "/ebooks/search.opds/?query=l.en+detective&sort_order=downloads" },
    { id = "history", label = "History", path = "/ebooks/search.opds/?query=l.en+history&sort_order=downloads" },
    { id = "search",  label = "Search",  isSearch = true },
}

ui.calibreTabs = {
    { id = "browse",  label = "Browse" },
    { id = "search",  label = "Search",  isSearch = true },
    { id = "server",  label = "Server",  isSetup = true },
    { id = "presets", label = "Presets", isPresets = true },
}

ui.store = {
    provider = "gutenberg", -- "gutenberg" | "calibre"
    tabIdx = 1,
    page = 1,
    selectedRow = 1,
    scrollTop = 1,
    searchQuery = "",
    items = {},
    navItems = {},
    totalCount = 0,
    nextPath = nil,
    prevPath = nil,
    cache = {},
    cacheOrder = {},
    detailBook = nil,
    detailStatus = "",
    detailError = nil,
    lastDownloadedBook = nil,
    busy = false,
    mode = nil,
    conn = nil,
    dlFile = nil,
    tmpPath = "books/.store_dl.tmp",
    destPath = nil,
    downloadExt = ".epub",
    pendingReq = nil,
    pendingRedirect = nil,
    status = "",
    detail = "",
    errorMsg = nil,
    httpStatus = 0,
    bytesReceived = 0,
    bytesTotal = 0,
    startedMs = 0,
    lastPaintMs = 0,
    lastNetMs = 0,
    wifiActive = false,
    redirects = 0,
    chunks = nil,
    headProbe = "",
    curHost = "",
    curPort = nil,
    curSsl = true,
    curPath = "/",
    curReason = "",
    curCacheKey = nil,
    returnTabIdx = 0,
    -- OPDS 1.2 / Calibre Content Server state
    calibreHost = "",
    calibrePort = nil,
    calibreSsl = false,
    calibreBasePath = "",
    calibreOpdsPath = "/opds",
    calibreDisplayHost = "",
    calibreFeedTitle = "OPDS Library",
    calibreSearchTemplate = nil,
    calibreStack = {},
    activeCatalogueId = "calibre",
    presetAddMode = false,
}

function ui.netHasApi()
    return (pd.network ~= nil) and (pd.network.http ~= nil) and (pd.network.http.new ~= nil)
end

function ui.netWifiLabel()
    if not ui.netHasApi() then return "OS < 2.7" end
    if not pd.network.getStatus then return "Available" end
    local st = pd.network.getStatus()
    if pd.network.kStatusConnected and st == pd.network.kStatusConnected then
        return "Connected"
    elseif pd.network.kStatusNotConnected and st == pd.network.kStatusNotConnected then
        return "Idle"
    elseif pd.network.kStatusNotAvailable and st == pd.network.kStatusNotAvailable then
        return "Unavailable"
    end
    return "Ready"
end

function ui.netUrlEncode(str)
    if type(str) ~= "string" then return "" end
    return (gsub(str, "([^%w%-_%.~])", function(c)
        return format("%%%02X", byte(c))
    end))
end

function ui.netBase64(data)
    if type(data) ~= "string" or #data == 0 then return "" end
    local alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    local out = {}
    local len = #data
    local i = 1
    while i <= len do
        local b1 = byte(data, i) or 0
        local b2 = byte(data, i + 1)
        local b3 = byte(data, i + 2)
        local n = b1 * 65536 + (b2 or 0) * 256 + (b3 or 0)
        local c1 = floor(n / 262144) % 64 + 1
        local c2 = floor(n / 4096) % 64 + 1
        local c3 = floor(n / 64) % 64 + 1
        local c4 = n % 64 + 1
        insert(out, sub(alpha, c1, c1))
        insert(out, sub(alpha, c2, c2))
        insert(out, b2 and sub(alpha, c3, c3) or "=")
        insert(out, b3 and sub(alpha, c4, c4) or "=")
        i = i + 3
    end
    return table.concat(out)
end

function ui.netIsAllowedHost(host)
    if type(host) ~= "string" or #host == 0 then return false end
    local h = lower(host)
    if h == "gutendex.com" or h == "www.gutendex.com" or h == "gutenberg.org" or h == "www.gutenberg.org" then
        return true
    end
    if sub(h, -14) == ".gutenberg.org" then
        return true
    end
    return false
end

function ui.storeIsAllowedHost(host)
    if type(host) ~= "string" or #host == 0 then return false end
    if ui.store.provider == "calibre" then
        local target = ui.store.calibreHost or ""
        return (#target > 0) and (lower(host) == lower(target))
    end
    return ui.netIsAllowedHost(host)
end

function ui.storeActiveTabs()
    return (ui.store.provider == "calibre") and ui.calibreTabs or ui.storeTabs
end

function ui.netParseUrl(loc, fallbackHost, fallbackPort, fallbackSsl)
    if type(loc) ~= "string" or #loc == 0 then return nil end
    local trimmed = gsub(loc, "^%s*(.-)%s*$", "%1")
    if sub(trimmed, 1, 1) == "/" then
        return fallbackHost, fallbackPort, fallbackSsl, trimmed
    end
    local scheme, rest = match(trimmed, "^(https?)://(.+)$")
    if not scheme or not rest then return nil end
    local ssl = (lower(scheme) == "https")
    local hostPort, path = match(rest, "^([^/]+)(/.*)$")
    if not hostPort then
        hostPort = rest
        path = "/"
    end
    local host, portStr = match(hostPort, "^([^:]+):(%d+)$")
    local port = nil
    if host and portStr then
        port = tonumber(portStr)
    else
        host = hostPort
    end
    if not host or #host == 0 then return nil end
    return host, port, ssl, path
end

function ui.calibreParseServerUrl(rawInput)
    if type(rawInput) ~= "string" then return nil end
    local trimmed = gsub(rawInput, "^%s*(.-)%s*$", "%1")
    if #trimmed == 0 then return nil end
    local withScheme = trimmed
    if not match(lower(trimmed), "^https?://") then
        if match(trimmed, "^[a-zA-Z][a-zA-Z0-9%+%.%-]*://") then
            return nil
        end
        withScheme = "http://" .. trimmed
    end
    local host, port, ssl, path = ui.netParseUrl(withScheme, nil, nil, false)
    if not host or #host == 0 or find(host, "%s") then return nil end
    if port and (port < 1 or port > 65535) then return nil end
    local rawPath = path or ""
    local pathOnly, queryPart = match(rawPath, "^([^%?]*)(%?.*)$")
    if not pathOnly then
        pathOnly = rawPath
        queryPart = ""
    end
    local trailingSlash = (sub(pathOnly, -1) == "/" and #pathOnly > 1)
    local cleanPath = gsub(pathOnly, "/+$", "")
    local basePath = cleanPath
    local opdsPath
    local lowPath = lower(cleanPath)
    if sub(lowPath, -5) == "/opds" then
        opdsPath = cleanPath .. queryPart
        basePath = sub(cleanPath, 1, #cleanPath - 5)
    elseif find(lowPath, "/opds/", 1, true) then
        local opdsIdx = find(lowPath, "/opds/", 1, true)
        basePath = sub(cleanPath, 1, opdsIdx - 1)
        opdsPath = cleanPath .. (trailingSlash and "/" or "") .. queryPart
    elseif find(lowPath, "/feeds/", 1, true)
        or sub(lowPath, -6) == "/feeds"
        or find(lowPath, "/catalog", 1, true)
        or match(lowPath, "%.opds$")
        or match(lowPath, "%.xml$")
        or match(lowPath, "%.atom$")
    then
        opdsPath = cleanPath .. (trailingSlash and "/" or "") .. queryPart
        basePath = match(cleanPath, "^(.*)/[^/]*$") or ""
    else
        opdsPath = cleanPath .. "/opds" .. queryPart
    end
    local displayHost = port and (host .. ":" .. tostring(port)) or host
    return {
        host = host,
        port = port,
        ssl = ssl,
        basePath = basePath,
        opdsPath = opdsPath,
        displayHost = displayHost,
    }
end

function ui.calibreResolvePath(href, currentPath)
    if type(href) ~= "string" or #href == 0 then return nil end
    local cleanHref = ui.storeUnescapeXml(href)
    if #cleanHref == 0 then return nil end
    local st = ui.store
    if sub(cleanHref, 1, 1) == "/" then
        return cleanHref
    end
    if match(lower(cleanHref), "^https?://") then
        local h, _, _, p = ui.netParseUrl(cleanHref, st.calibreHost, st.calibrePort, st.calibreSsl)
        if h and p and lower(h) == lower(st.calibreHost or "") then
            return p
        end
        return nil
    end
    local cur = currentPath or st.calibreOpdsPath or "/opds"
    local baseDir = match(cur, "^(.*/)") or "/"
    local joined = gsub(baseDir .. cleanHref, "//+", "/")
    return joined
end

function ui.getActiveOpdsCatalogue()
    local cat = ui.findOpdsCatalogue(ui.store.activeCatalogueId)
    return cat
end

function ui.getActiveOpdsName()
    local cat = ui.getActiveOpdsCatalogue()
    local raw = (cat and type(cat.name) == "string" and #cat.name > 0) and cat.name or "OPDS Catalogue"
    return sanitizeDisplayText(raw)
end

function ui.calibreAuthHeaders()
    local cat = ui.getActiveOpdsCatalogue()
    local u = gsub((cat and cat.username) or state.calibreUser or "", "^%s*(.-)%s*$", "%1")
    local p = (cat and cat.password) or state.calibrePass or ""
    if #u == 0 and #p == 0 then return nil end
    return {
        Authorization = "Basic " .. ui.netBase64(u .. ":" .. p)
    }
end

function ui.storeFormatAuthor(rawName)
    if type(rawName) ~= "string" or #rawName == 0 then return "Unknown Author" end
    local s = gsub(rawName, "^%s*(.-)%s*$", "%1")
    local last, first = match(s, "^([^,]+),%s*(.+)$")
    if last and first and #first > 0 then
        -- Strip secondary trailing dates or comma suffixes like "1812-1870"
        local cleanFirst = match(first, "^([^,]+)") or first
        cleanFirst = gsub(cleanFirst, "^%s*(.-)%s*$", "%1")
        if #cleanFirst > 0 then
            return sanitizeDisplayText(cleanFirst .. " " .. last)
        end
    end
    return sanitizeDisplayText(s)
end

function ui.storeFormatCount(n)
    local num = tonumber(n) or 0
    if num >= 100000 then
        return format("%dk", floor(num / 1000 + 0.5))
    elseif num >= 1000 then
        return format("%.1fk", num / 1000)
    end
    return tostring(floor(num))
end

function ui.storeBuildFilename(title, author, id, ext)
    local function cleanSeg(s, maxLen)
        local out = tostring(s or "")
        out = gsub(out, "[/\\:%*%?\"<>|%c]+", " ")
        out = gsub(out, "%s+", " ")
        out = gsub(out, "^[%s%.]+", "")
        out = gsub(out, "[%s%.]+$", "")
        if #out > maxLen then
            out = sub(out, 1, maxLen)
            out = gsub(out, "[%s%.]+$", "")
        end
        return out
    end
    local tPart = cleanSeg(title, 46)
    local aPart = (author and author ~= "Unknown Author") and cleanSeg(author, 22) or ""
    local stem = tPart
    if #stem > 0 and #aPart > 0 then
        stem = stem .. " - " .. aPart
    elseif #stem == 0 then
        stem = ((ui.store.provider == "calibre") and "OPDS_" or "Gutenberg_") .. tostring(id or 0)
    end
    local safeExt = ext or ".epub"
    return "books/" .. stem .. safeExt
end

function ui.storeFindInstalledBook(item)
    if not item then return nil end
    local destPath = item.destPath or ui.storeBuildFilename(item.title, item.author, item.id, item.ext)
    local relTarget = lower(sub(destPath, 7))
    local normTitle = lower(gsub(item.title or "", "^%s*(.-)%s*$", "%1"))
    if masterLibrary then
        for i = 1, #masterLibrary do
            local b = masterLibrary[i]
            if b then
                if lower(b.path or "") == relTarget then
                    return b
                end
                if #normTitle >= 4 and lower(b.title or "") == normTitle then
                    return b
                end
            end
        end
    end
    return nil
end

function ui.storeCleanupConn(deleteTmp)
    local st = ui.store
    st.drainFn = nil
    st.finishFn = nil
    if st.conn then
        pcall(function() st.conn:setHeadersReadCallback(nil) end)
        pcall(function() st.conn:setRequestCallback(nil) end)
        pcall(function() st.conn:setRequestCompleteCallback(nil) end)
        pcall(function() st.conn:setConnectionClosedCallback(nil) end)
        pcall(function() st.conn:close() end)
        st.conn = nil
    end
    if st.dlFile then
        pcall(function() st.dlFile:close() end)
        st.dlFile = nil
    end
    if deleteTmp and pd.file.exists(st.tmpPath) then
        pd.file.delete(st.tmpPath)
    end
    st.chunks = nil
    st.headProbe = ""
end

function ui.registerDownloadedBook(destPath, item, fileBytes)
    if not destPath or sub(destPath, 1, 6) ~= "books/" then
        scanBooks()
        return
    end
    local relPath = sub(destPath, 7)
    local ext5 = lower(sub(relPath, -5))
    local ext4 = lower(sub(relPath, -4))
    local ext = (ext5 == ".epub") and ".epub" or ext4
    local displayTitle = (item and item.title and #item.title > 0) and sanitizeDisplayText(item.title) or calibre.cleanFilename(relPath)
    local author = (item and item.author and #item.author > 0 and item.author ~= "Unknown Author") and sanitizeDisplayText(item.author) or nil
    local addedAt = 0
    if pd.file.modtime then
        local mt = pd.file.modtime(destPath)
        if type(mt) == "table" then
            addedAt = (((((tonumber(mt.year) or 0) * 100 + (tonumber(mt.month) or 0)) * 100
                + (tonumber(mt.day) or 0)) * 100 + (tonumber(mt.hour) or 0)) * 100
                + (tonumber(mt.minute) or 0)) * 100 + (tonumber(mt.second) or 0)
        end
    end
    if not state.books[displayTitle] then
        state.books[displayTitle] = { byte = 1, pct = 0, bookmarks = {}, lutKey = "", lut = { 1 } }
    end
    local normRel = lower(relPath)
    for i = #masterLibrary, 1, -1 do
        if masterLibrary[i] and lower(masterLibrary[i].path or "") == normRel then
            remove(masterLibrary, i)
        end
    end
    local newBook = {
        path = relPath,
        title = displayTitle,
        sortKey = lower(displayTitle),
        author = author,
        subtitle = author,
        series = (item and item.series and #item.series > 0) and sanitizeDisplayText(item.series) or nil,
        seriesIndex = item and item.seriesIndex or nil,
        tags = (item and item.tags) or {},
        ext = ext,
        isBuiltIn = false,
        builtinCover = nil,
        addedAt = addedAt,
        _fileBytes = fileBytes or pd.file.getSize(destPath) or 0,
    }
    insert(masterLibrary, newBook)
    ui.store.lastDownloadedBook = newBook
    table.sort(masterLibrary, function(a, b) return (a.sortKey or lower(a.title)) < (b.sortKey or lower(b.title)) end)
    refreshVisibleBooks()
end

function ui.storeCancelRequest(turnOffWifi)
    local st = ui.store
    ui.storeCleanupConn(true)
    st.busy = false
    st.mode = nil
    st.pendingReq = nil
    st.pendingRedirect = nil
    if turnOffWifi then
        if pd.network and pd.network.setEnabled then
            pcall(function() pd.network.setEnabled(false) end)
        end
        st.wifiActive = false
        st.lastNetMs = 0
    elseif st.wifiActive then
        st.lastNetMs = pd.getCurrentTimeMilliseconds()
    end
    isDirty = true
end

function ui.storeClose(turnOffWifi, skipDownloadFocus)
    ui.storeCancelRequest(turnOffWifi)
    ui.store.detailBook = nil
    ui.store.detailStatus = ""
    ui.store.detailError = nil
    local dlBook = ui.store.lastDownloadedBook
    ui.store.lastDownloadedBook = nil
    if scene == SCENE_STORE then
        scene = SCENE_LIBRARY
        if ui.store.returnTabIdx ~= nil then
            currentTabIdx = ui.store.returnTabIdx
        end
        refreshVisibleBooks()
        if not skipDownloadFocus and dlBook then
            ui.focusBookInLibrary(dlBook, true)
        else
            setupMenus()
        end
    end
    wakeDisplay()
end

function ui.storeQueueCatalog(path, pageNum, label, forceRefresh)
    local st = ui.store
    ui.storeCancelRequest(false)
    st.errorMsg = nil
    st.page = pageNum or 1
    st.selectedRow = 1
    st.scrollTop = 1
    anim.listInit = false

    local isCalibre = (st.provider == "calibre")
    local cacheKey = (isCalibre and ("cal:" .. st.calibreDisplayHost .. ":" .. path) or ("pg:" .. path))
    if (not forceRefresh) and st.cache[cacheKey] then
        local cached = st.cache[cacheKey]
        st.items = cached.items or {}
        st.navItems = cached.navItems or {}
        st.totalCount = cached.totalCount or (#st.items + #st.navItems)
        st.nextPath = cached.nextPath
        st.prevPath = cached.prevPath
        if cached.feedTitle then st.calibreFeedTitle = cached.feedTitle end
        if cached.searchTemplate then st.calibreSearchTemplate = cached.searchTemplate end
        st.status = ""
        st.detail = ""
        isDirty = true
        wakeDisplay()
        return
    end

    st.items = {}
    st.navItems = {}
    st.totalCount = 0
    st.nextPath = nil
    st.prevPath = nil
    if isCalibre then
        local catName = ui.getActiveOpdsName()
        st.status = "Connecting to " .. catName .. "..."
        st.detail = label or ("Loading " .. (st.calibreDisplayHost or "server"))
        st.pendingReq = {
            host = st.calibreHost,
            port = st.calibrePort,
            ssl = st.calibreSsl,
            path = path,
            reason = "Browse " .. catName,
            mode = "catalog",
            cacheKey = cacheKey,
        }
    else
        st.status = "Connecting to Project Gutenberg..."
        st.detail = label or "Loading catalogue"
        st.pendingReq = {
            host = "www.gutenberg.org",
            port = nil,
            ssl = true,
            path = path,
            reason = "Browse Project Gutenberg catalogue",
            mode = "catalog",
            cacheKey = cacheKey,
        }
    end
    wakeDisplay()
end

function ui.calibreSyncServerConfig()
    local st = ui.store
    local cat = ui.getActiveOpdsCatalogue()
    local rawUrl = (cat and cat.url) or state.calibreUrl or ""
    local parsed = ui.calibreParseServerUrl(rawUrl)
    if parsed then
        st.calibreHost = parsed.host
        st.calibrePort = parsed.port
        st.calibreSsl = parsed.ssl
        st.calibreBasePath = parsed.basePath
        st.calibreOpdsPath = parsed.opdsPath
        st.calibreDisplayHost = parsed.displayHost
        return true
    end
    st.calibreHost = ""
    st.calibrePort = nil
    st.calibreSsl = false
    st.calibreBasePath = ""
    st.calibreOpdsPath = "/opds"
    st.calibreDisplayHost = ""
    return false
end

function ui.calibreConnectRoot(forceRefresh)
    local st = ui.store
    local cat = ui.getActiveOpdsCatalogue()
    if not ui.calibreSyncServerConfig() then
        st.tabIdx = 3 -- Server tab
        st.errorMsg = nil
        st.items = {}
        st.navItems = {}
        st.selectedRow = 1
        st.scrollTop = 1
        anim.listInit = false
        wakeDisplay()
        return
    end
    st.tabIdx = 1 -- Browse tab
    local rootLabel = (cat and cat.name) or "OPDS"
    st.calibreStack = { { label = rootLabel, path = st.calibreOpdsPath } }
    ui.storeQueueCatalog(st.calibreOpdsPath, 1, "Loading " .. st.calibreDisplayHost .. "...", forceRefresh)
end

function ui.calibreOpenNav(navItem)
    if not navItem or not navItem.path then return end
    local st = ui.store
    insert(st.calibreStack, { label = navItem.title or "Folder", path = navItem.path })
    ui.storeQueueCatalog(navItem.path, 1, "Loading " .. (navItem.title or "section") .. "...", false)
end

function ui.calibrePopStack()
    local st = ui.store
    if #st.calibreStack <= 1 then return false end
    remove(st.calibreStack)
    local top = st.calibreStack[#st.calibreStack]
    ui.storeQueueCatalog(top.path, 1, "Loading " .. (top.label or "OPDS") .. "...", false)
    return true
end

function ui.calibreBuildSearchPath(query)
    local st = ui.store
    local enc = ui.netUrlEncode(query)
    if st.calibreSearchTemplate and find(st.calibreSearchTemplate, "{searchTerms}", 1, true) then
        return (gsub(st.calibreSearchTemplate, "{searchTerms}", enc))
    end
    local root = (#(st.calibreBasePath or "") > 0) and (st.calibreBasePath .. "/opds") or "/opds"
    return root .. "/search/" .. enc
end

function ui.applyOpdsPreset(preset, addAsNew)
    if not preset then return end
    local st = ui.store
    local cats = ui.ensureOpdsCatalogues()
    local target
    if addAsNew and #cats < ui.MAX_OPDS_CATALOGUES then
        local newId = preset.id .. "-" .. tostring(pd.getCurrentTimeMilliseconds())
        target = {
            id = newId,
            name = preset.name,
            url = preset.url or "",
            username = "",
            password = "",
            presetId = preset.id,
        }
        insert(cats, target)
        st.activeCatalogueId = newId
    else
        target = ui.getActiveOpdsCatalogue()
        target.presetId = preset.id
        target.name = preset.name
        if #(preset.url or "") > 0 then
            target.url = preset.url
        elseif preset.id == "calibre" and #(state.calibreUrl or "") > 0 then
            target.url = state.calibreUrl
        end
    end
    st.presetAddMode = false
    st.cache = {}
    st.cacheOrder = {}
    st.calibreStack = {}
    st.calibreSearchTemplate = nil
    ui.refreshStoreHubCards()
    flushStateToDisk()
    if #(target.url or "") > 0 and (not preset.requiresAuth or #(target.username or "") > 0) then
        ui.calibreConnectRoot(true)
    else
        st.tabIdx = 3 -- Server tab so user can enter URL or Patrons email
        st.selectedRow = 1
        st.scrollTop = 1
        anim.listInit = false
        wakeDisplay()
    end
end

function ui.removeActiveOpdsCatalogue()
    local cats = ui.ensureOpdsCatalogues()
    if #cats <= 1 then return end
    local _, idx = ui.findOpdsCatalogue(ui.store.activeCatalogueId)
    if idx then
        remove(cats, idx)
    end
    ui.store.activeCatalogueId = cats[1].id
    ui.refreshStoreHubCards()
    flushStateToDisk()
    ui.storeClose(true)
end

function ui.calibrePromptField(field)
    local st = ui.store
    local cat = ui.getActiveOpdsCatalogue()
    keyboardPrompt.active = true
    local initial = ""
    if field == "name" then
        keyboardPrompt.title = "Catalogue Name"
        keyboardPrompt.hint = "e.g. Standard Ebooks, My Calibre, Kavita"
        initial = (cat and cat.name) or "OPDS Catalogue"
    elseif field == "url" then
        keyboardPrompt.title = "OPDS / Feed URL"
        keyboardPrompt.hint = "e.g. 192.168.1.50:8080 or https://..."
        initial = (cat and #(cat.url or "") > 0) and cat.url or "http://192.168."
    elseif field == "user" then
        local isPatrons = (cat and cat.presetId == "standard-ebooks-patrons")
        keyboardPrompt.title = isPatrons and "Patrons Circle Email" or "Username / Email"
        keyboardPrompt.hint = isPatrons and "Enter your Patrons Circle email" or "Leave blank if no login needed"
        initial = (cat and cat.username) or ""
    else
        keyboardPrompt.title = "Password"
        keyboardPrompt.hint = "Leave blank if no password needed"
        initial = (cat and cat.password) or ""
    end
    pd.keyboard.textChangedCallback = function()
        isDirty = true
    end
    pd.keyboard.keyboardWillHideCallback = function(pressedOK)
        keyboardPrompt.active = false
        pd.keyboard.textChangedCallback = nil
        if pressedOK and cat then
            local raw = pd.keyboard.text or ""
            local trimmed = gsub(raw, "^%s*(.-)%s*$", "%1")
            if field == "name" then
                if #trimmed > 0 then cat.name = sub(trimmed, 1, 24) end
            elseif field == "url" then
                cat.url = trimmed
                if cat.id == "calibre" then state.calibreUrl = trimmed end
                ui.calibreSyncServerConfig()
                st.cache = {}
                st.cacheOrder = {}
            elseif field == "user" then
                cat.username = trimmed
                if cat.id == "calibre" then state.calibreUser = trimmed end
            else
                cat.password = raw
                if cat.id == "calibre" then state.calibrePass = raw end
            end
            ui.refreshStoreHubCards()
            flushStateToDisk()
        end
        wakeDisplay()
    end
    pd.keyboard.show(initial)
    wakeDisplay()
end

function ui.storeSelectTab(idx, forceRefresh)
    local st = ui.store
    local tabs = ui.storeActiveTabs()
    local total = #tabs
    local clamped = ((idx - 1) % total) + 1
    st.tabIdx = clamped
    st.detailBook = nil
    st.detailError = nil
    st.detailStatus = ""
    local tab = tabs[clamped]

    if st.provider == "calibre" then
        if tab.isSetup or tab.isPresets then
            ui.storeCancelRequest(false)
            st.errorMsg = nil
            st.selectedRow = 1
            st.scrollTop = 1
            anim.listInit = false
            wakeDisplay()
            return
        end
        if not ui.calibreSyncServerConfig() then
            st.tabIdx = 3
            st.errorMsg = nil
            st.selectedRow = 1
            st.scrollTop = 1
            anim.listInit = false
            wakeDisplay()
            return
        end
        if tab.isSearch then
            if #st.searchQuery > 0 then
                ui.storeQueueCatalog(ui.calibreBuildSearchPath(st.searchQuery), 1, 'Searching "' .. st.searchQuery .. '"', forceRefresh)
            else
                ui.storeCancelRequest(false)
                st.items = {}
                st.navItems = {}
                st.totalCount = 0
                st.nextPath = nil
                st.prevPath = nil
                st.page = 1
                st.selectedRow = 1
                st.scrollTop = 1
                st.errorMsg = nil
                st.status = ""
                st.detail = ""
                anim.listInit = false
                wakeDisplay()
            end
        else
            local top = st.calibreStack[#st.calibreStack]
            if not top then
                ui.calibreConnectRoot(forceRefresh)
            else
                ui.storeQueueCatalog(top.path, 1, "Loading " .. (top.label or "OPDS") .. "...", forceRefresh)
            end
        end
        return
    end

    if tab.isSearch then
        if #st.searchQuery > 0 then
            local qPath = "/ebooks/search.opds/?query=l.en+" .. ui.netUrlEncode(st.searchQuery) .. "&sort_order=downloads"
            ui.storeQueueCatalog(qPath, 1, 'Searching "' .. st.searchQuery .. '"', forceRefresh)
        else
            ui.storeCancelRequest(false)
            st.items = {}
            st.navItems = {}
            st.totalCount = 0
            st.nextPath = nil
            st.prevPath = nil
            st.page = 1
            st.selectedRow = 1
            st.scrollTop = 1
            st.errorMsg = nil
            st.status = ""
            st.detail = ""
            anim.listInit = false
            wakeDisplay()
        end
    else
        ui.storeQueueCatalog(tab.path, 1, "Loading " .. tab.label .. "...", forceRefresh)
    end
end

function ui.storePromptSearch()
    local isCalibre = (ui.store.provider == "calibre")
    keyboardPrompt.active = true
    keyboardPrompt.title = isCalibre and ("Search " .. ui.getActiveOpdsName()) or "Search Gutenberg"
    keyboardPrompt.hint = isCalibre and "Title, author, series, or tag" or "Title or author (70,000+ books)"
    pd.keyboard.textChangedCallback = function()
        isDirty = true
    end
    pd.keyboard.keyboardWillHideCallback = function(pressedOK)
        keyboardPrompt.active = false
        pd.keyboard.textChangedCallback = nil
        if pressedOK then
            local q = gsub(pd.keyboard.text or "", "^%s*(.-)%s*$", "%1")
            ui.store.searchQuery = q
            if isCalibre then
                ui.store.tabIdx = 2
                if #q > 0 and ui.calibreSyncServerConfig() then
                    ui.storeQueueCatalog(ui.calibreBuildSearchPath(q), 1, 'Searching "' .. q .. '"', true)
                else
                    ui.storeSelectTab(2, false)
                end
            else
                ui.store.tabIdx = #ui.storeTabs
                if #q > 0 then
                    local qPath = "/ebooks/search.opds/?query=l.en+" .. ui.netUrlEncode(q) .. "&sort_order=downloads"
                    ui.storeQueueCatalog(qPath, 1, 'Searching "' .. q .. '"', true)
                else
                    ui.storeSelectTab(#ui.storeTabs, false)
                end
            end
        end
        wakeDisplay()
    end
    pd.keyboard.show(ui.store.searchQuery or "")
    wakeDisplay()
end

function ui.storeStartDownload(item)
    if not item then return end
    local st = ui.store
    local isCalibre = (st.provider == "calibre")
    local host, port, ssl, path
    if isCalibre then
        host = st.calibreHost
        port = st.calibrePort
        ssl = st.calibreSsl
        path = item.downloadPath
    else
        local epubUrl = item.epubUrl or ("https://www.gutenberg.org/cache/epub/" .. tostring(item.id) .. "/pg" .. tostring(item.id) .. "-images.epub")
        host, port, ssl, path = ui.netParseUrl(epubUrl, "www.gutenberg.org", nil, true)
    end
    if not host or not path or not ui.storeIsAllowedHost(host) then
        st.detailError = "Invalid book download address."
        isDirty = true
        return
    end
    st.downloadExt = item.ext or ".epub"
    st.destPath = item.destPath or ui.storeBuildFilename(item.title, item.author, item.id, st.downloadExt)
    st.detailError = nil
    local catName = isCalibre and ui.getActiveOpdsName() or "Project Gutenberg"
    st.detailStatus = isCalibre and ("Connecting to " .. (st.calibreDisplayHost or catName) .. "...") or "Connecting to gutenberg.org..."
    st.pendingReq = {
        host = host,
        port = port,
        ssl = ssl,
        path = path,
        reason = isCalibre and ("Download book from " .. catName) or "Download public-domain EPUB book",
        mode = "epub",
    }
    wakeDisplay()
end

function ui.openStore()
    clearHoldStates()
    if ui.trimCoverCaches then ui.trimCoverCaches() end
    ui.storeCancelRequest(false)
    ui.store.provider = "gutenberg"
    ui.store.tabIdx = 1
    ui.store.searchQuery = ""
    ui.store.navItems = {}
    ui.store.returnTabIdx = currentTabIdx
    ui.store.detailBook = nil
    ui.store.detailError = nil
    ui.store.detailStatus = ""
    scene = SCENE_STORE
    activeModal = MODAL_NONE
    setupMenus()
    if not ui.netHasApi() then
        ui.store.errorMsg = "Requires Playdate OS 2.7 or newer."
        ui.store.items = {}
        wakeDisplay()
        return
    end
    ui.storeSelectTab(1, false)
end

function ui.openCalibre(catalogueId, openTabIdx)
    clearHoldStates()
    if ui.trimCoverCaches then ui.trimCoverCaches() end
    ui.storeCancelRequest(false)
    local cat = ui.findOpdsCatalogue(catalogueId or ui.store.activeCatalogueId or "calibre")
    ui.store.activeCatalogueId = cat and cat.id or "calibre"
    ui.store.presetAddMode = false
    ui.store.provider = "calibre"
    ui.store.searchQuery = ""
    ui.store.items = {}
    ui.store.navItems = {}
    ui.store.calibreStack = {}
    ui.store.calibreSearchTemplate = nil
    ui.store.returnTabIdx = currentTabIdx
    ui.store.detailBook = nil
    ui.store.detailError = nil
    ui.store.detailStatus = ""
    ui.store.errorMsg = nil
    scene = SCENE_STORE
    activeModal = MODAL_NONE
    setupMenus()
    if openTabIdx == 4 then
        ui.store.tabIdx = 4
        ui.store.selectedRow = 1
        ui.store.scrollTop = 1
        anim.listInit = false
        wakeDisplay()
        return
    end
    if not ui.netHasApi() then
        ui.store.tabIdx = 3
        ui.store.errorMsg = "Requires Playdate OS 2.7 or newer."
        wakeDisplay()
        return
    end
    if openTabIdx == 3 then
        ui.calibreSyncServerConfig()
        ui.store.tabIdx = 3
        ui.store.selectedRow = 1
        ui.store.scrollTop = 1
        anim.listInit = false
        wakeDisplay()
        return
    end
    if ui.calibreSyncServerConfig() then
        ui.calibreConnectRoot(false)
    else
        ui.store.tabIdx = 3
        ui.store.selectedRow = 1
        ui.store.scrollTop = 1
        anim.listInit = false
        wakeDisplay()
    end
end

function ui.openOpdsPresets()
    ui.openCalibre(nil, 4)
    ui.store.presetAddMode = true
    wakeDisplay()
end

function ui.storeGetRows()
    local st = ui.store
    local rows = {}
    local tabs = ui.storeActiveTabs()
    local tab = tabs[st.tabIdx]

    if st.provider == "calibre" and tab and tab.isPresets then
        local cats = ui.ensureOpdsCatalogues()
        local canAdd = (#cats < ui.MAX_OPDS_CATALOGUES)
        for i = 1, #ui.opdsPresets do
            local p = ui.opdsPresets[i]
            local actionPrefix = (st.presetAddMode and canAdd) and "+ " or ""
            insert(rows, {
                kind = "opdsPreset",
                preset = p,
                addAsNew = (st.presetAddMode and canAdd),
                label = actionPrefix .. p.name,
                value = p.subtitle,
                badge = p.badge,
            })
        end
        return rows
    end

    if st.provider == "calibre" and tab and tab.isSetup then
        local cat = ui.getActiveOpdsCatalogue()
        local cats = ui.ensureOpdsCatalogues()
        local nameDisp = (cat and #(cat.name or "") > 0) and sanitizeDisplayText(cat.name) or "OPDS Catalogue"
        local urlDisp = (cat and #(cat.url or "") > 0) and sanitizeDisplayText(cat.url) or "Not set (e.g. 192.168.1.50:8080)"
        local isPatrons = (cat and cat.presetId == "standard-ebooks-patrons")
        local userDisp = (cat and #(cat.username or "") > 0) and sanitizeDisplayText(cat.username)
            or (isPatrons and "Enter Patrons Circle email" or "None (optional)")
        local passDisp = (cat and #(cat.password or "") > 0) and "Saved (tap to change)"
            or (isPatrons and "Leave blank for Patrons" or "None (optional)")
        insert(rows, { kind = "calibreField", field = "name", label = "Catalogue Name", value = nameDisp })
        insert(rows, { kind = "calibreField", field = "url", label = "Server / Feed URL", value = urlDisp })
        insert(rows, { kind = "calibreField", field = "user", label = isPatrons and "Patrons Email" or "Username", value = userDisp })
        insert(rows, { kind = "calibreField", field = "pass", label = "Password", value = passDisp })
        insert(rows, { kind = "calibreConnect", label = "Connect Now", value = ui.calibreSyncServerConfig() and ("Open " .. st.calibreDisplayHost .. st.calibreOpdsPath) or "Enter your server URL above first" })
        if #cats > 1 then
            insert(rows, { kind = "removeCatalogue", label = "Remove Catalogue", value = "Remove " .. nameDisp .. " from Stores & Sync" })
        end
        return rows
    end

    if tab and tab.isSearch then
        local lbl = (#st.searchQuery > 0)
            and ('Search: "' .. sanitizeDisplayText(st.searchQuery) .. '"')
            or "Search by title or author..."
        insert(rows, { kind = "searchPrompt", label = lbl })
    end
    if st.provider == "calibre" and (not tab or not tab.isSearch) and #st.calibreStack > 1 then
        local parent = st.calibreStack[#st.calibreStack - 1]
        insert(rows, { kind = "calibreBack", label = "<- Back to " .. sanitizeDisplayText((parent and parent.label) or ui.getActiveOpdsName()) })
    end
    if st.prevPath then
        insert(rows, { kind = "prevPage", label = "<- Previous Page (Pg " .. max(1, st.page - 1) .. ")" })
    end
    if st.provider == "calibre" and st.navItems then
        for i = 1, #st.navItems do
            insert(rows, { kind = "nav", nav = st.navItems[i] })
        end
    end
    for i = 1, #st.items do
        insert(rows, { kind = "book", book = st.items[i] })
    end
    if st.nextPath then
        insert(rows, { kind = "nextPage", label = "Next Page (Pg " .. (st.page + 1) .. ") ->" })
    end
    return rows
end

function ui.storeMoveSelection(nextRow)
    local rows = ui.storeGetRows()
    local total = #rows
    if total == 0 then return end
    local st = ui.store
    local clamped = max(1, min(total, nextRow))
    local prevScroll = st.scrollTop
    st.selectedRow = clamped
    local visRows = 4
    if st.selectedRow < st.scrollTop then
        st.scrollTop = st.selectedRow
    elseif st.selectedRow > st.scrollTop + visRows - 1 then
        st.scrollTop = st.selectedRow - visRows + 1
    end
    st.scrollTop = max(1, min(st.scrollTop, max(1, total - visRows + 1)))
    local targetY = 40 + (st.selectedRow - st.scrollTop) * 44
    if prevScroll == st.scrollTop then
        startTween(anim.listSelY, evalTween(anim.listSelY, pd.getCurrentTimeMilliseconds()), targetY, 120)
    else
        snapTween(anim.listSelY, targetY)
    end
    wakeDisplay()
end

function ui.storeUnescapeXml(str)
    if type(str) ~= "string" then return "" end
    local s = gsub(str, "<!%[CDATA%[(.-)%]%]>", "%1")
    s = gsub(s, "<[^>]+>", " ")
    s = gsub(s, "&amp;", "&")
    s = gsub(s, "&lt;", "<")
    s = gsub(s, "&gt;", ">")
    s = gsub(s, "&quot;", '"')
    s = gsub(s, "&apos;", "'")
    s = gsub(s, "&#39;", "'")
    s = gsub(s, "&#x27;", "'")
    s = gsub(s, "[\r\n\t]+", " ")
    s = gsub(s, "%s+", " ")
    s = gsub(s, "^%s*(.-)%s*$", "%1")
    return s
end

function ui.storeExtractOpdsLink(xml, relName)
    for tag in string.gmatch(xml, "<link%s+([^>]-)/?>") do
        if find(tag, 'rel="' .. relName .. '"', 1, true) or find(tag, "rel='" .. relName .. "'", 1, true) then
            local href = match(tag, 'href="([^"]+)"') or match(tag, "href='([^']+)'")
            if href then
                local cleanHref = ui.storeUnescapeXml(href)
                local h, _, _, p = ui.netParseUrl(cleanHref, "www.gutenberg.org", nil, true)
                if h and p and ui.netIsAllowedHost(h) then
                    return p
                end
            end
        end
    end
    return nil
end

function ui.calibreParseOpds(body, currentPath)
    if type(body) ~= "string" or not find(body, "<feed", 1, true) then
        return nil
    end
    local firstEntryPos = find(body, "<entry", 1, true)
    local feedHead = firstEntryPos and sub(body, 1, firstEntryPos - 1) or body
    local rawFeedTitle = match(feedHead, "<title[^>]*>(.-)</title>")
    local feedTitle = (rawFeedTitle and #rawFeedTitle > 0) and sanitizeDisplayText(ui.storeUnescapeXml(rawFeedTitle)) or ui.getActiveOpdsName()

    local nextPath, prevPath, searchTemplate = nil, nil, nil
    for tag in string.gmatch(feedHead, "<link%s+([^>]-)/?>") do
        local rel = lower(match(tag, 'rel="([^"]+)"') or match(tag, "rel='([^']+)'") or "")
        local href = match(tag, 'href="([^"]+)"') or match(tag, "href='([^']+)'")
        if href then
            if rel == "next" and not nextPath then
                nextPath = ui.calibreResolvePath(href, currentPath)
            elseif (rel == "previous" or rel == "prev") and not prevPath then
                prevPath = ui.calibreResolvePath(href, currentPath)
            elseif rel == "search" and find(href, "{searchTerms}", 1, true) and not searchTemplate then
                searchTemplate = ui.calibreResolvePath(href, currentPath)
            end
        end
    end

    local navItems = {}
    local items = {}
    local seq = 0
    for entry in string.gmatch(body, "<entry[^>]*>(.-)</entry>") do
        seq = seq + 1
        local rawTitle = match(entry, "<title[^>]*>(.-)</title>")
        local title = rawTitle and sanitizeDisplayText(ui.storeUnescapeXml(rawTitle)) or ""
        if #title > 0 then
            local rawId = match(entry, "<id[^>]*>(.-)</id>") or tostring(seq)
            local entryId = ui.storeUnescapeXml(rawId)
            local authors = {}
            for aBlock in string.gmatch(entry, "<author[^>]*>(.-)</author>") do
                local aName = match(aBlock, "<name[^>]*>(.-)</name>")
                if aName then
                    local cleanA = sanitizeDisplayText(ui.storeUnescapeXml(aName))
                    if #cleanA > 0 then insert(authors, cleanA) end
                end
            end
            local author = (#authors > 0) and table.concat(authors, ", ") or "Unknown Author"
            local rawSummary = match(entry, "<summary[^>]*>(.-)</summary>") or match(entry, "<content[^>]*>(.-)</content>") or ""
            local summary = sanitizeDisplayText(ui.storeUnescapeXml(rawSummary))

            local bestAcqPath, bestExt, bestFmt, bestPri = nil, nil, nil, 99
            local bestNavPath = nil

            for tag in string.gmatch(entry, "<link%s+([^>]-)/?>") do
                local rel = lower(match(tag, 'rel="([^"]+)"') or match(tag, "rel='([^']+)'") or "")
                local ltype = lower(match(tag, 'type="([^"]+)"') or match(tag, "type='([^']+)'") or "")
                local href = match(tag, 'href="([^"]+)"') or match(tag, "href='([^']+)'")
                if href then
                    local hrefL = lower(href)
                    local isAcq = find(rel, "opds-spec.org/acquisition", 1, true)
                        or rel == "acquisition"
                        or rel == "enclosure"
                        or find(hrefL, "/get/epub/", 1, true)
                        or find(hrefL, "/get/pdb/", 1, true)
                        or find(hrefL, "/get/txt/", 1, true)
                        or find(hrefL, "/opds/download/", 1, true)

                    if isAcq then
                        local ext, fmt, pri = nil, nil, 99
                        if find(ltype, "application/epub+zip", 1, true) or find(hrefL, "/epub/", 1, true) or match(hrefL, "%.epub$") or match(hrefL, "%.epub%?") then
                            local isVariant = find(hrefL, "_advanced.epub", 1, true) or find(hrefL, ".kepub.epub", 1, true) or find(hrefL, "advanced.epub", 1, true)
                            ext, fmt, pri = ".epub", "EPUB", isVariant and 1.5 or 1
                        elseif find(ltype, "application/vnd.palm", 1, true) or find(hrefL, "/pdb/", 1, true) or match(hrefL, "%.pdb$") or match(hrefL, "%.pdb%?") then
                            ext, fmt, pri = ".pdb", "PDB", 2
                        elseif find(ltype, "text/plain", 1, true) or find(hrefL, "/txt/", 1, true) or match(hrefL, "%.txt$") or match(hrefL, "%.txt%?") then
                            ext, fmt, pri = ".txt", "TXT", 3
                        elseif match(hrefL, "%.xtc$") or match(hrefL, "%.xtc%?") then
                            ext, fmt, pri = ".xtc", "XTC", 4
                        end
                        if ext and pri < bestPri then
                            local resolved = ui.calibreResolvePath(href, currentPath)
                            if resolved then
                                bestAcqPath, bestExt, bestFmt, bestPri = resolved, ext, fmt, pri
                            end
                        end
                    elseif not bestNavPath then
                        if find(ltype, "application/atom+xml", 1, true)
                            or rel == "subsection"
                            or find(rel, "opds-spec.org/sort/", 1, true)
                            or find(rel, "opds-spec.org/crawlable", 1, true)
                        then
                            bestNavPath = ui.calibreResolvePath(href, currentPath)
                        end
                    end
                end
            end

            if bestAcqPath then
                insert(items, {
                    id = entryId,
                    title = title,
                    author = author,
                    summary = summary,
                    ext = bestExt,
                    formatLabel = bestFmt,
                    downloadPath = bestAcqPath,
                    destPath = ui.storeBuildFilename(title, author, seq, bestExt),
                    tags = {},
                    downloads = 0,
                    lang = bestFmt,
                })
            elseif bestNavPath then
                insert(navItems, {
                    title = title,
                    subtitle = summary,
                    path = bestNavPath,
                })
            end
        end
    end

    return {
        feedTitle = feedTitle,
        navItems = navItems,
        items = items,
        totalCount = #navItems + #items,
        nextPath = nextPath,
        prevPath = prevPath,
        searchTemplate = searchTemplate,
    }
end

function ui.storeParseCatalogOpds(body)
    if type(body) ~= "string" or not find(body, "<feed", 1, true) then
        return nil
    end
    local items = {}
    local firstEntryPos = find(body, "<entry", 1, true)
    local feedHead = firstEntryPos and sub(body, 1, firstEntryPos - 1) or body
    local nextPath = ui.storeExtractOpdsLink(feedHead, "next")
    local prevPath = ui.storeExtractOpdsLink(feedHead, "previous")

    local activeTab = ui.storeTabs[ui.store.tabIdx]
    local defaultTag = (activeTab and not activeTab.isSearch and activeTab.id ~= "popular") and activeTab.label or nil

    for entry in string.gmatch(body, "<entry>(.-)</entry>") do
        local idStr = match(entry, "<id>.-/ebooks/(%d+)%.opds</id>")
        local rawTitle = match(entry, "<title[^>]*>(.-)</title>")
        if idStr and rawTitle then
            local id = floor(tonumber(idStr) or 0)
            local title = sanitizeDisplayText(ui.storeUnescapeXml(rawTitle))
            if id > 0 and #title > 0 then
                local rawContent = match(entry, "<content[^>]*>(.-)</content>") or ""
                local cleanContent = ui.storeUnescapeXml(rawContent)
                local dlNum = tonumber(match(cleanContent, "^(%d+)%s+downloads$"))
                local author
                if dlNum then
                    author = "Project Gutenberg"
                elseif #cleanContent > 0 then
                    author = sanitizeDisplayText(ui.storeFormatAuthor(cleanContent))
                else
                    author = "Unknown Author"
                end
                local tags = {}
                if defaultTag then insert(tags, defaultTag) end
                insert(items, {
                    id = id,
                    title = title,
                    author = author,
                    downloads = dlNum or 0,
                    lang = "EN",
                    ext = ".epub",
                    formatLabel = "EPUB",
                    tags = tags,
                    epubUrl = "https://www.gutenberg.org/cache/epub/" .. tostring(id) .. "/pg" .. tostring(id) .. "-images.epub",
                    destPath = ui.storeBuildFilename(title, author, id, ".epub"),
                })
            end
        end
    end

    return {
        items = items,
        navItems = {},
        totalCount = #items,
        nextPath = nextPath,
        prevPath = prevPath,
    }
end

function ui.storeParseCatalogJson(body)
    if ui.store.provider == "calibre" then
        return ui.calibreParseOpds(body, ui.store.curPath)
    end
    if type(body) == "string" and find(body, "<feed", 1, true) then
        return ui.storeParseCatalogOpds(body)
    end
    collectgarbage("collect")
    local okDec, parsed = pcall(json.decode, body or "")
    if not okDec or type(parsed) ~= "table" or type(parsed.results) ~= "table" then
        return nil
    end
    local items = {}
    for i = 1, #parsed.results do
        local r = parsed.results[i]
        if type(r) == "table" and tonumber(r.id) and type(r.title) == "string" then
            local id = floor(tonumber(r.id))
            local title = sanitizeDisplayText(gsub(r.title, "[\r\n]+", " "))
            local rawAuthor = ""
            if type(r.authors) == "table" and r.authors[1] and r.authors[1].name then
                rawAuthor = tostring(r.authors[1].name)
            end
            local author = ui.storeFormatAuthor(rawAuthor)
            local epubUrl = "https://www.gutenberg.org/cache/epub/" .. tostring(id) .. "/pg" .. tostring(id) .. "-images.epub"
            insert(items, {
                id = id,
                title = title,
                author = author,
                downloads = tonumber(r.download_count) or 0,
                lang = "EN",
                ext = ".epub",
                formatLabel = "EPUB",
                tags = {},
                epubUrl = epubUrl,
                destPath = ui.storeBuildFilename(title, author, id, ".epub"),
            })
        end
    end
    parsed = nil
    collectgarbage("collect")
    return {
        items = items,
        navItems = {},
        totalCount = #items,
        nextPath = nil,
        prevPath = nil,
    }
end

function ui.storeLaunchRequest(host, port, ssl, path, reason, mode, cacheKey)
    local st = ui.store
    ui.storeCleanupConn(false)
    if not ui.storeIsAllowedHost(host) then
        st.busy = false
        st.mode = nil
        if mode == "epub" then
            st.detailError = "Blocked untrusted host."
        else
            st.errorMsg = "Blocked untrusted host."
        end
        isDirty = true
        return
    end

    st.busy = true
    st.mode = mode
    st.httpStatus = 0
    st.bytesReceived = 0
    st.bytesTotal = 0
    st.chunks = (mode == "catalog") and {} or nil
    st.headProbe = ""
    st.curHost = host
    st.curPort = port
    st.curSsl = ssl
    st.curPath = path
    st.curReason = reason
    st.curCacheKey = cacheKey

    if not ui.netHasApi() then
        st.busy = false
        st.mode = nil
        st.errorMsg = "Requires Playdate OS 2.7 or newer."
        isDirty = true
        return
    end

    local okNew, connOrErr = pcall(pd.network.http.new, host, port, ssl, reason)
    if not okNew or not connOrErr then
        st.busy = false
        st.mode = nil
        local msg = sanitizeDisplayText(tostring(connOrErr or "Allow Wi-Fi access in Playdate prompt."))
        if mode == "epub" then st.detailError = msg else st.errorMsg = msg end
        isDirty = true
        return
    end

    local conn = connOrErr
    st.conn = conn
    st.wifiActive = true
    local launchNow = pd.getCurrentTimeMilliseconds()
    st.lastNetMs = launchNow
    st.lastDataMs = launchNow
    st.lastStatusMs = 0
    st.lastPulseMs = launchNow
    if conn.setConnectTimeout then conn:setConnectTimeout(15) end
    if conn.setReadTimeout then conn:setReadTimeout(25) end
    if conn.setReadBufferSize then conn:setReadBufferSize(16 * 1024) end
    if conn.setKeepAlive then conn:setKeepAlive(false) end

    local completed = false

    local function updateProgressLabel(nowMs, force)
        if not force and (nowMs - (st.lastStatusMs or 0) < 150) then return end
        st.lastStatusMs = nowMs
        local sec = max(0, (nowMs - (st.startedMs or nowMs)) / 1000)
        local kb = floor(st.bytesReceived / 1024)
        if st.mode == "epub" and st.httpStatus == 200 then
            if st.bytesTotal > 0 then
                local totKb = max(1, floor((st.bytesTotal + 512) / 1024))
                local pct = min(100, floor((st.bytesReceived * 100) / st.bytesTotal))
                st.detailStatus = format("Downloading %d%% · %d / %d KB · %.1fs", pct, kb, totKb, sec)
            else
                st.detailStatus = format("Downloading %d KB · %.1fs", kb, sec)
            end
        elseif st.mode == "catalog" then
            st.detail = format("%d KB received · %.1fs", kb, sec)
        end
        isDirty = true
    end

    local function drainAvailable()
        if completed or not st.conn or st.conn ~= conn then return false end
        local gotAny = false
        local avail = (conn.getBytesAvailable and conn:getBytesAvailable()) or 0
        while avail > 0 do
            local toRead = min(avail, 8192)
            local data = conn:read(toRead)
            if not data or #data == 0 then break end
            gotAny = true
            st.bytesReceived = st.bytesReceived + #data
            if st.httpStatus == 200 then
                if st.mode == "epub" then
                    if #st.headProbe < 4 then
                        st.headProbe = st.headProbe .. sub(data, 1, 4 - #st.headProbe)
                    end
                    if st.dlFile then
                        st.dlFile:write(data)
                    end
                elseif st.mode == "catalog" and st.chunks and st.bytesReceived <= 256 * 1024 then
                    insert(st.chunks, data)
                end
            end
            avail = (conn.getBytesAvailable and conn:getBytesAvailable()) or 0
        end
        if conn.getProgress then
            local _, tot = conn:getProgress()
            if tot and tot > 0 and st.bytesTotal == 0 then st.bytesTotal = tot end
        end
        if gotAny then
            local nowMs = pd.getCurrentTimeMilliseconds()
            st.lastNetMs = nowMs
            st.lastDataMs = nowMs
            updateProgressLabel(nowMs, false)
        end
        return gotAny
    end

    local function finishRequest()
        if completed or st.conn ~= conn then return end
        drainAvailable()
        completed = true
        local errStr = conn.getError and conn:getError()
        local statusCode = st.httpStatus
        if statusCode == 0 and conn.getResponseStatus then
            statusCode = conn:getResponseStatus() or 0
            st.httpStatus = statusCode
        end
        local received = st.bytesReceived
        local nowDone = pd.getCurrentTimeMilliseconds()
        local elapsed = max(0.1, (nowDone - (st.startedMs or nowDone)) / 1000)
        local modeDone = st.mode
        local cKey = st.curCacheKey
        local body = (modeDone == "catalog" and st.chunks) and table.concat(st.chunks) or nil
        local head4 = st.headProbe
        local dlExt = st.downloadExt or ".epub"

        ui.storeCleanupConn(false)
        st.busy = false
        st.mode = nil
        st.lastNetMs = nowDone

        if errStr and #tostring(errStr) > 0 and not (statusCode == 200 and received > 1024 and st.bytesTotal > 0 and received >= st.bytesTotal) then
            if modeDone == "epub" and pd.file.exists(st.tmpPath) then pd.file.delete(st.tmpPath) end
            local msg = sanitizeDisplayText(tostring(errStr))
            if modeDone == "epub" then st.detailError = msg else st.errorMsg = msg end
        elseif statusCode == 401 then
            if modeDone == "epub" and pd.file.exists(st.tmpPath) then pd.file.delete(st.tmpPath) end
            local msg = "Login required (HTTP 401). Set user & password in Server tab."
            if modeDone == "epub" then st.detailError = msg else st.errorMsg = msg end
        elseif statusCode ~= 200 then
            if modeDone == "epub" and pd.file.exists(st.tmpPath) then pd.file.delete(st.tmpPath) end
            local msg = (statusCode > 0) and format("Server returned HTTP %d.", statusCode) or "Connection closed before response."
            if modeDone == "epub" then st.detailError = msg else st.errorMsg = msg end
        elseif modeDone == "catalog" then
            local parsed = ui.storeParseCatalogJson(body)
            body = nil
            if parsed then
                st.items = parsed.items or {}
                st.navItems = parsed.navItems or {}
                st.totalCount = parsed.totalCount or (#st.items + #st.navItems)
                st.nextPath = parsed.nextPath
                st.prevPath = parsed.prevPath
                if parsed.feedTitle then st.calibreFeedTitle = parsed.feedTitle end
                if parsed.searchTemplate then st.calibreSearchTemplate = parsed.searchTemplate end
                st.selectedRow = 1
                st.scrollTop = 1
                anim.listInit = false
                st.errorMsg = nil
                if cKey then
                    if not st.cache[cKey] then
                        insert(st.cacheOrder, cKey)
                        while #st.cacheOrder > 8 do
                            local oldK = remove(st.cacheOrder, 1)
                            if oldK then st.cache[oldK] = nil end
                        end
                    end
                    st.cache[cKey] = parsed
                end
            else
                st.errorMsg = "Could not parse catalogue response."
            end
        elseif modeDone == "epub" then
            local validDownload
            if dlExt == ".epub" then
                validDownload = (#head4 >= 4 and byte(head4, 1) == 80 and byte(head4, 2) == 75 and byte(head4, 3) == 3 and byte(head4, 4) == 4) and received > 1024
            else
                validDownload = received > 128
            end
            if validDownload and pd.file.exists(st.tmpPath) and st.destPath then
                if pd.file.exists(st.destPath) then pd.file.delete(st.destPath) end
                local renamed = pd.file.rename(st.tmpPath, st.destPath)
                if renamed then
                    ui.registerDownloadedBook(st.destPath, st.detailBook, received)
                    st.detailError = nil
                    st.detailStatus = format("Saved (%d KB · %.1fs)! Press [A] to Read.", max(1, floor(received / 1024)), elapsed)
                else
                    pd.file.delete(st.tmpPath)
                    st.detailError = "Could not save book to books/."
                end
            else
                if pd.file.exists(st.tmpPath) then pd.file.delete(st.tmpPath) end
                st.detailError = (dlExt == ".epub") and "Download was not a valid EPUB file." or "Download was empty or incomplete."
            end
        end
        isDirty = true
        wakeDisplay()
    end

    st.drainFn = drainAvailable
    st.finishFn = finishRequest

    conn:setHeadersReadCallback(function()
        if completed or st.conn ~= conn then return end
        st.httpStatus = (conn.getResponseStatus and conn:getResponseStatus()) or 0
        local hdrs = conn.getResponseHeaders and conn:getResponseHeaders()
        local loc = nil
        if type(hdrs) == "table" then
            for k, v in pairs(hdrs) do
                local lk = lower(tostring(k))
                if lk == "location" then
                    loc = tostring(v)
                elseif lk == "content-length" then
                    local cl = tonumber(v)
                    if cl and cl > 0 then st.bytesTotal = cl end
                end
            end
        end
        if st.bytesTotal == 0 and conn.getProgress then
            local _, tot = conn:getProgress()
            if tot and tot > 0 then st.bytesTotal = tot end
        end
        if st.httpStatus == 301 or st.httpStatus == 302 or st.httpStatus == 303 or st.httpStatus == 307 or st.httpStatus == 308 then
            if loc and st.redirects < 5 then
                local rHost, rPort, rSsl, rPath = ui.netParseUrl(loc, st.curHost, st.curPort, st.curSsl)
                if rHost and rPath and ui.storeIsAllowedHost(rHost) then
                    completed = true
                    st.redirects = st.redirects + 1
                    if st.mode == "epub" then
                        st.detailStatus = "Following redirect..."
                    else
                        st.detail = "Following redirect..."
                    end
                    st.pendingRedirect = {
                        host = rHost,
                        port = rPort,
                        ssl = rSsl,
                        path = rPath,
                        reason = st.curReason,
                        mode = st.mode,
                        cacheKey = st.curCacheKey,
                    }
                    ui.storeCleanupConn(false)
                    isDirty = true
                    return
                end
            end
        elseif st.httpStatus == 200 and st.mode == "epub" then
            if not pd.file.isdir("books") then pd.file.mkdir("books") end
            if pd.file.exists(st.tmpPath) then pd.file.delete(st.tmpPath) end
            st.dlFile = pd.file.open(st.tmpPath, pd.file.kFileWrite)
            if not st.dlFile then
                completed = true
                ui.storeCancelRequest(false)
                st.detailError = "Disk write failed (books/)."
                isDirty = true
                return
            end
            updateProgressLabel(pd.getCurrentTimeMilliseconds(), true)
        elseif st.httpStatus == 200 and st.mode == "catalog" then
            st.status = "Receiving catalogue..."
        end
        isDirty = true
    end)

    conn:setRequestCallback(function()
        if completed or st.conn ~= conn then return end
        drainAvailable()
        local nowMs = pd.getCurrentTimeMilliseconds()
        st.lastNetMs = nowMs
        if nowMs - (st.lastPaintMs or 0) >= 220 then
            st.lastPaintMs = nowMs
            updateProgressLabel(nowMs, false)
        end
    end)

    conn:setRequestCompleteCallback(finishRequest)
    if conn.setConnectionClosedCallback then
        conn:setConnectionClosedCallback(finishRequest)
    end

    local reqHeaders = { Connection = "close" }
    if st.provider == "calibre" then
        local auth = ui.calibreAuthHeaders()
        if auth then
            for k, v in pairs(auth) do reqHeaders[k] = v end
        end
    end
    local okGet, getErr = conn:get(path, reqHeaders)
    if not okGet then
        completed = true
        ui.storeCleanupConn(true)
        st.busy = false
        st.mode = nil
        local msg = sanitizeDisplayText(tostring(getErr or "Check Wi-Fi connection."))
        if mode == "epub" then st.detailError = msg else st.errorMsg = msg end
    end
    isDirty = true
end

function ui.stepStore(now)
    local st = ui.store
    if st.pendingRedirect then
        local r = st.pendingRedirect
        st.pendingRedirect = nil
        ui.storeLaunchRequest(r.host, r.port, r.ssl, r.path, r.reason, r.mode, r.cacheKey)
        return
    end
    if st.pendingReq then
        local r = st.pendingReq
        st.pendingReq = nil
        st.startedMs = now
        st.lastPaintMs = now
        st.lastPulseMs = now
        st.lastStatusMs = 0
        st.redirects = 0
        ui.storeLaunchRequest(r.host, r.port, r.ssl, r.path, r.reason, r.mode, r.cacheKey)
        return
    end
    if st.busy then
        if st.drainFn then
            st.drainFn()
        end
        if st.httpStatus == 200 and st.bytesTotal > 0 and st.bytesReceived >= st.bytesTotal and st.finishFn and (now - (st.lastDataMs or now)) >= 1200 then
            st.finishFn()
            return
        end
        if now - (st.lastPulseMs or 0) >= 180 then
            st.lastPulseMs = now
            isDirty = true
        end
    end
end

function ui.drawStoreDetailCard(now)
    local st = ui.store
    local item = st.detailBook
    if not item then return end
    local isCalibre = (st.provider == "calibre")

    gfx.setColor(gfx.kColorBlack)
    gfx.setDitherPattern(0.55, gfx.image.kDitherTypeBayer4x4)
    gfx.fillRect(0, 0, SCREEN_W, SCREEN_H)
    gfx.setColor(gfx.kColorBlack)

    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(20, 14 + my, 360, 212)

    -- Book Title & Author
    setUiFont()
    gfx.drawTextInRect("*" .. item.title .. "*", 32, 22 + my, 336, 40, nil, "...")
    setUiMetaFont()
    gfx.drawTextInRect(item.author or "Unknown Author", 32, 62 + my, 336, 18, nil, "...")
    gfx.drawLine(32, 82 + my, 368, 82 + my)

    -- Catalogue metadata + summary/genre tag
    local metaLine, tagStr
    local catName = "OPDS"
    if isCalibre then
        local cat = ui.getActiveOpdsCatalogue()
        catName = sanitizeDisplayText((cat and cat.name) or "OPDS")
        metaLine = format("%s · %s · %s", catName, item.formatLabel or "EPUB", sanitizeDisplayText(st.calibreDisplayHost or "Server"))
        tagStr = (item.summary and #item.summary > 0) and item.summary or ("From " .. catName .. ".")
    else
        metaLine = (item.downloads and item.downloads > 0)
            and format("PG #%d · %s · %s downloads", item.id, item.lang or "EN", ui.storeFormatCount(item.downloads))
            or format("PG #%d · %s · Project Gutenberg", item.id, item.lang or "EN")
        tagStr = (item.tags and #item.tags > 0) and table.concat(item.tags, " · ") or "Public Domain Classic"
    end
    gfx.drawTextInRect(metaLine, 32, 88 + my, 336, 18, nil, "...")
    gfx.drawTextInRect(tagStr, 32, 108 + my, 336, 32, nil, "...")

    -- Action / Download progress box
    local boxY = 144 + my
    gfx.drawRoundRect(32, boxY, 336, 52, 4)
    local installed = ui.storeFindInstalledBook(item)
    local isDownloading = st.busy and st.mode == "epub"
    if isDownloading then
        local liveStatus = st.detailStatus or "Connecting..."
        if st.httpStatus == 200 and st.bytesReceived > 0 then
            local sec = max(0, (now - (st.startedMs or now)) / 1000)
            local kb = floor(st.bytesReceived / 1024)
            if st.bytesTotal > 0 then
                local totKb = max(1, floor((st.bytesTotal + 512) / 1024))
                local pct = min(100, floor((st.bytesReceived * 100) / st.bytesTotal))
                liveStatus = format("Downloading %d%% · %d / %d KB · %.1fs", pct, kb, totKb, sec)
            else
                liveStatus = format("Downloading %d KB · %.1fs", kb, sec)
            end
        end
        gfx.drawTextInRect(sanitizeDisplayText(liveStatus), 40, boxY + 6, 320, 18, nil, "...")
        local barX, barY, barW = 40, boxY + 30, 320
        gfx.drawRect(barX, barY, barW, 10)
        if st.bytesTotal > 0 then
            local pct = max(0, min(1, st.bytesReceived / st.bytesTotal))
            local fw = floor((barW - 2) * pct)
            if fw > 0 then gfx.fillRect(barX + 1, barY + 1, fw, 8) end
        else
            local pulse = floor(((now / 16) % max(1, barW - 44)))
            gfx.fillRect(barX + 1 + pulse, barY + 1, 40, 8)
        end
    elseif st.detailError then
        gfx.drawTextInRect("Error: " .. sanitizeDisplayText(st.detailError), 40, boxY + 8, 320, 18, nil, "...")
        ui.drawRichText("Press [A] to retry download.", 40, boxY + 28, kTextAlignment.left)
    elseif installed then
        local msg = (#(st.detailStatus or "") > 0) and st.detailStatus or "In your Folio library."
        gfx.drawTextInRect(sanitizeDisplayText(msg), 40, boxY + 8, 320, 18, nil, "...")
        ui.drawRichText("Press [A] to open & start reading.", 40, boxY + 28, kTextAlignment.left)
    else
        gfx.drawTextInRect(isCalibre and ((item.formatLabel or "EPUB") .. " Download") or "Free Public-Domain EPUB", 40, boxY + 8, 320, 18, nil, "...")
        gfx.drawTextInRect("Saves to books/ for offline reading.", 40, boxY + 28, 320, 18, nil, "...")
    end

    local dlLabel = "[A] Download " .. (item.formatLabel or "EPUB") .. " · [B] Back"
    local hint = isDownloading and "[B] Cancel Download"
        or (installed and "[A] Read Now · [B] Back" or dlLabel)
    ui.drawRichText(hint, SCREEN_W / 2, 203 + my, kTextAlignment.center)
    setUiFont()
end

function ui.drawStore(now)
    local st = ui.store
    local isCalibre = (st.provider == "calibre")
    local tabs = ui.storeActiveTabs()
    gfx.clear(gfx.kColorWhite)
    gfx.setColor(gfx.kColorBlack)

    -- Top Header (18px): Title + Wi-Fi/Host status
    setUiMetaFont()
    local opdsBaseName = "OPDS Catalogue"
    if isCalibre then
        local cat = ui.getActiveOpdsCatalogue()
        opdsBaseName = (cat and cat.name) or "OPDS Catalogue"
        local hdrTitle = "*" .. sanitizeDisplayText(opdsBaseName) .. "*"
        local topCrumb = st.calibreStack[#st.calibreStack]
        if tabs[st.tabIdx] and tabs[st.tabIdx].isPresets and st.presetAddMode then
            hdrTitle = "*Add OPDS Catalogue*"
        elseif tabs[st.tabIdx] and not tabs[st.tabIdx].isSetup and not tabs[st.tabIdx].isPresets and not tabs[st.tabIdx].isSearch and topCrumb and #st.calibreStack > 1 then
            hdrTitle = "*" .. sanitizeDisplayText(opdsBaseName) .. "* · " .. sanitizeDisplayText(topCrumb.label or "")
        end
        gfx.drawTextInRect(hdrTitle, 12, 2, 230, UI_META_H + 2, nil, "...")
    else
        gfx.drawText("*Gutenberg Store*", 12, 2)
    end
    local rightStatus
    if isCalibre and #(st.calibreDisplayHost or "") > 0 then
        rightStatus = sanitizeDisplayText(st.calibreDisplayHost)
    elseif st.totalCount > 0 and not st.busy then
        rightStatus = format("Pg %d · %s", st.page, ui.netWifiLabel())
    else
        rightStatus = "Wi-Fi: " .. ui.netWifiLabel()
    end
    gfx.drawTextInRect(rightStatus, 246, 2, 142, UI_META_H + 2, nil, "...", kTextAlignment.right)

    -- Category Tab Strip (y = 19..37) — measure active bold text with gfx.getTextSize(lbl)
    local tx = 10
    for i = 1, #tabs do
        local tab = tabs[i]
        local isSel = (i == st.tabIdx)
        local lbl = isSel and ("*" .. tab.label .. "*") or tab.label
        local textW = gfx.getTextSize(lbl)
        local tw = textW + 10
        if isSel then
            gfx.fillRoundRect(tx, 19, tw, 17, 3)
            gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
            gfx.drawText(lbl, tx + 5, 19)
            gfx.setImageDrawMode(gfx.kDrawModeCopy)
        else
            gfx.drawText(lbl, tx + 5, 19)
        end
        tx = tx + tw + 3
    end
    gfx.drawLine(0, 38, SCREEN_W, 38)

    local rows = ui.storeGetRows()
    local activeTab = tabs[st.tabIdx]

    -- Main Body (y = 40..216)
    if st.busy and st.mode == "catalog" then
        setUiFont()
        gfx.drawTextAligned("*" .. sanitizeDisplayText(st.status or "Loading...") .. "*", SCREEN_W / 2, 92, kTextAlignment.center)
        setUiMetaFont()
        gfx.drawTextAligned(sanitizeDisplayText(st.detail or ""), SCREEN_W / 2, 116, kTextAlignment.center)
        local barX, barY, barW = 76, 142, 248
        gfx.drawRoundRect(barX, barY, barW, 10, 3)
        local pulse = floor(((now / 14) % max(1, barW - 48)))
        gfx.fillRoundRect(barX + 2 + pulse, barY + 2, 44, 6, 2)
    elseif st.errorMsg and not (activeTab and (activeTab.isSetup or activeTab.isPresets)) then
        setUiFont()
        gfx.drawTextAligned(isCalibre and "*Could Not Reach Catalogue*" or "*Could Not Reach Store*", SCREEN_W / 2, 82, kTextAlignment.center)
        setUiMetaFont()
        gfx.drawTextInRect(sanitizeDisplayText(st.errorMsg), 28, 108, 344, 44, nil, "...", kTextAlignment.center)
        ui.drawRichText(isCalibre and "[A] Retry · [R] Server · [B] Exit" or "Press [A] to retry · [B] Exit", SCREEN_W / 2, 160, kTextAlignment.center)
    elseif #rows == 0 or (activeTab and activeTab.isSearch and #st.searchQuery == 0) then
        if activeTab and activeTab.isSearch and #st.searchQuery == 0 then
            setUiFont()
            gfx.drawTextInRect(isCalibre and ("*Search " .. sanitizeDisplayText(opdsBaseName) .. "*") or "*Search Project Gutenberg*", 24, 84, 352, UI_FONT_H + 4, nil, "...", kTextAlignment.center)
            setUiMetaFont()
            gfx.drawTextInRect(isCalibre and ("Query " .. sanitizeDisplayText(st.calibreDisplayHost or "your OPDS catalogue")) or "Browse 70,000+ free public-domain EPUBs.", 24, 110, 352, UI_META_H + 4, nil, "...", kTextAlignment.center)
            ui.drawRichText("Press [A] to type a title or author.", SCREEN_W / 2, 134, kTextAlignment.center)
        else
            setUiFont()
            gfx.drawTextAligned("*No Books Found*", SCREEN_W / 2, 94, kTextAlignment.center)
            setUiMetaFont()
            ui.drawRichText("Try another section or press [A] to search.", SCREEN_W / 2, 122, kTextAlignment.center)
        end
    else
        local visRows = 4
        st.selectedRow = max(1, min(#rows, st.selectedRow))
        if st.selectedRow < st.scrollTop then
            st.scrollTop = st.selectedRow
        elseif st.selectedRow > st.scrollTop + visRows - 1 then
            st.scrollTop = st.selectedRow - visRows + 1
        end
        st.scrollTop = max(1, min(st.scrollTop, max(1, #rows - visRows + 1)))

        local yStart = 40
        local rowPitch = 44
        local rowH = 40
        local targetSelY = yStart + (st.selectedRow - st.scrollTop) * rowPitch
        if not anim.listInit then
            anim.listInit = true
            snapTween(anim.listSelY, targetSelY)
        end

        for vis = 0, visRows - 1 do
            local ri = st.scrollTop + vis
            local r = rows[ri]
            if r then
                local y = yStart + vis * rowPitch
                local isSel = (ri == st.selectedRow)
                if r.kind == "book" then
                    local b = r.book
                    local installed = ui.storeFindInstalledBook(b) ~= nil
                    local badge
                    if installed then
                        badge = "Saved"
                    elseif isCalibre then
                        badge = b.formatLabel or "EPUB"
                    else
                        badge = (b.downloads and b.downloads > 0) and ui.storeFormatCount(b.downloads) or ("#" .. tostring(b.id))
                    end
                    local bw = uiMetaFont:getTextWidth(badge)
                    setUiFont()
                    gfx.drawTextInRect(isSel and ("*" .. b.title .. "*") or b.title, 16, y + 2, SCREEN_W - 44 - bw, UI_FONT_H + 2, nil, "...")
                    setUiMetaFont()
                    gfx.drawTextAligned(badge, SCREEN_W - 22, y + 4, kTextAlignment.right)
                    local subTxt = b.author or "Unknown Author"
                    if b.tags and b.tags[1] then
                        subTxt = subTxt .. " · " .. b.tags[1]
                    end
                    gfx.drawTextInRect(subTxt, 16, y + 21, SCREEN_W - 42, UI_META_H + 2, nil, "...")
                elseif r.kind == "nav" and r.nav then
                    local nav = r.nav
                    local badge = "Open >"
                    local bw = uiMetaFont:getTextWidth(badge)
                    setUiFont()
                    gfx.drawTextInRect(isSel and ("*" .. nav.title .. "*") or nav.title, 16, y + 2, SCREEN_W - 44 - bw, UI_FONT_H + 2, nil, "...")
                    setUiMetaFont()
                    gfx.drawTextAligned(badge, SCREEN_W - 22, y + 4, kTextAlignment.right)
                    local subTxt = (#(nav.subtitle or "") > 0) and nav.subtitle or "OPDS catalogue section"
                    gfx.drawTextInRect(subTxt, 16, y + 21, SCREEN_W - 42, UI_META_H + 2, nil, "...")
                elseif r.kind == "opdsPreset" then
                    local badge = r.badge or "OPDS"
                    local bw = uiMetaFont:getTextWidth(badge)
                    setUiFont()
                    gfx.drawTextInRect(isSel and ("*" .. r.label .. "*") or r.label, 16, y + 2, SCREEN_W - 44 - bw, UI_FONT_H + 2, nil, "...")
                    setUiMetaFont()
                    gfx.drawTextAligned(badge, SCREEN_W - 22, y + 4, kTextAlignment.right)
                    gfx.drawTextInRect(sanitizeDisplayText(r.value or ""), 16, y + 21, SCREEN_W - 42, UI_META_H + 2, nil, "...")
                elseif r.kind == "calibreField" or r.kind == "calibreConnect" or r.kind == "removeCatalogue" then
                    setUiFont()
                    gfx.drawTextInRect(isSel and ("*" .. r.label .. "*") or r.label, 16, y + 2, SCREEN_W - 42, UI_FONT_H + 2, nil, "...")
                    setUiMetaFont()
                    gfx.drawTextInRect(sanitizeDisplayText(r.value or ""), 16, y + 21, SCREEN_W - 42, UI_META_H + 2, nil, "...")
                else
                    setUiFont()
                    local lbl = isSel and ("*" .. r.label .. "*") or r.label
                    ui.drawRowText(lbl, 16, y, rowH)
                end
            end
        end

        local selY = floor(evalTween(anim.listSelY, now))
        gfx.setColor(gfx.kColorXOR)
        gfx.fillRoundRect(10, selY, SCREEN_W - 26, rowH, 4)
        gfx.setColor(gfx.kColorBlack)

        ui.drawScrollBar(SCREEN_W - 9, 42, 170, #rows, visRows, st.scrollTop)
    end

    -- Bottom Control Strip (20px)
    gfx.drawLine(0, 219, SCREEN_W, 219)
    setUiMetaFont()
    local footerHint
    if st.busy and st.mode == "catalog" then
        footerHint = "[B] Cancel"
    elseif isCalibre and activeTab and activeTab.isPresets then
        footerHint = st.presetAddMode
            and "[U/D] Presets · [A] Add Catalogue · [B] Library"
            or "[U/D] Presets · [A] Use Preset · [B] Library"
    elseif isCalibre and activeTab and activeTab.isSetup then
        footerHint = "[A] Edit/Connect · [L/R] Tabs · [B] Library"
    elseif isCalibre then
        footerHint = (#st.calibreStack > 1)
            and "[U/D] Browse · [A] Open · [B] Up"
            or "[U/D] Browse · [L/R] Tabs · [A] Open · [B] Library"
    else
        footerHint = "[U/D] Browse · [L/R] Genre · [A] Open · [B] Library"
    end
    ui.drawRichText(footerHint, SCREEN_W / 2, 222, kTextAlignment.center)
    setUiFont()

    if st.detailBook then
        ui.drawStoreDetailCard(now)
    end
    if keyboardPrompt.active then
        ui.drawKeyboardOverlay()
    end
end

-- Stores an in-memory jump-back anchor before any Chapter, Bookmark, or Fast Skim jump.
-- Surfaced as the top row of both `MODAL_NAV` tabs (and swapped on return) so accidental
-- jumps are 1-tap reversible; cleared automatically when opening another book.
function ui.recordJumpOrigin(targetByte)
    if not currentBook or not currPageMeta.startByte then return end
    if targetByte == currPageMeta.startByte then return end
    local pct = floor((currPageMeta.startByte / max(1, bookLength)) * 100)
    lastJumpPos = {
        byte = currPageMeta.startByte,
        pct = pct,
        label = "<- Back to previous spot (" .. pct .. "%)"
    }
end

function ui.getCurrentChapterIdx(targetByte)
    if #chapters == 0 then return nil end
    local idx = 1
    for i = 1, #chapters do
        if chapters[i].index and chapters[i].index <= targetByte then
            idx = i
        else
            break
        end
    end
    return idx
end

function ui.focusNavTab(targetTab)
    navTab = max(1, min(3, targetTab))
    if navTab == 2 and #chapters > 0 then
        local curIdx = ui.getCurrentChapterIdx(currPageMeta.startByte or 1) or 1
        local jumpOffset = lastJumpPos and 1 or 0
        local totalItems = #chapters + jumpOffset
        navSelectedRow = curIdx + jumpOffset
        navScrollTop = max(1, min(navSelectedRow - 1, max(1, totalItems - NAV_VISIBLE_ROWS + 1)))
    else
        navSelectedRow = 1
        navScrollTop = 1
    end
    anim.listInit = false
end

function ui.getNavModalItems()
    local items = {}
    if navTab == 3 then
        if isXTC then return items end
        local s = ui.search
        local promptLabel = (s.query and #s.query > 0)
            and ('Search: "' .. s.query .. '"  (New...)')
            or "New Search..."
        insert(items, {
            isSearchPrompt = true,
            label = promptLabel
        })
        if lastJumpPos then
            insert(items, {
                isJumpBack = true,
                byte = lastJumpPos.byte,
                label = lastJumpPos.label
            })
        end
        for i = 1, #s.results do
            local r = s.results[i]
            insert(items, {
                isSearchResult = true,
                byte = r.byte,
                label = r.pct .. '% · "' .. r.snippet .. '"'
            })
        end
        return items
    end

    if lastJumpPos then
        insert(items, {
            isJumpBack = true,
            byte = lastJumpPos.byte,
            label = lastJumpPos.label
        })
    end
    local curChapIdx = (navTab == 2) and ui.getCurrentChapterIdx(currPageMeta.startByte or 1) or nil
    local rawList = (navTab == 1) and (currentBook and state.books[currentBook.title].bookmarks or {}) or chapters
    for i = 1, #rawList do
        local item = rawList[i]
        local rawLabel = (navTab == 1) and (item.pct .. "% · " .. item.snippet) or item.title
        insert(items, {
            isJumpBack = false,
            isCurrent = (navTab == 2 and i == curChapIdx),
            byte = item.byte or item.index,
            label = rawLabel
        })
    end
    return items
end

function ui.drawNavModal(now)
    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(18, 12 + my, 364, 214)
    setUiFont()

    -- Crisp 3-tab header: Bookmarks | Chapters | Search
    local bmLabel = "Bookmarks"
    local chLabel = "Chapters"
    local srLabel = "Search"
    local bmW = uiBoldFont:getTextWidth(bmLabel) + 12
    local chW = uiBoldFont:getTextWidth(chLabel) + 12
    local srW = uiBoldFont:getTextWidth(srLabel) + 12
    local tabTop = 18 + my
    local bmX = 28
    local chX = bmX + bmW + 6
    local srX = chX + chW + 6

    gfx.setColor(gfx.kColorBlack)
    gfx.drawText((navTab == 1) and ("*" .. bmLabel .. "*") or bmLabel, bmX + 6, tabTop + 1)
    gfx.drawText((navTab == 2) and ("*" .. chLabel .. "*") or chLabel, chX + 6, tabTop + 1)
    gfx.drawText((navTab == 3) and ("*" .. srLabel .. "*") or srLabel, srX + 6, tabTop + 1)
    gfx.setColor(gfx.kColorXOR)
    if navTab == 1 then
        gfx.fillRoundRect(bmX, tabTop, bmW, 22, 4)
    elseif navTab == 2 then
        gfx.fillRoundRect(chX, tabTop, chW, 22, 4)
    else
        gfx.fillRoundRect(srX, tabTop, srW, 22, 4)
    end
    gfx.setColor(gfx.kColorBlack)

    setUiMetaFont()
    ui.drawRichText("[L/R]", 372, tabTop + 3, kTextAlignment.right)
    setUiFont()
    gfx.drawLine(28, 45 + my, 372, 45 + my)

    if navTab == 3 and ui.search.scanning then
        local pct = floor((ui.search.scanOffset / max(1, bookLength)) * 100)
        gfx.drawTextAligned('*Searching "' .. sanitizeDisplayText(ui.search.query) .. '"*', SCREEN_W / 2, 82 + my, kTextAlignment.center)
        local barW = 240
        local barX = (SCREEN_W - barW) / 2
        gfx.drawRoundRect(barX, 110 + my, barW, 14, 3)
        local fillW = floor((pct / 100) * (barW - 4))
        if fillW > 0 then gfx.fillRoundRect(barX + 2, 112 + my, fillW, 10, 2) end
        setUiMetaFont()
        gfx.drawTextAligned(format("%d%% · %d matches found", pct, #ui.search.results), SCREEN_W / 2, 134 + my, kTextAlignment.center)
        gfx.drawLine(28, 198 + my, 372, 198 + my)
        ui.drawRichText("[B] Cancel Search", SCREEN_W / 2, 202 + my, kTextAlignment.center)
        setUiFont()
        return
    end

    local list = ui.getNavModalItems()
    if #list == 0 then
        local emptyMsg
        if navTab == 3 then
            emptyMsg = "Text search is available for\nEPUB, PDB, and TXT books."
        elseif navTab == 1 then
            emptyMsg = "No bookmarks yet.\nHold [B] while reading to mark."
        else
            emptyMsg = "No chapters indexed in this book."
        end
        ui.drawRichText(emptyMsg, SCREEN_W / 2, 102 + my, kTextAlignment.center)
    else
        navSelectedRow = max(1, min(navSelectedRow, #list))
        if navSelectedRow < navScrollTop then
            navScrollTop = navSelectedRow
        elseif navSelectedRow > navScrollTop + NAV_VISIBLE_ROWS - 1 then
            navScrollTop = navSelectedRow - NAV_VISIBLE_ROWS + 1
        end
        navScrollTop = max(1, min(navScrollTop, max(1, #list - NAV_VISIBLE_ROWS + 1)))

        local yStart = 52
        local rowPitch = 36
        local rowH = 33
        local targetLocalY = yStart + (navSelectedRow - navScrollTop) * rowPitch
        if not anim.listInit then
            anim.listInit = true
            snapTween(anim.listSelY, targetLocalY)
        end

        for vis = 0, NAV_VISIBLE_ROWS - 1 do
            local idx = navScrollTop + vis
            local item = list[idx]
            if item then
                local ry = yStart + vis * rowPitch + my
                local label = sanitizeDisplayText(item.label)
                if item.isSearchPrompt or item.isJumpBack then
                    label = "*" .. label .. "*"
                elseif item.isCurrent then
                    label = "*\226\128\162 " .. label .. "*"
                end
                local ty = ry + floor((rowH - UI_FONT_H) / 2)
                gfx.drawTextInRect(label, 36, ty, 322, UI_FONT_H + 2, nil, "...", kTextAlignment.left)
                if vis < NAV_VISIBLE_ROWS - 1 and idx < #list then
                    gfx.drawLine(32, ry + rowH + 1, 362, ry + rowH + 1)
                end
            end
        end

        local selY = floor(evalTween(anim.listSelY, now)) + my
        gfx.setColor(gfx.kColorXOR)
        gfx.fillRoundRect(28, selY, 338, rowH, 4)
        gfx.setColor(gfx.kColorBlack)

        ui.drawScrollBar(371, 52 + my, 141, #list, NAV_VISIBLE_ROWS, navScrollTop)

        if navTab == 3 and #ui.search.query > 0 and #ui.search.results == 0 then
            setUiMetaFont()
            gfx.drawTextAligned('No matches found for "' .. sanitizeDisplayText(ui.search.query) .. '".', SCREEN_W / 2, 132 + my, kTextAlignment.center)
            setUiFont()
        end
    end

    gfx.drawLine(28, 198 + my, 372, 198 + my)
    setUiMetaFont()
    local hintTxt = (navTab == 3) and "[A] Search / Jump · [L/R] Tab · [B] Close" or "[A] Jump · [L/R] Tab · [B] Close"
    ui.drawRichText(hintTxt, SCREEN_W / 2, 202 + my, kTextAlignment.center)
    setUiFont()
end

----------------------------------------------------------------------
-- 10B. FOOTNOTE POPOVER CARD (`MODAL_FOOTNOTE` ON D-PAD RIGHT)
----------------------------------------------------------------------
ui.fnModal = {
    list = {},
    idx = 1,
    scrollY = 0,
    maxScroll = 0,
    wrappedLines = nil,
    wrappedKey = "",
    lineH = 20
}

function ui.getPageFootnotes()
    if isXTC or #footnotes == 0 then return {} end
    local sByte = currPageMeta.startByte or 1
    local eByte = currPageMeta.endByte or sByte
    local lo, hi = 1, #footnotes
    local firstIdx = #footnotes + 1
    while lo <= hi do
        local mid = floor((lo + hi) / 2)
        if footnotes[mid].pos >= sByte then
            firstIdx = mid
            hi = mid - 1
        else
            lo = mid + 1
        end
    end
    local found = {}
    for i = firstIdx, #footnotes do
        if footnotes[i].pos > eByte then break end
        insert(found, footnotes[i])
    end
    return found
end

function ui.openFootnoteModal()
    local pageNotes = ui.getPageFootnotes()
    if #pageNotes == 0 then return false end
    ui.fnModal.list = pageNotes
    ui.fnModal.idx = 1
    ui.fnModal.scrollY = 0
    ui.fnModal.maxScroll = 0
    ui.fnModal.wrappedLines = nil
    ui.fnModal.wrappedKey = ""
    openModal(MODAL_FOOTNOTE)
    return true
end

function ui.stepFootnoteSelection(delta)
    local total = #ui.fnModal.list
    if total <= 1 then
        closeModal()
        return
    end
    ui.fnModal.idx = ((ui.fnModal.idx - 1 + delta) % total) + 1
    ui.fnModal.scrollY = 0
    ui.fnModal.wrappedKey = ""
end

function ui.scrollFootnoteBy(deltaPx)
    if ui.fnModal.maxScroll <= 0 then return end
    ui.fnModal.scrollY = max(0, min(ui.fnModal.maxScroll, ui.fnModal.scrollY + deltaPx))
end

function ui.wrapFootnoteText(text, font, maxW)
    local lines = {}
    local clean = gsub(sanitizeDisplayText(text or ""), "\r\n", "\n")
    local pos = 1
    local len = #clean
    while pos <= len do
        local nl = find(clean, "\n", pos, true)
        local para = nl and sub(clean, pos, nl - 1) or sub(clean, pos)
        pos = nl and (nl + 1) or (len + 1)

        if #para == 0 then
            if #lines > 0 and lines[#lines] ~= "" then
                insert(lines, "")
            end
        else
            local cur = ""
            for word in string.gmatch(para, "%S+") do
                local cand = (cur == "") and word or (cur .. " " .. word)
                if font:getTextWidth(cand) <= maxW then
                    cur = cand
                else
                    if cur ~= "" then
                        insert(lines, cur)
                        cur = ""
                    end
                    if font:getTextWidth(word) > maxW then
                        local chunks = ui.forceBreakLongWord(word, maxW, font)
                        for ci = 1, #chunks - 1 do
                            insert(lines, chunks[ci])
                        end
                        cur = (#chunks > 0) and chunks[#chunks] or ""
                    else
                        cur = word
                    end
                end
            end
            if cur ~= "" then
                insert(lines, cur)
            end
        end
    end
    if #lines == 0 then insert(lines, "") end
    return lines
end

function ui.drawFootnoteModal(now)
    local fn = ui.fnModal
    local note = fn.list[fn.idx]
    if not note then
        closeModal()
        return
    end

    local my = floor(evalTween(anim.modalY, now))
    ui.drawCard(16, 14 + my, 368, 212)

    -- Header bar: Footnote marker + counter when multiple notes share this page
    -- Draw literally with uiBoldFont:drawText so `*` / `_` markers never trigger SDK markdown styling.
    local titleStr = "Footnote " .. sanitizeDisplayText(note.mark or "*")
    gfx.setClipRect(28, 20 + my, 240, UI_FONT_H + 4)
    uiBoldFont:drawText(titleStr, 28, 21 + my)
    gfx.clearClipRect()
    setUiMetaFont()
    if #fn.list > 1 then
        gfx.drawTextAligned(fn.idx .. " / " .. #fn.list, 372, 23 + my, kTextAlignment.right)
    else
        ui.drawRichText("[B] Close", 372, 23 + my, kTextAlignment.right)
    end
    gfx.drawLine(26, 44 + my, 374, 44 + my)

    -- Always render footnote body in the active reading font & size for readability
    local bodyFont = readerFont or uiRegularFont
    local bodyLineH = readerFont and max(bodyFont:getHeight() + 2, lineHeight) or max(bodyFont:getHeight() + 3, 20)
    local viewX = 28
    local viewY = 50 + my
    local viewW = 332
    local viewH = 140
    local wrapKey = tostring(fn.idx) .. "|" .. tostring(state.fontFamilyIdx) .. "|" .. tostring(state.fontSizeIdx) .. "|" .. tostring(bodyLineH) .. "|" .. tostring(#(note.text or ""))
    if fn.wrappedKey ~= wrapKey or not fn.wrappedLines then
        fn.wrappedLines = ui.wrapFootnoteText(note.text, bodyFont, viewW)
        fn.wrappedKey = wrapKey
        fn.lineH = bodyLineH
    end

    local totalH = #fn.wrappedLines * bodyLineH
    fn.maxScroll = max(0, totalH - viewH)
    if fn.scrollY > fn.maxScroll then fn.scrollY = fn.maxScroll end

    gfx.setClipRect(viewX - 2, viewY, viewW + 4, viewH)
    local drawY = viewY - fn.scrollY
    for i = 1, #fn.wrappedLines do
        if drawY + bodyLineH >= viewY and drawY <= viewY + viewH then
            bodyFont:drawText(fn.wrappedLines[i], viewX, drawY)
        end
        drawY = drawY + bodyLineH
    end
    gfx.clearClipRect()

    if fn.maxScroll > 0 then
        ui.drawScrollBar(371, 50 + my, viewH - 2, totalH, viewH, fn.scrollY + 1)
    end

    -- Context-aware bottom control hint
    gfx.drawLine(26, 195 + my, 374, 195 + my)
    setUiMetaFont()
    local hintStr
    if #fn.list > 1 and fn.maxScroll > 0 then
        hintStr = "[U/D] Scroll · [L/R] Switch · [B] Close"
    elseif #fn.list > 1 then
        hintStr = "[L/R] Switch Note · [A/B] Close"
    elseif fn.maxScroll > 0 then
        hintStr = "[U/D / Crank] Scroll · [B] Close"
    else
        hintStr = "[A/B/Right] Close"
    end
    ui.drawRichText(hintStr, SCREEN_W / 2, 200 + my, kTextAlignment.center)
    setUiFont()
end

function ui.drawViewAllCard(x, y, w, h, totalCount, isSelected)
    local rx, ry = floor(x), floor(y)
    gfx.setColor(gfx.kColorBlack)
    if isSelected then
        gfx.fillRoundRect(rx + 2, ry + 3, w, h, 3)
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRoundRect(rx, ry, w, h, 3)
        gfx.setColor(gfx.kColorBlack)
        gfx.setLineWidth(2)
        gfx.drawRoundRect(rx, ry, w, h, 3)
        gfx.setLineWidth(1)
    else
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRoundRect(rx, ry, w, h, 3)
        gfx.setColor(gfx.kColorBlack)
        gfx.drawRoundRect(rx, ry, w, h, 3)
    end

    -- Subtle inner editorial double-rule frame
    gfx.drawRect(rx + 4, ry + 4, w - 8, h - 8)

    -- Miniature 4-row catalogue list icon (pure 1-bit vector)
    local lx = rx + 14
    local ly = ry + 18
    for li = 0, 3 do
        local rowY = ly + li * 7
        gfx.fillRect(lx, rowY, 4, 3)
        gfx.fillRect(lx + 7, rowY + 1, (li % 2 == 0) and 30 or 23, 2)
    end

    -- Crisp label + count badge
    setUiFont()
    gfx.drawTextAligned("*All*", rx + floor(w / 2), ry + 50, kTextAlignment.center)
    setUiMetaFont()
    local countStr = tostring(totalCount or 0) .. ((totalCount == 1) and " book" or " books")
    gfx.drawTextAligned(countStr, rx + floor(w / 2), ry + 69, kTextAlignment.center)
    setUiFont()
end

function ui.drawStoreHubCard(card, x, y, w, h, isSelected)
    if not card then return end
    local rx, ry = floor(x), floor(y)
    gfx.setColor(gfx.kColorBlack)
    if isSelected then
        gfx.fillRoundRect(rx + 2, ry + 3, w, h, 3)
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRoundRect(rx, ry, w, h, 3)
        gfx.setColor(gfx.kColorBlack)
        gfx.setLineWidth(2)
        gfx.drawRoundRect(rx, ry, w, h, 3)
        gfx.setLineWidth(1)
    else
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRoundRect(rx, ry, w, h, 3)
        gfx.setColor(gfx.kColorBlack)
        gfx.drawRoundRect(rx, ry, w, h, 3)
    end

    -- Distinct fixed-design 1-bit emblem per service card (compact to fit full 2-line title cleanly)
    local cx = rx + floor(w / 2)
    local ey = ry + 8
    local iconKind = card.iconKind or card.id
    if iconKind == "gutenberg" then
        -- Classic open-book press spread
        gfx.drawRect(rx + 15, ey, 18, 22)
        gfx.drawRect(rx + 35, ey, 18, 22)
        gfx.drawLine(rx + 19, ey + 5, rx + 29, ey + 5)
        gfx.drawLine(rx + 19, ey + 11, rx + 29, ey + 11)
        gfx.drawLine(rx + 19, ey + 16, rx + 26, ey + 16)
        gfx.drawLine(rx + 39, ey + 5, rx + 49, ey + 5)
        gfx.drawLine(rx + 39, ey + 11, rx + 49, ey + 11)
        gfx.drawLine(rx + 39, ey + 16, rx + 46, ey + 16)
    elseif iconKind == "standard-ebooks" then
        -- Framed monograph diamond medallion
        gfx.drawRect(rx + 16, ey + 1, 36, 21)
        gfx.drawPolygon(cx, ey + 3, cx + 10, ey + 11, cx, ey + 19, cx - 10, ey + 11)
        gfx.fillCircleAtPoint(cx, ey + 11, 3)
    elseif iconKind == "calibre" then
        -- Three standing spines + sync arrows
        gfx.drawRect(rx + 15, ey + 2, 9, 19)
        gfx.drawRect(rx + 26, ey, 9, 21)
        gfx.drawRect(rx + 37, ey + 4, 9, 17)
        gfx.fillRect(rx + 17, ey + 6, 5, 2)
        gfx.fillRect(rx + 28, ey + 4, 5, 2)
        gfx.drawLine(rx + 49, ey + 8, rx + 55, ey + 8)
        gfx.fillTriangle(rx + 55, ey + 5, rx + 55, ey + 11, rx + 59, ey + 8)
        gfx.drawLine(rx + 52, ey + 16, rx + 58, ey + 16)
        gfx.fillTriangle(rx + 52, ey + 13, rx + 52, ey + 19, rx + 48, ey + 16)
    elseif iconKind == "opds" then
        -- Networked OPDS catalogue globe/feed emblem
        gfx.drawCircleAtPoint(cx, ey + 11, 10)
        gfx.drawLine(cx - 10, ey + 11, cx + 10, ey + 11)
        gfx.drawLine(cx, ey + 1, cx, ey + 21)
        gfx.drawRect(cx - 5, ey + 4, 10, 14)
    elseif iconKind == "add" then
        -- Crisp plus badge for adding a custom OPDS catalogue
        gfx.drawRoundRect(rx + 18, ey + 1, 32, 20, 3)
        gfx.fillRect(cx - 1, ey + 5, 3, 12)
        gfx.fillRect(cx - 6, ey + 10, 13, 3)
    else
        -- Folio Storage drive & capacity gauge
        gfx.drawRoundRect(rx + 14, ey + 1, 40, 20, 3)
        gfx.drawRect(rx + 19, ey + 12, 30, 5)
        gfx.fillRect(rx + 20, ey + 13, 18, 3)
        gfx.fillCircleAtPoint(rx + 22, ey + 7, 2)
        gfx.drawLine(rx + 28, ey + 7, rx + 47, ey + 7)
    end

    -- Full readable 2-line service name (no cryptic abbreviations)
    setUiMetaFont()
    local line1 = sanitizeDisplayText((card.cardLines and card.cardLines[1]) or card.title or "")
    local line2 = sanitizeDisplayText((card.cardLines and card.cardLines[2]) or "")
    gfx.drawTextAligned("*" .. line1 .. "*", cx, ry + 35, kTextAlignment.center)
    if #line2 > 0 then
        gfx.drawTextAligned("*" .. line2 .. "*", cx, ry + 51, kTextAlignment.center)
    end

    local badgeStr = sanitizeDisplayText(card.badge or "")
    local pillX, pillY, pillW, pillH = rx + 6, ry + h - 21, w - 12, 15
    if card.available then
        gfx.fillRoundRect(pillX, pillY, pillW, pillH, 3)
        gfx.setImageDrawMode(gfx.kDrawModeInverted)
        gfx.drawTextAligned(badgeStr, cx, pillY + 1, kTextAlignment.center)
        gfx.setImageDrawMode(gfx.kDrawModeCopy)
    else
        gfx.drawRoundRect(pillX, pillY, pillW, pillH, 3)
        gfx.drawTextAligned(badgeStr, cx, pillY + 1, kTextAlignment.center)
    end
    setUiFont()
end

function ui.drawHeaderToolIcon(toolId, x, y, w, h, focused, activeDot)
    local cx = x + floor(w / 2)
    local cy = y + floor(h / 2)
    if focused then
        gfx.setColor(gfx.kColorBlack)
        gfx.fillRoundRect(x, y, w, h, 3)
        gfx.setColor(gfx.kColorWhite)
    else
        gfx.setColor(gfx.kColorBlack)
    end
    if toolId == "search" then
        gfx.drawCircleAtPoint(cx - 2, cy - 1, 4)
        gfx.drawLine(cx + 1, cy + 2, cx + 5, cy + 5)
        gfx.drawLine(cx + 2, cy + 2, cx + 5, cy + 4)
        if activeDot and not focused then
            gfx.fillCircleAtPoint(x + w - 3, y + 3, 2)
        end
    elseif toolId == "sort" then
        gfx.drawLine(x + 3, y + 5, x + 11, y + 5)
        gfx.drawLine(x + 3, y + 9, x + 9, y + 9)
        gfx.drawLine(x + 3, y + 13, x + 7, y + 13)
        gfx.drawLine(x + 14, y + 5, x + 14, y + 13)
        gfx.drawLine(x + 12, y + 11, x + 14, y + 13)
        gfx.drawLine(x + 16, y + 11, x + 14, y + 13)
    elseif toolId == "storage" then
        gfx.drawRoundRect(x + 3, y + 4, 14, 10, 2)
        gfx.drawLine(x + 6, y + 9, x + 14, y + 9)
        gfx.fillRect(x + 6, y + 11, 5, 2)
    elseif toolId == "settings" then
        gfx.drawLine(x + 3, y + 6, x + 16, y + 6)
        gfx.fillRect(x + 6, y + 4, 3, 5)
        gfx.drawLine(x + 3, y + 12, x + 16, y + 12)
        gfx.fillRect(x + 11, y + 10, 3, 5)
    end
    gfx.setColor(gfx.kColorBlack)
end

function ui.drawLibrary(now)
    -- Fast path for full-card Storage modal: skip redrawing the hidden cover/5-row Library underneath
    if activeModal == ui.MODAL_STORAGE then
        gfx.clear(gfx.kColorWhite)
        gfx.setColor(gfx.kColorBlack)
        gfx.setDitherPattern(0.72, gfx.image.kDitherTypeBayer4x4)
        gfx.fillRect(0, 0, SCREEN_W, SCREEN_H)
        gfx.setColor(gfx.kColorBlack)
        ui.drawStorageModal(now)
        ui.drawKeyboardOverlay()
        return
    end

    gfx.clear(gfx.kColorWhite)
    setUiFont()

    local lib = ui.lib
    local rows = lib.rows or {}
    local hasFilter = (ui.libFilter ~= nil and #ui.libFilter > 0)
    local isDrilled = (lib.tab == "shelves" and lib.drill ~= nil)
    local hasToast = (lib.sortToast ~= nil and #lib.sortToast > 0)
    local hasStrip = hasToast or isDrilled or (hasFilter and lib.tab ~= "stores")
    local isHeaderFocus = (lib.focusZone == "header")

    -- 1. TOP BAR (y = 0..23): 4 Kobo Section Tabs + 4 Compact 1-Bit Header Utility Icons
    setUiMetaFont()
    local tabX = 6
    for ti = 1, #lib.tabs do
        local t = lib.tabs[ti]
        local isAct = (t.id == lib.tab)
        local txt = isAct and ("*" .. t.label .. "*") or t.label
        local tw = uiMetaFont:getTextWidth(t.label) + (isAct and 4 or 0)
        gfx.drawText(txt, tabX, 4)
        if isAct then
            gfx.fillRect(tabX, 21, tw, 2)
        end
        tabX = tabX + tw + 11
    end

    -- 4 Header Utility Icons (Search, Sort, Storage, Settings)
    local toolStartX = 306
    for hi = 1, #lib.headerTools do
        local tool = lib.headerTools[hi]
        local ix = toolStartX + (hi - 1) * 23
        local isToolFocused = isHeaderFocus and (lib.headerToolIdx == hi)
        local showDot = (tool.id == "search" and hasFilter)
        ui.drawHeaderToolIcon(tool.id, ix, 3, 20, 18, isToolFocused, showDot)
    end
    gfx.drawLine(0, 23, SCREEN_W, 23)

    -- 2. SPLIT-PANE MAIN AREA (y = 24..215, Divider at x = 132)
    local splitX = 132
    local contentBottom = SCREEN_H - 24
    gfx.drawLine(splitX, 23, splitX, contentBottom)

    local focusedRow = ui.getFocusedLibraryRow()

    -- 2A. LEFT LIVE COVER PREVIEW PANE (x = 0..131, width 132px)
    if focusedRow and focusedRow.kind == "book" and focusedRow.book then
        local b = focusedRow.book
        local bState = state.books[b.title]
        local isFin = ui.isBookFinished(b)
        local pctRatio = isFin and 1 or (bState and max(0, min(1, bState.pct or 0)) or 0)
        local pct = floor(pctRatio * 100)
        local folderBadge = calibre.getBookFolder(b.title)

        local covX, covY, covW, covH = 24, 32, 84, 118
        if not (ui.openAnim.active and ui.openAnim.book == b) then
            -- Crisp 2px offset shadow + 1px cover frame
            gfx.setColor(gfx.kColorBlack)
            gfx.fillRect(covX + 2, covY + 2, covW, covH)
            gfx.setColor(gfx.kColorWhite)
            gfx.fillRect(covX, covY, covW, covH)
            gfx.setColor(gfx.kColorBlack)
            gfx.drawRect(covX, covY, covW, covH)

            local coverEntry = ui.getCoverImage(b, false)
            if coverEntry and coverEntry.img then
                coverEntry.img:draw(covX + 1, covY + 1)
            else
                local procImg = ui.getProceduralCoverImage(b, 82, 116, false)
                if procImg then
                    procImg:draw(covX + 1, covY + 1)
                end
            end
        end

        -- Progress bar (y = 156)
        local barX, barY, barW = 20, 156, 92
        if isFin or pct > 0 then
            gfx.drawRect(barX, barY, barW, 5)
            local fillW = max(3, floor((barW - 2) * pctRatio))
            gfx.fillRect(barX + 1, barY + 1, fillW, 3)
        else
            gfx.drawLine(barX, barY + 2, barX + barW, barY + 2)
        end

        -- Status + shelf metadata below cover
        setUiMetaFont()
        local statusTxt = isFin and "Finished" or ((pct > 0) and (pct .. "% read") or (string.upper(sub(b.ext or ".epub", 2)) .. " · Unread"))
        gfx.drawTextInRect("*" .. statusTxt .. "*", 6, 165, splitX - 12, UI_META_H + 2, nil, "...", kTextAlignment.center)
        local subLine = b.author or b.subtitle or ""
        if #subLine > 0 then
            gfx.drawTextInRect(sanitizeDisplayText(subLine), 8, 181, splitX - 16, UI_META_H + 2, nil, "...", kTextAlignment.center)
        end
        if folderBadge then
            gfx.drawTextInRect(sanitizeDisplayText(folderBadge), 8, 197, splitX - 16, UI_META_H + 2, nil, "...", kTextAlignment.center)
        end
        setUiFont()
    elseif focusedRow and focusedRow.kind == "shelf" then
        local previews = focusedRow.previewBooks or {}
        if #previews > 0 then
            -- 3-cover stacked shelf preview fan
            local count = min(3, #previews)
            for pi = count, 1, -1 do
                local pb = previews[pi]
                local fx = 24 + (pi - 1) * 14
                local fy = 36 + (pi - 1) * 10
                local fw, fh = 56, 80
                gfx.setColor(gfx.kColorWhite)
                gfx.fillRect(fx, fy, fw, fh)
                gfx.setColor(gfx.kColorBlack)
                gfx.drawRect(fx, fy, fw, fh)
                local cEntry = ui.getCoverImage(pb, true)
                if cEntry and cEntry.img then
                    local sx = (fw - 2) / max(1, cEntry.w or 82)
                    local sy = (fh - 2) / max(1, cEntry.h or 116)
                    cEntry.img:drawScaled(fx + 1, fy + 1, min(sx, sy))
                else
                    setUiMetaFont()
                    gfx.drawTextInRect(sanitizeDisplayText(pb.title or ""), fx + 4, fy + 8, fw - 8, fh - 16, nil, "...", kTextAlignment.center)
                end
            end
        else
            gfx.drawRoundRect(26, 38, 80, 108, 4)
            setUiMetaFont()
            gfx.drawTextAligned("Empty", 66, 84, kTextAlignment.center)
        end
        setUiFont()
        gfx.drawTextInRect("*" .. sanitizeDisplayText(focusedRow.label) .. "*", 8, 156, splitX - 16, UI_FONT_H + 2, nil, "...", kTextAlignment.center)
        setUiMetaFont()
        local cnt = focusedRow.count or 0
        gfx.drawTextAligned(cnt .. (cnt == 1 and " book" or " books"), 66, 178, kTextAlignment.center)
        ui.drawRichText("[A] Open Shelf", 66, 195, kTextAlignment.center)
        setUiFont()
    elseif focusedRow and focusedRow.kind == "new-shelf" then
        gfx.drawRoundRect(24, 34, 84, 114, 4)
        gfx.fillRect(65, 76, 3, 28)
        gfx.fillRect(52, 89, 29, 3)
        setUiFont()
        gfx.drawTextAligned("*New Shelf*", 66, 158, kTextAlignment.center)
        setUiMetaFont()
        gfx.drawTextInRect("Organise books by topic or mood.", 10, 178, splitX - 20, 32, nil, "...", kTextAlignment.center)
        setUiFont()
    elseif focusedRow and focusedRow.kind == "store-card" and focusedRow.card then
        ui.drawStoreHubCard(focusedRow.card, 32, 34, 68, 96, true)
        setUiFont()
        gfx.drawTextInRect("*" .. sanitizeDisplayText(focusedRow.card.title or "") .. "*", 8, 138, splitX - 16, UI_FONT_H + 2, nil, "...", kTextAlignment.center)
        setUiMetaFont()
        gfx.drawTextInRect(sanitizeDisplayText(focusedRow.card.subtitle or ""), 8, 158, splitX - 16, 52, nil, "...", kTextAlignment.center)
        setUiFont()
    else
        ui.drawFolioColophon(66, 84, kTextAlignment.center, true)
        setUiMetaFont()
        gfx.drawTextAligned("Library", 66, 112, kTextAlignment.center)
        setUiFont()
    end

    -- 2B. RIGHT SCROLLABLE LIST PANE (x = 133..399, width 267px)
    local rightX = splitX + 1
    local rightW = SCREEN_W - rightX

    if hasStrip then
        if hasToast then
            gfx.setColor(gfx.kColorBlack)
            gfx.fillRect(rightX, 24, rightW, 18)
            gfx.setImageDrawMode(gfx.kDrawModeInverted)
            setUiMetaFont()
            gfx.drawTextAligned("*" .. sanitizeDisplayText(lib.sortToast) .. "*", rightX + floor(rightW / 2), 26, kTextAlignment.center)
            gfx.setImageDrawMode(gfx.kDrawModeCopy)
            setUiFont()
        elseif isDrilled then
            local drillLabel = (lib.drill.kind == "custom") and (lib.drill.name or "Shelf")
                or (lib.drill.kind == "reading" and "Reading")
                or (lib.drill.kind == "unread" and "Unread")
                or "Finished"
            setUiMetaFont()
            gfx.drawTextInRect("< Shelves / *" .. sanitizeDisplayText(drillLabel) .. "*", rightX + 6, 26, rightW - 64, UI_META_H + 2, nil, "...")
            ui.drawRichText("[B] Back", SCREEN_W - 6, 26, kTextAlignment.right)
            gfx.drawLine(rightX, 41, SCREEN_W, 41)
            setUiFont()
        elseif hasFilter then
            setUiMetaFont()
            gfx.drawTextInRect('"' .. sanitizeDisplayText(ui.libFilter) .. '" (' .. #rows .. ')', rightX + 6, 26, rightW - 68, UI_META_H + 2, nil, "...")
            ui.drawRichText("[B] Clear", SCREEN_W - 6, 26, kTextAlignment.right)
            gfx.drawLine(rightX, 41, SCREEN_W, 41)
            setUiFont()
        end
    end

    local visCount = hasStrip and 4 or 5
    local listTop = hasStrip and 43 or 26
    local rowPitch = hasStrip and 42 or 37
    local rowH = hasStrip and 40 or 35

    if #rows == 0 then
        local builtInHidden = (not hasFilter) and state.hideBuiltIn and (lib.tab == "home" or lib.tab == "library")
        setUiFont()
        local emptyTitle = hasFilter and "No matching books"
            or (builtInHidden and "Built-in books hidden"
            or (isDrilled and "Shelf is empty" or "No books yet"))
        gfx.drawTextAligned("*" .. emptyTitle .. "*", rightX + floor(rightW / 2), 92, kTextAlignment.center)
        setUiMetaFont()
        local emptyHint = hasFilter and "Press [B] to clear search."
            or (builtInHidden and "Press [A] to show built-in books."
            or (isDrilled and "Hold [A] on a book to add it here." or "Open Get Books tab or copy EPUBs to books/"))
        ui.drawRichText(emptyHint, rightX + floor(rightW / 2), 116, kTextAlignment.center)
        setUiFont()
    else
        local scrollTop = max(1, min(libScrollTop, max(1, #rows - visCount + 1)))
        local endIdx = min(#rows, scrollTop + visCount - 1)
        local rowLeft = rightX + 4
        local rowW = rightW - 13

        for i = scrollTop, endIdx do
            local vis = i - scrollTop
            local y = listTop + vis * rowPitch
            local r = rows[i]
            local isSel = (not isHeaderFocus) and (i == selectedBookIdx)

            local titleStr = ""
            local subStr = ""
            local rightBadge = ""

            if r.kind == "book" and r.book then
                local b = r.book
                local bState = state.books[b.title]
                local isFin = ui.isBookFinished(b)
                local pct = isFin and 100 or floor((bState and max(0, min(1, bState.pct or 0)) or 0) * 100)
                titleStr = sanitizeDisplayText(b.title or "")
                subStr = sanitizeDisplayText(b.author or b.subtitle or "")
                rightBadge = isFin and "Done" or ((pct > 0) and (pct .. "%") or string.upper(sub(b.ext or ".pdb", 2)))
            elseif r.kind == "shelf" then
                titleStr = sanitizeDisplayText(r.label or "Shelf")
                subStr = sanitizeDisplayText(r.subtitle or "")
                rightBadge = tostring(r.count or 0) .. " >"
            elseif r.kind == "new-shelf" then
                titleStr = sanitizeDisplayText(r.label or "+ New Shelf")
                subStr = sanitizeDisplayText(r.subtitle or "Create a custom shelf")
                rightBadge = "+"
            elseif r.kind == "store-card" and r.card then
                titleStr = sanitizeDisplayText(r.card.title or "")
                subStr = sanitizeDisplayText(r.card.subtitle or "")
                rightBadge = sanitizeDisplayText(r.card.badge or "Open")
            end

            local rw = uiMetaFont:getTextWidth(rightBadge)
            local titleMaxW = max(60, rowW - rw - 16)
            setUiFont()
            gfx.drawTextInRect(
                isSel and ("*" .. titleStr .. "*") or titleStr,
                rowLeft + 4,
                y + 1,
                titleMaxW,
                UI_FONT_H + 1,
                nil,
                "...",
                kTextAlignment.left
            )
            setUiMetaFont()
            gfx.drawTextAligned(rightBadge, rowLeft + rowW - 4, y + 3, kTextAlignment.right)
            if #subStr > 0 then
                gfx.drawTextInRect(subStr, rowLeft + 4, y + 19, rowW - 10, UI_META_H + 1, nil, "...", kTextAlignment.left)
            end
            setUiFont()

            if vis < visCount - 1 and i < #rows then
                gfx.drawLine(rowLeft + 2, y + rowH + 1, rowLeft + rowW - 2, y + rowH + 1)
            end
        end

        if not isHeaderFocus then
            local selY = floor(evalTween(anim.libSelY, now))
            gfx.setColor(gfx.kColorXOR)
            gfx.fillRoundRect(rowLeft, selY, rowW, rowH, 4)
            gfx.setColor(gfx.kColorBlack)
        end

        if #rows > visCount then
            ui.drawScrollBar(SCREEN_W - 6, listTop + 2, (visCount * rowPitch) - 6, #rows, visCount, scrollTop)
        end

        if activeModal == MODAL_NONE and lib.letterBadge and now < (lib.letterBadgeUntil or 0) then
            local bx, by, bs = SCREEN_W - 40, 104, 28
            gfx.setColor(gfx.kColorWhite)
            gfx.fillRoundRect(bx - 2, by - 2, bs + 4, bs + 4, 6)
            gfx.setColor(gfx.kColorBlack)
            gfx.fillRoundRect(bx, by, bs, bs, 5)
            gfx.setImageDrawMode(gfx.kDrawModeFillWhite)
            setUiFont()
            gfx.drawTextAligned("*" .. lib.letterBadge .. "*", bx + floor(bs / 2), by + floor((bs - UI_FONT_H) / 2), kTextAlignment.center)
            gfx.setImageDrawMode(gfx.kDrawModeCopy)
        end
    end

    -- 3. BOTTOM HARDWARE CONTROL BAR (y = 216..239)
    local bottomHint
    if isHeaderFocus then
        local tool = lib.headerTools[lib.headerToolIdx]
        local toolName = tool and tool.label or "Tool"
        bottomHint = "[A] " .. toolName .. " · [L/R] Tools · [D/B] List"
    elseif isDrilled then
        bottomHint = "[A] Open · Hold [A] Options · [B] Shelves"
    elseif hasFilter then
        bottomHint = "[A] Open · Hold [A] Options · [B] Clear"
    elseif lib.tab == "shelves" then
        bottomHint = "[A] Open Shelf · [U/D] Scroll · [L/R] Tabs"
    elseif lib.tab == "stores" then
        bottomHint = "[A] Open · [U/D] Scroll · [L/R] Tabs"
    else
        bottomHint = "[A] Open · Hold [A] Options · [L/R] Tabs"
    end
    ui.drawBottomHint(bottomHint)

    if activeModal == MODAL_FOLDER and ui.getFocusedLibraryBook() then
        ui.drawFolderModal(now)
    elseif activeModal == ui.MODAL_STORAGE then
        ui.drawStorageModal(now)
    elseif activeModal == MODAL_SETTINGS then
        ui.drawSettingsModal(now)
    elseif activeModal == MODAL_ALERT then
        ui.drawAlertModal(now)
    elseif activeModal == MODAL_RECOVERY then
        ui.drawRecoveryModal(now)
    elseif activeModal == MODAL_TUTORIAL then
        ui.drawTutorialModal(now)
    end

    ui.drawKeyboardOverlay()
end

function ui.drawDynamicFooterHud()
    local hudH = getFooterHeight()
    local pageNotes = ui.getPageFootnotes()
    local noteCount = #pageNotes
    if hudH == 0 then
        -- Hidden footer mode: clear bottom 16px strip cleanly, with a subtle bottom-right
        -- footnote chip when the current page contains footnotes.
        gfx.setColor(gfx.kColorWhite)
        gfx.fillRect(0, CONTENT_H, SCREEN_W, SCREEN_H - CONTENT_H)
        if noteCount > 0 then
            gfx.setColor(gfx.kColorBlack)
            setUiMetaFont()
            local badgeLabel = (noteCount == 1)
                and ((#pageNotes[1].mark <= 3) and ("Note " .. sanitizeDisplayText(pageNotes[1].mark)) or "Note")
                or (noteCount .. " Notes")
            local bw = uiMetaFont:getTextWidth(badgeLabel) + 15
            local bx = SCREEN_W - config.marginX - bw
            local by = CONTENT_H + 1
            gfx.drawRoundRect(bx, by, bw, 14, 3)
            uiMetaFont:drawText(badgeLabel, bx + 4, by + floor((14 - UI_META_H) / 2))
            gfx.fillTriangle(bx + bw - 8, by + 4, bx + bw - 8, by + 10, bx + bw - 3, by + 7)
            setUiFont()
        end
        return
    end

    local hudY = SCREEN_H - hudH
    gfx.setColor(gfx.kColorWhite)
    gfx.fillRect(0, hudY, SCREEN_W, hudH)
    gfx.setColor(gfx.kColorBlack)

    local activeHudFont = state.hudLarge and uiHudLargeFont or uiMetaFont
    local activeHudFontH = state.hudLarge and UI_HUD_LARGE_H or UI_META_H
    if state.hudLarge then
        setUiHudLargeFont()
    else
        setUiMetaFont()
    end

    local pct = floor((currPageMeta.startByte / max(1, bookLength)) * 100)
    local rightStr = ""
    if state.footerMode == 1 then
        rightStr = pct .. "% · " .. formatTimeRemaining()
    elseif state.footerMode == 2 then
        rightStr = pct .. "% · " .. formatChapterTimeRemaining()
    elseif state.footerMode == 3 then
        rightStr = "p." .. currentPageIdx .. " · " .. pct .. "%"
    elseif state.footerMode == 4 then
        rightStr = pct .. "%"
    end

    local rw = activeHudFont:getTextWidth(rightStr)
    local hudTy = hudY + floor((hudH - 2 - activeHudFontH) / 2)
    gfx.drawText(rightStr, SCREEN_W - config.marginX - rw, hudTy)

    -- Footnote cue chip sits neatly to the left of the right-hand reading metric
    local noteReserve = 0
    if noteCount > 0 then
        local badgeLabel = (noteCount == 1)
            and ((#pageNotes[1].mark <= 3) and ("Note " .. sanitizeDisplayText(pageNotes[1].mark)) or "Note")
            or (noteCount .. " Notes")
        local badgeH = state.hudLarge and 18 or 14
        local badgeW = activeHudFont:getTextWidth(badgeLabel) + 15
        local bx = SCREEN_W - config.marginX - rw - badgeW - 8
        local by = hudY + floor((hudH - 2 - badgeH) / 2)
        if bx > config.marginX + 44 then
            gfx.drawRoundRect(bx, by, badgeW, badgeH, 3)
            activeHudFont:drawText(badgeLabel, bx + 4, by + floor((badgeH - activeHudFontH) / 2))
            local triY = by + floor(badgeH / 2)
            gfx.fillTriangle(bx + badgeW - 8, triY - 3, bx + badgeW - 8, triY + 3, bx + badgeW - 3, triY)
            noteReserve = badgeW + 10
        end
    end

    local chapTitle = getChapterTitleAtByte(currPageMeta.startByte)
    if chapTitle then
        gfx.drawTextInRect(
            sanitizeDisplayText(chapTitle),
            config.marginX,
            hudTy,
            max(40, SCREEN_W - (config.marginX * 2) - rw - noteReserve - 12),
            activeHudFontH + 1,
            nil,
            "...",
            kTextAlignment.left
        )
    end

    -- 2px editorial progress hairline along the bottom edge
    gfx.fillRect(0, SCREEN_H - 2, floor((currPageMeta.startByte / max(1, bookLength)) * SCREEN_W), 2)
    setUiFont()
end

-- Renders the active reading view:
--   - `scrollY == 0`: fast 1-blit static frame (`pageBuffers.curr` + ribbon + HUD).
--   - `scrollY < 0` (scrolling forward): clips `curr` above `seamY = currEndY + scrollY`
--     and draws `next` immediately underneath at `currStitchH + scrollY`, hiding the unused
--     bottom margin so lines flow continuously across the page break.
--   - `scrollY > 0` (scrolling backward): clips `prev` above `seamY = clipMarginY + scrollY`
--     and draws `curr` below it.
function ui.drawReader(now)
    if scrollY == 0 then
        pageBuffers.curr:draw(0, 0)
        local ribbonH = floor(evalTween(anim.bookmarkH, now))
        ui.drawBookmarkRibbon(0, ribbonH)
        ui.drawDynamicFooterHud()
    else
        if pendingPreRender then
            executePendingPreRender()
        end
        gfx.clear(gfx.kColorWhite)
        local clipMarginY = isXTC and 0 or config.marginY
        if scrollY < 0 then
            local currEndY = currPageMeta.contentEndY or CONTENT_H
            local currStitchH = currPageMeta.stitchH or CONTENT_H
            local seamY = currEndY + scrollY
            if seamY > 0 then
                gfx.setClipRect(0, 0, SCREEN_W, min(SCREEN_H, seamY))
                pageBuffers.curr:draw(0, scrollY)
            end
            local nextTop = max(0, seamY)
            if nextTop < SCREEN_H then
                gfx.setClipRect(0, nextTop, SCREEN_W, SCREEN_H - nextTop)
                pageBuffers.next:draw(0, currStitchH + scrollY)
            end
            gfx.clearClipRect()
        elseif scrollY > 0 then
            local prevStitchH = prevPageMeta.stitchH or CONTENT_H
            local seamY = clipMarginY + scrollY
            if seamY > 0 then
                gfx.setClipRect(0, 0, SCREEN_W, min(SCREEN_H, seamY))
                pageBuffers.prev:draw(0, -prevStitchH + scrollY)
            end
            local currTop = max(0, seamY)
            if currTop < SCREEN_H then
                gfx.setClipRect(0, currTop, SCREEN_W, SCREEN_H - currTop)
                pageBuffers.curr:draw(0, scrollY)
            end
            gfx.clearClipRect()
        else
            pageBuffers.curr:draw(0, 0)
        end
        local ribbonH = floor(evalTween(anim.bookmarkH, now))
        ui.drawBookmarkRibbon(scrollY, ribbonH)
        ui.drawDynamicFooterHud()
    end

    if isSkimming then
        ui.drawCard(40, 44, 320, 148)
        setUiFont()
        local pct = floor(skimRatio * 100)
        local targetPos = max(1, floor(skimRatio * bookLength))
        local headerStr = isXTC
            and ("*Skim: p." .. targetPos .. " / " .. bookLength .. " (" .. pct .. "%)*")
            or ("*Fast Skim: " .. pct .. "%*")
        gfx.drawTextAligned(headerStr, SCREEN_W / 2, 56, kTextAlignment.center)

        local chap = getChapterTitleAtByte(targetPos)
        if chap then
            gfx.drawTextInRect(sanitizeDisplayText(chap), 54, 88, 292, 24, nil, "...", kTextAlignment.center)
        end

        local barW = 268
        local barX = (SCREEN_W - barW) / 2
        gfx.drawRoundRect(barX, 124, barW, 16, 4)
        local fillW = floor(skimRatio * (barW - 4))
        if fillW > 0 then
            gfx.fillRoundRect(barX + 2, 126, fillW, 12, 3)
        end
        setUiMetaFont()
        ui.drawRichText("Release [Left] to jump", SCREEN_W / 2, 154, kTextAlignment.center)
        setUiFont()
        return
    end

    if activeModal == MODAL_NAV then
        ui.drawNavModal(now)
    elseif activeModal == MODAL_FOOTNOTE then
        ui.drawFootnoteModal(now)
    elseif activeModal == ui.MODAL_BOOK_END then
        ui.drawBookEndModal(now)
    elseif activeModal == MODAL_SETTINGS then
        ui.drawSettingsModal(now)
    elseif activeModal == MODAL_ALERT then
        ui.drawAlertModal(now)
    elseif activeModal == MODAL_RECOVERY then
        ui.drawRecoveryModal(now)
    elseif activeModal == MODAL_TUTORIAL then
        ui.drawTutorialModal(now)
    end

    ui.drawKeyboardOverlay()
end

function ui.adjustSettingOption(delta)
    local prevSig = getLayoutSignature()
    local prevGuideDots = state.guideDots

    if settingsSelectedRow == 1 then
        state.footerMode = ((state.footerMode - 1 + delta) % #FOOTER_MODES) + 1
    elseif settingsSelectedRow == 2 and state.footerMode ~= 5 then
        state.hudLarge = not state.hudLarge
    elseif settingsSelectedRow == 3 and not isXTC then
        state.fontFamilyIdx = ((state.fontFamilyIdx - 1 + delta) % #FONT_FAMILIES) + 1
    elseif settingsSelectedRow == 4 and not isXTC then
        state.fontSizeIdx = ((state.fontSizeIdx - 1 + delta) % #FONT_SIZES) + 1
    elseif settingsSelectedRow == 5 and not isXTC then
        state.marginIdx = ((state.marginIdx - 1 + delta) % #MARGIN_PRESETS) + 1
    elseif settingsSelectedRow == 6 and not isXTC then
        state.spacingIdx = ((state.spacingIdx - 1 + delta) % #SPACING_PRESETS) + 1
    elseif settingsSelectedRow == 7 and not isXTC then
        state.hyphenate = not state.hyphenate
    elseif settingsSelectedRow == 8 then
        state.guideDots = not state.guideDots
    elseif settingsSelectedRow == 9 then
        state.crankMode = ((state.crankMode - 1 + delta) % #CRANK_MODES) + 1
        resetCrankAccum()
    elseif settingsSelectedRow == 10 then
        state.darkMode = not state.darkMode
        disp.setInverted(state.darkMode)
    elseif settingsSelectedRow == 11 then
        state.hideBuiltIn = not state.hideBuiltIn
        flushStateToDisk()
        refreshVisibleBooks()
        return
    end
    applyTypographyMetrics()
    local sigChanged = (getLayoutSignature() ~= prevSig)
    if scene == SCENE_READER and (bookFile or isXTC) then
        if not isXTC and sigChanged then
            pageLUT = { currPageMeta.startByte }
            currentPageIdx = 1
        end
        if sigChanged or (state.guideDots ~= prevGuideDots) then
            rebuildPageCache(currPageMeta.startByte)
        else
            markStateDirty()
            wakeDisplay()
        end
    else
        markStateDirty()
        wakeDisplay()
    end
end

function ui.switchShelfTab(nextTab)
    if nextTab == currentTabIdx then return end
    local now = pd.getCurrentTimeMilliseconds()
    local prevX = evalTween(anim.tabX, now)
    local prevW = evalTween(anim.tabW, now)
    currentTabIdx = nextTab
    local _, nextActive = computeTabLayout()
    anim.tabInit = true
    startTween(anim.tabX, prevX, nextActive.drawX, 150)
    startTween(anim.tabW, prevW, nextActive.w, 150)
    refreshVisibleBooks()
end

function ui.stepListTab(delta)
    local tabs = computeTabLayout()
    if #tabs == 0 then return end
    local curPos = 1
    for i = 1, #tabs do
        if tabs[i].idx == currentTabIdx then
            curPos = i
            break
        end
    end
    local nextPos = max(1, min(#tabs, curPos + delta))
    ui.switchShelfTab(tabs[nextPos].idx)
end

function ui.moveSettingsSelection(nextRow)
    local now = pd.getCurrentTimeMilliseconds()
    local prevDockY = evalTween(anim.typoY, now)
    local prevScroll = settingsScrollTop
    settingsSelectedRow = nextRow
    if settingsSelectedRow < settingsScrollTop then
        settingsScrollTop = settingsSelectedRow
    elseif settingsSelectedRow > settingsScrollTop + SETTINGS_VISIBLE_ROWS - 1 then
        settingsScrollTop = settingsSelectedRow - SETTINGS_VISIBLE_ROWS + 1
    end
    settingsScrollTop = max(1, min(settingsScrollTop, SETTINGS_ROW_COUNT - SETTINGS_VISIBLE_ROWS + 1))
    local targetDockY = ui.getTypoDockTargetY(settingsSelectedRow)
    if floor(prevDockY) ~= targetDockY then
        startTween(anim.typoY, prevDockY, targetDockY, 165)
    end
    local targetLocalY = 45 + (settingsSelectedRow - settingsScrollTop) * 30
    ui.updateModalListTween(targetLocalY, prevScroll == settingsScrollTop)
end

function ui.moveNavSelection(nextRow, listLen)
    local prevScroll = navScrollTop
    navSelectedRow = max(1, min(max(1, listLen), nextRow))
    if navSelectedRow < navScrollTop then
        navScrollTop = navSelectedRow
    elseif navSelectedRow > navScrollTop + NAV_VISIBLE_ROWS - 1 then
        navScrollTop = navSelectedRow - NAV_VISIBLE_ROWS + 1
    end
    navScrollTop = max(1, min(navScrollTop, max(1, listLen - NAV_VISIBLE_ROWS + 1)))
    local targetLocalY = 52 + (navSelectedRow - navScrollTop) * 36
    ui.updateModalListTween(targetLocalY, prevScroll == navScrollTop)
end

function ui.moveFolderSelection(nextRow)
    local targetBook = ui.getFocusedLibraryBook()
    local totalRows = max(1, #ui.getBookOptionRows(targetBook))
    local prevScroll = folderScrollTop
    folderSelectedRow = max(1, min(totalRows, nextRow))
    if folderSelectedRow < folderScrollTop then
        folderScrollTop = folderSelectedRow
    elseif folderSelectedRow > folderScrollTop + FOLDER_VISIBLE_ROWS - 1 then
        folderScrollTop = folderSelectedRow - FOLDER_VISIBLE_ROWS + 1
    end
    folderScrollTop = max(1, min(folderScrollTop, max(1, totalRows - FOLDER_VISIBLE_ROWS + 1)))
    local targetLocalY = 54 + (folderSelectedRow - folderScrollTop) * 28
    ui.updateModalListTween(targetLocalY, prevScroll == folderScrollTop)
end

----------------------------------------------------------------------
-- 11. MAIN UPDATE LOOP & HARDWARE INPUT CALLBACKS
----------------------------------------------------------------------
-- Per-frame order:
--   1. Power governor (sets refresh rate + flushes debounced saves).
--   2. Hold-gesture timers (Hold [B] >= 500ms = bookmark; Hold [A] >= 600ms = folder modal).
--   3. Stepped EPUB indexing (1 chapter per frame in `SCENE_INDEXING`).
--   4. Dirty-gated scene draw (`isDirty == true` only — zero SPI traffic when static).
--   5. Deferred off-screen pre-render of neighbor page buffers on the next non-dirty frame.
function pd.update()
    updatePowerGovernor()
    local now = pd.getCurrentTimeMilliseconds()

    if scene == SCENE_READER and isHoldingB and not bHoldTriggered then
        if now - bHoldStart >= 500 then
            bHoldTriggered = true
            toggleCurrentPageBookmark()
        end
    end

    if scene == SCENE_LIBRARY and ui.lib and ui.lib.sortToast and now >= (ui.lib.sortToastUntil or 0) then
        ui.lib.sortToast = nil
        syncLibrarySelection(false)
        isDirty = true
    end

    if scene == SCENE_LIBRARY and ui.lib and ui.lib.letterBadge and now >= (ui.lib.letterBadgeUntil or 0) then
        ui.lib.letterBadge = nil
        isDirty = true
    end

    if scene == SCENE_LIBRARY and activeModal == MODAL_NONE and isHoldingA and not aHoldTriggered then
        if now - aHoldStart >= 600 then
            aHoldTriggered = true
            if ui.lib.focusZone == "list" and ui.getFocusedLibraryBook() ~= nil then
                folderSelectedRow = 1
                folderScrollTop = 1
                openModal(MODAL_FOLDER)
            end
        end
    end

    if scene == SCENE_READER and activeModal == MODAL_NAV and ui.search and ui.search.scanning then
        ui.stepBookSearch()
    end

    if scene == SCENE_STORE and ui.stepStore then
        ui.stepStore(now)
    end

    if scene == SCENE_LIBRARY and activeModal == ui.MODAL_STORAGE and ui.storage and ui.storage.scanning then
        ui.stepStorageScan()
    end

    if scene == SCENE_INDEXING then
        lastActivityMs = now
        local done, curr, total, phase = folio_c.stepEpubIndex()
        indexProgress.curr = curr
        indexProgress.total = max(1, total)
        indexProgress.phase = phase or (((not done) and curr >= total) and "finalizing" or "chapters")

        local needsDraw = done
            or (indexProgress.phase ~= indexProgress.lastDrawnPhase)
            or (indexProgress.curr ~= indexProgress.lastDrawnCurr)
            or (indexProgress.total ~= indexProgress.lastDrawnTotal)

        if needsDraw then
            indexProgress.lastDrawnPhase = indexProgress.phase
            indexProgress.lastDrawnCurr = indexProgress.curr
            indexProgress.lastDrawnTotal = indexProgress.total

            gfx.clear(gfx.kColorWhite)
            setUiFont()
            local heading = "*Indexing EPUB*"
            local subLabel = format("Chapter %d of %d", min(indexProgress.curr, indexProgress.total), indexProgress.total)
            if done or indexProgress.phase == "done" then
                heading = "*Opening Book*"
                subLabel = "Ready"
            elseif indexProgress.phase == "cover" then
                heading = "*Extracting Cover*"
                subLabel = "Preparing cover thumbnail"
            elseif indexProgress.phase == "notes" then
                heading = "*Resolving Footnotes*"
                subLabel = format("Note section %d of %d", min(indexProgress.curr, indexProgress.total), indexProgress.total)
            elseif indexProgress.phase == "images" then
                heading = "*Processing Images*"
                subLabel = format("Image %d of %d", min(indexProgress.curr, indexProgress.total), indexProgress.total)
            elseif indexProgress.phase == "finalizing" then
                heading = "*Finalising Book*"
                local pct = floor((min(indexProgress.curr, indexProgress.total) / indexProgress.total) * 100)
                subLabel = format("Saving book (%d%%)", pct)
            end

            ui.drawFolioColophon(SCREEN_W / 2, 26, kTextAlignment.center, false)
            setUiFont()
            gfx.drawTextAligned(heading, SCREEN_W / 2, 70, kTextAlignment.center)
            gfx.drawTextInRect(indexingBook.book.title, 32, 100, 336, 26, nil, "...", kTextAlignment.center)

            local barW = 268
            local barX = (SCREEN_W - barW) / 2
            gfx.drawRoundRect(barX, 138, barW, 16, 4)
            local fillW = floor((min(indexProgress.curr, indexProgress.total) / indexProgress.total) * (barW - 4))
            if fillW > 0 then gfx.fillRoundRect(barX + 2, 140, fillW, 12, 3) end

            setUiMetaFont()
            gfx.drawTextAligned(subLabel, SCREEN_W / 2, 164, kTextAlignment.center)
            setUiFont()
        end

        if done then
            if pd.file.exists(indexingBook.cachePath) then
                ui.invalidateBookCover(indexingBook.book.path)
                local bEntry = state.books[indexingBook.book.title]
                if not bEntry then
                    bEntry = { byte = 1, pct = 0, bookmarks = {}, lutKey = "", lut = { 1 } }
                    state.books[indexingBook.book.title] = bEntry
                end
                bEntry.cacheVer = EPUB_CACHE_VERSION
                bEntry.epubSize = indexingBook.epubSize
                bEntry.skipImages = indexingBook.skipImages and true or false
                bEntry.lutKey = ""
                bEntry.lut = { 1 }
                flushStateToDisk()
                openBookStream(indexingBook.book, indexingBook.cachePath)
                -- Clear crash-recovery marker only AFTER indexing AND initial book open succeed.
                state.pendingIndex = nil
                flushStateToDisk()
            else
                state.pendingIndex = nil
                flushStateToDisk()
                scene = SCENE_LIBRARY
                alertMessage = "Could not create EPUB cache file."
                openModal(MODAL_ALERT)
                isDirty = true
            end
        end
        return
    end

    if scene == SCENE_LIBRARY and ui.openAnim.active and not anim.bookOpen.active then
        local targetBook = ui.openAnim.book
        ui.openAnim.active = false
        ui.openAnim.book = nil
        if targetBook then
            openBook(targetBook)
            return
        end
    end

    if isDirty then
        isDirty = false
        if scene == SCENE_LIBRARY then
            ui.drawLibrary(now)
            if ui.openAnim.active then
                ui.drawBookOpenOverlay(now)
            end
        elseif scene == SCENE_STORE then
            ui.drawStore(now)
        elseif scene == SCENE_READER then
            ui.drawReader(now)
        end
        pd.timer.updateTimers()
        return
    end

    if scene == SCENE_READER and pendingPreRender then
        executePendingPreRender()
    elseif scene == SCENE_LIBRARY and activeModal == MODAL_NONE and not ui.openAnim.active and not isHoldingA then
        if not ui.stepCoverPrewarm() then
            ui.stepShelfCoverScan(now)
        end
    end
end

function pd.AButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_ALERT or activeModal == MODAL_FOOTNOTE then
        closeModal()
        return
    end
    if activeModal == ui.MODAL_BOOK_END then
        ui.activateBookEndRow()
        return
    end
    if activeModal == MODAL_RECOVERY then
        local recBook = ui.recovery.book
        local choice = ui.recovery.selected
        ui.recovery.book = nil
        closeModal()
        if choice == 1 and recBook then
            openBook(recBook, true, true)
        end
        return
    end
    if activeModal == MODAL_TUTORIAL then
        if tutorialStep < TUTORIAL_STEP_COUNT then
            tutorialStep = tutorialStep + 1
        else
            ui.finishTutorial(true)
        end
        return
    end
    if activeModal == MODAL_SETTINGS then
        ui.adjustSettingOption(1)
        return
    end
    if scene == SCENE_STORE then
        local st = ui.store
        if st.detailBook then
            if st.busy and st.mode == "epub" then return end
            local installed = ui.storeFindInstalledBook(st.detailBook)
            if installed then
                local bookToOpen = installed
                ui.storeClose(true, true)
                openBook(bookToOpen)
            else
                ui.storeStartDownload(st.detailBook)
            end
            return
        end
        if st.busy then return end
        local tabs = ui.storeActiveTabs()
        local activeTab = tabs[st.tabIdx]
        if st.errorMsg and not (activeTab and (activeTab.isSetup or activeTab.isPresets)) then
            ui.storeSelectTab(st.tabIdx, true)
            return
        end
        if activeTab and activeTab.isSearch and #st.searchQuery == 0 then
            ui.storePromptSearch()
            return
        end
        local rows = ui.storeGetRows()
        local chosen = rows[st.selectedRow]
        if not chosen then return end
        if chosen.kind == "opdsPreset" and chosen.preset then
            ui.applyOpdsPreset(chosen.preset, chosen.addAsNew)
        elseif chosen.kind == "removeCatalogue" then
            ui.removeActiveOpdsCatalogue()
        elseif chosen.kind == "calibreField" then
            ui.calibrePromptField(chosen.field)
        elseif chosen.kind == "calibreConnect" then
            if ui.calibreSyncServerConfig() then
                ui.calibreConnectRoot(true)
            else
                ui.calibrePromptField("url")
            end
        elseif chosen.kind == "calibreBack" then
            ui.calibrePopStack()
        elseif chosen.kind == "nav" and chosen.nav then
            ui.calibreOpenNav(chosen.nav)
        elseif chosen.kind == "searchPrompt" then
            ui.storePromptSearch()
        elseif chosen.kind == "prevPage" and st.prevPath then
            ui.storeQueueCatalog(st.prevPath, max(1, st.page - 1), "Loading previous page...", false)
        elseif chosen.kind == "nextPage" and st.nextPath then
            ui.storeQueueCatalog(st.nextPath, st.page + 1, "Loading next page...", false)
        elseif chosen.kind == "book" and chosen.book then
            st.detailBook = chosen.book
            st.detailError = nil
            st.detailStatus = ""
            startTween(anim.modalY, 14, 0, 150)
            wakeDisplay()
        end
        return
    end
    if scene == SCENE_LIBRARY then
        if activeModal == ui.MODAL_STORAGE then
            local st = ui.storage
            if st.confirmBook then
                if st.confirmChoice == 2 then
                    local okDel, msg = ui.deleteBookFromStorage(st.confirmBook)
                    st.confirmBook = nil
                    st.confirmStats = nil
                    st.confirmChoice = 1
                    if st.returnToList then
                        ui.refreshStorageStats()
                        st.statusMsg = msg
                        anim.listInit = false
                        wakeDisplay()
                    else
                        closeModal()
                        if not okDel then
                            ui.alertTitle = "Cannot Delete"
                            alertMessage = msg
                            openModal(MODAL_ALERT)
                        end
                    end
                else
                    st.confirmBook = nil
                    st.confirmStats = nil
                    st.confirmChoice = 1
                    if not st.returnToList then
                        closeModal()
                    else
                        anim.listInit = false
                        wakeDisplay()
                    end
                end
                return
            end
            local chosen = st.rows[st.selectedRow]
            if chosen then
                if chosen.kind == "clearCache" then
                    ui.clearFolioCache()
                elseif chosen.kind == "book" and chosen.book then
                    ui.openDeleteConfirm(chosen.book, true)
                end
            end
            return
        end
        if activeModal == MODAL_FOLDER then
            local targetBook = ui.getFocusedLibraryBook()
            if targetBook then
                local rows = ui.getBookOptionRows(targetBook)
                local chosen = rows[folderSelectedRow]
                if chosen then
                    local bEntry = state.books[targetBook.title]
                    if not bEntry then
                        bEntry = { byte = 1, pct = 0, bookmarks = {}, lutKey = "", lut = { 1 } }
                        state.books[targetBook.title] = bEntry
                    end
                    if chosen.kind == "toggleFinished" then
                        local isFin = bEntry.finished or (bEntry.pct or 0) >= 0.995
                        if isFin then
                            bEntry.finished = false
                            bEntry.byte = 1
                            bEntry.pct = 0
                            bEntry.lutKey = ""
                            bEntry.lut = { 1 }
                        else
                            bEntry.finished = true
                            bEntry.pct = 1
                        end
                        flushStateToDisk()
                        refreshVisibleBooks()
                        closeModal()
                    elseif chosen.kind == "resetProgress" then
                        bEntry.finished = false
                        bEntry.byte = 1
                        bEntry.pct = 0
                        bEntry.lutKey = ""
                        bEntry.lut = { 1 }
                        flushStateToDisk()
                        refreshVisibleBooks()
                        closeModal()
                    elseif chosen.kind == "reindexEpub" then
                        closeModal()
                        openBook(targetBook, true, false)
                    elseif chosen.kind == "reindexNoImages" then
                        closeModal()
                        openBook(targetBook, true, true)
                    elseif chosen.kind == "shelf" then
                        state.folderMap[targetBook.title] = chosen.folder or ""
                        flushStateToDisk()
                        refreshVisibleBooks()
                        closeModal()
                    elseif chosen.kind == "deleteBook" then
                        ui.openDeleteConfirm(targetBook, false)
                    elseif chosen.kind == "storage" then
                        ui.openStorageModal()
                    elseif chosen.kind == "toggleBuiltIn" then
                        state.hideBuiltIn = not state.hideBuiltIn
                        flushStateToDisk()
                        refreshVisibleBooks()
                        closeModal()
                    elseif chosen.kind == "store" then
                        closeModal()
                        ui.openStore()
                    elseif chosen.kind == "tutorial" then
                        closeModal()
                        tutorialStep = 1
                        openModal(MODAL_TUTORIAL)
                    end
                    return
                end
            end
            closeModal()
            return
        end
        if ui.lib.focusZone == "header" then
            local tool = ui.lib.headerTools[ui.lib.headerToolIdx]
            if tool then
                ui.activateHeaderTool(tool.id, true)
            end
            return
        end
        local rows = ui.lib.rows or {}
        if #rows == 0 then
            if state.hideBuiltIn and (ui.lib.tab == "home" or ui.lib.tab == "library") and (not ui.libFilter or #ui.libFilter == 0) then
                state.hideBuiltIn = false
                flushStateToDisk()
                refreshVisibleBooks()
            end
            return
        end
        local focused = ui.getFocusedLibraryRow()
        if not focused then return end
        if focused.kind == "store-card" and focused.card then
            ui.activateStoreHubCard(focused.card)
            return
        elseif focused.kind == "shelf" and focused.target then
            ui.lib.drill = focused.target
            ui.lib.drillSel = 1
            libScrollTop = 1
            refreshVisibleBooks()
            return
        elseif focused.kind == "new-shelf" then
            promptCreateFolder()
            return
        end
        if focused.kind == "book" and focused.book then
            aHoldStart = pd.getCurrentTimeMilliseconds()
            isHoldingA = true
            aHoldTriggered = false
        end
    elseif scene == SCENE_READER then
        if activeModal == MODAL_NAV then
            if ui.search.scanning then return end
            local list = ui.getNavModalItems()
            local chosen = list[navSelectedRow]
            if chosen and chosen.isSearchPrompt then
                ui.promptBookSearch()
            elseif chosen and chosen.byte then
                local targetByte = chosen.byte
                if chosen.isSearchResult and not isXTC then
                    local rawTarget = max(1, targetByte - 24)
                    targetByte = (rawTarget <= 10) and 1 or alignToWordBoundary(rawTarget)
                end
                ui.recordJumpOrigin(targetByte)
                closeModal()
                pageLUT = { targetByte }
                currentPageIdx = isXTC and targetByte or 1
                rebuildPageCache(targetByte)
            end
        elseif not isSkimming then
            nextPage(false)
        end
    end
end

function pd.AButtonUp()
    if pd.keyboard.isVisible() then return end
    if scene == SCENE_LIBRARY and isHoldingA then
        isHoldingA = false
        if activeModal == MODAL_NONE and not aHoldTriggered and ui.lib.focusZone == "list" then
            local target = ui.getFocusedLibraryBook()
            if target then
                if not ui.openAnim.active then
                    ui.startBookOpenAnim(target)
                else
                    ui.openAnim.active = false
                    openBook(target)
                end
            end
        end
    end
end

function pd.BButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_TUTORIAL then
        ui.finishTutorial()
        return
    end
    if activeModal == MODAL_NAV and navTab == 3 and ui.search.scanning then
        ui.search.scanning = false
        wakeDisplay()
        return
    end
    if activeModal == ui.MODAL_STORAGE and ui.storage.confirmBook then
        ui.storage.confirmBook = nil
        ui.storage.confirmStats = nil
        ui.storage.confirmChoice = 1
        if not ui.storage.returnToList then
            closeModal()
        else
            anim.listInit = false
            wakeDisplay()
        end
        return
    end
    if activeModal ~= MODAL_NONE then
        closeModal()
        return
    end
    if scene == SCENE_STORE then
        local st = ui.store
        local tabs = ui.storeActiveTabs()
        local activeTab = tabs[st.tabIdx]
        if st.detailBook then
            if st.busy and st.mode == "epub" then
                ui.storeCancelRequest(false)
                st.detailError = "Download cancelled."
                wakeDisplay()
            else
                st.detailBook = nil
                st.detailError = nil
                st.detailStatus = ""
                wakeDisplay()
            end
        elseif st.busy then
            ui.storeCancelRequest(false)
            st.errorMsg = "Request cancelled."
            wakeDisplay()
        elseif st.provider == "calibre" and (not activeTab or (not activeTab.isSetup and not activeTab.isPresets and not activeTab.isSearch)) and ui.calibrePopStack() then
            -- Navigated up one level in OPDS breadcrumb stack
        else
            ui.storeClose(true)
        end
        return
    end
    if scene == SCENE_LIBRARY then
        if ui.lib.focusZone == "header" then
            ui.lib.focusZone = "list"
            wakeDisplay()
        elseif ui.lib.tab == "shelves" and ui.lib.drill then
            ui.lib.drill = nil
            libScrollTop = 1
            refreshVisibleBooks()
        elseif ui.libFilter ~= "" then
            ui.libFilter = ""
            refreshVisibleBooks()
            setupMenus()
        end
        return
    end
    if scene == SCENE_READER and not isSkimming then
        bHoldStart = pd.getCurrentTimeMilliseconds()
        isHoldingB = true
        bHoldTriggered = false
    end
end

function pd.BButtonUp()
    if pd.keyboard.isVisible() then return end
    if scene == SCENE_READER and isHoldingB then
        isHoldingB = false
        if not bHoldTriggered then
            prevPage(false)
        end
    end
end

function pd.upButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_RECOVERY then
        ui.recovery.selected = (ui.recovery.selected == 1) and 2 or 1
        return
    end
    if activeModal == MODAL_FOOTNOTE then
        local step = (ui.fnModal.lineH >= 38) and ui.fnModal.lineH or (ui.fnModal.lineH * 2)
        ui.scrollFootnoteBy(-step)
        return
    end
    if activeModal == MODAL_TUTORIAL then
        if tutorialStep == 2 then
            ui.applyWizardTypography(ui.wizard.typoIdx - 1)
        elseif tutorialStep == 3 then
            ui.wizard.bookSourceIdx = ((ui.wizard.bookSourceIdx - 2) % #ui.wizard.bookSources) + 1
            wakeDisplay()
        end
        return
    end
    if activeModal == MODAL_SETTINGS then
        ui.moveSettingsSelection(((settingsSelectedRow - 2) % SETTINGS_ROW_COUNT) + 1)
        return
    end
    if scene == SCENE_STORE then
        local st = ui.store
        if not st.detailBook and not st.busy then
            local rows = ui.storeGetRows()
            if #rows > 0 then
                ui.storeMoveSelection(((st.selectedRow - 2) % #rows) + 1)
            end
        end
        return
    end
    if scene == SCENE_LIBRARY then
        if activeModal == ui.MODAL_STORAGE then
            local st = ui.storage
            if st.confirmBook then
                st.confirmChoice = (st.confirmChoice == 1) and 2 or 1
                wakeDisplay()
            elseif #st.rows > 0 then
                ui.moveStorageSelection(((st.selectedRow - 2) % #st.rows) + 1)
            end
        elseif activeModal == MODAL_FOLDER then
            local totalRows = #ui.getBookOptionRows(ui.getFocusedLibraryBook())
            if totalRows > 0 then
                ui.moveFolderSelection(((folderSelectedRow - 2) % totalRows) + 1)
            end
        elseif ui.lib.focusZone == "list" then
            local listTotal = #(ui.lib.rows or {})
            if listTotal == 0 or selectedBookIdx <= 1 then
                ui.lib.focusZone = "header"
                ui.lib.letterBadge = nil
                wakeDisplay()
            else
                selectedBookIdx = selectedBookIdx - 1
                syncLibrarySelection(true)
                ui.maybeShowFastScrollBadge(false)
            end
        end
    elseif scene == SCENE_READER then
        if activeModal == ui.MODAL_BOOK_END then
            local count = #(ui.bookEnd.rows or {})
            if count > 0 then
                ui.bookEnd.selected = ((ui.bookEnd.selected - 2) % count) + 1
                wakeDisplay()
            end
        elseif activeModal == MODAL_NAV then
            if ui.search.scanning then return end
            local list = ui.getNavModalItems()
            if #list > 0 then
                ui.moveNavSelection(((navSelectedRow - 2) % #list) + 1, #list)
            end
        elseif activeModal == MODAL_NONE and not isSkimming then
            prevPage(false)
        end
    end
end

function pd.downButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_RECOVERY then
        ui.recovery.selected = (ui.recovery.selected == 1) and 2 or 1
        return
    end
    if activeModal == MODAL_FOOTNOTE then
        local step = (ui.fnModal.lineH >= 38) and ui.fnModal.lineH or (ui.fnModal.lineH * 2)
        ui.scrollFootnoteBy(step)
        return
    end
    if activeModal == MODAL_TUTORIAL then
        if tutorialStep == 2 then
            ui.applyWizardTypography(ui.wizard.typoIdx + 1)
        elseif tutorialStep == 3 then
            ui.wizard.bookSourceIdx = (ui.wizard.bookSourceIdx % #ui.wizard.bookSources) + 1
            wakeDisplay()
        end
        return
    end
    if activeModal == MODAL_SETTINGS then
        ui.moveSettingsSelection((settingsSelectedRow % SETTINGS_ROW_COUNT) + 1)
        return
    end
    if scene == SCENE_STORE then
        local st = ui.store
        if not st.detailBook and not st.busy then
            local rows = ui.storeGetRows()
            if #rows > 0 then
                ui.storeMoveSelection((st.selectedRow % #rows) + 1)
            end
        end
        return
    end
    if scene == SCENE_LIBRARY then
        if activeModal == ui.MODAL_STORAGE then
            local st = ui.storage
            if st.confirmBook then
                st.confirmChoice = (st.confirmChoice == 1) and 2 or 1
                wakeDisplay()
            elseif #st.rows > 0 then
                ui.moveStorageSelection((st.selectedRow % #st.rows) + 1)
            end
        elseif activeModal == MODAL_FOLDER then
            local totalRows = #ui.getBookOptionRows(ui.getFocusedLibraryBook())
            if totalRows > 0 then
                ui.moveFolderSelection((folderSelectedRow % totalRows) + 1)
            end
        elseif ui.lib.focusZone == "header" then
            ui.lib.focusZone = "list"
            wakeDisplay()
        else
            local listTotal = #(ui.lib.rows or {})
            if listTotal > 0 and selectedBookIdx < listTotal then
                selectedBookIdx = selectedBookIdx + 1
                syncLibrarySelection(true)
                ui.maybeShowFastScrollBadge(false)
            end
        end
    elseif scene == SCENE_READER then
        if activeModal == ui.MODAL_BOOK_END then
            local count = #(ui.bookEnd.rows or {})
            if count > 0 then
                ui.bookEnd.selected = (ui.bookEnd.selected % count) + 1
                wakeDisplay()
            end
        elseif activeModal == MODAL_NAV then
            if ui.search.scanning then return end
            local list = ui.getNavModalItems()
            if #list > 0 then
                ui.moveNavSelection((navSelectedRow % #list) + 1, #list)
            end
        elseif activeModal == MODAL_NONE and not isSkimming then
            nextPage(false)
        end
    end
end

function pd.leftButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_FOOTNOTE then
        ui.stepFootnoteSelection(-1)
        return
    end
    if activeModal == MODAL_TUTORIAL then
        tutorialStep = max(1, tutorialStep - 1)
        return
    end
    if activeModal == MODAL_SETTINGS then
        ui.adjustSettingOption(-1)
        return
    end
    if scene == SCENE_STORE and activeModal == MODAL_NONE then
        if not ui.store.detailBook then
            ui.storeSelectTab(ui.store.tabIdx - 1, false)
        end
        return
    end
    if scene == SCENE_LIBRARY and activeModal == MODAL_NONE then
        if ui.lib.focusZone == "header" then
            ui.lib.headerToolIdx = ((ui.lib.headerToolIdx - 2) % #ui.lib.headerTools) + 1
            wakeDisplay()
        else
            ui.stepUnifiedTab(-1)
        end
    elseif scene == SCENE_READER then
        if activeModal == MODAL_NAV then
            ui.focusNavTab(((navTab - 2) % 3) + 1)
        elseif activeModal == MODAL_NONE then
            isHoldingLeft = true
            isSkimming = false
        end
    end
end

function pd.leftButtonUp()
    if pd.keyboard.isVisible() then return end
    wakeDisplay()
    if scene == SCENE_READER and isHoldingLeft then
        isHoldingLeft = false
        if isSkimming then
            isSkimming = false
            local rawTarget = max(1, floor(skimRatio * bookLength + 0.5))
            local alignedTarget = isXTC and rawTarget or ((rawTarget <= 10) and 1 or alignToWordBoundary(rawTarget))
            ui.recordJumpOrigin(alignedTarget)
            pageLUT = { alignedTarget }
            currentPageIdx = isXTC and alignedTarget or 1
            rebuildPageCache(alignedTarget)
        elseif activeModal == MODAL_NONE then
            ui.focusNavTab(1)
            openModal(MODAL_NAV)
        end
    end
end

function pd.rightButtonDown()
    if pd.keyboard.isVisible() then return end
    resetCrankAccum()
    wakeDisplay()
    if activeModal == MODAL_FOOTNOTE then
        ui.stepFootnoteSelection(1)
        return
    end
    if activeModal == MODAL_TUTORIAL then
        tutorialStep = min(TUTORIAL_STEP_COUNT, tutorialStep + 1)
        return
    end
    if activeModal == MODAL_SETTINGS then
        ui.adjustSettingOption(1)
        return
    end
    if scene == SCENE_STORE and activeModal == MODAL_NONE then
        if not ui.store.detailBook then
            ui.storeSelectTab(ui.store.tabIdx + 1, false)
        end
        return
    end
    if scene == SCENE_LIBRARY and activeModal == MODAL_NONE then
        if ui.lib.focusZone == "header" then
            ui.lib.headerToolIdx = (ui.lib.headerToolIdx % #ui.lib.headerTools) + 1
            wakeDisplay()
        else
            ui.stepUnifiedTab(1)
        end
    elseif scene == SCENE_READER then
        if activeModal == MODAL_NAV then
            ui.focusNavTab((navTab % 3) + 1)
        elseif activeModal == MODAL_NONE and not isSkimming then
            ui.openFootnoteModal()
        end
    end
end

function pd.crankDocked()
    resetCrankAccum()
end

function pd.crankUndocked()
    resetCrankAccum()
end

-- Crank dispatcher:
--   - Library / Modals / Tutorial  : 45-degree filtered detents (`consumeMenuCrankTicks`).
--   - Reader + Hold [Left]         : Fast Skim scrubber (commits aligned jump on [Left] release).
--   - Reader (`crankMode == 2`)    : Page Flip mode (45-degree detent per discrete page turn).
--   - Reader (`crankMode == 1`)    : Smooth gapless scroll (`stepGuard` caps buffer rotations
--                                    at 4 per crank callback during very fast spins).
function pd.cranked(change, _)
    if pd.keyboard.isVisible() or pd.isCrankDocked() then
        resetCrankAccum()
        return
    end
    if activeModal == MODAL_RECOVERY then
        local ticks = consumeMenuCrankTicks(change)
        if ticks ~= 0 then
            wakeDisplay()
            ui.recovery.selected = (ui.recovery.selected == 1) and 2 or 1
        end
        return
    end
    if activeModal == MODAL_FOOTNOTE then
        if abs(change) >= CRANK_READ_DEADZONE then
            wakeDisplay()
            ui.scrollFootnoteBy(floor(change * 1.1))
        end
        return
    end
    if activeModal == MODAL_TUTORIAL then
        local ticks = consumeMenuCrankTicks(change)
        if ticks ~= 0 then
            wakeDisplay()
            if tutorialStep == 2 then
                ui.applyWizardTypography(ui.wizard.typoIdx + ticks)
            elseif tutorialStep == 3 then
                ui.wizard.bookSourceIdx = ((ui.wizard.bookSourceIdx - 1 + ticks) % #ui.wizard.bookSources) + 1
            else
                tutorialStep = max(1, min(TUTORIAL_STEP_COUNT, tutorialStep + ticks))
            end
        end
        return
    end
    if activeModal == MODAL_SETTINGS then
        local ticks = consumeMenuCrankTicks(change)
        if ticks ~= 0 then
            wakeDisplay()
            local targetRow = max(1, min(SETTINGS_ROW_COUNT, settingsSelectedRow + ticks))
            if targetRow ~= settingsSelectedRow then
                ui.moveSettingsSelection(targetRow)
            end
        end
        return
    end
    if scene == SCENE_STORE then
        local st = ui.store
        if not st.detailBook and not st.busy then
            local ticks = consumeMenuCrankTicks(change)
            if ticks ~= 0 then
                wakeDisplay()
                ui.storeMoveSelection(st.selectedRow + ticks)
            end
        end
        return
    end
    if scene == SCENE_LIBRARY then
        local ticks = consumeMenuCrankTicks(change)
        if ticks ~= 0 then
            wakeDisplay()
            if activeModal == ui.MODAL_STORAGE then
                if not ui.storage.confirmBook then
                    ui.moveStorageSelection(ui.storage.selectedRow + ticks)
                end
            elseif activeModal == MODAL_FOLDER then
                ui.moveFolderSelection(folderSelectedRow + ticks)
            else
                if ui.lib.focusZone == "header" then
                    ui.lib.focusZone = "list"
                end
                local itemTotal = #(ui.lib.rows or {})
                if itemTotal > 0 then
                    selectedBookIdx = max(1, min(itemTotal, selectedBookIdx + ticks))
                    syncLibrarySelection(true)
                    ui.maybeShowFastScrollBadge(true)
                end
            end
        end
    elseif scene == SCENE_READER then
        if activeModal == ui.MODAL_BOOK_END then
            local ticks = consumeMenuCrankTicks(change)
            local count = #(ui.bookEnd.rows or {})
            if ticks ~= 0 and count > 0 then
                wakeDisplay()
                ui.bookEnd.selected = max(1, min(count, ui.bookEnd.selected + ticks))
            end
        elseif activeModal == MODAL_NAV then
            if ui.search.scanning then return end
            local ticks = consumeMenuCrankTicks(change)
            if ticks ~= 0 then
                wakeDisplay()
                local list = ui.getNavModalItems()
                ui.moveNavSelection(navSelectedRow + ticks, #list)
            end
        elseif isHoldingLeft and activeModal == MODAL_NONE then
            if abs(change) < CRANK_READ_DEADZONE then return end
            wakeDisplay()
            if not isSkimming then
                isSkimming = true
                skimRatio = currPageMeta.startByte / max(1, bookLength)
            end
            skimRatio = max(0, min(1, skimRatio + (change / 360) * 0.08))
        elseif activeModal == MODAL_NONE then
            if state.crankMode == 2 then
                local ticks = consumeMenuCrankTicks(change)
                if ticks > 0 then
                    wakeDisplay()
                    nextPage(false)
                elseif ticks < 0 then
                    wakeDisplay()
                    prevPage(false)
                end
                return
            end
            if abs(change) < CRANK_READ_DEADZONE then return end
            wakeDisplay()
            if pendingPreRender then
                executePendingPreRender()
            end
            if currPageMeta.endByte >= bookLength and change > 0 then
                ui.bookEnd.endPullAccum = (ui.bookEnd.endPullAccum or 0) + change
                scrollY = 0
                if ui.bookEnd.endPullAccum >= 90 then
                    ui.bookEnd.endPullAccum = 0
                    ui.openBookEndModal()
                end
                return
            elseif change < 0 then
                ui.bookEnd.endPullAccum = 0
            end
            scrollY = scrollY - floor(change * 1.3)

            if currPageMeta.startByte <= 1 and scrollY > 0 then
                scrollY = 0
            elseif currPageMeta.endByte >= bookLength and scrollY < 0 then
                scrollY = 0
            end

            local stepGuard = 0
            while scrollY <= -(currPageMeta.stitchH or CONTENT_H) and currPageMeta.endByte < bookLength and stepGuard < 4 do
                nextPage(true)
                stepGuard = stepGuard + 1
            end
            stepGuard = 0
            while scrollY >= (prevPageMeta.stitchH or CONTENT_H) and currPageMeta.startByte > 1 and stepGuard < 4 do
                prevPage(true)
                stepGuard = stepGuard + 1
            end

            if currPageMeta.startByte <= 1 and scrollY > 0 then
                scrollY = 0
            elseif currPageMeta.endByte >= bookLength and scrollY < 0 then
                scrollY = 0
            end
        end
    end
end

----------------------------------------------------------------------
-- 12. PAUSE SLEEP CARD, SYSTEM MENU & BOOTSTRAP
----------------------------------------------------------------------
-- Playdate's system menu occupies the right half (x = 200..399) while showing a custom
-- `menuImage` behind it. When reading, render a dither-backed editorial summary card in
-- the left 200px column (title, progress/ETA, current chapter, battery, and idle tier).
function pd.gameWillPause()
    clearHoldStates()
    flushStateToDisk()
    if scene == SCENE_READER and currentBook then
        local menuImg = gfx.image.new(SCREEN_W, SCREEN_H, gfx.kColorWhite)
        gfx.pushContext(menuImg)
        pageBuffers.curr:draw(0, 0)
        if isByteBookmarked(currPageMeta.startByte, currPageMeta.endByte) then
            ui.drawBookmarkRibbon(0, 24)
        end
        ui.drawDynamicFooterHud()

        gfx.setColor(gfx.kColorWhite)
        gfx.setDitherPattern(0.25, gfx.image.kDitherTypeBayer4x4)
        gfx.fillRect(0, 0, 200, SCREEN_H)

        ui.drawCard(8, 16, 184, 206)
        ui.drawFolioColophon(18, 22, kTextAlignment.left, false)
        setUiFont()
        gfx.drawTextInRect("*" .. currentBook.title .. "*", 18, 38, 164, 40, nil, "...")
        gfx.drawLine(18, 82, 182, 82)

        local pct = floor((currPageMeta.startByte / max(1, bookLength)) * 100)
        local progLabel = isXTC
            and ("*p." .. currPageMeta.startByte .. "/" .. bookLength .. " · " .. pct .. "%*")
            or ("*" .. pct .. "% · " .. formatTimeRemaining() .. "*")
        gfx.drawTextInRect(progLabel, 18, 90, 164, 24, nil, "...")

        local chap = getChapterTitleAtByte(currPageMeta.startByte)
        if chap then
            setUiMetaFont()
            gfx.drawTextInRect(sanitizeDisplayText(chap), 18, 118, 164, 60, nil, "...")
        end

        gfx.drawLine(18, 186, 182, 186)
        setUiMetaFont()
        local bat = floor(pd.getBatteryPercentage()) .. "% Bat"
        gfx.drawText(bat, 18, 194)
        gfx.drawTextAligned(battery.formatPauseStatus(), 182, 194, kTextAlignment.right)
        setUiFont()

        gfx.popContext()
        pd.setMenuImage(menuImg)
    else
        -- Branded Library Pause Card matching Web Simulator (auto-reads version from pdxinfo)
        local menuImg = gfx.image.new(SCREEN_W, SCREEN_H, gfx.kColorWhite)
        gfx.pushContext(menuImg)
        ui.drawCard(8, 16, 184, 206)
        ui.drawFolioColophon(18, 26, kTextAlignment.left, true)
        local appVer = pd.metadata and pd.metadata.version
        if appVer and appVer ~= "" then
            setUiMetaFont()
            local verY = 26 + max(0, uiBoldFont:getHeight() - uiMetaFont:getHeight())
            gfx.drawTextAligned("v" .. tostring(appVer), 182, verY, kTextAlignment.right)
        end
        gfx.drawLine(18, 50, 182, 50)
        setUiMetaFont()
        local bookCount = 0
        if masterLibrary then
            for i = 1, #masterLibrary do
                if calibre.isBookVisible(masterLibrary[i]) then bookCount = bookCount + 1 end
            end
        end
        local countLabel = bookCount .. (bookCount == 1 and " book" or " books") .. " in library"
        gfx.drawTextInRect("Minimalist Playdate e-reader.\n" .. countLabel .. ".", 18, 60, 164, 96, 2)
        gfx.drawLine(18, 186, 182, 186)
        local bat = floor(pd.getBatteryPercentage()) .. "% Bat"
        gfx.drawText(bat, 18, 194)
        gfx.drawTextAligned(battery.formatPauseStatus(), 182, 194, kTextAlignment.right)
        setUiFont()
        gfx.popContext()
        pd.setMenuImage(menuImg)
    end
end

function pd.gameWillResume()
    resetCrankAccum()
    pageEnteredMs = pd.getCurrentTimeMilliseconds()
    wakeDisplay()
end

setupMenus = function()
    local sysMenu = pd.getSystemMenu()
    sysMenu:removeAllMenuItems()

    if scene == SCENE_STORE then
        sysMenu:addMenuItem("Library", function()
            ui.storeClose(true)
        end)
        sysMenu:addMenuItem("Search", function()
            ui.storeCancelRequest(false)
            ui.store.detailBook = nil
            ui.storePromptSearch()
        end)
        if ui.store.provider == "calibre" then
            sysMenu:addMenuItem("Server URL", function()
                ui.storeCancelRequest(false)
                ui.store.detailBook = nil
                ui.storeSelectTab(3, false)
            end)
        else
            sysMenu:addMenuItem("Refresh", function()
                ui.store.detailBook = nil
                ui.storeSelectTab(ui.store.tabIdx, true)
            end)
        end
        return
    end

    if scene == SCENE_READER then
        sysMenu:addMenuItem("Library", function()
            flushStateToDisk()
            activeModal = MODAL_NONE
            scene = SCENE_LIBRARY
            anim.tabInit = false
            refreshVisibleBooks()
            if currentBook and ui.focusBookInLibrary then
                ui.focusBookInLibrary(currentBook)
            end
        end)
        sysMenu:addMenuItem("Chapters", function()
            ui.focusNavTab(2)
            openModal(MODAL_NAV)
        end)
    else
        local isCustomDrill = (ui.lib and ui.lib.tab == "shelves" and ui.lib.drill and ui.lib.drill.kind == "custom")
        if isCustomDrill then
            sysMenu:addMenuItem("Del Shelf", function()
                local delName = ui.lib.drill.name
                for fi = 1, #state.folders do
                    if state.folders[fi] == delName then
                        remove(state.folders, fi)
                        break
                    end
                end
                for k, v in pairs(state.folderMap) do
                    if v == delName then state.folderMap[k] = nil end
                end
                calibre.remapAutoFoldersOnly()
                ui.lib.drill = nil
                libScrollTop = 1
                flushStateToDisk()
                refreshVisibleBooks()
            end)
        elseif ui.libFilter ~= "" then
            sysMenu:addMenuItem("Clear Search", function()
                ui.libFilter = ""
                refreshVisibleBooks()
                setupMenus()
            end)
        else
            sysMenu:addMenuItem("Search", function()
                ui.promptLibrarySearch()
            end)
        end
        local curSortLabel = (ui.SORT_LABELS and ui.SORT_LABELS[state.libSort]) or "Recent"
        sysMenu:addOptionsMenuItem("Sort", { "Recent", "A-Z", "Author", "Unread" }, curSortLabel, function(val)
            if val == "Recent" then
                state.libSort = LIB_SORT_RECENT
            elseif val == "Author" then
                state.libSort = ui.LIB_SORT_AUTHOR
            elseif val == "Unread" then
                state.libSort = ui.LIB_SORT_UNREAD
            else
                state.libSort = LIB_SORT_AZ
            end
            flushStateToDisk()
            refreshVisibleBooks()
        end)
    end

    sysMenu:addMenuItem("Typography", function()
        settingsSelectedRow = (scene == SCENE_READER and not isXTC) and 3 or 1
        settingsScrollTop = 1
        openModal(MODAL_SETTINGS)
    end)
end

function pd.gameWillTerminate()
    if ui and ui.storeCancelRequest and ui.store and (ui.store.busy or ui.store.wifiActive or scene == SCENE_STORE) then
        ui.storeCancelRequest(true)
    end
    flushStateToDisk()
end
function pd.deviceWillSleep()
    if ui and ui.storeCancelRequest and ui.store and (ui.store.busy or ui.store.wifiActive or scene == SCENE_STORE) then
        ui.storeCancelRequest(true)
    end
    flushStateToDisk()
end
function pd.deviceWillLock()
    if ui and ui.storeCancelRequest and ui.store and (ui.store.busy or ui.store.wifiActive or scene == SCENE_STORE) then
        ui.storeCancelRequest(true)
    end
    flushStateToDisk()
end

loadState()
scanBooks()
setupMenus()

local handledCrashRecovery = false
if state.pendingIndex and state.pendingIndex.path then
    local pending = state.pendingIndex
    state.pendingIndex = nil
    flushStateToDisk()

    local safeName = calibre.buildCacheSlug(pending.path)
    local staleCache = "cache/" .. safeName .. ".pdb"
    if pd.file.exists(staleCache) then
        pd.file.delete(staleCache)
    end

    local recBook = nil
    for i = 1, #masterLibrary do
        if masterLibrary[i].path == pending.path then
            recBook = masterLibrary[i]
            break
        end
    end

    if recBook then
        handledCrashRecovery = true
        if not pending.skipImages then
            ui.recovery.book = recBook
            ui.recovery.selected = 1
            openModal(MODAL_RECOVERY)
        else
            alertMessage = "\"" .. sanitizeDisplayText(recBook.title) .. "\" couldn't finish loading last time and was skipped."
            openModal(MODAL_ALERT)
        end
    end
end

if (not handledCrashRecovery) and state.lastBookPath then
    for i = 1, #masterLibrary do
        if masterLibrary[i].path == state.lastBookPath then
            openBook(masterLibrary[i])
            break
        end
    end
elseif (not handledCrashRecovery) and not state.tutorialSeen then
    tutorialStep = 1
    openModal(MODAL_TUTORIAL)
end

wakeDisplay()
