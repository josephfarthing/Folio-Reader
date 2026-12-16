"""
Folio EPUB to Playdate PDB Converter
====================================

Extracts clean prose and chapter markers from EPUB files, injects soft hyphens
(\u00AD) for crisp Playdate line wrapping, and writes a lightweight Folio .pdb
bundle (`{"chapters": [...]}\n---PDB---\n<utf8 text>`).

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
import re

import ebooklib
from bs4 import BeautifulSoup
from ebooklib import epub
import pyphen


def build_pdb(input_epub: str, output_pdb: str, lang: str = "en_GB") -> None:
    print(f"\nOpening EPUB: {input_epub}")
    book = epub.read_epub(input_epub)
    dic = pyphen.Pyphen(lang=lang)
    chapters = []

    print("Extracting text and indexing chapters...")
    chunks = []
    current_byte_index = 1

    for item_id, _ in book.spine:
        item = book.get_item_with_id(item_id)
        if not item or item.get_type() != ebooklib.ITEM_DOCUMENT:
            continue

        soup = BeautifulSoup(item.get_content(), "html.parser")
        title_tag = soup.find(["h1", "h2", "h3"])
        chapter_title = (
            title_tag.get_text(strip=True)
            if title_tag
            else f"Chapter {len(chapters) + 1}"
        )

        section_parts = []
        for element in soup.find_all(["h1", "h2", "h3", "p", "blockquote", "li"]):
            raw_text = element.get_text(separator=" ")
            text = " ".join(raw_text.split())
            if not text:
                continue
            text = re.sub(
                r"[A-Za-z]+",
                lambda m: dic.inserted(m.group(), hyphen="\u00AD"),
                text,
            )
            section_parts.append(text)

        if section_parts:
            chapters.append({"title": chapter_title, "index": current_byte_index})
            section_text = "\n\n".join(section_parts) + "\n\n"
            chunks.append(section_text)
            current_byte_index += len(section_text.encode("utf-8"))

    metadata = {"chapters": chapters}
    full_text = "".join(chunks)

    print(f"Writing Folio PDB to {output_pdb}...")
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