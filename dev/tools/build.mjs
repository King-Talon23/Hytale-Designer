// Bundles, minifies, and content-hashes site/app + site/css into site/dist/ for Cloudflare Pages.
// Run from dev/tools: npm run build
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(here, '../../site');
const DIST = path.join(SITE, 'dist');

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 1. Terrain worker bundle, content-hashed like the rest (a fixed name was once cached for a year by /dist/*, so browsers kept an old
// worker beside a new page). The main bundle is told its name (TERRAIN_WORKER, see terrain.js)
const workerRes = await esbuild.build({
  entryPoints: [path.join(SITE, 'app/terrain-worker.js')],
  outdir: DIST,
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  entryNames: '[name]-[hash]',
  metafile: true,
});
const workerName = path.basename(Object.keys(workerRes.metafile.outputs).find(k => k.endsWith('.js')));

// 2. Main app bundle (ESM with code-splitting for lazy animate.js; ../dev/* stays external for local ?devzip)
const appRes = await esbuild.build({
  entryPoints: [path.join(SITE, 'app/main.js')],
  outdir: DIST,
  bundle: true,
  minify: true,
  splitting: true,
  format: 'esm',
  target: ['es2022'],
  entryNames: '[name]-[hash]',
  chunkNames: 'chunks/[name]-[hash]',
  external: ['../dev/*'],
  metafile: true,
  define: { TERRAIN_WORKER: JSON.stringify('./' + workerName) },
});

// 3. Tiny synchronous frame-1 shell boot script (IIFE, content-hashed)
const bootRes = await esbuild.build({
  entryPoints: [path.join(SITE, 'app/boot.js')],
  outdir: DIST,
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2022'],
  entryNames: '[name]-[hash]',
  metafile: true,
});

// 4. Minified, content-hashed CSS (external urls like ../fonts/* resolve identically from dist/ and css/)
const cssRes = await esbuild.build({
  entryPoints: [path.join(SITE, 'css/site.css')],
  outdir: DIST,
  bundle: true,
  minify: true,
  external: ['../fonts/*', '../img/*'],
  entryNames: '[name]-[hash]',
  metafile: true,
});

const outOf = (meta, ext) => {
  const key = Object.keys(meta.outputs).find(k => k.endsWith(ext) && !k.includes('/chunks/'));
  if (!key) throw new Error('Missing output for ' + ext);
  return path.relative(SITE, path.resolve(here, key)).replace(/\\/g, '/');
};

const mainKey = Object.keys(appRes.metafile.outputs).find(k => k.endsWith('.js') && !k.includes('/chunks/'));
const mainFile = path.relative(SITE, path.resolve(here, mainKey)).replace(/\\/g, '/');
const preloads = [
  mainFile,
  ...(appRes.metafile.outputs[mainKey].imports || [])
    .filter(i => i.kind === 'import-statement' && !i.external)
    .map(i => path.relative(SITE, path.resolve(here, i.path)).replace(/\\/g, '/')),
];
const bootFile = outOf(bootRes.metafile, '.js');
const cssFile = outOf(cssRes.metafile, '.css');

// Update site/index.html cleanly with hashed stylesheet, modulepreloads (1-RTT parallel fetch), main script, and frame-1 boot script
const htmlPath = path.join(SITE, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');

// Replace stylesheet link (whether pointing to css/site.css or previous dist/site-*.css)
html = html.replace(
  /<link rel="stylesheet" href="(?:css\/site\.css|dist\/site-[^"]+\.css)">/,
  `<link rel="stylesheet" href="${cssFile}">`
);

// Replace modulepreloads + main script (handle both original and previously built index.html)
const preloadTags = preloads.map(f => `<link rel="modulepreload" href="${f}">`).join('\n');
html = html.replace(
  /(?:<link rel="modulepreload" href="[^"]+">\r?\n)*<script type="module" src="(?:app\/main\.js|dist\/main-[^"]+\.js)"><\/script>/,
  `${preloadTags}\n<script type="module" src="${mainFile}"></script>`
);

// Ensure Nunito font preload is alongside Lexend preload (only add once)
if (!html.includes('nunito-sans-latin-wght-normal.woff2')) {
  html = html.replace(
    /<link rel="preload" href="fonts\/lexend-latin-wght-normal\.woff2"[^>]*>/,
    m => m + '\n<link rel="preload" href="fonts/nunito-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>'
  );
}

// Inject or update synchronous frame-1 boot script right after </main>
if (/<script src="(?:app\/boot\.js|dist\/boot-[^"]+\.js)"><\/script>/.test(html)) {
  html = html.replace(
    /<script src="(?:app\/boot\.js|dist\/boot-[^"]+\.js)"><\/script>/,
    `<script src="${bootFile}"></script>`
  );
} else {
  html = html.replace('</main>', `</main>\n<script src="${bootFile}"></script>`);
}

fs.writeFileSync(htmlPath, html);

console.log('Built site/dist:');
for (const [k, v] of Object.entries({ ...appRes.metafile.outputs, ...bootRes.metafile.outputs, ...cssRes.metafile.outputs })) {
  console.log(' ', path.relative(SITE, path.resolve(here, k)).replace(/\\/g, '/'), `${(v.bytes / 1024).toFixed(1)} KB`);
}
console.log('Updated site/index.html ->', { cssFile, mainFile, bootFile });
