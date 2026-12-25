'use strict';
// Checks the whole log against the checkpoints you kept, then adds a new one.
//
//   READ_KEY=... npm run checkpoint -- FUNCTION_URL checkpoints.txt
//
// The check runs here, on the exported entries. It does not trust the deployed function.
// Keep the file where the people who can change the table cannot change it.
const fs = require('node:fs');
const { createVerifier } = require('../functions/audit_log/chain');

const LINE = /^(\d{1,15}) ([0-9a-f]{64}) \S+$/;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readCheckpoints(file) {
  const known = new Map();
  if (!fs.existsSync(file)) return known;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const match = LINE.exec(line);
    if (!match) throw new Error(`${file} has a line that is not a checkpoint: ${line.slice(0, 80)}`);
    const [, seq, hash] = match;
    if (known.has(Number(seq)) && known.get(Number(seq)) !== hash) throw new Error(`${file} has two different hashes for entry ${seq}`);
    known.set(Number(seq), hash);
  }
  return known;
}

async function exportPage(url, key, after) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${url}/export?after=${after}`, { headers: { 'x-audit-key': key } });
    if (response.ok) return (await response.text()).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const text = await response.text();
    if (attempt === 5 || (response.status !== 429 && response.status < 500)) throw new Error(`The export answered ${response.status}: ${text.slice(0, 200)}`);
    await wait(1000 * attempt);
  }
}

async function main([address, file]) {
  const key = process.env.READ_KEY;
  if (!address || !file || !key) throw new Error('Usage: READ_KEY=... npm run checkpoint -- FUNCTION_URL checkpoints.txt');
  const url = address.replace(/\/+$/, '');
  const known = readCheckpoints(file);
  const verifier = createVerifier({ known });

  let after = 0;
  let problem = null;
  while (!problem) {
    const entries = await exportPage(url, key, after);
    if (!entries.length) break;
    for (const entry of entries) {
      problem = verifier.add(entry);
      if (problem) break;
      after = entry.seq;
    }
  }
  problem ??= verifier.end();
  if (problem) throw new Error(`PROBLEM at entry ${problem.seq}: ${problem.reason}. No checkpoint was added.`);

  const last = verifier.last();
  if (!last) return console.log('The log is empty.');
  console.log(`OK: ${last.seq} entries, ${known.size} earlier checkpoints match.`);
  if (!known.has(last.seq)) {
    fs.appendFileSync(file, `${last.seq} ${last.hash} ${new Date().toISOString()}\n`);
    console.log(`Added a checkpoint for entry ${last.seq} to ${file}.`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
