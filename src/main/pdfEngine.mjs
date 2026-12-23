import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';

const ALWAYS_MANAGED_TYPES = new Set(['Highlight', 'Underline', 'StrikeOut', 'Text', 'FreeText']);
const TYPE_TO_KEY = {
  Highlight: 'highlight',
  Underline: 'underline',
  StrikeOut: 'strikeout',
  Text: 'note',
  FreeText: 'freetext',
  Stamp: 'stamp',
};
const KEY_TO_TYPE = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'StrikeOut',
  note: 'Text',
  vocab: 'Underline',
  freetext: 'FreeText',
  stamp: 'Stamp',
};

function clamp01(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

export function hexToRgbArray(hex) {
  const clean = String(hex || '#FFE066').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 1,
    Number.isFinite(g) ? g : 0.88,
    Number.isFinite(b) ? b : 0.4,
  ];
}

export function rgbArrayToHex(rgb, fallback = '#FFE066') {
  if (!Array.isArray(rgb) || rgb.length === 0) return fallback;
  let r, g, b;
  if (rgb.length === 1) {
    r = g = b = rgb[0];
  } else if (rgb.length >= 3) {
    [r, g, b] = rgb;
  } else {
    return fallback;
  }
  const toHex = (v) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function quadToNormalizedRect(quad, bx0, by0, bw, bh) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: clamp01((minX - bx0) / bw),
    y: clamp01((minY - by0) / bh),
    w: clamp01((maxX - minX) / bw),
    h: clamp01((maxY - minY) / bh),
  };
}

function normalizedRectToQuad(rect, bx0, by0, bw, bh) {
  const x0 = bx0 + rect.x * bw;
  const y0 = by0 + rect.y * bh;
  const x1 = bx0 + (rect.x + rect.w) * bw;
  const y1 = by0 + (rect.y + rect.h) * bh;
  return [x0, y0, x1, y0, x0, y1, x1, y1];
}

function safeParseMeta(annot) {
  try {
    const obj = annot.getObject();
    if (!obj) return null;
    const raw = obj.get('CemRead') || obj.get('KenarPDF');
    if (!raw || raw.isNull()) return null;
    const str = raw.asString();
    if (!str) return null;
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function isManagedAnnotation(annot) {
  const type = annot.getType();
  if (ALWAYS_MANAGED_TYPES.has(type)) return true;
  if (type === 'Stamp') {
    // Only manage Stamp annotations created by CemRead (leave external notary/official seals untouched)
    return Boolean(safeParseMeta(annot));
  }
  return false;
}

function deleteAllManagedAnnotations(page) {
  while (true) {
    const annots = page.getAnnotations();
    const target = annots.find((a) => isManagedAnnotation(a));
    if (!target) break;
    page.deleteAnnotation(target);
  }
}

function dataUrlToBuffer(dataUrl) {
  const str = String(dataUrl || '');
  const comma = str.indexOf(',');
  if (comma === -1) return null;
  return Buffer.from(str.slice(comma + 1), 'base64');
}

function extractStampDataUrl(annot) {
  try {
    const pix = annot.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, true);
    const png = Buffer.from(pix.asPNG());
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

function extractPageWidgets(page, pageIndex, bx0, by0, bw, bh) {
  const fields = [];
  let widgets = [];
  try {
    widgets = page.getWidgets() || [];
  } catch {
    widgets = [];
  }

  for (let i = 0; i < widgets.length; i++) {
    const w = widgets[i];
    try {
      if (w.isPushButton?.()) continue;
      let fieldType = null;
      if (w.isText?.()) fieldType = 'text';
      else if (w.isCheckbox?.()) fieldType = 'checkbox';
      else if (w.isRadioButton?.()) fieldType = 'radio';
      else if (w.isComboBox?.()) fieldType = 'combobox';
      else if (w.isListBox?.()) fieldType = 'listbox';
      else continue;

      const [wx0, wy0, wx1, wy1] = w.getBounds();
      const name = w.getName?.() || `field_${pageIndex}_${i}`;
      let value = '';
      try {
        value = w.getValue?.() ?? '';
      } catch {
        value = '';
      }
      let options = [];
      if (fieldType === 'combobox' || fieldType === 'listbox') {
        try {
          options = w.getOptions?.() || [];
        } catch {
          options = [];
        }
      }

      fields.push({
        widgetIndex: i,
        id: `w:${pageIndex}:${i}:${name}`,
        pageIndex,
        name,
        fieldType,
        rect: {
          x: clamp01((wx0 - bx0) / bw),
          y: clamp01((wy0 - by0) / bh),
          w: clamp01((wx1 - wx0) / bw),
          h: clamp01((wy1 - wy0) / bh),
        },
        value: fieldType === 'checkbox' || fieldType === 'radio'
          ? (value && value !== 'Off' && value !== 'false')
          : String(value || ''),
        options,
        multiline: Boolean(w.isMultiline?.()),
        readOnly: Boolean(w.isReadOnly?.()),
      });
    } catch {
      // skip malformed widget
    }
  }
  return fields;
}

/**
 * Loads a PDF from raw bytes and extracts:
 * - all managed annotations (Highlight, Underline, StrikeOut, Text, Vocab, FreeText, CemRead Stamp)
 * - all interactive AcroForm fields (Text, Checkbox, Radio, ComboBox, ListBox)
 * - a clean in-memory PDF copy with managed annotations stripped for crisp PDF.js rendering
 */
export function loadPdfAndAnnotations(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const pdfDoc = doc.asPDF();
  if (!pdfDoc) {
    throw new Error('Bu dosya geçerli bir PDF belgesi değil.');
  }

  const pageCount = pdfDoc.countPages();
  const annotations = [];
  const formFields = [];

  for (let p = 0; p < pageCount; p++) {
    const page = pdfDoc.loadPage(p);
    const [bx0, by0, bx1, by1] = page.getBounds();
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);

    // Extract interactive AcroForm fields
    formFields.push(...extractPageWidgets(page, p, bx0, by0, bw, bh));

    const pageAnnots = page.getAnnotations();
    for (const annot of pageAnnots) {
      if (!isManagedAnnotation(annot)) continue;
      const type = annot.getType();
      const meta = safeParseMeta(annot) || {};

      let color = rgbArrayToHex(annot.getColor(), type === 'Underline' ? '#E53935' : '#FFE066');
      if (meta.color) color = meta.color;

      let opacity = 1.0;
      try {
        const op = annot.getOpacity();
        if (Number.isFinite(op) && op > 0) opacity = op;
      } catch {
        opacity = type === 'Highlight' ? 0.42 : 1.0;
      }

      let contents = '';
      try {
        contents = annot.getContents() || '';
      } catch {
        contents = '';
      }

      let author = '';
      try {
        author = annot.getAuthor() || '';
      } catch {
        author = '';
      }

      // FreeText (Fill & Sign typed text box)
      if (type === 'FreeText') {
        const [ax0, ay0, ax1, ay1] = annot.getBounds();
        annotations.push({
          id: meta.id || crypto.randomUUID(),
          pageIndex: p,
          type: 'freetext',
          color: meta.color || '#111827',
          fontSize: Number(meta.fontSize) || 14,
          opacity: 1.0,
          rects: [{
            x: clamp01((ax0 - bx0) / bw),
            y: clamp01((ay0 - by0) / bh),
            w: Math.max(0.05, clamp01((ax1 - ax0) / bw)),
            h: Math.max(0.02, clamp01((ay1 - ay0) / bh)),
          }],
          anchor: { x: clamp01((ax0 - bx0) / bw), y: clamp01((ay0 - by0) / bh) },
          noteText: contents,
          hasNote: false,
          pinned: false,
          side: null,
          customPos: null,
          selectedText: '',
          author: author || meta.author || '',
          createdAt: meta.createdAt || new Date().toISOString(),
        });
        continue;
      }

      // Stamp (Fill & Sign Checkmark, Cross, or Signature)
      if (type === 'Stamp') {
        const [ax0, ay0, ax1, ay1] = annot.getBounds();
        const imgUrl = meta.imageDataUrl || extractStampDataUrl(annot);
        annotations.push({
          id: meta.id || crypto.randomUUID(),
          pageIndex: p,
          type: 'stamp',
          stampKind: meta.stampKind || 'signature',
          imageDataUrl: imgUrl,
          color: meta.color || '#111827',
          opacity: 1.0,
          rects: [{
            x: clamp01((ax0 - bx0) / bw),
            y: clamp01((ay0 - by0) / bh),
            w: Math.max(0.02, clamp01((ax1 - ax0) / bw)),
            h: Math.max(0.02, clamp01((ay1 - ay0) / bh)),
          }],
          anchor: { x: clamp01((ax0 - bx0) / bw), y: clamp01((ay0 - by0) / bh) },
          noteText: '',
          hasNote: false,
          pinned: false,
          side: null,
          customPos: null,
          selectedText: '',
          author: author || meta.author || '',
          createdAt: meta.createdAt || new Date().toISOString(),
        });
        continue;
      }

      let rects = [];
      let anchor = null;

      if (type === 'Text') {
        const [ax0, ay0, ax1, ay1] = annot.getBounds();
        anchor = {
          x: clamp01(((ax0 + ax1) / 2 - bx0) / bw),
          y: clamp01(((ay0 + ay1) / 2 - by0) / bh),
        };
        if (Array.isArray(meta.rects) && meta.rects.length > 0) {
          rects = meta.rects;
        }
      } else {
        try {
          const quads = annot.getQuadPoints();
          if (Array.isArray(quads) && quads.length > 0) {
            rects = quads.map((q) => quadToNormalizedRect(q, bx0, by0, bw, bh));
          }
        } catch {
          rects = [];
        }
        if (rects.length === 0) {
          const [ax0, ay0, ax1, ay1] = annot.getBounds();
          rects = [{
            x: clamp01((ax0 - bx0) / bw),
            y: clamp01((ay0 - by0) / bh),
            w: clamp01((ax1 - ax0) / bw),
            h: clamp01((ay1 - ay0) / bh),
          }];
        }
        const first = rects[0];
        anchor = {
          x: clamp01(first.x + first.w),
          y: clamp01(first.y + first.h / 2),
        };
      }

      const isVocab = meta.kind === 'vocab';
      const hasNote = isVocab
        ? Boolean(meta.hasNote)
        : Boolean(contents.trim().length > 0 || type === 'Text' || meta.hasNote);

      annotations.push({
        id: meta.id || crypto.randomUUID(),
        pageIndex: p,
        type: isVocab ? 'vocab' : TYPE_TO_KEY[type],
        color,
        opacity: type === 'Highlight' ? Math.min(0.85, Math.max(0.15, opacity)) : opacity,
        rects,
        anchor,
        noteText: isVocab ? (meta.meaning ?? contents) : contents,
        hasNote,
        pinned: typeof meta.pinned === 'boolean' ? meta.pinned : (type === 'Text'),
        side: meta.side === 'left' || meta.side === 'right' ? meta.side : null,
        customPos: meta.customPos && typeof meta.customPos.x === 'number' && typeof meta.customPos.y === 'number'
          ? { x: meta.customPos.x, y: meta.customPos.y }
          : null,
        selectedText: typeof meta.selectedText === 'string' ? meta.selectedText : '',
        word: typeof meta.word === 'string' ? meta.word : '',
        phonetic: typeof meta.phonetic === 'string' ? meta.phonetic : '',
        context: typeof meta.context === 'string' ? meta.context : '',
        dictSource: typeof meta.dictSource === 'string' ? meta.dictSource : '',
        starredToVocab: Boolean(meta.starredToVocab),
        author: author || meta.author || '',
        createdAt: meta.createdAt || new Date().toISOString(),
      });
    }

    deleteAllManagedAnnotations(page);
  }

  const displayBytes = pdfDoc.saveToBuffer('compress').asUint8Array();
  return {
    pageCount,
    annotations,
    formFields,
    displayBytes: Buffer.from(displayBytes),
  };
}

/**
 * Embeds all managed annotations AND AcroForm widget values directly into the PDF bytes.
 * Optionally flattens (bakes) annotations and form fields permanently into page content.
 */
export function embedAnnotationsIntoPdf(
  sourceBytes,
  annotations,
  defaultAuthor = 'Okuyucu',
  formValues = null,
  flatten = false,
) {
  const bytes = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const pdfDoc = doc.asPDF();
  if (!pdfDoc) {
    throw new Error('Geçerli bir PDF belgesi değil.');
  }

  const pageCount = pdfDoc.countPages();
  const byPage = new Map();
  for (const ann of annotations || []) {
    const p = Number(ann.pageIndex);
    if (!Number.isInteger(p) || p < 0 || p >= pageCount) continue;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(ann);
  }

  for (let p = 0; p < pageCount; p++) {
    const page = pdfDoc.loadPage(p);
    const [bx0, by0, bx1, by1] = page.getBounds();
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);

    // 1. Update AcroForm widget values if supplied
    if (formValues && typeof formValues === 'object') {
      let widgets = [];
      try { widgets = page.getWidgets() || []; } catch { widgets = []; }
      for (let i = 0; i < widgets.length; i++) {
        const w = widgets[i];
        const name = w.getName?.() || `field_${p}_${i}`;
        const key = `w:${p}:${i}:${name}`;
        if (!(key in formValues)) continue;
        const val = formValues[key];
        try {
          if (w.isText?.()) {
            w.setTextValue(String(val ?? ''));
          } else if (w.isCheckbox?.() || w.isRadioButton?.()) {
            const cur = w.getValue?.();
            const isChecked = Boolean(cur && cur !== 'Off' && cur !== 'false');
            if (Boolean(val) !== isChecked) {
              w.toggle();
            }
          } else if (w.isComboBox?.() || w.isListBox?.()) {
            w.setChoiceValue(String(val ?? ''));
          }
          w.update();
        } catch {
          // ignore read-only / immutable widgets
        }
      }
    }

    // 2. Replace managed annotations cleanly while preserving Links/Widgets/External Stamps
    deleteAllManagedAnnotations(page);

    const pageItems = byPage.get(p) || [];
    for (const item of pageItems) {
      const mupdfType = KEY_TO_TYPE[item.type];
      if (!mupdfType) continue;

      const annot = page.createAnnotation(mupdfType);
      const rgb = hexToRgbArray(item.color);

      if (mupdfType === 'FreeText') {
        const r = item.rects?.[0];
        if (!r || !String(item.noteText || '').trim()) {
          page.deleteAnnotation(annot);
          continue;
        }
        const rx0 = bx0 + r.x * bw;
        const ry0 = by0 + r.y * bh;
        const rx1 = bx0 + (r.x + Math.max(0.04, r.w)) * bw;
        const ry1 = by0 + (r.y + Math.max(0.025, r.h)) * bh;
        const fontSize = Math.max(8, Math.min(48, Number(item.fontSize) || 14));
        annot.setRect([rx0, ry0, rx1, ry1]);
        annot.setDefaultAppearance('Helv', fontSize, rgb);
        annot.setContents(String(item.noteText));
      } else if (mupdfType === 'Stamp') {
        const r = item.rects?.[0];
        const imgBuf = dataUrlToBuffer(item.imageDataUrl);
        if (!r || !imgBuf) {
          page.deleteAnnotation(annot);
          continue;
        }
        const rx0 = bx0 + r.x * bw;
        const ry0 = by0 + r.y * bh;
        const rx1 = bx0 + (r.x + Math.max(0.015, r.w)) * bw;
        const ry1 = by0 + (r.y + Math.max(0.015, r.h)) * bh;
        annot.setRect([rx0, ry0, rx1, ry1]);
        annot.setStampImage(new mupdf.Image(imgBuf));
      } else if (mupdfType === 'Text') {
        const ax = bx0 + clamp01(item.anchor?.x ?? 0.92) * bw;
        const ay = by0 + clamp01(item.anchor?.y ?? 0.15) * bh;
        const iconSize = 18;
        const rx0 = Math.max(bx0, Math.min(bx1 - iconSize, ax - iconSize / 2));
        const ry0 = Math.max(by0, Math.min(by1 - iconSize, ay - iconSize / 2));
        annot.setRect([rx0, ry0, rx0 + iconSize, ry0 + iconSize]);
        annot.setIcon('Comment');
        annot.setColor(rgb);
        annot.setOpacity(1.0);
        annot.setContents(String(item.noteText || ''));
      } else {
        const validRects = (item.rects || []).filter((r) => r && r.w > 0.0005 && r.h > 0.0005);
        if (validRects.length === 0) {
          page.deleteAnnotation(annot);
          continue;
        }
        const quads = validRects.map((r) => normalizedRectToQuad(r, bx0, by0, bw, bh));
        annot.setQuadPoints(quads);
        annot.setColor(rgb);
        const op = mupdfType === 'Highlight'
          ? Math.max(0.15, Math.min(0.85, Number(item.opacity ?? 0.42)))
          : Math.max(0.2, Math.min(1.0, Number(item.opacity ?? 1.0)));
        annot.setOpacity(op);
        if (item.type === 'vocab') {
          const summary = item.word
            ? `${item.word}: ${item.noteText || ''}`.trim()
            : String(item.noteText || '');
          annot.setContents(summary);
        } else {
          annot.setContents(String(item.noteText || ''));
        }
      }

      const author = item.author || defaultAuthor;
      if (author && mupdfType !== 'Stamp') {
        try { annot.setAuthor(String(author)); } catch { /* ignore */ }
      }

      const meta = {
        id: item.id,
        kind: item.type,
        color: item.color,
        fontSize: item.fontSize || undefined,
        stampKind: item.stampKind || undefined,
        pinned: Boolean(item.pinned),
        hasNote: Boolean(item.hasNote || (item.type !== 'vocab' && item.type !== 'freetext' && item.type !== 'stamp' && item.noteText && item.noteText.trim().length > 0)),
        side: item.side || null,
        customPos: item.customPos || null,
        rects: mupdfType === 'Text' && Array.isArray(item.rects) && item.rects.length > 0 ? item.rects : undefined,
        selectedText: item.selectedText ? String(item.selectedText).slice(0, 240) : '',
        word: item.word || undefined,
        meaning: item.type === 'vocab' ? String(item.noteText || '') : undefined,
        phonetic: item.phonetic || undefined,
        context: item.context ? String(item.context).slice(0, 320) : undefined,
        dictSource: item.dictSource || undefined,
        starredToVocab: item.starredToVocab ? true : undefined,
        createdAt: item.createdAt || new Date().toISOString(),
      };
      try {
        annot.getObject().put('CemRead', pdfDoc.newString(JSON.stringify(meta)));
      } catch {
        // ignore
      }

      annot.update();
    }
  }

  if (flatten) {
    try {
      pdfDoc.bake(true, true);
    } catch {
      // ignore if PDF version disallows baking
    }
  }

  const outBytes = pdfDoc.saveToBuffer('compress').asUint8Array();
  return Buffer.from(outBytes);
}

/**
 * Parses a human-friendly 1-based page range string (e.g. "1-3, 5, 8-10")
 * into a sorted, deduplicated list of 0-based page indices.
 */
export function parsePageRange(rangeSpec, pageCount) {
  const total = Math.max(0, Number(pageCount) || 0);
  if (total === 0) return [];
  const raw = String(rangeSpec || '').trim();
  if (!raw || raw.toLowerCase() === 'all') {
    return Array.from({ length: total }, (_, i) => i);
  }
  const picked = new Set();
  const parts = raw.split(/[;,]+/);
  for (const part of parts) {
    const token = part.trim();
    if (!token) continue;
    const m = token.match(/^(\d+)\s*(?:[-–—]\s*(\d+))?$/);
    if (!m) {
      throw new Error(`Geçersiz sayfa aralığı: "${token}" (Örnek: 1-3, 5)`);
    }
    let start = parseInt(m[1], 10);
    let end = m[2] ? parseInt(m[2], 10) : start;
    if (start > end) [start, end] = [end, start];
    const clampedStart = Math.max(1, Math.min(total, start));
    const clampedEnd = Math.max(1, Math.min(total, end));
    if (start > total || end < 1) continue;
    for (let p = clampedStart; p <= clampedEnd; p++) {
      picked.add(p - 1);
    }
  }
  if (picked.size === 0) {
    throw new Error(`Belirtilen sayfa aralığı belge sınırları dışında (1–${total}).`);
  }
  return Array.from(picked).sort((a, b) => a - b);
}

/**
 * Prepares a toner-friendly (pure white background) printable PDF buffer:
 * - includeAnnotations=true: bakes highlights, underlines, strikeouts, vocab lines,
 *   FreeText fields, signatures/stamps, and AcroForm values cleanly onto pages.
 * - includeAnnotations=false: strips managed annotations for a clean original printout.
 * - Optionally subsets pages to the requested 0-based pageIndices.
 */
export function preparePrintPdf(
  sourceBytes,
  {
    includeAnnotations = true,
    includeNoteIcons = false,
    annotations = [],
    formValues = null,
    author = 'Okuyucu',
    pageRange = '',
  } = {},
) {
  const bytes = sourceBytes instanceof Uint8Array ? sourceBytes : new Uint8Array(sourceBytes);
  let workingBytes;

  if (includeAnnotations) {
    const printableAnnots = (annotations || []).filter((ann) => {
      if (!ann || ann.ephemeral) return false;
      if (!includeNoteIcons && ann.type === 'note') return false;
      return true;
    });
    workingBytes = embedAnnotationsIntoPdf(bytes, printableAnnots, author, formValues, true);
  } else {
    const cleaned = loadPdfAndAnnotations(bytes);
    workingBytes = cleaned.displayBytes;
  }

  const srcDoc = mupdf.Document.openDocument(workingBytes, 'application/pdf').asPDF();
  if (!srcDoc) {
    throw new Error('Yazdırılacak belge geçerli bir PDF değil.');
  }
  const totalPages = srcDoc.countPages();
  const pageIndices = parsePageRange(pageRange, totalPages);

  if (pageIndices.length === totalPages && pageIndices.every((idx, pos) => idx === pos)) {
    return {
      pdfBytes: Buffer.from(workingBytes),
      pageCount: totalPages,
      pageIndices,
    };
  }

  const subsetDoc = new mupdf.PDFDocument();
  for (const idx of pageIndices) {
    subsetDoc.graftPage(-1, srcDoc, idx);
  }
  const subsetBytes = subsetDoc.saveToBuffer('compress').asUint8Array();
  return {
    pdfBytes: Buffer.from(subsetBytes),
    pageCount: pageIndices.length,
    pageIndices,
  };
}

/**
 * Renders every page of a prepared printable PDF to crisp pure-white PNGs
 * inside `outDir` so Electron's native OS print dialog prints accurately
 * without CSS dark-mode/sepia filter interference.
 */
export function renderPdfPagesForPrint(pdfBytes, outDir) {
  const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const count = doc.countPages();
  // Smart DPI scaling: 216 DPI for <=15 pages, 162 DPI for <=50 pages, 126 DPI for very long books
  const scale = count <= 15 ? 3.0 : count <= 50 ? 2.25 : 1.75;
  fs.mkdirSync(outDir, { recursive: true });

  const pages = [];
  for (let p = 0; p < count; p++) {
    const page = doc.loadPage(p);
    const [x0, y0, x1, y1] = page.getBounds();
    const widthPt = Math.max(72, Math.round((x1 - x0) * 100) / 100);
    const heightPt = Math.max(72, Math.round((y1 - y0) * 100) / 100);
    const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false);
    const pngPath = path.join(outDir, `page-${p}.png`);
    fs.writeFileSync(pngPath, Buffer.from(pix.asPNG()));
    pages.push({ pageIndex: p, pngPath, widthPt, heightPt });
  }
  return pages;
}

/**
 * Atomically writes bytes to disk (write temp file -> rename) to prevent corruption.
 */
export function writeFileAtomic(targetPath, buffer) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, buffer);
    try {
      fs.renameSync(tmpPath, targetPath);
    } catch {
      fs.copyFileSync(tmpPath, targetPath);
      fs.unlinkSync(tmpPath);
    }
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
    throw err;
  }
}
