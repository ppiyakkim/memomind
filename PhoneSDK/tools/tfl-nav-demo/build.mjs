// Builds examples/tfl-nav as one web page without glasses: node tools/tfl-nav-demo/build.mjs
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const app = new URL('../../examples/tfl-nav/', import.meta.url);
const out = new URL('../../dist/tfl-nav-demo/index.html', import.meta.url);
const read = (file, base = app) => readFile(new URL(file, base), 'utf8');

function swap(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`Expected exactly one: ${from}`);
  return text.replace(from, () => to);
}

export async function buildDemo() {
  // The modules import only each other, by their own names, so they can share one scope.
  const script = (await Promise.all([
    read('browser-host.js', import.meta.url), ...['map.js', 'nav.js', 'hud.js', 'plugin.js'].map((file) => read(file)),
  ])).join('\n').replace(/^import [\s\S]*? from '.*?';$/gm, '').replace(/^export /gm, '');
  const style = `${await read('style.css')}#sample { width: 100%; margin: 10px 0 0; }\nh1 + .soft { margin-bottom: 14px; }\n`;
  const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

  let html = await read('index.html');
  html = swap(html, "script-src 'self'; style-src 'self'", `script-src ${hash(script)}; style-src ${hash(style)}`);
  html = swap(html, '<title>London Nav</title>', `<title>London Nav demo</title>
  <meta name="description" content="London directions as smart glasses would show them. Phone demo, no glasses needed.">`);
  html = swap(html, '<link rel="stylesheet" href="style.css">', `<style>${style}</style>`);
  html = swap(html, '<script type="module" src="plugin.js"></script>', `<script type="module">${script}</script>`);
  html = swap(html, '<h1>Where to?</h1>', `<h1>Where to?</h1>
      <p class="soft">A phone demo of directions made for smart glasses. The black screen shows what the glasses would show.</p>`);
  html = swap(html, '      <div id="results">', `      <button id="sample" type="button">Try London Eye to Tower of London</button>
      <div id="results">`);
  return swap(html, '    </footer>', `      Your start and destination go to TfL to plan the route, and the map server sees which area you load.
      Recent places and your current journey are kept only in this browser.
    </footer>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = await buildDemo();
  await mkdir(new URL('.', out), { recursive: true });
  await writeFile(out, html);
  console.log(`${fileURLToPath(out)} (${Buffer.byteLength(html)} bytes)`);
}
