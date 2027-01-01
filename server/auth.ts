import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const SESSION_COOKIE_NAME = 'hc_session';
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const API_WINDOW_MS = 60 * 1000; // 1 minute
const API_MAX_REQUESTS = 180;
const MIN_PASSWORD_LENGTH = 12;
const DATA_DIR = path.resolve(process.cwd(), 'data');
const CREDENTIAL_FILE = path.resolve(DATA_DIR, '.admin-credential.json');
const SESSIONS_FILE = path.resolve(DATA_DIR, '.admin-sessions.json');

interface StoredCredential {
  username: string;
  saltHex: string;
  hashHex: string;
  claimedAt: string;
}

interface ActiveSession {
  tokenDigest: string;
  username: string;
  createdAtMs: number;
  expiresAtMs: number;
}

interface LoginAttemptRecord {
  count: number;
  firstAttemptMs: number;
  lockedUntilMs: number;
}

interface RateBucket {
  count: number;
  windowStartMs: number;
}

function isValidHex(value: unknown, expectedLength: number): value is string {
  return typeof value === 'string' && value.length === expectedLength && /^[0-9a-f]+$/i.test(value);
}

function loadClaimedCredential(): StoredCredential | null {
  try {
    if (!CREDENTIAL_FILE.startsWith(DATA_DIR + path.sep)) return null;
    if (!fs.existsSync(CREDENTIAL_FILE)) return null;
    const raw = fs.readFileSync(CREDENTIAL_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredCredential>;
    if (
      typeof parsed.username !== 'string' ||
      !parsed.username.trim() ||
      !isValidHex(parsed.saltHex, 32) ||
      !isValidHex(parsed.hashHex, 128) ||
      typeof parsed.claimedAt !== 'string'
    ) {
      return null;
    }
    return {
      username: parsed.username.trim().slice(0, 48),
      saltHex: parsed.saltHex,
      hashHex: parsed.hashHex,
      claimedAt: parsed.claimedAt,
    };
  } catch {
    return null;
  }
}

function saveClaimedCredential(cred: StoredCredential): boolean {
  try {
    if (!CREDENTIAL_FILE.startsWith(DATA_DIR + path.sep)) return false;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = path.resolve(DATA_DIR, `.admin-credential.json.${process.pid}.tmp`);
    if (!tmpFile.startsWith(DATA_DIR + path.sep)) return false;
    fs.writeFileSync(tmpFile, JSON.stringify(cred, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, CREDENTIAL_FILE);
    try {
      fs.chmodSync(CREDENTIAL_FILE, 0o600);
    } catch {
      // ignore chmod errors on filesystems that do not support POSIX modes
    }
    return true;
  } catch (err) {
    console.warn('Warning: could not persist admin credential hash to disk:', err instanceof Error ? err.message : err);
    return false;
  }
}

function loadSessions(): Map<string, ActiveSession> {
  const loaded = new Map<string, ActiveSession>();
  try {
    if (!SESSIONS_FILE.startsWith(DATA_DIR + path.sep)) return loaded;
    if (!fs.existsSync(SESSIONS_FILE)) return loaded;
    const raw = fs.readFileSync(SESSIONS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return loaded;
    const now = Date.now();
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<ActiveSession>;
      if (
        isValidHex(rec.tokenDigest, 64) &&
        typeof rec.username === 'string' &&
        rec.username.trim() &&
        typeof rec.createdAtMs === 'number' &&
        typeof rec.expiresAtMs === 'number' &&
        rec.expiresAtMs > now
      ) {
        loaded.set(rec.tokenDigest, {
          tokenDigest: rec.tokenDigest,
          username: rec.username.trim().slice(0, 48),
          createdAtMs: rec.createdAtMs,
          expiresAtMs: rec.expiresAtMs,
        });
      }
    }
  } catch {
    return new Map<string, ActiveSession>();
  }
  return loaded;
}

function saveSessions(): void {
  try {
    if (!SESSIONS_FILE.startsWith(DATA_DIR + path.sep)) return;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = path.resolve(DATA_DIR, `.admin-sessions.json.${process.pid}.tmp`);
    if (!tmpFile.startsWith(DATA_DIR + path.sep)) return;
    const list = Array.from(sessions.values());
    fs.writeFileSync(tmpFile, JSON.stringify(list), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, SESSIONS_FILE);
    try {
      fs.chmodSync(SESSIONS_FILE, 0o600);
    } catch {
      // ignore chmod errors on filesystems without POSIX modes
    }
  } catch (err) {
    console.warn('Warning: could not persist session digests to disk:', err instanceof Error ? err.message : err);
  }
}

let claimedCredential: StoredCredential | null = loadClaimedCredential();
const sessions = loadSessions();
const loginAttempts = new Map<string, LoginAttemptRecord>();
const apiBuckets = new Map<string, RateBucket>();

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

function getEnvUsername(): string {
  return (process.env.ADMIN_USERNAME ?? 'admin').trim() || 'admin';
}

function hashPassword(password: string, saltHex?: string): { saltHex: string; hashHex: string } {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return {
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
  };
}

function verifyPassword(password: string, saltHex: string, expectedHashHex: string): boolean {
  const { hashHex } = hashPassword(password, saltHex);
  const a = Buffer.from(hashHex, 'hex');
  const b = Buffer.from(expectedHashHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyConstantTimeString(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function digestToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function getClientIp(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || 'unknown';
  return raw.slice(0, 64);
}

function pruneExpiredSessions(): void {
  const now = Date.now();
  let removed = false;
  for (const [digest, sess] of sessions) {
    if (sess.expiresAtMs <= now) {
      sessions.delete(digest);
      removed = true;
    }
  }
  if (removed) saveSessions();
}

function extractCookieToken(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const name = pair.slice(0, idx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = pair.slice(idx + 1).trim();
    if (value.length >= 32 && value.length <= 256 && /^[A-Za-z0-9_-]+$/.test(value)) {
      return value;
    }
  }
  return null;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 32 && token.length <= 256 ? token : null;
}

function getSessionToken(req: Request): { token: string; source: 'bearer' | 'cookie' } | null {
  const bearer = extractBearerToken(req);
  if (bearer) return { token: bearer, source: 'bearer' };
  const cookie = extractCookieToken(req);
  if (cookie) return { token: cookie, source: 'cookie' };
  return null;
}

function getActiveSessionInfo(req: Request): { session: ActiveSession; source: 'bearer' | 'cookie' } | null {
  pruneExpiredSessions();
  const extracted = getSessionToken(req);
  if (!extracted) return null;
  const digest = digestToken(extracted.token);
  const sess = sessions.get(digest);
  if (!sess || sess.expiresAtMs <= Date.now()) return null;
  return { session: sess, source: extracted.source };
}

function getActiveSession(req: Request): ActiveSession | null {
  return getActiveSessionInfo(req)?.session ?? null;
}

function isTrustedCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = req.headers.origin;
  const forwardedHost = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : '';
  const expectedHost = forwardedHost || (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');
  if (typeof origin === 'string' && origin.trim() !== '') {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return Boolean(expectedHost) && originHost === expectedHost.toLowerCase();
    } catch {
      return false;
    }
  }
  const customHeader = req.headers['x-requested-with'];
  return typeof customHeader === 'string' && customHeader.trim().length > 0;
}

function setSessionCookie(res: Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${maxAgeSec}`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`,
  );
}

function createSession(username: string): { token: string; expiresAt: string } {
  pruneExpiredSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  const digest = digestToken(token);
  const now = Date.now();
  const expiresAtMs = now + SESSION_TTL_MS;
  sessions.set(digest, {
    tokenDigest: digest,
    username,
    createdAtMs: now,
    expiresAtMs,
  });
  saveSessions();
  return {
    token,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

function getThrottleState(ip: string): { blocked: boolean; retryAfterSec: number } {
  const rec = loginAttempts.get(ip);
  if (!rec) return { blocked: false, retryAfterSec: 0 };
  const now = Date.now();
  if (rec.lockedUntilMs > now) {
    return { blocked: true, retryAfterSec: Math.ceil((rec.lockedUntilMs - now) / 1000) };
  }
  if (now - rec.firstAttemptMs > LOCKOUT_WINDOW_MS) {
    loginAttempts.delete(ip);
    return { blocked: false, retryAfterSec: 0 };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordFailedLogin(ip: string): { locked: boolean; retryAfterSec: number; remainingAttempts: number } {
  const now = Date.now();
  const existing = loginAttempts.get(ip);
  if (!existing || now - existing.firstAttemptMs > LOCKOUT_WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAttemptMs: now, lockedUntilMs: 0 });
    return { locked: false, retryAfterSec: 0, remainingAttempts: Math.max(0, MAX_LOGIN_ATTEMPTS - 1) };
  }
  const nextCount = existing.count + 1;
  const lockedUntilMs = nextCount >= MAX_LOGIN_ATTEMPTS ? now + LOCKOUT_WINDOW_MS : 0;
  loginAttempts.set(ip, {
    count: nextCount,
    firstAttemptMs: existing.firstAttemptMs,
    lockedUntilMs,
  });
  return {
    locked: lockedUntilMs > now,
    retryAfterSec: lockedUntilMs > now ? Math.ceil(LOCKOUT_WINDOW_MS / 1000) : 0,
    remainingAttempts: Math.max(0, MAX_LOGIN_ATTEMPTS - nextCount),
  };
}

function isSetupRequired(): boolean {
  return getEnvPasscode() === '' && claimedCredential === null;
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
}

export function apiRateLimit(req: Request, res: Response, next: NextFunction): void {
  const now = Date.now();
  if (apiBuckets.size > 500) {
    for (const [k, b] of apiBuckets) {
      if (now - b.windowStartMs > API_WINDOW_MS) apiBuckets.delete(k);
    }
  }
  const ip = getClientIp(req);
  const bucket = apiBuckets.get(ip);
  if (!bucket || now - bucket.windowStartMs > API_WINDOW_MS) {
    apiBuckets.set(ip, { count: 1, windowStartMs: now });
    next();
    return;
  }
  bucket.count += 1;
  if (bucket.count > API_MAX_REQUESTS) {
    res.setHeader('Retry-After', String(Math.ceil((API_WINDOW_MS - (now - bucket.windowStartMs)) / 1000)));
    res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
    return;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const info = getActiveSessionInfo(req);
  if (!info) {
    res.status(401).json({
      error: isSetupRequired()
        ? 'Initial admin setup required before accessing the workbench.'
        : 'Authentication required. Please sign in.',
      setupRequired: isSetupRequired(),
    });
    return;
  }
  if (info.source === 'cookie' && !isTrustedCookieMutation(req)) {
    res.status(403).json({ error: 'Cross-site request blocked.' });
    return;
  }
  next();
}

export function createAuthRouter(): express.Router {
  const router = express.Router();

  router.get('/me', (req: Request, res: Response) => {
    const envConfigured = getEnvPasscode() !== '';
    const session = getActiveSession(req);
    if (!session) {
      res.json({
        authenticated: false,
        setupRequired: isSetupRequired(),
        envConfigured,
        username: null,
        expiresAt: null,
        minPasswordLength: MIN_PASSWORD_LENGTH,
      });
      return;
    }
    res.json({
      authenticated: true,
      setupRequired: false,
      envConfigured,
      username: session.username,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      minPasswordLength: MIN_PASSWORD_LENGTH,
    });
  });

  router.post('/setup', (req: Request, res: Response) => {
    if (getEnvPasscode() !== '') {
      res.status(409).json({
        setupRequired: false,
        envConfigured: true,
        error: 'ADMIN_PASSCODE is already configured in server Secrets / .env. Sign in with it instead.',
      });
      return;
    }
    if (claimedCredential !== null) {
      res.status(409).json({
        setupRequired: false,
        envConfigured: false,
        error: 'Admin account is already claimed. Sign in with your password.',
      });
      return;
    }

    const body = req.body as { username?: unknown; password?: unknown };
    const username = typeof body.username === 'string' && body.username.trim()
      ? body.username.trim().slice(0, 48)
      : 'admin';
    const password = typeof body.password === 'string' ? body.password : '';

    if (password.length < MIN_PASSWORD_LENGTH) {
      res.status(400).json({
        error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
      });
      return;
    }
    if (password.length > 256) {
      res.status(400).json({ error: 'Password is too long.' });
      return;
    }

    const { saltHex, hashHex } = hashPassword(password);
    const nextCred: StoredCredential = {
      username,
      saltHex,
      hashHex,
      claimedAt: new Date().toISOString(),
    };
    claimedCredential = nextCred;
    const persisted = saveClaimedCredential(nextCred);

    const { token, expiresAt } = createSession(username);
    setSessionCookie(res, token);
    res.status(201).json({
      authenticated: true,
      username,
      token,
      expiresAt,
      envConfigured: false,
      persisted,
    });
  });

  router.post('/login', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const throttle = getThrottleState(ip);
    if (throttle.blocked) {
      res.setHeader('Retry-After', String(throttle.retryAfterSec));
      res.status(429).json({
        error: `Too many failed sign-in attempts. Try again in ${Math.ceil(throttle.retryAfterSec / 60)} minute(s).`,
      });
      return;
    }

    const envPasscode = getEnvPasscode();
    if (!envPasscode && !claimedCredential) {
      res.status(409).json({
        error: 'Complete the one-time admin setup first.',
        setupRequired: true,
      });
      return;
    }

    const body = req.body as { username?: unknown; password?: unknown };
    const password = typeof body.password === 'string' ? body.password : '';
    const submittedUser = typeof body.username === 'string' ? body.username.trim() : '';

    let ok = false;
    let resolvedUser = 'admin';

    if (envPasscode) {
      // Configured ADMIN_PASSCODE always overrides any claimed fallback hash.
      resolvedUser = getEnvUsername();
      const userMatches = !submittedUser || submittedUser.toLowerCase() === resolvedUser.toLowerCase();
      ok = userMatches && verifyConstantTimeString(password, envPasscode);
    } else if (claimedCredential) {
      resolvedUser = claimedCredential.username;
      const userMatches = !submittedUser || submittedUser.toLowerCase() === resolvedUser.toLowerCase();
      ok = userMatches && verifyPassword(password, claimedCredential.saltHex, claimedCredential.hashHex);
    }

    if (!ok) {
      const result = recordFailedLogin(ip);
      if (result.locked) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
        res.status(429).json({
          error: 'Account temporarily locked after 5 failed attempts. Try again in 15 minutes.',
        });
        return;
      }
      res.status(401).json({
        error: `Invalid username or password. ${result.remainingAttempts} attempt(s) left before a 15-minute lockout.`,
        remainingAttempts: result.remainingAttempts,
      });
      return;
    }

    loginAttempts.delete(ip);
    const { token, expiresAt } = createSession(resolvedUser);
    setSessionCookie(res, token);
    res.json({
      authenticated: true,
      username: resolvedUser,
      token,
      expiresAt,
      envConfigured: envPasscode !== '',
    });
  });

  router.post('/change-password', (req: Request, res: Response) => {
    const info = getActiveSessionInfo(req);
    if (!info) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (info.source === 'cookie' && !isTrustedCookieMutation(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const { session } = info;
    if (getEnvPasscode() !== '') {
      res.status(409).json({
        error: 'Password is managed by ADMIN_PASSCODE in Settings -> Secrets. Update it there.',
      });
      return;
    }
    if (!claimedCredential) {
      res.status(409).json({ error: 'No local admin credential exists.' });
      return;
    }

    const body = req.body as { currentPassword?: unknown; newPassword?: unknown };
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!verifyPassword(currentPassword, claimedCredential.saltHex, claimedCredential.hashHex)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > 256) {
      res.status(400).json({ error: `New password must be ${MIN_PASSWORD_LENGTH}–256 characters long.` });
      return;
    }

    const { saltHex, hashHex } = hashPassword(newPassword);
    const nextCred: StoredCredential = {
      ...claimedCredential,
      saltHex,
      hashHex,
      claimedAt: new Date().toISOString(),
    };
    claimedCredential = nextCred;
    saveClaimedCredential(nextCred);

    // Revoke every existing session and issue a fresh token for the caller
    sessions.clear();
    const { token, expiresAt } = createSession(session.username);
    setSessionCookie(res, token);
    res.json({
      ok: true,
      token,
      expiresAt,
      message: 'Password updated and all other sessions were signed out.',
    });
  });

  router.post('/logout', (req: Request, res: Response) => {
    const extracted = getSessionToken(req);
    if (extracted?.source === 'cookie' && !isTrustedCookieMutation(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    if (extracted) {
      sessions.delete(digestToken(extracted.token));
      saveSessions();
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  return router;
}
