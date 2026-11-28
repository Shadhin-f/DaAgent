// Procedural tray/app icon (glowing hex ring) encoded as PNG — no binary assets needed.
const zlib = require('zlib');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function makeIcon(size = 32, color = [0, 229, 255], accent = [255, 43, 214]) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const c = size / 2, R = size * 0.42, r = size * 0.17;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - c, dy = y + 0.5 - c;
      // hexagon distance
      const ax = Math.abs(dx), ay = Math.abs(dy);
      const hexD = Math.max(ax * 0.866 + ay * 0.5, ay);
      const ring = Math.abs(hexD - R * 0.92);
      const d = Math.hypot(dx, dy);
      let a = 0, col = color;
      if (ring < size * 0.07) a = 1 - ring / (size * 0.07);
      else if (ring < size * 0.16) a = 0.35 * (1 - (ring - size * 0.07) / (size * 0.09));
      if (d < r) { a = Math.max(a, 1 - (d / r) * 0.4); col = d < r * 0.45 ? [255, 255, 255] : color; }
      if (dx > 0 && dy < 0 && ring < size * 0.07) col = accent.map((v, i) => Math.round(v * 0.6 + color[i] * 0.4));
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = col[0]; raw[o + 1] = col[1]; raw[o + 2] = col[2]; raw[o + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { makeIcon };
