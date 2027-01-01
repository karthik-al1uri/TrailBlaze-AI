// Regenerates the app icons in public/ from src/app/icon.svg. Uses sharp, which ships with Next.js.
// Run from frontend/nextjs-app:  node scripts/build-icons.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public");
const source = fs.readFileSync(path.join(root, "src/app/icon.svg"));
const GREEN = "#2d6a4f";
fs.mkdirSync(out, { recursive: true });

// Rounded icon straight from the SVG (favicon, "any" purpose icons).
const rounded = (size) => sharp(source, { density: 384 }).resize(size, size).png().toBuffer();

// Full-bleed icon: the platform applies its own mask (maskable icons and the iOS touch icon), so the
// background fills the square and the mountain stays inside the central safe zone (about 60%).
const fullBleed = async (size, scale = 0.62) => {
  const inner = Math.round(size * scale);
  const mountain = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M8 50 26 20l9 14 6-9 15 25z" fill="#ffffff"/></svg>`,
  );
  return sharp({ create: { width: size, height: size, channels: 4, background: GREEN } })
    .composite([
      {
        input: await sharp(mountain, { density: 384 }).resize(inner, inner).png().toBuffer(),
        left: Math.round((size - inner) / 2),
        top: Math.round((size - inner) / 2),
      },
    ])
    .png()
    .toBuffer();
};

// A .ico can hold PNG images: header, one directory entry per image, then the image data.
function ico(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const dir = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e[0] = size;
    e[1] = size;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...images.map((i) => i.data)]);
}

const write = (name, data) => fs.writeFileSync(path.join(out, name), data);
write("icon-192.png", await rounded(192));
write("icon-512.png", await rounded(512));
write("icon-maskable-512.png", await fullBleed(512));
write("apple-touch-icon.png", await fullBleed(180, 0.7)); // iOS rounds the corners itself
write("favicon.ico", ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await rounded(size) })))));
console.log("icons written to public/");
