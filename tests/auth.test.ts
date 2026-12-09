import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { hashRecoveryCode, newRecoveryCode } from '../server/security.ts';
import { GOOD_PASSWORD, TEST_SCRYPT, deviceId, startServer, type TestServer } from './helpers/testServer.ts';

let t: TestServer;
before(async () => {
  t = await startServer();
});
after(() => t.stop());

/** Runs `fn` while recording everything the server prints, to prove secrets never reach the logs. */
async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string }> {
  const lines: string[] = [];
  const originals = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const key of Object.keys(originals) as Array<keyof typeof originals>) {
    console[key] = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  }
  try {
    return { result: await fn(), logs: lines.join('\n') };
  } finally {
    Object.assign(console, originals);
  }
}

describe('registration', () => {
  test('needs a username, a password and the same password again; no email or phone', async () => {
    const ok = await t.register('Ada_Lovelace');
    assert.equal(ok.session.user.username, 'ada_lovelace');
    assert.match(ok.recoveryCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const body = (extra: object) => ({ username: 'fresh_name', password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD, ...extra });
    assert.equal((await t.api('POST', '/register', undefined, body({ confirmPassword: 'something else entirely' }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ confirmPassword: undefined }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ password: 'short', confirmPassword: 'short' }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ password: 'password123', confirmPassword: 'password123' }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ username: 'ab' }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ username: 'bad name!' }))).status, 400);
    assert.equal((await t.api('POST', '/register', undefined, body({ username: 'admin' }))).status, 400);
    // Usernames that are the same person's name are one account, however they are cased.
    assert.equal((await t.api('POST', '/register', undefined, body({ username: '@ADA_LOVELACE' }))).status, 409);
    assert.equal((await t.api('POST', '/register', undefined, body({ username: 'fresh_name' }))).status, 201);
  });

  test('a password built from the username is refused', async () => {
    const r = await t.api('POST', '/register', undefined, { username: 'tolulope', password: 'tolulope1', confirmPassword: 'tolulope1' });
    assert.equal(r.status, 400);
    assert.equal(r.data.reason, 'weak_password');
  });

  test('look-alike and reserved-looking usernames are refused (impersonation)', async () => {
    await t.register('promise_okafor');
    for (const lookalike of ['prom1se_okafor', 'promise.okafor', 'prornise_okafor']) {
      const r = await t.api('POST', '/register', undefined, { username: lookalike, password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD });
      assert.equal(r.status, 409, `${lookalike} should be refused`);
    }
    for (const reserved of ['b1ink_support', 'adm1n', 'suppo.rt']) {
      const r = await t.api('POST', '/register', undefined, { username: reserved, password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD });
      assert.ok([400, 409].includes(r.status), `${reserved} should be refused, got ${r.status}`);
    }
    assert.equal((await t.api('GET', '/username/prom1se_okafor')).data.available, false);
    assert.equal((await t.api('GET', '/username/somebody_new')).data.available, true);
  });

  test('five people racing for one username: exactly one gets it', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        t.api('POST', '/register', undefined, { username: 'race_user', password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD }),
      ),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
    const users = (await t.testDb.dump('users')).filter((u) => u.normalizedUsername === 'race_user');
    assert.equal(users.length, 1);
  });
});

describe('what is stored', () => {
  test('passwords, recovery codes and private codes are only stored as salted one-way hashes', async () => {
    const a = await t.register('stored_safely', { password: 'my very own passphrase' });
    await t.api('POST', '/me/code', a.session.token, { code: '482915' });
    const docs = JSON.stringify(await t.testDb.dump('users'));
    assert.equal(docs.includes('my very own passphrase'), false);
    assert.equal(docs.includes(a.recoveryCode), false);
    assert.equal(docs.includes(a.recoveryCode.replaceAll('-', '')), false);
    assert.equal(docs.includes('482915'), false);

    const row = (await t.testDb.dump('users')).find((u) => u.username === 'stored_safely')!;
    for (const field of ['passwordHash', 'recoveryCodeHash', 'privateCodeHash']) {
      assert.match(String(row[field]), /^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/, field);
    }
    // Three secrets, three unrelated hashes: the private code is independent of the password and the recovery code.
    assert.equal(new Set([row.passwordHash, row.recoveryCodeHash, row.privateCodeHash]).size, 3);

    const sessions = JSON.stringify(await t.testDb.dump('sessions'));
    assert.equal(sessions.includes(a.session.token), false, 'only a hash of the session token is stored');
  });

  test('two accounts with the same password get different hashes (salted)', async () => {
    await t.register('salt_one', { password: 'shared passphrase 77' });
    await t.register('salt_two', { password: 'shared passphrase 77' });
    const rows = (await t.testDb.dump('users')).filter((u) => String(u.username).startsWith('salt_'));
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0]!.passwordHash, rows[1]!.passwordHash);
  });

  test('no secret ever reaches the server log', async () => {
    const { logs } = await captureLogs(async () => {
      const a = await t.register('quiet_user', { password: 'a very private passphrase' });
      await t.login('quiet_user', 'wrong one');
      await t.api('POST', '/me/code', a.session.token, { code: '918273' });
      await t.api('POST', '/me/check-code', a.session.token, { code: '000000' });
      await t.api('POST', '/recover', undefined, {
        username: 'quiet_user', recoveryCode: a.recoveryCode, newPassword: 'another private passphrase', confirmPassword: 'another private passphrase',
      });
      // A request the server cannot read, and one that fails inside it.
      await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"password":"leaky pass' });
    });
    for (const secret of ['a very private passphrase', 'another private passphrase', '918273', 'wrong one', 'leaky pass']) {
      assert.equal(logs.includes(secret), false, `"${secret}" must not appear in logs`);
    }
  });
});

describe('signing in', () => {
  test('username and password sign you in; wrong ones all look the same', async () => {
    const a = await t.register('login_user');
    const ok = await t.login('LOGIN_USER');
    assert.equal(ok.status, 200);
    assert.equal(ok.data.session.user.id, a.session.user.id);

    const wrongPassword = await t.login('login_user', 'not the password');
    const unknownUser = await t.login('nobody_here', 'not the password');
    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownUser.status, 401);
    assert.deepEqual(wrongPassword.data, unknownUser.data, 'no hint about which usernames exist');
    // The recovery code is not a password.
    assert.equal((await t.login('login_user', a.recoveryCode)).status, 401);
  });

  test('repeated wrong passwords are slowed down, and the right one waits too', async () => {
    await t.register('brute_target');
    const attacker = { 'X-Forwarded-For': '203.0.113.9' };
    void attacker;
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await t.login('brute_target', `guess number ${i}`)).status);
    assert.deepEqual(codes.slice(0, 5), [401, 401, 401, 401, 401]);
    assert.equal(codes[5], 429);
    const locked = await t.login('brute_target');
    assert.equal(locked.status, 429, 'even the right password has to wait');
  });

  test('a successful sign-in gives back the failed attempt it used', async () => {
    await t.register('forgetful_but_ok');
    for (let round = 0; round < 3; round++) {
      assert.equal((await t.login('forgetful_but_ok', 'oops oops')).status, 401);
      assert.equal((await t.login('forgetful_but_ok')).status, 200);
    }
  });

  test('a sign-in needs both fields and survives odd input', async () => {
    assert.equal((await t.api('POST', '/login', undefined, { username: 'x' })).status, 400);
    assert.equal((await t.api('POST', '/login', undefined, {})).status, 400);
    assert.equal((await t.api('POST', '/login', undefined, { username: { $ne: '' }, password: { $ne: '' } })).status, 400);
    assert.equal((await t.api('POST', '/login', undefined, { username: 'a'.repeat(500), password: 'b'.repeat(5000) })).status, 401);
  });
});

describe('recovery code', () => {
  test('forgot your password: the recovery code sets a new one, replaces itself and signs every other device out', async () => {
    const a = await t.register('forgot_it', { password: 'old password phrase' });
    const second = await t.login('forgot_it', 'old password phrase');
    const sockOld = await t.socketFor(a.session.token);
    const closed = new Promise<void>((resolve) => sockOld.once('disconnect', () => resolve()));

    const r = await t.api('POST', '/recover', undefined, {
      username: 'Forgot_It', recoveryCode: a.recoveryCode.toLowerCase(), newPassword: 'brand new phrase 42', confirmPassword: 'brand new phrase 42',
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.user.id, a.session.user.id, 'same account, same chats');
    assert.match(r.data.recoveryCode, /^[A-Z2-9]{4}-/);
    assert.notEqual(r.data.recoveryCode, a.recoveryCode);

    await closed;
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 401, 'old devices are signed out');
    assert.equal((await t.api('GET', '/me', second.data.session.token)).status, 401);
    assert.equal((await t.api('GET', '/me', r.data.session.token)).status, 200);
    assert.equal((await t.login('forgot_it', 'old password phrase')).status, 401);
    assert.equal((await t.login('forgot_it', 'brand new phrase 42')).status, 200);

    // The code that was just used is spent.
    const again = await t.api('POST', '/recover', undefined, {
      username: 'forgot_it', recoveryCode: a.recoveryCode, newPassword: 'yet another phrase 9', confirmPassword: 'yet another phrase 9',
    });
    assert.equal(again.status, 401);
  });

  test('a recovery code that is wrong, or a new password that is weak, changes nothing', async () => {
    const a = await t.register('recover_nothing');
    const body = { username: 'recover_nothing', recoveryCode: 'AAAA-BBBB-CCCC', newPassword: 'fresh phrase 1234', confirmPassword: 'fresh phrase 1234' };
    assert.equal((await t.api('POST', '/recover', undefined, body)).status, 401);
    assert.equal((await t.api('POST', '/recover', undefined, { ...body, username: 'no_such_person' })).status, 401);
    assert.equal(
      (await t.api('POST', '/recover', undefined, { ...body, recoveryCode: a.recoveryCode, newPassword: 'x', confirmPassword: 'x' })).status,
      400,
    );
    assert.equal(
      (await t.api('POST', '/recover', undefined, { ...body, recoveryCode: a.recoveryCode, confirmPassword: 'different phrase' })).status,
      400,
    );
    // The old password and the recovery code still work after all of that.
    assert.equal((await t.login('recover_nothing')).status, 200);
    assert.equal((await t.api('POST', '/recover', undefined, { ...body, recoveryCode: a.recoveryCode })).status, 200);
  });

  test('the same recovery code cannot be used twice at once', async () => {
    const a = await t.register('double_spend');
    const attempt = (pw: string) =>
      t.api('POST', '/recover', undefined, { username: 'double_spend', recoveryCode: a.recoveryCode, newPassword: pw, confirmPassword: pw });
    const results = await Promise.all([attempt('first new phrase 1'), attempt('second new phrase 2')]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  });

  test('guessing recovery codes is rate limited', async () => {
    await t.register('guess_me');
    const body = { username: 'guess_me', recoveryCode: 'AAAA-BBBB-CCCC', newPassword: 'fresh phrase 1234', confirmPassword: 'fresh phrase 1234' };
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await t.api('POST', '/recover', undefined, body)).status);
    assert.deepEqual(codes, [401, 401, 401, 401, 401, 429]);
  });

  test('a new recovery code needs the account password', async () => {
    const a = await t.register('regen_code');
    assert.equal((await t.api('POST', '/me/recovery-code', a.session.token, { password: 'wrong wrong wrong' })).status, 403);
    assert.equal((await t.api('POST', '/me/recovery-code', a.session.token, {})).status, 403);
    const ok = await t.api('POST', '/me/recovery-code', a.session.token, { password: GOOD_PASSWORD });
    assert.equal(ok.status, 200);
    assert.notEqual(ok.data.recoveryCode, a.recoveryCode);
    const old = await t.api('POST', '/recover', undefined, {
      username: 'regen_code', recoveryCode: a.recoveryCode, newPassword: 'fresh phrase 1234', confirmPassword: 'fresh phrase 1234',
    });
    assert.equal(old.status, 401, 'the old code stopped working');
  });
});

describe('accounts from before passwords existed', () => {
  /** Makes an account the way the old passwordless version stored it, then (optionally) a session for it. */
  async function legacyAccount(username: string) {
    const recoveryCode = newRecoveryCode();
    const user = await t.server.store.accounts.createUser({
      username,
      passwordHash: null,
      recoveryHash: await hashRecoveryCode(recoveryCode, TEST_SCRYPT),
    });
    return { user, recoveryCode };
  }

  test('they cannot be signed into with a password, but the recovery code gets them in and asks for a password', async () => {
    const { user, recoveryCode } = await legacyAccount('old_timer');
    assert.equal((await t.login('old_timer', 'anything at all')).status, 401);
    assert.equal((await t.login('old_timer', '')).status, 400);

    const r = await t.api('POST', '/recover', undefined, {
      username: 'old_timer', recoveryCode, newPassword: 'my first password 1', confirmPassword: 'my first password 1',
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.session.user.id, user._id, 'username and chats are kept');
    assert.notEqual(r.data.recoveryCode, recoveryCode, 'the recovery code is replaced');
    assert.equal((await t.api('GET', '/me', r.data.session.token)).data.hasPassword, true);
    assert.equal((await t.login('old_timer', 'my first password 1')).status, 200, 'username and password is the normal login now');
  });

  test('an old signed-in session can add a password with the recovery code, and stays signed in', async () => {
    const { user, recoveryCode } = await legacyAccount('old_session');
    const a = t.server.store.accounts;
    const { token } = await a.createSession({
      user,
      deviceId: deviceId(),
      meta: { name: 'Android phone', type: 'phone', app: 'web', browser: 'Chrome', os: 'Android', ipMasked: null },
    });
    const me = await t.api('GET', '/me', token);
    assert.equal(me.data.hasPassword, false);

    // Without the recovery code, nobody can lock the owner out by choosing a password.
    const none = await t.api('POST', '/me/password', token, { newPassword: 'sneaky new phrase 9', confirmPassword: 'sneaky new phrase 9' });
    assert.equal(none.status, 403);
    assert.equal((await t.login('old_session', 'sneaky new phrase 9')).status, 401);

    const ok = await t.api('POST', '/me/password', token, {
      recoveryCode, newPassword: 'chosen by the owner 7', confirmPassword: 'chosen by the owner 7',
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.match(ok.data.recoveryCode, /^[A-Z2-9]{4}-/);
    assert.equal((await t.api('GET', '/me', token)).data.hasPassword, true, 'this device stays signed in');
    assert.equal((await t.login('old_session', 'chosen by the owner 7')).status, 200);
  });
});

describe('changing the password', () => {
  test('needs the current password, signs the other devices out and keeps this one', async () => {
    const a = await t.register('change_pw', { password: 'starting phrase 11' });
    const other = await t.login('change_pw', 'starting phrase 11');
    const otherToken = other.data.session.token as string;
    const sockOther = await t.socketFor(otherToken);
    const closed = new Promise<void>((resolve) => sockOther.once('disconnect', () => resolve()));

    const bad = await t.api('POST', '/me/password', a.session.token, {
      currentPassword: 'not it', newPassword: 'replacement phrase 22', confirmPassword: 'replacement phrase 22',
    });
    assert.equal(bad.status, 403);
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 200, 'a wrong attempt never signs you out');

    const ok = await t.api('POST', '/me/password', a.session.token, {
      currentPassword: 'starting phrase 11', newPassword: 'replacement phrase 22', confirmPassword: 'replacement phrase 22',
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.recoveryCode, undefined, 'the recovery code is not touched by an ordinary change');
    await closed;
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 200);
    assert.equal((await t.api('GET', '/me', otherToken)).status, 401);
    assert.equal((await t.login('change_pw', 'starting phrase 11')).status, 401);
    assert.equal((await t.login('change_pw', 'replacement phrase 22')).status, 200);
  });

  test('guessing the current password is limited', async () => {
    const a = await t.register('change_pw_guess');
    const body = { currentPassword: 'nope nope nope', newPassword: 'replacement phrase 22', confirmPassword: 'replacement phrase 22' };
    const codes: number[] = [];
    for (let i = 0; i < 9; i++) codes.push((await t.api('POST', '/me/password', a.session.token, body)).status);
    assert.equal(codes.filter((c) => c === 403).length, 8);
    assert.equal(codes[8], 429);
  });
});

describe('sign-ups and sign-ins from one network are limited', () => {
  test('a flood of sign-ups from one address is stopped', async () => {
    const strict = await startServer({ rateLimitScale: 1 });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        statuses.push((await strict.api('POST', '/register', undefined, { username: `flood_${i}_x`, password: GOOD_PASSWORD, confirmPassword: GOOD_PASSWORD })).status);
      }
      assert.equal(statuses.filter((s) => s === 201).length, 10);
      assert.equal(statuses.filter((s) => s === 429).length, 2);
    } finally {
      await strict.stop();
    }
  });
});
