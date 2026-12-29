import {
  DEFAULT_OPTIONS,
  detectPanels,
  tightTrimBox,
} from './panel-engine.js';
import { buildZipBlob, extractZipImages, naturalCompare } from './zip-writer.js';

// ==================== State ====================

const state = {
  files: [], // { id, name, size, url, img, origW, origH }
  stitch: true,
  activeUnitIdx: 0,
  units: [], // virtual strip OR individual pages
  options: { ...DEFAULT_OPTIONS },
  tool: 'adjust', // 'adjust' | 'split' | 'draw'
  zoom: 'fit', // 'fit' | number (0.25..3)
  filter: 'all', // 'all' | 'panel' | 'bubble' | 'warn' | 'excluded'
  backdrop: 'checker', // 'checker' | 'light' | 'dark'
  showSignal: false,
  selectedPanelId: null,
  lightboxPanelId: null,
  resultsLimit: 48,
  thumbCache: new Map(), // panelKey -> dataURL
  busy: false,
};

let fileIdCounter = 1;
let panelIdCounter = 1000;
let dragFileIdx = null;
let resizeTimer = null;
let detectTimer = null;

// ==================== DOM References ====================

const $ = (id) => document.getElementById(id);

const dom = {
  emptyStage: $('emptyStage'),
  studioStage: $('studioStage'),
  busyBar: $('busyBar'),
  fileInput: $('fileInput'),
  folderInput: $('folderInput'),
  dropzoneHero: $('dropzoneHero'),
  btnBrowseFiles: $('btnBrowseFiles'),
  btnBrowseFolder: $('btnBrowseFolder'),
  btnAddMoreTop: $('btnAddMoreTop'),
  btnClearAll: $('btnClearAll'),
  btnThemeToggle: $('btnThemeToggle'),
  iconSun: $('iconSun'),
  iconMoon: $('iconMoon'),
  btnDemoManhwa: $('btnDemoManhwa'),
  btnDemoManga: $('btnDemoManga'),
  mobileViewTabs: $('mobileViewTabs'),
  tabInspector: $('tabInspector'),
  tabResults: $('tabResults'),
  mobilePanelCount: $('mobilePanelCount'),
  workspace: $('workspace'),
  fileQueue: $('fileQueue'),
  stitchWrap: $('stitchWrap'),
  chkStitch: $('chkStitch'),
  totalSizeLabel: $('totalSizeLabel'),
  modeButtons: Array.from(document.querySelectorAll('[data-mode]')),
  ctrlBubbleWrap: $('ctrlBubbleWrap'),
  selBubbleMode: $('selBubbleMode'),
  ctrlPlatformWrap: $('ctrlPlatformWrap'),
  selPlatform: $('selPlatform'),
  inpCustomRatio: $('inpCustomRatio'),
  ctrlReadingWrap: $('ctrlReadingWrap'),
  selReadingOrder: $('selReadingOrder'),
  btnToggleTuning: $('btnToggleTuning'),
  tuningDrawer: $('tuningDrawer'),
  rngSensitivity: $('rngSensitivity'),
  valSensitivity: $('valSensitivity'),
  rngMinPanel: $('rngMinPanel'),
  valMinPanel: $('valMinPanel'),
  rngPadding: $('rngPadding'),
  valPadding: $('valPadding'),
  chkHardBorders: $('chkHardBorders'),
  chkSideBySide: $('chkSideBySide'),
  chkTrimMargins: $('chkTrimMargins'),
  chkSkipBlank: $('chkSkipBlank'),
  chkDiagMask: $('chkDiagMask'),
  btnResetDefaults: $('btnResetDefaults'),
  statsPills: $('statsPills'),
  toolButtons: Array.from(document.querySelectorAll('[data-tool]')),
  btnUndo: $('btnUndo'),
  btnRedo: $('btnRedo'),
  btnReauto: $('btnReauto'),
  btnToggleSignal: $('btnToggleSignal'),
  btnZoomOut: $('btnZoomOut'),
  btnZoomIn: $('btnZoomIn'),
  btnZoomFit: $('btnZoomFit'),
  zoomReadout: $('zoomReadout'),
  selectionBar: $('selectionBar'),
  selBadge: $('selBadge'),
  selDims: $('selDims'),
  selWarn: $('selWarn'),
  btnSelToggleExclude: $('btnSelToggleExclude'),
  btnSelMergeNext: $('btnSelMergeNext'),
  btnSelTrim: $('btnSelTrim'),
  btnSelDownload: $('btnSelDownload'),
  btnSelDelete: $('btnSelDelete'),
  inspectorViewport: $('inspectorViewport'),
  energyProfileCanvas: $('energyProfileCanvas'),
  comicCanvasStack: $('comicCanvasStack'),
  sourceImagesContainer: $('sourceImagesContainer'),
  overlayLayer: $('overlayLayer'),
  filterButtons: Array.from(document.querySelectorAll('[data-filter]')),
  bgButtons: Array.from(document.querySelectorAll('[data-bg]')),
  resultsGrid: $('resultsGrid'),
  resultsEmpty: $('resultsEmpty'),
  selFormat: $('selFormat'),
  selResize: $('selResize'),
  selFraming: $('selFraming'),
  selPadFill: $('selPadFill'),
  exportProgressWrap: $('exportProgressWrap'),
  exportProgressFill: $('exportProgressFill'),
  exportSummary: $('exportSummary'),
  btnDownloadZip: $('btnDownloadZip'),
  lightboxModal: $('lightboxModal'),
  lightboxBadge: $('lightboxBadge'),
  lightboxTitle: $('lightboxTitle'),
  lightboxStage: $('lightboxStage'),
  lightboxImg: $('lightboxImg'),
  lightboxMeta: $('lightboxMeta'),
  btnLbToggleExclude: $('btnLbToggleExclude'),
  btnLbDownload: $('btnLbDownload'),
  btnLbClose: $('btnLbClose'),
  btnLbPrev: $('btnLbPrev'),
  btnLbNext: $('btnLbNext'),
  toastRegion: $('toastRegion'),
};

// ==================== Helpers ====================

function toast(msg, isError = false) {
  const el = document.createElement('div');
  el.className = isError ? 'toast error' : 'toast';
  el.textContent = msg;
  dom.toastRegion.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.25s ease';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

function setBusy(flag) {
  state.busy = flag;
  dom.busyBar.classList.toggle('hidden', !flag);
}

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function padNum(n, digits = 3) {
  return String(n).padStart(digits, '0');
}

function clonePanels(panels) {
  return panels.map((p) => ({
    ...p,
    polygon: p.polygon ? p.polygon.map((pt) => ({ ...pt })) : null,
  }));
}

function getActiveUnit() {
  return state.units[state.activeUnitIdx] || null;
}

function getPanelById(unit, id) {
  return unit?.panels.find((p) => p.id === id) || null;
}

function panelCacheKey(unit, p) {
  return `${unit.key}|${p.id}|${p.x},${p.y},${p.w},${p.h}|${p.polygon ? 'poly' : 'rect'}`;
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

// ==================== Theme ====================

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  dom.iconSun.classList.toggle('hidden', dark);
  dom.iconMoon.classList.toggle('hidden', !dark);
  try {
    localStorage.setItem('panelcut_theme', theme);
  } catch { /* ignore */ }
}

(function initTheme() {
  let saved = 'light';
  try {
    saved = localStorage.getItem('panelcut_theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  } catch { /* ignore */ }
  applyTheme(saved);
})();

// ==================== File Loading ====================

async function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = url;
  });
}

async function addFileObjects(fileList, replace = false) {
  const incoming = Array.from(fileList || []);
  if (incoming.length === 0) return;

  setBusy(true);
  try {
    const expanded = [];
    for (const file of incoming) {
      const lower = (file.name || '').toLowerCase();
      if (lower.endsWith('.zip') || lower.endsWith('.cbz') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
        try {
          toast(`Extracting chapter archive: ${file.name}...`);
          const buf = await file.arrayBuffer();
          const extracted = await extractZipImages(buf);
          for (const item of extracted) {
            expanded.push(new File([item.data], item.name, { type: item.type }));
          }
          toast(`Loaded ${extracted.length} images from ${file.name}`);
        } catch (err) {
          toast(err.message || `Could not open archive: ${file.name}`, true);
        }
      } else if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '')) {
        expanded.push(file);
      }
    }

    if (expanded.length === 0) {
      toast('No supported images found. Try JPG, PNG, WebP, AVIF, or a .zip / .cbz chapter.', true);
      return;
    }

    // Natural numeric sort so 1.jpg, 2.jpg, ..., 10.jpg stay in exact chapter reading order
    if (expanded.length > 1) {
      expanded.sort((a, b) => naturalCompare(a.webkitRelativePath || a.name, b.webkitRelativePath || b.name));
    }

    if (replace) {
      cleanupFiles();
    }
    const added = [];
    for (let i = 0; i < expanded.length; i++) {
      const file = expanded[i];
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImageElement(url);
        added.push({
          id: `f_${fileIdCounter++}`,
          name: file.name || 'image.png',
          size: file.size || 0,
          url,
          img,
          origW: img.naturalWidth,
          origH: img.naturalHeight,
        });
      } catch {
        URL.revokeObjectURL(url);
        toast(`Skipped unreadable file: ${file.name}`, true);
      }
      if (i > 0 && i % 12 === 0) await nextFrame();
    }
    if (added.length === 0) return;

    state.files.push(...added);
    state.resultsLimit = 48;

    // Smart default: if user drops multiple portrait/square manga pages, process per page;
    // tall webtoon/manhwa strips stitch seamlessly into one continuous chapter!
    if (replace && added.length > 1) {
      const avgAspect = added.reduce((s, f) => s + f.origH / Math.max(1, f.origW), 0) / added.length;
      if (avgAspect < 1.55) {
        state.stitch = false;
        dom.chkStitch.checked = false;
      } else {
        state.stitch = true;
        dom.chkStitch.checked = true;
      }
    }

    syncStageVisibility();
    renderFileQueue();
    rebuildUnits();
    await runDetectionAll();
  } finally {
    setBusy(false);
  }
}

async function loadDemo(kind) {
  setBusy(true);
  try {
    const src = kind === 'manga' ? './samples/demo_manga_page.jpg' : './samples/demo_manhwa_strip.jpg';
    const name = kind === 'manga' ? 'demo_manga_page.jpg' : 'demo_manhwa_strip.jpg';
    const res = await fetch(src);
    if (!res.ok) throw new Error('Demo asset unavailable');
    const blob = await res.blob();
    const file = new File([blob], name, { type: blob.type || 'image/jpeg' });

    // Configure clean showcase defaults matching the sample
    state.options.mode = 'auto';
    state.options.readingOrder = 'rtl';
    state.options.bubbleMode = 'keep-separate';
    syncOptionUI();

    await addFileObjects([file], true);
    toast(kind === 'manga' ? 'Loaded demo manga page (RTL 5-panel grid)' : 'Loaded demo manhwa strip (black, gradient & bubble)');
  } catch (err) {
    toast(err.message || 'Failed to load demo image', true);
  } finally {
    setBusy(false);
  }
}

function cleanupFiles() {
  for (const f of state.files) {
    if (f.url) URL.revokeObjectURL(f.url);
  }
  state.files = [];
  state.units = [];
  state.activeUnitIdx = 0;
  state.selectedPanelId = null;
  state.lightboxPanelId = null;
  state.thumbCache.clear();
  dom.sourceImagesContainer.innerHTML = '';
  dom.overlayLayer.innerHTML = '';
  dom.resultsGrid.innerHTML = '';
}

function syncStageVisibility() {
  const hasFiles = state.files.length > 0;
  dom.emptyStage.classList.toggle('hidden', hasFiles);
  dom.studioStage.classList.toggle('hidden', !hasFiles);
  dom.btnAddMoreTop.classList.toggle('hidden', !hasFiles);
  dom.btnClearAll.classList.toggle('hidden', !hasFiles);
  dom.mobileViewTabs.classList.toggle('hidden', !hasFiles);
}

// ==================== Virtual Strip & Page Builder ====================

function rebuildUnits() {
  state.thumbCache.clear();
  state.selectedPanelId = null;
  state.units = [];

  if (state.files.length === 0) return;

  if (state.stitch && state.files.length > 1) {
    // Normalize all strips to max native width so seams match edge-to-edge seamlessly
    const maxW = Math.max(...state.files.map((f) => f.origW));
    let y = 0;
    const segments = state.files.map((f) => {
      const scale = maxW / f.origW;
      const scaledH = Math.max(1, Math.round(f.origH * scale));
      const seg = {
        file: f,
        offsetY: y,
        scaledW: maxW,
        scaledH,
        origW: f.origW,
        origH: f.origH,
      };
      y += scaledH;
      return seg;
    });
    state.units.push({
      key: `strip_${segments.map((s) => s.file.id).join('_')}`,
      label: `Stitched Strip (${segments.length} files)`,
      segments,
      totalW: maxW,
      totalH: y,
      panels: [],
      history: [],
      redoStack: [],
      result: null,
    });
  } else {
    for (const f of state.files) {
      state.units.push({
        key: `page_${f.id}`,
        label: f.name,
        segments: [{
          file: f,
          offsetY: 0,
          scaledW: f.origW,
          scaledH: f.origH,
          origW: f.origW,
          origH: f.origH,
        }],
        totalW: f.origW,
        totalH: f.origH,
        panels: [],
        history: [],
        redoStack: [],
        result: null,
      });
    }
  }

  state.activeUnitIdx = Math.min(state.activeUnitIdx, Math.max(0, state.units.length - 1));
  dom.stitchWrap.classList.toggle('hidden', state.files.length <= 1);
}

/**
 * Renders a vertical slice [yStartOrig, yEndOrig) of a virtual unit into a crisp analysis RGBA buffer
 * without ever hitting browser max canvas height limits.
 */
function sampleUnitSlice(unit, yStartOrig, yEndOrig, analysisWidth) {
  const scale = Math.min(1, analysisWidth / Math.max(1, unit.totalW));
  const sliceHOrig = Math.max(1, yEndOrig - yStartOrig);
  const aw = Math.max(8, Math.round(unit.totalW * scale));
  const ah = Math.max(8, Math.round(sliceHOrig * scale));
  const canvas = document.createElement('canvas');
  canvas.width = aw;
  canvas.height = ah;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'medium';

  for (const seg of unit.segments) {
    const segTop = seg.offsetY;
    const segBot = seg.offsetY + seg.scaledH;
    const ovTop = Math.max(yStartOrig, segTop);
    const ovBot = Math.min(yEndOrig, segBot);
    if (ovBot <= ovTop) continue;

    const scaleToOrigY = seg.origH / seg.scaledH;
    const sy = (ovTop - segTop) * scaleToOrigY;
    const sh = (ovBot - ovTop) * scaleToOrigY;
    const dy = (ovTop - yStartOrig) * scale;
    const dh = (ovBot - ovTop) * scale;
    ctx.drawImage(seg.file.img, 0, sy, seg.origW, sh, 0, dy, aw, dh);
  }

  const imgData = ctx.getImageData(0, 0, aw, ah);
  canvas.width = 0;
  canvas.height = 0;
  return { width: aw, height: ah, data: imgData.data };
}

function sampleUnitForAnalysis(unit, modeHint) {
  const aspect = unit.totalH / Math.max(1, unit.totalW);
  const usePageRes = modeHint === 'manga' || (modeHint === 'auto' && aspect < 1.9);
  const targetW = usePageRes
    ? Math.round(unit.totalW * Math.min(1, 860 / Math.max(unit.totalW, unit.totalH)))
    : Math.min(unit.totalW, 480);
  return sampleUnitSlice(unit, 0, unit.totalH, targetW);
}

// ==================== Detection Pipeline ====================

async function runDetectionAll() {
  if (state.units.length === 0) return;
  setBusy(true);
  await nextFrame();
  try {
    for (let i = 0; i < state.units.length; i++) {
      await runDetectionForUnit(state.units[i]);
      if (i > 0 && i % 3 === 0) await nextFrame();
    }
    updateContextControlVisibility();
    renderInspector();
    renderResults();
    updateStatsUI();
  } finally {
    setBusy(false);
  }
}

/**
 * Processes an entire ultra-tall manhwa/manhua chapter strip in crisp overlapping windows,
 * snapping each handoff cleanly inside a safe gutter so zero panels split across windows.
 */
async function detectFullChapterStrip(unit) {
  const t0 = performance.now();
  const analysisWidth = Math.min(unit.totalW, 480);
  const scale = analysisWidth / Math.max(1, unit.totalW);
  // Keep each scratch canvas comfortably small (~9000px scaled tall => ~17 MB RAM max)
  const windowOrigH = Math.round(9000 / scale);
  const overlapOrigH = Math.round(unit.totalW * 2.2);

  const collected = [];
  const energyChunks = [];
  let gutterThresh = 0.48;
  let yCursor = 0;
  let modeUsed = state.options.mode === 'safe-slice' ? 'safe-slice' : 'strip';

  while (yCursor < unit.totalH) {
    const winEnd = Math.min(unit.totalH, yCursor + windowOrigH);
    const isLast = winEnd >= unit.totalH;
    const sliceBuf = sampleUnitSlice(unit, yCursor, winEnd, analysisWidth);
    const chunkOpts = {
      ...state.options,
      mode: modeUsed,
    };
    const chunkRes = detectPanels(sliceBuf, chunkOpts, unit.totalW, winEnd - yCursor);
    gutterThresh = chunkRes.gutterThresh || gutterThresh;

    let handoffY = winEnd;
    if (!isLast && chunkRes.panels.length >= 2) {
      // Drop the trailing partial panel that touches the window end; resume cleanly from its top!
      const safeCutoffLocal = winEnd - yCursor - Math.round(overlapOrigH * 0.45);
      const keepPanels = [];
      let nextStartLocal = null;

      for (const p of chunkRes.panels) {
        if (p.y + p.h <= safeCutoffLocal) {
          keepPanels.push(p);
        } else if (nextStartLocal === null) {
          // Resume slightly before this panel's top inside a guaranteed clean gutter
          const prevBottom = keepPanels.length > 0 ? keepPanels[keepPanels.length - 1].y + keepPanels[keepPanels.length - 1].h : 0;
          const midGutter = Math.floor((prevBottom + p.y) * 0.5);
          nextStartLocal = Math.max(Math.round(unit.totalW * 0.2), midGutter > prevBottom ? midGutter : Math.max(0, p.y - 12));
          break;
        }
      }

      if (keepPanels.length === 0) {
        // Ultra-tall single uninterrupted illustration: advance cleanly by the last emitted panel or safe step
        const fallbackStep = Math.max(Math.round(windowOrigH * 0.65), chunkRes.panels[0].y + chunkRes.panels[0].h);
        for (const p of chunkRes.panels) {
          if (p.y < fallbackStep) collected.push({ ...p, y: p.y + yCursor });
        }
        handoffY = yCursor + fallbackStep;
      } else {
        for (const p of keepPanels) collected.push({ ...p, y: p.y + yCursor });
        handoffY = yCursor + (nextStartLocal ?? safeCutoffLocal);
      }
    } else {
      for (const p of chunkRes.panels) collected.push({ ...p, y: p.y + yCursor });
      handoffY = winEnd;
    }

    if (chunkRes.rowEnergy) {
      const targetSliceRatio = Math.max(0, Math.min(1, (handoffY - yCursor) / Math.max(1, winEnd - yCursor)));
      const takeRows = Math.max(1, Math.round(chunkRes.rowEnergy.length * targetSliceRatio));
      energyChunks.push(chunkRes.rowEnergy.subarray(0, takeRows));
    }

    if (handoffY <= yCursor) break;
    yCursor = handoffY;
    await nextFrame();
  }

  // Downsample combined signal profile to <= 6000 points for smooth canvas drawing
  const totalERows = energyChunks.reduce((s, a) => s + a.length, 0);
  let rowEnergy = null;
  if (totalERows > 0) {
    const outLen = Math.min(6000, totalERows);
    rowEnergy = new Float32Array(outLen);
    let cursor = 0;
    const flat = new Float32Array(totalERows);
    for (const ch of energyChunks) {
      flat.set(ch, cursor);
      cursor += ch.length;
    }
    for (let i = 0; i < outLen; i++) {
      rowEnergy[i] = flat[Math.min(totalERows - 1, Math.floor((i / outLen) * totalERows))];
    }
  }

  const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
  return {
    modeUsed,
    autoDecision: { kind: 'strip', reason: 'Streaming full-chapter strip engine', aspect: unit.totalH / Math.max(1, unit.totalW) },
    width: unit.totalW,
    height: unit.totalH,
    panels: collected,
    gutterRuns: [],
    rowEnergy,
    gutterThresh,
    elapsedMs,
    stats: {
      panelCount: collected.filter((p) => p.kind === 'panel').length,
      bubbleCount: collected.filter((p) => p.kind === 'bubble').length,
      forcedCount: collected.filter((p) => p.cutType === 'forced').length,
      seamCount: 0,
      noiseStd: 0,
    },
  };
}

async function runDetectionForUnit(unit) {
  const aspect = unit.totalH / Math.max(1, unit.totalW);
  const scaleStrip = Math.min(1, 480 / Math.max(1, unit.totalW));
  const scaledH = unit.totalH * scaleStrip;
  const isStripMode = state.options.mode === 'strip' || state.options.mode === 'safe-slice' || (state.options.mode === 'auto' && aspect >= 1.9);

  let res;
  if (isStripMode && scaledH > 10500) {
    res = await detectFullChapterStrip(unit);
  } else {
    const analysis = sampleUnitForAnalysis(unit, state.options.mode);
    res = detectPanels(analysis, state.options, unit.totalW, unit.totalH);
  }

  unit.result = res;
  unit.panels = res.panels.map((p) => ({
    ...p,
    id: `p_${panelIdCounter++}`,
  }));
  unit.history = [];
  unit.redoStack = [];
  state.selectedPanelId = null;
  // Clear cached thumbs for this unit
  for (const k of Array.from(state.thumbCache.keys())) {
    if (k.startsWith(unit.key + '|')) state.thumbCache.delete(k);
  }
}

function scheduleRedetect() {
  clearTimeout(detectTimer);
  detectTimer = setTimeout(async () => {
    if (state.units.length === 0) return;
    await runDetectionAll();
  }, 160);
}

// ==================== Undo / Redo History ====================

function pushHistory(unit) {
  unit.history.push(clonePanels(unit.panels));
  if (unit.history.length > 40) unit.history.shift();
  unit.redoStack = [];
  updateUndoButtons();
}

function undo() {
  const unit = getActiveUnit();
  if (!unit || unit.history.length === 0) return;
  unit.redoStack.push(clonePanels(unit.panels));
  unit.panels = unit.history.pop();
  if (state.selectedPanelId && !getPanelById(unit, state.selectedPanelId)) {
    state.selectedPanelId = null;
  }
  renderOverlayBoxes();
  renderResults();
  updateStatsUI();
  updateUndoButtons();
}

function redo() {
  const unit = getActiveUnit();
  if (!unit || unit.redoStack.length === 0) return;
  unit.history.push(clonePanels(unit.panels));
  unit.panels = unit.redoStack.pop();
  renderOverlayBoxes();
  renderResults();
  updateStatsUI();
  updateUndoButtons();
}

function updateUndoButtons() {
  const unit = getActiveUnit();
  dom.btnUndo.disabled = !unit || unit.history.length === 0;
  dom.btnRedo.disabled = !unit || unit.redoStack.length === 0;
}

// ==================== Full-Resolution Cropper & Exporter ====================

function sampleEdgeColor(ctx, w, h) {
  try {
    const samples = [];
    const coords = [
      [0, 0], [Math.floor(w / 2), 0], [w - 1, 0],
      [0, Math.floor(h / 2)], [w - 1, Math.floor(h / 2)],
      [0, h - 1], [Math.floor(w / 2), h - 1], [w - 1, h - 1],
    ];
    for (const [x, y] of coords) {
      const d = ctx.getImageData(x, y, 1, 1).data;
      samples.push([d[0], d[1], d[2]]);
    }
    const r = Math.round(samples.reduce((s, c) => s + c[0], 0) / samples.length);
    const g = Math.round(samples.reduce((s, c) => s + c[1], 0) / samples.length);
    const b = Math.round(samples.reduce((s, c) => s + c[2], 0) / samples.length);
    return `rgb(${r},${g},${b})`;
  } catch {
    return '#ffffff';
  }
}

/**
 * Renders a panel strictly from the ORIGINAL full-resolution source bitmap(s).
 * Correctly stitches pixels if a panel spans across multiple uploaded files.
 */
function renderPanelToCanvas(unit, panel, opts = {}) {
  const {
    maxWidth = null, // null = native
    framing = 'tight', // 'tight' | '9:16' | '4:5' | '1:1'
    padFill = 'auto', // 'auto' | '#000000' | '#ffffff' | 'blur'
    applyPolygonMask = state.options.maskDiagonalCorners,
  } = opts;

  const px = Math.max(0, Math.round(panel.x));
  const py = Math.max(0, Math.round(panel.y));
  const pw = Math.max(1, Math.min(unit.totalW - px, Math.round(panel.w)));
  const ph = Math.max(1, Math.min(unit.totalH - py, Math.round(panel.h)));

  // Step 1: Draw raw native crop (stitching any crossed file seams cleanly)
  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = pw;
  cropCanvas.height = ph;
  const cCtx = cropCanvas.getContext('2d');
  cCtx.imageSmoothingEnabled = true;
  cCtx.imageSmoothingQuality = 'high';

  const hasPoly = applyPolygonMask && Array.isArray(panel.polygon) && panel.polygon.length >= 3;
  if (hasPoly) {
    cCtx.fillStyle = unit.result?.background?.isDark ? '#0a0a0c' : '#ffffff';
    cCtx.fillRect(0, 0, pw, ph);
    cCtx.save();
    cCtx.beginPath();
    cCtx.moveTo(panel.polygon[0].x - px, panel.polygon[0].y - py);
    for (let i = 1; i < panel.polygon.length; i++) {
      cCtx.lineTo(panel.polygon[i].x - px, panel.polygon[i].y - py);
    }
    cCtx.closePath();
    cCtx.clip();
  }

  for (const seg of unit.segments) {
    const segTop = seg.offsetY;
    const segBot = seg.offsetY + seg.scaledH;
    const ovTop = Math.max(py, segTop);
    const ovBot = Math.min(py + ph, segBot);
    if (ovBot <= ovTop) continue;

    const scaleToOrigX = seg.origW / seg.scaledW;
    const scaleToOrigY = seg.origH / seg.scaledH;
    const sx = px * scaleToOrigX;
    const sy = (ovTop - segTop) * scaleToOrigY;
    const sw = pw * scaleToOrigX;
    const sh = (ovBot - ovTop) * scaleToOrigY;
    const dy = ovTop - py;
    const dh = ovBot - ovTop;

    cCtx.drawImage(seg.file.img, sx, sy, sw, sh, 0, dy, pw, dh);
  }

  if (hasPoly) cCtx.restore();

  // Step 2: Optional resize & framing pad
  let drawW = pw;
  let drawH = ph;
  if (maxWidth && pw > maxWidth) {
    const r = maxWidth / pw;
    drawW = Math.round(pw * r);
    drawH = Math.max(1, Math.round(ph * r));
  }

  if (framing === 'tight') {
    if (drawW === pw && drawH === ph) return cropCanvas;
    const out = document.createElement('canvas');
    out.width = drawW;
    out.height = drawH;
    const oCtx = out.getContext('2d');
    oCtx.imageSmoothingEnabled = true;
    oCtx.imageSmoothingQuality = 'high';
    oCtx.drawImage(cropCanvas, 0, 0, drawW, drawH);
    cropCanvas.width = 0; cropCanvas.height = 0;
    return out;
  }

  const ratioMap = { '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1 };
  const targetAR = ratioMap[framing] || (drawW / drawH);
  const curAR = drawW / Math.max(1, drawH);
  let outW, outH;
  if (curAR > targetAR) {
    outW = drawW;
    outH = Math.round(drawW / targetAR);
  } else {
    outH = drawH;
    outW = Math.round(drawH * targetAR);
  }

  const out = document.createElement('canvas');
  out.width = Math.max(1, outW);
  out.height = Math.max(1, outH);
  const oCtx = out.getContext('2d');
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';

  if (padFill === 'blur') {
    // Draw softly blurred cover backdrop behind sharp panel
    const coverScale = Math.max(outW / pw, outH / ph) * 1.15;
    const bw = pw * coverScale;
    const bh = ph * coverScale;
    oCtx.save();
    oCtx.filter = 'blur(26px) brightness(0.75)';
    oCtx.drawImage(cropCanvas, (outW - bw) / 2, (outH - bh) / 2, bw, bh);
    oCtx.restore();
  } else if (padFill === 'auto') {
    oCtx.fillStyle = sampleEdgeColor(cCtx, pw, ph);
    oCtx.fillRect(0, 0, outW, outH);
  } else {
    oCtx.fillStyle = padFill;
    oCtx.fillRect(0, 0, outW, outH);
  }

  oCtx.drawImage(cropCanvas, Math.round((outW - drawW) / 2), Math.round((outH - drawH) / 2), drawW, drawH);
  cropCanvas.width = 0; cropCanvas.height = 0;
  return out;
}

function getPanelThumbUrl(unit, panel) {
  const key = panelCacheKey(unit, panel);
  if (state.thumbCache.has(key)) return state.thumbCache.get(key);
  const c = renderPanelToCanvas(unit, panel, { maxWidth: 380, framing: 'tight' });
  // If very tall, cap height cleanly for thumbnail grid speed
  let finalCanvas = c;
  if (c.height > 460) {
    const r = 460 / c.height;
    const t = document.createElement('canvas');
    t.width = Math.max(1, Math.round(c.width * r));
    t.height = 460;
    const tx = t.getContext('2d');
    tx.drawImage(c, 0, 0, t.width, t.height);
    c.width = 0; c.height = 0;
    finalCanvas = t;
  }
  const url = finalCanvas.toDataURL('image/jpeg', 0.86);
  finalCanvas.width = 0; finalCanvas.height = 0;
  state.thumbCache.set(key, url);
  return url;
}

function canvasToBlob(canvas, mime, quality = 0.92) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mime, quality);
  });
}

function extForMime(mime) {
  if (mime === 'image/jpeg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  return 'png';
}

async function downloadSinglePanel(unit, panel, indexNum) {
  const mime = dom.selFormat.value;
  const maxW = dom.selResize.value === 'orig' ? null : Number(dom.selResize.value);
  const framing = dom.selFraming.value;
  const padFill = dom.selPadFill.value;

  const canvas = renderPanelToCanvas(unit, panel, { maxWidth: maxW, framing, padFill });
  const blob = await canvasToBlob(canvas, mime, mime === 'image/png' ? 1 : 0.93);
  canvas.width = 0; canvas.height = 0;
  if (!blob) {
    toast('Failed to encode panel image', true);
    return;
  }
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `panel_${padNum(indexNum)}.${extForMime(mime)}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadAllZip() {
  const allItems = [];
  for (let u = 0; u < state.units.length; u++) {
    const unit = state.units[u];
    const kept = unit.panels.filter((p) => !p.excluded);
    kept.forEach((panel, idx) => {
      allItems.push({ unit, unitIdx: u, panel, idx: idx + 1 });
    });
  }
  if (allItems.length === 0) {
    toast('No active panels to export.', true);
    return;
  }

  const mime = dom.selFormat.value;
  const ext = extForMime(mime);
  const maxW = dom.selResize.value === 'orig' ? null : Number(dom.selResize.value);
  const framing = dom.selFraming.value;
  const padFill = dom.selPadFill.value;
  const multiUnit = state.units.length > 1;

  dom.btnDownloadZip.disabled = true;
  dom.exportProgressWrap.classList.remove('hidden');
  dom.exportProgressFill.style.width = '0%';

  try {
    const entries = [];
    for (let i = 0; i < allItems.length; i++) {
      const { unit, unitIdx, panel, idx } = allItems[i];
      const canvas = renderPanelToCanvas(unit, panel, { maxWidth: maxW, framing, padFill });
      const blob = await canvasToBlob(canvas, mime, mime === 'image/png' ? 1 : 0.93);
      canvas.width = 0; canvas.height = 0;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const tag = panel.kind === 'bubble' ? '_bubble' : '';
      const filename = multiUnit
        ? `page${padNum(unitIdx + 1, 2)}_${padNum(idx)}${tag}.${ext}`
        : `${padNum(idx)}${tag}.${ext}`;
      entries.push({ name: filename, data: bytes });

      const pct = Math.round(((i + 1) / allItems.length) * 95);
      dom.exportProgressFill.style.width = `${pct}%`;
      if (i % 4 === 0) await nextFrame();
    }

    const zipBlob = buildZipBlob(entries);
    dom.exportProgressFill.style.width = '100%';

    const a = document.createElement('a');
    const url = URL.createObjectURL(zipBlob);
    a.href = url;
    const baseName = state.files.length === 1
      ? state.files[0].name.replace(/\.[^.]+$/, '')
      : 'panelcut_export';
    a.download = `${baseName}_panels.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);

    toast(`Exported ${entries.length} panels (${formatBytes(zipBlob.size)})`);
  } catch (err) {
    toast(err.message || 'ZIP export failed', true);
  } finally {
    dom.btnDownloadZip.disabled = false;
    setTimeout(() => {
      dom.exportProgressWrap.classList.add('hidden');
      dom.exportProgressFill.style.width = '0%';
    }, 800);
  }
}

// ==================== Rendering: File Queue & Controls ====================

function renderFileQueue() {
  dom.fileQueue.innerHTML = '';
  let totalBytes = 0;

  state.files.forEach((f, idx) => {
    totalBytes += f.size;
    const chip = document.createElement('div');
    chip.className = 'file-chip' + (!state.stitch && state.activeUnitIdx === idx ? ' active' : '');
    chip.draggable = true;
    chip.dataset.idx = String(idx);

    const img = document.createElement('img');
    img.src = f.url;
    img.alt = '';
    img.className = 'file-chip-thumb';

    const info = document.createElement('div');
    info.className = 'file-chip-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'file-chip-name';
    nameEl.textContent = `${idx + 1}. ${f.name}`;
    const dimEl = document.createElement('span');
    dimEl.className = 'file-chip-dim';
    dimEl.textContent = `${f.origW}×${f.origH}`;
    info.append(nameEl, dimEl);

    const rm = document.createElement('button');
    rm.className = 'file-chip-remove';
    rm.type = 'button';
    rm.textContent = '×';
    rm.title = `Remove ${f.name}`;
    rm.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      URL.revokeObjectURL(f.url);
      state.files.splice(idx, 1);
      if (state.files.length === 0) {
        cleanupFiles();
        syncStageVisibility();
        return;
      }
      renderFileQueue();
      rebuildUnits();
      await runDetectionAll();
    });

    chip.append(img, info, rm);

    chip.addEventListener('click', () => {
      if (!state.stitch && state.activeUnitIdx !== idx) {
        state.activeUnitIdx = idx;
        state.selectedPanelId = null;
        renderFileQueue();
        renderInspector();
        renderResults();
        updateStatsUI();
      }
    });

    // Drag to reorder
    chip.addEventListener('dragstart', () => {
      dragFileIdx = idx;
      chip.classList.add('dragging');
    });
    chip.addEventListener('dragend', () => {
      chip.classList.remove('dragging');
      dom.fileQueue.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
    });
    chip.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      if (dragFileIdx !== null && dragFileIdx !== idx) chip.classList.add('drop-target');
    });
    chip.addEventListener('dragleave', () => chip.classList.remove('drop-target'));
    chip.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      chip.classList.remove('drop-target');
      if (dragFileIdx === null || dragFileIdx === idx) return;
      const [moved] = state.files.splice(dragFileIdx, 1);
      state.files.splice(idx, 0, moved);
      dragFileIdx = null;
      renderFileQueue();
      rebuildUnits();
      await runDetectionAll();
    });

    dom.fileQueue.appendChild(chip);
  });

  dom.totalSizeLabel.textContent = totalBytes > 0 ? formatBytes(totalBytes) : '';
}

function updateContextControlVisibility() {
  const unit = getActiveUnit();
  const effective = state.options.mode === 'auto'
    ? (unit?.result?.modeUsed || 'strip')
    : state.options.mode;

  dom.ctrlBubbleWrap.classList.toggle('hidden', effective !== 'strip');
  dom.ctrlPlatformWrap.classList.toggle('hidden', effective !== 'safe-slice');
  dom.inpCustomRatio.classList.toggle('hidden', dom.selPlatform.value !== 'custom');
  dom.ctrlReadingWrap.classList.toggle('hidden', effective !== 'manga' && !state.options.splitSideBySide);
  dom.btnToggleSignal.classList.toggle('hidden', effective === 'manga');
}

function syncOptionUI() {
  dom.modeButtons.forEach((b) => b.classList.toggle('active', b.dataset.mode === state.options.mode));
  dom.selBubbleMode.value = state.options.bubbleMode;
  dom.selPlatform.value = state.options.platformPreset;
  dom.inpCustomRatio.value = String(state.options.customAspectRatio);
  dom.selReadingOrder.value = state.options.readingOrder;
  dom.rngSensitivity.value = String(state.options.sensitivity);
  dom.valSensitivity.textContent = String(state.options.sensitivity);
  dom.rngMinPanel.value = String(Math.round(state.options.minPanelHeightRatio * 100));
  dom.valMinPanel.textContent = `${Math.round(state.options.minPanelHeightRatio * 100)}%`;
  dom.rngPadding.value = String(state.options.paddingPx);
  dom.valPadding.textContent = `${state.options.paddingPx} px`;
  dom.chkHardBorders.checked = state.options.splitHardBorders;
  dom.chkSideBySide.checked = state.options.splitSideBySide;
  dom.chkTrimMargins.checked = state.options.trimSideMargins;
  dom.chkSkipBlank.checked = state.options.skipBlankSlices;
  dom.chkDiagMask.checked = state.options.maskDiagonalCorners;
  updateContextControlVisibility();
}

function updateStatsUI() {
  const unit = getActiveUnit();
  dom.statsPills.innerHTML = '';
  if (!unit) return;

  const active = unit.panels.filter((p) => !p.excluded);
  const bubbles = active.filter((p) => p.kind === 'bubble').length;
  const artPanels = active.length - bubbles;
  const warns = active.filter((p) => Boolean(p.warning)).length;
  const totalExportCount = state.units.reduce((s, u) => s + u.panels.filter((p) => !p.excluded).length, 0);

  const mkPill = (text, cls = '') => {
    const sp = document.createElement('span');
    sp.className = `stat-pill ${cls}`;
    sp.textContent = text;
    dom.statsPills.appendChild(sp);
  };

  if (unit.result) {
    const modeLabel = unit.result.modeUsed === 'manga'
      ? 'Manga 2D'
      : (unit.result.modeUsed === 'safe-slice' ? 'Safe Slice' : 'Strip');
    mkPill(modeLabel);
  }
  mkPill(`${artPanels} ${artPanels === 1 ? 'panel' : 'panels'}`);
  if (bubbles > 0) mkPill(`${bubbles} ${bubbles === 1 ? 'bubble' : 'bubbles'}`, 'bubble');
  if (warns > 0) {
    mkPill(`${warns} review`, 'warn');
  } else if (active.length > 0) {
    mkPill('Clean cuts', 'good');
  }
  if (unit.result) {
    mkPill(`${unit.result.elapsedMs} ms`);
  }

  dom.mobilePanelCount.textContent = String(active.length);
  dom.exportSummary.textContent = state.units.length > 1
    ? `${totalExportCount} panels across ${state.units.length} pages`
    : `${totalExportCount} ${totalExportCount === 1 ? 'panel' : 'panels'} ready`;
  dom.btnDownloadZip.disabled = totalExportCount === 0;
}

// ==================== Rendering: Inspector Stage ====================

function computeDisplayScale(unit) {
  if (!unit) return 1;
  if (state.zoom !== 'fit') return Number(state.zoom);
  const vw = Math.max(240, dom.inspectorViewport.clientWidth - (state.showSignal && unit.result?.rowEnergy ? 116 : 48));
  return Math.min(1.5, vw / unit.totalW);
}

function renderInspector() {
  const unit = getActiveUnit();
  dom.sourceImagesContainer.innerHTML = '';
  dom.overlayLayer.innerHTML = '';
  if (!unit) return;

  const scale = computeDisplayScale(unit);
  const dispW = Math.max(120, Math.round(unit.totalW * scale));
  const dispH = Math.max(60, Math.round(unit.totalH * scale));

  dom.comicCanvasStack.style.width = `${dispW}px`;
  dom.comicCanvasStack.style.height = `${dispH}px`;
  dom.zoomReadout.textContent = state.zoom === 'fit' ? `${Math.round(scale * 100)}%` : `${Math.round(state.zoom * 100)}%`;

  // Stack native <img> elements edge-to-edge (zero canvas max-height issues!)
  for (const seg of unit.segments) {
    const img = document.createElement('img');
    img.src = seg.file.url;
    img.alt = seg.file.name;
    img.decoding = 'async';
    img.style.width = '100%';
    img.style.height = `${(seg.scaledH / unit.totalH) * 100}%`;
    dom.sourceImagesContainer.appendChild(img);
  }

  dom.overlayLayer.className = `overlay-layer tool-${state.tool}`;
  renderSignalProfile(unit, dispH);
  renderOverlayBoxes();
  updateSelectionBar();
  updateUndoButtons();
}

function renderSignalProfile(unit, dispH) {
  const shouldShow = state.showSignal && Boolean(unit.result?.rowEnergy);
  dom.energyProfileCanvas.classList.toggle('hidden', !shouldShow);
  dom.btnToggleSignal.classList.toggle('active', state.showSignal);
  if (!shouldShow) return;

  const canvas = dom.energyProfileCanvas;
  const w = 58;
  const h = Math.min(8000, Math.max(120, Math.round(dispH)));
  canvas.width = w;
  canvas.height = h;
  canvas.style.height = `${dispH}px`;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const energy = unit.result.rowEnergy;
  const thresh = unit.result.gutterThresh;
  const maxE = 3.2;

  for (let y = 0; y < h; y++) {
    const idx = Math.min(energy.length - 1, Math.floor((y / h) * energy.length));
    const val = energy[idx];
    const barW = Math.min(w - 4, Math.max(1, (val / maxE) * (w - 4)));
    ctx.fillStyle = val <= thresh ? 'rgba(28, 124, 80, 0.55)' : 'rgba(207, 74, 43, 0.65)';
    ctx.fillRect(0, y, barW, 1);
  }

  // Draw dashed gutter threshold line
  const tx = Math.min(w - 2, (thresh / maxE) * (w - 4));
  ctx.strokeStyle = '#1e1c19';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(tx, 0);
  ctx.lineTo(tx, h);
  ctx.stroke();
}

function renderOverlayBoxes() {
  const unit = getActiveUnit();
  dom.overlayLayer.innerHTML = '';
  if (!unit) return;

  const totalW = unit.totalW;
  const totalH = unit.totalH;

  unit.panels.forEach((p, idx) => {
    const box = document.createElement('div');
    const classes = ['panel-box'];
    if (p.kind === 'bubble') classes.push('bubble');
    if (p.cutType === 'forced') classes.push('forced');
    if (p.cutType === 'hard-cut') classes.push('seam');
    if (p.excluded) classes.push('excluded');
    if (p.id === state.selectedPanelId) classes.push('selected');
    box.className = classes.join(' ');
    box.dataset.panelId = p.id;

    box.style.left = `${(p.x / totalW) * 100}%`;
    box.style.top = `${(p.y / totalH) * 100}%`;
    box.style.width = `${(p.w / totalW) * 100}%`;
    box.style.height = `${(p.h / totalH) * 100}%`;

    const tag = document.createElement('span');
    tag.className = 'panel-tag';
    const suffix = p.kind === 'bubble' ? ' · BBL' : (p.cutType === 'forced' ? ' · !' : '');
    tag.textContent = `${padNum(idx + 1, 2)}${suffix}`;
    box.appendChild(tag);

    if (state.tool === 'adjust') {
      ['n', 's', 'e', 'w'].forEach((dir) => {
        const handle = document.createElement('div');
        handle.className = `resize-handle ${dir}`;
        handle.dataset.dir = dir;
        box.appendChild(handle);
      });
    }

    box.addEventListener('pointerdown', (ev) => {
      if (state.tool !== 'adjust') return;
      ev.stopPropagation();
      const handle = ev.target.closest('.resize-handle');
      state.selectedPanelId = p.id;
      highlightSelectionOnly();
      startBoxDrag(ev, unit, p, handle ? handle.dataset.dir : 'move');
    });

    dom.overlayLayer.appendChild(box);
  });

  updateSelectionBar();
}

function highlightSelectionOnly() {
  dom.overlayLayer.querySelectorAll('.panel-box').forEach((el) => {
    el.classList.toggle('selected', el.dataset.panelId === state.selectedPanelId);
  });
  dom.resultsGrid.querySelectorAll('.slice-card').forEach((el) => {
    el.classList.toggle('selected', el.dataset.panelId === state.selectedPanelId);
  });
  updateSelectionBar();
}

function updateSelectionBar() {
  const unit = getActiveUnit();
  const panel = unit ? getPanelById(unit, state.selectedPanelId) : null;
  dom.selectionBar.classList.toggle('hidden', !panel);
  if (!panel) return;

  const idx = unit.panels.findIndex((p) => p.id === panel.id);
  dom.selBadge.textContent = `#${padNum(idx + 1, 2)}${panel.kind === 'bubble' ? ' Bubble' : ''}`;
  dom.selBadge.className = `sel-badge ${panel.kind === 'bubble' ? 'bubble' : (panel.cutType === 'forced' ? 'forced' : '')}`;
  dom.selDims.textContent = `${panel.w}×${panel.h} px`;
  dom.selWarn.textContent = panel.warning || '';
  dom.selWarn.classList.toggle('hidden', !panel.warning);
  dom.btnSelToggleExclude.textContent = panel.excluded ? 'Include' : 'Exclude';
  dom.btnSelMergeNext.disabled = idx >= unit.panels.length - 1;
}

// ==================== Interactive Drag / Resize / Split / Draw ====================

function startBoxDrag(ev, unit, panel, mode) {
  ev.preventDefault();
  const rect = dom.overlayLayer.getBoundingClientRect();
  const scaleX = unit.totalW / rect.width;
  const scaleY = unit.totalH / rect.height;
  const startX = ev.clientX;
  const startY = ev.clientY;
  const orig = { x: panel.x, y: panel.y, w: panel.w, h: panel.h };
  const snapshot = clonePanels(unit.panels);
  let moved = false;

  const boxEl = dom.overlayLayer.querySelector(`[data-panel-id="${panel.id}"]`);

  const onMove = (me) => {
    const dx = Math.round((me.clientX - startX) * scaleX);
    const dy = Math.round((me.clientY - startY) * scaleY);
    if (!moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    moved = true;

    const minSz = 16;
    if (mode === 'move') {
      panel.x = Math.max(0, Math.min(unit.totalW - orig.w, orig.x + dx));
      panel.y = Math.max(0, Math.min(unit.totalH - orig.h, orig.y + dy));
    } else if (mode === 'n') {
      const ny = Math.max(0, Math.min(orig.y + orig.h - minSz, orig.y + dy));
      panel.h = orig.h + (orig.y - ny);
      panel.y = ny;
    } else if (mode === 's') {
      panel.h = Math.max(minSz, Math.min(unit.totalH - orig.y, orig.h + dy));
    } else if (mode === 'w') {
      const nx = Math.max(0, Math.min(orig.x + orig.w - minSz, orig.x + dx));
      panel.w = orig.w + (orig.x - nx);
      panel.x = nx;
    } else if (mode === 'e') {
      panel.w = Math.max(minSz, Math.min(unit.totalW - orig.x, orig.w + dx));
    }

    if (panel.polygon && mode !== 'move') panel.polygon = null;

    if (boxEl) {
      boxEl.style.left = `${(panel.x / unit.totalW) * 100}%`;
      boxEl.style.top = `${(panel.y / unit.totalH) * 100}%`;
      boxEl.style.width = `${(panel.w / unit.totalW) * 100}%`;
      boxEl.style.height = `${(panel.h / unit.totalH) * 100}%`;
    }
    dom.selDims.textContent = `${panel.w}×${panel.h} px`;
  };

  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (moved) {
      unit.history.push(snapshot);
      if (unit.history.length > 40) unit.history.shift();
      unit.redoStack = [];
      panel.cutType = 'manual';
      panel.warning = null;
      renderResults();
      updateStatsUI();
      updateUndoButtons();
    }
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

let splitGuideEl = null;
function clearSplitGuide() {
  if (splitGuideEl) {
    splitGuideEl.remove();
    splitGuideEl = null;
  }
}

dom.overlayLayer.addEventListener('pointermove', (ev) => {
  const unit = getActiveUnit();
  if (!unit || state.tool !== 'split') {
    clearSplitGuide();
    return;
  }
  const rect = dom.overlayLayer.getBoundingClientRect();
  const relX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const relY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
  const vertical = ev.shiftKey;

  if (!splitGuideEl) {
    splitGuideEl = document.createElement('div');
    const lbl = document.createElement('span');
    lbl.className = 'split-guide-label';
    splitGuideEl.appendChild(lbl);
    dom.overlayLayer.appendChild(splitGuideEl);
  }
  const lbl = splitGuideEl.firstChild;
  if (vertical) {
    splitGuideEl.className = 'split-guide-v';
    splitGuideEl.style.left = `${relX * 100}%`;
    splitGuideEl.style.top = '0';
    lbl.textContent = `x=${Math.round(relX * unit.totalW)}`;
  } else {
    splitGuideEl.className = 'split-guide-h';
    splitGuideEl.style.top = `${relY * 100}%`;
    splitGuideEl.style.left = '0';
    lbl.textContent = `y=${Math.round(relY * unit.totalH)}`;
  }
});

dom.overlayLayer.addEventListener('pointerleave', clearSplitGuide);

dom.overlayLayer.addEventListener('pointerdown', (ev) => {
  const unit = getActiveUnit();
  if (!unit) return;
  const rect = dom.overlayLayer.getBoundingClientRect();
  const px = Math.round(((ev.clientX - rect.left) / rect.width) * unit.totalW);
  const py = Math.round(((ev.clientY - rect.top) / rect.height) * unit.totalH);

  if (state.tool === 'adjust') {
    // Clicked empty gutter
    state.selectedPanelId = null;
    highlightSelectionOnly();
    return;
  }

  if (state.tool === 'split') {
    ev.preventDefault();
    const vertical = ev.shiftKey;
    const targetIdx = unit.panels.findIndex((p) => px >= p.x && px <= p.x + p.w && py >= p.y && py <= p.y + p.h);
    if (targetIdx === -1) {
      toast('Click inside an existing panel box to split it.');
      return;
    }
    const target = unit.panels[targetIdx];
    pushHistory(unit);
    if (vertical) {
      if (px - target.x < 16 || (target.x + target.w) - px < 16) {
        toast('Split line is too close to the panel edge.');
        return;
      }
      const p1 = { ...target, id: `p_${panelIdCounter++}`, w: px - target.x, cutType: 'manual', warning: null, polygon: null };
      const p2 = { ...target, id: `p_${panelIdCounter++}`, x: px, w: (target.x + target.w) - px, cutType: 'manual', warning: null, polygon: null };
      unit.panels.splice(targetIdx, 1, p1, p2);
      state.selectedPanelId = p2.id;
    } else {
      if (py - target.y < 16 || (target.y + target.h) - py < 16) {
        toast('Split line is too close to the panel edge.');
        return;
      }
      const p1 = { ...target, id: `p_${panelIdCounter++}`, h: py - target.y, cutType: 'manual', warning: null, polygon: null };
      const p2 = { ...target, id: `p_${panelIdCounter++}`, y: py, h: (target.y + target.h) - py, cutType: 'manual', warning: null, polygon: null };
      unit.panels.splice(targetIdx, 1, p1, p2);
      state.selectedPanelId = p2.id;
    }
    renderOverlayBoxes();
    renderResults();
    updateStatsUI();
    toast('Panel split cleanly');
    return;
  }

  if (state.tool === 'draw') {
    ev.preventDefault();
    const preview = document.createElement('div');
    preview.className = 'draw-preview';
    dom.overlayLayer.appendChild(preview);

    const onMove = (me) => {
      const cx = Math.max(0, Math.min(unit.totalW, Math.round(((me.clientX - rect.left) / rect.width) * unit.totalW)));
      const cy = Math.max(0, Math.min(unit.totalH, Math.round(((me.clientY - rect.top) / rect.height) * unit.totalH)));
      const x = Math.min(px, cx);
      const y = Math.min(py, cy);
      const w = Math.abs(cx - px);
      const h = Math.abs(cy - py);
      preview.style.left = `${(x / unit.totalW) * 100}%`;
      preview.style.top = `${(y / unit.totalH) * 100}%`;
      preview.style.width = `${(w / unit.totalW) * 100}%`;
      preview.style.height = `${(h / unit.totalH) * 100}%`;
    };

    const onUp = (ue) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      preview.remove();
      const cx = Math.max(0, Math.min(unit.totalW, Math.round(((ue.clientX - rect.left) / rect.width) * unit.totalW)));
      const cy = Math.max(0, Math.min(unit.totalH, Math.round(((ue.clientY - rect.top) / rect.height) * unit.totalH)));
      const x = Math.max(0, Math.min(px, cx));
      const y = Math.max(0, Math.min(py, cy));
      const w = Math.abs(cx - px);
      const h = Math.abs(cy - py);
      if (w < 20 || h < 20) return;

      pushHistory(unit);
      const newP = {
        id: `p_${panelIdCounter++}`,
        x, y, w, h,
        kind: 'panel',
        cutType: 'manual',
        confidence: 1,
        excluded: false,
        warning: null,
        polygon: null,
      };
      // Insert roughly in reading order position
      let insIdx = unit.panels.findIndex((p) => p.y > newP.y + newP.h * 0.35);
      if (insIdx === -1) unit.panels.push(newP);
      else unit.panels.splice(insIdx, 0, newP);
      state.selectedPanelId = newP.id;
      renderOverlayBoxes();
      renderResults();
      updateStatsUI();
      toast('Added custom panel box');
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }
});

// ==================== Rendering: Results Gallery ====================

function matchesFilter(panel) {
  switch (state.filter) {
    case 'panel': return panel.kind !== 'bubble' && !panel.excluded;
    case 'bubble': return panel.kind === 'bubble' && !panel.excluded;
    case 'warn': return Boolean(panel.warning) && !panel.excluded;
    case 'excluded': return panel.excluded;
    default: return true;
  }
}

function renderResults() {
  const unit = getActiveUnit();
  dom.resultsGrid.innerHTML = '';
  if (!unit) return;

  const visible = unit.panels
    .map((panel, index) => ({ panel, index }))
    .filter(({ panel }) => matchesFilter(panel));

  dom.resultsEmpty.classList.toggle('hidden', visible.length > 0);
  const bgClass = `backdrop-${state.backdrop}`;
  const displaySlice = visible.slice(0, state.resultsLimit);

  for (const { panel, index } of displaySlice) {
    const card = document.createElement('article');
    card.className = 'slice-card'
      + (panel.id === state.selectedPanelId ? ' selected' : '')
      + (panel.excluded ? ' excluded' : '');
    card.dataset.panelId = panel.id;

    const preview = document.createElement('div');
    preview.className = `slice-preview ${bgClass}`;
    preview.title = 'Click to view full resolution';

    const img = document.createElement('img');
    img.src = getPanelThumbUrl(unit, panel);
    img.alt = `Panel ${index + 1}`;
    img.loading = 'lazy';

    const cardHead = document.createElement('div');
    cardHead.className = 'slice-card-head';

    const idxTag = document.createElement('span');
    idxTag.className = 'slice-idx';
    idxTag.textContent = `#${padNum(index + 1, 2)}`;

    const kindTag = document.createElement('span');
    let kLabel = 'Panel';
    let kClass = '';
    if (panel.excluded) { kLabel = 'Skipped'; kClass = 'skipped'; }
    else if (panel.kind === 'bubble') { kLabel = 'Bubble'; kClass = 'bubble'; }
    else if (panel.cutType === 'forced') { kLabel = 'Review'; kClass = 'forced'; }
    else if (panel.cutType === 'border-split') { kLabel = 'Pop-out'; }
    else if (panel.cutType === 'manual') { kLabel = 'Edited'; }
    else if (panel.cutType === 'split-2col') { kLabel = '2-Col'; }
    kindTag.className = `slice-kind ${kClass}`;
    kindTag.textContent = kLabel;

    cardHead.append(idxTag, kindTag);
    preview.append(img);
    preview.addEventListener('click', () => openLightbox(panel.id));

    const body = document.createElement('div');
    body.className = 'slice-body';

    const dims = document.createElement('div');
    dims.className = 'slice-dims';
    const dStrong = document.createElement('strong');
    dStrong.textContent = `${panel.w} × ${panel.h}`;
    const dSpan = document.createElement('span');
    const ratio = (panel.w / Math.max(1, panel.h)).toFixed(2);
    dSpan.textContent = `AR ${ratio}:1`;
    dims.append(dStrong, dSpan);

    const actions = document.createElement('div');
    actions.className = 'slice-actions';

    const btnFocus = document.createElement('button');
    btnFocus.className = 'btn btn-icon btn-sm btn-subtle';
    btnFocus.type = 'button';
    btnFocus.title = 'Locate on strip';
    btnFocus.innerHTML = '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>';
    btnFocus.addEventListener('click', () => focusPanelOnInspector(panel.id));

    const btnToggle = document.createElement('button');
    btnToggle.className = 'btn btn-icon btn-sm btn-subtle';
    btnToggle.type = 'button';
    btnToggle.title = panel.excluded ? 'Include in export' : 'Exclude from export';
    btnToggle.innerHTML = panel.excluded
      ? '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
    btnToggle.addEventListener('click', () => {
      pushHistory(unit);
      panel.excluded = !panel.excluded;
      renderOverlayBoxes();
      renderResults();
      updateStatsUI();
    });

    const btnSave = document.createElement('button');
    btnSave.className = 'btn btn-icon btn-sm btn-subtle';
    btnSave.type = 'button';
    btnSave.title = 'Save this panel';
    btnSave.innerHTML = '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    btnSave.addEventListener('click', () => downloadSinglePanel(unit, panel, index + 1));

    actions.append(btnFocus, btnToggle, btnSave);
    body.append(dims, actions);
    card.append(cardHead, preview, body);
    dom.resultsGrid.appendChild(card);
  }

  if (visible.length > state.resultsLimit) {
    const remaining = visible.length - state.resultsLimit;
    const moreWrap = document.createElement('div');
    moreWrap.className = 'load-more-row';
    const moreBtn = document.createElement('button');
    moreBtn.className = 'btn';
    moreBtn.type = 'button';
    moreBtn.textContent = `Show ${Math.min(48, remaining)} more panels (${remaining} remaining)`;
    moreBtn.addEventListener('click', () => {
      state.resultsLimit += 48;
      renderResults();
    });
    moreWrap.appendChild(moreBtn);
    dom.resultsGrid.appendChild(moreWrap);
  }
}

function focusPanelOnInspector(panelId) {
  state.selectedPanelId = panelId;
  dom.workspace.dataset.mobileView = 'inspector';
  dom.tabInspector.classList.add('active');
  dom.tabResults.classList.remove('active');
  highlightSelectionOnly();
  const box = dom.overlayLayer.querySelector(`[data-panel-id="${panelId}"]`);
  if (box) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ==================== Lightbox Modal ====================

function openLightbox(panelId) {
  const unit = getActiveUnit();
  const panel = unit ? getPanelById(unit, panelId) : null;
  if (!panel) return;

  state.lightboxPanelId = panelId;
  const idx = unit.panels.findIndex((p) => p.id === panelId);
  dom.lightboxBadge.textContent = `#${padNum(idx + 1, 2)}`;
  dom.lightboxBadge.className = `sel-badge ${panel.kind === 'bubble' ? 'bubble' : (panel.cutType === 'forced' ? 'forced' : '')}`;
  dom.lightboxTitle.textContent = panel.kind === 'bubble' ? 'Floating Speech Bubble' : 'Extracted Panel';
  dom.lightboxStage.className = `lightbox-stage backdrop-${state.backdrop}`;
  dom.btnLbToggleExclude.textContent = panel.excluded ? 'Include' : 'Exclude';

  const fullCanvas = renderPanelToCanvas(unit, panel, { maxWidth: 1600, framing: 'tight' });
  dom.lightboxImg.src = fullCanvas.toDataURL('image/png');
  fullCanvas.width = 0; fullCanvas.height = 0;

  dom.lightboxMeta.textContent = `${panel.w}×${panel.h} px · AR ${(panel.w / Math.max(1, panel.h)).toFixed(2)}:1 · Source: ${panel.cutType}`;
  dom.btnLbPrev.disabled = idx <= 0;
  dom.btnLbNext.disabled = idx >= unit.panels.length - 1;
  dom.lightboxModal.classList.remove('hidden');
}

function closeLightbox() {
  state.lightboxPanelId = null;
  dom.lightboxModal.classList.add('hidden');
  dom.lightboxImg.removeAttribute('src');
}

function navigateLightbox(delta) {
  const unit = getActiveUnit();
  if (!unit || !state.lightboxPanelId) return;
  const idx = unit.panels.findIndex((p) => p.id === state.lightboxPanelId);
  const next = idx + delta;
  if (next >= 0 && next < unit.panels.length) {
    openLightbox(unit.panels[next].id);
  }
}

// ==================== Event Wiring ====================

function bindEvents() {
  // Upload & Drag/Drop — labels natively trigger fileInput/folderInput on mobile & WebViews
  dom.dropzoneHero.addEventListener('click', (e) => {
    if (e.target.closest('label, button, input')) return;
    dom.fileInput.click();
  });
  [dom.btnBrowseFiles, dom.btnBrowseFolder, dom.btnAddMoreTop].forEach((lbl) => {
    if (!lbl) return;
    lbl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const targetId = lbl.getAttribute('for');
        const input = targetId ? document.getElementById(targetId) : null;
        if (input) input.click();
      }
    });
  });
  dom.fileInput.addEventListener('change', () => {
    if (dom.fileInput.files?.length) {
      addFileObjects(dom.fileInput.files, state.files.length === 0);
      dom.fileInput.value = '';
    }
  });
  if (dom.folderInput) {
    dom.folderInput.addEventListener('change', () => {
      if (dom.folderInput.files?.length) {
        addFileObjects(dom.folderInput.files, state.files.length === 0);
        dom.folderInput.value = '';
      }
    });
  }

  ['dragenter', 'dragover'].forEach((type) => {
    dom.dropzoneHero.addEventListener(type, (e) => { e.preventDefault(); dom.dropzoneHero.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach((type) => {
    dom.dropzoneHero.addEventListener(type, (e) => { e.preventDefault(); dom.dropzoneHero.classList.remove('dragover'); });
  });
  dom.dropzoneHero.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) addFileObjects(e.dataTransfer.files, true);
  });

  // Global drop when already inside workspace
  window.addEventListener('dragover', (e) => { if (state.files.length > 0 && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    if (state.files.length > 0 && e.dataTransfer?.files?.length && !e.target.closest('.file-chip')) {
      e.preventDefault();
      addFileObjects(e.dataTransfer.files, false);
    }
  });

  // Paste from clipboard (Ctrl+V)
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      addFileObjects(files, state.files.length === 0);
      toast('Pasted image from clipboard');
    }
  });

  // Demo loaders
  dom.btnDemoManhwa.addEventListener('click', () => loadDemo('manhwa'));
  dom.btnDemoManga.addEventListener('click', () => loadDemo('manga'));

  // Clear all
  dom.btnClearAll.addEventListener('click', () => {
    cleanupFiles();
    syncStageVisibility();
  });

  // Theme toggle
  dom.btnThemeToggle.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  // Mobile view tabs
  dom.tabInspector.addEventListener('click', () => {
    dom.workspace.dataset.mobileView = 'inspector';
    dom.tabInspector.classList.add('active');
    dom.tabResults.classList.remove('active');
    dom.tabInspector.setAttribute('aria-selected', 'true');
    dom.tabResults.setAttribute('aria-selected', 'false');
    renderInspector();
  });
  dom.tabResults.addEventListener('click', () => {
    dom.workspace.dataset.mobileView = 'results';
    dom.tabResults.classList.add('active');
    dom.tabInspector.classList.remove('active');
    dom.tabResults.setAttribute('aria-selected', 'true');
    dom.tabInspector.setAttribute('aria-selected', 'false');
  });

  // Stitch toggle
  dom.chkStitch.addEventListener('change', async () => {
    state.stitch = dom.chkStitch.checked;
    renderFileQueue();
    rebuildUnits();
    await runDetectionAll();
  });

  // Mode switcher
  dom.modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.options.mode = btn.dataset.mode;
      syncOptionUI();
      scheduleRedetect();
    });
  });

  dom.selBubbleMode.addEventListener('change', () => {
    state.options.bubbleMode = dom.selBubbleMode.value;
    scheduleRedetect();
  });
  dom.selPlatform.addEventListener('change', () => {
    state.options.platformPreset = dom.selPlatform.value;
    dom.inpCustomRatio.classList.toggle('hidden', state.options.platformPreset !== 'custom');
    scheduleRedetect();
  });
  dom.inpCustomRatio.addEventListener('input', () => {
    state.options.customAspectRatio = Number(dom.inpCustomRatio.value) || 1.6;
    scheduleRedetect();
  });
  dom.selReadingOrder.addEventListener('change', () => {
    state.options.readingOrder = dom.selReadingOrder.value;
    scheduleRedetect();
  });

  // Precision tuning drawer
  dom.btnToggleTuning.addEventListener('click', () => {
    const open = dom.tuningDrawer.classList.toggle('hidden');
    dom.btnToggleTuning.setAttribute('aria-expanded', String(!open));
  });
  dom.rngSensitivity.addEventListener('input', () => {
    state.options.sensitivity = Number(dom.rngSensitivity.value);
    dom.valSensitivity.textContent = String(state.options.sensitivity);
    scheduleRedetect();
  });
  dom.rngMinPanel.addEventListener('input', () => {
    const pct = Number(dom.rngMinPanel.value);
    state.options.minPanelHeightRatio = pct / 100;
    dom.valMinPanel.textContent = `${pct}%`;
    scheduleRedetect();
  });
  dom.rngPadding.addEventListener('input', () => {
    state.options.paddingPx = Number(dom.rngPadding.value);
    dom.valPadding.textContent = `${state.options.paddingPx} px`;
    scheduleRedetect();
  });
  dom.chkHardBorders.addEventListener('change', () => { state.options.splitHardBorders = dom.chkHardBorders.checked; scheduleRedetect(); });
  dom.chkSideBySide.addEventListener('change', () => { state.options.splitSideBySide = dom.chkSideBySide.checked; updateContextControlVisibility(); scheduleRedetect(); });
  dom.chkTrimMargins.addEventListener('change', () => { state.options.trimSideMargins = dom.chkTrimMargins.checked; scheduleRedetect(); });
  dom.chkSkipBlank.addEventListener('change', () => { state.options.skipBlankSlices = dom.chkSkipBlank.checked; scheduleRedetect(); });
  dom.chkDiagMask.addEventListener('change', () => { state.options.maskDiagonalCorners = dom.chkDiagMask.checked; scheduleRedetect(); });
  dom.btnResetDefaults.addEventListener('click', () => {
    const curMode = state.options.mode;
    state.options = { ...DEFAULT_OPTIONS, mode: curMode };
    syncOptionUI();
    scheduleRedetect();
  });

  // Inspector tool buttons
  dom.toolButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tool = btn.dataset.tool;
      dom.toolButtons.forEach((b) => b.classList.toggle('active', b === btn));
      clearSplitGuide();
      renderOverlayBoxes();
      dom.overlayLayer.className = `overlay-layer tool-${state.tool}`;
    });
  });

  dom.btnUndo.addEventListener('click', undo);
  dom.btnRedo.addEventListener('click', redo);
  dom.btnReauto.addEventListener('click', () => runDetectionAll());
  dom.btnToggleSignal.addEventListener('click', () => {
    state.showSignal = !state.showSignal;
    renderInspector();
  });

  // Zoom controls
  dom.btnZoomFit.addEventListener('click', () => { state.zoom = 'fit'; renderInspector(); });
  dom.btnZoomIn.addEventListener('click', () => {
    const unit = getActiveUnit();
    const cur = state.zoom === 'fit' ? computeDisplayScale(unit) : state.zoom;
    state.zoom = Math.min(3, Math.round((cur * 1.25) * 100) / 100);
    renderInspector();
  });
  dom.btnZoomOut.addEventListener('click', () => {
    const unit = getActiveUnit();
    const cur = state.zoom === 'fit' ? computeDisplayScale(unit) : state.zoom;
    state.zoom = Math.max(0.15, Math.round((cur / 1.25) * 100) / 100);
    renderInspector();
  });

  // Selected panel quick actions
  dom.btnSelToggleExclude.addEventListener('click', () => {
    const unit = getActiveUnit();
    const panel = unit ? getPanelById(unit, state.selectedPanelId) : null;
    if (!panel) return;
    pushHistory(unit);
    panel.excluded = !panel.excluded;
    renderOverlayBoxes();
    renderResults();
    updateStatsUI();
  });

  dom.btnSelMergeNext.addEventListener('click', () => {
    const unit = getActiveUnit();
    if (!unit || !state.selectedPanelId) return;
    const idx = unit.panels.findIndex((p) => p.id === state.selectedPanelId);
    if (idx === -1 || idx >= unit.panels.length - 1) return;
    pushHistory(unit);
    const a = unit.panels[idx];
    const b = unit.panels[idx + 1];
    const x0 = Math.min(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const x1 = Math.max(a.x + a.w, b.x + b.w);
    const y1 = Math.max(a.y + a.h, b.y + b.h);
    unit.panels.splice(idx, 2, {
      ...a,
      x: x0, y: y0, w: x1 - x0, h: y1 - y0,
      kind: a.kind === 'bubble' && b.kind === 'bubble' ? 'bubble' : 'panel',
      cutType: 'manual',
      warning: null,
      polygon: null,
      excluded: false,
    });
    renderOverlayBoxes();
    renderResults();
    updateStatsUI();
    toast('Merged panels');
  });

  dom.btnSelTrim.addEventListener('click', () => {
    const unit = getActiveUnit();
    const panel = unit ? getPanelById(unit, state.selectedPanelId) : null;
    if (!panel) return;
    const c = renderPanelToCanvas(unit, panel, { framing: 'tight', applyPolygonMask: false });
    const scale = Math.min(1, 600 / Math.max(c.width, c.height));
    const sw = Math.max(4, Math.round(c.width * scale));
    const sh = Math.max(4, Math.round(c.height * scale));
    const tmp = document.createElement('canvas');
    tmp.width = sw; tmp.height = sh;
    const tx = tmp.getContext('2d', { willReadFrequently: true });
    tx.drawImage(c, 0, 0, sw, sh);
    const data = tx.getImageData(0, 0, sw, sh).data;
    c.width = 0; c.height = 0;
    tmp.width = 0; tmp.height = 0;

    const trimmed = tightTrimBox({ width: sw, height: sh, data }, { x: 0, y: 0, w: sw, h: sh }, Math.round(state.options.paddingPx * scale));
    pushHistory(unit);
    panel.x = Math.round(panel.x + trimmed.x / scale);
    panel.y = Math.round(panel.y + trimmed.y / scale);
    panel.w = Math.max(8, Math.round(trimmed.w / scale));
    panel.h = Math.max(8, Math.round(trimmed.h / scale));
    panel.cutType = 'manual';
    panel.polygon = null;
    renderOverlayBoxes();
    renderResults();
    toast('Trimmed margins tightly');
  });

  dom.btnSelDownload.addEventListener('click', () => {
    const unit = getActiveUnit();
    const idx = unit ? unit.panels.findIndex((p) => p.id === state.selectedPanelId) : -1;
    if (idx !== -1) downloadSinglePanel(unit, unit.panels[idx], idx + 1);
  });

  dom.btnSelDelete.addEventListener('click', () => {
    const unit = getActiveUnit();
    const idx = unit ? unit.panels.findIndex((p) => p.id === state.selectedPanelId) : -1;
    if (idx === -1) return;
    pushHistory(unit);
    unit.panels.splice(idx, 1);
    state.selectedPanelId = null;
    renderOverlayBoxes();
    renderResults();
    updateStatsUI();
    toast('Removed panel box');
  });

  // Filters & backdrop
  dom.filterButtons.forEach((b) => {
    b.addEventListener('click', () => {
      state.filter = b.dataset.filter;
      dom.filterButtons.forEach((x) => x.classList.toggle('active', x === b));
      renderResults();
    });
  });
  dom.bgButtons.forEach((b) => {
    b.addEventListener('click', () => {
      state.backdrop = b.dataset.bg;
      dom.bgButtons.forEach((x) => x.classList.toggle('active', x === b));
      renderResults();
      if (state.lightboxPanelId) {
        dom.lightboxStage.className = `lightbox-stage backdrop-${state.backdrop}`;
      }
    });
  });

  // Export
  dom.btnDownloadZip.addEventListener('click', downloadAllZip);

  // Lightbox
  dom.btnLbClose.addEventListener('click', closeLightbox);
  dom.lightboxModal.addEventListener('click', (e) => { if (e.target === dom.lightboxModal) closeLightbox(); });
  dom.btnLbPrev.addEventListener('click', () => navigateLightbox(-1));
  dom.btnLbNext.addEventListener('click', () => navigateLightbox(1));
  dom.btnLbToggleExclude.addEventListener('click', () => {
    const unit = getActiveUnit();
    const panel = unit ? getPanelById(unit, state.lightboxPanelId) : null;
    if (!panel) return;
    pushHistory(unit);
    panel.excluded = !panel.excluded;
    dom.btnLbToggleExclude.textContent = panel.excluded ? 'Include' : 'Exclude';
    renderOverlayBoxes();
    renderResults();
    updateStatsUI();
  });
  dom.btnLbDownload.addEventListener('click', () => {
    const unit = getActiveUnit();
    const idx = unit ? unit.panels.findIndex((p) => p.id === state.lightboxPanelId) : -1;
    if (idx !== -1) downloadSinglePanel(unit, unit.panels[idx], idx + 1);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;

    if (!dom.lightboxModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') navigateLightbox(-1);
      else if (e.key === 'ArrowRight') navigateLightbox(1);
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (state.selectedPanelId) {
        e.preventDefault();
        dom.btnSelDelete.click();
      }
    }
  });

  // Responsive fit resize
  window.addEventListener('resize', () => {
    if (state.zoom === 'fit' && state.units.length > 0) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderInspector(), 120);
    }
  });
}

bindEvents();
syncOptionUI();
