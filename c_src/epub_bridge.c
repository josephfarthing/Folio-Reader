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

/* Safety caps for small XML control files and dynamic indexing tables.
 * Chapter XHTML itself is streamed in 16 KB chunks with no single-file size limit. */
#define MAX_META_XML_BYTES       (2 * 1024 * 1024)
#define MAX_MANIFEST_ITEMS       2048
#define MAX_SPINE_ITEMS          1024
#define MAX_TOC_ITEMS            1024
#define MAX_CHAPTER_ENTRIES      1024
#define MAX_FOOTNOTE_REFS        1024
#define MAX_NOTE_TARGETS         128
#define MAX_NOTE_MARK_LEN        16
#define MAX_NOTE_FRAG_LEN        64
#define MAX_NOTE_TEXT_LEN        1024
#define MAX_NOTE_ARENA_BYTES     (192 * 1024)
#define MAX_PATH_LEN             256
#define MAX_FRAGMENT_LEN         96
#define MAX_TITLE_LEN            96
#define XHTML_STREAM_IN_BUF      16384
#define XHTML_STREAM_OUT_BUF     16384
#define XHTML_STEP_BUDGET_BYTES  (256 * 1024)
#define XHTML_TAG_BUF_MAX        2048
#define FINAL_COPY_IO_BUF        16384
#define FINAL_COPY_CHUNK_BYTES   (256 * 1024)
#define MAX_BOOK_IMAGES          48
#define MAX_IMAGE_SRC_BYTES      (384 * 1024)
#define MAX_IMAGE_SRC_PIXELS     640000
#define MAX_IMAGE_SRC_DIM        1400
#define MAX_IMAGE_OUT_W          348
#define MAX_IMAGE_OUT_H          184
#define MAX_SHADED_IMAGE_PX      28000
#define MAX_IMAGE_RAW_1BIT_BYTES (((MAX_IMAGE_OUT_W + 7) / 8) * MAX_IMAGE_OUT_H)
#define MAX_IMAGE_ARENA_BYTES    (256 * 1024)
#define COVER_OUT_W              80
#define COVER_OUT_H              114
#define MAX_COVER_SRC_BYTES      (2 * 1024 * 1024)
#define MAX_COVER_SRC_DIM        3000
#define MAX_COVER_SRC_PX_420     3200000
#define MAX_COVER_SRC_PX_STD     2000000
#define MAX_COVER_SRC_PX_PROG    1400000
#define MAX_COVER_SRC_PX_ALPHA   1600000
#define MAX_COVER_SRC_PIXELS     MAX_COVER_SRC_PX_420
#define EPUB_PDB_VERSION         5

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

static void* pd_realloc(void* ptr, size_t size) {
    if (size == 0) {
        pd_free(ptr);
        return NULL;
    }
    return pd->system->realloc(ptr, size);
}

#if defined(__GNUC__) || defined(__clang__)
#define FOLIO_NOINLINE __attribute__((noinline))
#else
#define FOLIO_NOINLINE
#endif

#define STB_IMAGE_IMPLEMENTATION
#define STB_IMAGE_STATIC
#define STBI_NO_STDIO
#define STBI_NO_HDR
#define STBI_NO_LINEAR
#define STBI_NO_THREAD_LOCALS
#define STBI_NO_SIMD
#define STBI_NO_FAILURE_STRINGS
#define STBI_ASSERT(x)         ((void)0)
#define STBI_ONLY_JPEG
#define STBI_ONLY_PNG
#define STBI_ONLY_GIF
#define STBI_ONLY_BMP
#define STBI_MALLOC(sz)        pd_malloc(sz)
#define STBI_REALLOC(p, newsz) pd_realloc(p, newsz)
#define STBI_FREE(p)           pd_free(p)
#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wunused-function"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wsign-compare"
#pragma GCC diagnostic ignored "-Wimplicit-fallthrough"
#pragma GCC diagnostic ignored "-Wunused-value"
#endif
#include "stb_image.h"
#if defined(__GNUC__) || defined(__clang__)
#pragma GCC diagnostic pop
#endif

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
 * 1B. BASE64 + PDB v5 1-BIT INLINE IMAGE BLITTER (`folio_c.blitPdbImage`)
 * ========================================================================== */
static size_t base64_encode_buf(const uint8_t* src, size_t src_len, char* dst, size_t dst_cap) {
    static const char B64_ENC[65] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t needed = ((src_len + 2) / 3) * 4;
    if (needed + 1 > dst_cap) return 0;
    size_t di = 0;
    for (size_t si = 0; si < src_len; si += 3) {
        uint32_t v = ((uint32_t)src[si]) << 16;
        if (si + 1 < src_len) v |= ((uint32_t)src[si + 1]) << 8;
        if (si + 2 < src_len) v |= (uint32_t)src[si + 2];
        dst[di++] = B64_ENC[(v >> 18) & 0x3F];
        dst[di++] = B64_ENC[(v >> 12) & 0x3F];
        dst[di++] = (si + 1 < src_len) ? B64_ENC[(v >> 6) & 0x3F] : '=';
        dst[di++] = (si + 2 < src_len) ? B64_ENC[v & 0x3F] : '=';
    }
    dst[di] = '\0';
    return di;
}

static int b64_val(unsigned char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return (c - 'a') + 26;
    if (c >= '0' && c <= '9') return (c - '0') + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static size_t base64_decode_buf(const char* src, size_t src_len, uint8_t* dst, size_t dst_cap) {
    size_t di = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (size_t i = 0; i < src_len; i++) {
        unsigned char c = (unsigned char)src[i];
        if (c == '=') break;
        int v = b64_val(c);
        if (v < 0) continue;
        acc = (acc << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            if (di >= dst_cap) return 0;
            dst[di++] = (uint8_t)((acc >> bits) & 0xFF);
        }
    }
    return di;
}

/* Decodes a base64(zlib(1-bit MSB)) inline PDB image and blits it straight into a
 * Playdate `LCDBitmap*` at `(dstX, dstY)` with bounds clipping.
 * Lua signature: local ok = folio_c.blitPdbImage(b64Str, w, h, targetBitmap, dstX, dstY) */
static int l_blit_pdb_image(lua_State* L) {
    (void)L;
    if (pd->lua->getArgCount() < 6 || pd->lua->argIsNil(1) || pd->lua->argIsNil(4)) {
        pd->lua->pushBool(0);
        return 1;
    }
    const char* b64_str = pd->lua->getArgString(1);
    int img_w = pd->lua->getArgInt(2);
    int img_h = pd->lua->getArgInt(3);
    LCDBitmap* bitmap = pd->lua->getBitmap(4);
    int dst_x = pd->lua->getArgInt(5);
    int dst_y = pd->lua->getArgInt(6);

    if (!b64_str || !bitmap || img_w <= 0 || img_h <= 0 ||
        img_w > 400 || img_h > 240) {
        pd->lua->pushBool(0);
        return 1;
    }

    size_t b64_len = strlen(b64_str);
    if (b64_len == 0 || b64_len > 65536) {
        pd->lua->pushBool(0);
        return 1;
    }

    int src_row_bytes = (img_w + 7) / 8;
    size_t raw_cap = (size_t)src_row_bytes * (size_t)img_h;
    size_t comp_cap = (b64_len * 3) / 4 + 4;

    uint8_t* comp_buf = (uint8_t*)pd_malloc(comp_cap);
    uint8_t* raw_buf = (uint8_t*)pd_malloc(raw_cap);
    if (!comp_buf || !raw_buf) {
        pd_free(comp_buf);
        pd_free(raw_buf);
        pd->lua->pushBool(0);
        return 1;
    }

    size_t comp_len = base64_decode_buf(b64_str, b64_len, comp_buf, comp_cap);
    if (comp_len == 0) {
        pd_free(comp_buf);
        pd_free(raw_buf);
        pd->lua->pushBool(0);
        return 1;
    }

    mz_stream zst;
    memset(&zst, 0, sizeof(zst));
    zst.zalloc = miniz_alloc_cb;
    zst.zfree = miniz_free_cb;
    zst.next_in = comp_buf;
    zst.avail_in = (unsigned int)comp_len;
    zst.next_out = raw_buf;
    zst.avail_out = (unsigned int)raw_cap;

    int status = mz_inflateInit(&zst);
    if (status == MZ_OK) {
        status = mz_inflate(&zst, MZ_FINISH);
        mz_inflateEnd(&zst);
    }
    mz_ulong decoded_len = zst.total_out;
    pd_free(comp_buf);

    if (status != MZ_STREAM_END || decoded_len < raw_cap) {
        pd_free(raw_buf);
        pd->lua->pushBool(0);
        return 1;
    }

    int bw = 0, bh = 0, rowbytes = 0;
    uint8_t* mask = NULL;
    uint8_t* data = NULL;
    pd->graphics->getBitmapData(bitmap, &bw, &bh, &rowbytes, &mask, &data);
    if (!data || bw <= 0 || bh <= 0 || rowbytes <= 0) {
        pd_free(raw_buf);
        pd->lua->pushBool(0);
        return 1;
    }

    int y0 = (dst_y < 0) ? -dst_y : 0;
    int y1 = (dst_y + img_h > bh) ? (bh - dst_y) : img_h;
    int x0 = (dst_x < 0) ? -dst_x : 0;
    int x1 = (dst_x + img_w > bw) ? (bw - dst_x) : img_w;

    for (int sy = y0; sy < y1; sy++) {
        const uint8_t* src_row = raw_buf + (size_t)sy * (size_t)src_row_bytes;
        uint8_t* dst_row = data + (size_t)(dst_y + sy) * (size_t)rowbytes;
        for (int sx = x0; sx < x1; sx++) {
            uint8_t is_white = (src_row[sx >> 3] >> (7 - (sx & 7))) & 1;
            int dx = dst_x + sx;
            uint8_t dbit = (uint8_t)(0x80u >> (dx & 7));
            if (is_white) {
                dst_row[dx >> 3] |= dbit;
            } else {
                dst_row[dx >> 3] &= (uint8_t)(~dbit);
            }
        }
    }

    pd_free(raw_buf);
    pd->lua->pushBool(1);
    return 1;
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
 * State machine driven one spine document per frame by Lua (`SCENE_INDEXING`):
 *   1. `beginEpubIndex`: opens ZIP, rejects DRM-encrypted EPUBs cleanly, parses
 *      `META-INF/container.xml` -> `.opf` (filtering manifest to readable/TOC
 *      entries) + EPUB3 `nav.xhtml` / EPUB2 `toc.ncx` with `#fragment` anchors,
 *      and opens `<out_pdb_path>.tmp` for plain-text output.
 *   2. `stepEpubIndex` (spine pass): streams 1 XHTML spine document through a
 *      fixed 16 KB in / 16 KB out parser (`mz_zip_reader_extract_iter_*`),
 *      resolving any `#fragment` TOC anchors to exact UTF-8 byte offsets with no
 *      single-chapter memory ceiling.
 *   3. `stepEpubIndex` (finalizing pass): writes the JSON chapter header +
 *      `\n---PDB---\n` sentinel to `out_pdb_path`, copies `.tmp` in bounded
 *      256 KB chunks per frame so huge books never trip the 10s OS watchdog,
 *      and unlinks `.tmp` on completion.
 */
typedef struct {
    char href[MAX_PATH_LEN];
} SpineItem;

typedef struct {
    char href[MAX_PATH_LEN];
    char fragment[MAX_FRAGMENT_LEN];
    char title[MAX_TITLE_LEN];
    bool matched;
} TocEntry;

typedef struct {
    char     title[MAX_TITLE_LEN];
    uint32_t byte_index;
} ChapterEntry;

typedef struct {
    char href[MAX_PATH_LEN];
} NoteTargetFile;

typedef struct {
    uint32_t pos;                       /* 1-based UTF-8 byte offset in PDB text body */
    uint32_t text_off;                  /* Offset in EpubJob.note_arena */
    uint16_t text_len;                  /* Resolved byte length (0 = unresolved/skipped) */
    int16_t  target_file_idx;           /* Index into EpubJob.note_targets */
    int16_t  src_spine_idx;             /* Spine index where reference appeared */
    char     mark[MAX_NOTE_MARK_LEN];   /* Display marker ("*", "1", "†", etc.) */
    char     target_frag[MAX_NOTE_FRAG_LEN];
    char     src_id[MAX_NOTE_FRAG_LEN]; /* Reference element id for back-link filtering */
} FootnoteRef;

typedef enum {
    XS_TEXT = 0,
    XS_TAG,
    XS_TAG_SQUOTE,
    XS_TAG_DQUOTE,
    XS_COMMENT,
    XS_COMMENT_END1,
    XS_COMMENT_END2,
    XS_ENTITY
} XhtmlStreamMode;

typedef struct {
    char            in_buf[XHTML_STREAM_IN_BUF];
    char            out_buf[XHTML_STREAM_OUT_BUF];
    size_t          out_len;
    char            tag_buf[XHTML_TAG_BUF_MAX];
    size_t          tag_len;
    bool            tag_overflow;
    char            ent_buf[16];
    size_t          ent_len;
    XhtmlStreamMode mode;
    uint8_t         bom_pos;
    bool            in_ignored_block;
    bool            in_heading_block;
    bool            heading_has_text;
    bool            capture_title;
    bool            last_was_space;
    int             consecutive_newlines;
    int             blockquote_depth;
    bool            pending_bq_prefix;
    bool            pending_li_prefix;
    int             italic_depth;
    int             bold_depth;
    bool            emitted_italic;
    bool            emitted_bold;
    int             sup_depth;
    int             nav_depth;
    int             note_def_depth;     /* >0 when inside a block already targeted by a footnote ref */
    bool            in_link;
    bool            link_is_noteref;
    bool            link_is_backlink;
    bool            link_in_sup;
    uint32_t        link_pos;
    char            link_href[MAX_PATH_LEN];
    char            link_frag[MAX_NOTE_FRAG_LEN];
    char            link_src_id[MAX_NOTE_FRAG_LEN];
    char            sup_id[MAX_NOTE_FRAG_LEN];
    char            link_text[32];
    size_t          link_text_len;
    char            detected_title[MAX_TITLE_LEN];
    size_t          title_len;
    uint32_t        chapter_start_byte;
    uint32_t        bytes_emitted_this_spine;
    const char*     zip_href;
    bool            has_frag_tocs;
    int             first_chapter_idx_this_spine;
    int             first_note_idx_this_spine;
    int             matched_frag_chapters;
    bool            io_error;
} XhtmlStreamCtx;

typedef struct {
    char            in_buf[XHTML_STREAM_IN_BUF];
    char            tag_buf[XHTML_TAG_BUF_MAX];
    size_t          tag_len;
    bool            tag_overflow;
    char            ent_buf[16];
    size_t          ent_len;
    XhtmlStreamMode mode;
    uint8_t         bom_pos;
    bool            in_ignored_block;
    int             target_file_idx;
    int             open_block_depth;   /* Current block nesting depth in target document */
    int             leaf_block_depth;   /* Current leaf prose block depth (<p>, <li>, <dd>) */
    int             backlink_depth;     /* Non-zero while inside a back-link <a> inside a note */
    bool            capturing;
    bool            waiting_for_block;  /* True when id sat on an empty anchor before <p> */
    bool            capture_uses_leaf_depth; /* True when inline anchor sits inside <p>/<li>/<dd> */
    int             capture_end_depth;  /* Stop capturing when tracked depth drops below this */
    int             capture_note_idx;   /* First FootnoteRef index matching active target_frag */
    char            capture_frag[MAX_NOTE_FRAG_LEN];
    char            capture_buf[MAX_NOTE_TEXT_LEN + 4];
    size_t          capture_len;
    bool            capture_last_space;
    bool            capture_truncated;
} NoteResolveCtx;

typedef struct {
    char            href[MAX_PATH_LEN];
    uint16_t        w;
    uint16_t        h;
    uint32_t        b64_off;
    uint32_t        b64_len;
} BookImageEntry;

typedef struct {
    SDFile*         epub_file;
    SDFile*         temp_txt_file;
    bool            temp_txt_created;
    SDFile*         out_pdb_file;
    SDFile*         in_tmp_file;
    char*           copy_buf;
    bool            finalizing;
    bool            io_error;
    char            out_pdb_path[MAX_PATH_LEN];
    char            temp_txt_path[MAX_PATH_LEN];
    char            opf_dir[MAX_PATH_LEN];  /* Directory prefix of the OPF package (e.g. "OEBPS/") */
    char            nav_href[MAX_PATH_LEN]; /* EPUB3 nav XHTML ZIP path (if present) */
    char            ncx_href[MAX_PATH_LEN]; /* EPUB2 toc.ncx ZIP path (if present) */
    char            cover_href[MAX_PATH_LEN]; /* Normalized ZIP path to EPUB cover image (if present) */
    mz_zip_archive  zip;
    bool            zip_initialised;
    SpineItem*      spine;
    int             spine_count;
    int             spine_cap;
    int             current_spine_idx;
    TocEntry*       toc;                    /* Heap-allocated (href, fragment) -> chapter title table */
    int             toc_count;
    int             toc_cap;
    ChapterEntry*   chapters;
    int             chapter_count;
    int             chapter_cap;
    NoteTargetFile* note_targets;           /* Unique footnote target XHTML paths */
    int             note_target_count;
    int             note_target_cap;
    int             current_note_target_idx;
    FootnoteRef*    notes;                  /* Recorded footnote references in reading order */
    int             note_count;
    int             note_cap;
    char*           note_arena;             /* Compact UTF-8 arena holding resolved footnote bodies */
    size_t          note_arena_len;
    size_t          note_arena_cap;
    BookImageEntry* images;                 /* Referenced inline EPUB images in reading order */
    int             image_count;
    int             image_cap;
    int             current_image_idx;
    char*           image_arena;            /* Compact arena holding base64(zlib(1-bit)) image payloads */
    size_t          image_arena_len;
    size_t          image_arena_cap;
    bool            cover_processed;        /* True once cover thumbnail extraction has run (or skipped) */
    uint16_t        cover_w;
    uint16_t        cover_h;
    char*           cover_b64;              /* Base64(zlib(1-bit MSB)) cover thumbnail payload */
    size_t          cover_b64_len;
    XhtmlStreamCtx* stream_ctx;             /* Reusable ~34 KB streaming XHTML context */
    NoteResolveCtx* resolve_ctx;            /* Reusable ~20 KB streaming footnote resolver context */
    mz_zip_reader_extract_iter_state* active_iter; /* Open ZIP stream for multi-frame giant chapters */
    uint32_t        total_bytes_written;    /* 1-based offset into PDB text body (matches Lua string indices) */
    uint32_t        final_copied_bytes;     /* Bytes copied from temp file into final PDB during finalization */
    bool            skip_images;            /* When true, skip extracting inline EPUB images (crash-recovery / text-only mode) */
} EpubJob;

static EpubJob* active_job = NULL;

static void* pd_grow_array(void* ptr, int* cap_ptr, int max_cap, size_t elem_size) {
    int cur_cap = *cap_ptr;
    if (cur_cap >= max_cap) return NULL;
    int new_cap = (cur_cap == 0) ? 64 : (cur_cap * 2);
    if (new_cap > max_cap) new_cap = max_cap;
    void* grown = pd->system->realloc(ptr, (size_t)new_cap * elem_size);
    if (!grown) return NULL;
    memset((uint8_t*)grown + (size_t)cur_cap * elem_size, 0, (size_t)(new_cap - cur_cap) * elem_size);
    *cap_ptr = new_cap;
    return grown;
}

static void cleanup_active_job(void) {
    if (!active_job) return;
    if (active_job->active_iter) {
        mz_zip_reader_extract_iter_free(active_job->active_iter);
        active_job->active_iter = NULL;
    }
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
    }
    if (active_job->in_tmp_file) {
        pd->file->close(active_job->in_tmp_file);
        active_job->in_tmp_file = NULL;
    }
    if (active_job->out_pdb_file) {
        pd->file->close(active_job->out_pdb_file);
        active_job->out_pdb_file = NULL;
    }
    if (active_job->temp_txt_created && active_job->temp_txt_path[0] != '\0') {
        pd->file->unlink(active_job->temp_txt_path, 0);
        active_job->temp_txt_created = false;
    }
    if (active_job->copy_buf) {
        pd_free(active_job->copy_buf);
        active_job->copy_buf = NULL;
    }
    if (active_job->stream_ctx) {
        pd_free(active_job->stream_ctx);
        active_job->stream_ctx = NULL;
    }
    if (active_job->resolve_ctx) {
        pd_free(active_job->resolve_ctx);
        active_job->resolve_ctx = NULL;
    }
    if (active_job->spine) {
        pd_free(active_job->spine);
        active_job->spine = NULL;
        active_job->spine_count = 0;
        active_job->spine_cap = 0;
    }
    if (active_job->toc) {
        pd_free(active_job->toc);
        active_job->toc = NULL;
        active_job->toc_count = 0;
        active_job->toc_cap = 0;
    }
    if (active_job->chapters) {
        pd_free(active_job->chapters);
        active_job->chapters = NULL;
        active_job->chapter_count = 0;
        active_job->chapter_cap = 0;
    }
    if (active_job->note_targets) {
        pd_free(active_job->note_targets);
        active_job->note_targets = NULL;
        active_job->note_target_count = 0;
        active_job->note_target_cap = 0;
    }
    if (active_job->notes) {
        pd_free(active_job->notes);
        active_job->notes = NULL;
        active_job->note_count = 0;
        active_job->note_cap = 0;
    }
    if (active_job->note_arena) {
        pd_free(active_job->note_arena);
        active_job->note_arena = NULL;
        active_job->note_arena_len = 0;
        active_job->note_arena_cap = 0;
    }
    if (active_job->images) {
        pd_free(active_job->images);
        active_job->images = NULL;
        active_job->image_count = 0;
        active_job->image_cap = 0;
    }
    if (active_job->image_arena) {
        pd_free(active_job->image_arena);
        active_job->image_arena = NULL;
        active_job->image_arena_len = 0;
        active_job->image_arena_cap = 0;
    }
    if (active_job->cover_b64) {
        pd_free(active_job->cover_b64);
        active_job->cover_b64 = NULL;
        active_job->cover_b64_len = 0;
    }
    pd_free(active_job);
    active_job = NULL;
}

/* Extracts a single XML attribute value (`attr="val"` or `attr='val'`) within `[tag_start, tag_end)`.
 * Preceding boundary accepts whitespace or `:` to support namespaced attributes (e.g. `opf:href`, `xml:id`). */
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

/* Extracts a small metadata/control ZIP member (container.xml, .opf, nav.xhtml,
 * toc.ncx, encryption.xml) into a NUL-terminated heap buffer (caller owns and must `pd_free`).
 * Chapter XHTML documents are NOT extracted via this helper; they use streaming extraction. */
static char* extract_zip_file_str(mz_zip_archive* zip, const char* zip_path, size_t* out_size) {
    int file_idx = mz_zip_reader_locate_file(zip, zip_path, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (file_idx < 0) file_idx = mz_zip_reader_locate_file(zip, zip_path, NULL, 0);
    if (file_idx < 0) return NULL;

    mz_zip_archive_file_stat* stat = (mz_zip_archive_file_stat*)pd_malloc(sizeof(mz_zip_archive_file_stat));
    if (!stat) return NULL;
    if (!mz_zip_reader_file_stat(zip, (mz_uint)file_idx, stat) ||
        stat->m_uncomp_size == 0 || stat->m_uncomp_size > MAX_META_XML_BYTES) {
        pd_free(stat);
        return NULL;
    }

    size_t uncomp_size = (size_t)stat->m_uncomp_size;
    pd_free(stat);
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

/* Returns true if `META-INF/encryption.xml` encrypts book content (excluding
 * benign IDPF and Adobe embedded-font obfuscation blocks). */
static bool check_epub_drm(mz_zip_archive* zip) {
    char* enc_xml = extract_zip_file_str(zip, "META-INF/encryption.xml", NULL);
    if (!enc_xml) return false;

    bool has_drm = false;
    const char* p = enc_xml;
    while ((p = str_ifind(p, "EncryptedData")) != NULL) {
        bool is_open = (p > enc_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[13];
        if (!is_open || !(next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n' || next_c == '>')) {
            p += 13;
            continue;
        }
        const char* block_end = str_ifind(p + 13, "EncryptedData>");
        size_t block_len = block_end ? (size_t)(block_end - p) : strlen(p);

        /* Copy bounded view or scan within block_len for font obfuscation URIs */
        const char* idpf = str_ifind(p, "http://www.idpf.org/2008/embedding");
        const char* adobe = str_ifind(p, "http://ns.adobe.com/pdf/enc#RC");
        bool is_font_obfuscation =
            (idpf && (size_t)(idpf - p) < block_len) ||
            (adobe && (size_t)(adobe - p) < block_len);

        if (!is_font_obfuscation) {
            has_drm = true;
            break;
        }
        p = block_end ? (block_end + 14) : (p + 13);
    }

    pd_free(enc_xml);
    return has_drm;
}

/* Filters OPF `<manifest>` to readable XHTML/HTML/XML documents and TOC files,
 * ignoring images, CSS, fonts, audio, and video so heavily illustrated books
 * with thousands of media files never overflow the manifest table. */
static bool is_manifest_readable_or_toc(const char* media_val, const char* props_val, const char* href_val) {
    if (props_val[0] != '\0' && str_has_token(props_val, "nav")) return true;
    if (media_val[0] != '\0') {
        if (str_iequals(media_val, "application/xhtml+xml") ||
            str_iequals(media_val, "text/html") ||
            str_iequals(media_val, "application/x-dtbncx+xml") ||
            str_iequals(media_val, "application/xml") ||
            str_iequals(media_val, "text/xml") ||
            str_iequals(media_val, "application/oebps-page-map+xml")) {
            return true;
        }
        return false;
    }
    return str_iends_with(href_val, ".xhtml") ||
           str_iends_with(href_val, ".html") ||
           str_iends_with(href_val, ".htm") ||
           str_iends_with(href_val, ".xml") ||
           str_iends_with(href_val, ".ncx");
}

/* Locates EPUB2 `<meta name="cover" content="<id>"/>` in OPF metadata. */
static FOLIO_NOINLINE void extract_opf_cover_meta_id(const char* opf_xml, char* out_id, size_t max_len) {
    out_id[0] = '\0';
    const char* p = opf_xml;
    while ((p = str_ifind(p, "meta")) != NULL) {
        bool is_open_tag = (p > opf_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[4];
        if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n')) {
            const char* end = strchr(p, '>');
            if (!end) break;
            char name_val[64] = {0};
            if (extract_xml_attr(p, end, "name", name_val, sizeof(name_val)) && str_iequals(name_val, "cover")) {
                if (extract_xml_attr(p, end, "content", out_id, max_len) && out_id[0] != '\0') {
                    return;
                }
            }
            p = end + 1;
        } else {
            p += 4;
        }
    }
}

static bool is_manifest_raster_image(const char* media_val, const char* href_val) {
    if (media_val[0] != '\0') {
        return str_iequals(media_val, "image/jpeg") ||
               str_iequals(media_val, "image/jpg") ||
               str_iequals(media_val, "image/png") ||
               str_iequals(media_val, "image/gif") ||
               str_iequals(media_val, "image/bmp");
    }
    return str_iends_with(href_val, ".jpg") ||
           str_iends_with(href_val, ".jpeg") ||
           str_iends_with(href_val, ".png") ||
           str_iends_with(href_val, ".gif") ||
           str_iends_with(href_val, ".bmp");
}

static bool href_matches_cover_meta(const char* href_val, const char* meta_val) {
    if (!href_val || !meta_val || meta_val[0] == '\0') return false;
    if (str_iequals(href_val, meta_val)) return true;
    const char* slash = strrchr(href_val, '/');
    if (slash && slash[1] != '\0' && str_iequals(slash + 1, meta_val)) return true;
    return false;
}

/* Scans a small EPUB cover wrapper XHTML/HTML document (e.g. titlepage.xhtml or
 * cover.xhtml) for its first raster `<img src="...">` or `<image xlink:href="...">`. */
static FOLIO_NOINLINE bool extract_cover_img_from_xhtml(
    mz_zip_archive* zip, const char* xhtml_path, char* out_href, size_t max_len) {
    if (!zip || !xhtml_path || xhtml_path[0] == '\0' || !out_href || max_len == 0) return false;
    char* xhtml = extract_zip_file_str(zip, xhtml_path, NULL);
    if (!xhtml) return false;

    char xhtml_dir[MAX_PATH_LEN] = {0};
    const char* last_slash = strrchr(xhtml_path, '/');
    if (last_slash) {
        size_t dlen = (size_t)(last_slash - xhtml_path + 1);
        if (dlen < sizeof(xhtml_dir)) {
            memcpy(xhtml_dir, xhtml_path, dlen);
            xhtml_dir[dlen] = '\0';
        }
    }

    bool found = false;
    const char* p = xhtml;
    while (!found && (p = strchr(p, '<')) != NULL) {
        const char* end = strchr(p, '>');
        if (!end) break;
        const char* tag = p + 1;
        while (tag < end && (*tag == ' ' || *tag == '\t')) tag++;
        const char* colon = tag;
        while (colon < end && *colon != ' ' && *colon != '\t' && *colon != '\r' && *colon != '\n' && *colon != '/' && *colon != '>') {
            if (*colon == ':') { tag = colon + 1; break; }
            colon++;
        }
        bool is_img = ((end - tag) >= 3 &&
                       (tag[0] == 'i' || tag[0] == 'I') &&
                       (tag[1] == 'm' || tag[1] == 'M') &&
                       (tag[2] == 'g' || tag[2] == 'G') &&
                       (tag[3] == ' ' || tag[3] == '\t' || tag[3] == '\r' || tag[3] == '\n' || tag[3] == '/' || tag[3] == '>'));
        bool is_svg_image = ((end - tag) >= 5 &&
                             (tag[0] == 'i' || tag[0] == 'I') &&
                             (tag[1] == 'm' || tag[1] == 'M') &&
                             (tag[2] == 'a' || tag[2] == 'A') &&
                             (tag[3] == 'g' || tag[3] == 'G') &&
                             (tag[4] == 'e' || tag[4] == 'E') &&
                             (tag[5] == ' ' || tag[5] == '\t' || tag[5] == '\r' || tag[5] == '\n' || tag[5] == '/' || tag[5] == '>'));
        if (is_img || is_svg_image) {
            char src_val[MAX_PATH_LEN] = {0};
            bool has_src = is_img
                ? extract_xml_attr(p, end, "src", src_val, sizeof(src_val))
                : (extract_xml_attr(p, end, "href", src_val, sizeof(src_val)) ||
                   extract_xml_attr(p, end, "src", src_val, sizeof(src_val)));
            if (has_src && src_val[0] != '\0') {
                char* hash = strchr(src_val, '#');
                if (hash) *hash = '\0';
                char* qmark = strchr(src_val, '?');
                if (qmark) *qmark = '\0';
                if (is_manifest_raster_image("", src_val)) {
                    build_normalized_zip_path(xhtml_dir, src_val, out_href, max_len);
                    if (out_href[0] != '\0') found = true;
                }
            }
        }
        p = end + 1;
    }
    pd_free(xhtml);
    return found;
}

/* 5-tier EPUB cover discovery shared by full indexing and standalone shelf cover scan:
 *  1. EPUB3 manifest `properties="... cover-image ..."`
 *  2. EPUB2 `<meta name="cover" content="id-or-href"/>`
 *  3. Manifest raster item with "cover" in id/href
 *  4. `<meta name="cover">` XHTML item, `<guide><reference type="cover">`, or first spine XHTML `<img>`/`<svg><image>`
 *  5. ZIP central-directory fallback for raster filename containing "cover" */
static FOLIO_NOINLINE void find_epub_cover_href(
    mz_zip_archive* zip,
    const char* opf_dir,
    const char* opf_xml,
    const char* first_spine_href,
    char* out_cover_href,
    size_t max_len) {
    if (!zip || !opf_xml || !out_cover_href || max_len == 0) return;
    out_cover_href[0] = '\0';

    char cover_meta_id[128];
    extract_opf_cover_meta_id(opf_xml, cover_meta_id, sizeof(cover_meta_id));
    bool cover_is_canonical = false;
    char cover_xhtml_href[MAX_PATH_LEN] = {0};
    char first_spine_id[128] = {0};
    char resolved_first_spine[MAX_PATH_LEN] = {0};

    if (first_spine_href && first_spine_href[0] != '\0') {
        buf_append_str(resolved_first_spine, 0, sizeof(resolved_first_spine), first_spine_href);
    } else {
        const char* sp = opf_xml;
        while ((sp = str_ifind(sp, "itemref")) != NULL) {
            bool is_open = (sp > opf_xml && (sp[-1] == '<' || sp[-1] == ':'));
            char nc = sp[7];
            if (is_open && (nc == ' ' || nc == '\t' || nc == '\r' || nc == '\n')) {
                const char* se = strchr(sp, '>');
                if (se && extract_xml_attr(sp, se, "idref", first_spine_id, sizeof(first_spine_id))) {
                    break;
                }
            }
            sp += 7;
        }
    }

    const char* p = opf_xml;
    while ((p = str_ifind(p, "item")) != NULL) {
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
                char* qmark = strchr(href_val, '?');
                if (qmark) *qmark = '\0';
                char props_val[96] = {0};
                extract_xml_attr(p, end, "properties", props_val, sizeof(props_val));
                char media_val[64] = {0};
                extract_xml_attr(p, end, "media-type", media_val, sizeof(media_val));

                if (resolved_first_spine[0] == '\0' && first_spine_id[0] != '\0' && strcmp(id_val, first_spine_id) == 0) {
                    build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, resolved_first_spine, sizeof(resolved_first_spine));
                }

                if (is_manifest_raster_image(media_val, href_val)) {
                    bool is_epub3_cover = (props_val[0] != '\0' && str_has_token(props_val, "cover-image"));
                    bool is_epub2_cover = (cover_meta_id[0] != '\0' &&
                                           (strcmp(id_val, cover_meta_id) == 0 ||
                                            href_matches_cover_meta(href_val, cover_meta_id)));
                    if (is_epub3_cover || (is_epub2_cover && !cover_is_canonical)) {
                        build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, out_cover_href, max_len);
                        if (is_epub3_cover) cover_is_canonical = true;
                    } else if (out_cover_href[0] == '\0' &&
                               (str_ifind(id_val, "cover") != NULL || str_ifind(href_val, "cover") != NULL)) {
                        build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, out_cover_href, max_len);
                    }
                } else if (cover_xhtml_href[0] == '\0' && cover_meta_id[0] != '\0' &&
                           (strcmp(id_val, cover_meta_id) == 0 || href_matches_cover_meta(href_val, cover_meta_id))) {
                    build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, cover_xhtml_href, sizeof(cover_xhtml_href));
                }
            }
            p = end + 1;
        } else {
            p += 4;
        }
    }

    if (out_cover_href[0] != '\0') return;

    /* Tier 4a: OPF `<guide><reference type="cover" href="..."/>` */
    p = opf_xml;
    while ((p = str_ifind(p, "reference")) != NULL) {
        bool is_open_tag = (p > opf_xml && (p[-1] == '<' || p[-1] == ':'));
        char next_c = p[9];
        if (is_open_tag && (next_c == ' ' || next_c == '\t' || next_c == '\r' || next_c == '\n')) {
            const char* end = strchr(p, '>');
            if (!end) break;
            char type_val[64] = {0};
            char href_val[MAX_PATH_LEN] = {0};
            if (extract_xml_attr(p, end, "type", type_val, sizeof(type_val)) &&
                str_iequals(type_val, "cover") &&
                extract_xml_attr(p, end, "href", href_val, sizeof(href_val)) &&
                href_val[0] != '\0') {
                char* hash = strchr(href_val, '#');
                if (hash) *hash = '\0';
                char* qmark = strchr(href_val, '?');
                if (qmark) *qmark = '\0';
                if (is_manifest_raster_image("", href_val)) {
                    build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, out_cover_href, max_len);
                    return;
                } else if (cover_xhtml_href[0] == '\0') {
                    build_normalized_zip_path(opf_dir ? opf_dir : "", href_val, cover_xhtml_href, sizeof(cover_xhtml_href));
                }
                break;
            }
            p = end + 1;
        } else {
            p += 9;
        }
    }

    /* Tier 4b: Extract cover image from cover wrapper XHTML or first spine document */
    if (cover_xhtml_href[0] != '\0' &&
        extract_cover_img_from_xhtml(zip, cover_xhtml_href, out_cover_href, max_len)) {
        return;
    }
    if (resolved_first_spine[0] != '\0' &&
        strcmp(resolved_first_spine, cover_xhtml_href) != 0 &&
        extract_cover_img_from_xhtml(zip, resolved_first_spine, out_cover_href, max_len)) {
        return;
    }

    /* Tier 5: ZIP central directory fallback for raster file named *cover* */
    mz_uint num_files = mz_zip_reader_get_num_files(zip);
    for (mz_uint i = 0; i < num_files; i++) {
        char fname[MAX_PATH_LEN] = {0};
        mz_zip_reader_get_filename(zip, i, fname, sizeof(fname));
        if (is_manifest_raster_image("", fname) && str_ifind(fname, "cover") != NULL) {
            buf_append_str(out_cover_href, 0, max_len, fname);
            return;
        }
    }
}

/* Two-pass OPF parser: builds a filtered temporary heap table of readable/TOC
 * `<manifest><item id href>`, locates EPUB3 `nav` (`properties="...nav..."`),
 * EPUB2 `toc.ncx` (`media-type` or `<spine toc="...">`), and cover artwork
 * (EPUB3 `cover-image`, EPUB2 `<meta name="cover">`, or cover image heuristic),
 * then walks `<spine><itemref idref>` in reading order and normalizes each href
 * relative to `job->opf_dir`. */
static bool parse_opf_spine(EpubJob* job, const char* opf_xml) {
    typedef struct { char id[128]; char href[MAX_PATH_LEN]; } ManifestEntry;
    ManifestEntry* manifest = NULL;
    int manifest_count = 0;
    int manifest_cap = 0;

    char cover_meta_id[128];
    extract_opf_cover_meta_id(opf_xml, cover_meta_id, sizeof(cover_meta_id));
    bool cover_is_canonical = false;

    const char* p = opf_xml;
    while ((p = str_ifind(p, "item")) != NULL && manifest_count < MAX_MANIFEST_ITEMS) {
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
                char* qmark = strchr(href_val, '?');
                if (qmark) *qmark = '\0';

                char props_val[96] = {0};
                extract_xml_attr(p, end, "properties", props_val, sizeof(props_val));
                char media_val[64] = {0};
                extract_xml_attr(p, end, "media-type", media_val, sizeof(media_val));

                if (job->nav_href[0] == '\0' && props_val[0] != '\0' && str_has_token(props_val, "nav")) {
                    build_normalized_zip_path(job->opf_dir, href_val, job->nav_href, MAX_PATH_LEN);
                }
                if (job->ncx_href[0] == '\0' && str_iequals(media_val, "application/x-dtbncx+xml")) {
                    build_normalized_zip_path(job->opf_dir, href_val, job->ncx_href, MAX_PATH_LEN);
                }

                /* Locate EPUB cover artwork (EPUB3 cover-image > EPUB2 meta cover > cover filename) */
                if (is_manifest_raster_image(media_val, href_val)) {
                    bool is_epub3_cover = (props_val[0] != '\0' && str_has_token(props_val, "cover-image"));
                    bool is_epub2_cover = (cover_meta_id[0] != '\0' && strcmp(id_val, cover_meta_id) == 0);
                    if (is_epub3_cover || (is_epub2_cover && !cover_is_canonical)) {
                        build_normalized_zip_path(job->opf_dir, href_val, job->cover_href, MAX_PATH_LEN);
                        if (is_epub3_cover) cover_is_canonical = true;
                    } else if (job->cover_href[0] == '\0' &&
                               (str_ifind(id_val, "cover") != NULL || str_ifind(href_val, "cover") != NULL)) {
                        build_normalized_zip_path(job->opf_dir, href_val, job->cover_href, MAX_PATH_LEN);
                    }
                }

                if (is_manifest_readable_or_toc(media_val, props_val, href_val)) {
                    if (manifest_count >= manifest_cap) {
                        ManifestEntry* grown = (ManifestEntry*)pd_grow_array(
                            manifest, &manifest_cap, MAX_MANIFEST_ITEMS, sizeof(ManifestEntry));
                        if (!grown) break;
                        manifest = grown;
                    }
                    buf_append_str(manifest[manifest_count].id, 0, sizeof(manifest[manifest_count].id), id_val);
                    buf_append_str(manifest[manifest_count].href, 0, sizeof(manifest[manifest_count].href), href_val);
                    manifest_count++;
                }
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
                        if (job->spine_count >= job->spine_cap) {
                            SpineItem* grown = (SpineItem*)pd_grow_array(
                                job->spine, &job->spine_cap, MAX_SPINE_ITEMS, sizeof(SpineItem));
                            if (!grown) break;
                            job->spine = grown;
                        }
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

    if (manifest) pd_free(manifest);
    if (job->cover_href[0] == '\0') {
        const char* first_spine = (job->spine_count > 0) ? job->spine[0].href : NULL;
        find_epub_cover_href(&job->zip, job->opf_dir, opf_xml, first_spine, job->cover_href, MAX_PATH_LEN);
    }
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
 * and sets `*consumed` to bytes read from `src`. */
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

/* Registers a normalized `(zip_href, fragment) -> title` TOC mapping. Preserving
 * `#fragment` lets multi-chapter single-XHTML books emit every chapter at its
 * exact anchor byte offset instead of collapsing to 1 chapter per file. */
static void add_toc_entry(EpubJob* job, const char* base_dir, const char* raw_href, const char* title) {
    if (job->toc_count >= MAX_TOC_ITEMS) return;
    if (!raw_href || !raw_href[0] || !title || !title[0]) return;

    char clean_href[MAX_PATH_LEN];
    buf_append_str(clean_href, 0, sizeof(clean_href), raw_href);

    char frag_buf[MAX_FRAGMENT_LEN] = {0};
    char* hash = strchr(clean_href, '#');
    if (hash) {
        buf_append_str(frag_buf, 0, sizeof(frag_buf), hash + 1);
        url_decode_in_place(frag_buf);
        *hash = '\0';
    }
    char* qmark = strchr(clean_href, '?');
    if (qmark) *qmark = '\0';
    if (clean_href[0] == '\0') return;

    char norm_href[MAX_PATH_LEN] = {0};
    build_normalized_zip_path(base_dir, clean_href, norm_href, sizeof(norm_href));
    if (norm_href[0] == '\0') return;

    for (int i = 0; i < job->toc_count; i++) {
        if (str_iequals(job->toc[i].href, norm_href) &&
            strcmp(job->toc[i].fragment, frag_buf) == 0) {
            return;
        }
    }

    if (job->toc_count >= job->toc_cap) {
        TocEntry* grown = (TocEntry*)pd_grow_array(
            job->toc, &job->toc_cap, MAX_TOC_ITEMS, sizeof(TocEntry));
        if (!grown) return;
        job->toc = grown;
    }

    buf_append_str(job->toc[job->toc_count].href, 0, MAX_PATH_LEN, norm_href);
    buf_append_str(job->toc[job->toc_count].fragment, 0, MAX_FRAGMENT_LEN, frag_buf);
    buf_append_str(job->toc[job->toc_count].title, 0, MAX_TITLE_LEN, title);
    job->toc[job->toc_count].matched = false;
    job->toc_count++;
}

/* Finds the matching closing `</nav>` for a `<nav ...>` starting at `body_start`,
 * tracking nested `<nav>` elements so nested navigation blocks never truncate the TOC. */
static const char* find_matching_nav_close(const char* body_start, const char* xml_end) {
    int depth = 1;
    const char* p = body_start;
    while (p < xml_end) {
        const char* lt = strchr(p, '<');
        if (!lt || lt >= xml_end) break;
        const char* gt = strchr(lt + 1, '>');
        if (!gt || gt >= xml_end) break;
        const char* t = lt + 1;
        while (t < gt && (*t == ' ' || *t == '\t' || *t == '\r' || *t == '\n')) t++;
        bool is_close = (t < gt && *t == '/');
        if (is_close) t++;
        /* Skip optional XML namespace prefix (e.g. `xhtml:nav`) */
        const char* name_start = t;
        while (t < gt && *t != ' ' && *t != '\t' && *t != '\r' && *t != '\n' && *t != '/') {
            if (*t == ':') name_start = t + 1;
            t++;
        }
        size_t name_len = (size_t)(t - name_start);
        bool is_self_closing = (gt > lt + 1 && gt[-1] == '/');
        if (name_len == 3 && str_istarts_with(name_start, 3, "nav")) {
            if (is_close) {
                depth--;
                if (depth == 0) return lt;
            } else if (!is_self_closing) {
                depth++;
            }
        }
        p = gt + 1;
    }
    return xml_end;
}

static void parse_epub3_nav(EpubJob* job) {
    if (job->nav_href[0] == '\0') return;
    char* nav_xml = extract_zip_file_str(&job->zip, job->nav_href, NULL);
    if (!nav_xml) return;

    char nav_dir[MAX_PATH_LEN] = {0};
    get_dir_prefix(job->nav_href, nav_dir, sizeof(nav_dir));

    /* Prefer `<nav ... epub:type="toc">` or `role="doc-toc"`, tracking nested `<nav>` depth */
    const char* xml_end = nav_xml + strlen(nav_xml);
    const char* scan_start = nav_xml;
    const char* scan_end = xml_end;
    const char* first_nav_start = NULL;
    const char* p = nav_xml;
    while (p < xml_end) {
        const char* lt = strchr(p, '<');
        if (!lt) break;
        const char* gt = strchr(lt + 1, '>');
        if (!gt) break;
        const char* t = lt + 1;
        while (t < gt && (*t == ' ' || *t == '\t' || *t == '\r' || *t == '\n')) t++;
        if (t < gt && *t != '/' && *t != '!' && *t != '?') {
            const char* name_start = t;
            while (t < gt && *t != ' ' && *t != '\t' && *t != '\r' && *t != '\n' && *t != '/') {
                if (*t == ':') name_start = t + 1;
                t++;
            }
            size_t name_len = (size_t)(t - name_start);
            bool is_self_closing = (gt > lt + 1 && gt[-1] == '/');
            if (name_len == 3 && str_istarts_with(name_start, 3, "nav") && !is_self_closing) {
                if (!first_nav_start) first_nav_start = gt + 1;
                char type_val[64] = {0};
                char role_val[64] = {0};
                bool is_toc_type = extract_xml_attr(lt, gt, "type", type_val, sizeof(type_val)) &&
                                   str_has_token(type_val, "toc");
                bool is_doc_toc = extract_xml_attr(lt, gt, "role", role_val, sizeof(role_val)) &&
                                  str_has_token(role_val, "doc-toc");
                if (is_toc_type || is_doc_toc) {
                    scan_start = gt + 1;
                    scan_end = find_matching_nav_close(scan_start, xml_end);
                    break;
                }
            }
        }
        p = gt + 1;
    }
    if (scan_start == nav_xml && first_nav_start) {
        scan_start = first_nav_start;
        scan_end = find_matching_nav_close(scan_start, xml_end);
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
    job->toc_count = 0;
    parse_epub3_nav(job);
    if (job->toc_count == 0) {
        parse_epub2_ncx(job);
    }
}

static bool add_chapter_entry(EpubJob* job, const char* title, uint32_t byte_index) {
    if (!title || !title[0] || job->chapter_count >= MAX_CHAPTER_ENTRIES) return false;
    if (job->chapter_count > 0 && job->chapters[job->chapter_count - 1].byte_index == byte_index) {
        return false;
    }
    if (job->chapter_count >= job->chapter_cap) {
        ChapterEntry* grown = (ChapterEntry*)pd_grow_array(
            job->chapters, &job->chapter_cap, MAX_CHAPTER_ENTRIES, sizeof(ChapterEntry));
        if (!grown) return false;
        job->chapters = grown;
    }
    buf_append_str(job->chapters[job->chapter_count].title, 0, MAX_TITLE_LEN, title);
    job->chapters[job->chapter_count].byte_index = byte_index;
    job->chapter_count++;
    return true;
}

static bool insert_chapter_at(EpubJob* job, int pos, const char* title, uint32_t byte_index) {
    if (!title || !title[0] || job->chapter_count >= MAX_CHAPTER_ENTRIES) return false;
    if (pos < 0) pos = 0;
    if (pos > job->chapter_count) pos = job->chapter_count;
    if (pos < job->chapter_count && job->chapters[pos].byte_index == byte_index) return false;
    if (pos > 0 && job->chapters[pos - 1].byte_index == byte_index) return false;
    if (job->chapter_count >= job->chapter_cap) {
        ChapterEntry* grown = (ChapterEntry*)pd_grow_array(
            job->chapters, &job->chapter_cap, MAX_CHAPTER_ENTRIES, sizeof(ChapterEntry));
        if (!grown) return false;
        job->chapters = grown;
    }
    if (pos < job->chapter_count) {
        memmove(&job->chapters[pos + 1], &job->chapters[pos],
                (size_t)(job->chapter_count - pos) * sizeof(ChapterEntry));
    }
    buf_append_str(job->chapters[pos].title, 0, MAX_TITLE_LEN, title);
    job->chapters[pos].byte_index = byte_index;
    job->chapter_count++;
    return true;
}

static bool spine_has_fragment_tocs(const EpubJob* job, const char* zip_href) {
    if (!job->toc || job->toc_count == 0) return false;
    for (int i = 0; i < job->toc_count; i++) {
        if (!job->toc[i].matched && job->toc[i].fragment[0] != '\0' &&
            str_iequals(job->toc[i].href, zip_href)) {
            return true;
        }
    }
    return false;
}

/* Finds the whole-file TOC entry (empty fragment) for `zip_href`, or if `allow_any`
 * is true, falls back to the first TOC entry matching `zip_href`. */
static const char* lookup_toc_file_title(const EpubJob* job, const char* zip_href, bool allow_any) {
    if (!job->toc || job->toc_count == 0) return NULL;
    for (int i = 0; i < job->toc_count; i++) {
        if (job->toc[i].fragment[0] == '\0' && strcmp(job->toc[i].href, zip_href) == 0) {
            return job->toc[i].title;
        }
    }
    for (int i = 0; i < job->toc_count; i++) {
        if (job->toc[i].fragment[0] == '\0' && str_iequals(job->toc[i].href, zip_href)) {
            return job->toc[i].title;
        }
    }
    if (allow_any) {
        for (int i = 0; i < job->toc_count; i++) {
            if (str_iequals(job->toc[i].href, zip_href)) return job->toc[i].title;
        }
    }
    return NULL;
}

/* Streaming output helpers: buffer clean UTF-8 in `ctx->out_buf` (16 KB) and
 * flush to `job->temp_txt_file`, tracking exact byte count emitted. */
static void xs_flush(EpubJob* job, XhtmlStreamCtx* ctx) {
    if (ctx->out_len == 0 || ctx->io_error) return;
    int written = pd->file->write(job->temp_txt_file, ctx->out_buf, (unsigned int)ctx->out_len);
    if (written != (int)ctx->out_len) {
        ctx->io_error = true;
    }
    ctx->out_len = 0;
}

static void xs_put_byte(EpubJob* job, XhtmlStreamCtx* ctx, char c) {
    if (ctx->out_len >= XHTML_STREAM_OUT_BUF) {
        xs_flush(job, ctx);
    }
    ctx->out_buf[ctx->out_len++] = c;
    ctx->bytes_emitted_this_spine++;
}

static void xs_put_bytes(EpubJob* job, XhtmlStreamCtx* ctx, const char* data, size_t len) {
    for (size_t i = 0; i < len; i++) {
        xs_put_byte(job, ctx, data[i]);
    }
}

static void xs_close_inline_styles(EpubJob* job, XhtmlStreamCtx* ctx) {
    if (ctx->emitted_italic) {
        xs_put_byte(job, ctx, 0x03);
        ctx->emitted_italic = false;
    }
    if (ctx->emitted_bold) {
        xs_put_byte(job, ctx, 0x05);
        ctx->emitted_bold = false;
    }
}

static void xs_break_paragraph(EpubJob* job, XhtmlStreamCtx* ctx) {
    xs_close_inline_styles(job, ctx);
    if (ctx->consecutive_newlines < 2 && ctx->bytes_emitted_this_spine > 0) {
        xs_put_bytes(job, ctx, "\n\n", 2);
        ctx->consecutive_newlines = 2;
        ctx->last_was_space = true;
    }
}

static void xs_match_anchor(EpubJob* job, XhtmlStreamCtx* ctx, const char* anchor) {
    if (!anchor || !anchor[0] || !job->toc) return;
    for (int i = 0; i < job->toc_count; i++) {
        if (!job->toc[i].matched &&
            job->toc[i].fragment[0] != '\0' &&
            str_iequals(job->toc[i].href, ctx->zip_href) &&
            strcmp(job->toc[i].fragment, anchor) == 0) {
            job->toc[i].matched = true;
            xs_break_paragraph(job, ctx);
            uint32_t byte_pos = ctx->chapter_start_byte + ctx->bytes_emitted_this_spine;
            if (add_chapter_entry(job, job->toc[i].title, byte_pos)) {
                ctx->matched_frag_chapters++;
            }
        }
    }
}

/* ==========================================================================
 * 4B. FOOTNOTE REFERENCE DETECTION & TARGET RESOLUTION (EPUB2 + EPUB3)
 * ========================================================================== */
static bool is_note_block_open_tag(const char* t, size_t len) {
    return tag_name_is(t, len, "aside") || tag_name_is(t, len, "p") ||
           tag_name_is(t, len, "div") || tag_name_is(t, len, "li") ||
           tag_name_is(t, len, "dd") || tag_name_is(t, len, "section") ||
           tag_name_is(t, len, "article") || tag_name_is(t, len, "blockquote");
}

static bool is_note_block_close_tag(const char* t, size_t len) {
    return tag_name_is(t, len, "/aside") || tag_name_is(t, len, "/p") ||
           tag_name_is(t, len, "/div") || tag_name_is(t, len, "/li") ||
           tag_name_is(t, len, "/dd") || tag_name_is(t, len, "/section") ||
           tag_name_is(t, len, "/article") || tag_name_is(t, len, "/blockquote");
}

static bool is_note_leaf_block_open_tag(const char* t, size_t len) {
    return tag_name_is(t, len, "p") || tag_name_is(t, len, "li") ||
           tag_name_is(t, len, "dd");
}

static bool is_note_leaf_block_close_tag(const char* t, size_t len) {
    return tag_name_is(t, len, "/p") || tag_name_is(t, len, "/li") ||
           tag_name_is(t, len, "/dd");
}

/* Returns true if `raw` (trimmed) looks like a short footnote marker:
 * `*`, `**`, `†`, `‡`, `1`, `12`, `[1]`, `(1)`, `(*)`, `fn1`, `¹`, etc. */
static bool is_short_footnote_marker(const char* raw, bool in_sup) {
    if (!raw) return false;
    while (*raw == ' ' || *raw == '\t') raw++;
    size_t len = strlen(raw);
    while (len > 0 && (raw[len - 1] == ' ' || raw[len - 1] == '\t')) len--;
    if (len == 0 || len > 12) return false;

    bool bracketed = false;
    if (len >= 3 && ((raw[0] == '[' && raw[len - 1] == ']') ||
                     (raw[0] == '(' && raw[len - 1] == ')') ||
                     (raw[0] == '{' && raw[len - 1] == '}'))) {
        raw++;
        len -= 2;
        bracketed = true;
    }
    while (len > 0 && (raw[len - 1] == '.' || raw[len - 1] == ')')) len--;
    if (len == 0) return false;

    /* Pure digits (1..4 digits) */
    if (len <= 4) {
        bool all_digits = true;
        for (size_t i = 0; i < len; i++) {
            if (raw[i] < '0' || raw[i] > '9') { all_digits = false; break; }
        }
        if (all_digits) return true;
    }

    /* Single lowercase letter inside brackets or <sup>, e.g. [a] or <sup>a</sup> */
    if (len == 1 && (bracketed || in_sup) && raw[0] >= 'a' && raw[0] <= 'z') {
        return true;
    }

    /* Prefix `fn` or `n` followed by 1..3 digits */
    if ((len >= 3 && len <= 5 && str_istarts_with(raw, len, "fn")) ||
        (len >= 2 && len <= 4 && (raw[0] == 'n' || raw[0] == 'N'))) {
        size_t start = (raw[0] == 'f' || raw[0] == 'F') ? 2 : 1;
        bool ok = true;
        for (size_t i = start; i < len; i++) {
            if (raw[i] < '0' || raw[i] > '9') { ok = false; break; }
        }
        if (ok) return true;
    }

    /* Footnote symbols: *, † (E2 80 A0), ‡ (E2 80 A1), § (C2 A7), ¶ (C2 B6),
     * ° (C2 B0), ¹²³ (C2 B9/B2/B3), ⁰..⁹ (E2 81 B0..B9) */
    size_t i = 0;
    int sym_count = 0;
    while (i < len) {
        unsigned char c0 = (unsigned char)raw[i];
        if (c0 == '*') {
            i++; sym_count++;
        } else if (c0 == 0xC2 && i + 1 < len) {
            unsigned char c1 = (unsigned char)raw[i + 1];
            if (c1 == 0xA7 || c1 == 0xB6 || c1 == 0xB0 || c1 == 0xB2 || c1 == 0xB3 || c1 == 0xB9) {
                i += 2; sym_count++;
            } else {
                return false;
            }
        } else if (c0 == 0xE2 && i + 2 < len) {
            unsigned char c1 = (unsigned char)raw[i + 1];
            unsigned char c2 = (unsigned char)raw[i + 2];
            if ((c1 == 0x80 && (c2 == 0xA0 || c2 == 0xA1)) ||
                (c1 == 0x81 && c2 >= 0xB0 && c2 <= 0xB9)) {
                i += 3; sym_count++;
            } else {
                return false;
            }
        } else {
            return false;
        }
    }
    return sym_count > 0 && sym_count <= 4;
}

static int find_or_add_note_target(EpubJob* job, const char* norm_href) {
    for (int i = 0; i < job->note_target_count; i++) {
        if (str_iequals(job->note_targets[i].href, norm_href)) return i;
    }
    if (job->note_target_count >= MAX_NOTE_TARGETS) return -1;
    if (job->note_target_count >= job->note_target_cap) {
        NoteTargetFile* grown = (NoteTargetFile*)pd_grow_array(
            job->note_targets, &job->note_target_cap, MAX_NOTE_TARGETS, sizeof(NoteTargetFile));
        if (!grown) return -1;
        job->note_targets = grown;
    }
    int idx = job->note_target_count++;
    buf_append_str(job->note_targets[idx].href, 0, MAX_PATH_LEN, norm_href);
    return idx;
}

static bool is_known_note_target_id(const EpubJob* job, const char* zip_href, const char* id_val) {
    if (!id_val || !id_val[0] || !job->notes || !job->note_targets) return false;
    for (int i = 0; i < job->note_count; i++) {
        int tf = job->notes[i].target_file_idx;
        if (tf >= 0 && tf < job->note_target_count &&
            job->notes[i].target_frag[0] != '\0' &&
            str_iequals(job->note_targets[tf].href, zip_href) &&
            str_iequals(job->notes[i].target_frag, id_val)) {
            return true;
        }
    }
    return false;
}

static bool is_backlink_to_recorded_ref(const EpubJob* job, const char* target_href, const char* target_frag) {
    if (!target_frag || !target_frag[0] || !job->notes || !job->spine) return false;
    for (int i = 0; i < job->note_count; i++) {
        int sp = job->notes[i].src_spine_idx;
        if (sp >= 0 && sp < job->spine_count &&
            job->notes[i].src_id[0] != '\0' &&
            str_iequals(job->spine[sp].href, target_href) &&
            str_iequals(job->notes[i].src_id, target_frag)) {
            return true;
        }
    }
    return false;
}

static bool is_toc_target_link(const EpubJob* job, const char* target_href, const char* target_frag) {
    if (job->nav_href[0] != '\0' && str_iequals(job->nav_href, target_href)) return true;
    if (job->ncx_href[0] != '\0' && str_iequals(job->ncx_href, target_href)) return true;
    if (!job->toc) return false;
    for (int i = 0; i < job->toc_count; i++) {
        if (str_iequals(job->toc[i].href, target_href)) {
            if (target_frag[0] == '\0' && job->toc[i].fragment[0] == '\0') return true;
            if (target_frag[0] != '\0' && job->toc[i].fragment[0] != '\0' &&
                str_iequals(job->toc[i].fragment, target_frag)) {
                return true;
            }
        }
    }
    return false;
}

static void xs_finalize_link(EpubJob* job, XhtmlStreamCtx* ctx) {
    if (!ctx->in_link) return;
    ctx->in_link = false;

    if (ctx->link_is_backlink || ctx->note_def_depth > 0 || ctx->nav_depth > 0 || ctx->in_heading_block) {
        return;
    }
    if (ctx->link_href[0] == '\0' || job->note_count >= MAX_FOOTNOTE_REFS) return;
    if (ctx->link_frag[0] == '\0' && !ctx->link_is_noteref) return;

    /* Trim link text */
    ctx->link_text[ctx->link_text_len] = '\0';
    const char* mk = ctx->link_text;
    while (*mk == ' ' || *mk == '\t') mk++;
    size_t mk_len = strlen(mk);
    while (mk_len > 0 && (mk[mk_len - 1] == ' ' || mk[mk_len - 1] == '\t')) mk_len--;
    if (mk_len == 0) return;

    char clean_mark[MAX_NOTE_MARK_LEN];
    size_t copy_len = (mk_len < MAX_NOTE_MARK_LEN - 1) ? mk_len : (MAX_NOTE_MARK_LEN - 1);
    memcpy(clean_mark, mk, copy_len);
    clean_mark[copy_len] = '\0';

    bool qualifies = ctx->link_is_noteref ||
                     (ctx->link_in_sup && mk_len <= 14) ||
                     is_short_footnote_marker(clean_mark, ctx->link_in_sup);
    if (!qualifies) return;

    if (is_toc_target_link(job, ctx->link_href, ctx->link_frag)) return;
    if (is_backlink_to_recorded_ref(job, ctx->link_href, ctx->link_frag)) return;

    int target_idx = find_or_add_note_target(job, ctx->link_href);
    if (target_idx < 0) return;

    if (job->note_count >= job->note_cap) {
        FootnoteRef* grown = (FootnoteRef*)pd_grow_array(
            job->notes, &job->note_cap, MAX_FOOTNOTE_REFS, sizeof(FootnoteRef));
        if (!grown) return;
        job->notes = grown;
    }

    FootnoteRef* ref = &job->notes[job->note_count++];
    memset(ref, 0, sizeof(*ref));
    ref->pos = (ctx->link_pos > 0) ? ctx->link_pos : 1;
    ref->target_file_idx = (int16_t)target_idx;
    ref->src_spine_idx = (int16_t)job->current_spine_idx;
    buf_append_str(ref->mark, 0, MAX_NOTE_MARK_LEN, clean_mark);
    buf_append_str(ref->target_frag, 0, MAX_NOTE_FRAG_LEN, ctx->link_frag);
    const char* sid = (ctx->link_src_id[0] != '\0') ? ctx->link_src_id : ctx->sup_id;
    buf_append_str(ref->src_id, 0, MAX_NOTE_FRAG_LEN, sid);
}

static void xs_emit_decoded_text(EpubJob* job, XhtmlStreamCtx* ctx, const char* seq, int seq_len) {
    if (seq_len <= 0 || ctx->in_ignored_block) return;

    /* Never allow raw control bytes 0x01..0x06 in source text to forge inline style markers */
    if (seq_len == 1 && (unsigned char)seq[0] >= 1 && (unsigned char)seq[0] <= 6) {
        return;
    }

    if (seq_len == 1 && (seq[0] == ' ' || seq[0] == '\t' || seq[0] == '\r' || seq[0] == '\n')) {
        if (!ctx->last_was_space) {
            xs_put_byte(job, ctx, ' ');
            ctx->last_was_space = true;
            if (ctx->capture_title && ctx->title_len + 1 < MAX_TITLE_LEN) {
                ctx->detected_title[ctx->title_len++] = ' ';
                ctx->detected_title[ctx->title_len] = '\0';
            }
            if (ctx->in_link && ctx->link_text_len > 0 && ctx->link_text_len + 1 < sizeof(ctx->link_text) &&
                ctx->link_text[ctx->link_text_len - 1] != ' ') {
                ctx->link_text[ctx->link_text_len++] = ' ';
                ctx->link_text[ctx->link_text_len] = '\0';
            }
        }
        return;
    }

    if (ctx->in_heading_block) {
        if (!ctx->heading_has_text) {
            xs_put_byte(job, ctx, '*');
            ctx->heading_has_text = true;
        }
    } else {
        if (ctx->pending_bq_prefix || (ctx->blockquote_depth > 0 && ctx->consecutive_newlines >= 2)) {
            xs_put_bytes(job, ctx, "> ", 2);
            ctx->pending_bq_prefix = false;
            ctx->consecutive_newlines = 0;
        } else if (ctx->pending_li_prefix) {
            static const char BULLET[4] = { (char)0xE2, (char)0x80, (char)0xA2, ' ' };
            xs_put_bytes(job, ctx, BULLET, 4);
            ctx->pending_li_prefix = false;
            ctx->consecutive_newlines = 0;
        }

        if (ctx->italic_depth > 0 && !ctx->emitted_italic) {
            xs_put_byte(job, ctx, 0x02);
            ctx->emitted_italic = true;
        } else if (ctx->italic_depth == 0 && ctx->emitted_italic) {
            xs_put_byte(job, ctx, 0x03);
            ctx->emitted_italic = false;
        }
        if (ctx->bold_depth > 0 && !ctx->emitted_bold) {
            xs_put_byte(job, ctx, 0x04);
            ctx->emitted_bold = true;
        } else if (ctx->bold_depth == 0 && ctx->emitted_bold) {
            xs_put_byte(job, ctx, 0x05);
            ctx->emitted_bold = false;
        }
    }

    if (ctx->in_link && ctx->link_text_len == 0) {
        ctx->link_pos = ctx->chapter_start_byte + ctx->bytes_emitted_this_spine;
    }

    xs_put_bytes(job, ctx, seq, (size_t)seq_len);
    if (ctx->in_link && ctx->link_text_len + (size_t)seq_len < sizeof(ctx->link_text)) {
        for (int i = 0; i < seq_len; i++) {
            ctx->link_text[ctx->link_text_len++] = seq[i];
        }
        ctx->link_text[ctx->link_text_len] = '\0';
    }
    if (ctx->capture_title && ctx->title_len + (size_t)seq_len < MAX_TITLE_LEN) {
        for (int i = 0; i < seq_len; i++) {
            ctx->detected_title[ctx->title_len++] = seq[i];
        }
        ctx->detected_title[ctx->title_len] = '\0';
    }
    ctx->last_was_space = false;
    ctx->consecutive_newlines = 0;
}

static int find_or_add_book_image(EpubJob* job, const char* norm_href) {
    if (!job || !norm_href || norm_href[0] == '\0') return 0;
    for (int i = 0; i < job->image_count; i++) {
        if (strcmp(job->images[i].href, norm_href) == 0 ||
            str_iequals(job->images[i].href, norm_href)) {
            return i + 1;
        }
    }
    if (job->image_count >= MAX_BOOK_IMAGES) return 0;
    if (job->image_count >= job->image_cap) {
        BookImageEntry* grown = (BookImageEntry*)pd_grow_array(
            job->images, &job->image_cap, MAX_BOOK_IMAGES, sizeof(BookImageEntry));
        if (!grown) return 0;
        job->images = grown;
    }
    int idx = job->image_count++;
    memset(&job->images[idx], 0, sizeof(BookImageEntry));
    buf_append_str(job->images[idx].href, 0, sizeof(job->images[idx].href), norm_href);
    return idx + 1;
}

static void xs_handle_tag(EpubJob* job, XhtmlStreamCtx* ctx) {
    if (ctx->tag_len == 0) return;
    ctx->tag_buf[ctx->tag_len] = '\0';
    const char* t = ctx->tag_buf;
    size_t tag_len = ctx->tag_len;
    while (tag_len > 0 && (*t == ' ' || *t == '\t' || *t == '\r' || *t == '\n')) {
        t++;
        tag_len--;
    }
    if (tag_len == 0) return;

    bool is_self_closing = (t[tag_len - 1] == '/');

    if (tag_name_is(t, tag_len, "head") || tag_name_is(t, tag_len, "style") ||
        tag_name_is(t, tag_len, "script") || tag_name_is(t, tag_len, "title")) {
        if (!is_self_closing) ctx->in_ignored_block = true;
        return;
    }
    if (tag_name_is(t, tag_len, "/head") || tag_name_is(t, tag_len, "/style") ||
        tag_name_is(t, tag_len, "/script") || tag_name_is(t, tag_len, "/title")) {
        ctx->in_ignored_block = false;
        return;
    }
    if (ctx->in_ignored_block) return;

    const char* tag_end = t + tag_len;

    /* Extract opening-tag id/name once for TOC anchor matching and back-link exclusion */
    char id_val[MAX_FRAGMENT_LEN] = {0};
    char name_val[MAX_FRAGMENT_LEN] = {0};
    if (t[0] != '/' && t[0] != '!' && t[0] != '?') {
        extract_xml_attr(t, tag_end, "id", id_val, sizeof(id_val));
        extract_xml_attr(t, tag_end, "name", name_val, sizeof(name_val));
        if (ctx->has_frag_tocs) {
            if (id_val[0] != '\0') xs_match_anchor(job, ctx, id_val);
            if (name_val[0] != '\0' && strcmp(name_val, id_val) != 0) {
                xs_match_anchor(job, ctx, name_val);
            }
        }
        /* If entering a block that is already targeted by an earlier footnote ref, suppress
         * recording back-links inside that footnote definition block. */
        if (is_note_block_open_tag(t, tag_len) && !is_self_closing) {
            if (ctx->note_def_depth > 0) {
                ctx->note_def_depth++;
            } else if ((id_val[0] != '\0' && is_known_note_target_id(job, ctx->zip_href, id_val)) ||
                       (name_val[0] != '\0' && is_known_note_target_id(job, ctx->zip_href, name_val))) {
                ctx->note_def_depth = 1;
            } else {
                char ep_type[64] = {0};
                if (extract_xml_attr(t, tag_end, "type", ep_type, sizeof(ep_type)) &&
                    (str_has_token(ep_type, "footnote") || str_has_token(ep_type, "rearnote") ||
                     str_has_token(ep_type, "endnote"))) {
                    ctx->note_def_depth = 1;
                }
            }
        }
    } else if (is_note_block_close_tag(t, tag_len)) {
        if (ctx->note_def_depth > 0) ctx->note_def_depth--;
    }

    if (tag_name_is(t, tag_len, "nav")) {
        if (!is_self_closing) ctx->nav_depth++;
        return;
    } else if (tag_name_is(t, tag_len, "/nav")) {
        if (ctx->nav_depth > 0) ctx->nav_depth--;
        return;
    } else if (tag_name_is(t, tag_len, "sup")) {
        if (!is_self_closing) {
            ctx->sup_depth++;
            if (ctx->in_link) ctx->link_in_sup = true;
            if (id_val[0] != '\0') buf_append_str(ctx->sup_id, 0, sizeof(ctx->sup_id), id_val);
        }
        return;
    } else if (tag_name_is(t, tag_len, "/sup")) {
        if (ctx->sup_depth > 0) ctx->sup_depth--;
        if (ctx->sup_depth == 0) ctx->sup_id[0] = '\0';
        return;
    } else if (tag_name_is(t, tag_len, "a")) {
        if (!is_self_closing) {
            char raw_href[MAX_PATH_LEN] = {0};
            if (extract_xml_attr(t, tag_end, "href", raw_href, sizeof(raw_href)) && raw_href[0] != '\0' &&
                !str_istarts_with(raw_href, strlen(raw_href), "http:") &&
                !str_istarts_with(raw_href, strlen(raw_href), "https:") &&
                !str_istarts_with(raw_href, strlen(raw_href), "mailto:") &&
                !str_istarts_with(raw_href, strlen(raw_href), "javascript:") &&
                !str_istarts_with(raw_href, strlen(raw_href), "tel:")) {
                char frag[MAX_NOTE_FRAG_LEN] = {0};
                char* hash = strchr(raw_href, '#');
                if (hash) {
                    buf_append_str(frag, 0, sizeof(frag), hash + 1);
                    url_decode_in_place(frag);
                    *hash = '\0';
                }
                char* qmark = strchr(raw_href, '?');
                if (qmark) *qmark = '\0';

                char norm_target[MAX_PATH_LEN] = {0};
                if (raw_href[0] == '\0') {
                    buf_append_str(norm_target, 0, sizeof(norm_target), ctx->zip_href);
                } else {
                    char cur_dir[MAX_PATH_LEN];
                    get_dir_prefix(ctx->zip_href, cur_dir, sizeof(cur_dir));
                    build_normalized_zip_path(cur_dir, raw_href, norm_target, sizeof(norm_target));
                }

                char ep_type[64] = {0};
                char role_val[64] = {0};
                char cls_val[96] = {0};
                extract_xml_attr(t, tag_end, "type", ep_type, sizeof(ep_type));
                extract_xml_attr(t, tag_end, "role", role_val, sizeof(role_val));
                extract_xml_attr(t, tag_end, "class", cls_val, sizeof(cls_val));

                bool is_back = str_has_token(ep_type, "backlink") ||
                               str_iequals(role_val, "doc-backlink") ||
                               (str_ifind(cls_val, "backlink") != NULL);
                bool is_nref = str_has_token(ep_type, "noteref") ||
                               str_iequals(role_val, "doc-noteref") ||
                               (str_ifind(cls_val, "noteref") != NULL) ||
                               (str_ifind(cls_val, "fnref") != NULL) ||
                               (str_ifind(cls_val, "footnote") != NULL) ||
                               (str_ifind(cls_val, "endnote") != NULL);

                ctx->in_link = true;
                ctx->link_is_noteref = is_nref;
                ctx->link_is_backlink = is_back;
                ctx->link_in_sup = (ctx->sup_depth > 0);
                ctx->link_pos = ctx->chapter_start_byte + ctx->bytes_emitted_this_spine;
                buf_append_str(ctx->link_href, 0, sizeof(ctx->link_href), norm_target);
                buf_append_str(ctx->link_frag, 0, sizeof(ctx->link_frag), frag);
                buf_append_str(ctx->link_src_id, 0, sizeof(ctx->link_src_id), id_val[0] ? id_val : name_val);
                ctx->link_text[0] = '\0';
                ctx->link_text_len = 0;
            }
        }
        return;
    } else if (tag_name_is(t, tag_len, "/a")) {
        xs_finalize_link(job, ctx);
        return;
    }

    if (tag_len >= 2 && (t[0] == 'h' || t[0] == 'H') && (t[1] >= '1' && t[1] <= '3') &&
        (tag_len == 2 || t[2] == ' ' || t[2] == '\t' || t[2] == '\r' || t[2] == '\n' || t[2] == '/')) {
        if (!is_self_closing) {
            xs_break_paragraph(job, ctx);
            ctx->in_heading_block = true;
            ctx->heading_has_text = false;
            ctx->capture_title = (ctx->detected_title[0] == '\0');
        }
    } else if (tag_len >= 3 && t[0] == '/' && (t[1] == 'h' || t[1] == 'H') && (t[2] >= '1' && t[2] <= '3')) {
        if (ctx->in_heading_block && ctx->heading_has_text) {
            while (ctx->out_len > 0 && ctx->out_buf[ctx->out_len - 1] == ' ') {
                ctx->out_len--;
                if (ctx->bytes_emitted_this_spine > 0) ctx->bytes_emitted_this_spine--;
            }
            xs_put_byte(job, ctx, '*');
        }
        ctx->in_heading_block = false;
        ctx->heading_has_text = false;
        ctx->capture_title = false;
        xs_break_paragraph(job, ctx);
    } else if ((tag_len >= 2 && (t[0] == 'h' || t[0] == 'H') && (t[1] >= '4' && t[1] <= '6') &&
                (tag_len == 2 || t[2] == ' ' || t[2] == '\t' || t[2] == '\r' || t[2] == '\n' || t[2] == '/')) ||
               (tag_len >= 3 && t[0] == '/' && (t[1] == 'h' || t[1] == 'H') && (t[2] >= '4' && t[2] <= '6'))) {
        xs_break_paragraph(job, ctx);
    } else if (tag_name_is(t, tag_len, "hr")) {
        xs_break_paragraph(job, ctx);
        xs_put_bytes(job, ctx, "* * *\n\n", 7);
        ctx->consecutive_newlines = 2;
        ctx->last_was_space = true;
    } else if (tag_name_is(t, tag_len, "img") || tag_name_is(t, tag_len, "image")) {
        if (ctx->nav_depth > 0 || ctx->note_def_depth > 0) return;
        char raw_src[MAX_PATH_LEN] = {0};
        if (tag_name_is(t, tag_len, "img")) {
            extract_xml_attr(t, tag_end, "src", raw_src, sizeof(raw_src));
        } else {
            extract_xml_attr(t, tag_end, "href", raw_src, sizeof(raw_src));
        }
        char raw_alt[96] = {0};
        extract_xml_attr(t, tag_end, "alt", raw_alt, sizeof(raw_alt));
        /* Sanitize optional alt text: strip control chars, pipes, and collapse whitespace */
        char clean_alt[84] = {0};
        size_t calen = 0;
        bool prev_sp = true;
        for (size_t ai = 0; raw_alt[ai] != '\0' && calen + 1 < sizeof(clean_alt); ai++) {
            unsigned char ch = (unsigned char)raw_alt[ai];
            if (ch < 0x20 || ch == '\t' || ch == '|') ch = ' ';
            if (ch == ' ') {
                if (!prev_sp) {
                    clean_alt[calen++] = ' ';
                    prev_sp = true;
                }
            } else {
                clean_alt[calen++] = (char)ch;
                prev_sp = false;
            }
        }
        while (calen > 0 && clean_alt[calen - 1] == ' ') calen--;
        clean_alt[calen] = '\0';

        if (!job->skip_images &&
            raw_src[0] != '\0' &&
            !str_istarts_with(raw_src, strlen(raw_src), "http:") &&
            !str_istarts_with(raw_src, strlen(raw_src), "https:") &&
            !str_istarts_with(raw_src, strlen(raw_src), "data:")) {
            char* hash = strchr(raw_src, '#');
            if (hash) *hash = '\0';
            char* qmark = strchr(raw_src, '?');
            if (qmark) *qmark = '\0';

            if (raw_src[0] != '\0' && !str_iends_with(raw_src, ".svg")) {
                char cur_dir[MAX_PATH_LEN];
                char norm_src[MAX_PATH_LEN] = {0};
                get_dir_prefix(ctx->zip_href, cur_dir, sizeof(cur_dir));
                build_normalized_zip_path(cur_dir, raw_src, norm_src, sizeof(norm_src));
                int img_id = find_or_add_book_image(job, norm_src);
                if (img_id > 0) {
                    xs_break_paragraph(job, ctx);
                    char marker[128];
                    size_t mlen = 0;
                    marker[mlen++] = '\x06';
                    mlen = buf_append_str(marker, mlen, sizeof(marker), "IMG:");
                    mlen = buf_append_uint(marker, mlen, sizeof(marker), (uint32_t)img_id);
                    if (calen > 0) {
                        mlen = buf_append_str(marker, mlen, sizeof(marker), "|");
                        mlen = buf_append_str(marker, mlen, sizeof(marker), clean_alt);
                    }
                    mlen = buf_append_str(marker, mlen, sizeof(marker), "\n\n");
                    xs_put_bytes(job, ctx, marker, mlen);
                    ctx->consecutive_newlines = 2;
                    ctx->last_was_space = true;
                    return;
                }
            }
        }
        if (calen > 0) {
            xs_break_paragraph(job, ctx);
            char fb[104];
            size_t flen = 0;
            flen = buf_append_str(fb, flen, sizeof(fb), "[");
            flen = buf_append_str(fb, flen, sizeof(fb), clean_alt);
            flen = buf_append_str(fb, flen, sizeof(fb), "]\n\n");
            xs_put_bytes(job, ctx, fb, flen);
            ctx->consecutive_newlines = 2;
            ctx->last_was_space = true;
        }
    } else if (tag_name_is(t, tag_len, "blockquote")) {
        if (!is_self_closing) {
            xs_break_paragraph(job, ctx);
            ctx->blockquote_depth++;
            ctx->pending_bq_prefix = true;
        }
    } else if (tag_name_is(t, tag_len, "/blockquote")) {
        if (ctx->blockquote_depth > 0) ctx->blockquote_depth--;
        xs_break_paragraph(job, ctx);
        ctx->pending_bq_prefix = (ctx->blockquote_depth > 0);
    } else if (tag_name_is(t, tag_len, "li")) {
        if (!is_self_closing) {
            xs_break_paragraph(job, ctx);
            ctx->pending_li_prefix = true;
        }
    } else if (tag_name_is(t, tag_len, "/li")) {
        ctx->pending_li_prefix = false;
        xs_break_paragraph(job, ctx);
    } else if (tag_name_is(t, tag_len, "/p") || tag_name_is(t, tag_len, "/div") ||
               tag_name_is(t, tag_len, "/section") || tag_name_is(t, tag_len, "/article") ||
               tag_name_is(t, tag_len, "/header") || tag_name_is(t, tag_len, "/footer") ||
               tag_name_is(t, tag_len, "/aside") || tag_name_is(t, tag_len, "/figcaption") ||
               tag_name_is(t, tag_len, "/pre") || tag_name_is(t, tag_len, "/dt") ||
               tag_name_is(t, tag_len, "/dd") || tag_name_is(t, tag_len, "/tr") ||
               tag_name_is(t, tag_len, "br")) {
        xs_break_paragraph(job, ctx);
        if (ctx->blockquote_depth > 0) ctx->pending_bq_prefix = true;
    } else if (tag_name_is(t, tag_len, "em") || tag_name_is(t, tag_len, "i")) {
        if (!is_self_closing) ctx->italic_depth++;
    } else if (tag_name_is(t, tag_len, "/em") || tag_name_is(t, tag_len, "/i")) {
        if (ctx->italic_depth > 0) ctx->italic_depth--;
        if (ctx->italic_depth == 0 && ctx->emitted_italic) {
            xs_put_byte(job, ctx, 0x03);
            ctx->emitted_italic = false;
        }
    } else if (tag_name_is(t, tag_len, "strong") || tag_name_is(t, tag_len, "b")) {
        if (!is_self_closing) ctx->bold_depth++;
    } else if (tag_name_is(t, tag_len, "/strong") || tag_name_is(t, tag_len, "/b")) {
        if (ctx->bold_depth > 0) ctx->bold_depth--;
        if (ctx->bold_depth == 0 && ctx->emitted_bold) {
            xs_put_byte(job, ctx, 0x05);
            ctx->emitted_bold = false;
        }
    }
}

static void xs_flush_pending_entity(EpubJob* job, XhtmlStreamCtx* ctx) {
    for (size_t i = 0; i < ctx->ent_len; i++) {
        xs_emit_decoded_text(job, ctx, &ctx->ent_buf[i], 1);
    }
    ctx->ent_len = 0;
    ctx->mode = XS_TEXT;
}

static void xs_feed_byte(EpubJob* job, XhtmlStreamCtx* ctx, char c) {
    /* Strip optional UTF-8 BOM (0xEF 0xBB 0xBF) at byte 0..2 of stream */
    if (ctx->bom_pos < 3) {
        static const unsigned char BOM[3] = { 0xEF, 0xBB, 0xBF };
        if ((unsigned char)c == BOM[ctx->bom_pos]) {
            ctx->bom_pos++;
            return;
        }
        uint8_t prev = ctx->bom_pos;
        ctx->bom_pos = 3;
        for (uint8_t i = 0; i < prev; i++) {
            char bc = (char)BOM[i];
            xs_emit_decoded_text(job, ctx, &bc, 1);
        }
    }

reprocess:
    switch (ctx->mode) {
        case XS_TEXT:
            if (c == '<') {
                ctx->tag_len = 0;
                ctx->tag_overflow = false;
                ctx->mode = XS_TAG;
            } else if (c == '&') {
                ctx->ent_buf[0] = '&';
                ctx->ent_len = 1;
                ctx->mode = XS_ENTITY;
            } else {
                xs_emit_decoded_text(job, ctx, &c, 1);
            }
            break;

        case XS_TAG:
            if (c == '>') {
                xs_handle_tag(job, ctx);
                ctx->tag_len = 0;
                ctx->tag_overflow = false;
                ctx->mode = XS_TEXT;
            } else {
                if (c == '"') ctx->mode = XS_TAG_DQUOTE;
                else if (c == '\'') ctx->mode = XS_TAG_SQUOTE;
                if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) {
                    ctx->tag_buf[ctx->tag_len++] = c;
                } else {
                    ctx->tag_overflow = true;
                }
                if (ctx->tag_len == 3 && !ctx->tag_overflow &&
                    ctx->tag_buf[0] == '!' && ctx->tag_buf[1] == '-' && ctx->tag_buf[2] == '-') {
                    ctx->tag_len = 0;
                    ctx->mode = XS_COMMENT;
                }
            }
            break;

        case XS_TAG_DQUOTE:
            if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) {
                ctx->tag_buf[ctx->tag_len++] = c;
            } else {
                ctx->tag_overflow = true;
            }
            if (c == '"') ctx->mode = XS_TAG;
            break;

        case XS_TAG_SQUOTE:
            if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) {
                ctx->tag_buf[ctx->tag_len++] = c;
            } else {
                ctx->tag_overflow = true;
            }
            if (c == '\'') ctx->mode = XS_TAG;
            break;

        case XS_COMMENT:
            if (c == '-') ctx->mode = XS_COMMENT_END1;
            break;

        case XS_COMMENT_END1:
            if (c == '-') ctx->mode = XS_COMMENT_END2;
            else ctx->mode = XS_COMMENT;
            break;

        case XS_COMMENT_END2:
            if (c == '>') ctx->mode = XS_TEXT;
            else if (c != '-') ctx->mode = XS_COMMENT;
            break;

        case XS_ENTITY:
            if (c == ';') {
                if (ctx->ent_len + 1 < sizeof(ctx->ent_buf)) {
                    ctx->ent_buf[ctx->ent_len++] = ';';
                }
                char seq[4] = {0};
                size_t consumed = 0;
                int seq_len = decode_html_entity(ctx->ent_buf, ctx->ent_len, seq, &consumed);
                ctx->ent_len = 0;
                ctx->mode = XS_TEXT;
                if (seq_len > 0) {
                    xs_emit_decoded_text(job, ctx, seq, seq_len);
                }
            } else if (c == '<' || c == '&' || c == ' ' || c == '\t' || c == '\r' || c == '\n' ||
                       ctx->ent_len >= 11) {
                xs_flush_pending_entity(job, ctx);
                goto reprocess;
            } else {
                ctx->ent_buf[ctx->ent_len++] = c;
            }
            break;
    }
}

/* Advances streaming extraction of the current spine item by up to
 * `XHTML_STEP_BUDGET_BYTES` (256 KB) per frame. Normal chapters finish in 1 frame;
 * multi-megabyte single-file omnibuses smoothly yield across frames with zero
 * watchdog risk and fixed ~34 KB RAM usage. */
static void step_stream_spine_chapter(EpubJob* job) {
    if (!job->stream_ctx) {
        job->current_spine_idx++;
        return;
    }

    const char* zip_href = job->spine[job->current_spine_idx].href;
    XhtmlStreamCtx* ctx = job->stream_ctx;

    if (!job->active_iter) {
        int file_idx = mz_zip_reader_locate_file(&job->zip, zip_href, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
        if (file_idx < 0) file_idx = mz_zip_reader_locate_file(&job->zip, zip_href, NULL, 0);
        if (file_idx < 0) {
            job->current_spine_idx++;
            return;
        }
        job->active_iter = mz_zip_reader_extract_iter_new(&job->zip, (mz_uint)file_idx, 0);
        if (!job->active_iter) {
            job->current_spine_idx++;
            return;
        }

        memset(ctx, 0, sizeof(*ctx));
        ctx->mode = XS_TEXT;
        ctx->last_was_space = true;
        ctx->consecutive_newlines = 2;
        ctx->chapter_start_byte = job->total_bytes_written;
        ctx->zip_href = zip_href;
        ctx->has_frag_tocs = spine_has_fragment_tocs(job, zip_href);
        ctx->first_chapter_idx_this_spine = job->chapter_count;
        ctx->first_note_idx_this_spine = job->note_count;
    }

    size_t read_this_frame = 0;
    bool eof_reached = false;
    while (read_this_frame < XHTML_STEP_BUDGET_BYTES) {
        size_t got = mz_zip_reader_extract_iter_read(job->active_iter, ctx->in_buf, XHTML_STREAM_IN_BUF);
        if (got == 0) {
            eof_reached = true;
            break;
        }
        for (size_t i = 0; i < got; i++) {
            xs_feed_byte(job, ctx, ctx->in_buf[i]);
        }
        read_this_frame += got;
        if (ctx->io_error) {
            eof_reached = true;
            break;
        }
    }

    if (!eof_reached) {
        /* Large single-file XHTML chapter: resume next Playdate frame */
        return;
    }

    mz_zip_reader_extract_iter_free(job->active_iter);
    job->active_iter = NULL;

    if (ctx->mode == XS_ENTITY && ctx->ent_len > 0) {
        xs_flush_pending_entity(job, ctx);
    }
    xs_finalize_link(job, ctx);
    xs_close_inline_styles(job, ctx);
    while (ctx->title_len > 0 && ctx->detected_title[ctx->title_len - 1] == ' ') {
        ctx->detected_title[--ctx->title_len] = '\0';
    }

    if (ctx->bytes_emitted_this_spine == 0 || ctx->io_error) {
        /* Roll back any anchor chapters or footnotes recorded inside an empty/unreadable document */
        job->chapter_count = ctx->first_chapter_idx_this_spine;
        job->note_count = ctx->first_note_idx_this_spine;
        ctx->out_len = 0;
        job->current_spine_idx++;
        return;
    }

    /* Finalize chapter entry list for this spine document */
    if (ctx->matched_frag_chapters > 0) {
        /* If a whole-file TOC entry exists and text preceded the first fragment anchor, include it */
        const char* file_toc = lookup_toc_file_title(job, zip_href, false);
        if (file_toc && file_toc[0] != '\0') {
            int first_idx = ctx->first_chapter_idx_this_spine;
            if (first_idx < job->chapter_count &&
                job->chapters[first_idx].byte_index > ctx->chapter_start_byte) {
                insert_chapter_at(job, first_idx, file_toc, ctx->chapter_start_byte);
            }
        }
    } else {
        const char* toc_title = lookup_toc_file_title(job, zip_href, true);
        if (toc_title && toc_title[0] != '\0') {
            add_chapter_entry(job, toc_title, ctx->chapter_start_byte);
        } else if (ctx->detected_title[0] != '\0') {
            add_chapter_entry(job, ctx->detected_title, ctx->chapter_start_byte);
        } else {
            char fallback[MAX_TITLE_LEN];
            size_t spos = buf_append_str(fallback, 0, sizeof(fallback), "Section ");
            buf_append_uint(fallback, spos, sizeof(fallback), (uint32_t)(job->chapter_count + 1));
            add_chapter_entry(job, fallback, ctx->chapter_start_byte);
        }
    }

    xs_flush(job, ctx);
    if (!ctx->io_error) {
        if (pd->file->write(job->temp_txt_file, "\n\n", 2) != 2) {
            ctx->io_error = true;
        } else {
            job->total_bytes_written += ctx->bytes_emitted_this_spine + 2;
        }
    }
    if (ctx->io_error) {
        job->io_error = true;
    }
    job->current_spine_idx++;
}

/* ==========================================================================
 * 4C. POST-SPINE STREAMING FOOTNOTE TARGET RESOLVER
 * ========================================================================== */
static void nr_append_text(NoteResolveCtx* ctx, const char* seq, int seq_len) {
    if (!ctx->capturing || ctx->waiting_for_block || ctx->in_ignored_block ||
        ctx->backlink_depth > 0 || seq_len <= 0) return;
    if (seq_len == 1 && (unsigned char)seq[0] >= 1 && (unsigned char)seq[0] <= 6) return;

    if (seq_len == 1 && (seq[0] == ' ' || seq[0] == '\t' || seq[0] == '\r' || seq[0] == '\n')) {
        if (!ctx->capture_last_space && ctx->capture_len > 0 && ctx->capture_len + 1 < MAX_NOTE_TEXT_LEN) {
            ctx->capture_buf[ctx->capture_len++] = ' ';
            ctx->capture_last_space = true;
        }
        return;
    }

    if (ctx->capture_len + (size_t)seq_len >= MAX_NOTE_TEXT_LEN) {
        ctx->capture_truncated = true;
        return;
    }
    for (int i = 0; i < seq_len; i++) {
        ctx->capture_buf[ctx->capture_len++] = seq[i];
    }
    ctx->capture_last_space = false;
}

static bool nr_store_in_arena(EpubJob* job, const char* text, size_t len, uint32_t* out_off, uint16_t* out_len) {
    if (len == 0) return false;
    if (job->note_arena_len + len > MAX_NOTE_ARENA_BYTES) return false;
    if (job->note_arena_len + len > job->note_arena_cap) {
        size_t new_cap = (job->note_arena_cap == 0) ? 4096 : (job->note_arena_cap * 2);
        while (new_cap < job->note_arena_len + len) new_cap *= 2;
        if (new_cap > MAX_NOTE_ARENA_BYTES) new_cap = MAX_NOTE_ARENA_BYTES;
        char* grown = (char*)pd->system->realloc(job->note_arena, new_cap);
        if (!grown) return false;
        job->note_arena = grown;
        job->note_arena_cap = new_cap;
    }
    *out_off = (uint32_t)job->note_arena_len;
    *out_len = (uint16_t)len;
    memcpy(job->note_arena + job->note_arena_len, text, len);
    job->note_arena_len += len;
    return true;
}

static void nr_commit_capture(EpubJob* job, NoteResolveCtx* ctx) {
    if (!ctx->capturing) return;
    ctx->capturing = false;
    ctx->waiting_for_block = false;

    size_t len = ctx->capture_len;
    while (len > 0 && (ctx->capture_buf[len - 1] == ' ' || ctx->capture_buf[len - 1] == '\n')) len--;
    ctx->capture_buf[len] = '\0';
    if (len == 0) return;

    const char* p = ctx->capture_buf;
    while (*p == ' ' || *p == '\n') p++;

    /* Strip redundant leading footnote marker (matching ref->mark, e.g. "*", "1.", "[1]", "↑", "↩") */
    const char* ref_mark = (ctx->capture_note_idx >= 0 && ctx->capture_note_idx < job->note_count)
        ? job->notes[ctx->capture_note_idx].mark : "";
    size_t mlen = strlen(ref_mark);
    if (mlen > 0 && strncmp(p, ref_mark, mlen) == 0) {
        const char* after = p + mlen;
        if (*after == '.' || *after == ')' || *after == ':' || *after == ']') after++;
        if (*after == ' ' || *after == '\t') {
            while (*after == ' ' || *after == '\t') after++;
            p = after;
        }
    } else if (p[0] == '*' && p[1] == ' ') {
        p += 2;
        while (*p == ' ') p++;
    }
    /* Strip leading back-link arrow U+2191 (↑), U+21A9 (↩), U+2190 (←) */
    if ((unsigned char)p[0] == 0xE2 && (unsigned char)p[1] == 0x86 &&
        ((unsigned char)p[2] == 0x91 || (unsigned char)p[2] == 0xA9 || (unsigned char)p[2] == 0x90)) {
        p += 3;
        while (*p == ' ') p++;
    }

    size_t final_len = strlen(p);
    /* Strip trailing back-link arrow U+2191 / U+21A9 / U+2190 */
    while (final_len >= 3 &&
           (unsigned char)p[final_len - 3] == 0xE2 && (unsigned char)p[final_len - 2] == 0x86 &&
           ((unsigned char)p[final_len - 1] == 0x91 || (unsigned char)p[final_len - 1] == 0xA9 ||
            (unsigned char)p[final_len - 1] == 0x90)) {
        final_len -= 3;
        while (final_len > 0 && p[final_len - 1] == ' ') final_len--;
    }
    if (final_len == 0) return;

    char out_tmp[MAX_NOTE_TEXT_LEN + 8];
    if (final_len > MAX_NOTE_TEXT_LEN) final_len = MAX_NOTE_TEXT_LEN;
    if (ctx->capture_truncated) {
        size_t max_body = (MAX_NOTE_TEXT_LEN > 3) ? (MAX_NOTE_TEXT_LEN - 3) : 0;
        if (final_len > max_body) {
            final_len = max_body;
        }
        /* Ensure we never leave a truncated multi-byte UTF-8 sequence at p[0..final_len-1]
         * (either from max_body clamping or from nr_append_text hitting MAX_NOTE_TEXT_LEN
         * mid-character while streaming raw UTF-8 bytes). */
        if (final_len > 0) {
            size_t back = final_len;
            while (back > 0 && (((unsigned char)p[back - 1] & 0xC0) == 0x80)) {
                back--;
            }
            if (back > 0) {
                unsigned char lead = (unsigned char)p[back - 1];
                size_t expected = 1;
                if ((lead & 0xE0) == 0xC0) expected = 2;
                else if ((lead & 0xF0) == 0xE0) expected = 3;
                else if ((lead & 0xF8) == 0xF0) expected = 4;
                if (final_len - (back - 1) < expected) {
                    final_len = back - 1;
                }
            }
        }
        while (final_len > 0 && (p[final_len - 1] == ' ' || p[final_len - 1] == '\n')) {
            final_len--;
        }
    }
    memcpy(out_tmp, p, final_len);
    if (ctx->capture_truncated && final_len + 3 <= MAX_NOTE_TEXT_LEN) {
        out_tmp[final_len++] = '.';
        out_tmp[final_len++] = '.';
        out_tmp[final_len++] = '.';
    }
    out_tmp[final_len] = '\0';

    uint32_t arena_off = 0;
    uint16_t arena_len = 0;
    if (!nr_store_in_arena(job, out_tmp, final_len, &arena_off, &arena_len)) return;

    /* Assign resolved body to every FootnoteRef pointing to this (target_file_idx, capture_frag) */
    for (int i = 0; i < job->note_count; i++) {
        if (job->notes[i].target_file_idx == ctx->target_file_idx &&
            job->notes[i].text_len == 0 &&
            str_iequals(job->notes[i].target_frag, ctx->capture_frag)) {
            job->notes[i].text_off = arena_off;
            job->notes[i].text_len = arena_len;
        }
    }
}

static int nr_find_unresolved_ref(const EpubJob* job, int target_file_idx, const char* frag) {
    for (int i = 0; i < job->note_count; i++) {
        if (job->notes[i].target_file_idx == target_file_idx &&
            job->notes[i].text_len == 0 &&
            str_iequals(job->notes[i].target_frag, frag)) {
            return i;
        }
    }
    return -1;
}

static void nr_handle_tag(EpubJob* job, NoteResolveCtx* ctx) {
    if (ctx->tag_len == 0) return;
    ctx->tag_buf[ctx->tag_len] = '\0';
    const char* t = ctx->tag_buf;
    size_t tag_len = ctx->tag_len;
    while (tag_len > 0 && (*t == ' ' || *t == '\t' || *t == '\r' || *t == '\n')) {
        t++;
        tag_len--;
    }
    if (tag_len == 0) return;

    bool is_self_closing = (t[tag_len - 1] == '/');

    if (tag_name_is(t, tag_len, "head") || tag_name_is(t, tag_len, "style") ||
        tag_name_is(t, tag_len, "script") || tag_name_is(t, tag_len, "title")) {
        if (!is_self_closing) ctx->in_ignored_block = true;
        return;
    }
    if (tag_name_is(t, tag_len, "/head") || tag_name_is(t, tag_len, "/style") ||
        tag_name_is(t, tag_len, "/script") || tag_name_is(t, tag_len, "/title")) {
        ctx->in_ignored_block = false;
        return;
    }
    if (ctx->in_ignored_block) return;

    bool is_block_open = (t[0] != '/' && is_note_block_open_tag(t, tag_len));
    bool is_block_close = (t[0] == '/' && is_note_block_close_tag(t, tag_len));
    bool is_leaf_open = (t[0] != '/' && is_note_leaf_block_open_tag(t, tag_len));
    bool is_leaf_close = (t[0] == '/' && is_note_leaf_block_close_tag(t, tag_len));

    if (is_block_open && !is_self_closing) {
        ctx->open_block_depth++;
        if (is_leaf_open) ctx->leaf_block_depth++;
        if (ctx->capturing && ctx->waiting_for_block) {
            ctx->waiting_for_block = false;
            ctx->capture_uses_leaf_depth = false;
            ctx->capture_end_depth = ctx->open_block_depth;
        }
    }

    /* Check if this opening tag matches a requested footnote target id/name (or empty-frag whole file) */
    if (t[0] != '/' && t[0] != '!' && t[0] != '?') {
        const char* tag_end = t + tag_len;
        char id_val[MAX_NOTE_FRAG_LEN] = {0};
        char name_val[MAX_NOTE_FRAG_LEN] = {0};
        extract_xml_attr(t, tag_end, "id", id_val, sizeof(id_val));
        extract_xml_attr(t, tag_end, "name", name_val, sizeof(name_val));

        int match_idx = -1;
        const char* matched_frag = NULL;
        if (id_val[0] != '\0') {
            match_idx = nr_find_unresolved_ref(job, ctx->target_file_idx, id_val);
            if (match_idx >= 0) matched_frag = id_val;
        }
        if (match_idx < 0 && name_val[0] != '\0' && strcmp(name_val, id_val) != 0) {
            match_idx = nr_find_unresolved_ref(job, ctx->target_file_idx, name_val);
            if (match_idx >= 0) matched_frag = name_val;
        }
        /* Support whole-file EPUB3 noteref (empty fragment) starting at first block tag */
        if (match_idx < 0 && !ctx->capturing && is_block_open) {
            match_idx = nr_find_unresolved_ref(job, ctx->target_file_idx, "");
            if (match_idx >= 0) matched_frag = "";
        }

        if (match_idx >= 0 && matched_frag != NULL) {
            if (ctx->capturing) nr_commit_capture(job, ctx);
            ctx->capturing = true;
            ctx->capture_note_idx = match_idx;
            buf_append_str(ctx->capture_frag, 0, sizeof(ctx->capture_frag), matched_frag);
            ctx->capture_len = 0;
            ctx->capture_last_space = true;
            ctx->capture_truncated = false;

            if (is_block_open && !is_self_closing) {
                ctx->waiting_for_block = false;
                ctx->capture_uses_leaf_depth = false;
                ctx->capture_end_depth = ctx->open_block_depth;
            } else if (ctx->leaf_block_depth > 0) {
                /* Inline anchor inside an open <p>/<li>/<dd> prose block */
                ctx->waiting_for_block = false;
                ctx->capture_uses_leaf_depth = true;
                ctx->capture_end_depth = ctx->leaf_block_depth;
            } else {
                /* Empty anchor placed right before the footnote <p> block (even inside a wrapper <div>/<section>) */
                ctx->waiting_for_block = true;
                ctx->capture_uses_leaf_depth = false;
                ctx->capture_end_depth = 1;
            }
        }

        /* Skip text inside explicit back-link anchors (e.g. <a epub:type="backlink">Back</a>) */
        if (!is_self_closing && tag_name_is(t, tag_len, "a")) {
            char ep_type[64] = {0};
            char role_val[64] = {0};
            char cls_val[96] = {0};
            extract_xml_attr(t, tag_end, "epub:type", ep_type, sizeof(ep_type));
            extract_xml_attr(t, tag_end, "role", role_val, sizeof(role_val));
            extract_xml_attr(t, tag_end, "class", cls_val, sizeof(cls_val));
            if (str_has_token(ep_type, "backlink") ||
                str_iequals(role_val, "doc-backlink") ||
                (str_ifind(cls_val, "backlink") != NULL)) {
                ctx->backlink_depth++;
            }
        }
    } else if (tag_name_is(t, tag_len, "/a")) {
        if (ctx->backlink_depth > 0) ctx->backlink_depth--;
    }

    if (ctx->capturing && !ctx->waiting_for_block &&
        (tag_name_is(t, tag_len, "/p") || tag_name_is(t, tag_len, "br"))) {
        if (ctx->capture_len > 0 && ctx->capture_buf[ctx->capture_len - 1] != '\n' &&
            ctx->capture_len + 1 < MAX_NOTE_TEXT_LEN) {
            while (ctx->capture_len > 0 && ctx->capture_buf[ctx->capture_len - 1] == ' ') ctx->capture_len--;
            ctx->capture_buf[ctx->capture_len++] = '\n';
            ctx->capture_last_space = true;
        }
    }

    if (is_block_close) {
        if (ctx->open_block_depth > 0) ctx->open_block_depth--;
        if (is_leaf_close && ctx->leaf_block_depth > 0) ctx->leaf_block_depth--;
        if (ctx->capturing && !ctx->waiting_for_block) {
            int tracked_depth = ctx->capture_uses_leaf_depth ? ctx->leaf_block_depth : ctx->open_block_depth;
            if (tracked_depth < ctx->capture_end_depth) {
                nr_commit_capture(job, ctx);
            }
        }
    }
}

static void nr_flush_entity(NoteResolveCtx* ctx) {
    for (size_t i = 0; i < ctx->ent_len; i++) {
        nr_append_text(ctx, &ctx->ent_buf[i], 1);
    }
    ctx->ent_len = 0;
    ctx->mode = XS_TEXT;
}

static void nr_feed_byte(EpubJob* job, NoteResolveCtx* ctx, char c) {
    if (ctx->bom_pos < 3) {
        static const unsigned char BOM[3] = { 0xEF, 0xBB, 0xBF };
        if ((unsigned char)c == BOM[ctx->bom_pos]) {
            ctx->bom_pos++;
            return;
        }
        ctx->bom_pos = 3;
    }

reprocess_nr:
    switch (ctx->mode) {
        case XS_TEXT:
            if (c == '<') {
                ctx->tag_len = 0;
                ctx->tag_overflow = false;
                ctx->mode = XS_TAG;
            } else if (c == '&') {
                ctx->ent_buf[0] = '&';
                ctx->ent_len = 1;
                ctx->mode = XS_ENTITY;
            } else {
                nr_append_text(ctx, &c, 1);
            }
            break;
        case XS_TAG:
            if (c == '>') {
                nr_handle_tag(job, ctx);
                ctx->tag_len = 0;
                ctx->tag_overflow = false;
                ctx->mode = XS_TEXT;
            } else {
                if (c == '"') ctx->mode = XS_TAG_DQUOTE;
                else if (c == '\'') ctx->mode = XS_TAG_SQUOTE;
                if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) {
                    ctx->tag_buf[ctx->tag_len++] = c;
                } else {
                    ctx->tag_overflow = true;
                }
                if (ctx->tag_len == 3 && !ctx->tag_overflow &&
                    ctx->tag_buf[0] == '!' && ctx->tag_buf[1] == '-' && ctx->tag_buf[2] == '-') {
                    ctx->tag_len = 0;
                    ctx->mode = XS_COMMENT;
                }
            }
            break;
        case XS_TAG_DQUOTE:
            if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) ctx->tag_buf[ctx->tag_len++] = c;
            else ctx->tag_overflow = true;
            if (c == '"') ctx->mode = XS_TAG;
            break;
        case XS_TAG_SQUOTE:
            if (ctx->tag_len + 1 < XHTML_TAG_BUF_MAX) ctx->tag_buf[ctx->tag_len++] = c;
            else ctx->tag_overflow = true;
            if (c == '\'') ctx->mode = XS_TAG;
            break;
        case XS_COMMENT:
            if (c == '-') ctx->mode = XS_COMMENT_END1;
            break;
        case XS_COMMENT_END1:
            if (c == '-') ctx->mode = XS_COMMENT_END2;
            else ctx->mode = XS_COMMENT;
            break;
        case XS_COMMENT_END2:
            if (c == '>') ctx->mode = XS_TEXT;
            else if (c != '-') ctx->mode = XS_COMMENT;
            break;
        case XS_ENTITY:
            if (c == ';') {
                if (ctx->ent_len + 1 < sizeof(ctx->ent_buf)) ctx->ent_buf[ctx->ent_len++] = ';';
                char seq[4] = {0};
                size_t consumed = 0;
                int seq_len = decode_html_entity(ctx->ent_buf, ctx->ent_len, seq, &consumed);
                ctx->ent_len = 0;
                ctx->mode = XS_TEXT;
                if (seq_len > 0) nr_append_text(ctx, seq, seq_len);
            } else if (c == '<' || c == '&' || c == ' ' || c == '\t' || c == '\r' || c == '\n' ||
                       ctx->ent_len >= 11) {
                nr_flush_entity(ctx);
                goto reprocess_nr;
            } else {
                ctx->ent_buf[ctx->ent_len++] = c;
            }
            break;
    }
}

static void step_resolve_footnote_file(EpubJob* job) {
    if (!job->resolve_ctx) {
        /* Free spine stream_ctx before allocating smaller resolve_ctx to keep peak RAM flat */
        if (job->stream_ctx) {
            pd_free(job->stream_ctx);
            job->stream_ctx = NULL;
        }
        job->resolve_ctx = (NoteResolveCtx*)pd_calloc(1, sizeof(NoteResolveCtx));
        if (!job->resolve_ctx) {
            job->current_note_target_idx = job->note_target_count;
            return;
        }
    }

    int t_idx = job->current_note_target_idx;
    const char* target_href = job->note_targets[t_idx].href;
    NoteResolveCtx* ctx = job->resolve_ctx;

    if (!job->active_iter) {
        int file_idx = mz_zip_reader_locate_file(&job->zip, target_href, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
        if (file_idx < 0) file_idx = mz_zip_reader_locate_file(&job->zip, target_href, NULL, 0);
        if (file_idx < 0) {
            job->current_note_target_idx++;
            return;
        }
        job->active_iter = mz_zip_reader_extract_iter_new(&job->zip, (mz_uint)file_idx, 0);
        if (!job->active_iter) {
            job->current_note_target_idx++;
            return;
        }
        memset(ctx, 0, sizeof(*ctx));
        ctx->mode = XS_TEXT;
        ctx->target_file_idx = t_idx;
    }

    size_t read_this_frame = 0;
    bool eof_reached = false;
    while (read_this_frame < XHTML_STEP_BUDGET_BYTES) {
        size_t got = mz_zip_reader_extract_iter_read(job->active_iter, ctx->in_buf, XHTML_STREAM_IN_BUF);
        if (got == 0) {
            eof_reached = true;
            break;
        }
        for (size_t i = 0; i < got; i++) {
            nr_feed_byte(job, ctx, ctx->in_buf[i]);
        }
        read_this_frame += got;
    }

    if (!eof_reached) return;

    mz_zip_reader_extract_iter_free(job->active_iter);
    job->active_iter = NULL;

    if (ctx->mode == XS_ENTITY && ctx->ent_len > 0) nr_flush_entity(ctx);
    if (ctx->capturing) nr_commit_capture(job, ctx);
    job->current_note_target_idx++;
}

/* ==========================================================================
 * 4C. INLINE EPUB IMAGE CONVERTER (STBI -> 1-BIT MSB -> ZLIB -> BASE64)
 * ==========================================================================
 * Decodes 2-channel Gray+Alpha pixels, composites transparent backgrounds over
 * white (#FFFFFF), auto-trims pure-white margins, downscales to fit Playdate's
 * 348x184 safe reading viewport using ink-preserving box averaging, applies
 * crisp thresholding for high-contrast line art / handwritten notes or Atkinson
 * dithering for shaded artwork, packs 1-bit MSB rows, and zlib-deflates via
 * heap-backed `mz_deflateInit`.
 */
static inline uint8_t composite_ga_over_white(uint8_t gray, uint8_t alpha) {
    if (alpha == 255) return gray;
    if (alpha == 0) return 255;
    return (uint8_t)(((uint32_t)gray * (uint32_t)alpha + 255u * (uint32_t)(255 - alpha) + 127u) / 255u);
}

static FOLIO_NOINLINE bool encode_gray_alpha_to_1bit_b64(
    const uint8_t* ga_pixels, int src_w, int src_h,
    uint16_t* out_w, uint16_t* out_h,
    char** out_b64, size_t* out_b64_len) {
    if (!ga_pixels || src_w <= 0 || src_h <= 0 || !out_w || !out_h || !out_b64 || !out_b64_len) {
        return false;
    }

    /* Pass 1: find non-white content bounding box (auto-trim blank margins) */
    int min_x = src_w, min_y = src_h, max_x = -1, max_y = -1;
    for (int y = 0; y < src_h; y++) {
        const uint8_t* row = ga_pixels + (size_t)y * (size_t)src_w * 2;
        for (int x = 0; x < src_w; x++) {
            uint8_t g = composite_ga_over_white(row[x * 2], row[x * 2 + 1]);
            if (g < 248) {
                if (x < min_x) min_x = x;
                if (x > max_x) max_x = x;
                if (y < min_y) min_y = y;
                if (y > max_y) max_y = y;
            }
        }
    }
    if (max_x < min_x || max_y < min_y) {
        return false; /* Completely blank white spacer image */
    }

    int crop_x0 = (min_x >= 2) ? (min_x - 2) : 0;
    int crop_y0 = (min_y >= 2) ? (min_y - 2) : 0;
    int crop_x1 = (max_x + 2 < src_w) ? (max_x + 2) : (src_w - 1);
    int crop_y1 = (max_y + 2 < src_h) ? (max_y + 2) : (src_h - 1);
    int crop_w = crop_x1 - crop_x0 + 1;
    int crop_h = crop_y1 - crop_y0 + 1;

    int dst_w = crop_w;
    int dst_h = crop_h;
    if (dst_w > MAX_IMAGE_OUT_W || dst_h > MAX_IMAGE_OUT_H) {
        /* Fit uniformly within MAX_IMAGE_OUT_W x MAX_IMAGE_OUT_H without upscaling */
        if ((int64_t)crop_w * MAX_IMAGE_OUT_H >= (int64_t)crop_h * MAX_IMAGE_OUT_W) {
            dst_w = MAX_IMAGE_OUT_W;
            dst_h = (int)(((int64_t)crop_h * MAX_IMAGE_OUT_W + crop_w / 2) / crop_w);
        } else {
            dst_h = MAX_IMAGE_OUT_H;
            dst_w = (int)(((int64_t)crop_w * MAX_IMAGE_OUT_H + crop_h / 2) / crop_h);
        }
    }
    if (dst_w < 1) dst_w = 1;
    if (dst_h < 1) dst_h = 1;
    if (dst_w > MAX_IMAGE_OUT_W) dst_w = MAX_IMAGE_OUT_W;
    if (dst_h > MAX_IMAGE_OUT_H) dst_h = MAX_IMAGE_OUT_H;

    size_t total_px = (size_t)dst_w * (size_t)dst_h;
    uint8_t* scaled = (uint8_t*)pd_malloc(total_px);
    if (!scaled) return false;

    /* Pass 2: ink-preserving area box-downscale directly from Gray+Alpha source */
    size_t extreme_count = 0;
    for (int dy = 0; dy < dst_h; dy++) {
        int sy0 = crop_y0 + (int)(((int64_t)dy * crop_h) / dst_h);
        int sy1 = crop_y0 + (int)(((int64_t)(dy + 1) * crop_h) / dst_h);
        if (sy1 <= sy0) sy1 = sy0 + 1;
        if (sy1 > crop_y0 + crop_h) sy1 = crop_y0 + crop_h;

        for (int dx = 0; dx < dst_w; dx++) {
            int sx0 = crop_x0 + (int)(((int64_t)dx * crop_w) / dst_w);
            int sx1 = crop_x0 + (int)(((int64_t)(dx + 1) * crop_w) / dst_w);
            if (sx1 <= sx0) sx1 = sx0 + 1;
            if (sx1 > crop_x0 + crop_w) sx1 = crop_x0 + crop_w;

            uint32_t sum = 0;
            uint32_t cnt = 0;
            uint8_t min_v = 255;
            for (int sy = sy0; sy < sy1; sy++) {
                const uint8_t* srow = ga_pixels + (size_t)sy * (size_t)src_w * 2;
                for (int sx = sx0; sx < sx1; sx++) {
                    uint8_t g = composite_ga_over_white(srow[sx * 2], srow[sx * 2 + 1]);
                    sum += g;
                    cnt++;
                    if (g < min_v) min_v = g;
                }
            }
            uint8_t avg = (cnt > 0) ? (uint8_t)(sum / cnt) : 255;
            /* Preserve thin handwritten ink strokes when downscaling */
            uint8_t v = (cnt > 1 && min_v < 96)
                ? (uint8_t)(((uint32_t)avg * 7u + (uint32_t)min_v * 3u) / 10u)
                : avg;
            scaled[(size_t)dy * (size_t)dst_w + (size_t)dx] = v;
            if (v <= 48 || v >= 208) extreme_count++;
        }
    }

    /* Pass 3 & 4: high-contrast line art threshold vs Atkinson dithering -> 1-bit MSB.
     * Skip overly large, heavily shaded/detailed illustrations (e.g. full-page engravings
     * or photos) that do not translate well to Playdate's 1-bit screen, while always
     * keeping crisp handwritten notes, typography, and compact vignettes. */
    bool is_line_art = ((uint64_t)extreme_count * 100u >= (uint64_t)total_px * 72u);
    if (!is_line_art && total_px > MAX_SHADED_IMAGE_PX) {
        pd_free(scaled);
        return false;
    }
    size_t row_bytes = (size_t)((dst_w + 7) / 8);
    size_t raw_bytes = row_bytes * (size_t)dst_h;
    uint8_t* raw = (uint8_t*)pd_malloc(raw_bytes);
    if (!raw) {
        pd_free(scaled);
        return false;
    }
    memset(raw, 0xFF, raw_bytes); /* bit 1 = white, bit 0 = black */

    if (is_line_art) {
        for (int y = 0; y < dst_h; y++) {
            const uint8_t* srow = scaled + (size_t)y * (size_t)dst_w;
            uint8_t* drow = raw + (size_t)y * row_bytes;
            for (int x = 0; x < dst_w; x++) {
                if (srow[x] < 165) {
                    drow[x >> 3] &= (uint8_t)~(0x80u >> (x & 7));
                }
            }
        }
    } else {
        int16_t* err_buf = (int16_t*)pd_malloc(total_px * sizeof(int16_t));
        if (!err_buf) {
            pd_free(raw);
            pd_free(scaled);
            return false;
        }
        for (size_t i = 0; i < total_px; i++) err_buf[i] = (int16_t)scaled[i];
        for (int y = 0; y < dst_h; y++) {
            uint8_t* drow = raw + (size_t)y * row_bytes;
            for (int x = 0; x < dst_w; x++) {
                size_t idx = (size_t)y * (size_t)dst_w + (size_t)x;
                int16_t old_v = err_buf[idx];
                int16_t new_v = (old_v >= 128) ? 255 : 0;
                if (new_v == 0) {
                    drow[x >> 3] &= (uint8_t)~(0x80u >> (x & 7));
                }
                int16_t qerr = (int16_t)((old_v - new_v) / 8);
                if (qerr != 0) {
                    if (x + 1 < dst_w) err_buf[idx + 1] += qerr;
                    if (x + 2 < dst_w) err_buf[idx + 2] += qerr;
                    if (y + 1 < dst_h) {
                        size_t next_row = idx + (size_t)dst_w;
                        if (x > 0) err_buf[next_row - 1] += qerr;
                        err_buf[next_row] += qerr;
                        if (x + 1 < dst_w) err_buf[next_row + 1] += qerr;
                    }
                    if (y + 2 < dst_h) {
                        err_buf[idx + (size_t)dst_w * 2] += qerr;
                    }
                }
            }
        }
        pd_free(err_buf);
    }
    pd_free(scaled);

    /* Pass 5: heap-backed zlib deflate */
    size_t comp_cap = raw_bytes + (raw_bytes >> 3) + 64;
    uint8_t* comp_buf = (uint8_t*)pd_malloc(comp_cap);
    if (!comp_buf) {
        pd_free(raw);
        return false;
    }

    mz_stream zs;
    memset(&zs, 0, sizeof(zs));
    zs.zalloc = miniz_alloc_cb;
    zs.zfree = miniz_free_cb;
    if (mz_deflateInit(&zs, MZ_DEFAULT_COMPRESSION) != MZ_OK) {
        pd_free(comp_buf);
        pd_free(raw);
        return false;
    }
    zs.next_in = raw;
    zs.avail_in = (unsigned int)raw_bytes;
    zs.next_out = comp_buf;
    zs.avail_out = (unsigned int)comp_cap;
    int zres = mz_deflate(&zs, MZ_FINISH);
    size_t comp_len = (size_t)zs.total_out;
    mz_deflateEnd(&zs);
    pd_free(raw);

    if (zres != MZ_STREAM_END || comp_len == 0) {
        pd_free(comp_buf);
        return false;
    }

    /* Pass 6: base64 encode */
    size_t b64_cap = ((comp_len + 2) / 3) * 4 + 1;
    char* b64_buf = (char*)pd_malloc(b64_cap);
    if (!b64_buf) {
        pd_free(comp_buf);
        return false;
    }
    size_t b64_len = base64_encode_buf(comp_buf, comp_len, b64_buf, b64_cap);
    pd_free(comp_buf);

    if (b64_len == 0) {
        pd_free(b64_buf);
        return false;
    }

    *out_w = (uint16_t)dst_w;
    *out_h = (uint16_t)dst_h;
    *out_b64 = b64_buf;
    *out_b64_len = b64_len;
    return true;
}

static FOLIO_NOINLINE uint8_t* decode_epub_image_ga(
    const uint8_t* src_buf,
    int src_len,
    int* out_w,
    int* out_h
) {
    int img_w = 0, img_h = 0, img_comp = 0;
    if (!stbi_info_from_memory(src_buf, src_len, &img_w, &img_h, &img_comp) ||
        img_w <= 0 || img_h <= 0 ||
        img_w > MAX_IMAGE_SRC_DIM || img_h > MAX_IMAGE_SRC_DIM ||
        (uint64_t)img_w * (uint64_t)img_h > MAX_IMAGE_SRC_PIXELS) {
        return NULL;
    }
    uint8_t* ga = stbi_load_from_memory(src_buf, src_len, &img_w, &img_h, &img_comp, 2);
    if (!ga) return NULL;
    *out_w = img_w;
    *out_h = img_h;
    return ga;
}

static FOLIO_NOINLINE void step_encode_book_image(EpubJob* job) {
    /* Free XHTML / footnote stream buffers before image decoding to maximize available RAM */
    if (job->stream_ctx) {
        pd_free(job->stream_ctx);
        job->stream_ctx = NULL;
    }
    if (job->resolve_ctx) {
        pd_free(job->resolve_ctx);
        job->resolve_ctx = NULL;
    }

    int idx = job->current_image_idx;
    if (idx < 0 || idx >= job->image_count) return;
    job->current_image_idx++;

    BookImageEntry* entry = &job->images[idx];
    if (job->image_arena_len >= MAX_IMAGE_ARENA_BYTES) return;

    int file_idx = mz_zip_reader_locate_file(&job->zip, entry->href, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (file_idx < 0) file_idx = mz_zip_reader_locate_file(&job->zip, entry->href, NULL, 0);
    if (file_idx < 0) return;

    mz_zip_archive_file_stat* fstat = (mz_zip_archive_file_stat*)pd_malloc(sizeof(mz_zip_archive_file_stat));
    if (!fstat) return;
    if (!mz_zip_reader_file_stat(&job->zip, (mz_uint)file_idx, fstat) ||
        fstat->m_uncomp_size == 0 || fstat->m_uncomp_size > MAX_IMAGE_SRC_BYTES) {
        pd_free(fstat);
        return;
    }

    size_t src_size = (size_t)fstat->m_uncomp_size;
    pd_free(fstat);

    uint8_t* src_buf = (uint8_t*)pd_malloc(src_size);
    if (!src_buf) return;

    mz_zip_reader_extract_iter_state* iter = mz_zip_reader_extract_iter_new(&job->zip, (mz_uint)file_idx, 0);
    if (!iter) {
        pd_free(src_buf);
        return;
    }
    size_t got_total = 0;
    while (got_total < src_size) {
        size_t got = mz_zip_reader_extract_iter_read(iter, src_buf + got_total, src_size - got_total);
        if (got == 0) break;
        got_total += got;
    }
    mz_zip_reader_extract_iter_free(iter);

    if (got_total == 0) {
        pd_free(src_buf);
        return;
    }

    int img_w = 0, img_h = 0;
    uint8_t* ga = decode_epub_image_ga(src_buf, (int)got_total, &img_w, &img_h);
    pd_free(src_buf);
    if (!ga) return;

    uint16_t out_w = 0, out_h = 0;
    char* b64_buf = NULL;
    size_t b64_len = 0;
    bool ok = encode_gray_alpha_to_1bit_b64(ga, img_w, img_h, &out_w, &out_h, &b64_buf, &b64_len);
    stbi_image_free(ga);

    if (!ok || !b64_buf || b64_len == 0) {
        if (b64_buf) pd_free(b64_buf);
        return;
    }

    if (job->image_arena_len + b64_len <= MAX_IMAGE_ARENA_BYTES) {
        if (job->image_arena_len + b64_len > job->image_arena_cap) {
            size_t new_cap = (job->image_arena_cap == 0) ? 16384 : job->image_arena_cap * 2;
            while (new_cap < job->image_arena_len + b64_len) new_cap *= 2;
            if (new_cap > MAX_IMAGE_ARENA_BYTES) new_cap = MAX_IMAGE_ARENA_BYTES;
            char* grown = (char*)pd_realloc(job->image_arena, new_cap);
            if (!grown) {
                pd_free(b64_buf);
                return;
            }
            job->image_arena = grown;
            job->image_arena_cap = new_cap;
        }
        entry->w = out_w;
        entry->h = out_h;
        entry->b64_off = (uint32_t)job->image_arena_len;
        entry->b64_len = (uint32_t)b64_len;
        memcpy(job->image_arena + job->image_arena_len, b64_buf, b64_len);
        job->image_arena_len += b64_len;
    }
    pd_free(b64_buf);
}

/* Converts a decoded Gray+Alpha EPUB cover image into a crisp 1-bit MSB
 * Floyd-Steinberg dithered thumbnail fitted within COVER_OUT_W x COVER_OUT_H
 * (80x114). Applies 2%-98% histogram contrast normalization so dark, moody
 * book jackets remain legible on Playdate's reflective 1-bit Sharp LCD. */
static FOLIO_NOINLINE bool encode_gray_alpha_cover_to_1bit_b64(
    const uint8_t* pixels, int src_w, int src_h, int src_ch,
    uint16_t* out_w, uint16_t* out_h,
    char** out_b64, size_t* out_b64_len) {
    if (!pixels || src_w <= 0 || src_h <= 0 || (src_ch != 1 && src_ch != 2) ||
        !out_w || !out_h || !out_b64 || !out_b64_len) {
        return false;
    }

    int dst_w = src_w;
    int dst_h = src_h;
    if (dst_w > COVER_OUT_W || dst_h > COVER_OUT_H) {
        if ((int64_t)src_w * COVER_OUT_H >= (int64_t)src_h * COVER_OUT_W) {
            dst_w = COVER_OUT_W;
            dst_h = (int)(((int64_t)src_h * COVER_OUT_W + src_w / 2) / src_w);
        } else {
            dst_h = COVER_OUT_H;
            dst_w = (int)(((int64_t)src_w * COVER_OUT_H + src_h / 2) / src_h);
        }
    }
    if (dst_w < 16) dst_w = (src_w < 16) ? src_w : 16;
    if (dst_h < 16) dst_h = (src_h < 16) ? src_h : 16;
    if (dst_w > COVER_OUT_W) dst_w = COVER_OUT_W;
    if (dst_h > COVER_OUT_H) dst_h = COVER_OUT_H;

    size_t total_px = (size_t)dst_w * (size_t)dst_h;
    uint8_t* scaled = (uint8_t*)pd_malloc(total_px);
    uint32_t* hist = (uint32_t*)pd_calloc(256, sizeof(uint32_t));
    if (!scaled || !hist) {
        pd_free(scaled);
        pd_free(hist);
        return false;
    }

    /* Area box-downscale to cover thumbnail size & build luminance histogram */
    for (int dy = 0; dy < dst_h; dy++) {
        int sy0 = (int)(((int64_t)dy * src_h) / dst_h);
        int sy1 = (int)(((int64_t)(dy + 1) * src_h) / dst_h);
        if (sy1 <= sy0) sy1 = sy0 + 1;
        if (sy1 > src_h) sy1 = src_h;
        for (int dx = 0; dx < dst_w; dx++) {
            int sx0 = (int)(((int64_t)dx * src_w) / dst_w);
            int sx1 = (int)(((int64_t)(dx + 1) * src_w) / dst_w);
            if (sx1 <= sx0) sx1 = sx0 + 1;
            if (sx1 > src_w) sx1 = src_w;
            uint32_t sum = 0;
            uint32_t cnt = 0;
            for (int sy = sy0; sy < sy1; sy++) {
                if (src_ch == 1) {
                    const uint8_t* srow = pixels + (size_t)sy * (size_t)src_w;
                    for (int sx = sx0; sx < sx1; sx++) {
                        sum += srow[sx];
                        cnt++;
                    }
                } else {
                    const uint8_t* srow = pixels + (size_t)sy * (size_t)src_w * 2;
                    for (int sx = sx0; sx < sx1; sx++) {
                        sum += composite_ga_over_white(srow[sx * 2], srow[sx * 2 + 1]);
                        cnt++;
                    }
                }
            }
            uint8_t v = (cnt > 0) ? (uint8_t)(sum / cnt) : 255;
            scaled[(size_t)dy * (size_t)dst_w + (size_t)dx] = v;
            hist[v]++;
        }
    }

    /* 2%-98% contrast stretch for 1-bit readability on moody/dark book covers */
    uint32_t low_cut = (uint32_t)(total_px / 50u);
    uint32_t high_cut = (uint32_t)(total_px - low_cut);
    uint32_t acc = 0;
    int lo = 0, hi = 255;
    bool got_lo = false;
    for (int i = 0; i < 256; i++) {
        acc += hist[i];
        if (!got_lo && acc >= low_cut) { lo = i; got_lo = true; }
        if (acc >= high_cut) { hi = i; break; }
    }
    pd_free(hist);

    int span = hi - lo;
    if (span < 24) { lo = 0; hi = 255; span = 255; }

    size_t row_bytes = (size_t)((dst_w + 7) / 8);
    size_t raw_bytes = row_bytes * (size_t)dst_h;
    uint8_t* raw = (uint8_t*)pd_malloc(raw_bytes);
    int16_t* err_buf = (int16_t*)pd_malloc(total_px * sizeof(int16_t));
    if (!raw || !err_buf) {
        pd_free(raw);
        pd_free(err_buf);
        pd_free(scaled);
        return false;
    }
    memset(raw, 0xFF, raw_bytes);

    for (size_t i = 0; i < total_px; i++) {
        int v = (int)scaled[i];
        int norm = ((v - lo) * 255) / span;
        if (norm < 0) norm = 0;
        if (norm > 255) norm = 255;
        err_buf[i] = (int16_t)norm;
    }
    pd_free(scaled);

    /* Floyd-Steinberg error diffusion (7/16, 3/16, 5/16, 1/16) */
    for (int y = 0; y < dst_h; y++) {
        uint8_t* drow = raw + (size_t)y * row_bytes;
        for (int x = 0; x < dst_w; x++) {
            size_t idx = (size_t)y * (size_t)dst_w + (size_t)x;
            int16_t old_v = err_buf[idx];
            int16_t new_v = (old_v >= 128) ? 255 : 0;
            if (new_v == 0) {
                drow[x >> 3] &= (uint8_t)~(0x80u >> (x & 7));
            }
            int16_t q = old_v - new_v;
            if (q != 0) {
                if (x + 1 < dst_w) err_buf[idx + 1] += (int16_t)((q * 7) / 16);
                if (y + 1 < dst_h) {
                    size_t nr = idx + (size_t)dst_w;
                    if (x > 0) err_buf[nr - 1] += (int16_t)((q * 3) / 16);
                    err_buf[nr] += (int16_t)((q * 5) / 16);
                    if (x + 1 < dst_w) err_buf[nr + 1] += (int16_t)(q / 16);
                }
            }
        }
    }
    pd_free(err_buf);

    /* Heap-backed zlib deflate + base64 encode */
    size_t comp_cap = raw_bytes + (raw_bytes >> 3) + 64;
    uint8_t* comp_buf = (uint8_t*)pd_malloc(comp_cap);
    if (!comp_buf) {
        pd_free(raw);
        return false;
    }

    mz_stream zs;
    memset(&zs, 0, sizeof(zs));
    zs.zalloc = miniz_alloc_cb;
    zs.zfree = miniz_free_cb;
    if (mz_deflateInit(&zs, MZ_DEFAULT_COMPRESSION) != MZ_OK) {
        pd_free(comp_buf);
        pd_free(raw);
        return false;
    }
    zs.next_in = raw;
    zs.avail_in = (unsigned int)raw_bytes;
    zs.next_out = comp_buf;
    zs.avail_out = (unsigned int)comp_cap;
    int zres = mz_deflate(&zs, MZ_FINISH);
    size_t comp_len = (size_t)zs.total_out;
    mz_deflateEnd(&zs);
    pd_free(raw);

    if (zres != MZ_STREAM_END || comp_len == 0) {
        pd_free(comp_buf);
        return false;
    }

    size_t b64_cap = ((comp_len + 2) / 3) * 4 + 1;
    char* b64_buf = (char*)pd_malloc(b64_cap);
    if (!b64_buf) {
        pd_free(comp_buf);
        return false;
    }
    size_t b64_len = base64_encode_buf(comp_buf, comp_len, b64_buf, b64_cap);
    pd_free(comp_buf);

    if (b64_len == 0) {
        pd_free(b64_buf);
        return false;
    }

    *out_w = (uint16_t)dst_w;
    *out_h = (uint16_t)dst_h;
    *out_b64 = b64_buf;
    *out_b64_len = b64_len;
    return true;
}

static void inspect_jpeg_cover_layout(
    const uint8_t* buf, int len,
    bool* out_is_jpeg, bool* out_is_progressive, bool* out_is_420) {
    *out_is_jpeg = false;
    *out_is_progressive = false;
    *out_is_420 = false;
    if (!buf || len < 4 || buf[0] != 0xFF || buf[1] != 0xD8) return;
    *out_is_jpeg = true;

    int pos = 2;
    while (pos + 3 < len) {
        while (pos < len && buf[pos] != 0xFF) pos++;
        while (pos < len && buf[pos] == 0xFF) pos++;
        if (pos >= len) break;
        uint8_t marker = buf[pos++];
        if (marker == 0xD9 || marker == 0xDA) break; /* EOI or SOS */
        if (marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
        if (pos + 1 >= len) break;
        int seg_len = ((int)buf[pos] << 8) | (int)buf[pos + 1];
        if (seg_len < 2 || pos + seg_len > len) break;
        if (marker == 0xC2 || marker == 0xC6 || marker == 0xCA || marker == 0xCE) {
            *out_is_progressive = true;
            return;
        }
        if (marker == 0xC0 || marker == 0xC1) {
            if (seg_len >= 8) {
                int nf = buf[pos + 7];
                if (nf == 1) {
                    *out_is_420 = true;
                } else if (nf == 3 && seg_len >= 8 + 9) {
                    uint8_t hv0 = buf[pos + 8 + 1];
                    uint8_t hv1 = buf[pos + 8 + 4];
                    uint8_t hv2 = buf[pos + 8 + 7];
                    if (hv0 == 0x22 && hv1 == 0x11 && hv2 == 0x11) {
                        *out_is_420 = true;
                    }
                }
            }
            return;
        }
        pos += seg_len;
    }
}

static FOLIO_NOINLINE uint8_t* decode_epub_cover_ga(
    const uint8_t* src_buf, int src_len, int* out_w, int* out_h, int* out_ch) {
    int img_w = 0, img_h = 0, img_comp = 0;
    if (!stbi_info_from_memory(src_buf, src_len, &img_w, &img_h, &img_comp) ||
        img_w <= 0 || img_h <= 0 ||
        img_w > MAX_COVER_SRC_DIM || img_h > MAX_COVER_SRC_DIM) {
        return NULL;
    }
    int req_comp = (img_comp == 2 || img_comp == 4) ? 2 : 1;
    bool is_jpeg = false, is_prog = false, is_420 = false;
    inspect_jpeg_cover_layout(src_buf, src_len, &is_jpeg, &is_prog, &is_420);

    uint64_t max_pixels = MAX_COVER_SRC_PX_STD;
    if (req_comp == 2) {
        max_pixels = MAX_COVER_SRC_PX_ALPHA;
    } else if (is_jpeg && is_prog) {
        max_pixels = MAX_COVER_SRC_PX_PROG;
    } else if (is_jpeg && is_420) {
        max_pixels = MAX_COVER_SRC_PX_420;
    }
    if ((uint64_t)img_w * (uint64_t)img_h > max_pixels) {
        return NULL;
    }
    uint8_t* pixels = stbi_load_from_memory(src_buf, src_len, &img_w, &img_h, &img_comp, req_comp);
    if (!pixels) return NULL;
    *out_w = img_w;
    *out_h = img_h;
    *out_ch = req_comp;
    return pixels;
}

static bool pd_write_all(SDFile* f, const void* buf, size_t len);

static FOLIO_NOINLINE bool write_cover_sidecar_file(
    const char* cov_path, uint16_t out_w, uint16_t out_h,
    const char* b64_buf, size_t b64_len) {
    if (!cov_path || cov_path[0] == '\0' || !b64_buf || b64_len == 0) return false;
    SDFile* cf = pd->file->open(cov_path, kFileWrite);
    if (!cf) return false;
    char head[64];
    size_t hn = 0;
    hn = buf_append_str(head, hn, sizeof(head), "{\"w\":");
    hn = buf_append_uint(head, hn, sizeof(head), out_w);
    hn = buf_append_str(head, hn, sizeof(head), ",\"h\":");
    hn = buf_append_uint(head, hn, sizeof(head), out_h);
    hn = buf_append_str(head, hn, sizeof(head), ",\"b\":\"");
    bool w_ok = pd_write_all(cf, head, hn) &&
                pd_write_all(cf, b64_buf, b64_len) &&
                pd_write_all(cf, "\"}", 2);
    pd->file->close(cf);
    if (!w_ok) pd->file->unlink(cov_path, 0);
    return w_ok;
}

static FOLIO_NOINLINE bool encode_cover_bytes_to_1bit(
    const uint8_t* src_buf, int src_len,
    uint16_t* out_w, uint16_t* out_h,
    char** out_b64, size_t* out_b64_len) {
    if (!src_buf || src_len <= 0) return false;
    int img_w = 0, img_h = 0, img_ch = 1;
    uint8_t* pixels = decode_epub_cover_ga(src_buf, src_len, &img_w, &img_h, &img_ch);
    if (!pixels) return false;
    bool ok = encode_gray_alpha_cover_to_1bit_b64(
        pixels, img_w, img_h, img_ch, out_w, out_h, out_b64, out_b64_len);
    stbi_image_free(pixels);
    return ok && *out_b64 != NULL && *out_b64_len > 0;
}

/* Extracts the EPUB cover thumbnail (if present and not skipped), stores it on
 * `job`, and writes a compact ~1 KB sidecar `cache/<slug>.cov` next to the
 * output `.pdb` so the Library Cover Shelf can render covers in < 1 ms without
 * touching multi-megabyte `.pdb` files. */
static FOLIO_NOINLINE void step_encode_book_cover(EpubJob* job) {
    job->cover_processed = true;
    if (job->skip_images || job->cover_href[0] == '\0') return;

    if (job->stream_ctx) {
        pd_free(job->stream_ctx);
        job->stream_ctx = NULL;
    }
    if (job->resolve_ctx) {
        pd_free(job->resolve_ctx);
        job->resolve_ctx = NULL;
    }

    int file_idx = mz_zip_reader_locate_file(&job->zip, job->cover_href, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
    if (file_idx < 0) file_idx = mz_zip_reader_locate_file(&job->zip, job->cover_href, NULL, 0);
    if (file_idx < 0) return;

    mz_zip_archive_file_stat* fstat = (mz_zip_archive_file_stat*)pd_malloc(sizeof(mz_zip_archive_file_stat));
    if (!fstat) return;
    if (!mz_zip_reader_file_stat(&job->zip, (mz_uint)file_idx, fstat) ||
        fstat->m_uncomp_size == 0 || fstat->m_uncomp_size > MAX_COVER_SRC_BYTES) {
        pd_free(fstat);
        return;
    }
    size_t src_size = (size_t)fstat->m_uncomp_size;
    pd_free(fstat);

    uint8_t* src_buf = (uint8_t*)pd_malloc(src_size);
    if (!src_buf) return;

    mz_zip_reader_extract_iter_state* iter = mz_zip_reader_extract_iter_new(&job->zip, (mz_uint)file_idx, 0);
    if (!iter) {
        pd_free(src_buf);
        return;
    }
    size_t got_total = 0;
    while (got_total < src_size) {
        size_t got = mz_zip_reader_extract_iter_read(iter, src_buf + got_total, src_size - got_total);
        if (got == 0) break;
        got_total += got;
    }
    mz_zip_reader_extract_iter_free(iter);
    if (got_total == 0) {
        pd_free(src_buf);
        return;
    }

    uint16_t out_w = 0, out_h = 0;
    char* b64_buf = NULL;
    size_t b64_len = 0;
    bool ok = encode_cover_bytes_to_1bit(src_buf, (int)got_total, &out_w, &out_h, &b64_buf, &b64_len);
    pd_free(src_buf);

    if (!ok || !b64_buf || b64_len == 0) {
        if (b64_buf) pd_free(b64_buf);
        return;
    }

    job->cover_w = out_w;
    job->cover_h = out_h;
    job->cover_b64 = b64_buf;
    job->cover_b64_len = b64_len;

    /* Write compact sidecar `<out_pdb_stem>.cov` alongside the cached PDB */
    char cov_path[MAX_PATH_LEN];
    size_t plen = buf_append_str(cov_path, 0, sizeof(cov_path), job->out_pdb_path);
    if (plen >= 4 && str_iends_with(cov_path, ".pdb")) {
        cov_path[plen - 4] = '\0';
        plen -= 4;
    }
    buf_append_str(cov_path, plen, sizeof(cov_path), ".cov");
    write_cover_sidecar_file(cov_path, out_w, out_h, b64_buf, b64_len);
}

/* Standalone lightweight EPUB cover extractor for the Library Cover Shelf:
 * reads ONLY container.xml, OPF, optional cover wrapper XHTML, and the single
 * cover image without indexing any book chapters.
 * Lua signature: local ok = folio_c.extractEpubCover(epubPath, outCovPath) */
static FOLIO_NOINLINE int l_extract_epub_cover(lua_State* L) {
    (void)L;
    if (pd->lua->getArgCount() < 2 || pd->lua->argIsNil(1) || pd->lua->argIsNil(2)) {
        pd->lua->pushBool(0);
        return 1;
    }
    const char* epub_path = pd->lua->getArgString(1);
    const char* out_cov_path = pd->lua->getArgString(2);
    if (!epub_path || !out_cov_path || epub_path[0] == '\0' || out_cov_path[0] == '\0') {
        pd->lua->pushBool(0);
        return 1;
    }

    SDFile* ef = pd->file->open(epub_path, kFileRead | kFileReadData);
    if (!ef) {
        pd->lua->pushBool(0);
        return 1;
    }
    pd->file->seek(ef, 0, SEEK_END);
    int epub_size = pd->file->tell(ef);
    pd->file->seek(ef, 0, SEEK_SET);
    if (epub_size <= 0) {
        pd->file->close(ef);
        pd->lua->pushBool(0);
        return 1;
    }

    mz_zip_archive* zip = (mz_zip_archive*)pd_calloc(1, sizeof(mz_zip_archive));
    if (!zip) {
        pd->file->close(ef);
        pd->lua->pushBool(0);
        return 1;
    }
    zip->m_pAlloc = miniz_alloc_cb;
    zip->m_pFree = miniz_free_cb;
    zip->m_pRealloc = miniz_realloc_cb;
    zip->m_pRead = miniz_pd_read_cb;
    zip->m_pIO_opaque = ef;

    bool written = false;
    if (mz_zip_reader_init(zip, (mz_uint64)epub_size, 0)) {
        if (!check_epub_drm(zip)) {
            char raw_opf_path[MAX_PATH_LEN] = {0};
            char* container_xml = extract_zip_file_str(zip, "META-INF/container.xml", NULL);
            if (container_xml) {
                const char* rf = container_xml;
                while ((rf = str_ifind(rf, "rootfile")) != NULL) {
                    bool is_open = (rf > container_xml && (rf[-1] == '<' || rf[-1] == ':'));
                    char nc = rf[8];
                    if (is_open && (nc == ' ' || nc == '\t' || nc == '\r' || nc == '\n')) {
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
            if (raw_opf_path[0] == '\0') {
                mz_uint num_files = mz_zip_reader_get_num_files(zip);
                for (mz_uint i = 0; i < num_files; i++) {
                    char fname[MAX_PATH_LEN] = {0};
                    mz_zip_reader_get_filename(zip, i, fname, sizeof(fname));
                    if (str_iends_with(fname, ".opf")) {
                        buf_append_str(raw_opf_path, 0, sizeof(raw_opf_path), fname);
                        break;
                    }
                }
            }

            char cover_href[MAX_PATH_LEN] = {0};
            if (raw_opf_path[0] != '\0') {
                char opf_path[MAX_PATH_LEN] = {0};
                char opf_dir[MAX_PATH_LEN] = {0};
                build_normalized_zip_path("", raw_opf_path, opf_path, sizeof(opf_path));
                const char* last_slash = strrchr(opf_path, '/');
                if (last_slash) {
                    size_t dlen = (size_t)(last_slash - opf_path + 1);
                    if (dlen < sizeof(opf_dir)) {
                        memcpy(opf_dir, opf_path, dlen);
                        opf_dir[dlen] = '\0';
                    }
                }
                char* opf_xml = extract_zip_file_str(zip, opf_path, NULL);
                if (opf_xml) {
                    find_epub_cover_href(zip, opf_dir, opf_xml, NULL, cover_href, sizeof(cover_href));
                    pd_free(opf_xml);
                }
            }

            if (cover_href[0] != '\0') {
                int file_idx = mz_zip_reader_locate_file(zip, cover_href, NULL, MZ_ZIP_FLAG_CASE_SENSITIVE);
                if (file_idx < 0) file_idx = mz_zip_reader_locate_file(zip, cover_href, NULL, 0);
                if (file_idx >= 0) {
                    mz_zip_archive_file_stat* fstat = (mz_zip_archive_file_stat*)pd_malloc(sizeof(mz_zip_archive_file_stat));
                    if (fstat) {
                        bool stat_ok = mz_zip_reader_file_stat(zip, (mz_uint)file_idx, fstat) &&
                                       fstat->m_uncomp_size > 0 &&
                                       fstat->m_uncomp_size <= MAX_COVER_SRC_BYTES;
                        size_t src_size = stat_ok ? (size_t)fstat->m_uncomp_size : 0;
                        pd_free(fstat);

                        if (src_size > 0) {
                            uint8_t* src_buf = (uint8_t*)pd_malloc(src_size);
                            if (src_buf) {
                                mz_zip_reader_extract_iter_state* iter =
                                    mz_zip_reader_extract_iter_new(zip, (mz_uint)file_idx, 0);
                                size_t got_total = 0;
                                if (iter) {
                                    while (got_total < src_size) {
                                        size_t got = mz_zip_reader_extract_iter_read(
                                            iter, src_buf + got_total, src_size - got_total);
                                        if (got == 0) break;
                                        got_total += got;
                                    }
                                    mz_zip_reader_extract_iter_free(iter);
                                }
                                /* Close ZIP reader before decoding JPEG/PNG to maximize free Playdate heap */
                                mz_zip_reader_end(zip);
                                pd_free(zip);
                                zip = NULL;
                                pd->file->close(ef);
                                ef = NULL;

                                if (got_total > 0) {
                                    uint16_t out_w = 0, out_h = 0;
                                    char* b64_buf = NULL;
                                    size_t b64_len = 0;
                                    if (encode_cover_bytes_to_1bit(
                                            src_buf, (int)got_total, &out_w, &out_h, &b64_buf, &b64_len)) {
                                        written = write_cover_sidecar_file(out_cov_path, out_w, out_h, b64_buf, b64_len);
                                    }
                                    if (b64_buf) pd_free(b64_buf);
                                }
                                pd_free(src_buf);
                            }
                        }
                    }
                }
            }
        }
        if (zip) mz_zip_reader_end(zip);
    }
    if (zip) pd_free(zip);
    if (ef) pd->file->close(ef);

    pd->lua->pushBool(written ? 1 : 0);
    return 1;
}

/* Encodes a standalone sibling cover image (e.g. Calibre `cover.jpg` / `cover.png`)
 * into a 1-bit Folio `.cov` sidecar.
 * Lua signature: local ok = folio_c.encodeCoverFile(imgPath, outCovPath) */
static FOLIO_NOINLINE int l_encode_cover_file(lua_State* L) {
    (void)L;
    if (pd->lua->getArgCount() < 2 || pd->lua->argIsNil(1) || pd->lua->argIsNil(2)) {
        pd->lua->pushBool(0);
        return 1;
    }
    const char* img_path = pd->lua->getArgString(1);
    const char* out_cov_path = pd->lua->getArgString(2);
    if (!img_path || !out_cov_path || img_path[0] == '\0' || out_cov_path[0] == '\0') {
        pd->lua->pushBool(0);
        return 1;
    }

    SDFile* f = pd->file->open(img_path, kFileRead | kFileReadData);
    if (!f) {
        pd->lua->pushBool(0);
        return 1;
    }
    pd->file->seek(f, 0, SEEK_END);
    int fsize = pd->file->tell(f);
    pd->file->seek(f, 0, SEEK_SET);
    if (fsize <= 0 || (size_t)fsize > MAX_COVER_SRC_BYTES) {
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }

    uint8_t* src_buf = (uint8_t*)pd_malloc((size_t)fsize);
    if (!src_buf) {
        pd->file->close(f);
        pd->lua->pushBool(0);
        return 1;
    }
    int got = pd->file->read(f, src_buf, (unsigned int)fsize);
    pd->file->close(f);

    bool written = false;
    if (got > 0) {
        uint16_t out_w = 0, out_h = 0;
        char* b64_buf = NULL;
        size_t b64_len = 0;
        if (encode_cover_bytes_to_1bit(src_buf, got, &out_w, &out_h, &b64_buf, &b64_len)) {
            written = write_cover_sidecar_file(out_cov_path, out_w, out_h, b64_buf, b64_len);
        }
        if (b64_buf) pd_free(b64_buf);
    }
    pd_free(src_buf);

    pd->lua->pushBool(written ? 1 : 0);
    return 1;
}

static bool pd_write_all(SDFile* f, const void* buf, size_t len) {
    if (len == 0) return true;
    if (!f) return false;
    return pd->file->write(f, buf, (unsigned int)len) == (int)len;
}

static bool write_json_escaped(SDFile* f, const char* s, size_t len) {
    char buf[256];
    size_t w = 0;
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)s[i];
        if (w + 4 >= sizeof(buf)) {
            if (!pd_write_all(f, buf, w)) return false;
            w = 0;
        }
        if (c == '"' || c == '\\') {
            buf[w++] = '\\';
            buf[w++] = (char)c;
        } else if (c == '\n') {
            buf[w++] = '\\';
            buf[w++] = 'n';
        } else if (c == '\t') {
            buf[w++] = ' ';
        } else if (c >= 0x20) {
            buf[w++] = (char)c;
        }
    }
    if (w > 0 && !pd_write_all(f, buf, w)) return false;
    return true;
}

/**
 * Starts an asynchronous EPUB -> PDB indexing job. Validates DRM, parses
 * `META-INF/container.xml` (with a central-directory `.opf` fallback), builds
 * the filtered spine and TOC tables, and opens the temporary plain-text staging file.
 *
 * Lua signature: local ok, totalChaptersOrErr = folio_c.beginEpubIndex(epubPath, outPdbPath [, skipImagesInt])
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
    bool skip_images = (pd->lua->getArgCount() >= 3 &&
                        !pd->lua->argIsNil(3) &&
                        pd->lua->getArgInt(3) != 0);

    active_job = (EpubJob*)pd_calloc(1, sizeof(EpubJob));
    if (!active_job) {
        pd->lua->pushBool(0);
        pd->lua->pushString("Out of memory");
        return 2;
    }
    active_job->skip_images = skip_images;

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

    if (check_epub_drm(&active_job->zip)) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("DRM-protected EPUB is not supported");
        return 2;
    }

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

    active_job->stream_ctx = (XhtmlStreamCtx*)pd_calloc(1, sizeof(XhtmlStreamCtx));
    if (!active_job->stream_ctx) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Out of memory");
        return 2;
    }

    active_job->temp_txt_file = pd->file->open(active_job->temp_txt_path, kFileWrite);
    if (!active_job->temp_txt_file) {
        cleanup_active_job();
        pd->lua->pushBool(0);
        pd->lua->pushString("Could not open temp file");
        return 2;
    }
    active_job->temp_txt_created = true;

    active_job->current_spine_idx = 0;
    active_job->chapter_count = 0;
    active_job->total_bytes_written = 1;

    pd->lua->pushBool(1);
    pd->lua->pushInt(active_job->spine_count);
    return 2;
}

static int push_step_result(int done, int curr, int total, const char* phase) {
    if (total < 1) total = 1;
    if (curr < 0) curr = 0;
    if (curr > total) curr = total;
    pd->lua->pushBool(done);
    pd->lua->pushInt(curr);
    pd->lua->pushInt(total);
    pd->lua->pushString(phase);
    return 4;
}

/**
 * Advances the active EPUB indexing job by one spine document, footnote file,
 * inline image, or 256 KB finalization copy chunk per frame so Playdate's UI
 * progress bar stays smooth and responsive across all stages.
 *
 * Lua signature: local done, curr, total, phase = folio_c.stepEpubIndex()
 *   phase: "chapters" | "notes" | "images" | "finalizing" | "done"
 */
static int l_step_epub_index(lua_State* L) {
    (void)L;
    if (!active_job) {
        return push_step_result(1, 1, 1, "done");
    }

    if (active_job->current_spine_idx < active_job->spine_count) {
        step_stream_spine_chapter(active_job);
        if (active_job->io_error) {
            int total = active_job->spine_count;
            cleanup_active_job();
            return push_step_result(1, total, total, "done");
        }
        return push_step_result(0, active_job->current_spine_idx, active_job->spine_count, "chapters");
    }

    if (active_job->note_target_count > 0 &&
        active_job->current_note_target_idx < active_job->note_target_count) {
        step_resolve_footnote_file(active_job);
        return push_step_result(0, active_job->current_note_target_idx, active_job->note_target_count, "notes");
    }

    if (active_job->image_count > 0 &&
        active_job->current_image_idx < active_job->image_count) {
        step_encode_book_image(active_job);
        return push_step_result(0, active_job->current_image_idx, active_job->image_count, "images");
    }

    if (!active_job->cover_processed && !active_job->skip_images && active_job->cover_href[0] != '\0') {
        step_encode_book_cover(active_job);
        return push_step_result(0, 1, 1, "cover");
    }

    if (!active_job->finalizing) {
        if (active_job->temp_txt_file) {
            pd->file->close(active_job->temp_txt_file);
            active_job->temp_txt_file = NULL;
        }
        if (active_job->zip_initialised) {
            mz_zip_reader_end(&active_job->zip);
            active_job->zip_initialised = false;
        }
        if (active_job->epub_file) {
            pd->file->close(active_job->epub_file);
            active_job->epub_file = NULL;
        }

        /* Release spine, TOC, and XHTML/footnote stream buffers before allocating copy I/O buffer */
        if (active_job->stream_ctx) {
            pd_free(active_job->stream_ctx);
            active_job->stream_ctx = NULL;
        }
        if (active_job->resolve_ctx) {
            pd_free(active_job->resolve_ctx);
            active_job->resolve_ctx = NULL;
        }
        if (active_job->toc) {
            pd_free(active_job->toc);
            active_job->toc = NULL;
            active_job->toc_count = 0;
            active_job->toc_cap = 0;
        }
        if (active_job->spine) {
            pd_free(active_job->spine);
            active_job->spine = NULL;
            active_job->spine_cap = 0;
        }
        if (active_job->note_targets) {
            pd_free(active_job->note_targets);
            active_job->note_targets = NULL;
            active_job->note_target_count = 0;
            active_job->note_target_cap = 0;
        }

        active_job->out_pdb_file = pd->file->open(active_job->out_pdb_path, kFileWrite);
        active_job->in_tmp_file = pd->file->open(active_job->temp_txt_path, kFileReadData);

        if (!active_job->out_pdb_file || !active_job->in_tmp_file) {
            int total = active_job->spine_count;
            if (active_job->out_pdb_file) {
                pd->file->close(active_job->out_pdb_file);
                active_job->out_pdb_file = NULL;
                pd->file->unlink(active_job->out_pdb_path, 0);
            }
            cleanup_active_job();
            return push_step_result(1, total, total, "done");
        }

        char header_start[48];
        size_t hlen = 0;
        hlen = buf_append_str(header_start, hlen, sizeof(header_start), "{\"v\":");
        hlen = buf_append_uint(header_start, hlen, sizeof(header_start), (uint32_t)EPUB_PDB_VERSION);
        hlen = buf_append_str(header_start, hlen, sizeof(header_start), ",\"chapters\":[");
        bool write_ok = pd_write_all(active_job->out_pdb_file, header_start, hlen);

        char entry_buf[192];
        for (int i = 0; write_ok && i < active_job->chapter_count; i++) {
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
            if (n > 0) write_ok = pd_write_all(active_job->out_pdb_file, entry_buf, n);
        }

        /* Serialize resolved footnotes into compact JSON array `"notes":[{"pos":...,"mark":"...","text":"..."}]` */
        int emitted_notes = 0;
        for (int i = 0; write_ok && i < active_job->note_count; i++) {
            FootnoteRef* r = &active_job->notes[i];
            if (r->text_len == 0 || !active_job->note_arena) continue;
            if (emitted_notes == 0) {
                const char* notes_open = "],\"notes\":[";
                write_ok = pd_write_all(active_job->out_pdb_file, notes_open, strlen(notes_open));
            } else {
                write_ok = pd_write_all(active_job->out_pdb_file, ",", 1);
            }
            if (!write_ok) break;
            size_t n = 0;
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), "{\"pos\":");
            n = buf_append_uint(entry_buf, n, sizeof(entry_buf), r->pos);
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",\"mark\":\"");
            const char* mid = "\",\"text\":\"";
            write_ok = pd_write_all(active_job->out_pdb_file, entry_buf, n) &&
                       write_json_escaped(active_job->out_pdb_file, r->mark, strlen(r->mark)) &&
                       pd_write_all(active_job->out_pdb_file, mid, strlen(mid)) &&
                       write_json_escaped(active_job->out_pdb_file, active_job->note_arena + r->text_off, r->text_len) &&
                       pd_write_all(active_job->out_pdb_file, "\"}", 2);
            emitted_notes++;
        }

        /* Serialize decoded inline images into compact JSON array `"images":[{"w":...,"h":...,"b":"..."}]` */
        bool has_valid_images = false;
        for (int i = 0; i < active_job->image_count; i++) {
            if (active_job->images[i].w > 0 && active_job->images[i].h > 0 && active_job->images[i].b64_len > 0) {
                has_valid_images = true;
                break;
            }
        }
        if (write_ok && has_valid_images && active_job->image_arena) {
            const char* imgs_open = "],\"images\":[";
            write_ok = pd_write_all(active_job->out_pdb_file, imgs_open, strlen(imgs_open));
            for (int i = 0; write_ok && i < active_job->image_count; i++) {
                BookImageEntry* img = &active_job->images[i];
                if (i > 0) write_ok = pd_write_all(active_job->out_pdb_file, ",", 1);
                if (!write_ok) break;
                if (img->w > 0 && img->h > 0 && img->b64_len > 0) {
                    size_t n = 0;
                    n = buf_append_str(entry_buf, n, sizeof(entry_buf), "{\"w\":");
                    n = buf_append_uint(entry_buf, n, sizeof(entry_buf), img->w);
                    n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",\"h\":");
                    n = buf_append_uint(entry_buf, n, sizeof(entry_buf), img->h);
                    n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",\"b\":\"");
                    write_ok = pd_write_all(active_job->out_pdb_file, entry_buf, n) &&
                               pd_write_all(active_job->out_pdb_file, active_job->image_arena + img->b64_off, img->b64_len) &&
                               pd_write_all(active_job->out_pdb_file, "\"}", 2);
                } else {
                    const char* empty_slot = "{\"w\":0,\"h\":0,\"b\":\"\"}";
                    write_ok = pd_write_all(active_job->out_pdb_file, empty_slot, strlen(empty_slot));
                }
            }
        }

        if (write_ok && active_job->cover_w > 0 && active_job->cover_h > 0 &&
            active_job->cover_b64 && active_job->cover_b64_len > 0) {
            size_t n = 0;
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), "],\"cover\":{\"w\":");
            n = buf_append_uint(entry_buf, n, sizeof(entry_buf), active_job->cover_w);
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",\"h\":");
            n = buf_append_uint(entry_buf, n, sizeof(entry_buf), active_job->cover_h);
            n = buf_append_str(entry_buf, n, sizeof(entry_buf), ",\"b\":\"");
            write_ok = pd_write_all(active_job->out_pdb_file, entry_buf, n) &&
                       pd_write_all(active_job->out_pdb_file, active_job->cover_b64, active_job->cover_b64_len) &&
                       pd_write_all(active_job->out_pdb_file, "\"}}\n---PDB---\n", 14);
        } else {
            const char* header_end = "]}\n---PDB---\n";
            if (write_ok) {
                write_ok = pd_write_all(active_job->out_pdb_file, header_end, strlen(header_end));
            }
        }

        if (active_job->chapters) {
            pd_free(active_job->chapters);
            active_job->chapters = NULL;
            active_job->chapter_count = 0;
            active_job->chapter_cap = 0;
        }
        if (active_job->notes) {
            pd_free(active_job->notes);
            active_job->notes = NULL;
            active_job->note_count = 0;
            active_job->note_cap = 0;
        }
        if (active_job->note_arena) {
            pd_free(active_job->note_arena);
            active_job->note_arena = NULL;
            active_job->note_arena_len = 0;
            active_job->note_arena_cap = 0;
        }
        if (active_job->images) {
            pd_free(active_job->images);
            active_job->images = NULL;
            active_job->image_count = 0;
            active_job->image_cap = 0;
        }
        if (active_job->image_arena) {
            pd_free(active_job->image_arena);
            active_job->image_arena = NULL;
            active_job->image_arena_len = 0;
            active_job->image_arena_cap = 0;
        }
        if (active_job->cover_b64) {
            pd_free(active_job->cover_b64);
            active_job->cover_b64 = NULL;
            active_job->cover_b64_len = 0;
        }

        if (!write_ok) {
            int total = active_job->spine_count;
            pd->file->close(active_job->out_pdb_file);
            active_job->out_pdb_file = NULL;
            pd->file->unlink(active_job->out_pdb_path, 0);
            cleanup_active_job();
            return push_step_result(1, total, total, "done");
        }

        active_job->copy_buf = (char*)pd_malloc(FINAL_COPY_IO_BUF);
        if (!active_job->copy_buf) {
            int total = active_job->spine_count;
            pd->file->close(active_job->out_pdb_file);
            active_job->out_pdb_file = NULL;
            pd->file->unlink(active_job->out_pdb_path, 0);
            cleanup_active_job();
            return push_step_result(1, total, total, "done");
        }
        active_job->final_copied_bytes = 0;
        active_job->finalizing = true;
    }

    size_t copied_this_frame = 0;
    bool eof_reached = false;
    bool copy_ok = true;
    while (!eof_reached && copied_this_frame < FINAL_COPY_CHUNK_BYTES) {
        int bytes_read = pd->file->read(active_job->in_tmp_file, active_job->copy_buf, FINAL_COPY_IO_BUF);
        if (bytes_read < 0) {
            copy_ok = false;
            break;
        }
        if (bytes_read == 0) {
            eof_reached = true;
            break;
        }
        if (!pd_write_all(active_job->out_pdb_file, active_job->copy_buf, (size_t)bytes_read)) {
            copy_ok = false;
            break;
        }
        copied_this_frame += (size_t)bytes_read;
    }
    active_job->final_copied_bytes += (uint32_t)copied_this_frame;

    int total = active_job->spine_count;
    if (!copy_ok) {
        pd->file->close(active_job->out_pdb_file);
        active_job->out_pdb_file = NULL;
        pd->file->unlink(active_job->out_pdb_path, 0);
        cleanup_active_job();
        return push_step_result(1, total, total, "done");
    }

    if (!eof_reached) {
        int copy_total = (active_job->total_bytes_written > 1)
            ? (int)(active_job->total_bytes_written - 1)
            : 1;
        int copy_curr = (int)active_job->final_copied_bytes;
        return push_step_result(0, copy_curr, copy_total, "finalizing");
    }

    cleanup_active_job();
    return push_step_result(1, total, total, "done");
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
        if (!pd->lua->addFunction(l_blit_pdb_image, "folio_c.blitPdbImage", &err) && err) {
            pd->system->logToConsole("folio_c.blitPdbImage failed: %s", err);
        }
        if (!pd->lua->addFunction(l_extract_epub_cover, "folio_c.extractEpubCover", &err) && err) {
            pd->system->logToConsole("folio_c.extractEpubCover failed: %s", err);
        }
        if (!pd->lua->addFunction(l_encode_cover_file, "folio_c.encodeCoverFile", &err) && err) {
            pd->system->logToConsole("folio_c.encodeCoverFile failed: %s", err);
        }
    } else if (event == kEventTerminate) {
        cleanup_active_job();
        cleanup_active_xtc();
    }
    return 0;
}
