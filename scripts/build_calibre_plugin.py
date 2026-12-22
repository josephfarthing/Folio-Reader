#!/usr/bin/env python3
"""Packages /calibre_plugin into public/site/downloads/Folio-Playdate-Calibre-Plugin.zip."""

from __future__ import annotations

import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, 'calibre_plugin')
OUT_PATH = os.path.join(ROOT, 'public', 'site', 'downloads', 'Folio-Playdate-Calibre-Plugin.zip')

PLUGIN_FILES = [
    '__init__.py',
    'plugin-import-name-folio_playdate.txt',
    'README.txt',
]


def build_plugin_zip() -> str:
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with zipfile.ZipFile(OUT_PATH, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for rel in PLUGIN_FILES:
            src = os.path.join(SRC_DIR, rel)
            if not os.path.isfile(src):
                raise FileNotFoundError(f'Missing plugin source file: {src}')
            # Fixed timestamp for deterministic reproducible zip builds
            info = zipfile.ZipInfo(rel, date_time=(2026, 12, 22, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(src, 'rb') as fh:
                zf.writestr(info, fh.read())
    return OUT_PATH


if __name__ == '__main__':
    out = build_plugin_zip()
    size = os.path.getsize(out)
    print(f'Built {out} ({size} bytes)')
