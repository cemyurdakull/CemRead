const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let pdfEngine = null;
let epubEngine = null;
let markdownEngine = null;
let aiService = null;
let ocrService = null;
let mainWindow = null;
let forceQuit = false;
let initialFilePath = null;

// Keep raw bytes & format of currently open document so saves always embed cleanly
let currentDocPath = null;
let currentDocFormat = 'pdf'; // 'pdf' | 'epub' | 'markdown'
let currentSourceBytes = null;
let currentEpubRenderedPdf = null;
let currentEpubLayout = null;

async function getPdfEngine() {
  if (!pdfEngine) {
    const engineUrl = pathToFileURL(path.join(__dirname, 'pdfEngine.mjs')).href;
    pdfEngine = await import(engineUrl);
  }
  return pdfEngine;
}

async function getEpubEngine() {
  if (!epubEngine) {
    const engineUrl = pathToFileURL(path.join(__dirname, 'epubEngine.mjs')).href;
    epubEngine = await import(engineUrl);
  }
  return epubEngine;
}

async function getMarkdownEngine() {
  if (!markdownEngine) {
    const engineUrl = pathToFileURL(path.join(__dirname, 'markdownEngine.mjs')).href;
    markdownEngine = await import(engineUrl);
  }
  return markdownEngine;
}

async function getAiService() {
  if (!aiService) {
    const svcUrl = pathToFileURL(path.join(__dirname, 'aiAndDictService.mjs')).href;
    aiService = await import(svcUrl);
  }
  return aiService;
}

async function getOcrService() {
  if (!ocrService) {
    const svcUrl = pathToFileURL(path.join(__dirname, 'ocrService.mjs')).href;
    ocrService = await import(svcUrl);
  }
  return ocrService;
}

function getVocabularyPath() {
  return path.join(path.dirname(getActiveConfigPath()), 'vocabulary.json');
}

function isMarkdownPath(p) {
  const lower = String(p || '').toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

function isSupportedDocPath(p) {
  const lower = String(p || '').toLowerCase();
  return lower.endsWith('.pdf') || lower.endsWith('.epub') || isMarkdownPath(lower);
}

function getDefaultConfigPath() {
  if (app.isPackaged) {
    const resPath = path.join(process.resourcesPath, 'config.default.json');
    if (fs.existsSync(resPath)) return resPath;
  }
  return path.join(__dirname, '..', '..', 'config.default.json');
}

function getActiveConfigPath() {
  // Portable priority:
  // 1. In dev / project folder: <projectRoot>/config.json
  // 2. In portable exe: beside the portable executable (PORTABLE_EXECUTABLE_DIR)
  // 3. In installed app: userData/config.json (writable even when installed in Program Files)
  if (!app.isPackaged) {
    return path.join(__dirname, '..', '..', 'config.json');
  }
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    return path.join(portableDir, 'config.json');
  }
  // Check if exe directory is writable (unpacked portable folder)
  const exeDir = path.dirname(process.execPath);
  const besideExe = path.join(exeDir, 'config.json');
  try {
    if (fs.existsSync(besideExe)) {
      fs.accessSync(besideExe, fs.constants.W_OK);
      return besideExe;
    }
  } catch {
    // not writable, fall through to userData
  }
  return path.join(app.getPath('userData'), 'config.json');
}

function readDefaultConfig() {
  const defPath = getDefaultConfigPath();
  return JSON.parse(fs.readFileSync(defPath, 'utf8'));
}

function loadConfig() {
  const defaults = readDefaultConfig();
  const activePath = getActiveConfigPath();
  try {
    if (!fs.existsSync(activePath)) {
      fs.mkdirSync(path.dirname(activePath), { recursive: true });
      fs.writeFileSync(activePath, JSON.stringify(defaults, null, 2), 'utf8');
      return defaults;
    }
    const parsed = JSON.parse(fs.readFileSync(activePath, 'utf8'));
    let shortcuts = Array.isArray(parsed.shortcuts) && parsed.shortcuts.length > 0
      ? [...parsed.shortcuts]
      : [...defaults.shortcuts];
    // Ensure new default actions (vocab, ai_translate, ai_explain) are available in upgraded configs without overwriting user keys
    for (const defSc of defaults.shortcuts || []) {
      if (['vocab', 'ai_translate', 'ai_explain'].includes(defSc.type)) {
        const hasType = shortcuts.some((s) => s.type === defSc.type);
        const keyTaken = shortcuts.some((s) => String(s.key || '').toLowerCase() === defSc.key.toLowerCase());
        if (!hasType && !keyTaken) {
          shortcuts.push({ ...defSc });
        }
      }
    }
    return {
      ...defaults,
      ...parsed,
      ai: { ...(defaults.ai || {}), ...(parsed.ai || {}) },
      shortcuts,
      recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles : [],
    };
  } catch {
    return defaults;
  }
}

function saveConfig(newConfig) {
  const activePath = getActiveConfigPath();
  fs.mkdirSync(path.dirname(activePath), { recursive: true });
  fs.writeFileSync(activePath, JSON.stringify(newConfig, null, 2), 'utf8');
  return newConfig;
}

function addRecentFile(filePath) {
  if (!filePath) return;
  const cfg = loadConfig();
  const next = [filePath, ...(cfg.recentFiles || []).filter((p) => p !== filePath)].slice(0, 10);
  cfg.recentFiles = next;
  saveConfig(cfg);
}

function extractPdfArg(argv) {
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    if (isSupportedDocPath(arg) && fs.existsSync(arg)) {
      return path.resolve(arg);
    }
  }
  return null;
}

initialFilePath = extractPdfArg(process.argv);

// Single-instance lock so double-clicking another PDF opens cleanly in the running window
const gotLock = process.env.KENARPDF_SMOKE === '1' ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const fileArg = extractPdfArg(argv);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (fileArg) {
        mainWindow.webContents.send('os:openFile', fileArg);
      }
    }
  });
}

function createWindow() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 360,
    minHeight: 380,
    title: 'CemRead - ReadLikeCem',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: '#EFE6D2',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (process.env.KENARPDF_SMOKE === '1') {
    const errors = [];
    mainWindow.webContents.on('console-message', (_e, level, message) => {
      if (level >= 2) errors.push(message);
    });
    mainWindow.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const report = await mainWindow.webContents.executeJavaScript(`(async () => {
            const base = {
              title: document.title,
              pageCount: document.getElementById('page-count')?.textContent,
              canvases: document.querySelectorAll('.pdf-canvas').length,
              textSpans: document.querySelectorAll('.textLayer span').length,
              annotRects: document.querySelectorAll('.annot-rect').length,
              noteBubbles: document.querySelectorAll('.note-bubble').length,
              leaderLines: document.querySelectorAll('.leader-path').length,
              ribbonChips: document.querySelectorAll('.shortcut-chip').length,
              theme: document.documentElement.getAttribute('data-theme'),
            };
            const lightPaper = window.__kenarApplyPaperTest({ paperColorEnabled: true, paperColor: '#E4F0E5', autoInkColor: true });
            const lightFilter = window.__kenarPaperInspect();
            const darkPaper = window.__kenarApplyPaperTest({ paperColorEnabled: true, paperColor: '#16202E', autoInkColor: true });
            const darkFilter = window.__kenarPaperInspect();
            const sameColorGuard = window.__kenarApplyPaperTest({ paperColorEnabled: true, paperColor: '#16202E', autoInkColor: false, inkColor: '#1B2534' });
            const manualValid = window.__kenarApplyPaperTest({ paperColorEnabled: true, paperColor: '#F5ECD7', autoInkColor: false, inkColor: '#1A3A6E' });
            window.__kenarApplyPaperTest({ paperColorEnabled: false });
            const extra = window.__cemReadSmokeExtra ? await window.__cemReadSmokeExtra() : null;
            return {
              ...base,
              extra,
              paperTests: {
                light: { ink: lightPaper.effectiveInk, ratio: +lightPaper.ratio.toFixed(1), hueRot: lightFilter.step2, active: lightFilter.hasClass },
                dark: { ink: darkPaper.effectiveInk, ratio: +darkPaper.ratio.toFixed(1), hueRot: darkFilter.step2, active: darkFilter.hasClass },
                guard: { autoAdjusted: sameColorGuard.autoAdjusted, rawRatio: +sameColorGuard.rawRatio.toFixed(2), safeInk: sameColorGuard.effectiveInk, safeRatio: +sameColorGuard.ratio.toFixed(1) },
                manual: { autoAdjusted: manualValid.autoAdjusted, ink: manualValid.effectiveInk, ratio: +manualValid.ratio.toFixed(1) },
              },
            };
          })()`);
          mainWindow.setSize(410, 620);
          await new Promise((r) => setTimeout(r, 150));
          const narrowLayout = await mainWindow.webContents.executeJavaScript(`(() => {
            const tb = document.querySelector('.toolbar');
            const rb = document.querySelector('.shortcut-ribbon');
            return {
              innerWidth: window.innerWidth,
              toolbarHeight: tb?.offsetHeight,
              toolbarOverflow: tb ? tb.scrollWidth - tb.clientWidth : 0,
              ribbonHeight: rb?.offsetHeight,
              ribbonOverflow: rb ? rb.scrollWidth - rb.clientWidth : 0,
            };
          })()`);
          const result = JSON.stringify({ ...report, narrowWidthBound: mainWindow.getBounds().width, narrowLayout, errors }, null, 2);
          console.log('SMOKE_REPORT:' + result);
          if (process.env.KENARPDF_SMOKE_OUT) {
            fs.writeFileSync(process.env.KENARPDF_SMOKE_OUT, result, 'utf8');
          }
        } catch (err) {
          console.error('SMOKE_ERROR:', err.message);
          if (process.env.KENARPDF_SMOKE_OUT) {
            fs.writeFileSync(process.env.KENARPDF_SMOKE_OUT, JSON.stringify({ smokeError: err.message, errors }, null, 2), 'utf8');
          }
        } finally {
          forceQuit = true;
          app.quit();
        }
      }, 4500);
    });
  }

  mainWindow.on('close', (e) => {
    if (!forceQuit && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault();
      mainWindow.webContents.send('app:beforeClose');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  if (ocrService && typeof ocrService.terminateOcrWorker === 'function') {
    ocrService.terminateOcrWorker().catch(() => {});
  }
});

// IPC Handlers
ipcMain.on('app:closeResponse', (_event, canClose) => {
  if (canClose) {
    forceQuit = true;
    if (mainWindow) mainWindow.close();
  }
});

ipcMain.handle('app:getInitialFile', () => initialFilePath);

ipcMain.handle('window:setTitle', (_event, title) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(title || 'CemRead - ReadLikeCem');
  }
});

ipcMain.handle('shell:openExternal', async (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
  }
});

ipcMain.handle('config:get', () => loadConfig());
ipcMain.handle('config:save', (_event, cfg) => saveConfig(cfg));
ipcMain.handle('config:reset', () => {
  const defaults = readDefaultConfig();
  return saveConfig(defaults);
});
ipcMain.handle('config:getPath', () => getActiveConfigPath());
ipcMain.handle('config:openExternal', async () => {
  const cfgPath = getActiveConfigPath();
  if (!fs.existsSync(cfgPath)) loadConfig();
  await shell.openPath(cfgPath);
  return cfgPath;
});

// Vocabulary ("Lügat / Kül") & AI / Dictionary IPC Handlers
ipcMain.handle('vocab:list', async () => {
  const svc = await getAiService();
  return svc.loadVocabulary(getVocabularyPath());
});
ipcMain.handle('vocab:upsert', async (_event, entry) => {
  const svc = await getAiService();
  return svc.upsertVocabularyEntry(getVocabularyPath(), entry);
});
ipcMain.handle('vocab:delete', async (_event, id) => {
  const svc = await getAiService();
  return svc.deleteVocabularyEntry(getVocabularyPath(), id);
});
ipcMain.handle('ai:defineWord', async (_event, payload) => {
  const svc = await getAiService();
  const cfg = loadConfig();
  return svc.defineWordSmart(cfg.ai, payload);
});
ipcMain.handle('ai:run', async (_event, payload) => {
  const svc = await getAiService();
  const cfg = loadConfig();
  return svc.runAiTask(payload.aiOverride || cfg.ai, payload);
});
ipcMain.handle('ai:ollamaModels', async (_event, baseUrl) => {
  const svc = await getAiService();
  return svc.listOllamaModels(baseUrl);
});

ipcMain.handle('pdf:ocrPage', async (_event, pageIndex) => {
  const pdfBytes = (currentDocFormat === 'epub' || currentDocFormat === 'markdown')
    ? currentEpubRenderedPdf
    : currentSourceBytes;
  if (!pdfBytes) return { words: [], lines: [] };
  const ocr = await getOcrService();
  return ocr.recognizePdfPageWords(pdfBytes, Number(pageIndex) || 0);
});

ipcMain.handle('pdf:relayoutSession', async (_event, { fontFamily, fontScale } = {}) => {
  if (!currentSourceBytes || (currentDocFormat !== 'epub' && currentDocFormat !== 'markdown')) {
    return null;
  }
  const override = {
    fontFamily: String(fontFamily || ''),
    fontScale: Number(fontScale) || 1,
  };
  if (currentDocFormat === 'epub') {
    const epub = await getEpubEngine();
    const { pageCount, outline, displayBytes, renderedPdfBytes } = epub.loadEpubAndAnnotations(currentSourceBytes, override);
    currentEpubRenderedPdf = renderedPdfBytes;
    return {
      pageCount,
      outline,
      displayBytes: new Uint8Array(displayBytes),
    };
  }
  const md = await getMarkdownEngine();
  const baseDir = currentDocPath ? path.dirname(currentDocPath) : null;
  const { pageCount, outline, displayBytes, renderedPdfBytes } = md.loadMarkdownAndAnnotations(currentSourceBytes, baseDir, override);
  currentEpubRenderedPdf = renderedPdfBytes;
  return {
    pageCount,
    outline,
    displayBytes: new Uint8Array(displayBytes),
  };
});

async function openPdfFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Dosya bulunamadı: ${resolved}`);
  }
  const rawBytes = fs.readFileSync(resolved);
  const lower = resolved.toLowerCase();
  const isEpub = lower.endsWith('.epub');
  const isMd = isMarkdownPath(lower);

  if (isEpub) {
    const epub = await getEpubEngine();
    const { pageCount, annotations, outline, layout, displayBytes, renderedPdfBytes } = epub.loadEpubAndAnnotations(rawBytes);
    currentDocPath = resolved;
    currentDocFormat = 'epub';
    currentSourceBytes = rawBytes;
    currentEpubRenderedPdf = renderedPdfBytes;
    currentEpubLayout = layout;
    addRecentFile(resolved);

    return {
      filePath: resolved,
      fileName: path.basename(resolved),
      format: 'epub',
      pageCount,
      annotations,
      outline,
      displayBytes: new Uint8Array(displayBytes),
    };
  }

  if (isMd) {
    const md = await getMarkdownEngine();
    const { pageCount, annotations, outline, layout, displayBytes, renderedPdfBytes } = md.loadMarkdownAndAnnotations(rawBytes, path.dirname(resolved));
    currentDocPath = resolved;
    currentDocFormat = 'markdown';
    currentSourceBytes = rawBytes;
    currentEpubRenderedPdf = renderedPdfBytes;
    currentEpubLayout = layout;
    addRecentFile(resolved);

    return {
      filePath: resolved,
      fileName: path.basename(resolved),
      format: 'markdown',
      pageCount,
      annotations,
      outline,
      displayBytes: new Uint8Array(displayBytes),
    };
  }

  const engine = await getPdfEngine();
  const { pageCount, annotations, formFields, displayBytes } = engine.loadPdfAndAnnotations(rawBytes);

  currentDocPath = resolved;
  currentDocFormat = 'pdf';
  currentSourceBytes = rawBytes;
  currentEpubRenderedPdf = null;
  currentEpubLayout = null;
  addRecentFile(resolved);

  return {
    filePath: resolved,
    fileName: path.basename(resolved),
    format: 'pdf',
    pageCount,
    annotations,
    formFields: formFields || [],
    outline: null,
    displayBytes: new Uint8Array(displayBytes),
  };
}

ipcMain.handle('dialog:openPdf', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'PDF, EPUB veya Markdown Belgesi Aç',
    properties: ['openFile'],
    filters: [
      { name: 'PDF, EPUB & Markdown Belgeleri', extensions: ['pdf', 'epub', 'md', 'markdown'] },
      { name: 'PDF Belgeleri', extensions: ['pdf'] },
      { name: 'EPUB E-Kitaplar', extensions: ['epub'] },
      { name: 'Markdown Belgeleri', extensions: ['md', 'markdown'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  return openPdfFile(res.filePaths[0]);
});

ipcMain.handle('pdf:openPath', async (_event, filePath) => {
  return openPdfFile(filePath);
});

ipcMain.handle('pdf:save', async (_event, { filePath, annotations, formValues, flatten, author }) => {
  const targetPath = filePath || currentDocPath;
  if (!targetPath || !currentSourceBytes) {
    throw new Error('Kaydedilecek açık belge yok.');
  }
  const engine = await getPdfEngine();
  const targetLower = targetPath.toLowerCase();
  let outBuf;
  if (currentDocFormat === 'epub' && targetLower.endsWith('.epub')) {
    const epub = await getEpubEngine();
    outBuf = epub.embedAnnotationsIntoEpub(currentSourceBytes, annotations, currentEpubLayout);
  } else if (currentDocFormat === 'epub') {
    const epub = await getEpubEngine();
    outBuf = epub.exportEpubAsAnnotatedPdf(currentEpubRenderedPdf, annotations, author);
  } else if (currentDocFormat === 'markdown' && isMarkdownPath(targetLower)) {
    const md = await getMarkdownEngine();
    outBuf = md.embedAnnotationsIntoMarkdown(currentSourceBytes, annotations, currentEpubLayout);
  } else if (currentDocFormat === 'markdown') {
    const md = await getMarkdownEngine();
    outBuf = md.exportMarkdownAsAnnotatedPdf(currentEpubRenderedPdf, annotations, author);
  } else {
    outBuf = engine.embedAnnotationsIntoPdf(currentSourceBytes, annotations, author, formValues, Boolean(flatten));
  }
  engine.writeFileAtomic(targetPath, outBuf);
  if (
    currentDocFormat === 'pdf' ||
    (currentDocFormat === 'epub' && targetLower.endsWith('.epub')) ||
    (currentDocFormat === 'markdown' && isMarkdownPath(targetLower))
  ) {
    currentSourceBytes = outBuf;
    currentDocPath = targetPath;
  }
  return {
    ok: true,
    filePath: targetPath,
    fileName: path.basename(targetPath),
    format: currentDocFormat,
    savedAt: new Date().toISOString(),
  };
});

ipcMain.handle('pdf:saveAs', async (_event, { annotations, formValues, flatten, author, suggestedPath }) => {
  if (!currentSourceBytes) {
    throw new Error('Kaydedilecek açık belge yok.');
  }
  const filters = flatten
    ? [{ name: 'PDF Belgeleri (Düzleştirilmiş)', extensions: ['pdf'] }]
    : currentDocFormat === 'epub'
      ? [
          { name: 'EPUB E-Kitap (Gömülü Notlu)', extensions: ['epub'] },
          { name: 'PDF Belgesi (Standart Gömülü PDF Dışa Aktar)', extensions: ['pdf'] },
        ]
      : currentDocFormat === 'markdown'
        ? [
            { name: 'Markdown Belgesi (Gömülü Notlu)', extensions: ['md', 'markdown'] },
            { name: 'PDF Belgesi (Standart Gömülü PDF Dışa Aktar)', extensions: ['pdf'] },
          ]
        : [{ name: 'PDF Belgeleri', extensions: ['pdf'] }];

  const fallbackDefault = currentDocFormat === 'epub'
    ? 'kitap.epub'
    : currentDocFormat === 'markdown'
      ? 'notlar.md'
      : 'belge.pdf';

  const res = await dialog.showSaveDialog(mainWindow, {
    title: flatten
      ? 'Düzleştirilmiş (Kilitli) PDF Olarak Kaydet'
      : currentDocFormat === 'epub'
        ? 'Farklı Kaydet (EPUB veya Gömülü PDF)'
        : currentDocFormat === 'markdown'
          ? 'Farklı Kaydet (Markdown veya Gömülü PDF)'
          : 'PDF Belgesini Farklı Kaydet',
    defaultPath: suggestedPath || currentDocPath || fallbackDefault,
    filters,
  });
  if (res.canceled || !res.filePath) return { canceled: true };

  let targetPath = res.filePath;
  const lower = targetPath.toLowerCase();
  if (!lower.endsWith('.pdf') && !lower.endsWith('.epub') && !isMarkdownPath(lower)) {
    targetPath += flatten
      ? '.pdf'
      : currentDocFormat === 'epub'
        ? '.epub'
        : currentDocFormat === 'markdown'
          ? '.md'
          : '.pdf';
  }
  const targetLower = targetPath.toLowerCase();

  const engine = await getPdfEngine();
  let outBuf;
  let exportedOnly = Boolean(flatten);

  if (!flatten && targetLower.endsWith('.epub') && currentDocFormat === 'epub') {
    const epub = await getEpubEngine();
    outBuf = epub.embedAnnotationsIntoEpub(currentSourceBytes, annotations, currentEpubLayout);
    engine.writeFileAtomic(targetPath, outBuf);
    currentSourceBytes = outBuf;
    currentDocPath = targetPath;
  } else if (!flatten && isMarkdownPath(targetLower) && currentDocFormat === 'markdown') {
    const md = await getMarkdownEngine();
    outBuf = md.embedAnnotationsIntoMarkdown(currentSourceBytes, annotations, currentEpubLayout);
    engine.writeFileAtomic(targetPath, outBuf);
    currentSourceBytes = outBuf;
    currentDocPath = targetPath;
  } else if (currentDocFormat === 'epub' || currentDocFormat === 'markdown') {
    outBuf = engine.embedAnnotationsIntoPdf(currentEpubRenderedPdf, annotations, author, formValues, Boolean(flatten));
    engine.writeFileAtomic(targetPath, outBuf);
    exportedOnly = true;
  } else {
    outBuf = engine.embedAnnotationsIntoPdf(currentSourceBytes, annotations, author, formValues, Boolean(flatten));
    engine.writeFileAtomic(targetPath, outBuf);
    if (!flatten) {
      currentSourceBytes = outBuf;
      currentDocPath = targetPath;
    }
  }

  addRecentFile(targetPath);

  return {
    ok: true,
    canceled: false,
    exportedOnly,
    filePath: targetPath,
    fileName: path.basename(targetPath),
    format: targetLower.endsWith('.epub') ? 'epub' : isMarkdownPath(targetLower) ? 'markdown' : 'pdf',
    savedAt: new Date().toISOString(),
  };
});

ipcMain.handle('pdf:print', async (_event, payload = {}) => {
  const basePdfBytes = (currentDocFormat === 'epub' || currentDocFormat === 'markdown')
    ? currentEpubRenderedPdf
    : currentSourceBytes;
  if (!basePdfBytes) {
    throw new Error('Yazdırılacak açık belge yok.');
  }

  const engine = await getPdfEngine();
  const {
    includeAnnotations = true,
    includeNoteIcons = false,
    annotations = [],
    formValues = null,
    author = 'Okuyucu',
    pageRange = '',
    dryRun = false,
  } = payload;

  const prepared = engine.preparePrintPdf(basePdfBytes, {
    includeAnnotations: Boolean(includeAnnotations),
    includeNoteIcons: Boolean(includeNoteIcons),
    annotations,
    formValues,
    author,
    pageRange,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      pageCount: prepared.pageCount,
      byteLength: prepared.pdfBytes.length,
      includeAnnotations: Boolean(includeAnnotations),
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cemread-print-'));
  let printWin = null;
  try {
    const renderedPages = engine.renderPdfPagesForPrint(prepared.pdfBytes, tmpDir);
    const firstPage = renderedPages[0] || { widthPt: 595, heightPt: 842 };
    const isLandscapeDefault = firstPage.widthPt > firstPage.heightPt;

    const pagesHtml = renderedPages.map((pg, i) => {
      const srcUrl = pathToFileURL(pg.pngPath).href;
      const isLast = i === renderedPages.length - 1;
      return `<div class="print-page${isLast ? ' last-page' : ''}" style="width:${pg.widthPt}pt;height:${pg.heightPt}pt;"><img src="${srcUrl}" alt="" /></div>`;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<style>
  @page {
    size: ${firstPage.widthPt}pt ${firstPage.heightPt}pt;
    margin: 0;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .print-page {
    background: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    page-break-after: always;
    break-after: page;
  }
  .print-page.last-page {
    page-break-after: auto;
    break-after: auto;
  }
  .print-page img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #ffffff;
  }
</style>
</head>
<body>${pagesHtml}</body>
</html>`;

    const htmlPath = path.join(tmpDir, 'print.html');
    fs.writeFileSync(htmlPath, html, 'utf8');

    printWin = new BrowserWindow({
      show: false,
      width: 900,
      height: 1100,
      backgroundColor: '#ffffff',
      webPreferences: {
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    await printWin.loadFile(htmlPath);
    await printWin.webContents.executeJavaScript(`Promise.all(Array.from(document.images).map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; })))`);

    const printResult = await new Promise((resolve) => {
      printWin.webContents.print(
        {
          silent: false,
          printBackground: true,
          landscape: isLandscapeDefault,
          margins: { marginType: 'none' },
        },
        (success, failureReason) => {
          resolve({
            ok: Boolean(success),
            canceled: !success && String(failureReason || '').toLowerCase().includes('cancel'),
            failureReason: failureReason || '',
          });
        },
      );
    });

    return {
      ...printResult,
      pageCount: prepared.pageCount,
    };
  } finally {
    if (printWin && !printWin.isDestroyed()) {
      printWin.destroy();
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
});
