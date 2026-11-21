// Builds the app into stage/ (bundled page + worker, ONNX Runtime's wasm files, main process), and with
// `--package win32` makes dist/Pingo-Meeting-Notes-win32-x64.zip: unzip on Windows and run the .exe, nothing to install.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.join(ROOT, 'stage');
const R = path.join(STAGE, 'renderer');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const platform = process.argv.includes('--package') ? process.argv[process.argv.indexOf('--package') + 1] : null;

fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(path.join(R, 'ort'), { recursive: true });
await build({
  entryPoints: { app: path.join(ROOT, 'src/app.js'), 'whisper-worker': path.join(ROOT, 'src/whisper-worker.js') },
  outdir: R, bundle: true, format: 'esm', platform: 'browser', target: 'chrome130', minify: true, legalComments: 'none',
  logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' },
});
for (const f of ['index.html', 'style.css', 'capture-worklet.js']) fs.copyFileSync(path.join(ROOT, 'src', f), path.join(R, f));
const ortDir = path.join(ROOT, 'node_modules/onnxruntime-web/dist');
for (const f of fs.readdirSync(ortDir)) if (/^ort-wasm-simd-threaded(\.(jsep|asyncify|jspi))?\.(wasm|mjs)$/.test(f)) fs.copyFileSync(path.join(ortDir, f), path.join(R, 'ort', f));
for (const f of ['main.js', 'preload.js', 'pingo-api.js', 'models.js']) fs.copyFileSync(path.join(ROOT, f), path.join(STAGE, f));
fs.writeFileSync(path.join(STAGE, 'package.json'), JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description, main: 'main.js', license: pkg.license }, null, 1));
console.log('staged', STAGE);

if (platform) {
  const { packager } = await import('@electron/packager');
  const out = path.join(ROOT, 'dist');
  fs.rmSync(out, { recursive: true, force: true });
  const [dir] = await packager({
    dir: STAGE, out, platform, arch: 'x64', name: 'Pingo Meeting Notes', executableName: 'Pingo Meeting Notes', overwrite: true, asar: true,
    electronVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/electron/package.json'), 'utf8')).version,
    appCopyright: 'Pingo', win32metadata: { CompanyName: 'Pingo', ProductName: pkg.productName, FileDescription: pkg.productName },
  });
  const zip = path.join(out, `Pingo-Meeting-Notes-${platform}-x64.zip`);
  execFileSync('python3', ['-c', `import shutil,sys; shutil.make_archive(sys.argv[1][:-4], 'zip', sys.argv[2], '.')`, zip, dir]);
  console.log('packaged', zip, `${Math.round(fs.statSync(zip).size / 1e6)} MB`);
}
