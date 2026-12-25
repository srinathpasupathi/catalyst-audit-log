'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { hashEntry, START } = require('../functions/audit_log/chain');
const { startService, READ } = require('./helpers');

async function setUp(t) {
  const service = await startService(t);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-log-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'checkpoints.txt');
  const run = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, '../scripts/checkpoint.js'), `${service.url}/`, file], { env: { ...process.env, READ_KEY: READ } });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.on('close', (code) => resolve({ code, output }));
  });
  const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return { ...service, file, run, lines };
}

// What somebody with write access to the table can do: change an entry and make every later hash fit.
function rebuild(rows) {
  let prev = START;
  for (const row of rows) {
    row.prev_hash = prev;
    prev = hashEntry({ ...row, actor: row.actor_name, action: row.action_name, object: row.object_ref, recorded_at: new Date(row.recorded_at).toISOString() });
    row.entry_hash = prev;
  }
}

test('checkpoints are added after a good check, and not twice', async (t) => {
  const { fill, run, lines, fake } = await setUp(t);
  assert.match((await run()).output, /The log is empty/);
  await fill(3);
  const first = await run();
  assert.equal(first.code, 0, first.output);
  assert.equal(lines().length, 1);
  assert.ok(lines()[0].startsWith(`3 ${fake.rows[2].entry_hash} `));
  await run();
  assert.equal(lines().length, 1);
  await fill(2);
  assert.match((await run()).output, /5 entries, 1 earlier checkpoints match/);
  assert.equal(lines().length, 2);
});

test('a chain that was built again passes /verify but not the checkpoint', async (t) => {
  const { fill, run, lines, read, fake } = await setUp(t);
  await fill(4);
  await run();
  fake.rows[1].actor_name = 'somebody:else';
  rebuild(fake.rows);
  assert.equal((await read('/verify')).body.ok, true);
  const answer = await run();
  assert.equal(answer.code, 1);
  assert.match(answer.output, /PROBLEM at entry 4: differs from the known hash/);
  assert.equal(lines().length, 1);
});

test('deleted last entries are found, also when new ones took their place', async (t) => {
  const { fill, run, fake } = await setUp(t);
  await fill(4);
  await run();
  fake.rows.length = 2;
  assert.match((await run()).output, /PROBLEM at entry 4: missing/);
  await fill(4);
  assert.match((await run()).output, /PROBLEM at entry 4: differs from the known hash/);
});

test('a damaged checkpoint file or a wrong key stops with an error', async (t) => {
  const { fill, run, file, fake } = await setUp(t);
  await fill(1);
  fs.writeFileSync(file, 'something else\n');
  assert.equal((await run()).code, 1);
  fs.writeFileSync(file, `1 ${'a'.repeat(64)} x\n1 ${'b'.repeat(64)} x\n`);
  assert.match((await run()).output, /two different hashes/);
  fs.rmSync(file);
  const good = process.env.READ_KEY_HASH;
  process.env.READ_KEY_HASH = 'f'.repeat(64);
  const answer = await run();
  process.env.READ_KEY_HASH = good;
  assert.match(answer.output, /answered 401/);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fake.rows.length, 1);
});
