import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const publicDir = path.join(rootDir, 'public');
const serveDir = fs.existsSync(path.join(distDir, 'index.html')) ? distDir : rootDir;

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

function resolveSafeFile(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  if (clean === '/' || clean === '') {
    return path.join(serveDir, 'index.html');
  }
  const rel = clean.replace(/^\/+/, '');
  const primary = path.resolve(serveDir, rel);
  if (primary.startsWith(serveDir) && fs.existsSync(primary) && fs.statSync(primary).isFile()) {
    return primary;
  }
  if (serveDir !== publicDir) {
    const fallback = path.resolve(publicDir, rel);
    if (fallback.startsWith(publicDir) && fs.existsSync(fallback) && fs.statSync(fallback).isFile()) {
      return fallback;
    }
  }
  return null;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Método no permitido');
    return;
  }

  const filePath = resolveSafeFile(req.url || '/');
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Archivo no encontrado');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isNoStore = filePath.endsWith('version.json') || filePath.endsWith('manifest-files.json') || filePath.endsWith('sw.js');
  const isHtml = ext === '.html';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isNoStore ? 'no-store' : isHtml ? 'no-cache' : 'public, max-age=3600',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`MARVEL FIGHTERS local server running at http://${HOST}:${PORT}`);
  console.log(`Serving files from: ${serveDir}`);
  console.log('Bound strictly to 127.0.0.1 (local only, not published to the internet).');
});
