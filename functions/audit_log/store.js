'use strict';
// The only file that talks to Catalyst. It can add and read entries. It has no code to change or delete one.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const COLUMNS = 'seq, event_id, recorded_at, actor_name, action_name, object_ref, details, prev_hash, entry_hash';
const UNIQUE = ['seq', 'event_id'];
const CALL_TIMEOUT_MS = 10_000;

// SDK calls have no timeout of their own.
async function call(name, promise) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), CALL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    // The SDK rejects with a plain object, and some of its errors carry request headers with
    // tokens. Only these fields go on.
    throw Object.assign(new Error(`${name}: ${error?.message || 'unknown error'}`), { code: error?.code, statusCode: error?.statusCode });
  } finally {
    clearTimeout(timer);
  }
}

function toEntry(row) {
  // Numbers come back from Data Store as strings. A time that somebody broke must still be readable.
  const time = new Date(Number(row.recorded_at));
  return {
    seq: Number(row.seq),
    event_id: row.event_id,
    recorded_at: Number.isNaN(time.getTime()) ? String(row.recorded_at) : time.toISOString(),
    actor: row.actor_name,
    action: row.action_name,
    object: row.object_ref,
    details: row.details,
    prev_hash: row.prev_hash,
    entry_hash: row.entry_hash,
  };
}

// Every value that goes into a ZCQL string passes through one of these two.
function int(value) {
  if (!/^\d{1,16}$/.test(String(value))) throw new Error('Refusing to put an unexpected number into ZCQL');
  return String(value);
}
function text(value) {
  if (!/^[A-Za-z0-9._:@/+-]{1,100}$/.test(String(value))) throw new Error('Refusing to put an unexpected value into ZCQL');
  return `'${value}'`;
}

// "=" in ZCQL ignores upper and lower case, so a search for user:ann also finds USER:ANN.
const CONDITIONS = {
  actor: (value) => `actor_name = ${text(value)}`,
  action: (value) => `action_name = ${text(value)}`,
  object: (value) => `object_ref = ${text(value)}`,
  from: (value) => `recorded_at >= ${int(value)}`,
  to: (value) => `recorded_at < ${int(value)}`,
};

async function createStore(req) {
  // Admin scope: callers prove who they are with a key, not as Catalyst users, so there is no user to act as.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(req, { scope: 'admin' });
  const datastore = new Datastore(app);
  const table = datastore.table('AuditEvents');

  async function select(name, rest) {
    const rows = await call(name, datastore.executeZCQLQuery(`SELECT ${COLUMNS} FROM AuditEvents ${rest}`));
    return (rows || []).map((row) => toEntry(row.AuditEvents));
  }

  return {
    // Names the columns that must be unique and are not.
    async missingUniqueColumns() {
      const columns = await call('read columns', table.getAllColumns());
      return UNIQUE.filter((name) => {
        const column = columns.find((c) => c.column_name === name);
        return !(column && (column.is_unique === true || column.is_unique === 'true'));
      });
    },

    // seq decides the order. ROWID does not: a later row can have a lower ROWID.
    head: async () => (await select('read head', 'ORDER BY seq DESC LIMIT 1'))[0] ?? null,

    byEventId: async (id) => (await select('find event', `WHERE event_id = ${text(id)} LIMIT 1`))[0] ?? null,

    // Returns false if the position or the event_id is taken. seq is unique, so of all writers
    // that want the same position, one insert succeeds.
    async insert(entry) {
      try {
        await call('add entry', table.insertRow({
          seq: entry.seq,
          event_id: entry.event_id,
          recorded_at: Date.parse(entry.recorded_at),
          actor_name: entry.actor,
          action_name: entry.action,
          object_ref: entry.object,
          details: entry.details,
          prev_hash: entry.prev_hash,
          entry_hash: entry.entry_hash,
        }));
        return true;
      } catch (error) {
        if (error.code === 'DUPLICATE_VALUE') return false;
        throw error;
      }
    },

    async search({ filters, before, limit }) {
      const where = Object.entries(filters).map(([key, value]) => CONDITIONS[key](value));
      if (before !== null) where.push(`seq < ${int(before)}`);
      return select('search', `${where.length ? `WHERE ${where.join(' AND ')} ` : ''}ORDER BY seq DESC LIMIT ${int(limit)}`);
    },

    // A SELECT returns at most 300 rows, and does not say when there are more.
    after: (seq, limit) => select('read entries', `WHERE seq > ${int(seq)} ORDER BY seq ASC LIMIT ${int(limit)}`),
  };
}

module.exports = { createStore };
