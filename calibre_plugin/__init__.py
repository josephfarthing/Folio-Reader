# -*- coding: utf-8 -*-
"""
Folio Playdate E-Reader — Calibre USB Mass Storage Device Driver Plugin.

Automatically detects Panic Playdate in Data Disk mode (VID 0x1331), locates
Folio's sandboxed Data directory (supporting both web-sideloaded
`Data/user.<id>.folio` and USB/SDK `Data/com.folio.reader` installs), sends
native EPUB books into `books/`, and mirrors a compact `books/metadata.calibre`
manifest inside Folio's sandbox so Folio displays clean titles, author lines,
series info, and automatic tag-based shelves.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Iterable, List, Optional

try:
    from calibre.devices.usbms.driver import USBMS
except ImportError:  # Allows standalone unit testing outside Calibre runtime
    class USBMS:  # type: ignore[no-redef]
        _main_prefix: str = ''
        EBOOK_DIR_MAIN: str = ''

        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        def sync_booklists(self, booklists: Any, end_session: bool = True) -> None:
            pass


__license__ = 'MPL-2.0'
__copyright__ = '2026, Folio'

DEFAULT_BOOKS_REL_DIR = 'Data/com.folio.reader/books'
MANIFEST_FILENAME = 'metadata.calibre'


def _is_folio_data_dir_name(name: str) -> bool:
    low = name.lower()
    if low == 'com.folio.reader' or low.endswith('.com.folio.reader'):
        return True
    if re.match(r'^user\.\d+\..*folio', low):
        return True
    return 'folio' in low


def detect_folio_books_dir(mount_root: str) -> str:
    """
    Locate Folio's sandboxed `books` directory relative to the mounted Playdate
    Data Disk root. Supports both play.date web sideloads (`Data/user.<id>.folio`)
    and USB/SDK sideloads (`Data/com.folio.reader`).
    """
    if not mount_root:
        return DEFAULT_BOOKS_REL_DIR

    data_root = os.path.join(mount_root, 'Data')
    if not os.path.isdir(data_root):
        return DEFAULT_BOOKS_REL_DIR

    candidates: List[tuple[int, str]] = []
    try:
        entries = sorted(os.listdir(data_root))
    except OSError:
        return DEFAULT_BOOKS_REL_DIR

    for entry in entries:
        if entry.startswith('.'):
            continue
        full_dir = os.path.join(data_root, entry)
        if not os.path.isdir(full_dir):
            continue
        if not _is_folio_data_dir_name(entry):
            continue

        has_state = os.path.isfile(os.path.join(full_dir, 'folio_state.json'))
        has_books = os.path.isdir(os.path.join(full_dir, 'books'))
        low = entry.lower()
        exact_bundle = low == 'com.folio.reader' or low.endswith('.com.folio.reader')

        # Higher score wins: active Folio state > existing books/ > exact bundle id
        score = (
            (100 if has_state else 0)
            + (40 if has_books else 0)
            + (20 if exact_bundle else 0)
        )
        candidates.append((score, entry))

    if not candidates:
        return DEFAULT_BOOKS_REL_DIR

    candidates.sort(key=lambda item: (-item[0], item[1].lower()))
    chosen_dir = candidates[0][1]
    return f'Data/{chosen_dir}/books'


def _normalize_rel_lpath(raw_lpath: str, books_rel_dir: str) -> str:
    norm = (raw_lpath or '').replace('\\', '/').lstrip('/')
    prefix = (books_rel_dir or '').replace('\\', '/').strip('/')
    if prefix:
        prefix_slash = prefix.lower() + '/'
        if norm.lower().startswith(prefix_slash):
            norm = norm[len(prefix_slash):]
    if norm.lower().startswith('books/'):
        norm = norm[6:]
    return norm


def _extract_attr(book: Any, attr: str, default: Any = None) -> Any:
    if isinstance(book, dict):
        return book.get(attr, default)
    return getattr(book, attr, default)


def build_folio_manifest_entries(
    booklist: Optional[Iterable[Any]],
    books_rel_dir: str = DEFAULT_BOOKS_REL_DIR,
) -> List[dict[str, Any]]:
    """
    Convert a Calibre device booklist into the compact JSON metadata records
    expected by Folio's on-device `books/metadata.calibre` reader.
    """
    if not booklist:
        return []

    records: List[dict[str, Any]] = []
    seen_lpaths: set[str] = set()

    for book in booklist:
        raw_lpath = _extract_attr(book, 'lpath', '')
        if not isinstance(raw_lpath, str) or not raw_lpath.strip():
            continue
        rel_lpath = _normalize_rel_lpath(raw_lpath.strip(), books_rel_dir)
        if not rel_lpath:
            continue
        key = rel_lpath.lower()
        if key in seen_lpaths:
            continue
        seen_lpaths.add(key)

        title = _extract_attr(book, 'title', '')
        title_str = str(title).strip() if title else ''

        raw_authors = _extract_attr(book, 'authors', None) or []
        if isinstance(raw_authors, str):
            raw_authors = [raw_authors]
        authors = [
            str(a).strip()
            for a in raw_authors
            if a and str(a).strip() and str(a).strip().lower() != 'unknown'
        ]

        raw_tags = _extract_attr(book, 'tags', None) or []
        if isinstance(raw_tags, str):
            raw_tags = [raw_tags]
        tags = [str(t).strip() for t in raw_tags if t and str(t).strip()]

        series = _extract_attr(book, 'series', None)
        series_str = str(series).strip() if series else None
        raw_sidx = _extract_attr(book, 'series_index', None)
        series_index: Optional[float] = None
        if raw_sidx is not None and series_str:
            try:
                series_index = float(raw_sidx)
            except (TypeError, ValueError):
                series_index = None

        entry: dict[str, Any] = {
            'lpath': rel_lpath,
            'title': title_str,
            'authors': authors,
            'tags': tags,
        }
        if series_str:
            entry['series'] = series_str
            if series_index is not None:
                entry['series_index'] = series_index

        records.append(entry)

    return records


def write_folio_sandbox_manifest(
    mount_root: str,
    books_rel_dir: str,
    booklist: Optional[Iterable[Any]],
) -> Optional[str]:
    """
    Atomically write `metadata.calibre` directly inside Folio's sandboxed
    `books/` directory so Playdate OS sandboxing never blocks metadata reading.
    """
    if not mount_root or not books_rel_dir:
        return None

    books_abs = os.path.join(mount_root, *books_rel_dir.replace('\\', '/').split('/'))
    os.makedirs(books_abs, exist_ok=True)
    manifest_path = os.path.join(books_abs, MANIFEST_FILENAME)
    tmp_path = manifest_path + '.tmp'

    entries = build_folio_manifest_entries(booklist, books_rel_dir)
    payload = json.dumps(entries, ensure_ascii=False, indent=2)
    with open(tmp_path, 'w', encoding='utf-8') as fh:
        fh.write(payload)
    os.replace(tmp_path, manifest_path)
    return manifest_path


class FolioPlaydateDevice(USBMS):
    name = 'Folio Playdate E-Reader'
    gui_name = 'Playdate (Folio)'
    description = (
        'Send DRM-free EPUB books and metadata (title, author, series, tags) '
        'directly to Folio on Panic Playdate in Data Disk mode.'
    )
    author = 'Folio'
    version = (1, 0, 0)
    minimum_calibre_version = (5, 0, 0)
    supported_platforms = ['windows', 'osx', 'linux']

    # Panic Playdate USB identifiers (Data Disk & CDC modes)
    VENDOR_ID = 0x1331
    PRODUCT_ID = [0x5740, 0x5741]
    BCD = None

    # Prefer native EPUB; deliberately omit Calibre's legacy PalmDOC 'pdb'
    FORMATS = ['epub', 'txt']
    SUPPORTS_SUB_DIRS = True
    SUPPORTS_ANNOTATIONS = False
    CAN_SET_METADATA = ['collections']

    # Default target; dynamically updated to actual sideload folder on mount
    EBOOK_DIR_MAIN = DEFAULT_BOOKS_REL_DIR
    SAVE_TEMPLATE = '{author_sort}/{title} - {authors}'

    # Optional OS hints for faster USB mass storage detection
    WINDOWS_MAIN_MEM = 'PLAYDATE'
    OSX_MAIN_MEM = 'PLAYDATE'

    def post_open_callback(self) -> None:
        mount_root = getattr(self, '_main_prefix', '') or ''
        detected = detect_folio_books_dir(mount_root)
        self.EBOOK_DIR_MAIN = detected
        if mount_root:
            books_abs = os.path.join(mount_root, *detected.split('/'))
            try:
                os.makedirs(books_abs, exist_ok=True)
            except OSError:
                pass

    def sync_booklists(self, booklists: Any, end_session: bool = True) -> None:
        super().sync_booklists(booklists, end_session=end_session)
        mount_root = getattr(self, '_main_prefix', '') or ''
        main_list = booklists[0] if booklists and len(booklists) > 0 else []
        try:
            write_folio_sandbox_manifest(mount_root, self.EBOOK_DIR_MAIN, main_list)
        except OSError:
            pass
