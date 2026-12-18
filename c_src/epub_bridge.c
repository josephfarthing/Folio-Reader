/**
 * epub_bridge.c — Folio Native C Extension for Panic Playdate
 * ===========================================================
 * Provides two low-level capabilities that would be too slow or memory-heavy in
 * pure Lua on the Playdate's STM32F746 (ARM Cortex-M7, 16 MB RAM, small stack):
 *
 *   1. Stepped EPUB -> PDB streaming indexer (backed by miniz)
 *      Extracts 1 spine chapter per Playdate frame so the UI progress bar stays
 *      responsive and the OS watchdog never trips. Outputs a flat UTF-8 `.pdb`
 *      file with a JSON chapter-offset header that Lua streams in small chunks.
 *
 *   2. XTC2 (Zlib-compressed 1-bit + 8-byte LUT) & XTC1 (raw 1-bit) page blitter
 *      Reads pre-rendered 400x224 / 400x240 monochrome pages directly into a
 *      Playdate `LCDBitmap*` with zero per-page Lua allocations.
 *
 * Exported Lua FFI (`folio_c.*`, registered in `eventHandler` on `kEventInitLua`):
 *   - folio_c.beginEpubIndex(epubPath, outPdbPath) -> (ok: bool, totalChapters | errStr)
 *   - folio_c.stepEpubIndex()                      -> (done: bool, current: int, total: int)
 *   - folio_c.openXtc(path)                        -> (ok: bool, totalPages?: int, jsonMeta?: string)
 *   - folio_c.readXtcPage(pageIndex, targetBitmap) -> (ok: bool)
 *   - folio_c.closeXtc()                           -> ()
 *
 * Binary Container Formats:
 *   XTC2: <JSON header>\n---XTC2---\n<XtcPageEntry[pages]><zlib 1-bit frames...>
 *   XTC1: <JSON header>\n---XTC---\n<raw 1-bit frames...>
 *   PDB:  {"chapters":[{"title":"...","index":<1-based byte>},...]}\n---PDB---\n<UTF-8 text>
 *
 * Hardware & Safety Invariants:
 *   - Never call stdlib `malloc`/`free`; always route heap through `pd->system->realloc`.
 *   - Never allocate `tinfl_decompressor` (~34 KB) on the Playdate thread stack; use
 *     `mz_zip_reader_extract_iter_new` or heap-backed `mz_inflateInit`.
 *   - Disable unaligned loads/stores in miniz for Cortex-M7 alignment safety.
 */

#include <string.h>
#include <stdbool.h>
#include <stdint.h>

#include "pd_api.h"

#ifndef SEEK_SET
#define SEEK_SET 0
#endif
#ifndef SEEK_END
#define SEEK_END 2
#endif

/* Strip stdio/time/write APIs to keep binary small and Playdate-sandbox safe. */
#ifndef MINIZ_NO_STDIO
#define MINIZ_NO_STDIO 1
#endif
#ifndef MINIZ_NO_TIME
#define MINIZ_NO_TIME 1
#endif
#ifndef MINIZ_NO_ARCHIVE_WRITING_APIS
#define MINIZ_NO_ARCHIVE_WRITING_APIS 1
#endif
#ifndef MINIZ_USE_UNALIGNED_LOADS_AND_STORES
#define MINIZ_USE_UNALIGNED_LOADS_AND_STORES 0
#endif
#include "miniz.h"

/* Safety caps to prevent malformed EPUBs from exhausting Playdate's 16 MB RAM. */
#define MAX_EXTRACTED_FILE_BYTES (2 * 1024 * 1024)
#define MAX_SPINE_ITEMS          512
#define MAX_TOC_ITEMS            512
#define MAX_PATH_LEN             256
#define MAX_TITLE_LEN            96
#define EPUB_PDB_VERSION         2

/*
 * XTC 1-Bit Frame Geometry (MSB-first, bit 1 = white, bit 0 = black):
 *   - Width:  400 px = 50 bytes/row (`XTC_ROW_BYTES`)
 *   - Height: 224 rows (`XTC_CONTENT_H`, 11,200 B) for books with Folio's 16px HUD,
 *             or 240 rows (`XTC_SCREEN_H`, 12,000 B) for full-screen XTC pages.
 */
#define XTC_ROW_BYTES            50
#define XTC_CONTENT_H            224
#define XTC_SCREEN_H             240
#define XTC_CONTENT_BYTES        (XTC_ROW_BYTES * XTC_CONTENT_H)
#define XTC_FULL_BYTES           (XTC_ROW_BYTES * XTC_SCREEN_H)

static PlaydateAPI* pd = NULL;

/* ==========================================================================
 * 1. PLAYDATE HEAP ALLOCATOR & MINIZ I/O WRAPPERS
 * ==========================================================================
 * Playdate OS requires all dynamic memory in C extensions to go through
 * `pd->system->realloc` (passing NULL allocates; passing size 0 frees).
 * The miniz callbacks below wire both ZIP parsing and zlib inflation directly
 * to Playdate's heap and `SDFile*` file API.
 */
static void* pd_malloc(size_t size) {
    if (size == 0) return NULL;
    return pd->system->realloc(NULL, size);
}

static void pd_free(void* ptr) {
    if (ptr != NULL) {
        pd->system->realloc(ptr, 0);
    }
}

static void* pd_calloc(size_t count, size_t size) {
    size_t total = count * size;
    void* ptr = pd_malloc(total);
    if (ptr != NULL) {
        memset(ptr, 0, total);
    }
    return ptr;
}

static void* miniz_alloc_cb(void* opaque, size_t items, size_t size) {
    (void)opaque;
    if (items == 0 || size == 0) return NULL;
    return pd_calloc(items, size);
}

static void miniz_free_cb(void* opaque, void* address) {
    (void)opaque;
    pd_free(address);
}

static void* miniz_realloc_cb(void* opaque, void* address, size_t items, size_t size) {
    (void)opaque;
    if (size == 0 || items == 0) {
        pd_free(address);
        return NULL;
    }
    return pd->system->realloc(address, items * size);
}

/* Random-access read callback used by `mz_zip_reader_init` over a Playdate `SDFile*`.
 * Offsets are bounded to 31-bit signed int to match `pd->file->seek`'s parameter type. */
static size_t miniz_pd_read_cb(void* opaque, mz_uint64 file_ofs, void* buf, size_t n) {
    SDFile* file = (SDFile*)opaque;
    if (!file || !buf || n == 0 || file_ofs > 0x7FFFFFFFULL) return 0;
    if (pd->file->seek(file, (int)file_ofs, SEEK_SET) != 0) return 0;
    int bytes_read = pd->file->read(file, buf, (unsigned int)n);
    return (bytes_read > 0) ? (size_t)bytes_read : 0;
}

/* ==========================================================================
 * 2. XTC2 (ZLIB 1-BIT) & XTC1 (RAW 1-BIT) BITMAP BLITTER
 * ==========================================================================
 * Only one XTC book can be open at a time (`active_xtc`). Its page lookup table
 * and scratch buffers are allocated once in `openXtc` and reused across every
 * page turn to eliminate heap churn during fast crank scrolling.
 */

/* Little-endian 8-byte LUT entry stored contiguously right after `\n---XTC2---\n`.
 * `offset` is relative to `active_xtc.data_start_offset` (not file byte 0). */
typedef struct {
    uint32_t offset;
    uint32_t length;
} XtcPageEntry;

typedef struct {
    SDFile*       file;
    bool          is_compressed;     /* true = XTC2 (zlib + LUT), false = XTC1 (raw frames) */
    uint32_t      data_start_offset; /* File byte offset where page 1 payload begins */
    int           total_pages;
    int           page_height;       /* 224 (HUD-aware) or 240 (full-screen) */
    XtcPageEntry* page_lut;          /* XTC2 only: `total_pages` entries */
    uint8_t*      comp_scratch_buf;  /* XTC2 only: compressed frame read buffer (13 KB) */
    uint8_t*      page_scratch_buf;  /* Uncompressed 1-bit frame buffer (12 KB max) */
} XtcStream;

static XtcStream active_xtc = { NULL, false, 0, 0, XTC_CONTENT_H, NULL, NULL, NULL };

static void cleanup_active_xtc(void) {
    if (active_xtc.file) {
        pd->file->close(active_xtc.file);
        active_xtc.file = NULL;
    }
    if (active_xtc.page_lut) {
        pd_free(active_xtc.page_lut);
        active_xtc.page_lut = NULL;
    }
    if (active_xtc.comp_scratch_buf) {
        pd_free(active_xtc.comp_scratch_buf);
        active_xtc.comp_scratch_buf = NULL;
    }
    if (active_xtc.page_scratch_buf) {
        pd_free(active_xtc.page_scratch_buf);
        active_xtc.page_scratch_buf = NULL;
    }
    active_xtc.is_compressed = false;
    active_xtc.data_start_offset = 0;
    active_xtc.total_pages = 0;
    active_xtc.page_height = XTC_CONTENT_H;
}

/* Bounded string/uint append helpers avoid `snprintf` pull-in and guarantee NUL termination. */
static size_t buf_append_str(char* dst, size_t pos, size_t max_len, const char* src) {
    if (max_len == 0) return 0;
    if (pos >= max_len) pos = max_len - 1;
    while (*src && pos + 1 < max_len) {
        dst[pos++] = *src++;
    }
    dst[pos] = '\0';
    return pos;
}

static size_t buf_append_uint(char* dst, size_t pos, size_t max_len, uint32_t val) {
    char tmp[12];
    int len = 0;
    do {
        tmp[len++] = (char)('0' + (val % 10));
        val /= 10;
    } while (val > 0 && len < 12);
    if (max_len == 0) return 0;
    if (pos >= max_len) pos = max_len - 1;
    while (len > 0 && pos + 1 < max_len) {
        dst[pos++] = tmp[--len];
    }
    dst[pos] = '\0';
    return pos;
}

/* Lightweight positive-integer extractor for flat JSON keys (`"pages":`, `"pageH":`).
 * Full metadata decoding (chapters, title, etc.) is delegated to Playdate's Lua `json.decode`. */
static int parse_json_int(const char* buf, const char* limit, const char* key, int fallback) {
    const char* p = strstr(buf, key);
    if (!p || p >= limit) return fallback;
    p += strlen(key);
    while (p < limit && (*p == ' ' || *p == '\t')) p++;
    int val = 0;
    bool has_digit = false;
    while (p < limit && *p >= '0' && *p <= '9') {
        has_digit = true;
        if (val <= 100000000) {
            val = val * 10 + (*p - '0');
        }
        p++;
    }
    return (has_digit && val > 0) ? val : fallback;
}

/**
 * Opens an `.xtc` (XTC1 or XTC2) file, validates its header (up to 64 KB), loads
 * the XTC2 page LUT into RAM, and pre-allocates reusable decode scratch buffers.
 *
 * Lua signature: local ok, totalPages, jsonMetaStr = folio_c.openXtc(path)
 * Returns `(false)` on failure, or `(true, totalPages, rawJsonHeaderString)` on success.
 */
static int l_open_xtc(lua_State* L) {
    (void)L;
    cleanup_active_xtc();

    const char* path = pd->lua->getArgString(1);
    if (!path) {
        pd->lua->pushBool(0);
        return 1;
    }

    SDFile* f = pd->file->open(path, kFileRead | kFileReadData);
    if (!f) {
        pd->lua->pushBool(0);
        return 1;
    }

    size_t max_hdr = 64 * 1024;
    char* hdr_buf = (char*)pd_malloc(max_hdr + 1);
    if (!hdr_buf) {
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }

    int nread = pd->file->read(f, hdr_buf, (unsigned int)max_hdr);
    if (nread <= 0) {
        pd_free(hdr_buf);
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }
    hdr_buf[nread] = '\0';

    bool is_v2 = false;
    const char* sep = strstr(hdr_buf, "\n---XTC2---\n");
    size_t sep_len = 12;

    if (sep) {
        is_v2 = true;
    } else {
        sep = strstr(hdr_buf, "\n---XTC---\n");
        sep_len = 11;
    }

    if (!sep) {
        pd_free(hdr_buf);
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }

    size_t json_len = (size_t)(sep - hdr_buf);
    uint32_t after_header_offset = (uint32_t)(json_len + sep_len);
    int page_h = parse_json_int(hdr_buf, sep, "\"pageH\":", XTC_CONTENT_H);
    if (page_h != XTC_CONTENT_H && page_h != XTC_SCREEN_H) {
        page_h = XTC_CONTENT_H;
    }

    int total_pages = 0;
    if (is_v2) {
        total_pages = parse_json_int(hdr_buf, sep, "\"pages\":", 0);
        if (total_pages <= 0 || total_pages > 25000) {
            pd_free(hdr_buf);
            pd->file->close(f);
            pd->lua->pushBool(0);
            return 1;
        }

        size_t lut_bytes = (size_t)total_pages * sizeof(XtcPageEntry);
        active_xtc.page_lut = (XtcPageEntry*)pd_malloc(lut_bytes);
        active_xtc.comp_scratch_buf = (uint8_t*)pd_malloc(XTC_FULL_BYTES + 1024);
        if (!active_xtc.page_lut || !active_xtc.comp_scratch_buf) {
            pd_free(hdr_buf);
            cleanup_active_xtc();
            pd->file->close(f);
            pd->lua->pushBool(0);
            return 1;
        }

        if (pd->file->seek(f, (int)after_header_offset, SEEK_SET) != 0 ||
            pd->file->read(f, active_xtc.page_lut, (unsigned int)lut_bytes) != (int)lut_bytes) {
            pd_free(hdr_buf);
            cleanup_active_xtc();
            pd->file->close(f);
            pd->lua->pushBool(0);
            return 1;
        }

        active_xtc.data_start_offset = after_header_offset + (uint32_t)lut_bytes;
    } else {
        int raw_page_bytes = page_h * XTC_ROW_BYTES;
        pd->file->seek(f, 0, SEEK_END);
        int total_file_bytes = pd->file->tell(f);
        int payload_bytes = total_file_bytes - (int)after_header_offset;
        total_pages = (payload_bytes >= raw_page_bytes) ? (payload_bytes / raw_page_bytes) : 0;
        if (total_pages <= 0) {
            pd_free(hdr_buf);
            pd->file->close(f);
            pd->lua->pushBool(0);
            return 1;
        }
        active_xtc.data_start_offset = after_header_offset;
    }

    active_xtc.page_scratch_buf = (uint8_t*)pd_malloc(XTC_FULL_BYTES);
    if (!active_xtc.page_scratch_buf) {
        pd_free(hdr_buf);
        cleanup_active_xtc();
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }

    active_xtc.file = f;
    active_xtc.is_compressed = is_v2;
    active_xtc.total_pages = total_pages;
    active_xtc.page_height = page_h;

    pd->lua->pushBool(1);
    pd->lua->pushInt(total_pages);
    pd->lua->pushBytes(hdr_buf, json_len);

    pd_free(hdr_buf);
    return 3;
}

/**
 * Decodes 1-based `pageIndex` from `active_xtc` and blits its 1-bit pixel rows
 * directly into `targetBitmap`'s underlying framebuffer.
 *
 * Lua signature: local ok = folio_c.readXtcPage(pageIndex, targetBitmap)
 * Accepts 400x224 or 400x240 target `LCDBitmap*`.
 */
static int l_read_xtc_page(lua_State* L) {
    (void)L;
    if (!active_xtc.file || !active_xtc.page_scratch_buf) {
        pd->lua->pushBool(0);
        return 1;
    }

    int page_idx = pd->lua->getArgInt(1);
    LCDBitmap* bitmap = pd->lua->getBitmap(2);

    if (page_idx < 1 || page_idx > active_xtc.total_pages || !bitmap) {
        pd->lua->pushBool(0);
        return 1;
    }

    int width = 0, height = 0, rowbytes = 0;
    uint8_t* mask = NULL;
    uint8_t* data = NULL;
    pd->graphics->getBitmapData(bitmap, &width, &height, &rowbytes, &mask, &data);

    if (!data || width < 400 || height < XTC_CONTENT_H || rowbytes < XTC_ROW_BYTES) {
        pd->lua->pushBool(0);
        return 1;
    }

    int decoded_rows = active_xtc.page_height;

    if (active_xtc.is_compressed) {
        XtcPageEntry entry = active_xtc.page_lut[page_idx - 1];
        if (entry.length == 0 || entry.length > XTC_FULL_BYTES + 1024) {
            pd->lua->pushBool(0);
            return 1;
        }

        uint32_t target_ofs = active_xtc.data_start_offset + entry.offset;
        if (pd->file->seek(active_xtc.file, (int)target_ofs, SEEK_SET) != 0) {
            pd->lua->pushBool(0);
            return 1;
        }

        int nread = pd->file->read(active_xtc.file, active_xtc.comp_scratch_buf, entry.length);
        if (nread != (int)entry.length) {
            pd->lua->pushBool(0);
            return 1;
        }

        mz_stream zst;
        memset(&zst, 0, sizeof(zst));
        zst.zalloc = miniz_alloc_cb;
        zst.zfree = miniz_free_cb;
        zst.next_in = active_xtc.comp_scratch_buf;
        zst.avail_in = (unsigned int)entry.length;
        zst.next_out = active_xtc.page_scratch_buf;
        zst.avail_out = XTC_FULL_BYTES;

        int status = mz_inflateInit(&zst);
        if (status != MZ_OK) {
            pd->lua->pushBool(0);
            return 1;
        }
        status = mz_inflate(&zst, MZ_FINISH);
        mz_ulong dest_len = zst.total_out;
        mz_inflateEnd(&zst);
        if (status != MZ_STREAM_END || dest_len < XTC_CONTENT_BYTES || dest_len > XTC_FULL_BYTES) {
            pd->lua->pushBool(0);
            return 1;
        }
        decoded_rows = (int)(dest_len / XTC_ROW_BYTES);
    } else {
        int raw_bytes = active_xtc.page_height * XTC_ROW_BYTES;
        uint32_t target_ofs = active_xtc.data_start_offset + (uint32_t)(page_idx - 1) * (uint32_t)raw_bytes;
        if (pd->file->seek(active_xtc.file, (int)target_ofs, SEEK_SET) != 0) {
            pd->lua->pushBool(0);
            return 1;
        }
        int bytes_read = pd->file->read(active_xtc.file, active_xtc.page_scratch_buf, (unsigned int)raw_bytes);
        if (bytes_read != raw_bytes) {
            pd->lua->pushBool(0);
            return 1;
        }
        decoded_rows = active_xtc.page_height;
    }

    /* Blit row-by-row rather than one flat memcpy because Playdate `LCDBitmap`
     * `rowbytes` is 32-bit aligned (typically 52 B for a 400px bitmap vs 50 B packed).
     * Any trailing rows below `copy_rows` are cleared to white (`0xFF` in 1-bit Playdate). */
    int copy_rows = (decoded_rows < height) ? decoded_rows : height;
    for (int y = 0; y < copy_rows; y++) {
        memcpy(data + (y * rowbytes), active_xtc.page_scratch_buf + (y * XTC_ROW_BYTES), XTC_ROW_BYTES);
    }
    for (int y = copy_rows; y < height; y++) {
        memset(data + (y * rowbytes), 0xFF, XTC_ROW_BYTES);
    }

    pd->lua->pushBool(1);
    return 1;
}

/**
 * Releases the open XTC file handle, page LUT, and scratch buffers.
 * Lua signature: folio_c.closeXtc()
 */
static int l_close_xtc(lua_State* L) {
    (void)L;
    cleanup_active_xtc();
    return 0;
}

/* ==========================================================================
 * 3. PATH, URL & XHTML HELPERS (EPUB INDEXER)
 * ==========================================================================
 * Locale-free ASCII helpers keep the ARM binary tiny and deterministic.
 */
static char ascii_tolower(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
}

static bool str_istarts_with(const char* str, size_t str_len, const char* prefix) {
    size_t plen = strlen(prefix);
    if (str_len < plen) return false;
    for (size_t i = 0; i < plen; i++) {
        if (ascii_tolower(str[i]) != ascii_tolower(prefix[i])) return false;
    }
    return true;
}

static const char* str_ifind(const char* haystack, const char* needle) {
    size_t nlen = strlen(needle);
    if (nlen == 0) return haystack;
    for (const char* p = haystack; *p; p++) {
        size_t i = 0;
        while (i < nlen && p[i] && ascii_tolower(p[i]) == ascii_tolower(needle[i])) i++;
        if (i == nlen) return p;
    }
    return NULL;
}

static bool str_iends_with(const char* str, const char* suffix) {
    size_t slen = strlen(str);
    size_t flen = strlen(suffix);
    if (slen < flen) return false;
    const char* tail = str + (slen - flen);
    for (size_t i = 0; i < flen; i++) {
        if (ascii_tolower(tail[i]) != ascii_tolower(suffix[i])) return false;
    }
    return true;
}

static bool str_iequals(const char* a, const char* b) {
    while (*a && *b) {
        if (ascii_tolower(*a++) != ascii_tolower(*b++)) return false;
    }
    return (*a == '\0' && *b == '\0');
}

/* Checks whether a whitespace-delimited XML attribute (e.g. `properties="nav scripted"`)
 * contains `token` as a whole word (case-insensitive). */
static bool str_has_token(const char* list, const char* token) {
    size_t tlen = strlen(token);
    if (tlen == 0) return false;
    const char* p = list;
    while (*p) {
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
        if (!*p) break;
        const char* start = p;
        while (*p && *p != ' ' && *p != '\t' && *p != '\r' && *p != '\n') p++;
        size_t len = (size_t)(p - start);
        if (len == tlen && str_istarts_with(start, len, token)) return true;
    }
    return false;
}

static void get_dir_prefix(const char* path, char* out_dir, size_t max_len) {
    out_dir[0] = '\0';
    const char* last_slash = strrchr(path, '/');
    if (last_slash) {
        size_t dir_len = (size_t)(last_slash - path + 1);
        if (dir_len < max_len) {
            memcpy(out_dir, path, dir_len);
            out_dir[dir_len] = '\0';
        }
    }
}

/* Exact tag-name match inside `<...>`, requiring end-of-tag, whitespace, or `/`
 * immediately after `name` so e.g. `"p"` does not falsely match `<pre>` or `<param>`. */
static bool tag_name_is(const char* t, size_t tag_len, const char* name) {
    size_t nlen = strlen(name);
    if (tag_len < nlen) return false;
    if (!str_istarts_with(t, tag_len, name)) return false;
    if (tag_len == nlen) return true;
    char next_c = t[nlen];
    return (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n' || next_c == '/');
}

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

/* In-place `%XX` URL decoder (safe because output length is always <= input length). */
static void url_decode_in_place(char* s) {
    char* r = s;
    char* w = s;
    while (*r) {
        if (*r == '%' && r[1] && r[2]) {
            int hi = hex_val(r[1]);
            int lo = hex_val(r[2]);
            if (hi >= 0 && lo >= 0) {
                *w++ = (char)((hi << 4) | lo);
                r += 3;
                continue;
            }
        }
        *w++ = *r++;
    }
    *w = '\0';
}

/* Resolves an OPF-relative `rel_path` (which may contain `%20`, `.`, `..`, or a
 * leading `/`) against `base_dir` into a canonical ZIP archive entry path. */
static void build_normalized_zip_path(const char* base_dir, const char* rel_path, char* out_path, size_t max_len) {
    char combined[MAX_PATH_LEN];
    if (rel_path[0] == '/') {
        buf_append_str(combined, 0, sizeof(combined), rel_path + 1);
    } else {
        size_t cpos = buf_append_str(combined, 0, sizeof(combined), base_dir);
        buf_append_str(combined, cpos, sizeof(combined), rel_path);
    }
    url_decode_in_place(combined);

    char* segments[32];
    int seg_count = 0;
    char* p = combined;
    while (*p) {
        while (*p == '/') p++;
        if (!*p) break;
        char* seg_start = p;
        while (*p && *p != '/') p++;
        if (*p == '/') {
            *p = '\0';
            p++;
        }
        if (strcmp(seg_start, ".") == 0) {
            continue;
        } else if (strcmp(seg_start, "..") == 0) {
            if (seg_count > 0) seg_count--;
        } else if (seg_count < 32) {
            segments[seg_count++] = seg_start;
        }
    }

    out_path[0] = '\0';
    size_t pos = 0;
    for (int i = 0; i < seg_count; i++) {
        size_t slen = strlen(segments[i]);
        if (pos + slen + 2 >= max_len) break;
        if (i > 0) out_path[pos++] = '/';
        memcpy(&out_path[pos], segments[i], slen);
        pos += slen;
        out_path[pos] = '\0';
    }
}

/* ==========================================================================
 * 4. STEPPED EPUB -> PDB STREAMING INDEXER
 * ==========================================================================
 * State machine driven one chapter per frame by Lua (`SCENE_INDEXING`):
 *   1. `beginEpubIndex`: opens ZIP, parses `META-INF/container.xml` -> `.opf`
 *      manifest & spine, and opens `<out_pdb_path>.tmp` for plain-text output.
 *   2. `stepEpubIndex` (repeated): extracts 1 XHTML spine document, strips tags
 *      in place, records its 1-based byte offset as a chapter entry, and appends
 *      the text to `.tmp`.
 *   3. Final `stepEpubIndex` call: writes the finalized JSON chapter header +
 *      `\n---PDB---\n` sentinel to `out_pdb_path`, streams `.tmp` in 16 KB
 *      chunks behind it, and unlinks `.tmp`.
 */
typedef struct { char href[MAX_PATH_LEN]; } SpineItem;
typedef struct { char href[MAX_PATH_LEN]; char title[MAX_TITLE_LEN]; } TocEntry;
typedef struct { char title[MAX_TITLE_LEN]; uint32_t byte_index; } ChapterEntry;

typedef struct {
    SDFile*        epub_file;
    SDFile*        temp_txt_file;
    char           out_pdb_path[MAX_PATH_LEN];
    char           temp_txt_path[MAX_PATH_LEN];
    char           opf_dir[MAX_PATH_LEN]; /* Directory prefix of the OPF package (e.g. "OEBPS/") */
    char           nav_href[MAX_PATH_LEN]; /* EPUB3 nav XHTML ZIP path (if present) */
    char           ncx_href[MAX_PATH_LEN]; /* EPUB2 toc.ncx ZIP path (if present) */
    mz_zip_archive zip;
    bool           zip_initialised;
    SpineItem      spine[MAX_SPINE_ITEMS];
    int            spine_count;
    int            current_spine_idx;
    TocEntry*      toc;                    /* Heap-allocated href -> chapter title lookup table */
    int            toc_count;
    ChapterEntry   chapters[MAX_SPINE_ITEMS];
    int            chapter_count;
    uint32_t       total_bytes_written;   /* 1-based offset into PDB text body (matches Lua string indices) */
} EpubJob;

static EpubJob* active_job = NULL;

static void cleanup_active_job(void) {
    if (!active_job) return;
    if (active_job->zip_initialised) {
        mz_zip_reader_end(&active_job->zip);
        active_job->zip_initialised = false;
    }
    if (active_job->epub_file) {
        pd->file->close(active_job->epub_file);
        active_job->epub_file = NULL;
    }
    if (active_job->temp_txt_file) {
        pd->file->close(active_job->temp_txt_file);
        active_job->temp_txt_file = NULL;
        if (active_job->temp_txt_path[0] != '\0') {
            pd->file->unlink(active_job->temp_txt_path, 0);
        }
    }
    if (active_job->toc) {
        pd_free(active_job->toc);
        active_job->toc = NULL;
        active_job->toc_count = 0;
    }
    pd_free(active_job);
    active_job = NULL;
}

/* Extracts a single XML attribute value (`attr="val"` or `attr='val'`) within `[tag_start, tag_end)`.
 * Preceding boundary accepts whitespace or `:` to support namespaced attributes (e.g. `opf:href`). */
static bool extract_xml_attr(const char* tag_start, const char* tag_end, const char* attr_name, char* out_val, size_t max_len) {
    size_t attr_len = strlen(attr_name);
    const char* p = tag_start;
    while (p < tag_end) {
        p = str_ifind(p, attr_name);
        if (!p || p >= tag_end) return false;
        if (p > tag_start && (p[-1] == ' ' || p[-1] == '\t' || p[-1] == '\n' || p[-1] == '\r' || p[-1] == ':')) {
            const char* eq = p + attr_len;
            while (eq < tag_end && (*eq == ' ' || *eq == '\t' || *eq == '\r' || *eq == '\n')) eq++;
            if (eq < tag_end && *eq == '=') {
                const char* q_start = eq + 1;
                while (q_start < tag_end && (*q_start == ' ' || *q_start == '\t' || *q_start == '\r' || *q_start == '\n')) q_start++;
                if (q_start < tag_end && (*q_start == '"' || *q_start == '\'')) {
                    char quote_char = *q_start++;
                    const char* q_end = memchr(q_start, quote_char, (size_t)(tag_end - q_start));
                    if (q_end) {
                        size_t copy_len = (size_t)(q_end - q_start);
                        if (copy_len >= max_len) copy_len = max_len - 1;
                        memcpy(out_val, q_start, copy_len);
                        out_val[copy_len] = '\0';
                        return true;
                    }
                }
            }
        }
        p += attr_len;
    }
    return false;
}

/* Extracts a ZIP member into a NUL-terminated heap buffer (caller owns and must `pd_free`).
 * Tries exact case first, then falls back to case-insensitive lookup for quirky EPUBs. */
static char* extract_zip_file_str(mz_zip_archive* zip, const char* zip_path, size_t* out_size) {
    int file_idx = mz_zip_reader_locate_file(zip, zip_path, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (file_idx < 0) file_idx = mz_zip_reader_locate_file(zip, zip_path, NULL, 0);
    if (file_idx < 0) return NULL;

    mz_zip_archive_file_stat stat;
    if (!mz_zip_reader_file_stat(zip, (mz_uint)file_idx, &stat)) return NULL;
    if (stat.m_uncomp_size == 0 || stat.m_uncomp_size > MAX_EXTRACTED_FILE_BYTES) return NULL;

    size_t uncomp_size = (size_t)stat.m_uncomp_size;
    char* safe_str = (char*)pd_malloc(uncomp_size + 1);
    if (!safe_str) return NULL;

    /* Use heap-backed iterator so tinfl_decompressor (~34 KB) never overflows Playdate's thread stack */
    mz_zip_reader_extract_iter_state* iter = mz_zip_reader_extract_iter_new(zip, (mz_uint)file_idx, 0);
    if (!iter) {
        pd_free(safe_str);
        return NULL;
    }

    size_t total = 0;
    while (total < uncomp_size) {
        size_t chunk = uncomp_size - total;
        if (chunk > 16384) chunk = 16384;
        size_t got = mz_zip_reader_extract_iter_read(iter, safe_str + total, chunk);
        if (got == 0) break;
        total += got;
    }

    mz_bool ok = mz_zip_reader_extract_iter_free(iter);
    if (!ok || total == 0) {
        pd_free(safe_str);
        return NULL;
    }

    safe_str[total] = '\0';
    if (out_size) *out_size = total;
    return safe_str;
}

/* Two-pass OPF parser: builds a temporary heap table of `<manifest><item id href>`,
 * locates EPUB3 `nav` (`properties="...nav..."`) and EPUB2 `toc.ncx` (`media-type` or
 * `<spine toc="...">`), then walks `<spine><itemref idref>` in reading order and
 * normalizes each href relative to `job->opf_dir`. Strips `#fragment` suffixes. */
static bool parse_opf_spine(EpubJob* job, const char* opf_xml) {
    typedef struct { char id[128]; char href[MAX_PATH_LEN]; } ManifestEntry;
    int max_manifest = 1024;
    ManifestEntry* manifest = (ManifestEntry*)pd_calloc((size_t)max_manifest, sizeof(ManifestEntry));
    if (!manifest) return false;

    int manifest_count = 0;
    const char* p = opf_xml;

    while ((p = str_ifind(p, "item")) != NULL && manifest_count < max_manifest) {
        bool is_open_tag = (p > opf_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[4];
        if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n')) {
            const char* end = strchr(p, '>');
            if (!end) break;
            char id_val[128] = {0};
            char href_val[MAX_PATH_LEN] = {0};
            if (extract_xml_attr(p, end, "id", id_val, sizeof(id_val)) &&
                extract_xml_attr(p, end, "href", href_val, sizeof(href_val))) {
                char* hash = strchr(href_val, '#');
                if (hash) *hash = '\0';
                buf_append_str(manifest[manifest_count].id, 0, sizeof(manifest[manifest_count].id), id_val);
                buf_append_str(manifest[manifest_count].href, 0, sizeof(manifest[manifest_count].href), href_val);

                char props_val[96] = {0};
                if (job->nav_href[0] == '\0' &&
                    extract_xml_attr(p, end, "properties", props_val, sizeof(props_val)) &&
                    str_has_token(props_val, "nav")) {
                    build_normalized_zip_path(job->opf_dir, href_val, job->nav_href, MAX_PATH_LEN);
                }

                char media_val[64] = {0};
                if (job->ncx_href[0] == '\0' &&
                    extract_xml_attr(p, end, "media-type", media_val, sizeof(media_val)) &&
                    str_iequals(media_val, "application/x-dtbncx+xml")) {
                    build_normalized_zip_path(job->opf_dir, href_val, job->ncx_href, MAX_PATH_LEN);
                }

                manifest_count++;
            }
            p = end + 1;
        } else {
            p += 4;
        }
    }

    /* Check `<spine toc="ncx_id">` for explicit EPUB2 NCX pointer */
    p = opf_xml;
    while ((p = str_ifind(p, "spine")) != NULL) {
        bool is_open_tag = (p > opf_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[5];
        if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n' || next_c == '>')) {
            const char* end = strchr(p, '>');
            if (!end) break;
            char toc_id[128] = {0};
            if (extract_xml_attr(p, end, "toc", toc_id, sizeof(toc_id)) && toc_id[0] != '\0') {
                for (int i = 0; i < manifest_count; i++) {
                    if (strcmp(manifest[i].id, toc_id) == 0) {
                        build_normalized_zip_path(job->opf_dir, manifest[i].href, job->ncx_href, MAX_PATH_LEN);
                        break;
                    }
                }
            }
            break;
        }
        p += 5;
    }

    p = opf_xml;
    job->spine_count = 0;
    while ((p = str_ifind(p, "itemref")) != NULL && job->spine_count < MAX_SPINE_ITEMS) {
        bool is_open_tag = (p > opf_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[7];
        if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n')) {
            const char* end = strchr(p, '>');
            if (!end) break;
            char idref[128] = {0};
            if (extract_xml_attr(p, end, "idref", idref, sizeof(idref))) {
                for (int i = 0; i < manifest_count; i++) {
                    if (strcmp(manifest[i].id, idref) == 0) {
                        build_normalized_zip_path(
                            job->opf_dir,
                            manifest[i].href,
                            job->spine[job->spine_count].href,
                            MAX_PATH_LEN
                        );
                        job->spine_count++;
                        break;
                    }
                }
            }
            p = end + 1;
        } else {
            p += 7;
        }
    }

    pd_free(manifest);
    return (job->spine_count > 0);
}

/* Encodes a Unicode codepoint as UTF-8 into `out` (up to 4 bytes).
 * Normalizes NBSP (U+00A0) to ASCII space for Lua word-wrapping while preserving
 * soft hyphens (U+00AD -> 0xC2 0xAD) so Lua's hyphenator can break at them. */
static int encode_utf8(uint32_t cp, char* out) {
    if (cp == 0x00A0) { out[0] = ' '; return 1; }
    if (cp == 0x00AD) { out[0] = (char)0xC2; out[1] = (char)0xAD; return 2; } /* Preserve soft hyphen */
    if (cp <= 0x7F) {
        out[0] = (char)cp;
        return 1;
    } else if (cp <= 0x7FF) {
        out[0] = (char)(0xC0 | ((cp >> 6) & 0x1F));
        out[1] = (char)(0x80 | (cp & 0x3F));
        return 2;
    } else if (cp <= 0xFFFF) {
        out[0] = (char)(0xE0 | ((cp >> 12) & 0x0F));
        out[1] = (char)(0x80 | ((cp >> 6) & 0x3F));
        out[2] = (char)(0x80 | (cp & 0x3F));
        return 3;
    } else if (cp <= 0x10FFFF) {
        out[0] = (char)(0xF0 | ((cp >> 18) & 0x07));
        out[1] = (char)(0x80 | ((cp >> 12) & 0x3F));
        out[2] = (char)(0x80 | ((cp >> 6) & 0x3F));
        out[3] = (char)(0x80 | (cp & 0x3F));
        return 4;
    }
    out[0] = ' ';
    return 1;
}

/* Decodes a decimal (`&#8212;`), hex (`&#x2014;`), or common named HTML entity
 * starting at `src[0] == '&'`. Returns UTF-8 byte count written (0 if unknown)
 * and sets `*consumed` to bytes read from `src`. Safe for in-place compaction
 * because every decoded UTF-8 sequence (<=4 B) is no longer than `&...;` (>=4 B). */
static int decode_html_entity(const char* src, size_t max_avail, char* out_utf8, size_t* consumed) {
    size_t limit = (max_avail < 12) ? max_avail : 12;
    size_t semi = 1;
    while (semi < limit && src[semi] != ';' && src[semi] != ' ' && src[semi] != '<' && src[semi] != '&') semi++;
    if (semi >= limit || src[semi] != ';') {
        out_utf8[0] = '&';
        *consumed = 1;
        return 1;
    }
    *consumed = semi + 1;
    const char* name = src + 1;
    size_t nlen = semi - 1;

    if (nlen >= 2 && name[0] == '#') {
        uint32_t cp = 0;
        if (name[1] == 'x' || name[1] == 'X') {
            for (size_t i = 2; i < nlen; i++) {
                int hv = hex_val(name[i]);
                if (hv < 0) break;
                cp = (cp << 4) | (uint32_t)hv;
            }
        } else {
            for (size_t i = 1; i < nlen; i++) {
                if (name[i] < '0' || name[i] > '9') break;
                cp = (cp * 10) + (uint32_t)(name[i] - '0');
            }
        }
        if (cp > 0) return encode_utf8(cp, out_utf8);
    }

    typedef struct { const char* name; uint32_t cp; } HtmlEntity;
    static const HtmlEntity ENTITIES[] = {
        { "amp", 0x0026 }, { "lt", 0x003C }, { "gt", 0x003E },
        { "quot", 0x0022 }, { "apos", 0x0027 }, { "nbsp", 0x0020 },
        { "ensp", 0x0020 }, { "emsp", 0x0020 }, { "thinsp", 0x0020 },
        { "shy", 0x00AD },
        /* Typographic punctuation */
        { "lsquo", 0x2018 }, { "rsquo", 0x2019 }, { "sbquo", 0x201A },
        { "ldquo", 0x201C }, { "rdquo", 0x201D }, { "bdquo", 0x201E },
        { "lsaquo", 0x2039 }, { "rsaquo", 0x203A },
        { "laquo", 0x00AB }, { "raquo", 0x00BB },
        { "mdash", 0x2014 }, { "ndash", 0x2013 }, { "minus", 0x2212 },
        { "hellip", 0x2026 }, { "bull", 0x2022 }, { "middot", 0x00B7 },
        { "iexcl", 0x00A1 }, { "iquest", 0x00BF },
        { "sect", 0x00A7 }, { "para", 0x00B6 }, { "dagger", 0x2020 }, { "Dagger", 0x2021 },
        { "deg", 0x00B0 }, { "plusmn", 0x00B1 }, { "times", 0x00D7 }, { "divide", 0x00F7 },
        { "copy", 0x00A9 }, { "reg", 0x00AE }, { "trade", 0x2122 },
        { "pound", 0x00A3 }, { "euro", 0x20AC }, { "yen", 0x00A5 }, { "cent", 0x00A2 },
        { "ordf", 0x00AA }, { "ordm", 0x00BA },
        { "frac14", 0x00BC }, { "frac12", 0x00BD }, { "frac34", 0x00BE },
        /* Latin-1 & French/German/Spanish/Nordic letters */
        { "agrave", 0x00E0 }, { "aacute", 0x00E1 }, { "acirc", 0x00E2 }, { "atilde", 0x00E3 }, { "auml", 0x00E4 }, { "aring", 0x00E5 }, { "aelig", 0x00E6 },
        { "ccedil", 0x00E7 }, { "egrave", 0x00E8 }, { "eacute", 0x00E9 }, { "ecirc", 0x00EA }, { "euml", 0x00EB },
        { "igrave", 0x00EC }, { "iacute", 0x00ED }, { "icirc", 0x00EE }, { "iuml", 0x00EF },
        { "eth", 0x00F0 }, { "ntilde", 0x00F1 },
        { "ograve", 0x00F2 }, { "oacute", 0x00F3 }, { "ocirc", 0x00F4 }, { "otilde", 0x00F5 }, { "ouml", 0x00F6 }, { "oslash", 0x00F8 },
        { "ugrave", 0x00F9 }, { "uacute", 0x00FA }, { "ucirc", 0x00FB }, { "uuml", 0x00FC },
        { "yacute", 0x00FD }, { "thorn", 0x00FE }, { "yuml", 0x00FF }, { "szlig", 0x00DF },
        { "Agrave", 0x00C0 }, { "Aacute", 0x00C1 }, { "Acirc", 0x00C2 }, { "Atilde", 0x00C3 }, { "Auml", 0x00C4 }, { "Aring", 0x00C5 }, { "AElig", 0x00C6 },
        { "Ccedil", 0x00C7 }, { "Egrave", 0x00C8 }, { "Eacute", 0x00C9 }, { "Ecirc", 0x00CA }, { "Euml", 0x00CB },
        { "Igrave", 0x00CC }, { "Iacute", 0x00CD }, { "Icirc", 0x00CE }, { "Iuml", 0x00CF },
        { "ETH", 0x00D0 }, { "Ntilde", 0x00D1 },
        { "Ograve", 0x00D2 }, { "Oacute", 0x00D3 }, { "Ocirc", 0x00D4 }, { "Otilde", 0x00D5 }, { "Ouml", 0x00D6 }, { "Oslash", 0x00D8 },
        { "Ugrave", 0x00D9 }, { "Uacute", 0x00DA }, { "Ucirc", 0x00DB }, { "Uuml", 0x00DC },
        { "Yacute", 0x00DD }, { "THORN", 0x00DE }, { "Yuml", 0x0178 },
        { "oelig", 0x0153 }, { "OElig", 0x0152 }, { "scaron", 0x0161 }, { "Scaron", 0x0160 }
    };

    size_t count = sizeof(ENTITIES) / sizeof(ENTITIES[0]);
    for (size_t i = 0; i < count; i++) {
        if (strlen(ENTITIES[i].name) == nlen && strncmp(name, ENTITIES[i].name, nlen) == 0) {
            return encode_utf8(ENTITIES[i].cp, out_utf8);
        }
    }
    return 0;
}

/* Extracts clean, entity-decoded plain text from an XML slice `[start, end)`,
 * stripping nested tags and collapsing whitespace for TOC chapter labels. */
static void decode_xml_text_clean(const char* start, const char* end, char* out, size_t max_len) {
    if (max_len == 0) return;
    size_t w = 0;
    bool last_space = true;
    const char* p = start;
    while (p < end && w + 1 < max_len) {
        if (*p == '<') {
            while (p < end && *p != '>') p++;
            if (p < end && *p == '>') p++;
            continue;
        }
        char seq[4] = {0};
        int seq_len = 0;
        if (*p == '&') {
            size_t consumed = 1;
            seq_len = decode_html_entity(p, (size_t)(end - p), seq, &consumed);
            p += consumed;
            if (seq_len == 0) continue;
        } else {
            seq[0] = *p++;
            seq_len = 1;
        }
        if (seq_len == 1 && ((unsigned char)seq[0] < 32 || seq[0] == ' ')) {
            if (!last_space && w + 1 < max_len) {
                out[w++] = ' ';
                last_space = true;
            }
        } else if (w + (size_t)seq_len < max_len) {
            for (int i = 0; i < seq_len; i++) out[w++] = seq[i];
            last_space = false;
        }
    }
    while (w > 0 && out[w - 1] == ' ') w--;
    out[w] = '\0';
}

/* Registers a normalized `(zip_href -> title)` TOC mapping, keeping the first
 * entry per chapter file so later `#subsection` anchors do not overwrite it. */
static void add_toc_entry(EpubJob* job, const char* base_dir, const char* raw_href, const char* title) {
    if (!job->toc || job->toc_count >= MAX_TOC_ITEMS) return;
    if (!raw_href || !raw_href[0] || !title || !title[0]) return;

    char clean_href[MAX_PATH_LEN];
    buf_append_str(clean_href, 0, sizeof(clean_href), raw_href);
    char* hash = strchr(clean_href, '#');
    if (hash) *hash = '\0';
    char* qmark = strchr(clean_href, '?');
    if (qmark) *qmark = '\0';
    if (clean_href[0] == '\0') return;

    char norm_href[MAX_PATH_LEN] = {0};
    build_normalized_zip_path(base_dir, clean_href, norm_href, sizeof(norm_href));
    if (norm_href[0] == '\0') return;

    for (int i = 0; i < job->toc_count; i++) {
        if (str_iequals(job->toc[i].href, norm_href)) return;
    }

    buf_append_str(job->toc[job->toc_count].href, 0, MAX_PATH_LEN, norm_href);
    buf_append_str(job->toc[job->toc_count].title, 0, MAX_TITLE_LEN, title);
    job->toc_count++;
}

static void parse_epub3_nav(EpubJob* job) {
    if (job->nav_href[0] == '\0') return;
    char* nav_xml = extract_zip_file_str(&job->zip, job->nav_href, NULL);
    if (!nav_xml) return;

    char nav_dir[MAX_PATH_LEN] = {0};
    get_dir_prefix(job->nav_href, nav_dir, sizeof(nav_dir));

    /* Prefer `<nav ... epub:type="toc">`, falling back to the first `<nav>` block */
    const char* scan_start = nav_xml;
    const char* scan_end = nav_xml + strlen(nav_xml);
    const char* first_nav_start = NULL;
    const char* p = nav_xml;
    while ((p = str_ifind(p, "<nav")) != NULL) {
        char next_c = p[4];
        if (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n' || next_c == '>') {
            const char* tag_end = strchr(p, '>');
            if (!tag_end) break;
            if (!first_nav_start) first_nav_start = tag_end + 1;
            char type_val[64] = {0};
            if (extract_xml_attr(p, tag_end, "type", type_val, sizeof(type_val)) &&
                str_has_token(type_val, "toc")) {
                scan_start = tag_end + 1;
                const char* close_nav = str_ifind(scan_start, "</nav");
                if (close_nav) scan_end = close_nav;
                break;
            }
            p = tag_end + 1;
        } else {
            p += 4;
        }
    }
    if (scan_start == nav_xml && first_nav_start) {
        scan_start = first_nav_start;
        const char* close_nav = str_ifind(scan_start, "</nav");
        if (close_nav) scan_end = close_nav;
    }

    p = scan_start;
    while (p < scan_end && job->toc_count < MAX_TOC_ITEMS) {
        p = str_ifind(p, "<a");
        if (!p || p >= scan_end) break;
        char next_c = p[2];
        if (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n') {
            const char* tag_end = strchr(p, '>');
            if (!tag_end || tag_end >= scan_end) break;
            char href_val[MAX_PATH_LEN] = {0};
            const char* a_close = str_ifind(tag_end + 1, "</a");
            if (a_close && a_close <= scan_end) {
                if (extract_xml_attr(p, tag_end, "href", href_val, sizeof(href_val))) {
                    char title_buf[MAX_TITLE_LEN] = {0};
                    decode_xml_text_clean(tag_end + 1, a_close, title_buf, sizeof(title_buf));
                    add_toc_entry(job, nav_dir, href_val, title_buf);
                }
                p = a_close + 3;
            } else {
                p = tag_end + 1;
            }
        } else {
            p += 2;
        }
    }

    pd_free(nav_xml);
}

static void parse_epub2_ncx(EpubJob* job) {
    if (job->ncx_href[0] == '\0') {
        mz_uint num_files = mz_zip_reader_get_num_files(&job->zip);
        for (mz_uint i = 0; i < num_files; i++) {
            char fname[MAX_PATH_LEN] = {0};
            mz_zip_reader_get_filename(&job->zip, i, fname, sizeof(fname));
            if (str_iends_with(fname, ".ncx")) {
                build_normalized_zip_path("", fname, job->ncx_href, MAX_PATH_LEN);
                break;
            }
        }
    }
    if (job->ncx_href[0] == '\0') return;

    char* ncx_xml = extract_zip_file_str(&job->zip, job->ncx_href, NULL);
    if (!ncx_xml) return;

    char ncx_dir[MAX_PATH_LEN] = {0};
    get_dir_prefix(job->ncx_href, ncx_dir, sizeof(ncx_dir));

    const char* p = ncx_xml;
    while ((p = str_ifind(p, "navPoint")) != NULL && job->toc_count < MAX_TOC_ITEMS) {
        bool is_open = (p > ncx_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[8];
        if (!is_open || !(next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n' || next_c == '>')) {
            p += 8;
            continue;
        }
        const char* tag_end = strchr(p, '>');
        if (!tag_end) break;
        const char* body = tag_end + 1;

        /* Bound lookup to this navPoint's own header (before any child `<navPoint` or `</navPoint>`) */
        const char* next_np = str_ifind(body, "navPoint");
        const char* limit = next_np ? next_np : (body + strlen(body));

        char title_buf[MAX_TITLE_LEN] = {0};
        const char* txt = body;
        while ((txt = str_ifind(txt, "text")) != NULL && txt < limit) {
            bool txt_open = (txt > body && (txt[-1] == '<' || txt[-1] == ':'));
            char tc = txt[4];
            if (txt_open && (tc == '>' || tc == ' ' || tc == '\t' || tc == '\r' || tc == '\n')) {
                const char* txt_end = strchr(txt, '>');
                if (txt_end && txt_end < limit) {
                    const char* close_txt = str_ifind(txt_end + 1, "/text>");
                    if (close_txt && close_txt < limit) {
                        const char* lt = close_txt;
                        while (lt > txt_end && *lt != '<') lt--;
                        decode_xml_text_clean(txt_end + 1, lt, title_buf, sizeof(title_buf));
                    }
                }
                break;
            }
            txt += 4;
        }

        char src_val[MAX_PATH_LEN] = {0};
        const char* cnt = body;
        while ((cnt = str_ifind(cnt, "content")) != NULL && cnt < limit) {
            bool cnt_open = (cnt > body && (cnt[-1] == '<' || cnt[-1] == ':'));
            char cc = cnt[7];
            if (cnt_open && (cc == ' ' || cc == '\t' || cc == '\r' || cc == '\n')) {
                const char* cnt_end = strchr(cnt, '>');
                if (cnt_end && cnt_end < limit) {
                    extract_xml_attr(cnt, cnt_end, "src", src_val, sizeof(src_val));
                }
                break;
            }
            cnt += 7;
        }

        if (title_buf[0] != '\0' && src_val[0] != '\0') {
            add_toc_entry(job, ncx_dir, src_val, title_buf);
        }
        p = body;
    }

    pd_free(ncx_xml);
}

static void parse_epub_toc(EpubJob* job) {
    job->toc = (TocEntry*)pd_calloc(MAX_TOC_ITEMS, sizeof(TocEntry));
    job->toc_count = 0;
    if (!job->toc) return;

    parse_epub3_nav(job);
    if (job->toc_count == 0) {
        parse_epub2_ncx(job);
    }
}

static const char* lookup_toc_title(const EpubJob* job, const char* zip_href) {
    if (!job->toc || job->toc_count == 0) return NULL;
    for (int i = 0; i < job->toc_count; i++) {
        if (strcmp(job->toc[i].href, zip_href) == 0) return job->toc[i].title;
    }
    for (int i = 0; i < job->toc_count; i++) {
        if (str_iequals(job->toc[i].href, zip_href)) return job->toc[i].title;
    }
    return NULL;
}

/*
 * Rewrites an extracted XHTML spine document into clean, richly-marked UTF-8 text *in place*
 * so no second chapter-sized buffer is ever allocated (strictly preserves `w <= r`):
 *   - Skips optional UTF-8 BOM, HTML comments, and `<head>/<style>/<script>/<title>` blocks.
 *   - Captures the first `<h1>`–`<h3>` text into `out_title` (fallback if TOC has no entry)
 *     and wraps headings in `*...*` for centered bold chapter rendering.
 *   - Emits `* * *` scene breaks for `<hr>`, `> ` prefixes for `<blockquote>` paragraphs,
 *     and `• ` prefixes for `<li>` items.
 *   - Preserves inline `<em>`/`<i>` (`\x02`..`\x03`) and `<strong>`/`<b>` (`\x04`..`\x05`),
 *     auto-closing open spans at paragraph boundaries so malformed markup never bleeds.
 * Returns the compacted byte length.
 */
static size_t strip_xhtml_in_place(char* xhtml, size_t len, char* out_title, size_t title_max) {
    size_t r = 0, w = 0, title_len = 0;
    bool in_ignored_block = false;
    bool in_heading_block = false;
    bool heading_has_text = false;
    bool capture_title = false;
    bool last_was_space = true;
    int consecutive_newlines = 2;

    int blockquote_depth = 0;
    bool pending_bq_prefix = false;
    bool pending_li_prefix = false;

    int italic_depth = 0;
    int bold_depth = 0;
    bool emitted_italic = false;
    bool emitted_bold = false;

    out_title[0] = '\0';

    if (len >= 3 && (unsigned char)xhtml[0] == 0xEF &&
        (unsigned char)xhtml[1] == 0xBB && (unsigned char)xhtml[2] == 0xBF) {
        r = 3;
    }

    while (r < len) {
        if (xhtml[r] == '<') {
            if (r + 3 < len && xhtml[r+1] == '!' && xhtml[r+2] == '-' && xhtml[r+3] == '-') {
                r += 4;
                while (r + 2 < len && !(xhtml[r] == '-' && xhtml[r+1] == '-' && xhtml[r+2] == '>')) r++;
                r += 3;
                continue;
            }
            size_t tag_start = r + 1;
            while (r < len && xhtml[r] != '>') r++;
            size_t tag_len = (r > tag_start) ? (r - tag_start) : 0;
            size_t write_cap = (r < len) ? (r + 1) : len;

            if (tag_len > 0) {
                const char* t = &xhtml[tag_start];
                bool is_self_closing = (t[tag_len - 1] == '/');
                if (tag_name_is(t, tag_len, "head") || tag_name_is(t, tag_len, "style") ||
                    tag_name_is(t, tag_len, "script") || tag_name_is(t, tag_len, "title")) {
                    if (!is_self_closing) in_ignored_block = true;
                } else if (tag_name_is(t, tag_len, "/head") || tag_name_is(t, tag_len, "/style") ||
                           tag_name_is(t, tag_len, "/script") || tag_name_is(t, tag_len, "/title")) {
                    in_ignored_block = false;
                } else if (!in_ignored_block) {
                    if (tag_len >= 2 && (t[0] == 'h' || t[0] == 'H') && (t[1] >= '1' && t[1] <= '3') &&
                        (tag_len == 2 || t[2] == ' ' || t[2] == '\t' || t[2] == '\r' || t[2] == '\n' || t[2] == '/')) {
                        if (!is_self_closing) {
                            if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                            if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                            if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                                xhtml[w++] = '\n'; xhtml[w++] = '\n';
                                consecutive_newlines = 2; last_was_space = true;
                            }
                            in_heading_block = true;
                            heading_has_text = false;
                            capture_title = (out_title[0] == '\0');
                        }
                    } else if (tag_len >= 3 && t[0] == '/' && (t[1] == 'h' || t[1] == 'H') && (t[2] >= '1' && t[2] <= '3')) {
                        if (in_heading_block && heading_has_text) {
                            while (w > 0 && xhtml[w - 1] == ' ') w--;
                            if (w + 1 <= write_cap) xhtml[w++] = '*';
                        }
                        in_heading_block = false;
                        heading_has_text = false;
                        capture_title = false;
                        if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                            xhtml[w++] = '\n'; xhtml[w++] = '\n';
                            consecutive_newlines = 2; last_was_space = true;
                        }
                    } else if (tag_name_is(t, tag_len, "hr")) {
                        if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                        if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                        if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                            xhtml[w++] = '\n'; xhtml[w++] = '\n';
                        }
                        if (w + 7 <= write_cap) {
                            memcpy(&xhtml[w], "* * *\n\n", 7);
                            w += 7;
                        } else if (w + 5 <= write_cap) {
                            memcpy(&xhtml[w], "---\n\n", 5);
                            w += 5;
                        }
                        consecutive_newlines = 2;
                        last_was_space = true;
                    } else if (tag_name_is(t, tag_len, "blockquote")) {
                        if (!is_self_closing) {
                            if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                            if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                            if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                                xhtml[w++] = '\n'; xhtml[w++] = '\n';
                                consecutive_newlines = 2; last_was_space = true;
                            }
                            blockquote_depth++;
                            pending_bq_prefix = true;
                        }
                    } else if (tag_name_is(t, tag_len, "/blockquote")) {
                        if (blockquote_depth > 0) blockquote_depth--;
                        if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                        if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                        if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                            xhtml[w++] = '\n'; xhtml[w++] = '\n';
                            consecutive_newlines = 2; last_was_space = true;
                        }
                        pending_bq_prefix = (blockquote_depth > 0);
                    } else if (tag_name_is(t, tag_len, "li")) {
                        if (!is_self_closing) {
                            if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                            if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                            if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                                xhtml[w++] = '\n'; xhtml[w++] = '\n';
                                consecutive_newlines = 2; last_was_space = true;
                            }
                            pending_li_prefix = true;
                        }
                    } else if (tag_name_is(t, tag_len, "/li")) {
                        pending_li_prefix = false;
                        if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                        if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                        if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                            xhtml[w++] = '\n'; xhtml[w++] = '\n';
                            consecutive_newlines = 2; last_was_space = true;
                        }
                    } else if (tag_name_is(t, tag_len, "/p") || tag_name_is(t, tag_len, "/div") ||
                               tag_name_is(t, tag_len, "br")) {
                        if (emitted_italic && w + 1 <= write_cap) { xhtml[w++] = 0x03; emitted_italic = false; }
                        if (emitted_bold && w + 1 <= write_cap) { xhtml[w++] = 0x05; emitted_bold = false; }
                        if (consecutive_newlines < 2 && w > 0 && w + 2 <= write_cap) {
                            xhtml[w++] = '\n'; xhtml[w++] = '\n';
                            consecutive_newlines = 2; last_was_space = true;
                        }
                        if (blockquote_depth > 0) pending_bq_prefix = true;
                    } else if (tag_name_is(t, tag_len, "em") || tag_name_is(t, tag_len, "i")) {
                        if (!is_self_closing) italic_depth++;
                    } else if (tag_name_is(t, tag_len, "/em") || tag_name_is(t, tag_len, "/i")) {
                        if (italic_depth > 0) italic_depth--;
                        if (italic_depth == 0 && emitted_italic && w + 1 <= write_cap) {
                            xhtml[w++] = 0x03;
                            emitted_italic = false;
                        }
                    } else if (tag_name_is(t, tag_len, "strong") || tag_name_is(t, tag_len, "b")) {
                        if (!is_self_closing) bold_depth++;
                    } else if (tag_name_is(t, tag_len, "/strong") || tag_name_is(t, tag_len, "/b")) {
                        if (bold_depth > 0) bold_depth--;
                        if (bold_depth == 0 && emitted_bold && w + 1 <= write_cap) {
                            xhtml[w++] = 0x05;
                            emitted_bold = false;
                        }
                    }
                }
            }
            if (r < len && xhtml[r] == '>') r++;
            continue;
        }

        if (in_ignored_block) { r++; continue; }

        char out_seq[4] = {0};
        int seq_len = 0;
        if (xhtml[r] == '&') {
            size_t consumed = 1;
            seq_len = decode_html_entity(&xhtml[r], len - r, out_seq, &consumed);
            r += consumed;
            if (seq_len == 0) continue;
        } else {
            out_seq[0] = xhtml[r++];
            seq_len = 1;
        }

        /* Never allow raw control bytes 0x01..0x06 in source text to forge inline style markers */
        if (seq_len == 1 && (unsigned char)out_seq[0] >= 1 && (unsigned char)out_seq[0] <= 6) {
            continue;
        }

        if (seq_len == 1 && (out_seq[0] == ' ' || out_seq[0] == '\t' || out_seq[0] == '\r' || out_seq[0] == '\n')) {
            if (!last_was_space) {
                if (w < r) xhtml[w++] = ' ';
                last_was_space = true;
                if (capture_title && title_len + 1 < title_max) {
                    out_title[title_len++] = ' ';
                    out_title[title_len] = '\0';
                }
            }
        } else {
            if (in_heading_block) {
                if (!heading_has_text) {
                    if (w + 1 <= r) xhtml[w++] = '*';
                    heading_has_text = true;
                }
            } else {
                if ((pending_bq_prefix || (blockquote_depth > 0 && consecutive_newlines >= 2)) && w + 2 <= r) {
                    xhtml[w++] = '>';
                    xhtml[w++] = ' ';
                    pending_bq_prefix = false;
                    consecutive_newlines = 0;
                } else if (pending_li_prefix && w + 4 <= r) {
                    xhtml[w++] = (char)0xE2;
                    xhtml[w++] = (char)0x80;
                    xhtml[w++] = (char)0xA2;
                    xhtml[w++] = ' ';
                    pending_li_prefix = false;
                    consecutive_newlines = 0;
                }

                if (italic_depth > 0 && !emitted_italic && w + 1 <= r) {
                    xhtml[w++] = 0x02;
                    emitted_italic = true;
                } else if (italic_depth == 0 && emitted_italic && w + 1 <= r) {
                    xhtml[w++] = 0x03;
                    emitted_italic = false;
                }
                if (bold_depth > 0 && !emitted_bold && w + 1 <= r) {
                    xhtml[w++] = 0x04;
                    emitted_bold = true;
                } else if (bold_depth == 0 && emitted_bold && w + 1 <= r) {
                    xhtml[w++] = 0x05;
                    emitted_bold = false;
                }
            }

            bool can_append_title = capture_title && (title_len + (size_t)seq_len < title_max);
            for (int i = 0; i < seq_len; i++) {
                if (w < r) xhtml[w++] = out_seq[i];
                if (can_append_title) {
                    out_title[title_len++] = out_seq[i];
                }
            }
            if (can_append_title) {
                out_title[title_len] = '\0';
            }
            last_was_space = false;
            consecutive_newlines = 0;
        }
    }

    if (emitted_italic && w < len) xhtml[w++] = 0x03;
    if (emitted_bold && w < len) xhtml[w++] = 0x05;

    while (title_len > 0 && out_title[title_len - 1] == ' ') out_title[--title_len] = '\0';
    return w;
}

/**
 * Starts an asynchronous EPUB -> PDB indexing job. Parses `META-INF/container.xml`
 * (with a central-directory `.opf` fallback), builds the spine list, and opens the
 * temporary plain-text staging file.
 *
 * Lua signature: local ok, totalChaptersOrErr = folio_c.beginEpubIndex(epubPath, outPdbPath)
 */
static int l_begin_epub_index(lua_State* L) {
    (void)L;
    cleanup_active_job();

    const char* epub_path = pd->lua->getArgString(1);
    const char* out_pdb_path = pd->lua->getArgString(2);
    if (!epub_path || !out_pdb_path) {
        pd->lua->pushBool(0);
        pd->lua->pushString("Invalid arguments");
        return 2;
    }

    active_job = (EpubJob*)pd_calloc(1, sizeof(EpubJob));
    if (!active_job) {
        pd->lua->pushBool(0);
        pd->lua->pushString("Out of memory");
        return 2;
    }

    buf_append_str(active_job->out_pdb_path, 0, MAX_PATH_LEN, out_pdb_path);
    size_t tpos = buf_append_str(active_job->temp_txt_path, 0, MAX_PATH_LEN, out_pdb_path);
    buf_append_str(active_job->temp_txt_path, tpos, MAX_PATH_LEN, ".tmp");

    active_job->epub_file = pd->file->open(epub_path, kFileRead | kFileReadData);
    if (!active_job->epub_file) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Could not open .epub file");
        return 2;
    }

    pd->file->seek(active_job->epub_file, 0, SEEK_END);
    int epub_size = pd->file->tell(active_job->epub_file);
    pd->file->seek(active_job->epub_file, 0, SEEK_SET);

    if (epub_size <= 0) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Empty .epub file");
        return 2;
    }

    mz_zip_zero_struct(&active_job->zip);
    active_job->zip.m_pAlloc = miniz_alloc_cb;
    active_job->zip.m_pFree = miniz_free_cb;
    active_job->zip.m_pRealloc = miniz_realloc_cb;
    active_job->zip.m_pRead = miniz_pd_read_cb;
    active_job->zip.m_pIO_opaque = active_job->epub_file;

    if (!mz_zip_reader_init(&active_job->zip, (mz_uint64)epub_size, 0)) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Invalid ZIP/EPUB archive");
        return 2;
    }
    active_job->zip_initialised = true;

    char raw_opf_path[MAX_PATH_LEN] = {0};
    char* container_xml = extract_zip_file_str(&active_job->zip, "META-INF/container.xml", NULL);
    if (container_xml) {
        const char* rf = container_xml;
        while ((rf = str_ifind(rf, "rootfile")) != NULL) {
            bool is_open_tag = (rf > container_xml && (rf[-1] == '<' || rf[-1] == ':'));
            char next_c = rf[8];
            /* Skip <rootfiles> wrapper; only match <rootfile ...> tags */
            if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n')) {
                const char* rf_end = strchr(rf, '>');
                if (!rf_end) break;
                if (extract_xml_attr(rf, rf_end, "full-path", raw_opf_path, sizeof(raw_opf_path)) &&
                    raw_opf_path[0] != '\0') {
                    break;
                }
                rf = rf_end + 1;
            } else {
                rf += 8;
            }
        }
        pd_free(container_xml);
    }

    /* Fallback: scan ZIP central directory for the first .opf package file */
    if (raw_opf_path[0] == '\0') {
        mz_uint num_files = mz_zip_reader_get_num_files(&active_job->zip);
        for (mz_uint i = 0; i < num_files; i++) {
            char fname[MAX_PATH_LEN] = {0};
            mz_zip_reader_get_filename(&active_job->zip, i, fname, sizeof(fname));
            if (str_iends_with(fname, ".opf")) {
                buf_append_str(raw_opf_path, 0, sizeof(raw_opf_path), fname);
                break;
            }
        }
    }

    if (raw_opf_path[0] == '\0') {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Could not locate OPF package path");
        return 2;
    }

    char opf_path[MAX_PATH_LEN] = {0};
    build_normalized_zip_path("", raw_opf_path, opf_path, sizeof(opf_path));
    const char* last_slash = strrchr(opf_path, '/');
    if (last_slash) {
        size_t dir_len = (size_t)(last_slash - opf_path + 1);
        if (dir_len < MAX_PATH_LEN) {
            memcpy(active_job->opf_dir, opf_path, dir_len);
            active_job->opf_dir[dir_len] = '\0';
        }
    }

    char* opf_xml = extract_zip_file_str(&active_job->zip, opf_path, NULL);
    if (!opf_xml) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Could not read OPF file");
        return 2;
    }

    bool spine_ok = parse_opf_spine(active_job, opf_xml);
    pd_free(opf_xml);

    if (!spine_ok) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("No readable spine chapters found");
        return 2;
    }

    parse_epub_toc(active_job);

    active_job->temp_txt_file = pd->file->open(active_job->temp_txt_path, kFileWrite);
    if (!active_job->temp_txt_file) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Could not open temp file");
        return 2;
    }

    active_job->current_spine_idx = 0;
    active_job->chapter_count = 0;
    active_job->total_bytes_written = 1;

    pd->lua->pushBool(1);
    pd->lua->pushInt(active_job->spine_count);
    return 2;
}

/**
 * Advances the active EPUB indexing job by one spine chapter per call. Once all
 * spine items are written to `<out>.tmp`, the final call writes the JSON chapter
 * header + `\n---PDB---\n` + streamed `.tmp` body into `out_pdb_path` and cleans up.
 *
 * Lua signature: local done, currentChapter, totalChapters = folio_c.stepEpubIndex()
 */
static int l_step_epub_index(lua_State* L) {
    (void)L;
    if (!active_job) {
        pd->lua->pushBool(1);
        pd->lua->pushInt(0);
        pd->lua->pushInt(0);
        return 3;
    }

    if (active_job->current_spine_idx < active_job->spine_count) {
        const char* zip_href = active_job->spine[active_job->current_spine_idx].href;
        size_t raw_len = 0;
        char* raw_xhtml = extract_zip_file_str(&active_job->zip, zip_href, &raw_len);

        if (raw_xhtml && raw_len > 0) {
            char detected_title[MAX_TITLE_LEN] = {0};
            size_t clean_len = strip_xhtml_in_place(raw_xhtml, raw_len, detected_title, sizeof(detected_title));
            if (clean_len > 0) {
                int chap_idx = active_job->chapter_count;
                if (chap_idx < MAX_SPINE_ITEMS) {
                    const char* toc_title = lookup_toc_title(active_job, zip_href);
                    if (toc_title && toc_title[0] != '\0') {
                        buf_append_str(active_job->chapters[chap_idx].title, 0, MAX_TITLE_LEN, toc_title);
                    } else if (detected_title[0] != '\0') {
                        buf_append_str(active_job->chapters[chap_idx].title, 0, MAX_TITLE_LEN, detected_title);
                    } else {
                        size_t spos = buf_append_str(active_job->chapters[chap_idx].title, 0, MAX_TITLE_LEN, "Section ");
                        buf_append_uint(active_job->chapters[chap_idx].title, spos, MAX_TITLE_LEN, (uint32_t)(chap_idx + 1));
                    }
                    active_job->chapters[chap_idx].byte_index = active_job->total_bytes_written;
                    active_job->chapter_count++;
                }

                pd->file->write(active_job->temp_txt_file, raw_xhtml, (unsigned int)clean_len);
                pd->file->write(active_job->temp_txt_file, "\n\n", 2);
                active_job->total_bytes_written += (uint32_t)(clean_len + 2);
            }
            pd_free(raw_xhtml);
        }

        active_job->current_spine_idx++;
        pd->lua->pushBool(0);
        pd->lua->pushInt(active_job->current_spine_idx);
        pd->lua->pushInt(active_job->spine_count);
        return 3;
    }

    pd->file->close(active_job->temp_txt_file);
    active_job->temp_txt_file = NULL;
    mz_zip_reader_end(&active_job->zip);
    active_job->zip_initialised = false;
    pd->file->close(active_job->epub_file);
    active_job->epub_file = NULL;

    SDFile* out_pdb = pd->file->open(active_job->out_pdb_path, kFileWrite);
    SDFile* in_tmp  = pd->file->open(active_job->temp_txt_path, kFileReadData);

    if (out_pdb && in_tmp) {
        const char* header_start = "{\"v\":2,\"chapters\":[";
        pd->file->write(out_pdb, header_start, (unsigned int)strlen(header_start));

        char entry_buf[192];
        for (int i = 0; i < active_job->chapter_count; i++) {
            for (char* c = active_job->chapters[i].title; *c; c++) {
                if (*c == '"' || *c == '\\' || (unsigned char)*c < 32) *c = ' ';
            }
            size_t n = 0;
            if (i > 0) n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",");
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), "{\"title\":\"");
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), active_job->chapters[i].title);
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), "\",\"index\":");
            n = buf_append_uint(entry_buf, n, sizeof(entry_buf), active_job->chapters[i].byte_index);
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), "}");
            if (n > 0) pd->file->write(out_pdb, entry_buf, (unsigned int)n);
        }

        const char* header_end = "]}\n---PDB---\n";
        pd->file->write(out_pdb, header_end, (unsigned int)strlen(header_end));

        size_t copy_buf_size = 16 * 1024;
        char* copy_buf = (char*)pd_malloc(copy_buf_size);
        if (copy_buf) {
            int bytes_read = 0;
            while ((bytes_read = pd->file->read(in_tmp, copy_buf, (unsigned int)copy_buf_size)) > 0) {
                pd->file->write(out_pdb, copy_buf, (unsigned int)bytes_read);
            }
            pd_free(copy_buf);
        }
    }

    if (in_tmp)  pd->file->close(in_tmp);
    if (out_pdb) pd->file->close(out_pdb);
    pd->file->unlink(active_job->temp_txt_path, 0);

    int total = active_job->spine_count;
    cleanup_active_job();

    pd->lua->pushBool(1);
    pd->lua->pushInt(total);
    pd->lua->pushInt(total);
    return 3;
}

/* ==========================================================================
 * 5. PLAYDATE C ENTRY POINT
 * ==========================================================================
 * Playdate loads this shared library / device ELF and invokes `eventHandler`
 * across the app lifecycle:
 *   - `kEventInit`      : cache `PlaydateAPI*` pointer.
 *   - `kEventInitLua`   : register `folio_c.*` functions into the Lua VM.
 *   - `kEventTerminate` : close any open XTC stream or partial EPUB job.
 */
#ifdef _WINDLL
__declspec(dllexport)
#endif
int eventHandler(PlaydateAPI* playdate, PDSystemEvent event, uint32_t arg) {
    (void)arg;
    if (event == kEventInit) {
        pd = playdate;
    } else if (event == kEventInitLua) {
        pd = playdate;
        const char* err = NULL;
        if (!pd->lua->addFunction(l_begin_epub_index, "folio_c.beginEpubIndex", &err) && err) {
            pd->system->logToConsole("folio_c.beginEpubIndex failed: %s", err);
        }
        if (!pd->lua->addFunction(l_step_epub_index, "folio_c.stepEpubIndex", &err) && err) {
            pd->system->logToConsole("folio_c.stepEpubIndex failed: %s", err);
        }
        if (!pd->lua->addFunction(l_open_xtc, "folio_c.openXtc", &err) && err) {
            pd->system->logToConsole("folio_c.openXtc failed: %s", err);
        }
        if (!pd->lua->addFunction(l_read_xtc_page, "folio_c.readXtcPage", &err) && err) {
            pd->system->logToConsole("folio_c.readXtcPage failed: %s", err);
        }
        if (!pd->lua->addFunction(l_close_xtc, "folio_c.closeXtc", &err) && err) {
            pd->system->logToConsole("folio_c.closeXtc failed: %s", err);
        }
    } else if (event == kEventTerminate) {
        cleanup_active_job();
        cleanup_active_xtc();
    }
    return 0;
}
