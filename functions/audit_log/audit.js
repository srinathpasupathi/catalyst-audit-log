'use strict';
// The rules of the log. No SDK calls.
const { START, hashEntry, createVerifier } = require('./chain');
const { httpError } = require('./errors');

const APPEND_MS = 12_000; // give up before the function is stopped
const VERIFY_MS = 12_000;
const PAGE = 300;
const VERIFY_PAGES = 10;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isBusy = (error) => error.statusCode === 429 || error.code === 'TOO_MANY_REQUESTS';

/**
 * Adds an event at the end of the chain. Returns { entry, created }.
 *
 * Read the last entry, build the next one on its hash, insert it with the next seq. seq is
 * unique: if another writer was faster, the insert fails and nothing is stored. Then start
 * again from the new last entry. So each entry follows the one that is really before it.
 */
async function append(store, event, { now = Date.now, sleep = defaultSleep } = {}) {
  const giveUpAt = now() + APPEND_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      // Also after a failed insert: the SDK can send an insert twice after a connection error,
      // and then the row that is in the way is our own.
      const existing = await store.byEventId(event.event_id);
      if (existing) return { entry: sameEvent(existing, event), created: false };

      const head = await store.head();
      const entry = {
        ...event,
        seq: head ? head.seq + 1 : 1,
        recorded_at: new Date(now()).toISOString(),
        prev_hash: head ? head.entry_hash : START,
      };
      entry.entry_hash = hashEntry(entry);
      if (await store.insert(entry)) return { entry, created: true };
    } catch (error) {
      if (!isBusy(error)) throw error; // a 429 was refused before anything was stored
    }
    // A random wait, so that writers who collided do not all come back together.
    const wait = Math.random() * Math.min(50 * attempt, 500);
    if (now() + wait >= giveUpAt) {
      throw httpError(503, 'Too many writers right now. Send the same event again, with the same event_id', { 'Retry-After': '2' });
    }
    await sleep(wait);
  }
}

function sameEvent(existing, event) {
  if (['actor', 'action', 'object', 'details'].some((key) => existing[key] !== event[key])) {
    throw httpError(409, 'This event_id is already used for a different event');
  }
  return existing;
}

/** Checks up to 3,000 entries, from `after` on. `hash` is what you noted for that entry. */
async function verify(store, { after, hash }, { now = Date.now } = {}) {
  const stopAt = now() + VERIFY_MS;
  const from = Math.max(after, 1); // entry `after` itself is checked against the hash
  const verifier = createVerifier({ from, known: after ? new Map([[after, hash]]) : new Map() });
  let position = from - 1;
  let checked = 0;
  let more = true;
  let problem = null;
  for (let page = 0; page < VERIFY_PAGES && more && !problem && (page === 0 || now() < stopAt); page++) {
    const entries = await store.after(position, PAGE);
    for (const entry of entries) {
      problem = verifier.add(entry);
      if (problem) break;
      checked++;
      position = entry.seq;
    }
    more = entries.length === PAGE;
  }
  if (!problem && !more) problem = verifier.end();
  return { ok: !problem, checked, last: verifier.last(), more: !problem && more, ...(problem && { problem }) };
}

module.exports = { append, verify };
