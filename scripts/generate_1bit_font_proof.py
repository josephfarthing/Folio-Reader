#!/usr/bin/env python3
"""
Generate a 1-bit monochrome book-typography proof sheet comparing Folio's current
Chromium-thresholded Playdate bitmap fonts against FreeType's native TrueType
monochrome bytecode hinter (FT_LOAD_TARGET_MONO) on classic hinted book fonts.

Zero external Python dependencies (uses ctypes -> libfreetype.so.6 + zlib/struct).
"""

import ctypes
import math
import os
import re
import struct
import sys
import zlib

# ============================================================================
# 1. FreeType 2 ctypes bindings (x86_64 Linux LP64 ABI)
# ============================================================================
FT_LOAD_RENDER = 1 << 2
FT_LOAD_TARGET_MONO = (2 & 15) << 16
FT_LOAD_MONOCHROME = 1 << 12
FT_LOAD_MONO_FLAGS = FT_LOAD_RENDER | FT_LOAD_TARGET_MONO | FT_LOAD_MONOCHROME


class FT_Generic(ctypes.Structure):
    _fields_ = [("data", ctypes.c_void_p), ("finalizer", ctypes.c_void_p)]


class FT_BBox(ctypes.Structure):
    _fields_ = [
        ("xMin", ctypes.c_long),
        ("yMin", ctypes.c_long),
        ("xMax", ctypes.c_long),
        ("yMax", ctypes.c_long),
    ]


class FT_Glyph_Metrics(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_long),
        ("height", ctypes.c_long),
        ("horiBearingX", ctypes.c_long),
        ("horiBearingY", ctypes.c_long),
        ("horiAdvance", ctypes.c_long),
        ("vertBearingX", ctypes.c_long),
        ("vertBearingY", ctypes.c_long),
        ("vertAdvance", ctypes.c_long),
    ]


class FT_Vector(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


class FT_Bitmap(ctypes.Structure):
    _fields_ = [
        ("rows", ctypes.c_uint),
        ("width", ctypes.c_uint),
        ("pitch", ctypes.c_int),
        ("buffer", ctypes.POINTER(ctypes.c_ubyte)),
        ("num_grays", ctypes.c_ushort),
        ("pixel_mode", ctypes.c_ubyte),
        ("palette_mode", ctypes.c_ubyte),
        ("palette", ctypes.c_void_p),
    ]


class FT_GlyphSlotRec(ctypes.Structure):
    _fields_ = [
        ("library", ctypes.c_void_p),
        ("face", ctypes.c_void_p),
        ("next", ctypes.c_void_p),
        ("glyph_index", ctypes.c_uint),
        ("generic", FT_Generic),
        ("metrics", FT_Glyph_Metrics),
        ("linearHoriAdvance", ctypes.c_long),
        ("linearVertAdvance", ctypes.c_long),
        ("advance", FT_Vector),
        ("format", ctypes.c_uint),
        ("bitmap", FT_Bitmap),
        ("bitmap_left", ctypes.c_int),
        ("bitmap_top", ctypes.c_int),
    ]


class FT_FaceRec(ctypes.Structure):
    _fields_ = [
        ("num_faces", ctypes.c_long),
        ("face_index", ctypes.c_long),
        ("face_flags", ctypes.c_long),
        ("style_flags", ctypes.c_long),
        ("num_glyphs", ctypes.c_long),
        ("family_name", ctypes.c_char_p),
        ("style_name", ctypes.c_char_p),
        ("num_fixed_sizes", ctypes.c_int),
        ("available_sizes", ctypes.c_void_p),
        ("num_charmaps", ctypes.c_int),
        ("charmaps", ctypes.c_void_p),
        ("generic", FT_Generic),
        ("bbox", FT_BBox),
        ("units_per_EM", ctypes.c_ushort),
        ("ascender", ctypes.c_short),
        ("descender", ctypes.c_short),
        ("height", ctypes.c_short),
        ("max_advance_width", ctypes.c_short),
        ("max_advance_height", ctypes.c_short),
        ("underline_position", ctypes.c_short),
        ("underline_thickness", ctypes.c_short),
        ("glyph", ctypes.POINTER(FT_GlyphSlotRec)),
    ]


class FreeTypeFont:
    def __init__(self, ft_lib, ft_handle, path, px_size):
        self.ft = ft_lib
        self.face_ptr = ctypes.POINTER(FT_FaceRec)()
        err = self.ft.FT_New_Face(ft_handle, path.encode("utf-8"), 0, ctypes.byref(self.face_ptr))
        if err != 0:
            raise RuntimeError(f"FT_New_Face failed ({err}) for {path}")
        err = self.ft.FT_Set_Pixel_Sizes(self.face_ptr, 0, px_size)
        if err != 0:
            raise RuntimeError(f"FT_Set_Pixel_Sizes failed ({err}) for {path}")
        self.px_size = px_size
        self.cache = {}

    def get_glyph(self, ch):
        if ch in self.cache:
            return self.cache[ch]
        err = self.ft.FT_Load_Char(self.face_ptr, ord(ch), FT_LOAD_MONO_FLAGS)
        if err != 0:
            return (0, 0, 0, 0, 6, [])
        slot = self.face_ptr.contents.glyph.contents
        bm = slot.bitmap
        rows = bm.rows
        width = bm.width
        pitch = abs(bm.pitch)
        pixels = []
        if rows > 0 and width > 0 and bm.buffer:
            for y in range(rows):
                row_bits = []
                row_off = y * pitch
                for x in range(width):
                    b = bm.buffer[row_off + (x >> 3)]
                    row_bits.append(1 if (b & (0x80 >> (x & 7))) else 0)
                pixels.append(row_bits)
        adv = int(slot.advance.x >> 6)
        g = (width, rows, slot.bitmap_left, slot.bitmap_top, adv, pixels)
        self.cache[ch] = g
        return g

    def draw_text(self, canvas, x, baseline_y, text, color=0):
        pen_x = x
        for ch in text:
            w, h, left, top, adv, pixels = self.get_glyph(ch)
            gx0 = pen_x + left
            gy0 = baseline_y - top
            for py in range(h):
                yy = gy0 + py
                if 0 <= yy < canvas.h:
                    row = pixels[py]
                    for px in range(w):
                        if row[px]:
                            xx = gx0 + px
                            if 0 <= xx < canvas.w:
                                canvas.set_px(xx, yy, color)
            pen_x += adv
        return pen_x - x


# ============================================================================
# 2. Pure-Python PNG reader & writer (handles Playdate .fnt sprite sheets)
# ============================================================================
def _paeth(a, b, c):
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def read_png_binary_mask(path):
    """Reads a Playdate glyph-table PNG into a 2D boolean grid (1 = black ink, 0 = transparent/white)."""
    with open(path, "rb") as f:
        data = f.read()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"Not a PNG: {path}"
    pos = 8
    width = height = bit_depth = color_type = 0
    idat = bytearray()
    palette = None
    trns = None
    while pos < len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, _, _, interlace = struct.unpack(">IIBBBBB", chunk)
            assert interlace == 0, "Interlaced PNG unsupported"
        elif ctype == b"PLTE":
            palette = [tuple(chunk[i : i + 3]) for i in range(0, len(chunk), 3)]
        elif ctype == b"tRNS":
            trns = chunk
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break

    raw = zlib.decompress(bytes(idat))
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    bpp = max(1, (channels * bit_depth + 7) // 8)
    stride = (width * channels * bit_depth + 7) // 8
    recon = bytearray(height * stride)
    in_pos = 0
    for y in range(height):
        flt = raw[in_pos]
        in_pos += 1
        row_start = y * stride
        prev_start = (y - 1) * stride
        for i in range(stride):
            x = raw[in_pos + i]
            a = recon[row_start + i - bpp] if i >= bpp else 0
            b = recon[prev_start + i] if y > 0 else 0
            c = recon[prev_start + i - bpp] if (y > 0 and i >= bpp) else 0
            if flt == 0:
                val = x
            elif flt == 1:
                val = (x + a) & 0xFF
            elif flt == 2:
                val = (x + b) & 0xFF
            elif flt == 3:
                val = (x + ((a + b) >> 1)) & 0xFF
            elif flt == 4:
                val = (x + _paeth(a, b, c)) & 0xFF
            else:
                raise ValueError(f"Unsupported PNG filter {flt}")
            recon[row_start + i] = val
        in_pos += stride

    grid = []
    for y in range(height):
        row_start = y * stride
        row = [0] * width
        if color_type == 6 and bit_depth == 8:  # RGBA
            for x in range(width):
                r, g, b, a = recon[row_start + x * 4 : row_start + x * 4 + 4]
                if a > 127 and (r + g + b) < 384:
                    row[x] = 1
        elif color_type == 4 and bit_depth == 8:  # Gray + Alpha
            for x in range(width):
                v = recon[row_start + x * 2]
                a = recon[row_start + x * 2 + 1]
                if a > 127 and v < 128:
                    row[x] = 1
        elif color_type == 2 and bit_depth == 8:  # RGB
            for x in range(width):
                r, g, b = recon[row_start + x * 3 : row_start + x * 3 + 3]
                if (r + g + b) < 384:
                    row[x] = 1
        elif color_type == 0 and bit_depth == 8:  # Gray
            for x in range(width):
                if recon[row_start + x] < 128:
                    row[x] = 1
        elif color_type == 3 and bit_depth == 8:  # Indexed
            for x in range(width):
                idx = recon[row_start + x]
                a = trns[idx] if (trns and idx < len(trns)) else 255
                r, g, b = palette[idx]
                if a > 127 and (r + g + b) < 384:
                    row[x] = 1
        else:
            raise ValueError(f"Unsupported PNG color_type={color_type} bit_depth={bit_depth}")
        grid.append(row)
    return width, height, grid


class PlaydateBitmapFont:
    """Loads an actual Folio Playdate .fnt + -table-W-H.png pair for 1:1 authentic rendering."""

    def __init__(self, fnt_path):
        base = fnt_path[:-4]
        folder = os.path.dirname(fnt_path)
        prefix = os.path.basename(base) + "-table-"
        png_path = None
        cell_w = cell_h = 0
        for name in os.listdir(folder):
            if name.startswith(prefix) and name.endswith(".png"):
                m = re.match(r".*-table-(\d+)-(\d+)\.png$", name)
                if m:
                    cell_w, cell_h = int(m.group(1)), int(m.group(2))
                    png_path = os.path.join(folder, name)
                    break
        if not png_path:
            raise FileNotFoundError(f"No table PNG found for {fnt_path}")

        self.cell_w = cell_w
        self.cell_h = cell_h
        self.img_w, self.img_h, self.grid = read_png_binary_mask(png_path)
        self.cols = self.img_w // cell_w
        self.tracking = 0
        self.glyphs = {}  # ch -> (slot_idx, advance_w)
        self.kerning = {}  # (a, b) -> delta

        slot_idx = 0
        with open(fnt_path, "r", encoding="utf-8") as f:
            for raw_line in f:
                line = raw_line.rstrip("\r\n")
                if not line or line.startswith("--"):
                    continue
                if line.startswith("tracking="):
                    self.tracking = int(line.split("=", 1)[1])
                    continue
                if "\t" in line:
                    key, val = line.split("\t", 1)
                else:
                    parts = line.split()
                    if len(parts) < 2:
                        continue
                    key, val = parts[0], parts[1]
                val_int = int(val)
                if key == "space":
                    self.glyphs[" "] = (slot_idx, val_int)
                    slot_idx += 1
                elif len(key) == 1:
                    self.glyphs[key] = (slot_idx, val_int)
                    slot_idx += 1
                elif len(key) == 2:
                    self.kerning[(key[0], key[1])] = val_int

    def draw_text(self, canvas, x, top_y, text, color=0):
        pen_x = x
        prev_ch = None
        for ch in text:
            if prev_ch is not None:
                pen_x += self.kerning.get((prev_ch, ch), 0)
            entry = self.glyphs.get(ch)
            if entry is None:
                entry = self.glyphs.get(" ")
            if entry is None:
                pen_x += 6
                prev_ch = ch
                continue
            slot_idx, adv = entry
            col = slot_idx % self.cols
            row = slot_idx // self.cols
            sx0 = col * self.cell_w
            sy0 = row * self.cell_h
            for py in range(self.cell_h):
                yy = top_y + py
                if 0 <= yy < canvas.h and (sy0 + py) < self.img_h:
                    src_row = self.grid[sy0 + py]
                    for px in range(min(adv + 2, self.cell_w)):
                        if (sx0 + px) < self.img_w and src_row[sx0 + px]:
                            xx = pen_x + px
                            if 0 <= xx < canvas.w:
                                canvas.set_px(xx, yy, color)
            pen_x += adv + self.tracking
            prev_ch = ch
        return pen_x - x


# ============================================================================
# 3. Minimal RGB Canvas + Pure-Python PNG Writer
# ============================================================================
class Canvas:
    def __init__(self, w, h, bg=(255, 255, 255)):
        self.w = w
        self.h = h
        self.buf = bytearray(bg * (w * h))

    def set_px(self, x, y, color):
        if 0 <= x < self.w and 0 <= y < self.h:
            if isinstance(color, int):
                r = g = b = color
            else:
                r, g, b = color
            idx = (y * self.w + x) * 3
            self.buf[idx] = r
            self.buf[idx + 1] = g
            self.buf[idx + 2] = b

    def get_px(self, x, y):
        idx = (y * self.w + x) * 3
        return (self.buf[idx], self.buf[idx + 1], self.buf[idx + 2])

    def fill_rect(self, x, y, w, h, color):
        if isinstance(color, int):
            r = g = b = color
        else:
            r, g, b = color
        x0 = max(0, x)
        y0 = max(0, y)
        x1 = min(self.w, x + w)
        y1 = min(self.h, y + h)
        row_bytes = bytes([r, g, b]) * max(0, x1 - x0)
        for yy in range(y0, y1):
            start = (yy * self.w + x0) * 3
            self.buf[start : start + len(row_bytes)] = row_bytes

    def stroke_rect(self, x, y, w, h, color):
        self.fill_rect(x, y, w, 1, color)
        self.fill_rect(x, y + h - 1, w, 1, color)
        self.fill_rect(x, y, 1, h, color)
        self.fill_rect(x + w - 1, y, 1, h, color)

    def blit_scaled_2x(self, src_x, src_y, src_w, src_h, dst_x, dst_y):
        for sy in range(src_h):
            for sx in range(src_w):
                c = self.get_px(src_x + sx, src_y + sy)
                dx = dst_x + sx * 2
                dy = dst_y + sy * 2
                self.set_px(dx, dy, c)
                self.set_px(dx + 1, dy, c)
                self.set_px(dx, dy + 1, c)
                self.set_px(dx + 1, dy + 1, c)

    def save_png(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        raw = bytearray()
        row_len = self.w * 3
        for y in range(self.h):
            raw.append(0)  # Filter None
            start = y * row_len
            raw.extend(self.buf[start : start + row_len])

        def chunk(ctype, payload):
            crc = zlib.crc32(ctype + payload) & 0xFFFFFFFF
            return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", crc)

        ihdr = struct.pack(">IIBBBBB", self.w, self.h, 8, 2, 0, 0, 0)
        idat = zlib.compress(bytes(raw), 6)
        with open(path, "wb") as f:
            f.write(b"\x89PNG\r\n\x1a\n")
            f.write(chunk(b"IHDR", ihdr))
            f.write(chunk(b"IDAT", idat))
            f.write(chunk(b"IEND", b""))


# ============================================================================
# 4. Build the Side-by-Side 1-Bit Monochrome Comparison Proof Sheet
# ============================================================================
def main():
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_path = os.path.join(
        repo_root,
        ".aistudio",
        "artifacts",
        "computer_use",
        "font-1bit-comparison.png",
    )

    ft = ctypes.CDLL("libfreetype.so.6")
    ft_handle = ctypes.c_void_p()
    assert ft.FT_Init_FreeType(ctypes.byref(ft_handle)) == 0

    label_bold = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 14)
    label_meta = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 12)

    # Authentic existing Folio Playdate bitmaps (Medium = 28px cell)
    folio_lit_reg = PlaydateBitmapFont(
        os.path.join(repo_root, "source/fonts/folio/Folio-Literata-Medium.fnt")
    )
    folio_lit_bold = PlaydateBitmapFont(
        os.path.join(repo_root, "source/fonts/folio/Folio-LiterataBold-Medium.fnt")
    )

    # FreeType TrueType 1-bit monochrome bytecode-hinted book candidates
    # Pixel sizes matched closely to Folio Medium (~20-23px em -> ~11-12px x-height, 27-28px line height)
    ft_dejavu_serif = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 20)
    ft_lib_serif = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf", 23)
    ft_noto_serif = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/noto/NotoSerif-Regular.ttf", 21)
    ft_dejavu_sans = FreeTypeFont(ft, ft_handle, "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)

    sample_lines = [
        "Call me Ishmael. Some years ago\u2014never",
        "mind how long precisely\u2014having little or",
        "no money in my purse, I thought I would",
        "sail about a little. fi fl 0123456789",
    ]

    entries = [
        (
            "1. CURRENT FOLIO: Literata Regular (Medium 28px)",
            "Chromium antialiased raster -> flat binary threshold (notice uneven stems & rough bowls)",
            "playdate",
            folio_lit_reg,
            28,
            0,
        ),
        (
            "2. CURRENT FOLIO: Literata Bold (Medium 28px)",
            "Chromium antialiased raster -> flat binary threshold (heavier stems mask some aliasing)",
            "playdate",
            folio_lit_bold,
            28,
            0,
        ),
        (
            "3. 1-BIT BYTECODE HINTED: DejaVu Serif (20px MONO)",
            "Bitstream Vera lineage — hand-hinted TrueType monochrome grid-fitting (clean flat stems)",
            "freetype",
            ft_dejavu_serif,
            28,
            20,
        ),
        (
            "4. 1-BIT BYTECODE HINTED: Liberation Serif (23px MONO)",
            "Steve Matteson (Ascender) — classic book serif with native TrueType 1-bit hints",
            "freetype",
            ft_lib_serif,
            28,
            20,
        ),
        (
            "5. 1-BIT BYTECODE HINTED: Noto Serif (21px MONO)",
            "Droid/Noto editorial serif rendered via FreeType FT_LOAD_TARGET_MONO",
            "freetype",
            ft_noto_serif,
            28,
            20,
        ),
        (
            "6. 1-BIT BYTECODE HINTED: DejaVu Sans (20px MONO)",
            "Humanist book sans with native TrueType 1-bit bytecode hints (for zero-serif crispness)",
            "freetype",
            ft_dejavu_sans,
            28,
            20,
        ),
    ]

    # Layout dimensions
    sheet_w = 1280
    header_h = 74
    card_h = 178
    card_gap = 12
    pad_x = 24
    sheet_h = header_h + len(entries) * (card_h + card_gap) + 24

    canvas = Canvas(sheet_w, sheet_h, bg=(244, 244, 242))

    # Top banner
    canvas.fill_rect(0, 0, sheet_w, header_h, (24, 24, 24))
    label_bold.draw_text(
        canvas,
        pad_x,
        30,
        "FOLIO 1-BIT MONOCHROME TYPOGRAPHY PROOF SHEET (PLAYDATE 400x240, 173 PPI)",
        color=(255, 255, 255),
    )
    label_meta.draw_text(
        canvas,
        pad_x,
        54,
        "Left: 1:1 native Playdate pixel scale (384px page box)   |   Right: 2x nearest-neighbor zoom (exact 1-bit pixel grid, zero antialiasing)",
        color=(200, 200, 200),
    )

    y = header_h + 12
    for title, subtitle, kind, font_obj, line_h, baseline_off in entries:
        # Card background
        canvas.fill_rect(pad_x, y, sheet_w - pad_x * 2, card_h, (255, 255, 255))
        canvas.stroke_rect(pad_x, y, sheet_w - pad_x * 2, card_h, (195, 195, 192))

        # Card header band
        is_current = kind == "playdate"
        band_bg = (238, 236, 230) if is_current else (232, 241, 234)
        canvas.fill_rect(pad_x + 1, y + 1, sheet_w - pad_x * 2 - 2, 42, band_bg)
        label_bold.draw_text(canvas, pad_x + 14, y + 20, title, color=(15, 15, 15))
        label_meta.draw_text(canvas, pad_x + 14, y + 36, subtitle, color=(75, 75, 75))

        # Left pane: 1:1 native Playdate screen sample (400px wide frame, pure 1-bit white/black)
        p1_x = pad_x + 14
        p1_y = y + 52
        p1_w = 400
        p1_h = 116
        canvas.fill_rect(p1_x, p1_y, p1_w, p1_h, (255, 255, 255))
        canvas.stroke_rect(p1_x, p1_y, p1_w, p1_h, (160, 160, 160))

        text_x = p1_x + 12
        for li, line in enumerate(sample_lines):
            if kind == "playdate":
                font_obj.draw_text(canvas, text_x, p1_y + 4 + li * line_h, line, color=0)
            else:
                font_obj.draw_text(canvas, text_x, p1_y + 4 + baseline_off + li * line_h, line, color=0)

        # Right pane: 2x nearest-neighbor magnification of the first 2 lines (384x58 -> 768x116)
        p2_x = p1_x + p1_w + 18
        p2_y = p1_y
        crop_w = 392
        crop_h = 58
        canvas.stroke_rect(p2_x - 1, p2_y - 1, crop_w * 2 + 2, crop_h * 2 + 2, (160, 160, 160))
        canvas.blit_scaled_2x(p1_x + 4, p1_y + 2, crop_w, crop_h, p2_x, p2_y)

        y += card_h + card_gap

    canvas.save_png(out_path)
    print(f"Wrote 1-bit font proof sheet ({sheet_w}x{sheet_h}) to {out_path}")


if __name__ == "__main__":
    main()
