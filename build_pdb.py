"""
Folio EPUB to Playdate PDB Converter
====================================

Extracts clean prose, real EPUB TOC titles (EPUB3 nav / EPUB2 NCX), headings,
scene breaks, blockquotes, lists, and inline italic/bold markers from EPUB files,
injects soft hyphens (\u00AD) for crisp Playdate line wrapping, and writes a
lightweight Folio v2 .pdb bundle (`{"v": 2, "chapters": [...]}\n---PDB---\n<utf8 text>`).

Dependencies:
    pip install ebooklib beautifulsoup4 pyphen

Usage:
    python build_pdb.py "book.epub" "book.pdb"
    python build_pdb.py "path/to/epubs" "path/to/output" --lang en_US
"""

import argparse
import glob
import json
import os
import posixpath
import re
from urllib.parse import unquote

import ebooklib
from bs4 import BeautifulSoup, NavigableString, Tag
from ebooklib import epub
import pyphen

ITALIC_ON = "\x02"
ITALIC_OFF = "\x03"
BOLD_ON = "\x04"
BOLD_OFF = "\x05"


def normalize_href(href: str) -> str:
    """Normalize an EPUB internal href (strip fragment, percent-decode, normalize path)."""
    clean = unquote(href.split("#", 1)[0]).strip()
    if not clean:
        return ""
    norm = posixpath.normpath(clean).lstrip("./")
    return norm.lower()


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


def serialize_inline(node, dic: pyphen.Pyphen, italic_depth: int = 0, bold_depth: int = 0) -> str:
    """Serialize inline HTML nodes preserving <em>/<i> and <strong>/<b> with soft hyphens."""
    if isinstance(node, NavigableString):
        raw = re.sub(r"[\x01-\x06]", "", str(node))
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

    is_italic = name in ("em", "i", "cite")
    is_bold = name in ("strong", "b")

    out = []
    if is_italic and italic_depth == 0:
        out.append(ITALIC_ON)
    if is_bold and bold_depth == 0:
        out.append(BOLD_ON)

    next_i = italic_depth + (1 if is_italic else 0)
    next_b = bold_depth + (1 if is_bold else 0)
    for child in node.children:
        out.append(serialize_inline(child, dic, next_i, next_b))

    if is_bold and bold_depth == 0:
        out.append(BOLD_OFF)
    if is_italic and italic_depth == 0:
        out.append(ITALIC_OFF)

    return "".join(out)


def clean_inline_spacing(text: str) -> str:
    """Collapse whitespace around inline markers and trim leading/trailing spaces."""
    text = re.sub(r"[ \t\r\n]+", " ", text).strip()
    # Drop empty inline pairs like \x02\x03 or \x04\x05
    text = re.sub(r"\x02\s*\x03", "", text)
    text = re.sub(r"\x04\s*\x05", "", text)
    return text.strip()


def extract_blocks(root: Tag, dic: pyphen.Pyphen, in_blockquote: bool = False) -> list[str]:
    """Walk block elements in document order without duplicating nested <p> inside <blockquote>."""
    blocks: list[str] = []

    for child in root.children:
        if not isinstance(child, Tag):
            continue
        name = (child.name or "").lower()
        if name in ("script", "style", "head", "nav"):
            continue
        if name == "hr":
            blocks.append("* * *")
        elif name in ("h1", "h2", "h3"):
            plain = " ".join(re.sub(r"[\x01-\x06]", "", child.get_text(separator=" ")).split())
            if plain:
                blocks.append(f"*{plain}*")
        elif name == "blockquote":
            sub_blocks = extract_blocks(child, dic, in_blockquote=True)
            if sub_blocks:
                blocks.extend(sub_blocks)
            else:
                styled = clean_inline_spacing(serialize_inline(child, dic))
                if styled:
                    blocks.append(f"> {styled}")
        elif name == "li":
            styled = clean_inline_spacing(serialize_inline(child, dic))
            if styled:
                blocks.append(f"• {styled}")
        elif name == "p":
            styled = clean_inline_spacing(serialize_inline(child, dic))
            if styled:
                blocks.append(f"> {styled}" if in_blockquote else styled)
        else:
            blocks.extend(extract_blocks(child, dic, in_blockquote=in_blockquote))

    return blocks


def build_pdb(input_epub: str, output_pdb: str, lang: str = "en_GB") -> None:
    print(f"\nOpening EPUB: {input_epub}")
    book = epub.read_epub(input_epub)
    dic = pyphen.Pyphen(lang=lang)
    chapters = []

    toc_map: dict[str, str] = {}
    collect_toc_map(book.toc, toc_map)

    print("Extracting text, TOC titles, and rich formatting...")
    chunks = []
    current_byte_index = 1

    for item_id, _ in book.spine:
        item = book.get_item_with_id(item_id)
        if not item or item.get_type() != ebooklib.ITEM_DOCUMENT:
            continue

        soup = BeautifulSoup(item.get_content(), "html.parser")
        body_root = soup.body or soup

        item_key = normalize_href(item.get_name() or "")
        toc_title = toc_map.get(item_key) or toc_map.get(posixpath.basename(item_key))
        title_tag = body_root.find(["h1", "h2", "h3"])
        heading_title = " ".join(title_tag.get_text(separator=" ").split()) if title_tag else ""
        chapter_title = toc_title or heading_title or f"Section {len(chapters) + 1}"

        section_parts = extract_blocks(body_root, dic)

        if section_parts:
            chapters.append({"title": chapter_title, "index": current_byte_index})
            section_text = "\n\n".join(section_parts) + "\n\n"
            chunks.append(section_text)
            current_byte_index += len(section_text.encode("utf-8"))

    metadata = {"v": 2, "chapters": chapters}
    full_text = "".join(chunks)

    print(f"Writing Folio PDB v2 to {output_pdb}...")
    with open(output_pdb, "wb") as f:
        f.write(json.dumps(metadata, ensure_ascii=False).encode("utf-8"))
        f.write(b"\n---PDB---\n")
        f.write(full_text.encode("utf-8"))

    size_kb = os.path.getsize(output_pdb) / 1024
    print(f"Complete: {output_pdb} ({len(chapters)} chapters, {size_kb:.1f} KB)")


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