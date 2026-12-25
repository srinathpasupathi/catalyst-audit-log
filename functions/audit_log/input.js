'use strict';
// Turns what callers send into values that are safe to store, hash and search for.
const { httpError } = require('./errors');

// Names start with a letter or a digit. So they need no escaping in ZCQL, and no cell of a
// CSV export starts with a character that a spreadsheet reads as a formula.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,99}$/;
// Lower case only. "=" in ZCQL ignores upper and lower case and a unique column does not, so
// two spellings of one id could be stored twice or be taken for each other.
const EVENT_ID = /^[a-z0-9][a-z0-9._:-]{7,63}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/;
const MAX_DETAILS = 8000; // a Text column takes 10,000 characters
const FIELDS = ['event_id', 'actor', 'action', 'object', 'details'];
const FILTERS = ['actor', 'action', 'object', 'from', 'to'];
const MAX_FILTERS = 4; // ZCQL takes five conditions, and paging needs one of them

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function name(value, field) {
  if (typeof value !== 'string' || !NAME.test(value)) {
    throw httpError(400, `${field} must be 1 to 100 characters: letters, digits and . _ : @ / + - and start with a letter or a digit`);
  }
  return value;
}

function parseEvent(body) {
  if (!isObject(body)) throw httpError(400, 'Send a JSON object');
  const unknown = Object.keys(body).find((key) => !FIELDS.includes(key));
  // A field that is silently dropped would be missing when somebody needs it.
  if (unknown !== undefined) throw httpError(400, `Unknown field: ${unknown.slice(0, 50)}. Put extra data into details`);
  if (typeof body.event_id !== 'string' || !EVENT_ID.test(body.event_id)) {
    throw httpError(400, 'event_id must be 8 to 64 characters: lower case letters, digits and . _ : - (a UUID in lower case is fine)');
  }
  const details = body.details === undefined ? {} : body.details;
  if (!isObject(details)) throw httpError(400, 'details must be a JSON object');
  // ASCII only. What is stored must come back byte for byte, or the hash would not match.
  const text = JSON.stringify(details)
    .replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (text.length > MAX_DETAILS) throw httpError(400, `details must be at most ${MAX_DETAILS} characters as JSON`);
  return {
    event_id: body.event_id,
    actor: name(body.actor, 'actor'),
    action: name(body.action, 'action'),
    object: name(body.object, 'object'),
    details: text,
  };
}

function wholeNumber(params, key, fallback, min, max) {
  const text = params.get(key);
  if (text === null) return fallback;
  const value = /^\d{1,15}$/.test(text) ? Number(text) : NaN;
  if (!(value >= min && value <= max)) throw httpError(400, `${key} must be a whole number from ${min} to ${max}`);
  return value;
}

function only(params, allowed) {
  for (const key of new Set(params.keys())) {
    // A misspelled filter would otherwise return entries that nobody asked for.
    if (!allowed.includes(key)) throw httpError(400, `Unknown parameter: ${key.slice(0, 50)}`);
    if (params.getAll(key).length > 1) throw httpError(400, `${key} can be given once`);
  }
}

const MAX_SEQ = 999_999_999_999_999;

function parseSearch(params) {
  only(params, [...FILTERS, 'before', 'limit']);
  const filters = {};
  for (const key of FILTERS) {
    const value = params.get(key);
    if (value === null) continue;
    if (key === 'from' || key === 'to') {
      const ms = TIME.test(value) ? Date.parse(value) : NaN;
      if (!(ms >= 0)) throw httpError(400, `${key} must be a UTC time like 2026-01-31T09:00:00Z`);
      filters[key] = ms;
    } else filters[key] = name(value, key);
  }
  if (Object.keys(filters).length > MAX_FILTERS) throw httpError(400, `Use at most ${MAX_FILTERS} filters`);
  return { filters, before: wholeNumber(params, 'before', null, 1, MAX_SEQ), limit: wholeNumber(params, 'limit', 50, 1, 300) };
}

function parseExport(params) {
  only(params, ['after', 'limit', 'format']);
  const format = params.get('format') ?? 'ndjson';
  if (!['ndjson', 'csv'].includes(format)) throw httpError(400, 'format must be ndjson or csv');
  return { format, after: wholeNumber(params, 'after', 0, 0, MAX_SEQ), limit: wholeNumber(params, 'limit', 300, 1, 300) };
}

function parseVerify(params) {
  only(params, ['after', 'hash']);
  const after = wholeNumber(params, 'after', 0, 0, MAX_SEQ);
  const hash = params.get('hash');
  if (after > 0 ? !/^[0-9a-f]{64}$/.test(hash ?? '') : hash !== null) {
    throw httpError(400, 'Give after and hash together: a seq and the entry_hash you noted for it');
  }
  return { after, hash };
}

module.exports = { parseEvent, parseSearch, parseExport, parseVerify };
