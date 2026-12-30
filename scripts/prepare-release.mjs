import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const releaseDir = path.join(rootDir, 'release');

const staticFiles = [
  'manifest.webmanifest',
  'firebase-applet-config.json',
  'favicon-32x32.png',
  'icon.svg',
  'apple-touch-icon.png',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-maskable-512x512.png',
  'sw.js',
];

fs.mkdirSync(releaseDir, { recursive: true });
for (const file of staticFiles) {
  const src = path.join(publicDir, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(releaseDir, file));
  }
}
fs.writeFileSync(path.join(releaseDir, '.nojekyll'), '', 'utf8');

const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
let match;
let count = 0;
while ((match = scriptRe.exec(html)) !== null) {
  count++;
  const code = match[1].trim();
  if (!code) continue;
  new vm.Script(code, { filename: `index.html:script#${count}` });
}

fs.writeFileSync(path.join(releaseDir, 'index.html'), html, 'utf8');
fs.writeFileSync(path.join(publicDir, 'marvel-fighters.html'), html, 'utf8');

const versionJson = JSON.parse(fs.readFileSync(path.join(publicDir, 'version.json'), 'utf8'));
fs.writeFileSync(path.join(releaseDir, 'version.json'), JSON.stringify(versionJson, null, 2) + '\n', 'utf8');

const entries = [
  { urlPath: './', fileName: 'index.html', required: true },
  ...staticFiles.map((fileName) => ({ urlPath: `./${fileName}`, fileName, required: true })),
];

const files = entries
  .filter((e) => fs.existsSync(path.join(releaseDir, e.fileName)))
  .map((e) => {
    const buf = fs.readFileSync(path.join(releaseDir, e.fileName));
    return {
      path: e.urlPath,
      size: buf.length,
      hash: crypto.createHash('sha256').update(buf).digest('hex'),
      required: e.required,
    };
  });

const manifest = {
  version: versionJson.version,
  channel: versionJson.channel || 'stable',
  releasedAt: versionJson.releasedAt || new Date().toISOString().slice(0, 10),
  totalBytes: files.reduce((acc, f) => acc + f.size, 0),
  files,
};

const manifestText = JSON.stringify(manifest, null, 2) + '\n';
fs.writeFileSync(path.join(releaseDir, 'manifest-files.json'), manifestText, 'utf8');
fs.writeFileSync(path.join(publicDir, 'manifest-files.json'), manifestText, 'utf8');

console.log(`Release v${manifest.version} synced (${files.length} files, ${manifest.totalBytes} bytes, ${count} scripts checked).`);
