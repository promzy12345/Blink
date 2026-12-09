import { MongoClient, MongoServerError, type Collection as MongoCollection } from 'mongodb';
import {
  DatabaseUnavailableError,
  DuplicateKeyError,
  type Coll,
  type CollectionName,
  type Db,
  type Filter,
  type SchemaReport,
  type Sort,
  type Update,
} from './port.js';
import { SPECS } from './schema.js';

export interface MongoOptions {
  uri: string;
  dbName: string;
  poolSize: number;
  /** How many times to try the first connection before giving up. */
  connectAttempts?: number;
  /** How long one connection attempt may take. */
  timeoutMs?: number;
  log?: (message: string) => void;
}

/** Removes anything that looks like a connection string (and the password inside ours) from a message. */
export function redact(text: string, uri?: string): string {
  let out = text.replace(/mongodb(?:\+srv)?:\/\/[^\s'"`]+/gi, 'mongodb://<redacted>');
  if (uri) {
    try {
      const { password, username } = new URL(uri);
      for (const secret of [password, username]) {
        if (secret) out = out.split(decodeURIComponent(secret)).join('<redacted>');
      }
    } catch {
      /* not a URL we can parse: the pattern above already handled the common case */
    }
  }
  return out;
}

/** Network and server-selection errors mean "the database is not reachable right now". */
function isUnavailable(err: unknown) {
  const name = (err as { name?: string } | null)?.name ?? '';
  return /MongoServerSelectionError|MongoNetworkError|MongoNetworkTimeoutError|MongoNotConnectedError|MongoTopologyClosedError|PoolClearedError|PoolClosedError/.test(
    name,
  );
}

class MongoColl<T> implements Coll<T> {
  constructor(private readonly c: MongoCollection) {}

  private async run<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) {
        const index = /index: (\S+)/.exec(err.message)?.[1] ?? null;
        throw new DuplicateKeyError(index);
      }
      if (isUnavailable(err)) {
        throw new DatabaseUnavailableError('The database is not reachable right now', { cause: err });
      }
      throw err;
    }
  }

  findOne(filter: Filter, opts?: { sort?: Sort }) {
    return this.run(async () => (await this.c.findOne(filter, { sort: opts?.sort })) as T | null);
  }

  find(filter: Filter, opts: { limit: number; sort?: Sort; skip?: number; project?: string[] }) {
    return this.run(async () => {
      let cursor = this.c.find(filter, opts.project ? { projection: Object.fromEntries(opts.project.map((f) => [f, 1])) } : undefined);
      if (opts.sort) cursor = cursor.sort(opts.sort);
      if (opts.skip) cursor = cursor.skip(opts.skip);
      return (await cursor.limit(opts.limit).toArray()) as T[];
    });
  }

  insertOne(doc: T) {
    return this.run(async () => {
      await this.c.insertOne(doc as never);
    });
  }

  updateOne(filter: Filter, update: Update) {
    return this.run(async () => (await this.c.updateOne(filter, update)).matchedCount);
  }

  updateMany(filter: Filter, update: Update) {
    return this.run(async () => (await this.c.updateMany(filter, update)).matchedCount);
  }

  findOneAndUpdate(filter: Filter, update: Update, opts?: { returnDocument?: 'before' | 'after'; sort?: Sort }) {
    return this.run(
      async () =>
        (await this.c.findOneAndUpdate(filter, update, {
          returnDocument: opts?.returnDocument ?? 'after',
          sort: opts?.sort,
        })) as T | null,
    );
  }

  deleteOne(filter: Filter) {
    return this.run(async () => (await this.c.deleteOne(filter)).deletedCount);
  }

  deleteMany(filter: Filter) {
    return this.run(async () => (await this.c.deleteMany(filter)).deletedCount);
  }

  countDocuments(filter: Filter) {
    return this.run(() => this.c.countDocuments(filter));
  }
}

export async function connectMongo(opts: MongoOptions): Promise<Db> {
  const log = opts.log ?? (() => {});
  const client = new MongoClient(opts.uri, {
    appName: 'blink',
    maxPoolSize: opts.poolSize,
    minPoolSize: 0,
    maxIdleTimeMS: 5 * 60_000,
    connectTimeoutMS: opts.timeoutMs ?? 10_000,
    serverSelectionTimeoutMS: opts.timeoutMs ?? 10_000,
    socketTimeoutMS: 45_000,
    retryReads: true,
    retryWrites: true,
  });

  let healthy = false;
  client.on('serverHeartbeatSucceeded', () => {
    if (!healthy) log('MongoDB connection is healthy');
    healthy = true;
  });
  client.on('serverHeartbeatFailed', (e) => {
    if (healthy) log(`MongoDB connection lost: ${redact(String(e.failure?.message ?? 'unknown error'), opts.uri)}. The driver keeps retrying.`);
    healthy = false;
  });

  // The first connection is retried a few times (cold starts, a database that is still waking up).
  // If it never works we stop with a clear error. There is no fallback to some other database.
  const attempts = opts.connectAttempts ?? 5;
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect();
      await client.db('admin').command({ ping: 1 });
      healthy = true;
      break;
    } catch (err) {
      const reason = redact(err instanceof Error ? err.message : String(err), opts.uri);
      if (attempt >= attempts) {
        await client.close().catch(() => {});
        throw new DatabaseUnavailableError(`Could not connect to MongoDB after ${attempts} attempts: ${reason}`, { cause: err });
      }
      const wait = Math.min(15_000, 1000 * 2 ** (attempt - 1));
      log(`MongoDB connection attempt ${attempt} failed (${reason}). Retrying in ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  const db = client.db(opts.dbName);

  return {
    collection<T = never>(name: CollectionName): Coll<T> {
      return new MongoColl<T>(db.collection(name));
    },

    async ping() {
      try {
        await client.db('admin').command({ ping: 1 });
      } catch (err) {
        throw new DatabaseUnavailableError('The database is not reachable right now', { cause: err });
      }
    },

    healthy: () => healthy,

    async ensureSchema(): Promise<SchemaReport> {
      const report: SchemaReport = { collectionsCreated: [], indexesCreated: [], warnings: [] };
      const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
      for (const spec of SPECS) {
        if (!existing.has(spec.name)) {
          try {
            await db.createCollection(spec.name, {
              validator: spec.validator,
              validationLevel: 'moderate',
              validationAction: 'error',
            });
            report.collectionsCreated.push(spec.name);
          } catch (err) {
            if (err instanceof MongoServerError && err.code === 48) {
              /* created by another instance a moment ago */
            } else {
              // Without validation the app still works, so keep going and say so.
              report.warnings.push(`${spec.name}: could not create with a validator (${redact(String((err as Error).message), opts.uri)})`);
              await db.createCollection(spec.name).catch(() => {});
            }
          }
        }
        const have = new Set((await db.collection(spec.name).listIndexes().toArray().catch(() => [])).map((i) => i.name));
        for (const idx of spec.indexes) {
          if (have.has(idx.name)) continue;
          await db.collection(spec.name).createIndex(idx.key, {
            name: idx.name,
            ...(idx.unique ? { unique: true } : {}),
            ...(idx.ttlSeconds !== undefined ? { expireAfterSeconds: idx.ttlSeconds } : {}),
          });
          report.indexesCreated.push(`${spec.name}.${idx.name}`);
        }
      }
      return report;
    },

    async close() {
      await client.close();
    },
  };
}
