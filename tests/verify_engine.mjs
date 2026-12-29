import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { detectPanels, DEFAULT_OPTIONS } from '../public/js/panel-engine.js';
import { buildZipBytes } from '../public/js/zip-writer.js';

const SCRATCH = '/tmp/panelcut_test';
fs.mkdirSync(SCRATCH, { recursive: true });

function loadImageWithPillow(imgPath, maxWidth = 520, maxDim = null) {
  const py = `
import json, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA')
ow, oh = im.size
mw = int(sys.argv[2])
md = sys.argv[3]
if md != 'null':
    m = int(md)
    scale = min(1.0, m / max(ow, oh))
else:
    scale = min(1.0, mw / ow)
aw, ah = max(1, round(ow * scale)), max(1, round(oh * scale))
res = im.resize((aw, ah), Image.Resampling.BILINEAR)
open(sys.argv[4], 'wb').write(res.tobytes())
print(json.dumps({'origW': ow, 'origH': oh, 'w': aw, 'h': ah}))
`;
  const binPath = path.join(SCRATCH, path.basename(imgPath) + `.${maxWidth}_${maxDim}.rgba`);
  const metaJson = execFileSync('python3', ['-c', py, imgPath, String(maxWidth), String(maxDim), binPath], { encoding: 'utf8' });
  const meta = JSON.parse(metaJson.trim());
  const raw = fs.readFileSync(binPath);
  const data = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength);
  return {
    origW: meta.origW,
    origH: meta.origH,
    image: { width: meta.w, height: meta.h, data },
  };
}

function drawOverlay(imgPath, panels, outPath) {
  const py = `
import json, sys
from PIL import Image, ImageDraw
im = Image.open(sys.argv[1]).convert('RGBA')
overlay = Image.new('RGBA', im.size, (0, 0, 0, 0))
draw = ImageDraw.Draw(overlay)
panels = json.loads(sys.argv[2])
for i, p in enumerate(panels):
    x0, y0 = p['x'], p['y']
    x1, y1 = x0 + p['w'] - 1, y0 + p['h'] - 1
    if p['kind'] == 'bubble':
        color = (31, 162, 152, 255)
        fill = (31, 162, 152, 35)
    elif p.get('cutType') == 'forced':
        color = (229, 148, 22, 255)
        fill = (229, 148, 22, 28)
    else:
        color = (217, 79, 48, 255)
        fill = (217, 79, 48, 24)
    draw.rectangle([x0, y0, x1, y1], fill=fill, outline=color, width=5)
    label = f"{i+1}: {p['kind']}"
    draw.rectangle([x0+4, y0+4, x0+155, y0+34], fill=color)
    draw.text((x0+10, y0+10), label, fill=(255,255,255,255))
out = Image.alpha_composite(im, overlay).convert('RGB')
out.save(sys.argv[3], quality=92)
`;
  execFileSync('python3', ['-c', py, imgPath, JSON.stringify(panels), outPath]);
}

function makeCanvas(w, h, bg = [255, 255, 255]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

function fillRect(img, x, y, w, h, rgb) {
  for (let yy = Math.max(0, y); yy < Math.min(img.height, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(img.width, x + w); xx++) {
      const o = (yy * img.width + xx) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = 255;
    }
  }
}

function fillTexturedArt(img, x, y, w, h, seed = 1) {
  for (let yy = Math.max(0, y); yy < Math.min(img.height, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(img.width, x + w); xx++) {
      const o = (yy * img.width + xx) * 4;
      const v = (Math.sin(xx * 0.13 + seed) * 60 + Math.cos(yy * 0.09 + seed * 2) * 55 + 128);
      const c = (Math.sin((xx + yy) * 0.07 + seed) * 70 + 140);
      img.data[o] = Math.max(0, Math.min(255, Math.round(v)));
      img.data[o + 1] = Math.max(0, Math.min(255, Math.round((v + c) * 0.5)));
      img.data[o + 2] = Math.max(0, Math.min(255, Math.round(c)));
      img.data[o + 3] = 255;
    }
  }
}

function fillOval(img, cx, cy, rx, ry, fillRgb, borderRgb) {
  for (let yy = Math.max(0, cy - ry - 2); yy <= Math.min(img.height - 1, cy + ry + 2); yy++) {
    for (let xx = Math.max(0, cx - rx - 2); xx <= Math.min(img.width - 1, cx + rx + 2); xx++) {
      const dx = (xx - cx) / rx;
      const dy = (yy - cy) / ry;
      const d = dx * dx + dy * dy;
      if (d <= 1.15) {
        const o = (yy * img.width + xx) * 4;
        const c = d > 0.85 ? borderRgb : fillRgb;
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
      }
    }
  }
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('--- REAL GENERATED COMIC IMAGE TESTS ---');

test('Real demo_manhwa_strip.jpg (Auto + keep-separate)', () => {
  const { origW, origH, image } = loadImageWithPillow('public/samples/demo_manhwa_strip.jpg', 480, null);
  const res = detectPanels(image, { ...DEFAULT_OPTIONS, mode: 'auto', bubbleMode: 'keep-separate' }, origW, origH);
  console.log('  modeUsed:', res.modeUsed, 'auto:', res.autoDecision, 'elapsedMs:', res.elapsedMs);
  console.log('  panels:', res.panels.map((p) => `${p.kind}(${p.cutType}) x=${p.x} y=${p.y} ${p.w}x${p.h}`));
  drawOverlay('public/samples/demo_manhwa_strip.jpg', res.panels, path.join(SCRATCH, 'overlay_manhwa_separate.jpg'));
  assert.equal(res.modeUsed, 'strip');
  assert.equal(res.stats.panelCount, 4, `Expected 4 art panels, got ${res.stats.panelCount}`);
  assert.equal(res.stats.bubbleCount, 1, `Expected 1 floating bubble, got ${res.stats.bubbleCount}`);
});

test('Real demo_manhwa_strip.jpg (attach-smart)', () => {
  const { origW, origH, image } = loadImageWithPillow('public/samples/demo_manhwa_strip.jpg', 480, null);
  const res = detectPanels(image, { ...DEFAULT_OPTIONS, mode: 'strip', bubbleMode: 'attach-smart' }, origW, origH);
  console.log('  attach-smart panels:', res.panels.map((p) => `${p.kind}(attached=${p.attachedBubble}) y=${p.y} ${p.w}x${p.h}`));
  drawOverlay('public/samples/demo_manhwa_strip.jpg', res.panels, path.join(SCRATCH, 'overlay_manhwa_attach.jpg'));
  assert.equal(res.panels.length, 4);
  assert.equal(res.panels[1].attachedBubble, true, 'WAIT bubble should attach cleanly to panel 2');
});

test('Real demo_manhwa_strip.jpg (skip-text)', () => {
  const { origW, origH, image } = loadImageWithPillow('public/samples/demo_manhwa_strip.jpg', 480, null);
  const res = detectPanels(image, { ...DEFAULT_OPTIONS, mode: 'strip', bubbleMode: 'skip-text' }, origW, origH);
  assert.equal(res.panels.length, 4);
  assert.ok(res.panels.every((p) => p.kind === 'panel'));
});

test('Real demo_manhwa_strip.jpg (safe-slice Webtoon 800x1280)', () => {
  const { origW, origH, image } = loadImageWithPillow('public/samples/demo_manhwa_strip.jpg', 480, null);
  const res = detectPanels(image, { ...DEFAULT_OPTIONS, mode: 'safe-slice', platformPreset: 'webtoon' }, origW, origH);
  console.log('  safe-slice panels:', res.panels.map((p) => `${p.cutType} y=${p.y}..${p.y + p.h} h=${p.h}`));
  drawOverlay('public/samples/demo_manhwa_strip.jpg', res.panels, path.join(SCRATCH, 'overlay_manhwa_safeslice.jpg'));
  assert.equal(res.stats.forcedCount, 0, 'Should have 0 forced cuts on demo manhwa strip');
  assert.ok(res.panels.length >= 2);
});

test('Real demo_manga_page.jpg (Auto + RTL 5-panel grid w/ pop-out hair)', () => {
  const { origW, origH, image } = loadImageWithPillow('public/samples/demo_manga_page.jpg', 800, 900);
  const res = detectPanels(image, { ...DEFAULT_OPTIONS, mode: 'auto', readingOrder: 'rtl' }, origW, origH);
  console.log('  modeUsed:', res.modeUsed, 'auto:', res.autoDecision, 'elapsedMs:', res.elapsedMs);
  console.log('  manga panels:', res.panels.map((p) => `${p.cutType} x=${p.x} y=${p.y} ${p.w}x${p.h}`));
  drawOverlay('public/samples/demo_manga_page.jpg', res.panels, path.join(SCRATCH, 'overlay_manga_rtl.jpg'));
  assert.equal(res.modeUsed, 'manga');
  assert.equal(res.panels.length, 5, `Expected 5 manga panels, got ${res.panels.length}`);
  // Panel 1: top wide temple
  assert.ok(res.panels[0].w > origW * 0.7 && res.panels[0].y < origH * 0.12, 'Panel 1 should be top wide panel');
  // Panel 2: middle-right tall samurai (RTL!)
  assert.ok(res.panels[1].x > origW * 0.45 && res.panels[1].h > origH * 0.3, 'Panel 2 (RTL) should be tall right samurai panel');
  // Panel 3: top-left hilt
  assert.ok(res.panels[2].x < origW * 0.15 && res.panels[2].y < res.panels[3].y, 'Panel 3 should be top-left hilt');
  // Panel 4: bottom-left eye
  assert.ok(res.panels[3].x < origW * 0.15, 'Panel 4 should be bottom-left eye');
  // Panel 5: bottom wide action slash
  assert.ok(res.panels[4].w > origW * 0.7 && res.panels[4].y > origH * 0.65, 'Panel 5 should be bottom wide action panel');
});

console.log('\n--- SYNTHETIC TORTURE TESTS ---');

test('Synthetic noisy black/gradient/colored gutters + bubble', () => {
  const w = 400;
  const h = 1600;
  const img = makeCanvas(w, h, [8, 8, 10]);
  // Add subtle JPEG-like noise to black gutter
  for (let i = 0; i < w * h; i++) {
    const n = (i * 17) % 5;
    img.data[i * 4] = Math.min(255, img.data[i * 4] + n);
    img.data[i * 4 + 1] = Math.min(255, img.data[i * 4 + 1] + n);
    img.data[i * 4 + 2] = Math.min(255, img.data[i * 4 + 2] + n);
  }
  // Panel 1
  fillTexturedArt(img, 10, 40, 380, 260, 1);
  // Floating white speech bubble inside noisy black gutter
  fillOval(img, 200, 390, 75, 42, [252, 252, 252], [20, 20, 20]);
  for (let xx = 155; xx <= 245; xx += 10) {
    fillRect(img, xx, 384, 5, 14, [15, 15, 15]);
  }
  // Panel 2
  fillTexturedArt(img, 10, 490, 380, 280, 2);
  // Smooth vertical black->sepia->white gradient gutter (y=770..950)
  for (let y = 770; y < 950; y++) {
    const t = (y - 770) / 180;
    fillRect(img, 0, y, w, 1, [Math.round(t * 245), Math.round(t * 235), Math.round(t * 215)]);
  }
  // Panel 3
  fillTexturedArt(img, 10, 950, 380, 250, 3);
  // Solid teal-slate gutter
  fillRect(img, 0, 1200, w, 120, [30, 52, 68]);
  // Panel 4
  fillTexturedArt(img, 10, 1320, 380, 230, 4);

  const res = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'strip', bubbleMode: 'keep-separate' });
  console.log('  noisy synth:', res.panels.map((p) => `${p.kind} y=${p.y} h=${p.h}`));
  assert.equal(res.stats.panelCount, 4);
  assert.equal(res.stats.bubbleCount, 1);
});

test('Synthetic touching panels separated by 2px black border line', () => {
  const w = 400, h = 650;
  const img = makeCanvas(w, h, [255, 255, 255]);
  fillTexturedArt(img, 0, 0, w, 300, 10);
  fillRect(img, 0, 300, w, 2, [5, 5, 5]);
  fillTexturedArt(img, 0, 302, w, 348, 22);
  const res = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'strip', splitHardBorders: true });
  console.log('  touching border:', res.panels.map((p) => `${p.cutType} y=${p.y} h=${p.h}`));
  assert.equal(res.panels.length, 2);
});

test('Synthetic side-by-side 2-panel split inside vertical strip', () => {
  const w = 400, h = 820;
  const img = makeCanvas(w, h, [255, 255, 255]);
  fillTexturedArt(img, 0, 0, w, 280, 1);
  // Gap
  fillTexturedArt(img, 0, 340, 188, 260, 2);
  fillTexturedArt(img, 212, 340, 188, 260, 3);
  // Gap
  fillTexturedArt(img, 0, 650, w, 170, 4);
  const res = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'strip', splitSideBySide: true, readingOrder: 'ltr' });
  console.log('  side-by-side:', res.panels.map((p) => `${p.cutType} x=${p.x} y=${p.y} ${p.w}x${p.h}`));
  assert.equal(res.panels.length, 4);
});

test('Synthetic Safe-Slice flags forced split on ultra-tall continuous panel', () => {
  const w = 400, h = 1500;
  const img = makeCanvas(w, h, [255, 255, 255]);
  fillTexturedArt(img, 0, 0, w, h, 7);
  const res = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'safe-slice', platformPreset: 'webtoon' });
  console.log('  tall forced slice:', res.panels.map((p) => `${p.cutType} y=${p.y} h=${p.h}`));
  assert.ok(res.panels.length >= 3);
  assert.ok(res.stats.forcedCount >= 1);
});

test('Synthetic dark-mode (black gutter) manga page LTR vs RTL', () => {
  const w = 600, h = 800;
  const img = makeCanvas(w, h, [10, 10, 12]);
  // Top left & right panels with white frames + art
  fillRect(img, 30, 30, 255, 350, [240, 240, 240]);
  fillTexturedArt(img, 34, 34, 247, 342, 1);
  fillRect(img, 315, 30, 255, 350, [240, 240, 240]);
  fillTexturedArt(img, 319, 34, 247, 342, 2);
  // Bottom wide panel
  fillRect(img, 30, 415, 540, 350, [240, 240, 240]);
  fillTexturedArt(img, 34, 419, 532, 342, 3);

  const rtl = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'manga', readingOrder: 'rtl' });
  const ltr = detectPanels(img, { ...DEFAULT_OPTIONS, mode: 'manga', readingOrder: 'ltr' });
  assert.equal(rtl.panels.length, 3);
  assert.ok(rtl.panels[0].x > rtl.panels[1].x, 'RTL panel 1 must be rightmost');
  assert.ok(ltr.panels[0].x < ltr.panels[1].x, 'LTR panel 1 must be leftmost');
});

test('ZIP writer passes Python zipfile.testzip() integrity check', () => {
  const enc = new TextEncoder();
  const zipBytes = buildZipBytes([
    { name: '001_panel.txt', data: enc.encode('hello panelcut studio 1') },
    { name: 'sub/002_é_panel.bin', data: new Uint8Array([0, 1, 2, 255, 128, 64]) },
  ]);
  const zPath = path.join(SCRATCH, 'test_out.zip');
  fs.writeFileSync(zPath, zipBytes);
  const py = `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    assert bad is None, f"Bad CRC: {bad}"
    names = zf.namelist()
    assert names == ['001_panel.txt', 'sub/002_é_panel.bin'], names
    assert zf.read('001_panel.txt') == b'hello panelcut studio 1'
    assert zf.read('sub/002_é_panel.bin') == bytes([0,1,2,255,128,64])
print('ZIP OK:', names)
`;
  const out = execFileSync('python3', ['-c', py, zPath], { encoding: 'utf8' });
  console.log(' ', out.trim());
});

console.log(`\nTotal passed: ${passed}`);
