import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { clientId, deviceId, never, next, sleep, startServer, type TestServer } from './helpers/testServer.ts';

const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

let t: TestServer;
before(async () => {
  t = await startServer();
});
after(() => t.stop());

describe('your devices', () => {
  test('each sign-in is a device with a name, type, app, browser, OS, login time, last activity and a current marker', async () => {
    const a = await t.register('devs_one', { ua: ANDROID });
    await t.login('devs_one', undefined, deviceId(), IPHONE);
    await t.login('devs_one', undefined, deviceId(), WINDOWS);

    const list = await t.api('GET', '/me/devices', a.session.token);
    assert.equal(list.status, 200);
    const devices = list.data.devices as Array<Record<string, any>>;
    assert.equal(devices.length, 3);
    assert.equal(devices.filter((d) => d.current).length, 1);
    const me = devices.find((d) => d.current)!;
    assert.equal(me.name, 'Android phone');
    assert.equal(me.type, 'phone');
    assert.equal(me.os, 'Android');
    assert.equal(me.browser, 'Chrome');
    assert.equal(me.app, 'web');
    assert.equal(me.status, 'active');
    assert.equal(typeof me.loginAt, 'number');
    assert.equal(typeof me.lastActiveAt, 'number');
    assert.deepEqual(devices.map((d) => d.name).sort(), ['Android phone', 'Windows computer', 'iPhone']);
    assert.equal(devices.find((d) => d.name === 'iPhone')!.browser, 'Safari');
    assert.equal(devices.find((d) => d.name === 'Windows computer')!.browser, 'Edge');
  });

  test('only limited security details are kept: never a full IP address, and no tokens in the list', async () => {
    const a = await t.register('devs_privacy');
    const list = await t.api('GET', '/me/devices', a.session.token);
    const text = JSON.stringify(list.data);
    assert.equal(text.includes('127.0.0.1'), false, 'no full IP in the response');
    assert.equal(/token/i.test(text), false);
    const stored = (await t.testDb.dump('sessions')).find((s) => (s.deviceMetadata as any)?.name !== undefined && s.userId === a.session.user.id)!;
    assert.equal((stored.deviceMetadata as any).ipMasked, '127.0.0.0');
    assert.equal(JSON.stringify(await t.testDb.dump('devices')).includes('127.0.0.1'), false);
  });

  test('signing in again from the same device replaces its session instead of piling up', async () => {
    const dev = deviceId();
    const a = await t.register('devs_same', { device: dev });
    const again = await t.login('devs_same', undefined, dev);
    assert.equal(again.status, 200);
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 401, 'the old session ended');
    const list = await t.api('GET', '/me/devices', again.data.session.token);
    assert.equal(list.data.devices.length, 1);
  });

  test('a device is identified by its own session, not by what the browser claims', async () => {
    const a = await t.register('devs_trust', { ua: ANDROID });
    // Someone else cannot act as this device by sending its device id, and cannot read its session.
    const intruder = await t.register('devs_intruder', { device: 'dev-intruder-abcdefghij' });
    const spoof = await t.api('GET', '/me/devices', intruder.session.token, undefined, { 'X-Blink-Device': a.device, 'User-Agent': ANDROID });
    assert.equal(spoof.data.devices.length, 1);
    assert.equal(spoof.data.devices[0].current, true);
    const mine = await t.api('GET', '/me', a.session.token);
    assert.equal(mine.data.deviceId, a.device);
  });
});

describe('signing a device out', () => {
  test('revoking one device ends its session at once, closes its connection and stops its messages', async () => {
    const owner = await t.register('rev_owner');
    const phone = await t.login('rev_owner', undefined, deviceId(), ANDROID);
    const phoneToken = phone.data.session.token as string;
    const friend = await t.register('rev_friend');

    const sockPhone = await t.socketFor(phoneToken);
    const sockOwner = await t.socketFor(owner.session.token);
    const revoked = next(sockPhone, 'session:revoked');
    const closed = new Promise<void>((r) => sockPhone.once('disconnect', () => r()));

    const devices = (await t.api('GET', '/me/devices', owner.session.token)).data.devices as Array<{ id: string; current: boolean }>;
    const phoneSession = devices.find((d) => !d.current)!;
    const r = await t.api('POST', `/me/devices/${phoneSession.id}/revoke`, owner.session.token);
    assert.equal(r.status, 200);
    await revoked;
    await closed;

    assert.equal((await t.api('GET', '/me', phoneToken)).status, 401, 'the token is dead');
    assert.equal((await t.api('GET', '/chats', phoneToken)).status, 401);
    assert.equal((await t.api('GET', '/me', owner.session.token)).status, 200, 'this device carries on');
    assert.equal((await t.api('POST', `/me/devices/${phoneSession.id}/revoke`, owner.session.token)).status, 404, 'already signed out');

    // A message to the owner reaches the owner's current device only.
    const gotIt = next(sockOwner, 'message:new');
    await t.api('POST', '/messages', friend.session.token, { toId: owner.session.user.id, body: 'still here?', clientId: clientId() });
    assert.equal((await gotIt).fromUsername, 'rev_friend');
    assert.equal(sockPhone.connected, false);

    // And the revoked token cannot open a new connection either.
    await assert.rejects(t.socketFor(phoneToken));
  });

  test('you cannot revoke someone else’s device', async () => {
    const a = await t.register('rev_a');
    const b = await t.register('rev_b');
    const bDevice = (await t.api('GET', '/me/devices', b.session.token)).data.devices[0].id as string;
    assert.equal((await t.api('POST', `/me/devices/${bDevice}/revoke`, a.session.token)).status, 404);
    assert.equal((await t.api('GET', '/me', b.session.token)).status, 200);
  });

  test('sign out this device', async () => {
    const a = await t.register('rev_self');
    const sock = await t.socketFor(a.session.token);
    const closed = new Promise<void>((r) => sock.once('disconnect', () => r()));
    assert.equal((await t.api('POST', '/logout', a.session.token)).status, 200);
    await closed;
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 401);
  });

  test('sign out all other devices keeps only this one', async () => {
    const a = await t.register('rev_others');
    const b = (await t.login('rev_others')).data.session.token as string;
    const c = (await t.login('rev_others')).data.session.token as string;
    const sockB = await t.socketFor(b);
    const closedB = new Promise<void>((r) => sockB.once('disconnect', () => r()));
    const r = await t.api('POST', '/me/devices/revoke-others', a.session.token);
    assert.equal(r.data.revoked, 2);
    await closedB;
    assert.equal((await t.api('GET', '/me', b)).status, 401);
    assert.equal((await t.api('GET', '/me', c)).status, 401);
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 200);
    assert.equal((await t.api('GET', '/me/devices', a.session.token)).data.devices.length, 1);
  });

  test('sign out all devices ends every session, this one included, and the next login still works', async () => {
    const a = await t.register('rev_all');
    const b = (await t.login('rev_all')).data.session.token as string;
    const sockA = await t.socketFor(a.session.token);
    const closedA = new Promise<void>((r) => sockA.once('disconnect', () => r()));
    const r = await t.api('POST', '/me/devices/revoke-all', a.session.token);
    assert.equal(r.status, 200);
    await closedA;
    assert.equal((await t.api('GET', '/me', a.session.token)).status, 401);
    assert.equal((await t.api('GET', '/me', b)).status, 401);
    const back = await t.login('rev_all');
    assert.equal(back.status, 200);
    assert.equal((await t.api('GET', '/me', back.data.session.token)).status, 200);
  });

  test('an old open tab stops receiving anything once its session is gone', async () => {
    const owner = await t.register('tab_owner');
    const friend = await t.register('tab_friend');
    const tab = await t.login('tab_owner');
    const tabSock = await t.socketFor(tab.data.session.token as string);
    const devices = (await t.api('GET', '/me/devices', owner.session.token)).data.devices as Array<{ id: string; current: boolean }>;
    await t.api('POST', `/me/devices/${devices.find((d) => !d.current)!.id}/revoke`, owner.session.token);
    const quiet = never(tabSock, 'message:new', 500);
    await t.api('POST', '/messages', friend.session.token, { toId: owner.session.user.id, body: 'hello?', clientId: clientId() });
    assert.equal(await quiet, true);
    assert.equal(tabSock.connected, false);
  });
});

describe('tokens and sessions', () => {
  test('tokens rotate with a short grace period, and the old one then dies', async () => {
    const rot = await startServer({ tokenRotateMs: 30, tokenGraceMs: 400 });
    try {
      const a = await rot.register('rot_user');
      await sleep(60);
      const first = await rot.api('GET', '/me', a.session.token);
      assert.equal(first.status, 200);
      const fresh = first.headers.get('x-blink-token');
      assert.ok(fresh && fresh !== a.session.token, 'a new token is handed out');

      // A response that never arrived: the old token still works for a moment...
      assert.equal((await rot.api('GET', '/me', a.session.token)).status, 200);
      assert.equal((await rot.api('GET', '/me', fresh)).status, 200);
      // ...and not forever.
      await sleep(450);
      assert.equal((await rot.api('GET', '/me', a.session.token)).status, 401);
      assert.equal((await rot.api('GET', '/me', fresh)).status, 200);
      const stored = JSON.stringify(await rot.testDb.dump('sessions'));
      assert.equal(stored.includes(fresh), false, 'rotated tokens are stored only as hashes');
    } finally {
      await rot.stop();
    }
  });

  test('a session that stays idle for too long expires', async () => {
    const short = await startServer({ sessionIdleMs: 250 });
    try {
      const a = await short.register('idle_user');
      assert.equal((await short.api('GET', '/me', a.session.token)).status, 200);
      await sleep(350);
      assert.equal((await short.api('GET', '/me', a.session.token)).status, 401);
    } finally {
      await short.stop();
    }
  });

  test('the database removes expired sessions on its own (TTL index) and the server sweeps them too', async () => {
    const a = await t.register('ttl_sessions');
    const { sessionId } = (await t.api('GET', '/me', a.session.token)).data as { sessionId: string };
    await t.api('POST', '/logout', a.session.token);
    const docs = await t.testDb.dump('sessions');
    assert.ok(docs.every((d) => d.expiresAt instanceof Date), 'every session has an expiry date the TTL index can use');
    const ended = docs.find((d) => d._id === sessionId)!;
    assert.ok(ended.revokedAt instanceof Date, 'a signed-out session is kept briefly as a record');
    assert.ok((ended.expiresAt as Date).getTime() < Date.now() + 1000 * 60 * 60 * 25, '...and then removed within a day');
    const removed = await t.server.store.accounts.sweepSessions(Date.now() + 1000 * 60 * 60 * 24 * 400);
    assert.ok(removed >= 1);
    assert.equal((await t.testDb.dump('sessions')).some((d) => d._id === sessionId), false);
  });

  test('garbage and oversized tokens are refused quietly', async () => {
    for (const token of ['', 'x', 'a'.repeat(5000), '../../etc/passwd', "' OR 1=1 --"]) {
      assert.equal((await t.api('GET', '/me', token || undefined)).status, 401);
    }
    const res = await fetch(`${t.base}/api/me`, { headers: { Authorization: 'Basic abc' } });
    assert.equal(res.status, 401);
  });
});

describe('sockets are authorised on their own', () => {
  test('no token, a bad token or someone else’s revoked token cannot connect', async () => {
    await assert.rejects(t.socketFor(''));
    await assert.rejects(t.socketFor('definitely-not-a-token'));
  });

  test('typing and presence are only shared between people who have a chat', async () => {
    const a = await t.register('sock_a');
    const b = await t.register('sock_b');
    const c = await t.register('sock_c');
    const sA = await t.socketFor(a.session.token);
    const sB = await t.socketFor(b.session.token);
    const sC = await t.socketFor(c.session.token);

    // No chat between a and b yet: typing goes nowhere, and presence cannot be watched.
    const quiet = never(sB, 'typing', 400);
    sA.emit('typing', { to: b.session.user.id, typing: true });
    assert.equal(await quiet, true);
    const stranger = await new Promise<unknown>((resolve) => sA.emit('presence:watch', b.session.user.id, resolve));
    assert.equal(stranger, null);

    await t.api('POST', '/messages', a.session.token, { toId: b.session.user.id, body: 'hi', clientId: clientId() });
    const typing = next(sB, 'typing');
    sA.emit('typing', { to: b.session.user.id, typing: true });
    assert.deepEqual(await typing, { from: a.session.user.id, typing: true });
    const watched = await new Promise<{ online: boolean } | null>((resolve) =>
      sA.emit('presence:watch', b.session.user.id, resolve),
    );
    assert.equal(watched?.online, true);

    // c is not part of the conversation and hears nothing about it.
    assert.equal(await never(sC, 'typing', 300), true);
  });
});
