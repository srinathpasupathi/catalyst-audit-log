'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hashEntry, START } = require('../functions/audit_log/chain');
const { startService, WRITE, READ } = require('./helpers');

const isInsert = (request) => request.path === '/table/AuditEvents/row';
const isHead = (request) => /ORDER BY seq DESC LIMIT 1$/.test(request.body?.query || '');
const once = (matches, action) => {
  let done = false;
  return (request) => (!done && matches(request) ? (done = true, action) : undefined);
};

test('an event is stored with its place in the chain', async (t) => {
  const { write, fake } = await startService(t);
  const first = await write({ details: { field: 'total', from: 10, to: 12 } });
  const second = await write({});
  assert.equal(first.status, 201);
  assert.equal(first.body.created, true);
  assert.deepEqual(first.body.event.details, { field: 'total', from: 10, to: 12 });
  assert.equal(first.body.event.seq, 1);
  assert.equal(first.body.event.prev_hash, START);
  assert.equal(second.body.event.seq, 2);
  assert.equal(second.body.event.prev_hash, first.body.event.entry_hash);
  assert.ok(fake.requests.every((request) => request.auth === 'Zoho-oauthtoken fake-admin-token'));
});

test('writers at the same time make one chain without gaps or forks', async (t) => {
  const { write, read, fake } = await startService(t);
  for (let round = 1; round <= 3; round++) {
    // Nobody may insert before all 20 have read the same last entry.
    let waiting = 0;
    let open;
    const allRead = new Promise((resolve) => { open = resolve; });
    fake.intercept = (request) => {
      if (isHead(request) && ++waiting === 20) open();
      return isInsert(request) ? allRead : undefined;
    };
    const answers = await Promise.all(Array.from({ length: 20 }, () => write({})));
    assert.deepEqual(answers.map((a) => a.status), Array(20).fill(201));
    fake.intercept = () => {};
    const seqs = fake.rows.map((row) => row.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: round * 20 }, (_, i) => i + 1));
    assert.equal(new Set(fake.rows.map((row) => row.prev_hash)).size, round * 20);
    const checked = await read('/verify');
    assert.equal(checked.body.ok, true);
    assert.equal(checked.body.checked, round * 20);
  }
});

test('a slow writer cannot take a position that was filled meanwhile', async (t) => {
  const { write, read, fake } = await startService(t);
  await write({});
  let release;
  fake.intercept = once(isInsert, new Promise((resolve) => { release = resolve; }));
  const slow = write({ actor: 'slow' });
  while (!fake.requests.some((r) => isInsert(r) && r.body[0].actor_name === 'slow')) await new Promise(setImmediate);
  assert.equal((await write({ actor: 'fast' })).body.event.seq, 2);
  release();
  assert.equal((await slow).body.event.seq, 3);
  assert.equal((await read('/verify')).body.ok, true);
});

test('sending the same event again returns the stored one', async (t) => {
  const { write, fake } = await startService(t);
  const first = await write({ event_id: 'order-1-paid', details: { a: 1 } });
  const again = await write({ event_id: 'order-1-paid', details: { a: 1 } });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.deepEqual(again.body.event, first.body.event);
  const different = await write({ event_id: 'order-1-paid', details: { a: 2 } });
  assert.equal(different.status, 409);
  assert.equal(fake.rows.length, 1);
});

test('the same event sent 20 times at once is stored once', async (t) => {
  const { write, fake } = await startService(t);
  const answers = await Promise.all(Array.from({ length: 20 }, () => write({ event_id: 'order-1-paid' })));
  assert.equal(answers.filter((a) => a.status === 201).length, 1);
  assert.equal(answers.filter((a) => a.status === 200).length, 19);
  assert.equal(fake.rows.length, 1);
});

test('an event is stored once when the answer to the insert is lost', async (t) => {
  const { write, read, fake } = await startService(t);
  fake.intercept = once(isInsert, 'lose-answer');
  const answer = await write({});
  assert.equal(fake.requests.filter(isInsert).length, 2); // the SDK sent it again
  assert.equal(answer.status, 200); // found, not added a second time
  assert.equal(fake.rows.length, 1);
  assert.equal((await read('/verify')).body.ok, true);
});

test('a 429 from Data Store is tried again, another error is not', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { write, fake } = await startService(t);
  fake.intercept = once(isInsert, 'busy');
  assert.equal((await write({})).status, 201);
  fake.intercept = (request) => (isInsert(request) ? 'broken' : undefined);
  const answer = await write({});
  assert.equal(answer.status, 503);
  assert.ok(answer.headers.get('retry-after'));
  assert.doesNotMatch(answer.text, /internal detail/);
  assert.equal(fake.rows.length, 1);
});

test('a writer that never gets a place gives up with 503', async (t) => {
  const { append } = require('../functions/audit_log/audit');
  let time = 0;
  let tries = 0;
  const store = { byEventId: async () => null, head: async () => null, insert: async () => (tries++, false) };
  await assert.rejects(append(store, {}, { now: () => time, sleep: async (ms) => { time += ms + 1; } }), { status: 503 });
  assert.ok(tries > 10);
  assert.ok(time <= 12_001);
});

test('bad events are refused and nothing is stored', async (t) => {
  const { write, fake } = await startService(t);
  const bad = [
    '', 'no json', '[]', 'null', '"text"',
    { event_id: undefined }, { event_id: 'short' }, { event_id: 'UPPER-CASE-ID' }, { event_id: 12345678 }, { event_id: 'x'.repeat(65) },
    { actor: undefined }, { actor: '' }, { actor: "o'brien" }, { actor: '=cmd' }, { actor: 'a b' }, { actor: 'x'.repeat(101) }, { actor: ['a'] },
    { action: 'line\nbreak' }, { object: 'größe:1' }, { object: "x' OR 'a'='a" },
    { details: 'text' }, { details: [] }, { details: null }, { details: { a: 'x'.repeat(8000) } }, { details: { a: 'é'.repeat(1500) } },
    { ip: '192.0.2.1' }, { seq: 1 }, { recorded_at: '2020-01-01T00:00:00Z' },
  ];
  for (const event of bad) assert.equal((await write(event)).status, 400, JSON.stringify(event));
  assert.equal((await write({ details: { a: 'x'.repeat(40_000) } })).status, 413);
  assert.equal(fake.requests.length, 0);
});

test('details come back unchanged, and only ASCII is stored', async (t) => {
  const { write, read, fake } = await startService(t);
  const details = { name: 'Zoë 李 😀', lone: '\ud800', quote: "it's \"x\"\n\t\\", 2: 'b', 1: 'a', ['__proto__']: 1, n: 1.5e30, nested: { a: [null, true] } };
  assert.equal((await write({ details })).status, 201);
  assert.match(fake.rows[0].details, /^[\x20-\x7e]+$/);
  assert.deepEqual((await read('/events')).body.events[0].details, JSON.parse(JSON.stringify(details)));
  assert.equal((await read('/verify')).body.ok, true);
});

test('the write key cannot read and the read key cannot write', async (t) => {
  const { call, write, read, fake } = await startService(t);
  assert.equal((await write({}, READ)).status, 401);
  assert.equal((await write({})).status, 201);
  for (const route of ['/events', '/export', '/verify']) {
    assert.equal((await read(route, WRITE)).status, 401);
    assert.equal((await read(route, 'wrong')).status, 401);
    assert.equal((await call('GET', route)).status, 401);
    assert.equal((await read(route)).status, 200);
  }
  assert.equal((await call('POST', '/events', { body: {} })).status, 401);
  assert.equal(fake.rows.length, 1);
});

test('missing, malformed or equal key hashes close every route', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const { write, read } = await startService(t);
  const good = process.env.READ_KEY_HASH;
  for (const hash of ['', 'replace-with-sha256-of-the-read-key', process.env.WRITE_KEY_HASH]) {
    process.env.READ_KEY_HASH = hash;
    assert.equal((await read('/events')).status, 503);
    assert.equal((await write({})).status, 503);
  }
  process.env.READ_KEY_HASH = good;
  assert.match(log.mock.calls[0].arguments[0], /READ_KEY_HASH/);
});

test('there is no route to change or delete an entry', async (t) => {
  const { call, write, fake } = await startService(t);
  await write({});
  for (const method of ['PUT', 'PATCH', 'DELETE', 'POST']) {
    for (const route of ['/events/1', '/export', '/verify', ...(method === 'POST' ? [] : ['/events'])]) {
      for (const key of [WRITE, READ]) assert.equal((await call(method, route, { key })).status, 404);
    }
  }
  assert.equal(fake.rows.length, 1);
  const store = fs.readFileSync(path.join(__dirname, '../functions/audit_log/store.js'), 'utf8');
  assert.doesNotMatch(store, /updateRow|deleteRow|\bUPDATE\b|\bDELETE\b|bulkJob/);
});

test('search by actor, action, object and time', async (t) => {
  const { write, read, fake } = await startService(t);
  await write({ actor: 'user:1', action: 'login', object: 'session:1' });
  await write({ actor: 'user:2', action: 'login', object: 'session:2' });
  await write({ actor: 'user:1', action: 'delete', object: 'invoice:7' });
  fake.rows.forEach((row, i) => { row.recorded_at = Date.UTC(2026, 0, i + 1); });
  const find = async (query) => (await read(`/events?${query}`)).body.events.map((event) => event.seq);
  assert.deepEqual(await find(''), [3, 2, 1]);
  assert.deepEqual(await find('actor=user:1'), [3, 1]);
  assert.deepEqual(await find('actor=user:1&action=login'), [1]);
  assert.deepEqual(await find('object=invoice:7'), [3]);
  assert.deepEqual(await find('actor=nobody'), []);
  assert.deepEqual(await find('actor=USER:1'), [3, 1]); // case is ignored, as the README says
  assert.deepEqual(await find('from=2026-01-02T00:00:00Z'), [3, 2]);
  assert.deepEqual(await find('from=2026-01-02T00:00:00Z&to=2026-01-03T00:00:00Z'), [2]);
  assert.deepEqual(await find('actor=user:2&action=login&from=2026-01-01T00:00Z&to=2027-01-01T00:00Z&before=3'), [2]);
});

test('pages of a search do not repeat or skip entries while new ones arrive', async (t) => {
  const { read, write, fill } = await startService(t);
  await fill(7);
  const first = (await read('/events?limit=3')).body;
  await write({});
  const second = (await read(`/events?limit=3&before=${first.next_before}`)).body;
  const third = (await read(`/events?limit=3&before=${second.next_before}`)).body;
  assert.deepEqual([first, second, third].map((page) => page.events.map((event) => event.seq)), [[7, 6, 5], [4, 3, 2], [1]]);
  assert.equal(third.next_before, null);
});

test('bad search, export and verify parameters are refused', async (t) => {
  const { read, fake } = await startService(t);
  for (const query of [
    '/events?actr=user:1', "/events?actor=x'%20OR%20'a'='a", '/events?actor=', '/events?actor=a&actor=b', '/events?limit=0', '/events?limit=301',
    '/events?limit=ten', '/events?before=-1', '/events?before=0', '/events?from=yesterday', '/events?from=2026-13-01T00:00:00Z', '/events?from=2026-01-01',
    '/events?actor=a&action=b&object=c&from=2026-01-01T00:00Z&to=2026-01-02T00:00Z',
    '/export?after=x', '/export?format=xml', '/export?limit=1000', '/verify?after=3', `/verify?hash=${START}`, '/verify?after=3&hash=abc',
  ]) assert.equal((await read(query)).status, 400, query);
  assert.equal(fake.requests.length, 0);
});

test('an NDJSON export holds everything that is needed to check it', async (t) => {
  const { read, write, fill } = await startService(t);
  await write({ details: { name: 'Zoë' } });
  await fill(4);
  const lines = async (query) => (await read(`/export?${query}`)).text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const all = [...await lines('limit=2'), ...await lines('after=2&limit=2'), ...await lines('after=4&limit=2'), ...await lines('after=5')];
  assert.deepEqual(all.map((entry) => entry.seq), [1, 2, 3, 4, 5]);
  assert.ok(all.every((entry) => hashEntry(entry) === entry.entry_hash));
});

test('a CSV export quotes its cells and has no formulas', async (t) => {
  const { read, write, fake } = await startService(t);
  await write({ details: { note: 'a "b", c' } });
  fake.rows[0].actor_name = '=1+1'; // changed in the table, past the input check
  const answer = await read('/export?format=csv');
  assert.match(answer.headers.get('content-type'), /text\/csv/);
  const [head, row] = answer.text.split('\r\n');
  assert.equal(head, 'seq,recorded_at,actor,action,object,details,event_id,prev_hash,entry_hash');
  assert.match(row, /"'=1\+1","invoice\.update"/);
  assert.ok(row.includes('"{""note"":""a \\""b\\"", c""}"'));
});

test('verify names the first entry that was changed in the table', async (t) => {
  const { read, fill, fake } = await startService(t);
  await fill(5);
  fake.rows[2].actor_name = 'user:1';
  const { status, body } = await read('/verify');
  assert.equal(status, 200);
  assert.equal(body.ok, false);
  assert.deepEqual(body.problem, { seq: 3, reason: 'content does not match its hash' });
  assert.equal(body.last.seq, 2);
});

test('broken values in the table are reported, not a crash', async (t) => {
  const { read, fill, fake } = await startService(t);
  await fill(1);
  Object.assign(fake.rows[0], { details: 'not json', recorded_at: 'x' });
  assert.equal((await read('/verify')).body.problem.seq, 1);
  assert.equal((await read('/events')).body.events[0].details, 'not json');
});

test('verify goes on from a hash that you noted, and checks that hash too', async (t) => {
  const { read, fill, fake } = await startService(t);
  await fill(6);
  const noted = fake.rows[3].entry_hash;
  const good = (await read(`/verify?after=4&hash=${noted}`)).body;
  assert.deepEqual(good, { ok: true, checked: 3, last: { seq: 6, hash: fake.rows[5].entry_hash }, more: false });
  assert.deepEqual((await read(`/verify?after=4&hash=${'a'.repeat(64)}`)).body.problem, { seq: 4, reason: 'differs from the known hash' });
  fake.rows.length = 3; // the last entries are gone
  assert.equal((await read('/verify')).body.ok, true); // the chain alone does not show it
  assert.deepEqual((await read(`/verify?after=4&hash=${noted}`)).body.problem, { seq: 4, reason: 'missing' });
});

test('verify reads a long log in parts', async (t) => {
  const { read, fake } = await startService(t);
  let prev = START;
  for (let seq = 1; seq <= 3100; seq++) {
    const entry = { seq, event_id: `event-${seq}`, recorded_at: '2026-01-10T12:00:00.000Z', actor: 'a', action: 'b', object: 'c', details: '{}', prev_hash: prev };
    prev = hashEntry(entry);
    const { actor, action, object, ...rest } = entry;
    fake.rows.push({ ...rest, actor_name: actor, action_name: action, object_ref: object, recorded_at: Date.parse(entry.recorded_at), entry_hash: prev });
  }
  const first = (await read('/verify')).body;
  assert.deepEqual([first.ok, first.checked, first.more, first.last.seq], [true, 3000, true, 3000]);
  const second = (await read(`/verify?after=${first.last.seq}&hash=${first.last.hash}`)).body;
  assert.deepEqual([second.ok, second.checked, second.more, second.last.seq], [true, 101, false, 3100]);
});

test('an empty log is fine', async (t) => {
  const { read } = await startService(t);
  assert.deepEqual((await read('/verify')).body, { ok: true, checked: 0, last: null, more: false });
  assert.deepEqual((await read('/events')).body, { events: [], next_before: null });
  assert.equal((await read('/export')).text, '');
});

test('logs hold no key and no Catalyst token when the start of the SDK fails', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  await startService(t);
  const handler = require('../functions/audit_log');
  const res = { writeHead: () => {}, end: () => {} };
  await handler({ method: 'GET', url: '/events', headers: { 'x-audit-key': READ, 'x-zc-admin-cred-token': 'secret-token' } }, res);
  assert.equal(log.mock.callCount(), 1);
  const line = log.mock.calls[0].arguments.join(' ');
  assert.doesNotMatch(line, /secret-token/);
  assert.ok(!line.includes(READ));
});
