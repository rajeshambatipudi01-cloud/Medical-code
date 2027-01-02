import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'hc_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const MIN_PASSWORD_LENGTH = 12;
export const CSRF_HEADER_NAME = 'x-requested-with';

interface StoredCredential {
  username: string;
  saltHex: string;
  hashHex: string;
  updatedAt: string;
}

interface StoredSession {
  tokenHash: string;
  username: string;
  createdAt: string;
  expiresAt: string;
}

export interface AuthSession {
  username: string;
  expiresAt: string;
}

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  envConfigured: boolean;
  username: string | null;
  expiresAt: string | null;
  minPasswordLength: number;
}

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 12;
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function hashPassword(password: string, saltHex: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 }, (err, key) => {
      if (err) return reject(err);
      resolve(key.toString('hex'));
    });
  });
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function timingSafeTextEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function writeJsonAtomic(filePath: string, payload: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod restrictions on virtual fs
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function isSameOriginOrCustomHeader(req: Request): boolean {
  const custom = req.get(CSRF_HEADER_NAME);
  if (custom && custom.trim().length > 0) return true;

  const origin = req.get('origin');
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function getClientKey(req: Request): string {
  const fwd = req.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'local';
}

export class AuthManager {
  private readonly credPath: string;
  private readonly sessionsPath: string;
  private sessions: StoredSession[] = [];

  constructor(dataDir: string) {
    const stateDir = process.env.AUTH_STATE_DIR?.trim() || dataDir;
    this.credPath = path.join(stateDir, '.admin-credential.json');
    this.sessionsPath = path.join(stateDir, '.admin-sessions.json');
    this.loadSessions();
  }

  private getEnvCredential(): { username: string; password: string } | null {
    const password = process.env.ADMIN_PASSWORD?.trim();
    if (!password) return null;
    const username = process.env.ADMIN_USERNAME?.trim() || 'admin';
    return { username, password };
  }

  private loadStoredCredential(): StoredCredential | null {
    try {
      if (!fs.existsSync(this.credPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.credPath, 'utf8')) as Partial<StoredCredential>;
      if (parsed.username && parsed.saltHex && parsed.hashHex) {
        return parsed as StoredCredential;
      }
      return null;
    } catch {
      return null;
    }
  }

  private loadSessions() {
    try {
      if (!fs.existsSync(this.sessionsPath)) {
        this.sessions = [];
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.sessionsPath, 'utf8'));
      const now = Date.now();
      this.sessions = Array.isArray(parsed)
        ? (parsed as StoredSession[]).filter(
            (s) => s && typeof s.tokenHash === 'string' && typeof s.expiresAt === 'string' && Date.parse(s.expiresAt) > now,
          )
        : [];
    } catch {
      this.sessions = [];
    }
  }

  private persistSessions() {
    const now = Date.now();
    this.sessions = this.sessions.filter((s) => Date.parse(s.expiresAt) > now);
    writeJsonAtomic(this.sessionsPath, this.sessions);
  }

  public isEnvConfigured(): boolean {
    return this.getEnvCredential() !== null;
  }

  public isSetupRequired(): boolean {
    return !this.isEnvConfigured() && !this.loadStoredCredential();
  }

  public checkRateLimit(req: Request): { allowed: boolean; retryAfterSec: number } {
    const key = getClientKey(req);
    const now = Date.now();
    const rec = failedAttempts.get(key);
    if (!rec || rec.resetAt <= now) return { allowed: true, retryAfterSec: 0 };
    if (rec.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      return { allowed: false, retryAfterSec: Math.ceil((rec.resetAt - now) / 1000) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  public recordFailure(req: Request) {
    const key = getClientKey(req);
    const now = Date.now();
    if (failedAttempts.size > 500) {
      for (const [k, v] of failedAttempts.entries()) {
        if (v.resetAt <= now) failedAttempts.delete(k);
      }
    }
    const rec = failedAttempts.get(key);
    if (!rec || rec.resetAt <= now) {
      failedAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return;
    }
    rec.count += 1;
  }

  public clearFailures(req: Request) {
    failedAttempts.delete(getClientKey(req));
  }

  public async setupInitialAdmin(usernameInput: string, passwordInput: string): Promise<{ username: string }> {
    if (!this.isSetupRequired()) {
      throw new Error('Admin account has already been configured.');
    }
    const username = usernameInput.trim() || 'admin';
    if (!/^[a-zA-Z0-9._@-]{3,64}$/.test(username)) {
      throw new Error('Username must be 3–64 characters using letters, numbers, ., _, @, or -.');
    }
    if (passwordInput.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = await hashPassword(passwordInput, saltHex);
    const record: StoredCredential = {
      username,
      saltHex,
      hashHex,
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(this.credPath, record);
    return { username };
  }

  public async verifyCredentials(usernameInput: string, passwordInput: string): Promise<string | null> {
    const envCred = this.getEnvCredential();
    if (envCred) {
      const userOk = timingSafeTextEqual(usernameInput.trim().toLowerCase(), envCred.username.toLowerCase());
      const passOk = timingSafeTextEqual(passwordInput, envCred.password);
      return userOk && passOk ? envCred.username : null;
    }

    const stored = this.loadStoredCredential();
    if (!stored) return null;
    const userOk = timingSafeTextEqual(usernameInput.trim().toLowerCase(), stored.username.toLowerCase());
    const computed = await hashPassword(passwordInput, stored.saltHex);
    const passOk = timingSafeHexEqual(computed, stored.hashHex);
    return userOk && passOk ? stored.username : null;
  }

  public async changePassword(username: string, currentPassword: string, newPassword: string): Promise<void> {
    if (this.isEnvConfigured()) {
      throw new Error('Password is managed by ADMIN_PASSWORD in Settings → Secrets.');
    }
    const verified = await this.verifyCredentials(username, currentPassword);
    if (!verified) {
      throw new Error('Current password is incorrect.');
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`New password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    }
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = await hashPassword(newPassword, saltHex);
    writeJsonAtomic(this.credPath, {
      username: verified,
      saltHex,
      hashHex,
      updatedAt: new Date().toISOString(),
    });
    // Revoke other sessions on password rotation
    this.sessions = [];
    this.persistSessions();
  }

  public createSession(username: string): { rawToken: string; expiresAt: string } {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    this.sessions.push({
      tokenHash: hashToken(rawToken),
      username,
      createdAt: new Date().toISOString(),
      expiresAt,
    });
    this.persistSessions();
    return { rawToken, expiresAt };
  }

  public emitSessionCookie(res: Response, rawToken: string) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=${maxAgeSec}`,
    );
  }

  public clearSessionCookie(res: Response) {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=0`,
    );
  }

  public extractToken(req: Request): { token: string | null; viaCookie: boolean } {
    const authHeader = req.get('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      const bearer = authHeader.slice(7).trim();
      if (bearer) return { token: bearer, viaCookie: false };
    }
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[SESSION_COOKIE_NAME];
    if (cookieToken) return { token: cookieToken, viaCookie: true };
    return { token: null, viaCookie: false };
  }

  public getSession(req: Request): AuthSession | null {
    const { token } = this.extractToken(req);
    if (!token) return null;
    const digest = hashToken(token);
    const now = Date.now();
    const match = this.sessions.find((s) => timingSafeHexEqual(s.tokenHash, digest) && Date.parse(s.expiresAt) > now);
    if (!match) return null;
    return { username: match.username, expiresAt: match.expiresAt };
  }

  public destroySession(req: Request) {
    const { token } = this.extractToken(req);
    if (!token) return;
    const digest = hashToken(token);
    this.sessions = this.sessions.filter((s) => !timingSafeHexEqual(s.tokenHash, digest));
    this.persistSessions();
  }

  public getStatus(req: Request): AuthStatus {
    const session = this.getSession(req);
    return {
      authenticated: Boolean(session),
      setupRequired: this.isSetupRequired(),
      envConfigured: this.isEnvConfigured(),
      username: session?.username ?? null,
      expiresAt: session?.expiresAt ?? null,
      minPasswordLength: MIN_PASSWORD_LENGTH,
    };
  }

  public requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const session = this.getSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const { viaCookie } = this.extractToken(req);
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    if (viaCookie && isMutation && !isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'CSRF check failed. Missing valid Origin or X-Requested-With header.' });
      return;
    }
    (req as Request & { authSession?: AuthSession }).authSession = session;
    next();
  };

  public requireCsrf = (req: Request, res: Response, next: NextFunction) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'CSRF check failed. Missing valid Origin or X-Requested-With header.' });
      return;
    }
    next();
  };
}
