import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

const versionInfo = JSON.parse(fs.readFileSync(path.join(publicDir, 'version.json'), 'utf8'));

const entries = [
  { urlPath: './', filePath: path.join(rootDir, 'index.html'), required: true },
  { urlPath: './manifest.webmanifest', filePath: path.join(publicDir, 'manifest.webmanifest'), required: true },
  { urlPath: './favicon-32x32.png', filePath: path.join(publicDir, 'favicon-32x32.png'), required: true },
  { urlPath: './icon.svg', filePath: path.join(publicDir, 'icon.svg'), required: true },
  { urlPath: './apple-touch-icon.png', filePath: path.join(publicDir, 'apple-touch-icon.png'), required: true },
  { urlPath: './pwa-192x192.png', filePath: path.join(publicDir, 'pwa-192x192.png'), required: true },
  { urlPath: './pwa-512x512.png', filePath: path.join(publicDir, 'pwa-512x512.png'), required: true },
  { urlPath: './pwa-maskable-512x512.png', filePath: path.join(publicDir, 'pwa-maskable-512x512.png'), required: true },
  { urlPath: './sw.js', filePath: path.join(publicDir, 'sw.js'), required: true },
];

const files = [];
for (const entry of entries) {
  if (!fs.existsSync(entry.filePath)) continue;
  const buf = fs.readFileSync(entry.filePath);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  files.push({
    path: entry.urlPath,
    size: buf.length,
    hash,
    required: entry.required,
  });
}

const manifest = {
  version: versionInfo.version,
  channel: versionInfo.channel || 'stable',
  releasedAt: versionInfo.releasedAt || new Date().toISOString().slice(0, 10),
  totalBytes: files.reduce((acc, f) => acc + f.size, 0),
  files,
};

const outPath = path.join(publicDir, 'manifest-files.json');
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`Generated ${outPath} for v${manifest.version} (${files.length} files, ${manifest.totalBytes} bytes)`);
