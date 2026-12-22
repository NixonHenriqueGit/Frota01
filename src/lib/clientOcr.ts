import { createWorker, PSM } from 'tesseract.js';
import type { Worker } from 'tesseract.js';
import type { OcrConfidence, OcrReading } from '../types.ts';

let workerPromise: Promise<Worker> | null = null;
let recognizeQueue: Promise<void> = Promise.resolve();

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      logger: () => {
        // Keep console clean in production
      },
    }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível abrir a imagem para leitura.'));
    img.src = dataUrl;
  });
}

function createBaseCanvas(img: HTMLImageElement, targetWidth: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
} {
  const natW = img.naturalWidth || 800;
  const natH = img.naturalHeight || 500;
  const scale = targetWidth / natW;
  const width = Math.max(240, Math.round(natW * scale));
  const height = Math.max(150, Math.round(natH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas indisponível neste navegador.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  return { canvas, ctx, width, height };
}

function percentileFromHistogram(hist: Int32Array, total: number, fraction: number): number {
  const target = Math.floor(total * fraction);
  let acc = 0;
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return 255;
}

function computeChannelBounds(
  values: Uint8Array,
  lowFraction = 0.02,
  highFraction = 0.96
): { low: number; high: number; median: number } {
  const hist = new Int32Array(256);
  for (let i = 0; i < values.length; i += 1) {
    hist[values[i]] += 1;
  }
  const total = values.length;
  const low = percentileFromHistogram(hist, total, lowFraction);
  const high = percentileFromHistogram(hist, total, highFraction);
  const median = percentileFromHistogram(hist, total, 0.5);
  return { low, high: high <= low ? Math.min(255, low + 1) : high, median };
}

function estimateBackgroundRgb(data: Uint8ClampedArray): {
  r: number;
  g: number;
  b: number;
  medianLum: number;
} {
  const hr = new Int32Array(256);
  const hg = new Int32Array(256);
  const hb = new Int32Array(256);
  const hl = new Int32Array(256);
  let total = 0;

  // Stride across pixels for speed while getting an accurate global background color
  for (let i = 0; i < data.length; i += 16) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    hr[r] += 1;
    hg[g] += 1;
    hb[b] += 1;
    hl[lum] += 1;
    total += 1;
  }

  return {
    r: percentileFromHistogram(hr, total, 0.5),
    g: percentileFromHistogram(hg, total, 0.5),
    b: percentileFromHistogram(hb, total, 0.5),
    medianLum: percentileFromHistogram(hl, total, 0.5),
  };
}

function renderNormalizedCanvas(
  values: Uint8Array,
  width: number,
  height: number,
  invert: boolean,
  lowFraction = 0.02,
  highFraction = 0.96
): HTMLCanvasElement {
  const { low, high } = computeChannelBounds(values, lowFraction, highFraction);
  const range = Math.max(1, high - low);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(width, height);
  const out = outImg.data;

  for (let p = 0, i = 0; p < values.length; p += 1, i += 4) {
    const norm = Math.max(0, Math.min(255, ((values[p] - low) / range) * 255));
    const v = invert ? Math.round(255 - norm) : Math.round(norm);
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

/**
 * Color-agnostic RGB distance from the dominant background color.
 * Works identically for red, blue, cyan, green, amber, yellow, white, or black digits
 * on any contrasting background (LCD, LED, or mechanical counter).
 */
function buildColorDistanceCanvas(
  srcData: ImageData,
  bg: { r: number; g: number; b: number }
): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const distValues = new Uint8Array(width * height);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const dr = data[i] - bg.r;
    const dg = data[i + 1] - bg.g;
    const db = data[i + 2] - bg.b;
    // Weighted perceptual distance scaled to 0..255
    const dist = Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
    distValues[p] = Math.max(0, Math.min(255, Math.round(dist * 1.4)));
  }

  // Invert so high distance (digits of ANY color) renders dark on white background
  return renderNormalizedCanvas(distValues, width, height, true, 0.08, 0.985);
}

/**
 * Max-RGB brightness channel keeps pure red, pure green, pure blue, cyan, yellow,
 * amber, and white LEDs equally bright without favoring or cancelling any hue.
 */
function buildMaxRgbCanvas(srcData: ImageData, invert: boolean): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const vals = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    vals[p] = Math.max(data[i], data[i + 1], data[i + 2]);
  }
  return renderNormalizedCanvas(vals, width, height, invert, 0.02, 0.97);
}

function buildGrayCanvas(srcData: ImageData, invert: boolean): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const vals = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    vals[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }
  return renderNormalizedCanvas(vals, width, height, invert, 0.02, 0.96);
}

/**
 * Builds a high-contrast black-on-white binary mask from the color-agnostic distance
 * map (great for scattered multi-element truck LCD panels like clocks + temp + ODO).
 */
function buildColorDistanceBinaryCanvas(
  srcData: ImageData,
  bg: { r: number; g: number; b: number }
): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const distValues = new Uint8Array(width * height);
  const hist = new Int32Array(256);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const dr = data[i] - bg.r;
    const dg = data[i + 1] - bg.g;
    const db = data[i + 2] - bg.b;
    const dist = Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db);
    const v = Math.max(0, Math.min(255, Math.round(dist * 1.4)));
    distValues[p] = v;
    hist[v] += 1;
  }

  // Otsu threshold on distance map separates foreground digits of ANY color from background
  const total = width * height;
  let sumAll = 0;
  for (let i = 0; i < 256; i += 1) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let varMax = 0;
  let threshold = 110;
  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const vb = wB * wF * (mB - mF) * (mB - mF);
    if (vb > varMax) {
      varMax = vb;
      threshold = t;
    }
  }

  const mask = new Uint8Array(total);
  for (let p = 0; p < total; p += 1) {
    mask[p] = distValues[p] >= threshold ? 1 : 0;
  }

  // Light 1px dilation bridges tiny 7-segment hairline gaps across LED/LCD panels
  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(width, height);
  const out = outImg.data;

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let on = 0;
      for (let yy = y0; yy <= y1 && !on; yy += 1) {
        const row = yy * width;
        for (let xx = x0; xx <= x1; xx += 1) {
          if (mask[row + xx] === 1) {
            on = 1;
            break;
          }
        }
      }
      const idx = (y * width + x) * 4;
      const v = on === 1 ? 0 : 255;
      out[idx] = v;
      out[idx + 1] = v;
      out[idx + 2] = v;
      out[idx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

/**
 * Picks the single RGB channel with the strongest contrast (max variance / spread)
 * to sharply isolate saturated digits (pure red, blue, green, amber, cyan) from glow halos.
 */
function buildStrongestContrastChannelCanvas(
  srcData: ImageData,
  invert: boolean
): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const rVals = new Uint8Array(width * height);
  const gVals = new Uint8Array(width * height);
  const bVals = new Uint8Array(width * height);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    rVals[p] = data[i];
    gVals[p] = data[i + 1];
    bVals[p] = data[i + 2];
  }

  const spread = (arr: Uint8Array) => {
    const { low, high } = computeChannelBounds(arr, 0.05, 0.98);
    return high - low;
  };

  // Pick the middle-to-highest contrast channel (avoids blown-out blooming primary color)
  const candidates = [
    { arr: rVals, s: spread(rVals) },
    { arr: gVals, s: spread(gVals) },
    { arr: bVals, s: spread(bVals) },
  ].sort((a, b) => b.s - a.s);

  // If one dominant LED channel has blooming glow (e.g. red halo), the second strongest
  // channel keeps only the crisp hot white/bright digit core!
  const chosen = candidates[0].s > candidates[1].s * 1.4 ? candidates[1].arr : candidates[0].arr;
  return renderNormalizedCanvas(chosen, width, height, invert, 0.02, 0.96);
}

function rotateCanvas(src: HTMLCanvasElement, angleDeg: number): HTMLCanvasElement {
  if (angleDeg === 0) return src;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const dstW = Math.ceil(src.width * cos + src.height * sin);
  const dstH = Math.ceil(src.width * sin + src.height * cos);

  const dst = document.createElement('canvas');
  dst.width = dstW;
  dst.height = dstH;
  const ctx = dst.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dstW, dstH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(dstW / 2, dstH / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return dst;
}

interface OcrPass {
  label: string;
  canvas: HTMLCanvasElement;
  psm: PSM;
}

function buildAdaptivePasses(img: HTMLImageElement, kind: 'odometer' | 'liters'): OcrPass[] {
  const baseSmall = createBaseCanvas(img, kind === 'odometer' ? 680 : 760);
  const dataSmall = baseSmall.ctx.getImageData(0, 0, baseSmall.width, baseSmall.height);
  const bgSmall = estimateBackgroundRgb(dataSmall.data);
  const isDarkBg = bgSmall.medianLum < 135;

  const baseLarge = createBaseCanvas(img, 960);
  const dataLarge = baseLarge.ctx.getImageData(0, 0, baseLarge.width, baseLarge.height);
  const bgLarge = estimateBackgroundRgb(dataLarge.data);

  const colorDistSmall = buildColorDistanceCanvas(dataSmall, bgSmall);
  const colorDistBinaryLarge = buildColorDistanceBinaryCanvas(dataLarge, bgLarge);
  const maxRgbSmall = buildMaxRgbCanvas(dataSmall, isDarkBg);
  const graySmall = buildGrayCanvas(dataSmall, isDarkBg);
  const bestChSmall = buildStrongestContrastChannelCanvas(dataSmall, isDarkBg);
  const grayLargeNormal = buildGrayCanvas(dataLarge, false);

  if (isDarkBg) {
    // Dark background: works for RED, BLUE, CYAN, GREEN, AMBER, YELLOW, and WHITE LEDs/LCDs
    return [
      { label: 'color-dist-0', canvas: colorDistSmall, psm: PSM.SINGLE_BLOCK },
      { label: 'gray-inv-0', canvas: graySmall, psm: PSM.SINGLE_BLOCK },
      { label: 'max-rgb-inv-0', canvas: maxRgbSmall, psm: PSM.SINGLE_BLOCK },
      { label: 'best-ch-inv-0', canvas: bestChSmall, psm: PSM.SINGLE_BLOCK },
      { label: 'best-ch-p9', canvas: rotateCanvas(bestChSmall, 9), psm: PSM.SINGLE_BLOCK },
      { label: 'gray-inv-p9', canvas: rotateCanvas(graySmall, 9), psm: PSM.SINGLE_BLOCK },
      { label: 'color-dist-m9', canvas: rotateCanvas(colorDistSmall, -9), psm: PSM.SINGLE_BLOCK },
      { label: 'color-dist-bin-sparse', canvas: colorDistBinaryLarge, psm: PSM.SPARSE_TEXT },
    ];
  }

  // Light background: works for BLACK, DARK GRAY, BLUE, RED, or GREEN digits on light LCD/drums
  return [
    { label: 'gray-normal-sparse', canvas: grayLargeNormal, psm: PSM.SPARSE_TEXT },
    { label: 'color-dist-0', canvas: colorDistSmall, psm: PSM.SINGLE_BLOCK },
    { label: 'max-rgb-norm-0', canvas: maxRgbSmall, psm: PSM.SINGLE_BLOCK },
    { label: 'gray-norm-p9', canvas: rotateCanvas(graySmall, 9), psm: PSM.SINGLE_BLOCK },
    { label: 'gray-norm-m9', canvas: rotateCanvas(graySmall, -9), psm: PSM.SINGLE_BLOCK },
    { label: 'color-dist-bin-sparse', canvas: colorDistBinaryLarge, psm: PSM.SPARSE_TEXT },
  ];
}

interface CandidateMatch {
  value: number;
  rawText: string;
  score: number;
  ocrConf: number;
}

function cleanNumericToken(raw: string): string {
  return raw
    .replace(/[OoQq]/g, '0')
    .replace(/[IiLl]/g, '1')
    .replace(/\|/g, ' ')
    .replace(/[Ss]/g, '5')
    .replace(/[Bb]/g, '8')
    .trim();
}

function extractOdometerCandidates(
  rawText: string,
  ocrConfidence: number
): CandidateMatch[] {
  const results: CandidateMatch[] = [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];

    if (/\b\d{1,2}:\d{2}\b/.test(rawLine) || /°/.test(rawLine)) continue;

    const isExplicitTripLine = /\b(trip|t1|t2|ti)\b/i.test(rawLine);
    const hasKmLabel = /km|odo/i.test(rawLine);
    const stripped = rawLine
      .replace(/km|odo|trip|t1|t2/gi, ' ')
      .replace(/^[^0-9OB]+/i, ' ')
      .replace(/\|/g, ' ');

    const tokenMatches = Array.from(stripped.matchAll(/[0-9OBISl.,]{3,12}/g));
    if (tokenMatches.length === 0) continue;

    for (let tIdx = 0; tIdx < tokenMatches.length; tIdx += 1) {
      const m = tokenMatches[tIdx];
      const rawToken = m[0];
      const afterToken = stripped.slice((m.index ?? 0) + rawToken.length, (m.index ?? 0) + rawToken.length + 3);
      const hasTrailingTripMarker =
        /^\s*[aAbB]\b/.test(afterToken) || /[.,]\d[bB]$/.test(rawToken);

      const cleaned = cleanNumericToken(rawToken).replace(/\s+/g, '');
      if (!/\d{3,}/.test(cleaned)) continue;

      let intPart = cleaned;
      let hasDecimal = false;
      const decMatch = /^(\d{3,7})[.,](\d{1,2})$/.exec(cleaned);
      if (decMatch) {
        intPart = decMatch[1];
        hasDecimal = true;
      } else {
        intPart = cleaned.replace(/[.,]/g, '');
      }

      if (!/^\d{4,7}$/.test(intPart)) continue;
      const value = Number.parseInt(intPart, 10);
      if (!Number.isFinite(value) || value < 500 || value > 9_999_999) continue;

      const isTripToken = isExplicitTripLine || hasTrailingTripMarker;

      let score = 0;
      score += intPart.length * 16;
      if (hasKmLabel) score += 40;
      if (tIdx === 0) score += 12;
      if (idx === 0) score += 14;
      if (!isTripToken) score += 18;
      else score -= 60;
      if (hasDecimal && intPart.length <= 4) score -= 24;
      if (intPart.startsWith('0') && intPart.length === 4) score -= 50;
      score += Math.round(Math.max(0, ocrConfidence) * 0.25);

      results.push({
        value,
        rawText: cleaned.slice(0, 32),
        score,
        ocrConf: ocrConfidence,
      });
    }
  }

  return results;
}

function extractLitersCandidates(
  rawText: string,
  ocrConfidence: number
): CandidateMatch[] {
  const results: CandidateMatch[] = [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const rawLine of lines) {
    if (/r\$|preco|preço|total\s*a\s*pagar|valor/i.test(rawLine)) continue;
    const hasLitersLabel = /\b(l|lt|litros?|vol|volume)\b/i.test(rawLine);
    const cleaned = cleanNumericToken(rawLine.replace(/[a-zA-Z$]+/g, ' '));
    const matches = cleaned.match(/\d{1,4}(?:[.,]\d{1,2})?/g);
    if (!matches) continue;

    for (const token of matches) {
      let norm = token.trim();
      if (norm.includes(',') && norm.includes('.')) {
        norm = norm.replace(/\./g, '').replace(',', '.');
      } else if (norm.includes(',')) {
        norm = norm.replace(',', '.');
      }
      const value = Number(norm);
      if (!Number.isFinite(value) || value <= 0 || value > 5000) continue;

      const hasDecimal = token.includes(',') || token.includes('.');
      let score = 0;
      if (hasDecimal) score += 32;
      if (hasLitersLabel) score += 28;
      if (value >= 5 && value <= 1500) score += 16;
      score += Math.round(Math.max(0, ocrConfidence) * 0.35);

      results.push({
        value: Number(value.toFixed(2)),
        rawText: token.slice(0, 24),
        score,
        ocrConf: ocrConfidence,
      });
    }
  }

  return results;
}

interface ValueBucket {
  value: number;
  count: number;
  bestScore: number;
  maxConf: number;
  bestRaw: string;
}

function pickBestConsensus(
  buckets: Map<number, ValueBucket>,
  kind: 'odometer' | 'liters'
): { bucket: ValueBucket; confidence: OcrConfidence } | null {
  let winner: ValueBucket | null = null;
  let winnerRank = -Infinity;

  for (const bucket of buckets.values()) {
    const consensusBonus = bucket.count >= 2 ? (bucket.count - 1) * 75 : 0;
    const rank = bucket.bestScore + consensusBonus;
    if (rank > winnerRank) {
      winnerRank = rank;
      winner = bucket;
    }
  }

  if (!winner) return null;

  if (kind === 'odometer') {
    const isReliable =
      winner.count >= 2 ||
      winner.bestScore >= 110 ||
      (winner.bestScore >= 85 && winner.maxConf >= 40);
    if (!isReliable) return null;
    const confidence: OcrConfidence =
      winner.count >= 3 || (winner.count >= 2 && winner.bestScore >= 95)
        ? 'high'
        : winner.count >= 2 || winner.bestScore >= 110
          ? 'medium'
          : 'low';
    return { bucket: winner, confidence };
  }

  const isReliableLiters =
    winner.count >= 2 ||
    (winner.bestScore >= 65 && winner.maxConf >= 45);
  if (!isReliableLiters) return null;
  const confidence: OcrConfidence =
    winner.count >= 3 || (winner.count >= 2 && winner.maxConf >= 50)
      ? 'high'
      : winner.count >= 2
        ? 'medium'
        : 'low';
  return { bucket: winner, confidence };
}

async function runClientOcrInternal(
  imageDataUrl: string,
  kind: 'odometer' | 'liters'
): Promise<OcrReading> {
  const img = await loadImageElement(imageDataUrl);
  const passes = buildAdaptivePasses(img, kind);
  const worker = await getOcrWorker();

  const buckets = new Map<number, ValueBucket>();

  for (const pass of passes) {
    await worker.setParameters({
      tessedit_pageseg_mode: pass.psm,
      tessedit_char_whitelist:
        kind === 'odometer' ? '0123456789.,kmKMAB ' : '0123456789.,L ',
    });

    const result = await worker.recognize(pass.canvas);
    const text = result.data.text || '';
    const ocrConf = Number.isFinite(result.data.confidence) ? result.data.confidence : 0;

    const candidates =
      kind === 'odometer'
        ? extractOdometerCandidates(text, ocrConf)
        : extractLitersCandidates(text, ocrConf);

    const seenInPass = new Set<number>();
    for (const c of candidates) {
      if (seenInPass.has(c.value)) continue;
      seenInPass.add(c.value);

      const existing = buckets.get(c.value);
      if (existing) {
        existing.count += 1;
        if (c.score > existing.bestScore) {
          existing.bestScore = c.score;
          existing.bestRaw = c.rawText;
        }
        if (c.ocrConf > existing.maxConf) {
          existing.maxConf = c.ocrConf;
        }
      } else {
        buckets.set(c.value, {
          value: c.value,
          count: 1,
          bestScore: c.score,
          maxConf: c.ocrConf,
          bestRaw: c.rawText,
        });
      }
    }

    const top = Array.from(buckets.values()).sort(
      (a, b) => b.count - a.count || b.bestScore - a.bestScore
    )[0];
    if (top && top.count >= 2 && top.bestScore >= (kind === 'odometer' ? 80 : 48)) {
      break;
    }
  }

  const best = pickBestConsensus(buckets, kind);
  if (!best) {
    return {
      detectedValue: null,
      rawText: '',
      confidence: 'low',
      notes: 'Confira o valor digitado olhando a foto acima.',
    };
  }

  return {
    detectedValue: best.bucket.value,
    rawText: best.bucket.bestRaw,
    confidence: best.confidence,
    notes:
      best.confidence === 'high'
        ? 'Leitura automática realizada no aparelho.'
        : 'Leitura realizada — confira se os dígitos batem com a foto.',
  };
}

export function analyzePhotoInBrowser(
  imageDataUrl: string,
  kind: 'odometer' | 'liters'
): Promise<OcrReading> {
  const task = recognizeQueue.then(() => runClientOcrInternal(imageDataUrl, kind));
  recognizeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}
