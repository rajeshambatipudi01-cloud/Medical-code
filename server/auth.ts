import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const API_WINDOW_MS = 60 * 1000; // 1 minute
const API_MAX_REQUESTS = 180;
const MIN_PASSWORD_LENGTH = 12;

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

let claimedCredential: StoredCredential | null = null;
const sessions = new Map<string, ActiveSession>();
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
  for (const [digest, sess] of sessions) {
    if (sess.expiresAtMs <= now) sessions.delete(digest);
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 32 && token.length <= 256 ? token : null;
}

function getActiveSession(req: Request): ActiveSession | null {
  pruneExpiredSessions();
  const token = extractBearerToken(req);
  if (!token) return null;
  const digest = digestToken(token);
  const sess = sessions.get(digest);
  if (!sess || sess.expiresAtMs <= Date.now()) return null;
  return sess;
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
  const session = getActiveSession(req);
  if (!session) {
    res.status(401).json({
      error: isSetupRequired()
        ? 'Initial admin setup required before accessing the workbench.'
        : 'Authentication required. Please sign in.',
      setupRequired: isSetupRequired(),
    });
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
    claimedCredential = {
      username,
      saltHex,
      hashHex,
      claimedAt: new Date().toISOString(),
    };

    const { token, expiresAt } = createSession(username);
    res.status(201).json({
      authenticated: true,
      username,
      token,
      expiresAt,
      envConfigured: false,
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
    res.json({
      authenticated: true,
      username: resolvedUser,
      token,
      expiresAt,
      envConfigured: envPasscode !== '',
    });
  });

  router.post('/change-password', (req: Request, res: Response) => {
    const session = getActiveSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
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
    claimedCredential = {
      ...claimedCredential,
      saltHex,
      hashHex,
      claimedAt: new Date().toISOString(),
    };

    // Revoke every existing session and issue a fresh token for the caller
    sessions.clear();
    const { token, expiresAt } = createSession(session.username);
    res.json({
      ok: true,
      token,
      expiresAt,
      message: 'Password updated and all other sessions were signed out.',
    });
  });

  router.post('/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      sessions.delete(digestToken(token));
    }
    res.json({ ok: true });
  });

  return router;
}
