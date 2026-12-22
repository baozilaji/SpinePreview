/**
 * 生成示例 Spine 资源（PNG 图集 + .atlas + .json），无需第三方依赖
 * 运行：node example/generate.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const outDir = __dirname;
const W = 256, H = 64, CELL = 64;

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function writePng(file, width, height, pixels) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(file, png);
}

const pixels = Buffer.alloc(W * H * 4, 0);
function setPixel(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  pixels[i] = r; pixels[i + 1] = g; pixels[i + 2] = b; pixels[i + 3] = a;
}

/** 在指定 cell 内绘制圆角矩形或圆形 */
function drawCell(cellIndex, shape, color) {
  const x0 = cellIndex * CELL;
  const y0 = 0;
  const [r, g, b] = color;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      let inside = false;
      if (shape === 'circle') {
        const dx = x - CELL / 2 + 0.5, dy = y - CELL / 2 + 0.5;
        inside = dx * dx + dy * dy <= (CELL / 2 - 2) ** 2;
      } else if (shape === 'roundrect') {
        const rad = 14, l = 4, t = 4, rr = CELL - 4, bb = CELL - 4;
        if (x >= l + rad && x <= rr - rad && y >= t && y <= bb) inside = true;
        else if (y >= t + rad && y <= bb - rad && x >= l && x <= rr) inside = true;
        else {
          const corners = [[l + rad, t + rad], [rr - rad, t + rad], [l + rad, bb - rad], [rr - rad, bb - rad]];
          inside = corners.some(([cx, cy]) => (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad && x >= l && x <= rr && y >= t && y <= bb);
        }
      } else {
        inside = x >= 4 && x < CELL - 4 && y >= 4 && y < CELL - 4;
      }
      if (inside) {
        // 简单高光：左上更亮
        const shade = Math.max(0.78, 1.12 - (x + y) / (CELL * 3.2));
        setPixel(x0 + x, y0 + y, Math.min(255, Math.round(r * shade)), Math.min(255, Math.round(g * shade)), Math.min(255, Math.round(b * shade)), 255);
      }
    }
  }
}

drawCell(0, 'roundrect', [86, 156, 240]); // body
drawCell(1, 'circle', [255, 214, 165]);    // head
drawCell(2, 'roundrect', [245, 146, 86]);  // limb
drawCell(3, 'circle', [48, 56, 78]);       // eye

writePng(path.join(outDir, 'example.png'), W, H, pixels);

const atlasRegions = ['body', 'head', 'limb', 'eye'];
const atlasLines = [
  'example.png',
  'size: 256, 64',
  'format: RGBA8888',
  'filter: Linear, Linear',
  'repeat: none',
];
for (let i = 0; i < atlasRegions.length; i++) {
  atlasLines.push(
    atlasRegions[i],
    '  rotate: false',
    `  xy: ${i * CELL}, 0`,
    '  size: 64, 64',
    '  orig: 64, 64',
    '  offset: 0, 0',
    '  index: -1'
  );
}
fs.writeFileSync(path.join(outDir, 'example.atlas'), atlasLines.join('\n') + '\n');

const region = (filename, scale = 1) => ({
  x: 0, y: 0, rotation: 0, scaleX: scale, scaleY: scale,
  width: 64, height: 64, filename,
});

const skeleton = {
  skeleton: { spine: '4.1.23', x: 0, y: 0, width: 160, height: 240, images: './' },
  bones: [
    { name: 'root' },
    { name: 'hip', parent: 'root', x: 0, y: 40 },
    { name: 'torso', parent: 'hip', x: 0, y: 15 },
    { name: 'head', parent: 'torso', x: 0, y: 72 },
    { name: 'armL', parent: 'torso', x: -38, y: 48, rotation: 25 },
    { name: 'armR', parent: 'torso', x: 38, y: 48, rotation: -25 },
    { name: 'legL', parent: 'hip', x: -18, y: -25, rotation: -8 },
    { name: 'legR', parent: 'hip', x: 18, y: -25, rotation: 8 },
  ],
  slots: [
    { name: 'legL', bone: 'legL', attachment: 'legL' },
    { name: 'legR', bone: 'legR', attachment: 'legR' },
    { name: 'armL', bone: 'armL', attachment: 'armL' },
    { name: 'armR', bone: 'armR', attachment: 'armR' },
    { name: 'body', bone: 'torso', attachment: 'body' },
    { name: 'head', bone: 'head', attachment: 'head' },
    { name: 'eyeL', bone: 'head', attachment: 'eyeL' },
    { name: 'eyeR', bone: 'head', attachment: 'eyeR' },
  ],
  skins: [
    {
      name: 'default',
      slots: {
        legL: { legL: region('limb', 0.52) },
        legR: { legR: region('limb', 0.52) },
        armL: { armL: region('limb', 0.46) },
        armR: { armR: region('limb', 0.46) },
        body: { body: region('body', 1.15) },
        head: { head: region('head', 1.0) },
        eyeL: { eyeL: { ...region('eye', 0.14), x: -12, y: 6 } },
        eyeR: { eyeR: { ...region('eye', 0.14), x: 12, y: 6 } },
      },
    },
    {
      name: 'blue',
      slots: {
        body: { body: region('body', 1.25) },
        armL: { armL: region('limb', 0.6) },
      },
    },
  ],
  animations: {
    idle: {
      bones: {
        // Spine 4.x 曲线控制点为绝对坐标：[控制时间(秒), 控制值, 控制时间(秒), 控制值]
        torso: { rotate: [
          { time: 0, value: 0, curve: [0.25, 0, 0.35, 3] },
          { time: 0.6, value: 3, curve: [0.85, 3, 0.95, 0] },
          { time: 1.2, value: 0 },
        ] },
        head: { rotate: [
          { time: 0, value: 0 },
          { time: 0.6, value: -5 },
          { time: 1.2, value: 0 },
        ] },
        armL: { rotate: [
          { time: 0, value: 25 },
          { time: 0.6, value: 38 },
          { time: 1.2, value: 25 },
        ] },
        armR: { rotate: [
          { time: 0, value: -25 },
          { time: 0.6, value: -38 },
          { time: 1.2, value: -25 },
        ] },
        legL: { rotate: [
          { time: 0, value: -8 },
          { time: 0.6, value: -2 },
          { time: 1.2, value: -8 },
        ] },
        legR: { rotate: [
          { time: 0, value: 8 },
          { time: 0.6, value: 2 },
          { time: 1.2, value: 8 },
        ] },
      },
    },
    wave: {
      bones: {
        armR: { rotate: [
          { time: 0, value: -25 },
          { time: 0.3, value: -145 },
          { time: 0.6, value: -115 },
          { time: 0.9, value: -145 },
          { time: 1.2, value: -115 },
          { time: 1.6, value: -25 },
        ] },
        torso: { translate: [
          { time: 0, x: 0, y: 0 },
          { time: 0.8, x: 0, y: 10 },
          { time: 1.6, x: 0, y: 0 },
        ] },
        head: { rotate: [
          { time: 0, value: 0 },
          { time: 0.4, value: 8 },
          { time: 0.8, value: -4 },
          { time: 1.6, value: 0 },
        ] },
      },
    },
  },
};

fs.writeFileSync(path.join(outDir, 'example.json'), JSON.stringify(skeleton, null, 2));
console.log('已生成 example.json / example.atlas / example.png');
