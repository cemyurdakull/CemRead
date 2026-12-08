import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as mupdf from 'mupdf';
import { createWorker } from 'tesseract.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

let workerPromise = null;
let ocrQueue = Promise.resolve();

function resolveTessdataDir() {
  // 1. Packaged Electron extraResources
  if (process.resourcesPath) {
    const resTess = path.join(process.resourcesPath, 'tessdata');
    if (fs.existsSync(path.join(resTess, 'tur.traineddata.gz'))) return resTess;
  }
  // 2. Project / Docker assets/tessdata
  const devTess = path.resolve(__dirname, '..', '..', 'assets', 'tessdata');
  if (fs.existsSync(path.join(devTess, 'tur.traineddata.gz'))) return devTess;
  return null;
}

function resolveNodeWorkerPath() {
  try {
    const rawPath = require.resolve('tesseract.js/src/worker-script/node/index.js');
    // Node worker_threads cannot execute a script inside Electron's app.asar archive;
    // redirect to app.asar.unpacked where electron-builder unpacks tesseract.js.
    return rawPath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  } catch {
    return undefined;
  }
}

async function getOcrWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const localLangDir = resolveTessdataDir();
      const workerPath = resolveNodeWorkerPath();
      const opts = {
        ...(workerPath ? { workerPath } : {}),
        ...(localLangDir ? { langPath: localLangDir, gzip: true, cacheMethod: 'none' } : {}),
      };
      return createWorker(['tur', 'eng'], 1, opts);
    })().catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export async function terminateOcrWorker() {
  if (!workerPromise) return;
  const p = workerPromise;
  workerPromise = null;
  try {
    const w = await p;
    await w.terminate();
  } catch {}
}

/**
 * Renders a PDF page at 2x resolution via MuPDF and extracts normalized [0..1]
 * word-by-word bounding boxes + line groupings using offline Turkish+English Tesseract WASM.
 * Serialized through an internal queue so scrolling past multiple pages never spawns N workers.
 */
export function recognizePdfPageWords(pdfBytes, pageIndex) {
  const job = ocrQueue.then(async () => {
    const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
    const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
    const pageCount = doc.countPages();
    if (pageIndex < 0 || pageIndex >= pageCount) return { words: [], lines: [] };

    const page = doc.loadPage(pageIndex);
    // 2x scale (~144 DPI) gives fast (~600-850ms) and crisp Turkish diacritic accuracy
    const pix = page.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
    const imgW = Math.max(1, pix.getWidth());
    const imgH = Math.max(1, pix.getHeight());
    const pngBuf = Buffer.from(pix.asPNG());

    const worker = await getOcrWorker();
    const ret = await worker.recognize(pngBuf, {}, { blocks: true });

    const words = [];
    const lines = [];
    let lineIdx = 0;

    for (const block of ret.data?.blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const lineWords = [];
          for (const w of line.words || []) {
            const text = String(w.text || '').trim();
            if (!text || !w.bbox) continue;
            const { x0, y0, x1, y1 } = w.bbox;
            if (x1 <= x0 || y1 <= y0) continue;
            const item = {
              text,
              x: Math.max(0, Math.min(1, x0 / imgW)),
              y: Math.max(0, Math.min(1, y0 / imgH)),
              w: Math.max(0.002, Math.min(1, (x1 - x0) / imgW)),
              h: Math.max(0.004, Math.min(1, (y1 - y0) / imgH)),
              lineIndex: lineIdx,
            };
            words.push(item);
            lineWords.push(text);
          }
          if (lineWords.length > 0) {
            const ly = line.bbox ? line.bbox.y0 / imgH : 0;
            lines.push({ y: ly, text: lineWords.join(' ') });
            lineIdx++;
          }
        }
      }
    }

    return { words, lines };
  });

  // Keep queue alive even if one page fails
  ocrQueue = job.catch(() => {});
  return job;
}
