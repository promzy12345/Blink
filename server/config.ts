import path from 'node:path';
import { PASSWORD_PARAMS, parseKey } from './security.js';

export interface Config {
  port: number;
  host: string;
  /** MongoDB connection string. Comes only from the environment and is never logged. */
  mongoUri: string;
  mongoDbName: string;
  /** Most connections the server keeps open to MongoDB. */
  mongoPoolSize: number;
  /** How many times the first connection is tried before Blink gives up and stops. */
  mongoConnectAttempts: number;
  /** How long one connection attempt may take. */
  mongoTimeoutMs: number;
  /** Keys that seal message text. The first seals new messages; any can open old ones. */
  dataKeys: Buffer[];
  /** Built client (npm run build). Served when it exists. */
  clientDir: string;
  /** Unopened messages are deleted after this long. */
  messageTtlMs: number;
  /** After a message is opened its text is kept this long so a dropped response can be retried, then deleted. */
  openGraceMs: number;
  sweepIntervalMs: number;
  /** Set when running behind a proxy (Render, Railway, Nginx) so rate limits see real client IPs. */
  trustProxy: boolean;
  /** Production: plain-HTTP requests are redirected to HTTPS. Needs trustProxy behind a load balancer. */
  forceHttps: boolean;
  production: boolean;
  /** Origins allowed to call the API from another domain (and the native app's own origins). */
  corsOrigins: string[];
  /** Multiplies every rate limit. Raise it for load tests or a busy shared network. */
  rateLimitScale: number;
  /** A session with no activity for this long expires. */
  sessionIdleMs: number;
  /** A session never lives longer than this, however active. */
  sessionMaxMs: number;
  /** How often an active session gets a fresh token. */
  tokenRotateMs: number;
  /** After a rotation the previous token keeps working this long, in case the response was lost. */
  tokenGraceMs: number;
  /** scrypt cost for new password hashes. Tests lower it; production uses the default. */
  passwordParams: typeof PASSWORD_PARAMS;
}

const NATIVE_APP_ORIGINS = ['https://localhost', 'capacitor://localhost', 'http://localhost'];
const DAY = 86_400_000;

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return n;
}

const flag = (name: string, fallback: boolean) => {
  const raw = (process.env[name] ?? '').toLowerCase();
  if (['1', 'true', 'yes'].includes(raw)) return true;
  if (['0', 'false', 'no'].includes(raw)) return false;
  return fallback;
};

function dbNameFrom(uri: string): string {
  if (process.env.MONGO_DB_NAME?.trim()) return process.env.MONGO_DB_NAME.trim();
  try {
    const name = decodeURIComponent(new URL(uri).pathname.replace(/^\//, ''));
    if (name) return name;
  } catch {
    /* a connection string the URL parser dislikes: the driver will report it */
  }
  return 'blink';
}

function dataKeysFromEnv(): Buffer[] {
  const keys: Buffer[] = [];
  const add = (name: string, value: string | undefined) => {
    for (const part of (value ?? '').split(',').filter((p) => p.trim())) {
      try {
        keys.push(parseKey(part));
      } catch (err) {
        throw new Error(`${name} ${(err as Error).message}`);
      }
    }
  };
  add('DATA_ENCRYPTION_KEY', process.env.DATA_ENCRYPTION_KEY);
  add('DATA_ENCRYPTION_KEY_OLD', process.env.DATA_ENCRYPTION_KEY_OLD);
  return keys;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const mongoUri = process.env.MONGO_URI?.trim() ?? '';
  const trustProxy = flag('TRUST_PROXY', false);
  const production = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  const explicitOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return {
    port: num('PORT', 3000),
    host: process.env.HOST || '0.0.0.0',
    mongoUri,
    mongoDbName: dbNameFrom(mongoUri),
    mongoPoolSize: Math.max(1, num('MONGO_POOL_SIZE', 20)),
    mongoConnectAttempts: Math.max(1, Math.round(num('MONGO_CONNECT_ATTEMPTS', 5))),
    mongoTimeoutMs: Math.max(500, num('MONGO_TIMEOUT_MS', 10_000)),
    dataKeys: overrides.dataKeys ?? dataKeysFromEnv(),
    clientDir: process.env.CLIENT_DIR || path.resolve('dist', 'client'),
    messageTtlMs: num('MESSAGE_TTL_HOURS', 24 * 7) * 3_600_000,
    openGraceMs: num('OPEN_GRACE_SECONDS', 15) * 1000,
    sweepIntervalMs: 5_000,
    trustProxy,
    forceHttps: flag('FORCE_HTTPS', production && trustProxy),
    production,
    corsOrigins: [...new Set([...explicitOrigins, ...(flag('NATIVE_APP_ORIGINS', true) ? NATIVE_APP_ORIGINS : [])])],
    rateLimitScale: num('RATE_LIMIT_SCALE', 1) || 1,
    sessionIdleMs: num('SESSION_IDLE_DAYS', 30) * DAY,
    sessionMaxMs: num('SESSION_MAX_DAYS', 180) * DAY,
    tokenRotateMs: num('TOKEN_ROTATE_HOURS', 12) * 3_600_000,
    tokenGraceMs: 10 * 60_000,
    passwordParams: PASSWORD_PARAMS,
    ...overrides,
  };
}

/** Stops the server from starting half-configured. The message says what to set; it never includes a secret. */
export function assertStartable(config: Config): void {
  const problems: string[] = [];
  if (!config.mongoUri) {
    problems.push(
      'MONGO_URI is not set. Blink stores everything in MongoDB Atlas and will not fall back to another database.\n' +
        '    Put your Atlas connection string in the MONGO_URI environment variable (a local .env file, or your host\'s dashboard).',
    );
  } else if (!/^mongodb(\+srv)?:\/\//.test(config.mongoUri)) {
    problems.push('MONGO_URI must start with mongodb:// or mongodb+srv://');
  }
  if (config.dataKeys.length === 0) {
    problems.push(
      'DATA_ENCRYPTION_KEY is not set. Messages are encrypted at rest with it, so it is required.\n' +
        '    Create one with:  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"\n' +
        '    Keep it safe: messages cannot be read without it.',
    );
  }
  if (problems.length) {
    throw new Error(`Blink cannot start:\n  - ${problems.join('\n  - ')}`);
  }
}
