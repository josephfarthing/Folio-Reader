# Folio Static Website

This folder is a completely self-contained static website for **Folio** — with zero external plugins, zero CDNs, and zero build steps.

## Deploy to Any Web Server

1. Copy your compiled Playdate bundle into `downloads/Folio.pdx.zip` (overwriting the placeholder file):
   ```bash
   zip -r downloads/Folio.pdx.zip Folio.pdx
   ```
2. Upload the entire contents of this folder (`index.html`, `style.css`, `converter.js`, `app.js`, `images/`, and `downloads/`) to any static host (Nginx, Apache, GitHub Pages, Cloudflare Pages, Netlify, S3, etc.).

## What Works Locally in the Browser

- **App Download**: Direct download link to `./downloads/Folio.pdx.zip` plus step-by-step Playdate sideloading instructions.
- **Local Book Converter**: Converts `.epub`, `.txt`, `.md`, and `.html` files entirely inside the visitor's browser using native browser APIs (`DecompressionStream` / `CompressionStream` + HTML5 `<canvas>`). No files are ever uploaded to a server.
  - **Reflowable `.pdb`**: Preserves chapters and optional soft hyphens for adjustable fonts and bookmarks on Playdate.
  - **1-Bit Bitmap `.xtc` (XTC2)**: Pre-renders `400×224` Zlib-compressed 1-bit pages with a live Playdate screen preview.
