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

function computeMeanLuminance(data: Uint8ClampedArray): number {
  let sum = 0;
  const step = 16; // sample every 4th pixel for speed
  let count = 0;
  for (let i = 0; i < data.length; i += step) {
    sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    count += 1;
  }
  return count > 0 ? sum / count : 128;
}

function otsuThreshold(hist: Int32Array, total: number): number {
  let sumAll = 0;
  for (let i = 0; i < 256; i += 1) {
    sumAll += i * hist[i];
  }
  let sumB = 0;
  let wB = 0;
  let varMax = 0;
  let threshold = 128;

  for (let t = 0; t < 256; t += 1) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const varBetween = wB * wF * (mB - mF) * (mB - mF);
    if (varBetween > varMax) {
      varMax = varBetween;
      threshold = t;
    }
  }
  return threshold;
}

/**
 * Dilates foreground (1) pixels on a binary mask using a 3x3 cross/box kernel
 * to bridge tiny dark gaps inside 7-segment LED/LCD digits so Tesseract reads them solidly.
 */
function dilateBinary(src: Uint8Array, width: number, height: number, radius = 1): Uint8Array {
  const dst = new Uint8Array(src.length);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      let found = 0;
      for (let yy = y0; yy <= y1 && !found; yy += 1) {
        const row = yy * width;
        for (let xx = x0; xx <= x1; xx += 1) {
          if (src[row + xx] === 1) {
            found = 1;
            break;
          }
        }
      }
      dst[y * width + x] = found;
    }
  }
  return dst;
}

interface PreprocessCandidate {
  label: string;
  canvas: HTMLCanvasElement;
  psm: PSM;
}

function createScaledBaseCanvas(img: HTMLImageElement, targetWidth = 1080): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
} {
  const scale = img.naturalWidth > 0 ? Math.min(1.6, Math.max(0.6, targetWidth / img.naturalWidth)) : 1;
  const width = Math.max(320, Math.round(img.naturalWidth * scale));
  const height = Math.max(200, Math.round(img.naturalHeight * scale));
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

function buildBrightLedInvertedBinary(
  srcData: ImageData,
  mode: 'channel-max' | 'red-boost'
): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const gray = new Uint8Array(width * height);
  const hist = new Int32Array(256);

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const val =
      mode === 'red-boost'
        ? Math.min(255, Math.round(r * 0.92 + g * 0.18 - b * 0.25))
        : Math.max(r, g, Math.round(0.65 * r + 0.35 * g + 0.15 * b));
    const clamped = Math.max(0, Math.min(255, val));
    gray[p] = clamped;
    hist[clamped] += 1;
  }

  // Push threshold slightly above Otsu so blue glare/bloom drops out while LED strokes survive
  const threshold = Math.min(235, Math.max(95, otsuThreshold(hist, width * height) + 18));
  const rawMask = new Uint8Array(width * height);
  for (let p = 0; p < gray.length; p += 1) {
    rawMask[p] = gray[p] >= threshold ? 1 : 0;
  }

  // Bridge hairline segment gaps inside 7-segment LED digits
  const bridged = dilateBinary(rawMask, width, height, 1);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(width, height);
  const out = outImg.data;
  for (let p = 0, i = 0; p < bridged.length; p += 1, i += 4) {
    // Invert: black digits on pure white background for Tesseract
    const v = bridged[p] === 1 ? 0 : 255;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

function buildContrastGrayscale(srcData: ImageData, invert: boolean): HTMLCanvasElement {
  const { width, height, data } = srcData;
  const gray = new Uint8Array(width * height);
  let minV = 255;
  let maxV = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
    const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    gray[p] = lum;
    if (lum < minV) minV = lum;
    if (lum > maxV) maxV = lum;
  }

  const range = Math.max(1, maxV - minV);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d')!;
  const outImg = outCtx.createImageData(width, height);
  const out = outImg.data;
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    let norm = ((gray[p] - minV) / range) * 255;
    norm = Math.max(0, Math.min(255, norm));
    const v = invert ? Math.round(255 - norm) : Math.round(norm);
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

function buildCandidates(img: HTMLImageElement): PreprocessCandidate[] {
  const { ctx, width, height } = createScaledBaseCanvas(img, 1080);
  const srcData = ctx.getImageData(0, 0, width, height);
  const meanLum = computeMeanLuminance(srcData.data);
  const isDarkDisplay = meanLum < 145;

  const redLedBinary = buildBrightLedInvertedBinary(srcData, 'red-boost');
  const maxLedBinary = buildBrightLedInvertedBinary(srcData, 'channel-max');
  const grayInv = buildContrastGrayscale(srcData, true);
  const grayNormal = buildContrastGrayscale(srcData, false);

  if (isDarkDisplay) {
    return [
      { label: 'red-led-binary', canvas: redLedBinary, psm: PSM.SPARSE_TEXT },
      { label: 'max-led-binary', canvas: maxLedBinary, psm: PSM.SPARSE_TEXT },
      { label: 'gray-inv', canvas: grayInv, psm: PSM.SPARSE_TEXT },
      { label: 'gray-normal', canvas: grayNormal, psm: PSM.SINGLE_BLOCK },
    ];
  }

  return [
    { label: 'gray-normal', canvas: grayNormal, psm: PSM.SPARSE_TEXT },
    { label: 'max-led-binary', canvas: maxLedBinary, psm: PSM.SPARSE_TEXT },
    { label: 'gray-inv', canvas: grayInv, psm: PSM.SPARSE_TEXT },
  ];
}

interface CandidateMatch {
  value: number;
  rawText: string;
  score: number;
}

function cleanNumericLine(line: string): string {
  return line
    .replace(/[OoQq]/g, '0')
    .replace(/[IiLl]/g, '1')
    .replace(/\|/g, ' ')
    .replace(/[Ss]/g, '5')
    .replace(/[Bb]/g, '8')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractOdometerCandidate(rawText: string, ocrConfidence: number): CandidateMatch | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let best: CandidateMatch | null = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    const lower = rawLine.toLowerCase();

    // Skip clock times or temperatures
    if (/\b\d{1,2}:\d{2}\b/.test(rawLine) || /°/.test(rawLine)) continue;

    // Penalize trip meters (e.g., "TRIP A", "T1", "2855.2 A", "2855.2A")
    const isTripLine =
      /\b(trip|t1|t2|ti)\b/i.test(rawLine) ||
      /\d[.,]\d\s*[abAB]\b/.test(rawLine) ||
      /\d\s+[aAbB]$/.test(rawLine);

    const hasKmLabel = /km|odo/i.test(lower);
    const cleaned = cleanNumericLine(
      rawLine.replace(/km|odo|trip|t1|t2/gi, ' ')
    );

    const matches = cleaned.match(/\d[\d.,\s]{2,11}\d|\d{3,7}/g);
    if (!matches) continue;

    for (const token of matches) {
      const compact = token.replace(/\s+/g, '');
      // Ignore clearly decimal trip readings like 2855.2 when better integer lines exist,
      // but handle total odometers showing tenths like 707827,2 km -> 707827
      let intPart = compact;
      let hasDecimal = false;
      const decMatch = /^(\d{2,7})[.,](\d{1,2})$/.exec(compact);
      if (decMatch) {
        intPart = decMatch[1];
        hasDecimal = true;
      } else {
        intPart = compact.replace(/[.,]/g, '');
      }

      if (!/^\d{3,7}$/.test(intPart)) continue;
      const value = Number.parseInt(intPart, 10);
      if (!Number.isFinite(value) || value < 100 || value > 9_999_999) continue;

      let score = 0;
      score += intPart.length * 14; // Prefer full odometer (5-6 digits) over short numbers
      if (hasKmLabel) score += 45;
      if (idx === 0) score += 16; // Total odometer is usually the top/primary line
      if (!isTripLine) score += 20;
      else score -= 60;
      if (hasDecimal && intPart.length <= 4) score -= 28; // e.g., 2855.2 trip meter
      score += Math.round(ocrConfidence * 0.35);

      if (!best || score > best.score) {
        best = {
          value,
          rawText: rawLine.slice(0, 40),
          score,
        };
      }
    }
  }

  return best;
}

function extractLitersCandidate(rawText: string, ocrConfidence: number): CandidateMatch | null {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let best: CandidateMatch | null = null;

  for (const rawLine of lines) {
    // Skip money/price lines
    if (/r\$|preco|preço|total\s*a\s*pagar|valor/i.test(rawLine)) continue;

    const hasLitersLabel = /\b(l|lt|litros?|vol|volume)\b/i.test(rawLine);
    const cleaned = cleanNumericLine(rawLine.replace(/[a-zA-Z$]+/g, ' '));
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
      if (hasDecimal) score += 28;
      if (hasLitersLabel) score += 35;
      if (value >= 5 && value <= 1500) score += 18;
      score += Math.round(ocrConfidence * 0.35);

      if (!best || score > best.score) {
        best = {
          value: Number(value.toFixed(2)),
          rawText: token.slice(0, 24),
          score,
        };
      }
    }
  }

  return best;
}

function mapConfidence(score: number, rawConf: number): OcrConfidence {
  if (rawConf >= 72 || score >= 120) return 'high';
  if (rawConf >= 48 || score >= 85) return 'medium';
  return 'low';
}

async function runClientOcrInternal(
  imageDataUrl: string,
  kind: 'odometer' | 'liters'
): Promise<OcrReading> {
  const img = await loadImageElement(imageDataUrl);
  const candidates = buildCandidates(img);
  const worker = await getOcrWorker();

  let bestMatch: (CandidateMatch & { ocrConf: number }) | null = null;

  for (const candidate of candidates) {
    await worker.setParameters({
      tessedit_pageseg_mode: candidate.psm,
      tessedit_char_whitelist:
        kind === 'odometer'
          ? '0123456789.,kmKMABTtripODO: '
          : '0123456789.,lL ',
    });

    const result = await worker.recognize(candidate.canvas);
    const text = result.data.text || '';
    const ocrConf = Number.isFinite(result.data.confidence) ? result.data.confidence : 0;

    const match =
      kind === 'odometer'
        ? extractOdometerCandidate(text, ocrConf)
        : extractLitersCandidate(text, ocrConf);

    if (match && (!bestMatch || match.score > bestMatch.score)) {
      bestMatch = { ...match, ocrConf };
    }

    // Early exit when we already got a strong confident reading
    if (bestMatch && bestMatch.score >= 125 && bestMatch.ocrConf >= 65) {
      break;
    }
  }

  if (!bestMatch) {
    return {
      detectedValue: null,
      rawText: '',
      confidence: 'low',
      notes: 'Confira o valor digitado olhando a foto acima.',
    };
  }

  const confidence = mapConfidence(bestMatch.score, bestMatch.ocrConf);
  return {
    detectedValue: bestMatch.value,
    rawText: bestMatch.rawText,
    confidence,
    notes:
      confidence === 'high'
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
