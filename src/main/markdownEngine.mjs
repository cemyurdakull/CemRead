import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import { embedAnnotationsIntoPdf } from './pdfEngine.mjs';

const DEFAULT_LAYOUT = { width: 480, height: 680, fontSize: 11.5 };
const TRAILER_RE = /\r?\n?<!--\s*cemread-annotations\r?\n([\s\S]*?)\r?\n-->\s*$/;

const IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function sanitizeXmlChars(str) {
  return String(str || '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function escapeXml(str) {
  return sanitizeXmlChars(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripInlineMarkdown(str) {
  return sanitizeXmlChars(str)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*\*|___|\*\*|__|~~|==|\*|_)/g, '')
    .trim();
}

/**
 * Splits a raw `.md` file into its pure Markdown body and any embedded CemRead annotation metadata.
 */
export function extractMarkdownAndMeta(rawBytes) {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  let storedMeta = null;
  const match = text.match(TRAILER_RE);
  if (match) {
    try {
      storedMeta = JSON.parse(match[1]);
      text = text.slice(0, match.index);
    } catch {
      storedMeta = null;
    }
  }

  return { markdownBody: text, storedMeta };
}

function resolveMarkdownImage(rawSrc, altText, baseDir) {
  const src = String(rawSrc || '').trim().replace(/^<|>$/g, '').split(/\s+/)[0];
  if (!src) return `<span class="img-alt">[Görsel: ${escapeXml(altText || '')}]</span>`;

  if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(src)) {
    return `<img src="${escapeXml(src)}" alt="${escapeXml(altText)}" style="max-width:100%;" />`;
  }

  if (baseDir && !/^(?:https?:|ftp:|mailto:)/i.test(src)) {
    try {
      const decoded = decodeURIComponent(src);
      const fullPath = path.resolve(baseDir, decoded);
      const ext = path.extname(fullPath).toLowerCase();
      const mime = IMAGE_MIMES[ext];
      if (mime && fs.existsSync(fullPath)) {
        const stat = fs.statSync(fullPath);
        if (stat.isFile() && stat.size <= 8 * 1024 * 1024) {
          const b64 = fs.readFileSync(fullPath).toString('base64');
          return `<img src="data:${mime};base64,${b64}" alt="${escapeXml(altText)}" style="max-width:100%;" />`;
        }
      }
    } catch {
      // Fallback to caption badge below
    }
  }

  const label = altText ? `${altText} (${src})` : src;
  return `<span class="img-alt">[Görsel: ${escapeXml(label)}]</span>`;
}

function renderEmphasisOnEscaped(escapedText, putToken) {
  let s = escapedText;
  // Bold + Italic
  s = s.replace(/\*\*\*(?!\s)(.+?)(?<!\s)\*\*\*/g, (_m, inner) => putToken(`<strong><em>${inner}</em></strong>`));
  // Bold (**...** and word-bounded __...__)
  s = s.replace(/\*\*(?!\s)(.+?)(?<!\s)\*\*/g, (_m, inner) => putToken(`<strong>${inner}</strong>`));
  s = s.replace(/(^|[\s([{-])__(?!\s)(.+?)(?<!\s)__(?=[\s).,!?:;\]}-]|$)/g, (_m, pre, inner) => `${pre}${putToken(`<strong>${inner}</strong>`)}`);
  // Strikethrough
  s = s.replace(/~~(?!\s)(.+?)(?<!\s)~~/g, (_m, inner) => putToken(`<span class="md-del">${inner}</span>`));
  // Highlight (==text==)
  s = s.replace(/==(?!\s)(.+?)(?<!\s)==/g, (_m, inner) => putToken(`<span class="md-mark">${inner}</span>`));
  // Italic (*...* and word-bounded _..._)
  s = s.replace(/\*(?!\s)([^*]+?)(?<!\s)\*/g, (_m, inner) => putToken(`<em>${inner}</em>`));
  s = s.replace(/(^|[\s([{-])_(?!\s)([^_]+?)(?<!\s)_(?=[\s).,!?:;\]}-]|$)/g, (_m, pre, inner) => `${pre}${putToken(`<em>${inner}</em>`)}`);
  return s;
}

function renderInline(raw, baseDir) {
  const tokens = [];
  const putToken = (xml) => {
    const id = tokens.length;
    tokens.push(xml);
    return `\uE000${id}\uE001`;
  };

  let s = sanitizeXmlChars(raw);

  // 1. Protect inline code spans first
  s = s.replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks, code) => {
    const trimmed = code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0
      ? code.slice(1, -1)
      : code;
    return putToken(`<code>${escapeXml(trimmed)}</code>`);
  });

  // 2. Images: ![alt](src)
  s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_m, alt, srcPart) => {
    return putToken(resolveMarkdownImage(srcPart, alt, baseDir));
  });

  // 3. Links: [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_m, label) => {
    const labelEsc = renderEmphasisOnEscaped(escapeXml(label), putToken);
    return putToken(`<span class="md-link">${labelEsc}</span>`);
  });

  // 4. Escape all remaining XML special characters
  s = escapeXml(s);

  // 5. Apply inline emphasis cleanly without tag overlap
  s = renderEmphasisOnEscaped(s, putToken);

  // 6. Expand nested tokens
  for (let pass = 0; pass < 5 && s.includes('\uE000'); pass++) {
    s = s.replace(/\uE000(\d+)\uE001/g, (_m, idx) => tokens[Number(idx)] ?? '');
  }
  return s;
}

function parseFrontmatter(mdText) {
  const normalized = mdText.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { body: normalized, meta: null };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return { body: normalized, meta: null };
  }
  const rawYaml = normalized.slice(4, endIdx);
  const meta = {};
  for (const line of rawYaml.split('\n')) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.+)$/);
    if (m) {
      meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return {
    body: normalized.slice(endIdx + 5),
    meta: Object.keys(meta).length ? meta : null,
  };
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line) {
  if (!line || !line.includes('-')) return false;
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseAlignments(sepLine) {
  return splitTableRow(sepLine).map((c) => {
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

const ALERT_LABELS = {
  NOTE: 'Not',
  TIP: 'İpucu',
  IMPORTANT: 'Önemli',
  WARNING: 'Uyarı',
  CAUTION: 'Dikkat',
};

function compileBlocks(lines, ctx) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2].trim().split(/\s+/)[0] || '';
      const codeLines = [];
      i++;
      const closeRe = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const langHeader = lang ? `<div class="code-lang">${escapeXml(lang)}</div>` : '';
      out.push(`<div class="code-block">${langHeader}<pre>${escapeXml(codeLines.join('\n'))}</pre></div>`);
      continue;
    }

    // ATX Heading (# .. ######)
    const atxMatch = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (atxMatch) {
      const level = atxMatch[1].length;
      const rawTitle = atxMatch[2];
      const id = `md-h-${ctx.headings.length}`;
      ctx.headings.push({
        id,
        level,
        title: stripInlineMarkdown(rawTitle) || `Bölüm ${ctx.headings.length + 1}`,
      });
      out.push(`<h${level} id="${id}">${renderInline(rawTitle, ctx.baseDir)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal Rule (---, ***, ___)
    if (/^ {0,3}(?:-\s*){3,}$|^ {0,3}(?:\*\s*){3,}$|^ {0,3}(?:_\s*){3,}$/.test(line)) {
      out.push('<hr />');
      i++;
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = parseAlignments(lines[i + 1]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const thXml = headers
        .map((h, col) => `<th style="text-align:${aligns[col] || 'left'};">${renderInline(h, ctx.baseDir)}</th>`)
        .join('');
      const tbXml = bodyRows
        .map((row) => {
          const tds = headers
            .map((_h, col) => `<td style="text-align:${aligns[col] || 'left'};">${renderInline(row[col] ?? '', ctx.baseDir)}</td>`)
            .join('');
          return `<tr>${tds}</tr>`;
        })
        .join('');
      out.push(`<table><thead><tr>${thXml}</tr></thead>${tbXml ? `<tbody>${tbXml}</tbody>` : ''}</table>`);
      continue;
    }

    // Blockquote (> ...)
    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && (/^ {0,3}>\s?/.test(lines[i]) || (lines[i].trim() && quoteLines.length > 0 && !/^ {0,3}(?:#{1,6}\s|`{3,}|~{3,})/.test(lines[i]) && /^ {0,3}>/.test(lines[i])))) {
        quoteLines.push(lines[i].replace(/^ {0,3}>\s?/, ''));
        i++;
      }
      let alertHeader = '';
      if (quoteLines.length > 0) {
        const am = quoteLines[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (am) {
          const kind = am[1].toUpperCase();
          const rest = am[2].trim();
          alertHeader = `<p class="alert-title"><strong>${escapeXml(ALERT_LABELS[kind] || kind)}</strong></p>`;
          if (rest) quoteLines[0] = rest;
          else quoteLines.shift();
        }
      }
      out.push(`<blockquote>${alertHeader}${compileBlocks(quoteLines, ctx)}</blockquote>`);
      continue;
    }

    // Unordered or Ordered List
    const listMatch = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (listMatch) {
      const { xml, nextIndex } = consumeList(lines, i, ctx);
      out.push(xml);
      i = nextIndex;
      continue;
    }

    // Setext Heading (Title followed by === or ---)
    if (i + 1 < lines.length && /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1]) && line.trim()) {
      const level = lines[i + 1].trim().startsWith('=') ? 1 : 2;
      const rawTitle = line.trim();
      const id = `md-h-${ctx.headings.length}`;
      ctx.headings.push({
        id,
        level,
        title: stripInlineMarkdown(rawTitle) || `Bölüm ${ctx.headings.length + 1}`,
      });
      out.push(`<h${level} id="${id}">${renderInline(rawTitle, ctx.baseDir)}</h${level}>`);
      i += 2;
      continue;
    }

    // Paragraph
    const paraParts = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur.trim()) break;
      if (
        /^ {0,3}(?:`{3,}|~{3,})/.test(cur) ||
        /^ {0,3}#{1,6}\s+/.test(cur) ||
        /^ {0,3}>\s?/.test(cur) ||
        /^(\s*)([-*+]|\d+[.)])\s+/.test(cur) ||
        (paraParts.length > 0 && /^ {0,3}(?:-\s*){3,}$|^ {0,3}(?:\*\s*){3,}$|^ {0,3}(?:_\s*){3,}$/.test(cur)) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      if (paraParts.length > 0 && /^ {0,3}(?:=+|-+)\s*$/.test(cur)) {
        // Previous paragraph lines actually form a Setext heading
        const level = cur.trim().startsWith('=') ? 1 : 2;
        const rawTitle = paraParts.map((p) => p.text).join(' ').trim();
        const id = `md-h-${ctx.headings.length}`;
        ctx.headings.push({
          id,
          level,
          title: stripInlineMarkdown(rawTitle) || `Bölüm ${ctx.headings.length + 1}`,
        });
        out.push(`<h${level} id="${id}">${renderInline(rawTitle, ctx.baseDir)}</h${level}>`);
        paraParts.length = 0;
        i++;
        break;
      }
      const hardBreak = /  $|\\$/.test(cur);
      const cleanLine = cur.replace(/\\$/, '').trim();
      paraParts.push({ text: cleanLine, hardBreak });
      i++;
    }

    if (paraParts.length > 0) {
      let pXml = '';
      for (let k = 0; k < paraParts.length; k++) {
        pXml += renderInline(paraParts[k].text, ctx.baseDir);
        if (k + 1 < paraParts.length) {
          pXml += paraParts[k].hardBreak ? '<br />' : ' ';
        }
      }
      out.push(`<p>${pXml}</p>`);
    }
  }

  return out.join('\n');
}

function consumeList(lines, startIdx, ctx) {
  const firstMatch = lines[startIdx].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
  const baseIndent = firstMatch[1].replace(/\t/g, '  ').length;
  const isOrdered = /^\d/.test(firstMatch[2]);
  const tag = isOrdered ? 'ol' : 'ul';
  const items = [];
  let i = startIdx;

  while (i < lines.length) {
    if (!lines[i].trim()) {
      // Allow a single blank line inside a loose list if next line continues the list at >= baseIndent
      if (i + 1 < lines.length) {
        const peek = lines[i + 1].match(/^(\s*)([-*+]|\d+[.)])\s+/);
        if (peek && peek[1].replace(/\t/g, '  ').length >= baseIndent) {
          i++;
          continue;
        }
      }
      break;
    }

    const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (!m) break;
    const indent = m[1].replace(/\t/g, '  ').length;
    if (indent < baseIndent) break;

    if (indent > baseIndent) {
      const sub = consumeList(lines, i, ctx);
      if (items.length > 0) {
        items[items.length - 1].subXml += `\n${sub.xml}`;
      } else {
        items.push({ content: '', subXml: sub.xml });
      }
      i = sub.nextIndex;
      continue;
    }

    // Same level list item
    let itemText = m[3];
    let prefixXml = '';
    const taskMatch = itemText.match(/^\[([ xX])\]\s+(.*)$/);
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === 'x';
      prefixXml = `<span class="task-box">${checked ? '☑' : '☐'}</span> `;
      itemText = taskMatch[2];
    }

    const contParts = [itemText];
    i++;
    // Continuation lines indented under this bullet (not starting a new bullet/block)
    while (i < lines.length && lines[i].trim()) {
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i])) break;
      if (/^ {0,3}(?:`{3,}|~{3,}|#{1,6}\s+|>\s?)/.test(lines[i])) break;
      const lineIndent = lines[i].match(/^(\s*)/)[1].replace(/\t/g, '  ').length;
      if (lineIndent <= baseIndent) break;
      contParts.push(lines[i].trim());
      i++;
    }

    items.push({
      content: `${prefixXml}${renderInline(contParts.join(' '), ctx.baseDir)}`,
      subXml: '',
    });
  }

  const liXml = items
    .map((it) => `<li>${it.content}${it.subXml}</li>`)
    .join('\n');
  return { xml: `<${tag}>\n${liXml}\n</${tag}>`, nextIndex: i };
}

function compileMarkdownToXhtml(markdownText, baseDir = null, fontFamilyOverride = '') {
  const { body, meta } = parseFrontmatter(sanitizeXmlChars(markdownText));
  const ctx = { headings: [], baseDir };
  const bodyFontCss = fontFamilyOverride
    ? (/mono|consolas|courier/i.test(fontFamilyOverride)
        ? 'monospace'
        : /sans|segoe|verdana|calibri|trebuchet|tahoma|arial/i.test(fontFamilyOverride)
          ? 'sans-serif'
          : 'Georgia, serif')
    : 'Georgia, serif';

  let fmXml = '';
  if (meta && (meta.title || meta.author || meta.date)) {
    const parts = [];
    if (meta.title) {
      const id = 'md-h-fm';
      ctx.headings.push({ id, level: 1, title: meta.title });
      parts.push(`<h1 id="${id}" class="fm-title">${escapeXml(meta.title)}</h1>`);
    }
    const sub = [meta.author, meta.date].filter(Boolean).map(escapeXml).join(' · ');
    if (sub) parts.push(`<p class="fm-meta">${sub}</p>`);
    fmXml = `<div class="fm-header">${parts.join('')}</div>\n`;
  }

  const bodyXml = compileBlocks(body.split('\n'), ctx);

  const xhtml = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="tr">
<head>
<title>CemRead Markdown</title>
<style>
  body {
    font-family: ${bodyFontCss};
    color: #1F2328;
    line-height: 1.62;
    margin: 26pt 32pt;
  }
  h1, h2, h3, h4, h5, h6 {
    font-family: sans-serif;
    color: #15181C;
    line-height: 1.28;
    margin-top: 15pt;
    margin-bottom: 6pt;
  }
  h1 {
    font-size: 18.5pt;
    border-bottom: 1pt solid #D5CCB8;
    padding-bottom: 4pt;
  }
  h2 {
    font-size: 14.5pt;
    border-bottom: 0.5pt solid #E3DCCB;
    padding-bottom: 3pt;
  }
  h3 { font-size: 12.2pt; }
  h4, h5, h6 { font-size: 11pt; }
  p {
    margin-top: 0;
    margin-bottom: 8.5pt;
  }
  ul, ol {
    margin-top: 2pt;
    margin-bottom: 9pt;
    padding-left: 18pt;
  }
  li {
    margin-bottom: 3.5pt;
  }
  blockquote {
    margin: 8pt 0 10pt 0;
    padding: 6pt 10pt;
    border-left: 3pt solid #B07D3A;
    background-color: #F6F2E9;
    color: #3C3830;
  }
  .alert-title {
    margin-bottom: 3pt;
    color: #8A5A19;
    font-family: sans-serif;
    font-size: 9.8pt;
  }
  code {
    font-family: monospace;
    font-size: 9.4pt;
    background-color: #EFEAE0;
    padding: 1pt 3pt;
  }
  .code-block {
    margin: 8pt 0 10pt 0;
    background-color: #F2EDE2;
    border: 0.6pt solid #DDD4C2;
    padding: 7pt 9pt;
  }
  .code-lang {
    font-family: sans-serif;
    font-size: 8pt;
    color: #7A705E;
    margin-bottom: 3pt;
    text-transform: uppercase;
  }
  pre {
    font-family: monospace;
    font-size: 9.1pt;
    line-height: 1.42;
    margin: 0;
    white-space: pre-wrap;
  }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 9pt 0 11pt 0;
    font-size: 9.8pt;
  }
  th {
    background-color: #EDE6D6;
    font-family: sans-serif;
    font-weight: bold;
    border: 0.6pt solid #CBBFA8;
    padding: 4.5pt 6pt;
  }
  td {
    border: 0.6pt solid #D8CEBA;
    padding: 4pt 6pt;
  }
  hr {
    border: none;
    border-top: 1pt solid #D5CCB8;
    margin: 12pt 0;
  }
  .md-link {
    color: #1D5D9B;
    text-decoration: underline;
  }
  .md-del {
    text-decoration: line-through;
    color: #6B7280;
  }
  .md-mark {
    background-color: #FFE58F;
    padding: 0 2pt;
  }
  .img-alt {
    font-family: sans-serif;
    font-size: 9pt;
    color: #6E6556;
    font-style: italic;
  }
  .fm-header {
    margin-bottom: 12pt;
    padding-bottom: 6pt;
    border-bottom: 1pt solid #D5CCB8;
  }
  .fm-title {
    border-bottom: none;
    margin-top: 0;
    margin-bottom: 2pt;
  }
  .fm-meta {
    font-family: sans-serif;
    font-size: 9.5pt;
    color: #6E6556;
    margin-bottom: 0;
  }
</style>
</head>
<body>
${fmXml}${bodyXml || '<p>&#160;</p>'}
</body>
</html>`;

  return { xhtml, headings: ctx.headings };
}

function buildHeadingOutline(headings, doc) {
  if (!headings.length) return [];
  const root = [];
  const stack = []; // { level, node }

  for (const h of headings) {
    let pageIndex = 0;
    try {
      const resolved = doc.resolveLink(`#${h.id}`);
      if (typeof resolved === 'number' && resolved >= 0) {
        pageIndex = resolved;
      } else if (resolved && typeof resolved.page === 'number' && resolved.page >= 0) {
        pageIndex = resolved.page;
      }
    } catch {
      pageIndex = 0;
    }

    const node = {
      title: h.title,
      pageIndex,
      items: [],
    };

    while (stack.length > 0 && stack[stack.length - 1].level >= h.level) {
      stack.pop();
    }

    if (stack.length === 0) {
      root.push(node);
    } else {
      stack[stack.length - 1].node.items.push(node);
    }
    stack.push({ level: h.level, node });
  }

  return root;
}

/**
 * Loads a Markdown (`.md` / `.markdown`) file, extracts any previously embedded CemRead annotations,
 * compiles GFM Markdown to strict XHTML, and lays it out via MuPDF into crisp paginated PDF bytes
 * with selectable Turkish UTF-8 text and a hierarchical Table of Contents (`outline`).
 */
export function loadMarkdownAndAnnotations(rawBytes, baseDir = null, layoutOverride = null) {
  const { markdownBody, storedMeta } = extractMarkdownAndMeta(rawBytes);

  const layout = {
    width: Number(storedMeta?.layout?.width) || DEFAULT_LAYOUT.width,
    height: Number(storedMeta?.layout?.height) || DEFAULT_LAYOUT.height,
    fontSize: Number(storedMeta?.layout?.fontSize) || DEFAULT_LAYOUT.fontSize,
  };

  const scale = Math.max(0.7, Math.min(1.6, Number(layoutOverride?.fontScale) || 1));
  const effectiveFontSize = +(layout.fontSize * scale).toFixed(2);

  const { xhtml, headings } = compileMarkdownToXhtml(
    markdownBody,
    baseDir,
    String(layoutOverride?.fontFamily || ''),
  );
  const doc = mupdf.Document.openDocument(Buffer.from(xhtml, 'utf8'), 'application/xhtml+xml');
  doc.layout(layout.width, layout.height, effectiveFontSize);

  const pageCount = Math.max(1, doc.countPages());
  const outline = buildHeadingOutline(headings, doc);

  const outBuf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(outBuf, 'pdf', 'compress');
  for (let i = 0; i < doc.countPages(); i++) {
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
 * Embeds CemRead annotations directly inside the `.md` file as a standard hidden HTML comment block
 * at the bottom (`<!-- cemread-annotations ... -->`), keeping zero external sidecar files while
 * leaving the Markdown completely clean in GitHub, Obsidian, VS Code, and other Markdown viewers.
 */
export function embedAnnotationsIntoMarkdown(originalMdBytes, annotations, layout = DEFAULT_LAYOUT) {
  const buf = Buffer.isBuffer(originalMdBytes) ? originalMdBytes : Buffer.from(originalMdBytes);
  const rawStr = buf.toString('utf8');
  const hasBom = rawStr.charCodeAt(0) === 0xfeff;
  const eol = rawStr.includes('\r\n') ? '\r\n' : '\n';

  const { markdownBody } = extractMarkdownAndMeta(buf);
  const cleanBody = markdownBody.replace(/\s+$/, '');
  const list = Array.isArray(annotations) ? annotations : [];

  if (list.length === 0) {
    return Buffer.from(`${hasBom ? '\uFEFF' : ''}${cleanBody}${eol}`, 'utf8');
  }

  const payload = {
    app: 'CemRead',
    version: 1,
    savedAt: new Date().toISOString(),
    layout: {
      width: Number(layout?.width) || DEFAULT_LAYOUT.width,
      height: Number(layout?.height) || DEFAULT_LAYOUT.height,
      fontSize: Number(layout?.fontSize) || DEFAULT_LAYOUT.fontSize,
    },
    annotations: list,
  };

  // Escape `-->` inside JSON string values so no user note can prematurely close the HTML comment
  const safeJson = JSON.stringify(payload, null, 2).replace(/-->/g, '--\\u003e');
  const finalStr = `${hasBom ? '\uFEFF' : ''}${cleanBody}${eol}${eol}<!-- cemread-annotations${eol}${safeJson}${eol}-->${eol}`;
  return Buffer.from(finalStr, 'utf8');
}

/**
 * Exports an annotated Markdown document as a standard ISO PDF with all highlights, underlines, and notes embedded.
 */
export function exportMarkdownAsAnnotatedPdf(renderedPdfBytes, annotations, defaultAuthor = 'Okuyucu') {
  return embedAnnotationsIntoPdf(renderedPdfBytes, annotations, defaultAuthor);
}
