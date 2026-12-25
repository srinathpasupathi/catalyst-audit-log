'use strict';
// The hash chain. No SDK calls and no packages, so scripts/checkpoint.js can use it on another machine.
const crypto = require('node:crypto');

const START = '0'.repeat(64); // prev_hash of the first entry

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// An array has a fixed order and JSON marks where each value ends, so two different entries
// never give the same text. `details` is the stored text, not the parsed object.
function hashEntry(entry) {
  return sha256(JSON.stringify([
    'audit-v1', entry.seq, entry.event_id, entry.recorded_at, entry.actor, entry.action,
    entry.object, entry.details, entry.prev_hash,
  ]));
}

// Checks entries in order. add() returns null, or { seq, reason } for the first problem.
//   from:  the seq that must come first
//   known: Map of seq -> hash that was written down earlier
function createVerifier({ from = 1, known = new Map() } = {}) {
  let next = from;
  // An entry in the middle is checked against its known hash, which covers its prev_hash too.
  let hash = from === 1 ? START : null;
  return {
    add(entry) {
      if (entry.seq !== next) return { seq: next, reason: 'missing' };
      if (hash !== null && entry.prev_hash !== hash) return { seq: next, reason: 'does not follow the entry before it' };
      if (hashEntry(entry) !== entry.entry_hash) return { seq: next, reason: 'content does not match its hash' };
      if (known.has(next) && known.get(next) !== entry.entry_hash) return { seq: next, reason: 'differs from the known hash' };
      hash = entry.entry_hash;
      next++;
      return null;
    },
    // Entries at the end can be deleted without breaking a link. Only a known hash shows that.
    end() {
      const lost = [...known.keys()].filter((seq) => seq >= next);
      return lost.length ? { seq: Math.min(...lost), reason: 'missing' } : null;
    },
    last: () => (hash === null || next === 1 ? null : { seq: next - 1, hash }),
  };
}

module.exports = { START, sha256, hashEntry, createVerifier };
