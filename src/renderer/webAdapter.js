// Browser / Docker adapter for KenarPDF.
// In Electron, preload.js already exposes window.kenarAPI, so this script exits immediately.
(function () {
  if (window.kenarAPI) return;

  const droppedFiles = new Map();

  function base64ToUint8Array(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function triggerDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName || 'belge.pdf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function uploadFileToServer(file, saveToData = false) {
    const res = await fetch('/api/pdf/upload', {
      method: 'POST',
      headers: {
        'X-File-Name': encodeURIComponent(file.name),
        'X-Save-To-Data': saveToData ? '1' : '0',
      },
      body: await file.arrayBuffer(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'PDF yüklenemedi');
    return {
      filePath: data.filePath,
      fileName: data.fileName,
      format: data.format || 'pdf',
      pageCount: data.pageCount,
      annotations: data.annotations,
      formFields: data.formFields || [],
      outline: data.outline || null,
      displayBytes: base64ToUint8Array(data.displayBytesBase64),
    };
  }

  // Clean modal allowing the user to pick either a PDF from the mounted Docker /data volume OR upload from computer
  function showWebFilePicker() {
    return new Promise(async (resolve) => {
      let serverFiles = [];
      try {
        const res = await fetch('/api/files');
        const json = await res.json();
        serverFiles = json.files || [];
      } catch {
        serverFiles = [];
      }

      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML = `
        <div class="modal-dialog small-dialog" style="width:520px;">
          <div class="modal-header">
            <h2>CemRead — Belge Aç (Web / Docker)</h2>
            <button class="icon-btn" data-close>✕</button>
          </div>
          <div class="modal-body" style="display:flex;flex-direction:column;gap:14px;">
            <div>
              <div style="font-size:13px;font-weight:600;margin-bottom:8px;">Bilgisayarından PDF, EPUB veya Markdown Yükle</div>
              <div style="display:flex;gap:8px;align-items:center;">
                <input type="file" accept=".pdf,.epub,.md,.markdown,application/pdf,application/epub+zip,text/markdown,text/plain" data-file-input style="flex:1;" />
              </div>
              <label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:var(--text-muted);cursor:pointer;">
                <input type="checkbox" data-save-disk checked />
                <span>Sunucudaki <code>/data</code> klasörüne kopyala (Ctrl+S ile doğrudan üstüne kaydeder)</span>
              </label>
            </div>
            <div style="border-top:1px solid var(--border);padding-top:12px;">
              <div style="font-size:13px;font-weight:600;margin-bottom:8px;">Sunucu / Docker Klasöründeki PDF'ler</div>
              <div data-server-list style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;"></div>
            </div>
          </div>
          <div class="modal-footer">
            <button class="ghost-btn" data-close>İptal</button>
          </div>
        </div>
      `;

      const close = (val = null) => {
        backdrop.remove();
        resolve(val);
      };

      backdrop.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(null)));

      const fileInput = backdrop.querySelector('[data-file-input]');
      const saveDiskCb = backdrop.querySelector('[data-save-disk]');
      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        try {
          const opened = await uploadFileToServer(f, saveDiskCb.checked);
          close(opened);
        } catch (err) {
          alert(err.message);
        }
      });

      const listEl = backdrop.querySelector('[data-server-list]');
      if (!serverFiles.length) {
        listEl.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">Klasörde henüz PDF yok. Yukarıdan yükleyebilir veya PDF dosyalarını <code>./pdfs</code> klasörüne koyabilirsin.</div>';
      } else {
        for (const sf of serverFiles) {
          const btn = document.createElement('button');
          btn.className = 'secondary-btn';
          btn.style.textAlign = 'left';
          btn.style.display = 'flex';
          btn.style.justifyContent = 'space-between';
          btn.innerHTML = `<span>📄 ${sf.path}</span><span style="font-size:11px;opacity:0.7;">${Math.max(1, Math.round(sf.size / 1024))} KB</span>`;
          btn.addEventListener('click', async () => {
            try {
              const opened = await window.kenarAPI.openPdfByPath(sf.path);
              close(opened);
            } catch (err) {
              alert(err.message);
            }
          });
          listEl.appendChild(btn);
        }
      }

      document.body.appendChild(backdrop);
    });
  }

  window.kenarAPI = {
    isWebMode: true,

    async openFileDialog() {
      return showWebFilePicker();
    },

    async openPdfByPath(filePath) {
      if (droppedFiles.has(filePath)) {
        const file = droppedFiles.get(filePath);
        return uploadFileToServer(file, true);
      }
      const cleanPath = String(filePath).replace(/^disk:/, '');
      const res = await fetch('/api/pdf/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: cleanPath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'PDF açılamadı');
      return {
        filePath: data.filePath,
        fileName: data.fileName,
        format: data.format || 'pdf',
        pageCount: data.pageCount,
        annotations: data.annotations,
        outline: data.outline || null,
        displayBytes: base64ToUint8Array(data.displayBytesBase64),
      };
    },

    async savePdf({ filePath, annotations, formValues, flatten, author }) {
      const res = await fetch('/api/pdf/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, annotations, formValues, flatten, author, forceDownload: false }),
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && !ct.includes('application/json')) {
        const blob = await res.blob();
        const name = String(filePath || 'belge.pdf').split('/').pop();
        triggerDownload(blob, name);
        return { ok: true, filePath, fileName: name };
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kaydedilemedi');
      return data;
    },

    async savePdfAs({ filePath, annotations, formValues, flatten, author, suggestedPath }) {
      const target = filePath || suggestedPath;
      const res = await fetch('/api/pdf/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: target, annotations, formValues, flatten, author, forceDownload: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'İndirilemedi');
      }
      const blob = await res.blob();
      const name = String(target || 'belge.pdf').replace(/^disk:/, '').split('/').pop();
      triggerDownload(blob, name);
      return { ok: true, canceled: false, filePath: target, fileName: name };
    },

    async printPdf({ filePath, includeAnnotations, includeNoteIcons, annotations, formValues, author, pageRange, dryRun }) {
      const res = await fetch('/api/pdf/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filePath,
          includeAnnotations,
          includeNoteIcons,
          annotations,
          formValues,
          author,
          pageRange,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Yazdırma hazırlanamadı');
      }
      const pageCount = Number(res.headers.get('X-Print-Pages') || 0);
      const blob = await res.blob();
      if (dryRun) {
        return { ok: true, dryRun: true, pageCount, byteLength: blob.size, includeAnnotations: Boolean(includeAnnotations) };
      }
      const url = URL.createObjectURL(blob);
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '1px';
      iframe.style.height = '1px';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.src = url;
      document.body.appendChild(iframe);
      iframe.onload = () => {
        setTimeout(() => {
          try {
            iframe.contentWindow?.focus();
            iframe.contentWindow?.print();
          } catch {
            window.open(url, '_blank', 'noopener');
          }
          setTimeout(() => {
            iframe.remove();
            URL.revokeObjectURL(url);
          }, 60000);
        }, 250);
      };
      return { ok: true, pageCount };
    },

    async getInitialFile() {
      const params = new URLSearchParams(window.location.search);
      return params.get('file') || null;
    },

    getPathForFile(file) {
      const key = `upload://${Date.now()}/${file.name}`;
      droppedFiles.set(key, file);
      return key;
    },

    async getConfig() {
      const res = await fetch('/api/config');
      const data = await res.json();
      return data.config;
    },

    async saveConfig(config) {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config),
      });
      const data = await res.json();
      return data.config;
    },

    async resetConfig() {
      const res = await fetch('/api/config/reset', { method: 'POST' });
      const data = await res.json();
      return data.config;
    },

    async openConfigFile() {
      const res = await fetch('/api/config');
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data.config, null, 2)], { type: 'application/json' });
      triggerDownload(blob, 'config.json');
      return data.path;
    },

    async getConfigPath() {
      const res = await fetch('/api/config');
      const data = await res.json();
      return `${data.path} (Docker / Web modu)`;
    },

    async getVocabulary() {
      const res = await fetch('/api/vocab');
      const data = await res.json();
      return data.entries || [];
    },
    async upsertVocabulary(entry) {
      const res = await fetch('/api/vocab/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(entry),
      });
      const data = await res.json();
      return data.entries || [];
    },
    async deleteVocabulary(id) {
      const res = await fetch('/api/vocab/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      return data.entries || [];
    },
    async defineWord(payload) {
      const res = await fetch('/api/ai/define', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.json();
    },
    async runAi(payload) {
      const res = await fetch('/api/ai/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'AI hatası');
      return data;
    },
    async listOllamaModels(baseUrl) {
      const res = await fetch('/api/ai/ollama-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ollama bulunamadı');
      return data.models || [];
    },
    async ocrPage(pageIndex, filePath) {
      const res = await fetch('/api/pdf/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, pageIndex }),
      });
      if (!res.ok) return { words: [], lines: [] };
      return res.json();
    },
    async relayoutSession({ filePath, fontFamily, fontScale }) {
      const res = await fetch('/api/pdf/relayout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, fontFamily, fontScale }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!data) return null;
      return {
        pageCount: data.pageCount,
        outline: data.outline || null,
        displayBytes: base64ToUint8Array(data.displayBytesBase64),
      };
    },

    async setWindowTitle(title) {
      document.title = title || 'CemRead - ReadLikeCem';
    },

    async openExternal(url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    },

    confirmClose() {},
    onOpenFileFromOS() { return () => {}; },
    onBeforeClose() { return () => {}; },
  };
})();
