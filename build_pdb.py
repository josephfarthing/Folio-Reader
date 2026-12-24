"""
Folio EPUB to Playdate PDB Converter
====================================

Extracts clean prose, real EPUB TOC titles (EPUB3 nav / EPUB2 NCX), headings,
scene breaks, blockquotes, lists, footnotes (EPUB2 + EPUB3), and inline
italic/bold markers from EPUB files, injects soft hyphens (\u00AD) for crisp
Playdate line wrapping, and writes a lightweight Folio v4 .pdb bundle
(`{"v": 4, "chapters": [...], "notes": [...]}\n---PDB---\n<utf8 text>`).

Dependencies:
    pip install ebooklib beautifulsoup4 pyphen

Usage:
    python build_pdb.py "book.epub" "book.pdb"
    python build_pdb.py "path/to/epubs" "path/to/output" --lang en_US
"""

import argparse
import base64
import glob
import io
import json
import os
import posixpath
import re
import zlib
from urllib.parse import unquote

import ebooklib
from bs4 import BeautifulSoup, NavigableString, Tag
from ebooklib import epub
import pyphen

try:
    from PIL import Image as PILImage
except ImportError:
    PILImage = None

PDB_VERSION = 5
ITALIC_ON = "\x02"
ITALIC_OFF = "\x03"
BOLD_ON = "\x04"
BOLD_OFF = "\x05"
INLINE_IMAGE_PREFIX = "\x06IMG:"
NOTE_SENTINEL_RE = re.compile(r"\x1F(\d+)\x1F")
MAX_NOTE_TEXT_BYTES = 1200
MAX_NOTES = 2048
MAX_BOOK_IMAGES = 64
MAX_IMAGE_OUT_W = 348
MAX_IMAGE_OUT_H = 184
MAX_IMAGE_ARENA_BYTES = 384 * 1024

NOTE_DEF_ROLES = {"footnote", "endnote", "rearnote", "note", "doc-footnote", "doc-endnote", "doc-rearnote"}
NOTE_BLOCK_TAGS = {"aside", "p", "div", "li", "dd", "section", "article", "blockquote"}
NOTE_LEAF_BLOCK_TAGS = {"p", "li", "dd"}
SHORT_MARKER_RE = re.compile(
    r"^(?:[\[\(\{])?(?:\d{1,4}|(?:fn|n)\d{1,3}|[*†‡§¶°¹²³⁰-⁹]{1,4})(?:[\]\)\}])?[.)]?$",
    re.IGNORECASE,
)
SINGLE_LETTER_MARKER_RE = re.compile(r"^(?:[\[\(\{][a-z][\]\)\}]|[a-z])$")
BACKLINK_ARROWS = {"↑", "↩", "←", "back", "[back]", "return"}


def normalize_href(href: str) -> str:
    """Normalize an EPUB internal href (strip fragment, percent-decode, normalize path)."""
    clean = unquote(href.split("#", 1)[0]).strip()
    if not clean:
        return ""
    norm = posixpath.normpath(clean).lstrip("./")
    return norm.lower()


def resolve_relative_href(current_href: str, raw_href: str) -> tuple[str, str]:
    """Resolve a link href relative to current_href into (normalized_path, fragment)."""
    if not raw_href:
        return "", ""
    lower = raw_href.strip().lower()
    if lower.startswith(("http://", "https://", "mailto:", "tel:", "javascript:")):
        return "", ""
    parts = raw_href.split("#", 1)
    path_part = unquote(parts[0]).strip()
    frag = unquote(parts[1]).strip() if len(parts) > 1 else ""
    if not path_part:
        return current_href, frag
    base_dir = posixpath.dirname(current_href)
    joined = posixpath.normpath(posixpath.join(base_dir, path_part) if base_dir else path_part)
    joined = joined.lstrip("./").lower()
    return joined, frag


def collect_toc_map(toc_items, toc_map: dict[str, str]) -> None:
    """Recursively flatten ebooklib book.toc (Link / Section tuples) into href -> title."""
    for entry in toc_items or []:
        if isinstance(entry, epub.Link):
            title = " ".join((entry.title or "").split()).strip()
            key = normalize_href(entry.href or "")
            if title and key:
                toc_map.setdefault(key, title)
                toc_map.setdefault(posixpath.basename(key), title)
        elif isinstance(entry, (tuple, list)) and len(entry) >= 2:
            head, children = entry[0], entry[1]
            if isinstance(head, (epub.Section, epub.Link)):
                title = " ".join((getattr(head, "title", "") or "").split()).strip()
                href = getattr(head, "href", "") or ""
                key = normalize_href(href)
                if title and key:
                    toc_map.setdefault(key, title)
                    toc_map.setdefault(posixpath.basename(key), title)
            collect_toc_map(children, toc_map)


def get_attr_str(tag: Tag, attr_name: str) -> str:
    val = tag.get(attr_name)
    if val is None:
        return ""
    if isinstance(val, (list, tuple)):
        return " ".join(str(x) for x in val)
    return str(val)


def has_token(val: str, target: str) -> bool:
    return target.lower() in {tok.lower() for tok in val.split()}


def is_backlink_tag(tag: Tag) -> bool:
    ep_type = get_attr_str(tag, "epub:type")
    role = get_attr_str(tag, "role").lower()
    cls = get_attr_str(tag, "class").lower()
    if has_token(ep_type, "backlink") or role == "doc-backlink" or "backlink" in cls:
        return True
    return False


def is_note_def_container(tag: Tag) -> bool:
    ep_type = get_attr_str(tag, "epub:type")
    role = get_attr_str(tag, "role").lower()
    if any(has_token(ep_type, r) for r in ("footnote", "endnote", "rearnote", "note")):
        return True
    if role in NOTE_DEF_ROLES:
        return True
    return False


def is_footnote_ref_anchor(tag: Tag, in_sup: bool) -> tuple[bool, str]:
    """Return (is_ref, cleaned_marker) if `<a>` looks like a forward EPUB2/EPUB3 footnote reference."""
    href = get_attr_str(tag, "href").strip()
    if not href or is_backlink_tag(tag):
        return False, ""
    lower_href = href.lower()
    if lower_href.startswith(("http://", "https://", "mailto:", "tel:", "javascript:")):
        return False, ""

    raw_text = " ".join(re.sub(r"[\x01-\x06\x1F]", "", tag.get_text(separator=" ")).split()).strip()
    ep_type = get_attr_str(tag, "epub:type")
    role = get_attr_str(tag, "role").lower()
    cls = get_attr_str(tag, "class").lower()

    is_explicit = (
        has_token(ep_type, "noteref")
        or role == "doc-noteref"
        or "noteref" in cls
        or "footnote" in cls
        or "endnote" in cls
    )
    if is_explicit:
        mark = raw_text[:12] if raw_text else "*"
        return True, mark

    if "#" not in href or not raw_text or len(raw_text) > 12:
        return False, ""
    if raw_text.lower() in BACKLINK_ARROWS:
        return False, ""

    if SHORT_MARKER_RE.match(raw_text):
        return True, raw_text
    if in_sup and SINGLE_LETTER_MARKER_RE.match(raw_text):
        return True, raw_text
    return False, ""


def serialize_inline(
    node,
    dic: pyphen.Pyphen,
    current_href: str,
    pending_refs: list[dict],
    recorded_ref_ids: set[tuple[str, str]],
    italic_depth: int = 0,
    bold_depth: int = 0,
    in_sup: bool = False,
    in_note_def: bool = False,
) -> str:
    """Serialize inline HTML nodes preserving <em>/<i>, <strong>/<b>, soft hyphens, and footnote sentinels."""
    if isinstance(node, NavigableString):
        raw = re.sub(r"[\x01-\x06\x1F]", "", str(node))
        text = re.sub(r"\s+", " ", raw)
        if not text:
            return ""
        return re.sub(
            r"[A-Za-z]+",
            lambda m: dic.inserted(m.group(), hyphen="\u00AD"),
            text,
        )

    if not isinstance(node, Tag):
        return ""

    name = (node.name or "").lower()
    if name in ("script", "style", "head", "title"):
        return ""
    if name == "br":
        return " "

    next_note_def = in_note_def or is_note_def_container(node)
    sentinel = ""
    if name == "a" and not next_note_def and len(pending_refs) < MAX_NOTES:
        is_ref, mark = is_footnote_ref_anchor(node, in_sup)
        if is_ref:
            target_href, target_frag = resolve_relative_href(current_href, get_attr_str(node, "href"))
            if target_href and (target_href, target_frag.lower()) not in recorded_ref_ids:
                anchor_id = (get_attr_str(node, "id") or get_attr_str(node, "name")).strip().lower()
                if anchor_id:
                    recorded_ref_ids.add((current_href, anchor_id))
                ref_idx = len(pending_refs)
                pending_refs.append({
                    "mark": mark,
                    "target_href": target_href,
                    "target_frag": target_frag,
                    "pos": 0,
                })
                sentinel = f"\x1F{ref_idx}\x1F"

    is_italic = name in ("em", "i", "cite")
    is_bold = name in ("strong", "b")

    out = [sentinel] if sentinel else []
    if is_italic and italic_depth == 0:
        out.append(ITALIC_ON)
    if is_bold and bold_depth == 0:
        out.append(BOLD_ON)

    next_i = italic_depth + (1 if is_italic else 0)
    next_b = bold_depth + (1 if is_bold else 0)
    next_sup = in_sup or (name == "sup")
    for child in node.children:
        out.append(
            serialize_inline(
                child,
                dic,
                current_href,
                pending_refs,
                recorded_ref_ids,
                next_i,
                next_b,
                next_sup,
                next_note_def,
            )
        )

    if is_bold and bold_depth == 0:
        out.append(BOLD_OFF)
    if is_italic and italic_depth == 0:
        out.append(ITALIC_OFF)

    return "".join(out)


def clean_inline_spacing(text: str) -> str:
    """Collapse whitespace around inline markers and trim leading/trailing spaces."""
    text = re.sub(r"[ \t\r\n]+", " ", text).strip()
    text = re.sub(r"\x02\s*\x03", "", text)
    text = re.sub(r"\x04\s*\x05", "", text)
    return text.strip()


def sanitize_image_alt(raw_alt: str) -> str:
    clean = re.sub(r"[\x00-\x1f|]+", " ", raw_alt or "")
    return " ".join(clean.split()).strip()[:80]


def register_image_tag(
    tag: Tag,
    current_href: str,
    image_paths: list[str],
    image_id_map: dict[str, int],
) -> str | None:
    name = (tag.name or "").lower()
    raw_src = get_attr_str(tag, "src") if name == "img" else (
        get_attr_str(tag, "xlink:href") or get_attr_str(tag, "href")
    )
    raw_src = raw_src.strip()
    clean_alt = sanitize_image_alt(get_attr_str(tag, "alt"))

    if raw_src and not re.match(r"^(?:https?:|data:|mailto:)", raw_src, re.IGNORECASE):
        clean_src = raw_src.split("#", 1)[0].split("?", 1)[0]
        if clean_src and not clean_src.lower().endswith(".svg"):
            norm_href, _ = resolve_relative_href(current_href, clean_src)
            key = norm_href.lower()
            if key:
                img_id = image_id_map.get(key)
                if img_id is None and len(image_paths) < MAX_BOOK_IMAGES:
                    image_paths.append(norm_href)
                    img_id = len(image_paths)
                    image_id_map[key] = img_id
                if img_id:
                    return (
                        f"{INLINE_IMAGE_PREFIX}{img_id}|{clean_alt}"
                        if clean_alt
                        else f"{INLINE_IMAGE_PREFIX}{img_id}"
                    )
    return f"[{clean_alt}]" if clean_alt else None


def encode_image_bytes_to_1bit_b64(img_bytes: bytes) -> dict | None:
    """Decode raster image via Pillow and convert to Playdate PDB v5 1-bit MSB zlib+base64."""
    if PILImage is None or not img_bytes or len(img_bytes) > 2 * 1024 * 1024:
        return None
    try:
        with PILImage.open(io.BytesIO(img_bytes)) as im:
            src_w, src_h = im.size
            if src_w <= 0 or src_h <= 0 or src_w * src_h > 2_500_000:
                return None
            la = im.convert("LA")
            pixels = list(la.getdata())
    except Exception:
        return None

    # Composite alpha over white (#FFFFFF) and find non-white content bounds
    gray = [
        g if a >= 255 else (255 if a <= 0 else (g * a + 255 * (255 - a) + 127) // 255)
        for (g, a) in pixels
    ]
    min_x, min_y, max_x, max_y = src_w, src_h, -1, -1
    for y in range(src_h):
        row_off = y * src_w
        for x in range(src_w):
            if gray[row_off + x] < 248:
                if x < min_x:
                    min_x = x
                if x > max_x:
                    max_x = x
                if y < min_y:
                    min_y = y
                if y > max_y:
                    max_y = y
    if max_x < min_x or max_y < min_y:
        return None

    crop_x0 = max(0, min_x - 2)
    crop_y0 = max(0, min_y - 2)
    crop_x1 = min(src_w - 1, max_x + 2)
    crop_y1 = min(src_h - 1, max_y + 2)
    crop_w = crop_x1 - crop_x0 + 1
    crop_h = crop_y1 - crop_y0 + 1

    dst_w, dst_h = crop_w, crop_h
    if dst_w > MAX_IMAGE_OUT_W or dst_h > MAX_IMAGE_OUT_H:
        if crop_w * MAX_IMAGE_OUT_H >= crop_h * MAX_IMAGE_OUT_W:
            dst_w = MAX_IMAGE_OUT_W
            dst_h = max(1, round(crop_h * MAX_IMAGE_OUT_W / crop_w))
        else:
            dst_h = MAX_IMAGE_OUT_H
            dst_w = max(1, round(crop_w * MAX_IMAGE_OUT_H / crop_h))
    dst_w = max(1, min(MAX_IMAGE_OUT_W, dst_w))
    dst_h = max(1, min(MAX_IMAGE_OUT_H, dst_h))

    # Ink-preserving area box-downscale
    scaled = [255] * (dst_w * dst_h)
    extreme = 0
    for dy in range(dst_h):
        sy0 = crop_y0 + (dy * crop_h) // dst_h
        sy1 = min(crop_y0 + crop_h, max(sy0 + 1, crop_y0 + ((dy + 1) * crop_h) // dst_h))
        for dx in range(dst_w):
            sx0 = crop_x0 + (dx * crop_w) // dst_w
            sx1 = min(crop_x0 + crop_w, max(sx0 + 1, crop_x0 + ((dx + 1) * crop_w) // dst_w))
            s = 0
            cnt = 0
            min_v = 255
            for sy in range(sy0, sy1):
                roff = sy * src_w
                for sx in range(sx0, sx1):
                    v = gray[roff + sx]
                    s += v
                    cnt += 1
                    if v < min_v:
                        min_v = v
            avg = s // cnt if cnt > 0 else 255
            val = (avg * 7 + min_v * 3) // 10 if (cnt > 1 and min_v < 96) else avg
            scaled[dy * dst_w + dx] = val
            if val <= 48 or val >= 208:
                extreme += 1

    total_px = dst_w * dst_h
    is_line_art = extreme * 100 >= total_px * 72
    row_bytes = (dst_w + 7) // 8
    raw = bytearray([0xFF] * (row_bytes * dst_h))

    if is_line_art:
        for y in range(dst_h):
            soff = y * dst_w
            doff = y * row_bytes
            for x in range(dst_w):
                if scaled[soff + x] < 165:
                    raw[doff + (x >> 3)] &= ~(0x80 >> (x & 7))
    else:
        err_buf = list(scaled)
        for y in range(dst_h):
            doff = y * row_bytes
            for x in range(dst_w):
                idx = y * dst_w + x
                old_v = err_buf[idx]
                new_v = 255 if old_v >= 128 else 0
                if new_v == 0:
                    raw[doff + (x >> 3)] &= ~(0x80 >> (x & 7))
                qerr = int((old_v - new_v) / 8)
                if qerr != 0:
                    if x + 1 < dst_w:
                        err_buf[idx + 1] += qerr
                    if x + 2 < dst_w:
                        err_buf[idx + 2] += qerr
                    if y + 1 < dst_h:
                        nr = idx + dst_w
                        if x > 0:
                            err_buf[nr - 1] += qerr
                        err_buf[nr] += qerr
                        if x + 1 < dst_w:
                            err_buf[nr + 1] += qerr
                    if y + 2 < dst_h:
                        err_buf[idx + dst_w * 2] += qerr

    comp = zlib.compress(bytes(raw), level=6)
    b64 = base64.b64encode(comp).decode("ascii")
    return {"w": dst_w, "h": dst_h, "b": b64}


def extract_blocks(
    root: Tag,
    dic: pyphen.Pyphen,
    current_href: str,
    pending_refs: list[dict],
    recorded_ref_ids: set[tuple[str, str]],
    image_paths: list[str],
    image_id_map: dict[str, int],
    in_blockquote: bool = False,
    in_note_def: bool = False,
) -> list[str]:
    """Walk block elements in document order without duplicating nested <p> inside <blockquote>."""
    blocks: list[str] = []

    for child in root.children:
        if not isinstance(child, Tag):
            continue
        name = (child.name or "").lower()
        if name in ("script", "style", "head", "nav"):
            continue
        child_note_def = in_note_def or is_note_def_container(child)
        if name == "hr":
            blocks.append("* * *")
        elif name in ("img", "image"):
            if not child_note_def:
                marker = register_image_tag(child, current_href, image_paths, image_id_map)
                if marker:
                    blocks.append(marker)
        elif name in ("h1", "h2", "h3"):
            plain = " ".join(re.sub(r"[\x01-\x06\x1F]", "", child.get_text(separator=" ")).split())
            if plain:
                blocks.append(f"*{plain}*")
        elif name == "blockquote":
            sub_blocks = extract_blocks(
                child,
                dic,
                current_href,
                pending_refs,
                recorded_ref_ids,
                image_paths,
                image_id_map,
                in_blockquote=True,
                in_note_def=child_note_def,
            )
            if sub_blocks:
                blocks.extend(sub_blocks)
            else:
                styled = clean_inline_spacing(
                    serialize_inline(
                        child,
                        dic,
                        current_href,
                        pending_refs,
                        recorded_ref_ids,
                        in_note_def=child_note_def,
                    )
                )
                if styled:
                    blocks.append(f"> {styled}")
        elif name == "li":
            styled = clean_inline_spacing(
                serialize_inline(
                    child,
                    dic,
                    current_href,
                    pending_refs,
                    recorded_ref_ids,
                    in_note_def=child_note_def,
                )
            )
            if styled:
                blocks.append(f"• {styled}")
        elif name == "p":
            styled = clean_inline_spacing(
                serialize_inline(
                    child,
                    dic,
                    current_href,
                    pending_refs,
                    recorded_ref_ids,
                    in_note_def=child_note_def,
                )
            )
            if styled:
                blocks.append(f"> {styled}" if in_blockquote else styled)
            if not child_note_def:
                for img_tag in child.find_all(["img", "image"]):
                    marker = register_image_tag(img_tag, current_href, image_paths, image_id_map)
                    if marker:
                        blocks.append(marker)
        else:
            blocks.extend(
                extract_blocks(
                    child,
                    dic,
                    current_href,
                    pending_refs,
                    recorded_ref_ids,
                    image_paths,
                    image_id_map,
                    in_blockquote=in_blockquote,
                    in_note_def=child_note_def,
                )
            )

    return blocks


def strip_note_sentinels(section_text: str, base_byte_index: int, pending_refs: list[dict]) -> str:
    """Remove temporary note sentinels while recording exact 1-based UTF-8 byte positions."""
    out_parts: list[str] = []
    byte_cursor = base_byte_index
    last_end = 0
    for m in NOTE_SENTINEL_RE.finditer(section_text):
        chunk = section_text[last_end:m.start()]
        out_parts.append(chunk)
        byte_cursor += len(chunk.encode("utf-8"))
        ref_idx = int(m.group(1))
        if 0 <= ref_idx < len(pending_refs):
            pending_refs[ref_idx]["pos"] = byte_cursor
        last_end = m.end()
    out_parts.append(section_text[last_end:])
    return "".join(out_parts)


def extract_note_plain_text(node: Tag, recorded_ref_ids: set[tuple[str, str]], target_href: str) -> str:
    """Extract readable plain text from a footnote target node while skipping back-link anchors."""
    parts: list[str] = []

    def walk(el) -> None:
        if isinstance(el, NavigableString):
            parts.append(re.sub(r"[\x01-\x06\x1F]", "", str(el)))
            return
        if not isinstance(el, Tag):
            return
        name = (el.name or "").lower()
        if name in ("script", "style", "head", "title"):
            return
        if name == "br":
            parts.append("\n")
            return
        if name == "a":
            if is_backlink_tag(el):
                return
            href = get_attr_str(el, "href").strip()
            if href:
                dest_href, dest_frag = resolve_relative_href(target_href, href)
                if (dest_href, dest_frag.lower()) in recorded_ref_ids:
                    txt = " ".join(el.get_text().split()).strip().lower()
                    if not txt or txt in BACKLINK_ARROWS or SHORT_MARKER_RE.match(txt):
                        return
        for child in el.children:
            walk(child)
        if name == "p":
            parts.append("\n")

    walk(node)
    raw = "".join(parts)
    lines = [re.sub(r"[ \t\r]+", " ", ln).strip() for ln in raw.split("\n")]
    return "\n".join(ln for ln in lines if ln).strip()


def truncate_utf8_ellipsis(text: str, max_bytes: int = MAX_NOTE_TEXT_BYTES) -> str:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text
    cut = encoded[: max(0, max_bytes - 3)]
    trimmed = cut.decode("utf-8", errors="ignore").rstrip(" \n\t")
    return trimmed + "..."


def resolve_footnote_body(
    soup: BeautifulSoup,
    target_href: str,
    target_frag: str,
    mark: str,
    recorded_ref_ids: set[tuple[str, str]],
) -> str:
    """Locate and clean the footnote body matching target_frag (or first block for whole-file noteref)."""
    body = soup.body or soup
    target_el = None

    if target_frag:
        target_el = body.find(attrs={"id": target_frag}) or body.find(attrs={"name": target_frag})
        if target_el is None:
            frag_lower = target_frag.lower()
            for tag in body.find_all(True):
                tid = get_attr_str(tag, "id").lower()
                tname = get_attr_str(tag, "name").lower()
                if tid == frag_lower or tname == frag_lower:
                    target_el = tag
                    break
        if target_el is None:
            return ""

        tag_name = (target_el.name or "").lower()
        if tag_name not in NOTE_BLOCK_TAGS:
            parent_leaf = target_el.find_parent(list(NOTE_LEAF_BLOCK_TAGS))
            if parent_leaf is not None:
                target_el = parent_leaf
            else:
                sib = target_el.find_next_sibling(list(NOTE_BLOCK_TAGS))
                if sib is not None:
                    target_el = sib
    else:
        target_el = body.find(list(NOTE_BLOCK_TAGS)) or body

    text = extract_note_plain_text(target_el, recorded_ref_ids, target_href)
    if not text:
        return ""

    # Strip redundant leading footnote marker matching ref mark
    if mark:
        if text.startswith(mark):
            after = text[len(mark):]
            if after and after[0] in ".)]:":
                after = after[1:]
            if after and after[0] in " \t":
                text = after.lstrip(" \t")
    elif text.startswith("* "):
        text = text[2:].lstrip(" ")

    text = text.lstrip("↑↩← ").rstrip("↑↩← ").strip()
    if not text:
        return ""
    return truncate_utf8_ellipsis(text)


def build_pdb(input_epub: str, output_pdb: str, lang: str = "en_GB") -> None:
    print(f"\nOpening EPUB: {input_epub}")
    book = epub.read_epub(input_epub)
    dic = pyphen.Pyphen(lang=lang)
    chapters = []

    toc_map: dict[str, str] = {}
    collect_toc_map(book.toc, toc_map)

    soups_by_href: dict[str, BeautifulSoup] = {}
    for doc_item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
        doc_key = normalize_href(doc_item.get_name() or "")
        if doc_key:
            soups_by_href[doc_key] = BeautifulSoup(doc_item.get_content(), "html.parser")

    print("Extracting text, TOC titles, footnotes, inline images, and rich formatting...")
    chunks = []
    pending_refs: list[dict] = []
    recorded_ref_ids: set[tuple[str, str]] = set()
    image_paths: list[str] = []
    image_id_map: dict[str, int] = {}
    current_byte_index = 1

    for item_id, _ in book.spine:
        item = book.get_item_with_id(item_id)
        if not item or item.get_type() != ebooklib.ITEM_DOCUMENT:
            continue

        item_key = normalize_href(item.get_name() or "")
        soup = soups_by_href.get(item_key) or BeautifulSoup(item.get_content(), "html.parser")
        body_root = soup.body or soup

        toc_title = toc_map.get(item_key) or toc_map.get(posixpath.basename(item_key))
        title_tag = body_root.find(["h1", "h2", "h3"])
        heading_title = " ".join(title_tag.get_text(separator=" ").split()) if title_tag else ""
        chapter_title = toc_title or heading_title or f"Section {len(chapters) + 1}"

        section_parts = extract_blocks(
            body_root,
            dic,
            item_key,
            pending_refs,
            recorded_ref_ids,
            image_paths,
            image_id_map,
        )

        if section_parts:
            chapters.append({"title": chapter_title, "index": current_byte_index})
            raw_section = "\n\n".join(section_parts) + "\n\n"
            section_text = strip_note_sentinels(raw_section, current_byte_index, pending_refs)
            chunks.append(section_text)
            current_byte_index += len(section_text.encode("utf-8"))

    resolved_notes: list[dict] = []
    body_cache: dict[tuple[str, str, str], str] = {}
    for ref in pending_refs:
        if ref["pos"] <= 0:
            continue
        t_href = ref["target_href"]
        t_frag = ref["target_frag"]
        soup = soups_by_href.get(t_href)
        if soup is None:
            base = posixpath.basename(t_href)
            for k, v in soups_by_href.items():
                if posixpath.basename(k) == base:
                    soup = v
                    break
        if soup is None:
            continue
        cache_key = (t_href, t_frag.lower(), ref["mark"])
        if cache_key not in body_cache:
            body_cache[cache_key] = resolve_footnote_body(
                soup, t_href, t_frag, ref["mark"], recorded_ref_ids
            )
        note_text = body_cache[cache_key]
        if note_text:
            resolved_notes.append({
                "pos": ref["pos"],
                "mark": ref["mark"],
                "text": note_text,
            })

    # Encode referenced inline images into 1-bit MSB zlib+base64 payloads
    items_by_lower: dict[str, bytes] = {}
    for item in book.get_items():
        iname = normalize_href(item.get_name() or "").lower()
        if iname:
            items_by_lower[iname] = item.get_content()

    encoded_images: list[dict] = []
    arena_used = 0
    for img_path in image_paths:
        encoded = None
        if arena_used < MAX_IMAGE_ARENA_BYTES:
            raw_img = items_by_lower.get(img_path.lower())
            if raw_img is None:
                base = posixpath.basename(img_path).lower()
                for k, v in items_by_lower.items():
                    if posixpath.basename(k) == base:
                        raw_img = v
                        break
            if raw_img:
                cand = encode_image_bytes_to_1bit_b64(raw_img)
                if cand and arena_used + len(cand["b"]) <= MAX_IMAGE_ARENA_BYTES:
                    encoded = cand
                    arena_used += len(cand["b"])
        encoded_images.append(encoded if encoded else {"w": 0, "h": 0, "b": ""})

    has_valid_images = any(im["w"] > 0 and im["h"] > 0 and im["b"] for im in encoded_images)

    metadata: dict = {"v": PDB_VERSION, "chapters": chapters}
    if resolved_notes:
        metadata["notes"] = resolved_notes
    if has_valid_images:
        metadata["images"] = encoded_images
    full_text = "".join(chunks)

    print(f"Writing Folio PDB v{PDB_VERSION} to {output_pdb}...")
    with open(output_pdb, "wb") as f:
        f.write(json.dumps(metadata, ensure_ascii=False).encode("utf-8"))
        f.write(b"\n---PDB---\n")
        f.write(full_text.encode("utf-8"))

    size_kb = os.path.getsize(output_pdb) / 1024
    valid_img_count = sum(1 for im in encoded_images if im["w"] > 0 and im["h"] > 0)
    print(
        f"Complete: {output_pdb} ({len(chapters)} chapters, {len(resolved_notes)} footnotes, {valid_img_count} images, {size_kb:.1f} KB)"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert EPUB to Folio Playdate PDB")
    parser.add_argument("input", help="Input .epub file or directory")
    parser.add_argument("output", help="Output .pdb file or directory")
    parser.add_argument(
        "--lang",
        help="Pyphen hyphenation language code (default: en_GB)",
        default="en_GB",
    )
    args = parser.parse_args()

    if os.path.isdir(args.input):
        os.makedirs(args.output, exist_ok=True)
        for epub_path in sorted(glob.glob(os.path.join(args.input, "*.epub"))):
            stem = os.path.splitext(os.path.basename(epub_path))[0]
            build_pdb(epub_path, os.path.join(args.output, f"{stem}.pdb"), args.lang)
    else:
        if os.path.isdir(args.output):
            stem = os.path.splitext(os.path.basename(args.input))[0]
            out_path = os.path.join(args.output, f"{stem}.pdb")
        else:
            out_path = args.output
        build_pdb(args.input, out_path, args.lang)


if __name__ == "__main__":
    main()