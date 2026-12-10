import zlib from 'node:zlib';
import * as mupdf from 'mupdf';
import { embedAnnotationsIntoPdf } from './pdfEngine.mjs';

const CEMREAD_EPUB_ENTRY = 'META-INF/cemread-annotations.json';
const DEFAULT_LAYOUT = { width: 460, height: 660, fontSize: 12 };

// ---------------------------------------------------------------------------
// Lightweight, spec-safe ZIP reader & updater for EPUB (OCF) archives.
// Preserves original entries byte-for-byte (including uncompressed `mimetype` first)
// while adding/updating META-INF/cemread-annotations.json inside the .epub file.
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function findEocdOffset(buf) {
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  throw new Error('Geçerli bir EPUB/ZIP arşivi değil (EOCD bulunamadı).');
}

function parseZipEntries(zipBuf) {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  const eocdOff = findEocdOffset(buf);
  const totalEntries = buf.readUInt16LE(eocdOff + 10);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('EPUB ZIP dizini okunamadı.');
    }
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const versionNeeded = buf.readUInt16LE(pos + 6);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const modTime = buf.readUInt16LE(pos + 12);
    const modDate = buf.readUInt16LE(pos + 14);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const internalAttr = buf.readUInt16LE(pos + 36);
    const externalAttr = buf.readUInt32LE(pos + 38);
    const localHeaderOff = buf.readUInt32LE(pos + 42);

    const nameBuf = buf.subarray(pos + 46, pos + 46 + nameLen);
    const name = nameBuf.toString('utf8');
    const cdExtra = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
    const comment = buf.subarray(pos + 46 + nameLen + extraLen, pos + 46 + nameLen + extraLen + commentLen);

    // Extract raw compressed payload using local header's name/extra lengths + CD's authoritative compSize
    const lhNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lhNameLen + lhExtraLen;
    const rawData = buf.subarray(dataStart, dataStart + compSize);

    entries.push({
      name,
      nameBuf,
      versionMadeBy,
      versionNeeded,
      flags: flags & ~0x0008, // clear streaming data-descriptor bit since we write exact sizes in header
      method,
      modTime,
      modDate,
      crc,
      compSize,
      uncompSize,
      cdExtra,
      comment,
      internalAttr,
      externalAttr,
      rawData,
    });

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntryUtf8(entries, entryName) {
  const entry = entries.find((e) => e.name === entryName);
  if (!entry) return null;
  let plain;
  if (entry.method === 0) {
    plain = entry.rawData;
  } else if (entry.method === 8) {
    plain = zlib.inflateRawSync(entry.rawData);
  } else {
    throw new Error(`Desteklenmeyen ZIP sıkıştırma yöntemi: ${entry.method}`);
  }
  return plain.toString('utf8');
}

function buildZipWithUpdatedEntry(originalZipBuf, entryName, contentUtf8) {
  const entries = parseZipEntries(originalZipBuf).filter((e) => e.name !== entryName);

  const plainBuf = Buffer.from(contentUtf8, 'utf8');
  const compressedBuf = zlib.deflateRawSync(plainBuf, { level: 6 });
  const nameBuf = Buffer.from(entryName, 'utf8');

  entries.push({
    name: entryName,
    nameBuf,
    versionMadeBy: 20,
    versionNeeded: 20,
    flags: 0x0800, // UTF-8 filename flag
    method: 8,
    modTime: 0,
    modDate: 0,
    crc: crc32(plainBuf),
    compSize: compressedBuf.length,
    uncompSize: plainBuf.length,
    cdExtra: Buffer.alloc(0),
    comment: Buffer.alloc(0),
    internalAttr: 0,
    externalAttr: 0,
    rawData: compressedBuf,
  });

  // EPUB OCF spec requires `mimetype` to be the very first entry, uncompressed
  entries.sort((a, b) => (a.name === 'mimetype' ? -1 : b.name === 'mimetype' ? 1 : 0));

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const e of entries) {
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(e.versionNeeded || 20, 4);
    lh.writeUInt16LE(e.flags, 6);
    lh.writeUInt16LE(e.method, 8);
    lh.writeUInt16LE(e.modTime, 10);
    lh.writeUInt16LE(e.modDate, 12);
    lh.writeUInt32LE(e.crc, 14);
    lh.writeUInt32LE(e.compSize, 18);
    lh.writeUInt32LE(e.uncompSize, 22);
    lh.writeUInt16LE(e.nameBuf.length, 26);
    lh.writeUInt16LE(0, 28); // local extra len 0
    localParts.push(lh, e.nameBuf, e.rawData);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(e.versionMadeBy || 20, 4);
    ch.writeUInt16LE(e.versionNeeded || 20, 6);
    ch.writeUInt16LE(e.flags, 8);
    ch.writeUInt16LE(e.method, 10);
    ch.writeUInt16LE(e.modTime, 12);
    ch.writeUInt16LE(e.modDate, 14);
    ch.writeUInt32LE(e.crc, 16);
    ch.writeUInt32LE(e.compSize, 20);
    ch.writeUInt32LE(e.uncompSize, 24);
    ch.writeUInt16LE(e.nameBuf.length, 28);
    ch.writeUInt16LE(e.cdExtra.length, 30);
    ch.writeUInt16LE(e.comment.length, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(e.internalAttr, 36);
    ch.writeUInt32LE(e.externalAttr, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, e.nameBuf, e.cdExtra, e.comment);

    offset += 30 + e.nameBuf.length + e.rawData.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function normalizeMuPdfOutline(items) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => ({
    title: item.title || '',
    pageIndex: typeof item.page === 'number' && item.page >= 0 ? item.page : null,
    items: normalizeMuPdfOutline(item.down),
  }));
}

/**
 * Loads an EPUB file, extracts any previously embedded CemRead annotations from inside the EPUB zip,
 * lays out the book with MuPDF into clean paginated PDF bytes (with selectable Turkish UTF-8 text & outline).
 */
export function loadEpubAndAnnotations(rawBytes, layoutOverride = null) {
  const bytes = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  let storedMeta = null;
  try {
    const entries = parseZipEntries(bytes);
    const jsonStr = readEntryUtf8(entries, CEMREAD_EPUB_ENTRY);
    if (jsonStr) storedMeta = JSON.parse(jsonStr);
  } catch {
    storedMeta = null;
  }

  const layout = {
    width: Number(storedMeta?.layout?.width) || DEFAULT_LAYOUT.width,
    height: Number(storedMeta?.layout?.height) || DEFAULT_LAYOUT.height,
    fontSize: Number(storedMeta?.layout?.fontSize) || DEFAULT_LAYOUT.fontSize,
  };

  const scale = Math.max(0.7, Math.min(1.6, Number(layoutOverride?.fontScale) || 1));
  const effectiveFontSize = +(layout.fontSize * scale).toFixed(2);

  const doc = mupdf.Document.openDocument(bytes, 'application/epub+zip');
  doc.layout(layout.width, layout.height, effectiveFontSize);

  const pageCount = doc.countPages();
  let outline = [];
  try {
    outline = normalizeMuPdfOutline(doc.loadOutline());
  } catch {
    outline = [];
  }

  const outBuf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(outBuf, 'pdf', 'compress');
  for (let i = 0; i < pageCount; i++) {
    const page = doc.loadPage(i);
    const dev = writer.beginPage(page.getBounds());
    page.run(dev, mupdf.Matrix.identity);
    writer.endPage();
  }
  writer.close();
  const pdfBytes = Buffer.from(outBuf.asUint8Array());

  const annotations = Array.isArray(storedMeta?.annotations) ? storedMeta.annotations : [];
  return {
    pageCount,
    annotations,
    outline,
    layout,
    displayBytes: pdfBytes,
    renderedPdfBytes: pdfBytes,
  };
}

/**
 * Embeds annotations directly inside the .epub archive (META-INF/cemread-annotations.json),
 * keeping zero external sidecar files and full EPUB OCF compatibility.
 */
export function embedAnnotationsIntoEpub(originalEpubBytes, annotations, layout = DEFAULT_LAYOUT) {
  const payload = {
    app: 'CemRead',
    version: 1,
    savedAt: new Date().toISOString(),
    layout: {
      width: Number(layout?.width) || DEFAULT_LAYOUT.width,
      height: Number(layout?.height) || DEFAULT_LAYOUT.height,
      fontSize: Number(layout?.fontSize) || DEFAULT_LAYOUT.fontSize,
    },
    annotations: annotations || [],
  };
  return buildZipWithUpdatedEntry(originalEpubBytes, CEMREAD_EPUB_ENTRY, JSON.stringify(payload, null, 2));
}

/**
 * Exports an annotated EPUB as a standard ISO PDF with all highlights, underlines, and notes embedded.
 */
export function exportEpubAsAnnotatedPdf(renderedPdfBytes, annotations, defaultAuthor = 'Okuyucu') {
  return embedAnnotationsIntoPdf(renderedPdfBytes, annotations, defaultAuthor);
}
