import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { clientId, never, next, sleep, startServer, type ClientSocket, type TestServer } from './helpers/testServer.ts';

const GRACE_MS = 300;
const TTL_MS = 1500;
const CODE = '482915';

let t: TestServer;
before(async () => {
  t = await startServer({ openGraceMs: GRACE_MS, messageTtlMs: TTL_MS });
});
after(() => t.stop());

type Account = Awaited<ReturnType<TestServer['register']>>;
const send = (from: Account, to: Account, body: string) =>
  t.api('POST', '/messages', from.session.token, { toId: to.session.user.id, body, clientId: clientId() });
const settings = (me: Account, peer: Account, patch: object, token = me.session.token) =>
  t.api('POST', `/chats/${peer.session.user.id}/settings`, token, { code: CODE, ...patch });
const messagesOf = async (dumpName: 'messages' = 'messages') => t.testDb.dump(dumpName);

/** Promise (cover, Business) and David (plain vanish). */
async function pair(tag: string) {
  const promise = await t.register(`promise_${tag}`);
  const david = await t.register(`david_${tag}`);
  await t.api('POST', '/me/code', promise.session.token, { code: CODE });
  const on = await settings(promise, david, { mode: 'cover', theme: 'business' });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  return { promise, david };
}

describe('each person controls their own privacy', () => {
  test('Promise picks Business cover, David stays on vanish: neither choice affects the other', async () => {
    const { promise, david } = await pair('indep');

    const mine = (await t.api('GET', '/chats', promise.session.token)).data.chats.find((c: any) => c.peer.id === david.session.user.id);
    assert.equal(mine.mode, 'cover');
    assert.equal(mine.theme, 'business');
    assert.equal(mine.lockMinutes, 5);

    const his = (await t.api('GET', '/chats', david.session.token)).data.chats.find((c: any) => c.peer.id === promise.session.user.id);
    assert.equal(his.mode, 'vanish', 'David is untouched');
    assert.notEqual(his.theme, 'business');
    assert.equal(JSON.stringify(his).includes('business'), false, 'David never learns about Promise’s cover');
    assert.equal('modeBy' in his, false, 'there is no shared setting on the conversation any more');

    // The settings live in their own documents, one per person and device. Nothing sits on the chat.
    const prefs = await t.testDb.dump('deviceChatPreferences');
    const forPromise = prefs.filter((p) => p.userId === promise.session.user.id);
    assert.equal(forPromise.length, 1);
    assert.equal(forPromise[0]!.mode, 'cover');
    assert.equal(forPromise[0]!.theme, 'business');
    assert.equal(typeof forPromise[0]!.deviceId, 'string');
    assert.equal(typeof forPromise[0]!.chatId, 'string');
    assert.ok(forPromise[0]!.updatedAt instanceof Date);
    assert.equal(prefs.filter((p) => p.userId === david.session.user.id).length, 0);
    const chat = (await t.testDb.dump('chats'))[0]!;
    assert.equal('mode' in chat || 'theme' in chat, false);
  });

  test('messages are kept or vanish per person: David’s copy is read-once, Promise’s is kept behind her cover', async () => {
    const { promise, david } = await pair('copies');
    const sD = await t.socketFor(david.session.token);
    const sP = await t.socketFor(promise.session.token);

    // David -> Promise
    const toPromise = next(sP, 'message:new');
    const a = await send(david, promise, 'Transfer 10,000 tonight');
    assert.equal(a.status, 201);
    assert.equal(a.data.message.kind, 'vanish', 'David’s own copy follows David’s mode');
    assert.equal(a.data.message.body, 'Transfer 10,000 tonight');
    const noticeP = await toPromise;
    assert.equal(noticeP.kind, 'cover', 'Promise’s copy follows hers');
    assert.equal('body' in noticeP, false);

    // Promise -> David
    const toDavid = next(sD, 'message:new');
    const b = await send(promise, david, 'Done, check your account');
    assert.equal(b.data.message.kind, 'cover');
    assert.equal(b.data.message.body, undefined, 'a kept message’s text is not echoed back');
    const noticeD = await toDavid;
    assert.equal(noticeD.kind, 'vanish', 'David reads it once like any Blink message');

    // David opens it and it burns for him...
    const opened = await t.api('POST', `/messages/${b.data.message.id}/open`, david.session.token);
    assert.equal(opened.data.message.body, 'Done, check your account');
    await sleep(GRACE_MS + 250);
    assert.equal((await t.api('POST', `/messages/${b.data.message.id}/open`, david.session.token)).status, 410);
    assert.equal((await t.api('GET', `/chats/${promise.session.user.id}`, david.session.token)).data.incoming.length, 0);

    // ...but Promise still has hers, and the document still exists with only David's copy purged.
    const doc = (await messagesOf()).find((m) => m._id === b.data.message.id)!;
    assert.ok(doc, 'not deleted while someone still has a copy');
    assert.ok((doc.recipientStates as any).recipient.purgedAt instanceof Date);
    assert.equal((doc.recipientStates as any).sender.purgedAt, null);
    assert.equal((doc.recipientStates as any).sender.retention, 'keep');

    const unlock = await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    assert.deepEqual(unlock.data.messages.map((m: any) => m.body), ['Transfer 10,000 tonight', 'Done, check your account']);
  });

  test('David’s pending message burns for him when Promise unlocks and reads it; Promise keeps hers', async () => {
    const { promise, david } = await pair('burn');
    const sD = await t.socketFor(david.session.token);
    const sent = await send(david, promise, 'meet at 9');
    await t.api('GET', `/chats/${david.session.user.id}`, promise.session.token);

    const burned = next(sD, 'message:opened');
    const unlock = await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    assert.deepEqual(unlock.data.messages.map((m: any) => m.body), ['meet at 9']);
    const ev = await burned;
    assert.equal(ev.id, sent.data.message.id);
    assert.equal(ev.byMe, false);

    await sleep(GRACE_MS + 250);
    assert.equal((await t.api('GET', `/chats/${promise.session.user.id}`, david.session.token)).data.outgoing.length, 0);
    const again = await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    assert.deepEqual(again.data.messages.map((m: any) => m.body), ['meet at 9'], 'still hers');
    assert.ok((await messagesOf()).some((m) => m._id === sent.data.message.id));
  });

  test('a chat list and a thread never carry real text for a cover chat, and the preview is the same everywhere', async () => {
    const { promise, david } = await pair('preview');
    const sP = await t.socketFor(promise.session.token);
    const updates: any[] = [];
    sP.on('chat:update', (c) => updates.push(c));
    await send(david, promise, 'PRIVATE-ONE');
    await send(promise, david, 'PRIVATE-TWO');
    await sleep(150);

    const list = await t.api('GET', '/chats', promise.session.token);
    const thread = await t.api('GET', `/chats/${david.session.user.id}`, promise.session.token);
    for (const payload of [list.data, thread.data, updates]) {
      const text = JSON.stringify(payload);
      assert.equal(text.includes('PRIVATE-ONE') || text.includes('PRIVATE-TWO'), false);
    }
    const fromList = list.data.chats.find((c: any) => c.peer.id === david.session.user.id).last;
    const fromThread = thread.data.chat.last;
    assert.deepEqual(fromList, fromThread, 'chat-list preview and thread agree, so the same cover line is picked');
    assert.equal(fromList.kind, 'cover');
    assert.equal(fromList.seq, 2);
    assert.equal(thread.data.cover.length, 2);
    assert.deepEqual(thread.data.cover.map((m: any) => m.seq), [1, 2]);
    assert.ok(updates.length > 0 && updates.every((u) => u.mode === 'cover'));
  });
});

describe('devices of one person', () => {
  /** Promise on a phone (cover) and on a laptop (vanish). */
  async function twoDevices(tag: string) {
    const { promise, david } = await pair(tag);
    const laptop = await t.login(`promise_${tag}`);
    const laptopToken = laptop.data.session.token as string;
    return { promise, david, laptopToken };
  }

  test('a kept message is invisible on a device that is not in cover mode', async () => {
    const { promise, david, laptopToken } = await twoDevices('two');
    const sPhone = await t.socketFor(promise.session.token);
    const sLaptop = await t.socketFor(laptopToken);
    const noLaptopNotice = never(sLaptop, 'message:new', 500);
    const phoneNotice = next(sPhone, 'message:new');
    const sent = await send(david, promise, 'only for the phone');
    assert.equal((await phoneNotice).kind, 'cover');
    assert.equal(await noLaptopNotice, true, 'the laptop is never told');

    const list = await t.api('GET', '/chats', laptopToken);
    const row = list.data.chats.find((c: any) => c.peer.id === david.session.user.id);
    assert.equal(row.mode, 'vanish');
    assert.equal(row.unread, 0);
    assert.equal(row.last, null, 'no trace in the preview');
    const thread = await t.api('GET', `/chats/${david.session.user.id}`, laptopToken);
    assert.equal(thread.data.cover.length, 0);
    assert.equal(thread.data.incoming.length, 0);
    assert.equal((await t.api('POST', `/messages/${sent.data.message.id}/open`, laptopToken)).status, 410);
    assert.equal((await t.api('POST', `/chats/${david.session.user.id}/unlock`, laptopToken, { code: CODE })).data.messages.length, 0, 'even with the code, a vanish-mode device shows nothing kept');
  });

  test('changing a chat on one device changes only that device', async () => {
    const { promise, david, laptopToken } = await twoDevices('own');
    const sPhone = await t.socketFor(promise.session.token);
    const sLaptop = await t.socketFor(laptopToken);
    const phoneUpdate = next(sPhone, 'chat:update');
    const laptopUpdate = next(sLaptop, 'chat:update');
    const r = await t.api('POST', `/chats/${david.session.user.id}/settings`, laptopToken, { theme: 'family', lockMinutes: 30, code: CODE });
    assert.equal(r.status, 200);
    assert.equal(r.data.chat.theme, 'family');
    assert.equal(r.data.chat.mode, 'vanish');
    assert.equal((await laptopUpdate).theme, 'family');
    const phone = await phoneUpdate;
    assert.equal(phone.mode, 'cover');
    assert.equal(phone.theme, 'business', 'the phone keeps its own disguise');
    assert.equal(phone.lockMinutes, 5, 'and its own lock time');
    const david2 = (await t.api('GET', '/chats', david.session.token)).data.chats[0];
    assert.equal(david2.mode, 'vanish');
  });

  test('when the last cover device signs out, new messages go back to read-once', async () => {
    const { promise, david, laptopToken } = await twoDevices('lastcover');
    const before = await send(david, promise, 'kept while the phone is signed in');
    await t.api('POST', '/logout', promise.session.token);
    const after1 = await send(david, promise, 'now it is read-once');
    const docs = await messagesOf();
    const kept = docs.find((m) => m._id === before.data.message.id)!;
    const fresh = docs.find((m) => m._id === after1.data.message.id)!;
    assert.equal((kept.recipientStates as any).recipient.retention, 'keep');
    assert.equal((fresh.recipientStates as any).recipient.retention, 'vanish');
    const opened = await t.api('POST', `/messages/${after1.data.message.id}/open`, laptopToken);
    assert.equal(opened.data.message.body, 'now it is read-once');
  });

  test('both devices in cover mode both get the kept messages', async () => {
    const { promise, david, laptopToken } = await twoDevices('bothcover');
    await t.api('POST', `/chats/${david.session.user.id}/settings`, laptopToken, { mode: 'cover', code: CODE });
    const sPhone = await t.socketFor(promise.session.token);
    const sLaptop = await t.socketFor(laptopToken);
    const [a, b] = [next(sPhone, 'message:new'), next(sLaptop, 'message:new')];
    await send(david, promise, 'for both');
    assert.equal((await a).kind, 'cover');
    assert.equal((await b).kind, 'cover');
  });
});

describe('a cover device is closed until unlocked', () => {
  test('messages sent before the switch cannot be opened or read while the chat is locked', async () => {
    const promise = await t.register('promise_locked');
    const david = await t.register('david_locked');
    await t.api('POST', '/me/code', promise.session.token, { code: CODE });
    const early = await send(david, promise, 'sent while Promise was on vanish');
    const mine = await send(promise, david, 'my own pending note');
    await settings(promise, david, { mode: 'cover', theme: 'work' });

    // Locked: the open is refused, and her own pending text is not in the thread.
    const refused = await t.api('POST', `/messages/${early.data.message.id}/open`, promise.session.token);
    assert.equal(refused.status, 403);
    assert.equal(refused.data.reason, 'locked');
    const thread = await t.api('GET', `/chats/${david.session.user.id}`, promise.session.token);
    assert.equal(JSON.stringify(thread.data).includes('my own pending note'), false);
    assert.equal(thread.data.outgoing[0].body, undefined);

    const unlock = await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    assert.ok(unlock.data.messages.some((m: any) => m.id === mine.data.message.id && m.body === 'my own pending note'), 'pending text comes with the code');
    const opened = await t.api('POST', `/messages/${early.data.message.id}/open`, promise.session.token, { token: unlock.data.token });
    assert.equal(opened.status, 200);
    assert.equal(opened.data.message.body, 'sent while Promise was on vanish');

    // Locking again closes it.
    await t.api('POST', '/me/lock', promise.session.token);
    const second = await send(david, promise, 'another');
    assert.equal(second.status, 201);
  });

  test('the sender’s other cover devices get their own text only through the code', async () => {
    const promise = await t.register('promise_echo');
    const david = await t.register('david_echo');
    await t.api('POST', '/me/code', promise.session.token, { code: CODE });
    const phone = await t.socketFor(promise.session.token);
    await settings(promise, david, { mode: 'cover' });
    const laptop = (await t.login('promise_echo')).data.session.token as string;
    const sLaptop = await t.socketFor(laptop);
    await t.api('POST', `/chats/${david.session.user.id}/settings`, laptop, { mode: 'cover', code: CODE });
    const seen: any[] = [];
    phone.on('message:sent', (m) => seen.push(m));
    sLaptop.on('message:sent', (m) => seen.push(m));
    await t.api('POST', '/messages', laptop, { toId: david.session.user.id, body: 'LAPTOP-TEXT', clientId: clientId() });
    await sleep(200);
    assert.ok(seen.length >= 1);
    assert.equal(JSON.stringify(seen).includes('LAPTOP-TEXT'), false);
  });
});

describe('settings', () => {
  test('cover needs a private code to exist; changes need the code once it does', async () => {
    const a = await t.register('set_a');
    const b = await t.register('set_b');
    const path = `/chats/${b.session.user.id}/settings`;
    const noCode = await t.api('POST', path, a.session.token, { mode: 'cover' });
    assert.equal(noCode.status, 409);
    assert.equal(noCode.data.reason, 'no_code');
    // Before a code exists, harmless choices need nothing.
    assert.equal((await t.api('POST', path, a.session.token, { theme: 'family' })).status, 200);

    await t.api('POST', '/me/code', a.session.token, { code: CODE });
    assert.equal((await t.api('POST', path, a.session.token, { mode: 'cover' })).status, 403);
    assert.equal((await t.api('POST', path, a.session.token, { mode: 'cover', code: '0000' })).status, 403);
    assert.equal((await t.api('POST', path, a.session.token, { mode: 'party', code: CODE })).status, 400);
    assert.equal((await t.api('POST', path, a.session.token, { theme: 'nope', code: CODE })).status, 400);
    assert.equal((await t.api('POST', path, a.session.token, { lockMinutes: 3, code: CODE })).status, 400);
    assert.equal((await t.api('POST', path, a.session.token, { code: CODE })).status, 400, 'nothing to change');
    assert.equal((await t.api('POST', `/chats/${a.session.user.id}/settings`, a.session.token, { mode: 'cover', code: CODE })).status, 400, 'not with yourself');
    assert.equal((await t.api('POST', '/chats/nobody-here/settings', a.session.token, { mode: 'cover', code: CODE })).status, 404);

    const ok = await t.api('POST', path, a.session.token, { mode: 'cover', theme: 'school', lockMinutes: 10, code: CODE });
    assert.deepEqual([ok.data.chat.mode, ok.data.chat.theme, ok.data.chat.lockMinutes], ['cover', 'school', 10]);
    const unlock = await t.api('POST', `/chats/${b.session.user.id}/unlock`, a.session.token, { code: CODE });
    assert.equal((await t.api('POST', path, a.session.token, { mode: 'vanish', token: unlock.data.token })).data.chat.mode, 'vanish');
  });

  test('the supported cover themes and lock times are all accepted', async () => {
    const a = await t.register('set_all_a');
    const b = await t.register('set_all_b');
    await t.api('POST', '/me/code', a.session.token, { code: CODE });
    for (const theme of ['school', 'business', 'work', 'family']) {
      assert.equal((await settings(a, b, { theme })).data.chat.theme, theme);
    }
    for (const lockMinutes of [1, 2, 5, 10, 30]) {
      assert.equal((await settings(a, b, { lockMinutes })).data.chat.lockMinutes, lockMinutes);
    }
  });
});

describe('retention and deletion are per person', () => {
  test('deleting my kept messages does not touch the other person’s copy', async () => {
    const { promise, david } = await pair('clear');
    const kept = await send(david, promise, 'David wrote this');
    const unopened = await send(promise, david, 'Promise wrote this');
    const cleared = await t.api('POST', `/chats/${david.session.user.id}/clear-kept`, promise.session.token, { code: CODE });
    assert.equal(cleared.data.removed, 2);
    assert.equal((await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE })).data.messages.length, 0);

    // David still has his: his own pending message to Promise, and Promise’s message to him.
    const thread = await t.api('GET', `/chats/${promise.session.user.id}`, david.session.token);
    assert.equal(thread.data.outgoing.length, 1);
    assert.equal(thread.data.incoming.length, 1);
    assert.equal((await t.api('POST', `/messages/${unopened.data.message.id}/open`, david.session.token)).data.message.body, 'Promise wrote this');
    void kept;
    // Clearing needs the code, like any protected change.
    assert.equal((await t.api('POST', `/chats/${david.session.user.id}/clear-kept`, promise.session.token)).status, 403);
  });

  test('a message disappears from the database only when nobody has a copy left', async () => {
    const { promise, david } = await pair('allgone');
    const m = await send(promise, david, 'both copies');
    await t.api('POST', `/messages/${m.data.message.id}/open`, david.session.token);
    await sleep(GRACE_MS + 250);
    assert.ok((await messagesOf()).some((d) => d._id === m.data.message.id), 'Promise still has hers');
    await t.api('POST', `/chats/${david.session.user.id}/clear-kept`, promise.session.token, { code: CODE });
    assert.equal((await messagesOf()).some((d) => d._id === m.data.message.id), false, 'now it is gone');
  });

  test('unread messages expire for the vanish side only; the kept copy stays, and only the right person is told', async () => {
    const { promise, david } = await pair('expire');
    const sD = await t.socketFor(david.session.token);
    const sP = await t.socketFor(promise.session.token);
    const quietP = never(sP, 'message:expired', TTL_MS + 800);
    const toldD = next(sD, 'message:expired', TTL_MS + 1500);
    const m = await send(promise, david, 'left unread for too long');
    assert.equal((await toldD).id, m.data.message.id);
    assert.equal(await quietP, true, 'Promise’s kept copy did not expire');
    assert.equal((await t.api('POST', `/messages/${m.data.message.id}/open`, david.session.token)).status, 410);
    const unlock = await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    assert.deepEqual(unlock.data.messages.map((x: any) => x.body), ['left unread for too long']);
  });

  test('two vanish copies expire together and both people are told', async () => {
    const a = await t.register('exp_vanish_a');
    const b = await t.register('exp_vanish_b');
    const sA = await t.socketFor(a.session.token);
    const sB = await t.socketFor(b.session.token);
    const both = Promise.all([next(sA, 'message:expired', TTL_MS + 1500), next(sB, 'message:expired', TTL_MS + 1500)]);
    const m = await send(a, b, 'nobody opens this');
    const [ea, eb] = await both;
    assert.equal(ea.id, m.data.message.id);
    assert.equal(eb.id, m.data.message.id);
    await sleep(100);
    assert.equal((await messagesOf()).some((d) => d._id === m.data.message.id), false);
  });

  test('cleanup can run twice, or at the same time, without harm or double announcements', async () => {
    const a = await t.register('sweep_a');
    const b = await t.register('sweep_b');
    const quiet = await startServer({ sweepIntervalMs: 3_600_000, messageTtlMs: 50 });
    try {
      const x = await quiet.register('sweep_x');
      const y = await quiet.register('sweep_y');
      await quiet.api('POST', '/messages', x.session.token, { toId: y.session.user.id, body: 'old', clientId: clientId() });
      await sleep(120);
      const runs = await Promise.all([quiet.server.store.chats.sweep(), quiet.server.store.chats.sweep(), quiet.server.store.chats.sweep()]);
      const announced = runs.reduce((n, r) => n + r.expired.length, 0);
      assert.equal(announced, 1, 'exactly one run announces it');
      const again = await quiet.server.store.chats.sweep();
      assert.deepEqual(again, { expired: [], removed: 0 });
      assert.equal((await quiet.testDb.dump('messages')).length, 0);
    } finally {
      await quiet.stop();
    }
    void a;
    void b;
  });
});

describe('what each side is told', () => {
  test('notifications and sockets never carry message text, and David never sees a cover event', async () => {
    const { promise, david } = await pair('events');
    const sD = await t.socketFor(david.session.token);
    const sP = await t.socketFor(promise.session.token);
    const seenByD: unknown[] = [];
    const seenByP: unknown[] = [];
    for (const ev of ['message:new', 'message:delivered', 'message:opened', 'message:read', 'chat:update'] as const) {
      sD.on(ev, (p: unknown) => seenByD.push([ev, p]));
      sP.on(ev, (p: unknown) => seenByP.push([ev, p]));
    }
    await send(promise, david, 'TEXT-FROM-PROMISE');
    await send(david, promise, 'TEXT-FROM-DAVID');
    await t.api('GET', '/chats', david.session.token);
    await t.api('GET', `/chats/${promise.session.user.id}`, promise.session.token);
    await t.api('POST', `/chats/${david.session.user.id}/unlock`, promise.session.token, { code: CODE });
    await sleep(300);
    const dText = JSON.stringify(seenByD);
    const pText = JSON.stringify(seenByP);
    for (const text of [dText, pText]) {
      assert.equal(text.includes('TEXT-FROM-PROMISE') || text.includes('TEXT-FROM-DAVID'), false);
    }
    assert.equal(dText.includes('"cover"'), false, 'nothing about cover mode reaches David');
    assert.equal(dText.includes('business'), false);
    assert.ok(pText.includes('"cover"'));
  });

  test('a locked chat adds nothing to a push-style notification: events carry ids and counts only', async () => {
    const { promise, david } = await pair('notify');
    const sP = await t.socketFor(promise.session.token);
    const got = next(sP, 'message:new');
    await send(david, promise, 'SECRET-BODY');
    const notice = (await got) as unknown as Record<string, unknown>;
    assert.deepEqual(Object.keys(notice).sort(), ['chatId', 'createdAt', 'fromId', 'fromUsername', 'id', 'kind', 'reply', 'seq']);
  });
});

describe('big chats stay fast', () => {
  test('a thread loads the newest page, not the whole history', async () => {
    const { promise, david } = await pair('paging');
    const store = t.server.store.chats;
    for (let i = 0; i < 320; i++) {
      await store.sendMessage({ senderId: david.session.user.id, recipientId: promise.session.user.id, deviceId: david.device, body: `m${i}`, clientId: `bulk-${i}-padding` });
    }
    const thread = await t.api('GET', `/chats/${david.session.user.id}`, promise.session.token);
    assert.equal(thread.data.cover.length, 300);
    assert.equal(thread.data.cover.at(-1).seq, 320, 'the newest are kept');
    assert.equal(thread.data.cover[0].seq, 21);
    assert.equal(thread.data.chat.last.seq, 320);
    void (null as unknown as ClientSocket);
  });
});
