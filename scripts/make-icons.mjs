// 產生 PWA 圖示：node scripts/make-icons.mjs（純 Node，無相依套件）
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = pixel(x / size, y / size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// 5x7 點陣數字「27」
const FONT = { 2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'], 7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'] };
function digitAt(u, v) {
  // 文字區塊：x 0.30~0.70，y 0.36~0.64
  const x0 = 0.29, y0 = 0.355, cw = 0.034, gap = 0.04;
  for (const [i, d] of [[0, 2], [1, 7]]) {
    const dx = x0 + i * (5 * cw + gap);
    const cx = Math.floor((u - dx) / cw), cy = Math.floor((v - y0) / cw);
    if (cx >= 0 && cx < 5 && cy >= 0 && cy < 7 && FONT[d][cy][cx] === '1') return true;
  }
  return false;
}
const BG = [11, 18, 32], GOLD = [245, 179, 1], DARK_GOLD = [180, 120, 0], INK = [40, 24, 0];
function pixel(u, v) {
  const d = Math.hypot(u - 0.5, v - 0.5);
  if (d > 0.40) return BG;
  if (d > 0.36) return DARK_GOLD;
  return digitAt(u, v) ? INK : GOLD;
}
mkdirSync('icons', { recursive: true });
for (const s of [180, 192, 512]) writeFileSync(`icons/icon-${s}.png`, png(s, pixel));
console.log('icons/icon-180.png, icon-192.png, icon-512.png 已產生');
