// server.ts
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
var __dirname = path.dirname(fileURLToPath(import.meta.url));
var PORT = Number(process.env.PORT || 3e3);
var HOST = "0.0.0.0";
var DATA_DIR = path.join(__dirname, "data");
var STORE_PATH = path.join(DATA_DIR, "mf-accounts.json");
var SESSION_TTL_MS = 1e3 * 60 * 60 * 6;
var MAX_COINS = 999999999;
var MAX_GRANT_STEP = 1e8;
var RATE_WINDOW_MS = 6e4;
var MAX_LOGIN_ATTEMPTS = 10;
var adminSessions = /* @__PURE__ */ new Map();
var loginAttempts = /* @__PURE__ */ new Map();
function loadStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
      if (raw && typeof raw === "object") {
        const accounts = raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {};
        const adminHash = raw.adminHash && typeof raw.adminHash.salt === "string" && typeof raw.adminHash.hash === "string" ? raw.adminHash : null;
        return { accounts, adminHash };
      }
    }
  } catch (err) {
    console.warn("[MF Store] Could not read accounts file, starting fresh:", err);
  }
  return { accounts: {}, adminHash: null };
}
var store = loadStore();
function saveStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = STORE_PATH + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    console.warn("[MF Store] Failed to persist accounts:", err);
  }
}
function sanitizeName(raw) {
  const cleaned = String(raw ?? "").replace(/[\u0000-\u001F\u007F<>]/g, "").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, 24);
}
function clampCoins(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(MAX_COINS, n));
}
function hashPasscode(passcode, salt) {
  const s = salt || crypto.randomBytes(16).toString("hex");
  const h = crypto.scryptSync(passcode, s, 64).toString("hex");
  return { salt: s, hash: h };
}
function verifySecretEqual(input, expected) {
  const a = Buffer.from(input, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    const dummy = crypto.createHash("sha256").update(a).digest();
    const dummyB = crypto.createHash("sha256").update(b).digest();
    crypto.timingSafeEqual(dummy, dummyB);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
function verifyPasscodeAgainstRecord(passcode, rec) {
  const derived = crypto.scryptSync(passcode, rec.salt, 64);
  const stored = Buffer.from(rec.hash, "hex");
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}
function getEnvPasscode() {
  return String(process.env.MF_ADMIN_PASSCODE || "").trim();
}
function issueAdminSession() {
  const now = Date.now();
  const token = crypto.randomBytes(32).toString("base64url");
  const session = { token, createdAt: now, expiresAt: now + SESSION_TTL_MS };
  adminSessions.set(token, session);
  return session;
}
function getBearerToken(req) {
  const auth = String(req.headers.authorization || "");
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return "";
}
function isTokenValid(token) {
  if (!token) return false;
  const s = adminSessions.get(token);
  if (!s) return false;
  if (Date.now() > s.expiresAt) {
    adminSessions.delete(token);
    return false;
  }
  return true;
}
function requireAdmin(req, res, next) {
  const token = getBearerToken(req);
  if (!isTokenValid(token)) {
    res.status(401).json({ ok: false, error: "Se requiere sesi\xF3n de administrador v\xE1lida." });
    return;
  }
  next();
}
function checkRateLimit(key) {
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
function findAccountByName(name) {
  const lower = name.toLowerCase();
  for (const acc of Object.values(store.accounts)) {
    if (acc.nameLower === lower) return acc;
  }
  return null;
}
async function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "64kb" }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    next();
  });
  app.post("/api/accounts/register", (req, res) => {
    const name = sanitizeName(req.body?.name);
    if (name.length < 2) {
      res.status(400).json({ ok: false, error: "El nombre debe tener al menos 2 caracteres." });
      return;
    }
    const existingId = typeof req.body?.id === "string" ? req.body.id.trim() : "";
    const requestedCoins = clampCoins(req.body?.coins);
    const now = Date.now();
    let account = existingId && store.accounts[existingId] ? store.accounts[existingId] : null;
    if (account) {
      const clash = findAccountByName(name);
      if (clash && clash.id !== account.id) {
        res.status(409).json({ ok: false, error: "Ese nombre ya est\xE1 en uso. Elige otro nombre." });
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
      res.status(409).json({ ok: false, error: "Ese nombre ya est\xE1 en uso. Elige otro nombre." });
      return;
    }
    const id = "mf_" + crypto.randomBytes(8).toString("hex");
    account = {
      id,
      name,
      nameLower: name.toLowerCase(),
      coins: requestedCoins,
      createdAt: now,
      updatedAt: now
    };
    store.accounts[id] = account;
    saveStore();
    res.json({ ok: true, account, created: true, totalAccounts: Object.keys(store.accounts).length });
  });
  app.get("/api/accounts/me", (req, res) => {
    const id = String(req.query.id || "").trim();
    const name = sanitizeName(req.query.name);
    const acc = id && store.accounts[id] || (name ? findAccountByName(name) : null);
    if (!acc) {
      res.status(404).json({ ok: false, error: "Cuenta no encontrada." });
      return;
    }
    res.json({ ok: true, account: acc });
  });
  app.post("/api/accounts/sync-coins", (req, res) => {
    const id = String(req.body?.id || "").trim();
    const acc = id ? store.accounts[id] : null;
    if (!acc) {
      res.status(404).json({ ok: false, error: "Cuenta no encontrada." });
      return;
    }
    const localCoins = clampCoins(req.body?.coins);
    const clientTs = Number(req.body?.clientTs || 0);
    if (acc.lastGrantAt && clientTs < acc.lastGrantAt) {
      res.json({ ok: true, account: acc, serverAuthoritative: true });
      return;
    }
    acc.coins = localCoins;
    acc.updatedAt = Date.now();
    saveStore();
    res.json({ ok: true, account: acc });
  });
  app.get("/api/admin/status", (req, res) => {
    const envConfigured = getEnvPasscode().length > 0;
    const claimed = Boolean(store.adminHash);
    const authenticated = isTokenValid(getBearerToken(req));
    res.json({
      ok: true,
      configured: envConfigured,
      claimed,
      needsSetup: !envConfigured && !claimed,
      authenticated
    });
  });
  app.post("/api/admin/claim", (req, res) => {
    const envPass = getEnvPasscode();
    if (envPass.length > 0) {
      res.status(403).json({ ok: false, error: "El panel ya est\xE1 protegido por MF_ADMIN_PASSCODE." });
      return;
    }
    if (store.adminHash) {
      res.status(409).json({ ok: false, error: "La clave de administrador ya fue configurada." });
      return;
    }
    const passcode = String(req.body?.passcode || "").trim();
    if (passcode.length < 12) {
      res.status(400).json({ ok: false, error: "Usa una clave de al menos 12 caracteres." });
      return;
    }
    const hashed = hashPasscode(passcode);
    store.adminHash = { salt: hashed.salt, hash: hashed.hash, claimedAt: Date.now() };
    saveStore();
    const session = issueAdminSession();
    res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  });
  app.post("/api/admin/login", (req, res) => {
    const clientKey = req.ip || "unknown";
    if (!checkRateLimit(clientKey)) {
      res.status(429).json({ ok: false, error: "Demasiados intentos. Espera un minuto." });
      return;
    }
    const passcode = String(req.body?.passcode || "").trim();
    if (!passcode) {
      res.status(400).json({ ok: false, error: "Ingresa la clave de administrador." });
      return;
    }
    const envPass = getEnvPasscode();
    let valid = false;
    if (envPass.length > 0) {
      valid = verifySecretEqual(passcode, envPass);
    } else if (store.adminHash) {
      valid = verifyPasscodeAgainstRecord(passcode, store.adminHash);
    } else {
      res.status(400).json({ ok: false, error: "Primero configura la clave de administrador." });
      return;
    }
    if (!valid) {
      res.status(401).json({ ok: false, error: "Clave incorrecta." });
      return;
    }
    loginAttempts.delete(clientKey);
    const session = issueAdminSession();
    res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  });
  app.post("/api/admin/logout", (req, res) => {
    const token = getBearerToken(req);
    if (token) adminSessions.delete(token);
    res.json({ ok: true });
  });
  app.get("/api/admin/accounts", requireAdmin, (_req, res) => {
    const list = Object.values(store.accounts).sort((a, b) => b.updatedAt - a.updatedAt);
    res.json({ ok: true, accounts: list });
  });
  app.post("/api/admin/grant-coins", requireAdmin, (req, res) => {
    const targetId = typeof req.body?.id === "string" ? req.body.id.trim() : "";
    const targetName = sanitizeName(req.body?.name);
    const mode = req.body?.mode === "set" ? "set" : "add";
    const rawAmount = Number(req.body?.amount);
    if (!Number.isFinite(rawAmount) || Math.abs(rawAmount) > MAX_GRANT_STEP) {
      res.status(400).json({ ok: false, error: "Cantidad inv\xE1lida." });
      return;
    }
    const amount = Math.floor(rawAmount);
    let acc = targetId && store.accounts[targetId] || (targetName ? findAccountByName(targetName) : null);
    const now = Date.now();
    if (!acc) {
      if (targetName.length < 2) {
        res.status(404).json({ ok: false, error: "Selecciona o escribe un jugador v\xE1lido." });
        return;
      }
      const id = "mf_" + crypto.randomBytes(8).toString("hex");
      acc = {
        id,
        name: targetName,
        nameLower: targetName.toLowerCase(),
        coins: 0,
        createdAt: now,
        updatedAt: now
      };
      store.accounts[id] = acc;
    }
    const prev = acc.coins;
    acc.coins = mode === "set" ? clampCoins(amount) : clampCoins(acc.coins + amount);
    acc.lastGrantAmount = acc.coins - prev;
    acc.lastGrantAt = now;
    acc.updatedAt = now;
    saveStore();
    res.json({ ok: true, account: acc, previousCoins: prev, delta: acc.coins - prev });
  });
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ ok: false, error: "Ruta de API no encontrada." });
  });
  app.use((err, req, res, next) => {
    if (req.path.startsWith("/api")) {
      console.warn("[MF API error]", err);
      res.status(500).json({ ok: false, error: "Error interno del servidor." });
      return;
    }
    next(err);
  });
  const noStoreNames = /* @__PURE__ */ new Set(["index.html", "sw.js", "version.json", "manifest-files.json", "marvel-fighters.html"]);
  app.use((req, res, next) => {
    const p = req.path || "/";
    const base = path.posix.basename(p);
    if (p === "/" || p.endsWith(".html") || noStoreNames.has(base)) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    }
    next();
  });
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== "true" },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(__dirname, "dist");
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (filePath.endsWith(".html") || noStoreNames.has(base)) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          }
        }
      })
    );
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, HOST, () => {
    console.log(`MARVEL FIGHTERS server listening on http://${HOST}:${PORT}`);
  });
}
createApp().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
