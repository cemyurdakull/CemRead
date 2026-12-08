import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure-Node PNG & multi-size Windows ICO generator for KenarPDF
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectDist(x, y, rx, ry, rw, rh, rad) {
  const cx = rx + rw / 2;
  const cy = ry + rh / 2;
  const dx = Math.abs(x - cx) - (rw / 2 - rad);
  const dy = Math.abs(y - cy) - (rh / 2 - rad);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - rad;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, a);
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const s = size / 256;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x / s;
      const py = y / s;
      const idx = (y * size + x) * 4;

      // Deep warm slate rounded squircle background
      const bgD = roundedRectDist(px, py, 10, 10, 236, 236, 52);
      if (bgD < 1.2) {
        const alpha = Math.max(0, Math.min(1, 0.5 - bgD));
        const grad = py / 256;
        const r = Math.round(38 + grad * 14);
        const g = Math.round(45 + grad * 12);
        const b = Math.round(58 + grad * 14);
        blendPixel(buf, idx, r, g, b, alpha);
      }

      // Warm cream PDF page on left-center
      const pageD = roundedRectDist(px, py, 38, 34, 132, 188, 16);
      if (pageD < 1.2) {
        const alpha = Math.max(0, Math.min(1, 0.5 - pageD));
        blendPixel(buf, idx, 248, 242, 228, alpha);
      }

      // Yellow highlight band on page
      const hlD = roundedRectDist(px, py, 54, 72, 92, 22, 5);
      if (hlD < 1) {
        blendPixel(buf, idx, 255, 213, 79, Math.max(0, Math.min(1, 0.5 - hlD)) * 0.85);
      }

      // Text lines on page
      const lines = [
        [56, 79, 86, 8],
        [56, 110, 96, 8],
        [56, 136, 78, 8],
        [56, 166, 92, 8],
      ];
      for (const [lx, ly, lw, lh] of lines) {
        const ld = roundedRectDist(px, py, lx, ly, lw, lh, 4);
        if (ld < 1) {
          blendPixel(buf, idx, 68, 72, 82, Math.max(0, Math.min(1, 0.5 - ld)) * 0.88);
        }
      }

      // Vibrant coral-red underline under line 2
      const ulD = roundedRectDist(px, py, 56, 122, 96, 6, 3);
      if (ulD < 1) {
        blendPixel(buf, idx, 229, 57, 53, Math.max(0, Math.min(1, 0.5 - ulD)));
      }

      // Calm blue underline under line 4
      const ul2D = roundedRectDist(px, py, 56, 178, 66, 6, 3);
      if (ul2D < 1) {
        blendPixel(buf, idx, 30, 136, 229, Math.max(0, Math.min(1, 0.5 - ul2D)));
      }

      // Leader connector from page highlight to margin note bubble
      const connD = roundedRectDist(px, py, 148, 81, 30, 4, 2);
      if (connD < 1) {
        blendPixel(buf, idx, 255, 179, 0, Math.max(0, Math.min(1, 0.5 - connD)));
      }

      // Floating margin note bubble on right side (signature KenarPDF feature)
      const shadowD = roundedRectDist(px, py, 148, 62, 74, 88, 16);
      if (shadowD < 6) {
        const sa = Math.max(0, Math.min(1, (6 - shadowD) / 10)) * 0.28;
        blendPixel(buf, idx, 10, 12, 18, sa);
      }

      const bubbleD = roundedRectDist(px, py, 146, 56, 74, 86, 16);
      if (bubbleD < 1.2) {
        const alpha = Math.max(0, Math.min(1, 0.5 - bubbleD));
        blendPixel(buf, idx, 255, 243, 196, alpha);
      }
      // Accent top bar on bubble
      const barD = roundedRectDist(px, py, 146, 56, 74, 18, 10);
      if (barD < 1 && bubbleD < 0.5) {
        blendPixel(buf, idx, 255, 179, 0, Math.max(0, Math.min(1, 0.5 - barD)));
      }

      // Tiny lines inside note bubble
      const noteLines = [
        [158, 86, 48, 6],
        [158, 102, 42, 6],
        [158, 118, 34, 6],
      ];
      for (const [nx, ny, nw, nh] of noteLines) {
        const nd = roundedRectDist(px, py, nx, ny, nw, nh, 3);
        if (nd < 1) {
          blendPixel(buf, idx, 95, 76, 36, Math.max(0, Math.min(1, 0.5 - nd)) * 0.82);
        }
      }
    }
  }
  return encodePNG(size, size, buf);
}

function createICO(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, png } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.png)]);
}

const assetsDir = path.resolve(process.cwd(), 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

const sizes = [16, 32, 48, 64, 128, 256];
const rendered = sizes.map((size) => ({ size, png: renderIcon(size) }));
fs.writeFileSync(path.join(assetsDir, 'icon.png'), rendered.find((r) => r.size === 256).png);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), createICO(rendered));
console.log('Generated assets/icon.png and assets/icon.ico');
