# Folio Static Website

This folder is a completely self-contained static website for **Folio** — with zero external plugins, zero CDNs, and zero build steps.

## Automatic GitHub Releases Sync

The website’s **Download** buttons automatically sync with the latest GitHub Release for `josephfarthing/Folio-Reader` — so you only upload `Folio.pdx.zip` once when publishing a GitHub Release.

1. Zip your compiled Playdate bundle:
   ```bash
   zip -r Folio.pdx.zip Folio.pdx
   ```
2. Create a new GitHub Release (e.g. `v1.0.15`) and attach `Folio.pdx.zip` (or a versioned `Folio-1.0.15.pdx.zip`).
3. Visitors to the site automatically get a direct download link to that `.pdx.zip` asset, along with the release tag, file size, and release notes link.
4. If GitHub’s API is unreachable or rate-limited, the Download buttons fall back cleanly to the repository’s `/releases/latest` page.

To point the site at a different GitHub repository, update `data-github-repo="owner/repo"` on `<body>` in `index.html`.

## Deploy to Any Web Server

Upload the contents of this folder (`index.html`, `style.css`, `releases.js`, `converter.js`, `app.js`, and `images/`) to any static host (GitHub Pages, Cloudflare Pages, Netlify, Nginx, Apache, S3, etc.).

## What Works Locally in the Browser

- **App Download**: Direct download synced from GitHub Releases plus step-by-step Playdate sideloading instructions.
- **Local Book Converter**: Converts `.epub`, `.txt`, `.md`, and `.html` files entirely inside the visitor's browser using native browser APIs (`DecompressionStream` / `CompressionStream` + HTML5 `<canvas>`). No files are ever uploaded to a server.
  - **Reflowable `.pdb`** *(recommended for standard Latin-script books alongside native `.epub`)*: Preserves chapters and optional soft hyphens so you can change fonts, sizes, and margins on Playdate.
  - **1-Bit Bitmap `.xtc` (XTC2)** *(intended for non-Latin scripts & complex books)*: Pre-renders `400×224` Zlib-compressed 1-bit pages with built-in script presets (Japanese, Chinese, Korean, Arabic/Persian RTL, Hebrew RTL, Cyrillic/Greek, Devanagari, Thai), CJK-aware line wrapping, and local `.ttf`/`.otf`/`.woff2` font loading.
