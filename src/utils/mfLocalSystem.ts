export interface ManifestFileEntry {
  path: string;
  size: number;
  hash: string;
  required?: boolean;
}

export interface UpdateManifest {
  version: string;
  releasedAt?: string;
  channel?: string;
  files: ManifestFileEntry[];
}

export interface ManifestDiff {
  toDownload: ManifestFileEntry[];
  unchanged: ManifestFileEntry[];
  removed: string[];
  totalDownloadBytes: number;
  totalBytes: number;
}

export interface SaveEnvelopeLike {
  schemaVersion?: number;
  version?: string;
  updatedAt?: number;
  checksum?: string;
  data?: Record<string, unknown>;
}

export function parseSemver(input: string): [number, number, number] {
  const clean = String(input || '0.0.0').trim().replace(/^v/i, '');
  const parts = clean.split('.').map((part) => {
    const num = parseInt(part.replace(/[^\d].*$/, ''), 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

export function normalizeManifestPath(rawPath: string): string {
  const clean = String(rawPath || '').trim().split('?')[0].split('#')[0];
  if (!clean || clean === '/' || clean === './' || clean === '.') return './';
  const rel = clean.replace(/^\.?\//, '').replace(/^\/+/, '');
  return './' + rel;
}

export function isPrivatePreviewHost(urlStr: string): boolean {
  try {
    const h = new URL(urlStr).hostname || '';
    return /^ais-(dev|pre)-/i.test(h) && /\.run\.app$/i.test(h);
  } catch {
    return false;
  }
}

export interface UpdateSourceConfig {
  mode?: string;
  configured?: boolean;
  url?: string;
}

export interface ResolvedUpdateSource {
  mode: 'remote' | 'same-origin';
  baseUrl: string;
  versionUrl: string;
  manifestUrl: string;
}

export function resolveUpdateSource(params: {
  savedUrl?: string;
  datasetUrl?: string;
  versionConfig?: UpdateSourceConfig | null;
  manifestUrlHint?: string;
}): ResolvedUpdateSource {
  const normalizeBase = (raw?: string): string => {
    const clean = String(raw || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/(?:version\.json|manifest-files\.json|index\.html|marvel-fighters\.html)$/i, '');
    if (!clean || !/^https?:\/\//i.test(clean)) return '';
    if (isPrivatePreviewHost(clean)) return '';
    return clean;
  };

  const fromSaved = normalizeBase(params.savedUrl);
  const fromDataset = normalizeBase(params.datasetUrl);
  const fromVersionCfg =
    params.versionConfig && params.versionConfig.configured !== false
      ? normalizeBase(params.versionConfig.url)
      : '';

  const baseUrl = fromSaved || fromDataset || fromVersionCfg;
  const manifestHint = String(params.manifestUrlHint || './manifest-files.json').trim();
  const normalizedManifestRel = normalizeManifestPath(manifestHint);

  if (baseUrl) {
    return {
      mode: 'remote',
      baseUrl,
      versionUrl: baseUrl + '/version.json',
      manifestUrl:
        /^https?:\/\//i.test(manifestHint) && !isPrivatePreviewHost(manifestHint)
          ? manifestHint
          : baseUrl + normalizedManifestRel.slice(1),
    };
  }
  return {
    mode: 'same-origin',
    baseUrl: '',
    versionUrl: './version.json',
    manifestUrl: normalizedManifestRel,
  };
}

export const DEFAULT_REMOTE_UPDATE_SOURCE = 'https://marvel-fighters.github.io/Marvel-Fighters/release';

export function canUseCacheApiForStaging(isStandalone: boolean, hasCaches: boolean): boolean {
  return !isStandalone && hasCaches;
}

export function shouldStartAutoUpdateCheck(
  isStandalone: boolean,
  source: ResolvedUpdateSource
): boolean {
  if (isStandalone && source.mode !== 'remote') return false;
  return true;
}

export function resolveRelativeAssetUrl(baseUrl: string, manifestPath: string): string {
  const norm = normalizeManifestPath(manifestPath);
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return norm;
  return norm === './' ? base + '/' : base + norm.slice(1);
}

export function shouldAcceptHtmlVersion(params: {
  networkVersion?: string | null;
  cachedVersion?: string | null;
}): boolean {
  const net = String(params.networkVersion || '').trim();
  const cache = String(params.cachedVersion || '').trim();
  if (!cache) return true;
  if (!net) return false;
  return compareSemver(net, cache) >= 0;
}

export function filterSafeRemovedPaths(
  removed: string[],
  keepPaths: string[]
): string[] {
  const keepSet = new Set(keepPaths.map((p) => normalizeManifestPath(p)));
  const out: string[] = [];
  for (const item of removed || []) {
    const norm = normalizeManifestPath(item);
    if (norm === './' || keepSet.has(norm)) continue;
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export function diffManifestFiles(
  installed: UpdateManifest | null | undefined,
  remote: UpdateManifest
): ManifestDiff {
  const installedMap = new Map<string, ManifestFileEntry>();
  if (installed && Array.isArray(installed.files)) {
    for (const file of installed.files) {
      if (file && typeof file.path === 'string') {
        installedMap.set(normalizeManifestPath(file.path), file);
      }
    }
  }

  const remotePaths = new Set<string>();
  const toDownload: ManifestFileEntry[] = [];
  const unchanged: ManifestFileEntry[] = [];
  let totalDownloadBytes = 0;
  let totalBytes = 0;

  for (const file of remote.files || []) {
    if (!file || typeof file.path !== 'string') continue;
    const normPath = normalizeManifestPath(file.path);
    remotePaths.add(normPath);
    const sz = typeof file.size === 'number' && file.size > 0 ? file.size : 0;
    totalBytes += sz;

    const prev = installedMap.get(normPath);
    if (prev && prev.hash && file.hash && prev.hash === file.hash) {
      unchanged.push(file);
    } else {
      toDownload.push(file);
      totalDownloadBytes += sz;
    }
  }

  const removed: string[] = [];
  for (const oldPath of installedMap.keys()) {
    if (!remotePaths.has(oldPath)) removed.push(oldPath);
  }

  return { toDownload, unchanged, removed, totalDownloadBytes, totalBytes };
}

export function computeDownloadPercent(doneBytesOrFiles: number, totalBytesOrFiles: number): number {
  if (!Number.isFinite(totalBytesOrFiles) || totalBytesOrFiles <= 0) return 100;
  if (!Number.isFinite(doneBytesOrFiles) || doneBytesOrFiles <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((doneBytesOrFiles / totalBytesOrFiles) * 100)));
}

export function computeChecksumDjb2(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function isValidSaveEnvelope(raw: unknown): raw is SaveEnvelopeLike {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as SaveEnvelopeLike;
  if (!obj.data || typeof obj.data !== 'object') return false;
  if (obj.checksum) {
    const expected = computeChecksumDjb2(JSON.stringify(obj.data));
    if (expected !== obj.checksum) return false;
  }
  return true;
}

export function selectBestSaveRecord(
  candidates: Array<SaveEnvelopeLike | null | undefined>
): SaveEnvelopeLike | null {
  let best: SaveEnvelopeLike | null = null;
  for (const cand of candidates) {
    if (!isValidSaveEnvelope(cand)) continue;
    if (!best) {
      best = cand;
      continue;
    }
    const tsCand = typeof cand.updatedAt === 'number' ? cand.updatedAt : 0;
    const tsBest = typeof best.updatedAt === 'number' ? best.updatedAt : 0;
    if (tsCand > tsBest) {
      best = cand;
    } else if (tsCand === tsBest && compareSemver(cand.version || '0.0.0', best.version || '0.0.0') > 0) {
      best = cand;
    }
  }
  return best;
}

export function shouldDeferUpdateApply(params: {
  inActiveMatch: boolean;
  userAuthorized: boolean;
}): boolean {
  if (params.inActiveMatch) return true;
  return !params.userAuthorized;
}

export function shouldRotateBackup(
  prev: SaveEnvelopeLike | null | undefined,
  next: SaveEnvelopeLike | null | undefined
): boolean {
  if (!isValidSaveEnvelope(prev) || !isValidSaveEnvelope(next)) return false;
  const prevChk = prev.checksum || computeChecksumDjb2(JSON.stringify(prev.data || {}));
  const nextChk = next.checksum || computeChecksumDjb2(JSON.stringify(next.data || {}));
  return prevChk !== nextChk;
}
