'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { START, hashEntry, createVerifier } = require('../functions/audit_log/chain');

function build(count, change = () => ({})) {
  const entries = [];
  for (let seq = 1; seq <= count; seq++) {
    const entry = {
      seq, event_id: `event-${seq}`, recorded_at: '2026-01-10T12:00:00.000Z', actor: 'user:1', action: 'a', object: 'o:1',
      details: '{}', prev_hash: entries.at(-1)?.entry_hash ?? START, ...change(seq),
    };
    entry.entry_hash = hashEntry(entry);
    entries.push(entry);
  }
  return entries;
}

function check(entries, options) {
  const verifier = createVerifier(options);
  for (const entry of entries) {
    const problem = verifier.add(entry);
    if (problem) return problem;
  }
  return verifier.end();
}

test('the hash of an entry never changes between versions', () => {
  // If this fails, every log that already exists stops verifying.
  assert.equal(build(1)[0].entry_hash, require('node:crypto').createHash('sha256')
    .update(`["audit-v1",1,"event-1","2026-01-10T12:00:00.000Z","user:1","a","o:1","{}","${'0'.repeat(64)}"]`).digest('hex'));
});

test('a good chain passes', () => {
  assert.equal(check(build(5)), null);
  assert.equal(check([]), null);
});

test('a change to any field is found at that entry', () => {
  const other = { event_id: 'event-x', recorded_at: '2026-01-10T12:00:00.001Z', actor: 'user:2', action: 'b', object: 'o:2', details: '{ }' };
  for (const [field, value] of Object.entries(other)) {
    const entries = build(5);
    entries[2][field] = value;
    assert.deepEqual(check(entries), { seq: 3, reason: 'content does not match its hash' }, field);
  }
});

test('a changed entry with a new hash of its own breaks the next link', () => {
  const entries = build(5);
  entries[2].actor = 'user:2';
  entries[2].entry_hash = hashEntry(entries[2]);
  assert.deepEqual(check(entries), { seq: 4, reason: 'does not follow the entry before it' });
});

test('a deleted, repeated or swapped entry is found', () => {
  const [a, b, c, d] = build(4);
  assert.deepEqual(check([a, c, d]), { seq: 2, reason: 'missing' });
  assert.deepEqual(check([b, c, d]), { seq: 1, reason: 'missing' });
  assert.deepEqual(check([a, b, b, c]), { seq: 3, reason: 'missing' });
  assert.deepEqual(check([a, c, b, d]), { seq: 2, reason: 'missing' });
});

test('what a chain alone cannot show: deleted last entries and a chain that was built again', () => {
  const original = build(5);
  const known = new Map([[4, original[3].entry_hash]]);
  const rebuilt = build(5, (seq) => (seq === 2 ? { actor: 'somebody:else' } : {}));

  assert.equal(check(original.slice(0, 3)), null);
  assert.equal(check(rebuilt), null);

  // A hash that was kept elsewhere shows both.
  assert.deepEqual(check(original.slice(0, 3), { known }), { seq: 4, reason: 'missing' });
  assert.deepEqual(check(rebuilt, { known }), { seq: 4, reason: 'differs from the known hash' });
  assert.equal(check(original, { known }), null);
});

test('values cannot move from one field to the next', () => {
  const [entry] = build(1);
  assert.notEqual(hashEntry({ ...entry, actor: 'ab', action: 'c' }), hashEntry({ ...entry, actor: 'a', action: 'bc' }));
});
