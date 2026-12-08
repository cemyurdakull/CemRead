// Helper utilities for CemRead Fill & Sign (Check/Cross PNG stamps, Signature Pad),
// Vocabulary context extraction, and Anki / Markdown export.

export function createSymbolStampDataUrl(kind, color = '#111827') {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = color;
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'check') {
    ctx.beginPath();
    ctx.moveTo(22, 68);
    ctx.lineTo(52, 98);
    ctx.lineTo(106, 30);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(26, 26);
    ctx.lineTo(102, 102);
    ctx.moveTo(102, 26);
    ctx.lineTo(26, 102);
    ctx.stroke();
  }
  return canvas.toDataURL('image/png');
}

export function extractSurroundingSentence(pageEl, selectedText) {
  if (!pageEl || !selectedText) return selectedText || '';
  const fullText = Array.from(pageEl.querySelectorAll('.textLayer span'))
    .map((s) => s.textContent || '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanSel = selectedText.replace(/\s+/g, ' ').trim();
  const idx = fullText.toLocaleLowerCase('tr-TR').indexOf(cleanSel.toLocaleLowerCase('tr-TR'));
  if (idx === -1) return cleanSel;

  // Walk backward/forward to nearest sentence boundary
  let start = idx;
  while (start > 0 && idx - start < 160 && !/[.!?\n]/.test(fullText[start - 1])) start--;
  let end = idx + cleanSel.length;
  while (end < fullText.length && end - (idx + cleanSel.length) < 160 && !/[.!?\n]/.test(fullText[end])) end++;
  if (end < fullText.length && /[.!?]/.test(fullText[end])) end++;
  return fullText.slice(start, end).trim();
}

export function triggerTextFileDownload(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function exportVocabAsAnkiTsv(items) {
  const esc = (s) => String(s || '').replace(/\t/g, ' ').replace(/\r?\n/g, '<br>');
  const rows = items.map((it) => {
    const front = `${esc(it.word)}${it.phonetic ? ` <small>${esc(it.phonetic)}</small>` : ''}`;
    const ctx = it.context || it.occurrences?.[0]?.context || '';
    const book = it.bookName || it.occurrences?.[0]?.bookName || '';
    const back = `${esc(it.meaning)}${ctx ? `<br><br><i>${esc(ctx)}</i>` : ''}${book ? `<br><small>${esc(book)}</small>` : ''}`;
    return `${front}\t${back}`;
  });
  return rows.join('\n');
}

export function exportVocabAsMarkdown(items, title = 'CemRead Lügat') {
  const lines = [`# ${title}`, ''];
  for (const it of items) {
    const ph = it.phonetic ? ` *(${it.phonetic})*` : '';
    const count = it.count && it.count > 1 ? ` · ×${it.count}` : '';
    lines.push(`## ${it.word}${ph}${count}`);
    lines.push(it.meaning || '_Anlam girilmedi_');
    const occs = Array.isArray(it.occurrences) ? it.occurrences : (it.context ? [{ context: it.context, bookName: it.bookName }] : []);
    for (const o of occs.slice(0, 3)) {
      if (o.context) {
        lines.push(`> “${o.context}”${o.bookName ? ` — *${o.bookName}*` : ''}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function initSignaturePad(canvas, onHasInkChange) {
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let inkColor = '#111827';
  let hasInk = false;
  let uploadedDataUrl = null;

  const getPos = (e) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  canvas.addEventListener('mousedown', (e) => {
    uploadedDataUrl = null;
    drawing = true;
    hasInk = true;
    if (onHasInkChange) onHasInkChange(true);
    const p = getPos(e);
    ctx.strokeStyle = inkColor;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  });

  window.addEventListener('mousemove', (e) => {
    if (!drawing) return;
    const p = getPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });

  window.addEventListener('mouseup', () => {
    drawing = false;
  });

  return {
    setColor(c) { inkColor = c; },
    clear() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasInk = false;
      uploadedDataUrl = null;
      if (onHasInkChange) onHasInkChange(false);
    },
    loadImageFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const img = new Image();
          img.onload = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
            const w = img.width * scale;
            const h = img.height * scale;
            ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
            uploadedDataUrl = String(reader.result);
            hasInk = true;
            resolve(uploadedDataUrl);
          };
          img.onerror = reject;
          img.src = String(reader.result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    },
    exportTrimmedDataUrl() {
      if (uploadedDataUrl) return uploadedDataUrl;
      if (!hasInk) return null;
      // Crop tightly around drawn pixels so the signature fits cleanly on form lines
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let minX = canvas.width, minY = canvas.height, maxX = 0, maxY = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = 0; x < canvas.width; x++) {
          if (imgData[(y * canvas.width + x) * 4 + 3] > 10) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX <= minX || maxY <= minY) return null;
      const pad = 10;
      const sx = Math.max(0, minX - pad);
      const sy = Math.max(0, minY - pad);
      const sw = Math.min(canvas.width - sx, maxX - minX + pad * 2);
      const sh = Math.min(canvas.height - sy, maxY - minY + pad * 2);
      const out = document.createElement('canvas');
      out.width = sw;
      out.height = sh;
      out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return out.toDataURL('image/png');
    },
  };
}
