import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REMOTE_UPDATE_SOURCE,
  canUseCacheApiForStaging,
  compareSemver,
  computeChecksumDjb2,
  computeDownloadPercent,
  diffManifestFiles,
  filterSafeRemovedPaths,
  isPrivatePreviewHost,
  isValidSaveEnvelope,
  normalizeManifestPath,
  parseSemver,
  resolveRelativeAssetUrl,
  resolveUpdateSource,
  selectBestSaveRecord,
  shouldAcceptHtmlVersion,
  shouldDeferUpdateApply,
  shouldRotateBackup,
  shouldStartAutoUpdateCheck,
} from './mfLocalSystem';

test('parseSemver and compareSemver handle 2-part and 3-part versions', () => {
  assert.deepEqual(parseSemver('0.24'), [0, 24, 0]);
  assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3]);
  assert.equal(compareSemver('0.24', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.10.0', '1.2.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
});

test('diffManifestFiles downloads only changed or new files', () => {
  const installed = {
    version: '1.0.0',
    files: [
      { path: '/index.html', size: 1000, hash: 'aaa' },
      { path: '/icon.svg', size: 200, hash: 'bbb' },
      { path: '/old.json', size: 50, hash: 'ccc' },
    ],
  };
  const remote = {
    version: '1.1.0',
    files: [
      { path: './index.html', size: 1200, hash: 'aaa-new' },
      { path: './icon.svg', size: 200, hash: 'bbb' },
      { path: './new-map.png', size: 500, hash: 'ddd' },
    ],
  };
  const diff = diffManifestFiles(installed, remote);
  assert.deepEqual(diff.toDownload.map((f) => f.path), ['./index.html', './new-map.png']);
  assert.deepEqual(diff.unchanged.map((f) => f.path), ['./icon.svg']);
  assert.deepEqual(diff.removed, ['./old.json']);
  assert.equal(diff.totalDownloadBytes, 1700);
  assert.equal(diff.totalBytes, 1900);
});

test('resolveUpdateSource supports remote config, blocks private preview hosts, and falls back to same-origin', () => {
  assert.equal(isPrivatePreviewHost('https://ais-dev-abc123.us-east1.run.app/foo'), true);
  assert.equal(isPrivatePreviewHost('https://ais-pre-xyz.us-east1.run.app/'), true);
  assert.equal(isPrivatePreviewHost('https://example.github.io/marvel-fighters/'), false);

  const localFallback = resolveUpdateSource({
    savedUrl: 'https://ais-dev-private.run.app/marvel',
    versionConfig: { mode: 'same-origin', configured: false, url: 'https://example.github.io/ignored' },
  });
  assert.equal(localFallback.mode, 'same-origin');
  assert.equal(localFallback.versionUrl, './version.json');
  assert.equal(localFallback.manifestUrl, './manifest-files.json');

  const remoteFromCfg = resolveUpdateSource({
    versionConfig: { mode: 'remote', configured: true, url: 'https://user.github.io/marvel-fighters/' },
  });
  assert.equal(remoteFromCfg.mode, 'remote');
  assert.equal(remoteFromCfg.baseUrl, 'https://user.github.io/marvel-fighters');
  assert.equal(remoteFromCfg.versionUrl, 'https://user.github.io/marvel-fighters/version.json');
  assert.equal(remoteFromCfg.manifestUrl, 'https://user.github.io/marvel-fighters/manifest-files.json');

  const remoteFromSaved = resolveUpdateSource({
    savedUrl: 'https://custom.example/mf/version.json',
    datasetUrl: 'https://dataset.example/mf',
    versionConfig: { mode: 'remote', configured: true, url: 'https://cfg.example/mf' },
  });
  assert.equal(remoteFromSaved.baseUrl, 'https://custom.example/mf');
});

test('normalizeManifestPath and resolveRelativeAssetUrl work on root and GitHub Pages subfolders', () => {
  assert.equal(normalizeManifestPath('/'), './');
  assert.equal(normalizeManifestPath('./'), './');
  assert.equal(normalizeManifestPath('/icon.svg?t=123'), './icon.svg');
  assert.equal(normalizeManifestPath('assets/logo.png'), './assets/logo.png');

  assert.equal(resolveRelativeAssetUrl('', '/'), './');
  assert.equal(resolveRelativeAssetUrl('', '/icon.svg'), './icon.svg');
  assert.equal(resolveRelativeAssetUrl('https://user.github.io/marvel-fighters', '/'), 'https://user.github.io/marvel-fighters/');
  assert.equal(resolveRelativeAssetUrl('https://user.github.io/marvel-fighters/', './icon.svg'), 'https://user.github.io/marvel-fighters/icon.svg');
});

test('shouldAcceptHtmlVersion rejects older server HTML when a newer version is cached', () => {
  assert.equal(shouldAcceptHtmlVersion({ networkVersion: '1.0.0', cachedVersion: '1.1.0' }), false);
  assert.equal(shouldAcceptHtmlVersion({ networkVersion: '1.1.0', cachedVersion: '1.1.0' }), true);
  assert.equal(shouldAcceptHtmlVersion({ networkVersion: '1.2.0', cachedVersion: '1.1.0' }), true);
  assert.equal(shouldAcceptHtmlVersion({ networkVersion: '', cachedVersion: '1.1.0' }), false);
  assert.equal(shouldAcceptHtmlVersion({ networkVersion: '1.0.0', cachedVersion: '' }), true);
});

test('filterSafeRemovedPaths protects root and required keepPaths', () => {
  const safe = filterSafeRemovedPaths(
    ['/', './', '/icon.svg', './old-stage.png', '/obsolete.json', './old-stage.png'],
    ['./icon.svg', './sw.js']
  );
  assert.deepEqual(safe, ['./old-stage.png', './obsolete.json']);
});

test('computeDownloadPercent bounds between 0 and 100', () => {
  assert.equal(computeDownloadPercent(0, 100), 0);
  assert.equal(computeDownloadPercent(50, 200), 25);
  assert.equal(computeDownloadPercent(150, 100), 100);
  assert.equal(computeDownloadPercent(0, 0), 100);
});

test('checksum and selectBestSaveRecord recover from corrupted primary save', () => {
  const goodData = { p1Char: 'ironman', soundVolume: 80, storyCh1Cleared: true };
  const validBackup = {
    schemaVersion: 1,
    version: '1.0.0',
    updatedAt: 1000,
    checksum: computeChecksumDjb2(JSON.stringify(goodData)),
    data: goodData,
  };
  const corruptedPrimary = {
    schemaVersion: 1,
    version: '1.0.0',
    updatedAt: 5000,
    checksum: 'deadbeef',
    data: { p1Char: 'hacked' },
  };
  assert.equal(isValidSaveEnvelope(corruptedPrimary), false);
  assert.equal(isValidSaveEnvelope(validBackup), true);
  assert.equal(selectBestSaveRecord([corruptedPrimary, validBackup]), validBackup);
});

test('shouldDeferUpdateApply never interrupts an active match', () => {
  assert.equal(shouldDeferUpdateApply({ inActiveMatch: true, userAuthorized: true }), true);
  assert.equal(shouldDeferUpdateApply({ inActiveMatch: true, userAuthorized: false }), true);
  assert.equal(shouldDeferUpdateApply({ inActiveMatch: false, userAuthorized: false }), true);
  assert.equal(shouldDeferUpdateApply({ inActiveMatch: false, userAuthorized: true }), false);
});

test('shouldRotateBackup prevents identical or corrupted saves from overwriting valid backup', () => {
  const d1 = { p1Char: 'ironman', soundVolume: 50 };
  const d2 = { p1Char: 'thor', soundVolume: 80 };
  const s1 = { version: '1.0.0', checksum: computeChecksumDjb2(JSON.stringify(d1)), data: d1 };
  const s1Dup = { version: '1.0.0', checksum: computeChecksumDjb2(JSON.stringify(d1)), data: { ...d1 } };
  const s2 = { version: '1.0.0', checksum: computeChecksumDjb2(JSON.stringify(d2)), data: d2 };
  const bad = { version: '1.0.0', checksum: 'deadbeef', data: d2 };

  assert.equal(shouldRotateBackup(s1, s1Dup), false);
  assert.equal(shouldRotateBackup(bad, s2), false);
  assert.equal(shouldRotateBackup(s1, bad), false);
  assert.equal(shouldRotateBackup(s1, s2), true);
});

test('standalone file:// mode resolves embedded GitHub Pages source, skips Cache API, and allows auto-check', () => {
  const src = resolveUpdateSource({ datasetUrl: DEFAULT_REMOTE_UPDATE_SOURCE });
  assert.equal(src.mode, 'remote');
  assert.equal(src.baseUrl, 'https://marvel-fighters.github.io/Marvel-Fighters/release');
  assert.equal(src.versionUrl, 'https://marvel-fighters.github.io/Marvel-Fighters/release/version.json');
  assert.equal(src.manifestUrl, 'https://marvel-fighters.github.io/Marvel-Fighters/release/manifest-files.json');

  assert.equal(canUseCacheApiForStaging(true, true), false);
  assert.equal(canUseCacheApiForStaging(false, true), true);
  assert.equal(canUseCacheApiForStaging(false, false), false);

  assert.equal(shouldStartAutoUpdateCheck(true, src), true);
  assert.equal(
    shouldStartAutoUpdateCheck(true, {
      mode: 'same-origin',
      baseUrl: '',
      versionUrl: './version.json',
      manifestUrl: './manifest-files.json',
    }),
    false
  );
  assert.equal(shouldStartAutoUpdateCheck(false, src), true);
});

