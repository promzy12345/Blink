import type { Config } from '../config.js';
import type { Db } from '../db/port.js';
import { createVault, type Vault } from '../security.js';
import { createAccounts } from './accounts.js';
import { createChats } from './chats.js';

export { toPublic, type Authenticated } from './accounts.js';
export type { ExpiredRef, MessageRef, OpenResult } from './chats.js';

export type Store = ReturnType<typeof createStore>;

/** Everything the routes and sockets need, on top of one database connection. */
export function createStore(db: Db, config: Config) {
  const vault: Vault = createVault(config.dataKeys, config.passwordParams);
  const accounts = createAccounts(db, config);
  const chats = createChats(db, config, vault);
  return { db, vault, accounts, chats };
}
