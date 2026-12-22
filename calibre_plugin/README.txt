Folio Playdate Device Plugin for Calibre (v1.0.0)
=================================================

Install in Calibre:
1. Open Calibre -> Preferences -> Plugins -> "Load plugin from file".
2. Select Folio-Playdate-Calibre-Plugin.zip and confirm.
3. Restart Calibre.

Use with Playdate:
1. Make sure you have launched Folio on your Playdate at least once so its
   Data folder exists.
2. Connect Playdate via USB and enable Settings -> System -> Reboot to Data Disk.
3. Calibre automatically detects "Playdate (Folio)" and locates your Folio
   books/ folder (supporting both play.date web sideloads and USB sideloads).
4. Select your books and click "Send to device".

Notes:
- Calibre sends native EPUB by default. Do NOT convert books to Calibre's
  built-in .pdb format (that is legacy PalmDOC, not Folio's .pdb format).
- Book titles, authors, series, and tags sync automatically into Folio's
  Library and shelves via books/metadata.calibre.
- Always eject your Playdate safely from Calibre before unplugging USB.
