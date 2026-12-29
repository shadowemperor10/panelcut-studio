# PanelCut Studio

High-accuracy manhwa, manhua, and manga panel cutter and smart webtoon slicer — runs 100% client-side with zero uploads.

## Features

- **Manhwa / Manhua Strip Mode**: Detects solid white, solid black, colored/tinted, and smooth vertical gradient gutters, touching borders, side-by-side splits, and floating speech bubbles/narration captions (`Keep Separate`, `Attach to Panel`, or `Art Only`).
- **Safe Webtoon Ratio Slicer**: Cuts strictly inside safe gutters for Webtoon (`800×1280`), Tapas (`940×1200`), `9:16`, `4:5`, `1:1`, or custom aspect ratios instead of slicing across faces or bubbles.
- **2D Manga Page Extractor**: Uses exterior flood-fill with conservative closing, pop-out hair/border bridge splitting, optional diagonal corner masking, and RTL/LTR reading order sorting.
- **Full-Chapter Support**: Import individual images, multiple strips (with natural numeric sorting and seamless stitching), folders, or `.zip` / `.cbz` archives via streaming overlapping windowed analysis.
- **Interactive Cut Editor & Export**: Drag edge handles, split horizontally/vertically, draw custom panels, inspect the row energy signal curve, undo/redo, preview full-res in a lightbox, and export as PNG/JPG/WebP or a single `.zip`.

## Local Development

```bash
npm start
```

Runs on `http://localhost:8080`.

## Tests

```bash
npm test
```
