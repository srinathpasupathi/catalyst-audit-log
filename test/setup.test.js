'use strict';
// Runs in its own process, so the function has not looked at the table yet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startService } = require('./helpers');

for (const column of ['seq', 'event_id']) {
  test(`nothing is stored while ${column} is not unique`, async (t) => {
    const { write, fake } = await startService(t);
    fake.unique = fake.unique.filter((name) => name !== column);
    const answer = await write({});
    assert.equal(answer.status, 500);
    assert.match(answer.body.error, new RegExp(`Not unique in AuditEvents: ${column}\\.`));
    assert.equal(fake.rows.length, 0);
  });
}

test('the columns are looked up once, not for every event', async (t) => {
  const { fill, fake } = await startService(t);
  await fill(3);
  assert.equal(fake.requests.filter((request) => request.path.endsWith('/column')).length, 1);
});
