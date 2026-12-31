import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response, type NextFunction } from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'mf-accounts.json');

interface PlayerAccount {
  id: string;
  name: string;
  nameLower: string;
  coins: number;
  createdAt: number;
  updatedAt: number;
  lastGrantAmount?: number;
  lastGrantAt?: number;
}

interface AdminHashRecord {
  salt: string;
  hash: string;
  claimedAt: number;
}

interface StoreData {
  accounts: Record<string, PlayerAccount>;
  adminHash: AdminHashRecord | null;
}

interface AdminSession {
  token: string;
  createdAt: number;
  expiresAt: number;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const MAX_COINS = 999_999_999;
const MAX_GRANT_STEP = 100_000_000;
const RATE_WINDOW_MS = 60_000;
const MAX_LOGIN_ATTEMPTS = 10;

const adminSessions = new Map<string, AdminSession>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function loadStore(): StoreData {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      if (raw && typeof raw === 'object') {
        const accounts = raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {};
        const adminHash =
          raw.adminHash && typeof raw.adminHash.salt === 'string' && typeof raw.adminHash.hash === 'string'
            ? (raw.adminHash as AdminHashRecord)
            : null;
        return { accounts, adminHash };
      }
    }
  } catch (err) {
    console.warn('[MF Store] Could not read accounts file, starting fresh:', err);
  }
  return { accounts: {}, adminHash: null };
}

let store: StoreData = loadStore();

function saveStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STORE_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    console.warn('[MF Store] Failed to persist accounts:', err);
  }
}

function sanitizeName(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 24);
}

function clampCoins(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_COINS, n));
}

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(passcode, s, 64).toString('hex');
  return { salt: s, hash: h };
}

function verifySecretEqual(input: string, expected: string): boolean {
  const a = Buffer.from(input, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Constant-time dummy compare to avoid length-based early exit bias
    const dummy = crypto.createHash('sha256').update(a).digest();
    const dummyB = crypto.createHash('sha256').update(b).digest();
    crypto.timingSafeEqual(dummy, dummyB);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function verifyPasscodeAgainstRecord(passcode: string, rec: AdminHashRecord): boolean {
  const derived = crypto.scryptSync(passcode, rec.salt, 64);
  const stored = Buffer.from(rec.hash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function getEnvPasscode(): string {
  return String(process.env.MF_ADMIN_PASSCODE || '').trim();
}

function issueAdminSession(): AdminSession {
  const now = Date.now();
  const token = crypto.randomBytes(32).toString('base64url');
  const session: AdminSession = { token, createdAt: now, expiresAt: now + SESSION_TTL_MS };
  adminSessions.set(token, session);
  return session;
}

function getBearerToken(req: Request): string {
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return '';
}

function isTokenValid(token: string): boolean {
  if (!token) return false;
  const s = adminSessions.get(token);
  if (!s) return false;
  if (Date.now() > s.expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = getBearerToken(req);
  if (!isTokenValid(token)) {
    res.status(401).json({ ok: false, error: 'Se requiere sesión de administrador válida.' });
    return;
  }
  next();
}

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now > rec.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (rec.count >= MAX_LOGIN_ATTEMPTS) return false;
  rec.count += 1;
  return true;
}

function findAccountByName(name: string): PlayerAccount | null {
  const lower = name.toLowerCase();
  for (const acc of Object.values(store.accounts)) {
    if (acc.nameLower === lower) return acc;
  }
  return null;
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // Player accounts (name-only, no email needed, strictly unique names)
  app.post('/api/accounts/register', (req: Request, res: Response) => {
    const name = sanitizeName(req.body?.name);
    if (name.length < 2) {
      res.status(400).json({ ok: false, error: 'El nombre debe tener al menos 2 caracteres.' });
      return;
    }
    const existingId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const requestedCoins = clampCoins(req.body?.coins);
    const now = Date.now();

    let account: PlayerAccount | null = existingId && store.accounts[existingId] ? store.accounts[existingId] : null;
    if (account) {
      const clash = findAccountByName(name);
      if (clash && clash.id !== account.id) {
        res.status(409).json({ ok: false, error: 'Ese nombre ya está en uso. Elige otro nombre.' });
        return;
      }
      account.name = name;
      account.nameLower = name.toLowerCase();
      account.updatedAt = now;
      saveStore();
      res.json({ ok: true, account, totalAccounts: Object.keys(store.accounts).length });
      return;
    }

    const existingName = findAccountByName(name);
    if (existingName) {
      res.status(409).json({ ok: false, error: 'Ese nombre ya está en uso. Elige otro nombre.' });
      return;
    }

    const id = 'mf_' + crypto.randomBytes(8).toString('hex');
    account = {
      id,
      name,
      nameLower: name.toLowerCase(),
      coins: requestedCoins,
      createdAt: now,
      updatedAt: now,
    };
    store.accounts[id] = account;
    saveStore();
    res.json({ ok: true, account, created: true, totalAccounts: Object.keys(store.accounts).length });
  });

  app.get('/api/accounts/me', (req: Request, res: Response) => {
    const id = String(req.query.id || '').trim();
    const name = sanitizeName(req.query.name);
    const acc = (id && store.accounts[id]) || (name ? findAccountByName(name) : null);
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Cuenta no encontrada.' });
      return;
    }
    res.json({ ok: true, account: acc });
  });

  app.post('/api/accounts/sync-coins', (req: Request, res: Response) => {
    const id = String(req.body?.id || '').trim();
    const acc = id ? store.accounts[id] : null;
    if (!acc) {
      res.status(404).json({ ok: false, error: 'Cuenta no encontrada.' });
      return;
    }
    const localCoins = clampCoins(req.body?.coins);
    const clientTs = Number(req.body?.clientTs || 0);
    // Do not let a stale client overwrite a newer admin coin grant!
    if (acc.lastGrantAt && clientTs < acc.lastGrantAt) {
      res.json({ ok: true, account: acc, serverAuthoritative: true });
      return;
    }
    acc.coins = localCoins;
    acc.updatedAt = Date.now();
    saveStore();
    res.json({ ok: true, account: acc });
  });

  // Admin endpoints (server-side scrypt verification + in-memory Bearer token)
  app.get('/api/admin/status', (req: Request, res: Response) => {
    const envConfigured = getEnvPasscode().length > 0;
    const claimed = Boolean(store.adminHash);
    const authenticated = isTokenValid(getBearerToken(req));
    res.json({
      ok: true,
      configured: envConfigured,
      claimed,
      needsSetup: !envConfigured && !claimed,
      authenticated,
    });
  });

  app.post('/api/admin/claim', (req: Request, res: Response) => {
    const envPass = getEnvPasscode();
    if (envPass.length > 0) {
      res.status(403).json({ ok: false, error: 'El panel ya está protegido por MF_ADMIN_PASSCODE.' });
      return;
    }
    if (store.adminHash) {
      res.status(409).json({ ok: false, error: 'La clave de administrador ya fue configurada.' });
      return;
    }
    const passcode = String(req.body?.passcode || '').trim();
    if (passcode.length < 12) {
      res.status(400).json({ ok: false, error: 'Usa una clave de al menos 12 caracteres.' });
      return;
    }
    const hashed = hashPasscode(passcode);
    store.adminHash = { salt: hashed.salt, hash: hashed.hash, claimedAt: Date.now() };
    saveStore();
    const session = issueAdminSession();
    res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    const clientKey = req.ip || 'unknown';
    if (!checkRateLimit(clientKey)) {
      res.status(429).json({ ok: false, error: 'Demasiados intentos. Espera un minuto.' });
      return;
    }
    const passcode = String(req.body?.passcode || '').trim();
    if (!passcode) {
      res.status(400).json({ ok: false, error: 'Ingresa la clave de administrador.' });
      return;
    }

    const envPass = getEnvPasscode();
    let valid = false;
    if (envPass.length > 0) {
      valid = verifySecretEqual(passcode, envPass);
    } else if (store.adminHash) {
      valid = verifyPasscodeAgainstRecord(passcode, store.adminHash);
    } else {
      res.status(400).json({ ok: false, error: 'Primero configura la clave de administrador.' });
      return;
    }

    if (!valid) {
      res.status(401).json({ ok: false, error: 'Clave incorrecta.' });
      return;
    }
    loginAttempts.delete(clientKey);
    const session = issueAdminSession();
    res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  });

  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const token = getBearerToken(req);
    if (token) adminSessions.delete(token);
    res.json({ ok: true });
  });

  app.get('/api/admin/accounts', requireAdmin, (_req: Request, res: Response) => {
    const list = Object.values(store.accounts).sort((a, b) => b.updatedAt - a.updatedAt);
    res.json({ ok: true, accounts: list });
  });

  app.post('/api/admin/grant-coins', requireAdmin, (req: Request, res: Response) => {
    const targetId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const targetName = sanitizeName(req.body?.name);
    const mode = req.body?.mode === 'set' ? 'set' : 'add';
    const rawAmount = Number(req.body?.amount);
    if (!Number.isFinite(rawAmount) || Math.abs(rawAmount) > MAX_GRANT_STEP) {
      res.status(400).json({ ok: false, error: 'Cantidad inválida.' });
      return;
    }
    const amount = Math.floor(rawAmount);

    let acc: PlayerAccount | null = (targetId && store.accounts[targetId]) || (targetName ? findAccountByName(targetName) : null);
    const now = Date.now();
    if (!acc) {
      if (targetName.length < 2) {
        res.status(404).json({ ok: false, error: 'Selecciona o escribe un jugador válido.' });
        return;
      }
      const id = 'mf_' + crypto.randomBytes(8).toString('hex');
      acc = {
        id,
        name: targetName,
        nameLower: targetName.toLowerCase(),
        coins: 0,
        createdAt: now,
        updatedAt: now,
      };
      store.accounts[id] = acc;
    }

    const prev = acc.coins;
    acc.coins = mode === 'set' ? clampCoins(amount) : clampCoins(acc.coins + amount);
    acc.lastGrantAmount = acc.coins - prev;
    acc.lastGrantAt = now;
    acc.updatedAt = now;
    saveStore();
    res.json({ ok: true, account: acc, previousCoins: prev, delta: acc.coins - prev });
  });

  // Never return HTML index.html for unknown /api/* requests
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ ok: false, error: 'Ruta de API no encontrada.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.warn('[MF API error]', err);
      res.status(500).json({ ok: false, error: 'Error interno del servidor.' });
      return;
    }
    next(err);
  });

  const noStoreNames = new Set(['index.html', 'sw.js', 'version.json', 'manifest-files.json', 'marvel-fighters.html']);
  app.use((req: Request, res: Response, next: NextFunction) => {
    const p = req.path || '/';
    const base = path.posix.basename(p);
    if (p === '/' || p.endsWith('.html') || noStoreNames.has(base)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    next();
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const devIndexPath = path.join(__dirname, 'index.html');
    app.get(['/', '/index.html'], (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(devIndexPath);
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (filePath.endsWith('.html') || noStoreNames.has(base)) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`MARVEL FIGHTERS server listening on http://${HOST}:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
