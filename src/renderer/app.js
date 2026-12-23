import * as pdfjsLib from '../../node_modules/pdfjs-dist/build/pdf.min.mjs';
import {
  createSymbolStampDataUrl,
  extractSurroundingSentence,
  triggerTextFileDownload,
  exportVocabAsAnkiTsv,
  exportVocabAsMarkdown,
  initSignaturePad,
} from './extras.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  '../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).href;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  config: null,
  pdfDoc: null,
  filePath: null,
  fileName: null,
  docFormat: 'pdf',         // 'pdf' | 'epub' | 'markdown'
  docOutline: null,
  pageCount: 0,
  currentPage: 1,
  zoom: 1.25,
  dirty: false,
  regionMode: false,
  activeRegion: null,       // { pageIndex, rect: { x, y, w, h } }
  imagePageHintShown: false,
  fillBarOpen: false,
  fillTool: 'none',         // 'none' | 'freetext' | 'check' | 'cross' | 'signature'
  formFields: [],           // AcroForm widgets from MuPDF
  formValues: {},           // widget.id -> string | boolean
  globalVocab: [],          // Unified "Kül" vocabulary across all books
  vocabScope: 'book',       // 'book' | 'all'
  editingVocabAnnotId: null,
  annotations: [],          // Flat list across all pages
  openUnpinnedIds: new Set(),
  inspectedNoteId: null,
  activeAnnotId: null,
  undoStack: [],
  redoStack: [],
  pageViews: new Map(),     // pageIndex -> { stage, shell, canvas, annotLayer, textLayer, searchLayer, leaderSvg, notesLayer, rendered, rendering, width, height }
  ocrCache: new Map(),      // pageIndex -> { words, lines } (cached across zoom & spread changes!)
  ocrInFlight: new Map(),   // pageIndex -> Promise
  docSessionId: 0,
  zoomCommitTimer: null,
  pageObserver: null,
  autoSaveTimer: null,
  searchMatches: [],
  searchIndex: -1,
  readingModeOpen: false,
  sessionFont: { family: '', scale: 1.0 },
  relayoutSeq: 0,
  settingsDraft: null,
  listeningKeyRow: null,
};

const QUICK_COLORS = [
  '#FFE066', '#A5D6A7', '#90CAF9', '#FFAB91',
  '#E53935', '#1E88E5', '#2E7D32', '#8E24AA', '#FFB300',
];

// ---------------------------------------------------------------------------
// DOM Refs
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const els = {
  btnSidebar: $('btn-sidebar'),
  btnOpen: $('btn-open'),
  btnSave: $('btn-save'),
  btnSaveAs: $('btn-save-as'),
  btnPrint: $('btn-print'),
  dirtyDot: $('dirty-dot'),
  btnUndo: $('btn-undo'),
  btnRedo: $('btn-redo'),
  btnPrevPage: $('btn-prev-page'),
  btnNextPage: $('btn-next-page'),
  pageInput: $('page-input'),
  pageCount: $('page-count'),
  btnZoomOut: $('btn-zoom-out'),
  btnZoomIn: $('btn-zoom-in'),
  btnZoomFit: $('btn-zoom-fit'),
  zoomLabel: $('zoom-label'),
  viewModeControl: $('view-mode-control'),
  btnRegionMode: $('btn-region-mode'),
  btnFillToggle: $('btn-fill-toggle'),
  fillBar: $('fill-bar'),
  btnEditSignature: $('btn-edit-signature'),
  fillFontSize: $('fill-font-size'),
  fillInkColor: $('fill-ink-color'),
  btnFlattenSave: $('btn-flatten-save'),
  btnCloseFill: $('btn-close-fill'),
  aiRibbonActions: $('ai-ribbon-actions'),
  btnAiTranslate: $('btn-ai-translate'),
  btnAiExplain: $('btn-ai-explain'),
  noteVisControl: $('note-visibility-control'),
  btnAddNote: $('btn-add-note'),
  themeSelect: $('theme-select'),
  btnPaperColor: $('btn-paper-color'),
  toolbarPaperSwatch: $('toolbar-paper-swatch'),
  toolbarFontBadge: $('toolbar-font-badge'),
  paperPopover: $('paper-popover'),
  popPaperEnabled: $('pop-paper-enabled'),
  popPaperPresets: $('pop-paper-presets'),
  popPaperColor: $('pop-paper-color'),
  popInkColor: $('pop-ink-color'),
  popAutoInk: $('pop-auto-ink'),
  popContrastBadge: $('pop-contrast-badge'),
  popPaperReset: $('pop-paper-reset'),
  popSessionFont: $('pop-session-font'),
  popFontDec: $('pop-font-dec'),
  popFontInc: $('pop-font-inc'),
  popFontScaleLabel: $('pop-font-scale-label'),
  popFontReset: $('pop-font-reset'),
  popSharpnessControl: $('pop-sharpness-control'),
  popSharpnessHint: $('pop-sharpness-hint'),
  printModal: $('print-modal'),
  btnClosePrint: $('btn-close-print'),
  printRangeControl: $('print-range-control'),
  printTotalPages: $('print-total-pages'),
  printCurrentPage: $('print-current-page'),
  inpPrintRange: $('inp-print-range'),
  btnPrintCancel: $('btn-print-cancel'),
  btnPrintConfirm: $('btn-print-confirm'),
  kpfStep1: $('kpf-step1'),
  kpfStep2: $('kpf-step2'),
  kpfStep3: $('kpf-step3'),
  btnReadingMode: $('btn-reading-mode'),
  btnSearch: $('btn-search'),
  btnSettings: $('btn-settings'),
  ribbonChips: $('ribbon-chips'),
  btnRibbonConfig: $('btn-ribbon-config'),
  sidebar: $('sidebar'),
  annotCountBadge: $('annot-count-badge'),
  sidebarSearch: $('sidebar-search'),
  sidebarOnlyNotes: $('sidebar-only-notes'),
  annotationsList: $('annotations-list'),
  vocabCountBadge: $('vocab-count-badge'),
  vocabScopeControl: $('vocab-scope-control'),
  btnVocabExportAnki: $('btn-vocab-export-anki'),
  btnVocabExportMd: $('btn-vocab-export-md'),
  vocabSearch: $('vocab-search'),
  vocabList: $('vocab-list'),
  outlineTree: $('outline-tree'),
  viewerContainer: $('viewer-container'),
  welcomeScreen: $('welcome-screen'),
  btnWelcomeOpen: $('btn-welcome-open'),
  btnWelcomeSettings: $('btn-welcome-settings'),
  recentFilesBox: $('recent-files-box'),
  recentFilesList: $('recent-files-list'),
  pagesContainer: $('pages-container'),
  annotPopover: $('annot-popover'),
  popoverColors: $('popover-colors'),
  popNote: $('pop-note'),
  popVocab: $('pop-vocab'),
  popAiExplain: $('pop-ai-explain'),
  popDelete: $('pop-delete'),
  vocabTooltip: $('vocab-tooltip'),
  vocabTipWord: $('vocab-tip-word'),
  vocabTipPhonetic: $('vocab-tip-phonetic'),
  vocabTipSource: $('vocab-tip-source'),
  vocabTipMeaning: $('vocab-tip-meaning'),
  vocabEditModal: $('vocab-edit-modal'),
  vocabEditWordTitle: $('vocab-edit-word-title'),
  btnCloseVocabEdit: $('btn-close-vocab-edit'),
  inpVocabWord: $('inp-vocab-word'),
  inpVocabMeaning: $('inp-vocab-meaning'),
  vocabEditContext: $('vocab-edit-context'),
  btnVocabRedefine: $('btn-vocab-redefine'),
  btnVocabEditSave: $('btn-vocab-edit-save'),
  signatureModal: $('signature-modal'),
  btnCloseSig: $('btn-close-sig'),
  btnSigClear: $('btn-sig-clear'),
  inpSigFile: $('inp-sig-file'),
  sigCanvas: $('sig-canvas'),
  btnSigCancel: $('btn-sig-cancel'),
  btnSigUse: $('btn-sig-use'),
  inpAiProvider: $('inp-ai-provider'),
  inpAiLang: $('inp-ai-lang'),
  inpAiPinTranslations: $('inp-ai-pin-translations'),
  aiBoxOllama: $('ai-box-ollama'),
  inpOllamaUrl: $('inp-ollama-url'),
  inpOllamaModel: $('inp-ollama-model'),
  btnScanOllama: $('btn-scan-ollama'),
  ollamaModelsList: $('ollama-models-list'),
  aiBoxOpenai: $('ai-box-openai'),
  inpOpenaiUrl: $('inp-openai-url'),
  inpOpenaiModel: $('inp-openai-model'),
  inpOpenaiKey: $('inp-openai-key'),
  aiBoxGemini: $('ai-box-gemini'),
  inpGeminiModel: $('inp-gemini-model'),
  inpGeminiKey: $('inp-gemini-key'),
  btnTestAi: $('btn-test-ai'),
  aiTestStatus: $('ai-test-status'),
  searchBar: $('search-bar'),
  searchInput: $('search-input'),
  searchStatus: $('search-status'),
  btnSearchPrev: $('btn-search-prev'),
  btnSearchNext: $('btn-search-next'),
  btnSearchClose: $('btn-search-close'),
  readingOverlay: $('reading-overlay'),
  readingPageNum: $('reading-page-num'),
  readingFontSelect: $('reading-font-select'),
  readingFontDec: $('reading-font-dec'),
  readingFontInc: $('reading-font-inc'),
  readingFontSizeLabel: $('reading-font-size-label'),
  readingPrev: $('reading-prev'),
  readingNext: $('reading-next'),
  readingClose: $('reading-close'),
  readingContent: $('reading-content'),
  settingsModal: $('settings-modal'),
  btnCloseSettings: $('btn-close-settings'),
  btnCancelSettings: $('btn-cancel-settings'),
  btnSaveSettings: $('btn-save-settings'),
  shortcutsTbody: $('shortcuts-tbody'),
  btnAddShortcut: $('btn-add-shortcut'),
  btnResetShortcuts: $('btn-reset-shortcuts'),
  themeCards: $('theme-cards'),
  inpPaperEnabled: $('inp-paper-enabled'),
  inpPaperColor: $('inp-paper-color'),
  inpInkColor: $('inp-ink-color'),
  inpAutoInk: $('inp-auto-ink'),
  settingsContrastBadge: $('settings-contrast-badge'),
  inpBrightness: $('inp-brightness'),
  lblBrightness: $('lbl-brightness'),
  inpContrast: $('inp-contrast'),
  lblContrast: $('lbl-contrast'),
  inpNoteFont: $('inp-note-font'),
  inpNoteSize: $('inp-note-size'),
  lblNoteSize: $('lbl-note-size'),
  inpUiFont: $('inp-ui-font'),
  inpDefaultVis: $('inp-default-vis'),
  inpAutosave: $('inp-autosave'),
  inpAuthor: $('inp-author'),
  configPathDisplay: $('config-path-display'),
  btnOpenConfig: $('btn-open-config'),
  btnReloadConfig: $('btn-reload-config'),
  unsavedModal: $('unsaved-modal'),
  btnUnsavedCancel: $('btn-unsaved-cancel'),
  btnUnsavedDiscard: $('btn-unsaved-discard'),
  btnUnsavedSave: $('btn-unsaved-save'),
  toast: $('toast'),
};

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
let toastTimer = null;
function showToast(msg, duration = 2200) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), duration);
}

function normalizeKey(key) {
  if (!key) return '';
  if (key === ' ' || String(key).toLowerCase() === 'space' || String(key).toLowerCase() === 'spacebar') {
    return 'space';
  }
  return String(key).toLocaleLowerCase('tr-TR').trim();
}

function formatKeyLabel(key) {
  const norm = normalizeKey(key);
  return norm === 'space' ? 'SPACE' : norm.toUpperCase();
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function cloneAnnotations(list) {
  return JSON.parse(JSON.stringify(list));
}

function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '#FFE066').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) || 255;
  const g = parseInt(full.slice(2, 4), 16) || 224;
  const b = parseInt(full.slice(4, 6), 16) || 102;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ---------------------------------------------------------------------------
// PDF Paper Color & WCAG Automatic Ink Contrast Engine
// ---------------------------------------------------------------------------
function hexToRgb01(hex) {
  const clean = String(hex || '#FFFFFF').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  return {
    r: (parseInt(full.slice(0, 2), 16) || 0) / 255,
    g: (parseInt(full.slice(2, 4), 16) || 0) / 255,
    b: (parseInt(full.slice(4, 6), 16) || 0) / 255,
  };
}

function rgb01ToHex({ r, g, b }) {
  const toH = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${toH(r)}${toH(g)}${toH(b)}`.toUpperCase();
}

function relativeLuminance(rgb) {
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

function contrastRatio(hexA, hexB) {
  const la = relativeLuminance(hexToRgb01(hexA));
  const lb = relativeLuminance(hexToRgb01(hexB));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function computeAutoInkHex(paperHex) {
  const p = hexToRgb01(paperHex);
  const lp = relativeLuminance(p);
  // Exact WCAG crossover where black and white have identical contrast is L = 0.1791
  if (lp > 0.1791) {
    // Light/mid-light paper -> harmonious deep tinted ink
    const softDark = rgb01ToHex({
      r: 0.08 + p.r * 0.07,
      g: 0.08 + p.g * 0.06,
      b: 0.08 + p.b * 0.05,
    });
    if (contrastRatio(paperHex, softDark) >= 7.0) return softDark;
    if (contrastRatio(paperHex, '#0E0E10') >= 5.5) return '#0E0E10';
    return '#000000';
  }
  // Dark/mid-dark paper -> gentle eye-friendly off-white tinted with paper warmth
  const softLight = rgb01ToHex({
    r: 0.86 + p.r * 0.10,
    g: 0.87 + p.g * 0.09,
    b: 0.88 + p.b * 0.08,
  });
  if (contrastRatio(paperHex, softLight) >= 7.0) return softLight;
  if (contrastRatio(paperHex, '#F7F8FA') >= 5.5) return '#F7F8FA';
  return '#FFFFFF';
}

function resolveEffectivePaperColors(cfg) {
  const paperHex = (cfg.paperColor || '#F5ECD7').toUpperCase();
  const autoInk = cfg.autoInkColor !== false;
  const requestedInk = (cfg.inkColor || computeAutoInkHex(paperHex)).toUpperCase();

  if (autoInk) {
    const effectiveInk = computeAutoInkHex(paperHex);
    const ratio = contrastRatio(paperHex, effectiveInk);
    return {
      paperHex,
      effectiveInk,
      requestedInk: effectiveInk,
      autoInk: true,
      autoAdjusted: false,
      ratio,
      rawRatio: ratio,
      isDarkPaper: relativeLuminance(hexToRgb01(paperHex)) < relativeLuminance(hexToRgb01(effectiveInk)),
    };
  }

  const rawRatio = contrastRatio(paperHex, requestedInk);
  if (rawRatio >= 4.5) {
    return {
      paperHex,
      effectiveInk: requestedInk,
      requestedInk,
      autoInk: false,
      autoAdjusted: false,
      ratio: rawRatio,
      rawRatio,
      isDarkPaper: relativeLuminance(hexToRgb01(paperHex)) < relativeLuminance(hexToRgb01(requestedInk)),
    };
  }

  // Visibility safeguard: chosen ink is too close to paper color -> automatically pick readable contrast
  const safeInk = computeAutoInkHex(paperHex);
  return {
    paperHex,
    effectiveInk: safeInk,
    requestedInk,
    autoInk: false,
    autoAdjusted: true,
    ratio: contrastRatio(paperHex, safeInk),
    rawRatio,
    isDarkPaper: relativeLuminance(hexToRgb01(paperHex)) < relativeLuminance(hexToRgb01(safeInk)),
  };
}

function isSessionFontActive() {
  return Boolean(state.sessionFont?.family) || Math.abs((state.sessionFont?.scale || 1) - 1) > 0.01;
}

function applyPaperColorToDOM(cfg) {
  const enabled = Boolean(cfg.paperColorEnabled);
  const info = resolveEffectivePaperColors(cfg);
  const root = document.documentElement;

  els.toolbarPaperSwatch.style.background = enabled ? info.paperHex : 'var(--bg-card)';
  els.btnPaperColor.classList.toggle('active', enabled || isSessionFontActive());
  els.toolbarFontBadge?.classList.toggle('hidden', !isSessionFontActive());

  if (!enabled) {
    root.classList.remove('custom-paper-active');
    root.style.removeProperty('--custom-paper-bg');
    root.style.removeProperty('--custom-ink-color');
    root.style.removeProperty('--hl-blend');
    syncPaperPopoverUI(cfg, info);
    return info;
  }

  const p = hexToRgb01(info.paperHex);
  const i = hexToRgb01(info.effectiveInk);

  if (info.isDarkPaper) {
    // Dark paper: invert -> hueRotate(180) (preserves diagram/heading hues) -> map [0..1] to [paper..ink]
    els.kpfStep1.setAttribute('values', '-1 0 0 0 1  0 -1 0 0 1  0 0 -1 0 1  0 0 0 1 0');
    els.kpfStep2.setAttribute('values', '180');
    const dr = (i.r - p.r).toFixed(4);
    const dg = (i.g - p.g).toFixed(4);
    const db = (i.b - p.b).toFixed(4);
    els.kpfStep3.setAttribute(
      'values',
      `${dr} 0 0 0 ${p.r.toFixed(4)}  0 ${dg} 0 0 ${p.g.toFixed(4)}  0 0 ${db} 0 ${p.b.toFixed(4)}  0 0 0 1 0`,
    );
  } else {
    // Light paper: direct affine remap [0..1] -> [ink..paper] (keeps natural image/text colors!)
    els.kpfStep1.setAttribute('values', '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0');
    els.kpfStep2.setAttribute('values', '0');
    const dr = (p.r - i.r).toFixed(4);
    const dg = (p.g - i.g).toFixed(4);
    const db = (p.b - i.b).toFixed(4);
    els.kpfStep3.setAttribute(
      'values',
      `${dr} 0 0 0 ${i.r.toFixed(4)}  0 ${dg} 0 0 ${i.g.toFixed(4)}  0 0 ${db} 0 ${i.b.toFixed(4)}  0 0 0 1 0`,
    );
  }

  root.classList.add('custom-paper-active');
  root.style.setProperty('--custom-paper-bg', info.paperHex);
  root.style.setProperty('--custom-ink-color', info.effectiveInk);
  root.style.setProperty('--hl-blend', info.isDarkPaper ? 'screen' : 'multiply');

  syncPaperPopoverUI(cfg, info);
  return info;
}

function formatContrastBadge(el, info, enabled) {
  if (!el) return;
  if (!enabled) {
    el.classList.remove('warn');
    el.textContent = 'Tema varsayılanı aktif. Özel kağıt rengi seçerek özelleştirebilirsin.';
    return;
  }
  if (info.autoAdjusted) {
    el.classList.add('warn');
    el.textContent = `Seçilen yazı rengi görünmeyecek kadar yakın (${info.rawRatio.toFixed(1)}:1) → Otomatik koruma uygulandı (${info.effectiveInk}, ${info.ratio.toFixed(1)}:1 ✓)`;
  } else {
    el.classList.remove('warn');
    el.textContent = `Kontrast: ${info.ratio.toFixed(1)}:1 ✓ · Yazı: ${info.effectiveInk}${info.autoInk ? ' (otomatik)' : ''}`;
  }
}

function syncPaperPopoverUI(cfg, info) {
  const enabled = Boolean(cfg.paperColorEnabled);
  els.popPaperEnabled.checked = enabled;
  els.popPaperColor.value = info.paperHex.toLowerCase();
  els.popInkColor.value = (info.autoInk ? info.effectiveInk : info.requestedInk).toLowerCase();
  els.popInkColor.disabled = info.autoInk;
  els.popAutoInk.checked = info.autoInk;
  for (const btn of els.popPaperPresets.querySelectorAll('.paper-preset')) {
    btn.classList.toggle('active', enabled && btn.dataset.paper.toUpperCase() === info.paperHex);
  }
  formatContrastBadge(els.popContrastBadge, info, enabled);
  if (els.popSessionFont) {
    els.popSessionFont.value = state.sessionFont.family || '';
  }
  if (els.popFontScaleLabel) {
    els.popFontScaleLabel.textContent = `${Math.round((state.sessionFont.scale || 1) * 100)}%`;
  }
  els.popFontReset?.classList.toggle('hidden', !isSessionFontActive());
  els.toolbarFontBadge?.classList.toggle('hidden', !isSessionFontActive());
  els.btnPaperColor?.classList.toggle('active', enabled || isSessionFontActive());
  applySharpnessToUI(normalizeSharpness(cfg.textSharpness));
}

const SHARPNESS_HINTS = {
  soft: 'Yumuşak kağıt hissi — uzun okumalarda göz yormaz, en düşük bellek kullanımı.',
  crisp: '2x yüksek çözünürlüklü vektör çizim — pürüzsüz ve net harf kenarları.',
  hd: '2.75x süper-örnekleme + keskinleştirme — küçük puntolar ve taranmış PDF’ler için jilet gibi net.',
};

function normalizeSharpness(val) {
  return val === 'soft' || val === 'hd' ? val : 'crisp';
}

function getCanvasRenderScale(viewport) {
  const mode = normalizeSharpness(state.config?.textSharpness);
  const baseDpr = window.devicePixelRatio || 1;
  let desired;
  let maxArea;
  if (mode === 'soft') {
    desired = Math.min(Math.max(baseDpr, 1.0), 1.5);
    maxArea = 10_000_000;
  } else if (mode === 'hd') {
    desired = Math.min(Math.max(baseDpr * 1.35, 2.75), 3.25);
    maxArea = 18_000_000;
  } else {
    desired = Math.min(Math.max(baseDpr, 2.0), 2.5);
    maxArea = 14_000_000;
  }
  const vpArea = Math.max(1, viewport.width * viewport.height);
  const areaCap = Math.sqrt(maxArea / vpArea);
  return Math.max(1.0, Math.min(desired, areaCap));
}

function applySharpnessToUI(mode) {
  const norm = normalizeSharpness(mode);
  document.documentElement.setAttribute('data-sharpness', norm);
  if (els.popSharpnessControl) {
    for (const btn of els.popSharpnessControl.querySelectorAll('.seg-btn')) {
      btn.classList.toggle('active', btn.dataset.sharpness === norm);
    }
  }
  if (els.popSharpnessHint) {
    els.popSharpnessHint.textContent = SHARPNESS_HINTS[norm];
  }
}

async function setTextSharpness(mode, save = true) {
  const norm = normalizeSharpness(mode);
  if (!state.config) return;
  const changed = state.config.textSharpness !== norm;
  state.config.textSharpness = norm;
  applySharpnessToUI(norm);
  if (save) {
    await window.kenarAPI.saveConfig(state.config);
  }
  if (!state.pdfDoc || !changed) return;

  const curIdx = Math.max(0, state.currentPage - 1);
  for (const pv of state.pageViews.values()) {
    pv.rendered = false;
  }
  const immediateTargets = [curIdx, curIdx - 1, curIdx + 1].filter((idx) => idx >= 0 && idx < state.pageCount);
  for (const idx of immediateTargets) {
    await ensurePageRendered(idx);
  }
}

function applySessionTypographyCSS() {
  if (!state.config) return;
  const activeFam = state.sessionFont.family;
  const scale = state.sessionFont.scale || 1;
  const baseNoteSize = state.config.noteFontSize ?? 13;
  const baseReadSize = state.config.readingFontSize ?? 18;
  document.documentElement.style.setProperty('--note-font', activeFam || state.config.noteFont || 'Georgia, serif');
  document.documentElement.style.setProperty('--note-font-size', `${Math.round(baseNoteSize * scale)}px`);
  document.documentElement.style.setProperty('--reading-font', activeFam || state.config.readingFont || 'Georgia, serif');
  document.documentElement.style.setProperty('--reading-font-size', `${Math.round(baseReadSize * scale)}px`);
}

function applySessionFontToCanvas(ctx, canvas, viewport, dpr, textContent, ocrWords = null) {
  if (!isSessionFontActive()) return 0;
  const cw = canvas.width;
  const ch = canvas.height;
  if (cw < 4 || ch < 4) return 0;

  let imgData;
  try {
    imgData = ctx.getImageData(0, 0, cw, ch);
  } catch {
    return 0;
  }
  const pixels = imgData.data;

  const sampleRunColors = (rawX0, rawY0, rawX1, rawY1) => {
    const px0 = Math.max(0, Math.min(cw - 2, rawX0));
    const py0 = Math.max(0, Math.min(ch - 2, rawY0));
    const px1 = Math.max(px0 + 2, Math.min(cw, rawX1));
    const py1 = Math.max(py0 + 2, Math.min(ch, rawY1));

    const perim = [];
    const stepX = Math.max(1, Math.floor((px1 - px0) / 28));
    const stepY = Math.max(1, Math.floor((py1 - py0) / 14));

    const pushPx = (x, y) => {
      const off = (y * cw + x) * 4;
      const r = pixels[off];
      const g = pixels[off + 1];
      const b = pixels[off + 2];
      perim.push({ r, g, b, lum: 0.2126 * r + 0.7152 * g + 0.0722 * b });
    };

    for (let x = px0; x < px1; x += stepX) {
      pushPx(x, py0);
      pushPx(x, py1 - 1);
    }
    for (let y = py0; y < py1; y += stepY) {
      pushPx(px0, y);
      pushPx(px1 - 1, y);
    }
    if (perim.length < 4) return null;

    perim.sort((a, b) => a.lum - b.lum);
    const mid = perim[Math.floor(perim.length * 0.5)];
    const iqr = perim[Math.floor(perim.length * 0.85)].lum - perim[Math.floor(perim.length * 0.15)].lum;
    // Skip solid-box erasing if text sits directly over a high-variance photo/illustration
    if (iqr > 68) return null;

    const bgR = mid.r;
    const bgG = mid.g;
    const bgB = mid.b;
    const bgLum = mid.lum;

    let maxDiff = 0;
    const inStrideX = Math.max(1, Math.floor((px1 - px0) / 48));
    const inStrideY = Math.max(1, Math.floor((py1 - py0) / 18));
    const candidates = [];

    for (let y = py0; y < py1; y += inStrideY) {
      const rowOff = y * cw;
      for (let x = px0; x < px1; x += inStrideX) {
        const off = (rowOff + x) * 4;
        const r = pixels[off];
        const g = pixels[off + 1];
        const b = pixels[off + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const diff = Math.abs(lum - bgLum);
        if (diff > 20) {
          if (diff > maxDiff) maxDiff = diff;
          candidates.push({ r, g, b, diff });
        }
      }
    }
    if (maxDiff < 20 || !candidates.length) return null;

    const threshold = maxDiff * 0.55;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let cnt = 0;
    for (const c of candidates) {
      if (c.diff >= threshold) {
        sumR += c.r;
        sumG += c.g;
        sumB += c.b;
        cnt++;
      }
    }
    if (!cnt) return null;

    return {
      bgR,
      bgG,
      bgB,
      inkR: Math.round(sumR / cnt),
      inkG: Math.round(sumG / cnt),
      inkB: Math.round(sumB / cnt),
    };
  };

  const runs = [];
  if (textContent && Array.isArray(textContent.items) && textContent.items.length > 0) {
    for (const item of textContent.items) {
      if (!item.str || !item.str.trim()) continue;
      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const angle = Math.atan2(tx[1], tx[0]);
      if (Math.abs(angle) > 0.03) continue;
      const style = textContent.styles?.[item.fontName] || {};
      if (style.vertical) continue;
      const fontHeight = Math.hypot(tx[2], tx[3]);
      if (fontHeight < 4.5 || fontHeight > 140) continue;

      const bx = tx[4];
      const by = tx[5];
      const targetW = item.width > 0 ? item.width * viewport.scale : fontHeight * item.str.length * 0.52;
      if (targetW < 1.5) continue;

      const colors = sampleRunColors(
        Math.floor((bx - 1) * dpr),
        Math.floor((by - fontHeight * 0.88) * dpr),
        Math.ceil((bx + targetW + 1) * dpr),
        Math.ceil((by + fontHeight * 0.25) * dpr),
      );
      if (!colors) continue;

      const fontMeta = `${item.fontName || ''} ${style.fontFamily || ''}`;
      runs.push({
        str: item.str,
        bx,
        by,
        fontHeight,
        targetW,
        isBold: /bold|black|heavy|demi|semibold/i.test(fontMeta),
        isItalic: /italic|oblique|inclined/i.test(fontMeta),
        ...colors,
      });
    }
  } else if (Array.isArray(ocrWords) && ocrWords.length > 0) {
    for (const w of ocrWords) {
      if (!w.text || !w.text.trim()) continue;
      const bx = w.x * viewport.width;
      const boxY = w.y * viewport.height;
      const boxH = w.h * viewport.height;
      const targetW = w.w * viewport.width;
      const by = boxY + boxH * 0.82;
      const fontHeight = Math.max(6, boxH * 0.90);

      const colors = sampleRunColors(
        Math.floor((bx - 1) * dpr),
        Math.floor((boxY - 1) * dpr),
        Math.ceil((bx + targetW + 1) * dpr),
        Math.ceil((boxY + boxH + 1) * dpr),
      );
      if (!colors) continue;

      runs.push({
        str: w.text,
        bx,
        by,
        fontHeight,
        targetW,
        isBold: false,
        isItalic: false,
        ...colors,
      });
    }
  }

  if (!runs.length) return 0;

  // Pass 1: Erase all original glyph boxes first so adjacent descenders/ascenders never clip each other
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  for (const r of runs) {
    ctx.fillStyle = `rgb(${r.bgR},${r.bgG},${r.bgB})`;
    ctx.fillRect(r.bx - 0.8, r.by - r.fontHeight * 0.86, r.targetW + 1.6, r.fontHeight * 1.11);
  }

  // Pass 2: Draw crisp replacement glyphs in the chosen session font
  const activeFamily = state.sessionFont.family || "Georgia, 'Times New Roman', serif";
  const isReflowDoc = state.docFormat === 'markdown' || state.docFormat === 'epub';
  const drawScale = isReflowDoc ? 1.0 : (state.sessionFont.scale || 1.0);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  for (const r of runs) {
    const sz = r.fontHeight * drawScale;
    ctx.font = `${r.isItalic ? 'italic ' : ''}${r.isBold ? '700 ' : '400 '}${sz.toFixed(2)}px ${activeFamily}`;
    ctx.fillStyle = `rgb(${r.inkR},${r.inkG},${r.inkB})`;
    const measured = ctx.measureText(r.str).width;
    if (measured <= 0.5) continue;

    let sx = 1;
    if (measured > r.targetW * 1.02) {
      sx = r.targetW / measured;
    } else if (r.str.length >= 4 && measured < r.targetW * 0.84) {
      sx = Math.min(1.15, r.targetW / measured);
    }

    if (Math.abs(sx - 1) > 0.015) {
      ctx.save();
      ctx.translate(r.bx, r.by);
      ctx.scale(sx, 1);
      ctx.fillText(r.str, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(r.str, r.bx, r.by);
    }
  }
  ctx.restore();
  return runs.length;
}

async function applySessionFontChange({ scaleChanged = false } = {}) {
  applySessionTypographyCSS();
  if (state.config) {
    syncPaperPopoverUI(state.config, resolveEffectivePaperColors(state.config));
  }
  if (!state.pdfDoc) return;

  const vc = els.viewerContainer;
  const prevMax = Math.max(1, vc.scrollHeight - vc.clientHeight);
  const scrollFraction = vc.scrollTop / prevMax;

  const isReflowDoc = state.docFormat === 'markdown' || state.docFormat === 'epub';
  if (isReflowDoc && scaleChanged && typeof window.kenarAPI.relayoutSession === 'function') {
    const seq = ++state.relayoutSeq;
    const res = await window.kenarAPI.relayoutSession({
      filePath: state.filePath,
      fontFamily: state.sessionFont.family,
      fontScale: state.sessionFont.scale,
    });
    if (seq !== state.relayoutSeq || !res) return;
    if (state.pdfDoc) {
      try { await state.pdfDoc.destroy(); } catch { /* ignore */ }
    }
    state.pdfDoc = await pdfjsLib.getDocument({ data: res.displayBytes }).promise;
    state.pageCount = state.pdfDoc.numPages;
    state.currentPage = Math.min(state.currentPage, state.pageCount);
    state.docOutline = res.outline || state.docOutline;
    els.pageCount.textContent = String(state.pageCount);
    els.pageInput.max = String(state.pageCount);
    els.pageInput.value = String(state.currentPage);
    await buildPagePlaceholders();
    await loadOutline();
    const nextMax = Math.max(0, vc.scrollHeight - vc.clientHeight);
    vc.scrollTop = Math.round(scrollFraction * nextMax);
    return;
  }

  // Re-render visible & cached pages in-place without losing scroll position
  const curIdx = Math.max(0, state.currentPage - 1);
  for (const pv of state.pageViews.values()) {
    pv.rendered = false;
  }
  const immediateTargets = [curIdx, curIdx - 1, curIdx + 1].filter((idx) => idx >= 0 && idx < state.pageCount);
  for (const idx of immediateTargets) {
    await ensurePageRendered(idx);
  }
}

window.__kenarPaperInspect = () => ({
  enabled: Boolean(state.config?.paperColorEnabled),
  resolved: resolveEffectivePaperColors(state.config || {}),
  hasClass: document.documentElement.classList.contains('custom-paper-active'),
  step1: els.kpfStep1?.getAttribute('values'),
  step2: els.kpfStep2?.getAttribute('values'),
  step3: els.kpfStep3?.getAttribute('values'),
});
window.__kenarApplyPaperTest = (partial) => {
  Object.assign(state.config, partial);
  return applyPaperColorToDOM(state.config);
};
window.__cemReadSmokeExtra = async () => {
  const beforeCount = state.annotations.length;
  // Test region drawing shortcut on page 0 (simulates scanned/image PDF region drag)
  state.activeRegion = { pageIndex: 0, rect: { x: 0.12, y: 0.45, w: 0.55, h: 0.04 } };
  renderActiveRegion();
  const marqueeVisible = document.querySelectorAll('.region-marquee').length;
  const ulShortcut = (state.config?.shortcuts || []).find((s) => s.type === 'underline');
  if (ulShortcut) applyShortcutAction(ulShortcut);
  const afterRegionCount = state.annotations.length;

  // Test Fill & Sign (FreeText + Checkmark Stamp) & Vocab dotted underline
  placeFillElement(0, 0.2, 0.5);
  state.fillTool = 'freetext';
  placeFillElement(0, 0.2, 0.55);
  const freetextCount = document.querySelectorAll('.freetext-box').length;
  state.fillTool = 'check';
  placeFillElement(0, 0.5, 0.55);
  const stampCount = document.querySelectorAll('.stamp-box').length;
  setFillTool('none');

  const aiHiddenByDefault = els.popAiExplain.classList.contains('hidden');

  // Test 2-page spread view switch
  if (state.pageCount >= 2) {
    await setViewMode('double');
  }
  const spreads = document.querySelectorAll('.page-spread').length;
  const doubleClass = els.pagesContainer.classList.contains('view-double');
  await setViewMode('single');
  // Test word-by-word selection on OCR spans if this is a scanned PDF!
  const ocrSpans = document.querySelectorAll('.textLayer .ocr-word');
  let ocrHighlightedWord = null;
  if (ocrSpans.length > 0) {
    const targetSpan = ocrSpans[0];
    const range = document.createRange();
    range.selectNodeContents(targetSpan);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const selCheck = getSelectionInfo();
    if (selCheck && selCheck.selectedText) {
      ocrHighlightedWord = selCheck.selectedText;
      const hlSc = (state.config?.shortcuts || []).find((s) => s.type === 'highlight');
      if (hlSc) applyShortcutAction(hlSc);
    }
  }

  // Verify session font switching & responsive ribbon wrapping
  state.sessionFont.family = 'Verdana, Geneva, sans-serif';
  state.sessionFont.scale = 1.1;
  await applySessionFontChange({ scaleChanged: true });
  const sessionFontActive = !els.toolbarFontBadge.classList.contains('hidden');
  state.sessionFont.family = '';
  state.sessionFont.scale = 1.0;
  await applySessionFontChange({ scaleChanged: true });
  const ribbonResponsiveWrap = getComputedStyle(els.ribbonChips).flexWrap === 'wrap';

  // Verify 3-level Text Sharpness rendering & Print dry-run
  const prevSharp = normalizeSharpness(state.config?.textSharpness);
  await setTextSharpness('soft', false);
  const softCanvasW = state.pageViews.get(0)?.canvas?.width || 0;
  await setTextSharpness('hd', false);
  const hdCanvasW = state.pageViews.get(0)?.canvas?.width || 0;
  const hdAttr = document.documentElement.getAttribute('data-sharpness');
  await setTextSharpness(prevSharp, false);

  const printAnnotated = typeof window.kenarAPI.printPdf === 'function'
    ? await window.kenarAPI.printPdf({
        filePath: state.filePath,
        includeAnnotations: true,
        annotations: state.annotations.filter((a) => !a.ephemeral),
        formValues: state.formValues,
        author: state.config?.author || 'Okuyucu',
        pageRange: '1',
        dryRun: true,
      })
    : null;
  const printClean = typeof window.kenarAPI.printPdf === 'function'
    ? await window.kenarAPI.printPdf({
        filePath: state.filePath,
        includeAnnotations: false,
        pageRange: '1',
        dryRun: true,
      })
    : null;

  return {
    beforeCount,
    marqueeVisible,
    afterRegionCount,
    ocrWordCount: ocrSpans.length,
    ocrHighlightedWord,
    freetextCount,
    stampCount,
    aiHiddenByDefault,
    spreads,
    doubleClass,
    sessionFontActive,
    ribbonResponsiveWrap,
    sharpnessTest: { softCanvasW, hdCanvasW, hdAttr, scaledUp: hdCanvasW > softCanvasW },
    printTest: {
      annotatedOk: Boolean(printAnnotated?.ok && printAnnotated?.pageCount === 1 && printAnnotated?.byteLength > 500),
      cleanOk: Boolean(printClean?.ok && printClean?.pageCount === 1 && printClean?.byteLength > 500),
    },
    docFormat: state.docFormat,
  };
};

function updateWindowTitle() {
  if (!state.fileName) {
    window.kenarAPI.setWindowTitle('CemRead - ReadLikeCem');
  } else {
    window.kenarAPI.setWindowTitle(`${state.dirty ? '● ' : ''}CemRead - ReadLikeCem — ${state.fileName}`);
  }
  els.dirtyDot.classList.toggle('hidden', !state.dirty);
}

function markDirty(triggerAutosave = true) {
  state.dirty = true;
  updateWindowTitle();
  if (triggerAutosave && state.config?.autoSave && state.filePath) {
    clearTimeout(state.autoSaveTimer);
    state.autoSaveTimer = setTimeout(() => saveCurrentPdf(true), 900);
  }
}

function pushUndo() {
  const cleanSnapshot = state.annotations.filter((a) => !a.ephemeral);
  state.undoStack.push(cloneAnnotations(cleanSnapshot));
  if (state.undoStack.length > 60) state.undoStack.shift();
  state.redoStack = [];
  updateUndoRedoButtons();
}

function updateUndoRedoButtons() {
  els.btnUndo.disabled = state.undoStack.length === 0;
  els.btnRedo.disabled = state.redoStack.length === 0;
}

function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(cloneAnnotations(state.annotations));
  state.annotations = state.undoStack.pop();
  updateUndoRedoButtons();
  markDirty();
  refreshAllRenderedAnnotations();
  renderSidebarAnnotations();
  showToast('Geri alındı');
}

function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(cloneAnnotations(state.annotations));
  state.annotations = state.redoStack.pop();
  updateUndoRedoButtons();
  markDirty();
  refreshAllRenderedAnnotations();
  renderSidebarAnnotations();
  showToast('Yinelendi');
}

// ---------------------------------------------------------------------------
// Config & Theme Application
// ---------------------------------------------------------------------------
function applyConfigToUI(cfg) {
  state.config = cfg;
  document.documentElement.setAttribute('data-theme', cfg.theme || 'sepia');
  document.documentElement.style.setProperty('--page-brightness', `${cfg.pageBrightness ?? 98}%`);
  document.documentElement.style.setProperty('--page-contrast', `${cfg.pageContrast ?? 100}%`);
  document.documentElement.style.setProperty('--ui-font', cfg.uiFont || "'Segoe UI', system-ui, sans-serif");
  applySessionTypographyCSS();

  els.themeSelect.value = cfg.theme || 'sepia';
  els.readingFontSelect.value = cfg.readingFont || 'Georgia, serif';
  els.readingFontSizeLabel.textContent = `${cfg.readingFontSize ?? 18}px`;

  setNoteVisibilityUI(cfg.noteVisibility || 'pinned');
  setViewModeUI(cfg.viewMode || 'single');
  applySharpnessToUI(normalizeSharpness(cfg.textSharpness));
  applyPaperColorToDOM(cfg);
  const aiEnabled = Boolean(cfg.ai?.provider && cfg.ai.provider !== 'off');
  els.popAiExplain.classList.toggle('hidden', !aiEnabled);
  renderShortcutRibbon();
  renderRecentFiles();
}

function setViewModeUI(mode) {
  for (const btn of els.viewModeControl.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('active', btn.dataset.view === mode);
  }
}

function setRegionMode(enabled) {
  state.regionMode = Boolean(enabled);
  document.documentElement.classList.toggle('region-mode-active', state.regionMode);
  els.btnRegionMode.classList.toggle('active', state.regionMode);
  if (!state.regionMode) clearActiveRegion();
}

function clearActiveRegion() {
  state.activeRegion = null;
  for (const pv of state.pageViews.values()) {
    if (pv.regionLayer) pv.regionLayer.innerHTML = '';
  }
}

function renderActiveRegion() {
  for (const pv of state.pageViews.values()) {
    if (pv.regionLayer) pv.regionLayer.innerHTML = '';
  }
  const ar = state.activeRegion;
  if (!ar) return;
  const pv = state.pageViews.get(ar.pageIndex);
  if (!pv || !pv.regionLayer) return;

  const box = document.createElement('div');
  box.className = 'region-marquee';
  box.style.left = `${ar.rect.x * pv.width}px`;
  box.style.top = `${ar.rect.y * pv.height}px`;
  box.style.width = `${ar.rect.w * pv.width}px`;
  box.style.height = `${ar.rect.h * pv.height}px`;

  const hint = document.createElement('div');
  hint.className = 'region-marquee-hint';
  hint.textContent = 'Tek harfe bas (Q/W/E/R boya · A/S/D/F alt çiz · N not · Esc iptal)';
  box.appendChild(hint);

  pv.regionLayer.appendChild(box);
}

function setNoteVisibilityUI(mode) {
  for (const btn of els.noteVisControl.querySelectorAll('.seg-btn')) {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  }
}

function renderShortcutRibbon() {
  els.ribbonChips.innerHTML = '';
  const aiEnabled = Boolean(state.config?.ai?.provider && state.config.ai.provider !== 'off');
  const shortcuts = (state.config?.shortcuts || []).filter((sc) => {
    if ((sc.type === 'ai_translate' || sc.type === 'ai_explain') && !aiEnabled) return false;
    return true;
  });

  const groupOf = (type) => {
    if (type === 'highlight') return 'hl';
    if (type === 'underline' || type === 'strikeout') return 'line';
    if (type === 'ai_translate' || type === 'ai_explain') return 'ai';
    return 'action';
  };
  const shortLabel = {
    note: 'Not',
    vocab: 'Lügat',
    ai_translate: 'Çevir',
    ai_explain: 'Yorumla',
  };

  let prevGroup = null;
  for (const sc of shortcuts) {
    const grp = groupOf(sc.type);
    if (prevGroup && prevGroup !== grp) {
      const sep = document.createElement('span');
      sep.className = 'ribbon-sep';
      els.ribbonChips.appendChild(sep);
    }
    prevGroup = grp;

    const isCompactColorChip = sc.type === 'highlight' || sc.type === 'underline' || sc.type === 'strikeout';
    const chip = document.createElement('button');
    chip.className = `shortcut-chip ${isCompactColorChip ? 'compact-chip' : ''}`;
    chip.title = `${sc.label || sc.type} — Tuş: [${formatKeyLabel(sc.key)}]`;

    const kbd = document.createElement('span');
    kbd.className = 'shortcut-key-kbd';
    kbd.textContent = formatKeyLabel(sc.key);

    const swatch = document.createElement('span');
    if (sc.type === 'underline') {
      swatch.className = 'shortcut-swatch underline-swatch';
      swatch.style.background = sc.color;
    } else if (sc.type === 'strikeout') {
      swatch.className = 'shortcut-swatch strike-swatch';
      swatch.style.background = sc.color;
    } else if (sc.type === 'vocab') {
      swatch.className = 'shortcut-swatch dotted-swatch';
      swatch.style.color = sc.color || '#0D9488';
    } else {
      swatch.className = 'shortcut-swatch';
      swatch.style.background = sc.color;
    }

    if (isCompactColorChip) {
      chip.append(kbd, swatch);
    } else {
      const text = document.createElement('span');
      text.className = 'chip-text';
      text.textContent = shortLabel[sc.type] || sc.label || sc.type;
      chip.append(kbd, swatch, text);
    }

    chip.addEventListener('mousedown', (e) => {
      e.preventDefault();
      applyShortcutAction(sc);
    });
    els.ribbonChips.appendChild(chip);
  }
}

function renderRecentFiles() {
  const list = state.config?.recentFiles || [];
  if (!list.length) {
    els.recentFilesBox.classList.add('hidden');
    return;
  }
  els.recentFilesBox.classList.remove('hidden');
  els.recentFilesList.innerHTML = '';
  for (const fp of list) {
    const li = document.createElement('li');
    const name = fp.split(/[\\/]/).pop();
    li.innerHTML = `<span>📄 ${escapeHtml(name)}</span><span class="recent-path">${escapeHtml(fp)}</span>`;
    li.addEventListener('click', () => loadPdfFromPath(fp));
    els.recentFilesList.appendChild(li);
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// PDF Loading & Rendering
// ---------------------------------------------------------------------------
async function openPdfDialog() {
  try {
    const res = await window.kenarAPI.openFileDialog();
    if (!res) return;
    await mountOpenedPdf(res);
  } catch (err) {
    showToast(`PDF açılamadı: ${err.message}`, 3500);
  }
}

async function loadPdfFromPath(filePath) {
  try {
    const res = await window.kenarAPI.openPdfByPath(filePath);
    if (!res) return;
    await mountOpenedPdf(res);
  } catch (err) {
    showToast(`Dosya açılamadı: ${err.message}`, 3500);
  }
}

async function mountOpenedPdf(payload) {
  hideAnnotPopover();
  dismissEphemeralNotes();
  if (state.pdfDoc) {
    try { await state.pdfDoc.destroy(); } catch { /* ignore */ }
  }

  state.docSessionId += 1;
  state.ocrCache.clear();
  state.ocrInFlight.clear();
  state.filePath = payload.filePath;
  state.fileName = payload.fileName;
  const lowerName = (payload.fileName || '').toLowerCase();
  state.docFormat = payload.format || (
    lowerName.endsWith('.epub')
      ? 'epub'
      : (lowerName.endsWith('.md') || lowerName.endsWith('.markdown'))
        ? 'markdown'
        : 'pdf'
  );
  state.docOutline = payload.outline || null;
  state.annotations = payload.annotations || [];
  state.formFields = payload.formFields || [];
  state.formValues = {};
  for (const ff of state.formFields) {
    state.formValues[ff.id] = ff.value;
  }
  state.openUnpinnedIds.clear();
  state.undoStack = [];
  state.redoStack = [];
  state.dirty = false;
  state.activeRegion = null;
  state.imagePageHintShown = false;
  setFillTool('none');
  state.zoom = state.config?.defaultZoom || 1.25;
  state.searchMatches = [];
  state.searchIndex = -1;

  const loadingTask = pdfjsLib.getDocument({ data: payload.displayBytes });
  state.pdfDoc = await loadingTask.promise;
  state.pageCount = state.pdfDoc.numPages;
  state.currentPage = 1;

  // In double-page mode, auto-fit nicely so 2 pages show cleanly in 1 frame
  if (state.config?.viewMode === 'double' && state.pageCount > 1) {
    const first = await state.pdfDoc.getPage(1);
    const baseVp = first.getViewport({ scale: 1 });
    const avail = Math.max(460, els.viewerContainer.clientWidth - 570);
    state.zoom = Math.max(0.55, Math.min(1.25, Math.round((avail / (baseVp.width * 2)) * 100) / 100));
  }

  els.welcomeScreen.classList.add('hidden');
  els.pagesContainer.classList.remove('hidden');
  enableDocumentControls(true);
  els.pageCount.textContent = String(state.pageCount);
  els.pageInput.max = String(state.pageCount);
  els.pageInput.value = '1';
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;

  updateWindowTitle();
  updateUndoRedoButtons();
  await buildPagePlaceholders();
  await loadOutline();
  renderSidebarAnnotations();
  await refreshGlobalVocab();
  state.config = await window.kenarAPI.getConfig();
  renderRecentFiles();
  const fmtBadge = state.docFormat === 'epub' ? 'EPUB' : state.docFormat === 'markdown' ? 'MD' : 'PDF';
  const formMsg = state.formFields.length ? ` · ${state.formFields.length} form alanı` : '';
  showToast(`${state.fileName} (${fmtBadge}) açıldı · ${state.annotations.length} kayıt${formMsg}`);
}

function enableDocumentControls(enabled) {
  for (const el of [
    els.btnSave, els.btnSaveAs, els.btnPrint, els.btnPrevPage, els.btnNextPage, els.pageInput,
    els.btnZoomOut, els.btnZoomIn, els.btnZoomFit, els.btnRegionMode, els.btnFillToggle,
    els.btnAddNote, els.btnReadingMode, els.btnSearch,
  ]) {
    el.disabled = !enabled;
  }
}

async function buildPagePlaceholders() {
  if (state.pageObserver) {
    state.pageObserver.disconnect();
  }
  state.pageViews.clear();
  clearActiveRegion();
  els.pagesContainer.innerHTML = '';

  const isDouble = state.config?.viewMode === 'double' && state.pageCount > 1;
  els.pagesContainer.classList.toggle('view-double', isDouble);

  const firstPage = await state.pdfDoc.getPage(1);
  const defaultVp = firstPage.getViewport({ scale: state.zoom });

  let currentSpread = null;

  for (let p = 0; p < state.pageCount; p++) {
    const stage = document.createElement('div');
    stage.className = 'page-stage';
    if (isDouble) {
      stage.classList.add(p % 2 === 0 ? 'spread-left' : 'spread-right');
    }
    stage.dataset.pageIndex = String(p);

    const shell = document.createElement('div');
    shell.className = 'page-shell';
    shell.style.width = `${defaultVp.width}px`;
    shell.style.height = `${defaultVp.height}px`;

    const canvas = document.createElement('canvas');
    canvas.className = 'pdf-canvas';

    const searchLayer = document.createElement('div');
    searchLayer.className = 'search-layer';

    const annotLayer = document.createElement('div');
    annotLayer.className = 'annot-layer';

    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';

    const regionLayer = document.createElement('div');
    regionLayer.className = 'region-layer';

    const formLayer = document.createElement('div');
    formLayer.className = 'form-layer';

    const numBadge = document.createElement('div');
    numBadge.className = 'page-num-badge';
    numBadge.textContent = `Sayfa ${p + 1}`;

    shell.append(canvas, searchLayer, annotLayer, textLayer, formLayer, regionLayer, numBadge);

    const leaderSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    leaderSvg.setAttribute('class', 'leader-svg');

    const notesLayer = document.createElement('div');
    notesLayer.className = 'margin-notes-layer';

    stage.append(shell, leaderSvg, notesLayer);

    // Double-click in outer margin lane to drop a quick margin note at that exact height!
    stage.addEventListener('dblclick', (e) => {
      if (e.target !== stage && e.target !== notesLayer) return;
      const shellRect = shell.getBoundingClientRect();
      let side = e.clientX < shellRect.left ? 'left' : 'right';
      if (isDouble) {
        side = p % 2 === 0 ? 'left' : 'right';
      }
      const relY = Math.max(0.03, Math.min(0.95, (e.clientY - shellRect.top) / shellRect.height));
      const anchorX = side === 'left' ? 0.04 : 0.96;
      createMarginNote(p, { x: anchorX, y: relY }, side, [], '');
    });

    // Fill & Sign placement on click (FreeText, Checkmark, Cross, Signature)
    shell.addEventListener('click', (e) => {
      if (state.fillTool === 'none') return;
      if (e.target.closest('.freetext-box') || e.target.closest('.stamp-box') || e.target.closest('.acro-field') || e.target.closest('.acro-checkbox')) return;
      e.stopPropagation();
      const shellRect = shell.getBoundingClientRect();
      const nx = Math.max(0.01, Math.min(0.95, (e.clientX - shellRect.left) / shellRect.width));
      const ny = Math.max(0.01, Math.min(0.95, (e.clientY - shellRect.top) / shellRect.height));
      placeFillElement(p, nx, ny);
    });

    // Region drag selection for scanned/image PDFs, active Region Mode, or Alt+Drag on any page
    shell.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || state.fillTool !== 'none') return;
      const pv = state.pageViews.get(p);
      const shouldRegionDrag = state.regionMode || e.altKey || Boolean(pv?.isImagePage);
      if (!shouldRegionDrag) return;
      if (!e.altKey && (e.target.closest('.annot-rect') || e.target.closest('.annot-anchor-dot'))) return;

      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      hideAnnotPopover();

      const shellRect = shell.getBoundingClientRect();
      const startX = Math.max(0, Math.min(shellRect.width, e.clientX - shellRect.left));
      const startY = Math.max(0, Math.min(shellRect.height, e.clientY - shellRect.top));

      clearActiveRegion();
      const draftBox = document.createElement('div');
      draftBox.className = 'region-marquee';
      regionLayer.appendChild(draftBox);

      let curX = startX;
      let curY = startY;

      const updateBox = () => {
        const left = Math.min(startX, curX);
        const top = Math.min(startY, curY);
        const width = Math.abs(curX - startX);
        const height = Math.abs(curY - startY);
        draftBox.style.left = `${left}px`;
        draftBox.style.top = `${top}px`;
        draftBox.style.width = `${width}px`;
        draftBox.style.height = `${height}px`;
      };

      const onMove = (mv) => {
        curX = Math.max(0, Math.min(shellRect.width, mv.clientX - shellRect.left));
        curY = Math.max(0, Math.min(shellRect.height, mv.clientY - shellRect.top));
        updateBox();
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const left = Math.min(startX, curX);
        const top = Math.min(startY, curY);
        const width = Math.abs(curX - startX);
        const height = Math.abs(curY - startY);

        if (width < 6 && height < 4) {
          clearActiveRegion();
          return;
        }

        // Allow thin horizontal drags on scanned lines to produce clean underline/highlight rects
        const minH = Math.max(height, 10);
        state.activeRegion = {
          pageIndex: p,
          rect: {
            x: left / shellRect.width,
            y: Math.max(0, (top - (minH - height) / 2)) / shellRect.height,
            w: Math.max(width, 10) / shellRect.width,
            h: minH / shellRect.height,
          },
        };
        renderActiveRegion();
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    if (isDouble) {
      if (p % 2 === 0) {
        currentSpread = document.createElement('div');
        currentSpread.className = 'page-spread';
        els.pagesContainer.appendChild(currentSpread);
      }
      currentSpread.appendChild(stage);
    } else {
      els.pagesContainer.appendChild(stage);
    }

    state.pageViews.set(p, {
      pageIndex: p,
      stage,
      shell,
      canvas,
      searchLayer,
      annotLayer,
      textLayer,
      formLayer,
      regionLayer,
      leaderSvg,
      notesLayer,
      rendered: false,
      rendering: false,
      isImagePage: false,
      width: defaultVp.width,
      height: defaultVp.height,
    });
  }

  state.pageObserver = new IntersectionObserver(
    (entries) => {
      let bestPage = null;
      let bestRatio = 0;
      for (const entry of entries) {
        const idx = Number(entry.target.dataset.pageIndex);
        if (entry.isIntersecting) {
          ensurePageRendered(idx);
          // Pre-render immediate neighbors for smooth scrolling (including spread pair)
          if (idx + 1 < state.pageCount) ensurePageRendered(idx + 1);
          if (idx + 2 < state.pageCount) ensurePageRendered(idx + 2);
          if (idx - 1 >= 0) ensurePageRendered(idx - 1);
          if (entry.intersectionRatio > bestRatio) {
            bestRatio = entry.intersectionRatio;
            bestPage = idx + 1;
          }
        }
      }
      if (bestPage && bestPage !== state.currentPage) {
        state.currentPage = bestPage;
        els.pageInput.value = String(bestPage);
      }
    },
    { root: els.viewerContainer, rootMargin: '500px 0px', threshold: [0, 0.25, 0.6] },
  );

  for (const pv of state.pageViews.values()) {
    state.pageObserver.observe(pv.stage);
  }
  await ensurePageRendered(0);
  if (isDouble && state.pageCount > 1) {
    await ensurePageRendered(1);
  }
}

async function ensurePageRendered(pageIndex) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv || pv.rendered || pv.rendering || !state.pdfDoc) return;
  pv.rendering = true;

  try {
    const page = await state.pdfDoc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: state.zoom });
    const renderScale = getCanvasRenderScale(viewport);

    pv.width = viewport.width;
    pv.height = viewport.height;
    pv.shell.style.width = `${viewport.width}px`;
    pv.shell.style.height = `${viewport.height}px`;

    pv.canvas.width = Math.max(1, Math.floor(viewport.width * renderScale));
    pv.canvas.height = Math.max(1, Math.floor(viewport.height * renderScale));
    pv.canvas.style.width = `${viewport.width}px`;
    pv.canvas.style.height = `${viewport.height}px`;

    const ctx = pv.canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    await page.render({
      canvasContext: ctx,
      viewport,
      transform: renderScale !== 1 ? [renderScale, 0, 0, renderScale, 0, 0] : null,
    }).promise;

    // Render crisp PDF.js v5 TextLayer
    pv.textLayer.innerHTML = '';
    pv.textLayer.style.setProperty('--scale-factor', String(viewport.scale));
    pv.textLayer.style.setProperty('--total-scale-factor', String(viewport.scale));
    const textContent = await page.getTextContent();
    const hasText = textContent.items.some((it) => it.str && it.str.trim().length > 0);

    if (hasText) {
      pv.isImagePage = false;
      pv.shell.classList.remove('image-page');
      if (isSessionFontActive()) {
        applySessionFontToCanvas(ctx, pv.canvas, viewport, renderScale, textContent, null);
      }
      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: pv.textLayer,
        viewport,
      });
      await textLayer.render();
    } else if (state.ocrCache.has(pageIndex)) {
      // Cached OCR words available immediately (e.g., after zooming or switching Tek/Çift)!
      const cached = state.ocrCache.get(pageIndex);
      if (isSessionFontActive()) {
        applySessionFontToCanvas(ctx, pv.canvas, viewport, renderScale, null, cached.words);
      }
      mountOcrWordsToTextLayer(pv, cached.words);
    } else {
      // Scanned / image-only page: kick off automatic background Turkish+English word-by-word OCR!
      pv.isImagePage = true;
      pv.shell.classList.add('image-page');
      ensurePageOcr(pageIndex);
    }

    pv.rendered = true;
    renderPageAnnotations(pageIndex);
    renderPageFormFields(pageIndex);
    renderPageSearchHighlights(pageIndex);
    if (state.activeRegion?.pageIndex === pageIndex) renderActiveRegion();
  } catch (err) {
    console.error(`Sayfa ${pageIndex + 1} render hatası:`, err);
  } finally {
    pv.rendering = false;
  }
}

function mountOcrWordsToTextLayer(pv, words) {
  if (!pv || !pv.textLayer) return;
  pv.textLayer.innerHTML = '';
  if (!Array.isArray(words) || words.length === 0) {
    pv.isImagePage = true;
    pv.shell.classList.add('image-page');
    return;
  }

  // Word-by-word selection active! (User can still use Bölge button or Alt+Drag for box regions)
  pv.isImagePage = false;
  pv.shell.classList.remove('image-page');

  const frag = document.createDocumentFragment();
  const entries = [];
  for (const w of words) {
    const span = document.createElement('span');
    span.className = 'ocr-word';
    const pxW = Math.max(4, w.w * pv.width);
    const pxH = Math.max(8, w.h * pv.height);
    span.style.left = `${w.x * pv.width}px`;
    span.style.top = `${w.y * pv.height}px`;
    span.style.height = `${pxH}px`;
    span.style.fontSize = `${Math.max(7, pxH * 0.86)}px`;
    span.textContent = `${w.text} `;
    frag.appendChild(span);
    entries.push({ span, targetW: pxW });
  }
  pv.textLayer.appendChild(frag);

  // Stretch each invisible word span horizontally to match its exact printed word bounding box
  for (const { span, targetW } of entries) {
    const naturalW = span.offsetWidth;
    if (naturalW > 1) {
      span.style.transform = `scaleX(${(targetW / naturalW).toFixed(3)})`;
    }
  }
}

async function ensurePageOcr(pageIndex) {
  if (state.ocrCache.has(pageIndex)) return state.ocrCache.get(pageIndex);
  if (state.ocrInFlight.has(pageIndex)) return state.ocrInFlight.get(pageIndex);

  const sessionAtStart = state.docSessionId;
  const pv = state.pageViews.get(pageIndex);
  let badge = null;
  if (pv?.shell) {
    badge = document.createElement('div');
    badge.className = 'ocr-status-pill';
    badge.textContent = '🔍 Kelimeler taranıyor (OCR)...';
    pv.shell.appendChild(badge);
  }

  const promise = (async () => {
    try {
      const res = await window.kenarAPI.ocrPage(pageIndex, state.filePath);
      if (state.docSessionId !== sessionAtStart) return { words: [], lines: [] };
      const data = {
        words: Array.isArray(res?.words) ? res.words : [],
        lines: Array.isArray(res?.lines) ? res.lines : [],
      };
      state.ocrCache.set(pageIndex, data);
      const livePv = state.pageViews.get(pageIndex);
      if (livePv && livePv.rendered) {
        if (isSessionFontActive()) {
          livePv.rendered = false;
          await ensurePageRendered(pageIndex);
        } else {
          mountOcrWordsToTextLayer(livePv, data.words);
          renderPageSearchHighlights(pageIndex);
        }
      }
      if (data.words.length > 0 && !state.imagePageHintShown) {
        state.imagePageHintShown = true;
      }
      return data;
    } catch (err) {
      console.warn('OCR hatası:', err);
      return { words: [], lines: [] };
    } finally {
      badge?.remove();
      state.ocrInFlight.delete(pageIndex);
    }
  })();

  state.ocrInFlight.set(pageIndex, promise);
  return promise;
}

async function setZoom(newZoom, immediate = true) {
  if (!state.pdfDoc) return;
  const clamped = Math.max(0.35, Math.min(3.0, Math.round(newZoom * 100) / 100));
  if (clamped === state.zoom && !state.zoomCommitTimer) return;
  state.zoom = clamped;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;

  const applyRebuild = async () => {
    state.zoomCommitTimer = null;
    const vc = els.viewerContainer;
    const prevMax = Math.max(1, vc.scrollHeight - vc.clientHeight);
    const scrollFraction = vc.scrollTop / prevMax;
    await buildPagePlaceholders();
    const nextMax = Math.max(0, vc.scrollHeight - vc.clientHeight);
    vc.scrollTop = Math.round(scrollFraction * nextMax);
  };

  if (immediate) {
    clearTimeout(state.zoomCommitTimer);
    await applyRebuild();
  } else {
    clearTimeout(state.zoomCommitTimer);
    state.zoomCommitTimer = setTimeout(applyRebuild, 95);
  }
}

async function fitPageWidth() {
  if (!state.pdfDoc) return;
  const page = await state.pdfDoc.getPage(state.currentPage);
  const baseVp = page.getViewport({ scale: 1 });
  const cw = els.viewerContainer.clientWidth;
  const isDouble = state.config?.viewMode === 'double' && state.pageCount > 1 && cw >= 720;
  const marginAllowance = cw >= 1180 ? 580 : cw >= 860 ? 290 : 28;
  const avail = Math.max(220, cw - marginAllowance);
  if (isDouble) {
    await setZoom(avail / (baseVp.width * 2));
  } else {
    await setZoom(avail / baseVp.width);
  }
}

async function setViewMode(mode) {
  const next = mode === 'double' ? 'double' : 'single';
  state.config.viewMode = next;
  setViewModeUI(next);
  await window.kenarAPI.saveConfig(state.config);
  if (!state.pdfDoc) return;

  const anchorPage = state.currentPage;
  const isDouble = next === 'double' && state.pageCount > 1;
  if (isDouble) {
    const page = await state.pdfDoc.getPage(anchorPage);
    const baseVp = page.getViewport({ scale: 1 });
    const avail = Math.max(460, els.viewerContainer.clientWidth - 570);
    const fitScale = Math.max(0.55, Math.min(1.25, Math.round((avail / (baseVp.width * 2)) * 100) / 100));
    if (state.zoom > fitScale) {
      state.zoom = fitScale;
      els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
    }
  }
  await buildPagePlaceholders();
  scrollToPage(anchorPage);
  showToast(next === 'double' ? 'Çift sayfa görünümü (1 karede 2 sayfa)' : 'Tek sayfa görünümü', 1500);
}

function scrollToPage(pageNum) {
  const clamped = Math.max(1, Math.min(state.pageCount, pageNum));
  state.currentPage = clamped;
  els.pageInput.value = String(clamped);
  const pv = state.pageViews.get(clamped - 1);
  if (pv) {
    pv.stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ensurePageRendered(clamped - 1);
  }
}

// ---------------------------------------------------------------------------
// Text Selection -> Clean Merged Normalized Rects
// ---------------------------------------------------------------------------
function getSelectionInfo() {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
    const selectedText = sel.toString().trim();
    if (selectedText) {
      const range = sel.getRangeAt(0);
      const findStage = (n) => {
        const el = n?.nodeType === Node.TEXT_NODE ? n.parentElement : n;
        return el?.closest?.('.page-stage') || null;
      };
      const stage = findStage(range.commonAncestorContainer) || findStage(range.startContainer) || findStage(range.endContainer);
      const pageIndex = stage ? Number(stage.dataset.pageIndex) : -1;
      const pv = state.pageViews.get(pageIndex);
      if (pv) {
        const shellRect = pv.shell.getBoundingClientRect();
        if (shellRect.width > 0 && shellRect.height > 0) {
          const rawRects = Array.from(range.getClientRects())
            .filter((r) => r.width > 1.5 && r.height > 2)
            .map((r) => ({
              left: Math.max(shellRect.left, r.left),
              right: Math.min(shellRect.right, r.right),
              top: Math.max(shellRect.top, r.top),
              bottom: Math.min(shellRect.bottom, r.bottom),
            }))
            .filter((r) => r.right - r.left > 1.5 && r.bottom - r.top > 2);

          if (rawRects.length) {
            rawRects.sort((a, b) => (Math.abs(a.top - b.top) < 4 ? a.left - b.left : a.top - b.top));
            const merged = [];
            for (const r of rawRects) {
              const last = merged[merged.length - 1];
              if (
                last &&
                Math.abs(last.top - r.top) < Math.max(5, (last.bottom - last.top) * 0.45) &&
                Math.abs(last.bottom - r.bottom) < Math.max(5, (last.bottom - last.top) * 0.45) &&
                r.left <= last.right + 8
              ) {
                last.left = Math.min(last.left, r.left);
                last.right = Math.max(last.right, r.right);
                last.top = Math.min(last.top, r.top);
                last.bottom = Math.max(last.bottom, r.bottom);
              } else {
                merged.push({ ...r });
              }
            }

            const normRects = merged.map((r) => ({
              x: (r.left - shellRect.left) / shellRect.width,
              y: (r.top - shellRect.top) / shellRect.height,
              w: (r.right - r.left) / shellRect.width,
              h: (r.bottom - r.top) / shellRect.height,
            }));

            return { pageIndex, rects: normRects, selectedText, isRegion: false };
          }
        }
      }
    }
  }

  // Fallback: active dragged region (for scanned/image PDFs, Region Mode, or Alt+Drag!)
  if (state.activeRegion) {
    return {
      pageIndex: state.activeRegion.pageIndex,
      rects: [state.activeRegion.rect],
      selectedText: '',
      isRegion: true,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Single-Key Annotation Actions
// ---------------------------------------------------------------------------
function applyShortcutAction(shortcut) {
  if (!state.pdfDoc) return;
  const selInfo = getSelectionInfo();

  if (shortcut.type === 'vocab') {
    if (!selInfo || !selInfo.selectedText) {
      showToast('Lügat’a eklemek için önce bir kelime veya ifade seç', 1800);
      return;
    }
    addVocabFromSelection(selInfo, shortcut.color || '#0D9488');
    return;
  }

  if (shortcut.type === 'ai_translate' || shortcut.type === 'ai_explain') {
    if (!selInfo || !selInfo.selectedText) {
      showToast('AI için önce PDF/EPUB üzerinden metin seç', 1800);
      return;
    }
    runAiOnSelection(shortcut.type === 'ai_translate' ? 'translate' : 'explain', selInfo);
    return;
  }

  if (shortcut.type === 'note') {
    if (selInfo) {
      const first = selInfo.rects[0];
      const pv = state.pageViews.get(selInfo.pageIndex);
      let side = first.x + first.w / 2 < 0.42 ? 'left' : 'right';
      if (pv?.stage.classList.contains('spread-left')) side = 'left';
      if (pv?.stage.classList.contains('spread-right')) side = 'right';
      const anchor = {
        x: side === 'left' ? first.x : first.x + first.w,
        y: first.y + first.h / 2,
      };
      createMarginNote(selInfo.pageIndex, anchor, side, selInfo.rects, selInfo.selectedText, shortcut.color, shortcut.opacity);
      window.getSelection()?.removeAllRanges();
      clearActiveRegion();
    } else {
      // No text selected: drop a clean margin note on the current visible page at comfortable eye height
      const pageIndex = state.currentPage - 1;
      const pv = state.pageViews.get(pageIndex);
      const side = pv?.stage.classList.contains('spread-left') ? 'left' : 'right';
      createMarginNote(pageIndex, { x: side === 'left' ? 0.04 : 0.96, y: 0.22 }, side, [], '', shortcut.color);
    }
    return;
  }

  if (!selInfo) {
    showToast(`"${shortcut.label || shortcut.key.toUpperCase()}" için metin veya resimde bölge seç`, 1800);
    return;
  }

  pushUndo();
  const first = selInfo.rects[0];
  const ann = {
    id: crypto.randomUUID(),
    pageIndex: selInfo.pageIndex,
    type: shortcut.type, // highlight | underline | strikeout
    color: shortcut.color,
    opacity: shortcut.opacity ?? (shortcut.type === 'highlight' ? 0.42 : 1.0),
    rects: selInfo.rects,
    anchor: { x: first.x + first.w, y: first.y + first.h / 2 },
    noteText: '',
    hasNote: false,
    pinned: false,
    side: null,
    customPos: null,
    selectedText: selInfo.selectedText.slice(0, 240),
    author: state.config?.author || 'Okuyucu',
    createdAt: new Date().toISOString(),
  };

  state.annotations.push(ann);
  window.getSelection()?.removeAllRanges();
  clearActiveRegion();
  markDirty();
  renderPageAnnotations(selInfo.pageIndex);
  renderSidebarAnnotations();
}

function createMarginNote(pageIndex, anchor, side, rects = [], selectedText = '', color = '#FFB300', opacity = 0.35) {
  pushUndo();
  const hasPassage = Array.isArray(rects) && rects.length > 0;
  const ann = {
    id: crypto.randomUUID(),
    pageIndex,
    // Keep page text clean & unpainted for notes — clicking/hovering the note illuminates its exact passage!
    type: 'note',
    color: color || '#FFB300',
    opacity: 1.0,
    rects: hasPassage ? rects : [],
    anchor: anchor || { x: 0.96, y: 0.25 },
    noteText: '',
    hasNote: true,
    // Start unpinned (open right now) so "Çizgi" vs "Tümü" have distinct roles and 📌 explicitly pins!
    pinned: false,
    side: side || 'right',
    customPos: null,
    selectedText: (selectedText || '').slice(0, 240),
    author: state.config?.author || 'Okuyucu',
    createdAt: new Date().toISOString(),
  };

  // If notes were hidden, switch to pinned mode so user immediately sees their new note
  if (state.config.noteVisibility === 'hidden') {
    state.config.noteVisibility = 'pinned';
    setNoteVisibilityUI('pinned');
  }

  state.annotations.push(ann);
  state.openUnpinnedIds.add(ann.id);
  markDirty();
  renderPageAnnotations(pageIndex, ann.id);
  renderSidebarAnnotations();
}

// ---------------------------------------------------------------------------
// Rendering Annotations + Smart Non-Colliding Margin Bubbles + SVG Leader Lines
// ---------------------------------------------------------------------------
function refreshAllRenderedAnnotations() {
  for (const pv of state.pageViews.values()) {
    if (pv.rendered) renderPageAnnotations(pv.pageIndex);
  }
}

function renderPageAnnotations(pageIndex, focusNoteId = null) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv || !pv.rendered) return;

  pv.annotLayer.innerHTML = '';
  pv.notesLayer.innerHTML = '';
  pv.leaderSvg.innerHTML = '';

  const pageAnnots = state.annotations.filter((a) => a.pageIndex === pageIndex);
  const w = pv.width;
  const h = pv.height;
  const visMode = state.config?.noteVisibility || 'pinned';

  // 1. Render on-page highlights, underlines, strikeouts, dotted vocab words, FreeText, Stamps & anchor dots
  for (const ann of pageAnnots) {
    if (ann.type === 'freetext') {
      pv.annotLayer.appendChild(createFreeTextElement(ann, pv, pageIndex));
      continue;
    }
    if (ann.type === 'stamp') {
      pv.annotLayer.appendChild(createStampElement(ann, pv, pageIndex));
      continue;
    }
    if (ann.type === 'note') {
      if (visMode === 'hidden') continue;
      const isBubbleOpen = visMode === 'all' || ann.pinned || state.openUnpinnedIds.has(ann.id) || ann.id === focusNoteId;
      if (ann.rects && ann.rects.length > 0) {
        // When bubble is open: clean unpainted passage that reveals on hover/click.
        // When folded in "Çizgi" mode: turns into a sleek clickable underline that pops the bubble open on click!
        for (const r of ann.rects) {
          const pBox = document.createElement('div');
          const showClickableLine = !isBubbleOpen && visMode === 'pinned';
          pBox.className = `note-passage-rect ${showClickableLine ? 'clickable-line' : ''} ${state.inspectedNoteId === ann.id ? 'revealed' : ''}`;
          pBox.dataset.annotId = ann.id;
          pBox.style.left = `${r.x * w}px`;
          pBox.style.top = `${r.y * h}px`;
          pBox.style.width = `${r.w * w}px`;
          pBox.style.height = `${r.h * h}px`;
          pBox.style.background = hexToRgba(ann.color || '#FFB300', 0.34);
          pBox.style.setProperty('--note-reveal-border', ann.color || '#FFB300');
          pBox.style.setProperty('--note-hover-tint', hexToRgba(ann.color || '#FFB300', 0.16));
          if (showClickableLine) {
            const preview = (ann.noteText || '').trim();
            pBox.title = preview ? `${preview.slice(0, 120)} (Açmak için tıkla)` : 'Notu açmak için tıkla';
            pBox.addEventListener('click', (e) => {
              e.stopPropagation();
              if (window.getSelection()?.toString().trim()) return;
              state.openUnpinnedIds.add(ann.id);
              state.inspectedNoteId = ann.id;
              renderPageAnnotations(pageIndex);
            });
          }
          pv.annotLayer.appendChild(pBox);
        }
      } else {
        const dot = document.createElement('div');
        dot.className = 'annot-anchor-dot';
        dot.style.left = `${(ann.anchor?.x ?? 0.96) * w}px`;
        dot.style.top = `${(ann.anchor?.y ?? 0.2) * h}px`;
        dot.style.background = ann.color;
        dot.title = ann.noteText || 'Kenar Notu (Açmak için tıkla)';
        dot.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleNoteOpen(ann);
        });
        pv.annotLayer.appendChild(dot);
      }
    } else {
      for (const r of ann.rects || []) {
        const box = document.createElement('div');
        box.className = `annot-rect type-${ann.type}`;
        box.dataset.annotId = ann.id;
        box.style.left = `${r.x * w}px`;
        box.style.top = `${r.y * h}px`;
        box.style.width = `${r.w * w}px`;
        box.style.height = `${r.h * h}px`;

        if (ann.type === 'highlight') {
          box.style.background = hexToRgba(ann.color, ann.opacity ?? 0.42);
        } else if (ann.type === 'underline' || ann.type === 'vocab') {
          box.style.borderBottomColor = ann.color || (ann.type === 'vocab' ? '#0D9488' : '#E53935');
        } else if (ann.type === 'strikeout') {
          box.style.setProperty('--strike-color', ann.color);
        }

        if (ann.type === 'vocab') {
          box.addEventListener('mouseenter', (ev) => showVocabTooltip(ann, ev.clientX, ev.clientY));
          box.addEventListener('mousemove', (ev) => positionVocabTooltip(ev.clientX, ev.clientY));
          box.addEventListener('mouseleave', hideVocabTooltip);
        } else if (ann.noteText) {
          box.title = `Not: ${ann.noteText}`;
        }

        box.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.getSelection()?.toString().trim()) return;
          hideVocabTooltip();
          if (ann.hasNote && visMode !== 'hidden') {
            state.openUnpinnedIds.add(ann.id);
            renderPageAnnotations(pageIndex);
          }
          showAnnotPopover(ann, e.clientX, e.clientY);
        });
        pv.annotLayer.appendChild(box);
      }
    }
  }

  // 2. Render Margin Notes & Leader Lines (unless hidden)
  if (visMode === 'hidden') return;

  const noteAnnots = pageAnnots.filter(
    (a) => a.type !== 'freetext' && a.type !== 'stamp' && (a.hasNote || a.type === 'note' || (a.type !== 'vocab' && a.noteText && a.noteText.trim())),
  );
  if (!noteAnnots.length) return;

  // Stage geometry: shell is centered horizontally with 280px margin lanes on each side
  const shellOffsetLeft = pv.shell.offsetLeft;
  const shellOffsetTop = pv.shell.offsetTop;
  const BUBBLE_W = 244;
  const MARGIN_GAP = 18;
  const VERTICAL_GAP = 10;

  // Partition into expanded bubbles vs collapsed pills
  const expanded = [];
  const collapsed = [];
  for (const ann of noteAnnots) {
    const isExpanded = visMode === 'all' || ann.pinned || state.openUnpinnedIds.has(ann.id) || ann.id === focusNoteId;
    if (isExpanded) expanded.push(ann);
    else collapsed.push(ann);
  }

  // Smart anti-collision placement for auto-positioned expanded bubbles per side
  const autoLayout = new Map(); // id -> { x, y, side }
  const sides = { left: [], right: [] };

  const spreadForcedSide = pv.stage.classList.contains('spread-left')
    ? 'left'
    : pv.stage.classList.contains('spread-right')
      ? 'right'
      : null;

  for (const ann of expanded) {
    const anchorY = (ann.anchor?.y ?? (ann.rects?.[0]?.y ?? 0.2)) * h;
    if (ann.customPos && !spreadForcedSide) {
      // Custom dragged position stored in page-normalized coordinates relative to shell top-left
      const cx = shellOffsetLeft + ann.customPos.x * w;
      const cy = shellOffsetTop + ann.customPos.y * h;
      const inferredSide = cx + BUBBLE_W / 2 < shellOffsetLeft + w / 2 ? 'left' : 'right';
      autoLayout.set(ann.id, { x: cx, y: cy, side: inferredSide });
    } else {
      const preferredSide = spreadForcedSide || ann.side || ((ann.anchor?.x ?? 0.6) < 0.35 ? 'left' : 'right');
      sides[preferredSide].push({ ann, desiredY: Math.max(4, shellOffsetTop + anchorY - 22) });
    }
  }

  // Resolve vertical collisions cleanly in each margin lane so bubbles NEVER overlap
  const stageW = Math.max(pv.stage.clientWidth, shellOffsetLeft + w);
  const effBubbleW = Math.min(BUBBLE_W, Math.max(180, stageW - 16));
  for (const sideKey of ['left', 'right']) {
    const items = sides[sideKey].sort((a, b) => a.desiredY - b.desiredY);
    let cursorY = 4;
    for (const item of items) {
      const estHeight = Math.max(122, 108 + Math.min(130, Math.ceil((item.ann.noteText || '').length / 30) * 19));
      const y = Math.max(item.desiredY, cursorY);
      const rawX = sideKey === 'right'
        ? shellOffsetLeft + w + MARGIN_GAP
        : shellOffsetLeft - effBubbleW - MARGIN_GAP;
      const x = Math.max(6, Math.min(stageW - effBubbleW - 6, rawX));
      autoLayout.set(item.ann.id, { x, y, side: sideKey });
      cursorY = y + estHeight + VERTICAL_GAP;
    }
  }

  // Render expanded bubbles + leader lines
  for (const ann of expanded) {
    const pos = autoLayout.get(ann.id);
    if (!pos) continue;

    const bubble = createBubbleElement(ann, pv, pos, pageIndex);
    pv.notesLayer.appendChild(bubble);

    if (ann.id === focusNoteId) {
      const ta = bubble.querySelector('.bubble-textarea');
      if (ta) setTimeout(() => ta.focus(), 20);
    }
  }

  // Render collapsed margin pills ONLY for standalone notes that don't already have an on-page clickable line
  const pillCursors = { left: 6, right: 6 };
  collapsed.sort((a, b) => (a.anchor?.y ?? 0) - (b.anchor?.y ?? 0));
  for (const ann of collapsed) {
    if (ann.type === 'note' && ann.rects && ann.rects.length > 0) continue;
    const sideKey = spreadForcedSide || ann.side || ((ann.anchor?.x ?? 0.6) < 0.35 ? 'left' : 'right');
    const anchorY = shellOffsetTop + (ann.anchor?.y ?? 0.2) * h;
    const pillY = Math.max(anchorY - 13, pillCursors[sideKey]);
    pillCursors[sideKey] = pillY + 32;

    const pill = document.createElement('button');
    pill.className = 'note-pill';
    pill.style.top = `${pillY}px`;
    if (sideKey === 'right') {
      pill.style.left = `${shellOffsetLeft + w + 12}px`;
    } else {
      pill.style.right = `${pv.stage.clientWidth - shellOffsetLeft + 12}px`;
    }

    const snippet = (ann.noteText || '').trim() || 'Not...';
    pill.innerHTML = `<span class="note-pill-dot" style="background:${escapeHtml(ann.color)}"></span><span class="note-pill-preview">${escapeHtml(snippet)}</span>`;
    pill.title = ann.noteText || 'Notu aç';
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      state.openUnpinnedIds.add(ann.id);
      renderPageAnnotations(pageIndex, ann.id);
    });
    pv.notesLayer.appendChild(pill);
  }

  drawLeaderLines(pageIndex);
}

function createBubbleElement(ann, pv, pos, pageIndex) {
  const bubble = document.createElement('div');
  bubble.className = `note-bubble ${ann.pinned ? 'pinned' : ''} ${state.inspectedNoteId === ann.id ? 'inspected' : ''}`;
  bubble.dataset.annotId = ann.id;
  bubble.style.left = `${pos.x}px`;
  bubble.style.top = `${pos.y}px`;
  bubble.style.setProperty('--note-accent', ann.color || '#FFB300');

  const header = document.createElement('div');
  header.className = 'bubble-header';
  header.title = 'Sürükleyerek istediğin boş alana taşı';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'bubble-title-group';

  const colorDot = document.createElement('span');
  colorDot.className = 'bubble-color-dot';
  colorDot.style.background = ann.color || '#FFB300';
  colorDot.title = 'Rengi değiştir';
  colorDot.addEventListener('click', (e) => {
    e.stopPropagation();
    const curIdx = QUICK_COLORS.indexOf((ann.color || '').toUpperCase());
    pushUndo();
    ann.color = QUICK_COLORS[(curIdx + 1) % QUICK_COLORS.length];
    markDirty();
    renderPageAnnotations(pageIndex);
    renderSidebarAnnotations();
  });

  const titleText = document.createElement('span');
  titleText.className = 'bubble-title-label';
  titleText.textContent = ann.ephemeral
    ? (ann.countdownSec ? `Hızlı Çeviri · ${ann.countdownSec}s` : 'Hızlı Çeviri')
    : ann.pinned
      ? 'Sabit Not'
      : 'Kenar Notu';
  titleGroup.append(colorDot, titleText);

  const actions = document.createElement('div');
  actions.className = 'bubble-actions';

  // Star button (★) — sends translation / note phrase straight into Lügat (Bu Kitap + Kül)!
  if (ann.selectedText && ann.selectedText.trim()) {
    const btnStar = document.createElement('button');
    btnStar.className = `bubble-btn ${ann.starredToVocab ? 'star-active' : ''}`;
    btnStar.textContent = ann.starredToVocab ? '★' : '☆';
    btnStar.title = ann.starredToVocab ? 'Lügat’a eklendi (güncellemek için tıkla)' : 'Lügat’a ekle (Bu Kitap + Kül)';
    btnStar.addEventListener('click', async (e) => {
      e.stopPropagation();
      const word = ann.selectedText.trim();
      const meaning = (ann.noteText || '').trim();
      const pvPage = state.pageViews.get(pageIndex);
      const context = extractSurroundingSentence(pvPage?.shell, word);
      pushUndo();
      promoteEphemeralNote(ann);
      ann.starredToVocab = true;
      ann.word = word;
      ann.context = context;
      markDirty();
      await window.kenarAPI.upsertVocabulary({
        word,
        meaning,
        phonetic: ann.phonetic || '',
        source: ann.dictSource || 'Çeviri / Not',
        context,
        bookName: state.fileName || '',
        filePath: state.filePath || '',
        pageIndex,
        annotId: ann.id,
      });
      await refreshGlobalVocab();
      renderPageAnnotations(pageIndex);
      showToast(`★ “${word.slice(0, 36)}” Lügat’a eklendi!`, 1800);
    });
    actions.appendChild(btnStar);
  }

  // Pin toggle button ("Ben derim ki bu sabit dursun")
  const btnPin = document.createElement('button');
  btnPin.className = `bubble-btn ${ann.pinned ? 'pin-active' : ''}`;
  btnPin.textContent = '📌';
  btnPin.title = ann.pinned ? 'Sabitlemeyi kaldır (kenara küçülür)' : 'Sabitle (her zaman açık dursun)';
  btnPin.addEventListener('click', (e) => {
    e.stopPropagation();
    pushUndo();
    promoteEphemeralNote(ann);
    ann.pinned = !ann.pinned;
    if (ann.pinned) state.openUnpinnedIds.add(ann.id);
    markDirty();
    renderPageAnnotations(pageIndex);
    renderSidebarAnnotations();
  });

  // Switch margin side / reset custom position
  const btnSide = document.createElement('button');
  btnSide.className = 'bubble-btn';
  btnSide.textContent = ann.customPos ? '↺' : '⇄';
  btnSide.title = ann.customPos ? 'Otomatik boş kenar konumuna döndür' : 'Diğer kenara al (Sol / Sağ)';
  btnSide.addEventListener('click', (e) => {
    e.stopPropagation();
    pushUndo();
    if (ann.customPos) {
      ann.customPos = null;
    } else {
      ann.side = pos.side === 'right' ? 'left' : 'right';
    }
    markDirty();
    renderPageAnnotations(pageIndex);
  });

  // Collapse button (when not pinned or temporarily minimize)
  const btnCollapse = document.createElement('button');
  btnCollapse.className = 'bubble-btn';
  btnCollapse.textContent = '−';
  btnCollapse.title = 'Kenara gizle (simgeye küçült)';
  btnCollapse.addEventListener('click', (e) => {
    e.stopPropagation();
    if (ann.ephemeral) {
      dismissEphemeralNotes();
      return;
    }
    if (ann.pinned) {
      pushUndo();
      ann.pinned = false;
      markDirty();
    }
    state.openUnpinnedIds.delete(ann.id);
    renderPageAnnotations(pageIndex);
  });

  // Delete button
  const btnDel = document.createElement('button');
  btnDel.className = 'bubble-btn';
  btnDel.textContent = '✕';
  btnDel.title = 'Notu sil';
  btnDel.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteAnnotation(ann.id);
  });

  actions.append(btnPin, btnSide, btnCollapse, btnDel);
  header.append(titleGroup, actions);
  bubble.appendChild(header);

  if (ann.selectedText) {
    const quote = document.createElement('div');
    quote.className = 'bubble-quote';
    quote.textContent = `“${ann.selectedText}”`;
    quote.title = ann.selectedText;
    bubble.appendChild(quote);
  }

  const textarea = document.createElement('textarea');
  textarea.className = 'bubble-textarea';
  textarea.placeholder = 'Notunu buraya yaz...';
  textarea.value = ann.noteText || '';

  let undoCapturedForTyping = false;
  textarea.addEventListener('focus', () => {
    undoCapturedForTyping = false;
    setInspectedNote(ann.id);
    highlightLeader(pageIndex, ann.id, true);
  });
  textarea.addEventListener('blur', () => {
    if (state.inspectedNoteId !== ann.id) {
      highlightLeader(pageIndex, ann.id, false);
    }
  });
  textarea.addEventListener('input', () => {
    if (!undoCapturedForTyping) {
      pushUndo();
      undoCapturedForTyping = true;
    }
    promoteEphemeralNote(ann);
    ann.noteText = textarea.value;
    ann.hasNote = true;
    markDirty();
    renderSidebarAnnotations();
    drawLeaderLines(pageIndex);
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      textarea.blur();
      if (!ann.pinned) {
        state.openUnpinnedIds.delete(ann.id);
        renderPageAnnotations(pageIndex);
      }
    }
  });
  bubble.appendChild(textarea);

  // Click on bubble toggles illuminating its linked passage on the PDF!
  bubble.addEventListener('click', (e) => {
    if (e.target.closest('button') || e.target.closest('.bubble-color-dot')) return;
    e.stopPropagation();
    const nextId = (e.target === textarea || state.inspectedNoteId !== ann.id) ? ann.id : null;
    setInspectedNote(nextId);
  });

  // Hover sync with leader line AND linked passage illumination (also pauses ephemeral 10s timer!)
  bubble.addEventListener('mouseenter', () => {
    if (ann.ephemeral) ann.timerPaused = true;
    highlightLeader(pageIndex, ann.id, true);
    revealNotePassage(pageIndex, ann.id, true);
  });
  bubble.addEventListener('mouseleave', () => {
    if (ann.ephemeral) ann.timerPaused = false;
    if (state.inspectedNoteId !== ann.id) {
      highlightLeader(pageIndex, ann.id, false);
      revealNotePassage(pageIndex, ann.id, false);
    }
  });

  // Drag anywhere in the stage ("güzel bir boş yere koyabilmeli")
  header.addEventListener('mousedown', (e) => {
    if (e.target.closest('button') || e.target.closest('.bubble-color-dot')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origLeft = parseFloat(bubble.style.left) || 0;
    const origTop = parseFloat(bubble.style.top) || 0;
    let moved = false;
    bubble.classList.add('dragging');

    const onMove = (mv) => {
      const dx = mv.clientX - startX;
      const dy = mv.clientY - startY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      const nextLeft = Math.max(4, Math.min(pv.stage.clientWidth - bubble.offsetWidth - 4, origLeft + dx));
      const nextTop = Math.max(4, origTop + dy);
      bubble.style.left = `${nextLeft}px`;
      bubble.style.top = `${nextTop}px`;
      drawLeaderLines(pageIndex);
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      bubble.classList.remove('dragging');
      if (moved) {
        pushUndo();
        const finalLeft = parseFloat(bubble.style.left) || 0;
        const finalTop = parseFloat(bubble.style.top) || 0;
        const shellLeft = pv.shell.offsetLeft;
        const shellTop = pv.shell.offsetTop;
        ann.customPos = {
          x: (finalLeft - shellLeft) / pv.width,
          y: (finalTop - shellTop) / pv.height,
        };
        ann.side = finalLeft + bubble.offsetWidth / 2 < shellLeft + pv.width / 2 ? 'left' : 'right';
        markDirty();
        renderPageAnnotations(pageIndex);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  return bubble;
}

function drawLeaderLines(pageIndex) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv) return;
  pv.leaderSvg.innerHTML = '';

  const shellLeft = pv.shell.offsetLeft;
  const shellTop = pv.shell.offsetTop;
  const bubbles = pv.notesLayer.querySelectorAll('.note-bubble');

  for (const bubble of bubbles) {
    const id = bubble.dataset.annotId;
    const ann = state.annotations.find((a) => a.id === id);
    if (!ann) continue;

    const bLeft = parseFloat(bubble.style.left) || 0;
    const bTop = parseFloat(bubble.style.top) || 0;
    const bW = bubble.offsetWidth || 244;
    const isLeftSide = bLeft + bW / 2 < shellLeft + pv.width / 2;

    // Anchor point on PDF page
    let ax, ay;
    if (ann.rects && ann.rects.length > 0) {
      const r = ann.rects[0];
      ax = shellLeft + (isLeftSide ? r.x : r.x + r.w) * pv.width;
      ay = shellTop + (r.y + r.h / 2) * pv.height;
    } else {
      ax = shellLeft + (ann.anchor?.x ?? 0.96) * pv.width;
      ay = shellTop + (ann.anchor?.y ?? 0.2) * pv.height;
    }

    const bx = isLeftSide ? bLeft + bW : bLeft;
    const by = bTop + 18;
    const midX = (ax + bx) / 2;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('class', 'leader-path');
    path.dataset.annotId = id;
    path.setAttribute('stroke', ann.color || '#FFB300');
    path.setAttribute('d', `M ${ax} ${ay} C ${midX} ${ay}, ${midX} ${by}, ${bx} ${by}`);
    pv.leaderSvg.appendChild(path);
  }
}

function highlightLeader(pageIndex, annotId, active) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv) return;
  const line = pv.leaderSvg.querySelector(`.leader-path[data-annot-id="${annotId}"]`);
  if (line) line.classList.toggle('active', active);
}

function revealNotePassage(pageIndex, annotId, active) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv) return;
  for (const el of pv.annotLayer.querySelectorAll(`.note-passage-rect[data-annot-id="${annotId}"]`)) {
    el.classList.toggle('revealed', active);
  }
  for (const el of pv.annotLayer.querySelectorAll(`.annot-rect[data-annot-id="${annotId}"]`)) {
    el.classList.toggle('active-pulse', active);
  }
}

function setInspectedNote(annotId) {
  const prevId = state.inspectedNoteId;
  state.inspectedNoteId = annotId;
  for (const pv of state.pageViews.values()) {
    if (prevId && prevId !== annotId) {
      highlightLeader(pv.pageIndex, prevId, false);
      revealNotePassage(pv.pageIndex, prevId, false);
      pv.notesLayer.querySelector(`.note-bubble[data-annot-id="${prevId}"]`)?.classList.remove('inspected');
    }
    if (annotId) {
      const b = pv.notesLayer.querySelector(`.note-bubble[data-annot-id="${annotId}"]`);
      if (b) {
        b.classList.add('inspected');
        highlightLeader(pv.pageIndex, annotId, true);
        revealNotePassage(pv.pageIndex, annotId, true);
      }
    }
  }
}

function toggleNoteOpen(ann) {
  if (state.openUnpinnedIds.has(ann.id) && !ann.pinned) {
    state.openUnpinnedIds.delete(ann.id);
  } else {
    state.openUnpinnedIds.add(ann.id);
  }
  renderPageAnnotations(ann.pageIndex, ann.id);
}

function deleteAnnotation(annotId) {
  const idx = state.annotations.findIndex((a) => a.id === annotId);
  if (idx === -1) return;
  const pageIndex = state.annotations[idx].pageIndex;
  pushUndo();
  state.annotations.splice(idx, 1);
  state.openUnpinnedIds.delete(annotId);
  hideAnnotPopover();
  markDirty();
  renderPageAnnotations(pageIndex);
  renderSidebarAnnotations();
  renderVocabSidebar();
  showToast('Silindi (Ctrl+Z ile geri alabilirsin)', 1600);
}

// ---------------------------------------------------------------------------
// Annotation Micro Popover (Click any underline/highlight to recolor, add note, or delete)
// ---------------------------------------------------------------------------
function showAnnotPopover(ann, clientX, clientY) {
  state.activeAnnotId = ann.id;
  els.popoverColors.innerHTML = '';
  for (const col of QUICK_COLORS.slice(0, 7)) {
    const dot = document.createElement('button');
    dot.className = 'pop-color-dot';
    dot.style.background = col;
    dot.title = col;
    dot.addEventListener('click', () => {
      pushUndo();
      ann.color = col;
      markDirty();
      renderPageAnnotations(ann.pageIndex);
      renderSidebarAnnotations();
      hideAnnotPopover();
    });
    els.popoverColors.appendChild(dot);
  }

  els.annotPopover.classList.remove('hidden');
  const popW = els.annotPopover.offsetWidth || 260;
  const x = Math.max(12, Math.min(window.innerWidth - popW - 12, clientX - popW / 2));
  const y = Math.max(58, clientY - 48);
  els.annotPopover.style.left = `${x}px`;
  els.annotPopover.style.top = `${y}px`;
}

function hideAnnotPopover() {
  state.activeAnnotId = null;
  els.annotPopover.classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Sidebar: Annotations List & Outline
// ---------------------------------------------------------------------------
function renderSidebarAnnotations() {
  const query = (els.sidebarSearch.value || '').toLocaleLowerCase('tr-TR').trim();
  const onlyNotes = els.sidebarOnlyNotes.checked;

  const filtered = state.annotations
    .filter((a) => {
      if (onlyNotes && !a.hasNote && !(a.noteText || '').trim()) return false;
      if (!query) return true;
      return (
        (a.noteText || '').toLocaleLowerCase('tr-TR').includes(query) ||
        (a.selectedText || '').toLocaleLowerCase('tr-TR').includes(query)
      );
    })
    .sort((a, b) => a.pageIndex - b.pageIndex || (a.anchor?.y ?? 0) - (b.anchor?.y ?? 0));

  els.annotCountBadge.textContent = String(state.annotations.length);
  els.annotationsList.innerHTML = '';

  if (!filtered.length) {
    els.annotationsList.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:12px 4px;">Henüz kayıt yok. PDF'ten metin seçip tek bir harfe basarak çiz veya not al.</div>`;
    return;
  }

  const typeLabel = {
    highlight: 'Vurgu',
    underline: 'Alt Çizgi',
    strikeout: 'Üstü Çizili',
    note: 'Kenar Notu',
    vocab: 'Kelime (Lügat)',
    freetext: 'Form Metni',
    stamp: 'İmza / İşaret',
  };

  for (const ann of filtered) {
    const card = document.createElement('div');
    card.className = 'sidebar-annot-item';
    card.style.borderLeftColor = ann.color || '#FFB300';
    card.innerHTML = `
      <div class="sidebar-annot-meta">
        <span>Sayfa ${ann.pageIndex + 1} · ${typeLabel[ann.type] || ann.type}${ann.pinned ? ' 📌' : ''}</span>
      </div>
      ${ann.selectedText ? `<div class="sidebar-annot-quote">“${escapeHtml(ann.selectedText)}”</div>` : ''}
      ${ann.noteText ? `<div class="sidebar-annot-note">${escapeHtml(ann.noteText)}</div>` : ''}
    `;
    card.addEventListener('click', async () => {
      scrollToPage(ann.pageIndex + 1);
      await ensurePageRendered(ann.pageIndex);
      if (ann.hasNote || ann.type === 'note') {
        state.openUnpinnedIds.add(ann.id);
        state.inspectedNoteId = ann.id;
        renderPageAnnotations(ann.pageIndex);
      }
      const pv = state.pageViews.get(ann.pageIndex);
      const rectEl = pv?.annotLayer.querySelector(`[data-annot-id="${ann.id}"]`);
      if (rectEl) {
        rectEl.classList.add('active-pulse');
        setTimeout(() => rectEl.classList.remove('active-pulse'), 1400);
      }
    });
    els.annotationsList.appendChild(card);
  }
}

async function loadOutline() {
  els.outlineTree.innerHTML = '';
  if (!state.pdfDoc) return;

  // EPUB outline supplied directly by MuPDF
  if (Array.isArray(state.docOutline) && state.docOutline.length > 0) {
    const renderEpubItems = (items, depth = 0) => {
      for (const item of items) {
        const div = document.createElement('div');
        div.className = 'outline-item';
        div.style.paddingLeft = `${8 + depth * 14}px`;
        div.textContent = item.title;
        if (typeof item.pageIndex === 'number') {
          div.addEventListener('click', () => scrollToPage(item.pageIndex + 1));
        }
        els.outlineTree.appendChild(div);
        if (item.items?.length) renderEpubItems(item.items, depth + 1);
      }
    };
    renderEpubItems(state.docOutline);
    return;
  }

  try {
    const outline = await state.pdfDoc.getOutline();
    if (!outline || !outline.length) {
      els.outlineTree.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:10px 4px;">Bu belgede içindekiler tablosu yok.</div>';
      return;
    }
    const renderItems = (items, depth = 0) => {
      for (const item of items) {
        const div = document.createElement('div');
        div.className = 'outline-item';
        div.style.paddingLeft = `${8 + depth * 14}px`;
        div.textContent = item.title;
        div.addEventListener('click', async () => {
          try {
            let dest = item.dest;
            if (typeof dest === 'string') dest = await state.pdfDoc.getDestination(dest);
            if (Array.isArray(dest) && dest[0]) {
              const pageIdx = await state.pdfDoc.getPageIndex(dest[0]);
              scrollToPage(pageIdx + 1);
            }
          } catch { /* ignore invalid dest */ }
        });
        els.outlineTree.appendChild(div);
        if (item.items?.length) renderItems(item.items, depth + 1);
      }
    };
    renderItems(outline);
  } catch {
    els.outlineTree.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:10px 4px;">İçindekiler okunamadı.</div>';
  }
}

// ---------------------------------------------------------------------------
// Search inside PDF (Ctrl+F)
// ---------------------------------------------------------------------------
async function runSearch(query) {
  state.searchMatches = [];
  state.searchIndex = -1;
  clearSearchHighlights();
  const q = (query || '').trim().toLocaleLowerCase('tr-TR');
  if (!q || !state.pdfDoc) {
    els.searchStatus.textContent = '0/0';
    return;
  }

  for (let p = 0; p < state.pageCount; p++) {
    const page = await state.pdfDoc.getPage(p + 1);
    const tc = await page.getTextContent();
    let full = tc.items.map((i) => i.str).join(' ').trim();
    if (!full) {
      const ocrData = state.ocrCache.get(p) || await ensurePageOcr(p);
      full = (ocrData?.words || []).map((w) => w.text).join(' ');
    }
    full = full.toLocaleLowerCase('tr-TR');
    let idx = full.indexOf(q);
    while (idx !== -1) {
      state.searchMatches.push({ pageIndex: p, query: q });
      idx = full.indexOf(q, idx + q.length);
    }
  }

  if (state.searchMatches.length > 0) {
    state.searchIndex = 0;
    jumpToSearchMatch(0);
  } else {
    els.searchStatus.textContent = '0/0';
  }
}

function clearSearchHighlights() {
  for (const pv of state.pageViews.values()) {
    pv.searchLayer.innerHTML = '';
  }
}

function renderPageSearchHighlights(pageIndex) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv || !pv.rendered) return;
  pv.searchLayer.innerHTML = '';
  const q = (els.searchInput.value || '').trim().toLocaleLowerCase('tr-TR');
  if (!q || els.searchBar.classList.contains('hidden')) return;

  const shellRect = pv.shell.getBoundingClientRect();
  for (const span of pv.textLayer.querySelectorAll('span')) {
    if ((span.textContent || '').toLocaleLowerCase('tr-TR').includes(q)) {
      const r = span.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const box = document.createElement('div');
      box.className = 'search-match-box';
      box.style.left = `${r.left - shellRect.left}px`;
      box.style.top = `${r.top - shellRect.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
      pv.searchLayer.appendChild(box);
    }
  }
}

async function jumpToSearchMatch(index) {
  if (!state.searchMatches.length) return;
  state.searchIndex = ((index % state.searchMatches.length) + state.searchMatches.length) % state.searchMatches.length;
  const match = state.searchMatches[state.searchIndex];
  els.searchStatus.textContent = `${state.searchIndex + 1}/${state.searchMatches.length}`;
  scrollToPage(match.pageIndex + 1);
  await ensurePageRendered(match.pageIndex);
  renderPageSearchHighlights(match.pageIndex);
}

// ---------------------------------------------------------------------------
// Reflow / Font Reading Mode
// ---------------------------------------------------------------------------
async function openReadingMode(pageNum = state.currentPage) {
  if (!state.pdfDoc) return;
  state.readingModeOpen = true;
  els.readingOverlay.classList.remove('hidden');
  await renderReadingModePage(pageNum);
}

async function renderReadingModePage(pageNum) {
  const clamped = Math.max(1, Math.min(state.pageCount, pageNum));
  state.currentPage = clamped;
  els.readingPageNum.textContent = `${clamped} / ${state.pageCount}`;
  els.pageInput.value = String(clamped);

  const page = await state.pdfDoc.getPage(clamped);
  const tc = await page.getTextContent();

  // Group text items into clean readable paragraphs by vertical Y gaps
  const lines = [];
  let currentLine = [];
  let lastY = null;
  for (const item of tc.items) {
    const str = item.str || '';
    if (!str.trim()) continue;
    const y = item.transform[5];
    if (lastY !== null && Math.abs(y - lastY) > 6) {
      lines.push({ y: lastY, text: currentLine.join(' ') });
      currentLine = [str];
    } else {
      currentLine.push(str);
    }
    lastY = y;
  }
  if (currentLine.length) lines.push({ y: lastY, text: currentLine.join(' ') });

  // Fallback to automatic offline OCR lines on scanned/image-only pages!
  if (!lines.length) {
    els.readingContent.innerHTML = '<p style="color:var(--text-muted)">🔍 Taranmış sayfa metni OCR ile okunuyor...</p>';
    const ocrData = await ensurePageOcr(clamped - 1);
    if (ocrData?.lines?.length) {
      for (const ol of ocrData.lines) {
        lines.push({ y: (1 - ol.y) * 800, text: ol.text });
      }
    }
  }

  const paragraphs = [];
  let buf = [];
  for (let i = 0; i < lines.length; i++) {
    buf.push(lines[i].text);
    const nextGap = i + 1 < lines.length ? Math.abs(lines[i].y - lines[i + 1].y) : 999;
    if (nextGap > 22) {
      paragraphs.push(buf.join(' '));
      buf = [];
    }
  }
  if (buf.length) paragraphs.push(buf.join(' '));

  els.readingContent.innerHTML = paragraphs.length
    ? paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
    : '<p style="color:var(--text-muted)">Bu sayfada çıkarılabilir metin bulunamadı (taranmış görsel olabilir).</p>';
  els.readingContent.scrollTop = 0;
}

// ---------------------------------------------------------------------------
// Fill & Sign (AcroForm + FreeText + Check/Cross + Signature Stamps)
// ---------------------------------------------------------------------------
let sigPad = null;

function setFillTool(tool) {
  state.fillTool = tool || 'none';
  document.documentElement.classList.toggle('fill-tool-placing', state.fillTool !== 'none');
  for (const b of els.fillBar.querySelectorAll('.fill-tool-btn')) {
    b.classList.toggle('active', b.dataset.fillTool === state.fillTool);
  }
}

function renderPageFormFields(pageIndex) {
  const pv = state.pageViews.get(pageIndex);
  if (!pv || !pv.formLayer) return;
  pv.formLayer.innerHTML = '';

  const fields = state.formFields.filter((f) => f.pageIndex === pageIndex);
  if (!fields.length) return;

  for (const ff of fields) {
    const left = ff.rect.x * pv.width;
    const top = ff.rect.y * pv.height;
    const width = Math.max(14, ff.rect.w * pv.width);
    const height = Math.max(14, ff.rect.h * pv.height);

    if (ff.fieldType === 'checkbox' || ff.fieldType === 'radio') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'acro-checkbox';
      cb.checked = Boolean(state.formValues[ff.id]);
      cb.disabled = ff.readOnly;
      cb.style.left = `${left}px`;
      cb.style.top = `${top}px`;
      cb.style.width = `${width}px`;
      cb.style.height = `${height}px`;
      cb.title = ff.name;
      cb.addEventListener('change', () => {
        state.formValues[ff.id] = cb.checked;
        markDirty();
      });
      pv.formLayer.appendChild(cb);
    } else if (ff.fieldType === 'combobox' || ff.fieldType === 'listbox') {
      const sel = document.createElement('select');
      sel.className = 'acro-field';
      sel.disabled = ff.readOnly;
      sel.style.left = `${left}px`;
      sel.style.top = `${top}px`;
      sel.style.width = `${width}px`;
      sel.style.height = `${height}px`;
      for (const opt of ff.options || []) {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        sel.appendChild(o);
      }
      sel.value = String(state.formValues[ff.id] ?? '');
      sel.addEventListener('change', () => {
        state.formValues[ff.id] = sel.value;
        markDirty();
      });
      pv.formLayer.appendChild(sel);
    } else {
      const inp = document.createElement(ff.multiline ? 'textarea' : 'input');
      if (!ff.multiline) inp.type = 'text';
      inp.className = 'acro-field';
      inp.disabled = ff.readOnly;
      inp.value = String(state.formValues[ff.id] ?? '');
      inp.placeholder = ff.name;
      inp.style.left = `${left}px`;
      inp.style.top = `${top}px`;
      inp.style.width = `${width}px`;
      inp.style.height = `${height}px`;
      inp.style.fontSize = `${Math.max(10, Math.min(16, height * 0.65))}px`;
      inp.addEventListener('input', () => {
        state.formValues[ff.id] = inp.value;
        markDirty();
      });
      pv.formLayer.appendChild(inp);
    }
  }
}

function placeFillElement(pageIndex, nx, ny) {
  const tool = state.fillTool;
  if (tool === 'freetext') {
    pushUndo();
    const fontSize = Number(els.fillFontSize.value) || 15;
    const color = els.fillInkColor.value || '#111827';
    const ann = {
      id: crypto.randomUUID(),
      pageIndex,
      type: 'freetext',
      color,
      fontSize,
      opacity: 1.0,
      rects: [{ x: nx, y: Math.max(0.01, ny - 0.014), w: 0.28, h: 0.042 }],
      anchor: { x: nx, y: ny },
      noteText: '',
      hasNote: false,
      pinned: false,
      side: null,
      customPos: null,
      selectedText: '',
      author: state.config?.author || 'Okuyucu',
      createdAt: new Date().toISOString(),
    };
    state.annotations.push(ann);
    setFillTool('none');
    markDirty();
    renderPageAnnotations(pageIndex);
    renderSidebarAnnotations();
    const pv = state.pageViews.get(pageIndex);
    const inputEl = pv?.annotLayer.querySelector(`.freetext-box[data-annot-id="${ann.id}"] .freetext-input`);
    if (inputEl) setTimeout(() => inputEl.focus(), 20);
    return;
  }

  if (tool === 'check' || tool === 'cross') {
    pushUndo();
    const color = els.fillInkColor.value || '#111827';
    const dataUrl = createSymbolStampDataUrl(tool, color);
    const ann = {
      id: crypto.randomUUID(),
      pageIndex,
      type: 'stamp',
      stampKind: tool,
      imageDataUrl: dataUrl,
      color,
      opacity: 1.0,
      rects: [{ x: Math.max(0.005, nx - 0.016), y: Math.max(0.005, ny - 0.012), w: 0.032, h: 0.024 }],
      anchor: { x: nx, y: ny },
      noteText: '',
      hasNote: false,
      pinned: false,
      side: null,
      customPos: null,
      selectedText: '',
      author: state.config?.author || 'Okuyucu',
      createdAt: new Date().toISOString(),
    };
    state.annotations.push(ann);
    markDirty();
    renderPageAnnotations(pageIndex);
    renderSidebarAnnotations();
    return;
  }

  if (tool === 'signature') {
    const sigUrl = state.config?.savedSignature;
    if (!sigUrl) {
      openSignatureModal();
      return;
    }
    pushUndo();
    const ann = {
      id: crypto.randomUUID(),
      pageIndex,
      type: 'stamp',
      stampKind: 'signature',
      imageDataUrl: sigUrl,
      color: '#111827',
      opacity: 1.0,
      rects: [{ x: Math.max(0.01, nx - 0.11), y: Math.max(0.01, ny - 0.04), w: 0.22, h: 0.08 }],
      anchor: { x: nx, y: ny },
      noteText: '',
      hasNote: false,
      pinned: false,
      side: null,
      customPos: null,
      selectedText: '',
      author: state.config?.author || 'Okuyucu',
      createdAt: new Date().toISOString(),
    };
    state.annotations.push(ann);
    setFillTool('none');
    markDirty();
    renderPageAnnotations(pageIndex);
    renderSidebarAnnotations();
    showToast('İmza yerleştirildi — sürükleyip boyutlandırabilirsin', 1800);
  }
}

function createFreeTextElement(ann, pv, pageIndex) {
  const r = ann.rects?.[0] || { x: 0.1, y: 0.1, w: 0.28, h: 0.045 };
  const wrap = document.createElement('div');
  wrap.className = 'freetext-box';
  wrap.dataset.annotId = ann.id;
  wrap.style.left = `${r.x * pv.width}px`;
  wrap.style.top = `${r.y * pv.height}px`;
  wrap.style.width = `${r.w * pv.width}px`;
  wrap.style.height = `${r.h * pv.height}px`;

  const controls = document.createElement('div');
  controls.className = 'freetext-controls';
  controls.innerHTML = '<span>⠿ Taşı</span>';
  const btnDec = document.createElement('button');
  btnDec.textContent = 'A−';
  btnDec.title = 'Yazıyı küçült';
  btnDec.addEventListener('click', (e) => {
    e.stopPropagation();
    pushUndo();
    ann.fontSize = Math.max(9, (ann.fontSize || 14) - 2);
    markDirty();
    renderPageAnnotations(pageIndex);
  });
  const btnInc = document.createElement('button');
  btnInc.textContent = 'A+';
  btnInc.title = 'Yazıyı büyüt';
  btnInc.addEventListener('click', (e) => {
    e.stopPropagation();
    pushUndo();
    ann.fontSize = Math.min(36, (ann.fontSize || 14) + 2);
    markDirty();
    renderPageAnnotations(pageIndex);
  });
  const btnDel = document.createElement('button');
  btnDel.textContent = '✕';
  btnDel.title = 'Sil';
  btnDel.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteAnnotation(ann.id);
  });
  controls.append(btnDec, btnInc, btnDel);

  const ta = document.createElement('textarea');
  ta.className = 'freetext-input';
  ta.placeholder = 'Yaz...';
  ta.value = ann.noteText || '';
  ta.style.color = ann.color || '#111827';
  ta.style.fontSize = `${(ann.fontSize || 14) * state.zoom}px`;

  let undoCaptured = false;
  ta.addEventListener('focus', () => { undoCaptured = false; });
  ta.addEventListener('input', () => {
    if (!undoCaptured) { pushUndo(); undoCaptured = true; }
    ann.noteText = ta.value;
    r.w = Math.max(0.05, wrap.offsetWidth / pv.width);
    r.h = Math.max(0.025, wrap.offsetHeight / pv.height);
    markDirty();
  });
  ta.addEventListener('mouseup', () => {
    r.w = Math.max(0.05, wrap.offsetWidth / pv.width);
    r.h = Math.max(0.025, wrap.offsetHeight / pv.height);
  });

  // Drag handle
  controls.addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const ol = parseFloat(wrap.style.left) || 0;
    const ot = parseFloat(wrap.style.top) || 0;
    const onMove = (mv) => {
      wrap.style.left = `${Math.max(0, Math.min(pv.width - 30, ol + mv.clientX - sx))}px`;
      wrap.style.top = `${Math.max(0, Math.min(pv.height - 20, ot + mv.clientY - sy))}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      pushUndo();
      r.x = (parseFloat(wrap.style.left) || 0) / pv.width;
      r.y = (parseFloat(wrap.style.top) || 0) / pv.height;
      r.w = Math.max(0.05, wrap.offsetWidth / pv.width);
      r.h = Math.max(0.025, wrap.offsetHeight / pv.height);
      markDirty();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  wrap.append(controls, ta);
  return wrap;
}

function createStampElement(ann, pv, pageIndex) {
  const r = ann.rects?.[0] || { x: 0.2, y: 0.2, w: 0.16, h: 0.07 };
  const box = document.createElement('div');
  box.className = 'stamp-box';
  box.dataset.annotId = ann.id;
  box.style.left = `${r.x * pv.width}px`;
  box.style.top = `${r.y * pv.height}px`;
  box.style.width = `${r.w * pv.width}px`;
  box.style.height = `${r.h * pv.height}px`;

  const img = document.createElement('img');
  img.src = ann.imageDataUrl || '';
  img.alt = ann.stampKind || 'stamp';

  const delBtn = document.createElement('button');
  delBtn.className = 'stamp-del-btn';
  delBtn.textContent = '✕';
  delBtn.title = 'Sil';
  delBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteAnnotation(ann.id);
  });

  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'stamp-resize-handle';
  resizeHandle.title = 'Boyutlandır';
  resizeHandle.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const ow = parseFloat(box.style.width) || 40;
    const oh = parseFloat(box.style.height) || 30;
    const onMove = (mv) => {
      box.style.width = `${Math.max(16, ow + mv.clientX - sx)}px`;
      box.style.height = `${Math.max(16, oh + mv.clientY - sy)}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      pushUndo();
      r.w = (parseFloat(box.style.width) || ow) / pv.width;
      r.h = (parseFloat(box.style.height) || oh) / pv.height;
      markDirty();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  // Drag stamp
  box.addEventListener('mousedown', (e) => {
    if (e.target === delBtn || e.target === resizeHandle) return;
    e.preventDefault();
    const sx = e.clientX;
    const sy = e.clientY;
    const ol = parseFloat(box.style.left) || 0;
    const ot = parseFloat(box.style.top) || 0;
    const onMove = (mv) => {
      box.style.left = `${Math.max(0, Math.min(pv.width - 16, ol + mv.clientX - sx))}px`;
      box.style.top = `${Math.max(0, Math.min(pv.height - 16, ot + mv.clientY - sy))}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      pushUndo();
      r.x = (parseFloat(box.style.left) || 0) / pv.width;
      r.y = (parseFloat(box.style.top) || 0) / pv.height;
      markDirty();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  box.append(img, delBtn, resizeHandle);
  return box;
}

function openSignatureModal() {
  if (!sigPad) {
    sigPad = initSignaturePad(els.sigCanvas);
  }
  els.signatureModal.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Lügat / Vocabulary (Hover Tooltip + Book & Global Kül + Auto Lookup)
// ---------------------------------------------------------------------------
function showVocabTooltip(ann, cx, cy) {
  els.vocabTipWord.textContent = ann.word || ann.selectedText || 'Kelime';
  els.vocabTipPhonetic.textContent = ann.phonetic || '';
  els.vocabTipSource.textContent = ann.dictSource || 'Lügat';
  els.vocabTipMeaning.textContent = ann.noteText || 'Anlam henüz girilmedi — düzenlemek için tıkla.';
  els.vocabTooltip.classList.remove('hidden');
  positionVocabTooltip(cx, cy);
}

function positionVocabTooltip(cx, cy) {
  const tipW = els.vocabTooltip.offsetWidth || 260;
  const tipH = els.vocabTooltip.offsetHeight || 72;
  const x = Math.max(12, Math.min(window.innerWidth - tipW - 12, cx - tipW / 2));
  const y = cy - tipH - 16 > 54 ? cy - tipH - 16 : cy + 20;
  els.vocabTooltip.style.left = `${x}px`;
  els.vocabTooltip.style.top = `${y}px`;
}

function hideVocabTooltip() {
  els.vocabTooltip.classList.add('hidden');
}

async function refreshGlobalVocab() {
  try {
    state.globalVocab = await window.kenarAPI.getVocabulary();
  } catch {
    state.globalVocab = [];
  }
  renderVocabSidebar();
}

async function addVocabFromSelection(selInfo, color = '#0D9488') {
  const word = selInfo.selectedText.replace(/^[.,;:!?()"'“”‘’«»]+|[.,;:!?()"'“”‘’«»]+$/g, '').trim();
  if (!word) return;
  const pv = state.pageViews.get(selInfo.pageIndex);
  const context = extractSurroundingSentence(pv?.shell, word);
  const first = selInfo.rects[0];

  pushUndo();
  const ann = {
    id: crypto.randomUUID(),
    pageIndex: selInfo.pageIndex,
    type: 'vocab',
    color,
    opacity: 1.0,
    rects: selInfo.rects,
    anchor: { x: first.x + first.w, y: first.y + first.h / 2 },
    word,
    noteText: '⏳ Anlam aranıyor...',
    phonetic: '',
    context,
    dictSource: '',
    hasNote: false,
    pinned: false,
    side: null,
    customPos: null,
    selectedText: word,
    author: state.config?.author || 'Okuyucu',
    createdAt: new Date().toISOString(),
  };

  state.annotations.push(ann);
  window.getSelection()?.removeAllRanges();
  clearActiveRegion();
  markDirty();
  renderPageAnnotations(selInfo.pageIndex);
  renderSidebarAnnotations();
  renderVocabSidebar();
  showToast(`“${word}” Lügat’a ekleniyor...`, 1600);

  try {
    const res = await window.kenarAPI.defineWord({ word, context });
    ann.noteText = res?.meaning || '';
    ann.phonetic = res?.phonetic || '';
    ann.dictSource = res?.source || 'Elle';
    markDirty();
    await window.kenarAPI.upsertVocabulary({
      word,
      meaning: ann.noteText,
      phonetic: ann.phonetic,
      source: ann.dictSource,
      context,
      bookName: state.fileName || '',
      filePath: state.filePath || '',
      pageIndex: selInfo.pageIndex,
      annotId: ann.id,
    });
    await refreshGlobalVocab();
    renderPageAnnotations(selInfo.pageIndex);
    renderSidebarAnnotations();
    if (ann.noteText) {
      showToast(`📖 ${word}: ${ann.noteText.slice(0, 72)}`, 3200);
    } else {
      openVocabEditModal(ann);
    }
  } catch {
    ann.noteText = '';
    openVocabEditModal(ann);
  }
}

function openVocabEditModal(ann) {
  state.editingVocabAnnotId = ann.id;
  const word = ann.word || ann.selectedText || '';
  els.vocabEditWordTitle.textContent = word;
  els.inpVocabWord.value = word;
  els.inpVocabMeaning.value = ann.noteText || '';
  els.vocabEditContext.textContent = ann.context ? `Bağlam: “${ann.context}”` : '';
  els.vocabEditContext.classList.toggle('hidden', !ann.context);
  els.vocabEditModal.classList.remove('hidden');
  setTimeout(() => els.inpVocabMeaning.focus(), 30);
}

function renderVocabSidebar() {
  const q = (els.vocabSearch?.value || '').toLocaleLowerCase('tr-TR').trim();
  const bookVocabs = state.annotations.filter((a) => a.type === 'vocab' || a.starredToVocab);
  els.vocabCountBadge.textContent = String(state.vocabScope === 'book' ? bookVocabs.length : state.globalVocab.length);

  els.vocabList.innerHTML = '';

  if (state.vocabScope === 'book') {
    const filtered = bookVocabs.filter((a) =>
      !q ||
      (a.word || '').toLocaleLowerCase('tr-TR').includes(q) ||
      (a.noteText || '').toLocaleLowerCase('tr-TR').includes(q),
    );
    if (!filtered.length) {
      els.vocabList.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:12px 4px;">Bu kitapta henüz kelime yok. Bir kelime seçip <strong>K</strong> tuşuna bas!</div>';
      return;
    }
    for (const ann of filtered) {
      const card = document.createElement('div');
      card.className = 'sidebar-annot-item';
      card.style.borderLeftColor = ann.color || '#0D9488';
      card.innerHTML = `
        <div class="sidebar-annot-meta">
          <span><strong>${escapeHtml(ann.word || ann.selectedText)}</strong> ${ann.phonetic ? escapeHtml(ann.phonetic) : ''}</span>
          <span>Sayfa ${ann.pageIndex + 1}</span>
        </div>
        <div class="sidebar-annot-note">${escapeHtml(ann.noteText || 'Anlam eklemek için tıkla...')}</div>
      `;
      card.addEventListener('click', async () => {
        scrollToPage(ann.pageIndex + 1);
        await ensurePageRendered(ann.pageIndex);
        const pv = state.pageViews.get(ann.pageIndex);
        const rectEl = pv?.annotLayer.querySelector(`[data-annot-id="${ann.id}"]`);
        if (rectEl) {
          rectEl.classList.add('active-pulse');
          setTimeout(() => rectEl.classList.remove('active-pulse'), 1400);
        }
      });
      card.addEventListener('dblclick', () => openVocabEditModal(ann));
      els.vocabList.appendChild(card);
    }
  } else {
    const filtered = state.globalVocab.filter((e) =>
      !q ||
      (e.word || '').toLocaleLowerCase('tr-TR').includes(q) ||
      (e.meaning || '').toLocaleLowerCase('tr-TR').includes(q),
    );
    if (!filtered.length) {
      els.vocabList.innerHTML = '<div style="font-size:12.5px;color:var(--text-muted);padding:12px 4px;">Genel Lügat (Kül) boş. Okuduğun kitaplarda kelime seçip <strong>K</strong> tuşuna bastıkça burada toplanır.</div>';
      return;
    }
    for (const entry of filtered) {
      const card = document.createElement('div');
      card.className = 'sidebar-annot-item';
      card.style.borderLeftColor = '#0D9488';
      const books = [...new Set((entry.occurrences || []).map((o) => o.bookName).filter(Boolean))].slice(0, 2).join(', ');
      card.innerHTML = `
        <div class="sidebar-annot-meta">
          <span><strong>${escapeHtml(entry.word)}</strong>${entry.count > 1 ? ` · ×${entry.count}` : ''}</span>
          <button class="icon-btn small" data-del-vocab="${escapeHtml(entry.id)}" title="Havuzdan sil" style="width:20px;height:20px;font-size:11px;">✕</button>
        </div>
        <div class="sidebar-annot-note">${escapeHtml(entry.meaning || 'Anlam girilmedi')}</div>
        ${books ? `<div class="sidebar-annot-quote" style="margin-top:4px;">📚 ${escapeHtml(books)}</div>` : ''}
      `;
      card.querySelector('[data-del-vocab]')?.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        state.globalVocab = await window.kenarAPI.deleteVocabulary(entry.id);
        renderVocabSidebar();
      });
      els.vocabList.appendChild(card);
    }
  }
}

// ---------------------------------------------------------------------------
// Optional AI Assistant (Translate / Explain -> Pinned Margin Bubble)
// ---------------------------------------------------------------------------
const ephemeralTimers = new Map(); // annotId -> intervalId

function clearEphemeralTimer(annotId) {
  const t = ephemeralTimers.get(annotId);
  if (t) {
    clearInterval(t);
    ephemeralTimers.delete(annotId);
  }
}

function promoteEphemeralNote(ann) {
  if (!ann) return;
  ann.ephemeral = false;
  ann.countdownSec = null;
  ann.timerPaused = false;
  clearEphemeralTimer(ann.id);
}

function startEphemeralCountdown(ann, seconds = 10) {
  clearEphemeralTimer(ann.id);
  ann.countdownSec = seconds;
  ann.timerPaused = false;

  const updateLabel = () => {
    const pv = state.pageViews.get(ann.pageIndex);
    const lbl = pv?.notesLayer.querySelector(`.note-bubble[data-annot-id="${ann.id}"] .bubble-title-label`);
    if (lbl) lbl.textContent = `Hızlı Çeviri · ${ann.countdownSec}s`;
  };
  updateLabel();

  const id = setInterval(() => {
    if (!ann.ephemeral || !state.annotations.includes(ann)) {
      clearEphemeralTimer(ann.id);
      return;
    }
    if (ann.timerPaused) return;
    ann.countdownSec -= 1;
    if (ann.countdownSec <= 0) {
      clearEphemeralTimer(ann.id);
      dismissSingleEphemeral(ann.id);
    } else {
      updateLabel();
    }
  }, 1000);
  ephemeralTimers.set(ann.id, id);
}

function dismissSingleEphemeral(annotId) {
  clearEphemeralTimer(annotId);
  const idx = state.annotations.findIndex((a) => a.id === annotId && a.ephemeral);
  if (idx === -1) return false;
  const pageIndex = state.annotations[idx].pageIndex;
  state.annotations.splice(idx, 1);
  state.openUnpinnedIds.delete(annotId);
  if (state.inspectedNoteId === annotId) state.inspectedNoteId = null;
  renderPageAnnotations(pageIndex);
  renderSidebarAnnotations();
  return true;
}

function dismissEphemeralNotes(exceptId = null) {
  const affectedPages = new Set();
  const kept = [];
  for (const a of state.annotations) {
    if (a.ephemeral && a.id !== exceptId) {
      clearEphemeralTimer(a.id);
      affectedPages.add(a.pageIndex);
      state.openUnpinnedIds.delete(a.id);
      if (state.inspectedNoteId === a.id) state.inspectedNoteId = null;
    } else {
      kept.push(a);
    }
  }
  if (affectedPages.size === 0) return false;
  state.annotations = kept;
  for (const p of affectedPages) renderPageAnnotations(p);
  renderSidebarAnnotations();
  return true;
}

async function runAiOnSelection(task, selInfo) {
  if (!selInfo?.selectedText) {
    showToast('Önce PDF/EPUB üzerinden metin seç', 1800);
    return;
  }
  // Explanations ("Yorumla") are ALWAYS permanent notes.
  // Translations ("Çevir") auto-dismiss after 10s unless user pins/stars or enabled permanent translations in Settings.
  const isEphemeral = task === 'translate' && !Boolean(state.config?.ai?.pinTranslations);
  const pv = state.pageViews.get(selInfo.pageIndex);
  const context = extractSurroundingSentence(pv?.shell, selInfo.selectedText);
  const first = selInfo.rects[0];
  let side = first.x + first.w / 2 < 0.42 ? 'left' : 'right';
  if (pv?.stage.classList.contains('spread-left')) side = 'left';
  if (pv?.stage.classList.contains('spread-right')) side = 'right';

  if (isEphemeral) dismissEphemeralNotes();
  else pushUndo();

  const ann = {
    id: crypto.randomUUID(),
    pageIndex: selInfo.pageIndex,
    // Keep text unpainted — clicking/hovering the margin bubble illuminates its linked passage!
    type: 'note',
    ephemeral: isEphemeral,
    countdownSec: null,
    timerPaused: false,
    color: task === 'translate' ? '#42A5F5' : '#AB47BC',
    opacity: 1.0,
    rects: selInfo.rects,
    anchor: { x: side === 'left' ? first.x : first.x + first.w, y: first.y + first.h / 2 },
    noteText: task === 'translate' ? '⏳ Çevriliyor...' : '⏳ Yorumlanıyor...',
    hasNote: true,
    pinned: false,
    side,
    customPos: null,
    selectedText: selInfo.selectedText.slice(0, 240),
    author: state.config?.author || 'Okuyucu',
    createdAt: new Date().toISOString(),
  };

  if (state.config.noteVisibility === 'hidden') {
    state.config.noteVisibility = 'pinned';
    setNoteVisibilityUI('pinned');
  }

  state.annotations.push(ann);
  state.openUnpinnedIds.add(ann.id);
  state.inspectedNoteId = ann.id;
  window.getSelection()?.removeAllRanges();
  clearActiveRegion();
  renderPageAnnotations(selInfo.pageIndex);
  renderSidebarAnnotations();

  try {
    const res = await window.kenarAPI.runAi({ task, text: selInfo.selectedText, context });
    if (!state.annotations.includes(ann)) return;
    ann.noteText = res.text;
    if (!ann.ephemeral) markDirty();
    renderPageAnnotations(selInfo.pageIndex);
    renderSidebarAnnotations();
    if (ann.ephemeral) {
      startEphemeralCountdown(ann, 10);
    }
  } catch (err) {
    if (!state.annotations.includes(ann)) return;
    ann.noteText = `⚠️ ${err.message}`;
    renderPageAnnotations(selInfo.pageIndex);
    showToast(err.message, 3500);
  }
}

// ---------------------------------------------------------------------------
// Embedded PDF Saving
// ---------------------------------------------------------------------------
async function saveCurrentPdf(silent = false, flatten = false) {
  if (!state.filePath) return false;
  try {
    const persistentAnnots = state.annotations.filter((a) => !a.ephemeral);
    await window.kenarAPI.savePdf({
      filePath: state.filePath,
      annotations: persistentAnnots,
      formValues: state.formValues,
      flatten,
      author: state.config?.author || 'Okuyucu',
    });
    state.dirty = false;
    updateWindowTitle();
    if (!silent) {
      const targetLabel = state.docFormat === 'epub'
        ? 'EPUB'
        : state.docFormat === 'markdown'
          ? 'Markdown (.md)'
          : 'PDF';
      showToast(`${targetLabel} içine gömülerek kaydedildi ✓`);
    }
    return true;
  } catch (err) {
    showToast(`Kaydetme hatası: ${err.message}`, 4000);
    return false;
  }
}

async function savePdfAs(flatten = false) {
  if (!state.pdfDoc) return;
  try {
    const persistentAnnots = state.annotations.filter((a) => !a.ephemeral);
    const res = await window.kenarAPI.savePdfAs({
      annotations: persistentAnnots,
      formValues: state.formValues,
      flatten,
      author: state.config?.author || 'Okuyucu',
      suggestedPath: flatten && state.filePath
        ? state.filePath.replace(/\.(?:pdf|epub|md|markdown)$/i, '-doldurulmus.pdf')
        : state.filePath,
    });
    if (res && !res.canceled) {
      if (!flatten && !res.exportedOnly) {
        state.filePath = res.filePath;
        state.fileName = res.fileName;
        state.dirty = false;
        updateWindowTitle();
      }
      showToast(
        flatten
          ? `Düzleştirilmiş (kilitli) PDF kaydedildi: ${res.fileName} ✓`
          : res.exportedOnly
            ? `Gömülü PDF olarak dışa aktarıldı: ${res.fileName} ✓`
            : `Farklı kaydedildi (gömülü): ${res.fileName} ✓`,
      );
    }
  } catch (err) {
    showToast(`Farklı kaydetme hatası: ${err.message}`, 4000);
  }
}

// ---------------------------------------------------------------------------
// Print Modal (Ctrl+P) — Toner-Friendly White Paper Printing
// ---------------------------------------------------------------------------
function openPrintModal() {
  if (!state.pdfDoc) return;
  els.printTotalPages.textContent = String(state.pageCount || 1);
  els.printCurrentPage.textContent = String(state.currentPage || 1);
  const annotatedRadio = els.printModal.querySelector('input[name="print-mode"][value="annotated"]');
  if (annotatedRadio) annotatedRadio.checked = true;
  for (const b of els.printRangeControl.querySelectorAll('.seg-btn')) {
    b.classList.toggle('active', b.dataset.prange === 'all');
  }
  els.inpPrintRange.value = '';
  els.inpPrintRange.classList.add('hidden');
  els.btnPrintConfirm.disabled = false;
  els.btnPrintConfirm.textContent = '🖨 Yazdır...';
  els.printModal.classList.remove('hidden');
}

function closePrintModal() {
  els.printModal.classList.add('hidden');
}

async function executePrint() {
  if (!state.pdfDoc || !window.kenarAPI?.printPdf) return;
  const modeInput = els.printModal.querySelector('input[name="print-mode"]:checked');
  const includeAnnotations = !modeInput || modeInput.value === 'annotated';
  const activeRangeBtn = els.printRangeControl.querySelector('.seg-btn.active');
  const rangeMode = activeRangeBtn?.dataset.prange || 'all';

  let pageRange = '';
  if (rangeMode === 'current') {
    pageRange = String(state.currentPage || 1);
  } else if (rangeMode === 'custom') {
    pageRange = els.inpPrintRange.value.trim();
    if (!pageRange) {
      showToast('Lütfen bir sayfa aralığı girin (Örn: 1-3, 5)', 2400);
      els.inpPrintRange.focus();
      return;
    }
  }

  els.btnPrintConfirm.disabled = true;
  els.btnPrintConfirm.textContent = '⏳ Hazırlanıyor...';
  try {
    const res = await window.kenarAPI.printPdf({
      filePath: state.filePath,
      includeAnnotations,
      annotations: state.annotations.filter((a) => !a.ephemeral),
      formValues: state.formValues,
      author: state.config?.author || 'Okuyucu',
      pageRange,
    });
    closePrintModal();
    if (res?.canceled) {
      showToast('Yazdırma iptal edildi', 1600);
    } else if (res?.ok) {
      showToast(`Yazdırmaya gönderildi (${res.pageCount || state.pageCount} sayfa) ✓`, 2200);
    } else if (res?.failureReason) {
      showToast(`Yazdırma başarısız: ${res.failureReason}`, 3500);
    }
  } catch (err) {
    showToast(`Yazdırma hatası: ${err.message}`, 3800);
  } finally {
    els.btnPrintConfirm.disabled = false;
    els.btnPrintConfirm.textContent = '🖨 Yazdır...';
  }
}

// ---------------------------------------------------------------------------
// Settings & Config Modal
// ---------------------------------------------------------------------------
async function openSettingsModal() {
  state.settingsDraft = JSON.parse(JSON.stringify(state.config));
  const cfgPath = await window.kenarAPI.getConfigPath();
  els.configPathDisplay.textContent = cfgPath;

  renderShortcutsEditor();
  syncAppearanceInputs();
  syncAiSettingsInputs();
  els.inpAutosave.checked = Boolean(state.settingsDraft.autoSave);
  els.inpAuthor.value = state.settingsDraft.author || 'Okuyucu';
  els.settingsModal.classList.remove('hidden');
}

function populateOllamaModelSelect(models, preferredModel) {
  const unique = [...new Set((models || []).filter(Boolean))];
  if (preferredModel && !unique.includes(preferredModel)) {
    unique.unshift(preferredModel);
  }
  if (!unique.length) unique.push('qwen3:8b');
  els.inpOllamaModel.innerHTML = unique
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
    .join('');

  if (preferredModel && unique.includes(preferredModel)) {
    els.inpOllamaModel.value = preferredModel;
  } else {
    // Auto-prefer a faster non-r1/smaller model if available
    const fastPick = unique.find((m) => !/deepseek-r1/i.test(m) && /:[1-9]b/i.test(m))
      || unique.find((m) => !/deepseek-r1/i.test(m))
      || unique[0];
    els.inpOllamaModel.value = fastPick;
  }
}

async function scanOllamaModelsIntoSelect(silent = false) {
  const url = els.inpOllamaUrl.value.trim() || 'http://127.0.0.1:11434';
  if (!silent) els.aiTestStatus.textContent = 'Ollama taranıyor...';
  try {
    const models = await window.kenarAPI.listOllamaModels(url);
    const cur = state.settingsDraft?.ai?.ollamaModel || els.inpOllamaModel.value;
    const preferred = models.includes(cur) ? cur : null;
    populateOllamaModelSelect(models, preferred);
    if (state.settingsDraft?.ai) {
      state.settingsDraft.ai.ollamaModel = els.inpOllamaModel.value;
    }
    if (!silent || models.length) {
      els.aiTestStatus.textContent = models.length
        ? `✓ ${models.length} yerel model bulundu (${models.join(', ')})`
        : 'Ollama çalışıyor ama yüklü model yok (ollama pull qwen3:8b)';
    }
  } catch (err) {
    if (!silent) els.aiTestStatus.textContent = `✕ ${err.message}`;
  }
}

function syncAiSettingsInputs() {
  const ai = state.settingsDraft.ai || (state.settingsDraft.ai = { provider: 'off', targetLanguage: 'Türkçe' });
  els.inpAiProvider.value = ai.provider || 'off';
  els.inpAiLang.value = ai.targetLanguage || 'Türkçe';
  els.inpAiPinTranslations.checked = Boolean(ai.pinTranslations);
  els.inpOllamaUrl.value = ai.ollamaUrl || 'http://127.0.0.1:11434';
  populateOllamaModelSelect([ai.ollamaModel || 'qwen3:8b'], ai.ollamaModel || 'qwen3:8b');
  els.inpOpenaiUrl.value = ai.openaiBaseUrl || 'http://127.0.0.1:1234/v1';
  els.inpOpenaiModel.value = ai.openaiModel || 'local-model';
  els.inpOpenaiKey.value = ai.apiKey || '';
  els.inpGeminiModel.value = ai.geminiModel || 'gemini-2.5-flash';
  els.inpGeminiKey.value = ai.geminiApiKey || ai.apiKey || '';
  els.aiBoxOllama.classList.toggle('hidden', ai.provider !== 'ollama');
  els.aiBoxOpenai.classList.toggle('hidden', ai.provider !== 'openai');
  els.aiBoxGemini.classList.toggle('hidden', ai.provider !== 'gemini');
  els.aiTestStatus.textContent = '';
  if (ai.provider === 'ollama') {
    scanOllamaModelsIntoSelect(true);
  }
}

function renderShortcutsEditor() {
  els.shortcutsTbody.innerHTML = '';
  const list = state.settingsDraft.shortcuts || [];

  list.forEach((sc, idx) => {
    const tr = document.createElement('tr');

    // Key capture button
    const tdKey = document.createElement('td');
    const keyBtn = document.createElement('button');
    keyBtn.className = 'key-capture-btn';
    keyBtn.textContent = sc.key ? formatKeyLabel(sc.key) : '?';
    keyBtn.title = 'Tıkla ve istediğin tek harfe (veya Space) bas';
    keyBtn.addEventListener('click', () => {
      document.querySelectorAll('.key-capture-btn.listening').forEach((b) => b.classList.remove('listening'));
      keyBtn.classList.add('listening');
      keyBtn.textContent = '...';
      state.listeningKeyRow = { idx, btn: keyBtn };
    });
    tdKey.appendChild(keyBtn);

    // Type select
    const tdType = document.createElement('td');
    const selType = document.createElement('select');
    selType.innerHTML = `
      <option value="underline">Alt Çizgi</option>
      <option value="highlight">Boyama (Highlight)</option>
      <option value="strikeout">Üstü Çizili</option>
      <option value="note">Kenar Notu</option>
      <option value="vocab">Kelime / Lügat</option>
      <option value="ai_translate">AI Çevir (Baloncuk)</option>
      <option value="ai_explain">AI Yorumla (Baloncuk)</option>
    `;
    selType.value = sc.type;
    selType.addEventListener('change', () => {
      sc.type = selType.value;
      sc.opacity = sc.type === 'highlight' ? 0.42 : sc.type === 'note' ? 0.35 : 1.0;
      opInput.value = String(Math.round(sc.opacity * 100));
    });
    tdType.appendChild(selType);

    // Color picker
    const tdColor = document.createElement('td');
    const colInput = document.createElement('input');
    colInput.type = 'color';
    colInput.value = sc.color || '#FFE066';
    colInput.addEventListener('input', () => { sc.color = colInput.value; });
    tdColor.appendChild(colInput);

    // Opacity
    const tdOp = document.createElement('td');
    const opInput = document.createElement('input');
    opInput.type = 'range';
    opInput.min = '20';
    opInput.max = '100';
    opInput.style.width = '70px';
    opInput.value = String(Math.round((sc.opacity ?? 1) * 100));
    opInput.addEventListener('input', () => { sc.opacity = Number(opInput.value) / 100; });
    tdOp.appendChild(opInput);

    // Label
    const tdLabel = document.createElement('td');
    const lblInput = document.createElement('input');
    lblInput.type = 'text';
    lblInput.value = sc.label || '';
    lblInput.placeholder = 'Örn: Kırmızı Alt Çizgi';
    lblInput.addEventListener('input', () => { sc.label = lblInput.value; });
    tdLabel.appendChild(lblInput);

    // Remove
    const tdDel = document.createElement('td');
    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn small';
    delBtn.textContent = '✕';
    delBtn.title = 'Kısayolu sil';
    delBtn.addEventListener('click', () => {
      state.settingsDraft.shortcuts.splice(idx, 1);
      renderShortcutsEditor();
    });
    tdDel.appendChild(delBtn);

    tr.append(tdKey, tdType, tdColor, tdOp, tdLabel, tdDel);
    els.shortcutsTbody.appendChild(tr);
  });
}

function syncAppearanceInputs() {
  const d = state.settingsDraft;
  for (const card of els.themeCards.querySelectorAll('.theme-card')) {
    card.classList.toggle('active', card.dataset.themePick === d.theme);
  }
  const info = resolveEffectivePaperColors(d);
  els.inpPaperEnabled.checked = Boolean(d.paperColorEnabled);
  els.inpPaperColor.value = info.paperHex.toLowerCase();
  els.inpAutoInk.checked = info.autoInk;
  els.inpInkColor.value = (info.autoInk ? info.effectiveInk : info.requestedInk).toLowerCase();
  els.inpInkColor.disabled = info.autoInk;
  formatContrastBadge(els.settingsContrastBadge, info, Boolean(d.paperColorEnabled));

  els.inpBrightness.value = String(d.pageBrightness ?? 98);
  els.lblBrightness.textContent = `${d.pageBrightness ?? 98}%`;
  els.inpContrast.value = String(d.pageContrast ?? 100);
  els.lblContrast.textContent = `${d.pageContrast ?? 100}%`;
  els.inpNoteFont.value = d.noteFont || 'Georgia, serif';
  els.inpNoteSize.value = String(d.noteFontSize ?? 13);
  els.lblNoteSize.textContent = `${d.noteFontSize ?? 13}px`;
  els.inpUiFont.value = d.uiFont || "'Segoe UI', system-ui, sans-serif";
  els.inpDefaultVis.value = d.noteVisibility || 'pinned';
}

// ---------------------------------------------------------------------------
// Global Keyboard & Event Listeners
// ---------------------------------------------------------------------------
function bindEvents() {
  // Toolbar actions
  els.btnSidebar.addEventListener('click', () => els.sidebar.classList.toggle('collapsed'));
  els.btnOpen.addEventListener('click', openPdfDialog);
  els.btnWelcomeOpen.addEventListener('click', openPdfDialog);
  els.btnWelcomeSettings.addEventListener('click', openSettingsModal);
  els.btnSave.addEventListener('click', () => saveCurrentPdf(false));
  els.btnSaveAs.addEventListener('click', savePdfAs);
  els.btnPrint.addEventListener('click', openPrintModal);
  els.btnUndo.addEventListener('click', undo);
  els.btnRedo.addEventListener('click', redo);

  els.btnPrevPage.addEventListener('click', () => {
    const step = state.config?.viewMode === 'double' && state.pageCount > 1 ? 2 : 1;
    scrollToPage(state.currentPage - step);
  });
  els.btnNextPage.addEventListener('click', () => {
    const step = state.config?.viewMode === 'double' && state.pageCount > 1 ? 2 : 1;
    scrollToPage(state.currentPage + step);
  });
  els.pageInput.addEventListener('change', () => scrollToPage(Number(els.pageInput.value) || 1));

  els.btnZoomOut.addEventListener('click', () => setZoom(state.zoom - 0.15));
  els.btnZoomIn.addEventListener('click', () => setZoom(state.zoom + 0.15));
  els.btnZoomFit.addEventListener('click', fitPageWidth);

  // Single vs Double (2-page spread) View Mode
  els.viewModeControl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setViewMode(btn.dataset.view);
  });

  // Image / Scanned PDF Region Drawing Toggle
  els.btnRegionMode.addEventListener('click', () => {
    setRegionMode(!state.regionMode);
    if (state.regionMode) setFillTool('none');
    showToast(
      state.regionMode
        ? 'Bölge çizim modu açık — fareyle sürükle, sonra tek harfe bas'
        : 'Normal metin seçim moduna dönüldü',
      2000,
    );
  });

  // Fill & Sign Toolbar Toggle & Actions
  els.btnFillToggle.addEventListener('click', () => {
    state.fillBarOpen = !state.fillBarOpen;
    els.fillBar.classList.toggle('hidden', !state.fillBarOpen);
    els.btnFillToggle.classList.toggle('active', state.fillBarOpen);
    if (!state.fillBarOpen) setFillTool('none');
  });
  els.btnCloseFill.addEventListener('click', () => {
    state.fillBarOpen = false;
    els.fillBar.classList.add('hidden');
    els.btnFillToggle.classList.remove('active');
    setFillTool('none');
  });
  els.fillBar.addEventListener('click', (e) => {
    const btn = e.target.closest('.fill-tool-btn');
    if (!btn) return;
    const tool = btn.dataset.fillTool;
    if (tool === 'signature' && !state.config?.savedSignature) {
      openSignatureModal();
      return;
    }
    setRegionMode(false);
    setFillTool(tool);
  });
  els.btnEditSignature.addEventListener('click', openSignatureModal);
  els.btnFlattenSave.addEventListener('click', () => savePdfAs(true));

  // Signature Modal
  const closeSig = () => els.signatureModal.classList.add('hidden');
  els.btnCloseSig.addEventListener('click', closeSig);
  els.btnSigCancel.addEventListener('click', closeSig);
  els.btnSigClear.addEventListener('click', () => sigPad?.clear());
  document.querySelectorAll('.sig-color-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sig-color-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      sigPad?.setColor(btn.dataset.sigColor);
    });
  });
  els.inpSigFile.addEventListener('change', async () => {
    const f = els.inpSigFile.files?.[0];
    if (f && sigPad) {
      await sigPad.loadImageFile(f);
    }
  });
  els.btnSigUse.addEventListener('click', async () => {
    const dataUrl = sigPad?.exportTrimmedDataUrl();
    if (!dataUrl) {
      showToast('Lütfen önce imza çiz veya PNG yükle', 2000);
      return;
    }
    state.config.savedSignature = dataUrl;
    await window.kenarAPI.saveConfig(state.config);
    closeSig();
    setFillTool('signature');
    showToast('İmza hazır! PDF’te koymak istediğin yere tıkla', 2200);
  });

  // Lügat Sidebar Scope & Export
  els.vocabScopeControl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    state.vocabScope = btn.dataset.vscope;
    for (const b of els.vocabScopeControl.querySelectorAll('.seg-btn')) {
      b.classList.toggle('active', b.dataset.vscope === state.vocabScope);
    }
    renderVocabSidebar();
  });
  els.vocabSearch.addEventListener('input', renderVocabSidebar);

  const getActiveVocabExportList = () => {
    if (state.vocabScope === 'all') return state.globalVocab;
    return state.annotations
      .filter((a) => a.type === 'vocab' || a.starredToVocab)
      .map((a) => ({
        word: a.word || a.selectedText,
        meaning: a.noteText,
        phonetic: a.phonetic,
        context: a.context,
        bookName: state.fileName,
      }));
  };
  els.btnVocabExportAnki.addEventListener('click', () => {
    const items = getActiveVocabExportList();
    if (!items.length) return showToast('Dışa aktarılacak kelime yok');
    triggerTextFileDownload(exportVocabAsAnkiTsv(items), 'cemread-anki-lugat.tsv', 'text/tab-separated-values;charset=utf-8');
    showToast(`${items.length} kelime Anki (.tsv) olarak indirildi ✓`);
  });
  els.btnVocabExportMd.addEventListener('click', () => {
    const items = getActiveVocabExportList();
    if (!items.length) return showToast('Dışa aktarılacak kelime yok');
    triggerTextFileDownload(exportVocabAsMarkdown(items), 'cemread-lugat.md', 'text/markdown;charset=utf-8');
    showToast(`${items.length} kelime Markdown (.md) olarak indirildi ✓`);
  });

  // Vocab Edit Modal
  const closeVocabModal = () => els.vocabEditModal.classList.add('hidden');
  els.btnCloseVocabEdit.addEventListener('click', closeVocabModal);
  els.btnVocabRedefine.addEventListener('click', async () => {
    const ann = state.annotations.find((a) => a.id === state.editingVocabAnnotId);
    const word = els.inpVocabWord.value.trim();
    if (!word) return;
    els.inpVocabMeaning.value = '⏳ Aranıyor...';
    const res = await window.kenarAPI.defineWord({ word, context: ann?.context || '' });
    els.inpVocabMeaning.value = res?.meaning || '';
    if (ann && res?.source) ann.dictSource = res.source;
    if (ann && res?.phonetic) ann.phonetic = res.phonetic;
  });
  els.btnVocabEditSave.addEventListener('click', async () => {
    const ann = state.annotations.find((a) => a.id === state.editingVocabAnnotId);
    if (!ann) return closeVocabModal();
    pushUndo();
    ann.type = 'vocab';
    ann.word = els.inpVocabWord.value.trim() || ann.word || ann.selectedText;
    ann.noteText = els.inpVocabMeaning.value.trim();
    markDirty();
    await window.kenarAPI.upsertVocabulary({
      word: ann.word,
      meaning: ann.noteText,
      phonetic: ann.phonetic || '',
      source: ann.dictSource || 'Elle',
      context: ann.context || '',
      bookName: state.fileName || '',
      filePath: state.filePath || '',
      pageIndex: ann.pageIndex,
      annotId: ann.id,
    });
    await refreshGlobalVocab();
    renderPageAnnotations(ann.pageIndex);
    renderSidebarAnnotations();
    closeVocabModal();
    showToast('Lügat güncellendi ✓', 1500);
  });

  // Popover Vocab & AI Explain buttons
  els.popVocab.addEventListener('click', () => {
    const ann = state.annotations.find((a) => a.id === state.activeAnnotId);
    if (!ann) return;
    hideAnnotPopover();
    openVocabEditModal(ann);
  });
  els.popAiExplain.addEventListener('click', async () => {
    const ann = state.annotations.find((a) => a.id === state.activeAnnotId);
    if (!ann || !ann.selectedText) return;
    hideAnnotPopover();
    const pv = state.pageViews.get(ann.pageIndex);
    const context = extractSurroundingSentence(pv?.shell, ann.selectedText);
    ann.hasNote = true;
    ann.pinned = true;
    ann.noteText = '⏳ Yorumlanıyor...';
    state.openUnpinnedIds.add(ann.id);
    renderPageAnnotations(ann.pageIndex);
    try {
      const res = await window.kenarAPI.runAi({ task: 'explain', text: ann.selectedText, context });
      ann.noteText = res.text;
      markDirty();
      renderPageAnnotations(ann.pageIndex);
      renderSidebarAnnotations();
    } catch (err) {
      ann.noteText = `⚠️ ${err.message}`;
      renderPageAnnotations(ann.pageIndex);
    }
  });

  // AI Settings Tab listeners
  const readDraftAiFromInputs = () => ({
    provider: els.inpAiProvider.value,
    targetLanguage: els.inpAiLang.value,
    pinTranslations: els.inpAiPinTranslations.checked,
    ollamaUrl: els.inpOllamaUrl.value.trim() || 'http://127.0.0.1:11434',
    ollamaModel: els.inpOllamaModel.value.trim() || 'qwen2.5:7b',
    openaiBaseUrl: els.inpOpenaiUrl.value.trim() || 'http://127.0.0.1:1234/v1',
    openaiModel: els.inpOpenaiModel.value.trim() || 'local-model',
    apiKey: els.inpAiProvider.value === 'gemini' ? els.inpGeminiKey.value.trim() : els.inpOpenaiKey.value.trim(),
    geminiModel: els.inpGeminiModel.value.trim() || 'gemini-2.5-flash',
    geminiApiKey: els.inpGeminiKey.value.trim(),
  });
  els.inpAiProvider.addEventListener('change', () => {
    state.settingsDraft.ai = readDraftAiFromInputs();
    syncAiSettingsInputs();
  });
  els.btnScanOllama.addEventListener('click', () => scanOllamaModelsIntoSelect(false));
  els.inpOllamaModel.addEventListener('change', () => {
    if (state.settingsDraft?.ai) state.settingsDraft.ai.ollamaModel = els.inpOllamaModel.value;
  });
  els.btnTestAi.addEventListener('click', async () => {
    const aiCfg = readDraftAiFromInputs();
    if (aiCfg.provider === 'off') {
      els.aiTestStatus.textContent = 'AI kapalı — API’siz açık sözlük (TDK / Free Dictionary) aktif ✓';
      return;
    }
    els.aiTestStatus.textContent = 'Test ediliyor...';
    try {
      const res = await window.kenarAPI.runAi({ aiOverride: aiCfg, task: 'translate', text: 'Hello world' });
      els.aiTestStatus.textContent = `✓ Bağlantı başarılı (${res.provider}): "${res.text.slice(0, 48)}"`;
    } catch (err) {
      els.aiTestStatus.textContent = `✕ ${err.message}`;
    }
  });

  // Note Visibility 3-way switch: Çizgi (pinned) | Tümü (all) | Gizle (hidden)
  els.noteVisControl.addEventListener('click', async (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const mode = btn.dataset.mode;
    state.config.noteVisibility = mode;
    if (mode === 'pinned' || mode === 'hidden') {
      // Immediately fold unpinned bubbles into clickable lines (or hide all)
      state.openUnpinnedIds.clear();
      state.inspectedNoteId = null;
    }
    setNoteVisibilityUI(mode);
    await window.kenarAPI.saveConfig(state.config);
    refreshAllRenderedAnnotations();
  });

  // Quick Add Note button
  els.btnAddNote.addEventListener('mousedown', (e) => {
    e.preventDefault(); // preserve text selection
    const noteShortcut = (state.config?.shortcuts || []).find((s) => s.type === 'note') || {
      key: 'n', type: 'note', color: '#FFB300', opacity: 0.35, label: 'Kenar Notu',
    };
    applyShortcutAction(noteShortcut);
  });

  // Quick Theme Selector
  els.themeSelect.addEventListener('change', async () => {
    state.config.theme = els.themeSelect.value;
    applyConfigToUI(state.config);
    await window.kenarAPI.saveConfig(state.config);
  });

  // Quick Paper Color & Session Font Popover
  const positionPaperPopover = () => {
    const rect = els.btnPaperColor.getBoundingClientRect();
    const popW = Math.min(296, window.innerWidth - 16);
    const desiredLeft = rect.right - popW;
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - popW - 8, desiredLeft));
    els.paperPopover.style.top = `${Math.min(window.innerHeight - 120, rect.bottom + 6)}px`;
    els.paperPopover.style.left = `${clampedLeft}px`;
    els.paperPopover.style.right = 'auto';
  };

  els.btnPaperColor.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = els.paperPopover.classList.contains('hidden');
    if (isHidden) {
      syncPaperPopoverUI(state.config, resolveEffectivePaperColors(state.config));
      els.paperPopover.classList.remove('hidden');
      positionPaperPopover();
    } else {
      els.paperPopover.classList.add('hidden');
    }
  });

  const commitPaperChange = async (partial, save = true) => {
    Object.assign(state.config, partial);
    if (state.config.autoInkColor !== false) {
      state.config.inkColor = computeAutoInkHex(state.config.paperColor || '#F5ECD7');
    }
    applyPaperColorToDOM(state.config);
    if (save) await window.kenarAPI.saveConfig(state.config);
  };

  els.popPaperEnabled.addEventListener('change', () => {
    commitPaperChange({ paperColorEnabled: els.popPaperEnabled.checked });
  });
  els.popPaperPresets.addEventListener('click', (e) => {
    const btn = e.target.closest('.paper-preset');
    if (!btn) return;
    commitPaperChange({ paperColorEnabled: true, paperColor: btn.dataset.paper });
  });
  els.popPaperColor.addEventListener('input', () => {
    commitPaperChange({ paperColorEnabled: true, paperColor: els.popPaperColor.value }, false);
  });
  els.popPaperColor.addEventListener('change', () => {
    commitPaperChange({ paperColorEnabled: true, paperColor: els.popPaperColor.value }, true);
  });
  els.popInkColor.addEventListener('input', () => {
    commitPaperChange({ paperColorEnabled: true, autoInkColor: false, inkColor: els.popInkColor.value }, false);
  });
  els.popInkColor.addEventListener('change', () => {
    commitPaperChange({ paperColorEnabled: true, autoInkColor: false, inkColor: els.popInkColor.value }, true);
  });
  els.popAutoInk.addEventListener('change', () => {
    commitPaperChange({ autoInkColor: els.popAutoInk.checked });
  });
  els.popPaperReset.addEventListener('click', () => {
    commitPaperChange({ paperColorEnabled: false });
    showToast('Tema varsayılan kağıt rengine dönüldü', 1500);
  });

  // Session-only Font Family & Font Scale controls inside Paper Popover
  els.popSessionFont.addEventListener('change', () => {
    state.sessionFont.family = els.popSessionFont.value;
    const isReflow = state.docFormat === 'markdown' || state.docFormat === 'epub';
    applySessionFontChange({ scaleChanged: isReflow });
  });
  els.popFontDec.addEventListener('click', () => {
    const next = Math.max(0.80, Math.round((state.sessionFont.scale - 0.05) * 100) / 100);
    if (next === state.sessionFont.scale) return;
    state.sessionFont.scale = next;
    applySessionFontChange({ scaleChanged: true });
  });
  els.popFontInc.addEventListener('click', () => {
    const next = Math.min(1.40, Math.round((state.sessionFont.scale + 0.05) * 100) / 100);
    if (next === state.sessionFont.scale) return;
    state.sessionFont.scale = next;
    applySessionFontChange({ scaleChanged: true });
  });
  els.popFontReset.addEventListener('click', () => {
    const scaleWasChanged = Math.abs((state.sessionFont.scale || 1) - 1) > 0.01;
    state.sessionFont.family = '';
    state.sessionFont.scale = 1.0;
    applySessionFontChange({ scaleChanged: scaleWasChanged || state.docFormat === 'markdown' });
  });

  // 3-level Text Sharpness (Yumuşak | Net | Keskin HD) inside Paper Popover
  els.popSharpnessControl.addEventListener('click', async (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    const mode = normalizeSharpness(btn.dataset.sharpness);
    await setTextSharpness(mode, true);
    const labels = { soft: 'Yumuşak', crisp: 'Net (2x HD)', hd: 'Keskin HD' };
    showToast(`Yazı netliği: ${labels[mode]}`, 1500);
  });

  // Print Modal listeners
  const setPrintRangeMode = (mode) => {
    for (const b of els.printRangeControl.querySelectorAll('.seg-btn')) {
      b.classList.toggle('active', b.dataset.prange === mode);
    }
    const isCustom = mode === 'custom';
    els.inpPrintRange.classList.toggle('hidden', !isCustom);
    if (isCustom) {
      els.inpPrintRange.focus();
      els.inpPrintRange.select();
    }
  };
  els.printRangeControl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setPrintRangeMode(btn.dataset.prange);
  });
  els.btnClosePrint.addEventListener('click', closePrintModal);
  els.btnPrintCancel.addEventListener('click', closePrintModal);
  els.btnPrintConfirm.addEventListener('click', executePrint);
  els.inpPrintRange.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      executePrint();
    } else if (e.key === 'Escape') {
      closePrintModal();
    }
  });

  // Reading Mode
  els.btnReadingMode.addEventListener('click', () => openReadingMode(state.currentPage));
  els.readingClose.addEventListener('click', () => {
    state.readingModeOpen = false;
    els.readingOverlay.classList.add('hidden');
  });
  els.readingPrev.addEventListener('click', () => renderReadingModePage(state.currentPage - 1));
  els.readingNext.addEventListener('click', () => renderReadingModePage(state.currentPage + 1));
  els.readingFontSelect.addEventListener('change', async () => {
    state.config.readingFont = els.readingFontSelect.value;
    applyConfigToUI(state.config);
    await window.kenarAPI.saveConfig(state.config);
  });
  els.readingFontDec.addEventListener('click', async () => {
    state.config.readingFontSize = Math.max(13, (state.config.readingFontSize || 18) - 2);
    applyConfigToUI(state.config);
    await window.kenarAPI.saveConfig(state.config);
  });
  els.readingFontInc.addEventListener('click', async () => {
    state.config.readingFontSize = Math.min(30, (state.config.readingFontSize || 18) + 2);
    applyConfigToUI(state.config);
    await window.kenarAPI.saveConfig(state.config);
  });

  // Search bar
  els.btnSearch.addEventListener('click', () => {
    els.searchBar.classList.remove('hidden');
    els.searchInput.focus();
    els.searchInput.select();
  });
  els.btnSearchClose.addEventListener('click', () => {
    els.searchBar.classList.add('hidden');
    clearSearchHighlights();
  });
  let searchDebounce = null;
  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => runSearch(els.searchInput.value), 250);
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpToSearchMatch(state.searchIndex + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      els.searchBar.classList.add('hidden');
      clearSearchHighlights();
    }
  });
  els.btnSearchPrev.addEventListener('click', () => jumpToSearchMatch(state.searchIndex - 1));
  els.btnSearchNext.addEventListener('click', () => jumpToSearchMatch(state.searchIndex + 1));

  // Sidebar tabs & filter
  document.querySelectorAll('.sidebar-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.sidebar-tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.sidebar-panel').forEach((p) => p.classList.remove('active'));
      tab.classList.add('active');
      $(`sidebar-${tab.dataset.tab}`).classList.add('active');
    });
  });
  els.sidebarSearch.addEventListener('input', renderSidebarAnnotations);
  els.sidebarOnlyNotes.addEventListener('change', renderSidebarAnnotations);

  // Annotation micro-popover
  els.popNote.addEventListener('click', () => {
    const ann = state.annotations.find((a) => a.id === state.activeAnnotId);
    if (!ann) return;
    pushUndo();
    ann.hasNote = true;
    ann.pinned = true;
    if (state.config.noteVisibility === 'hidden') {
      state.config.noteVisibility = 'pinned';
      setNoteVisibilityUI('pinned');
    }
    state.openUnpinnedIds.add(ann.id);
    markDirty();
    hideAnnotPopover();
    renderPageAnnotations(ann.pageIndex, ann.id);
    renderSidebarAnnotations();
  });
  els.popDelete.addEventListener('click', () => {
    if (state.activeAnnotId) deleteAnnotation(state.activeAnnotId);
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#annot-popover') && !e.target.closest('.annot-rect')) {
      hideAnnotPopover();
    }
    if (!e.target.closest('#paper-popover') && !e.target.closest('#btn-paper-color')) {
      els.paperPopover.classList.add('hidden');
    }
    if (!e.target.closest('.note-bubble') && !e.target.closest('.shortcut-chip')) {
      if (state.inspectedNoteId) setInspectedNote(null);
    }
  });

  // Settings Modal
  els.btnSettings.addEventListener('click', openSettingsModal);
  els.btnRibbonConfig.addEventListener('click', openSettingsModal);
  const closeSettings = () => {
    state.listeningKeyRow = null;
    els.settingsModal.classList.add('hidden');
    applyConfigToUI(state.config); // revert unsaved preview
  };
  els.btnCloseSettings.addEventListener('click', closeSettings);
  els.btnCancelSettings.addEventListener('click', closeSettings);

  document.querySelectorAll('.modal-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.modal-tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.modal-section').forEach((s) => s.classList.remove('active'));
      tab.classList.add('active');
      document.querySelector(`[data-msection="${tab.dataset.mtab}"]`).classList.add('active');
    });
  });

  els.btnAddShortcut.addEventListener('click', () => {
    state.settingsDraft.shortcuts.push({
      key: '',
      type: 'underline',
      color: '#FF7043',
      opacity: 1.0,
      label: 'Yeni Renk',
    });
    renderShortcutsEditor();
  });

  els.btnResetShortcuts.addEventListener('click', async () => {
    const fresh = await window.kenarAPI.resetConfig();
    state.settingsDraft = JSON.parse(JSON.stringify(fresh));
    renderShortcutsEditor();
    syncAppearanceInputs();
    showToast('Varsayılan ayarlara sıfırlandı');
  });

  els.themeCards.addEventListener('click', (e) => {
    const card = e.target.closest('.theme-card');
    if (!card) return;
    state.settingsDraft.theme = card.dataset.themePick;
    document.documentElement.setAttribute('data-theme', state.settingsDraft.theme);
    syncAppearanceInputs();
  });

  const previewDraftPaper = () => {
    if (state.settingsDraft.autoInkColor !== false) {
      state.settingsDraft.inkColor = computeAutoInkHex(state.settingsDraft.paperColor || '#F5ECD7');
    }
    applyPaperColorToDOM(state.settingsDraft);
    syncAppearanceInputs();
  };
  els.inpPaperEnabled.addEventListener('change', () => {
    state.settingsDraft.paperColorEnabled = els.inpPaperEnabled.checked;
    previewDraftPaper();
  });
  els.inpPaperColor.addEventListener('input', () => {
    state.settingsDraft.paperColorEnabled = true;
    state.settingsDraft.paperColor = els.inpPaperColor.value;
    previewDraftPaper();
  });
  els.inpInkColor.addEventListener('input', () => {
    state.settingsDraft.paperColorEnabled = true;
    state.settingsDraft.autoInkColor = false;
    state.settingsDraft.inkColor = els.inpInkColor.value;
    previewDraftPaper();
  });
  els.inpAutoInk.addEventListener('change', () => {
    state.settingsDraft.autoInkColor = els.inpAutoInk.checked;
    previewDraftPaper();
  });
  els.inpBrightness.addEventListener('input', () => {
    state.settingsDraft.pageBrightness = Number(els.inpBrightness.value);
    els.lblBrightness.textContent = `${state.settingsDraft.pageBrightness}%`;
    document.documentElement.style.setProperty('--page-brightness', `${state.settingsDraft.pageBrightness}%`);
  });
  els.inpContrast.addEventListener('input', () => {
    state.settingsDraft.pageContrast = Number(els.inpContrast.value);
    els.lblContrast.textContent = `${state.settingsDraft.pageContrast}%`;
    document.documentElement.style.setProperty('--page-contrast', `${state.settingsDraft.pageContrast}%`);
  });
  els.inpNoteFont.addEventListener('change', () => {
    state.settingsDraft.noteFont = els.inpNoteFont.value;
    document.documentElement.style.setProperty('--note-font', state.settingsDraft.noteFont);
  });
  els.inpNoteSize.addEventListener('input', () => {
    state.settingsDraft.noteFontSize = Number(els.inpNoteSize.value);
    els.lblNoteSize.textContent = `${state.settingsDraft.noteFontSize}px`;
    document.documentElement.style.setProperty('--note-font-size', `${state.settingsDraft.noteFontSize}px`);
  });
  els.inpUiFont.addEventListener('change', () => {
    state.settingsDraft.uiFont = els.inpUiFont.value;
    document.documentElement.style.setProperty('--ui-font', state.settingsDraft.uiFont);
  });
  els.inpDefaultVis.addEventListener('change', () => {
    state.settingsDraft.noteVisibility = els.inpDefaultVis.value;
  });

  els.btnOpenConfig.addEventListener('click', () => window.kenarAPI.openConfigFile());
  els.btnReloadConfig.addEventListener('click', async () => {
    const fresh = await window.kenarAPI.getConfig();
    applyConfigToUI(fresh);
    state.settingsDraft = JSON.parse(JSON.stringify(fresh));
    renderShortcutsEditor();
    syncAppearanceInputs();
    refreshAllRenderedAnnotations();
    showToast('config.json yeniden yüklendi ✓');
  });

  els.btnSaveSettings.addEventListener('click', async () => {
    state.settingsDraft.autoSave = els.inpAutosave.checked;
    state.settingsDraft.author = els.inpAuthor.value.trim() || 'Okuyucu';
    state.settingsDraft.ai = {
      provider: els.inpAiProvider.value,
      targetLanguage: els.inpAiLang.value,
      pinTranslations: els.inpAiPinTranslations.checked,
      ollamaUrl: els.inpOllamaUrl.value.trim() || 'http://127.0.0.1:11434',
      ollamaModel: els.inpOllamaModel.value.trim() || 'qwen2.5:7b',
      openaiBaseUrl: els.inpOpenaiUrl.value.trim() || 'http://127.0.0.1:1234/v1',
      openaiModel: els.inpOpenaiModel.value.trim() || 'local-model',
      apiKey: els.inpAiProvider.value === 'gemini' ? els.inpGeminiKey.value.trim() : els.inpOpenaiKey.value.trim(),
      geminiModel: els.inpGeminiModel.value.trim() || 'gemini-2.5-flash',
      geminiApiKey: els.inpGeminiKey.value.trim(),
    };
    // Filter out empty key rows
    state.settingsDraft.shortcuts = (state.settingsDraft.shortcuts || [])
      .filter((s) => s.key && s.key.trim().length > 0)
      .map((s) => ({ ...s, key: normalizeKey(s.key) }));

    const saved = await window.kenarAPI.saveConfig(state.settingsDraft);
    applyConfigToUI(saved);
    refreshAllRenderedAnnotations();
    state.listeningKeyRow = null;
    els.settingsModal.classList.add('hidden');
    showToast('Ayarlar ve config.json kaydedildi ✓');
  });

  // Drag & drop PDF anywhere on window
  els.viewerContainer.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.viewerContainer.classList.add('drag-over');
  });
  els.viewerContainer.addEventListener('dragleave', () => {
    els.viewerContainer.classList.remove('drag-over');
  });
  els.viewerContainer.addEventListener('drop', (e) => {
    e.preventDefault();
    els.viewerContainer.classList.remove('drag-over');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const fp = window.kenarAPI.getPathForFile(file);
    const lower = (fp || '').toLowerCase();
    if (lower.endsWith('.pdf') || lower.endsWith('.epub') || lower.endsWith('.md') || lower.endsWith('.markdown')) {
      loadPdfFromPath(fp);
    } else {
      showToast('Lütfen geçerli bir .pdf, .epub veya .md dosyası bırakın.');
    }
  });

  // Ctrl + Mouse Wheel Zoom (smoothly debounced & preserves scroll ratio)
  els.viewerContainer.addEventListener('wheel', (e) => {
    if (e.ctrlKey && state.pdfDoc) {
      e.preventDefault();
      setZoom(state.zoom + (e.deltaY < 0 ? 0.12 : -0.12), false);
    }
  }, { passive: false });

  // Global Keyboard Shortcuts
  window.addEventListener('keydown', (e) => {
    // Key capture mode inside Settings Modal
    if (state.listeningKeyRow) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        renderShortcutsEditor();
        state.listeningKeyRow = null;
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const k = normalizeKey(e.key);
        const dup = state.settingsDraft.shortcuts.findIndex((s, i) => i !== state.listeningKeyRow.idx && normalizeKey(s.key) === k);
        if (dup !== -1) {
          showToast(`"${formatKeyLabel(k)}" tuşu zaten başka bir işleme atanmış!`, 2400);
          return;
        }
        state.settingsDraft.shortcuts[state.listeningKeyRow.idx].key = k;
        state.listeningKeyRow = null;
        renderShortcutsEditor();
      }
      return;
    }

    // Standard Ctrl/Cmd combos
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'o') { e.preventDefault(); openPdfDialog(); return; }
      if (k === 'p') { e.preventDefault(); openPrintModal(); return; }
      if (k === 's' && e.shiftKey) { e.preventDefault(); savePdfAs(); return; }
      if (k === 's') { e.preventDefault(); saveCurrentPdf(false); return; }
      if (k === 'f') {
        e.preventDefault();
        if (state.pdfDoc) {
          els.searchBar.classList.remove('hidden');
          els.searchInput.focus();
          els.searchInput.select();
        }
        return;
      }
      if (k === 'z' && !isEditableTarget(e.target)) { e.preventDefault(); undo(); return; }
      if (k === 'y' && !isEditableTarget(e.target)) { e.preventDefault(); redo(); return; }
      if (k === '=' || k === '+') { e.preventDefault(); setZoom(state.zoom + 0.15); return; }
      if (k === '-') { e.preventDefault(); setZoom(state.zoom - 0.15); return; }
      return;
    }

    // Ignore single-letter shortcuts while typing inside any input/textarea or while modals are open
    if (isEditableTarget(e.target)) return;
    if (!els.printModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closePrintModal();
      return;
    }
    if (!els.settingsModal.classList.contains('hidden')) return;
    if (!els.unsavedModal.classList.contains('hidden')) return;
    if (state.readingModeOpen) {
      if (e.key === 'Escape') {
        state.readingModeOpen = false;
        els.readingOverlay.classList.add('hidden');
      }
      return;
    }

    if (e.key === 'Escape') {
      if (dismissEphemeralNotes()) { e.preventDefault(); return; }
      if (state.activeRegion) { e.preventDefault(); clearActiveRegion(); return; }
      if (state.fillTool !== 'none') { e.preventDefault(); setFillTool('none'); return; }
      if (state.activeAnnotId) { e.preventDefault(); hideAnnotPopover(); return; }
    }

    // Delete / Backspace removes the currently clicked annotation
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.activeAnnotId) {
      e.preventDefault();
      deleteAnnotation(state.activeAnnotId);
      return;
    }

    // Left / Right arrows step pages cleanly when no text is selected
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && state.pdfDoc && !getSelectionInfo()) {
      e.preventDefault();
      const step = state.config?.viewMode === 'double' && state.pageCount > 1 ? 2 : 1;
      scrollToPage(state.currentPage + (e.key === 'ArrowRight' ? step : -step));
      return;
    }

    if (e.altKey || e.key.length !== 1) return;

    const pressed = normalizeKey(e.key);
    const matched = (state.config?.shortcuts || []).find((s) => normalizeKey(s.key) === pressed);
    if (matched) {
      // Allow Space to keep normal page-scrolling behavior when nothing is selected!
      if (pressed === 'space' && !getSelectionInfo()) return;
      // Ignore AI shortcuts silently if AI provider is off
      if ((matched.type === 'ai_translate' || matched.type === 'ai_explain') && (!state.config?.ai?.provider || state.config.ai.provider === 'off')) {
        return;
      }
      e.preventDefault();
      applyShortcutAction(matched);
      return;
    }

    // Convenience: 'h' cycles Note Visibility when not bound in config
    if (pressed === 'h' && state.pdfDoc) {
      e.preventDefault();
      const order = ['pinned', 'all', 'hidden'];
      const cur = order.indexOf(state.config.noteVisibility || 'pinned');
      const next = order[(cur + 1) % order.length];
      state.config.noteVisibility = next;
      if (next === 'pinned' || next === 'hidden') {
        state.openUnpinnedIds.clear();
        state.inspectedNoteId = null;
      }
      setNoteVisibilityUI(next);
      window.kenarAPI.saveConfig(state.config);
      refreshAllRenderedAnnotations();
      const names = { pinned: 'Tıklanabilir çizgi (+ sabitler)', all: 'Tüm notlar açık', hidden: 'Tüm notlar gizli' };
      showToast(`Not görünümü: ${names[next]}`, 1500);
    }
  });

  // Unsaved Changes Close Guard
  window.kenarAPI.onBeforeClose(() => {
    if (!state.dirty) {
      window.kenarAPI.confirmClose(true);
      return;
    }
    els.unsavedModal.classList.remove('hidden');
  });
  els.btnUnsavedCancel.addEventListener('click', () => {
    els.unsavedModal.classList.add('hidden');
    window.kenarAPI.confirmClose(false);
  });
  els.btnUnsavedDiscard.addEventListener('click', () => {
    els.unsavedModal.classList.add('hidden');
    window.kenarAPI.confirmClose(true);
  });
  els.btnUnsavedSave.addEventListener('click', async () => {
    const ok = await saveCurrentPdf(true);
    els.unsavedModal.classList.add('hidden');
    if (ok) window.kenarAPI.confirmClose(true);
  });

  // OS "Open With" event
  window.kenarAPI.onOpenFileFromOS((fp) => {
    if (fp) loadPdfFromPath(fp);
  });

  // Responsive window resize handler: re-clamp popover & re-anchor margin bubbles across breakpoints
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!els.paperPopover.classList.contains('hidden')) {
      positionPaperPopover();
    }
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.pdfDoc) refreshAllRenderedAnnotations();
    }, 110);
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
async function init() {
  bindEvents();
  const cfg = await window.kenarAPI.getConfig();
  applyConfigToUI(cfg);
  await refreshGlobalVocab();

  const initialFile = await window.kenarAPI.getInitialFile();
  if (initialFile) {
    await loadPdfFromPath(initialFile);
  }
}

init();
