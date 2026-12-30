import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const svg = `<svg viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="si-brand-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#247D5F" />
      <stop offset="55%" stop-color="#1A5F48" />
      <stop offset="100%" stop-color="#114231" />
    </linearGradient>
    <linearGradient id="si-brand-rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.26" />
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.04" />
    </linearGradient>
    <linearGradient id="si-brand-loupe" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#A7F3D0" />
      <stop offset="100%" stop-color="#5EEAD4" />
    </linearGradient>
    <mask id="si-brand-cutout">
      <rect width="256" height="256" fill="#FFFFFF" />
      <circle cx="174" cy="170" r="46" fill="#000000" />
      <line x1="198" y1="194" x2="220" y2="216" stroke="#000000" stroke-width="32" stroke-linecap="round" />
    </mask>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="54" fill="url(#si-brand-bg)" />
  <rect x="10" y="10" width="236" height="236" rx="52" fill="none" stroke="url(#si-brand-rim)" stroke-width="4" />
  <g mask="url(#si-brand-cutout)">
    <ellipse cx="116" cy="72" rx="64" ry="23" fill="#FFFFFF" />
    <path d="M52 93 C52 106, 180 106, 180 93 L180 124 C180 138, 52 138, 52 124 Z" fill="#FFFFFF" fill-opacity="0.95" />
    <path d="M52 143 C52 156, 180 156, 180 143 L180 175 C180 189, 52 189, 52 175 Z" fill="#FFFFFF" fill-opacity="0.86" />
    <circle cx="76" cy="113" r="5.5" fill="#185B44" />
    <circle cx="76" cy="163" r="5.5" fill="#185B44" />
  </g>
  <circle cx="174" cy="170" r="27" fill="#134836" stroke="url(#si-brand-loupe)" stroke-width="15" />
  <line x1="194" y1="190" x2="214" y2="210" stroke="url(#si-brand-loupe)" stroke-width="16" stroke-linecap="round" />
  <circle cx="174" cy="170" r="8" fill="#FFFFFF" />
</svg>`;

function dib(size, rgba) {
  // ICO DIBs store bottom-up BGRA followed by a DWORD-aligned 1-bit AND mask.
  const stride = Math.ceil(size / 32) * 4;
  const mask = 40 + size * size * 4;
  const bytes = Buffer.alloc(mask + stride * size);
  bytes.writeUInt32LE(40, 0);
  bytes.writeInt32LE(size, 4);
  bytes.writeInt32LE(size * 2, 8);
  bytes.writeUInt16LE(1, 12);
  bytes.writeUInt16LE(32, 14);
  bytes.writeUInt32LE(size * size * 4, 20);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = ((size - y - 1) * size + x) * 4;
      const dst = 40 + (y * size + x) * 4;
      bytes[dst] = rgba[src + 2];
      bytes[dst + 1] = rgba[src + 1];
      bytes[dst + 2] = rgba[src];
      bytes[dst + 3] = rgba[src + 3];
      if (!rgba[src + 3]) bytes[mask + stride * y + (x >> 3)] |= 0x80 >> (x % 8);
    }
  }
  return bytes;
}

function ico(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach(({ size, bytes }, index) => {
    const entry = 6 + 16 * index;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(bytes.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += bytes.length;
  });
  return Buffer.concat([header, ...frames.map(({ bytes }) => bytes)]);
}

const output = new URL("../build/", import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true }).catch(() =>
  chromium.launch({ channel: "msedge", headless: true }));
try {
  const page = await browser.newPage();
  const frames = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const pixels = await page.evaluate(async ({ svg, size }) => {
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, size, size);
      return size >= 256 ? canvas.toDataURL("image/png").split(",")[1]
        : Array.from(context.getImageData(0, 0, size, size).data);
    }, { svg, size });
    const bytes = size >= 256 ? Buffer.from(pixels, "base64") : dib(size, pixels);
    if (size === 512) await writeFile(new URL("icon.png", output), bytes);
    else frames.push({ size, bytes });
  }
  await writeFile(new URL("icon.ico", output), ico(frames));
} finally {
  await browser.close();
}
