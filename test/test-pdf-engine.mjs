import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mupdf from 'mupdf';
import {
  loadPdfAndAnnotations,
  embedAnnotationsIntoPdf,
  parsePageRange,
  preparePrintPdf,
  renderPdfPagesForPrint,
  writeFileAtomic,
} from '../src/main/pdfEngine.mjs';
import {
  loadEpubAndAnnotations,
  embedAnnotationsIntoEpub,
  exportEpubAsAnnotatedPdf,
} from '../src/main/epubEngine.mjs';
import {
  upsertVocabularyEntry,
  loadVocabulary,
  deleteVocabularyEntry,
} from '../src/main/aiAndDictService.mjs';
import {
  recognizePdfPageWords,
  terminateOcrWorker,
} from '../src/main/ocrService.mjs';
import {
  loadMarkdownAndAnnotations,
  embedAnnotationsIntoMarkdown,
  exportMarkdownAsAnnotatedPdf,
  extractMarkdownAndMeta,
} from '../src/main/markdownEngine.mjs';

function buildMinimalEpub() {
  function crc32(b) {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) {
      c ^= b[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  const entries = [
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['OEBPS/content.opf', '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>CemRead Test EPUB</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'],
    ['OEBPS/ch1.xhtml', '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Bölüm 1</title></head><body><h1>Bölüm 1: Giriş</h1><p>Şanlıurfa, İstanbul, Ağrı, Çanakkale — CemRead ile EPUB okuma ve altını çizme testi.</p></body></html>'],
    ['OEBPS/ch2.xhtml', '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Bölüm 2</title></head><body><h1>Bölüm 2: Çift Sayfa</h1><p>İkinci sayfa içeriği: 1 karede 2 sayfa görünümü için örnek metin.</p></body></html>'],
  ];
  const locals = [];
  const centrals = [];
  let off = 0;
  for (const [name, data] of entries) {
    const nb = Buffer.from(name, 'utf8');
    const db = Buffer.from(data, 'utf8');
    const crc = crc32(db);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(db.length, 18); lh.writeUInt32LE(db.length, 22); lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, db);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(db.length, 20); ch.writeUInt32LE(db.length, 24);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    centrals.push(ch, nb);
    off += 30 + nb.length + db.length;
  }
  const cBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(cBuf.length, 12);
  eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cBuf, eocd]);
}

function buildSamplePdf() {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  const resources = doc.newDictionary();
  const fonts = doc.newDictionary();
  fonts.put('F1', font);
  resources.put('Font', fonts);

  const contents = [
    'BT',
    '/F1 18 Tf 60 760 Td (CemRead - ReadLikeCem Gomulu Aciklama ve Kenar Notu Test Belgesi) Tj',
    '/F1 12 Tf 0 -36 Td (1. Bu satirin altini tek harf ile kirmizi veya mavi cizebilirsiniz.) Tj',
    '0 -24 Td (2. Bu satiri farkli renklerde vurgulayabilir ve kenara sabit not ekleyebilirsiniz.) Tj',
    '0 -24 Td (3. Kaydettiginizde tum cizimler ve notlar dogrudan PDF dosyasina gomulur.) Tj',
    'ET',
  ].join('\n');

  const pageObj = doc.addPage([0, 0, 595, 842], 0, resources, contents);
  doc.insertPage(-1, pageObj);
  return Buffer.from(doc.saveToBuffer('compress').asUint8Array());
}

async function runTests() {
  console.log('1) Örnek PDF oluşturuluyor...');
  const originalPdf = buildSamplePdf();

  const sampleAnnotations = [
    {
      id: 'ann-hl-1',
      pageIndex: 0,
      type: 'highlight',
      color: '#FFE066',
      opacity: 0.42,
      rects: [{ x: 0.10, y: 0.12, w: 0.65, h: 0.025 }],
      anchor: { x: 0.75, y: 0.132 },
      noteText: 'Önemli giriş bölümü — Türkçe karakter testi: ğüşiöçİĞÜŞÖÇ',
      hasNote: true,
      pinned: true,
      side: 'right',
      customPos: { x: 1.04, y: 0.11 },
      selectedText: 'Bu satiri farkli renklerde vurgulayabilir',
      author: 'Cem',
      createdAt: '2026-11-26T00:00:00.000Z',
    },
    {
      id: 'ann-ul-1',
      pageIndex: 0,
      type: 'underline',
      color: '#E53935',
      opacity: 1.0,
      rects: [{ x: 0.10, y: 0.08, w: 0.55, h: 0.022 }],
      anchor: { x: 0.65, y: 0.091 },
      noteText: '',
      hasNote: false,
      pinned: false,
      side: null,
      customPos: null,
      selectedText: 'Bu satirin altini tek harf ile',
      author: 'Cem',
      createdAt: '2026-11-26T00:00:00.000Z',
    },
    {
      id: 'ann-ul-2',
      pageIndex: 0,
      type: 'underline',
      color: '#1E88E5',
      opacity: 1.0,
      rects: [{ x: 0.10, y: 0.16, w: 0.60, h: 0.022 }],
      anchor: { x: 0.70, y: 0.171 },
      noteText: '',
      hasNote: false,
      pinned: false,
      side: null,
      customPos: null,
      selectedText: 'dogrudan PDF dosyasina gomulur',
      author: 'Cem',
      createdAt: '2026-11-26T00:00:00.000Z',
    },
    {
      id: 'ann-note-1',
      pageIndex: 0,
      type: 'note',
      color: '#FFB300',
      opacity: 1.0,
      rects: [],
      anchor: { x: 0.94, y: 0.25 },
      noteText: 'Sabit kenar notu: Şanlıurfa, İzmir, Çanakkale, Ağrı!',
      hasNote: true,
      pinned: true,
      side: 'right',
      customPos: null,
      selectedText: '',
      author: 'Cem',
      createdAt: '2026-11-26T00:00:00.000Z',
    },
  ];

  console.log('2) Açıklamalar doğrudan PDF içine gömülüyor...');
  const embeddedBytes = embedAnnotationsIntoPdf(originalPdf, sampleAnnotations, 'Cem');

  const tmpPath = path.join(os.tmpdir(), `kenarpdf-test-${Date.now()}.pdf`);
  writeFileAtomic(tmpPath, embeddedBytes);
  const diskBytes = fs.readFileSync(tmpPath);

  console.log('3) Ham PDF sözlükleri (/Annots, /AP, /QuadPoints, /Contents) doğrulanıyor...');
  const rawDoc = mupdf.Document.openDocument(diskBytes, 'application/pdf').asPDF();
  const rawPage = rawDoc.loadPage(0);
  const rawAnnots = rawPage.getAnnotations();
  assert.equal(rawAnnots.length, 4, 'PDF içinde tam 4 adet standart gömülü açıklama olmalı');

  const types = rawAnnots.map((a) => a.getType());
  assert.deepEqual(types, ['Highlight', 'Underline', 'Underline', 'Text']);

  // Verify every annotation has an ISO /AP appearance stream so Adobe/Chrome/Edge show it!
  for (const a of rawAnnots) {
    const ap = a.getObject().get('AP');
    assert.ok(ap && !ap.isNull(), `${a.getType()} için /AP görünüm akışı oluşturulmuş olmalı`);
  }

  console.log('4) CemRead motoru ile yeniden yüklenip gidiş-dönüş (round-trip) doğrulanıyor...');
  const loaded = loadPdfAndAnnotations(diskBytes);
  assert.equal(loaded.pageCount, 1);
  assert.equal(loaded.annotations.length, 4);

  const hl = loaded.annotations.find((a) => a.id === 'ann-hl-1');
  assert.ok(hl);
  assert.equal(hl.type, 'highlight');
  assert.equal(hl.color, '#FFE066');
  assert.equal(hl.noteText, 'Önemli giriş bölümü — Türkçe karakter testi: ğüşiöçİĞÜŞÖÇ');
  assert.equal(hl.pinned, true);
  assert.equal(hl.side, 'right');
  assert.deepEqual(hl.customPos, { x: 1.04, y: 0.11 });

  const ulRed = loaded.annotations.find((a) => a.id === 'ann-ul-1');
  assert.equal(ulRed.type, 'underline');
  assert.equal(ulRed.color, '#E53935');

  const ulBlue = loaded.annotations.find((a) => a.id === 'ann-ul-2');
  assert.equal(ulBlue.type, 'underline');
  assert.equal(ulBlue.color, '#1E88E5');

  const note = loaded.annotations.find((a) => a.id === 'ann-note-1');
  assert.equal(note.type, 'note');
  assert.equal(note.noteText, 'Sabit kenar notu: Şanlıurfa, İzmir, Çanakkale, Ağrı!');
  assert.equal(note.pinned, true);

  console.log('5) Görüntüleme kopyasında (displayBytes) çift çizim olmaması doğrulanıyor...');
  const cleanDoc = mupdf.Document.openDocument(loaded.displayBytes, 'application/pdf').asPDF();
  assert.equal(cleanDoc.loadPage(0).getAnnotations().length, 0, 'displayBytes üzerinde yönetilen açıklamalar temizlenmiş olmalı');

  console.log('6) Tekrar kaydetme / silme sonrası kopya (duplicate) oluşmaması doğrulanıyor...');
  const trimmed = loaded.annotations.filter((a) => a.id === 'ann-hl-1' || a.id === 'ann-note-1');
  const resaved = embedAnnotationsIntoPdf(diskBytes, trimmed, 'Cem');
  const reloaded2 = loadPdfAndAnnotations(resaved);
  assert.equal(reloaded2.annotations.length, 2, 'Silinen açıklamalar tekrar kayıtta kalmamalı');

  fs.unlinkSync(tmpPath);

  console.log('7) EPUB yükleme, gömülü not kaydetme ve PDF dışa aktarma doğrulanıyor...');
  const epubRaw = buildMinimalEpub();
  const epubLoaded1 = loadEpubAndAnnotations(epubRaw);
  assert.ok(epubLoaded1.pageCount >= 2, 'Test EPUB en az 2 sayfa olmalı');
  assert.equal(epubLoaded1.annotations.length, 0);

  const epubAnnots = [
    {
      id: 'epub-hl-1',
      pageIndex: 0,
      type: 'highlight',
      color: '#FFE066',
      opacity: 0.42,
      rects: [{ x: 0.1, y: 0.2, w: 0.7, h: 0.03 }],
      anchor: { x: 0.8, y: 0.215 },
      noteText: 'EPUB gömülü kenar notu: Şanlıurfa & İzmir!',
      hasNote: true,
      pinned: true,
      side: 'left',
      customPos: null,
      selectedText: 'CemRead ile EPUB okuma',
      author: 'Cem',
    },
  ];

  const savedEpub = embedAnnotationsIntoEpub(epubRaw, epubAnnots, epubLoaded1.layout);
  // Verify OCF spec: first ZIP entry MUST still be uncompressed `mimetype`
  assert.equal(savedEpub.subarray(30, 38).toString('ascii'), 'mimetype', 'EPUB ilk girişi mimetype olarak korunmalı');
  assert.equal(savedEpub.readUInt16LE(8), 0, 'EPUB mimetype sıkıştırılmamış (method=0) olmalı');

  const epubLoaded2 = loadEpubAndAnnotations(savedEpub);
  assert.equal(epubLoaded2.annotations.length, 1);
  assert.equal(epubLoaded2.annotations[0].noteText, 'EPUB gömülü kenar notu: Şanlıurfa & İzmir!');

  const exportedPdf = exportEpubAsAnnotatedPdf(epubLoaded2.renderedPdfBytes, epubLoaded2.annotations, 'Cem');
  const exportedCheck = loadPdfAndAnnotations(exportedPdf);
  assert.equal(exportedCheck.annotations.length, 1);
  assert.equal(exportedCheck.annotations[0].noteText, 'EPUB gömülü kenar notu: Şanlıurfa & İzmir!');

  console.log('8) PDF Fill & Sign (FreeText Türkçe, PNG Stamp imza, Vocab noktalı kelime ve Flatten) doğrulanıyor...');
  const iconPngDataUrl = `data:image/png;base64,${fs.readFileSync(path.resolve('assets/icon.png')).toString('base64')}`;
  const fillAnnots = [
    {
      id: 'ft-1',
      pageIndex: 0,
      type: 'freetext',
      color: '#1E3A8A',
      fontSize: 15,
      opacity: 1,
      rects: [{ x: 0.12, y: 0.45, w: 0.45, h: 0.05 }],
      anchor: { x: 0.12, y: 0.45 },
      noteText: 'Ad Soyad: Şükrü Çetin (İstanbul)',
    },
    {
      id: 'st-1',
      pageIndex: 0,
      type: 'stamp',
      stampKind: 'signature',
      imageDataUrl: iconPngDataUrl,
      color: '#111827',
      opacity: 1,
      rects: [{ x: 0.62, y: 0.72, w: 0.22, h: 0.08 }],
      anchor: { x: 0.62, y: 0.72 },
    },
    {
      id: 'vc-1',
      pageIndex: 0,
      type: 'vocab',
      color: '#0D9488',
      opacity: 1,
      rects: [{ x: 0.10, y: 0.25, w: 0.20, h: 0.025 }],
      anchor: { x: 0.30, y: 0.26 },
      word: 'ephemeral',
      noteText: 'kısa ömürlü, geçici',
      phonetic: '/ɪˈfɛm.ər.əl/',
      context: 'Fame is often ephemeral.',
      dictSource: 'Free Dictionary',
    },
  ];
  const filledBytes = embedAnnotationsIntoPdf(originalPdf, fillAnnots, 'Cem');
  const filledReload = loadPdfAndAnnotations(filledBytes);
  assert.equal(filledReload.annotations.length, 3);
  const reloadedFt = filledReload.annotations.find((a) => a.id === 'ft-1');
  assert.equal(reloadedFt.type, 'freetext');
  assert.equal(reloadedFt.noteText, 'Ad Soyad: Şükrü Çetin (İstanbul)');
  const reloadedSt = filledReload.annotations.find((a) => a.id === 'st-1');
  assert.equal(reloadedSt.type, 'stamp');
  assert.ok(reloadedSt.imageDataUrl && reloadedSt.imageDataUrl.startsWith('data:image/png;base64,'));
  const reloadedVc = filledReload.annotations.find((a) => a.id === 'vc-1');
  assert.equal(reloadedVc.type, 'vocab');
  assert.equal(reloadedVc.word, 'ephemeral');
  assert.equal(reloadedVc.noteText, 'kısa ömürlü, geçici');

  // Verify flatten (bake) locks annotations into page stream cleanly
  const flattenedBytes = embedAnnotationsIntoPdf(originalPdf, fillAnnots, 'Cem', null, true);
  assert.ok(flattenedBytes.length > originalPdf.length);

  console.log('9) Global Lügat (Kül / vocabulary.json) kayıt, sayım ve silme doğrulanıyor...');
  const tmpVocab = path.join(os.tmpdir(), `cemread-vocab-${Date.now()}.json`);
  upsertVocabularyEntry(tmpVocab, { word: 'ephemeral', meaning: 'geçici', bookName: 'Kitap 1', pageIndex: 2, context: 'Test 1', annotId: 'a1' });
  upsertVocabularyEntry(tmpVocab, { word: 'Ephemeral', meaning: 'kısa ömürlü, geçici', bookName: 'Kitap 2', pageIndex: 5, context: 'Test 2', annotId: 'a2' });
  const vList = loadVocabulary(tmpVocab);
  assert.equal(vList.length, 1, 'Aynı kelime büyük/küçük harf farkında tekilleştirilmeli');
  assert.equal(vList[0].count, 2);
  assert.equal(vList[0].occurrences.length, 2);
  const afterDel = deleteVocabularyEntry(tmpVocab, vList[0].id);
  assert.equal(afterDel.length, 0);
  fs.unlinkSync(tmpVocab);

  console.log('10) Taranmış (metin katmansız) PDF için %100 çevrimdışı kelime kelime OCR doğrulanıyor...');
  const srcDoc = mupdf.Document.openDocument(originalPdf, 'application/pdf');
  const srcPix = srcDoc.loadPage(0).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false);
  const rasterDoc = new mupdf.PDFDocument();
  const pdfImg = rasterDoc.addImage(new mupdf.Image(srcPix.asPNG()));
  const imgRes = rasterDoc.newDictionary();
  const xObj = rasterDoc.newDictionary();
  xObj.put('Im0', pdfImg);
  imgRes.put('XObject', xObj);
  const imgPage = rasterDoc.addPage([0, 0, 595, 842], 0, imgRes, 'q 595 0 0 842 0 0 cm /Im0 Do Q');
  rasterDoc.insertPage(-1, imgPage);
  const rasterBytes = Buffer.from(rasterDoc.saveToBuffer('compress').asUint8Array());
  assert.equal(
    mupdf.Document.openDocument(rasterBytes, 'application/pdf').loadPage(0).toStructuredText().asText().trim(),
    '',
    'Görüntü tabanlı test PDF içinde gömülü metin olmamalı'
  );
  const ocrResult = await recognizePdfPageWords(rasterBytes, 0);
  assert.ok(ocrResult.words.length >= 20, `OCR en az 20 kelime çıkarmalı (bulunan: ${ocrResult.words.length})`);
  assert.ok(
    ocrResult.words.some((w) => /CemRead/i.test(w.text)),
    'OCR taranmış sayfadan CemRead kelimesini tanımalı'
  );
  await terminateOcrWorker();

  console.log('11) Markdown (.md) sayfalama, İçindekiler ağacı, gömülü yorum kaydı ve PDF dışa aktarma doğrulanıyor...');
  const sampleMd = [
    '---',
    'title: CemRead Markdown Kitapçığı',
    'author: Cem',
    'date: 2026-12-09',
    '---',
    '',
    '# Bölüm 1: Türkçe Tipografi ve GFM',
    '',
    'Şanlıurfa, İstanbul, İzmir, Çanakkale ve Ağrı — **kalın**, *italik*, ~~üstü çizili~~, ==işaretli== ve `Map<string, Array<number>> & a < b` satır içi kod testi.',
    '',
    '> [!TIP] İpucu kutusu ve `snake_case_degisken` koruması.',
    '',
    '- [x] Gömülü `.md` yorum kaydı',
    '- [ ] PDF olarak dışa aktarma',
    '  - Alt madde kontrolü',
    '',
    '| Özellik | Durum |',
    '| :--- | :---: |',
    '| Türkçe Karakter | Tam |',
    '| Gömülü Not | Evet |',
    '',
    '```js',
    'function kontrol(x) {',
    '  return x > 0 && x < 100;',
    '}',
    '```',
    '',
    '![CemRead İkon](assets/icon.png)',
    '',
    '## 1.1 Alt Başlık: İçindekiler Ağacı',
    '',
    'Alt bölüm paragrafı.',
  ].join('\n');

  const mdLoaded1 = loadMarkdownAndAnnotations(Buffer.from(sampleMd, 'utf8'), path.resolve('.'));
  assert.ok(mdLoaded1.pageCount >= 1, 'Markdown en az 1 sayfa olarak sayfalanmalı');
  assert.equal(mdLoaded1.annotations.length, 0);
  assert.ok(mdLoaded1.outline.length >= 2, 'Frontmatter ve H1 başlıkları İçindekiler ağacında yer almalı');
  const h1Node = mdLoaded1.outline.find((n) => n.title.includes('Bölüm 1'));
  assert.ok(h1Node && h1Node.items.length === 1, 'H2 başlığı H1 altında hiyerarşik olarak yuvalanmalı');

  const mdAnnots = [
    {
      id: 'md-hl-1',
      pageIndex: 0,
      type: 'highlight',
      color: '#FFE066',
      opacity: 0.42,
      rects: [{ x: 0.12, y: 0.18, w: 0.68, h: 0.028 }],
      anchor: { x: 0.80, y: 0.194 },
      noteText: 'Markdown kenar notu (yorum sonu kaçış testi: a --> b) — ğüşiöçİĞÜŞÖÇ',
      hasNote: true,
      pinned: true,
      side: 'right',
      customPos: null,
      selectedText: 'Şanlıurfa, İstanbul, İzmir',
      author: 'Cem',
    },
  ];

  const savedMdBuf = embedAnnotationsIntoMarkdown(Buffer.from(sampleMd, 'utf8'), mdAnnots, mdLoaded1.layout);
  const savedMdStr = savedMdBuf.toString('utf8');
  assert.ok(savedMdStr.includes('<!-- cemread-annotations'), 'Notlar .md sonuna gizli HTML yorumu olarak gömülmeli');
  assert.equal(extractMarkdownAndMeta(savedMdBuf).markdownBody.trim(), sampleMd.trim(), 'Orijinal Markdown gövdesi birebir korunmalı');

  const mdLoaded2 = loadMarkdownAndAnnotations(savedMdBuf, path.resolve('.'));
  assert.equal(mdLoaded2.annotations.length, 1);
  assert.equal(mdLoaded2.annotations[0].noteText, 'Markdown kenar notu (yorum sonu kaçış testi: a --> b) — ğüşiöçİĞÜŞÖÇ');

  const clearedMdBuf = embedAnnotationsIntoMarkdown(savedMdBuf, [], mdLoaded2.layout);
  assert.ok(!clearedMdBuf.toString('utf8').includes('cemread-annotations'), 'Tüm notlar silindiğinde yorum bloğu temizlenmeli');

  const mdExportedPdf = exportMarkdownAsAnnotatedPdf(mdLoaded2.renderedPdfBytes, mdLoaded2.annotations, 'Cem');
  const mdPdfCheck = loadPdfAndAnnotations(mdExportedPdf);
  assert.equal(mdPdfCheck.annotations.length, 1);
  assert.equal(mdPdfCheck.annotations[0].id, 'md-hl-1');

  // Real-world README.md stress test + Session Font relayout override test
  const readmeLoaded = loadMarkdownAndAnnotations(fs.readFileSync(path.resolve('README.md')), path.resolve('.'));
  assert.ok(readmeLoaded.pageCount >= 1 && readmeLoaded.outline.length >= 1, 'Gerçek README.md hatasız sayfalanmalı');
  const readmeScaled = loadMarkdownAndAnnotations(
    fs.readFileSync(path.resolve('README.md')),
    path.resolve('.'),
    { fontFamily: 'Verdana, sans-serif', fontScale: 1.35 },
  );
  assert.ok(readmeScaled.pageCount >= readmeLoaded.pageCount, 'Oturum font büyütmesi (135%) sayfalamayı yeniden akıtmalı');
  assert.equal(readmeScaled.layout.fontSize, readmeLoaded.layout.fontSize, 'Oturum font ölçeği kalıcı belge layout değerini bozmamalı');

  console.log('12) Yazdırma (Print) motoru, sayfa aralığı ayrıştırma ve toner dostu beyaz kağıt çıktısı doğrulanıyor...');
  assert.deepEqual(parsePageRange('', 5), [0, 1, 2, 3, 4]);
  assert.deepEqual(parsePageRange('1-2, 4, 2', 5), [0, 1, 3]);
  assert.deepEqual(parsePageRange('5-3', 5), [2, 3, 4]);
  assert.throws(() => parsePageRange('abc', 5));
  assert.throws(() => parsePageRange('9-12', 5));

  const printAnnotRes = preparePrintPdf(originalPdf, {
    includeAnnotations: true,
    annotations: fillAnnots,
    author: 'Cem',
    pageRange: '1',
  });
  assert.equal(printAnnotRes.pageCount, 1);
  assert.ok(printAnnotRes.pdfBytes.length > originalPdf.length, 'Çizimli yazdırma PDF boyutu açıklamaları içermeli');

  const printCleanRes = preparePrintPdf(filledBytes, {
    includeAnnotations: false,
    pageRange: '1',
  });
  assert.equal(printCleanRes.pageCount, 1);
  const printCleanCheck = loadPdfAndAnnotations(printCleanRes.pdfBytes);
  assert.equal(printCleanCheck.annotations.length, 0, 'Temiz yazdırma çıktısında gömülü çizim olmamalı');

  const printTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cemread-print-test-'));
  try {
    const renderedPrintPages = renderPdfPagesForPrint(printAnnotRes.pdfBytes, printTmpDir);
    assert.equal(renderedPrintPages.length, 1);
    assert.ok(fs.existsSync(renderedPrintPages[0].pngPath));
    assert.ok(fs.statSync(renderedPrintPages[0].pngPath).size > 2000);
  } finally {
    fs.rmSync(printTmpDir, { recursive: true, force: true });
  }

  // Multi-page subsetting test using README PDF
  if (readmeLoaded.pageCount >= 2) {
    const subsetPrint = preparePrintPdf(readmeLoaded.renderedPdfBytes, {
      includeAnnotations: false,
      pageRange: '2',
    });
    assert.equal(subsetPrint.pageCount, 1);
  }

  console.log('\n✅ TÜM TESTLER BAŞARIYLA GEÇTİ! PDF, EPUB, Markdown (.md), OCR, Fill & Sign, Flatten, Lügat, Print ve Türkçe karakterler %100 sağlam.');
}

runTests().catch((err) => {
  console.error('❌ TEST HATASI:', err);
  process.exit(1);
});
