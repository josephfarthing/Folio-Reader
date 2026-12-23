#!/usr/bin/env python3
"""
Folio Native 1-Bit Monochrome Bytecode-Hinted Playdate Font Generator
=====================================================================
Uses FreeType 2's native TrueType monochrome bytecode hinter
(`FT_LOAD_RENDER | FT_LOAD_TARGET_MONO | FT_LOAD_MONOCHROME`) to generate
Playdate `.fnt` and `-table-W-H.png` sprite sheets for all 10 hand-hinted
1-bit book typefaces (180 reading fonts) plus the 4 UI/HUD fonts (184 total).

Zero external Python dependencies (uses ctypes -> libfreetype.so.6 + zlib/struct).
"""

import ctypes
import math
import os
import struct
import zlib

# ============================================================================
# 1. FreeType 2 ctypes bindings (x86_64 Linux LP64 ABI)
# ============================================================================
FT_LOAD_RENDER = 1 << 2
FT_LOAD_MONOCHROME = 1 << 12
FT_LOAD_TARGET_MONO = (2 & 15) << 16
FT_LOAD_MONO_FLAGS = FT_LOAD_RENDER | FT_LOAD_TARGET_MONO | FT_LOAD_MONOCHROME
FT_KERNING_DEFAULT = 0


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


class FT_Matrix(ctypes.Structure):
    _fields_ = [
        ("xx", ctypes.c_long),
        ("xy", ctypes.c_long),
        ("yx", ctypes.c_long),
        ("yy", ctypes.c_long),
    ]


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


# ============================================================================
# 2. Exact 272-Glyph Folio Multilingual Charset (16 x 17 grid) & Sizes
# ============================================================================
ASCII_CHARS = [chr(32 + i) for i in range(95)]
EXTRA_CHARS = [
    # Typography, quotes, dashes, punctuation, currency & math (41)
    '·', '…', '–', '—', '‘', '’', '“', '”', '„', '‚', '‹', '›', '«', '»', '•', '¡',
    '¿', '§', '¶', '†', '‡', '°', '±', '×', '÷', '−', '©', '®', '™', '£', '€', '¥',
    '¢', 'ª', 'º', '¹', '²', '³', '¼', '½', '¾',
    # Full Latin-1 Supplement letters (63)
    'à', 'á', 'â', 'ã', 'ä', 'å', 'æ', 'ç', 'è', 'é', 'ê', 'ë', 'ì', 'í', 'î', 'ï',
    'ð', 'ñ', 'ò', 'ó', 'ô', 'õ', 'ö', 'ø', 'ù', 'ú', 'û', 'ü', 'ý', 'þ', 'ÿ', 'ß',
    'À', 'Á', 'Â', 'Ã', 'Ä', 'Å', 'Æ', 'Ç', 'È', 'É', 'Ê', 'Ë', 'Ì', 'Í', 'Î', 'Ï',
    'Ð', 'Ñ', 'Ò', 'Ó', 'Ô', 'Õ', 'Ö', 'Ø', 'Ù', 'Ú', 'Û', 'Ü', 'Ý', 'Þ', 'Ÿ',
    # Latin Extended-A & B (73)
    'œ', 'Œ',
    'ą', 'Ą', 'ć', 'Ć', 'ę', 'Ę', 'ł', 'Ł', 'ń', 'Ń', 'ś', 'Ś', 'ź', 'Ź', 'ż', 'Ż',
    'č', 'Č', 'ď', 'Ď', 'ě', 'Ě', 'ň', 'Ň', 'ř', 'Ř', 'š', 'Š', 'ť', 'Ť', 'ů', 'Ů', 'ž', 'Ž', 'đ', 'Đ',
    'ő', 'Ő', 'ű', 'Ű',
    'ă', 'Ă', 'ş', 'Ş', 'ţ', 'Ţ', 'ș', 'Ș', 'ț', 'Ț',
    'ğ', 'Ğ', 'ı', 'İ',
    'ā', 'Ā', 'ē', 'Ē', 'ī', 'Ī', 'ō', 'Ō', 'ū', 'Ū',
    'ė', 'Ė', 'į', 'Į', 'ų', 'Ų', '¬',
]
CHARSET = ASCII_CHARS + EXTRA_CHARS
assert len(CHARSET) == 272, f"Expected 272 glyphs, got {len(CHARSET)}"
assert len(set(CHARSET)) == 272, "Duplicate character in CHARSET"

SIZES = [
    ("Small",  26, 24),
    ("Medium", 30, 28),
    ("Large",  36, 33),
    ("XLarge", 40, 38),
    ("Jumbo",  46, 42),
    ("Max",    50, 46),
]

SCRIPT_FONTS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")

FAMILIES = [
    {
        "prefix": "Folio-DejaVuSerif",
        "size_scale": 0.70,
        "regular": ("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", True, 0),
        "bold":    ("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", False, 0),
    },
    {
        "prefix": "Folio-DejaVuSerifBold",
        "size_scale": 0.68,
        "regular": ("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", True, 0),
        "bold":    ("/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf", False, 1),
    },
    {
        "prefix": "Folio-ClassicSerif",
        "size_scale": 0.79,
        "regular": ("/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf", False, 0),
        "bold":    ("/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf", False, 0),
    },
    {
        "prefix": "Folio-DejaVuSans",
        "size_scale": 0.69,
        "regular": ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", True, 0),
        "bold":    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", False, 0),
    },
    {
        "prefix": "Folio-NevaSerif",
        "size_scale": 0.76,
        "regular": (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-Regular.ttf"), False, 0),
        "italic":  (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-Italic.ttf"), False, 0),
        "bold":    (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-Bold.ttf"), False, 0),
    },
    {
        "prefix": "Folio-NevaSerifBold",
        "size_scale": 0.73,
        "regular": (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-Bold.ttf"), False, 0),
        "italic":  (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-BoldItalic.ttf"), False, 0),
        "bold":    (os.path.join(SCRIPT_FONTS_DIR, "PTSerif-Bold.ttf"), False, 1),
    },
    {
        "prefix": "Folio-NevaSans",
        "size_scale": 0.73,
        "regular": (os.path.join(SCRIPT_FONTS_DIR, "PTSans-Regular.ttf"), False, 0),
        "italic":  (os.path.join(SCRIPT_FONTS_DIR, "PTSans-Italic.ttf"), False, 0),
        "bold":    (os.path.join(SCRIPT_FONTS_DIR, "PTSans-Bold.ttf"), False, 0),
    },
    {
        "prefix": "Folio-ClassicSerifBold",
        "size_scale": 0.76,
        "regular": ("/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf", False, 0),
        "bold":    ("/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf", False, 1),
    },
    {
        "prefix": "Folio-ClassicSans",
        "size_scale": 0.70,
        "regular": ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", False, 0),
        "italic":  ("/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf", False, 0),
        "bold":    ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", False, 0),
    },
    {
        "prefix": "Folio-HumanistSans",
        "size_scale": 0.70,
        "regular": (os.path.join(SCRIPT_FONTS_DIR, "Ubuntu-Regular.ttf"), False, 0),
        "italic":  (os.path.join(SCRIPT_FONTS_DIR, "Ubuntu-Italic.ttf"), False, 0),
        "bold":    (os.path.join(SCRIPT_FONTS_DIR, "Ubuntu-Bold.ttf"), False, 0),
    },
]

UI_FONTS = [
    ("Folio-UI-Regular", os.path.join(SCRIPT_FONTS_DIR, "PTSans-Regular.ttf"), 15, 22, 20),
    ("Folio-UI-Bold",    os.path.join(SCRIPT_FONTS_DIR, "PTSans-Bold.ttf"),    15, 22, 20),
    ("Folio-UI-Meta",    os.path.join(SCRIPT_FONTS_DIR, "PTSans-Regular.ttf"), 13, 18, 17),
    ("Folio-HUD-Large",  os.path.join(SCRIPT_FONTS_DIR, "PTSans-Bold.ttf"),    16, 22, 21),
]

# Kerning pair domain (identical to generate_playdate_fonts.mjs)
ASCII_UPPER = set("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
ASCII_LOWER = set("abcdefghijklmnopqrstuvwxyz")
ACCENT_UPPER = set("ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒŁŚĆŹŻČŘŠŽ")
ACCENT_LOWER = set("àáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłśćźżčřšž")
DIGITS = set("0123456789")
OPEN_QUOTES = set("‘“„‚‹«(\"'")
CLOSE_PUNCT = set(".,:;!?’”›»)'\"—–")

KERN_CHARS = list(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?'"
    + '"‘’“”„‚‹›«»()—–ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÑÒÓÔÕÖØÙÚÛÜÝŸŒàáâãäåæçèéêëìíîïñòóôõöøùúûüýÿœßłŁśŚćĆźŹżŻčČřŘšŠžŽ'
)

# Diagonal/overhang letter groups for optical 1-bit kerning when a font uses GPOS instead of legacy kern
LEFT_OPEN_RIGHT = set("AFKLPTVWYrvwy7") | set("ÀÁÂÃÄÅŁ")
RIGHT_OPEN_LEFT = set("AJTVWYaäåàáâãcdeoöòóôõqsuüùúûvwy.,:;’”")


def is_safe_kern_pair(a, b):
    if a == " " or b == " ":
        return False
    if a == "-" and b == "-":
        return False  # '--' starts a comment in Playdate .fnt
    a_up = a in ASCII_UPPER or a in ACCENT_UPPER
    b_up = b in ASCII_UPPER or b in ACCENT_UPPER
    a_lo = a in ASCII_LOWER or a in ACCENT_LOWER
    b_lo = b in ASCII_LOWER or b in ACCENT_LOWER
    a_let = a_up or a_lo
    b_let = b_up or b_lo

    if (a in ASCII_UPPER or a in ASCII_LOWER) and b_let:
        if a in ASCII_LOWER and b in ACCENT_UPPER:
            return False
        return True
    if (a in ACCENT_UPPER or a in ACCENT_LOWER) and b in ASCII_LOWER:
        return True
    if a_let and b in CLOSE_PUNCT:
        return True
    if (a in OPEN_QUOTES or a == "’") and b_let:
        return True
    if a in DIGITS and (b in DIGITS or b in ".,"):
        return True
    return False


# ============================================================================
# 3. Pure-Python RGBA PNG Writer (Matches Playdate .fnt -table-W-H.png)
# ============================================================================
def write_rgba_png(path, width, height, rgba_bytes):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    raw = bytearray()
    row_len = width * 4
    for y in range(height):
        raw.append(0)  # Filter None
        start = y * row_len
        raw.extend(rgba_bytes[start : start + row_len])

    def chunk(ctype, payload):
        crc = zlib.crc32(ctype + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 6)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", ihdr))
        f.write(chunk(b"IDAT", idat))
        f.write(chunk(b"IEND", b""))


# ============================================================================
# 4. FreeType 1-Bit Glyph Rasterization + Kerning + .fnt Assembly
# ============================================================================
def min_horizontal_clearance(ga, gb, offset, cell_h):
    if ga["row_right"] is None or gb["row_left"] is None:
        return 999
    min_gap = 999
    ra = ga["row_right"]
    lb = gb["row_left"]
    for y in range(cell_h):
        r = ra[y]
        if r < -1000:
            continue
        for dy in (-1, 0, 1):
            ny = y + dy
            if 0 <= ny < cell_h:
                l = lb[ny]
                if l <= 1000:
                    gap = (offset + l) - r - 1
                    if gap < min_gap:
                        min_gap = gap
    return min_gap


def render_playdate_font(
    ft, ft_handle, ttf_path, synthetic_italic, px_size, cell_w, cell_h, out_base, is_reading=True
):
    face_ptr = ctypes.POINTER(FT_FaceRec)()
    err = ft.FT_New_Face(ft_handle, ttf_path.encode("utf-8"), 0, ctypes.byref(face_ptr))
    if err != 0:
        raise RuntimeError(f"FT_New_Face failed ({err}) for {ttf_path}")

    try:
        err = ft.FT_Set_Pixel_Sizes(face_ptr, 0, px_size)
        if err != 0:
            raise RuntimeError(f"FT_Set_Pixel_Sizes failed ({err}) for {ttf_path}")

        if synthetic_italic:
            # 12-degree horizontal shear for monochrome-hinted Oblique
            matrix = FT_Matrix(0x10000, 0x03666, 0, 0x10000)
            ft.FT_Set_Transform(face_ptr, ctypes.byref(matrix), None)

        # Pass 1: rasterize all 272 glyphs into 1-bit pixel arrays and measure vertical bounds
        raw_glyphs = {}
        glyph_indices = {}
        cap_asc = 0
        desc_depth = 0
        cap_probe = set("ÅÉŐŠHÄÖÜ")
        desc_probe = set("gjpqyçąę")

        for ch in CHARSET:
            cp = ord(ch)
            gidx = ft.FT_Get_Char_Index(face_ptr, cp)
            glyph_indices[ch] = gidx
            err = ft.FT_Load_Char(face_ptr, cp, FT_LOAD_MONO_FLAGS)
            if err != 0:
                raw_glyphs[ch] = (0, 0, 0, 0, max(4, px_size // 3), [])
                continue

            slot = face_ptr.contents.glyph.contents
            bm = slot.bitmap
            rows = int(bm.rows)
            width = int(bm.width)
            pitch = abs(int(bm.pitch))
            bleft = int(slot.bitmap_left)
            btop = int(slot.bitmap_top)
            adv = float(slot.advance.x) / 64.0

            pixels = []
            if rows > 0 and width > 0 and bm.buffer:
                for y in range(rows):
                    row_off = y * pitch
                    row_bits = [
                        1 if (bm.buffer[row_off + (x >> 3)] & (0x80 >> (x & 7))) else 0
                        for x in range(width)
                    ]
                    pixels.append(row_bits)

                if ch in cap_probe:
                    cap_asc = max(cap_asc, btop)
                if ch in desc_probe:
                    desc_depth = max(desc_depth, rows - btop)

            raw_glyphs[ch] = (width, rows, bleft, btop, adv, pixels)

        # Compute optimal baseline so accented capitals & descenders fit cleanly in [0..cell_h)
        if cap_asc <= 0:
            cap_asc = int(round(px_size * 0.82))
        if desc_depth <= 0:
            desc_depth = int(round(px_size * 0.24))
        total_span = cap_asc + desc_depth
        extra_v = cell_h - total_span
        baseline_y = min(cell_h - desc_depth, max(cap_asc, int(round(cap_asc + math.floor(extra_v * 0.55)))))

        # Pass 2: pack 16 x 17 RGBA sprite sheet (transparent bg, pure black 1-bit ink)
        cols = 16
        rows_grid = 17
        sheet_w = cols * cell_w
        sheet_h = rows_grid * cell_h
        sheet = bytearray(sheet_w * sheet_h * 4)

        glyphs = {}

        for idx, ch in enumerate(CHARSET):
            col = idx % cols
            row_i = idx // cols
            cell_ox = col * cell_w
            cell_oy = row_i * cell_h

            bw, bh, bleft, btop, raw_adv, pixels = raw_glyphs[ch]

            if ch == " ":
                min_space = max(5 if is_reading else 4, int(round(px_size * 0.27)))
                space_w = min(cell_w, max(min_space, int(round(raw_adv * 1.05))))
                glyphs[ch] = {
                    "ch": ch,
                    "raw_adv": raw_adv,
                    "lsb": 0,
                    "ink_w": 0,
                    "pad_l": 0,
                    "width": space_w,
                    "row_left": None,
                    "row_right": None,
                }
                continue

            # Find tight ink bounding box inside FreeType bitmap
            min_x = bw
            max_x = -1
            min_y = bh
            max_y = -1
            for py in range(bh):
                prow = pixels[py]
                for px in range(bw):
                    if prow[px]:
                        if px < min_x:
                            min_x = px
                        if px > max_x:
                            max_x = px
                        if py < min_y:
                            min_y = py
                        if py > max_y:
                            max_y = py

            if max_x < min_x:
                fallback_w = max(4, min(cell_w, int(round(raw_adv))))
                glyphs[ch] = {
                    "ch": ch,
                    "raw_adv": raw_adv,
                    "lsb": 0,
                    "ink_w": 0,
                    "pad_l": 0,
                    "width": fallback_w,
                    "row_left": None,
                    "row_right": None,
                }
                continue

            lsb = bleft + min_x
            ink_w = max_x - min_x + 1
            ink_h = max_y - min_y + 1

            # Horizontal placement inside cell
            pad_l = max(0, int(round(lsb)))
            if pad_l + ink_w > cell_w:
                pad_l = max(0, cell_w - ink_w)

            shift_right = pad_l - lsb
            ideal_cell_adv = int(round(raw_adv + shift_right))
            glyph_w = max(pad_l + ink_w, ideal_cell_adv)

            # Breathing room on tight flat stems at tracking=0 so non-kerned letters never fuse
            if pad_l == 0 and glyph_w == ink_w and glyph_w < cell_w and ch not in "—–-_":
                glyph_w += 1
            glyph_w = min(cell_w, max(1, glyph_w))

            # Vertical placement inside [0..cell_h) — shift gently if an extreme accent would clip
            gy0 = baseline_y - btop + min_y
            if gy0 < 0:
                gy0 = 0
            if gy0 + ink_h > cell_h:
                gy0 = max(0, cell_h - ink_h)

            row_left = [32767] * cell_h
            row_right = [-32768] * cell_h

            draw_ink_w = min(ink_w, cell_w - pad_l)
            draw_ink_h = min(ink_h, cell_h - gy0)
            for dy in range(draw_ink_h):
                prow = pixels[min_y + dy]
                cell_y = gy0 + dy
                dst_row = (cell_oy + cell_y) * sheet_w * 4
                for dx in range(draw_ink_w):
                    if prow[min_x + dx]:
                        cell_x = pad_l + dx
                        dst_idx = dst_row + (cell_ox + cell_x) * 4
                        sheet[dst_idx] = 0
                        sheet[dst_idx + 1] = 0
                        sheet[dst_idx + 2] = 0
                        sheet[dst_idx + 3] = 255
                        if cell_x < row_left[cell_y]:
                            row_left[cell_y] = cell_x
                        if cell_x > row_right[cell_y]:
                            row_right[cell_y] = cell_x

            glyphs[ch] = {
                "ch": ch,
                "raw_adv": raw_adv,
                "lsb": lsb,
                "ink_w": draw_ink_w,
                "pad_l": pad_l,
                "width": glyph_w,
                "row_left": row_left,
                "row_right": row_right,
            }

        # Pass 3: TrueType FT_Get_Kerning + cell-shift compensation + optical 1-bit kerning + collision guard
        kern_vec = FT_Vector()
        kern_lines = []
        dash_chars = {"—", "–"}

        for a in KERN_CHARS:
            ga = glyphs.get(a)
            if not ga or ga["row_right"] is None:
                continue
            idx_a = glyph_indices.get(a, 0)
            for b in KERN_CHARS:
                if not is_safe_kern_pair(a, b):
                    continue
                gb = glyphs.get(b)
                if not gb or gb["row_left"] is None:
                    continue
                idx_b = glyph_indices.get(b, 0)

                raw_kern = 0.0
                if idx_a and idx_b:
                    if ft.FT_Get_Kerning(face_ptr, idx_a, idx_b, FT_KERNING_DEFAULT, ctypes.byref(kern_vec)) == 0:
                        raw_kern = float(kern_vec.x) / 64.0

                ideal_delta = ga["raw_adv"] + raw_kern + gb["lsb"] - ga["lsb"]
                base_delta = ga["width"] + gb["pad_l"] - ga["pad_l"]
                k = int(round(ideal_delta - base_delta))

                # Optical 1-bit kerning for classic diagonal/overhang pairs when font lacks legacy kern table
                if raw_kern == 0.0 and k == 0:
                    if (a in LEFT_OPEN_RIGHT and b in RIGHT_OPEN_LEFT) or (
                        a in OPEN_QUOTES and b in RIGHT_OPEN_LEFT
                    ):
                        gap0 = min_horizontal_clearance(ga, gb, ga["width"], cell_h)
                        if gap0 >= 3 and gap0 < 500:
                            k = -1
                            if gap0 >= 5 and (b in ".,:;" or a in "TVWY"):
                                k = -2

                k = max(-5, min(3, k))

                min_allowed_gap = 0 if (a in dash_chars or b in dash_chars) else 1
                base_gap = min_horizontal_clearance(ga, gb, ga["width"], cell_h)

                if k < 0:
                    while k < 0 and min_horizontal_clearance(ga, gb, ga["width"] + k, cell_h) < min_allowed_gap:
                        k += 1
                elif base_gap < min_allowed_gap and a not in dash_chars and b not in dash_chars:
                    while k < 2 and min_horizontal_clearance(ga, gb, ga["width"] + k, cell_h) < min_allowed_gap:
                        k += 1

                if k != 0:
                    kern_lines.append(f"{a}{b}\t{k}")

        # Write PNG sprite sheet + .fnt metadata
        png_path = f"{out_base}-table-{cell_w}-{cell_h}.png"
        fnt_path = f"{out_base}.fnt"
        write_rgba_png(png_path, sheet_w, sheet_h, sheet)

        fnt_lines = ["tracking=0"]
        for ch in CHARSET:
            key = "space" if ch == " " else ch
            fnt_lines.append(f"{key}\t{glyphs[ch]['width']}")
        fnt_lines.extend(kern_lines)
        with open(fnt_path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(fnt_lines) + "\n")

        return len(kern_lines)
    finally:
        ft.FT_Done_Face(face_ptr)


def main():
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_dir = os.path.join(repo_root, "source", "fonts", "folio")

    ft = ctypes.CDLL("libfreetype.so.6")
    ft_handle = ctypes.c_void_p()
    assert ft.FT_Init_FreeType(ctypes.byref(ft_handle)) == 0

    total = 0
    total_jobs = len(FAMILIES) * len(SIZES) * 3 + len(UI_FONTS)
    min_kern = 999999
    max_kern = 0
    for fam in FAMILIES:
        for suffix, cell_w, cell_h in SIZES:
            base_px = max(12, int(round(cell_h * fam["size_scale"])))
            variants = [
                ("", fam["regular"]),
                ("-Italic", fam["italic"]),
                ("-Bold", fam["bold"]),
            ]
            for style_suffix, (ttf_path, synth_italic, px_bump) in variants:
                px_size = base_px + px_bump
                name = f"{fam['prefix']}-{suffix}{style_suffix}"
                out_base = os.path.join(out_dir, name)
                k_count = render_playdate_font(
                    ft,
                    ft_handle,
                    ttf_path,
                    synth_italic,
                    px_size,
                    cell_w,
                    cell_h,
                    out_base,
                    is_reading=True,
                )
                total += 1
                min_kern = min(min_kern, k_count)
                max_kern = max(max_kern, k_count)
                print(f"  [{total:2d}/{total_jobs}] {name:<36s} {px_size:2d}px -> {cell_w}x{cell_h}  ({k_count} kerns)")

    for ui_name, ttf_path, px_size, cell_w, cell_h in UI_FONTS:
        out_base = os.path.join(out_dir, ui_name)
        k_count = render_playdate_font(
            ft,
            ft_handle,
            ttf_path,
            False,
            px_size,
            cell_w,
            cell_h,
            out_base,
            is_reading=False,
        )
        total += 1
        min_kern = min(min_kern, k_count)
        max_kern = max(max_kern, k_count)
        print(f"  [{total:2d}/{total_jobs}] {ui_name:<36s} {px_size:2d}px -> {cell_w}x{cell_h}  ({k_count} kerns)")

    ft.FT_Done_FreeType(ft_handle)
    print(f"\nGenerated {total} native 1-bit hinted Playdate fonts (kerns range: {min_kern}..{max_kern})")


if __name__ == "__main__":
    main()
