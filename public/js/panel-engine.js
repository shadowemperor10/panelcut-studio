/**
 * PanelCut Studio — High-Accuracy Comic Panel Detection Engine
 * Supports:
 *   1. Manhwa / Manhua Vertical Strips (solid white/black/colored gutters,
 *      smooth vertical gradients, touching hard borders, side-by-side splits,
 *      floating speech bubble detection & smart handling)
 *   2. Smart Safe-Ratio Webtoon Slicer (Webtoon 800x1280, Tapas 940px, 9:16, etc.
 *      using DP minimum-cost cut placement to avoid slicing faces or bubbles)
 *   3. Manga / 2D Page Extractor (exterior flood-fill + morphological closing +
 *      bubble-bridge aware recursive XY-cut + pop-out preservation + RTL/LTR order)
 *   4. Auto Mode (inspects geometry & gutter topology to choose strip vs page)
 *
 * Completely DOM-independent so it runs in browser, Web Worker, and Node.js tests.
 */

export const DEFAULT_OPTIONS = {
  mode: 'auto', // 'auto' | 'strip' | 'safe-slice' | 'manga'
  sensitivity: 55, // 0 (conservative) .. 100 (aggressive)
  minPanelHeightRatio: 0.14, // fraction of strip width
  paddingPx: 4, // in original source pixels (scaled back after detection)
  bubbleMode: 'keep-separate', // 'keep-separate' | 'attach-smart' | 'skip-text'
  splitSideBySide: true,
  splitHardBorders: true,
  trimSideMargins: true,
  // Safe-slice options
  platformPreset: 'webtoon', // 'webtoon' | 'tapas' | 'reels' | 'portrait' | 'square' | 'custom'
  customAspectRatio: 1.6, // height / width max ratio
  skipBlankSlices: true,
  // Manga options
  readingOrder: 'rtl', // 'rtl' | 'ltr'
  detectPopOuts: true,
  maskDiagonalCorners: false,
};

export const PLATFORM_PRESETS = {
  webtoon: { label: 'Webtoon', width: 800, maxHeight: 1280, ratio: 1.6 },
  tapas: { label: 'Tapas', width: 940, maxHeight: 1200, ratio: 1.2766 },
  reels: { label: '9:16 Vertical', width: 1080, maxHeight: 1920, ratio: 1.7778 },
  portrait: { label: '4:5 Post', width: 1080, maxHeight: 1350, ratio: 1.25 },
  square: { label: '1:1 Square', width: 1080, maxHeight: 1080, ratio: 1.0 },
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function percentileSorted(arr, p) {
  if (arr.length === 0) return 0;
  const idx = clamp(Math.floor((arr.length - 1) * p), 0, arr.length - 1);
  return arr[idx];
}

function colorDistRGB(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114);
}

/**
 * Computes luminance array and color summary for an RGBA buffer.
 */
function buildImageStats(data, width, height) {
  const n = width * height;
  const luma = new Float32Array(n);
  const sat = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    sat[i] = mx - mn;
  }
  return { luma, sat };
}

/**
 * Auto-detect whether an image is a vertical strip (manhwa/manhua) or a 2D page (manga/comic).
 */
export function detectComicLayout(image) {
  const { width, height, data } = image;
  const aspect = height / Math.max(1, width);

  // Strongly vertical strips are always strip format
  if (aspect >= 2.05) {
    return { kind: 'strip', reason: 'Tall vertical aspect ratio', aspect };
  }

  // Check if the image looks like a classic B&W or multi-column page
  const sampleStep = Math.max(1, Math.floor((width * height) / 18000));
  let satSum = 0;
  let satCount = 0;
  for (let i = 0; i < width * height; i += sampleStep) {
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    satSum += mx - mn;
    satCount++;
  }
  const avgSat = satSum / Math.max(1, satCount);

  // Probe full-span vertical interior gutters (strong signal for multi-column pages)
  const bg = estimatePageBackground(image);
  const { xMask } = computePageForegroundMask(image, bg, 28);
  const colCount = new Float32Array(width);
  let yStart = Math.floor(height * 0.12);
  let yEnd = Math.floor(height * 0.88);
  let interiorRows = Math.max(1, yEnd - yStart);
  for (let y = yStart; y < yEnd; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      colCount[x] += xMask[row + x];
    }
  }
  // Look for at least one vertical empty gutter between two populated halves
  let leftPop = 0;
  let rightPop = 0;
  for (let x = Math.floor(width * 0.08); x < Math.floor(width * 0.44); x++) {
    leftPop += colCount[x] / interiorRows;
  }
  for (let x = Math.floor(width * 0.56); x < Math.floor(width * 0.92); x++) {
    rightPop += colCount[x] / interiorRows;
  }
  let innerGutterWidth = 0;
  let run = 0;
  for (let x = Math.floor(width * 0.2); x < Math.floor(width * 0.8); x++) {
    const frac = colCount[x] / interiorRows;
    if (frac < 0.08) {
      run++;
      if (run > innerGutterWidth) innerGutterWidth = run;
    } else {
      run = 0;
    }
  }

  // Also test quick manga 2D panel count using XY-cut / CC
  const mangaProbe = detectMangaPanels(image, { ...DEFAULT_OPTIONS, mode: 'manga' });
  let hasSideBySide = false;
  for (let i = 0; i < mangaProbe.panels.length; i++) {
    for (let j = i + 1; j < mangaProbe.panels.length; j++) {
      const a = mangaProbe.panels[i];
      const b = mangaProbe.panels[j];
      const ovY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      const minH = Math.min(a.h, b.h);
      const ovX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (minH > 0 && ovY / minH > 0.35 && ovX <= Math.max(4, width * 0.03)) {
        hasSideBySide = true;
        break;
      }
    }
    if (hasSideBySide) break;
  }

  if (hasSideBySide && mangaProbe.panels.length >= 2) {
    return { kind: 'manga', reason: 'Detected multi-column 2D panel layout', aspect };
  }
  if (avgSat < 14 && aspect <= 1.7 && mangaProbe.panels.length >= 2) {
    return { kind: 'manga', reason: 'Detected monochrome page layout', aspect };
  }
  if (innerGutterWidth >= Math.max(4, width * 0.015) && leftPop > 5 && rightPop > 5 && aspect < 1.8) {
    return { kind: 'manga', reason: 'Detected vertical gutter splitting columns', aspect };
  }
  return { kind: 'strip', reason: 'Detected stacked vertical panel layout', aspect };
}

/**
 * Estimates dominant outer background color (handles white, black, or tinted pages).
 */
function estimatePageBackground(image) {
  const { width, height, data } = image;
  const rs = [];
  const gs = [];
  const bs = [];
  const stepX = Math.max(1, Math.floor(width / 120));
  const stepY = Math.max(1, Math.floor(height / 120));

  for (let x = 0; x < width; x += stepX) {
    for (const y of [0, 1, Math.min(height - 2, height - 1), height - 1]) {
      const o = (y * width + x) * 4;
      rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
    }
  }
  for (let y = 0; y < height; y += stepY) {
    for (const x of [0, 1, Math.max(0, width - 2), width - 1]) {
      const o = (y * width + x) * 4;
      rs.push(data[o]); gs.push(data[o + 1]); bs.push(data[o + 2]);
    }
  }

  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const r = percentileSorted(rs, 0.5);
  const g = percentileSorted(gs, 0.5);
  const b = percentileSorted(bs, 0.5);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;

  return { r, g, b, luma, isDark: luma < 90 };
}

/**
 * =========================================================================
 * ENGINE 1: MANHWA / MANHUA VERTICAL STRIP ANALYZER
 * =========================================================================
 */

/**
 * Computes rich per-row visual signals invariant to black, white, colored,
 * and smooth vertical gradient gutters.
 */
export function analyzeStripRows(image) {
  const { width, height, data } = image;
  const rowStd = new Float32Array(height);
  const rowSpread = new Float32Array(height);
  const rowEdgeX = new Float32Array(height);
  const rowEdgeFrac = new Float32Array(height);
  const rowSpan = new Float32Array(height);
  const rowMinX = new Int32Array(height);
  const rowMaxX = new Int32Array(height);
  const rowMedR = new Uint8Array(height);
  const rowMedG = new Uint8Array(height);
  const rowMedB = new Uint8Array(height);
  const rowDiffY = new Float32Array(height);
  const rowIsFlatLine = new Uint8Array(height);
  const rowEnergy = new Float32Array(height);
  const rowDarkBorderFrac = new Float32Array(height);
  const rowLuma = new Float32Array(height);

  // Exclude outer 1.5% edge margin from horizontal uniformity to ignore scan borders
  const padX = Math.min(Math.floor(width * 0.015), 8);
  const x0 = padX;
  const x1 = Math.max(x0 + 1, width - padX);
  const innerW = x1 - x0;

  // Subsample stride for histogram/median calculation so huge images stay blazing fast
  const medStride = Math.max(1, Math.floor(innerW / 96));
  const medCap = Math.ceil(innerW / medStride);
  const sR = new Uint8Array(medCap);
  const sG = new Uint8Array(medCap);
  const sB = new Uint8Array(medCap);
  const sL = new Float32Array(medCap);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    let sumR = 0, sumG = 0, sumB = 0;
    let sumR2 = 0, sumG2 = 0, sumB2 = 0;
    let edgeSum = 0;
    let darkCount = 0;
    let prevL = 0;
    let mCount = 0;

    for (let x = x0; x < x1; x++) {
      const o = rowOff + x * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      sumR += r; sumG += g; sumB += b;
      sumR2 += r * r; sumG2 += g * g; sumB2 += b * b;
      if (l < 42) darkCount++;
      if (x > x0) edgeSum += Math.abs(l - prevL);
      prevL = l;

      if ((x - x0) % medStride === 0 && mCount < medCap) {
        sR[mCount] = r;
        sG[mCount] = g;
        sB[mCount] = b;
        sL[mCount] = l;
        mCount++;
      }
    }

    const meanR = sumR / innerW;
    const meanG = sumG / innerW;
    const meanB = sumB / innerW;
    const varR = Math.max(0, sumR2 / innerW - meanR * meanR);
    const varG = Math.max(0, sumG2 / innerW - meanG * meanG);
    const varB = Math.max(0, sumB2 / innerW - meanB * meanB);
    rowStd[y] = Math.sqrt((varR + varG + varB) / 3);
    rowEdgeX[y] = innerW > 1 ? edgeSum / (innerW - 1) : 0;
    rowDarkBorderFrac[y] = darkCount / innerW;
    rowLuma[y] = 0.299 * meanR + 0.587 * meanG + 0.114 * meanB;

    const rSlice = sR.subarray(0, mCount).sort();
    const gSlice = sG.subarray(0, mCount).sort();
    const bSlice = sB.subarray(0, mCount).sort();
    const lSlice = sL.subarray(0, mCount).sort();

    const mR = percentileSorted(rSlice, 0.5);
    const mG = percentileSorted(gSlice, 0.5);
    const mB = percentileSorted(bSlice, 0.5);
    rowMedR[y] = mR;
    rowMedG[y] = mG;
    rowMedB[y] = mB;
    rowSpread[y] = percentileSorted(lSlice, 0.94) - percentileSorted(lSlice, 0.06);

    // Count deviating pixels relative to row's OWN median color (works on gradients & any color!)
    let devCount = 0;
    let minActive = width;
    let maxActive = -1;
    const devThresh = 14;
    for (let x = x0; x < x1; x++) {
      const o = rowOff + x * 4;
      const dist = colorDistRGB(data[o], data[o + 1], data[o + 2], mR, mG, mB);
      if (dist > devThresh) {
        devCount++;
        if (x < minActive) minActive = x;
        if (x > maxActive) maxActive = x;
      }
    }
    rowEdgeFrac[y] = devCount / innerW;
    if (maxActive >= minActive) {
      rowMinX[y] = minActive;
      rowMaxX[y] = maxActive;
      rowSpan[y] = (maxActive - minActive + 1) / innerW;
    } else {
      rowMinX[y] = -1;
      rowMaxX[y] = -1;
      rowSpan[y] = 0;
    }
  }

  // Vertical derivative of row median color (catches sharp horizontal cuts & thin borders)
  for (let y = 1; y < height; y++) {
    rowDiffY[y] = colorDistRGB(
      rowMedR[y], rowMedG[y], rowMedB[y],
      rowMedR[y - 1], rowMedG[y - 1], rowMedB[y - 1]
    );
  }

  // Estimate strip's baseline noise floor from the quietest 10% of rows
  const sortedStd = Float32Array.from(rowStd).sort();
  const sortedEdge = Float32Array.from(rowEdgeX).sort();
  const noiseStd = Math.min(8, percentileSorted(sortedStd, 0.08));
  const noiseEdge = Math.min(5, percentileSorted(sortedEdge, 0.08));

  // Combined normalized energy score (0 = dead flat gutter/gradient, higher = richer content)
  for (let y = 0; y < height; y++) {
    const stdTerm = Math.max(0, rowStd[y] - noiseStd * 0.65) / 14;
    const edgeTerm = Math.max(0, rowEdgeX[y] - noiseEdge * 0.65) / 7;
    const spreadTerm = rowSpread[y] / 28;
    const fracTerm = rowEdgeFrac[y] / 0.06;
    // Weighted blend that stays near 0 for solid/gradient/noisy gutters yet lights up on thin bubbles & lines
    rowEnergy[y] = Math.max(stdTerm * 0.65 + edgeTerm * 0.55, fracTerm * 0.45 + spreadTerm * 0.2);

    // Flag crisp full-width flat horizontal lines (black/dark/white divider seams)
    if (rowStd[y] < 10 && rowEdgeX[y] < 4.5 && y > 2 && y < height - 3) {
      const aboveDiff = colorDistRGB(rowMedR[y], rowMedG[y], rowMedB[y], rowMedR[y - 3], rowMedG[y - 3], rowMedB[y - 3]);
      const belowDiff = colorDistRGB(rowMedR[y], rowMedG[y], rowMedB[y], rowMedR[y + 3], rowMedG[y + 3], rowMedB[y + 3]);
      if ((aboveDiff > 28 && belowDiff > 28) || (aboveDiff > 65 && belowDiff > 12) || (belowDiff > 65 && aboveDiff > 12)) {
        rowIsFlatLine[y] = 1;
      }
    }
  }

  return {
    width,
    height,
    rowStd,
    rowSpread,
    rowEdgeX,
    rowEdgeFrac,
    rowSpan,
    rowMinX,
    rowMaxX,
    rowMedR,
    rowMedG,
    rowMedB,
    rowDiffY,
    rowIsFlatLine,
    rowEnergy,
    rowDarkBorderFrac,
    rowLuma,
    noiseStd,
    noiseEdge,
  };
}

/**
 * Classifies whether a vertical segment is a floating speech bubble / caption
 * sitting inside a gutter (e.g. white oval bubble in black space, or text on gradient).
 */
function classifySegment(image, stats, y0, y1) {
  const { width, height, data } = image;
  const segH = y1 - y0 + 1;
  if (segH <= 0) return { kind: 'empty', bubbleScore: 0, tightBox: { x: 0, y: y0, w: width, h: 1 } };

  // Estimate surrounding gutter color from just above & below the segment
  const sampleYs = [];
  for (let d = 1; d <= 5; d++) {
    if (y0 - d >= 0) sampleYs.push(y0 - d);
    if (y1 + d < height) sampleYs.push(y1 + d);
  }
  const hasTopGutter = y0 > 2;
  const hasBottomGutter = y1 < height - 3;

  // Estimate per-row background by sampling outer 5% left and right edges of each row!
  // This handles black, white, tinted, AND smooth black-to-white gradients seamlessly!
  const sideW = Math.max(2, Math.floor(width * 0.04));
  let activePixels = 0;
  let totalPixels = 0;
  let bubbleInteriorBright = 0;
  let bubbleInteriorDark = 0;
  let satSum = 0;
  let minX = width;
  let maxX = -1;
  let topBgMatch = 0;
  let bottomBgMatch = 0;
  let sideBgMatch = 0;
  let sideTotal = 0;

  // Store row background colors for tight trimming
  const rowBgR = new Uint8Array(segH);
  const rowBgG = new Uint8Array(segH);
  const rowBgB = new Uint8Array(segH);

  // Measure horizontal symmetry/uniformity of outer edges per row
  let outerUniformRows = 0;
  for (let dy = 0; dy < segH; dy++) {
    const y = y0 + dy;
    const rowOff = y * width * 4;
    const edgeRs = [];
    const edgeGs = [];
    const edgeBs = [];
    for (let x = 0; x < sideW; x++) {
      let o = rowOff + x * 4;
      edgeRs.push(data[o]); edgeGs.push(data[o + 1]); edgeBs.push(data[o + 2]);
      o = rowOff + (width - 1 - x) * 4;
      edgeRs.push(data[o]); edgeGs.push(data[o + 1]); edgeBs.push(data[o + 2]);
    }
    edgeRs.sort((a, b) => a - b);
    edgeGs.sort((a, b) => a - b);
    edgeBs.sort((a, b) => a - b);
    const bgR = percentileSorted(edgeRs, 0.5);
    const bgG = percentileSorted(edgeGs, 0.5);
    const bgB = percentileSorted(edgeBs, 0.5);
    rowBgR[dy] = bgR;
    rowBgG[dy] = bgG;
    rowBgB[dy] = bgB;

    let edgeMatches = 0;
    for (let x = 0; x < sideW; x++) {
      let o = rowOff + x * 4;
      if (colorDistRGB(data[o], data[o + 1], data[o + 2], bgR, bgG, bgB) < 20) edgeMatches++;
      o = rowOff + (width - 1 - x) * 4;
      if (colorDistRGB(data[o], data[o + 1], data[o + 2], bgR, bgG, bgB) < 20) edgeMatches++;
    }
    sideBgMatch += edgeMatches;
    sideTotal += sideW * 2;
    if (edgeMatches >= sideW * 1.7) outerUniformRows++;

    for (let x = 0; x < width; x++) {
      const o = rowOff + x * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const dist = colorDistRGB(r, g, b, bgR, bgG, bgB);
      totalPixels++;
      if (dist > 20) {
        activePixels++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        satSum += mx - mn;
        if (l > 218) bubbleInteriorBright++;
        if (l < 38) bubbleInteriorDark++;
        if (dy === 0) topBgMatch++;
        if (dy === segH - 1) bottomBgMatch++;
      }
    }
  }

  if (maxX < minX) {
    return { kind: 'empty', bubbleScore: 0, tightBox: { x: 0, y: y0, w: width, h: segH } };
  }

  const activeW = maxX - minX + 1;
  const widthFrac = activeW / width;
  const activeFrac = activePixels / Math.max(1, totalPixels);
  const avgSat = satSum / Math.max(1, activePixels);
  const brightShare = bubbleInteriorBright / Math.max(1, activePixels);
  const darkShare = bubbleInteriorDark / Math.max(1, activePixels);
  const sideUniformity = sideBgMatch / Math.max(1, sideTotal);
  const outerRowRatio = outerUniformRows / Math.max(1, segH);
  const aspectHW = segH / Math.max(1, width);
  const localFill = activePixels / Math.max(1, activeW * segH);

  // Measure horizontal edge richness inside active box (text inside bubbles has crisp b&w alternation, low saturation)
  let bnwPix = 0;
  let midColorPix = 0;
  const bgLumaMean = (0.299 * rowBgR[Math.floor(segH / 2)] + 0.587 * rowBgG[Math.floor(segH / 2)] + 0.114 * rowBgB[Math.floor(segH / 2)]);
  for (let dy = 0; dy < segH; dy += 2) {
    const y = y0 + dy;
    const rowOff = y * width * 4;
    for (let x = minX; x <= maxX; x += 2) {
      const o = rowOff + x * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (sat > 30) midColorPix++;
      if (l > 210 || l < 45) bnwPix++;
    }
  }
  const sampledActive = Math.max(1, Math.ceil(segH / 2) * Math.ceil(activeW / 2));
  const colorDensity = midColorPix / sampledActive;

  // Measure internal contrast (P95 - P05 luminance inside tight active box) and horizontal edge crispness
  // Faint fog/clouds or smooth dark hair gradient bands have low contrast & low edge sharpness!
  const lSamples = [];
  let edgeXSum = 0;
  let edgeXCount = 0;
  let activeSumL = 0;
  const xStepC = Math.max(1, Math.floor(activeW / 48));
  const yStepC = Math.max(1, Math.floor(segH / 32));
  for (let dy = 0; dy < segH; dy += yStepC) {
    const y = y0 + dy;
    const rowOff = y * width * 4;
    let prevL = -1;
    for (let x = minX; x <= maxX; x += xStepC) {
      const o = rowOff + x * 4;
      const l = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
      lSamples.push(l);
      activeSumL += l;
      if (prevL >= 0) {
        edgeXSum += Math.abs(l - prevL);
        edgeXCount++;
      }
      prevL = l;
    }
  }
  lSamples.sort((a, b) => a - b);
  const internalContrast = lSamples.length >= 2
    ? percentileSorted(lSamples, 0.95) - percentileSorted(lSamples, 0.05)
    : 0;
  const avgActiveLuma = activeSumL / Math.max(1, lSamples.length);
  const avgEdgeX = edgeXSum / Math.max(1, edgeXCount);

  // Also measure average row-edge energy vs panel gutter transition
  let segEdgeSum = 0;
  for (let y = y0; y <= y1; y++) segEdgeSum += stats.rowEdgeX[y];
  const rowAvgEdge = segEdgeSum / Math.max(1, segH);

  // True art panels tend to either span > 78% of strip width OR have strong color/shading texture and fill their width!
  // Floating speech bubbles / captions have uniform outer side margins, narrow width, OR very short floating text rows!
  let bubbleScore = 0;
  if (sideUniformity > 0.88 && outerRowRatio > 0.80) bubbleScore += 0.28;
  if (widthFrac < 0.72) bubbleScore += 0.30;
  else if (widthFrac < 0.84 && activeFrac < 0.42) bubbleScore += 0.18;
  if (activeFrac < 0.38) bubbleScore += 0.25;
  if (avgSat < 18) bubbleScore += 0.24;
  if (colorDensity < 0.08) bubbleScore += 0.15;
  if (brightShare > 0.50 || (bgLumaMean > 180 && darkShare > 0.12 && activeFrac < 0.25)) bubbleScore += 0.22;
  if (aspectHW < 0.42 && activeFrac < 0.5) bubbleScore += 0.15;
  // Floating text directly on dark/white/gradient background (low fill ratio, narrow)
  if (widthFrac < 0.75 && localFill < 0.45 && avgSat < 22) bubbleScore += 0.20;

  // Floating caption text (handles colored/red/purple/blue/black narration text sitting alone in gutters!)
  const isFloatingCaption = (
    hasTopGutter &&
    hasBottomGutter &&
    aspectHW < 0.34 &&
    sideUniformity > 0.78 &&
    (activeFrac < 0.42 || aspectHW < 0.22) &&
    internalContrast > 46
  );
  if (isFloatingCaption) bubbleScore += 0.55;

  // Penalize large tall portraits (even if pale/dark on the edges)
  if (aspectHW > 0.72 && activeFrac > 0.42) bubbleScore -= 0.45;
  if (!isFloatingCaption && (avgSat > 32 || colorDensity > 0.18)) bubbleScore -= 0.40;
  // Penalize full-width non-white artwork even if grayscale
  if (!isFloatingCaption && widthFrac > 0.92 && sideUniformity < 0.82) bubbleScore -= 0.50;
  // Penalize if bottom/top rows span wide across panel edges (connected to real full-bleed panel)
  if (!hasTopGutter && !hasBottomGutter) bubbleScore -= 0.35;

  const isBubble = bubbleScore >= 0.72 || isFloatingCaption;
  const isTextOnly = isBubble && (activeFrac < 0.16 && avgSat < 14);

  // Detect faint low-contrast mist/gradient band or top-of-hair fade fragment (not a crisp bubble or panel!)
  const isFaintFade = (
    (internalContrast < 42 && rowAvgEdge < 5.5 && avgEdgeX < 10) ||
    (aspectHW < 0.16 && internalContrast < 58 && rowAvgEdge < 4.0)
  );

  // Measure horizontal tightness check (avoid cropping slightly inside edge art)
  const tightBox = {
    x: minX,
    y: y0,
    w: activeW,
    h: segH,
  };

  return {
    kind: isBubble ? 'bubble' : 'panel',
    isTextOnly,
    isFloatingCaption,
    isFaintFade,
    internalContrast,
    avgActiveLuma,
    avgEdgeX: rowAvgEdge,
    bubbleScore: Math.max(0, Math.min(1, bubbleScore)),
    widthFrac,
    activeFrac,
    avgSat,
    sideUniformity,
    tightBox,
    sampleGapTop: hasTopGutter,
    sampleGapBottom: hasBottomGutter,
  };
}

/**
 * Splits a tall segment along crisp horizontal hard-borders / abrupt full-width seams
 * while guarding against slicing straight through hair/pillars/faces.
 */
function findHardHorizontalSeams(image, stats, y0, y1, minPanelH, sensitivity) {
  const { width, data } = image;
  const seams = [];
  const segH = y1 - y0 + 1;
  if (segH < minPanelH * 2.15) return seams;

  const seamThreshold = 34 + (100 - sensitivity) * 0.28; // higher sensitivity => lower threshold
  const candidates = [];

  for (let y = y0 + minPanelH; y <= y1 - minPanelH; y++) {
    // Signal A: Full-width solid flat line border (black/white/colored separator)
    if (stats.rowIsFlatLine[y]) {
      const aboveE = (stats.rowEnergy[y - 2] + stats.rowEnergy[y - 3]) * 0.5;
      const belowE = (stats.rowEnergy[y + 2] + stats.rowEnergy[y + 3]) * 0.5;
      if (aboveE > 0.45 && belowE > 0.45) {
        candidates.push({ y, score: 120, kind: 'border-line' });
        continue;
      }
    }

    // Signal B: Abrupt full-width color jump across row y-1 -> y -> y+1
    const jump = stats.rowDiffY[y];
    if (jump < seamThreshold) continue;

    // Verify the color discontinuity spans across the FULL width (>= 85% of pixels change sharply)
    let changedCols = 0;
    let totalCols = 0;
    const xPad = Math.max(2, Math.floor(width * 0.04));
    let vertContinuity = 0;
    for (let x = xPad; x < width - xPad; x += 2) {
      const oA = ((y - 2) * width + x) * 4;
      const oB = ((y + 1) * width + x) * 4;
      const oM1 = ((y - 1) * width + x) * 4;
      const oM2 = (y * width + x) * 4;
      const dJump = colorDistRGB(data[oA], data[oA + 1], data[oA + 2], data[oB], data[oB + 1], data[oB + 2]);
      const dAbove = colorDistRGB(data[oA], data[oA + 1], data[oA + 2], data[oM1], data[oM1 + 1], data[oM1 + 2]);
      const dBelow = colorDistRGB(data[oM2], data[oM2 + 1], data[oM2 + 2], data[oB], data[oB + 1], data[oB + 2]);
      totalCols++;
      if (dJump > 26 && dAbove < dJump * 0.5 && dBelow < dJump * 0.5) {
        changedCols++;
      } else if (dAbove > 20 && dBelow > 20) {
        vertContinuity++;
      }
    }
    const changeRatio = changedCols / Math.max(1, totalCols);
    const contRatio = vertContinuity / Math.max(1, totalCols);
    if (changeRatio >= 0.84 && contRatio < 0.08) {
      candidates.push({ y, score: jump * changeRatio, kind: 'hard-cut' });
    }
  }

  // Non-maximum suppression within minPanelH distance
  candidates.sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    if (c.y - y0 < minPanelH || y1 - c.y < minPanelH) continue;
    let tooClose = false;
    for (const kept of seams) {
      if (Math.abs(kept.y - c.y) < minPanelH) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) seams.push(c);
  }
  seams.sort((a, b) => a.y - b.y);
  return seams;
}

/**
 * Checks if a vertical band contains side-by-side split panels separated by a clean full-height gutter.
 */
function detectVerticalSplitInBand(image, y0, y1, minSubWidth, sensitivity) {
  const { width, data } = image;
  const bandH = y1 - y0 + 1;
  if (bandH < width * 0.25) return null;

  const colEnergy = new Float32Array(width);
  const sL = new Float32Array(Math.min(bandH, 96));
  const yStep = Math.max(1, Math.floor(bandH / 96));

  for (let x = 0; x < width; x++) {
    let sumR = 0, sumG = 0, sumB = 0;
    let sumR2 = 0, sumG2 = 0, sumB2 = 0;
    let edgeY = 0;
    let prevL = 0;
    let mCount = 0;
    for (let y = y0; y <= y1; y++) {
      const o = (y * width + x) * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      sumR += r; sumG += g; sumB += b;
      sumR2 += r * r; sumG2 += g * g; sumB2 += b * b;
      if (y > y0) edgeY += Math.abs(l - prevL);
      prevL = l;
      if ((y - y0) % yStep === 0 && mCount < sL.length) {
        sL[mCount++] = l;
      }
    }
    const meanR = sumR / bandH;
    const meanG = sumG / bandH;
    const meanB = sumB / bandH;
    const std = Math.sqrt(
      (Math.max(0, sumR2 / bandH - meanR * meanR) +
        Math.max(0, sumG2 / bandH - meanG * meanG) +
        Math.max(0, sumB2 / bandH - meanB * meanB)) / 3
    );
    const eY = bandH > 1 ? edgeY / (bandH - 1) : 0;
    colEnergy[x] = std / 12 + eY / 8;
  }

  const gutterLimit = 0.22 + (sensitivity / 100) * 0.22;
  const minGutterW = Math.max(4, Math.floor(width * 0.015));
  const runs = [];
  let start = -1;

  for (let x = minSubWidth; x < width - minSubWidth; x++) {
    if (colEnergy[x] < gutterLimit) {
      if (start === -1) start = x;
    } else if (start !== -1) {
      if (x - start >= minGutterW) {
        runs.push({ x0: start, x1: x - 1, mid: Math.floor((start + x - 1) / 2) });
      }
      start = -1;
    }
  }
  if (start !== -1 && (width - minSubWidth) - start >= minGutterW) {
    const end = width - minSubWidth - 1;
    runs.push({ x0: start, x1: end, mid: Math.floor((start + end) / 2) });
  }

  if (runs.length === 0) return null;

  // Build horizontal segments between vertical gutters
  const parts = [];
  let cur = 0;
  for (const r of runs) {
    if (r.x0 - cur >= minSubWidth) {
      parts.push({ x: cur, w: r.x0 - cur });
    }
    cur = r.x1 + 1;
  }
  if (width - cur >= minSubWidth) {
    parts.push({ x: cur, w: width - cur });
  }
  if (parts.length < 2) return null;

  // Verify each child sub-panel actually has visual content (not empty side margin)
  for (const p of parts) {
    let sum = 0;
    for (let x = p.x; x < p.x + p.w; x++) sum += colEnergy[x];
    if (sum / p.w < 1.0) return null;
  }
  return parts;
}

/**
 * Tight-trims empty side/top/bottom margins around a detected box while keeping safety padding.
 */
export function tightTrimBox(image, box, pad = 0) {
  const { width, height, data } = image;
  const x0 = clamp(Math.floor(box.x), 0, width - 1);
  const y0 = clamp(Math.floor(box.y), 0, height - 1);
  const x1 = clamp(Math.ceil(box.x + box.w), x0 + 1, width);
  const y1 = clamp(Math.ceil(box.y + box.h), y0 + 1, height);

  const rowBg = (y) => {
    // Sample left and right edge inside box
    const oL = (y * width + x0) * 4;
    const oR = (y * width + (x1 - 1)) * 4;
    return [
      Math.round((data[oL] + data[oR]) * 0.5),
      Math.round((data[oL + 1] + data[oR + 1]) * 0.5),
      Math.round((data[oL + 2] + data[oR + 2]) * 0.5),
    ];
  };

  let top = y0;
  let bottom = y1 - 1;
  let left = x0;
  let right = x1 - 1;

  // Trim top & bottom flat rows
  const rowHasContent = (y) => {
    const [br, bg, bb] = rowBg(y);
    let dev = 0;
    const step = Math.max(1, Math.floor((x1 - x0) / 100));
    let total = 0;
    for (let x = x0; x < x1; x += step) {
      const o = (y * width + x) * 4;
      total++;
      if (colorDistRGB(data[o], data[o + 1], data[o + 2], br, bg, bb) > 16) dev++;
    }
    return dev >= Math.max(1, total * 0.015);
  };

  while (top < bottom && !rowHasContent(top)) top++;
  while (bottom > top && !rowHasContent(bottom)) bottom--;

  // Trim left & right columns ONLY if they are consistently flat matching corner background
  const isFlatCol = (x) => {
    const oT = (top * width + x) * 4;
    const oB = (bottom * width + x) * 4;
    // Compare against row's own border neighbor to tolerate vertical gradients
    const refX = x === left ? x0 : x1 - 1;
    const step = Math.max(1, Math.floor((bottom - top + 1) / 80));
    let dev = 0;
    let total = 0;
    for (let y = top; y <= bottom; y += step) {
      const o = (y * width + x) * 4;
      const oRef = (y * width + refX) * 4;
      total++;
      if (colorDistRGB(data[o], data[o + 1], data[o + 2], data[oRef], data[oRef + 1], data[oRef + 2]) > 16) {
        dev++;
      }
    }
    // Also reject if column itself varies abruptly vs its neighbor
    void oT; void oB;
    return dev < Math.max(1, total * 0.02);
  };

  // Only trim side margins if both outer edge pixels are nearly uniform vertically (true margin, not art!)
  const checkEdgeUniform = (x) => {
    const o0 = (top * width + x) * 4;
    let maxDev = 0;
    const step = Math.max(1, Math.floor((bottom - top + 1) / 40));
    for (let y = top; y <= bottom; y += step) {
      const o = (y * width + x) * 4;
      const d = colorDistRGB(data[o], data[o + 1], data[o + 2], data[o0], data[o0 + 1], data[o0 + 2]);
      if (d > maxDev) maxDev = d;
    }
    return maxDev < 35;
  };

  if (checkEdgeUniform(x0)) {
    while (left < right && isFlatCol(left)) left++;
  }
  if (checkEdgeUniform(x1 - 1)) {
    while (right > left && isFlatCol(right)) right--;
  }

  const finalX = clamp(left - pad, x0, width - 1);
  const finalY = clamp(top - pad, y0, height - 1);
  const finalR = clamp(right + 1 + pad, finalX + 1, width);
  const finalB = clamp(bottom + 1 + pad, finalY + 1, height);

  return {
    x: finalX,
    y: finalY,
    w: finalR - finalX,
    h: finalB - finalY,
  };
}

/**
 * Computes raw strip panels (vertical gutters + hard borders + bubble classification + side-by-side splits).
 */
export function detectStripPanels(image, opts = {}) {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  const { width, height } = image;
  const stats = analyzeStripRows(image);

  // Adaptive energy threshold controlled by sensitivity (0..100)
  // sensitivity 55 => gutterThresh ~0.48 (tightly separates black, white, tinted, and gradient gutters!)
  const gutterThresh = 0.22 + (options.sensitivity / 100) * 0.56;
  const minGutterH = clamp(Math.round(width * (0.018 - (options.sensitivity / 100) * 0.010)), 4, 20);
  const minPanelH = Math.max(18, Math.round(width * options.minPanelHeightRatio));

  // Step 1: Identify gutter runs
  const isGutter = new Uint8Array(height);
  let runStart = -1;
  const gutterRuns = [];

  for (let y = 0; y < height; y++) {
    if (stats.rowEnergy[y] <= gutterThresh) {
      if (runStart === -1) runStart = y;
    } else if (runStart !== -1) {
      const len = y - runStart;
      if (len >= minGutterH || runStart === 0) {
        gutterRuns.push({ y0: runStart, y1: y - 1, mid: Math.floor((runStart + y - 1) / 2), len });
        for (let k = runStart; k < y; k++) isGutter[k] = 1;
      }
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    const len = height - runStart;
    if (len >= minGutterH || len > 0) {
      gutterRuns.push({ y0: runStart, y1: height - 1, mid: Math.floor((runStart + height - 1) / 2), len });
      for (let k = runStart; k < height; k++) isGutter[k] = 1;
    }
  }

  // Step 2: Build raw non-gutter content segments
  let rawSegs = [];
  let segStart = -1;
  for (let y = 0; y < height; y++) {
    if (!isGutter[y]) {
      if (segStart === -1) segStart = y;
    } else if (segStart !== -1) {
      rawSegs.push({ y0: segStart, y1: y - 1, cutKind: 'gutter' });
      segStart = -1;
    }
  }
  if (segStart !== -1) {
    rawSegs.push({ y0: segStart, y1: height - 1, cutKind: 'gutter' });
  }

  // Filter microscopic 1-3px compression speck segments
  rawSegs = rawSegs.filter((s) => s.y1 - s.y0 + 1 >= 6);

  // Step 3: Optionally split touching panels separated by crisp horizontal border lines / abrupt seams
  if (options.splitHardBorders) {
    const refined = [];
    for (const seg of rawSegs) {
      const seams = findHardHorizontalSeams(image, stats, seg.y0, seg.y1, minPanelH, options.sensitivity);
      if (seams.length === 0) {
        refined.push(seg);
        continue;
      }
      let cur = seg.y0;
      for (const sm of seams) {
        if (sm.y - cur >= minPanelH) {
          refined.push({ y0: cur, y1: sm.y - 1, cutKind: sm.kind });
          cur = sm.y + (sm.kind === 'border-line' ? 1 : 0);
        }
      }
      if (seg.y1 - cur + 1 >= minPanelH) {
        refined.push({ y0: cur, y1: seg.y1, cutKind: seg.cutKind });
      }
    }
    rawSegs = refined;
  }

  // Step 4: Classify segments (panel vs floating speech bubble)
  const classified = rawSegs.map((seg) => {
    const info = classifySegment(image, stats, seg.y0, seg.y1);
    return { ...seg, info };
  });

  // Step 4b: Remove micro-specks, drop faint gradient/mist bands, and re-merge hair fades into adjacent panels
  const minSegH = Math.max(10, Math.round(width * 0.032));
  const minBubbleW = Math.round(width * 0.12);
  const cleaned = [];
  for (let i = 0; i < classified.length; i++) {
    const cur = classified[i];
    const h = cur.y1 - cur.y0 + 1;

    // Drop empty or microscopic JPEG compression specks (even if mistakenly scored as bubble)
    if (cur.info.kind === 'empty' || h < minSegH || cur.info.tightBox.w < minBubbleW) {
      continue;
    }

    // Drop ultra-thin pure noise slivers
    if (h < Math.max(12, Math.floor(minPanelH * 0.25)) && cur.info.kind !== 'bubble' && cur.info.activeFrac < 0.08) {
      continue;
    }

    // Handle faint low-contrast fade bands (e.g. misty sky/fog or top of spiky dark hair fading into black)
    if (cur.info.isFaintFade && !cur.info.isFloatingCaption) {
      const prev = i > 0 ? classified[i - 1] : null;
      const next = i + 1 < classified.length ? classified[i + 1] : null;
      const prevIsPanel = prev && prev.info.kind === 'panel' && !prev.info.isFaintFade;
      const nextIsPanel = next && next.info.kind === 'panel' && !next.info.isFaintFade;
      const gapPrev = prevIsPanel ? cur.y0 - prev.y1 : Infinity;
      const gapNext = nextIsPanel ? next.y0 - cur.y1 : Infinity;
      const maxFadeGap = Math.round(width * 0.22);

      // Compare tone closeness with adjacent panel edge so dark hair merges ONLY into dark hair (not bright white sky!)
      const edgeClose = (segEdgeY) => {
        const refY = Math.floor((cur.y0 + cur.y1) * 0.5);
        const lumaDiff = Math.abs(stats.rowLuma[refY] - stats.rowLuma[segEdgeY]);
        const cDiff = colorDistRGB(
          stats.rowMedR[refY], stats.rowMedG[refY], stats.rowMedB[refY],
          stats.rowMedR[segEdgeY], stats.rowMedG[segEdgeY], stats.rowMedB[segEdgeY]
        );
        return lumaDiff < 42 || cDiff < 48;
      };

      if (gapNext <= gapPrev && gapNext < maxFadeGap && nextIsPanel && edgeClose(Math.min(height - 1, next.y0 + 3))) {
        next.y0 = cur.y0;
        next.info.tightBox.y = cur.y0;
        next.info.tightBox.h = next.y1 - next.y0 + 1;
        continue;
      }
      if (gapPrev < maxFadeGap && prevIsPanel && edgeClose(Math.max(0, prev.y1 - 3)) && cleaned.length > 0) {
        const last = cleaned[cleaned.length - 1];
        if (last === prev) {
          last.y1 = cur.y1;
          last.info.tightBox.h = last.y1 - last.y0 + 1;
          continue;
        }
      }
      // Otherwise it's isolated smooth gradient banding / pale mist -> skip!
      continue;
    }

    cleaned.push(cur);
  }

  // Merge any adjacent non-bubble faint segment that got absorbed into another segment's y-range
  for (let i = cleaned.length - 1; i > 0; i--) {
    if (cleaned[i].y0 <= cleaned[i - 1].y1 && cleaned[i].info.kind === cleaned[i - 1].info.kind) {
      cleaned[i - 1].y1 = Math.max(cleaned[i - 1].y1, cleaned[i].y1);
      cleaned[i - 1].info.tightBox.h = cleaned[i - 1].y1 - cleaned[i - 1].y0 + 1;
      cleaned.splice(i, 1);
    }
  }

  // Step 5: Handle floating speech bubbles according to bubbleMode
  const merged = [];
  if (options.bubbleMode === 'attach-smart') {
    for (let i = 0; i < cleaned.length; i++) {
      const item = cleaned[i];
      if (item.info.kind !== 'bubble') {
        merged.push(item);
        continue;
      }
      const prev = merged.length > 0 ? merged[merged.length - 1] : null;
      const next = i + 1 < cleaned.length && cleaned[i + 1].info.kind === 'panel' ? cleaned[i + 1] : null;
      const gapPrev = prev ? item.y0 - prev.y1 : Infinity;
      const gapNext = next ? next.y0 - item.y1 : Infinity;
      const maxAttachGap = Math.round(width * 0.48);

      if (gapNext <= gapPrev && gapNext < maxAttachGap && next) {
        // Attach bubble downward into next panel
        next.y0 = item.y0;
        next.hasAttachedBubble = true;
      } else if (gapPrev < maxAttachGap && prev) {
        // Attach bubble upward into previous panel
        prev.y1 = item.y1;
        prev.hasAttachedBubble = true;
      } else {
        // Too far from any panel — keep cleanly cropped
        merged.push(item);
      }
    }
  } else if (options.bubbleMode === 'skip-text') {
    for (const item of cleaned) {
      if (item.info.kind !== 'bubble') {
        merged.push(item);
      }
    }
  } else {
    // 'keep-separate' (default): tight-crop bubbles as standalone dialogue cards!
    merged.push(...cleaned);
  }

  // Step 6: Build final panel boxes (with optional side-by-side split & tight margin trim)
  const padAnalysis = clamp(Math.round((options.paddingPx || 0) * (width / 800)), 0, 12);
  const panels = [];
  let idx = 1;

  for (const seg of merged) {
    const segH = seg.y1 - seg.y0 + 1;
    // Check for side-by-side split inside non-bubble panels
    if (options.splitSideBySide && seg.info.kind !== 'bubble' && segH >= width * 0.30) {
      const minSubW = Math.floor(width * 0.25);
      const splits = detectVerticalSplitInBand(image, seg.y0, seg.y1, minSubW, options.sensitivity);
      if (splits && splits.length >= 2) {
        const ordered = options.readingOrder === 'rtl' ? [...splits].reverse() : splits;
        for (const sp of ordered) {
          const baseBox = { x: sp.x, y: seg.y0, w: sp.w, h: segH };
          const box = options.trimSideMargins ? tightTrimBox(image, baseBox, padAnalysis) : {
            x: clamp(baseBox.x - padAnalysis, 0, width - 1),
            y: clamp(baseBox.y - padAnalysis, 0, height - 1),
            w: Math.min(width, baseBox.w + padAnalysis * 2),
            h: Math.min(height, baseBox.h + padAnalysis * 2),
          };
          panels.push({
            id: `p_${idx++}`,
            x: box.x,
            y: box.y,
            w: box.w,
            h: box.h,
            kind: 'panel',
            cutType: 'split-2col',
            confidence: 0.94,
            excluded: false,
            warning: null,
          });
        }
        continue;
      }
    }

    const baseBox = seg.info.kind === 'bubble'
      ? seg.info.tightBox
      : { x: 0, y: seg.y0, w: width, h: segH };

    let box;
    if (seg.info.kind === 'bubble') {
      const bPad = Math.max(padAnalysis, Math.round(width * 0.015));
      box = {
        x: clamp(baseBox.x - bPad, 0, width - 1),
        y: clamp(baseBox.y - bPad, 0, height - 1),
        w: Math.min(width - clamp(baseBox.x - bPad, 0, width - 1), baseBox.w + bPad * 2),
        h: Math.min(height - clamp(baseBox.y - bPad, 0, height - 1), baseBox.h + bPad * 2),
      };
    } else if (options.trimSideMargins && !seg.hasAttachedBubble) {
      box = tightTrimBox(image, baseBox, padAnalysis);
    } else {
      const yTop = clamp(seg.y0 - padAnalysis, 0, height - 1);
      const yBot = clamp(seg.y1 + 1 + padAnalysis, yTop + 1, height);
      box = { x: 0, y: yTop, w: width, h: yBot - yTop };
    }

    panels.push({
      id: `p_${idx++}`,
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      kind: seg.info.kind === 'bubble' ? 'bubble' : 'panel',
      cutType: seg.cutKind || 'gutter',
      confidence: seg.info.kind === 'bubble' ? clamp(0.65 + seg.info.bubbleScore * 0.3, 0, 0.98) : 0.96,
      excluded: false,
      warning: seg.cutKind === 'hard-cut' ? 'Hard seam split — quick check recommended' : null,
      attachedBubble: Boolean(seg.hasAttachedBubble),
    });
  }

  return {
    modeUsed: 'strip',
    panels,
    gutterRuns,
    rowEnergy: stats.rowEnergy,
    gutterThresh,
    stats: {
      panelCount: panels.filter((p) => p.kind === 'panel').length,
      bubbleCount: panels.filter((p) => p.kind === 'bubble').length,
      forcedCount: 0,
      seamCount: panels.filter((p) => p.cutType === 'hard-cut' || p.cutType === 'border-line').length,
      noiseStd: stats.noiseStd,
    },
  };
}

/**
 * =========================================================================
 * ENGINE 2: SMART SAFE-RATIO WEBTOON SLICER ("Better SuperComicSlicer")
 * Places cuts ONLY inside safe gutters/lowest-energy seams within the target
 * platform's allowed max aspect ratio (e.g. Webtoon 800x1280).
 * =========================================================================
 */
export function detectSafeSlices(image, opts = {}) {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  const { width, height } = image;
  const preset = PLATFORM_PRESETS[options.platformPreset];
  const maxRatio = options.platformPreset === 'custom'
    ? clamp(Number(options.customAspectRatio) || 1.6, 0.5, 4.0)
    : (preset ? preset.ratio : 1.6);

  const maxH = Math.max(80, Math.round(width * maxRatio));
  const minH = Math.max(40, Math.round(maxH * 0.38));

  // Run strip analyzer first so we know EVERY panel, bubble, and safe gutter
  const strip = detectStripPanels(image, {
    ...options,
    splitSideBySide: false,
    bubbleMode: 'keep-separate',
    paddingPx: 0,
  });
  const stats = analyzeStripRows(image);

  // Build per-row cut cost: 0 in true gutter centers, low on hard seams, high inside bubbles/art
  const cutCost = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    cutCost[y] = stats.rowEnergy[y] * 25;
  }

  // Reward dead-centers of gutters strongly
  for (const g of strip.gutterRuns) {
    for (let y = g.y0; y <= g.y1; y++) {
      const distCenter = Math.abs(y - g.mid) / Math.max(1, g.len * 0.5);
      // Center of gutter costs virtually zero; prefer wider gutters slightly
      cutCost[y] = 0.01 * distCenter - Math.min(0.4, g.len * 0.01);
    }
  }

  // Strictly forbid slicing inside detected panels and speech bubbles unless unavoidable
  for (const p of strip.panels) {
    const start = clamp(p.y, 0, height - 1);
    const end = clamp(p.y + p.h - 1, 0, height - 1);
    const midY = (start + end) * 0.5;
    for (let y = start; y <= end; y++) {
      if (p.kind === 'bubble') {
        cutCost[y] += 10000;
      } else {
        // Peak penalty right across the center of a panel (where faces/eyes usually sit!)
        const centerBias = 1 - Math.abs(y - midY) / Math.max(1, (end - start) * 0.5);
        cutCost[y] += 1000 + centerBias * 800 + stats.rowEdgeX[y] * 35;
      }
    }
  }

  // Greedy lookahead / DP-style minimum-cost cut selector
  const cutPoints = [{ y: 0, type: 'edge' }];
  let curY = 0;

  while (curY + maxH < height) {
    const lo = Math.min(height - 1, curY + minH);
    const hi = Math.min(height - 1, curY + maxH);
    let bestY = hi;
    let bestScore = Infinity;

    for (let y = lo; y <= hi; y++) {
      // Slight bias toward filling closer to maxH when both cuts are equally safe (avoids unnecessary tiny slices)
      const fillRatio = (y - curY) / maxH;
      const fillBonus = (1 - fillRatio) * 0.45;
      const score = cutCost[y] + fillBonus;
      if (score < bestScore) {
        bestScore = score;
        bestY = y;
      }
    }

    const isForced = bestScore >= 500;
    const isGutterCut = bestScore < 4;
    cutPoints.push({
      y: bestY,
      type: isGutterCut ? 'safe-gutter' : (isForced ? 'forced-seam' : 'soft-seam'),
    });
    curY = bestY;
  }
  cutPoints.push({ y: height, type: 'edge' });

  const panels = [];
  let idx = 1;
  let forcedCount = 0;

  for (let i = 0; i < cutPoints.length - 1; i++) {
    const y0 = cutPoints[i].y;
    const y1 = cutPoints[i + 1].y;
    const h = y1 - y0;
    if (h <= 4) continue;

    // Check if slice is completely empty gutter
    let eSum = 0;
    for (let y = y0; y < y1; y++) eSum += stats.rowEnergy[y];
    const avgE = eSum / h;
    if (options.skipBlankSlices && avgE < strip.gutterThresh * 0.55) {
      continue;
    }

    const cutIn = cutPoints[i].type;
    const cutOut = cutPoints[i + 1].type;
    const forced = cutIn === 'forced-seam' || cutOut === 'forced-seam';
    if (forced) forcedCount++;

    panels.push({
      id: `s_${idx++}`,
      x: 0,
      y: y0,
      w: width,
      h,
      kind: 'slice',
      cutType: forced ? 'forced' : 'safe-slice',
      confidence: forced ? 0.62 : 0.98,
      excluded: false,
      warning: forced ? 'Single tall panel exceeded max height — cut placed at quietest seam' : null,
    });
  }

  return {
    modeUsed: 'safe-slice',
    panels,
    gutterRuns: strip.gutterRuns,
    rowEnergy: stats.rowEnergy,
    gutterThresh: strip.gutterThresh,
    maxSliceHeight: maxH,
    stats: {
      panelCount: panels.length,
      bubbleCount: 0,
      forcedCount,
      seamCount: 0,
      noiseStd: stats.noiseStd,
    },
  };
}

/**
 * =========================================================================
 * ENGINE 3: MANGA / 2D COMIC PAGE EXTRACTOR
 * Uses exterior-floodfill + morphological closing (seals hairline breaks,
 * preserves pop-out hair/arms!) + bubble-bridge aware recursive XY-cut +
 * accurate RTL/LTR reading order sorting.
 * =========================================================================
 */
function computePageForegroundMask(image, bg, diffThresh = 30) {
  const { width, height, data } = image;
  const n = width * height;
  const xMask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = colorDistRGB(data[o], data[o + 1], data[o + 2], bg.r, bg.g, bg.b);
    if (d > diffThresh) xMask[i] = 1;
  }
  return { xMask };
}

function dilateBinary(src, width, height, radius) {
  if (radius <= 0) return src;
  // Separable fast box dilation
  const tmp = new Uint8Array(width * height);
  const dst = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    const r = Math.min(radius, width - 1);
    for (let x = 0; x <= r; x++) sum += src[row + x];
    for (let x = 0; x < width; x++) {
      tmp[row + x] = sum > 0 ? 1 : 0;
      const addX = x + radius + 1;
      const subX = x - radius;
      if (addX < width) sum += src[row + addX];
      if (subX >= 0) sum -= src[row + subX];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    const r = Math.min(radius, height - 1);
    for (let y = 0; y <= r; y++) sum += tmp[y * width + x];
    for (let y = 0; y < height; y++) {
      dst[y * width + x] = sum > 0 ? 1 : 0;
      const addY = y + radius + 1;
      const subY = y - radius;
      if (addY < height) sum += tmp[addY * width + x];
      if (subY >= 0) sum -= tmp[subY * width + x];
    }
  }
  return dst;
}

function erodeBinary(src, width, height, radius) {
  if (radius <= 0) return src;
  const tmp = new Uint8Array(width * height);
  const dst = new Uint8Array(width * height);
  const winW = radius * 2 + 1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let ok = 1;
      const a = Math.max(0, x - radius);
      const b = Math.min(width - 1, x + radius);
      for (let k = a; k <= b; k++) {
        if (!src[row + k]) { ok = 0; break; }
      }
      tmp[row + x] = ok;
    }
  }
  void winW;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let ok = 1;
      const a = Math.max(0, y - radius);
      const b = Math.min(height - 1, y + radius);
      for (let k = a; k <= b; k++) {
        if (!tmp[k * width + x]) { ok = 0; break; }
      }
      dst[y * width + x] = ok;
    }
  }
  return dst;
}

function morphClose(mask, width, height, radius) {
  return erodeBinary(dilateBinary(mask, width, height, radius), width, height, radius);
}

/**
 * Flood-fills exterior background pixels from page borders; returns filled panel mask
 * where ANY enclosed interior white space (like manga sky, shirts, speech bubbles!)
 * stays solidly inside its panel!
 */
function fillInteriorHoles(mask, width, height) {
  const n = width * height;
  const exterior = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;

  const push = (idx) => {
    if (!mask[idx] && !exterior[idx]) {
      exterior[idx] = 1;
      stack[sp++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + (width - 1));
  }

  while (sp > 0) {
    const idx = stack[--sp];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) push(idx - 1);
    if (x < width - 1) push(idx + 1);
    if (y > 0) push(idx - width);
    if (y < height - 1) push(idx + width);
  }

  const filled = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    filled[i] = exterior[i] ? 0 : 1;
  }
  return filled;
}

function extractConnectedComponents(mask, width, height, minArea, minDim) {
  const n = width * height;
  const labels = new Int32Array(n);
  const stack = new Int32Array(n);
  const comps = [];
  let nextLabel = 1;

  for (let start = 0; start < n; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = nextLabel++;
    labels[start] = label;
    let sp = 0;
    stack[sp++] = start;

    let minX = width, maxX = 0, minY = height, maxY = 0;
    let area = 0;
    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % width;
      const y = (idx - x) / width;
      area++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && mask[idx - 1] && !labels[idx - 1]) { labels[idx - 1] = label; stack[sp++] = idx - 1; }
      if (x < width - 1 && mask[idx + 1] && !labels[idx + 1]) { labels[idx + 1] = label; stack[sp++] = idx + 1; }
      if (y > 0 && mask[idx - width] && !labels[idx - width]) { labels[idx - width] = label; stack[sp++] = idx - width; }
      if (y < height - 1 && mask[idx + width] && !labels[idx + width]) { labels[idx + width] = label; stack[sp++] = idx + width; }
    }

    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    if (area >= minArea && w >= minDim && h >= minDim) {
      comps.push({
        label,
        x: minX,
        y: minY,
        w,
        h,
        area,
        fillRatio: area / Math.max(1, w * h),
      });
    }
  }
  return { comps, labels };
}

/**
 * Splits a merged bounding box via recursive XY-projection cuts if there is a clean
 * interior gutter (e.g. a speech bubble or hair slightly bridged two adjacent panels!).
 */
function recursiveXYCut(mask, width, box, opts, depth = 0) {
  if (depth >= 5) return [box];
  const { x, y, w, h } = box;
  const minW = opts.minW;
  const minH = opts.minH;
  if (w < minW * 1.4 && h < minH * 1.4) return [box];

  // Compute row and column ink coverage inside box
  const rowFrac = new Float32Array(h);
  const colFrac = new Float32Array(w);
  for (let dy = 0; dy < h; dy++) {
    const rowOff = (y + dy) * width + x;
    let c = 0;
    for (let dx = 0; dx < w; dx++) {
      if (mask[rowOff + dx]) {
        c++;
        colFrac[dx]++;
      }
    }
    rowFrac[dy] = c / Math.max(1, w);
  }
  for (let dx = 0; dx < w; dx++) colFrac[dx] /= Math.max(1, h);

  // Find longest clean gutter run (allowing tiny bridge tolerance for narrow pop-outs/bubble tails)
  const bridgeThresh = opts.bridgeThresh;
  const minRunH = opts.minGutter;
  const minRunW = opts.minGutter;

  const findBestCut = (arr, len, minSpan, minRun) => {
    let best = null;
    let runStart = -1;
    for (let i = minSpan; i < len - minSpan; i++) {
      if (arr[i] <= bridgeThresh) {
        if (runStart === -1) runStart = i;
      } else if (runStart !== -1) {
        const runLen = i - runStart;
        if (runLen >= minRun) {
          let sum = 0;
          for (let k = runStart; k < i; k++) sum += arr[k];
          const avg = sum / runLen;
          // Score favors wide gutters with near-zero ink
          const score = runLen * (1 - avg * 4);
          if (!best || score > best.score) {
            best = { start: runStart, end: i - 1, mid: Math.floor((runStart + i - 1) / 2), runLen, avg, score };
          }
        }
        runStart = -1;
      }
    }
    if (runStart !== -1 && (len - minSpan) - runStart >= minRun) {
      const end = len - minSpan - 1;
      const runLen = end - runStart + 1;
      let sum = 0;
      for (let k = runStart; k <= end; k++) sum += arr[k];
      const avg = sum / runLen;
      const score = runLen * (1 - avg * 4);
      if (!best || score > best.score) {
        best = { start: runStart, end, mid: Math.floor((runStart + end) / 2), runLen, avg, score };
      }
    }
    return best;
  };

  const hCut = h >= minH * 2 ? findBestCut(rowFrac, h, minH, minRunH) : null;
  const vCut = w >= minW * 2 ? findBestCut(colFrac, w, minW, minRunW) : null;

  if (!hCut && !vCut) return [box];

  // Prefer the cleaner/wider full-span cut
  if (hCut && (!vCut || hCut.score >= vCut.score)) {
    const top = tightMaskBox(mask, width, x, y, w, hCut.start);
    const bot = tightMaskBox(mask, width, x, y + hCut.end + 1, w, h - (hCut.end + 1));
    const res = [];
    if (top && top.w >= minW && top.h >= minH) res.push(...recursiveXYCut(mask, width, top, opts, depth + 1));
    if (bot && bot.w >= minW && bot.h >= minH) res.push(...recursiveXYCut(mask, width, bot, opts, depth + 1));
    return res.length >= 2 ? res : [box];
  } else if (vCut) {
    const left = tightMaskBox(mask, width, x, y, vCut.start, h);
    const right = tightMaskBox(mask, width, x + vCut.end + 1, y, w - (vCut.end + 1), h);
    const res = [];
    if (left && left.w >= minW && left.h >= minH) res.push(...recursiveXYCut(mask, width, left, opts, depth + 1));
    if (right && right.w >= minW && right.h >= minH) res.push(...recursiveXYCut(mask, width, right, opts, depth + 1));
    return res.length >= 2 ? res : [box];
  }
  return [box];
}

function tightMaskBox(mask, width, x, y, w, h) {
  if (w <= 0 || h <= 0) return null;
  let minX = x + w, maxX = x - 1, minY = y + h, maxY = y - 1;
  for (let dy = 0; dy < h; dy++) {
    const rowOff = (y + dy) * width;
    for (let dx = 0; dx < w; dx++) {
      if (mask[rowOff + x + dx]) {
        if (x + dx < minX) minX = x + dx;
        if (x + dx > maxX) maxX = x + dx;
        if (y + dy < minY) minY = y + dy;
        if (y + dy > maxY) maxY = y + dy;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Checks whether a single manga panel component can be split internally along an
 * un-bridged straight gutter using the original page mask (handles thin bridges).
 */
function orderMangaPanels(panels, readingOrder = 'rtl') {
  if (panels.length <= 1) return panels;

  // Recursive spatial reading-order sort (handles tall right-side panels properly!)
  const sortRegion = (items) => {
    if (items.length <= 1) return items;

    // 1. Try horizontal tier split (a vertical gap separating upper & lower rows)
    const byTop = [...items].sort((a, b) => a.y - b.y);
    let maxBottom = byTop[0].y + byTop[0].h;
    for (let i = 1; i < byTop.length; i++) {
      const item = byTop[i];
      // Allow slight pop-out hair overlap (up to 14% of smaller panel height)
      const tol = Math.min(item.h, byTop[i - 1].h) * 0.14;
      if (item.y >= maxBottom - tol) {
        const upper = byTop.slice(0, i);
        const lower = byTop.slice(i);
        return [...sortRegion(upper), ...sortRegion(lower)];
      }
      maxBottom = Math.max(maxBottom, item.y + item.h);
    }

    // 2. Otherwise try vertical column split (e.g. tall samurai column vs 2 stacked left panels!)
    const byLeft = [...items].sort((a, b) => a.x - b.x);
    let maxRight = byLeft[0].x + byLeft[0].w;
    for (let i = 1; i < byLeft.length; i++) {
      const item = byLeft[i];
      const tol = Math.min(item.w, byLeft[i - 1].w) * 0.08;
      if (item.x >= maxRight - tol) {
        const leftGrp = byLeft.slice(0, i);
        const rightGrp = byLeft.slice(i);
        if (readingOrder === 'rtl') {
          return [...sortRegion(rightGrp), ...sortRegion(leftGrp)];
        }
        return [...sortRegion(leftGrp), ...sortRegion(rightGrp)];
      }
      maxRight = Math.max(maxRight, item.x + item.w);
    }

    // 3. Fallback: row-band tolerance clustering then RTL/LTR
    return [...items].sort((a, b) => {
      const cyA = a.y + a.h * 0.5;
      const cyB = b.y + b.h * 0.5;
      const minH = Math.min(a.h, b.h);
      if (Math.abs(cyA - cyB) < minH * 0.55) {
        return readingOrder === 'rtl' ? (b.x + b.w) - (a.x + a.w) : a.x - b.x;
      }
      return a.y - b.y;
    });
  };

  return sortRegion(panels);
}

/**
 * Computes approximate convex polygon corners for diagonal corner masking on slanted manga panels.
 */
function computeQuadPolygon(mask, labels, targetLabel, width, box) {
  const { x, y, w, h } = box;
  let tl = null, tr = null, br = null, bl = null;
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  for (let dy = 0; dy < h; dy++) {
    const row = (y + dy) * width;
    for (let dx = 0; dx < w; dx++) {
      const idx = row + x + dx;
      if (targetLabel ? labels[idx] !== targetLabel : !mask[idx]) continue;
      const sum = dx + dy;
      const diff = dx - dy;
      if (sum < minSum) { minSum = sum; tl = [x + dx, y + dy]; }
      if (sum > maxSum) { maxSum = sum; br = [x + dx, y + dy]; }
      if (diff > maxDiff) { maxDiff = diff; tr = [x + dx, y + dy]; }
      if (diff < minDiff) { minDiff = diff; bl = [x + dx, y + dy]; }
    }
  }
  if (!tl || !tr || !br || !bl) return null;
  // Return normalized relative polygon points if clearly non-rectangular
  const areaQuad = 0.5 * Math.abs(
    tl[0] * tr[1] - tr[0] * tl[1] +
    tr[0] * br[1] - br[0] * tr[1] +
    br[0] * bl[1] - bl[0] * br[1] +
    bl[0] * tl[1] - tl[0] * bl[1]
  );
  const ratio = areaQuad / Math.max(1, w * h);
  if (ratio < 0.90) {
    return [tl, tr, br, bl].map(([px, py]) => ({ x: px, y: py }));
  }
  return null;
}

/**
 * Splits a merged manga component (e.g. L-shaped or bridged by pop-out hair, sword, or speech bubble)
 * by detecting straight ink frame borders adjacent to low-coverage gutter bands and re-extracting
 * clean sub-components inside the cut regions.
 */
function splitMergedMangaComponent(image, bg, xMask, filled, labels, comp, allComps, opts) {
  const { width, height, data } = image;
  const { minDim, minArea, minGutter } = opts;

  // Check if another component sits inside this component's bounding box (strong proof of merge/L-shape)
  const hasContainedSibling = allComps.some((other) => {
    if (other.label === comp.label) return false;
    const ox0 = Math.max(comp.x, other.x);
    const oy0 = Math.max(comp.y, other.y);
    const ox1 = Math.min(comp.x + comp.w, other.x + other.w);
    const oy1 = Math.min(comp.y + comp.h, other.y + other.h);
    return ox1 > ox0 && oy1 > oy0;
  });

  const compAreaFrac = (comp.w * comp.h) / Math.max(1, width * height);
  const looksMerged = hasContainedSibling || comp.fillRatio < 0.85 || (compAreaFrac > 0.48 && allComps.length <= 2);
  if (!looksMerged) return null;

  // First try clean XY-cut on the filled component mask (fast path for un-bridged gaps)
  const xyClean = recursiveXYCut(filled, width, comp, {
    minW: minDim,
    minH: minDim,
    minGutter,
    bridgeThresh: 0.025,
  });
  if (xyClean.length > 1) {
    return xyClean.map((sb) => ({ ...sb, label: comp.label, method: 'xy-split' }));
  }

  // Second pass: search for a razor-straight ink panel border line adjacent to a mostly-empty gutter
  // (bridges caused by spiky hair / speech bubble tails / sword tips only occupy a small fraction of the gutter!)
  const borderDarkThresh = bg.isDark ? 190 : 75;
  const isBorderPx = (idx) => {
    const o = idx * 4;
    const l = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    return bg.isDark ? l > borderDarkThresh : l < borderDarkThresh;
  };

  // Helper to check a 1D scan along rows (axis='h') or cols (axis='v')
  const findBorderGutterSeam = (axis) => {
    const primaryLen = axis === 'h' ? comp.h : comp.w;
    const crossLen = axis === 'h' ? comp.w : comp.h;
    const borderFrac = new Float32Array(primaryLen);
    const fgFrac = new Float32Array(primaryLen);

    for (let p = 0; p < primaryLen; p++) {
      let bCount = 0;
      let fCount = 0;
      for (let c = 0; c < crossLen; c++) {
        const px = axis === 'h' ? comp.x + c : comp.x + p;
        const py = axis === 'h' ? comp.y + p : comp.y + c;
        const idx = py * width + px;
        if (labels[idx] === comp.label) {
          if (isBorderPx(idx)) bCount++;
          if (xMask[idx]) fCount++;
        }
      }
      borderFrac[p] = bCount / Math.max(1, crossLen);
      fgFrac[p] = fCount / Math.max(1, crossLen);
    }

    let best = null;
    for (let p = minDim; p < primaryLen - minDim; p++) {
      // Must be a strong continuous panel border line spanning >= 72% of component width/height
      if (borderFrac[p] < 0.72) continue;

      // Check immediate neighborhood (either side) for a low-coverage gutter (<= 26% foreground, i.e., >= 74% pure gutter!)
      const checkSide = (dir) => {
        const g0 = p + dir * 2;
        const g1 = p + dir * Math.min(12, Math.max(5, minGutter));
        const lo = Math.max(0, Math.min(g0, g1));
        const hi = Math.min(primaryLen - 1, Math.max(g0, g1));
        if (hi <= lo) return null;
        let sumFg = 0;
        let minFg = 1;
        let count = 0;
        for (let k = lo; k <= hi; k++) {
          sumFg += fgFrac[k];
          if (fgFrac[k] < minFg) minFg = fgFrac[k];
          count++;
        }
        const avgFg = sumFg / Math.max(1, count);
        if (minFg <= 0.28 && avgFg <= 0.34) {
          // Place cut right outside the solid border line so the bordered panel stays crisp
          // while the neighbor's pop-out hair/tip stays inside the neighbor's crop!
          return {
            pos: dir > 0 ? p + 2 : p - 2,
            score: borderFrac[p] * (1 - minFg),
            axis,
            borderPos: p,
            dir,
          };
        }
        return null;
      };

      const sAfter = checkSide(1);
      const sBefore = checkSide(-1);
      const pick = sAfter && sBefore ? (sAfter.score >= sBefore.score ? sAfter : sBefore) : (sAfter || sBefore);
      if (pick && (!best || pick.score > best.score)) {
        best = pick;
      }
    }
    return best;
  };

  const hSeam = findBorderGutterSeam('h');
  const vSeam = findBorderGutterSeam('v');
  const seam = hSeam && vSeam ? (hSeam.score >= vSeam.score ? hSeam : vSeam) : (hSeam || vSeam);

  if (seam) {
    // Re-run connected-component extraction on this component's pixels ONLY, with the seam line cleared!
    const subMask = new Uint8Array(comp.w * comp.h);
    for (let dy = 0; dy < comp.h; dy++) {
      for (let dx = 0; dx < comp.w; dx++) {
        const gIdx = (comp.y + dy) * width + (comp.x + dx);
        if (labels[gIdx] === comp.label) subMask[dy * comp.w + dx] = 1;
      }
    }
    // Zero out a crisp 3px seam barrier just outside the panel border
    const cut = seam.pos;
    if (seam.axis === 'h') {
      for (let dy = Math.max(0, cut - 1); dy <= Math.min(comp.h - 1, cut + 1); dy++) {
        for (let dx = 0; dx < comp.w; dx++) subMask[dy * comp.w + dx] = 0;
      }
    } else {
      for (let dy = 0; dy < comp.h; dy++) {
        for (let dx = Math.max(0, cut - 1); dx <= Math.min(comp.w - 1, cut + 1); dx++) {
          subMask[dy * comp.w + dx] = 0;
        }
      }
    }
    const { comps: subComps } = extractConnectedComponents(subMask, comp.w, comp.h, minArea, minDim);
    if (subComps.length >= 2) {
      // Translate sub-components back into global page coordinates
      const globalSubs = subComps.map((sc) => ({
        x: comp.x + sc.x,
        y: comp.y + sc.y,
        w: sc.w,
        h: sc.h,
        area: sc.area,
        fillRatio: sc.fillRatio,
        label: 0,
        method: 'border-split',
      }));
      return globalSubs;
    }
  }

  // Fallback: aggressive XY-cut allowing thin 5% bridges (e.g. a narrow line or speech bubble tail)
  const xyBridge = recursiveXYCut(xMask, width, comp, {
    minW: minDim,
    minH: minDim,
    minGutter: Math.max(5, minGutter),
    bridgeThresh: 0.05,
  });
  if (xyBridge.length > 1) {
    return xyBridge.map((sb) => ({ ...sb, label: comp.label, method: 'xy-bridge' }));
  }

  return null;
}

function deduplicateBoxes(boxes) {
  const kept = [];
  for (const b of boxes) {
    let isDup = false;
    for (const k of kept) {
      const ix0 = Math.max(b.x, k.x);
      const iy0 = Math.max(b.y, k.y);
      const ix1 = Math.min(b.x + b.w, k.x + k.w);
      const iy1 = Math.min(b.y + b.h, k.y + k.h);
      if (ix1 > ix0 && iy1 > iy0) {
        const inter = (ix1 - ix0) * (iy1 - iy0);
        const minA = Math.min(b.w * b.h, k.w * k.h);
        if (inter / Math.max(1, minA) > 0.85) {
          isDup = true;
          break;
        }
      }
    }
    if (!isDup) kept.push(b);
  }
  return kept;
}

export function detectMangaPanels(image, opts = {}) {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  const { width, height } = image;
  const bg = estimatePageBackground(image);

  // Threshold tuned so pale screentones remain visible against white pages while JPEG specks vanish
  const diffThresh = Math.round(36 - (options.sensitivity / 100) * 16); // ~20..36
  const { xMask } = computePageForegroundMask(image, bg, diffThresh);

  // Conservative closing radius seals tiny hairline gaps in panel borders WITHOUT fusing real gutters!
  const closeRadius = width >= 600 ? 2 : 1;
  const closed = morphClose(xMask, width, height, closeRadius);

  // Flood-fill exterior to turn every framed panel into a solid filled blob
  const filled = fillInteriorHoles(closed, width, height);

  const minArea = Math.round(width * height * 0.012); // >= 1.2% of page area
  const minDim = Math.max(24, Math.round(Math.min(width, height) * 0.065));
  const minGutter = Math.max(4, Math.round(Math.min(width, height) * 0.008));

  const { comps, labels } = extractConnectedComponents(filled, width, height, minArea, minDim);

  // Split any L-shaped or bridged multi-panel components (e.g., pop-out hair or bubble touching neighbor border!)
  let boxes = [];
  for (const c of comps) {
    const split = splitMergedMangaComponent(image, bg, xMask, filled, labels, c, comps, {
      minDim,
      minArea,
      minGutter,
    });
    if (split && split.length > 1) {
      for (const sb of split) boxes.push(sb);
    } else {
      boxes.push({ x: c.x, y: c.y, w: c.w, h: c.h, label: c.label, method: 'contour', fillRatio: c.fillRatio });
    }
  }
  boxes = deduplicateBoxes(boxes);

  // Fallback if exterior flood-fill captured the whole page as 1 open borderless component
  if (boxes.length <= 1) {
    const fallbackBoxes = recursiveXYCut(closed, width, { x: 0, y: 0, w: width, h: height }, {
      minW: minDim,
      minH: minDim,
      minGutter,
      bridgeThresh: 0.015,
    });
    if (fallbackBoxes.length >= 2) {
      boxes = fallbackBoxes.map((b) => ({ ...b, label: 0, method: 'xy-cut' }));
    }
  }

  // Remove any tiny duplicate/contained sub-boxes and apply tiny padding
  boxes = boxes.filter((b) => {
    // Reject page-edge margins/footer page numbers (very thin strips at outer edge)
    const ar = Math.max(b.w / b.h, b.h / b.w);
    if (ar > 11 && b.w * b.h < width * height * 0.04) return false;
    return true;
  });

  // Sort in true manga reading order (RTL or LTR)
  const ordered = orderMangaPanels(boxes, options.readingOrder);

  const padAnalysis = clamp(Math.round((options.paddingPx || 0) * (width / 800)), 0, 10);
  const panels = ordered.map((b, i) => {
    const x = clamp(b.x - padAnalysis, 0, width - 1);
    const y = clamp(b.y - padAnalysis, 0, height - 1);
    const r = clamp(b.x + b.w + padAnalysis, x + 1, width);
    const bt = clamp(b.y + b.h + padAnalysis, y + 1, height);
    const polygon = options.maskDiagonalCorners
      ? computeQuadPolygon(filled, labels, b.label, width, b)
      : null;

    return {
      id: `m_${i + 1}`,
      x,
      y,
      w: r - x,
      h: bt - y,
      kind: 'panel',
      cutType: polygon ? 'diagonal' : b.method,
      confidence: b.method === 'contour' ? 0.97 : 0.91,
      excluded: false,
      warning: null,
      polygon,
    };
  });

  return {
    modeUsed: 'manga',
    panels,
    gutterRuns: [],
    rowEnergy: null,
    gutterThresh: 0,
    background: bg,
    stats: {
      panelCount: panels.length,
      bubbleCount: 0,
      forcedCount: 0,
      seamCount: 0,
      noiseStd: 0,
    },
  };
}

/**
 * Main entry point: runs auto-detection or selected specialized engine and returns
 * panels scaled cleanly back to native source coordinates (origWidth x origHeight).
 */
export function detectPanels(analysisImage, opts = {}, targetWidth = null, targetHeight = null) {
  const options = { ...DEFAULT_OPTIONS, ...opts };
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  let selectedMode = options.mode;
  let autoDecision = null;
  if (selectedMode === 'auto') {
    autoDecision = detectComicLayout(analysisImage);
    selectedMode = autoDecision.kind === 'manga' ? 'manga' : 'strip';
  }

  let result;
  if (selectedMode === 'manga') {
    result = detectMangaPanels(analysisImage, options);
  } else if (selectedMode === 'safe-slice') {
    result = detectSafeSlices(analysisImage, options);
  } else {
    result = detectStripPanels(analysisImage, options);
  }

  // Scale normalized analysis coordinates back to full original resolution
  const dstW = targetWidth || analysisImage.width;
  const dstH = targetHeight || analysisImage.height;
  const sx = dstW / analysisImage.width;
  const sy = dstH / analysisImage.height;

  const scaledPanels = result.panels.map((p) => {
    const x = clamp(Math.round(p.x * sx), 0, Math.max(0, dstW - 1));
    const y = clamp(Math.round(p.y * sy), 0, Math.max(0, dstH - 1));
    const r = clamp(Math.round((p.x + p.w) * sx), x + 1, dstW);
    const b = clamp(Math.round((p.y + p.h) * sy), y + 1, dstH);
    return {
      ...p,
      x,
      y,
      w: r - x,
      h: b - y,
      polygon: p.polygon
        ? p.polygon.map((pt) => ({
            x: clamp(Math.round(pt.x * sx), 0, dstW),
            y: clamp(Math.round(pt.y * sy), 0, dstH),
          }))
        : null,
    };
  });

  const elapsedMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));

  return {
    ...result,
    modeUsed: selectedMode,
    autoDecision,
    width: dstW,
    height: dstH,
    analysisWidth: analysisImage.width,
    analysisHeight: analysisImage.height,
    panels: scaledPanels,
    elapsedMs,
  };
}
