import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  loadPdfAndAnnotations,
  embedAnnotationsIntoPdf,
  preparePrintPdf,
  writeFileAtomic,
} from '../main/pdfEngine.mjs';
import {
  loadEpubAndAnnotations,
  embedAnnotationsIntoEpub,
  exportEpubAsAnnotatedPdf,
} from '../main/epubEngine.mjs';
import {
  loadMarkdownAndAnnotations,
  embedAnnotationsIntoMarkdown,
  exportMarkdownAsAnnotatedPdf,
} from '../main/markdownEngine.mjs';
import {
  loadVocabulary,
  upsertVocabularyEntry,
  deleteVocabularyEntry,
  defineWordSmart,
  runAiTask,
  listOllamaModels,
} from '../main/aiAndDictService.mjs';
import { recognizePdfPageWords } from '../main/ocrService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

const PORT = Number(process.env.PORT || 3847);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.CEMREAD_DATA_DIR || process.env.KENARPDF_DATA_DIR || path.join(ROOT_DIR, 'data'));
const CONFIG_PATH = path.resolve(process.env.CEMREAD_CONFIG_PATH || process.env.KENARPDF_CONFIG_PATH || path.join(DATA_DIR, 'config.json'));
const VOCAB_PATH = path.join(path.dirname(CONFIG_PATH), 'vocabulary.json');
const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, 'config.default.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });

// Keep in-memory session buffers for uploaded or server-opened PDFs
const sessions = new Map(); // sessionKey -> { filePath (optional disk path), fileName, bytes }

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.bcmap': 'application/octet-stream',
};

function readDefaultConfig() {
  return JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, 'utf8'));
}

function loadConfig() {
  const defaults = readDefaultConfig();
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaults, null, 2), 'utf8');
      return defaults;
    }
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      ...defaults,
      ...parsed,
      shortcuts: Array.isArray(parsed.shortcuts) && parsed.shortcuts.length > 0
        ? parsed.shortcuts
        : defaults.shortcuts,
      recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles : [],
    };
  } catch {
    return defaults;
  }
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  return cfg;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBodyBuffer(req, limitBytes = 250 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Dosya boyutu sınırı aşıldı.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function safeResolveInDataDir(relPath) {
  const clean = String(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(DATA_DIR, clean);
  if (!resolved.startsWith(DATA_DIR)) {
    throw new Error('Geçersiz dosya yolu.');
  }
  return resolved;
}

function listPdfsInDataDir() {
  const results = [];
  function walk(dir, prefix = '') {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (/\.(?:pdf|epub|md|markdown)$/i.test(entry.name)) {
        const stat = fs.statSync(full);
        results.push({ path: rel, name: entry.name, size: stat.size, mtime: stat.mtime.toISOString() });
      }
    }
  }
  walk(DATA_DIR);
  // Also expose Ornek-Belge.pdf if present and data dir is empty
  const samplePath = path.join(ROOT_DIR, 'Ornek-Belge.pdf');
  if (results.length === 0 && fs.existsSync(samplePath)) {
    const targetSample = path.join(DATA_DIR, 'Ornek-Belge.pdf');
    if (!fs.existsSync(targetSample)) {
      fs.copyFileSync(samplePath, targetSample);
      const stat = fs.statSync(targetSample);
      results.push({ path: 'Ornek-Belge.pdf', name: 'Ornek-Belge.pdf', size: stat.size, mtime: stat.mtime.toISOString() });
    }
  }
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

function serveStatic(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(ROOT_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    // Health check for Docker
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, mode: 'web', dataDir: DATA_DIR });
    }

    // Config API
    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, { config: loadConfig(), path: CONFIG_PATH });
    }
    if (pathname === '/api/config' && req.method === 'POST') {
      const body = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      return sendJson(res, 200, { config: saveConfig(body) });
    }
    if (pathname === '/api/config/reset' && req.method === 'POST') {
      const fresh = saveConfig(readDefaultConfig());
      return sendJson(res, 200, { config: fresh });
    }

    // Vocabulary ("Lügat / Kül") API
    if (pathname === '/api/vocab' && req.method === 'GET') {
      return sendJson(res, 200, { entries: loadVocabulary(VOCAB_PATH) });
    }
    if (pathname === '/api/vocab/upsert' && req.method === 'POST') {
      const entry = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      return sendJson(res, 200, { entries: upsertVocabularyEntry(VOCAB_PATH, entry) });
    }
    if (pathname === '/api/vocab/delete' && req.method === 'POST') {
      const { id } = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      return sendJson(res, 200, { entries: deleteVocabularyEntry(VOCAB_PATH, id) });
    }

    // AI & API-less Open Dictionary API
    if (pathname === '/api/ai/define' && req.method === 'POST') {
      const payload = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const cfg = loadConfig();
      const result = await defineWordSmart(cfg.ai, payload);
      return sendJson(res, 200, result);
    }
    if (pathname === '/api/ai/run' && req.method === 'POST') {
      const payload = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const cfg = loadConfig();
      const result = await runAiTask(payload.aiOverride || cfg.ai, payload);
      return sendJson(res, 200, result);
    }
    if (pathname === '/api/ai/ollama-models' && req.method === 'POST') {
      const { baseUrl } = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const models = await listOllamaModels(baseUrl);
      return sendJson(res, 200, { models });
    }

    // Offline Word-by-Word OCR API for Docker / Web mode
    if (pathname === '/api/pdf/ocr' && req.method === 'POST') {
      const { filePath, pageIndex } = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const session = sessions.get(filePath);
      if (!session) return sendJson(res, 404, { error: 'Oturum bulunamadı.' });
      const pdfBytes = (session.format === 'epub' || session.format === 'markdown')
        ? session.renderedPdfBytes
        : session.bytes;
      const result = await recognizePdfPageWords(pdfBytes, Number(pageIndex) || 0);
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/pdf/relayout' && req.method === 'POST') {
      const { filePath, fontFamily, fontScale } = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const session = sessions.get(filePath);
      if (!session || (session.format !== 'epub' && session.format !== 'markdown')) {
        return sendJson(res, 200, null);
      }
      const override = { fontFamily: String(fontFamily || ''), fontScale: Number(fontScale) || 1 };
      const { pageCount, outline, displayBytes, renderedPdfBytes } = session.format === 'epub'
        ? loadEpubAndAnnotations(session.bytes, override)
        : loadMarkdownAndAnnotations(session.bytes, session.diskPath ? path.dirname(session.diskPath) : null, override);
      session.renderedPdfBytes = renderedPdfBytes;
      return sendJson(res, 200, {
        pageCount,
        outline,
        displayBytesBase64: displayBytes.toString('base64'),
      });
    }

    // List PDFs in mounted data directory
    if (pathname === '/api/files' && req.method === 'GET') {
      return sendJson(res, 200, { files: listPdfsInDataDir(), dataDir: DATA_DIR });
    }

    // Open PDF, EPUB, or Markdown from mounted data directory
    if (pathname === '/api/pdf/open' && req.method === 'POST') {
      const body = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const fullPath = safeResolveInDataDir(body.filePath);
      if (!fs.existsSync(fullPath)) {
        return sendJson(res, 404, { error: 'Dosya bulunamadı.' });
      }
      const rawBytes = fs.readFileSync(fullPath);
      const lowerPath = fullPath.toLowerCase();
      const isEpub = lowerPath.endsWith('.epub');
      const isMd = lowerPath.endsWith('.md') || lowerPath.endsWith('.markdown');
      const sessionKey = `disk:${body.filePath}`;

      if (isEpub || isMd) {
        const fmt = isEpub ? 'epub' : 'markdown';
        const { pageCount, annotations, outline, layout, displayBytes, renderedPdfBytes } = isEpub
          ? loadEpubAndAnnotations(rawBytes)
          : loadMarkdownAndAnnotations(rawBytes, path.dirname(fullPath));
        sessions.set(sessionKey, {
          diskPath: fullPath,
          filePath: body.filePath,
          fileName: path.basename(fullPath),
          format: fmt,
          bytes: rawBytes,
          renderedPdfBytes,
          layout,
        });
        return sendJson(res, 200, {
          filePath: sessionKey,
          fileName: path.basename(fullPath),
          format: fmt,
          pageCount,
          annotations,
          outline,
          displayBytesBase64: displayBytes.toString('base64'),
          isDiskBacked: true,
        });
      }

      const { pageCount, annotations, formFields, displayBytes } = loadPdfAndAnnotations(rawBytes);
      sessions.set(sessionKey, {
        diskPath: fullPath,
        filePath: body.filePath,
        fileName: path.basename(fullPath),
        format: 'pdf',
        bytes: rawBytes,
      });
      return sendJson(res, 200, {
        filePath: sessionKey,
        fileName: path.basename(fullPath),
        format: 'pdf',
        pageCount,
        annotations,
        formFields: formFields || [],
        outline: null,
        displayBytesBase64: displayBytes.toString('base64'),
        isDiskBacked: true,
      });
    }

    // Upload PDF, EPUB, or Markdown from browser (local machine -> Docker)
    if (pathname === '/api/pdf/upload' && req.method === 'POST') {
      const fileName = decodeURIComponent(req.headers['x-file-name'] || 'belge.pdf');
      const saveToData = req.headers['x-save-to-data'] === '1';
      const rawBytes = await readBodyBuffer(req);
      const lowerName = fileName.toLowerCase();
      const isEpub = lowerName.endsWith('.epub');
      const isMd = lowerName.endsWith('.md') || lowerName.endsWith('.markdown');

      let diskPath = null;
      let sessionKey = `mem:${crypto.randomUUID()}/${fileName}`;
      if (saveToData) {
        const safeName = path.basename(fileName).replace(/[^\w.\-ğüşöçıİĞÜŞÖÇ ]+/g, '_');
        diskPath = safeResolveInDataDir(safeName);
        writeFileAtomic(diskPath, rawBytes);
        sessionKey = `disk:${safeName}`;
      }

      if (isEpub || isMd) {
        const fmt = isEpub ? 'epub' : 'markdown';
        const { pageCount, annotations, outline, layout, displayBytes, renderedPdfBytes } = isEpub
          ? loadEpubAndAnnotations(rawBytes)
          : loadMarkdownAndAnnotations(rawBytes, diskPath ? path.dirname(diskPath) : null);
        sessions.set(sessionKey, {
          diskPath,
          filePath: sessionKey,
          fileName: path.basename(fileName),
          format: fmt,
          bytes: rawBytes,
          renderedPdfBytes,
          layout,
        });
        return sendJson(res, 200, {
          filePath: sessionKey,
          fileName: path.basename(fileName),
          format: fmt,
          pageCount,
          annotations,
          outline,
          displayBytesBase64: displayBytes.toString('base64'),
          isDiskBacked: Boolean(diskPath),
        });
      }

      const { pageCount, annotations, formFields, displayBytes } = loadPdfAndAnnotations(rawBytes);
      sessions.set(sessionKey, {
        diskPath,
        filePath: sessionKey,
        fileName: path.basename(fileName),
        format: 'pdf',
        bytes: rawBytes,
      });

      return sendJson(res, 200, {
        filePath: sessionKey,
        fileName: path.basename(fileName),
        format: 'pdf',
        pageCount,
        annotations,
        formFields: formFields || [],
        outline: null,
        displayBytesBase64: displayBytes.toString('base64'),
        isDiskBacked: Boolean(diskPath),
      });
    }

    // Save embedded PDF, EPUB, or Markdown
    if (pathname === '/api/pdf/save' && req.method === 'POST') {
      const body = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const session = sessions.get(body.filePath);
      if (!session) {
        return sendJson(res, 404, { error: 'Açık belge oturumu bulunamadı.' });
      }
      const isEpub = session.format === 'epub';
      const isMd = session.format === 'markdown';
      const exportPdf = Boolean(body.exportAsPdf || body.flatten);
      const outBuf = isEpub
        ? (exportPdf
            ? embedAnnotationsIntoPdf(session.renderedPdfBytes, body.annotations, body.author || 'Okuyucu', body.formValues, Boolean(body.flatten))
            : embedAnnotationsIntoEpub(session.bytes, body.annotations, session.layout))
        : isMd
          ? (exportPdf
              ? embedAnnotationsIntoPdf(session.renderedPdfBytes, body.annotations, body.author || 'Okuyucu', body.formValues, Boolean(body.flatten))
              : embedAnnotationsIntoMarkdown(session.bytes, body.annotations, session.layout))
          : embedAnnotationsIntoPdf(session.bytes, body.annotations, body.author || 'Okuyucu', body.formValues, Boolean(body.flatten));

      if (!exportPdf) {
        session.bytes = outBuf;
      }

      if (session.diskPath && !body.forceDownload && !exportPdf) {
        writeFileAtomic(session.diskPath, outBuf);
        return sendJson(res, 200, {
          ok: true,
          savedToDisk: true,
          filePath: session.filePath,
          fileName: session.fileName,
          format: session.format,
          savedAt: new Date().toISOString(),
        });
      }

      const downloadName = exportPdf
        ? session.fileName.replace(/\.(?:epub|md|markdown)$/i, '.pdf')
        : session.fileName;
      const lowerDl = downloadName.toLowerCase();
      const mime = lowerDl.endsWith('.epub')
        ? 'application/epub+zip'
        : (lowerDl.endsWith('.md') || lowerDl.endsWith('.markdown'))
          ? 'text/markdown; charset=utf-8'
          : 'application/pdf';

      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
        'Content-Length': outBuf.length,
        'X-Saved-To-Disk': '0',
      });
      res.end(outBuf);
      return;
    }

    // Prepare toner-friendly printable PDF (annotated or clean, optional page range)
    if (pathname === '/api/pdf/print' && req.method === 'POST') {
      const body = JSON.parse((await readBodyBuffer(req)).toString('utf8'));
      const session = sessions.get(body.filePath);
      if (!session) {
        return sendJson(res, 404, { error: 'Açık belge oturumu bulunamadı.' });
      }
      const basePdfBytes = (session.format === 'epub' || session.format === 'markdown')
        ? session.renderedPdfBytes
        : session.bytes;
      const prepared = preparePrintPdf(basePdfBytes, {
        includeAnnotations: body.includeAnnotations !== false,
        includeNoteIcons: Boolean(body.includeNoteIcons),
        annotations: body.annotations || [],
        formValues: body.formValues || null,
        author: body.author || 'Okuyucu',
        pageRange: body.pageRange || '',
      });
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="cemread-print.pdf"',
        'Content-Length': prepared.pdfBytes.length,
        'X-Print-Pages': String(prepared.pageCount),
      });
      res.end(prepared.pdfBytes);
      return;
    }

    // Static assets & renderer routes
    if (pathname === '/' || pathname === '/index.html') {
      return serveStatic(res, path.join(ROOT_DIR, 'src', 'renderer', 'index.html'));
    }
    if (pathname.startsWith('/node_modules/') || pathname.startsWith('/assets/')) {
      return serveStatic(res, path.join(ROOT_DIR, pathname.slice(1)));
    }
    // Support relative paths used by renderer/index.html (../../node_modules/... resolves to /node_modules/...)
    return serveStatic(res, path.join(ROOT_DIR, 'src', 'renderer', pathname.slice(1)));
  } catch (err) {
    console.error('Web server error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Sunucu hatası' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CemRead - ReadLikeCem (Web / Docker) çalışıyor: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`PDF veri klasörü: ${DATA_DIR}`);
  console.log(`Config dosyası:   ${CONFIG_PATH}`);
});
