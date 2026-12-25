'use strict';
const crypto = require('node:crypto');
const { append, verify } = require('./audit');
const { sha256 } = require('./chain');
const { httpError } = require('./errors');
const { parseEvent, parseSearch, parseExport, parseVerify } = require('./input');
const { createStore } = require('./store');

const MAX_BODY_BYTES = 32 * 1024;
const CSV_COLUMNS = ['seq', 'recorded_at', 'actor', 'action', 'object', 'details', 'event_id', 'prev_hash', 'entry_hash'];

let tableChecked = false; // once per running function instance

module.exports = async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '')}`;
    const params = url.searchParams;

    switch (route) {
      case 'POST /events': {
        requireKey(req, 'WRITE_KEY_HASH');
        const event = parseEvent(await readJson(req));
        const store = await createStore(req);
        await requireUniqueColumns(store);
        const { entry, created } = await append(store, event);
        return json(res, created ? 201 : 200, { created, event: present(entry) });
      }
      case 'GET /events': {
        requireKey(req, 'READ_KEY_HASH');
        const search = parseSearch(params);
        const entries = await (await createStore(req)).search(search);
        const next = entries.length === search.limit ? entries.at(-1).seq : null;
        return json(res, 200, { events: entries.map(present), next_before: next });
      }
      case 'GET /export': {
        requireKey(req, 'READ_KEY_HASH');
        const { format, after, limit } = parseExport(params);
        const entries = await (await createStore(req)).after(after, limit);
        return format === 'csv'
          ? send(res, 200, 'text/csv; charset=utf-8', csv(entries), { 'Content-Disposition': 'attachment; filename="audit-log.csv"' })
          : send(res, 200, 'application/x-ndjson', entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
      }
      case 'GET /verify': {
        requireKey(req, 'READ_KEY_HASH');
        const range = parseVerify(params);
        return json(res, 200, await verify(await createStore(req), range));
      }
      default:
        throw httpError(404, 'No such route');
    }
  } catch (error) {
    if (error?.status) return json(res, error.status, { error: error.message }, error.headers);
    // These two fields only: an SDK error can carry request headers, with tokens in them.
    console.error(`audit_log failed: ${error?.code || ''} ${error?.message || 'no message'}`);
    return json(res, 503, { error: 'Not available right now. It is safe to send an event again with the same event_id' }, { 'Retry-After': '5' });
  }
};

function requireKey(req, variable) {
  const { WRITE_KEY_HASH, READ_KEY_HASH } = process.env;
  for (const hash of [WRITE_KEY_HASH, READ_KEY_HASH]) {
    if (!/^[0-9a-f]{64}$/.test(hash || '')) throw new Error('WRITE_KEY_HASH and READ_KEY_HASH must both be SHA-256 hashes, so all routes are closed');
  }
  if (WRITE_KEY_HASH === READ_KEY_HASH) throw new Error('WRITE_KEY_HASH and READ_KEY_HASH are the same, so all routes are closed');
  const given = req.headers['x-audit-key'];
  const ok = typeof given === 'string'
    && crypto.timingSafeEqual(Buffer.from(sha256(given), 'hex'), Buffer.from(process.env[variable], 'hex'));
  if (!ok) throw httpError(401, `Wrong or missing x-audit-key. This route needs the ${variable === 'READ_KEY_HASH' ? 'read' : 'write'} key`);
}

async function requireUniqueColumns(store) {
  if (tableChecked) return;
  const missing = await store.missingUniqueColumns();
  if (missing.length) throw httpError(500, `Not unique in AuditEvents: ${missing.join(', ')}. Create the column again with Is Unique, see the README`);
  tableChecked = true;
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw httpError(413, 'Body is too large');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'Body is not valid JSON');
  }
}

// `details` as an object, which is easier to use. The export keeps the stored text, because the hash is made from it.
function present(entry) {
  try {
    return { ...entry, details: JSON.parse(entry.details) };
  } catch {
    return entry; // somebody changed the row to something that is not JSON
  }
}

function csv(entries) {
  // Names cannot start like a formula, see input.js. This also covers rows that were changed in the table.
  const cell = (value) => `"${String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""')}"`;
  return [CSV_COLUMNS.join(','), ...entries.map((entry) => CSV_COLUMNS.map((name) => cell(entry[name])).join(','))].map((line) => `${line}\r\n`).join('');
}

const json = (res, status, body, headers) => send(res, status, 'application/json', JSON.stringify(body), headers);

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
