import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

// Regenerate after editing the SVG. Install Chromium with
// pnpm --filter @sharedmind/web exec playwright install chromium
const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { chromium } = require("@playwright/test");
const web = new URL("../apps/web/public/", import.meta.url);
const plugin = new URL("../plugin/assets/", import.meta.url);
const svg = await readFile(new URL("icon.svg", web), "utf8");

const icons = [
  { size: 512, colorScheme: "light", webName: "sharedmind.png", pluginName: "logo.png" },
  { size: 512, colorScheme: "dark", webName: "sharedmind-dark.png", pluginName: "logo-dark.png" },
  { size: 192, colorScheme: "light", webName: "icon-192.png" },
  { size: 180, colorScheme: "light", webName: "apple-touch-icon.png" },
  { size: 128, colorScheme: "light", pluginName: "icon.png" },
  { size: 128, colorScheme: "dark", pluginName: "icon-dark.png" },
];

// Each ICO directory entry references a complete PNG frame.
function encodeIco(frames) {
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  let offset = header.length;
  for (const [index, { size, png }] of frames.entries()) {
    const entry = 6 + index * 16;
    header[entry] = size;
    header[entry + 1] = size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([header, ...frames.map(({ png }) => png)]);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`);

  async function render(size, colorScheme) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: size, height: size });
    return page.screenshot({ omitBackground: true, type: "png" });
  }

  for (const { size, colorScheme, webName, pluginName } of icons) {
    const png = await render(size, colorScheme);
    if (webName) await writeFile(new URL(webName, web), png);
    if (pluginName) await writeFile(new URL(pluginName, plugin), png);
  }

  const frames = [];
  for (const size of [16, 32, 48]) {
    frames.push({ size, png: await render(size, "light") });
  }
  await writeFile(new URL("favicon.ico", web), encodeIco(frames));
} finally {
  await browser.close();
}
