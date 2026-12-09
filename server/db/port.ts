// A deliberately small database interface. The app only uses these operations, so the same code runs on
// MongoDB Atlas (server/db/mongo.ts) and on the in-memory double used by the tests (tests/helpers/memoryDb.ts).
//
// Rules the app follows so it behaves the same on a standalone server and on a replica set:
//  - every write touches one document, so it is atomic without a transaction;
//  - writes that must not race use a conditional filter ("compare and set") and check the matched count;
//  - only $set, $unset and $inc are used as update operators.

export type CollectionName =
  | 'users'
  | 'sessions'
  | 'devices'
  | 'chats'
  | 'messages'
  | 'deviceChatPreferences'
  | 'icons';

export type Filter = Record<string, unknown>;
export type Update = Record<string, unknown>;
export type Sort = Record<string, 1 | -1>;

/** A unique index refused a write. `index` is the name of the index that was hit. */
export class DuplicateKeyError extends Error {
  constructor(readonly index: string | null) {
    super(index ? `Duplicate key (${index})` : 'Duplicate key');
    this.name = 'DuplicateKeyError';
  }
}

/** The database could not be reached (connection lost, server selection timed out, ...). */
export class DatabaseUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabaseUnavailableError';
  }
}

export interface Coll<T> {
  findOne(filter: Filter, opts?: { sort?: Sort }): Promise<T | null>;
  /**
   * Always bounded: callers say how many documents they can handle. `project` lists the fields to return
   * (dotted paths allowed); the result then holds only those, so use it where the whole document is not needed.
   */
  find(filter: Filter, opts: { limit: number; sort?: Sort; skip?: number; project?: string[] }): Promise<T[]>;
  /** Throws DuplicateKeyError when a unique index refuses the document. */
  insertOne(doc: T): Promise<void>;
  /** Returns how many documents matched the filter (0 or 1). */
  updateOne(filter: Filter, update: Update): Promise<number>;
  /** Returns how many documents matched the filter. */
  updateMany(filter: Filter, update: Update): Promise<number>;
  /** Atomically updates one document and returns it (before or after the change), or null when nothing matched. */
  findOneAndUpdate(
    filter: Filter,
    update: Update,
    opts?: { returnDocument?: 'before' | 'after'; sort?: Sort },
  ): Promise<T | null>;
  deleteOne(filter: Filter): Promise<number>;
  deleteMany(filter: Filter): Promise<number>;
  countDocuments(filter: Filter): Promise<number>;
}

export interface Db {
  collection<T = never>(name: CollectionName): Coll<T>;
  /** Cheap round trip used by the health check. */
  ping(): Promise<void>;
  /** Creates missing collections (with their validators) and indexes. Safe to run on every start. */
  ensureSchema(): Promise<SchemaReport>;
  /** False while the driver cannot reach the server. */
  healthy(): boolean;
  close(): Promise<void>;
}

export interface SchemaReport {
  collectionsCreated: string[];
  indexesCreated: string[];
  /** Things that could not be applied and why (for example a validator on a server that lacks them). */
  warnings: string[];
}
